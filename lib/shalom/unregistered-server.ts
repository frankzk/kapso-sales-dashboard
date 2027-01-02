// La escritura de «Guías de Shalom» (MOM §12, 0398): de cada lectura completa
// del listado de la cuenta guarda las guías que Kapta no tiene, con sus pedidos
// posibles y su estado en Shalom. Qué es cada una se decide al abrir la página
// (lib/shalom/unregistered-access.ts), con los pedidos de ese momento.
//
// La llaman el cron de Cotejar Shalom, con el listado que ya bajó, y «Leer
// Shalom ahora». Nunca crea, vincula ni anula una guía, ni toca un pedido.
//
// LA CLAVE DE RECOJO no pasa por aquí: se trabaja con `readListingGuide`, que no
// la lee.
//
// SERVER-ONLY: usa el cliente admin y la sesión de Shalom Pro de la tienda.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  collectListingPages,
  guideCodeKey,
  listingFromDate,
  readListingGuide,
  WINDOW_AFTER_DAYS,
  type ShalomListingGuide,
} from "@/lib/shalom/account-match";
import { shalomCheckAnswer } from "@/lib/shalom/check-queue";
import { describeShalomError, SLOW_TIMEOUT_MS } from "@/lib/shalom/client";
import { publicClient, readWithFreshSession, SHALOM_STORE_COLUMNS, type StoreShalom } from "@/lib/shalom/session";
import { TrackQuota } from "@/lib/shalom/track-pace";
import { readShalomTracking, type ShalomTrackingStatus } from "@/lib/shalom/tracking";
import type { ShalomTrackResult } from "@/lib/shalom/types";
import {
  cameBack,
  EXPIRED_STATE,
  matchOrders,
  searchableNames,
  shalomInstant,
  wasSent,
  type MatchableOrder,
  type OrderMatch,
} from "@/lib/shalom/unregistered";

const DAY_MS = 86_400_000;
const CHUNK = 150;
const TRACK_BATCH = 50;
/** La pregunta, y una repetición para lo que Shalom no atendió o no encontró. */
const TRACK_ROUNDS = 2;
/** «Hay mucha demanda… reintentá en unos segundos». */
const TRACK_RETRY_MS = 8_000;
/** Lo que entrega el listado: 200 por página y hasta 20 páginas (MOM §12). */
const PER_PAGE = 200;
const MAX_PAGES = 20;
const PAGE_CONCURRENCY = 3;
/**
 * El borde viejo del listado llega a medias (MOM §12): una guía de esos días que
 * no aparece no prueba que ya no exista. Solo después se da por desaparecida.
 */
const GONE_MARGIN_DAYS = 8;
/** Guías sin DNI ni celular que casen, buscadas por nombre en cada lectura. */
const NAME_LOOKUPS = 60;

/** Un listado de la cuenta, leído entero. */
export interface ShalomListingRead {
  orgId: string;
  /** Las tiendas que comparten la cuenta de Shalom Pro. */
  storeIds: string[];
  /** Desde qué día se pidió (YYYY-MM-DD). */
  desde: string;
  guides: readonly ShalomListingGuide[];
  /**
   * Se comprobó contra las guías de la API que no le falta nada (MOM §12). Solo
   * entonces «no aparece» quiere decir que la borraron en Shalom.
   */
  entero: boolean;
}

export interface UnregisteredReport {
  listado: number;
  sinRegistrar: number;
  anuladas: number;
  conPedido: number;
  registradas: number;
  desaparecidas: number;
  /** Con estado guardado en esta pasada, contando las vencidas. */
  rastreadas: number;
  /** Shalom ya no las encuentra: se crearon y nadie dejó la caja. */
  vencidas: number;
  /** Por qué no se supo el estado de las demás, con cuántas. */
  rechazos: Record<string, number>;
  errores: string[];
}

function newReport(listado: number, errores: string[] = []): UnregisteredReport {
  return { listado, sinRegistrar: 0, anuladas: 0, conPedido: 0, registradas: 0, desaparecidas: 0, rastreadas: 0, vencidas: 0, rechazos: {}, errores };
}

interface ShipmentRow {
  guide_code: string | null;
  delivery_status: string;
  pickup_state: string | null;
  order_id: string | null;
  shalom_ose_id: number | null;
}

interface OrderRow {
  order_id: string;
  order_created_at: string | null;
  customer_name: string | null;
  customer_phone: string | null;
}

interface SavedRow {
  guide_number: string;
  shalom_created_at: string | null;
  shalom_state: string | null;
  dismissed_at: string | null;
}

const ORDER_COLUMNS = "order_id,order_created_at,customer_name,customer_phone";

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** La tienda que representa a la cuenta: siempre la misma, sea cual sea el orden. */
function accountStore(storeIds: readonly string[]): string {
  return [...storeIds].sort()[0]!;
}

/** Las guías del listado que ya están en una salida de Shalom de Kapta. */
async function loadShipments(admin: SupabaseClient, guias: readonly string[]): Promise<Map<string, ShipmentRow>> {
  const out = new Map<string, ShipmentRow>();
  for (const part of chunks([...new Set(guias)])) {
    const { data, error } = await admin
      .from("shipments")
      .select("guide_code,delivery_status,pickup_state,order_id,shalom_ose_id")
      .eq("courier", "shalom")
      .in("guide_code", part);
    if (error) throw new Error(`guías de Kapta: ${error.message}`);
    for (const s of (data ?? []) as ShipmentRow[]) if (s.guide_code) out.set(guideCodeKey(s.guide_code), s);
  }
  return out;
}

/**
 * Los pedidos de la cuenta con el DNI, el celular o —si no hay ninguno de los
 * dos— dos nombres del destinatario de alguna de estas guías.
 */
async function loadPossibleOrders(
  admin: SupabaseClient,
  storeIds: string[],
  guides: readonly ShalomListingGuide[],
  sinceIso: string,
): Promise<Map<string, OrderMatch[]>> {
  const rows = new Map<string, OrderRow>();
  const docs = new Map<string, string>();
  const keep = (data: unknown) => {
    for (const o of (data ?? []) as OrderRow[]) rows.set(o.order_id, o);
  };

  const documents = [...new Set(guides.map((g) => g.document).filter((d): d is string => Boolean(d)))];
  const byDoc: string[] = [];
  for (const part of chunks(documents)) {
    const { data, error } = await admin
      .from("shalom_order_drafts")
      .select("order_id,document")
      .in("store_id", storeIds)
      .in("document", part)
      .limit(1000);
    if (error) throw new Error(`pedidos por DNI: ${error.message}`);
    for (const d of (data ?? []) as { order_id: string; document: string | null }[]) {
      byDoc.push(d.order_id);
      if (d.document) docs.set(d.order_id, d.document);
    }
  }
  for (const part of chunks([...new Set(byDoc)])) {
    const { data, error } = await admin.from("order_master").select(ORDER_COLUMNS).in("order_id", part);
    if (error) throw new Error(`pedidos por DNI: ${error.message}`);
    keep(data);
  }

  const phones = [...new Set(guides.map((g) => g.phone).filter((p): p is string => Boolean(p)))];
  for (const part of chunks(phones.flatMap((p) => [`51${p}`, p, `+51${p}`]))) {
    const { data, error } = await admin
      .from("order_master")
      .select(ORDER_COLUMNS)
      .in("store_id", storeIds)
      .in("customer_phone", part)
      .gte("order_created_at", sinceIso)
      .limit(1000);
    if (error) throw new Error(`pedidos por celular: ${error.message}`);
    keep(data);
  }

  const matchable = (o: OrderRow): MatchableOrder => ({
    orderId: o.order_id,
    createdAt: o.order_created_at,
    customerName: o.customer_name,
    customerPhone: o.customer_phone,
    document: docs.get(o.order_id) ?? null,
  });
  const firm = new Map(guides.map((g) => [g.guia, matchOrders(g, [...rows.values()].map(matchable))]));

  // Por nombre, solo las que quedaron sin nada: dos de sus nombres, a la vez.
  const loose = guides.filter((g) => !firm.get(g.guia)?.length && searchableNames(g.name).length >= 2).slice(0, NAME_LOOKUPS);
  for (const part of chunks(loose, 6)) {
    const found = await Promise.all(
      part.map(async (g) => {
        const at = Date.parse(g.createdAt ?? "");
        // Sin fecha no hay ventana, y un nombre suelto casa con cualquiera.
        if (!Number.isFinite(at)) return { guide: g, orders: [] as OrderRow[] };
        // Las vocales van como comodín: «PEREZ» encuentra «Pérez».
        const names = searchableNames(g.name).slice(0, 4).map((n) => `*${n.replace(/[aeioun]/g, "_")}*`);
        const pairs = names.flatMap((a, i) => names.slice(i + 1).map((b) => `and(customer_name.ilike.${a},customer_name.ilike.${b})`));
        const { data, error } = await admin
          .from("order_master")
          .select(ORDER_COLUMNS)
          .in("store_id", storeIds)
          .gte("order_created_at", new Date(at - (WINDOW_AFTER_DAYS + 1) * DAY_MS).toISOString())
          .lte("order_created_at", new Date(at + 2 * DAY_MS).toISOString())
          .or(pairs.join(","))
          .limit(50);
        if (error) throw new Error(`pedidos por nombre: ${error.message}`);
        return { guide: g, orders: (data ?? []) as OrderRow[] };
      }),
    );
    // El DNI apuntado de esos pedidos: si es otro, no es la misma persona.
    const ids = [...new Set(found.flatMap((f) => f.orders.map((o) => o.order_id)))];
    for (const idPart of chunks(ids)) {
      const { data, error } = await admin.from("shalom_order_drafts").select("order_id,document").in("order_id", idPart);
      if (error) throw new Error(`documentos apuntados: ${error.message}`);
      for (const d of (data ?? []) as { order_id: string; document: string | null }[]) if (d.document) docs.set(d.order_id, d.document);
    }
    for (const f of found) firm.set(f.guide.guia, matchOrders(f.guide, f.orders.map(matchable)));
  }
  return firm;
}

interface GuideToTrack {
  guia: string;
  codigo: string | null;
  /** El OSE ID, si el listado lo comprobó: la segunda forma de preguntar. */
  oseId: string | null;
  /** El último estado guardado. */
  before: string | null;
}

/**
 * El estado de cada guía en Shalom, en dos vueltas. La primera pregunta por
 * número y código. La segunda repite las que Shalom no atendió por demanda, y a
 * las que dice no encontrar les pregunta por el OSE ID: «vencida» se guarda solo
 * cuando las dos formas coinciden. Cada otro rechazo queda contado con su motivo:
 * sin eso, el 01-01-2027 las 49 volvieron `not_found` y la bitácora decía
 * «rastreadas: 0, errores: []».
 */
async function trackGuides(
  admin: SupabaseClient,
  orgId: string,
  guides: readonly GuideToTrack[],
  deadlineMs: number,
  report: UnregisteredReport,
): Promise<void> {
  const quota = new TrackQuota();
  const client = publicClient();
  const reject = (why: string) => (report.rechazos[why] = (report.rechazos[why] ?? 0) + 1);
  const save = async (g: GuideToTrack, patch: Record<string, unknown>) => {
    const { error } = await admin
      .from("shalom_unregistered_guides")
      .update({ ...patch, tracked_at: new Date().toISOString() })
      .eq("org_id", orgId)
      .eq("guide_number", g.guia);
    if (error) report.errores.push(`estado de ${g.guia}: ${error.message}`);
    else report.rastreadas += 1;
  };
  /** Una que ya se movió no «vence»: conserva su último estado. */
  const expire = async (g: GuideToTrack) => {
    await save(g, wasSent(g.before) === true ? {} : { shalom_state: EXPIRED_STATE, shalom_state_at: null });
    report.vencidas += 1;
  };

  let pending = guides.filter((g) => g.codigo).map((g) => ({ g, byOse: false }));
  for (let round = 1; round <= TRACK_ROUNDS && pending.length; round += 1) {
    const last = round === TRACK_ROUNDS;
    const again: typeof pending = [];
    for (const [i, part] of chunks(pending, TRACK_BATCH).entries()) {
      const wait = Math.max(quota.waitFor(part.length), round > 1 && i === 0 ? TRACK_RETRY_MS : 0);
      if (Date.now() + wait + 20_000 > deadlineMs) {
        for (let n = 0; n < part.length; n += 1) reject("sin tiempo");
        continue;
      }
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      quota.spend(part.length);
      let results: ShalomTrackResult[];
      try {
        results = await client.trackBatch(
          part.map(({ g, byOse }) =>
            byOse ? { custom_id: g.guia, ose_id: g.oseId! } : { custom_id: g.guia, numero: g.guia, codigo: g.codigo! },
          ),
        );
      } catch (e) {
        report.errores.push(`rastreo: ${describeShalomError(e)}`);
        return;
      }
      const replies = new Map(results.map((r) => [String(r.custom_id ?? ""), r]));
      await Promise.all(
        part.map(async ({ g, byOse }) => {
          const reply = replies.get(g.guia);
          const answer = shalomCheckAnswer(reply);
          if (answer === "contesto") {
            const read = readShalomTracking(reply!.tracking?.status as ShalomTrackingStatus | null | undefined);
            await save(g, { shalom_state: read.pickupState, shalom_state_at: shalomInstant(read.at) });
          } else if (answer === "no_encontrada" && (byOse || !g.oseId)) await expire(g);
          else if (!last) again.push({ g, byOse: byOse || answer === "no_encontrada" });
          else reject([reply?.error?.code, reply?.error?.message].filter(Boolean).join(": ") || "sin respuesta");
        }),
      );
    }
    pending = again;
  }
}

/**
 * Guarda lo que una lectura completa del listado dice de las guías que Kapta no
 * tiene. Se puede repetir: la fila es una por guía y conserva quién la revisó.
 */
export async function saveUnregisteredGuides(
  admin: SupabaseClient,
  read: ShalomListingRead,
  opts: { deadlineMs: number },
): Promise<UnregisteredReport> {
  const report = newReport(read.guides.length);
  const account = accountStore(read.storeIds);
  const now = new Date().toISOString();
  try {
    const listed = new Map<string, ShalomListingGuide>();
    for (const g of read.guides) listed.set(g.guia, { ...g, createdAt: shalomInstant(g.createdAt) });
    const shipments = await loadShipments(admin, [...listed.keys()]);

    const loose: ShalomListingGuide[] = [];
    const cancelled: { guide: ShalomListingGuide; orderId: string | null }[] = [];
    // Que el `id` del listado sea el OSE ID no está documentado: se comprueba en
    // cada lectura con las guías cuyo OSE ID Kapta ya conoce (ose-backfill.ts).
    let oseSame = 0;
    let oseOther = 0;
    for (const g of listed.values()) {
      const s = shipments.get(g.guia);
      if (s?.shalom_ose_id && g.listingId) {
        if (Number(s.shalom_ose_id) === g.listingId) oseSame += 1;
        else oseOther += 1;
      }
      if (!s) loose.push(g);
      // «Anulado» también es una guía que volvió: esa sí pasó por Kapta.
      else if (s.delivery_status === "anulado" && !cameBack({ deliveryStatus: s.delivery_status, pickupState: s.pickup_state })) {
        cancelled.push({ guide: g, orderId: s.order_id });
      }
    }
    report.sinRegistrar = loose.length;
    report.anuladas = cancelled.length;

    const since = new Date(Date.parse(`${read.desde}T00:00:00Z`) - (WINDOW_AFTER_DAYS + 1) * DAY_MS).toISOString();
    const matches = await loadPossibleOrders(admin, read.storeIds, loose, since);
    const row = (g: ShalomListingGuide, status: "sin_registrar" | "anulada", order: OrderMatch[]) => ({
      org_id: read.orgId,
      guide_number: g.guia,
      account_store_id: account,
      codigo: g.codigo,
      serie: g.serie,
      listing_id: g.listingId,
      shalom_created_at: g.createdAt,
      recipient_name: g.name?.slice(0, 160) ?? null,
      recipient_phone: g.phone,
      recipient_document: g.document,
      kapta_status: status,
      order_matches: order,
      last_seen_at: now,
      registered_at: null,
      gone_at: null,
    });
    const rows = [
      ...loose.map((g) => row(g, "sin_registrar", matches.get(g.guia) ?? [])),
      ...cancelled.map(({ guide, orderId }) => row(guide, "anulada", orderId ? [{ order_id: orderId, via: "anulada" }] : [])),
    ];
    report.conPedido = rows.filter((r) => r.order_matches.length).length;

    // Lo que ya se sabía: qué guías siguen abiertas y cuáles terminaron su viaje.
    const { data: savedData, error: savedError } = await admin
      .from("shalom_unregistered_guides")
      .select("guide_number,shalom_created_at,shalom_state,dismissed_at")
      .eq("org_id", read.orgId)
      .eq("account_store_id", account)
      .is("registered_at", null)
      .is("gone_at", null)
      .limit(1000);
    if (savedError) throw new Error(`guías guardadas: ${savedError.message}`);
    const saved = new Map(((savedData ?? []) as SavedRow[]).map((r) => [r.guide_number, r]));

    for (const part of chunks(rows)) {
      const { error } = await admin.from("shalom_unregistered_guides").upsert(part, { onConflict: "org_id,guide_number" });
      if (error) throw new Error(`guardar guías: ${error.message}`);
    }

    // Las que salieron de la lista: registradas en Kapta, o borradas en Shalom.
    const current = new Set(rows.map((r) => r.guide_number));
    const left = [...saved.values()].filter((r) => !current.has(r.guide_number));
    const registered = left.filter((r) => listed.has(r.guide_number)).map((r) => r.guide_number);
    const goneFrom = Date.parse(`${read.desde}T00:00:00Z`) + GONE_MARGIN_DAYS * DAY_MS;
    const gone = read.entero
      ? left
          .filter((r) => !listed.has(r.guide_number) && Date.parse(r.shalom_created_at ?? "") >= goneFrom)
          .map((r) => r.guide_number)
      : [];
    for (const [column, numbers] of [["registered_at", registered], ["gone_at", gone]] as const) {
      for (const part of chunks(numbers)) {
        const { error } = await admin
          .from("shalom_unregistered_guides")
          .update({ [column]: now })
          .eq("org_id", read.orgId)
          .in("guide_number", part);
        if (error) report.errores.push(`${column}: ${error.message}`);
      }
    }
    report.registradas = registered.length;
    report.desaparecidas = gone.length;

    const { error: readError } = await admin.from("shalom_listing_reads").upsert(
      {
        org_id: read.orgId,
        account_store_id: account,
        read_at: now,
        listed_from: read.desde,
        guides: listed.size,
        unregistered: loose.length,
      },
      { onConflict: "org_id,account_store_id" },
    );
    if (readError) report.errores.push(`lectura: ${readError.message}`);

    const pending = rows.filter((r) => {
      const known = saved.get(r.guide_number);
      return known?.shalom_state !== "recogido" && !known?.dismissed_at;
    });
    const oseTrusted = oseSame > 0 && oseOther === 0;
    await trackGuides(
      admin,
      read.orgId,
      pending.map((r) => ({
        guia: r.guide_number,
        codigo: r.codigo,
        oseId: oseTrusted && r.listing_id ? String(r.listing_id) : null,
        before: saved.get(r.guide_number)?.shalom_state ?? null,
      })),
      opts.deadlineMs,
      report,
    );
  } catch (e) {
    report.errores.push(e instanceof Error ? e.message : String(e));
  }
  return report;
}

export interface ShalomAccount {
  orgId: string;
  store: StoreShalom;
  storeId: string;
  storeIds: string[];
}

/** Las cuentas de Shalom Pro configuradas: una por correo, no por tienda. */
export async function loadShalomAccounts(admin: SupabaseClient, orgIds?: readonly string[]): Promise<ShalomAccount[]> {
  let query = admin.from("stores").select(`id,${SHALOM_STORE_COLUMNS}`).not("shalom_pro_email", "is", null);
  if (orgIds) query = query.in("org_id", [...orgIds]);
  const { data, error } = await query;
  if (error) throw new Error(`tiendas: ${error.message}`);
  const accounts = new Map<string, ShalomAccount>();
  const stores = ((data ?? []) as unknown as (StoreShalom & { id: string })[]).sort((a, b) => a.id.localeCompare(b.id));
  for (const s of stores) {
    const email = (s.shalom_pro_email ?? "").trim().toLowerCase();
    if (!email || !s.shalom_pro_password_enc) continue;
    const key = `${s.org_id}|${email}`;
    const account = accounts.get(key) ?? { orgId: s.org_id, store: s, storeId: s.id, storeIds: [] };
    account.storeIds.push(s.id);
    accounts.set(key, account);
  }
  return [...accounts.values()];
}

/**
 * Lee el listado de una cuenta y guarda lo que Kapta no tiene, sin cotejar ni
 * vincular. Lo usa «Leer Shalom ahora», y el cron con la cuenta que Cotejar
 * Shalom no tuvo por qué leer.
 */
export async function refreshUnregisteredGuides(
  admin: SupabaseClient,
  account: ShalomAccount,
  opts: { deadlineMs: number },
): Promise<UnregisteredReport> {
  // Todo lo que Shalom entrega (~44 días): aquí no hay un pedido que lo acote.
  const from = listingFromDate(0, Date.now());
  try {
    const collected = await readWithFreshSession(admin, account.storeId, account.store, (client) =>
      collectListingPages(
        (page, left) => client.ordersSince(from, PER_PAGE, { page, timeoutMs: Math.min(SLOW_TIMEOUT_MS, left) }),
        { perPage: PER_PAGE, maxPages: MAX_PAGES, deadlineMs: opts.deadlineMs, concurrency: PAGE_CONCURRENCY },
      ),
    );
    if (!collected.completo) return newReport(collected.orders.length, [`el listado de Shalom no se leyó entero: ${collected.motivo}`]);
    return await saveUnregisteredGuides(
      admin,
      {
        orgId: account.orgId,
        storeIds: account.storeIds,
        desde: from,
        guides: collected.orders.map(readListingGuide).filter((g): g is ShalomListingGuide => Boolean(g)),
        // Aquí no se mide la cobertura: eso lo hace el cron.
        entero: false,
      },
      opts,
    );
  } catch (e) {
    return newReport(0, [describeShalomError(e)]);
  }
}

/**
 * El paso del cron, después de cotejar: guarda los listados que Cotejar Shalom
 * ya bajó y lee el de la cuenta que no tuvo por qué leer (sin pedidos
 * esperando). La que se intentó y falló no se vuelve a pedir en esta pasada.
 */
export async function saveShalomListings(
  admin: SupabaseClient,
  reads: readonly ShalomListingRead[],
  tried: readonly string[],
  opts: { deadlineMs: number },
): Promise<UnregisteredReport[]> {
  const out: UnregisteredReport[] = [];
  for (const read of reads) out.push(await saveUnregisteredGuides(admin, read, opts));
  const done = new Set([...tried, ...reads.flatMap((r) => r.storeIds)]);
  try {
    for (const account of await loadShalomAccounts(admin)) {
      if (account.storeIds.some((id) => done.has(id)) || opts.deadlineMs - Date.now() < 60_000) continue;
      out.push(await refreshUnregisteredGuides(admin, account, opts));
    }
  } catch (e) {
    out.push(newReport(0, [e instanceof Error ? e.message : String(e)]));
  }
  return out;
}
