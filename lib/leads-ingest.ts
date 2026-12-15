// Lead ingestion: build/maintain leads from Kapso conversations, link them to
// Shopify orders, and apply bot handoffs (Yape/hot). Service-role only.

import { createHash } from "node:crypto";
import { loadLeadProductCatalog, saveCustomerProducts, backfillLeadProducts, markProductConversationAttempt } from "./lead-products-server";
import { productReferenceResolver } from "./lead-product-references";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  conversationToLeadSeed,
  fetchAllConversationsRich,
  fetchConversationSignals,
  fetchKapsoImageBase64,
  handoffDiscardSample,
  parseHandoffPayload,
  sendWhatsappTemplate,
  type HandoffInfo,
  type KapsoClientOpts,
  type LeadSeed,
  type VoucherCandidate,
} from "@/lib/kapso";
import { env } from "@/lib/env";
import { noteAnomaly } from "@/lib/ingest-anomalies";
import { analyzeYapeVoucher } from "@/lib/vision";
import type { StoreCreds } from "@/lib/ingest";
import { categoryOf, deriveAutoState, nextLeadState, statusDef } from "@/lib/leads";
import { tzParts } from "@/lib/metrics";
import { insertOrderIfAbsent } from "@/lib/order-sale";
import { normalizePhone } from "@/lib/phone";
import { webLocationLeadFields } from "@/lib/web-location";
import {
  LEAD_WRITE_STATE_CHUNK,
  leadWriteNeeded,
  loadLeadWriteState,
  noteLeadWrite,
  type LeadWriteStateMap,
} from "@/lib/lead-enrich-writes";
import { LEAD_VOICE_KIND } from "@/lib/voice-leads";
import {
  DRAFT_GRACE_MINUTES,
  extractNumericId,
  fetchOrderById,
  isCodFormDraft,
  isRecoveredDraft,
} from "@/lib/shopify";
import {
  BROWSE_SOURCE,
  COD_CART_SOURCE,
  WHATSAPP_BOT_SOURCE,
  type DraftOrderRow,
  type OrderLineItem,
} from "@/lib/types";

/* eslint-disable @typescript-eslint/no-explicit-any */

// Per-run cap on lead enrichment message fetches (one Kapso message page each).
const LEAD_ENRICH_CAP = 80;
// Per-run cap on source-attributing WON leads (the open/hot enrichment skips
// them). Bounded so a one-time backfill spreads over a few runs.
const WON_ATTR_CAP = 60;

export interface LeadEnrichStats {
  candidates: number; // open/hot leads we tried to enrich this run
  fetched: number; // of those, conversations whose messages we could read
  inbound: number; // leads with ≥2 customer messages
  cart: number; // leads where a cart/order summary was detected
  district: number; // leads where a district was detected
  yape: number; // leads where a Yape/Shalom advance was detected (promoted if still "nuevo")
  visionChecks: number; // voucher images analyzed by the vision check this run
}
export interface SyncLeadsResult {
  touched: number;
  enriched: LeadEnrichStats;
  /** Conversaciones descartadas por no traer teléfono. Una conversación sin
   *  teléfono NO genera lead (ver conversationToLeadSeed), así que sin este
   *  contador esos clientes se pierden en silencio.
   *
   *  Es el DISPARADOR de la migración de identidad de WhatsApp: Meta está
   *  moviendo la identidad del teléfono al BSUID, y un cliente que adopte un
   *  username puede empezar a llegar sin número. Mientras esto sea 0, no hay nada
   *  que hacer — y se sabe con certeza en vez de suponerlo. Si empieza a subir,
   *  toca emparejar por (store_id, bsuid) en vez de por teléfono. */
  sinTelefono: number;
}
const ZERO_ENRICH: LeadEnrichStats = {
  candidates: 0,
  fetched: 0,
  inbound: 0,
  cart: 0,
  district: 0,
  yape: 0,
  visionChecks: 0,
};

// Per-run budget on Yape voucher vision checks (one Claude call per new image).
// Only the specific Yape-Shalom flow produces candidates and each image is
// analyzed once ever (yape_vision_checks dedup), so steady state is a handful;
// this just bounds a first-run backlog.
const YAPE_VISION_RUN_CAP = 12;

/** Injectable image→verdict analyzer, so the gate is testable without a network.
 *  `ok:false` marks a failure (timeout/HTTP/parse) the caller must not persist. */
export type YapeVisionAnalyzer = (
  base64: string,
  contentType: string | null,
) => Promise<{ isVoucher: boolean; indicators: Record<string, unknown>; model: string; ok: boolean }>;

export interface YapeVisionOutcome {
  voucher: boolean; // any candidate turned out to be a real voucher
  analyzed: number; // model calls made this invocation (success OR error) — counts toward the cap
}

/**
 * Decide via a vision check whether any candidate image is a genuine Yape
 * voucher. Dedups against `yape_vision_checks` (each image analyzed once ever)
 * and records every DECIDED verdict for audit. Bounded by `cap`. Never throws.
 *
 * Two guardrails learned the hard way:
 *  - If the dedup SELECT errors (table absent = pending migration, or DB down),
 *    we SKIP entirely — otherwise, with the table missing, every run would
 *    re-fetch + re-analyze (and re-bill) the same images forever, recording
 *    nothing. The SELECT doubles as a "is the feature installed?" probe.
 *  - A vision CALL that fails (`ok:false`: outage/timeout/HTTP/parse) is NOT
 *    recorded, so it retries next run — but it still counts toward `cap`, so a
 *    provider outage can't turn into an unbounded fetch/analyze storm.
 */
export async function detectYapeByVision(
  admin: SupabaseClient,
  storeId: string,
  k: KapsoClientOpts,
  candidates: VoucherCandidate[],
  analyze: YapeVisionAnalyzer,
  opts?: {
    cap?: number;
    fetchImage?: (url: string) => Promise<{ base64: string; contentType: string | null } | null>;
  },
): Promise<YapeVisionOutcome> {
  if (!candidates.length) return { voucher: false, analyzed: 0 };
  const cap = opts?.cap ?? YAPE_VISION_RUN_CAP;
  if (cap <= 0) return { voucher: false, analyzed: 0 };
  const fetchImage = opts?.fetchImage ?? ((url: string) => fetchKapsoImageBase64(k, url));

  // Dedup + install probe: which of these images did we already analyze? A query
  // ERROR (missing table / DB issue) means we can't record results either, so
  // skip rather than analyze-without-recording (which would re-bill every run).
  const { data, error } = await admin
    .from("yape_vision_checks")
    .select("message_id, is_voucher")
    .eq("store_id", storeId)
    .in(
      "message_id",
      candidates.map((c) => c.messageId),
    );
  if (error) return { voucher: false, analyzed: 0 };
  const decided = new Map<string, boolean>();
  for (const r of (data as { message_id: string; is_voucher: boolean }[] | null) ?? []) {
    decided.set(r.message_id, r.is_voucher);
  }
  // A prior run already confirmed one → done, no new calls.
  for (const c of candidates) if (decided.get(c.messageId) === true) return { voucher: true, analyzed: 0 };

  let voucher = false;
  let analyzed = 0;
  for (const c of candidates) {
    if (decided.has(c.messageId)) continue; // already analyzed (was false)
    if (analyzed >= cap) break;
    const img = await fetchImage(c.mediaUrl);
    if (!img) continue; // couldn't read the image — retry next run (not a model call)
    analyzed += 1; // a model call is about to happen — count it toward the cap
    const verdict = await analyze(img.base64, img.contentType);
    if (!verdict.ok) continue; // transient failure — DON'T record; retry next run
    // Record the decided verdict for dedup + audit. Best-effort; ignore
    // duplicates from a concurrent run.
    try {
      await admin.from("yape_vision_checks").upsert(
        {
          store_id: storeId,
          message_id: c.messageId,
          is_voucher: verdict.isVoucher,
          indicators: verdict.indicators ?? {},
          model: verdict.model,
        },
        { onConflict: "store_id,message_id", ignoreDuplicates: true },
      );
    } catch {
      /* concurrent-run race — ignore */
    }
    if (verdict.isVoucher) voucher = true;
  }
  return { voucher, analyzed };
}

/** Semillas de la corrida, indexadas por identidad (`tel:…` o `bsuid:…`). */
type LeadSeedMap = Map<string, LeadSeed>;

/**
 * Qué clave usa el upsert para reconocer un lead que ya existe (0105).
 *
 * Es la decisión más delicada de toda la ingesta: elegir mal no da error, da
 * DUPLICADOS SILENCIOSOS. En Postgres los NULL son distintos entre sí, así que
 * un lead sin teléfono resuelto por `(store_id, phone)` nunca colisiona consigo
 * mismo y se vuelve a insertar en CADA corrida del cron — cada cinco minutos.
 * Por eso vive suelta y con test propio en vez de estar escondida en una línea.
 */
export function leadUpsertConflictTarget(seed: Pick<LeadSeed, "phone">): string {
  return seed.phone ? "store_id,phone" : "store_id,bsuid";
}

interface ExistingLead {
  /** Nullable desde la 0105: el lead puede identificarse por BSUID. */
  phone: string | null;
  status: string;
  handoff_reason: string | null;
  has_order: boolean;
}

// ─── Leer el estado de un lead antes de escribirle uno (01-10-2026) ──────────
//
// Cada camino que decide el estado de un lead —la sincronización de
// conversaciones, la de carritos, los webhooks de Kapso— lee primero lo que ya
// hay: si existe, qué estado tiene, si compró, cuándo lo gestionó una asesora.
// Esas lecturas ignoraban el error y seguían con lo que hubiera, y «no pude
// leer» se convertía en «no hay nada»: un lead sin estado previo, que
// nextLeadState deriva desde cero a «Sin llamar».
//
// Así se pisaron 2.290 leads de Kenku el 01-10-2026 a las 20:26, con la base
// reiniciándose: el cursor no se leyó (y sin cursor se piden TODAS las
// conversaciones), salieron ~4.400 teléfonos en un solo `in()` de 57 KB que la
// pasarela devolvió con 400, y cada lead volvió a «Sin llamar»: ganados con
// pedido, gestiones de asesora, cerrados y los de Yape/Shalom.
//
// La regla ahora: si no se pudo leer, no se escribe estado. La pasada se corta y
// la siguiente la reintenta.

/**
 * Cuántos valores viajan en cada `in()`. El filtro va en la URL y la pasarela
 * rechaza las largas: 150 teléfonos son unos 2 KB.
 */
export const IN_CHUNK = 150;

/** Lo más que PostgREST devuelve en una respuesta (`db-max-rows`). */
const POSTGREST_MAX_ROWS = 1000;

/**
 * `select … where columna in (valores)` por trozos de IN_CHUNK, y LANZA si
 * cualquiera falla. Un trozo que vuelve lleno puede venir cortado por el tope de
 * PostgREST sin avisar: se parte en dos y se vuelve a pedir hasta que cada
 * respuesta quepa entera.
 */
export async function selectIn<T>(
  values: readonly string[],
  query: (chunk: string[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  const pending: string[][] = [];
  for (let i = 0; i < values.length; i += IN_CHUNK) pending.push(values.slice(i, i + IN_CHUNK));
  while (pending.length) {
    const chunk = pending.shift()!;
    const { data, error } = await query(chunk);
    if (error) throw new Error(error.message);
    const rows = (data as T[] | null) ?? [];
    if (rows.length >= POSTGREST_MAX_ROWS) {
      if (chunk.length === 1) throw new Error(`más de ${POSTGREST_MAX_ROWS} filas para un solo valor`);
      const half = Math.ceil(chunk.length / 2);
      pending.unshift(chunk.slice(0, half), chunk.slice(half));
      continue;
    }
    out.push(...rows);
  }
  return out;
}

async function getCursor(admin: SupabaseClient, storeId: string): Promise<string | null> {
  const { data, error } = await admin
    .from("sync_state")
    .select("cursor")
    .match({ store_id: storeId, source: "leads" })
    .maybeSingle();
  // Sin cursor se piden TODAS las conversaciones: un error no puede leerse así.
  if (error) throw new Error(`cursor de leads: ${error.message}`);
  return data?.cursor ?? null;
}

async function setCursor(admin: SupabaseClient, storeId: string, cursor: string | null, status: string, error?: string) {
  await admin.from("sync_state").upsert(
    { store_id: storeId, source: "leads", cursor, last_run_at: new Date().toISOString(), status, error: error ?? null },
    { onConflict: "store_id,source" },
  );
}

/**
 * Upsert one lead from a Kapso conversation seed without clobbering an agent's
 * manual disposition. Shared by the periodic sync and the real-time webhook.
 *   - order exists → won (sticky)
 *   - existing manual status → left untouched
 *   - existing handoff → re-derived hot
 *   - otherwise → new/open
 */
async function upsertLeadFromSeed(
  admin: SupabaseClient,
  storeId: string,
  seed: LeadSeed,
  ctx: { hasOrder: boolean; orderId?: string | null; existing: ExistingLead | null; hasRecentIntent?: boolean },
): Promise<void> {
  const ns = nextLeadState(
    ctx.existing ? { status: ctx.existing.status, handoff_reason: ctx.existing.handoff_reason } : null,
    { hasOrder: ctx.hasOrder, hasRecentIntent: ctx.hasRecentIntent },
  );

  const row: any = {
    store_id: storeId,
    // Puede ser null (0105): la identidad entonces es `bsuid`, que más abajo se
    // escribe siempre y actúa de clave. El `|| null` no es adorno: `unique
    // (store_id, phone)` trata la cadena vacía como un valor REAL, así que un ""
    // que se colara haría que todos los leads sin número colisionaran entre sí y
    // se pisaran. Hoy `normalizePhone` nunca devuelve "", pero esta fila es el
    // único punto por el que entra CADA lead y no debe depender de eso.
    phone: seed.phone || null,
    kapso_conversation_id: seed.kapso_conversation_id,
  };
  if (seed.name) row.name = seed.name;
  if (seed.wa_id) row.wa_id = seed.wa_id;
  // Identidad nueva de WhatsApp (ver 0103). Solo se guarda: nada empareja ni
  // deduplica por acá todavía. Se escribe siempre que venga, para que el día que
  // haga falta el dato sea nuestro y no haya que reconstruirlo desde Kapso.
  if (seed.bsuid) row.bsuid = seed.bsuid;
  if (seed.username) row.username = seed.username;
  if (seed.phone_number_id) row.wa_phone_number_id = seed.phone_number_id;
  if (seed.last_interaction_at) row.last_interaction_at = seed.last_interaction_at;
  if (seed.last_inbound_at) row.last_inbound_at = seed.last_inbound_at;
  if (!ctx.existing && seed.first_seen_at) row.first_seen_at = seed.first_seen_at;
  if (ns) {
    row.status = ns.status;
    row.category = ns.category;
    row.needs_attention = ns.needsAttention;
  }
  if (ctx.hasOrder) {
    row.has_order = true;
    row.order_id = ctx.orderId ?? null;
  }
  // Upsert resiliently: estas columnas son OPCIONALES y pueden no existir todavía
  // si el código sale antes que su migración — wa_phone_number_id (0012), bsuid y
  // username (0103). NINGUNA puede romper la creación de leads: si falta, el
  // upsert entero falla, así que se reintenta una vez sin ellas. (Es el bug que
  // silenciosamente detuvo TODOS los leads nuevos: la columna se escribió a ciegas
  // y el error se tragó mientras 0012 no estaba aplicada.)
  //
  // Desde la 0105 hay DOS claves posibles y el árbitro depende de la identidad
  // que traiga el lead: con teléfono empareja por (store_id, phone); sin
  // teléfono, por (store_id, bsuid). Usar siempre la primera insertaría un lead
  // nuevo en cada sincronización para la misma persona sin número, porque en
  // Postgres los NULL son distintos entre sí y NUNCA colisionan.
  const OPTIONAL_COLUMNS = ["wa_phone_number_id", "bsuid", "username"] as const;
  const onConflict = leadUpsertConflictTarget(seed);
  const { error } = await admin.from("leads").upsert(row, { onConflict });
  // El reintento sin columnas opcionales NO aplica cuando el BSUID es la clave:
  // quitarlo dejaría una fila sin ninguna identidad, que el CHECK de la 0105
  // rechaza — y con razón, porque sería irrecuperable. En ese caso el error real
  // se propaga en vez de disfrazarse con un segundo intento imposible.
  if (error && seed.phone && OPTIONAL_COLUMNS.some((c) => c in row)) {
    for (const c of OPTIONAL_COLUMNS) delete row[c];
    await admin.from("leads").upsert(row, { onConflict });
  }
}

/**
 * Pull Kapso conversations (since the cursor), upsert one lead per phone, link
 * orders by phone, and set the auto state without clobbering an agent's manual
 * status. Returns the number of leads touched.
 */
export async function syncStoreLeads(
  admin: SupabaseClient,
  storeId: string,
  creds: {
    kapso_api_key: string | null;
    whatsapp_phone_number_id: string | null;
    /** Clave de visión de esta tienda; vacía = la del entorno (0052). */
    anthropic_api_key?: string | null;
    anthropic_model?: string | null;
  },
): Promise<SyncLeadsResult> {
  if (!creds.kapso_api_key) return { touched: 0, enriched: { ...ZERO_ENRICH }, sinTelefono: 0 };
  const k: KapsoClientOpts = { apiKey: creds.kapso_api_key };
  const vision = {
    anthropicApiKey: creds.anthropic_api_key ?? null,
    anthropicModel: creds.anthropic_model ?? null,
  };
  const cursor = await getCursor(admin, storeId);

  let convs;
  try {
    convs = await fetchAllConversationsRich(
      k,
      // Pull from ALL of the store's WhatsApp numbers, not just the send-from
      // number. A store can connect several numbers to one Kapso project (e.g. an
      // API/Cloud number + a Business/coexistence number); filtering by
      // whatsapp_phone_number_id silently dropped the other numbers' leads.
      { lastActiveAfter: cursor ?? undefined },
      cursor,
    );
  } catch (e: any) {
    await setCursor(admin, storeId, cursor, "error", e?.message);
    return { touched: 0, enriched: { ...ZERO_ENRICH }, sinTelefono: 0 };
  }

  // Dedup por IDENTIDAD, quedándose con la conversación más reciente.
  //
  // La clave lleva prefijo (`tel:` / `bsuid:`) por higiene, no por miedo a una
  // colisión: los dos espacios son disjuntos hoy (dígitos vs `PE.…`), pero una
  // clave que no dice de qué es se vuelve ambigua en cuanto alguien la lee en un
  // log o la reutiliza para otra cosa.
  const seeds: LeadSeedMap = new Map();
  // Conversaciones que llegan SIN teléfono. Desde la 0105 ya no se descartan: se
  // crean con `bsuid` como identidad. El contador se conserva porque ahora mide
  // la ADOPCIÓN del username de Meta — la señal que justificó esta migración y la
  // que dirá cuánto crece.
  let sinTelefono = 0;
  // Descartes de verdad: ni teléfono ni BSUID. Antes de la 0106 esto se perdía
  // sin dejar rastro; es la clase de fallo que la tabla de anomalías existe para
  // hacer visible.
  let sinIdentidad = 0;
  for (const c of convs) {
    const s = conversationToLeadSeed(c);
    // Solo se descarta lo que no tiene NINGUNA identidad: una fila así no se
    // podría contactar ni volver a encontrar en la próxima sincronización.
    if (!s) {
      sinIdentidad += 1;
      continue;
    }
    if (!s.phone) sinTelefono += 1;
    const key = s.phone ? `tel:${s.phone}` : `bsuid:${s.bsuid}`;
    const prev = seeds.get(key);
    if (!prev || (s.last_interaction_at ?? "") > (prev.last_interaction_at ?? "")) {
      seeds.set(key, s);
    }
  }
  await noteAnomaly(admin, {
    storeId,
    source: "leads_sync",
    reason: "conversacion_sin_identidad",
    count: sinIdentidad,
    sample: { convs: convs.length },
  });

  // Los cruces por teléfono (pedidos, carritos, disposiciones) solo aplican a los
  // leads QUE TIENEN teléfono: un `in()` con un null no empareja nada y además
  // ensucia la consulta.
  const phones = [...seeds.values()].map((s) => s.phone).filter((p): p is string => !!p);
  if (!seeds.size) {
    // No active conversations this run, but still backfill enrichment for the
    // existing open queue (the 66 leads sitting in "Por llamar").
    let enriched: LeadEnrichStats = { ...ZERO_ENRICH };
    try {
      enriched = await enrichLeadsFromConversations(admin, storeId, k, new Map(), vision);
    } catch {
      /* best-effort */
    }
    try {
      await attributeWonLeadSources(admin, storeId, k);
    } catch {
      /* best-effort — backfill won-lead sources even on a quiet run */
    }
    await setCursor(admin, storeId, cursor, "ok");
    return { touched: 0, enriched, sinTelefono };
  }

  // Lo que decide el estado de cada lead: su pedido, su carrito, si ya existe y
  // cuándo lo gestionó una asesora. Si CUALQUIERA de estas lecturas falla no se
  // escribe nada (ver selectIn): el cursor se queda donde estaba y la próxima
  // pasada reintenta la misma ventana.
  const orderByPhone = new Map<string, { id: string; createdAt: string | null }>();
  const newestOpenCartAt = new Map<string, string>();
  const existingByPhone = new Map<string, ExistingLead>();
  const existingByBsuid = new Map<string, ExistingLead>();
  let dispositionByPhone: Map<string, string>;
  try {
    // Orders by phone (non-cancelled, keep the most recent) → won linkage.
    const orders = await selectIn<{ id: string; customer_phone: string; created_at: string | null }>(phones, (chunk) =>
      admin
        .from("orders")
        .select("id, customer_phone, created_at")
        .eq("store_id", storeId)
        .in("customer_phone", chunk)
        .is("cancelled_at", null),
    );
    for (const o of orders) {
      if (!o.customer_phone) continue;
      const prev = orderByPhone.get(o.customer_phone);
      if (!prev || (o.created_at ?? "") > (prev.createdAt ?? "")) {
        orderByPhone.set(o.customer_phone, { id: o.id, createdAt: o.created_at });
      }
    }

    // Newest OPEN cart (draft) per phone → "new buying intent" signal. A draft
    // created after a won order means a repeat purchase in progress, so the lead
    // must reopen instead of staying won (recompra).
    const carts = await selectIn<{ customer_phone: string | null; created_at: string | null }>(phones, (chunk) =>
      admin
        .from("draft_orders")
        .select("customer_phone, created_at")
        .eq("store_id", storeId)
        .in("customer_phone", chunk)
        .in("status", ["open", "invoice_sent"]),
    );
    for (const d of carts) {
      if (!d.customer_phone || !d.created_at) continue;
      const prev = newestOpenCartAt.get(d.customer_phone);
      if (!prev || d.created_at > prev) newestOpenCartAt.set(d.customer_phone, d.created_at);
    }

    // Existing leads for these phones.
    const byPhone = await selectIn<ExistingLead>(phones, (chunk) =>
      admin
        .from("leads")
        .select("phone, status, handoff_reason, has_order")
        .eq("store_id", storeId)
        .in("phone", chunk),
    );
    for (const l of byPhone) {
      if (l.phone) existingByPhone.set(l.phone, l);
    }

    // Y los que ya existen identificados por BSUID (0105). Va en una consulta
    // aparte y no en un `or(...)` porque son dos claves distintas sobre dos índices
    // distintos: mezclarlas en un filtro compuesto le impide a Postgres usar
    // cualquiera de los dos.
    const bsuids = [...seeds.values()]
      .filter((s) => !s.phone && s.bsuid)
      .map((s) => s.bsuid as string);
    const byBsuid = await selectIn<ExistingLead & { bsuid: string | null }>(bsuids, (chunk) =>
      admin
        .from("leads")
        .select("phone, bsuid, status, handoff_reason, has_order")
        .eq("store_id", storeId)
        .in("bsuid", chunk),
    );
    for (const l of byBsuid) {
      if (l.bsuid) existingByBsuid.set(l.bsuid, l);
    }

    // Last manual call disposition per phone → a cart only counts as "new intent"
    // (reopen) when it post-dates the agent's registered result. Otherwise a cart
    // created BEFORE the disposition would wrongly revert a worked lead to "Sin
    // llamar".
    dispositionByPhone = await lastDispositionAtByPhone(admin, storeId, phones);
  } catch (e) {
    await setCursor(admin, storeId, cursor, "error", `lecturas: ${e instanceof Error ? e.message : String(e)}`);
    return { touched: 0, enriched: { ...ZERO_ENRICH }, sinTelefono };
  }

  let maxTs = cursor;
  // Se itera sobre las SEMILLAS, no sobre los teléfonos: desde la 0105 hay leads
  // que no tienen ninguno y quedarían fuera del bucle.
  for (const seed of seeds.values()) {
    const phone = seed.phone;
    // Sin teléfono no hay pedido, ni carrito, ni disposición que cruzar: los tres
    // se indexan por número en Shopify y en nuestra propia base.
    const existing = phone
      ? (existingByPhone.get(phone) ?? null)
      : (existingByBsuid.get(seed.bsuid as string) ?? null);
    const order = phone ? orderByPhone.get(phone) : undefined;
    const cartAt = phone ? (newestOpenCartAt.get(phone) ?? null) : null;
    // Recompra en curso: un carrito abierto de 7+ días después del último pedido.
    // Para REABRIR un ganado el carrito tiene que ser posterior a la última
    // gestión; para NO devolver a ganado un lead que ya está en cola, no — si no,
    // la asesora marca «no responde» y la siguiente sincronización lo esconde.
    const existingWon = !!existing && categoryOf(existing.status) === "won";
    const hasRecentIntent =
      isRepurchaseCart(cartAt, order?.createdAt) &&
      (!existingWon || eventOverridesDisposition(cartAt, phone ? dispositionByPhone.get(phone) : undefined));
    await upsertLeadFromSeed(admin, storeId, seed, {
      hasOrder: !!order,
      orderId: order?.id ?? null,
      existing,
      hasRecentIntent,
    });

    if (seed.last_interaction_at && (!maxTs || seed.last_interaction_at > maxTs)) {
      maxTs = seed.last_interaction_at;
    }
  }

  // Enrich open/hot leads with buyer-intent signals parsed from their Kapso
  // messages (district, cart, inbound count) — Aurela's bot collects these
  // in-chat, there's no Shopify draft order. Best-effort; bounded per run.
  let enriched: LeadEnrichStats = { ...ZERO_ENRICH };
  try {
    enriched = await enrichLeadsFromConversations(admin, storeId, k, seeds, vision);
  } catch (e) {
    // Sigue siendo best-effort — no bloquea el sync — pero deja de ser invisible:
    // si el enriquecimiento lleva días fallando, la cola pierde distrito, carrito
    // y conteo de mensajes, y el puntaje de prioridad ordena con datos vacíos.
    await noteAnomaly(admin, {
      storeId,
      source: "lead_enrich",
      reason: "excepcion",
      sample: { message: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) },
    });
  }
  try {
    await attributeWonLeadSources(admin, storeId, k);
  } catch (e) {
    await noteAnomaly(admin, {
      storeId,
      source: "won_sources",
      reason: "excepcion",
      sample: { message: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) },
    });
  }

  await setCursor(admin, storeId, maxTs, "ok");
  return { touched: phones.length, enriched, sinTelefono };
}

/**
 * Source-attribute WON leads that the open/hot enrichment skips (`category in
 * (open,hot)` there). A lead that converts before its CTWA referral is captured
 * would otherwise stay unattributed forever. For each WON lead still missing a
 * `source`, read its conversation: a structured CTWA referral → `meta_ad`, a
 * Facebook/IG web link in the opening message → `fb_web`; anything else → the
 * bot/organic sentinel so it's marked checked and not re-fetched. Bounded per run, ordered
 * newest-first, so it both backfills history and catches fast-closed leads.
 */
async function attributeWonLeadSources(
  admin: SupabaseClient,
  storeId: string,
  k: KapsoClientOpts,
): Promise<number> {
  const { data } = await admin
    .from("leads")
    .select("kapso_conversation_id")
    .eq("store_id", storeId)
    .eq("category", "won")
    .is("source", null)
    .not("kapso_conversation_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(WON_ATTR_CAP);
  const convIds = [...new Set(((data as { kapso_conversation_id: string }[]) ?? []).map((l) => l.kapso_conversation_id))];
  let n = 0;
  for (const convId of convIds) {
    const sig = await fetchConversationSignals(k, convId);
    if (!sig) continue; // couldn't read the conversation — retry next run
    const patch = sig.referral
      ? {
          source: sig.referral.source,
          ad_id: sig.referral.ad_id,
          ad_headline: sig.referral.ad_headline,
          ctwa_clid: sig.referral.ctwa_clid,
        }
      : { source: WHATSAPP_BOT_SOURCE }; // checked, no ad signal → organic sentinel
    await admin
      .from("leads")
      .update(patch)
      .eq("store_id", storeId)
      .eq("kapso_conversation_id", convId)
      .is("source", null);
    n++;
  }
  return n;
}

/**
 * Fill cart/district/inbound on open/hot leads from their Kapso conversation
 * messages. Targets the conversations active this run plus a backlog of leads
 * not yet enriched (inbound_count is null), so the existing queue fills in over
 * a run or two without a full re-pull. Bounded by LEAD_ENRICH_CAP.
 */
async function enrichLeadsFromConversations(
  admin: SupabaseClient,
  storeId: string,
  k: KapsoClientOpts,
  seeds: LeadSeedMap,
  /** Clave y modelo de visión de ESTA tienda; vacíos = los del entorno (0052). */
  vision: { anthropicApiKey?: string | null; anthropicModel?: string | null } = {},
): Promise<LeadEnrichStats> {
  const stats: LeadEnrichStats = { ...ZERO_ENRICH };
  const catalogue = await loadLeadProductCatalog(admin, storeId).catch(async () => {
    await noteAnomaly(admin, { storeId, source: "lead_enrich", reason: "product_catalog_failed" });
    return [];
  });
  // Resume old openers in small batches; failed catalogues never stamp progress.
  if (catalogue.length) await backfillLeadProducts(admin, storeId, catalogue).catch(() =>
    noteAnomaly(admin, { storeId, source: "lead_enrich", reason: "product_backfill_failed" }));
  const convIds = new Set<string>();
  for (const s of seeds.values()) if (s?.kapso_conversation_id) convIds.add(s.kapso_conversation_id);

  // Re-enrich the open queue each run (bounded), unenriched leads first, so the
  // existing queue refreshes — picks up conversation progress and parser fixes.
  const { data: backlog } = await admin
    .from("leads")
    .select("kapso_conversation_id")
    .eq("store_id", storeId)
    .in("category", ["open", "hot"])
    .not("kapso_conversation_id", "is", null)
    .order("product_conversation_checked_at", { ascending: true, nullsFirst: true })
    .order("inbound_count", { ascending: true, nullsFirst: true })
    .limit(LEAD_ENRICH_CAP);
  for (const l of (backlog as { kapso_conversation_id: string }[]) ?? []) {
    convIds.add(l.kapso_conversation_id);
  }

  // Vision check is opt-in (needs ANTHROPIC_API_KEY); build the analyzer once so
  // the per-conversation gate is cheap. Bounded per run by `visionRemaining`.
  // La clave de la TIENDA manda sobre la del entorno: así el gasto de visión de
  // cada tienda cae en su propia cuenta de Anthropic (0052). El entorno queda
  // como respaldo para las tiendas que no tengan clave propia.
  const visionKey = vision.anthropicApiKey || env.anthropicApiKey();
  const visionModel = vision.anthropicModel || env.yapeVisionModel();
  const visionApiBase = env.anthropicApiBase();
  const visionAnalyze: YapeVisionAnalyzer | null = visionKey
    ? (b64, ct) => analyzeYapeVoucher(b64, ct, { apiKey: visionKey, model: visionModel, apiBase: visionApiBase })
    : null;
  let visionRemaining = YAPE_VISION_RUN_CAP;

  // SOLO SE ESCRIBE LO QUE CAMBIA (15-12-2026, lib/lead-enrich-writes.ts). De
  // a 20 conversaciones se lee lo que sus leads ya dicen, y cada update de abajo
  // se manda solo si dejaría distinta alguna fila. Eran 172.000 updates al día
  // repitiendo lo mismo cada 5 minutos, también de madrugada.
  const turn = [...convIds].slice(0, LEAD_ENRICH_CAP);
  let known: LeadWriteStateMap | null = null;
  for (const [index, convId] of turn.entries()) {
    if (index % LEAD_WRITE_STATE_CHUNK === 0) {
      known = await loadLeadWriteState(admin, storeId, turn.slice(index, index + LEAD_WRITE_STATE_CHUNK));
    }
    // Lo que ya dice el lead de esta conversación. Null (no se pudo leer, o no
    // hay fila) = se escribe como siempre.
    const rows = known?.get(convId) ?? null;
    stats.candidates += 1;
    const sig = await fetchConversationSignals(k, convId);
    // Empty/API-unavailable conversations also yield the slot. Otherwise the
    // same 80 zero-inbound chats permanently occupy the historical backlog.
    if (catalogue.length) await markProductConversationAttempt(admin, storeId, convId).catch(() =>
      noteAnomaly(admin, { storeId, source: "lead_enrich", reason: "product_review_clock_failed" }));
    if (!sig) continue;
    stats.fetched += 1;

    if ((sig.inbound_count ?? 0) >= 2) stats.inbound += 1;
    if ((sig.cart_item_count ?? 0) > 0) stats.cart += 1;
    if ((sig.district ?? "").trim()) stats.district += 1;
    // Only FILL IN values from the WhatsApp parse — never erase existing lead
    // data with a null/empty parse. A browse (abandoned_browse) lead carries its
    // viewed product in `cart_summary` (+ maybe a Flow district) from the seed;
    // its bot conversation rarely re-mentions them, so a blind write wiped that
    // context. `inbound_count` is conversation-owned, so it always updates.
    const patch: Record<string, unknown> = {};
    if (sig.inbound_count != null) patch.inbound_count = sig.inbound_count;
    if ((sig.district ?? "").trim()) patch.district = sig.district;
    if (sig.cart_value != null) patch.cart_value = sig.cart_value;
    if (sig.cart_item_count != null) patch.cart_item_count = sig.cart_item_count;
    if ((sig.cart_summary ?? "").trim()) patch.cart_summary = sig.cart_summary;
    const sinBorrador = (row: { draft_order_gid: string | null }) => row.draft_order_gid == null;
    if (Object.keys(patch).length && leadWriteNeeded(rows, patch, sinBorrador)) {
      await admin
        .from("leads")
        .update(patch)
        .eq("store_id", storeId)
        .eq("kapso_conversation_id", convId)
        // Never clobber cart/district that came from a real Shopify draft order:
        // the draft (linkDraftOrdersToLeads) is the source of truth; this WhatsApp
        // parse is only the fallback for leads that have no draft.
        .is("draft_order_gid", null);
      // La ubicación de la web, abajo, se compara con lo que ESTE update dejó.
      noteLeadWrite(rows, patch, sinBorrador);
    }

    // La ubicación que eligió en la web antes de saltar al WhatsApp («Soy de
    // Lima / Lima / Santa Anita», lib/web-location.ts): región, provincia y
    // distrito con la convención del carrito, para que la cola, la ficha y la
    // cobertura del Master la lean como una dirección. Es lo último que dijo la
    // clienta, así que reemplaza a lo que hubiera; pero no a la dirección de un
    // borrador real, como el patch de arriba. Escritura aparte: si faltan las
    // columnas de 0013, el resto del enriquecimiento no se cae.
    if (sig.web_location && leadWriteNeeded(rows, webLocationLeadFields(sig.web_location), sinBorrador)) {
      await admin
        .from("leads")
        .update(webLocationLeadFields(sig.web_location))
        .eq("store_id", storeId)
        .eq("kapso_conversation_id", convId)
        .is("draft_order_gid", null);
    }

    // Opener context: what the customer wrote FIRST, so the advisor has a hook
    // instead of a blank "hola". Write-once (`is null`) — the first message never
    // changes, so a later page that can't read it must never blank it. Its own
    // statement (not the patch above) because the draft-order guard there is
    // about cart/district ownership and would skip leads that have a draft.
    if (
      (sig.first_inbound_text ?? "").trim() &&
      leadWriteNeeded(rows, { first_inbound_text: sig.first_inbound_text }, (row) => row.first_inbound_text == null)
    ) {
      await admin
        .from("leads")
        .update({ first_inbound_text: sig.first_inbound_text })
        .eq("store_id", storeId)
        .eq("kapso_conversation_id", convId)
        .is("first_inbound_text", null);
    }

    if (catalogue.length && sig.product_messages?.length) {
      await saveCustomerProducts(admin, storeId, convId, catalogue, sig.product_messages).catch(() =>
        noteAnomaly(admin, { storeId, source: "lead_enrich", reason: "product_evidence_failed", sample: { conversationId: convId } }));
    }

    // Qué producto está consultando AHORA. Al revés que el gancho de arriba,
    // este SÍ se sobrescribe: quien vuelve por otro producto trae un link nuevo
    // y la fila es la misma de siempre (el upsert empareja por teléfono). Sin
    // esta escritura, una clienta que compró aceite de semilla negra en junio y
    // vuelve en septiembre por Beewax seguía apareciendo como aceite.
    //
    // Se escribe solo cuando hay handle: un mensaje sin link no significa que
    // dejó de querer lo último que preguntó, así que no borra nada.
    if (sig.last_product_handle) {
      const lastProduct = { last_product_handle: sig.last_product_handle };
      // Mismo producto que ya figura: no hay nada que escribir.
      if (leadWriteNeeded(rows, lastProduct)) {
        await admin
          .from("leads")
          .update(lastProduct)
          .eq("store_id", storeId)
          .eq("kapso_conversation_id", convId);
      }
    }

    // Source attribution: a Click-to-WhatsApp ad referral on the conversation's
    // first inbound message → stamp the lead's source (first-touch, sticky via
    // `is("source", null)`). Separate, self-contained write so a pending 0008
    // migration (columns absent) can't break the cart/district enrichment above.
    // (Ya atribuido = el filtro `source is null` no puede coincidir: no se manda.)
    const referralPatch = sig.referral
      ? {
          source: sig.referral.source,
          ad_id: sig.referral.ad_id,
          ad_headline: sig.referral.ad_headline,
          ctwa_clid: sig.referral.ctwa_clid,
        }
      : null;
    if (referralPatch && leadWriteNeeded(rows, referralPatch, (row) => row.source == null)) {
      await admin
        .from("leads")
        .update(referralPatch)
        .eq("store_id", storeId)
        .eq("kapso_conversation_id", convId)
        .is("source", null);
    }

    // Yape/Shalom advance detection. The text/caption detector (`sig.yape`)
    // handles the explicit cases. When it's silent but the customer sent a bare
    // IMAGE after the bot asked for the adelanto/voucher, read that image with a
    // vision check before firing — so a random screenshot never trips the alert,
    // only a real voucher (Yape interface + monto + destinatario + estado + nº).
    // Vision is opt-in (key present) and bounded/deduped; without it we keep the
    // conservative text-only behavior.
    let yapeConfirmed = sig.yape;
    if (!yapeConfirmed && visionAnalyze && visionRemaining > 0 && sig.voucherCandidates.length) {
      const outcome = await detectYapeByVision(admin, storeId, k, sig.voucherCandidates, visionAnalyze, {
        cap: visionRemaining,
      });
      visionRemaining -= outcome.analyzed;
      stats.visionChecks += outcome.analyzed;
      yapeConfirmed = outcome.voucher;
    }

    // Promote the auto-"nuevo" lead to yape_por_verificar (hot). Only "nuevo" is
    // touched — manual dispositions and won leads keep their state; already-hot
    // leads are left as-is.
    if (yapeConfirmed) {
      stats.yape += 1;
      await admin
        .from("leads")
        .update({ status: "yape_por_verificar", category: "hot", needs_attention: true })
        .eq("store_id", storeId)
        .eq("kapso_conversation_id", convId)
        .eq("status", "nuevo");
    }
  }
  return stats;
}

/** Bubble overdue follow-ups back up: open/hot leads whose next_followup_at has
 *  passed get needs_attention=true so they float to the top of the queue ("Por
 *  llamar" / "Seguimientos" sort needs_attention first). Idempotent — only flips
 *  rows still at false. Returns how many it flagged. */
export async function flagOverdueFollowups(admin: SupabaseClient, storeId: string): Promise<number> {
  const { data } = await admin
    .from("leads")
    .update({ needs_attention: true })
    .eq("store_id", storeId)
    .in("category", ["open", "hot"])
    .not("next_followup_at", "is", null)
    .lte("next_followup_at", new Date().toISOString())
    .eq("needs_attention", false)
    .select("id");
  return (data as { id: string }[] | null)?.length ?? 0;
}

/** Horas desde el handoff tras las que, sin atender, sale de "Atender ahora".
 *  Debe coincidir con HANDOFF_FRESH_HOURS de la vista (la faceta muestra los de
 *  <24h; el cron expira los >24h — mismo borde, ambos sobre handoff_at). */
export const HANDOFF_EXPIRE_HOURS = 24;

/** Expira handoffs viejos: el bot derivó hace >HANDOFF_EXPIRE_HOURS y nadie lo
 *  atendió → apaga `needs_attention` para que salga de "Atender ahora" y baje a
 *  la cola normal (Sin llamar), ya sin urgencia. Es el reductor automático que
 *  evita que la cola solo crezca con los que nunca se atendieron. Se mide por
 *  handoff_at (no last_inbound_at, que applyHandoff no puebla). Solo toca
 *  handoffs PUROS nunca gestionados: excluye los que tienen una ola de
 *  reencolado (attention_waves>0) o un seguimiento agendado (next_followup_at)
 *  — esa atención es legítima y de otra fuente. Idempotente. */
export async function expireColdHandoffs(
  admin: SupabaseClient,
  storeId: string,
  nowMs = Date.now(),
): Promise<number> {
  const cutoff = new Date(nowMs - HANDOFF_EXPIRE_HOURS * 3_600_000).toISOString();
  const { data } = await admin
    .from("leads")
    .update({ needs_attention: false })
    .eq("store_id", storeId)
    .eq("needs_attention", true)
    .eq("call_queue_ready", false)
    .is("next_followup_at", null)
    .lt("handoff_at", cutoff)
    .or("attention_waves.is.null,attention_waves.eq.0")
    .select("id");
  return (data as { id: string }[] | null)?.length ?? 0;
}

/** Días sin interacción tras los cuales un lead en cola se archiva como Perdido. */
export const STALE_LEAD_DAYS = 7;

/** Auto-archiva los leads en cola (open/hot, sin yape, sin seguimiento agendado)
 *  cuya última interacción es anterior al corte (> `days` días). Espejo del
 *  descarte manual: pasan a Perdido (`cancelado`) con una fila de auditoría en
 *  `lead_calls`. La ventana de 24h ya está vencida por definición (días >> 24h).
 *  Idempotente: tras pasar a 'lost' dejan de calzar el filtro. Cap por corrida
 *  para que un backlog grande drene en varias pasadas del cron sin updates
 *  gigantes. Excluye `next_followup_at` agendados (la vista Seguimientos ignora
 *  la categoría), los pagos pendientes (`yape_por_verificar`) y — clave — los
 *  leads con `needs_attention` prendida: un reencolado por ola (🔁), una
 *  respuesta nueva o un seguimiento vencido son trabajo PENDIENTE marcado en
 *  rojo, y archivarlo en silencio contradice el semáforo (pasó en producción:
 *  la ola marcó un carrito día 6 y el archivador lo mató al día siguiente sin
 *  que nadie lo llamara). El reloj de 7 días se reanuda cuando la asesora lo
 *  gestiona (la gestión apaga la atención y refresca la interacción). */
export async function archiveStaleLeads(
  admin: SupabaseClient,
  storeId: string,
  days = STALE_LEAD_DAYS,
): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data } = await admin
    .from("leads")
    .select("id")
    .eq("store_id", storeId)
    .in("category", ["open", "hot"])
    .neq("status", "yape_por_verificar")
    .is("next_followup_at", null)
    .eq("needs_attention", false)
    .eq("call_queue_ready", false)
    .lt("last_interaction_at", cutoff)
    .limit(1000);
  const ids = (data as { id: string }[] | null)?.map((r) => r.id) ?? [];
  if (!ids.length) return 0;
  await admin.from("lead_calls").insert(
    ids.map((id) => ({
      lead_id: id,
      store_id: storeId,
      vendedora: null,
      kind: "system",
      new_status: "cancelado",
      note: `Auto-archivado por inactividad (> ${days} dias sin interaccion)`,
    })),
  );
  await admin
    .from("leads")
    .update({ category: "lost", status: "cancelado", needs_attention: false })
    .in("id", ids);
  return ids.length;
}

/** Whether an automatic order/cart event may override the lead's state: only when
 *  it post-dates the agent's last manual call disposition (or there is none).
 *  Keeps a registered result (e.g. "ya compró en otro lado") from being reverted
 *  to "Sin llamar" by an order/cart that predates it. Pure. */
export function eventOverridesDisposition(
  eventAt: string | null | undefined,
  dispositionAt: string | null | undefined,
): boolean {
  if (!dispositionAt) return true; // no human result to respect
  if (!eventAt) return false; // can't prove the event is newer → respect the result
  return eventAt > dispositionAt;
}

/** Días mínimos entre el último pedido activo y un carrito para que cuente como
 *  RECOMPRA. Ver isRepurchaseCart. */
export const REPURCHASE_MIN_DAYS = 7;

/**
 * ¿Este carrito es una compra NUEVA de alguien que ya compró? Sí cuando se armó
 * REPURCHASE_MIN_DAYS o más después de su último pedido activo.
 *
 * POR QUÉ HAY UN MÍNIMO. Medido en 60 días, de los carritos armados después de un
 * pedido, 302 aparecieron MENOS DE UNA HORA después —296 de ellos «abandono» de
 * EasySell—: residuos del propio formulario, no compras. Los de menos de 7 días
 * terminaron en pedido un 5,8%; los de 7 días o más, un 27,3% (por encima del
 * carrito promedio), y eso con el lead escondido en «Ganados» sin que nadie los
 * llamara. Los 7 días son además la regla de negocio: «no tiene pedido hace más
 * de 7 días». Instantes con `Date.parse`. Puro.
 */
export function isRepurchaseCart(
  cartAt: string | null | undefined,
  lastOrderAt: string | null | undefined,
): boolean {
  const cart = Date.parse(cartAt ?? "");
  const order = Date.parse(lastOrderAt ?? "");
  if (!Number.isFinite(cart) || !Number.isFinite(order)) return false;
  return cart - order >= REPURCHASE_MIN_DAYS * 86_400_000;
}

/**
 * Should a fresh OPEN cart re-open a lead currently marked `won`? Two cases, and in
 * both the cart has to post-date the agent's last manual disposition (never revert
 * a worked result):
 *
 *  - RECOMPRA: the cart is a repurchase (isRepurchaseCart) — whatever won the lead,
 *    `pedido_generado` or `ya_tiene_pedido`. Hasta 2026-10-01 esos dos estados
 *    bloqueaban TODA reapertura, y como son los únicos estados ganados, la
 *    recompra no ocurría nunca. El bloqueo frenaba los residuos de EasySell de
 *    minutos después del pedido; el mínimo de días los frena sin esconder las
 *    compras nuevas.
 *  - SIN PEDIDO ACTIVO (`lastOrderAt` null: the winning order was cancelled or is
 *    gone). This one keeps the old status guard: un ganado confirmado no se
 *    reabre por un carrito cualquiera.
 *
 * Pure; drives the reopen guard.
 */
export function shouldReopenWonCart(opts: {
  category: string | undefined;
  status?: string | null | undefined;
  draftCreatedAt: string | null;
  lastOrderAt: string | null | undefined; // latest NON-cancelled order for the phone
  lastDispositionAt: string | null | undefined;
}): boolean {
  if (opts.category !== "won") return false;
  if (!eventOverridesDisposition(opts.draftCreatedAt, opts.lastDispositionAt)) return false;
  if (isRepurchaseCart(opts.draftCreatedAt, opts.lastOrderAt)) return true;
  if (opts.status === "pedido_generado" || opts.status === "ya_tiene_pedido") return false;
  return !opts.lastOrderAt;
}

/**
 * Estados que significan «no llegamos a hablar con ella».
 *
 * Es la distinción que faltaba. «No responde», «buzón» y «cuelga» NO son un
 * veredicto sobre la clienta: son un intento fallido NUESTRO. Que no contestara
 * el martes no dice nada de si quiere comprar el viernes.
 *
 * Los demás estados sí son resultados —«contactado», «otros productos», «sin
 * stock»— y ésos se respetan: hubo conversación, o hay un motivo real.
 */
export const UNREACHED_STATUSES = new Set(["no_responde", "buzon", "cuelga"]);

/** Por qué se reabre un lead. `resuelto` = tenía un desenlace (ganado o perdido);
 *  `no_contactado` = seguía en cola y nunca logramos hablar con ella. La
 *  distinción decide si se toca `needs_attention` (ver upsertDraftCartLead). */
export type CartReopen = false | "resuelto" | "no_contactado";

/**
 * ¿Un carrito nuevo devuelve a la cola un lead que trabajamos pero NO logramos
 * contactar?
 *
 * POR QUÉ EXISTE. «Sin llamar» es `status = 'nuevo'`, y hasta ahora solo volvían
 * ahí los leads `won` y `lost`. Un lead `open` marcado «no responde» se quedaba
 * en seguimiento PARA SIEMPRE: la clienta podía volver a la web y llenar otro
 * carrito —la señal de intención más fuerte que existe— y el sistema solo
 * actualizaba el importe, sin devolverlo a la cola. Quedaba enterrado entre
 * miles.
 *
 * LO QUE SE RESPETA IGUAL. Sigue mandando `eventOverridesDisposition`: el
 * carrito tiene que ser POSTERIOR a la última gestión. Sin eso el mismo carrito
 * viejo reabriría el lead en cada sincronización, y la asesora lo llamaría en
 * bucle. Con esa guarda la reapertura solo ocurre cuando de verdad hay algo
 * nuevo — medido sobre 14 días, entre 1 y 19 leads al día, casi siempre menos de
 * diez.
 *
 * Pura, como sus dos hermanas.
 */
export function shouldReopenUnreachedCart(opts: {
  category: string | undefined;
  status: string | null | undefined;
  draftCreatedAt: string | null;
  lastDispositionAt: string | null | undefined;
}): boolean {
  if (opts.category !== "open" && opts.category !== "hot") return false;
  if (!opts.status || !UNREACHED_STATUSES.has(opts.status)) return false;
  return eventOverridesDisposition(opts.draftCreatedAt, opts.lastDispositionAt);
}

/**
 * Should a fresh OPEN cart re-open a lead currently `lost` — typically one
 * auto-archived by inactivity (`archiveStaleLeads`)? Yes when the cart was created
 * WITHIN the stale window (a genuine fresh signal, not the same old cart that
 * caused the archive — which would ping-pong reopen↔archive) AND it post-dates the
 * agent's last MANUAL result (never revert a just-registered "ya compró en otro
 * lado"). Pure; mirrors shouldReopenWonCart for the archived case.
 */
export function shouldReopenLostCart(opts: {
  category: string | undefined;
  draftCreatedAt: string | null;
  lastDispositionAt: string | null | undefined;
  staleCutoff: string; // now − STALE_LEAD_DAYS (ISO); a cart older than this is dead
}): boolean {
  if (opts.category !== "lost") return false;
  if (!opts.draftCreatedAt || opts.draftCreatedAt <= opts.staleCutoff) return false;
  return eventOverridesDisposition(opts.draftCreatedAt, opts.lastDispositionAt);
}

/** Most recent MANUAL call disposition time per phone (when an agent set a call
 *  result). The auto-sync must not override a disposition with an order/cart that
 *  predates it.
 *
 *  Cuenta también lo que dejó el agente de voz de leads (`LEAD_VOICE_KIND`, MOM
 *  §33) cuando aplicó un estado: sin eso, un carrito creado ANTES de su llamada
 *  reabría a «nuevo» el lead que el agente acababa de pasar a «Atender ahora» o
 *  de cerrar. Sus filas sin estado (no contestó, guarda que no aplicó) no
 *  cuentan, igual que una nota de asesora sin estado.
 *
 *  LANZA si no puede leer (ver selectIn). Antes devolvía {} ante cualquier error,
 *  y un mapa vacío dice «nadie gestionó a estos leads»: con eso un pedido o un
 *  carrito podía pasar por encima del resultado que una asesora acababa de
 *  registrar. */
export async function lastDispositionAtByPhone(
  admin: SupabaseClient,
  storeId: string,
  phones: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!phones.length) return out;
  const leadRows = await selectIn<{ id: string; phone: string }>(phones, (chunk) =>
    admin.from("leads").select("id, phone").eq("store_id", storeId).in("phone", chunk),
  );
  const phoneById = new Map<string, string>();
  const ids: string[] = [];
  for (const l of leadRows) {
    phoneById.set(l.id, l.phone);
    ids.push(l.id);
  }
  if (!ids.length) return out;
  const calls = await selectIn<{ lead_id: string; occurred_at: string }>(ids, (chunk) =>
    admin
      .from("lead_calls")
      .select("lead_id, occurred_at")
      .eq("store_id", storeId)
      .not("new_status", "is", null)
      .in("lead_id", chunk)
      .in("kind", ["call", LEAD_VOICE_KIND]),
  );
  for (const c of calls) {
    const phone = phoneById.get(c.lead_id);
    if (!phone) continue;
    const prev = out.get(phone);
    if (!prev || c.occurred_at > prev) out.set(phone, c.occurred_at);
  }
  return out;
}

/** Mark the lead for an order's customer as won (sticky), creating it if new.
 *  `win` is false when the order predates the agent's last manual disposition →
 *  we only link the order (has_order/order_id) and keep the registered result.
 *
 *  Tampoco gana cuando el lead está en cola por una RECOMPRA que este pedido no
 *  cubre (el carrito es de 7+ días después del pedido): Shopify reenvía el
 *  webhook de un pedido viejo cada vez que se actualiza, y sin esta guarda cada
 *  actualización volvía a esconder la recompra en «Ganados». */
export async function linkOrderToLead(
  admin: SupabaseClient,
  params: {
    storeId: string;
    phone: string | null;
    orderId: string | null;
    win?: boolean;
    orderCreatedAt?: string | null;
  },
): Promise<void> {
  if (!params.phone) return;
  let win = params.win !== false;
  if (win && params.orderCreatedAt) {
    const { data: lead } = await admin
      .from("leads")
      .select("category, draft_order_gid")
      .eq("store_id", params.storeId)
      .eq("phone", params.phone)
      .maybeSingle();
    const l = lead as { category?: string | null; draft_order_gid?: string | null } | null;
    if (l?.draft_order_gid && (l.category === "open" || l.category === "hot")) {
      const { data: draft } = await admin
        .from("draft_orders")
        .select("created_at")
        .eq("store_id", params.storeId)
        .eq("draft_order_gid", l.draft_order_gid)
        .maybeSingle();
      const cartAt = (draft as { created_at?: string | null } | null)?.created_at ?? null;
      if (isRepurchaseCart(cartAt, params.orderCreatedAt)) win = false;
    }
  }
  const base = {
    store_id: params.storeId,
    phone: params.phone,
    has_order: true,
    order_id: params.orderId,
  };
  const row = win ? { ...base, status: "pedido_generado", category: "won", needs_attention: false } : base;
  await admin.from("leads").upsert(row, { onConflict: "store_id,phone" });
}

/**
 * Link a batch of synced orders to their leads (won) by phone. Resolves each
 * order's row id once, then marks the matching lead. Lets a full order re-sync
 * backfill linkage for historical orders (mirrors the webhook path).
 */
export async function linkOrdersToLeads(
  admin: SupabaseClient,
  storeId: string,
  orders: { shopify_order_id: number | string | null; customer_phone?: string | null; created_at?: string | null }[],
): Promise<void> {
  const withPhone = orders.filter((o) => o.customer_phone && o.shopify_order_id != null);
  if (!withPhone.length) return;

  const { data } = await admin
    .from("orders")
    .select("id, shopify_order_id")
    .eq("store_id", storeId)
    .in("shopify_order_id", withPhone.map((o) => o.shopify_order_id) as (number | string)[]);

  const idByShopifyId = new Map<string, string>();
  for (const r of (data as { id: string; shopify_order_id: number | string }[]) ?? []) {
    idByShopifyId.set(String(r.shopify_order_id), r.id);
  }

  // Don't override a registered call result with an order that predates it.
  const dispositionAt = await lastDispositionAtByPhone(admin, storeId, [
    ...new Set(withPhone.map((o) => o.customer_phone as string)),
  ]);

  for (const o of withPhone) {
    await linkOrderToLead(admin, {
      storeId,
      phone: o.customer_phone ?? null,
      orderId: idByShopifyId.get(String(o.shopify_order_id)) ?? null,
      win: eventOverridesDisposition(o.created_at, dispositionAt.get(o.customer_phone as string)),
      orderCreatedAt: o.created_at ?? null,
    });
  }
}

// ---------------------------------------------------------------------------
// Carritos que la clienta ya convirtió en pedido por su cuenta.
//
// POR QUÉ EXISTE. El vínculo pedido → lead de arriba es solo para pedidos con
// tag `kapso`. Un carrito abandonado que la clienta cierra después por otra vía
// —el bot de carritos («BOT + CARRITO RECUPERADO»), un formulario nuevo en la
// web, una venta manual— no lo lleva, y el carrito seguía en «Sin llamar».
// Medido en 30 días: 56 carritos así, y en 23 la asesora llamó a quien ya había
// comprado y lo cerró como «Ya compró en otro lado» (perdido).
//
// LA REGLA son cuatro variables fijas: mismo teléfono (lo pone la consulta),
// pedido no anulado, pedido posterior al carrito y al menos un producto en
// común. No hay ventana de horas: la mitad de esos 56 compró más de un día
// después, y como el pedido tiene que ser POSTERIOR al carrito, uno viejo nunca
// cierra un carrito nuevo. Solo toca leads en cola (open/hot): no crea leads ni
// reescribe un perdido. MOM, «Carrito que ya es pedido».
// ---------------------------------------------------------------------------

/** Lo que identifica un producto en el carrito y en el pedido. */
export type CartProductRef = Pick<OrderLineItem, "product_id" | "sku" | "title">;

function productTitleKey(title: string | null | undefined): string {
  return String(title ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * ¿Son el mismo producto? Por id de producto, SKU o nombre: basta uno.
 *
 * Hacen falta los tres porque los carritos de EasySell a veces llegan sin
 * `product_id` (ítem personalizado) y con el mismo SKU y nombre que el pedido.
 * Pura.
 */
export function sameCartProduct(a: CartProductRef, b: CartProductRef): boolean {
  if (a.product_id && b.product_id && String(a.product_id) === String(b.product_id)) return true;
  if (a.sku && b.sku && a.sku.trim() && a.sku.trim() === b.sku.trim()) return true;
  const ta = productTitleKey(a.title);
  return ta.length > 0 && ta === productTitleKey(b.title);
}

/**
 * ¿Este pedido cierra este carrito? Las variables fijas de la regla, menos el
 * teléfono (que ya viene emparejado). Compara instantes con `Date.parse` y no
 * como texto: el webhook trae `-05:00` y la base devuelve `+00:00`. Pura.
 */
export function orderClosesCart(
  cart: { createdAt: string | null | undefined; items: readonly CartProductRef[] | null | undefined },
  order: {
    created_at: string | null | undefined;
    cancelled_at: string | null | undefined;
    line_items: readonly CartProductRef[] | null | undefined;
  },
): boolean {
  if (order.cancelled_at) return false;
  const cartAt = Date.parse(cart.createdAt ?? "");
  const orderAt = Date.parse(order.created_at ?? "");
  if (!Number.isFinite(cartAt) || !Number.isFinite(orderAt) || orderAt <= cartAt) return false;
  const orderItems = order.line_items ?? [];
  return (cart.items ?? []).some((a) => orderItems.some((b) => sameCartProduct(a, b)));
}

/** Cuánto hacia atrás mira el barrido del cron. Es la red de seguridad del
 *  webhook (que actúa al instante): cubre un webhook perdido o un lead que el
 *  sync de carritos creó DESPUÉS de que llegara el pedido. */
export const CART_ORDER_SWEEP_DAYS = 3;

/**
 * Saca de la cola los carritos que ya son pedido: status `ya_tiene_pedido`
 * (ganado), con el pedido vinculado, y una fila `system` en el historial.
 *
 * `phones`: los teléfonos a revisar (el webhook pasa el del pedido que llegó).
 * Sin `phones`, el barrido toma los de los pedidos no anulados creados desde
 * `sinceIso`. Respeta una gestión de la asesora registrada DESPUÉS del pedido
 * (`eventOverridesDisposition`): ahí ya habló con la clienta y su resultado
 * manda. Devuelve cuántos leads cerró. Idempotente: un lead cerrado ya no es
 * open/hot y no vuelve a salir en la consulta.
 */
export async function closeCartLeadsWithOrders(
  admin: SupabaseClient,
  storeId: string,
  opts: { phones?: string[]; sinceIso?: string } = {},
): Promise<number> {
  let phones = opts.phones ? [...new Set(opts.phones.filter(Boolean))] : null;
  if (!phones) {
    const since = opts.sinceIso ?? new Date(Date.now() - CART_ORDER_SWEEP_DAYS * 86_400_000).toISOString();
    const found = new Set<string>();
    const PAGE = 1000;
    // Se avanza por lo que llegó y se corta en la página vacía, no en «menos de
    // PAGE»: si la API tiene un tope de filas menor, esa condición cortaría a la
    // primera página creyendo que era la última.
    for (let from = 0, pages = 0; pages < 50; pages += 1) {
      const { data } = await admin
        .from("orders")
        .select("customer_phone")
        .eq("store_id", storeId)
        .is("cancelled_at", null)
        .not("customer_phone", "is", null)
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      const rows = (data as { customer_phone: string | null }[] | null) ?? [];
      if (!rows.length) break;
      for (const r of rows) if (r.customer_phone) found.add(r.customer_phone);
      from += rows.length;
    }
    phones = [...found];
  }
  if (!phones.length) return 0;

  let closed = 0;
  for (const part of chunkIds(phones, 200)) {
    const { data: leadRows } = await admin
      .from("leads")
      .select("id, phone, draft_order_gid")
      .eq("store_id", storeId)
      .in("phone", part)
      .in("category", ["open", "hot"])
      .not("draft_order_gid", "is", null);
    const leads = ((leadRows as { id: string; phone: string; draft_order_gid: string | null }[] | null) ?? []).filter(
      (l) => l.phone && l.draft_order_gid,
    );
    if (!leads.length) continue;

    const cartByGid = new Map<string, { createdAt: string | null; items: CartProductRef[] }>();
    for (const gids of chunkIds([...new Set(leads.map((l) => l.draft_order_gid as string))], 100)) {
      const { data } = await admin
        .from("draft_orders")
        .select("draft_order_gid, created_at, line_items")
        .eq("store_id", storeId)
        .in("draft_order_gid", gids);
      for (const d of (data as { draft_order_gid: string; created_at: string | null; line_items: CartProductRef[] | null }[] | null) ?? []) {
        cartByGid.set(d.draft_order_gid, { createdAt: d.created_at, items: d.line_items ?? [] });
      }
    }

    const leadPhones = [...new Set(leads.map((l) => l.phone))];
    type OrderRef = {
      id: string;
      name: string | null;
      customer_phone: string;
      created_at: string | null;
      cancelled_at: string | null;
      line_items: CartProductRef[] | null;
    };
    const ordersByPhone = new Map<string, OrderRef[]>();
    {
      const { data } = await admin
        .from("orders")
        .select("id, name, customer_phone, created_at, cancelled_at, line_items")
        .eq("store_id", storeId)
        .in("customer_phone", leadPhones)
        .is("cancelled_at", null);
      for (const o of (data as OrderRef[] | null) ?? []) {
        const list = ordersByPhone.get(o.customer_phone) ?? [];
        list.push(o);
        ordersByPhone.set(o.customer_phone, list);
      }
    }
    const dispositionAt = await lastDispositionAtByPhone(admin, storeId, leadPhones);

    for (const lead of leads) {
      const cart = cartByGid.get(lead.draft_order_gid as string);
      if (!cart) continue;
      // El PRIMER pedido que cierra el carrito: es el que lo convirtió.
      const order = (ordersByPhone.get(lead.phone) ?? [])
        .filter((o) => orderClosesCart(cart, o))
        .sort((a, b) => Date.parse(a.created_at ?? "") - Date.parse(b.created_at ?? ""))[0];
      if (!order) continue;
      if (!eventOverridesDisposition(order.created_at, dispositionAt.get(lead.phone))) continue;

      // Guarda en el propio update: si entre la lectura y aquí la asesora lo
      // gestionó o ya lo ganó otro camino, no se pisa.
      const { data: updated } = await admin
        .from("leads")
        .update({
          status: "ya_tiene_pedido",
          category: "won",
          needs_attention: false,
          has_order: true,
          order_id: order.id,
          // Sale de TODAS las listas de llamada: Seguimientos lista por fecha
          // sin mirar la categoría.
          next_followup_at: null,
        })
        .eq("id", lead.id)
        .in("category", ["open", "hot"])
        .select("id");
      if (!((updated as { id: string }[] | null) ?? []).length) continue;
      await admin.from("lead_calls").insert({
        lead_id: lead.id,
        store_id: storeId,
        vendedora: null,
        kind: "system",
        new_status: "ya_tiene_pedido",
        note: `La clienta hizo el pedido${order.name ? ` ${order.name}` : ""} con un producto del carrito: sale de la cola.`,
      });
      closed += 1;
    }
  }
  return closed;
}

// ---------------------------------------------------------------------------
// Draft orders (Releasit COD carts) → leads. Mirrors linkOrdersToLeads.
// ---------------------------------------------------------------------------

/** First-3-titles cart summary, matching the WhatsApp parser's format. */
/**
 * El handle del producto del carrito, cuando el carrito habla de UNO solo.
 *
 * Con varios productos distintos devuelve null a propósito: el filtro agrupa
 * por UN producto, y elegir uno de tres sería decir que el lead quiere ese
 * —cuando lo que se sabe es que quiere tres—. `cart_summary` los sigue
 * nombrando a todos para quien llama; lo que no se hace es fingir que hay una
 * respuesta única donde no la hay.
 */
export function cartProductHandle(items: readonly OrderLineItem[]): string | null {
  if (!items.length || items.some(it => !it.product_handle?.trim())) return null;
  const handles = new Set(
    items
      .map((it) => (it.product_handle ?? "").trim().toLowerCase())
      .filter(Boolean),
  );
  return handles.size === 1 ? [...handles][0]! : null;
}

function draftCartSummary(items: OrderLineItem[]): string | null {
  const titles = items
    .map((it) => String(it.title ?? "").replace(/\s*\(.*$/, "").trim())
    .filter(Boolean);
  if (!titles.length) return null;
  return titles.slice(0, 3).join(", ") + (titles.length > 3 ? ` +${titles.length - 3}` : "");
}

/** Upsert a lead, dropping the 0013-only columns and retrying if the migration
 *  isn't applied yet (mirrors the wa_phone_number_id resilience above). */
async function upsertLeadResilient(admin: SupabaseClient, row: any): Promise<void> {
  const { error } = await admin.from("leads").upsert(row, { onConflict: "store_id,phone" });
  if (!error) return;
  let dropped = false;
  for (const c of ["draft_order_name", "draft_order_status", "draft_order_url", "province", "region", "referencia", "address1", "ship_name", "cart_count_48h"]) {
    if (c in row) {
      delete row[c];
      dropped = true;
    }
  }
  if (dropped) await admin.from("leads").upsert(row, { onConflict: "store_id,phone" });
}

/** Ventana de «armó varios carritos» (cart_count_48h, 0207). */
const CART_COUNT_WINDOW_MS = 48 * 3_600_000;

/**
 * Cuántos carritos cayeron en las 48 h que terminan en `cartAt`, incluido él.
 *
 * Nunca devuelve menos de 1: el carrito de la fila existe aunque la consulta no
 * lo haya traído (un fallo, o la base todavía sin él). Instantes con
 * `Date.parse`, no como texto: Shopify y la base escriben la zona distinto.
 * Puro.
 */
export function cartsInWindow(cartAt: string | null | undefined, cartTimes: readonly string[]): number {
  const end = Date.parse(cartAt ?? "");
  if (!Number.isFinite(end)) return 1;
  const start = end - CART_COUNT_WINDOW_MS;
  const n = cartTimes.filter((t) => {
    const at = Date.parse(t);
    return Number.isFinite(at) && at >= start && at <= end;
  }).length;
  return Math.max(1, n);
}

/** OPEN/INVOICE_SENT draft → ensure a callable "cart" lead. Creates it if new;
 *  `reopen` reactivates an existing WON lead whose new cart post-dates its order
 *  (a repeat customer) back to an actionable state. Otherwise an existing lead's
 *  disposition/won state is left untouched (only cart fields refreshed). */
async function upsertDraftCartLead(
  admin: SupabaseClient,
  storeId: string,
  d: DraftOrderRow,
  exists: boolean,
  reopen: CartReopen = false,
  fillSource = false,
  cartCount = 1,
): Promise<void> {
  const qty = d.line_items.reduce((s, li) => s + (Number(li.quantity) || 0), 0);
  const seen = d.updated_at ?? d.created_at; // the cart's activity time
  const row: any = {
    store_id: storeId,
    phone: d.customer_phone,
    draft_order_gid: d.draft_order_gid,
    draft_order_name: d.name,
    draft_order_status: d.status,
    draft_order_url: d.invoice_url,
    cart_value: d.total_amount,
    cart_item_count: qty > 0 ? qty : 1, // >0 so leadSegment() → "carrito"
    cart_summary: draftCartSummary(d.line_items),
    cart_product_handle: cartProductHandle(d.line_items),
    cart_count_48h: cartCount,
    district: d.district,
    province: d.province,
    region: d.region,
    referencia: d.referencia,
    address1: d.address1,
    ship_name: d.customer_name, // shipping recipient (may differ from lead.name)
  };
  // Status/source/identity ONLY for a brand-new lead — never touch an existing
  // lead's disposition or won state (parity with nextLeadState's manual guard).
  if (!exists) {
    row.status = "nuevo";
    row.category = "open";
    row.needs_attention = false;
    row.source = COD_CART_SOURCE;
    if (d.customer_name) row.name = d.customer_name;
    if (d.created_at) row.first_seen_at = d.created_at;
    if (seen) row.last_interaction_at = seen;
  } else if (reopen) {
    // Recompra, sobra de una orden cancelada, lead auto-archivado, o uno que
    // trabajamos sin lograr contactar: un carrito abierto fresco lo vuelve a
    // poner como llamable. Atribuye a "carrito" si no tenía fuente.
    row.status = "nuevo";
    row.category = "open";
    // La marca de atención SOLO se apaga en los reabiertos con desenlace. Un lead
    // que seguía en cola puede estar en "Atender ahora" por una ola o una
    // respuesta nueva, y apagarla lo degradaría de la cola urgente a una menos
    // urgente — justo al revés de lo que pretende reabrirlo. (En won/lost la
    // marca ya viene apagada: el archivador solo archiva lo que no la tiene.)
    if (reopen === "resuelto") row.needs_attention = false;
    if (fillSource) row.source = COD_CART_SOURCE;
  }
  await upsertLeadResilient(admin, row);

  // A fresh cart is a fresh signal of interest → advance the staleness clock so a
  // new cart on an EXISTING lead isn't auto-archived (archiveStaleLeads keys on
  // last_interaction_at). Advance-only (`.lt`): never regress a newer WhatsApp
  // interaction; a null clock isn't archived anyway. New leads already set it above.
  if (exists && seen && d.customer_phone) {
    await admin
      .from("leads")
      .update({ last_interaction_at: seen })
      .eq("store_id", storeId)
      .eq("phone", d.customer_phone)
      .lt("last_interaction_at", seen);
  }
}

// ───────────────────── Búsquedas abandonadas (Shopify Flow) ─────────────────
// Web-only source: an identified visitor who viewed a product page and left
// (Shopify Flow "customer left online store"). No cart, no chat — the weakest
// intent. Mirrors the cod_cart web-only lead, but NEVER overwrites an existing
// lead (lowest precedence): a plain insert + unique(store_id,phone) guarantees
// we only CREATE, never downgrade a WhatsApp/cart/campaign lead.

export interface BrowseLeadSeed {
  phone: string;
  name: string | null;
  email: string | null;
  cart_summary: string | null; // product(s) viewed/added, for advisor context
  /** Handle del producto mirado, si el Flow lo manda. Null si no: no se deriva. */
  cart_product_handle: string | null;
  cart_item_count: number | null; // only when products were actually added → "carrito"
  district: string | null; // from customer.defaultAddress, if the Flow sends it
  province: string | null;
  referencia: string | null;
  first_seen_at: string | null;
  last_interaction_at: string | null;
}

function flowStr(v: any): string | null {
  if (v == null) return null;
  const t = String(v).trim();
  return t || null;
}

/**
 * El handle del producto que la clienta miraba, SI el Flow lo manda.
 *
 * Shopify Flow arma su propio payload y hoy solo veníamos leyendo
 * `productTitle`. Se aceptan las formas en las que puede llegar el handle, y si
 * no viene ninguna se devuelve null: el lead se queda sin producto, que es la
 * verdad. Derivarlo del título —quitar tildes, cambiar espacios por guiones—
 * daría un handle plausible y falso, que se junta con el balde equivocado sin
 * que nadie lo note.
 *
 * OJO: si el Flow no envía el campo, hay que añadirlo a la plantilla en
 * Shopify. Este código lo lee en cuanto empiece a llegar; no hace falta tocarlo.
 */
function browseProductHandle(items: any[]): string | null {
  const handles = new Set(
    (Array.isArray(items) ? items : [])
      .map((it) =>
        String(it?.productHandle ?? it?.handle ?? it?.product?.handle ?? "")
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  // Con varios productos distintos, ninguno: elegir uno sería decir que quiere
  // ese cuando lo que se sabe es que miró tres.
  return handles.size === 1 ? [...handles][0]! : null;
}

function browseProductSummary(items: any[]): string | null {
  const titles = (Array.isArray(items) ? items : [])
    .map((it) => flowStr(it?.productTitle))
    .filter((t): t is string => !!t);
  if (!titles.length) return null;
  return titles.slice(0, 3).join(", ") + (titles.length > 3 ? ` +${titles.length - 3}` : "");
}

/** Map a Shopify Flow `abandoned_browse` payload → lead fields. Returns null when
 *  there's no usable phone (an anonymous browse can't be a callable lead). Pure.
 *  Classification falls out of the fields: products added → cart_item_count ⇒
 *  "carrito"; a district ⇒ "distrito"; otherwise "frío" (product still shown). */
export function browseLeadSeed(body: any): BrowseLeadSeed | null {
  const rawPhone = body?.customer?.phone ?? body?.customer?.defaultPhoneNumber?.phoneNumber ?? null;
  const phone = normalizePhone(rawPhone);
  if (!phone) return null;

  const added = Array.isArray(body?.productsAddedToCart) ? body.productsAddedToCart : [];
  const viewed = Array.isArray(body?.productsViewed) ? body.productsViewed : [];
  const hasCart = added.length > 0;
  const qty = added.reduce((s: number, it: any) => s + (Number(it?.quantity) || 0), 0);
  const addr = body?.customer?.defaultAddress ?? body?.customer?.address ?? null;
  const sentAt = flowStr(body?.sentAt);

  return {
    phone,
    name: flowStr(body?.customer?.name),
    email: flowStr(body?.customer?.email),
    cart_summary: browseProductSummary(hasCart ? added : viewed),
    cart_product_handle: browseProductHandle(hasCart ? added : viewed),
    cart_item_count: hasCart ? (qty > 0 ? qty : added.length) : null,
    district: flowStr(addr?.city),
    province: flowStr(addr?.province),
    referencia: flowStr(addr?.address1),
    first_seen_at: sentAt,
    last_interaction_at: sentAt,
  };
}

/** Insert a lead, tolerating a not-yet-applied 0013 migration (drop optional
 *  columns and retry). Returns "exists" on a unique (store_id, phone) clash —
 *  a lead already owns this phone, so we leave it untouched. */
async function insertLeadResilient(admin: SupabaseClient, row: any): Promise<"ok" | "exists"> {
  const ins = await admin.from("leads").insert(row);
  if (!ins.error) return "ok";
  if ((ins.error as any).code === "23505") return "exists";
  let dropped = false;
  for (const c of ["province", "region", "referencia"]) {
    if (c in row) {
      delete row[c];
      dropped = true;
    }
  }
  if (!dropped) throw new Error(`insertLead: ${ins.error.message}`);
  const retry = await admin.from("leads").insert(row);
  if (!retry.error) return "ok";
  if ((retry.error as any).code === "23505") return "exists";
  throw new Error(`insertLead: ${retry.error.message}`);
}

/** Ingest a Shopify Flow "abandoned browse" event → a NEW lead (source
 *  abandoned_browse), created only if no lead exists for that phone. Idempotent
 *  on the abandonment id (webhook_events). */
export async function processBrowseAbandonment(
  admin: SupabaseClient,
  storeId: string,
  body: any,
  creds?: StoreCreds | null,
  sendTemplate: typeof sendWhatsappTemplate = sendWhatsappTemplate,
): Promise<{ status: "ok" | "duplicate" }> {
  const abandonmentId = body?.abandonment?.id != null ? String(body.abandonment.id) : null;
  const webhookId =
    abandonmentId ?? createHash("sha256").update(JSON.stringify(body ?? {}), "utf8").digest("hex");

  const { error: insErr } = await admin.from("webhook_events").insert({
    store_id: storeId,
    topic: "flow/abandoned_browse",
    shopify_id: abandonmentId,
    webhook_id: webhookId,
    processed: false,
  });
  if (insErr) {
    if ((insErr as any).code === "23505") return { status: "duplicate" };
    throw new Error(`webhook_events insert: ${insErr.message}`);
  }

  const seed = browseLeadSeed(body);
  let created: "ok" | "exists" | null = null;
  if (seed) {
    created = await insertLeadResilient(admin, {
      store_id: storeId,
      phone: seed.phone,
      source: BROWSE_SOURCE,
      status: "nuevo",
      category: "open",
      needs_attention: false,
      name: seed.name,
      email: seed.email,
      cart_summary: seed.cart_summary,
      cart_product_handle: seed.cart_product_handle,
      cart_item_count: seed.cart_item_count,
      district: seed.district,
      province: seed.province,
      referencia: seed.referencia,
      first_seen_at: seed.first_seen_at,
      last_interaction_at: seed.last_interaction_at,
    });
  }

  await admin
    .from("webhook_events")
    .update({ processed: true })
    .match({ store_id: storeId, webhook_id: webhookId });

  // Cold re-engagement: fire the Meta-approved WhatsApp template to a *brand-new*
  // browse lead only (never to a phone that already had a lead → no spam; if the
  // customer replies, the Kapso bot on the store's number takes over). Gated
  // per-store and needs both template variables (name {{1}} + product {{2}}).
  // Best-effort: any send/log failure must never 500 the webhook (Flow retries
  // on non-2xx, which would duplicate the lead).
  if (
    created === "ok" &&
    seed &&
    creds?.browse_template_enabled &&
    creds.browse_template_name &&
    creds.kapso_api_key &&
    creds.whatsapp_phone_number_id &&
    seed.name &&
    seed.cart_summary
  ) {
    try {
      const send = await sendTemplate(
        { apiKey: creds.kapso_api_key },
        {
          phoneNumberId: creds.whatsapp_phone_number_id,
          to: seed.phone,
          templateName: creds.browse_template_name,
          language: creds.browse_template_language ?? "es",
          bodyParams: [seed.name, seed.cart_summary],
        },
      );
      const { data: lead } = await admin
        .from("leads")
        .select("id")
        .eq("store_id", storeId)
        .eq("phone", seed.phone)
        .maybeSingle();
      if (lead?.id) {
        await admin.from("lead_calls").insert({
          lead_id: lead.id,
          store_id: storeId,
          kind: "system",
          vendedora: null,
          note: send.ok
            ? `📤 WhatsApp: plantilla «${creds.browse_template_name}» enviada`
            : `⚠️ WhatsApp: falló envío de «${creds.browse_template_name}» (${send.error})`,
        });
      }
    } catch {
      /* best-effort — never break the webhook ack */
    }
  }

  return { status: "ok" };
}

// ───────────────────── Recuperación de clientes (winback 60d) ────────────────
// A Shopify Flow (order created → wait 60 days → condition: no new order) posts
// the lapsed customer here with source "winback". This is a pure SEND: the
// Meta-approved template (coupon + store-link button) goes out and NO lead is
// created — these are past customers, not queue work; if one replies, the
// normal Kapso inbound ingestion creates/updates the lead as usual.

export interface WinbackSeed {
  phone: string;
  name: string | null; // template {{1}}
  customerId: string | null;
  orderId: string | null; // the order whose 60-day wait triggered this cycle
}

/** Map a Shopify Flow `winback` payload → send fields. Returns null when
 *  there's no usable phone (nothing to send to). Pure. */
export function winbackSeed(body: any): WinbackSeed | null {
  const rawPhone = body?.customer?.phone ?? body?.customer?.defaultPhoneNumber?.phoneNumber ?? null;
  const phone = normalizePhone(rawPhone);
  if (!phone) return null;
  return {
    phone,
    name: flowStr(body?.customer?.name) ?? flowStr(body?.customer?.firstName),
    customerId: body?.customer?.id != null ? String(body.customer.id) : null,
    orderId: body?.order?.id != null ? String(body.order.id) : null,
  };
}

/**
 * ¿El lead de ese teléfono pidió no ser contactado (MOM §33)? Devuelve el
 * motivo para `webhook_events.error`, o null si se puede enviar.
 *
 * El winback no crea leads, pero si la persona ya es lead y le dijo al agente
 * de voz «no me contacten», una plantilla de marketing es justo lo que pidió no
 * recibir. Si la lectura falla no se envía (cerrado): este envío no se
 * reintenta, pero escribirle a quien lo prohibió es peor que perder un cupón.
 * Pre-0247 (sin la columna) nadie pudo pedirlo todavía, así que se envía.
 */
async function winbackOptOut(admin: SupabaseClient, storeId: string, phone: string): Promise<string | null> {
  const unread = "Omitido: no se pudo leer si pidió no ser contactado";
  try {
    const { data, error } = await admin
      .from("leads")
      .select("contact_opt_out_at")
      .eq("store_id", storeId)
      .eq("phone", phone)
      .maybeSingle();
    if (error) return /contact_opt_out_at/i.test(error.message) ? null : unread;
    return (data as { contact_opt_out_at?: string | null } | null)?.contact_opt_out_at
      ? "Omitido: pidió no ser contactado (agente de voz)"
      : null;
  } catch {
    return unread; // el webhook nunca responde 500 por esto
  }
}

/** Ingest a Shopify Flow "winback" event → send the re-engagement template.
 *  Idempotent per order cycle (`winback-<orderId>`): Flow retries dedupe, but a
 *  customer who buys again and lapses again re-enters with a NEW order id and
 *  gets the next cycle's message — intended. */
export async function processWinback(
  admin: SupabaseClient,
  storeId: string,
  body: any,
  creds?: StoreCreds | null,
  sendTemplate: typeof sendWhatsappTemplate = sendWhatsappTemplate,
): Promise<{ status: "ok" | "duplicate" }> {
  const seed = winbackSeed(body);
  const webhookId = seed?.orderId
    ? `winback-${seed.orderId}`
    : "winback-" + createHash("sha256").update(JSON.stringify(body ?? {}), "utf8").digest("hex").slice(0, 40);

  const { error: insErr } = await admin.from("webhook_events").insert({
    store_id: storeId,
    topic: "flow/winback",
    shopify_id: seed?.customerId ?? null,
    webhook_id: webhookId,
    processed: false,
  });
  if (insErr) {
    if ((insErr as any).code === "23505") return { status: "duplicate" };
    throw new Error(`webhook_events insert: ${insErr.message}`);
  }

  // Gated send: per-store opt-in + Kapso creds + a phone and a name (the
  // template's {{1}}). Winback has no lead to surface problems on, so the
  // outcome of a skip/failure is recorded in webhook_events.error (visible in
  // the Settings webhook log) — a silent no-send is undebuggable. Best-effort:
  // a send/log failure must never 500 the webhook.
  let outcome: string | null = null;
  if (!seed) outcome = "Omitido: el payload no trae un teléfono utilizable";
  else if (!seed.name) outcome = "Omitido: el cliente no tiene nombre para {{1}}";
  else if (!creds?.winback_template_enabled) outcome = "Omitido: envío deshabilitado en Ajustes";
  else if (!creds.winback_template_name) outcome = "Omitido: falta el nombre de la plantilla en Ajustes";
  else if (!creds.kapso_api_key || !creds.whatsapp_phone_number_id)
    outcome = "Omitido: faltan credenciales de Kapso (API key / número)";
  else {
    // Pidió no ser contactado (o no se pudo saber): `outcome` ya dice por qué.
    outcome = await winbackOptOut(admin, storeId, seed.phone);
    if (!outcome) {
      try {
        const send = await sendTemplate(
          { apiKey: creds.kapso_api_key },
          {
            phoneNumberId: creds.whatsapp_phone_number_id,
            to: seed.phone,
            templateName: creds.winback_template_name,
            language: creds.winback_template_language ?? "es",
            bodyParams: [seed.name],
          },
        );
        if (!send.ok) outcome = `Falló el envío de «${creds.winback_template_name}»: ${send.error}`;
        // Record the send so a later order can be attributed to "recuperación 60d"
        // (order used a winback coupon AND got the template ≤30 días antes). Only
        // successful sends count. Best-effort: a missing winback_sends table (0030
        // not applied yet) must not break the webhook — swallow and move on.
        if (send.ok) {
          try {
            await admin.from("winback_sends").insert({
              store_id: storeId,
              phone: seed.phone,
              template_name: creds.winback_template_name,
              order_gid: seed.orderId ? `gid://shopify/Order/${seed.orderId}` : null,
            });
          } catch {
            /* table may not exist pre-0030 — attribution just misses this send */
          }
        }
        // Log on the phone's lead IF one exists (winback never creates leads).
        const { data: lead } = await admin
          .from("leads")
          .select("id")
          .eq("store_id", storeId)
          .eq("phone", seed.phone)
          .maybeSingle();
        if (lead?.id) {
          await admin.from("lead_calls").insert({
            lead_id: lead.id,
            store_id: storeId,
            kind: "system",
            vendedora: null,
            note: send.ok
              ? `📤 WhatsApp: plantilla «${creds.winback_template_name}» enviada (recuperación 60 días)`
              : `⚠️ WhatsApp: falló envío de «${creds.winback_template_name}» (${send.error})`,
          });
        }
      } catch (e) {
        outcome = `Error en el envío: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }

  await admin
    .from("webhook_events")
    .update({ processed: true, error: outcome })
    .match({ store_id: storeId, webhook_id: webhookId });

  return { status: "ok" };
}

// ───────────────────── Drip de seguimiento (no contesta) ─────────────────────
// Plantillas de WhatsApp a leads que NO contestan (no_responde/buzon/cuelga) —
// y solo a esos: "contactados" ya tiene conversación humana, "sin llamar" aún
// no fue tocado (sería mentir con "no logramos ubicarte") y "sin stock" no
// tiene novedad que ofrecer. Corre dentro del cron de sync, gateado por tienda.

/** Estados que reciben drip: la asesora llamó y nadie contestó. */
export const DRIP_STATUSES = ["no_responde", "buzon", "cuelga"] as const;
/** Máximo de toques automáticos por lead (después, que decida la asesora). */
export const DRIP_MAX_TOUCHES = 2;
/** Horas de silencio tras la última actividad antes del primer toque. */
export const DRIP_FIRST_TOUCH_HOURS = 6;
/** Horas entre el toque 1 y el toque 2. */
export const DRIP_SECOND_TOUCH_HOURS = 24;
/** Ventana horaria local (tienda) en la que se permite enviar: [inicio, fin). */
export const DRIP_HOUR_START = 9;
export const DRIP_HOUR_END = 20;
/** Tope de envíos por tienda por corrida del cron (drena de a pocos). */
export const DRIP_BATCH_CAP = 25;

export interface DripLead {
  id: string;
  phone: string;
  /** Número de la tienda por el que escribió el cliente (0012) — el drip envía
   *  por ESE número (fallback: el default de la tienda). */
  wa_phone_number_id?: string | null;
  name: string | null;
  status: string;
  needs_attention: boolean;
  next_followup_at: string | null;
  last_interaction_at: string | null;
  last_inbound_at: string | null;
  drip_touches: number | null;
  last_drip_at: string | null;
  cart_item_count?: number | null; // señal de carrito — solo para PRIORIZAR
  draft_order_gid?: string | null;
  attention_waves?: number | null; // >0 = la atención vino de una OLA de reencolado
  /** Pidió no ser contactado (0247, MOM §33). Pre-0247 no viene. */
  contact_opt_out_at?: string | null;
}

/** ¿El lead tiene carrito? (mismo criterio que leadSegment / las olas). */
export function dripHasCart(l: Pick<DripLead, "cart_item_count" | "draft_order_gid">): boolean {
  return (l.cart_item_count ?? 0) > 0 || (l.draft_order_gid ?? "").length > 0;
}

/**
 * Por qué un lead NO recibe drip ahora (null = elegible). Pure — es LA regla
 * del drip, el fetch solo pre-filtra en SQL lo barato. Guardas, en orden:
 * pidió no ser contactado (`contact_opt_out_at`, MOM §33); status fuera de
 * nr/buzón/cuelga; CARRITO cuando la secuencia de carritos lo
 * gestiona (`cartSeqOwnsCarts` — el carrito recibe carrito_abandonado, no el
 * genérico: sin esto le llegarían las dos plantillas); atención pendiente
 * (respondió o venció un seguimiento → lo ve la asesora, no el bot); agenda
 * manual (next_followup_at manda); tope de toques; sin nombre (la plantilla
 * lleva {{1}}); actividad hace <6h (llamada, mensaje o lo que sea — el silencio
 * aún no es silencio); toque 2 antes de 24h del toque 1; o el cliente escribió
 * DESPUÉS del último drip (last_inbound_at > last_drip_at ⇒ ya no es "no
 * contesta").
 */
/** Horas de silencio del CLIENTE exigidas para que el drip pise un lead cuya
 *  atención viene de una ola (si escribió hace poco, que lo vea la asesora). */
export const DRIP_WAVE_INBOUND_QUIET_HOURS = 48;

/** La atención prendida normalmente FRENA el drip (el cliente respondió o hay
 *  algo que debe ver la asesora). Excepción: si la atención vino de una OLA de
 *  reencolado (attention_waves > 0) y el cliente no escribe hace ≥48h, ola y
 *  drip corren EN PARALELO — la ola pide la llamada, el drip escribe. Ese es el
 *  diseño de dos canales: sin esta excepción, la ola inicial bloqueaba al drip
 *  justo sobre su audiencia principal. (Los seguimientos vencidos no llegan
 *  aquí: los frena el guard de agenda, que mira next_followup_at.) */
function waveOverridesAttention(l: DripLead, nowMs: number): boolean {
  if ((l.attention_waves ?? 0) <= 0) return false;
  if (!l.last_inbound_at) return true;
  return nowMs - Date.parse(l.last_inbound_at) >= DRIP_WAVE_INBOUND_QUIET_HOURS * 3_600_000;
}

export function dripSkipReason(l: DripLead, nowMs: number, cartSeqOwnsCarts = false): string | null {
  // Primero que todo: quien pidió no ser contactado (se lo dijo al agente de
  // voz de leads, MOM §33) no recibe plantillas, esté en el estado que esté.
  if (l.contact_opt_out_at) return "no_contactar";
  if (!(DRIP_STATUSES as readonly string[]).includes(l.status)) return "status";
  // La secuencia de carritos (carrito_abandonado_1/2) es dueña de los carritos
  // cuando está activa: el drip genérico les cede el turno para no mandar dos
  // plantillas de marketing al mismo cliente (riesgo de calidad ante Meta). El
  // genérico queda para los NO-carrito (Frío/Conversó/Distrito).
  if (cartSeqOwnsCarts && dripHasCart(l)) return "carrito_secuencia";
  if (l.needs_attention && !waveOverridesAttention(l, nowMs)) return "atencion";
  if (l.next_followup_at) return "agendado";
  if ((l.drip_touches ?? 0) >= DRIP_MAX_TOUCHES) return "tope";
  if (!l.name) return "sin_nombre";
  const lastAct = l.last_interaction_at ? Date.parse(l.last_interaction_at) : NaN;
  if (!Number.isFinite(lastAct) || nowMs - lastAct < DRIP_FIRST_TOUCH_HOURS * 3_600_000) return "reciente";
  if (l.last_drip_at) {
    if (nowMs - Date.parse(l.last_drip_at) < DRIP_SECOND_TOUCH_HOURS * 3_600_000) return "espera_toque2";
    if (l.last_inbound_at && l.last_inbound_at > l.last_drip_at) return "respondio";
  }
  return null;
}

/** ¿Estamos en horario de envío (9–20) en la zona de la tienda? Pure. */
export function dripWithinHours(nowIso: string, tz: string): boolean {
  const h = tzParts(nowIso, tz).hour;
  return h >= DRIP_HOUR_START && h < DRIP_HOUR_END;
}

export interface DripReport {
  sent: number;
  failed: number;
  skipped: number; // candidatos SQL descartados por la regla fina (incl. sin nombre / sin número)
}

/** Códigos de Meta que significan "tope de mensajería / rate limit": 80007
 *  throughput, 130429 rate limit del Cloud API, 131048 spam rate limit,
 *  131056 pair rate limit. El límite es del NÚMERO o de la cuenta — no del
 *  destinatario — así que seguir martillando el lote solo suma rechazos. */
export const TIER_LIMIT_CODES = [80007, 130429, 131048, 131056] as const;

export function isTierLimitError(code: number | undefined, msg: string | null | undefined): boolean {
  if (code !== undefined && (TIER_LIMIT_CODES as readonly number[]).includes(code)) return true;
  return !!msg && /rate limit|messaging limit|limit (hit|reached)|too many messages/i.test(msg);
}

/** Limpia un parámetro de plantilla para Meta: colapsa saltos de línea y
 *  espacios múltiples (Meta rechaza newlines y 4+ espacios seguidos con
 *  `#132018 issue with the parameters`) y lo recorta a un largo sano — los
 *  params de cuerpo topan ~1024, pero 120 basta para nombre/producto/precio/
 *  dirección y evita textos gigantes que también gatillan el rechazo. */
export function sanitizeTemplateParam(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** WhatsApp de Perú válido para envío: código país 51 + 9 dígitos de móvil. Un
 *  número malformado (dígitos de menos, prefijo raro) va a la nada — se salta
 *  SIN gastar toque en vez de quemar un envío que Meta acepta pero no entrega. */
export function isSendablePhone(phone: string | null | undefined): boolean {
  return /^51\d{9}$/.test((phone ?? "").trim());
}

/**
 * Un pase del drip para una tienda: selecciona los leads elegibles (SQL grueso
 * + `dripSkipReason` fino), envía la plantilla y registra el toque. Cada envío
 * sale por el número por el que ESCRIBIÓ el cliente (`wa_phone_number_id` —
 * clave en tiendas multinúmero: la plantilla debe llegar al chat que él
 * conoce), con fallback al default de la tienda; sin ninguno de los dos el
 * lead queda fuera del lote sin consumir toque. El toque se CONSUME aunque el
 * envío falle (drip_touches++) para no re-martillar cada 5 min un número que
 * Meta rechaza — el motivo queda en drip_sends.error y en el timeline del
 * lead. Excepción: un tope de mensajería (`isTierLimitError`) corta el lote
 * SIN consumir toques — el límite es de la tienda, no del lead, y mañana se
 * resetea. No toca last_interaction_at (es actividad nuestra, no del cliente:
 * resetearlo alargaría la vida del lead en cola y desordenaría la lista) ni el
 * status (el lead sigue en "En seguimiento"). Pre-0035 nunca llega aquí:
 * getStoreCreds devuelve drip_template_enabled=false sin columnas.
 */
export async function sendSeguimientoDrip(
  admin: SupabaseClient,
  storeId: string,
  creds: StoreCreds,
  sendTemplate: typeof sendWhatsappTemplate = sendWhatsappTemplate,
  nowIso = new Date().toISOString(),
): Promise<DripReport> {
  const report: DripReport = { sent: 0, failed: 0, skipped: 0 };
  if (!creds.drip_template_enabled || !creds.drip_template_name) return report;
  if (!creds.kapso_api_key) return report;
  if (!dripWithinHours(nowIso, creds.timezone || "America/Lima")) return report;

  const nowMs = Date.parse(nowIso);
  const quietSinceIso = new Date(nowMs - DRIP_FIRST_TOUCH_HOURS * 3_600_000).toISOString();
  // Orden de despacho: CARRITOS primero y, dentro de cada grupo, los más
  // recientes primero. Meta raciona los envíos de marketing por niveles y
  // vigila la calidad de la plantilla en sus primeros días (bloqueos/reportes):
  // si algo se topa o se pausa, que lo enviado haya sido la audiencia con más
  // valor y mejor recepción. Los viejos salen igual, al final de la cola.
  const buildSelect = (cols: string) =>
    admin
      .from("leads")
      .select(cols)
      .eq("store_id", storeId)
      .in("status", [...DRIP_STATUSES])
      .is("next_followup_at", null)
      .lt("drip_touches", DRIP_MAX_TOUCHES)
      .lte("last_interaction_at", quietSinceIso)
      .order("cart_item_count", { ascending: false, nullsFirst: false })
      .order("last_interaction_at", { ascending: false })
      .limit(200);
  // needs_attention ya NO se filtra en SQL: el guard fino decide (una atención
  // de OLA no frena el drip; una respuesta del cliente sí).
  const BASE_COLS =
    "id, phone, name, status, needs_attention, next_followup_at, last_interaction_at, last_inbound_at, drip_touches, last_drip_at, cart_item_count, draft_order_gid, wa_phone_number_id";
  // Columnas que pueden no existir todavía. Cada una que la base no conozca se
  // quita y se reintenta:
  //   - attention_waves (0036): sin ella se degrada al comportamiento clásico
  //     (toda atención prendida frena el drip).
  //   - contact_opt_out_at (0247): sin ella nadie pudo pedir todavía que no lo
  //     contacten, así que no hay a quién saltar.
  let optional = ["attention_waves", "contact_opt_out_at"];
  let { data, error } = await buildSelect([BASE_COLS, ...optional].join(", "));
  for (;;) {
    const msg = error?.message.toLowerCase() ?? "";
    const missing = optional.find((c) => msg.includes(c));
    if (!missing) break;
    optional = optional.filter((c) => c !== missing);
    ({ data, error } = await buildSelect([BASE_COLS, ...optional].join(", ")));
  }
  if (error) throw new Error(`drip select: ${error.message}`);

  const rows = (data as DripLead[] | null) ?? [];
  // Con la secuencia de carritos activa, el drip genérico cede los carritos
  // (los toma carrito_abandonado_1/2) y solo cubre los no-carrito.
  const cartSeqOwnsCarts = !!creds.cart_seq_enabled;
  const eligible = rows.filter((l) => dripSkipReason(l, nowMs, cartSeqOwnsCarts) === null);
  // Sin número resoluble (ni el del chat del lead ni default de tienda) o con
  // teléfono destino malformado no hay a dónde enviar: fuera del lote SIN
  // consumir toque (nada se intentó).
  const sendable = eligible.filter(
    (l) => (l.wa_phone_number_id || creds.whatsapp_phone_number_id) && isSendablePhone(l.phone),
  );
  report.skipped = rows.length - sendable.length;
  // Re-afina la prioridad en JS: el orden SQL usa cart_item_count, pero un
  // carrito solo-con-draft (count nulo) también debe adelantarse.
  sendable.sort((a, b) => (dripHasCart(b) ? 1 : 0) - (dripHasCart(a) ? 1 : 0));
  const batch = sendable.slice(0, DRIP_BATCH_CAP);

  for (const l of batch) {
    const touch = (l.drip_touches ?? 0) + 1;
    const pnId = (l.wa_phone_number_id ?? creds.whatsapp_phone_number_id)!;
    let ok = false;
    let err: string | null = null;
    let errCode: number | undefined;
    try {
      const send = await sendTemplate(
        { apiKey: creds.kapso_api_key },
        {
          phoneNumberId: pnId,
          to: l.phone,
          templateName: creds.drip_template_name,
          language: creds.drip_template_language ?? "es",
          bodyParams: [sanitizeTemplateParam(l.name)],
        },
      );
      ok = send.ok;
      if (!send.ok) {
        err = send.error ?? "envío rechazado";
        errCode = send.code;
      }
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }

    // Tope de mensajería de Meta: registra el intento para auditoría pero NO
    // consume el toque (el lead no tuvo la culpa y debe volver a salir cuando
    // el tier se resetee) ni ensucia su timeline, y corta el resto del lote.
    if (!ok && isTierLimitError(errCode, err)) {
      await admin.from("drip_sends").insert({
        store_id: storeId,
        lead_id: l.id,
        phone: l.phone,
        template_name: creds.drip_template_name,
        touch,
        ok: false,
        error: err,
      });
      report.failed += 1;
      break;
    }

    await admin
      .from("leads")
      .update({ drip_touches: touch, last_drip_at: nowIso })
      .eq("id", l.id);
    await admin.from("drip_sends").insert({
      store_id: storeId,
      lead_id: l.id,
      phone: l.phone,
      template_name: creds.drip_template_name,
      touch,
      ok,
      error: err,
    });
    await admin.from("lead_calls").insert({
      lead_id: l.id,
      store_id: storeId,
      kind: "system",
      vendedora: null,
      note: ok
        ? `📤 Drip: plantilla «${creds.drip_template_name}» enviada (toque ${touch}/${DRIP_MAX_TOUCHES})`
        : `⚠️ Drip: falló envío de «${creds.drip_template_name}» (${err})`,
    });
    if (ok) report.sent += 1;
    else report.failed += 1;
  }
  return report;
}

// ─────────────── Reintentos en la misma cola Por llamar (0289) ───────────────
// Se conserva la disposición. El RPC reencola carritos no contactados tras 48 h
// y citas vencidas, con menos de tres llamadas humanas, sin pedidos, sin bajas
// ni reservas vigentes. La 0291 exige una señal real en los últimos 7 días y
// retira reintentos obsoletos. La toma y el historial se escriben atómicamente.
// Nombre exportado conservado para el reporte requeued del sync.
export const ATTENTION_WAVE_MAX = 2;
export const ATTENTION_WAVE_QUIET_HOURS = 48;

export async function flagCartAttentionWaves(admin: SupabaseClient, storeId: string): Promise<number> {
  // 0289: both the eligibility checks and the audit record are committed under
  // the same row lock. A simultaneous call or sync cannot enqueue a stale lead.
  const { data, error } = await admin.rpc("requeue_leads_for_calls", { p_store_id: storeId });
  if (error) throw new Error(`call queue retries (0289): ${error.message}`);
  return Number(data ?? 0);
}

function chunkIds<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** COMPLETED draft → won lead, y SOLO si fue una recuperación real (el draft
 *  estuvo abandonado ≥30 min o la orden trae tag de abandono — isRecoveredDraft)
 *  se captura la orden en `orders` si todavía no estaba, TAL COMO VIENE de
 *  Shopify. Antes se le añadían `kapso`+`cod_recuperado` solo en nuestra copia,
 *  y la siguiente sincronización los borraba: no era un pedido del bot y no
 *  quedaba nada que lo distinguiera. Quién lo cerró lo dice el canal de cierre
 *  (MOM §17.3), no una etiqueta local. Un draft que se completó al instante es
 *  una compra COD normal (EasySell crea y completa un draft por CADA pedido):
 *  NO se etiqueta, NO entra a orders/rollups y NO crea un lead nuevo — solo
 *  marca won un lead que YA existía (el cliente sí compró). Returns the
 *  recovered order's created_at (for the daily-rollup recompute) or null. */
async function linkCompletedDraftToLead(
  admin: SupabaseClient,
  storeId: string,
  d: DraftOrderRow,
  leadExists: boolean,
  shopify?: { domain: string; token: string },
): Promise<string | null> {
  let orderId: string | null = null;
  let recoveredAt: string | null = null;
  let recovered = isRecoveredDraft({ createdAt: d.created_at, completedAt: d.completed_at });
  if (d.order_gid) {
    const numId = extractNumericId(d.order_gid);
    const { data } = await admin
      .from("orders")
      .select("id")
      .eq("store_id", storeId)
      .eq("shopify_order_id", numId)
      .maybeSingle();
    orderId = (data as { id: string } | null)?.id ?? null;
    // Not in our `orders` (the recovered order isn't tag:kapso) → fetch it from
    // Shopify and, ONLY when it's a genuine recovery, capture it so its revenue
    // is attributed. Best-effort: a fetch failure still links the lead below.
    if (!orderId && shopify) {
      try {
        const order = await fetchOrderById({ ...shopify, storeId, orderGid: d.order_gid });
        if (order?.shopify_order_id) {
          recovered = isRecoveredDraft({
            createdAt: d.created_at,
            completedAt: d.completed_at,
            orderTags: order.tags, // el tag de abandono (p.ej. easysell-abandoned-checkout) también prueba la recuperación
          });
          if (recovered) {
            // Sin etiquetas propias y sin pisar una fila que el webhook haya
            // traído mientras tanto: las etiquetas que valen son las de Shopify.
            const { id } = await insertOrderIfAbsent(admin, order as unknown as Record<string, unknown> & { store_id: string; shopify_order_id: string });
            recoveredAt = order.created_at;
            orderId = id;
          }
        }
      } catch {
        /* best-effort */
      }
    }
  }
  // Una compra normal instantánea sin lead previo no genera lead: no hubo gestión
  // ni recuperación que registrar (crearlo solo ensuciaba la cola y los ganados).
  if (!orderId && !leadExists && !recovered) return null;
  await upsertLeadResilient(admin, {
    store_id: storeId,
    phone: d.customer_phone,
    has_order: true,
    order_id: orderId,
    status: "pedido_generado",
    category: "won",
    needs_attention: false,
    draft_order_gid: d.draft_order_gid,
    draft_order_status: "completed",
  });
  return recoveredAt;
}

/**
 * Link a batch of Shopify draft orders to their leads by phone. OPEN carts
 * become callable "cart" leads (created if the phone is new); COMPLETED carts
 * mark the lead won (recovered). Only Releasit COD-form drafts with a phone are
 * linked (isCodFormDraft). Never clobbers a manual disposition or won state.
 */
export async function linkDraftOrdersToLeads(
  admin: SupabaseClient,
  storeId: string,
  drafts: DraftOrderRow[],
  shopify?: { domain: string; token: string },
): Promise<string[]> {
  const eligible = drafts.filter((d) => d.customer_phone && isCodFormDraft(d));
  if (!eligible.length) return [];
  // Woo drafts have an ID/SKU, often no slug. Resolve using this store only.
  // A Woo catalogue failure must not erase a previously verified reference.
  // Abort before any writes; the existing reconciliation retries the cart.
  try {
    const catalogue = await loadLeadProductCatalog(admin, storeId);
    if (!catalogue.length && eligible.some(d => d.platform === "woocommerce")) throw new Error("Empty cart catalogue");
    const resolve = productReferenceResolver(catalogue);
    for (const draft of eligible) {
      const handle = resolve.cart(draft.line_items, draft.platform);
      if (handle) draft.line_items = draft.line_items.map(item => ({ ...item, product_handle: handle }));
      else if (draft.platform === "woocommerce") draft.line_items = draft.line_items.map(item => ({ ...item, product_handle: null }));
    }
  } catch {
    if (eligible.some(d => d.platform === "woocommerce")) throw new Error("No se pudo verificar el catálogo del carrito; se conserva la atribución y se reintentará.");
    // Shopify can still provide its authoritative handles without a lookup.
  }

  // Which phones already have a lead (with its category, to detect a won lead a
  // repeat cart should reopen).
  const phones = [...new Set(eligible.map((d) => d.customer_phone as string))];
  const existingCategory = new Map<string, string>();
  const existingStatus = new Map<string, string>();
  const existingSource = new Map<string, string | null>();
  // LANZAN si no pueden leer (ver selectIn): con un lead que existe tomado por
  // nuevo, upsertDraftCartLead le escribiría estado «nuevo», fuente y nombre
  // encima de su gestión. Nada se pierde: la sincronización de carritos vuelve a
  // recorrer los abiertos en cada pasada, también los que llegaron por webhook.
  const existingRows = await selectIn<{ phone: string; status: string; category: string; source: string | null }>(
    phones,
    (chunk) => admin.from("leads").select("phone, status, category, source").eq("store_id", storeId).in("phone", chunk),
  );
  for (const l of existingRows) {
    existingCategory.set(l.phone, l.category);
    existingStatus.set(l.phone, l.status);
    existingSource.set(l.phone, l.source);
  }

  // Latest won order date per phone → a newer open cart means a repeat purchase.
  const orderCreatedAt = new Map<string, string>();
  const orderRows = await selectIn<{ customer_phone: string | null; created_at: string | null }>(phones, (chunk) =>
    admin
      .from("orders")
      .select("customer_phone, created_at")
      .eq("store_id", storeId)
      .in("customer_phone", chunk)
      .is("cancelled_at", null),
  );
  for (const o of orderRows) {
    if (!o.customer_phone || !o.created_at) continue;
    const prev = orderCreatedAt.get(o.customer_phone);
    if (!prev || o.created_at > prev) orderCreatedAt.set(o.customer_phone, o.created_at);
  }

  // Last manual call disposition per phone → a repeat cart only reopens a won lead
  // when it post-dates the agent's registered result (don't revert a worked lead).
  const dispositionByPhone = await lastDispositionAtByPhone(admin, storeId, phones);
  // Carts created before this are "dead" (past the auto-archive window) — a lost
  // lead only reopens for a cart fresher than this, so it never ping-pongs.
  const staleCutoff = new Date(Date.now() - STALE_LEAD_DAYS * 86_400_000).toISOString();

  // Cuándo armó cada teléfono sus carritos, para contar los de las 48 h que
  // terminan en cada uno (cart_count_48h, 0207). Todos los estados: un carrito
  // completado también es un intento de compra. Una sola consulta por lote.
  const cartTimesByPhone = new Map<string, string[]>();
  {
    const times = eligible.map((d) => Date.parse(d.created_at ?? "")).filter(Number.isFinite);
    if (times.length) {
      const floor = new Date(Math.min(...times) - CART_COUNT_WINDOW_MS).toISOString();
      const rows = await selectIn<{ customer_phone: string | null; created_at: string | null }>(phones, (chunk) =>
        admin
          .from("draft_orders")
          .select("customer_phone, created_at")
          .eq("store_id", storeId)
          .in("customer_phone", chunk)
          .gte("created_at", floor),
      );
      for (const r of rows) {
        if (!r.customer_phone || !r.created_at) continue;
        const list = cartTimesByPhone.get(r.customer_phone) ?? [];
        list.push(r.created_at);
        cartTimesByPhone.set(r.customer_phone, list);
      }
    }
  }

  const recoveredDates: string[] = []; // created_at of newly-captured recovered orders
  const graceMs = DRAFT_GRACE_MINUTES * 60_000;
  for (const d of eligible) {
    if (d.status === "completed") {
      const leadExists = existingCategory.has(d.customer_phone as string);
      const at = await linkCompletedDraftToLead(admin, storeId, d, leadExists, shopify); // a finished sale → won now
      if (at) recoveredDates.push(at);
      continue;
    }
    // OPEN/INVOICE_SENT: hold a brand-new cart for the grace period so we don't
    // call someone who's still checking out. Once it ages past the grace, the next
    // sync (which re-scans the whole window) surfaces it as a callable lead.
    if (d.created_at && Date.now() - new Date(d.created_at).getTime() < graceMs) continue;
    const phone = d.customer_phone as string;
    const category = existingCategory.get(phone);
    const lastDispositionAt = dispositionByPhone.get(phone);
    // Reopen a WON lead when a fresh open cart out-ranks the win — a recompra
    // (cart newer than the order) OR the winning order is no longer active
    // (cancelled/gone, so no `wonAt`) — and the cart post-dates any manual result.
    // Also reopen a LOST lead (usually auto-archived by inactivity) when a genuinely
    // fresh cart arrives — the customer came back — so a new cart never shows under
    // a "Perdido".
    // Y reabrir un lead que SÍ trabajamos pero al que no logramos contactar
    // («no responde», «buzón», «cuelga»): ahí el estado no es un resultado sobre
    // la clienta, es un intento fallido nuestro — y un carrito nuevo lo desmiente.
    const reopen: CartReopen =
      shouldReopenWonCart({
        category,
        status: existingStatus.get(phone),
        draftCreatedAt: d.created_at,
        lastOrderAt: orderCreatedAt.get(phone),
        lastDispositionAt,
      }) ||
      shouldReopenLostCart({ category, draftCreatedAt: d.created_at, lastDispositionAt, staleCutoff })
        ? "resuelto"
        : shouldReopenUnreachedCart({
              category,
              status: existingStatus.get(phone),
              draftCreatedAt: d.created_at,
              lastDispositionAt,
            })
          ? "no_contactado"
          : false;
    // On reopen, attribute the lead to the cart if it has no source yet (a bare lead
    // created by the order link) so it shows under "Carrito" in the Fuente filter.
    const fillSource = reopen && !existingSource.get(phone);
    const cartCount = cartsInWindow(d.created_at, cartTimesByPhone.get(phone) ?? []);
    await upsertDraftCartLead(admin, storeId, d, existingCategory.has(phone), reopen, fillSource, cartCount);
  }
  return recoveredDates;
}

/**
 * Ingest a Kapso WhatsApp conversation webhook (`conversation.ended` /
 * `conversation.inactive` / `conversation.created`) → an abandono lead in real
 * time. A conversation the bot didn't close becomes a "to call" lead; if the
 * phone already has an order it lands as won, and an agent's manual disposition
 * is never overwritten.
 */
export async function ingestConversationEvent(
  admin: SupabaseClient,
  storeId: string,
  body: any,
): Promise<{ ok: boolean; reason?: string }> {
  const conv = body?.conversation ?? body?.data?.conversation ?? null;
  const seed = conv ? conversationToLeadSeed(conv) : null;
  if (!seed) {
    await noteAnomaly(admin, {
      storeId,
      source: "conversation_event",
      reason: "sin_identidad",
      sample: { conversationId: (conv as { id?: unknown } | null)?.id ?? null },
    });
    return { ok: false, reason: "no-identity" };
  }

  // Misma identidad que en applyHandoff (0105). Sin esto, `seed.phone` nulo
  // viajaba a `.eq()` y PostgREST filtraba por la CADENA "null": el lead
  // existente nunca aparecía, `existing` quedaba en null y `nextLeadState` volvía
  // a derivar el estado desde cero — pisando la disposición que la asesora había
  // puesto a mano, que es justo lo que el resto de esta función protege.
  const idCol = seed.phone ? "phone" : "bsuid";
  const idVal = (seed.phone ?? seed.bsuid) as string;

  // Order by phone (non-cancelled) → won linkage. Solo con teléfono: los pedidos
  // de Shopify se indexan por número y no conocen el BSUID.
  const { data: order, error: orderError } = seed.phone
    ? await admin
        .from("orders")
        .select("id")
        .eq("store_id", storeId)
        .eq("customer_phone", seed.phone)
        .is("cancelled_at", null)
        .limit(1)
        .maybeSingle()
    : { data: null, error: null };

  const { data: existing, error: existingError } = await admin
    .from("leads")
    .select("phone, status, handoff_reason, has_order")
    .eq("store_id", storeId)
    .eq(idCol, idVal)
    .maybeSingle();

  // Sin saber si el lead existe ni si compró, nextLeadState lo derivaría desde
  // cero y pisaría su gestión (ver selectIn). No se escribe nada: la
  // sincronización de conversaciones lo vuelve a ver en su próxima pasada.
  if (orderError || existingError) return { ok: false, reason: "read-failed" };

  await upsertLeadFromSeed(admin, storeId, seed, {
    hasOrder: Boolean(order?.id),
    orderId: (order as { id: string } | null)?.id ?? null,
    existing: (existing as ExistingLead | null) ?? null,
  });
  return { ok: true };
}

/** Apply a Kapso handoff webhook → hot lead with the bot's reason/context. */
export async function applyHandoff(
  admin: SupabaseClient,
  storeId: string,
  body: any,
  /** `X-Webhook-Event` tal como llegó. NO se usa para decidir nada — la ruta ya
   *  la decidió `classifyKapsoEvent` — solo para poder nombrar al emisor cuando
   *  el handoff se descarta y el cuerpo no trae con qué. */
  eventHeader?: string | null,
): Promise<{ ok: boolean; reason?: string }> {
  const info: HandoffInfo = parseHandoffPayload(body);
  // TRES formas de emparejar, en orden de fuerza. Se resuelve UNA vez porque
  // esta función toca `leads` tres veces y las tres tienen que apuntar a la
  // MISMA fila: si una filtrara por teléfono y otra por BSUID, un handoff
  // crearía un segundo lead de la misma persona en vez de actualizar el suyo.
  //
  // La tercera —la conversación— la descubrió la superficie de anomalías el día
  // que se encendió: un aviso del watchdog ("esperando respuesta") llegó con
  // `conversationId` pero sin teléfono ni BSUID, y se descartaba. Era un cliente
  // esperando que nunca subía a "Atender ahora", y del lado de Kapso el webhook
  // respondía 200 como si se hubiera entregado.
  //
  // OJO: la conversación solo sirve para ENCONTRAR un lead que ya existe. No se
  // puede crear uno cuya identidad sea la conversación, porque el CHECK
  // `leads_identidad_presente` de la 0105 exige teléfono o BSUID — y con razón:
  // una fila así no se podría contactar ni volver a encontrar.
  //
  // Es un par columna/valor y no un helper que envuelva la consulta porque los
  // tipos del builder de PostgREST son tan profundos que envolverlos hace
  // estallar la inferencia de TypeScript ("type instantiation is excessively deep").
  const idCol = info.phone ? "phone" : info.bsuid ? "bsuid" : "kapso_conversation_id";
  const idVal = info.phone ?? info.bsuid ?? info.conversationId;
  /** ¿Alcanza la identidad para CREAR el lead si no existiera? */
  const canCreate = Boolean(info.phone || info.bsuid);

  if (!idVal) {
    // Ni teléfono, ni BSUID, ni conversación: no hay absolutamente nada con qué
    // encontrar a esta persona.
    await noteAnomaly(admin, {
      storeId,
      source: "handoff",
      reason: "sin_identidad",
      // La forma del cuerpo, no sus valores: es lo único que puede nombrar al
      // emisor cuando el motivo viene vacío. Ver handoffDiscardSample.
      sample: handoffDiscardSample(body, info, eventHeader),
    });
    return { ok: false, reason: "no-identity" };
  }

  const { data: existing, error: existingError } = await admin
    .from("leads")
    .select("status, has_order")
    .eq("store_id", storeId)
    .eq(idCol, idVal)
    .maybeSingle();

  // Un lead que no se pudo leer no es un lead que no existe: tomado por nuevo,
  // el handoff le escribiría «casi cierra» encima de un ganado o de la gestión
  // de una asesora (ver selectIn). Se registra y no se escribe.
  if (existingError) {
    await noteAnomaly(admin, {
      storeId,
      source: "handoff",
      reason: "lectura_fallida",
      sample: { message: existingError.message.slice(0, 200), reason: info.reason },
    });
    return { ok: false, reason: "read-failed" };
  }

  if (!canCreate && !existing) {
    // Se conoce la conversación pero ningún lead la tiene todavía: no hay fila
    // que marcar y no se puede inventar una. Se separa de `sin_identidad` a
    // propósito — este caso se arregla esperando al sync (que creará el lead),
    // aquél no se arregla solo.
    await noteAnomaly(admin, {
      storeId,
      source: "handoff",
      reason: "conversacion_desconocida",
      sample: { conversationId: info.conversationId, reason: info.reason },
    });
    return { ok: false, reason: "unknown-conversation" };
  }

  // El handoff SÍ se aplica —el lead sube a "Atender ahora"—, pero sin motivo la
  // asesora abre el drawer sin saber para qué la llamaron. Todos los emisores
  // conocidos mandan uno: las dos `notify-team` cortan con `if (!reason) return;`
  // y las dos `check-coverage` lo codifican a mano. Así que un motivo vacío
  // significa que hay un campo del cuerpo que todavía no sabemos leer, y las
  // claves de `handoff` son la pista para saber cuál. Se anota sin bloquear.
  if (!info.reason) {
    await noteAnomaly(admin, {
      storeId,
      source: "handoff",
      reason: "sin_motivo",
      sample: handoffDiscardSample(body, info, eventHeader),
    });
  }

  const handoffFields = {
    handoff_reason: info.reason,
    handoff_context: info.context,
    handoff_at: new Date().toISOString(),
  };

  const auto = deriveAutoState({ handoffReason: info.reason ?? undefined, handoffContext: info.context });

  if (existing?.has_order) {
    // Ya ganado: NO se toca status/category (sigue siendo un pedido generado),
    // pero SÍ se marca para atención. Un cliente que YA COMPRÓ y está esperando
    // respuesta necesita atención igual —consulta post-venta, problema con el
    // envío, quiere agregar algo—, y muchas veces es el más importante. Antes
    // esta rama solo guardaba el contexto, así que el handoff quedaba registrado
    // (handoff_at seteado) pero el lead NUNCA aparecía en "Atender ahora": se
    // perdía en silencio.
    await admin
      .from("leads")
      .update({ ...handoffFields, needs_attention: auto.needsAttention })
      .eq("store_id", storeId)
      .eq(idCol, idVal);
    return { ok: true };
  }

  // Un handoff NO debe borrar la disposición que una asesora puso a mano. El lead
  // sube a "Atender ahora" por needs_attention CONSERVANDO su estado; si no, un
  // "Volver a llamar" se degradaría a "casi_cierra" y un "Ya compró en otro lado"
  // (o "Lista negra") se resucitaría como lead caliente. Importa sobre todo con
  // handoffs de alto volumen (el watchdog de "clientes esperando respuesta"),
  // donde cualquier cliente que escribe sin que el bot conteste genera un handoff.
  // EXCEPCIÓN: un handoff de pago/logística (yape_por_verificar) sí manda — es la
  // vía por la que un voucher llega a la pestaña Yape/Shalom.
  // SIN MOTIVO tampoco se reclasifica nada: un handoff sin `reason` no trae
  // ninguna señal, y deriveAutoState devolvería "nuevo"/open — o sea que un POST
  // espurio degradaría a "nuevo" un lead que ya venía trabajado. Pasa de verdad:
  // el notify-team de Aurela postea también en el flujo de voucher, que no manda
  // reason. Un lead que NO existe sí se crea con el estado derivado (nuevo), que
  // es lo correcto.
  const advisorOwns = existing?.status ? statusDef(existing.status)?.source === "manual" : false;
  const keepStatus =
    existing != null && (!info.reason || (advisorOwns && auto.status !== "yape_por_verificar"));
  const row: any = {
    store_id: storeId,
    ...handoffFields,
    ...(keepStatus ? {} : { status: auto.status, category: auto.category }),
    needs_attention: auto.needsAttention,
    last_interaction_at: new Date().toISOString(),
  };
  if (info.name) row.name = info.name;
  // NINGÚN campo de identidad se escribe cuando viene vacío, y esto NO es
  // cosmética: emparejando por conversación, el lead casi siempre YA TIENE
  // teléfono y el payload no lo trae. Un `phone: null` en ese update le borraría
  // el número al lead —dejándolo sin poder llamar y sin poder crear guía— y un
  // `kapso_conversation_id: null` le borraría el hilo al drawer. Escribir un nulo
  // encima de un dato bueno es la forma más cara de "actualizar".
  if (info.phone) row.phone = info.phone;
  if (info.conversationId) row.kapso_conversation_id = info.conversationId;
  // Se escribe la identidad nueva SIEMPRE que venga, no solo cuando falta el
  // teléfono: si un handoff llega antes que el sync, esta es la fila que crea el
  // lead, y sin BSUID el CHECK `leads_identidad_presente` la rechazaría.
  if (info.bsuid) row.bsuid = info.bsuid;
  if (info.username) row.username = info.username;
  if (canCreate) {
    await admin.from("leads").upsert(row, { onConflict: leadUpsertConflictTarget(info) });
  } else {
    // Emparejado por conversación: `existing` está garantizado (si no, ya se
    // habría salido arriba). Va UPDATE y no upsert porque un upsert por
    // `kapso_conversation_id` no tiene restricción única que le sirva de árbitro
    // y PostgREST fallaría con "no unique or exclusion constraint matching".
    await admin.from("leads").update(row).eq("store_id", storeId).eq(idCol, idVal);
  }

  // Activity log entry (system).
  const { data: lead } = await admin
    .from("leads")
    .select("id")
    .eq("store_id", storeId)
    .eq(idCol, idVal)
    .maybeSingle();
  if (lead?.id) {
    await admin.from("lead_calls").insert({
      lead_id: lead.id,
      store_id: storeId,
      kind: "system",
      new_status: keepStatus ? existing!.status : auto.status,
      note: info.context,
    });
  }
  return { ok: true };
}
