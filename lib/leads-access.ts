// RLS-scoped reads for the leads module (queue views, lead detail, counts).

import { createServerSupabase } from "@/lib/db";
import { filterRoutedLeads, getLeadRoutingScope, type LeadRoutingScope } from "@/lib/lead-routing-access";
import { sortPorLlamar } from "@/lib/lead-queue-order";
import { CALL_QUEUE_FILTER } from "@/lib/lead-call-queue";
import { leadCartDetailOf } from "@/lib/lead-cart-detail";
import {
  combinePriorOrders,
  firstProductTitle,
  historyNetAmount,
  HISTORY_PRIOR_LIMIT,
  type HistoryPriorRow,
  type LocalPriorRow,
} from "@/lib/customer-history-merge";
import { orderAdminLink, orderPlatform } from "@/lib/order-admin-url";
import {
  cartPhoneVariants,
  mergeCustomerCarts,
  summarizeCarts,
  type ArchiveCartRow,
  type CustomerCarts,
  type MirrorDraftRow,
} from "@/lib/customer-carts";
import {
  customerPhoneVariants,
  HISTORY_ADDRESS_COLUMNS,
  KAPTA_ADDRESS_COLUMNS,
  KNOWN_ADDRESSES_SCAN,
  pickKnownAddresses,
  type HistoryAddressRow,
  type KaptaAddressRow,
  type KnownAddress,
} from "@/lib/lead-known-addresses";
import type { AliclikHealthState } from "@/lib/aliclik-health";
import { loadAliclikHealthState } from "@/lib/aliclik-health-access";
import type { LeadCallRow, LeadRow, OrderPlatform } from "@/lib/types";
import type { DistrictCoverageRule } from "@/lib/district-coverage";
import type { PedidoPrevio } from "@/lib/pedido-duplicado";
import { sortHandoffWithPendingVouchers } from "@/lib/pending-voucher";
import { noteQueueAliveError, withQueueAlive } from "@/lib/lead-queue-silence";
import { LEAD_CALLBACK_VIEW_TITLE, callbackSinceIso } from "@/lib/lead-callback";
import {
  countExtraPendingVoucherLeads,
  loadPendingVoucherLeads,
  loadPendingVouchers,
} from "@/lib/pending-voucher-access";
import {
  buildAnomalyReport,
  EMPTY_REPORT,
  localDay,
  type AnomalyReport,
  type AnomalyRow,
} from "@/lib/ingest-anomalies";

export type LeadView = "por_llamar" | "handoff" | "yape" | "seguimientos" | "devolvieron" | "ganados" | "perdidos";

export const LEAD_VIEWS: { key: LeadView; label: string }[] = [
  { key: "por_llamar", label: "Por llamar" },
  { key: "handoff", label: "⚡ Atender ahora" },
  { key: "yape", label: "🔥 Yape/Shalom" },
  { key: "seguimientos", label: "Seguimientos" },
  // Owner, 08-12-2026 (lib/lead-callback.ts): quienes devolvieron la llamada en los últimos 7 días, aunque ya se
  // hayan atendido. Sin reparto, como Ganados y Perdidos.
  { key: "devolvieron", label: LEAD_CALLBACK_VIEW_TITLE },
  { key: "ganados", label: "Ganados" },
  { key: "perdidos", label: "Perdidos" },
];

/** Ventana de "frescura" de un handoff: si el cliente no escribe hace más de
 *  esto, sale de "Atender ahora" (el cron lo devuelve a la cola normal). */
export const HANDOFF_FRESH_HOURS = 24;

/** ISO del corte de frescura de handoffs (now − HANDOFF_FRESH_HOURS). */
export function handoffFreshCutoffIso(nowMs = Date.now()): string {
  return new Date(nowMs - HANDOFF_FRESH_HOURS * 3_600_000).toISOString();
}

const LEADS_PAGE_SIZE = 1000;
/**
 * Lo más que se lee de una vista. 20.000 hasta el 07-12-2026; ese día «Todas»
 * iba en ~17.400 y el owner aprobó subirlo a 30.000 junto con sacar de «Por
 * llamar» a los leads callados hace más de 96 días (lib/lead-queue-silence.ts).
 */
export const LEADS_PAGE_CAP = 30_000;
// Keep the queue payload lean: the drawer refetches the full row on open. Every
// field below is used by the list, its facets, or the drawer's instant shell.
const LEAD_BOARD_SELECT = [
  "id",
  "store_id",
  "phone",
  "name",
  "first_seen_at",
  "last_interaction_at",
  "kapso_conversation_id",
  "handoff_reason",
  "handoff_context",
  "handoff_at",
  "category",
  "status",
  "needs_attention",
  "call_queue_ready",
  "call_attempt_count",
  "next_followup_at",
  "contact_opt_out_at",
  "has_order",
  "order_id",
  "district",
  "cart_value",
  "cart_item_count",
  "cart_summary",
  "draft_order_gid",
  "draft_order_name",
  "draft_order_status",
  "draft_order_url",
  "province",
  "region", // 0013; el filtro de cobertura la lee (lib/lead-coverage.ts)
  "referencia",
  "address1",
  "ship_name",
  "inbound_count",
  "first_inbound_text",
  "last_product_handle",
  "entry_product",
  "interest_product",
  "cart_product_handle",
  "cart_count_48h",
  "source",
  "ad_id",
  "ad_headline",
  // Sin `ctwa_clid` (08-12-2026): el id del clic del anuncio pesaba 1,5 MB en la
  // cola y la lista no lo muestra. La ficha lo lee de la fila completa
  // (`getLeadWithCalls`, select *).
  "wa_phone_number_id",
  "last_inbound_at",
  // «Devolvieron la llamada» (0372, lib/lead-callback.ts): cuándo, a quién y cuántas veces.
  "callback_at",
  "callback_user_id",
  "callback_count",
  "claimed_by",
  "claimed_at",
  // La versión de cada lead (la sube `leads_touch` en cada cambio): con ella la
  // recarga parcial de «Por llamar» sabe qué cambió y comprueba que la lista
  // del navegador es la misma del servidor (lib/leads-delta.ts, 28-11-2026).
  "updated_at",
].join(",");

// Deployment safety: the app can ship before 0043 is applied. Without this the
// whole select errors and the board renders EMPTY (not just missing the hook).
//
// `last_product_handle` (0140) entra por la misma puerta y por la misma razón:
// mientras la migración no corra, la cola tiene que seguir dibujándose sin el
// filtro de producto en vez de quedarse en blanco.
const COLUMNAS_CON_MIGRACION_PENDIENTE = new Set([
  "entry_product",
  "interest_product",
  "call_queue_ready",
  "call_attempt_count",
  "first_inbound_text",
  "last_product_handle",
  "cart_product_handle",
  "cart_count_48h", // 0207: sin ella la cola se ordena como antes, sin el factor
  "callback_at", // 0372: sin ellas la fila no dice a quién devolvió la llamada
  "callback_user_id",
  "callback_count",
]);
const LEAD_BOARD_SELECT_LEGACY = LEAD_BOARD_SELECT.split(",")
  .filter((c) => !COLUMNAS_CON_MIGRACION_PENDIENTE.has(c))
  .join(",");

/** Cuántas filas carga la página por vista. "Por llamar" se filtra y cuenta en
 *  cliente (jerarquía de facetas), así que necesita el universo completo; el
 *  resto se acota para que la carga inicial siga siendo rápida. Compartido para
 *  que la UI SEPA si lo que tiene en memoria está truncado (p. ej. antes de
 *  exportar una audiencia completa). */
export const LEADS_VIEW_LIMIT = 200;

/**
 * A qué tiendas mira la cola. Una sola, o varias con la opción "Todas".
 *
 * Es SIEMPRE un array, incluso para una tienda: `in ("store_id", [x])` usa el
 * mismo indice `(store_id, ...)` que `eq` PARA FILTRAR, asi que no hay dos
 * caminos que mantener ni un `if` que se pueda olvidar en una de las siete
 * vistas. Para ORDENAR no es lo mismo: con `= ANY` el planificador no da por
 * ordenado lo que sale del indice y lo vuelve a ordenar entero. Aqui las vistas
 * se cortan en 200 y «Por llamar» ordena por id, que ningun indice de la cola
 * sirve con o sin `eq`; pero donde se drenan miles de filas por un indice
 * ordenado hay que pedir tienda por tienda con `eq` (ver getLeadsForDashboard).
 *
 * NO mezcla nada por dentro: cada lead sigue siendo su fila, con su tienda. Lo
 * unico que cambia es que la consulta deja de acotarse a una. La RLS sigue
 * decidiendo cuales de esas tiendas puede ver quien mira.
 */
export type StoreScope = string[];

/** Valor de `?store=` que significa "todas las que puedo ver". */
export const ALL_STORES = "all";

export function leadsViewLimit(view: LeadView): number | null {
  return view === "por_llamar" ? null : LEADS_VIEW_LIMIT;
}

export async function getStoreLeads(
  storeIds: StoreScope,
  view: LeadView,
  limit: number | null = LEADS_VIEW_LIMIT,
): Promise<LeadRow[]> {
  return (await getStoreLeadsRead(storeIds, view, limit)).rows;
}

/**
 * Como `getStoreLeads`, y además dice si la lectura llegó al tope de
 * `LEADS_PAGE_CAP` filas (27-11-2026). Al llegar, los leads que pasan el tope
 * quedan fuera de la lista y de sus conteos, y los ids son al azar: no son los
 * más viejos, son unos cualesquiera. Antes pasaba sin que nadie lo supiera; la
 * pantalla lo avisa y la línea `[leads] carga` lo cuenta (`tope`).
 */
export async function getStoreLeadsRead(
  storeIds: StoreScope,
  view: LeadView,
  limit: number | null = LEADS_VIEW_LIMIT,
): Promise<{ rows: LeadRow[]; capped: boolean }> {
  if (!storeIds.length) return { rows: [], capped: false };
  const sb = await createServerSupabase();
  const routingRead = getLeadRoutingScope(storeIds);
  const buildQuery = (select: string = LEAD_BOARD_SELECT, count?: "exact") => {
    let q = sb
      .from("leads")
      .select(select, count ? { count } : undefined)
      .in("store_id", storeIds);
    switch (view) {
      case "por_llamar":
        // Fuera quien lleva más de 96 días callado (07-12-2026; `queue_alive`, 0369).
        q = withQueueAlive(q
          .in("category", ["open", "hot"])
          .neq("status", "yape_por_verificar")) // payment-pending leads live in the Yape/Shalom tab
          // Solo por `id`: la cola se carga ENTERA y se ordena aquí
          // (sortPorLlamar). Ordenar en la base las filas anchas de la cola
          // —~7.000 con 40 columnas— desbordaba a disco en CADA página de cada
          // refresco: 15 millones de bloques temporales escritos, la segunda
          // consulta más cara de la base (02-10-2026).
          .order("id", { ascending: true });
        break;
      case "handoff":
        // "Atender ahora": handoffs del bot ocurridos en las últimas
        // HANDOFF_FRESH_HOURS y aún sin gestionar (needs_attention). El más
        // antiguo primero (el que más espera arriba). Se filtra por handoff_at
        // (siempre seteado por applyHandoff), NO por last_inbound_at — que
        // applyHandoff no puebla y dejaría la cola vacía. Sale al dispositionar
        // (needs_attention=false), al marcar resuelto, o cuando el cron lo
        // expira por antigüedad.
        q = q
          .eq("needs_attention", true)
          .gte("handoff_at", handoffFreshCutoffIso())
          .order("handoff_at", { ascending: true })
          .order("id", { ascending: true });
        break;
      case "yape":
        q = q
          .eq("status", "yape_por_verificar")
          .order("last_interaction_at", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "seguimientos":
        q = q
          .not("next_followup_at", "is", null)
          .lte("next_followup_at", new Date().toISOString())
          .order("next_followup_at", { ascending: true })
          .order("id", { ascending: true });
        break;
      case "devolvieron":
        // Los últimos LEAD_CALLBACK_DAYS días, el más reciente primero, atendidos o no (0372).
        q = q
          .gte("callback_at", callbackSinceIso(Date.now()))
          .order("callback_at", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "ganados":
        q = q
          .eq("category", "won")
          .order("updated_at", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "perdidos":
        q = q
          .eq("category", "lost")
          .order("updated_at", { ascending: false })
          .order("id", { ascending: true });
        break;
    }
    return q;
  };

  // SIN TOPE, LA COLA EMPIEZA A LEERSE YA (25-11-2026). Se lee entera con el
  // reparto que sea: el reparto solo decide después qué filas se devuelven. Antes
  // la lectura esperaba primero al reparto y recién ahí empezaba. Si el reparto
  // falla, esta función falla igual y lo leído se descarta: nunca se devuelve la
  // cola sin filtrar.
  const drainAll = () => (view === "por_llamar" ? drainLeadsById(buildQuery) : drainLeads(buildQuery));
  const early = limit === null ? drainAll() : null;
  // Si el reparto falla primero, que la lectura en curso no quede como un rechazo sin dueño.
  early?.catch(() => undefined);
  const routing = await routingRead;

  if (limit !== null && (!routing.enabled || view === "ganados" || view === "perdidos" || view === "devolvieron")) {
    // «Atender ahora»: los pagos por validar se leen a la par de la vista.
    const pendingIndex = view === "handoff" ? loadPendingVouchers(sb, storeIds) : null;
    let res = await buildQuery().limit(limit);
    let select = LEAD_BOARD_SELECT;
    if (res.error) {
      select = LEAD_BOARD_SELECT_LEGACY;
      res = await buildQuery(select).limit(limit);
    }
    const limited = (res.data as unknown as LeadRow[]) ?? [];
    if (pendingIndex) return { rows: await withPendingVoucherLeads(sb, storeIds, limited, select, await pendingIndex), capped: false };
    return { rows: view === "por_llamar" ? sortPorLlamar(limited) : limited, capped: false };
  }
  // «Por llamar» ordena solo por `id`: se drena por clave (`id > último`).
  // Las demás vistas ordenan por otra columna y siguen con rangos.
  const { rows: all, capped } = await (early ?? drainAll());
  // «Devolvieron la llamada» es un segmento para mirar: el reparto no lo recorta.
  let visible = view === "devolvieron" ? all : filterRoutedLeads(all, routing);
  if (view === "handoff") visible = filterRoutedLeads(await withPendingVoucherLeads(sb, storeIds, visible, LEAD_BOARD_SELECT, await loadPendingVouchers(sb, storeIds)), routing);
  const sorted = view === "por_llamar" ? sortPorLlamar(visible) : visible;
  return { rows: limit === null ? sorted : sorted.slice(0, limit), capped };
}

/**
 * «Atender ahora» con los comprobantes por validar delante (MOM §16.1).
 *
 * La clienta que ya pagó y espera —su clave, en agencia— sube aquí aunque el
 * bot no la haya derivado o su handoff haya caducado: se busca por
 * `leads.order_id` el lead de cada pedido con un comprobante en
 * `pendiente_revision` / `info_incompleta`, se le pone el motivo y va arriba.
 * No se escribe nada en `leads`: lo decide el pago, así que sale solo cuando
 * alguien lo valida o lo rechaza, igual que el pop-up de cobranza, y nadie
 * tiene que pulsar «Resuelto».
 *
 * Los handoffs de siempre siguen debajo, en su orden. Si la lectura de pagos
 * falla, la vista queda como era (no se inventa ni se quita a nadie).
 */
async function withPendingVoucherLeads(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeIds: StoreScope,
  handoffs: LeadRow[],
  select: string,
  index: Awaited<ReturnType<typeof loadPendingVouchers>>,
): Promise<LeadRow[]> {
  // Sin comprobantes, el mismo orden: las llamadas perdidas suben igual (02-12-2026).
  if (!index || !index.size) return sortHandoffWithPendingVouchers(handoffs);
  const voucherLeads = await loadPendingVoucherLeads<LeadRow>(sb, storeIds, index, select);
  if (!voucherLeads.length) return sortHandoffWithPendingVouchers(handoffs);
  const byId = new Map(voucherLeads.map((l) => [l.id, l]));
  // Un lead que ya estaba por un handoff conserva su fila; solo gana el motivo.
  const merged: LeadRow[] = handoffs.map((l) => (byId.has(l.id) ? { ...l, pending_voucher: byId.get(l.id)!.pending_voucher } : l));
  const present = new Set(handoffs.map((l) => l.id));
  for (const l of voucherLeads) if (!present.has(l.id)) merged.push(l);
  return sortHandoffWithPendingVouchers(merged);
}

// El orden de «Por llamar» vive en lib/lead-queue-order.ts: el navegador también
// lo usa al mezclar una recarga parcial (28-11-2026).
export { sortPorLlamar };

// ── La recarga parcial de «Por llamar» (28-11-2026; lib/leads-delta.ts) ──────

/** Lo poco que la recarga parcial lee de TODA la cola: la versión y lo que alimenta los mapas laterales. */
// `callback_user_id` y `callback_at` (0372): a quién devolvió la llamada entra en el mapa de nombres (lib/lead-callback.ts).
export const LEAD_VERSION_SELECT = "id,updated_at,store_id,phone,ad_id,wa_phone_number_id,claimed_by,claimed_at,callback_user_id,callback_at";

export interface LeadVersionRow {
  id: string;
  updated_at: string | null;
  store_id: string;
  phone: string | null;
  ad_id: string | null;
  wa_phone_number_id: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
  callback_user_id?: string | null;
  callback_at?: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function porLlamarFilter(q: any) {
  return withQueueAlive(q.in("category", ["open", "hot"]).neq("status", "yape_por_verificar"));
}

/**
 * La cola de «Por llamar» en versión liviana: los mismos leads que lee la
 * pantalla (mismo filtro, mismos tramos, mismo tope), con ocho columnas en vez
 * de cuarenta y ocho. El reparto lo aplica quien llama.
 */
export async function getPorLlamarVersions(storeIds: StoreScope): Promise<{ rows: LeadVersionRow[]; capped: boolean; failed: boolean }> {
  if (!storeIds.length) return { rows: [], capped: false, failed: false };
  const sb = await createServerSupabase();
  const buildQuery = (select: string = LEAD_VERSION_SELECT) =>
    porLlamarFilter(sb.from("leads").select(select).in("store_id", storeIds)).order("id", { ascending: true });
  let drained = await drainLeadSlices(buildQuery, LEAD_VERSION_SELECT);
  // Sin la 0369 la columna `queue_alive` no existe: otra vez, sin el corte.
  if (drained.queueAliveMissing) drained = await drainLeadSlices(buildQuery, LEAD_VERSION_SELECT);
  // Un tramo que falla deja la lista corta: aquí eso no se perdona.
  const failed = drained.firstReadFailed || drained.failed;
  return { rows: drained.rows as unknown as LeadVersionRow[], capped: drained.capped, failed };
}

/**
 * Los leads de `ids` que siguen en «Por llamar», con todas las columnas del
 * tablero, de a 100 ids. Un lote que falla corta la lectura (nunca una lista
 * parcial). Sin las columnas nuevas no hay recarga parcial: se lanza el error.
 */
export async function getPorLlamarRowsByIds(storeIds: StoreScope, ids: readonly string[]): Promise<LeadRow[]> {
  if (!storeIds.length || !ids.length) return [];
  const sb = await createServerSupabase();
  const out: LeadRow[] = [];
  const batches: string[][] = [];
  for (let at = 0; at < ids.length; at += 100) batches.push(ids.slice(at, at + 100));
  const results = await Promise.all(batches.map(async (batch) => {
    const read = () => porLlamarFilter(sb.from("leads").select(LEAD_BOARD_SELECT).in("store_id", storeIds).in("id", batch));
    let res = await read();
    // Sin la 0369, otra vez sin el corte.
    if (res.error && noteQueueAliveError(res.error)) res = await read();
    if (res.error) throw new Error("No se pudieron leer los leads que cambiaron.");
    return (res.data as unknown as LeadRow[] | null) ?? [];
  }));
  for (const rows of results) out.push(...rows);
  return out;
}

/**
 * Los leads de las tiendas que cambiaron desde `fromIso`, en cualquier estado
 * (los que salieron de la cola también cambiaron). Solo id y versión. Más de
 * `max`: `over` y la recarga es entera. Sin índice en `updated_at` la base
 * recorre las ~100.000 filas de `leads` en memoria: ~55 ms (medido el
 * 28-11-2026).
 */
export async function getLeadIdsChangedSince(storeIds: StoreScope, fromIso: string, max: number): Promise<{ versions: Map<string, string | null>; over: boolean }> {
  const versions = new Map<string, string | null>();
  if (!storeIds.length) return { versions, over: false };
  const sb = await createServerSupabase();
  let after: string | null = null;
  for (;;) {
    let q = sb.from("leads").select("id,updated_at").in("store_id", storeIds).gte("updated_at", fromIso).order("id", { ascending: true });
    if (after !== null) q = q.gt("id", after);
    const res = await q.limit(LEADS_PAGE_SIZE);
    if (res.error) throw new Error("No se pudo leer qué leads cambiaron.");
    const batch = (res.data as unknown as Array<{ id: string; updated_at: string | null }> | null) ?? [];
    for (const row of batch) versions.set(row.id, row.updated_at);
    if (versions.size > max) return { versions, over: true };
    if (batch.length < LEADS_PAGE_SIZE) return { versions, over: false };
    after = batch[batch.length - 1]!.id;
  }
}

/**
 * Dónde empieza cada tramo de ids de «Por llamar»: los que comienzan con 1, con
 * 2… hasta f. Son 15 cortes y 16 tramos; el primero no tiene piso y el último
 * no tiene techo, así que ningún id queda fuera sea cual sea su forma.
 */
const LEAD_ID_SLICE_STARTS: readonly string[] = [..."123456789abcdef"].map((digit) => `${digit}0000000-0000-0000-0000-000000000000`);

/** Tramos de «Por llamar» que se leen a la vez. */
export const LEAD_DRAIN_CONCURRENCY = 8;

/**
 * La cola entera de «Por llamar», por clave y en tramos a la vez.
 *
 * POR CLAVE (0312, revisión de rendimiento). Con rangos (`order by id offset
 * N`) cada página vuelve a recorrer `leads_pkey` desde el principio y descarta
 * lo de antes (medido el 06-11-2026: la página en 5.000 lee 43.000 bloques y
 * descarta 36.786 filas), y la primera con `count: "exact"` además cuenta todo.
 * Por clave cada página empieza donde acabó la anterior (`id > último`) y nada
 * se cuenta.
 *
 * EN TRAMOS A LA VEZ (owner, 25-11-2026: «es clave el tiempo de carga del
 * sistema»). Las páginas iban en serie —cada una necesita el último id de la
 * anterior—, y con 12.513 leads eran 13 viajes a la base uno detrás de otro:
 * la lista tardaba de 2,9 a 9,8 s, el 90 % de la carga de Leads, mientras la
 * base contestaba cada página en 42 ms. Lo que se esperaba era la fila. Los
 * ids son al azar, así que se reparten parejo por su primer dígito (medido ese
 * día: de 727 a 823 leads de la cola por dígito). Cada tramo se drena por clave
 * dentro de sus cortes, de a `LEAD_DRAIN_CONCURRENCY`: hoy un viaje por tramo,
 * dos tandas en total. Si la cola crece, un tramo sigue con su segunda página.
 * A la base le cuesta menos que antes: con los cortes usa dos índices a la vez
 * (10 ms y unos 950 bloques por tramo; la página de mil eran 21 ms y 7.700).
 *
 * LO MISMO QUE ANTES, EN EL MISMO ORDEN. Los tramos se unen en orden de id:
 *   - la cola cortada en `LEADS_PAGE_CAP` sigue siendo los ids más bajos;
 *   - un tramo que falla corta la lista ahí (lo anterior se conserva), como
 *     cuando fallaba una página;
 *   - si falla la primera lectura se reintenta todo con las columnas antiguas.
 */
async function drainLeadsById(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildQuery: (select?: string, count?: "exact") => any,
): Promise<{ rows: LeadRow[]; capped: boolean }> {
  let drained = await drainLeadSlices(buildQuery, LEAD_BOARD_SELECT);
  // Sin la 0369 la columna `queue_alive` no existe: otra vez, con las mismas columnas y sin el corte.
  if (drained.queueAliveMissing) drained = await drainLeadSlices(buildQuery, LEAD_BOARD_SELECT);
  const done = drained.firstReadFailed ? await drainLeadSlices(buildQuery, LEAD_BOARD_SELECT_LEGACY) : drained;
  return { rows: done.rows, capped: done.capped };
}

async function drainLeadSlices(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildQuery: (select?: string, count?: "exact") => any,
  select: string,
): Promise<{ rows: LeadRow[]; firstReadFailed: boolean; capped: boolean; failed: boolean; queueAliveMissing: boolean }> {
  const bounds: Array<string | null> = [null, ...LEAD_ID_SLICE_STARTS, null];
  const slices: Array<LeadRow[] | null> = new Array(bounds.length - 1).fill(null);
  let fetched = 0;
  let nextSlice = 0;
  let failedSlice: number | null = null;
  let firstReadFailed = false;
  let queueAliveMissing = false;
  const drainSlice = async (index: number) => {
    const rows: LeadRow[] = [];
    slices[index] = rows;
    const from = bounds[index];
    const before = bounds[index + 1];
    let after: string | null = null;
    // Un tramo empezado se lee entero: así lo unido es siempre la cola desde su primer id.
    while (rows.length < LEADS_PAGE_CAP) {
      let query = buildQuery(select);
      if (after !== null) query = query.gt("id", after);
      else if (from) query = query.gte("id", from);
      if (before) query = query.lt("id", before);
      const res = await query.limit(LEADS_PAGE_SIZE);
      if (res.error) {
        if (noteQueueAliveError(res.error)) queueAliveMissing = true;
        if (index === 0 && after === null) firstReadFailed = true;
        if (failedSlice === null || index < failedSlice) failedSlice = index;
        return;
      }
      const batch = (res.data as unknown as LeadRow[] | null) ?? [];
      rows.push(...batch);
      fetched += batch.length;
      if (batch.length < LEADS_PAGE_SIZE) return;
      after = batch[batch.length - 1]!.id;
    }
  };
  const worker = async () => {
    // No se empieza un tramo más con el tope ya leído, ni después de uno que falló.
    while (nextSlice < slices.length && fetched < LEADS_PAGE_CAP && failedSlice === null) await drainSlice(nextSlice++);
  };
  await Promise.all(Array.from({ length: LEAD_DRAIN_CONCURRENCY }, worker));
  const rows: LeadRow[] = [];
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    if (!slice) break;
    rows.push(...slice);
    if (failedSlice !== null && index >= failedSlice) break;
  }
  // Con el tope leído (o justo en él) puede haber más: se avisa, aunque falte uno solo.
  // `failed`: un tramo falló y la lista quedó corta. La pantalla la muestra así,
  // como siempre; la recarga parcial no la acepta (pide la cola entera).
  return { rows: rows.slice(0, LEADS_PAGE_CAP), firstReadFailed, capped: rows.length >= LEADS_PAGE_CAP, failed: failedSlice !== null, queueAliveMissing };
}

async function drainLeads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildQuery: (select?: string, count?: "exact") => any,
): Promise<{ rows: LeadRow[]; capped: boolean }> {
  const rows = await drainLeadsByRange(buildQuery);
  return { rows, capped: rows.length >= LEADS_PAGE_CAP };
}

async function drainLeadsByRange(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildQuery: (select?: string, count?: "exact") => any,
): Promise<LeadRow[]> {
  // PostgREST caps one response at ~1000 rows even when `.limit()` asks for
  // more. The queue's facets and chart drill-downs run client-side, so they must
  // receive the same complete universe that the paginated insights query uses.
  //
  // La primera página se pide con `count: "exact"`: PostgREST lo resuelve en la
  // MISMA consulta, así que sale gratis y nos dice cuántas páginas faltan. Con
  // eso el resto se piden TODAS A LA VEZ en lugar de una tras otra — con 2.500
  // leads eso pasa de tres viajes encadenados a dos. Si el servidor no devuelve
  // el total (mock, versión antigua), se cae al drenado secuencial de siempre.
  const rows: LeadRow[] = [];
  let select = LEAD_BOARD_SELECT;
  let first = await buildQuery(select, "exact").range(0, LEADS_PAGE_SIZE - 1);
  if (first.error && select !== LEAD_BOARD_SELECT_LEGACY) {
    select = LEAD_BOARD_SELECT_LEGACY;
    first = await buildQuery(select, "exact").range(0, LEADS_PAGE_SIZE - 1);
  }
  if (first.error) return [];
  const firstBatch = (first.data as unknown as LeadRow[] | null) ?? [];
  rows.push(...firstBatch);
  if (firstBatch.length < LEADS_PAGE_SIZE) return rows;

  const total = first.count != null ? Math.min(first.count, LEADS_PAGE_CAP) : null;
  if (total != null) {
    const offsets: number[] = [];
    for (let from = LEADS_PAGE_SIZE; from < total; from += LEADS_PAGE_SIZE) offsets.push(from);
    const pages = await Promise.all(
      offsets.map((from) => buildQuery(select).range(from, from + LEADS_PAGE_SIZE - 1)),
    );
    for (const page of pages) {
      // Un fallo a media tanda dejaría un HUECO en la cola (las páginas
      // siguientes ya no encajan), así que se corta ahí en vez de concatenar.
      if (page.error) break;
      rows.push(...((page.data as unknown as LeadRow[] | null) ?? []));
    }
    return rows;
  }

  for (let from = LEADS_PAGE_SIZE; from < LEADS_PAGE_CAP; from += LEADS_PAGE_SIZE) {
    const res = await buildQuery(select).range(from, from + LEADS_PAGE_SIZE - 1);
    if (res.error) break;
    const batch = (res.data as unknown as LeadRow[] | null) ?? [];
    rows.push(...batch);
    if (batch.length < LEADS_PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Cobertura del último pedido del mismo teléfono, por lead de «Por llamar»
 * (0225). Es la pista del filtro de cobertura cuando el lead no dejó dirección.
 *
 * Vacío si la migración no corrió o la consulta falla: la cola se dibuja igual
 * y esos leads quedan «Sin identificar», que es lo que eran antes.
 */
export async function getLeadPriorCoverage(storeIds: StoreScope): Promise<Record<string, string>> {
  if (!storeIds.length) return {};
  const rows = await drainRpc<{ lead_id: string; coverage: string }>("lead_prior_order_coverage", {
    p_store_ids: storeIds,
  });
  const out: Record<string, string> = {};
  for (const row of rows) out[row.lead_id] = row.coverage;
  return out;
}

/**
 * La dirección que Shopify tiene del cliente, para los leads de la cola que no
 * dicen dónde viven (0228). La busca la sincronización; aquí solo se lee. Es la
 * última pista del filtro de cobertura. Vacío si la migración no corrió.
 */
export async function getLeadShopifyLocations(
  storeIds: StoreScope,
): Promise<Record<string, { province: string | null; city: string | null }>> {
  if (!storeIds.length) return {};
  const rows = await drainRpc<{ lead_id: string; province: string | null; city: string | null }>(
    "lead_shopify_location_hints",
    { p_store_ids: storeIds },
  );
  const out: Record<string, { province: string | null; city: string | null }> = {};
  for (const row of rows) out[row.lead_id] = { province: row.province, city: row.city };
  return out;
}

/**
 * Todas las filas de una función de la base, por páginas.
 *
 * PostgREST corta cada respuesta en 1.000 filas SIN avisar, y una función que
 * devuelve un conjunto no es la excepción: la pista del pedido anterior ya
 * devuelve ~800 leads, y el día que pasara de 1.000 la cola habría perdido el
 * resto en silencio. Se pide por `lead_id` para que las páginas no se pisen.
 * Ante un error devuelve lo que llegó hasta ahí (vacío si falla la primera).
 */
async function drainRpc<T extends { lead_id: string }>(fn: string, args: Record<string, unknown>): Promise<T[]> {
  const sb = await createServerSupabase();
  const out: T[] = [];
  for (let from = 0; from < LEADS_PAGE_CAP; from += LEADS_PAGE_SIZE) {
    const { data, error } = await sb
      .rpc(fn, args)
      .order("lead_id", { ascending: true })
      .range(from, from + LEADS_PAGE_SIZE - 1);
    if (error || !data) break;
    const page = data as unknown as T[];
    out.push(...page);
    if (page.length < LEADS_PAGE_SIZE) break;
  }
  return out;
}

/**
 * Las excepciones de cobertura por distrito (0121), para que el filtro de la
 * cola diga lo mismo que el pedido (Pucusana va por agencia). Las globales y
 * las de las tiendas que se miran. Vacío si falla: manda la regla general.
 */
export async function getDistrictCoverageRules(storeIds: StoreScope): Promise<DistrictCoverageRule[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  const { data, error } = await sb
    .from("district_coverage")
    .select("store_id,district,coverage")
    .or(`store_id.is.null,store_id.in.(${storeIds.join(",")})`);
  if (error || !data) return [];
  return data as DistrictCoverageRule[];
}

export async function getLeadWithCalls(
  leadId: string,
): Promise<{ lead: LeadRow; calls: LeadCallRow[] } | null> {
  const sb = await createServerSupabase();
  const { data: lead } = await sb.from("leads").select("*").eq("id", leadId).maybeSingle();
  if (!lead) return null;
  const row = lead as LeadRow;
  const [callsRes, draftRes] = await Promise.all([
    sb.from("lead_calls").select("*").eq("lead_id", leadId)
      .order("occurred_at", { ascending: false }),
    row.draft_order_gid
      ? sb.from("draft_orders").select("created_at,line_items")
        .eq("store_id", row.store_id).eq("draft_order_gid", row.draft_order_gid).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  return {
    lead: { ...row, cart_detail: draftRes.error ? null : leadCartDetailOf(draftRes.data) },
    calls: (callsRes.data as LeadCallRow[]) ?? [],
  };
}

/** One prior order, for the drawer's "Pedidos anteriores" list. */
export interface PriorOrder {
  name: string | null; // order name, e.g. "#AUR1234" o "#AUR900004"
  createdAt: string | null;
  amount: number; // net (total_amount − refunds); un anulado de Shopify trae su total original
  /** El pedido en el admin de SU tienda (`orderAdminLink`, MOM §38.12), en pestaña nueva. */
  adminUrl: string | null;
  /**
   * `orders.platform` (MOM §38): de qué tienda vino. Sin dato, Shopify (la lista
   * que se lee en vivo de Shopify no lo trae: todos sus pedidos son de Shopify).
   */
  platform?: OrderPlatform;
  /** Anulado en Shopify (solo la lista de Shopify lo sabe; la local ya los excluye). */
  cancelled?: boolean;
  /** Viene del historial de Shopify importado (MOM §37.7), no de `orders`. */
  fromHistory?: boolean;
}

export interface CustomerHistory {
  /** Pedidos antes, no anulados, sin el propio: los de `orders` más los del historial de Shopify (§37.7). */
  orderCount: number;
  lastOrderName: string | null;
  lastOrderAt: string | null;
  lastProduct: string | null;
  currentOrderName: string | null; // Shopify name (#AUR…) of the lead's OWN current order
  /**
   * Id INTERNO (`orders.id`) del pedido propio del lead — no el de Shopify.
   * Es la clave con la que trabaja todo lo interno (`order_master`, `shipments`,
   * `order_events`), y por tanto la que necesita el panel de guías de Aliclik.
   */
  currentOrderId: string | null;
  /** Guía ya creada para ese pedido, si la hay. Con guía no se ofrece crear otra. */
  currentOrderGuide: string | null;
  /** Si ese pedido ya tiene punto en el mapa (casi siempre, vía Shopify). */
  currentOrderHasCoordinate: boolean;
  /** Foco de salud de la API de Aliclik, para el panel de crear guía. */
  currentOrderAliclikHealth: AliclikHealthState;
  recentOrders: PriorOrder[]; // last 3 prior orders (excl. own), newest first
  /**
   * Sus carritos anteriores: ¿termina la compra o solo deja carritos? (MOM §11,
   * 25-10-2026, `getCustomerCarts`). Lo rellena quien carga la ficha; null si no
   * se pudo leer o no hay celular.
   */
  carts?: CustomerCarts | null;
  /**
   * Las direcciones a las que ya se le mandó (MOM §37.9, 07-11-2026,
   * `getCustomerKnownAddresses`): hasta 3, la más reciente primero. Lo rellena
   * quien carga la ficha; null si no se pudo leer.
   */
  knownAddresses?: KnownAddress[] | null;
}

const PRIOR_ORDER_COLUMNS = "id, shopify_order_id, name, created_at, total_amount, total_refunded, line_items";

/**
 * ¿«Pedidos anteriores» le pregunta en vivo a Shopify? (MOM §38.12, 08-12-2026)
 * Solo si hay token de Shopify y la tienda no crea sus pedidos en WooCommerce
 * (`stores.platform`). En una tienda de WooCommerce el token que quedó de antes
 * contesta 403 casi siempre (~0,25–0,3 s por ficha, para nada), y la lista local
 * ya trae sus pedidos de Shopify: los de `orders` y el historial importado
 * (§37.7). Plataforma desconocida (la lectura falló): se pregunta, como antes.
 */
export function historyAsksShopify(
  platform: string | null | undefined,
  shopifyToken: string | null | undefined,
): boolean {
  return Boolean(shopifyToken) && platform !== "woocommerce";
}

/**
 * Prior purchase history for a phone — powers the "cliente recurrente" pill, the
 * "Pedidos anteriores" list, and the current order's Shopify name in the drawer.
 * RLS-scoped (only stores the caller may access). Excludes the lead's own order
 * from the prior list, but resolves its name separately for the footer.
 *
 * Desde el 25-10-2026 (MOM §37.7) también lee el historial de Shopify
 * importado (`shopify_history_orders`, mismo celular normalizado y tienda), en
 * paralelo con `orders`: así la clienta que compró antes de que Kapta existiera
 * no sale como «cliente nuevo». Un pedido que ya está en `orders` (mismo
 * número) cuenta una vez. Solo lee: el historial nunca se copia a `orders`.
 */
export async function getCustomerHistory(
  storeId: string,
  phone: string | null,
  excludeOrderId?: string | null,
  shopDomain?: string | null,
  /** `stores.woo_site_url`: el enlace de un pedido de WooCommerce (MOM §38.12). */
  wooSiteUrl?: string | null,
): Promise<CustomerHistory | null> {
  const sb = await createServerSupabase();

  // The lead's own current order name (#AUR…) — resolved by id so it's reliable
  // regardless of phone formatting. Junto con él, si ese pedido YA tiene guía:
  // el drawer usa las dos cosas para decidir si ofrecer crear una en Aliclik.
  let currentOrderName: string | null = null;
  let currentOrderGuide: string | null = null;
  let currentOrderHasCoordinate = false;
  let currentOrderAliclikHealth: AliclikHealthState = { quote: "sin_monitoreo", create: "sin_datos" };
  if (excludeOrderId) {
    const [cur, master] = await Promise.all([
      sb.from("orders").select("name").eq("id", excludeOrderId).maybeSingle(),
      sb
        .from("order_master")
        .select("guide_code,latitude,longitude,store_id")
        .eq("order_id", excludeOrderId)
        .maybeSingle(),
    ]);
    currentOrderName = (cur.data as { name: string | null } | null)?.name ?? null;
    const m = master.data as {
      guide_code: string | null;
      latitude: number | null;
      longitude: number | null;
      store_id: string | null;
    } | null;
    currentOrderGuide = m?.guide_code ?? null;
    currentOrderHasCoordinate = m?.latitude != null && m?.longitude != null;
    currentOrderAliclikHealth = await loadAliclikHealthState(sb, m?.store_id ?? null);
  }
  const own = {
    currentOrderName,
    currentOrderId: excludeOrderId ?? null,
    currentOrderGuide,
    currentOrderHasCoordinate,
    currentOrderAliclikHealth,
  };

  // Sin teléfono no hay historial de compras que buscar, pero el pedido propio sí
  // existe. Antes se salía aquí devolviendo null y el drawer se quedaba sin saber
  // que el lead tenía un pedido sin guía.
  if (!phone) return { ...emptyPrior, ...own, recentOrders: [] };

  // Los de Kapta, anulados incluidos: el anulado no cuenta, pero su número
  // descarta la copia del historial de Shopify que aún lo tenía vivo.
  const readOrders = (columns: string) =>
    sb
      .from("orders")
      .select(columns)
      .eq("store_id", storeId)
      .eq("customer_phone", phone)
      .order("created_at", { ascending: false })
      .limit(HISTORY_PRIOR_LIMIT);
  // Con `platform` (0274): el enlace de cada pedido va al admin de su tienda
  // (MOM §38.12). Sin la columna, se repite sin ella y todos son de Shopify.
  const readLocal = async () => {
    const res = await readOrders(`${PRIOR_ORDER_COLUMNS}, cancelled_at, platform`);
    return res.error ? readOrders(`${PRIOR_ORDER_COLUMNS}, cancelled_at`) : res;
  };
  const [ordersRes, history] = await Promise.all([readLocal(), readShopifyHistory(sb, storeId, phone)]);
  const rows =
    (ordersRes.data as unknown as (LocalPriorRow & {
      shopify_order_id: string | null;
      total_amount: number | null;
      total_refunded: number | null;
      platform?: unknown;
    })[]) ?? [];
  const { entries, count } = combinePriorOrders(rows, history.rows, {
    excludeOrderId,
    currentOrderName,
    historyTotal: history.total,
  });
  if (!entries.length) return { ...emptyPrior, ...own, recentOrders: [] };
  const last = entries[0]!;
  const recentOrders: PriorOrder[] = entries.slice(0, 3).map((e) => {
    if (e.kind === "history") {
      // Del archivo (§37): sin enlace, la tienda puede ya no existir.
      return {
        name: e.row.order_name,
        createdAt: e.row.created_at,
        amount: historyNetAmount(e.row),
        adminUrl: null,
        platform: "shopify",
        fromHistory: true,
      };
    }
    const r = e.row;
    const platform = orderPlatform(r.platform);
    return {
      name: r.name,
      createdAt: r.created_at,
      amount: Math.round(((r.total_amount ?? 0) - (r.total_refunded ?? 0)) * 100) / 100,
      adminUrl: orderAdminLink({ platform, shopifyOrderId: r.shopify_order_id, shopDomain, wooSiteUrl })?.url ?? null,
      platform,
    };
  });
  return {
    orderCount: count,
    lastOrderName: last.kind === "history" ? last.row.order_name : last.row.name,
    lastOrderAt: last.createdAt,
    lastProduct: firstProductTitle(last.row.line_items),
    ...own,
    recentOrders,
  };
}

/**
 * Los pedidos del historial de Shopify (§37) del mismo celular y tienda, para
 * «Pedidos antes» (§37.7). Una consulta por el índice (store_id, phone_norm) de
 * la 0273, con límite y el conteo exacto. Si falla (sin la tabla, sin permiso),
 * nada: la ficha queda como antes, solo con `orders`. Nunca escribe.
 */
async function readShopifyHistory(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeId: string,
  phone: string,
): Promise<{ rows: HistoryPriorRow[]; total: number | null }> {
  // El celular en todas sus formas (MOM §37.7, 07-11-2026): el historial guarda
  // el de Shopify normalizado, que no siempre queda en 51 + nueve («051…»).
  const phones = customerPhoneVariants(phone);
  if (!phones.length) return { rows: [], total: null };
  try {
    const { data, error, count } = await sb
      .from("shopify_history_orders")
      .select("order_name, created_at, total, refunded_amount, line_items", { count: "exact" })
      .eq("store_id", storeId)
      .in("phone_norm", phones)
      .is("cancelled_at", null)
      .order("created_at", { ascending: false })
      .limit(HISTORY_PRIOR_LIMIT);
    if (error || !data) return { rows: [], total: null };
    return { rows: data as HistoryPriorRow[], total: typeof count === "number" ? count : null };
  } catch {
    return { rows: [], total: null };
  }
}

/** Cuántos carritos de una clienta se leen de cada fuente: de sobra para contar y listar. */
const CUSTOMER_CARTS_LIMIT = 200;

/**
 * Los carritos anteriores de la clienta en ESTA tienda (lib/customer-carts.ts):
 * el espejo `draft_orders` y el archivo de Shopify `shopify_history_carts`
 * (MOM §37.6), por su celular en cualquiera de sus formas. Sin el carrito del
 * propio lead. Con RLS: solo tiendas que quien mira puede ver. Null si una
 * lectura falla —la ficha sale sin el bloque, nunca con un conteo a medias—.
 */
export async function getCustomerCarts(
  storeId: string,
  phone: string | null,
  excludeDraftGid?: string | null,
): Promise<CustomerCarts | null> {
  const phones = cartPhoneVariants(phone);
  // Sin celular no hay por dónde buscar: como «Pedidos anteriores», sin carritos.
  if (!phones.length) return { summary: summarizeCarts([]), carts: [] };
  const sb = await createServerSupabase();
  const [mirrorRes, archiveRes] = await Promise.all([
    sb
      .from("draft_orders")
      .select("shopify_draft_order_id,draft_order_gid,name,status,created_at,total_amount,line_items,order_gid")
      .eq("store_id", storeId)
      .in("customer_phone", phones)
      .order("created_at", { ascending: false })
      .limit(CUSTOMER_CARTS_LIMIT),
    sb
      .from("shopify_history_carts")
      .select("cart_key,kind,name,status,created_at,total,order_name,line_items")
      .eq("store_id", storeId)
      .in("phone_norm", phones)
      .order("created_at", { ascending: false })
      .limit(CUSTOMER_CARTS_LIMIT),
  ]);
  if (mirrorRes.error || archiveRes.error) return null;
  const mirror = (mirrorRes.data ?? []) as (MirrorDraftRow & { order_gid: string | null })[];

  // El pedido en que terminó un borrador del espejo: su `order_gid` es el id de
  // Shopify del pedido, que en `orders` vive sin el prefijo.
  const orderIds = [...new Set(mirror.map((row) => row.order_gid?.match(/(\d+)$/)?.[1]).filter((v): v is string => Boolean(v)))];
  if (orderIds.length) {
    const { data } = await sb.from("orders").select("shopify_order_id,name").eq("store_id", storeId).in("shopify_order_id", orderIds);
    const names = new Map(((data ?? []) as { shopify_order_id: string; name: string | null }[]).map((o) => [o.shopify_order_id, o.name]));
    for (const row of mirror) {
      const id = row.order_gid?.match(/(\d+)$/)?.[1];
      row.order_name = id ? (names.get(id) ?? null) : null;
    }
  }

  const carts = mergeCustomerCarts(mirror, (archiveRes.data ?? []) as ArchiveCartRow[], excludeDraftGid);
  return { summary: summarizeCarts(carts), carts };
}

/**
 * «Datos de entrega conocidos» de la ficha del lead (MOM §37.9, owner
 * 07-11-2026): las direcciones a las que ya se le mandó a esta clienta en ESTA
 * tienda, de sus pedidos de Kapta (`order_master`: la ubicación ya resuelta,
 * con la corrección manual y lo del courier) y del historial de Shopify
 * (`shopify_history_orders`, §37), anulados incluidos. Por su celular en todas
 * sus formas, cada lectura por su índice de teléfono y con límite, las dos en
 * paralelo. Con RLS (la sesión de quien mira). Solo lee: nada pasa a `orders`
 * ni al pedido; la asesora decide en el formulario. Si una lectura falla, null
 * y la ficha sale sin la tarjeta, nunca con la mitad.
 */
export async function getCustomerKnownAddresses(
  storeId: string,
  phone: string | null,
  excludeOrderId?: string | null,
): Promise<KnownAddress[] | null> {
  const phones = customerPhoneVariants(phone);
  if (!phones.length) return [];
  const sb = await createServerSupabase();
  const [kaptaRes, historyRes] = await Promise.all([
    sb
      .from("order_master")
      .select(KAPTA_ADDRESS_COLUMNS)
      .eq("store_id", storeId)
      .in("customer_phone", phones)
      .order("order_created_at", { ascending: false })
      .limit(KNOWN_ADDRESSES_SCAN),
    sb
      .from("shopify_history_orders")
      .select(HISTORY_ADDRESS_COLUMNS)
      .eq("store_id", storeId)
      .in("phone_norm", phones)
      .order("created_at", { ascending: false })
      .limit(KNOWN_ADDRESSES_SCAN),
  ]);
  if (kaptaRes.error) return null;
  return pickKnownAddresses({
    kapta: (kaptaRes.data ?? []) as unknown as KaptaAddressRow[],
    // Sin la tabla del historial (o sin permiso), solo Kapta: es un archivo (§37.1).
    history: historyRes.error ? [] : ((historyRes.data ?? []) as unknown as HistoryAddressRow[]),
    leadPhone: phone,
    excludeOrderId,
  });
}

/** Valores neutros del bloque "cliente recurrente" cuando no hay compras previas. */
const emptyPrior = {
  orderCount: 0,
  lastOrderName: null,
  lastOrderAt: null,
  lastProduct: null,
} as const;

/** View counts + `sin_llamar` (status `nuevo`), the default queue tab + burndown anchor. */
export type LeadCounts = Record<LeadView, number> & { sin_llamar: number };

/**
 * Conteos + FIRMA de la cola de una tienda.
 *
 * La firma resume el estado de `leads` para esa tienda en una cadena corta
 * (cuántos hay + cuándo se tocó el último). El refresco en vivo la compara con
 * la que ya tiene: si no cambió, no recarga NADA. Antes recargaba la página
 * entera —los ~2.500 leads de la cola, los siete conteos y el panel de
 * gráficos— cada 30 segundos aunque no hubiera pasado absolutamente nada.
 */
export interface LeadQueueSnapshot {
  counts: LeadCounts;
  signature: string;
}

const ZERO_COUNTS: LeadCounts = {
  por_llamar: 0,
  handoff: 0,
  yape: 0,
  seguimientos: 0,
  devolvieron: 0,
  ganados: 0,
  perdidos: 0,
  sin_llamar: 0,
};

/**
 * Cuántos devolvieron la llamada en los últimos LEAD_CALLBACK_DAYS días (0372). Aparte del RPC de la cola para no
 * tocar su función SQL; sin la columna (o si falla) cuenta 0 y la cola sigue igual.
 */
async function countCallbacks(sb: Awaited<ReturnType<typeof createServerSupabase>>, storeIds: StoreScope): Promise<number> {
  try {
    const { count, error } = await sb
      .from("leads")
      .select("id", { count: "exact", head: true })
      .in("store_id", storeIds)
      .gte("callback_at", callbackSinceIso(Date.now()));
    return error ? 0 : count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Conteos y firma de la cola para el alcance actual.
 *
 * El RPC `lead_queue_counts` (0059) recibe UNA tienda, así que con varias se
 * llama una vez por tienda y se suman. Se hace así, y no cambiando la firma de
 * la función SQL, porque sumar siete enteros en memoria no se nota y tocar la
 * función obligaría a una migración que hay que aplicar a mano antes de que el
 * código salga — un desfase que ya dejó la cola en cero una vez.
 *
 * La firma CONCATENA las de cada tienda en orden fijo. Si se sumaran o se usara
 * solo la de una, un cambio en la tienda B no movería la firma y el refresco
 * automático se quedaría dormido justo cuando hay trabajo nuevo.
 */
export async function getLeadQueueSnapshot(
  storeIds: StoreScope,
  // El reparto ya pedido por quien llama (la recarga parcial lo usa dos veces):
  // fuera de una página, `cache` de React no lo comparte solo.
  routingRead?: Promise<LeadRoutingScope>,
): Promise<LeadQueueSnapshot> {
  if (!storeIds.length) return { counts: { ...ZERO_COUNTS }, signature: "empty" };
  const routing = await (routingRead ?? getLeadRoutingScope(storeIds));
  if (routing.enabled && routing.counts) {
    const sb = await createServerSupabase();
    const callbacksPromise = countCallbacks(sb, storeIds);
    const index = await loadPendingVouchers(sb, storeIds);
    const extras = filterRoutedLeads(await loadPendingVoucherLeads<LeadRow>(sb, storeIds, index ?? new Map(), LEAD_BOARD_SELECT), routing)
      .filter(l => !(l.needs_attention && l.handoff_at && l.handoff_at >= handoffFreshCutoffIso()));
    // La firma lleva tal cual la de `lead_routing_scope`, minuto incluido: su
    // parte de leads solo cubre la cola por llamar (open/hot), y ese minuto es lo
    // que hace que un cambio fuera de ella —un handoff sobre un lead ganado, un
    // ganado editado, la tienda sin bloques— recargue en ≤ QUIET_REFRESH_MS y no
    // a los 5 min del refresco forzado. No quitarlo (revisión de la 0312).
    const devolvieron = await callbacksPromise;
    return {
      counts: { ...routing.counts, handoff: routing.counts.handoff + extras.length, devolvieron },
      // Sin la cuenta de «Devolvieron la llamada»: el minuto de la firma del reparto ya recarga en ≤ 1 min.
      signature: `routing:${routing.signature}:cv:${extras.map(l => l.id).sort().join(",")}`,
    };
  }
  const sb = await createServerSupabase();
  const nowIso = new Date().toISOString();

  // A la par de los conteos por tienda: ver `pendingVoucherHandoffExtra` abajo.
  const vouchersPromise = pendingVoucherHandoffExtra(sb, storeIds);
  const callbacksPromise = countCallbacks(sb, storeIds);
  const perStore = await Promise.all(
    // Orden fijo: la firma es una comparación de cadenas, y con las tiendas en
    // otro orden parecería que cambió algo en cada recarga.
    [...storeIds].sort().map(async (storeId) => {
      // Camino normal (migración 0059): un solo recorrido de la tabla devuelve
      // los siete conteos y la firma.
      const rpc = await sb
        .rpc("lead_queue_counts", {
          p_store_id: storeId,
          p_handoff_cutoff: handoffFreshCutoffIso(),
          p_now: nowIso,
        })
        .maybeSingle();
      const row = rpc.data as Record<string, number | string | null> | null;
      if (!rpc.error && row) {
        const n = (key: string) => Number(row[key] ?? 0) || 0;
        return {
          counts: {
            por_llamar: n("por_llamar"),
            handoff: n("handoff"),
            yape: n("yape"),
            seguimientos: n("seguimientos"),
            devolvieron: 0, // se cuenta aparte, para todas las tiendas juntas (countCallbacks)
            ganados: n("ganados"),
            perdidos: n("perdidos"),
            sin_llamar: n("sin_llamar"),
          },
          signature: `${n("total")}:${String(row.last_change ?? "")}`,
        };
      }

      // La app puede desplegarse antes de aplicar 0059. Sin este camino la cola
      // se quedaría SIN contadores (los siete a cero), que es peor que ir lento.
      const counts = await legacyLeadCounts(sb, [storeId], nowIso);
      // Sin `last_change` la firma solo capta cambios de pertenencia (entra/sale
      // de una pestaña). El refresco de seguridad periódico cubre el resto.
      return { counts, signature: `legacy:${Object.values(counts).join(",")}` };
    }),
  );

  const counts = { ...ZERO_COUNTS };
  for (const part of perStore) {
    for (const key of Object.keys(counts) as (keyof LeadCounts)[]) {
      counts[key] += part.counts[key];
    }
  }
  // «Atender ahora» también lista a quien espera la validación de su
  // comprobante (MOM §16.1, `withPendingVoucherLeads`). El contador suma los
  // que NO estaban ya por un handoff, para decir lo mismo que la lista; y la
  // firma lleva quiénes son, para que el refresco en vivo se entere cuando
  // alguien valida y el lead sale.
  const vouchers = await vouchersPromise;
  counts.handoff += vouchers.extra;
  counts.devolvieron = await callbacksPromise;
  return {
    counts,
    signature: perStore.map((p) => p.signature).join("|") + (vouchers.signature ? `|cv:${vouchers.signature}` : ""),
  };
}

/** Nunca tumba los contadores: si falla, se cuentan como antes. */
async function pendingVoucherHandoffExtra(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeIds: StoreScope,
): Promise<{ extra: number; signature: string }> {
  try {
    return await countExtraPendingVoucherLeads(sb, storeIds, handoffFreshCutoffIso());
  } catch {
    return { extra: 0, signature: "" };
  }
}

export async function getLeadCounts(storeIds: StoreScope): Promise<LeadCounts> {
  return (await getLeadQueueSnapshot(storeIds)).counts;
}

async function legacyLeadCounts(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeIds: StoreScope,
  nowIso: string,
): Promise<LeadCounts> {
  const head = () =>
    sb.from("leads").select("*", { count: "exact", head: true }).in("store_id", storeIds);
  // La misma regla de silencio que la lista (07-12-2026).
  const [porLlamar, handoff, yape, seguimientos, ganados, perdidos, sinLlamar] = await Promise.all([
    withQueueAlive(head().in("category", ["open", "hot"]).neq("status", "yape_por_verificar")),
    head().eq("needs_attention", true).gte("handoff_at", handoffFreshCutoffIso()), // "Atender ahora"
    head().eq("status", "yape_por_verificar"),
    head().not("next_followup_at", "is", null).lte("next_followup_at", nowIso),
    head().eq("category", "won"),
    head().eq("category", "lost"),
    withQueueAlive(head().in("category", ["open", "hot"]).is("contact_opt_out_at", null).or(CALL_QUEUE_FILTER)), // Por llamar
  ]);
  return {
    por_llamar: porLlamar.count ?? 0,
    handoff: handoff.count ?? 0,
    yape: yape.count ?? 0,
    seguimientos: seguimientos.count ?? 0,
    devolvieron: 0, // countCallbacks, en quien llama
    ganados: ganados.count ?? 0,
    perdidos: perdidos.count ?? 0,
    sin_llamar: sinLlamar.count ?? 0,
  };
}

/**
 * Informe de anomalías de ingesta. Ver 0107.
 *
 * NO va en la cabecera de Leads: ahí las asesoras leen trabajo accionable
 * ("sin llamar", "atender ahora") y un contador de diagnóstico es ruido en lo
 * único que miran todo el día. Vive en Tiendas, que además ya redirige a las
 * vendedoras — o sea que queda invisible para ellas por construcción.
 *
 * Se lee bajo el cliente de SESIÓN, así que la RLS decide qué tiendas entran.
 * Nunca lanza: es un indicador de salud y no debe tumbar la página.
 */
export async function getAnomalyReport(
  storeIds: StoreScope,
  timezone = "America/Lima",
  days = 7,
): Promise<AnomalyReport> {
  if (!storeIds.length) return EMPTY_REPORT;
  const hoy = localDay(timezone, 0);
  const ayer = localDay(timezone, -1);
  const desde = localDay(timezone, -(days - 1));
  try {
    const sb = await createServerSupabase();
    const { data, error } = await sb
      .from("ingest_anomalies")
      .select("store_id,dia,source,reason,count,sample,last_seen_at")
      .in("store_id", storeIds)
      .gte("dia", desde);
    if (error) return EMPTY_REPORT;
    return buildAnomalyReport((data as unknown as AnomalyRow[]) ?? [], hoy, ayer);
  } catch {
    return EMPTY_REPORT;
  }
}

/**
 * Los pedidos recientes de un teléfono en una tienda, para avisar antes de
 * crear otro. Ver `lib/pedido-duplicado.ts` para qué se hace con ellos.
 *
 * Se comparan SOLO LOS DÍGITOS: el mismo cliente llega como `+51 999 888 777`,
 * `51999888777` y `999888777` según por dónde entre, y un aviso que no salta
 * porque sobraba un espacio no protege de nada.
 */
export async function getPedidosRecientesPorTelefono(
  storeId: string,
  phone: string,
  dias = 45,
): Promise<PedidoPrevio[]> {
  const digitos = phone.replace(/\D/g, "");
  if (!storeId || digitos.length < 6) return [];
  const sb = await createServerSupabase();
  const desde = new Date(Date.now() - dias * 86_400_000).toISOString();

  // Se traen los del rango y se comparan los dígitos en TS: la columna guarda el
  // teléfono con el formato con el que llegó, así que un `eq` se perdería la
  // mitad y un `like` por sufijo no puede usar índice igual.
  const { data } = await sb
    .from("orders")
    .select("id,name,created_at,total_amount,customer_phone,line_items")
    .eq("store_id", storeId)
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(500);

  const suyos = ((data ?? []) as unknown as {
    id: string;
    name: string | null;
    created_at: string;
    total_amount: number | null;
    customer_phone: string | null;
    line_items: unknown;
  }[]).filter((o) => (o.customer_phone ?? "").replace(/\D/g, "") === digitos);
  if (!suyos.length) return [];

  // El estado vive en `order_master`, no en `orders`: es lo que distingue un
  // pedido vivo de uno anulado, y esa distinción es la mitad de la regla.
  const estados = new Map<string, string | null>();
  const { data: master } = await sb
    .from("order_master")
    .select("order_id,general_status")
    .in("order_id", suyos.map((o) => o.id));
  for (const m of (master ?? []) as { order_id: string; general_status: string | null }[]) {
    estados.set(m.order_id, m.general_status);
  }

  return suyos.map((o) => ({
    order_id: o.id,
    name: o.name,
    created_at: o.created_at,
    total_amount: o.total_amount,
    general_status: estados.get(o.id) ?? null,
    titulos: (Array.isArray(o.line_items) ? o.line_items : [])
      .map((li) => String((li as Record<string, unknown>)?.title ?? "").trim())
      .filter(Boolean),
  }));
}
