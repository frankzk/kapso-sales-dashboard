// Lecturas del Master de Pedidos, con RLS. Espeja lib/shipments-access.ts:
// listado por vista, conteos por pestaña y un cargador de detalle que arma la
// línea de tiempo completa.
//
// El listado sale de UNA sola tabla (`order_master`) porque ahí está todo
// denormalizado; el detalle sí lee tres tablas por `order_id` y las mezcla en
// TypeScript — son tres consultas pequeñas de un solo pedido, no hacen falta
// joins (que PostgREST tampoco daría).

import { loadGfGuideMismatch } from "@/lib/gf-guide-mismatch-read";
import type { GfGuideMismatch } from "@/lib/gf-courier-order";
import type { SupabaseClient } from "@supabase/supabase-js";
import { masterCohortQuery } from "@/lib/agency-payment-cohort-access";
import { customerNameFromRaw, type CustomerNameSnapshot } from "@/lib/order-customer-name";
import { unstable_cache } from "next/cache";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { chunk } from "@/lib/access";
import { resolveEmails } from "@/lib/productivity";
import { leadCallsForOrder, type CustomerOrderRef } from "@/lib/lead-calls-by-order";
import {
  shopifyDepartamentoElegido,
  shopifyOrderNote,
  shopifyShippingAddress,
} from "@/lib/shopify-address";
import { orderTotals, type OrderTotals } from "@/lib/order-totals";
import { orderPuntoSource, puntoCollect, type OrderPuntoSource, type PuntoCollect } from "@/lib/order-punto";
import { productImagesFor } from "@/lib/shopify-product-images";
import type { AliclikHealthState } from "@/lib/aliclik-health";
import { loadAliclikHealthState } from "@/lib/aliclik-health-access";
import { loadShalomUnrecognized } from "@/lib/shalom/check-queue";
import type { AliclikOutlook } from "@/lib/aliclik-outlook";
import { loadAliclikOutlook } from "@/lib/aliclik-outlook-access";
import { loadGroupGfCourierRouteCheck } from "@/lib/grupo-gf-courier-route-access";
import { env } from "@/lib/env";
import { gfCoverageGap, limaCallaoUbigeo } from "@/lib/gf-coverage";
import { logisticsCostFactsFromRow } from "@/lib/closure-blocks";
import { isOwnCourier } from "@/lib/costs";
import { loadGfCostTariffGap, type GfTariffCheck } from "@/lib/gf-tariff";
import { courierKey } from "@/lib/dispatch";
import { pickLatestBox, pickLatestStop, type GfBoxItem, type GfDelivery, type GfStop } from "@/lib/gf-delivery";
import type { ReturnManifestDrawerEntry } from "@/lib/return-manifest-access";
import { codCouriersFor, isNonMetroLimaLocation } from "@/lib/order-coverage";
import { limaTodayKey } from "@/lib/shipments";
import type { CostTariff } from "@/lib/costs";
import {
  confirmationRisk,
  duplicateCandidates,
  summarizeOutcomes,
  summarizeProducts,
  type ConfirmationRisk,
  type OutcomeCounts,
  type PriorOrderSnapshot,
} from "@/lib/order-confirmation-brief";
import { courierEventName, mergeGfStatusReasons } from "@/lib/order-timeline-fact";
import { countDoorRejections, type DoorRejectionShipment } from "@/lib/door-rejection";
import { parseLabelLineItems } from "@/lib/labels/line-items";
import { filledShipmentIds } from "@/lib/shipment-output";
// Las etiquetas de estado de LEAD son otra tabla que las del Master. Se importa
// la del dominio de Leads para no reescribirla acá y que las dos se separen.
import { labelOf as leadStatusLabel } from "@/lib/leads";
import {
  DEFAULT_CONFIRMATION_CYCLE_DAYS,
  confirmationAttemptDetail,
  confirmationCycleDays,
  confirmationQueueBucket,
  type ConfirmationAttemptDetail,
} from "@/lib/order-confirmation";
import { evaluateDirectFenixStock, type FenixStockRow } from "@/lib/fenix";
import { deriveFenixCoverageCity } from "@/lib/shipments";
import { swaypPrimero } from "@/lib/swayp-desde-confirmacion-offer";
import {
  buildOrderRoutePlan,
  routeDeskGate,
  type GfCourierRouteCheck,
  type OrderRoutePlan,
  type RouteDeskGate,
  type SwaypRouteCheck,
} from "@/lib/order-route-plan";
import { etiquetaDiceTerminoSinEntregar } from "@/lib/aliclik-status";
import { companionCollectTotal } from "@/lib/order-companion";
import { loadCompanionRides, loadOrderTotals } from "@/lib/order-companion-access";
import { cargarMapaSwayp } from "@/lib/swayp-sku-map";
import { productosSinVinculo } from "@/lib/swayp-productos";
import type {
  OrderEventRow,
  OrderLineItem,
  OrderMasterRow,
  OrderPlatform,
  ShipmentCallRow,
  ShipmentRow,
} from "@/lib/types";
import { orderPlatform } from "@/lib/order-admin-url";
import { orderOrigin, orderOriginRawFacts, type OrderOrigin } from "@/lib/order-origin";
import {
  AGENCY_AVAILABLE_STATES,
  ATTEMPTS_OR_MORE,
  emptyFilters,
  MANAGEMENT_DAY_STEPS,
  masterSearchTerm,
  PAYMENT_CHECK_NONE,
  paymentStatesForFilter,
  type AgencySummary,
  type MasterFilters,
  type MasterSortKey,
} from "@/lib/order-master-filters";
import { compareDispatchCodes } from "@/lib/dispatched-with";
import { pgTextArrayLiteral, type ProductOptionRow } from "@/lib/order-product-titles";
import { isHistoricalShopifyOrder, legacySaleCancelledAt } from "@/lib/legacy-sale-cancel";
import { pendingVoucherFilterIds, type PendingVoucherSummary } from "@/lib/pending-voucher";
import { loadPendingVouchers } from "@/lib/pending-voucher-access";
import { orderCommentPhotosFromPayload } from "@/lib/order-comment-photos";
import { guideGpsByEvent, guideGpsByShipment, type GuideGps } from "@/lib/guide-gps";
import { AGENCY_DEADLINE_ALERT_MS, paidUnnotifiedFilterIds } from "@/lib/agency-pickup-alert";
import { loadPaidUnnotified } from "@/lib/agency-pickup-alert-access";
import {
  MACRO_SUBSTAGES_BY_STAGE,
  ORDER_MACRO_STAGES,
  classifyOperation,
  type MacroSubstage,
  type OperationKind,
  type OrderMacroStage,
} from "@/lib/order-macro-stage";

export type MasterView = "todos" | OrderMacroStage;

export const MASTER_VIEWS: readonly { key: MasterView; label: string }[] = [
  { key: "todos", label: "Todos" },
  ...ORDER_MACRO_STAGES.map((stage) => ({ key: stage.code, label: stage.label })),
];

export function isMasterView(v: string | undefined | null): v is MasterView {
  return !!v && MASTER_VIEWS.some((s) => s.key === v);
}

/**
 * La lectura del Master no pudo hacerse. Distinto de "no hay fila": esto es la
 * base diciendo que NO PUDO responder, y quien lo reciba tiene que enseñarlo tal
 * cual en vez de inventar una conclusión sobre el pedido.
 *
 * El mensaje lleva el código de PostgREST porque es lo único que distingue de un
 * vistazo una columna que falta (42703, migración sin aplicar) de un permiso
 * (42501) o de un corte de red — y quien mira el drawer no tiene los logs.
 */
export class OrderMasterReadError extends Error {
  readonly code: string | null;

  constructor(what: string, cause: { message: string; code?: string | null }) {
    const code = cause.code ?? null;
    super(`No se pudo leer ${what}: ${cause.message}${code ? ` [${code}]` : ""}`);
    this.name = "OrderMasterReadError";
    this.code = code;
  }
}

// Columnas del LISTADO. Deliberadamente más cortas que la fila completa: en un
// listado de 10.000 pedidos, cada columna se paga 10.000 veces — y no solo su
// valor, también su NOMBRE repetido en cada objeto JSON. Con las 43 columnas
// eran 13 MB por carga, de los que la mayor parte eran nombres de campo.
//
// Aquí solo van las que la tabla pinta o los filtros usan. Todo lo demás
// —dirección, referencia, coordenadas, origen de la geo— lo trae el detalle al
// abrir un pedido (`getOrderMasterDetail`, que sí lee la fila entera), que es
// exactamente cuando hace falta y para UN pedido, no para diez mil.
// Los hechos de Cobro también identifican el prepago junto al código en la tabla,
// y el adelanto pagado en la web (0360): «Pagado por web» / «Adelanto por web».
const MASTER_PAYMENT_COLUMNS = [
  "financial_status",
  "total_refunded",
  "payment_gateway",
  "web_advance_amount",
] as const;
const MASTER_COLUMNS =
  "id,store_id,order_id,order_name,order_created_at,customer_name," +
  "customer_phone,region,province,district," +
  "coverage,swayp_availability,sales_channel,dispatched_with,dispatch_scheduled_on," +
  "shipping_mode,order_total,general_status," +
  "operational_status,macro_stage,macro_substage,macro_reasons,macro_operation,macro_version,macro_since," +
  "confirmation_active,confirmation_day_count,confirmation_last_contact_at," +
  "confirmation_next_contact_on,confirmation_cycle_due_on," +
  "confirmation_reminder_due_at,confirmation_last_actor," +
  "status_since,status_locked,current_courier,last_courier," +
  "courier_count,attempt_count,guide_code,dispatched_at,delivered_at,delivered_courier,returned_at," +
  "last_movement_at,comment_count,logistics_cost,pickup_state,payment_state," +
  "payment_check_state," +
  `${MASTER_PAYMENT_COLUMNS.join(",")},` +
  // El panel de Aliclik decide con estas dos si enseña "el pedido ya tiene
  // coordenada" o "obligatoria, el pedido no la tiene". Sin traerlas llegaban
  // como `undefined` y el panel decía SIEMPRE que faltaba, también en pedidos
  // que sí la tenían — con la operadora pegando pines a mano sin necesidad.
  // La acción del servidor nunca se vio afectada: `authorize` hace `select("*")`.
  "latitude,longitude," +
  "key_state,agency_branch,agency_arrived_at,agency_expires_at";

// Columnas exclusivas del DRAWER. La tabla las omite por peso, pero el detalle
// necesita los datos materializados por `order-master.ts` desde Shopify, Aliclik
// o una corrección manual. Mantener este select separado evita volver a enviar
// dirección y referencia miles de veces sin dejar el drawer incompleto.
export const MASTER_DETAIL_EXTRA_COLUMNS = [
  "shopify_order_id",
  "address",
  "reference",
  "geo_source",
  "status_source",
] as const;
const MASTER_DETAIL_COLUMNS =
  `${MASTER_COLUMNS},${MASTER_DETAIL_EXTRA_COLUMNS.join(",")}`;

// PostgREST corta cada respuesta en `db-max-rows` (1000 en Supabase), así que se
// pagina con .range() en vez de pedir un .limit() grande.
const PAGE = 1000;
const MAX_LIST = 20_000;

/**
 * Cola del Master para las tiendas accesibles. Igual que en Repro Provincia, la
 * consulta abarca TODAS las tiendas accesibles y el filtro por tienda se aplica
 * en el board (es multi-selección y se combina con el resto).
 */
// `getOrderMasterRows` (el cargador de la tabla ENTERA) se retiró al paginar en
// el servidor: bajaba ~10.000 filas y 13 MB por carga. Si algún día hace falta
// un volcado completo, que sea para exportar y con su propia función, no para
// pintar una pantalla.

export interface MasterCounts {
  todos: number;
  por_confirmar: number;
  preparacion: number;
  por_despachar: number;
  en_curso: number;
  por_cerrar: number;
  finalizado: number;
}

export interface MasterMomCounts {
  stages: MasterCounts;
  substages: Partial<Record<MacroSubstage, number>>;
}

interface MasterCountRow {
  macro_stage: string | null;
  macro_substage: string | null;
  total: number | string;
}

function emptyMasterCounts(): MasterCounts {
  return {
    todos: 0,
    por_confirmar: 0,
    preparacion: 0,
    por_despachar: 0,
    en_curso: 0,
    por_cerrar: 0,
    finalizado: 0,
  };
}

export function reduceMasterMomCounts(rows: readonly MasterCountRow[]): MasterMomCounts {
  const stages = emptyMasterCounts();
  const substages: Partial<Record<MacroSubstage, number>> = {};
  for (const row of rows) {
    const total = Number(row.total) || 0;
    if (row.macro_stage && row.macro_stage in stages && row.macro_stage !== "todos") {
      stages[row.macro_stage as OrderMacroStage] += total;
      stages.todos += total;
    }
    if (row.macro_substage) {
      const key = row.macro_substage as MacroSubstage;
      substages[key] = (substages[key] ?? 0) + total;
    }
  }
  return { stages, substages };
}

/** Conteos exactos por pestaña, con consultas `head` (no traen filas). */
export async function getOrderMasterCounts(storeIds: string[]): Promise<MasterCounts> {
  const empty = emptyMasterCounts();
  if (!storeIds.length) return empty;
  const sb = await createServerSupabase();

  const countFor = async (stage: OrderMacroStage | null): Promise<number> => {
    let query = sb
      .from("order_master")
      .select("id", { count: "exact", head: true })
      .in("store_id", storeIds);
    if (stage) query = query.eq("macro_stage", stage);
    const { count, error } = await query;
    return error ? 0 : (count ?? 0);
  };

  const [todos, por_confirmar, preparacion, por_despachar, en_curso, por_cerrar, finalizado] = await Promise.all([
    countFor(null),
    countFor("por_confirmar"),
    countFor("preparacion"),
    countFor("por_despachar"),
    countFor("en_curso"),
    countFor("por_cerrar"),
    countFor("finalizado"),
  ]);
  return { todos, por_confirmar, preparacion, por_despachar, en_curso, por_cerrar, finalizado };
}

export async function getOrderMasterMomCounts(storeIds: string[]): Promise<MasterMomCounts> {
  if (!storeIds.length) return { stages: emptyMasterCounts(), substages: {} };
  const sb = await createServerSupabase();
  const { data, error } = await sb.rpc("order_master_mom_counts", { p_store_ids: storeIds });
  if (!error) return reduceMasterMomCounts((data ?? []) as MasterCountRow[]);
  return { stages: await getOrderMasterCounts(storeIds), substages: {} };
}

/**
 * Los contadores de las pestañas con los filtros puestos (MOM §6): cuentan lo
 * mismo que la lista. Con «Courier: Tanders» la lista bajaba a 735 y las
 * pestañas seguían diciendo 26.174, 106, 1.077…: el número de encima de la
 * tabla contaba otra cosa que la tabla.
 *
 * Una consulta `head` por macroetapa y otra por cada subetapa de la pestaña
 * abierta (los únicos chips a la vista), todas en paralelo y con el MISMO
 * `applyServerFilters` que la página: si una regla de filtro cambia, cambia
 * para los dos. Sin filtros se sigue usando la RPC agregada, que es una sola
 * lectura.
 */
export async function getOrderMasterFilteredMomCounts(
  storeIds: string[],
  params: { filters: MasterFilters; view: MasterView; now?: Date },
): Promise<MasterMomCounts> {
  const stages = emptyMasterCounts();
  const substages: Partial<Record<MacroSubstage, number>> = {};
  if (!storeIds.length) return { stages, substages };
  const sb = await createServerSupabase();
  const now = params.now ?? new Date();
  const count = async (column: "macro_stage" | "macro_substage", value: string): Promise<number> => {
    const q = masterCohortQuery(sb, storeIds, params.filters, "id", { count: "exact", head: true })
      .in("store_id", storeIds)
      .eq(column, value);
    const { count: n, error } = await applyServerFilters(q, params.filters, now);
    return error ? 0 : (n ?? 0);
  };
  const stageKeys = ORDER_MACRO_STAGES.map((stage) => stage.code);
  const substageKeys = params.view === "todos" ? [] : MACRO_SUBSTAGES_BY_STAGE[params.view];
  const [stageTotals, substageTotals] = await Promise.all([
    Promise.all(stageKeys.map((key) => count("macro_stage", key))),
    Promise.all(substageKeys.map((key) => count("macro_substage", key))),
  ]);
  stageKeys.forEach((key, i) => {
    stages[key] = stageTotals[i] ?? 0;
    stages.todos += stageTotals[i] ?? 0;
  });
  substageKeys.forEach((key, i) => {
    substages[key] = substageTotals[i] ?? 0;
  });
  return { stages, substages };
}

/**
 * Búsqueda global (código, guía, teléfono, cliente), fuera de la pestaña activa.
 *
 * LA GUÍA SE BUSCA EN `shipments`, NO SOLO EN `order_master`. La columna
 * `guide_code` del Master es la guía ACTUAL del pedido, una sola; un pedido con
 * historia tiene varias —#KP129183 acumula cuatro: la de Aliclik, una interna y
 * dos de Swayp— y de esas solo la última era buscable. Medido el 15-09-2026:
 * **538 guías existían en la base y no devolvían nada**, que es justo cuando uno
 * busca por guía — con el número de un courier en la mano, viniendo de su panel
 * o de un reclamo, para saber de qué pedido hablamos.
 *
 * Se busca también por `swayp_guide` porque en una guía Swayp emitida por API
 * ese es el número que ellos imprimen y el que aparece en su panel; en las
 * rellenadas coincide con `guide_code`, pero no hay que apostar a que siempre.
 *
 * Las dos consultas van en paralelo y se unen por `order_id`: una sola no se
 * puede, porque PostgREST no filtra la tabla padre por una condición sobre la
 * hija sin `!inner`, y con `!inner` se perderían los pedidos SIN guía, que es
 * media búsqueda por nombre o teléfono.
 */
export async function searchOrderMaster(query: string, limit = 50): Promise<OrderMasterRow[]> {
  const q = query.trim().replace(/^#/, "");
  if (q.length < 2) return [];
  const sb = await createServerSupabase();
  const like = `%${q}%`;

  const [directas, porGuia] = await Promise.all([
    sb
      .from("order_master")
      .select(MASTER_COLUMNS)
      .or(
        `order_name.ilike.${like},guide_code.ilike.${like},customer_phone.ilike.${like},customer_name.ilike.${like}`,
      )
      .order("last_movement_at", { ascending: false })
      .limit(limit),
    sb
      .from("shipments")
      .select("order_id")
      .or(`guide_code.ilike.${like},swayp_guide.ilike.${like}`)
      .not("order_id", "is", null)
      .limit(limit),
  ]);
  if (directas.error) return [];

  const encontrados = (directas.data ?? []) as unknown as OrderMasterRow[];
  const yaEstan = new Set(encontrados.map((row) => row.order_id));
  // Un fallo leyendo las guías no puede vaciar la búsqueda: se devuelve lo que
  // sí se pudo resolver, que es la conducta de antes, no una peor.
  const ids = Array.from(
    new Set(
      (((porGuia.data ?? []) as { order_id: string | null }[]) ?? [])
        .map((row) => row.order_id)
        .filter((id): id is string => !!id && !yaEstan.has(id)),
    ),
  );
  if (!ids.length) return encontrados;

  const { data: porSalida } = await sb
    .from("order_master")
    .select(MASTER_COLUMNS)
    .in("order_id", ids)
    .order("last_movement_at", { ascending: false })
    .limit(limit);
  const extra = ((porSalida ?? []) as unknown as OrderMasterRow[]) ?? [];
  // El tope es del resultado, no de cada mitad: pedir 50 y recibir 100 sería
  // otra forma de mentir sobre cuántos hay.
  return [...encontrados, ...extra].slice(0, limit);
}

// ---------------------------------------------------------------------------
// Detalle: la línea de tiempo completa (§15)
// ---------------------------------------------------------------------------

/** Un movimiento ya normalizado para pintar la línea de tiempo. */
export interface TimelineEntry {
  id: string;
  occurredAt: string;
  kind: string;
  /** shopify | aliclik | fenix | shalom | olva | repro_provincia | report | manual | system */
  source: string;
  courier: string | null;
  guideCode: string | null;
  previousStatus: string | null;
  newStatus: string | null;
  note: string | null;
  reason: string | null;
  actorName: string | null;
  /** De dónde salió: el Master, una gestión de Repro Provincia, o la cola de Leads. */
  origin: "master" | "gestion" | "leads";
  /**
   * El courier dicho con su nombre (owner, 16-11-2026): «Aliclik · ALIDRIVER»
   * con el transporte de la guía del hecho (`courierEventName`). Ausente: sin
   * courier o sin su guía en el pedido.
   */
  courierName?: string | null;
  /**
   * Etiqueta ya resuelta del estado, cuando NO es un estado de pedido.
   *
   * Las entradas de Leads llevan un estado de LEAD (`pedido_generado`,
   * `no_responde`…), y pasarlo por `generalLabel` —que solo entiende los
   * estados del Master— pintaría un código crudo o, peor, la etiqueta de otro
   * estado que se llame igual. Cuando esto viene informado, la interfaz lo usa
   * tal cual y no traduce nada.
   */
  statusLabel: string | null;
  /** Canal y resultado, cuando la entrada es un intento de confirmación. */
  confirmation: ConfirmationAttemptDetail | null;
  /**
   * El estado CRUDO del lead, solo en las entradas de Leads: el marcador de la
   * Actividad reconoce «Pedido generado» sin comparar etiquetas traducidas.
   */
  leadStatus?: string | null;
  /**
   * El GPS que se mandó a Aliclik con la guía (MOM §25, 08-11-2026): solo en
   * los hechos de guía Aliclik que tienen coordenada (`guideGpsByEvent`).
   */
  gps?: GuideGps | null;
  /**
   * El tipo que se le puso a un comentario («Llamada», «WhatsApp», «Pago de
   * diferencia»…), solo en los comentarios que lo tienen.
   */
  commentType?: string | null;
  /**
   * Las fotos de constancia de un comentario (rutas del bucket privado,
   * lib/order-comment-photos.ts). Vacío o ausente: no tiene.
   */
  photos?: string[];
  /**
   * El motivo que GF Courier mandó en el MISMO aviso que este cambio de estado
   * («GF Courier: sin cobertura — por Frankz Kastner (GF).»), unido aquí por
   * `mergeGfStatusReasons` (owner, 19-11-2026). Ausente: no lo trae.
   */
  extraNote?: string | null;
}

/** Lo que hace falta de `lead_calls` para la línea de tiempo del pedido. */
export interface LeadCallTimelineRow {
  id: string;
  lead_id: string;
  vendedora: string | null;
  kind: string;
  new_status: string | null;
  note: string | null;
  occurred_at: string | null;
}

/**
 * Las gestiones de Leads, como entradas de la línea de tiempo del pedido.
 *
 * Puro y exportado para poder probarlo: acá no falla nada ruidosamente, se
 * etiqueta mal. Un estado de lead traducido con la tabla del Master, o un `note`
 * de Leads mostrado como si fuera un comentario del Master, se leen como si
 * fueran ciertos.
 */
export function leadCallsToTimeline(
  rows: LeadCallTimelineRow[],
  names: Map<string, string>,
): TimelineEntry[] {
  return rows.map((c) => ({
    // Prefijo propio: un id de `lead_calls` puede coincidir con uno de
    // `order_events` y React colapsaría las dos entradas en una sola.
    id: `lead:${c.id}`,
    occurredAt: c.occurred_at ?? "",
    // Se renombra el tipo para que no choque con los del Master: `note`, `call`
    // y `system` existen en las dos tablas y significan cosas distintas.
    kind: `lead_${c.kind}`,
    source: "leads",
    courier: null,
    guideCode: null,
    previousStatus: null,
    // Deliberadamente nulo: el estado de un lead no es un estado del Master, y
    // dejarlo aquí haría que la interfaz lo tradujera con la tabla equivocada.
    newStatus: null,
    statusLabel: c.new_status ? leadStatusLabel(c.new_status) : null,
    leadStatus: c.new_status,
    note: c.note,
    reason: null,
    actorName: c.vendedora ? (names.get(c.vendedora) ?? null) : null,
    origin: "leads",
    confirmation: null,
  }));
}

/**
 * Los hechos de `order_events`, como entradas de la línea de tiempo. Puro y
 * exportado para probarlo. `actor` es siempre un usuario de Kapta: quien anuló
 * un pedido en WooCommerce (MOM §38.3) no lo es, y va en la nota del hecho
 * («por María Torres»), no aquí.
 */
export function orderEventsToTimeline(
  events: readonly OrderEventRow[],
  names: Map<string, string>,
): TimelineEntry[] {
  return events.map((e) => ({
    id: `event:${e.id}`,
    occurredAt: e.occurred_at,
    kind: e.kind,
    source: e.source,
    courier: e.courier,
    guideCode: e.guide_code,
    previousStatus: e.previous_status,
    newStatus: e.new_status,
    note: e.note,
    reason: e.reason,
    actorName: e.actor ? (names.get(e.actor) ?? null) : null,
    origin: "master",
    statusLabel: null,
    confirmation: confirmationAttemptDetail(e.payload),
    ...(e.kind === "comment"
      ? { commentType: e.comment_type?.trim() || null, photos: orderCommentPhotosFromPayload(e.payload) }
      : {}),
  }));
}

export interface OrderMasterDetail {
  customerName?: CustomerNameSnapshot;
  row: OrderMasterRow;
  guides: ShipmentRow[];
  /** La guía GF viva no coincide con el pedido de hoy: monto o productos (owner, 03-12-2026, #KP210502). */
  gfGuideMismatch?: GfGuideMismatch | null;
  /**
   * El GPS que se mandó a Aliclik con cada guía Aliclik, por id de la guía
   * (`guideGpsByShipment`): «Salidas y guías» lo enseña con su origen.
   */
  guideGps?: Record<string, GuideGps>;
  timeline: TimelineEntry[];
  /** Evidencia GF para terminar una venta que volvió a oficina para reprogramar. */
  wooSaleDispatchEvents?: Pick<OrderEventRow, "kind" | "shipment_id" | "source" | "actor">[];
  lineItems: OrderLineItem[];
  /**
   * Los importes del pedido tal como los manda Shopify (subtotal, descuento,
   * envío, total). Se leen de `orders.raw` y NO se recalculan sumando líneas:
   * un descuento por línea o un redondeo haría que Kapta diga un número y
   * Shopify otro, y ante esa discrepancia la operación no sabe a cuál creerle.
   */
  totals: OrderTotals;
  address: ReturnType<typeof shopifyShippingAddress>;
  /**
   * El departamento que la clienta eligió en el desplegable del checkout, como
   * código ISO («PE-PUN»). Es la única declaración del destino que no se
   * teclea, y con ella se descubre un pin puesto en otro departamento — ver
   * `lib/pin-corroborado.ts` y el caso #KP133769.
   */
  departamentoElegido: string | null;
  /** La nota que alguien escribió en el pedido de Shopify, tal cual. Suele
   *  llevar lo que Shopify no tiene dónde guardar —el DNI del destinatario, la
   *  agencia— y hasta ahora solo se veía entrando al admin de Shopify. */
  shopifyNote: string | null;
  /**
   * Por dónde entró el pedido, con su evidencia (lib/order-origin.ts, MOM §3
   * «Origen en la ficha»). Solo en la ficha: se lee para un pedido, no por fila.
   */
  origin: OrderOrigin;
  /**
   * Lo que la pestaña Punto necesita (`lib/order-punto.ts`): de `orders.raw`, la
   * dirección con código postal, el total vigente y la nota tal cual; y lo que
   * se cobra, el saldo (`puntoCollect`, 25-10-2026). El texto se arma en la
   * ficha, que es la que sabe el nombre de la tienda.
   */
  punto: OrderPuntoSource & { collect: PuntoCollect };
  /**
   * Salidas que nacieron «por definir» y a las que se les escribió encima la
   * guía de un courier (evento `route_output_filled`).
   *
   * Va en el detalle porque la interfaz tiene que PROMETER lo correcto antes de
   * un clic que no se deshace: anular la guía de una salida rellenada deja la
   * caja intacta y sin courier, y anular la de una directa cierra la salida. Se
   * pregunta por el evento y no por la forma de la fila — deducirlo es lo que
   * `cancelledAsRecordCorrection` documenta como peligroso.
   */
  filledOutputIds: string[];
  /**
   * Salidas cuya caja devuelta registró una PERSONA en el almacén (evento
   * `return_received`). El `returned_at` que sella el barrido de Tanders no
   * cuenta: dice que Tanders la devolvió, no que alguien la recibió.
   */
  receivedReturnIds?: string[];
  routePlan: OrderRoutePlan;
  /**
   * Qué impide crear una salida y a cuáles de las modalidades (`routeDeskGate`).
   *
   * Se resuelve en el servidor porque la excepción de «se cerró porque la
   * entrega falló» se lee de la etiqueta que el courier puso en la guía, y esa
   * columna no tenía por qué viajar al navegador solo para esto.
   */
  routeGate: RouteDeskGate;
  /** Foco de salud de la API de Aliclik, para el panel de crear guía. */
  aliclikHealth: AliclikHealthState;
  /**
   * Cuántas de cada 10 guías de Aliclik se entregan según los días que lleva
   * el pedido (09-10-2026). Solo antes de la primera guía; null sin muestra.
   */
  aliclikOutlook: AliclikOutlook | null;
  tasks: OrderTaskSummary[];
  /**
   * Grupo GF Courier (MOM §29.13): por cada salida propia, la caja del
   * motorizado y la parada de su ruta, para que la ficha diga quién tiene el
   * paquete y en qué quedó. Vacío si el pedido no pasó por una caja ni ruta.
   */
  gfDeliveries: GfDelivery[];
  /**
   * Manifiestos de devolución (0307): por salida, sus líneas («Recibida en
   * Devolución · Alexis · 04/11», «Faltó en…», «Incidencia en…»). Vacío sin la
   * 0307 o si la salida nunca pasó por uno. Lo agrega `loadOrderDetail`
   * (app/dashboard/pedidos/actions.ts): el cargador es server-only y este
   * módulo también entra al bundle del cliente (orders-master.tsx).
   */
  returnManifestEntries?: Record<string, ReturnManifestDrawerEntry[]>;
  /**
   * Grupo GF sin tarifa en su Tarifario (MOM §14, mom-v1.31): por qué y, si la
   * del distrito empieza después del día del costo, desde cuándo rige; o
   * `vigente`, si el Tarifario ya la tiene y la fila es vieja. Solo cuando la
   * Mesa de cierre va a avisar de una tarifa que falta; si no, null.
   */
  gfCostTariffGap: GfTariffCheck | null;
  /**
   * `orders.cancelled_at`: anulado en Shopify. Lo que lee la puerta a
   * «entregado» (lib/master-door.ts); la Mesa de cierre lo usa para no
   * prometer que cerrar la ruta lo marca entregado (MOM §11.4, §29.13).
   */
  shopifyCancelledAt: string | null;
  /** La venta histórica se anuló solo en Kapta (§38.16). */
  legacySaleCancelledAt?: string | null;
  legacySaleEligible?: boolean;
  /**
   * `orders.platform` (0274, MOM §38): de qué tienda vino el pedido. Con esto,
   * y nunca con la forma del id, la ficha arma el enlace al admin y nombra la
   * tienda (`orderAdminLink`, §38.12). Sin la columna, `shopify`.
   */
  platform: OrderPlatform;
  /** Pedido acompañante (MOM §32): en qué caja viaja y qué lleva en las suyas. */
  companion: OrderCompanionInfo;
  /**
   * Llamar desde la computadora (MOM §8.5): la línea de Telnyx está configurada.
   * Lo pone `loadOrderDetail`, que corre en el servidor; sin él, el botón no sale.
   */
  browserCallEnabled?: boolean;
}

/** La caja de otro pedido en la que viaja este, o lo que lleva en las suyas (§32). */
export interface OrderCompanionInfo {
  /** Si este pedido es acompañante: la caja del principal en la que viaja. */
  travelsIn: {
    hostOrderId: string;
    hostOrderName: string | null;
    hostShipmentId: string;
    courier: string | null;
    guideCode: string | null;
    deliveryStatus: string | null;
    /** ¿La caja presta su estado? Anulada sin salir, no (regla 9). */
    lends: boolean;
    linkedAt: string;
  } | null;
  /** Si este pedido es principal: lo que viaja en sus cajas. */
  carries: {
    companionOrderId: string;
    companionOrderName: string | null;
    companionTotal: number | null;
    hostShipmentId: string;
    guideCode: string | null;
    lends: boolean;
    linkedAt: string;
  }[];
  /** Lo que debe cobrar la guía en la puerta: el principal + sus acompañantes. */
  collectTotal: number | null;
  /** Lo que el courier informó por API que cobra esa guía, si lo informó. */
  reportedCollect: number | null;
  /** La lectura falló: la ficha lo dice en vez de enseñar «sin vínculo». */
  error: string | null;
}

const NO_COMPANION: OrderCompanionInfo = {
  travelsIn: null,
  carries: [],
  collectTotal: null,
  reportedCollect: null,
  error: null,
};

/**
 * El vínculo de pedido acompañante visto desde un pedido. Con el cliente del
 * usuario: si no ve la tienda del otro pedido, no ve el vínculo, igual que no
 * vería el pedido.
 */
async function loadOrderCompanionInfo(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  row: OrderMasterRow,
): Promise<OrderCompanionInfo> {
  try {
    const rides = await loadCompanionRides(sb, [row.order_id]);
    if (!rides.length) return NO_COMPANION;
    const mine = rides.find((ride) => ride.link.companionOrderId === row.order_id) ?? null;
    const carried = rides.filter((ride) => ride.link.hostOrderId === row.order_id);
    const totals = carried.length
      ? await loadOrderTotals(sb, carried.map((ride) => ride.link.companionOrderId))
      : new Map<string, { total: number | null; name: string | null; storeId: string | null }>();
    const riding = carried.filter((ride) => ride.shipment);
    const reportedRide = riding.find((ride) => ride.rawShipment?.created_via === "aliclik_api");
    const reported = reportedRide?.rawShipment?.reported_collect_amount;
    return {
      travelsIn: mine
        ? {
            hostOrderId: mine.link.hostOrderId,
            hostOrderName: mine.link.hostOrderName,
            hostShipmentId: mine.link.hostShipmentId,
            courier: mine.rawShipment?.courier ?? null,
            guideCode: mine.rawShipment?.guide_code ?? mine.link.hostGuideCode,
            deliveryStatus: mine.rawShipment?.delivery_status ?? null,
            // Sin la fila (la tienda del principal no está entre las de quien
            // mira) no se sabe: no se afirma que la caja ya no exista.
            lends: mine.rawShipment ? Boolean(mine.shipment) : true,
            linkedAt: mine.link.linkedAt,
          }
        : null,
      carries: carried.map((ride) => ({
        companionOrderId: ride.link.companionOrderId,
        companionOrderName: totals.get(ride.link.companionOrderId)?.name ?? ride.link.companionOrderName,
        companionTotal: totals.get(ride.link.companionOrderId)?.total ?? null,
        hostShipmentId: ride.link.hostShipmentId,
        guideCode: ride.rawShipment?.guide_code ?? ride.link.hostGuideCode,
        lends: Boolean(ride.shipment),
        linkedAt: ride.link.linkedAt,
      })),
      collectTotal: riding.length
        ? companionCollectTotal(
            row.order_total,
            riding.map((ride) => totals.get(ride.link.companionOrderId)?.total ?? null),
          )
        : null,
      reportedCollect: reported != null && Number.isFinite(Number(reported)) ? Number(reported) : null,
      error: null,
    };
  } catch (cause) {
    console.error("[order-detail] acompañantes", row.order_id, cause);
    return {
      ...NO_COMPANION,
      error: cause instanceof Error ? cause.message : "No se pudo leer el vínculo de pedido acompañante.",
    };
  }
}

export interface OrderTaskSummary {
  id: string;
  kind: "confirmation_reminder" | "confirmation_followup" | "shopify_cancellation_review";
  status: "pending" | "completed" | "cancelled";
  dueAt: string | null;
  dueOn: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  payload: Record<string, unknown>;
}

const GUIDE_COLUMNS =
  // `external_order_number`: el ALC… provisional de la guía Aliclik, con el que
  // quedó su hecho `guide_registered` si después se promovió al AUR5X (lib/guide-gps.ts).
  "id,store_id,courier,guide_code,external_order_number,delivery_status,status_category,order_id,matched," +
  "match_method,order_name,customer_name,customer_phone,product,district,province,city,region," +
  "delivery_address,delivery_reference,latitude,longitude,address_override,address_updated_at," +
  "address_updated_by,fenix_eligible,fenix_shipment_id,created_via,delivered_source," +
  // `swayp_guide` y `dispatched_at` deciden si la guía Swayp se puede anular
  // desde el drawer y si hay que avisarle a Swayp antes (ver `cancelFenixOutput`).
  "swayp_guide,swayp_state,dispatched_at,reported_status," +
  // El envío que cotizó el courier: la tarjeta de GF Courier lo dice junto a su guía.
  "quoted_delivery_cost," +
  "shalom_codigo,shalom_ose_id,shalom_order_id,shalom_serie,shalom_raw," +
  // 0174: el tracking de Olva y su último estado crudo. Sin ellos el drawer no
  // puede enseñar el número ni ofrecer registrarlo.
  "olva_tracking,olva_emision,olva_status," +
  "aliclik_attempts,aliclik_service_date,aliclik_transport_name,reroute_attempts,reroute_outcome,claimed_by,claimed_at," +
  "next_followup_at,source_batch_id,last_report_at,suggested_order_gid,suggested_store_id," +
  // 0061: el código corto que Shalom muestra junto al nº de orden, y el id con
  // el que sirve el rótulo PDF. Sin ellos el drawer no puede ni identificar el
  // envío en su panel ni ofrecer el rótulo.
  "suggested_order_name,output_number,output_code,qr_token,preparation_state,custody_state," +
  // `pickup_state` lo lee la mesa de ruta (`pickupState`) para nombrar la
  // salida de agencia que bloquea; sin pedirlo aquí llegaba siempre undefined.
  "pickup_state," +
  "ready_at,ready_by,custody_transferred_at,custody_transferred_by,returned_at,label_url," +
  "created_at,updated_at";

/**
 * Caja y parada de cada salida de Grupo GF Courier. Se lee con el service
 * role: las políticas de `dispatch_manifest_items` son del supervisor y las de
 * `delivery_stops` de la tienda o del motorizado, y quien abre la ficha ya
 * pasó el filtro de `order_master`. Un fallo aquí no tumba la ficha.
 */
async function loadGfDeliveries(orderId: string, guides: readonly ShipmentRow[]): Promise<GfDelivery[]> {
  const own = guides.filter((g) => courierKey(g.courier) === "propio");
  if (!own.length) return [];
  const admin = createAdminSupabase();
  const shipmentIds = own.map((g) => g.id);
  const [itemsRes, stopsRes] = await Promise.all([
    admin
      .from("dispatch_manifest_items")
      .select("manifest_id,shipment_id,added_at,office_checked_at,pickup_checked_at,pickup_declined_at,pickup_declined_reason,removed_at,removal_reason")
      .in("shipment_id", shipmentIds),
    admin
      .from("delivery_stops")
      .select("id,route_id,shipment_id,seq,status,outcome_reason,note,reported_at,payment_method,collected_amount,photo_path,voucher_path,pickup_confirmed")
      .eq("order_id", orderId),
  ]);
  if (itemsRes.error || stopsRes.error) {
    console.error("[order-detail] gf deliveries", orderId, itemsRes.error?.message ?? stopsRes.error?.message);
    return [];
  }
  type ItemRow = { manifest_id: string; shipment_id: string; added_at: string | null; office_checked_at: string | null; pickup_checked_at: string | null; pickup_declined_at: string | null; pickup_declined_reason: string | null; removed_at: string | null; removal_reason: string | null };
  type StopRow = { id: string; route_id: string; shipment_id: string | null; seq: number | null; status: GfStop["status"]; outcome_reason: string | null; note: string | null; reported_at: string | null; payment_method: string | null; collected_amount: number | string | null; photo_path: string | null; voucher_path: string | null; pickup_confirmed: boolean | null };
  const items = (itemsRes.data ?? []) as ItemRow[];
  const stops = (stopsRes.data ?? []) as StopRow[];
  const manifestIds = [...new Set(items.map((i) => i.manifest_id))];
  const routeIds = [...new Set(stops.map((st) => st.route_id))];
  const [manifestsRes, routesRes] = await Promise.all([
    manifestIds.length
      ? admin.from("dispatch_manifests").select("id,route_date,load_number,state,driver_name,rider_id").in("id", manifestIds)
      : Promise.resolve({ data: [] as unknown[] }),
    routeIds.length
      ? admin.from("delivery_routes").select("id,route_date,status,rider_id").in("id", routeIds)
      : Promise.resolve({ data: [] as unknown[] }),
  ]);
  type ManifestRow = { id: string; route_date: string; load_number: number | null; state: string; driver_name: string | null; rider_id: string | null };
  type RouteRow = { id: string; route_date: string; status: string; rider_id: string | null };
  const manifests = new Map(((manifestsRes.data ?? []) as ManifestRow[]).map((m) => [m.id, m]));
  const routes = new Map(((routesRes.data ?? []) as RouteRow[]).map((r) => [r.id, r]));
  // Nombre del motorizado de la ruta: la caja ya trae `driver_name`; la
  // parada solo trae el id de la ruta.
  const riderIds = [...new Set([...routes.values()].map((r) => r.rider_id).filter((v): v is string => !!v))];
  const riderNames = new Map<string, string>();
  if (riderIds.length) {
    const { data } = await admin.from("riders").select("id,full_name").in("id", riderIds);
    for (const r of (data ?? []) as { id: string; full_name: string }[]) riderNames.set(r.id, r.full_name);
  }
  const boxesByShipment = new Map<string, GfBoxItem[]>();
  for (const it of items) {
    const m = manifests.get(it.manifest_id);
    if (!m) continue;
    const box: GfBoxItem = {
      manifestId: m.id,
      routeDate: m.route_date,
      loadNumber: m.load_number,
      boxState: m.state,
      riderId: m.rider_id,
      riderName: m.driver_name ?? "",
      addedAt: it.added_at,
      officeCheckedAt: it.office_checked_at,
      pickupCheckedAt: it.pickup_checked_at,
      pickupDeclinedAt: it.pickup_declined_at,
      pickupDeclinedReason: it.pickup_declined_reason,
      removedAt: it.removed_at,
      removalReason: it.removal_reason,
    };
    boxesByShipment.set(it.shipment_id, [...(boxesByShipment.get(it.shipment_id) ?? []), box]);
  }
  const toStop = (st: StopRow): GfStop => {
    const route = routes.get(st.route_id) ?? null;
    return {
      id: st.id,
      status: st.status,
      outcomeReason: st.outcome_reason,
      note: st.note,
      reportedAt: st.reported_at,
      paymentMethod: st.payment_method,
      collectedAmount: st.collected_amount == null ? null : Number(st.collected_amount),
      photoPath: st.photo_path,
      voucherPath: st.voucher_path,
      pickupConfirmed: st.pickup_confirmed,
      routeDate: route?.route_date ?? null,
      routeStatus: route?.status ?? null,
      routeId: st.route_id,
      riderName: route?.rider_id ? riderNames.get(route.rider_id) ?? null : null,
      seq: st.seq,
    };
  };
  // Las paradas del cuaderno no llevan `shipment_id`: se cuelgan de la única
  // salida propia o, si hay varias, de la más reciente.
  const orphanStops = stops.filter((st) => !st.shipment_id || !shipmentIds.includes(st.shipment_id)).map(toStop);
  const fallbackId = own[own.length - 1]!.id;
  return own.map((g) => {
    const ownStops = stops.filter((st) => st.shipment_id === g.id).map(toStop);
    const candidates = g.id === fallbackId ? [...ownStops, ...orphanStops] : ownStops;
    return { shipmentId: g.id, box: pickLatestBox(boxesByShipment.get(g.id) ?? []), stop: pickLatestStop(candidates) };
  }).filter((d) => d.box || d.stop);
}

async function swaypRouteCheck(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  row: OrderMasterRow,
  lineItems: OrderLineItem[],
): Promise<SwaypRouteCheck> {
  const { data: store, error: storeError } = await sb
    .from("stores")
    .select("org_id")
    .eq("id", row.store_id)
    .maybeSingle();
  const orgId = (store as { org_id?: string } | null)?.org_id;
  if (storeError || !orgId) return { known: false };

  const { data, error } = await sb
    .from("fenix_stock")
    .select("city,product,sku,quantity,unlimited")
    .eq("org_id", orgId);
  if (error) return { known: false };

  const city = deriveFenixCoverageCity(row.district, row.region);
  const check = evaluateDirectFenixStock(
    city,
    (data ?? []) as FenixStockRow[],
    lineItems.map((item) => ({
      title: item.title,
      sku: item.sku ?? null,
      quantity: item.quantity,
    })),
  );
  return {
    known: true,
    city: check.city,
    covered: check.reason !== "sin_cobertura",
    stockOk: check.ok,
    uncovered: check.uncovered,
    // Lo que de verdad decide en Lima. Ver `productosSinVinculo`.
    unlinked: productosSinVinculo(
      lineItems.map((item) => ({ title: item.title, quantity: item.quantity, sku: item.sku ?? null })),
      await cargarMapaSwayp(createAdminSupabase(), row.store_id),
    ),
  };
}


/**
 * Grupo GF en la Mesa de cierre: por qué su Tarifario no le da tarifa, solo si
 * la Mesa va a avisar de una que falta (Por cerrar con la liquidación abierta,
 * sin costo y con «propio» como courier del costo). Cuatro lecturas pequeñas.
 */
async function loadGfCostTariffGapFor(sb: SupabaseClient, row: OrderMasterRow): Promise<GfTariffCheck | null> {
  const reasons = row.macro_reasons ?? [];
  if (row.macro_stage !== "por_cerrar" || row.logistics_cost !== null) return null;
  if (!reasons.includes("pendiente_liquidacion") && !reasons.includes("liquidacion_observada")) return null;
  const facts = logisticsCostFactsFromRow(row);
  if (!isOwnCourier(facts.courier) || !facts.day) return null;
  return loadGfCostTariffGap(sb, { storeId: row.store_id, district: row.district, day: facts.day });
}

function operationOf(row: OrderMasterRow, guides: ShipmentRow[]): OperationKind {
  // Cobertura y courier son señales vivas. Ganan sobre `macro_operation`, que
  // puede conservar una clasificación anterior hasta el siguiente recálculo.
  const classified = classifyOperation(row, guides);
  if (classified !== "desconocida") return classified;
  if (["lima", "provincia_cod", "agencia"].includes(row.macro_operation ?? "")) {
    return row.macro_operation as OperationKind;
  }
  return "desconocida";
}

/**
 * Guard de lectura: corrige la cobertura materializada que se quedó vieja.
 *
 * Vale para las NUEVE provincias no metropolitanas de Lima, no solo para Cañete.
 * Con la comprobación limitada a Cañete, un pedido de Barranca enseñaba "Agencia"
 * en la mesa de ruta —que clasifica en vivo— y "Lima" en la ficha de cobertura,
 * que lee el campo guardado. Dos respuestas distintas a la misma pregunta en la
 * misma pantalla, y ninguna forma de saber cuál creer.
 */
function withRuntimeCoverage(row: OrderMasterRow): OrderMasterRow {
  return isNonMetroLimaLocation(row) ? { ...row, coverage: "agencia" } : row;
}

/** Las columnas de `orders` que lee la ficha (sin `platform`, que va aparte). */
const ORDER_DETAIL_COLUMNS = "line_items,raw,cancelled_at,tags,kapso_conversation_id";

/**
 * La fila de `orders` que la ficha necesita, con su `platform` (0274, MOM
 * §38.12). Sin la 0274 la columna no existe y la lectura falla: se repite sin
 * ella y el pedido es de Shopify, como siempre. Perder las líneas y los totales
 * por una columna nueva sería peor que no saber la plataforma.
 */
/**
 * Los hechos del «Origen» (lib/order-origin.ts) que no están en `orders`: la
 * venta registrada de la asesora y el lead de esa venta, el borrador que terminó
 * en este pedido y la prueba de recompra. Solo para la ficha de UN pedido —tres
 * lecturas por clave, más el lead—, nunca para listas. Una lectura que falla es
 * un dato que falta: el origen dice lo que sí se sabe.
 */
async function loadOrderOriginSources(sb: SupabaseClient, row: OrderMasterRow, orderId: string) {
  const ref = (row.shopify_order_id ?? "").trim();
  const draftGids = ref ? [ref, `gid://shopify/Order/${ref}`] : [];
  const [saleRes, draftRes, trialRes] = await Promise.all([
    Promise.resolve(
      sb.from("order_sales").select("vendedora,lead_id,source").eq("order_id", orderId).limit(1).maybeSingle(),
    ).catch(() => ({ data: null })),
    draftGids.length
      ? Promise.resolve(
          sb.from("draft_orders").select("name").eq("store_id", row.store_id).in("order_gid", draftGids).limit(1),
        ).catch(() => ({ data: null }))
      : Promise.resolve({ data: null }),
    ref
      ? Promise.resolve(
          sb.from("auto_order_trials").select("id").eq("store_id", row.store_id).eq("shopify_order_id", ref).limit(1),
        ).catch(() => ({ data: null }))
      : Promise.resolve({ data: null }),
  ]);
  const sale = (saleRes.data ?? null) as { vendedora: string | null; lead_id: string | null; source: string | null } | null;
  let leadSource: string | null = null;
  if (sale?.lead_id) {
    const { data } = await Promise.resolve(sb.from("leads").select("source").eq("id", sale.lead_id).maybeSingle()).catch(
      () => ({ data: null }),
    );
    leadSource = (data as { source?: string | null } | null)?.source ?? null;
  }
  const drafts = (draftRes.data ?? []) as { name: string | null }[];
  const trials = (trialRes.data ?? []) as unknown[];
  return { sale, leadSource, draftName: drafts[0]?.name ?? null, autoOrderTrial: trials.length > 0 };
}

async function readOrderForDetail(sb: SupabaseClient, orderId: string) {
  const read = (columns: string) => sb.from("orders").select(columns).eq("id", orderId).maybeSingle();
  const res = await read(`${ORDER_DETAIL_COLUMNS},platform`);
  return res.error ? read(ORDER_DETAIL_COLUMNS) : res;
}

/**
 * GF Courier por API en la tienda del pedido, para la Mesa de ruta (MOM §29.17).
 * Las mismas dos llaves que `createGfGuideFor` —el interruptor de la tienda con
 * su token y `GF_COURIER_WRITE_ENABLED`—, leídas con el cliente de servicio
 * porque el token cifrado no se expone por RLS. Solo se pregunta si HAY token.
 */
async function loadGfCourierRouteCheck(
  storeId: string,
  district: string | null,
  gfCoverage?: GfCoverageReader,
): Promise<GfCourierRouteCheck | null> {
  const { data, error } = await createAdminSupabase()
    .from("stores")
    .select("gf_courier_enabled,gf_courier_api_token_enc")
    .eq("id", storeId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const store = data as { gf_courier_enabled?: boolean | null; gf_courier_api_token_enc?: string | null } | null;
  if (!store?.gf_courier_enabled) return { enabled: false };
  const blockedReason = !env.gfCourierWriteEnabled()
    ? "GF Courier por API está apagado en el servidor."
    : !store.gf_courier_api_token_enc
      ? "La tienda no tiene token de GF Courier."
      : null;
  // El distrito fuera del contrato de la tienda en GF (owner, 09-12-2026, #KP211317, Ancón): GF no se sugiere. Solo
  // si Kapta sabe el distrito; sin la cobertura de GF (no respondió) GF decide al crear la guía, como antes.
  const gap = blockedReason || !gfCoverage || !limaCallaoUbigeo(district) ? null : gfCoverageGap(district, await gfCoverage(storeId));
  return { enabled: true, blockedReason: blockedReason ?? gap };
}

/** Lee la cobertura de GF de una tienda (lib/gf-coverage-server.ts): la pasa la acción de servidor de la ficha. */
export type GfCoverageReader = (storeId: string) => Promise<ReadonlySet<string> | null>;

/**
 * Detalle de un pedido: su fila del Master, sus guías, la línea de tiempo
 * cronológica y los productos. La línea de tiempo MEZCLA `order_events` (lo del
 * Master) con `shipment_calls` (las gestiones de Repro Provincia) — por eso el
 * Master no necesita duplicar las gestiones en una tabla propia.
 */
export async function getOrderMasterDetail(
  orderId: string,
  /** Sin sesión (la guía automática, MOM §6.2): el service role. */
  client?: SupabaseClient,
  /** La cobertura de GF de la tienda, para no sugerir GF fuera de su contrato. Sin ella, la Mesa no la mira. */
  opts: { gfCoverage?: GfCoverageReader } = {},
): Promise<OrderMasterDetail | null> {
  const sb = client ?? (await createServerSupabase());

  const { data: rowData, error: rowError } = await sb
    .from("order_master")
    .select(MASTER_DETAIL_COLUMNS)
    .eq("order_id", orderId)
    .maybeSingle();
  // Una consulta QUE FALLA no es un pedido que no existe. Ignorar este `error`
  // costó una tarde: la 0128 añade `financial_status` y `total_refunded` a este
  // select, el código salió a producción antes que la migración, y PostgREST
  // devolvía 42703 con `rowData` en null. El drawer traducía ese null a "No
  // encontrado" sobre un pedido que estaba ahí, visible en la tabla de atrás,
  // sin una sola pista de que el problema era la columna que faltaba.
  if (rowError) throw new OrderMasterReadError("order_master", rowError);
  if (!rowData) return null;
  const row = withRuntimeCoverage(rowData as unknown as OrderMasterRow);

  const [orderRes, guidesRes, eventsRes, tasksRes, migrationRes, originSources] = await Promise.all([
    readOrderForDetail(sb, orderId),
    sb.from("shipments").select(GUIDE_COLUMNS).eq("order_id", orderId).order("created_at"),
    sb
      .from("order_events")
      .select("*")
      .eq("order_id", orderId)
      .order("occurred_at", { ascending: true }),
    sb
      .from("order_tasks")
      .select("id,kind,status,due_at,due_on,assigned_to,payload")
      .eq("order_id", orderId)
      .eq("status", "pending")
      .order("due_on", { ascending: true }),
    sb.from("stores").select("platform,platform_switched_at").eq("id", row.store_id).maybeSingle(),
    loadOrderOriginSources(sb, row, orderId),
  ]);

  const guides = (guidesRes.data ?? []) as unknown as ShipmentRow[];
  const events = (eventsRes.data ?? []) as unknown as OrderEventRow[];
  const taskRows = (tasksRes.error ? [] : tasksRes.data ?? []) as unknown as {
    id: string;
    kind: OrderTaskSummary["kind"];
    status: OrderTaskSummary["status"];
    due_at: string | null;
    due_on: string | null;
    assigned_to: string | null;
    payload: Record<string, unknown> | null;
  }[];

  // La cola de Leads: lo que pasó ANTES de que existiera el pedido. Es donde
  // queda quién lo generó y con qué nota — «Venta nueva · pedido generado en
  // Shopify · PEN 149.00 · Productos: …» la escribe `generateOrder`. Sin esto el
  // Master enseña el pedido como si hubiera aparecido solo, y para saber quién
  // lo cerró había que ir a Leads y buscar al cliente a mano.
  //
  // El vínculo es `leads.order_id`. Se leen todos los que apunten a este pedido
  // —normalmente uno— porque dos leads del mismo cliente pueden acabar en el
  // mismo pedido y descartar el segundo escondería trabajo que sí ocurrió.
  //
  // Y los que apuntan a OTRO pedido del mismo cliente: el lead apunta a la
  // última venta, así que el pedido anterior solo encuentra su historial por
  // ahí. Cada gestión se queda en el pedido al que pertenece
  // (`leadCallsForOrder`, MOM §25): sin eso el pedido nuevo heredaba el ciclo
  // del anterior —#KP141951 mostraba la guía de #KP134581— y el anterior lo
  // perdía.
  let customerOrders: CustomerOrderRef[] = [
    { order_id: orderId, order_name: row.order_name, order_created_at: row.order_created_at },
  ];
  const customerPhone = (row.customer_phone ?? "").trim();
  if (customerPhone) {
    const { data, error } = await sb
      .from("order_master")
      .select("order_id,order_name,order_created_at")
      .eq("store_id", row.store_id)
      .eq("customer_phone", customerPhone)
      .order("order_created_at", { ascending: false })
      .limit(50);
    if (!error && data?.length) {
      const others = (data as CustomerOrderRef[]).filter((o) => o.order_id !== orderId);
      customerOrders = [...customerOrders, ...others];
    }
  }
  const { data: leadRows } = await sb
    .from("leads")
    .select("id")
    .in(
      "order_id",
      customerOrders.map((o) => o.order_id),
    );
  const leadIds = ((leadRows ?? []) as { id: string }[]).map((l) => l.id);
  let leadCalls: LeadCallTimelineRow[] = [];
  if (leadIds.length) {
    const { data } = await sb
      .from("lead_calls")
      .select("id,lead_id,vendedora,kind,new_status,note,occurred_at")
      .in("lead_id", leadIds)
      .order("occurred_at", { ascending: true });
    leadCalls = leadCallsForOrder((data ?? []) as unknown as LeadCallTimelineRow[], customerOrders, orderId);
  }

  let calls: ShipmentCallRow[] = [];
  if (guides.length) {
    const ids = guides.map((g) => g.id);
    for (const batch of chunk(ids, 200)) {
      const { data } = await sb
        .from("shipment_calls")
        .select("*")
        .in("shipment_id", batch)
        .order("occurred_at", { ascending: true });
      calls = calls.concat((data ?? []) as unknown as ShipmentCallRow[]);
    }
  }

  // Un solo mapa de nombres para las TRES fuentes de actores.
  const actorIds = [
    ...new Set(
      [
        ...events.map((e) => e.actor),
        ...calls.map((c) => c.agent),
        ...leadCalls.map((c) => c.vendedora),
        ...taskRows.map((task) => task.assigned_to),
        originSources.sale?.vendedora,
      ].filter((v): v is string => typeof v === "string" && v.length > 0),
    ),
  ];
  const names = await resolveEmails(actorIds);
  const guideById = new Map(guides.map((g) => [g.id, g]));

  // El GPS de cada guía Aliclik, de su hecho o de la guía: las guías ya están
  // leídas arriba, así que no cuesta ninguna consulta más (lib/guide-gps.ts).
  const gpsByEvent = guideGpsByEvent(events, guides);
  // El transporte de cada guía (Aliclik: AUTOECOM, ALIDRIVER), por su código y
  // por el ALC… provisional: los estados del courier lo nombran (owner, 16-11-2026).
  const transportByGuide = new Map<string, string | null>();
  for (const g of guides) {
    for (const code of [g.guide_code, g.external_order_number]) if (code) transportByGuide.set(code, g.aliclik_transport_name ?? null);
  }
  const fromEvents = orderEventsToTimeline(events, names).map((t) => {
    const gps = gpsByEvent.get(t.id.replace(/^event:/, ""));
    const courierName = t.courier ? courierEventName(t.courier, t.guideCode ? transportByGuide.get(t.guideCode) : null) : null;
    return { ...t, ...(gps ? { gps } : {}), ...(courierName ? { courierName } : {}) };
  });
  const guideGps = Object.fromEntries(guideGpsByShipment(events, guides));

  const fromLeads = leadCallsToTimeline(leadCalls, names);

  const fromCalls: TimelineEntry[] = calls.map((c) => {
    const guide = guideById.get(c.shipment_id);
    return {
      id: `call:${c.id ?? `${c.shipment_id}-${c.occurred_at}`}`,
      occurredAt: c.occurred_at ?? "",
      kind: c.kind,
      source: "repro_provincia",
      courier: guide?.courier ?? null,
      guideCode: guide?.guide_code ?? null,
      courierName: courierEventName(guide?.courier, guide?.aliclik_transport_name),
      previousStatus: null,
      newStatus: c.new_status,
      note: c.note,
      reason: null,
      actorName: c.agent ? (names.get(c.agent) ?? null) : null,
      origin: "gestion",
      statusLabel: null,
      confirmation: null,
    };
  });

  const timeline = mergeGfStatusReasons([...fromEvents, ...fromCalls, ...fromLeads]
    .filter((t) => t.occurredAt)
    .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0)));
  const tasks: OrderTaskSummary[] = taskRows.map((task) => ({
    id: task.id,
    kind: task.kind,
    status: task.status,
    dueAt: task.due_at,
    dueOn: task.due_on,
    assignedTo: task.assigned_to,
    assignedName: task.assigned_to ? names.get(task.assigned_to) ?? null : null,
    payload: task.payload ?? {},
  }));

  const orderRow = orderRes.data as {
    line_items?: OrderLineItem[];
    raw?: unknown;
    cancelled_at?: string | null;
    platform?: unknown;
    tags?: unknown[] | null;
    kapso_conversation_id?: string | null;
  } | null;
  const rawItems = orderRow?.line_items ?? [];
  // La foto no viene en el line item de Shopify: se adjunta desde el espejo
  // (migración 0164). Sin espejo, la miniatura degrada a la inicial y el pedido
  // carga igual.
  const images = await productImagesFor(sb, row.store_id, rawItems.map((i) => i.product_id));
  const lineItems: OrderLineItem[] = rawItems.map((item) => ({
    ...item,
    image_url: item.product_id ? images.get(item.product_id) ?? null : null,
  }));
  const [swayp, aliclikHealth, aliclikOutlook, grupoGfCourier, gfDeliveries, companion, gfCostTariffGap, puntoPayments, shalomUnrecognized, gfCourier] = await Promise.all([
    swaypRouteCheck(sb, row, lineItems),
    loadAliclikHealthState(sb, row.store_id),
    // Un aviso, no un dato del pedido: si falla, la ficha sale sin él.
    loadAliclikOutlook(sb, row, guides).catch((cause) => {
      console.error("[order-detail] loadAliclikOutlook", orderId, cause);
      return null;
    }),
    loadGroupGfCourierRouteCheck(sb, row),
    // Un fallo aquí no tumba la ficha, pero queda en el registro del servidor:
    // tragarlo en silencio dejaba la ficha sin repartidor y sin pista del porqué.
    loadGfDeliveries(orderId, guides).catch((cause) => {
      console.error("[order-detail] loadGfDeliveries", orderId, cause);
      return [] as GfDelivery[];
    }),
    loadOrderCompanionInfo(sb, row),
    // Un aviso más preciso, no un dato del pedido: si falla, la Mesa dice el
    // de siempre y el servidor el preciso.
    loadGfCostTariffGapFor(sb, row).catch((cause) => {
      console.error("[order-detail] loadGfCostTariffGap", orderId, cause);
      return null;
    }),
    // Los pagos de la clienta, para el saldo del Punto. Si no se leen, el
    // Punto no adivina el monto (null) y la ficha lo avisa.
    Promise.resolve(sb.from("order_payments").select("kind,amount,validation_status").eq("order_id", orderId)).then(
      ({ data, error }) => {
        if (error) {
          console.error("[order-detail] order_payments", orderId, error.message);
          return null;
        }
        return (data ?? []) as { kind: string; amount: number | null; validation_status: string }[];
      },
      () => null,
    ),
    loadShalomUnrecognized(sb, guides.filter((guide) => guide.courier === "shalom").map((guide) => guide.id)),
    // Si falla, la mesa sigue con Grupo GF como antes y el servidor lo registra.
    loadGfCourierRouteCheck(row.store_id, row.district ?? null, opts.gfCoverage).catch((cause) => {
      console.error("[order-detail] loadGfCourierRouteCheck", orderId, cause);
      return null;
    }),
  ]);
  // La guía GF viva no coincide con el pedido de hoy (owner, 03-12-2026, #KP210502): un aviso, no un dato del pedido.
  const gfGuideMismatch = await loadGfGuideMismatch(sb, { orderId, orderTotal: row.order_total, guides, lines: rawItems, payments: puntoPayments }).catch((cause) => {
    console.error("[order-detail] loadGfGuideMismatch", orderId, cause);
    return null;
  });
  const puntoSource = orderPuntoSource(orderRow?.raw, row.order_total);
  // Último cambio de estado que reportó cada courier (Actividad, `courier_status`), para «salida activa».
  const lastCourierChange = new Map<string, string>();
  for (const e of events) if (e.kind === "courier_status" && e.guide_code && (lastCourierChange.get(e.guide_code) ?? "") < e.occurred_at) lastCourierChange.set(e.guide_code, e.occurred_at);
  return {
    row,
    guides,
    gfGuideMismatch,
    guideGps,
    timeline,
    lineItems,
    totals: orderTotals(orderRow?.raw, row.order_total),
    aliclikHealth,
    aliclikOutlook,
    tasks,
    gfDeliveries,
    gfCostTariffGap,
    shopifyCancelledAt: orderRow?.cancelled_at ?? null,
    legacySaleCancelledAt: legacySaleCancelledAt(events),
    wooSaleDispatchEvents: events.filter((e) => e.kind === "returned_to_office" && e.source === "dispatch" && e.actor)
      .map(({kind,shipment_id,source,actor}) => ({kind,shipment_id,source,actor})),
    legacySaleEligible: !migrationRes.error && isHistoricalShopifyOrder({
      orderPlatform: orderPlatform(orderRow?.platform), orderCreatedAt: row.order_created_at,
      storePlatform: migrationRes.data?.platform ?? null, switchedAt: migrationRes.data?.platform_switched_at ?? null,
    }),
    platform: orderPlatform(orderRow?.platform),
    customerName: customerNameFromRaw(orderRow?.raw,row.customer_name),
    companion,
    address: shopifyShippingAddress(orderRow?.raw),
    departamentoElegido: shopifyDepartamentoElegido(orderRow?.raw),
    shopifyNote: shopifyOrderNote(orderRow?.raw),
    origin: orderOrigin({
      platform: orderPlatform(orderRow?.platform),
      tags: orderRow?.tags ?? null,
      kapsoConversationId: orderRow?.kapso_conversation_id ?? null,
      paymentGateway: row.payment_gateway ?? null,
      raw: orderOriginRawFacts(orderRow?.raw),
      sale: originSources.sale
        ? {
            sellerName: originSources.sale.vendedora ? (names.get(originSources.sale.vendedora) ?? null) : null,
            source: originSources.sale.source,
            leadSource: originSources.leadSource,
          }
        : null,
      draftName: originSources.draftName,
      autoOrderTrial: originSources.autoOrderTrial,
    }),
    punto: {
      ...puntoSource,
      collect: puntoCollect(
        puntoSource.total,
        {
          financialStatus: row.financial_status,
          totalRefunded: row.total_refunded,
          paymentGateway: row.payment_gateway,
        },
        puntoPayments,
      ),
    },
    filledOutputIds: [...filledShipmentIds(events)],
    receivedReturnIds: [...new Set(events.filter((e) => e.kind === "return_received" && e.shipment_id).map((e) => e.shipment_id as string))],
    // MISMA pregunta que hace `createManualRouteOutput` antes de dejar crear la
    // salida, y por eso el mismo ayudante: el estado del pedido no distingue
    // «lo canceló el courier» de «lo cancelamos nosotros», la etiqueta sí.
    routeGate: routeDeskGate({
      macroStage: row.macro_stage,
      generalStatus: row.general_status,
      closedByFailedDelivery: guides.some((guide) =>
        etiquetaDiceTerminoSinEntregar(guide.reported_status),
      ),
      companionOf: companion.travelsIn
        ? { hostOrderName: companion.travelsIn.hostOrderName, guideCode: companion.travelsIn.guideCode }
        : null,
    }),
    routePlan: buildOrderRoutePlan({
      operation: operationOf(row, guides),
      paymentState: row.payment_state,
      swayp,
      // MOM §11.14: pedido nuevo con stock completo en Swayp → Swayp primero.
      swaypFirst: swaypPrimero({ row, outputs: guides.length, swayp, now: new Date() }),
      grupoGfCourier,
      gfCourier,
      outputs: guides.map((guide) => ({
        id: guide.id,
        courier: guide.courier,
        deliveryStatus: guide.delivery_status,
        custodyState: guide.custody_state,
        attempts: guide.aliclik_attempts ?? guide.reroute_attempts,
        // Para que la mesa pueda NOMBRAR la salida que bloquea, en vez de
        // limitarse a decir que hay una.
        guideCode: guide.guide_code,
        shortCode: guide.shalom_codigo ?? null,
        shalomUnrecognized: shalomUnrecognized.has(guide.id),
        pickupState: guide.pickup_state,
        swaypState: guide.swayp_state ?? null,
        reportedStatus: guide.reported_status ?? null,
        // Para distinguir la salida «por definir» —que la guía RELLENA— de una
        // que de verdad estorba. Sin esto la mesa advertía de una salida
        // adicional que no se va a crear.
        createdVia: guide.created_via ?? null,
        custodyTransferredAt: guide.custody_transferred_at ?? null,
        outputCode: guide.output_code ?? null,
        outputNumber: guide.output_number ?? null,
        quotedCost: guide.quoted_delivery_cost ?? null,
        // «Salida activa» de otro courier (owner, 23-11-2026, `salidaActiva`): su último reporte sale de la Actividad.
        returnedAt: guide.returned_at ?? null,
        nextFollowupAt: guide.next_followup_at ?? null,
        dispatchedAt: guide.dispatched_at ?? null,
        lastCourierChangeAt: lastCourierChange.get(guide.guide_code ?? "") ?? null,
      })),
    }),
  };
}

// ---------------------------------------------------------------------------
// Listado paginado, con los filtros aplicados en la BASE.
// ---------------------------------------------------------------------------

/** Filas por página. 100 llena la pantalla y pesa ~100 KB, frente a los 9,5 MB
 *  que costaba bajar la tabla entera. */
/**
 * «Comprobante por validar» de las tiendas del Master (MOM §16.1), leído en
 * vivo de `order_payments` con la sesión de quien mira (la RLS decide). UNA
 * consulta por carga: con el índice se decoran las 100 filas de la página, se
 * cuenta la píldora y se resuelve el filtro. `null` = la lectura falló.
 */
export async function getPendingVoucherIndex(
  storeIds: string[],
): Promise<Map<string, PendingVoucherSummary> | null> {
  if (!storeIds.length) return new Map();
  return loadPendingVouchers(await createServerSupabase(), storeIds);
}

/**
 * Los filtros con los pedidos de «Comprobante por validar» ya resueltos, para
 * que `applyServerFilters` —que es síncrona y la comparten la página, los
 * conteos y el Excel— no tenga que consultar nada. Sin el filtro puesto,
 * devuelve los mismos filtros.
 */
export function withPendingVoucherFilter(
  filters: MasterFilters,
  index: ReadonlyMap<string, PendingVoucherSummary> | null,
): MasterFilters {
  if (!filters.pendingVoucher) return filters;
  return { ...filters, pendingVoucherOrderIds: index ? [...index.keys()] : null };
}

/**
 * «Pagado sin aviso» de las tiendas del Master (MOM §12): pagados, en la
 * agencia con el plazo por vencer o vencido y sin aviso de llegada enviado.
 * Dos consultas por carga, con la sesión de quien mira (la RLS decide).
 * `null` = la lectura falló.
 */
export async function getPaidUnnotifiedIds(storeIds: string[]): Promise<Set<string> | null> {
  if (!storeIds.length) return new Set();
  return loadPaidUnnotified(await createServerSupabase(), storeIds);
}

/** Como `withPendingVoucherFilter`: los pedidos del filtro ya resueltos. */
export function withPaidUnnotifiedFilter(filters: MasterFilters, ids: ReadonlySet<string> | null): MasterFilters {
  if (!filters.paidUnnotified) return filters;
  return { ...filters, paidUnnotifiedOrderIds: ids ? [...ids] : null };
}

/**
 * «Programado sin ubicación» (MOM §6.2, owner 30-10-2026) como filtro de la
 * base: con fecha de envío (cualquiera: hoy, vencida o futura), cobertura
 * «Por revisar» o sin calcular, y sin región, distrito o dirección. Es la
 * misma regla que `scheduledWithoutLocation`; el Master guarda el vacío como
 * null (medido el 30-10-2026: ninguna fila con cadena vacía en esas columnas).
 * Se exporta para probar la URL.
 */
export function applyScheduledNoLocation<T>(query: T): T {
  return (query as any)
    .not("dispatch_scheduled_on", "is", null)
    .or("coverage.is.null,coverage.eq.por_revisar")
    .or("region.is.null,district.is.null,address.is.null") as T;
}

/**
 * Los pedidos «Programado sin ubicación» de las tiendas del Master. UNA
 * consulta de ids (son pocos: 1 el 30-10-2026) con la sesión de quien mira, a
 * la par del resto de la carga: cuenta la píldora y marca las filas de la
 * página sin traer la dirección a la tabla (la lista no la lee, por peso).
 * `null` = no se pudo leer: la píldora no enseña un cero.
 */
export async function getScheduledNoLocationIds(storeIds: string[]): Promise<Set<string> | null> {
  if (!storeIds.length) return new Set();
  try {
    const sb = await createServerSupabase();
    const { data, error } = await applyScheduledNoLocation(
      sb.from("order_master").select("order_id").in("store_id", storeIds),
    ).limit(1000);
    if (error) return null;
    return new Set(((data ?? []) as { order_id: string }[]).map((r) => r.order_id));
  } catch {
    return null;
  }
}

export const MASTER_PAGE_SIZE = 100;

export interface MasterPage {
  rows: OrderMasterRow[];
  /** Cuántos hay en total con esos filtros, para paginar y para el contador. */
  total: number;
  page: number;
  pageSize: number;
}

export interface ConfirmationDueCounts {
  all: number;
  vencido: number;
  hoy: number;
  proximo: number;
}

export const EMPTY_CONFIRMATION_DUE_COUNTS: ConfirmationDueCounts = {
  all: 0,
  vencido: 0,
  hoy: 0,
  proximo: 0,
};

/** Columna por la que ordena cada opción del selector, y si va descendente. */
const SORT_COLUMN: Record<MasterSortKey, { column: string; ascending: boolean }> = {
  created: { column: "order_created_at", ascending: false },
  movement: { column: "last_movement_at", ascending: false },
  status_age: { column: "status_since", ascending: true },
  attempts: { column: "attempt_count", ascending: false },
  couriers: { column: "courier_count", ascending: false },
  total: { column: "order_total", ascending: false },
};

/**
 * El término de búsqueda, normalizado. Lo miran quien arma el `or(...ilike...)`,
 * quien decide que buscar ignora la pestaña y la pantalla que enseña los
 * resultados: por eso la definición vive en `masterSearchTerm`, una sola vez.
 */
const searchTerm = masterSearchTerm;

/**
 * Traduce los filtros a la consulta. Cada uno se apoya en un índice que ya
 * existe (`order_master_store_district_idx`, `..._store_courier_idx`, los
 * parciales de multi_courier y multi_attempt…), así que filtrar en la base sale
 * más barato que traérselo todo y filtrarlo en el navegador — que es lo que se
 * hacía antes.
 *
 * `now` se pasa desde fuera para que "vence pronto" y "sin movimiento" sean
 * reproducibles y no dependan del reloj del servidor a mitad de una petición.
 *
 * Se EXPORTA para poder probar la URL que produce. Un filtro mal serializado no
 * falla ruidosamente: PostgREST devuelve un error de tipo y la pantalla de
 * trabajo diaria se queda en blanco, o —peor— el filtro es válido y no casa con
 * nada, que se lee como «no hay pedidos». Comprobar la cadena es la única forma
 * de ver eso antes de producción.
 */
export function applyServerFilters<T>(query: T, f: MasterFilters, now: Date): T {
  // El tipo del query builder de PostgREST es encadenado; se trabaja sobre una
  // referencia suelta para no pelearse con los genéricos en cada línea.
  let q = query as any;

  if (f.stores.size) q = q.in("store_id", [...f.stores]);
  if (f.generalStatuses.size) q = q.in("general_status", [...f.generalStatuses]);
  if (f.operationalStatuses.size) q = q.in("operational_status", [...f.operationalStatuses]);
  if (f.shippingModes.size) q = q.in("shipping_mode", [...f.shippingModes]);
  // Estado del pedido (incluye prepago web), independiente del cobro del courier.
  const paymentStates = paymentStatesForFilter(f.paymentStates);
  if (paymentStates.length) {
    const states = paymentStates.filter((state): state is string => state !== null);
    q = paymentStates.includes(null)
      ? q.or(`payment_state.is.null,payment_state.in.(${states.join(",")})`)
      : q.in("payment_state", states);
  }
  if (f.regions.size) q = q.in("region", [...f.regions]);
  if (f.provinces.size) q = q.in("province", [...f.provinces]);
  if (f.districts.size) q = q.in("district", [...f.districts]);
  if (f.coverages.size) q = q.in("coverage", [...f.coverages]);
  if (f.swaypAvailability.size) q = q.in("swayp_availability", [...f.swaypAvailability]);
  if (f.salesChannels.size) q = q.in("sales_channel", [...f.salesChannels]);
  if (f.dispatchedWith.size) q = q.overlaps("dispatched_with", [...f.dispatchedWith]);
  // «Producto» (0300): basta con uno. El arreglo va escrito con comillas porque
  // un título puede llevar comas (`pgTextArrayLiteral`). Si la 0300 no está, la
  // página quita este filtro antes de llegar aquí (`withAvailableProductFilter`).
  if (f.products?.size) q = q.overlaps("product_titles", pgTextArrayLiteral([...f.products]));
  // «Programar envío» (0267): el día se compara contra hoy en Lima.
  if (f.dispatchDate) {
    const today = limaTodayKey(now);
    if (f.dispatchDate === "sin") q = q.is("dispatch_scheduled_on", null);
    else if (f.dispatchDate === "programado") q = q.gt("dispatch_scheduled_on", today);
    else if (f.dispatchDate === "hoy") q = q.eq("dispatch_scheduled_on", today);
    else q = q.lt("dispatch_scheduled_on", today);
  }
  if (f.pickupStates.size) q = q.in("pickup_state", [...f.pickupStates]);

  // Días con gestión. La columna es un entero y el filtro viaja por la URL como
  // texto, así que se convierte ACÁ y se descarta lo que no sea un entero: un
  // `?gd=abc` a mano metería un NaN en el `in(...)` y PostgREST devolvería un
  // error en vez de un listado. La regla del códec es que lo que no se entiende
  // se ignora, y esta es la otra mitad de esa regla.
  if (f.managementDays.size) {
    const steps = [...f.managementDays]
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n >= 0);
    if (steps.length) q = q.in("confirmation_day_count", steps);
  }

  // La verificación del cobro del courier. `sin` es la columna en NULL —un
  // courier que no sube constancia por guía— y en PostgREST hay que pedirlo
  // aparte: `in.(…)` nunca casa con null, así que sin este OR la opción
  // devolvería cero filas en vez de las que dice.
  if (f.paymentChecks.size) {
    const values = [...f.paymentChecks];
    const conNull = values.includes(PAYMENT_CHECK_NONE);
    const estados = values.filter((v) => v !== PAYMENT_CHECK_NONE);
    if (conNull && estados.length) {
      q = q.or(`payment_check_state.is.null,payment_check_state.in.(${estados.join(",")})`);
    } else if (conNull) {
      q = q.is("payment_check_state", null);
    } else {
      q = q.in("payment_check_state", estados);
    }
  }

  // El courier mira el actual Y el último: buscar "los que tocó Fenix" no debe
  // perder los que ya pasaron a otra guía. Es la misma regla que tenía el filtro
  // en cliente, escrita como un OR de PostgREST.
  if (f.couriers.size) {
    const list = [...f.couriers].map((c) => `"${c.replace(/"/g, '""')}"`).join(",");
    q = q.or(`current_courier.in.(${list}),last_courier.in.(${list})`);
  }

  const range = (column: string, from: string, to: string) => {
    if (from) q = q.gte(column, `${from}T00:00:00.000Z`);
    // Extremo superior inclusive: el usuario que escribe "hasta el 24" espera
    // que entren los del 24, no que se corten a medianoche del 23.
    if (to) q = q.lte(column, `${to}T23:59:59.999Z`);
  };
  range("order_created_at", f.createdFrom, f.createdTo);
  range("dispatched_at", f.dispatchedFrom, f.dispatchedTo);
  range("last_movement_at", f.movementFrom, f.movementTo);
  range("delivered_at", f.deliveredFrom, f.deliveredTo);

  if (f.withComments) q = q.gt("comment_count", 0);
  if (f.multiCourier) q = q.gt("courier_count", 1);
  if (f.attempts !== null) {
    q = f.attempts >= ATTEMPTS_OR_MORE ? q.gte("attempt_count", ATTEMPTS_OR_MORE) : q.eq("attempt_count", f.attempts);
  }

  // «Comprobante por validar» (MOM §16.1). No es una columna del Master: los
  // pedidos los resolvió antes el servidor leyendo `order_payments` en vivo
  // (`withPendingVoucherFilter`). Sin resolver, o con la lectura caída, no trae
  // ninguno: un filtro sin efecto listaría TODOS bajo un título que dice otra cosa.
  if (f.pendingVoucher) q = q.in("order_id", pendingVoucherFilterIds(f.pendingVoucherOrderIds));

  // «Pagado sin aviso» (MOM §12): resuelto antes, como el de arriba.
  if (f.paidUnnotified) q = q.in("order_id", paidUnnotifiedFilterIds(f.paidUnnotifiedOrderIds));

  // «Programado sin ubicación» (MOM §6.2): columnas del Master, en la base.
  if (f.scheduledNoLocation) q = applyScheduledNoLocation(q);

  if (f.expiringSoon) {
    // Incluye lo ya vencido: es justamente lo que hay que trabajar hoy para que
    // el paquete no se devuelva.
    const limit = new Date(now.getTime() + AGENCY_DEADLINE_ALERT_MS).toISOString();
    q = q.not("agency_expires_at", "is", null).lte("agency_expires_at", limit);
  }

  if (f.staleDays > 0) {
    // "Sin movimientos recientes". Un pedido que NUNCA se movió también cuenta:
    // es justamente el que nadie está mirando, así que se incluyen los nulos.
    const cutoff = new Date(now.getTime() - f.staleDays * 86_400_000).toISOString();
    q = q.or(`last_movement_at.is.null,last_movement_at.lte.${cutoff}`);
  }

  if (f.confirmationDue) {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Lima",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    const nowIso = now.toISOString();

    // Espejo en PostgREST de `confirmationQueueBucket` (lib/order-confirmation).
    // Manda la fecha pactada; si no hay, el recordatorio; y si tampoco, el
    // ciclo automático. Cualquier cambio de prioridad allá tiene que bajar
    // aquí, o los chips contarían una cosa y la tabla mostraría otra.
    //
    // El recordatorio manda SIEMPRE que exista, sea de hoy o de hace días:
    // futuro → Próximos, llegado → Hoy. No vence nunca. Vencidos es solo la
    // fecha pactada incumplida. Y sin ninguna de las tres fechas —nunca se le
    // ha llamado— es Hoy: la primera llamada es trabajo de hoy.
    //
    // La cola es de Por confirmar y se acota ACÁ, no solo en la página: `cq`
    // sobrevive al cambio de pestaña, y «sin fechas → Hoy» en «Todos» traería
    // cada pedido entregado de la base. Es la misma guarda que ya hace
    // `getConfirmationDueCounts` y la que hace `matchesFilters`.
    const noPacted = "confirmation_next_contact_on.is.null";
    const noReminder = "confirmation_reminder_due_at.is.null";
    const noCycle = "confirmation_cycle_due_on.is.null";
    q = q.eq("macro_stage", "por_confirmar");
    if (f.confirmationDue === "vencido") {
      q = q.lt("confirmation_next_contact_on", today);
    }
    if (f.confirmationDue === "hoy") {
      q = q.or(
        `confirmation_next_contact_on.eq.${today},`
        + `and(${noPacted},confirmation_reminder_due_at.lte.${nowIso}),`
        + `and(${noPacted},${noReminder},confirmation_cycle_due_on.lte.${today}),`
        + `and(${noPacted},${noReminder},${noCycle})`,
      );
    }
    if (f.confirmationDue === "proximo") {
      q = q.or(
        `confirmation_next_contact_on.gt.${today},`
        + `and(${noPacted},confirmation_reminder_due_at.gt.${nowIso}),`
        + `and(${noPacted},${noReminder},confirmation_cycle_due_on.gt.${today})`,
      );
    }
  }

  const term = searchTerm(f);
  if (term) {
    const like = `*${term.replace(/[*,()]/g, "")}*`;
    q = q.or(
      `order_name.ilike.${like},guide_code.ilike.${like},customer_phone.ilike.${like},customer_name.ilike.${like}`,
    );
  }

  return q as T;
}

/**
 * El ciclo de recontacto configurado en cada tienda.
 *
 * Consulta aparte y no un campo más de `getAccessibleStores`: esa función la usa
 * TODO el panel, y una columna que la migración 0133 todavía no haya creado
 * dejaría al usuario sin tiendas en cada página. Aquí un fallo solo devuelve el
 * ciclo por defecto, que es exactamente lo que la operación estaba usando.
 */
export async function getConfirmationCycleDays(
  storeIds: string[],
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (!storeIds.length) return out;
  const sb = await createServerSupabase();
  const { data, error } = await sb
    .from("stores")
    .select("id,confirmation_cycle_days")
    .in("id", storeIds);
  if (error) {
    for (const id of storeIds) out[id] = DEFAULT_CONFIRMATION_CYCLE_DAYS;
    return out;
  }
  for (const row of (data ?? []) as { id: string; confirmation_cycle_days: number | null }[]) {
    out[row.id] = confirmationCycleDays(row.confirmation_cycle_days);
  }
  for (const id of storeIds) out[id] ??= DEFAULT_CONFIRMATION_CYCLE_DAYS;
  return out;
}

/** Lo que hace falta de cada fila para contar los chips de «Por confirmar». */
export interface ConfirmationQueueRow {
  confirmation_next_contact_on: string | null;
  confirmation_reminder_due_at: string | null;
  confirmation_cycle_due_on: string | null;
  confirmation_day_count: number | null;
}

/** Los dos juegos de chips de «Por confirmar»: Fecha pactada y Gestión. */
export interface ConfirmationQueueCounts {
  due: ConfirmationDueCounts;
  /** Pedidos por paso de la escalera de gestión, 0…7. */
  managementDays: Record<number, number>;
}

const CONFIRMATION_QUEUE_COLUMNS =
  "id,confirmation_next_contact_on,confirmation_reminder_due_at,confirmation_cycle_due_on,confirmation_day_count";

function emptyManagementDayCounts(): Record<number, number> {
  const out: Record<number, number> = {};
  for (const step of MANAGEMENT_DAY_STEPS) out[step] = 0;
  return out;
}

export function emptyConfirmationQueueCounts(): ConfirmationQueueCounts {
  return { due: { ...EMPTY_CONFIRMATION_DUE_COUNTS }, managementDays: emptyManagementDayCounts() };
}

/**
 * Los pasos de gestión pedidos, leídos IGUAL que `applyServerFilters`: enteros
 * no negativos; lo que no se entiende se ignora, y si no queda nada, no filtra.
 */
function managementDayStepsOf(f: MasterFilters): Set<number> | null {
  if (!f.managementDays.size) return null;
  const steps = [...f.managementDays]
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n >= 0);
  return steps.length ? new Set(steps) : null;
}

/**
 * Cuenta los dos juegos de chips de «Por confirmar» sobre las filas de la
 * consulta vigente.
 *
 * CADA JUEGO SE CUENTA SIN SU PROPIO FILTRO, y con el del otro puesto:
 *   * Fecha pactada (todos, vencidos, hoy, próximos) respeta la Gestión elegida
 *     pero no la fecha pactada elegida — si no, elegir «Hoy» dejaría los otros
 *     chips en cero justo cuando uno quiere compararlos.
 *   * Gestión (0/7 … 7/7) respeta la fecha pactada elegida pero no su propio
 *     paso — elegir «2/7 días» no puede poner los otros siete en cero.
 *
 * El cubo de cada fila lo decide `confirmationQueueBucket`, la regla de la que
 * `applyServerFilters` es el espejo en PostgREST (y `cola-fecha-pactada-espejo`
 * la prueba que los mantiene iguales). Contar con la regla y no con su copia
 * hace imposible que el chip diga una cosa y la tabla, al pulsarlo, otra.
 *
 * Pura, para poder probarla sin base.
 */
export function tallyConfirmationQueue(
  rows: readonly ConfirmationQueueRow[],
  filters: MasterFilters,
  now: Date,
): ConfirmationQueueCounts {
  const out = emptyConfirmationQueueCounts();
  const nowIso = now.toISOString();
  const steps = managementDayStepsOf(filters);
  for (const row of rows) {
    const bucket = confirmationQueueBucket(
      {
        nextContactOn: row.confirmation_next_contact_on,
        cycleDueOn: row.confirmation_cycle_due_on,
        reminderDueAt: row.confirmation_reminder_due_at,
      },
      nowIso,
    );
    // Un nulo no es el paso 0: en la base `confirmation_day_count = 0` no casa
    // con null, y el conteo tiene que decir lo mismo que la tabla filtrada.
    const day = row.confirmation_day_count == null ? null : Number(row.confirmation_day_count);

    if (!steps || (day !== null && steps.has(day))) {
      out.due.all += 1;
      if (bucket) out.due[bucket] += 1;
    }
    if (!filters.confirmationDue || bucket === filters.confirmationDue) {
      if (day !== null && Object.prototype.hasOwnProperty.call(out.managementDays, day)) {
        out.managementDays[day]! += 1;
      }
    }
  }
  return out;
}

/**
 * Los chips de «Fecha pactada» y de «Gestión», con UNA lectura.
 *
 * Eran doce consultas por carga de la pestaña —cuatro conteos de fecha pactada
 * y ocho de gestión—, cada una con su viaje a la base y su evaluación de la
 * RLS. Todas contaban sobre el mismo conjunto: «Por confirmar», con la tienda,
 * la subetapa y los filtros vigentes. Ahora se lee ese conjunto una vez, con las
 * cuatro columnas que deciden los chips, y se cuenta en `tallyConfirmationQueue`.
 * Son unos cientos de filas (156 el 29-09-2026) y cinco columnas cortas.
 *
 * Se cuenta sobre toda la consulta vigente, no sobre las 100 filas visibles.
 */
export async function getConfirmationQueueCounts(
  storeIds: string[],
  params: {
    substage?: MacroSubstage | null;
    filters: MasterFilters;
    now?: Date;
  },
): Promise<ConfirmationQueueCounts> {
  if (!storeIds.length) return emptyConfirmationQueueCounts();

  const sb = await createServerSupabase();
  const now = params.now ?? new Date();
  // Los dos filtros de los chips se aplican al contar, cada uno sobre el otro
  // juego: a la base se le pide el conjunto sin ninguno de los dos.
  const base: MasterFilters = { ...params.filters, confirmationDue: "", managementDays: new Set() };

  const rows: ConfirmationQueueRow[] = [];
  for (let from = 0; from < MAX_LIST; from += PAGE) {
    let query = masterCohortQuery(sb, storeIds, base, CONFIRMATION_QUEUE_COLUMNS)
      .in("store_id", storeIds)
      .eq("macro_stage", "por_confirmar");
    if (params.substage) query = query.eq("macro_substage", params.substage);
    const { data, error } = await (applyServerFilters(query, base, now) as any)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    // Como antes: si la base no contesta, los chips salen en cero y la tabla,
    // que es otra consulta, sigue funcionando.
    if (error) return emptyConfirmationQueueCounts();
    const page = (data ?? []) as ConfirmationQueueRow[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return tallyConfirmationQueue(rows, params.filters, now);
}

/**
 * Una página del Master, filtrada y ordenada en la base.
 *
 * Reemplaza al listado completo: antes se bajaban las ~10.000 filas al navegador
 * (13 MB, y otra vez enteras en cada cambio de pestaña) para filtrarlas en
 * memoria. Ahora viaja lo que se ve.
 */
export async function getOrderMasterPage(
  storeIds: string[],
  params: {
    view?: MasterView;
    filters: MasterFilters;
    sortKey: MasterSortKey;
    page: number;
    substage?: MacroSubstage | null;
    pageSize?: number;
    now?: Date;
  },
): Promise<MasterPage> {
  const pageSize = params.pageSize ?? MASTER_PAGE_SIZE;
  const empty: MasterPage = { rows: [], total: 0, page: 1, pageSize };
  if (!storeIds.length) return empty;

  const sb = await createServerSupabase();
  const view = params.view ?? "todos";
  const now = params.now ?? new Date();
  const sort = SORT_COLUMN.created;

  // Buscar es buscar en TODO el Master. Quien teclea "#KP125285" quiere ESE
  // pedido, y por definición no sabe dónde está — si lo supiera no lo buscaría.
  // Cualquier recorte previo sólo sirve para esconderlo y dejar un "Sin
  // coincidencias" que se lee como "ese pedido no existe".
  //
  // Se ignoran la pestaña, la subetapa y TODOS los demás filtros, y no por
  // gusto: mientras hay búsqueda la pantalla oculta las pestañas y la barra de
  // filtros entera. Un filtro que sigue actuando pero no se ve ni se puede
  // quitar es una trampa — da igual que lo pusiera el usuario hace un rato.
  // Lo único que se mantiene es `store_id`, que no es un filtro sino el límite
  // de lo que esta persona puede ver.
  const term = searchTerm(params.filters);
  const searching = term.length > 0;
  const effectiveFilters = searching
    ? { ...emptyFilters(), search: params.filters.search }
    : params.filters;
  const from = Math.max(0, (params.page - 1) * pageSize);

  // BUSCAR VA POR SU PROPIA FUNCIÓN (0204). Con la RLS de por medio, `ilike` no
  // puede usar los índices trigram y cada búsqueda recorría la tabla entera
  // —160–245 ms, dos veces: conteo y página—. `order_master_search` hace la
  // misma búsqueda con los índices y acota a las tiendas de quien llama, así
  // que no ve más que la RLS. Página y conteo salen en una sola llamada.
  //
  // Si la función no existe todavía (el código salió antes que la migración),
  // se cae al camino de siempre: más lento, pero con los mismos resultados.
  if (searching) {
    const res = await (sb.rpc("order_master_search", { p_store_ids: storeIds, p_term: term }, { count: "exact" }) as any)
      .select(MASTER_COLUMNS)
      .order(sort.column, { ascending: sort.ascending, nullsFirst: false })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (!res.error) {
      return {
        rows: ((res.data ?? []) as unknown as OrderMasterRow[]).map(withRuntimeCoverage),
        total: res.count ?? 0,
        page: params.page,
        pageSize,
      };
    }
    console.error("[master] order_master_search", res.error.code, res.error.message);
  }

  const build = (select: string, opts?: { count: "exact"; head: true }) => {
    let q = masterCohortQuery(sb, storeIds, effectiveFilters, select, opts);
    q = q.in("store_id", storeIds) as typeof q;
    if (!searching && view !== "todos") q = q.eq("macro_stage", view) as typeof q;
    if (!searching && params.substage) q = q.eq("macro_substage", params.substage) as typeof q;
    return applyServerFilters(q, effectiveFilters, now);
  };

  // El conteo va en paralelo con la página: es una consulta `head`, no trae
  // filas, y hace falta para poder paginar.
  const [countRes, rowsRes] = await Promise.all([
    build("id", { count: "exact", head: true }),
    (() => {
      const q = build(MASTER_COLUMNS) as any;
      return q
        .order(sort.column, { ascending: sort.ascending, nullsFirst: false })
        // Desempate estable: sin un orden total, dos páginas pueden repetir o
        // saltarse una fila.
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1);
    })(),
  ]);

  if (rowsRes.error || countRes.error) {
    // Una cohorte que no se pudo leer se dice: nunca la lista vacía ni el Master entero.
    if (effectiveFilters.limaDelivery) throw new Error("No se pudo leer el listado de Entrega Lima. Reintenta la consulta.");
    if (effectiveFilters.agencyUnpaid || effectiveFilters.historicalPaid) throw new Error("No se pudieron verificar los pendientes de pago de Agencia. Reintenta la consulta.");
    return empty;
  }
  return {
    rows: ((rowsRes.data ?? []) as unknown as OrderMasterRow[]).map(withRuntimeCoverage),
    total: countRes.count ?? 0,
    page: params.page,
    pageSize,
  };
}

/** Opciones de los desplegables, calculadas en la base (0059). Unos kilobytes
 *  en vez de las 10.000 filas que hacían falta para deducirlas en el navegador. */
/**
 * Lo que NO depende de lo que el usuario esté filtrando se calcula una vez y se
 * reutiliza durante un rato.
 *
 * Las opciones de los desplegables y el resumen de agencia son iguales escribas
 * lo que escribas en el buscador, pero se recalculaban en CADA tecla porque
 * viven en el mismo render de servidor que el listado. Eran ~25 ms de base y un
 * viaje de red por pulsación, para devolver exactamente lo mismo.
 *
 * Se usa el cliente admin y no el de sesión porque `unstable_cache` no puede
 * leer cookies. El alcance sigue siendo correcto: la clave del caché son las
 * tiendas, que el llamador ya autorizó antes de llegar aquí.
 */
const FACETS_TTL_SECONDS = 120;

async function loadFacets(storeIds: string[]) {
  const empty = { operational: [], courier: [], region: [], province: [], district: [], coverage: [], pickup: [], dispatchedWith: [] };
  if (!storeIds.length) return empty;
  const admin = createAdminSupabase();
  const { data, error } = await admin.rpc("master_facets", { p_store_ids: storeIds });
  if (error || !data) return empty;
  const d = data as Record<string, string[] | null>;
  const list = (k: string) => [...(d[k] ?? [])].sort((a, b) => a.localeCompare(b, "es"));
  return {
    operational: list("operational"),
    courier: list("courier"),
    region: list("region"),
    province: list("province"),
    district: list("district"),
    coverage: list("coverage"),
    pickup: list("pickup"),
    // Primero los motorizados de Grupo GF, luego los couriers (0266).
    dispatchedWith: [...(d.dispatched_with ?? [])].sort(compareDispatchCodes),
  };
}

async function loadAgencySummary(storeIds: string[]): Promise<AgencySummary> {
  const empty: AgencySummary = {
    pendienteDeEnvio: 0,
    enTransito: 0,
    disponibles: 0,
    proximosAVencer: 0,
    retornoIniciado: 0,
  };
  if (!storeIds.length) return empty;
  const admin = createAdminSupabase();
  const now = new Date();
  const count = async (build: (q: any) => any): Promise<number> => {
    const base = admin
      .from("order_master")
      .select("id", { count: "exact", head: true })
      .in("store_id", storeIds);
    const { count: n, error } = await build(base);
    return error ? 0 : (n ?? 0);
  };
  // "En agencia" es tener sub-estado de recojo o ir por modo agencia, la misma
  // regla que usa `agencySummary` en cliente.
  //
  // OJO AL VOCABULARIO. Esto contaba `pickup_state = 'disponible'` y
  // `= 'devuelto'`, y NINGUNO DE LOS DOS EXISTE en el catálogo de sub-estados
  // (`lib/order-status.ts`). Devolvían 0 siempre, sin fallar — que es lo peor:
  // el panel enseñaba "93 en agencia · 0 disponibles para recojo" con 49
  // paquetes esperando en destino, y un cero se lee como "no hay nada que
  // hacer", justo en la pantalla que existe para evitar devoluciones.
  //
  // La lista viene de `AGENCY_AVAILABLE_STATES` a propósito: había TRES copias
  // de este resumen —cliente, esta, y una `getAgencySummary` que ya no llamaba
  // nadie—, y arreglar la que no se ejecutaba no cambió nada en pantalla.
  const inAgency = (q: any) => q.or("pickup_state.not.is.null,shipping_mode.eq.agency");
  const soon = new Date(now.getTime() + AGENCY_DEADLINE_ALERT_MS).toISOString();
  const [disponibles, proximosAVencer, retornoIniciado, pendienteDeEnvio, enTransito] =
    await Promise.all([
    count((q) => q.in("pickup_state", [...AGENCY_AVAILABLE_STATES])),
    count((q) => inAgency(q).not("agency_expires_at", "is", null).lte("agency_expires_at", soon)),
    count((q) => q.eq("pickup_state", "retorno_iniciado")),
    count((q) => q.eq("pickup_state", "pendiente_de_envio")),
    count((q) => q.eq("pickup_state", "en_transito")),
  ]);
  return { pendienteDeEnvio, enTransito, disponibles, proximosAVencer, retornoIniciado };
}

export const getMasterFacetsCached = (storeIds: string[]) =>
  unstable_cache(
    async () => loadFacets(storeIds),
    ["master-facets", [...storeIds].sort().join(",")],
    { revalidate: FACETS_TTL_SECONDS },
  )();

/**
 * Las opciones del filtro «Producto» (0300): por tienda y producto, cuántos
 * pedidos lo llevan. La píldora suma las de las tiendas elegidas.
 *
 * `null` = la función no respondió, que es lo que pasa mientras la 0300 no
 * está aplicada: la píldora no se ofrece y la página ignora un `?pr=` que
 * llegue por la URL (`withAvailableProductFilter`). El Master no se cae.
 */
async function loadProductOptions(storeIds: string[]): Promise<ProductOptionRow[] | null> {
  if (!storeIds.length) return [];
  const admin = createAdminSupabase();
  const { data, error } = await admin.rpc("order_master_product_options", { p_store_ids: storeIds });
  if (error || !Array.isArray(data)) return null;
  return (data as Partial<ProductOptionRow>[])
    .filter((r): r is ProductOptionRow => typeof r?.store_id === "string" && typeof r?.title === "string" && r.title.length > 0)
    .map((r) => ({ store_id: r.store_id, title: r.title, orders: Number(r.orders) || 0 }));
}

export const getMasterProductOptionsCached = (storeIds: string[]) =>
  unstable_cache(
    async () => loadProductOptions(storeIds),
    ["master-product-options", [...storeIds].sort().join(",")],
    { revalidate: FACETS_TTL_SECONDS },
  )();

/**
 * Sin la 0300 la columna `product_titles` no existe y pedir `&&` sobre ella
 * sería un error de PostgREST: la lista, las pestañas y el Excel en blanco. Si
 * las opciones no se pudieron leer, el filtro se quita y la pantalla lo avisa.
 */
export function withAvailableProductFilter(
  filters: MasterFilters,
  options: readonly ProductOptionRow[] | null,
): MasterFilters {
  if (!filters.products?.size || options) return filters;
  return { ...filters, products: new Set() };
}

export const getAgencySummaryCached = (storeIds: string[]) =>
  unstable_cache(
    async () => loadAgencySummary(storeIds),
    ["master-agency", [...storeIds].sort().join(",")],
    { revalidate: FACETS_TTL_SECONDS },
  )();

/**
 * Las filas de una SELECCIÓN concreta, para exportarla.
 *
 * No pasa por los filtros a propósito: quien marca casillas ya eligió: aplicar
 * encima el filtro de la pantalla podría dejar fuera un pedido que marcó antes
 * de cambiarlo, y eso es peor que no filtrar. `storeIds` sí se mantiene, porque
 * no es un filtro sino el límite de lo que esta persona puede ver, y la RLS
 * vuelve a imponerlo por debajo.
 *
 * El orden es el mismo del listado (creación, más recientes primero) para que
 * la hoja no salga barajada respecto a lo que se estaba mirando.
 */
export async function getOrderMasterRowsByIds(
  storeIds: string[],
  orderIds: string[],
): Promise<OrderMasterRow[]> {
  if (!storeIds.length || !orderIds.length) return [];
  const sb = await createServerSupabase();
  const out: OrderMasterRow[] = [];
  // Por lotes: una lista de miles de ids en un solo `in(...)` desborda la URL
  // que arma PostgREST.
  const CHUNK = 500;
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const slice = orderIds.slice(i, i + CHUNK);
    const { data, error } = await sb
      .from("order_master")
      .select(MASTER_COLUMNS)
      .in("store_id", storeIds)
      .in("order_id", slice)
      .order("order_created_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: true });
    if (error) break;
    out.push(...((data ?? []) as unknown as OrderMasterRow[]).map(withRuntimeCoverage));
  }
  return out;
}

export async function getMasterFacets(storeIds: string[]): Promise<{
  operational: string[];
  courier: string[];
  region: string[];
  province: string[];
  district: string[];
  coverage: string[];
  pickup: string[];
  dispatchedWith: string[];
}> {
  const empty = { operational: [], courier: [], region: [], province: [], district: [], coverage: [], pickup: [], dispatchedWith: [] };
  if (!storeIds.length) return empty;
  const sb = await createServerSupabase();
  const { data, error } = await sb.rpc("master_facets", { p_store_ids: storeIds });
  if (error || !data) return empty;
  const d = data as Record<string, string[] | null>;
  const list = (k: string) => [...(d[k] ?? [])].sort((a, b) => a.localeCompare(b, "es"));
  return {
    operational: list("operational"),
    courier: list("courier"),
    region: list("region"),
    province: list("province"),
    district: list("district"),
    coverage: list("coverage"),
    pickup: list("pickup"),
    dispatchedWith: [...(d.dispatched_with ?? [])].sort(compareDispatchCodes),
  };
}


// ---------------------------------------------------------------------------
// Ficha previa a la llamada (MOM §8)
// ---------------------------------------------------------------------------

export interface OrderConfirmationBrief {
  /** null means verification failed, not that the customer is clear. */
  duplicateHold?: import("@/lib/aliclik-duplicate").DuplicateHold | null;
  /** Los otros pedidos del MISMO teléfono, del más nuevo al más viejo. */
  priors: PriorOrderSnapshot[];
  counts: OutcomeCounts;
  risk: ConfirmationRisk;
  /**
   * Cuántos pedidos de este teléfono terminaron rechazados EN LA PUERTA,
   * contando este. A partir de `DOOR_REJECTION_BAN_THRESHOLD` cierra Aliclik.
   *
   * `null` = no se pudo leer el historial de guías. No es cero: quien decide
   * tiene que poder distinguir «no rechazó nunca» de «no lo sabemos».
   */
  doorRejections: number | null;
  /** Los que siguen abiertos y podrían ser este pedido otra vez. */
  duplicates: PriorOrderSnapshot[];
  /** Couriers con tarifa COD vigente para ese destino. Vacío = va por agencia. */
  codCouriers: string[];
  coverage: string | null;
  /**
   * Cuándo se creó el pedido que se está mirando, para saber cuáles del
   * historial son POSTERIORES: no todos los que se listan son anteriores.
   */
  orderCreatedAt: string | null;
  /** Qué lleva este pedido, para poder verlo repetido en el historial. */
  products: string | null;
  /** Sin teléfono no hay historial que buscar: «sin pedidos» no sería cierto. */
  hasPhone?: boolean;
}

/**
 * Lo que hay que mirar antes de marcar: historial del cliente, duplicados y
 * cobertura. Hasta ahora eso vivía en tres columnas del Excel y en la cabeza de
 * quien llamaba; el pedido en Kapta no decía nada de las tres.
 *
 * Se lee con el cliente de sesión, así que la RLS decide qué pedidos anteriores
 * son visibles: el historial de un teléfono nunca cruza a una tienda que quien
 * mira no puede ver.
 *
 * La guía automática del día programado (MOM §6.2) no tiene sesión: pasa el
 * service role con las tiendas de la organización del pedido, y el historial se
 * acota a ellas a mano — el service role lo ve todo.
 */
export async function getOrderConfirmationBrief(
  orderId: string,
  scope?: { client: SupabaseClient; storeIds: readonly string[] },
): Promise<OrderConfirmationBrief | null> {
  const sb = scope?.client ?? (await createServerSupabase());
  const { data: rowData } = await sb
    .from("order_master")
    .select("order_id,store_id,customer_phone,region,province,district,coverage,order_created_at")
    .eq("order_id", orderId)
    .maybeSingle();
  if (!rowData) return null;
  const row = rowData as unknown as {
    order_id: string;
    store_id: string;
    customer_phone: string | null;
    region: string | null;
    province: string | null;
    district: string | null;
    coverage: string | null;
    order_created_at: string | null;
  };

  // Sin teléfono no hay historial que buscar: el teléfono ES la identidad del
  // cliente en esta operación (no hay cuenta ni documento en Shopify COD).
  const phone = (row.customer_phone ?? "").trim();
  let priors: PriorOrderSnapshot[] = [];
  if (phone) {
    let query = sb
      .from("order_master")
      .select(
        "order_id,order_name,order_created_at,general_status,operational_status,macro_stage,order_total," +
          "guide_code,current_courier,last_courier,delivered_courier,attempt_count,dispatched_at",
      )
      .eq("customer_phone", phone)
      .neq("order_id", orderId);
    if (scope) query = query.in("store_id", [...scope.storeIds]);
    const { data } = await query.order("order_created_at", { ascending: false }).limit(50);
    priors = ((data ?? []) as unknown as PriorOrderSnapshot[]) ?? [];
  }

  // Qué lleva cada pedido. Vive en `orders.line_items`, no en el master, así que
  // es una lectura aparte — bajo el cliente de sesión, igual que el historial,
  // para que la RLS siga decidiendo qué se ve. Si falla, la ficha se muestra sin
  // productos: es contexto, no un dato del que dependa ninguna regla.
  const products = new Map<string, string>();
  const wanted = [row.order_id, ...priors.map((p) => p.order_id)];
  try {
    const { data: lines } = await sb.from("orders").select("id,line_items").in("id", wanted);
    for (const entry of (lines ?? []) as unknown as { id: string; line_items: unknown }[]) {
      const summary = summarizeProducts(parseLabelLineItems(entry.line_items));
      if (summary) products.set(entry.id, summary);
    }
  } catch {
    // Sin productos la ficha sigue sirviendo.
  }
  for (const prior of priors) prior.products = products.get(prior.order_id) ?? null;

  const counts = summarizeOutcomes(priors);

  // Los rechazos en la puerta NO salen del master: `order_master` no guarda
  // `reported_status`, y esa ausencia es exactamente lo que dejaba pasar la
  // segunda guía (el porqué, en lib/door-rejection.ts). Se leen de `shipments`,
  // bajo el cliente de sesión, cuya RLS es la misma del master
  // (`store_id IN auth_store_ids()`), así que no amplía lo que nadie ve.
  //
  // `null` NO es cero: es «no se pudo verificar». Un fallo de lectura que
  // devolviera 0 abriría la compuerta en silencio, que es como se pierden las
  // guías. Quien decide lo trata como impedimento, no como vía libre.
  let doorRejections: number | null = null;
  {
    const { data: guides, error } = await sb
      .from("shipments")
      .select("order_id,reported_status")
      .in("order_id", wanted);
    if (!error) {
      doorRejections = countDoorRejections((guides ?? []) as DoorRejectionShipment[]);
    }
  }

  // Las tarifas se leen con el service role: `cost_tariffs` es configuración de
  // la organización, no un dato del pedido, y la cobertura ya se calcula con
  // ellas en el servidor. Sin tarifas aplicadas, la lista sale vacía y la ficha
  // simplemente no afirma nada sobre cobertura.
  let codCouriers: string[] = [];
  try {
    const admin = createAdminSupabase();
    const { data: store } = await admin
      .from("stores")
      .select("org_id")
      .eq("id", row.store_id)
      .maybeSingle();
    const orgId = (store as { org_id?: string } | null)?.org_id ?? null;
    if (orgId) {
      const { data: tariffs } = await admin
        .from("cost_tariffs")
        .select("id,org_id,store_id,courier,region,province,district,concept,amount,effective_from,effective_to")
        .eq("org_id", orgId);
      codCouriers = codCouriersFor(
        (tariffs ?? []) as unknown as CostTariff[],
        {
          storeId: row.store_id,
          orgId,
          region: row.region,
          province: row.province,
          district: row.district,
        },
        limaTodayKey(),
      );
    }
  } catch {
    // La matriz de costos es opcional (Fase 4). Su ausencia no puede tumbar la
    // ficha entera: el historial y los duplicados siguen sirviendo sin ella.
    codCouriers = [];
  }

  return {
    priors,
    counts,
    risk: confirmationRisk(counts, priors),
    doorRejections,
    duplicates: duplicateCandidates(priors),
    codCouriers,
    coverage: row.coverage,
    orderCreatedAt: row.order_created_at,
    products: products.get(row.order_id) ?? null,
    hasPhone: Boolean(phone),
  };
}
