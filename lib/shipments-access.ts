// RLS-scoped reads for the Envíos module. Mirrors lib/leads-access.ts: queue
// listing by view, counts, and a shipment + call-history detail loader.

import { buildTeamScore, type TeamScore } from "@/lib/team-score";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabase } from "@/lib/db";
import type {
  LinkedShipmentSummary,
  OrderEventRow,
  ShipmentCallRow,
  ShipmentHistoryGuide,
  ShipmentOrderDetail,
  ShipmentRow,
} from "@/lib/types";
import { evaluateFenix, type FenixStockRow } from "@/lib/fenix";
import { normalizeSku, productosSinVinculo } from "@/lib/swayp-productos";
import {
  ALICLIK_REPROGRAM_OUTCOMES,
  COURIERS_FUERA_DE_REPRO,
  aggregateReproDay,
  VOICE_AGENT_KEY,
  VOICE_AGENT_NAME,
  VOICE_AGENT_TELNYX_KEY,
  VOICE_AGENT_TELNYX_NAME,
  VOICE_AGENT_ELEVENLABS_KEY,
  VOICE_AGENT_ELEVENLABS_NAME,
  isVoiceAgentKey,
  computeReprogramStats,
  limaCalendarDayBounds,
  shipmentSearchTerms,
  type ReproDayAgentCount,
  type ReproDayCall,
  type ReprogramChildRow,
  type ReprogramStats,
} from "@/lib/shipments";
import { etiquetaDiceTerminoSinEntregar } from "@/lib/aliclik-status";
import { RECOVERY_DEFAULT_MAX_DAYS } from "@/lib/return-recovery";
import {
  RECOVERY_DISCARDED_KIND,
  aliclikGuideFailedAfterDispatch,
  recoveryOutcome,
  recoveryWindow,
  recoveryWindowDaysForOperation,
  type RecoveryEventLike,
  type RecoveryGuideLike,
} from "@/lib/reproprovincia";
import { derivedGuideDates, type GuideCallLike } from "@/lib/guide-dates";
import { chunk } from "@/lib/access";
import { COURIER_TBD } from "@/lib/shipment-output";
import { resolveEmails } from "@/lib/productivity";
import { orderEventsToTimeline, type TimelineEntry } from "@/lib/orders-master-access";
import { shopifyShippingAddress } from "@/lib/shopify-address";
import { orderPlatform } from "@/lib/order-admin-url";
import {
  aggregateVoiceScore,
  voiceScoreBounds,
  type VoiceScoreCall,
  type VoiceScoreRow,
} from "@/lib/voice-scoreboard";
import { productImagesFor } from "@/lib/shopify-product-images";
import {
  buildShipmentLineage,
  type ShipmentLineageNode,
} from "@/lib/shipment-lineage";
import { isStale } from "@/lib/voice-recovery";
import {
  lastCallResult,
  liveAgentName,
  nextVoicePass,
  type LiveVoiceCall,
  type VoiceLiveStatus,
} from "@/lib/voice-live";
import { withinVoiceHours } from "@/lib/voice-recovery-queue";

// The manual-review queue: guides that didn't auto-link to an order AND still
// need a human. We exclude terminal states (delivered/closed) and rows dismissed
// as "sin pedido" (match_method='dismissed'). Driven off `shipments` so it
// dedupes by guide and reflects the latest re-import.
const REVIEW_CATEGORIES = ["pending", "in_route"];

export type ShipmentView =
  | "pendiente"
  | "en_ruta"
  | "entregado"
  | "anulado"
  | "transferido"
  | "revision";

export const SHIPMENT_VIEWS: { key: ShipmentView; label: string }[] = [
  { key: "pendiente", label: "Pendiente" },
  { key: "en_ruta", label: "En ruta" },
  { key: "entregado", label: "Entregado" },
  { key: "anulado", label: "Anulado" },
  { key: "transferido", label: "Transferido" },
  { key: "revision", label: "Revisión" },
];

export function isShipmentView(v: string | undefined | null): v is ShipmentView {
  return !!v && SHIPMENT_VIEWS.some((s) => s.key === v);
}

const SHIPMENT_COLUMNS =
  "id,store_id,courier,guide_code,delivery_status,status_category,order_id,matched,match_method,order_name,customer_name,customer_phone,product,district,province,city,region,delivery_address,delivery_reference,latitude,longitude,address_override,address_updated_at,address_updated_by,fenix_eligible,fenix_shipment_id,swayp_guide,swayp_state,swayp_synced_at,created_via,delivered_source,aliclik_attempts,aliclik_service_date,reroute_attempts,reroute_outcome,claimed_by,claimed_at,next_followup_at,source_batch_id,last_report_at,reported_status,aliclik_sub_status,aliclik_rider_comment,closed_at,returned_at,suggested_order_gid,suggested_store_id,suggested_order_name,created_at,updated_at";

// Deployment safety: application deploys and database migrations are separate
// operations in production. Keep queue reads alive while 0038 is being applied;
// otherwise PostgREST rejects the whole select and every tab appears empty even
// though the count queries still show rows.
const LEGACY_SHIPMENT_COLUMNS =
  "id,store_id,courier,guide_code,delivery_status,status_category,order_id,matched,match_method,order_name,customer_name,customer_phone,product,district,city,region,fenix_eligible,fenix_shipment_id,delivered_source,reroute_attempts,reroute_outcome,claimed_by,claimed_at,next_followup_at,source_batch_id,last_report_at,reported_status,suggested_order_gid,suggested_store_id,suggested_order_name,created_at,updated_at";

/**
 * LO QUE LA COLA NECESITA, QUE NO ES TODO LO QUE TRAÍA.
 *
 * `SHIPMENT_COLUMNS` son las 47 columnas del expediente y se usan donde hay que
 * mostrarlo entero: el cajón, con `loadShipmentDetail`, de una guía a la vez.
 * La LISTA traía las mismas 47 para cada una de sus miles de filas, y medido
 * contra producción el 14-09-2026 eso son 11 MB por recorrer las cinco
 * pestañas, de los cuales **4.483 kB (38,2%) son columnas que la tabla no
 * pinta**: la dirección y sus coordenadas, quién la corrigió y cuándo, las
 * sugerencias de vinculación de la pantalla de Revisión, y los rastros de
 * importación. Nada de eso se lee sin abrir el cajón, y el cajón las pide
 * aparte.
 *
 * `withEnhancementDefaults` las repone en nulo, así que el tipo no cambia; lo
 * que cambia es que ya no viajan. Si mañana la tabla necesita una, se añade
 * ACÁ y no en `SHIPMENT_COLUMNS`, que es la lista del expediente.
 */
const SHIPMENT_QUEUE_COLUMNS =
  "id,store_id,courier,guide_code,delivery_status,status_category,order_id,matched,order_name," +
  "customer_name,customer_phone,product,district,province,city,region," +
  "fenix_eligible,fenix_shipment_id,swayp_guide,swayp_state,created_via,delivered_source," +
  "aliclik_attempts,aliclik_service_date,reroute_attempts,reroute_outcome," +
  "claimed_by,claimed_at,next_followup_at,reported_status,closed_at,returned_at,updated_at";

const SHIPMENT_LIST_COLUMNS = `${SHIPMENT_QUEUE_COLUMNS},shipment_calls(count)`;
// Lo mínimo para DECIDIR una recuperable sin traer la fila entera: lo que mira
// `withRecoveryState`. El contador del chip pasa por la misma decisión que la
// lista, así que necesita las mismas columnas.
const RECUPERAR_COUNT_COLUMNS =
  "id,store_id,courier,order_id,delivery_status,status_category,reported_status,closed_at,returned_at,updated_at";
const LEGACY_SHIPMENT_LIST_COLUMNS = `${LEGACY_SHIPMENT_COLUMNS},shipment_calls(count)`;

type ShipmentWithCallCount = ShipmentRow & {
  shipment_calls?: { count: number | null }[] | null;
};

function withContactCount(row: ShipmentWithCallCount): ShipmentRow {
  const { shipment_calls: calls, ...shipment } = row;
  return withEnhancementDefaults({ ...shipment, contact_count: calls?.[0]?.count ?? 0 });
}

function withEnhancementDefaults(row: Partial<ShipmentRow>): ShipmentRow {
  return {
    delivery_address: null,
    delivery_reference: null,
    latitude: null,
    longitude: null,
    address_override: false,
    address_updated_at: null,
    address_updated_by: null,
    aliclik_attempts: null,
    aliclik_service_date: null,
    last_gestion_at: null,
    created_via: null,
    // La cola no las pide (ver SHIPMENT_QUEUE_COLUMNS). Van explícitas y no por
    // el `as` de abajo: un campo ausente y uno nulo se comportan distinto, y el
    // tipo dice que existen.
    match_method: null,
    source_batch_id: null,
    last_report_at: null,
    created_at: null,
    suggested_order_gid: null,
    suggested_store_id: null,
    suggested_order_name: null,
    ...row,
    province: row.province ?? row.region ?? null,
  } as ShipmentRow;
}

/** Attach the date of the last gestión our team logged for each row, considering
 *  the reprogramación chain (the guide, its Fenix child, and — if the row IS a
 *  Fenix child — its Aliclik parent), so the value matches the "Historial desde
 *  el origen" the drawer shows. Only calls made by a team member (agent not null)
 *  count; the Aliclik report imports are not gestión. Best-effort: on error the
 *  rows keep their default null. */
async function withLastGestion(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  rows: ShipmentRow[],
  storeIds: string[],
): Promise<ShipmentRow[]> {
  if (!rows.length) return rows;
  const ownIds = rows.map((r) => r.id);

  // Map a row that is a Fenix child → its Aliclik parent id (parent.fenix_shipment_id = child.id).
  const parentByChild = new Map<string, string>();
  for (const part of chunk(ownIds, 300)) {
    const { data, error } = await sb
      .from("shipments")
      .select("id, fenix_shipment_id")
      .in("fenix_shipment_id", part);
    if (error) break;
    for (const p of (data as { id: string; fenix_shipment_id: string | null }[]) ?? []) {
      if (p.fenix_shipment_id) parentByChild.set(p.fenix_shipment_id, p.id);
    }
  }

  const relevant = new Set<string>(ownIds);
  for (const r of rows) if (r.fenix_shipment_id) relevant.add(r.fenix_shipment_id);
  for (const parentId of parentByChild.values()) relevant.add(parentId);

  // Latest team gestión per shipment id (rows come back newest-first; keep the first).
  const latestById = new Map<string, string>();
  for (const part of chunk(Array.from(relevant), 300)) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await sb
        .from("shipment_calls")
        .select("shipment_id, occurred_at")
        .in("shipment_id", part)
        .not("agent", "is", null)
        .not("occurred_at", "is", null)
        .order("occurred_at", { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) break;
      const calls = (data as { shipment_id: string; occurred_at: string }[]) ?? [];
      for (const c of calls) {
        if (!latestById.has(c.shipment_id)) latestById.set(c.shipment_id, c.occurred_at);
      }
      if (calls.length < PAGE) break;
    }
  }

  const maxIso = (...vals: (string | undefined)[]): string | null => {
    let best: string | null = null;
    for (const v of vals) if (v && (!best || v > best)) best = v;
    return best;
  };

  return rows.map((row) => ({
    ...row,
    last_gestion_at: maxIso(
      latestById.get(row.id),
      row.fenix_shipment_id ? latestById.get(row.fenix_shipment_id) : undefined,
      parentByChild.has(row.id) ? latestById.get(parentByChild.get(row.id)!) : undefined,
    ),
  }));
}

/**
 * En qué quedó la recuperación del PEDIDO de cada guía cerrada sin entregar.
 *
 * POR QUÉ SE CALCULA ACÁ Y NO SE LEE DEL MASTER. `order_master` ya trae la
 * respuesta, pero es el resultado de un cron: tras un descarte o una anulación
 * hay minutos —y en un cambio de versión, horas— en que dice lo de antes. Lo
 * que no puede pasar es que el badge diga «Reproprovincia» sobre un pedido que
 * alguien acaba de descartar. Así que se aplica la MISMA función que usan los
 * resolvedores, `recoveryOutcome`, sobre los mismos hechos: todas las guías del
 * pedido, sus eventos `recovery_discarded`, la anulación en Shopify y la
 * ventana de la tienda. Una regla, dos lectores.
 *
 * Solo toca las filas candidatas —Aliclik, cerrada, con etiqueta de intento
 * fallido—; las demás quedan como están. Mejor esfuerzo: si una lectura falla,
 * la fila se decide con lo que ella misma sabe, nunca se inventa un descarte.
 *
 * Se exporta para que la acción que registra llamadas sobre la guía anulada
 * decida con la MISMA función que la lista que la ofreció (con el cliente
 * admin, porque escribe): la puerta del servidor y la de la pantalla no pueden
 * ser dos.
 */
export async function withRecoveryState(
  sb: SupabaseClient,
  rows: ShipmentRow[],
): Promise<ShipmentRow[]> {
  const candidateIds = new Set(
    rows
      .filter(
        (r) =>
          (r.courier ?? "").trim().toLowerCase() === "aliclik" &&
          r.status_category === "closed" &&
          etiquetaDiceTerminoSinEntregar(r.reported_status),
      )
      .map((r) => r.id),
  );
  if (!candidateIds.size) return rows;
  const candidates = rows.filter((r) => candidateIds.has(r.id));
  const nowIso = new Date().toISOString();
  const orderIds = Array.from(
    new Set(candidates.map((r) => r.order_id).filter((id): id is string => !!id)),
  );

  type SiblingGuide = RecoveryGuideLike & { id: string; order_id: string };
  const guidesByOrder = new Map<string, SiblingGuide[]>();
  const eventsByOrder = new Map<string, RecoveryEventLike[]>();
  const cancelled = new Set<string>();
  const operationByOrder = new Map<string, string>();
  for (const part of chunk(orderIds, 300)) {
    const [guides, events, orders, operations] = await Promise.all([
      sb
        .from("shipments")
        .select("id,order_id,courier,delivery_status,reported_status,swayp_state,dispatched_at,closed_at,returned_at,updated_at")
        .in("order_id", part),
      sb
        .from("order_events")
        .select("order_id,kind,occurred_at")
        .in("order_id", part)
        .eq("kind", RECOVERY_DISCARDED_KIND),
      sb.from("orders").select("id,cancelled_at").in("id", part).not("cancelled_at", "is", null),
      // Solo la OPERACIÓN (Lima, Provincia, Agencia), que no vence con el tiempo,
      // para elegir la ventana. La decisión se sigue calculando aquí.
      sb.from("order_master").select("order_id,macro_operation").in("order_id", part),
    ]);
    for (const g of ((guides.data ?? []) as SiblingGuide[])) {
      const list = guidesByOrder.get(g.order_id) ?? [];
      list.push(g);
      guidesByOrder.set(g.order_id, list);
    }
    for (const e of ((events.data ?? []) as (RecoveryEventLike & { order_id: string })[])) {
      const list = eventsByOrder.get(e.order_id) ?? [];
      list.push(e);
      eventsByOrder.set(e.order_id, list);
    }
    for (const o of ((orders.data ?? []) as { id: string }[])) cancelled.add(o.id);
    for (const m of ((operations.data ?? []) as { order_id: string; macro_operation: string | null }[])) {
      if (m.macro_operation) operationByOrder.set(m.order_id, m.macro_operation);
    }
  }

  // EL ANCLA DE LA VENTANA ES LA MISMA QUE EN EL MASTER. Las guías anteriores al
  // sello no tienen `closed_at`, y el Master lo deriva del historial de llamadas
  // (última transición terminal). Envíos caía a `returned_at`, que llega días
  // después: medido, 58 guías con la llamada «anulado» más de un día antes del
  // retorno — vencidas para el Master, activas para Envíos. Se deriva igual.
  const sinSello = Array.from(guidesByOrder.values())
    .flat()
    .filter((g) => !g.closed_at && aliclikGuideFailedAfterDispatch(g));
  if (sinSello.length) {
    const callsByGuide = new Map<string, GuideCallLike[]>();
    for (const part of chunk(sinSello.map((g) => g.id), 300)) {
      const { data } = await sb
        .from("shipment_calls")
        .select("shipment_id,kind,new_status,occurred_at")
        .in("shipment_id", part);
      for (const c of ((data ?? []) as (GuideCallLike & { shipment_id: string })[])) {
        const list = callsByGuide.get(c.shipment_id) ?? [];
        list.push(c);
        callsByGuide.set(c.shipment_id, list);
      }
    }
    for (const g of sinSello) {
      g.closed_at = derivedGuideDates(callsByGuide.get(g.id) ?? []).closed_at;
    }
  }

  // La ventana es por tienda: `return_recovery_max_days`, el mismo número que la
  // recuperación por WhatsApp y que el Master. Lima tiene la suya
  // (`LIMA_RECOVERY_DAYS`, owner, 03-11-2026), con la operación del Master.
  const windowByStore = new Map<string, number>();
  const { data: stores } = await sb
    .from("stores")
    .select("id,return_recovery_max_days")
    .in("id", Array.from(new Set(candidates.map((r) => r.store_id))));
  for (const s of ((stores ?? []) as { id: string; return_recovery_max_days: number | null }[])) {
    if (s.return_recovery_max_days != null) windowByStore.set(s.id, s.return_recovery_max_days);
  }

  return rows.map((row) => {
    if (!candidateIds.has(row.id)) return row;
    // Anulado en Shopify: lo decidió una persona y gana. Sin segunda mitad, y
    // fuera de la cola de Pendiente.
    if (row.order_id && cancelled.has(row.order_id)) return { ...row, recovery: null };
    const guides = (row.order_id && guidesByOrder.get(row.order_id)) || [row];
    const events = (row.order_id && eventsByOrder.get(row.order_id)) || [];
    const operation = (row.order_id && operationByOrder.get(row.order_id)) || "";
    const windowDays = recoveryWindowDaysForOperation(
      operation,
      windowByStore.get(row.store_id) ?? RECOVERY_DEFAULT_MAX_DAYS,
    );
    return {
      ...row,
      // Con la operación: en Lima la no entrega de Aliclik que vuelve ya está en recuperación (02-12-2026).
      recovery: recoveryOutcome(guides, events, nowIso, windowDays, operation),
      // Hasta cuándo se puede recuperar (o cuándo venció): el cajón lo dice para
      // que se sepa si se llama (owner, 30-11-2026).
      recovery_deadline: recoveryWindow(guides, events, nowIso, windowDays, operation)?.deadline ?? null,
    };
  });
}

/** Attach today's team-wide call count to each queue row. This is deliberately
 * a separate read from the lifetime nested count so both filters can coexist. */
async function withTodayContactCount(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  rows: ShipmentRow[],
  storeIds: string[],
): Promise<ShipmentRow[]> {
  if (!rows.length) return rows;
  const { startIso, endIso } = limaCalendarDayBounds();
  const countByShipment = new Map<string, number>();

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from("shipment_calls")
      .select("id,shipment_id")
      .in("store_id", storeIds)
      .eq("kind", "call")
      .gte("occurred_at", startIso)
      .lt("occurred_at", endIso)
      .order("occurred_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);

    if (error) {
      // Conservative fallback: avoid duplicate calls if the daily read fails.
      return rows.map((row) => ({
        ...row,
        today_contact_count: row.contact_count ?? 0,
      }));
    }

    const calls = (data as { id: string; shipment_id: string }[]) ?? [];
    for (const call of calls) {
      countByShipment.set(call.shipment_id, (countByShipment.get(call.shipment_id) ?? 0) + 1);
    }
    if (calls.length < PAGE) break;
  }

  return rows.map((row) => ({
    ...row,
    today_contact_count: countByShipment.get(row.id) ?? 0,
  }));
}

/**
 * Resuelve la elegibilidad Fenix con el stock ACTUAL para TODAS las filas.
 *
 * El flag guardado sirve de caché, pero envejece en cuanto entra o sale stock, y
 * una lectura no puede mostrar un "Elegible" que ya no es cierto —ni al revés,
 * un "Sin stock" en una guía que sí lo tiene.
 *
 * Antes esto era opcional (`includeNonPending`) y por defecto solo recalculaba
 * las pendientes, por ahorro. Salió caro: cada llamador que olvidaba la opción
 * mostraba el flag viejo, y el listado llegó a contradecir al drawer para la
 * MISMA guía. Un ahorro que hay que acordarse de pedir es una trampa, así que
 * ya no se puede no pedirlo. El stock se agrupa por organización para que quien
 * ve varias nunca cruce inventarios.
 */
async function withCurrentFenixEligibility(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  rows: ShipmentRow[],
): Promise<ShipmentRow[]> {
  if (!rows.length) return rows;

  const storeIds = Array.from(new Set(rows.map((s) => s.store_id)));
  const { data: stores, error: storesError } = await sb
    .from("stores")
    .select("id,org_id")
    .in("id", storeIds);
  if (storesError) return rows;
  const orgByStore = new Map(
    ((stores as { id: string; org_id: string }[]) ?? []).map((s) => [s.id, s.org_id]),
  );
  const orgIds = Array.from(new Set(orgByStore.values()));
  if (!orgIds.length) return rows;

  const stockPromise = sb
    .from("fenix_stock")
    .select("org_id,city,product,sku,quantity,unlimited")
    .in("org_id", orgIds);
  const orderIds = Array.from(
    new Set(rows.map((s) => s.order_id).filter((id): id is string => !!id)),
  );
  const orderParts = Array.from(
    { length: Math.ceil(orderIds.length / 300) },
    (_, index) => orderIds.slice(index * 300, index * 300 + 300),
  );
  const orderPagesPromise = Promise.all(
    orderParts.map((part) =>
      sb.from("orders").select("id,line_items").in("id", part),
    ),
  );
  // El catálogo de Swayp de cada organización (owner, 20-11-2026): un producto
  // sin vínculo no sale por Swayp aunque haya stock, igual que en el Master
  // (`swayp_availability`). Sin catálogo cargado no se exige (no se adivina).
  const orgStorePromise = sb.from("stores").select("id,org_id").in("org_id", orgIds);
  const [{ data: stock, error: stockError }, orderPages, { data: orgStores }] = await Promise.all([
    stockPromise,
    orderPagesPromise,
    orgStorePromise,
  ]);
  if (stockError || orderPages.some((page) => !!page.error)) return rows;
  const orgOfStore = new Map(((orgStores as { id: string; org_id: string }[] | null) ?? []).map((st) => [st.id, st.org_id]));
  const linkByOrg = new Map<string, Map<string, { codbar: string }>>();
  if (orgOfStore.size) {
    const { data: links, error: linksError } = await sb.from("swayp_sku_map")
      .select("store_id,shopify_sku,codbar").in("store_id", [...orgOfStore.keys()]);
    if (!linksError) {
      for (const link of (links as { store_id: string; shopify_sku: string; codbar: string | null }[] | null) ?? []) {
        const org = orgOfStore.get(link.store_id);
        if (!org || !link.codbar?.trim()) continue;
        const map = linkByOrg.get(org) ?? new Map<string, { codbar: string }>();
        map.set(normalizeSku(link.shopify_sku), { codbar: link.codbar });
        linkByOrg.set(org, map);
      }
    }
  }

  const stockByOrg = new Map<string, FenixStockRow[]>();
  for (const item of (stock as (FenixStockRow & { org_id: string })[]) ?? []) {
    const group = stockByOrg.get(item.org_id) ?? [];
    group.push(item);
    stockByOrg.set(item.org_id, group);
  }

  const productsByOrder = new Map<
    string,
    { title?: string | null; sku?: string | null }[]
  >();
  for (const { data: orders } of orderPages) {
    for (const order of
      (orders as {
        id: string;
        line_items: { title?: string | null; sku?: string | null }[] | null;
      }[]) ?? []) {
      productsByOrder.set(
        order.id,
        (order.line_items ?? []).map((item) => ({
          title: item.title ?? null,
          sku: item.sku ?? null,
        })),
      );
    }
  }

  return rows.map((shipment) => {
    const orgId = orgByStore.get(shipment.store_id);
    const products = shipment.order_id ? productsByOrder.get(shipment.order_id) : undefined;
    const current = evaluateFenix(shipment, orgId ? stockByOrg.get(orgId) ?? [] : [], products);
    const unlinked = current.eligible && products?.length && orgId
      ? productosSinVinculo(products, linkByOrg.get(orgId)).length > 0
      : false;
    return {
      ...shipment,
      fenix_eligible: current.eligible && !unlinked,
      fenix_reason: unlinked ? "sin_stock" : current.reason,
    };
  });
}

// Each view maps to a status_category filter. Every non-delivered guide lands in
// "pendiente"; fenix_eligible is shown as a per-row indicator, it does NOT split
// the queue.
const VIEW_CATEGORIES: Record<ShipmentView, string[]> = {
  pendiente: ["pending"],
  en_ruta: ["in_route"],
  entregado: ["delivered"],
  anulado: ["closed"],
  transferido: ["transferred"],
  revision: [], // special-cased: unmatched guides
};

/**
 * El recorte de couriers, ya en la forma que entiende PostgREST.
 *
 * Una sola constante para la LISTA y para los CONTADORES de las pestañas, que
 * es lo que se lee junto: el chip dice «Pendiente 2255» justo encima de la
 * tabla. Filtrados por separado, el día que uno cambiara el chip diría un
 * número y la tabla mostraría otro, y no habría forma de saber cuál miente.
 *
 * `courier` es NOT NULL en la base (default 'aliclik'), así que `not.in` no
 * puede tragarse una fila por venir en nulo — que es la trampa habitual de
 * `NOT IN` en SQL.
 */
const FUERA_DE_REPRO = `(${COURIERS_FUERA_DE_REPRO.join(",")})`;

/**
 * El recorte por custodia (`esperaSalidaDeAliclik`), en la forma de PostgREST.
 *
 * Es la negación de «Aliclik Y todavía en el almacén», y por eso va como un OR:
 * basta que el courier sea otro, o que el paquete ya haya salido. Se aplica
 * junto al recorte de couriers y en las mismas dos consultas —lista y
 * contadores— por la misma razón: el chip se lee justo encima de la tabla.
 *
 * `custody_state` es NOT NULL con default 'empresa' (migración 0086), así que
 * ninguna fila se cuela por venir en nulo.
 */
const YA_SALIO_O_NO_ES_ALICLIK = "courier.neq.aliclik,custody_state.neq.empresa";

/**
 * Las salidas «por definir» tampoco son de esta cola (04-10-2026).
 *
 * Una `por_definir` es una caja armada en el almacén esperando courier (MOM §4):
 * la decisión que le falta es de DESPACHO —con quién sale—, no de
 * reprogramación. Medido ese día: 3.250 pendientes así —1.245 de pedidos
 * anulados en Shopify, 1.254 de primer despacho por armar o por asignar, 730
 * salidas adicionales de pedidos por cerrar— y NINGUNA de un pedido en gestión
 * Reproprovincia. El reenvío de Reproprovincia nace directo como guía Swayp, no
 * como `por_definir`. Era el 77 % de la pestaña y lo que más ruido metía en la
 * cola de provincia.
 *
 * Solo en Pendiente, como el recorte por custodia: una `por_definir` anulada
 * sigue en la pestaña Anulado, que es el registro.
 */
const SALIDA_POR_DEFINIR = COURIER_TBD;

/**
 * Lo que la persona anuló en Shopify no se reprograma (MOM §11: la recuperación
 * «no gana sobre una anulación en Shopify»). Las cerradas por recuperar ya lo
 * respetaban (`withRecoveryState`); las pendientes no, y una guía Swayp de un
 * pedido anulado seguía ofreciéndose para llamar.
 *
 * VA DESPUÉS DE TRAER LAS FILAS, no en la consulta: la anulación vive en
 * `orders` y `shipments` no la tiene. Se puede porque los recortes de la
 * consulta ya dejaron la cola en cientos de filas, lejos del tope de
 * `MAX_LIST`. La lista y el contador del chip pasan por ESTA función, así que no
 * pueden discrepar. Si la lectura falla, la fila se queda: nunca se esconde una
 * guía por no saber.
 */
export async function sinPedidoAnuladoEnShopify<T extends { order_id: string | null }>(
  sb: SupabaseClient,
  rows: T[],
): Promise<T[]> {
  const orderIds = Array.from(
    new Set(rows.map((r) => r.order_id).filter((id): id is string => !!id)),
  );
  if (!orderIds.length) return rows;
  const anulados = new Set<string>();
  for (const part of chunk(orderIds, 300)) {
    const { data, error } = await sb
      .from("orders")
      .select("id")
      .in("id", part)
      .not("cancelled_at", "is", null);
    if (error) return rows;
    for (const o of (data ?? []) as { id: string }[]) anulados.add(o.id);
  }
  if (!anulados.size) return rows;
  return rows.filter((r) => !r.order_id || !anulados.has(r.order_id));
}

/**
 * SOLO EN PENDIENTE, y esto no es un detalle: medido contra producción, el mismo
 * recorte aplicado a todas las pestañas se llevaba 317 anuladas, 78 entregadas,
 * 46 en ruta y 15 transferidas. `custody_state` no se actualiza al entregar, así
 * que en una guía ya cerrada el valor es viejo y no significa «sigue en el
 * almacén». Las otras pestañas son el REGISTRO de lo que pasó; esconder ahí una
 * guía entregada sería perder el historial, no limpiar una cola.
 *
 * La pregunta que responde el recorte —«¿hay algo que reprogramar?»— solo tiene
 * sentido sobre lo que está pendiente.
 */
/**
 * Guías que Aliclik cerró SIN entregar y cuyo pedido todavía merece un intento.
 *
 * POR QUÉ ES UNA CONSULTA APARTE. El MOM §11 las nombra como entrada elegible a
 * Reproprovincia, pero están `closed` y la cola mira `pending`. No se puede
 * pedir en la misma consulta porque el predicado necesita PARTIR
 * `reported_status`, y escribir eso en PostgREST obligaría a repetir el
 * vocabulario de Aliclik en un segundo sitio — que es el fallo que este repo
 * repite. Así el vocabulario vive en UN archivo, `lib/aliclik-status.ts`.
 *
 * El conjunto está ACOTADO por la ventana, no crece sin fin: se piden las
 * cerradas de Aliclik de los últimos `RECOVERY_DEFAULT_MAX_DAYS * 2` días y se
 * filtran acá. Es la misma anchura que usa la pantalla de recuperación, y por la
 * misma razón: se consulta más ancho que la elegibilidad para poder MOSTRAR las
 * vencidas con su motivo, en vez de esconderlas. Medido al abrirlo: 844 guías,
 * de las que solo 1 pasaba de 60 días.
 *
 * SE LEE POR PÁGINAS, SIN TOPE (04-10-2026). Era UNA consulta con
 * `.limit(1000)` ordenada por `updated_at`, y el conjunto ya no cabía: 2.640
 * cerradas en 60 días. Como los barridos reescriben `updated_at` a diario, las
 * 1.000 «más recientes» eran las de los últimos ~8 días, y 404 pedidos con la
 * recuperación ACTIVA —todos «En gestión Reproprovincia» en el Master— no
 * llegaban a la cola. Se pagina por `id`, que no cambia entre página y página
 * (paginar por `updated_at` mientras el barrido lo mueve salta o repite filas),
 * y el orden de la cola se rehace al final.
 *
 * Devuelve las filas —no un conteo— porque la lista y el chip salen de ACÁ, de
 * la misma llamada. Un `head:true` no puede contar lo que hay que filtrar en
 * memoria, y dos caminos distintos para el número y las filas es exactamente
 * cómo el chip acaba diciendo una cosa y la tabla otra.
 */
async function guiasPorRecuperar(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeIds: string[],
  columns: string,
): Promise<ShipmentWithCallCount[]> {
  const desdeIso = new Date(
    Date.now() - RECOVERY_DEFAULT_MAX_DAYS * 2 * 86_400_000,
  ).toISOString();
  const cerradas: ShipmentWithCallCount[] = [];
  for (let from = 0; from < MAX_RECUPERAR; from += PAGE) {
    let query = sb
      .from("shipments")
      .select(columns)
      .in("store_id", storeIds)
      .eq("status_category", "closed")
      .eq("courier", "aliclik")
      .gte("updated_at", desdeIso);
    // El filtro solo tiene sentido si las columnas TRAEN el embebido: acota qué
    // llamadas entran en `shipment_calls(count)`. Pedido sobre unas columnas que
    // no lo embeben, PostgREST responde 400 y esta función devolvía [] en
    // silencio — que es lo que pasaba con `RECUPERAR_COUNT_COLUMNS`, dejando el
    // chip de Pendiente sin su mitad «Por recuperar» (visto en los logs del
    // 15-09-2026). El contador y la lista salen de aquí, así que el número y las
    // filas tienen que venir de la misma consulta o vuelven a discrepar.
    if (columns.includes("shipment_calls")) query = query.eq("shipment_calls.kind", "call");
    const { data, error } = await query
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return [];
    const rows = (data as unknown as ShipmentWithCallCount[]) ?? [];
    cerradas.push(...rows);
    if (rows.length < PAGE) break;
  }
  // El orden de antes —lo último que se movió, arriba— se rehace en memoria.
  cerradas.sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
  const cerradasSinEntregar = cerradas.filter((row) =>
    etiquetaDiceTerminoSinEntregar(row.reported_status),
  );
  // Y de ésas, solo las que el PEDIDO todavía admite: dentro de la ventana y sin
  // descarte. Es la misma regla que aplica el Master (v1.10); antes acá no había
  // ventana ni descarte y la cola listaba 164 guías que el Master ya daba por
  // vencidas. Las vencidas y descartadas siguen en la pestaña Anulado, con su
  // segunda mitad escrita.
  const conEstado = await withRecoveryState(sb, cerradasSinEntregar);
  return conEstado.filter((row) => row.recovery === "activa") as ShipmentWithCallCount[];
}

export function esColaDeReprogramacion(cats: string[]): boolean {
  return cats.length === 1 && cats[0] === "pending";
}

// PostgREST caps a single response at its `db-max-rows` (1000 on Supabase by
// default), so we paginate with .range() instead of a big .limit().
const PAGE = 1000;
const MAX_LIST = 5000;
/**
 * Freno de seguridad de las cerradas por recuperar, no un recorte: el conjunto
 * de 60 días eran 2.640 filas el 04-10-2026. Si algún día lo alcanza, el
 * síntoma es el de antes —recuperables activas fuera de la cola— y hay que
 * mirar por qué crecieron, no subir el número a ciegas.
 */
const MAX_RECUPERAR = 20_000;

/** Shipments for a view across the given (accessible) stores. */
export async function getStoreShipments(
  storeIds: string[],
  view: ShipmentView,
): Promise<ShipmentRow[]> {
  if (!storeIds.length || view === "revision") return [];
  const sb = await createServerSupabase();
  const cats = VIEW_CATEGORIES[view];
  const out: ShipmentRow[] = [];
  for (let from = 0; from < MAX_LIST; from += PAGE) {
    const fetchPage = (columns: string) => {
      let query = sb
        .from("shipments")
        .select(columns)
        .in("store_id", storeIds)
        .in("status_category", cats)
        .not("courier", "in", FUERA_DE_REPRO)
        .eq("shipment_calls.kind", "call");
      if (esColaDeReprogramacion(cats)) query = query.or(YA_SALIO_O_NO_ES_ALICLIK).neq("courier", SALIDA_POR_DEFINIR);
      query =
        view === "pendiente"
          ? query.order("next_followup_at", { ascending: true, nullsFirst: true }).order("updated_at", { ascending: false })
          : query.order("updated_at", { ascending: false });
      return query.range(from, from + PAGE - 1);
    };
    let page = await fetchPage(SHIPMENT_LIST_COLUMNS);
    if (page.error) page = await fetchPage(LEGACY_SHIPMENT_LIST_COLUMNS);
    if (page.error) break;
    const rows = ((page.data as unknown as ShipmentWithCallCount[]) ?? []).map(withContactCount);
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  const propias = esColaDeReprogramacion(cats) ? await sinPedidoAnuladoEnShopify(sb, out) : out;
  // La segunda mitad del badge en las cerradas sin entregar («Anulado ·
  // Reproprovincia / Recuperación vencida / Descartada»). Se calcula sobre las
  // filas propias de la vista ANTES de anexar las recuperables, que ya vienen
  // decididas de `guiasPorRecuperar` — la misma función, sin pasar dos veces.
  //
  // EL RESULTADO VA A UN ARRAY NUEVO, Y NO ES UN DETALLE DE ESTILO. Antes esto
  // era `out.length = 0; out.push(...decididas)`, y `withRecoveryState` tiene un
  // atajo: cuando ninguna fila es candidata a recuperación devuelve EL MISMO
  // array que recibió. Entonces `decididas === out`, vaciar `out` vaciaba
  // también a `decididas` y el push no reponía nada: la vista entera se perdía.
  // Y el atajo se toma justo en las vistas que no tienen ninguna cerrada de
  // Aliclik —En ruta, Entregado, Transferido—, así que se perdían siempre
  // (#KP132394: «En ruta 591» con la tabla vacía). El contador venía de otra
  // consulta y seguía diciendo la verdad, que es lo que lo volvió invisible.
  const filas = [...(await withRecoveryState(sb, propias))];
  // Las cerradas SIN entregar entran a la misma cola (MOM §11), no a una
  // pestaña aparte: son la misma pregunta —«¿a quién hay que llamar?»— y el
  // documento las lista junto a las demás entradas. Se distinguen con el chip
  // «Por recuperar», no partiendo la cola en dos.
  if (esColaDeReprogramacion(cats)) {
    filas.push(...(await guiasPorRecuperar(sb, storeIds, SHIPMENT_LIST_COLUMNS)).map(withContactCount));
  }
  // "Última gestión" applies to every view (how long a guide has gone without
  // our team touching it).
  const out2 = await withLastGestion(sb, filas, storeIds);

  // La elegibilidad Fenix se recalcula en TODAS las vistas, no solo en
  // Pendiente. Antes las demás devolvían el flag GUARDADO, que envejece en
  // cuanto entra o sale stock: una guía En ruta se listaba como "Sin stock
  // Fenix" mientras el drawer —que sí recalcula— decía "Fenix ok" para esa
  // misma guía. Dos respuestas distintas para la misma pregunta.
  const withEligibility = await withOrderCoverage(sb, await withCurrentFenixEligibility(sb, out2));
  if (view !== "pendiente") return withEligibility;

  // "Contactos de hoy" sí es exclusivo de la cola de Pendiente. Va encadenado
  // (no en paralelo) sobre las filas ya recalculadas, así que arrastra la
  // elegibilidad fresca y no hace falta volver a fusionarla.
  return withTodayContactCount(sb, withEligibility, storeIds);
}

/**
 * La cobertura del pedido de cada guía, para el filtro «Cobertura» de Envíos.
 *
 * Se lee de `order_master.coverage`, la definición canónica (`order_coverage_for`)
 * — la misma columna que filtra el Master. Mejor esfuerzo: si la lectura falla,
 * las filas vuelven sin cobertura y caen en «Sin pedido vinculado», que el
 * filtro deja visible por defecto. Nunca se esconde una guía por no saber.
 */
async function withOrderCoverage(
  sb: SupabaseClient,
  rows: ShipmentRow[],
): Promise<ShipmentRow[]> {
  const orderIds = Array.from(
    new Set(rows.map((r) => r.order_id).filter((id): id is string => !!id)),
  );
  if (!orderIds.length) return rows;
  const byOrder = new Map<string, string | null>();
  for (const part of chunk(orderIds, 300)) {
    const { data, error } = await sb
      .from("order_master")
      .select("order_id,coverage")
      .in("order_id", part);
    if (error) return rows;
    for (const r of (data ?? []) as { order_id: string; coverage: string | null }[]) {
      byOrder.set(r.order_id, r.coverage);
    }
  }
  return rows.map((row) => ({
    ...row,
    order_coverage: row.order_id ? byOrder.get(row.order_id) ?? null : null,
  }));
}

/** Count of shipments matching a category set (exact, not row-capped). */
async function countByCategory(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeIds: string[],
  cats: string[],
): Promise<number> {
  if (esColaDeReprogramacion(cats)) return (await filasDeColaPendiente(sb, storeIds)).length;
  const { count } = await sb
    .from("shipments")
    .select("id", { count: "exact", head: true })
    .in("store_id", storeIds)
    .in("status_category", cats)
    .not("courier", "in", FUERA_DE_REPRO);
  return count ?? 0;
}

/**
 * Las filas de la cola Pendiente, solo lo justo para CONTARLAS.
 *
 * El chip no puede ser un `count` de cabecera: la anulación en Shopify se
 * recorta después de leer (`sinPedidoAnuladoEnShopify`), y un conteo que se
 * saltara ese paso volvería a decir un número distinto del de la tabla. Mismos
 * recortes de consulta que `getStoreShipments`, mismo recorte en memoria.
 */
async function filasDeColaPendiente(
  sb: SupabaseClient,
  storeIds: string[],
): Promise<{ id: string; order_id: string | null }[]> {
  const out: { id: string; order_id: string | null }[] = [];
  for (let from = 0; from < MAX_LIST; from += PAGE) {
    const { data, error } = await sb
      .from("shipments")
      .select("id,order_id")
      .in("store_id", storeIds)
      .in("status_category", ["pending"])
      .not("courier", "in", FUERA_DE_REPRO)
      .or(YA_SALIO_O_NO_ES_ALICLIK)
      .neq("courier", SALIDA_POR_DEFINIR)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) break;
    const rows = (data ?? []) as { id: string; order_id: string | null }[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return sinPedidoAnuladoEnShopify(sb, out);
}

/** Tally shipments into the view buckets (for tab badges). Uses exact COUNT
 *  queries (head-only) so the totals are never truncated by the row cap. */
export async function getShipmentCounts(
  storeIds: string[],
): Promise<Record<ShipmentView, number>> {
  const out: Record<ShipmentView, number> = {
    pendiente: 0,
    en_ruta: 0,
    entregado: 0,
    anulado: 0,
    transferido: 0,
    revision: 0,
  };
  if (!storeIds.length) return out;
  const sb = await createServerSupabase();
  const [revision, pendiente, en_ruta, entregado, anulado, transferido] = await Promise.all([
    (async () => {
      const { count } = await sb
        .from("shipments")
        .select("id", { count: "exact", head: true })
        .in("store_id", storeIds)
        .eq("matched", false)
        .in("status_category", REVIEW_CATEGORIES)
        .or("match_method.is.null,match_method.neq.dismissed");
      return count ?? 0;
    })(),
    (async () => {
      // El chip suma las dos mitades porque la tabla muestra las dos. Sale de la
      // MISMA función que la lista: contar por otro camino es cómo el número
      // acaba diciendo una cosa y las filas otra.
      const [pendientes, recuperables] = await Promise.all([
        countByCategory(sb, storeIds, ["pending"]),
        guiasPorRecuperar(sb, storeIds, RECUPERAR_COUNT_COLUMNS),
      ]);
      return pendientes + recuperables.length;
    })(),
    countByCategory(sb, storeIds, ["in_route"]),
    countByCategory(sb, storeIds, ["delivered"]),
    countByCategory(sb, storeIds, ["closed"]),
    countByCategory(sb, storeIds, ["transferred"]),
  ]);
  return { pendiente, en_ruta, entregado, anulado, transferido, revision };
}

/** Unmatched shipments awaiting manual linking (the "Por revisar" queue). */
export async function getReviewShipments(storeIds: string[]): Promise<ShipmentRow[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  const fetchRows = (columns: string) => sb
    .from("shipments")
    .select(columns)
    .in("store_id", storeIds)
    .eq("matched", false)
    .in("status_category", REVIEW_CATEGORIES)
    .or("match_method.is.null,match_method.neq.dismissed")
    .order("created_at", { ascending: false })
    .limit(1000);
  let result = await fetchRows(SHIPMENT_COLUMNS);
  if (result.error) result = await fetchRows(LEGACY_SHIPMENT_COLUMNS);
  const rows = ((result.data as unknown as ShipmentRow[]) ?? []).map(withEnhancementDefaults);
  return withCurrentFenixEligibility(sb, rows);
}

/** Global search across all accessible shipments (RLS-scoped) by guide code
 *  (aliclik OR fenix), order name (#KP…) or customer phone. */
export async function searchShipmentsQuery(query: string): Promise<ShipmentRow[]> {
  const { text: q, phoneTerms } = shipmentSearchTerms(query);
  if (q.length < 2) return [];
  const sb = await createServerSupabase();
  const like = `%${q}%`;
  const filters = [
    `guide_code.ilike.${like}`,
    `order_name.ilike.${like}`,
    `customer_phone.ilike.${like}`,
    ...phoneTerms.map((phone) => `customer_phone.ilike.%${phone}%`),
  ];
  const fetchRows = (columns: string) => sb
    .from("shipments")
    .select(columns)
    .or(filters.join(","))
    .order("updated_at", { ascending: false })
    .limit(50);
  let result = await fetchRows(SHIPMENT_COLUMNS);
  if (result.error) result = await fetchRows(LEGACY_SHIPMENT_COLUMNS);
  const rows = ((result.data as unknown as ShipmentRow[]) ?? []).map(withEnhancementDefaults);
  return withCurrentFenixEligibility(sb, await withRecoveryState(sb, rows));
}

export interface OrderLinkCandidate {
  id: string;
  name: string | null;
  customer_phone: string | null;
  created_at: string | null;
}

/** Search accessible orders (RLS-scoped) by order name or phone, to manually
 *  link a shipment. `orders` has no customer-name column, so results are
 *  distinguished by order number + phone + date. */
export async function searchOrdersForLink(query: string): Promise<OrderLinkCandidate[]> {
  const q = query.trim().replace(/[,()*%]/g, "");
  if (q.length < 2) return [];
  const sb = await createServerSupabase();
  const like = `%${q}%`;
  const { data } = await sb
    .from("orders")
    .select("id,name,customer_phone,created_at")
    .or(`name.ilike.${like},customer_phone.ilike.${like}`)
    .order("created_at", { ascending: false })
    .limit(20);
  return (data as OrderLinkCandidate[]) ?? [];
}

/** A shipment + its call history (RLS-scoped). Drives the drawer. */
const LINEAGE_COLUMNS =
  "id,courier,guide_code,delivery_status,status_category,fenix_shipment_id,created_via,created_at";
// Deploy safety: the app may ship before 0043 (created_via) is applied.
const LEGACY_LINEAGE_COLUMNS =
  "id,courier,guide_code,delivery_status,status_category,fenix_shipment_id,created_at";

function toLineageNode(shipment: ShipmentRow): ShipmentLineageNode {
  return {
    id: shipment.id,
    courier: shipment.courier,
    guide_code: shipment.guide_code,
    delivery_status: shipment.delivery_status,
    status_category: shipment.status_category,
    fenix_shipment_id: shipment.fenix_shipment_id,
    created_via: shipment.created_via ?? null,
    created_at: shipment.created_at ?? null,
  };
}

async function getShipmentLineage(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  shipment: ShipmentRow,
): Promise<ShipmentLineageNode[]> {
  // Try the current column set first and step down while 0043 is being applied.
  const selectLineage = async (
    build: (columns: string) => PromiseLike<{ data: unknown; error: unknown }>,
  ) => {
    let result = await build(LINEAGE_COLUMNS);
    if (result.error) result = await build(LEGACY_LINEAGE_COLUMNS);
    return result;
  };

  let candidates: ShipmentLineageNode[] = [];
  let candidateLookupSucceeded = false;
  if (shipment.order_id) {
    const { data, error } = await selectLineage((columns) =>
      sb.from("shipments").select(columns).eq("order_id", shipment.order_id).limit(100),
    );
    candidates = (data as ShipmentLineageNode[]) ?? [];
    candidateLookupSucceeded = !error;
  } else if (shipment.order_name) {
    const { data, error } = await selectLineage((columns) =>
      sb
        .from("shipments")
        .select(columns)
        .eq("store_id", shipment.store_id)
        .eq("order_name", shipment.order_name)
        .limit(100),
    );
    candidates = (data as ShipmentLineageNode[]) ?? [];
    candidateLookupSucceeded = !error;
  }

  const currentNode = toLineageNode(shipment);
  if (!candidates.some((candidate) => candidate.id === currentNode.id)) {
    candidates.push(currentNode);
  }
  let lineage = buildShipmentLineage(candidates, shipment.id);
  if (lineage.length > 1 || candidateLookupSucceeded) return lineage;

  // Rare unmatched rows can have neither an order id nor an order name. Follow
  // their explicit links directly; the chain is capped to avoid malformed loops.
  const seen = new Set<string>([shipment.id]);
  const ancestors: ShipmentLineageNode[] = [];
  let childId = shipment.id;
  for (let depth = 0; depth < 29; depth += 1) {
    const { data } = await selectLineage((columns) =>
      sb.from("shipments").select(columns).eq("fenix_shipment_id", childId).limit(1),
    );
    const parent = ((data as ShipmentLineageNode[]) ?? [])[0];
    if (!parent || seen.has(parent.id)) break;
    ancestors.unshift(parent);
    seen.add(parent.id);
    childId = parent.id;
  }

  const descendants: ShipmentLineageNode[] = [];
  let cursor = currentNode;
  for (let depth = 0; depth < 29 - ancestors.length; depth += 1) {
    if (!cursor.fenix_shipment_id || seen.has(cursor.fenix_shipment_id)) break;
    const { data } = await selectLineage((columns) =>
      sb.from("shipments").select(columns).eq("id", cursor.fenix_shipment_id!).maybeSingle(),
    );
    const child = data as ShipmentLineageNode | null;
    if (!child) break;
    descendants.push(child);
    seen.add(child.id);
    cursor = child;
  }
  lineage = [...ancestors, currentNode, ...descendants];
  return lineage;
}

export async function getShipmentWithCalls(
  shipmentId: string,
): Promise<{
  shipment: ShipmentRow;
  calls: ShipmentCallRow[];
  guideHistory: ShipmentHistoryGuide[];
  order: ShipmentOrderDetail | null;
  linkedFenixShipment: LinkedShipmentSummary | null;
  /**
   * La actividad del PEDIDO (sus `order_events`, lo más reciente primero, hasta
   * 40): confirmación, comentarios, estados del courier, plantillas, llamadas de
   * Anura… El historial de la guía solo tenía sus gestiones y el cajón se veía
   * vacío aunque el pedido tuviera vida (owner, 30-11-2026).
   */
  orderActivity: TimelineEntry[];
} | null> {
  const sb = await createServerSupabase();
  const fetchShipment = (columns: string) => sb
    .from("shipments")
    .select(columns)
    .eq("id", shipmentId)
    .maybeSingle();
  let shipmentResult = await fetchShipment(SHIPMENT_COLUMNS);
  if (shipmentResult.error) shipmentResult = await fetchShipment(LEGACY_SHIPMENT_COLUMNS);
  const shipment = shipmentResult.data;
  if (!shipment) return null;
  // El drawer enseña el mismo badge que la tabla, así que decide igual.
  const shipmentRow: ShipmentRow =
    (await withRecoveryState(sb, [withEnhancementDefaults(shipment as Partial<ShipmentRow>)]))[0] ??
    withEnhancementDefaults(shipment as Partial<ShipmentRow>);
  const lineage = await getShipmentLineage(sb, shipmentRow);
  const lineageIds = lineage.map((guide) => guide.id);
  // Deploy safety: the app may ship before 0042 is applied. Fall back to the
  // pre-0042 column set so the history keeps loading (just without the edit mark).
  const fetchCalls = (columns: string) =>
    sb
      .from("shipment_calls")
      .select(columns)
      .in("shipment_id", lineageIds)
      .order("occurred_at", { ascending: true });
  let historyResult = await fetchCalls(
    "id,shipment_id,store_id,agent,kind,new_status,note,next_followup_at,occurred_at,note_edited_at,note_edited_by",
  );
  if (historyResult.error) {
    historyResult = await fetchCalls(
      "id,shipment_id,store_id,agent,kind,new_status,note,next_followup_at,occurred_at",
    );
  }
  const historyCalls = historyResult.data;
  const callsByShipment = new Map<string, ShipmentCallRow[]>();
  for (const call of (historyCalls as unknown as ShipmentCallRow[]) ?? []) {
    const guideCalls = callsByShipment.get(call.shipment_id) ?? [];
    guideCalls.push(call);
    callsByShipment.set(call.shipment_id, guideCalls);
  }
  const guideHistory: ShipmentHistoryGuide[] = lineage.map((guide) => ({
    id: guide.id,
    courier: guide.courier,
    guide_code: guide.guide_code,
    delivery_status: guide.delivery_status,
    status_category: guide.status_category,
    fenix_shipment_id: guide.fenix_shipment_id,
    created_via: guide.created_via ?? null,
    created_at: guide.created_at ?? null,
    is_current: guide.id === shipmentId,
    calls: callsByShipment.get(guide.id) ?? [],
  }));
  const calls = [...(callsByShipment.get(shipmentId) ?? [])].reverse();
  let order: ShipmentOrderDetail | null = null;
  let linkedFenixShipment: LinkedShipmentSummary | null = null;
  if (shipmentRow.order_id) {
    const readOrder = (columns: string) =>
      sb.from("orders").select(columns).eq("id", shipmentRow.order_id!).maybeSingle();
    // Con `platform` (0274, MOM §38.12); sin la columna, se repite sin ella y el
    // pedido es de Shopify, como siempre.
    let orderRes = await readOrder("name,shopify_order_id,line_items,raw,platform,created_at");
    if (orderRes.error) orderRes = await readOrder("name,shopify_order_id,line_items,raw,created_at");
    const orderRow = orderRes.data as unknown as
      | (Omit<ShipmentOrderDetail, "shipping_address" | "platform"> & { raw?: unknown; platform?: unknown })
      | null;
    if (orderRow) {
      const platform = orderPlatform(orderRow.platform);
      let shippingAddress = shopifyShippingAddress(orderRow.raw);
      // COD apps often create a DraftOrder first. Older order syncs could omit
      // shippingAddress when Shopify rejected protected phone fields, while the
      // completed draft still retained the full destination locally.
      // Un pedido de WooCommerce no viene de un borrador de Shopify: su gid no
      // existe (MOM §38.12).
      if (!shippingAddress && orderRow.shopify_order_id && platform === "shopify") {
        const { data: draft } = await sb
          .from("draft_orders")
          .select("address1,referencia,district,province,customer_name,customer_phone")
          .eq("order_gid", `gid://shopify/Order/${orderRow.shopify_order_id}`)
          .maybeSingle();
        const draftAddress = draft as {
          address1?: string | null;
          referencia?: string | null;
          district?: string | null;
          province?: string | null;
          customer_name?: string | null;
          customer_phone?: string | null;
        } | null;
        if (draftAddress?.address1) {
          shippingAddress = {
            address1: draftAddress.address1,
            address2: draftAddress.referencia ?? null,
            city: draftAddress.district ?? null,
            province: draftAddress.province ?? null,
            name: draftAddress.customer_name ?? null,
            phone: draftAddress.customer_phone ?? null,
            // Un borrador no pasa por el checkout: Shopify no lo geocodifica.
            latitude: null,
            longitude: null,
          };
        }
      }
      // La foto no viene en el line item de Shopify: se adjunta desde el espejo
      // (migración 0164), igual que en el Master de Pedidos. Sin espejo, la
      // miniatura degrada a la inicial y el cajón carga igual.
      const rawItems = orderRow.line_items ?? [];
      const images = await productImagesFor(
        sb,
        shipmentRow.store_id,
        rawItems.map((i) => i.product_id),
      );
      order = {
        name: orderRow.name,
        shopify_order_id: orderRow.shopify_order_id,
        line_items: rawItems.map((item) => ({
          ...item,
          image_url: item.product_id ? images.get(item.product_id) ?? null : null,
        })),
        shipping_address: shippingAddress,
        platform,
        created_at: (orderRow as { created_at?: string | null }).created_at ?? null,
      };
    }
  }
  if (shipmentRow.fenix_shipment_id) {
    const child = lineage.find((guide) => guide.id === shipmentRow.fenix_shipment_id);
    linkedFenixShipment = child
      ? {
          id: child.id,
          courier: child.courier,
          guide_code: child.guide_code,
          delivery_status: child.delivery_status,
          status_category: child.status_category,
        }
      : null;
  }
  // The queue only recalculates pending rows for performance, but the drawer
  // must always show a fresh Fenix gate. This matters for audited exceptions on
  // cancelled guides: stock can be added after the guide was marked Anulado.
  const [currentShipment] = await withCurrentFenixEligibility(sb, [shipmentRow]);
  return {
    shipment: currentShipment ?? shipmentRow,
    calls,
    guideHistory,
    order,
    linkedFenixShipment,
    orderActivity: shipmentRow.order_id ? await loadOrderActivity(sb, shipmentRow.order_id) : [],
  };
}

/** La actividad del pedido para el cajón: sus `order_events`, lo más reciente primero. Nunca lanza. */
async function loadOrderActivity(sb: SupabaseClient, orderId: string): Promise<TimelineEntry[]> {
  const { data, error } = await sb
    .from("order_events")
    .select("*")
    .eq("order_id", orderId)
    .order("occurred_at", { ascending: false })
    .limit(ORDER_ACTIVITY_LIMIT);
  if (error || !data?.length) return [];
  const events = data as unknown as OrderEventRow[];
  const actorIds = [...new Set(events.map((e) => e.actor).filter((v): v is string => typeof v === "string" && v.length > 0))];
  const names = actorIds.length ? await resolveEmails(actorIds) : new Map<string, string>();
  return orderEventsToTimeline(events, names);
}

const ORDER_ACTIVITY_LIMIT = 40;


/**
 * Métricas de reprogramación Kapso→Fénix: junta las guías Fénix HIJAS (las que
 * nació cada reprogramación confirmada en el dashboard, vía fenix_shipment_id)
 * y las agrega con computeReprogramStats. RLS-scoped; paginado + chunked para
 * ser inmune al tope de ~1000 filas de PostgREST.
 */
/** Filas crudas de las guías Fénix hijas (reprogramaciones) con su asesor +
 *  nombres resueltos, para recomputar cortes por rango en el cliente. */
export async function getReprogramRows(
  storeIds: string[],
): Promise<{ rows: ReprogramChildRow[]; asesorNames: Record<string, string> }> {
  const built = await buildReprogramRows(storeIds);
  return built;
}

export async function getReprogramStats(storeIds: string[]): Promise<ReprogramStats> {
  const { rows, asesorNames } = await buildReprogramRows(storeIds);
  const stats = computeReprogramStats(rows, Date.now());
  stats.asesorNames = asesorNames;
  return stats;
}

export type ReproDayAgentNamed = ReproDayAgentCount & { name: string };

/** Productividad por asesora en Repro Provincia entre `startIso` (incluido) y
 *  `endIso` (no): gestiones, resultados y pedidos distintos. Lee también las
 *  filas sin actor: las del agente de voz (`reproDayActor`), que «Gestión por
 *  persona» descarta para contarlo por sus llamadas. */
async function getReproByAgent(
  storeIds: string[],
  { startIso, endIso }: { startIso: string; endIso: string },
): Promise<ReproDayAgentNamed[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();

  const calls: ReproDayCall[] = [];
  for (let from = 0; from < MAX_LIST * 4; from += PAGE) {
    const { data, error } = await sb
      .from("shipment_calls")
      .select("agent, kind, new_status, shipment_id, note, shipment:shipments(order_id, delivery_status)")
      .in("store_id", storeIds)
      .gte("occurred_at", startIso)
      .lt("occurred_at", endIso)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) break;
    const batch =
      (data as unknown as {
        agent: string | null;
        kind: string;
        new_status: string | null;
        shipment_id: string | null;
        note: string | null;
        shipment: { order_id: string | null; delivery_status: string | null } | null;
      }[]) ?? [];
    for (const r of batch) {
      calls.push({
        agent: r.agent,
        kind: r.kind,
        newStatus: r.new_status,
        shipmentId: r.shipment_id,
        orderId: r.shipment?.order_id ?? null,
        delivered: r.shipment?.delivery_status === "entregado",
        note: r.note,
      });
    }
    if (batch.length < PAGE) break;
  }

  const counts = aggregateReproDay(calls);
  if (!counts.length) return [];
  const emails = await resolveEmails(counts.map((c) => c.agent).filter((a) => !isVoiceAgentKey(a)));
  const voiceNames: Record<string, string> = {
    [VOICE_AGENT_KEY]: VOICE_AGENT_NAME,
    [VOICE_AGENT_TELNYX_KEY]: VOICE_AGENT_TELNYX_NAME,
    [VOICE_AGENT_ELEVENLABS_KEY]: VOICE_AGENT_ELEVENLABS_NAME,
  };
  return counts.map((c) => ({ ...c, name: voiceNames[c.agent] ?? emails.get(c.agent) ?? c.agent }));
}

/**
 * «Agentes de voz: comparación» (MOM §11.8): llamadas reales entre dos días de
 * Lima, ambos incluidos. Null si el rango no vale o la lectura falla. Solo
 * llamadas de pedido: las del agente de leads (MOM §33) tienen su propio
 * tablero y aquí inflarían las del Agente ElevenLabs.
 */
export async function getVoiceScore(storeIds: string[], from: string, to: string): Promise<VoiceScoreRow[] | null> {
  const bounds = voiceScoreBounds(from, to);
  if (!storeIds.length || !bounds) return null;
  const sb = await createServerSupabase();

  type Row = Omit<VoiceScoreCall, "salidaOk" | "costo"> & { salida_ok: boolean | null; costo: number | null };
  const calls: VoiceScoreCall[] = [];
  for (let offset = 0; offset < MAX_LIST * 4; offset += PAGE) {
    const { data, error } = await sb
      .from("voice_calls")
      .select(
        "telephony, provider, order_id, started_at, outcome, error, salida_ok:outcome_payload->salida_swayp->ok, costo:telephony_response->costo->total",
      )
      .in("store_id", storeIds)
      .eq("mode", "real")
      .eq("purpose", "order")
      .gte("queued_at", bounds.startIso)
      .lt("queued_at", bounds.endIso)
      .order("queued_at", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) return null;
    const batch = (data as unknown as Row[]) ?? [];
    for (const r of batch) {
      calls.push({ ...r, salidaOk: r.salida_ok === true, costo: typeof r.costo === "number" ? r.costo : null });
    }
    if (batch.length < PAGE) break;
  }
  return aggregateVoiceScore(calls);
}

/**
 * «Gestión por persona» (MOM §11.8): asesoras y agentes de voz en una tabla,
 * entre dos días de Lima, ambos incluidos. Null si el rango no vale o la
 * lectura de los agentes falla.
 */
export async function getTeamScore(storeIds: string[], from: string, to: string): Promise<TeamScore | null> {
  const bounds = voiceScoreBounds(from, to);
  if (!storeIds.length || !bounds) return null;
  const [people, agents] = await Promise.all([getReproByAgent(storeIds, bounds), getVoiceScore(storeIds, from, to)]);
  if (!agents) return null;
  return buildTeamScore(people, agents);
}

/**
 * Las llamadas del agente abiertas ahora mismo (marcando o en conversación),
 * solo reales, para «Llamando ahora» en Envíos (MOM §11.8). Una llamada
 * caducada no se muestra: el barrido la cerrará y no hay nadie al teléfono.
 * Null si la lectura falla, para que la pantalla conserve lo último que vio.
 * Solo de pedido: una de lead (MOM §33) no tiene pedido que mostrar.
 */
export async function getLiveVoiceCalls(storeIds: string[]): Promise<LiveVoiceCall[] | null> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  const { data, error } = await sb
    .from("voice_calls")
    .select("id, order_id, agent_number, phone, status, telephony, provider, dialed_at, started_at, orders(name)")
    .in("store_id", storeIds)
    .eq("mode", "real")
    .eq("purpose", "order")
    .in("status", ["dialing", "in_progress"])
    .order("dialed_at", { ascending: true });
  if (error) return null;
  type Row = {
    id: string;
    order_id: string;
    agent_number: string;
    phone: string;
    status: "dialing" | "in_progress";
    telephony: string | null;
    provider: string | null;
    dialed_at: string | null;
    started_at: string | null;
    orders: { name: string | null } | { name: string | null }[] | null;
  };
  const now = new Date();
  return ((data ?? []) as unknown as Row[])
    .filter((r) => !isStale(r, now))
    .map((r) => {
      const order = Array.isArray(r.orders) ? r.orders[0] : r.orders;
      return {
        orderId: r.order_id,
        orderName: order?.name ?? null,
        agent: liveAgentName(r.telephony, r.provider),
        phase: r.status,
        since: (r.status === "in_progress" ? r.started_at : r.dialed_at) ?? r.dialed_at ?? now.toISOString(),
      };
    });
}

/**
 * La línea «Ahora» de Envíos: lo que el agente llama, la última llamada que
 * terminó y la próxima pasada del barrido, con la misma regla de horario que el
 * barrido (`withinVoiceHours`). Null si la lectura falla.
 */
export async function getVoiceLiveStatus(storeIds: string[]): Promise<VoiceLiveStatus | null> {
  if (!storeIds.length) return { calls: [], last: null, nextPassAt: null };
  const sb = await createServerSupabase();
  const [calls, lastRes, storesRes] = await Promise.all([
    getLiveVoiceCalls(storeIds),
    sb
      .from("voice_calls")
      .select("status, outcome, error, started_at, ended_at, telephony, provider, orders(name)")
      .in("store_id", storeIds)
      .eq("mode", "real")
      // La última de Reproprovincia: una de lead saldría sin pedido y con un
      // resultado que esta línea no conoce (MOM §33).
      .eq("purpose", "order")
      .in("status", ["completed", "failed"])
      .not("ended_at", "is", null)
      .order("ended_at", { ascending: false })
      .limit(1),
    sb
      .from("stores")
      .select("voice_recovery_enabled, voice_recovery_auto, voice_recovery_hour_start, voice_recovery_hour_end")
      .in("id", storeIds),
  ]);
  if (calls === null || lastRes.error || storesRes.error) return null;
  type Last = {
    status: string;
    outcome: string | null;
    error: string | null;
    started_at: string | null;
    ended_at: string;
    telephony: string | null;
    provider: string | null;
    orders: { name: string | null } | { name: string | null }[] | null;
  };
  const l = ((lastRes.data ?? []) as unknown as Last[])[0];
  const order = l ? (Array.isArray(l.orders) ? l.orders[0] : l.orders) : null;
  type Store = {
    voice_recovery_enabled: boolean;
    voice_recovery_auto: boolean;
    voice_recovery_hour_start: number;
    voice_recovery_hour_end: number;
  };
  const now = new Date();
  // Con varias tiendas, la pasada más próxima de las que tienen el automático encendido.
  const passes = ((storesRes.data ?? []) as Store[])
    .filter((st) => st.voice_recovery_enabled && st.voice_recovery_auto)
    .map((st) => nextVoicePass(now, (d) => withinVoiceHours(d, st.voice_recovery_hour_start, st.voice_recovery_hour_end)))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  return {
    calls,
    last: l
      ? { orderName: order?.name ?? null, agent: liveAgentName(l.telephony, l.provider), result: lastCallResult(l), endedAt: l.ended_at }
      : null,
    nextPassAt: passes[0]?.toISOString() ?? null,
  };
}

async function buildReprogramRows(
  storeIds: string[],
): Promise<{ rows: ReprogramChildRow[]; asesorNames: Record<string, string> }> {
  const sb = await createServerSupabase();
  // Padres con guía Fénix: id (para atribuir el asesor) + child id (métricas).
  const parentToChild = new Map<string, string>(); // parentId → childId
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await sb
      .from("shipments")
      .select("id, fenix_shipment_id")
      .in("store_id", storeIds)
      .not("fenix_shipment_id", "is", null)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) break;
    const batch = (data as { id: string; fenix_shipment_id: string | null }[]) ?? [];
    for (const r of batch) if (r.fenix_shipment_id) parentToChild.set(r.id, r.fenix_shipment_id);
    if (batch.length < 1000) break;
  }
  const childIds = [...parentToChild.values()];
  const childToParent = new Map<string, string>();
  for (const [p, c] of parentToChild) childToParent.set(c, p);

  // Asesor que confirmó cada reprogramación: el log kind='reroute' ("Guía Fénix
  // creada") queda en el PADRE con el agente. Un padre puede tener más de un log
  // (reintentos); nos quedamos con el primero con agente.
  const agentByParent = new Map<string, string>();
  for (const part of chunk([...parentToChild.keys()], 300)) {
    const { data } = await sb
      .from("shipment_calls")
      .select("shipment_id, agent, occurred_at")
      .in("shipment_id", part)
      .eq("kind", "reroute")
      .not("agent", "is", null)
      .order("occurred_at", { ascending: true });
    for (const r of (data as { shipment_id: string; agent: string | null }[]) ?? []) {
      if (r.agent && !agentByParent.has(r.shipment_id)) agentByParent.set(r.shipment_id, r.agent);
    }
  }

  const rows: ReprogramChildRow[] = [];
  for (const part of chunk(childIds, 300)) {
    const { data } = await sb
      .from("shipments")
      .select("id, store_id, created_at, delivery_status")
      .in("id", part);
    for (const r of (data as { id: string; store_id: string | null; created_at: string | null; delivery_status: string }[]) ?? []) {
      const parentId = childToParent.get(r.id);
      rows.push({
        storeId: r.store_id,
        createdAt: r.created_at,
        status: r.delivery_status,
        agent: parentId ? agentByParent.get(parentId) ?? null : null,
        fenix: true,
      });
    }
  }

  // Reprogramaciones ALICLIK: la guía sigue en Aliclik (sin guía hija), marcada
  // por reroute_outcome. Cuentan como reprogramación confirmada por su asesor,
  // pero NO como "entregado por Fénix" (fenix: false). Se atribuyen al log
  // 'reroute' más reciente con agente (la reprogramación que las dejó así); su
  // fecha de confirmación es la de ese log.
  const aliclik: { id: string; store_id: string | null; delivery_status: string }[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await sb
      .from("shipments")
      .select("id, store_id, delivery_status")
      .in("store_id", storeIds)
      .is("fenix_shipment_id", null)
      .in("reroute_outcome", ALICLIK_REPROGRAM_OUTCOMES)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) break;
    const batch = (data as { id: string; store_id: string | null; delivery_status: string }[]) ?? [];
    aliclik.push(...batch);
    if (batch.length < 1000) break;
  }
  const aliclikMeta = new Map<string, { agent: string | null; at: string | null }>();
  for (const part of chunk(aliclik.map((a) => a.id), 300)) {
    const { data } = await sb
      .from("shipment_calls")
      .select("shipment_id, agent, occurred_at")
      .in("shipment_id", part)
      .eq("kind", "reroute")
      .not("agent", "is", null)
      .order("occurred_at", { ascending: false });
    for (const r of (data as { shipment_id: string; agent: string | null; occurred_at: string | null }[]) ?? []) {
      if (!aliclikMeta.has(r.shipment_id)) aliclikMeta.set(r.shipment_id, { agent: r.agent, at: r.occurred_at });
    }
  }
  for (const a of aliclik) {
    const meta = aliclikMeta.get(a.id);
    rows.push({
      storeId: a.store_id,
      createdAt: meta?.at ?? null,
      status: a.delivery_status,
      agent: meta?.agent ?? null,
      fenix: false,
    });
  }

  // Resolver nombres de los asesores presentes (emails, como en Productividad).
  const agentIds = [...new Set(rows.map((r) => r.agent).filter((a): a is string => !!a))];
  let asesorNames: Record<string, string> = {};
  if (agentIds.length) {
    const emails = await resolveEmails(agentIds);
    asesorNames = Object.fromEntries(agentIds.map((id) => [id, emails.get(id) ?? id]));
  }
  return { rows, asesorNames };
}
