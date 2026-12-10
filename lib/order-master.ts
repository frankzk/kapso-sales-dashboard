// Recálculo del read-model del Master (`order_master`, 0045).
//
// El Master no guarda una verdad propia: la DERIVA de las fuentes que ya
// existen — `orders` (Shopify), `shipments` + `shipment_calls` (Repro Provincia
// y los reportes de couriers) y `order_events` (lo manual y lo que no cuelga de
// una guía) — y la materializa en una fila por pedido para que el listado sea
// UNA consulta a UNA tabla. Ver la cabecera de 0045 para el porqué.
//
// Se invoca desde:
//   * la ingesta de pedidos de Shopify (lib/ingest.ts),
//   * cada acción de Repro Provincia que toca `shipments`,
//   * la ingesta de reportes de couriers,
//   * las acciones manuales del propio Master,
//   * y un barrido de reconciliación en el cron, como red de seguridad.
//
// SERVER-ONLY: recibe siempre el cliente service-role, como lib/aliclik-ingest.ts.

import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "@/lib/access";
import { normalizeDistrict } from "@/lib/shipments";
import { shopifyShippingAddress } from "@/lib/shopify-address";
import { keyState, paymentState, type PaymentSnapshot } from "@/lib/pickup-key";
import { agencyShippingPaid } from "@/lib/agency-shipping";
import {
  computeLogisticsCost,
  costDay,
  isOwnCourier,
  type CostConcept,
  type CostTariff,
  type LogisticsCostInput,
} from "@/lib/costs";
import {
  EMPTY_GF_TARIFF_BOOK,
  loadGfTariffBook,
  resolveGfCostTariff,
  type GfTariffBook,
  type GfTariffGap,
} from "@/lib/gf-tariff";
import {
  CONFIRMATION_CONTACT_KINDS,
  CONFIRMATION_FOLLOWUP_KINDS,
  DEFAULT_CONFIRMATION_CYCLE_DAYS,
  confirmationCycleDays,
  confirmationCycleDueOn,
  confirmationDayCount,
} from "@/lib/order-confirmation";
import { classifyOrderCoverage, storedOrderCoverage, type OrderCoverage } from "@/lib/order-coverage";
import { RECOVERY_DEFAULT_MAX_DAYS } from "@/lib/return-recovery";
import { LIMA_RECOVERY_DAYS, recoveryWindowDaysForOperation, TANDERS_RECOVERY_DAYS } from "@/lib/reproprovincia";
import { derivedGuideDates } from "@/lib/guide-dates";
import { FENIX_DIRECT_CREATED_VIA } from "@/lib/shipment-output";
import { ttlCache } from "@/lib/ttl-cache";
import { isWebPrepaid } from "@/lib/order-paid";
import { paymentGatewayOf, type PaymentGateway } from "@/lib/payment-gateway";
import { wooWebAdvance } from "@/lib/woo-web-advance";
import {
  classifyOperation,
  MOM_RESOLUTION_VERSION,
  resolveMacroStage,
  type MacroGuideSnapshot,
} from "@/lib/order-macro-stage";
import {
  isGeneralStatus,
  courierVisitAttempts,
  isOperationalStatus,
  ownRiderAttempts,
  resolveOrderState,
  urpiAttempts,
  type GuideSnapshot,
  type OrderEventSnapshot,
  type StatusOverride,
} from "@/lib/order-status";
import { salesChannel } from "@/lib/sales-channel";
import {
  firstAliclikUbigeo,
  guideProvinceFits,
  learnedDistrictFits,
  learnedIsLima,
  limaProvinceTrusted,
  ubigeoProvinceFor,
} from "@/lib/district-learning";
import { isLimaOrCallaoProvince } from "@/lib/peru-departamentos";
import { territorioForOrder, territorioRegion, wooTerritorio, type WooTerritorio } from "@/lib/woo-territorio";
import { dispatchedWith, type RiderStop } from "@/lib/dispatched-with";
import { orderProductTitles } from "@/lib/order-product-titles";
import { costCourier } from "@/lib/delivery-courier";
import { currentDispatchDate } from "@/lib/dispatch-date";
import { readAllPages } from "@/lib/postgrest-pages";
import {
  activeCompanionLinks,
  borrowedHostEvents,
  companionPartnerIds,
  lentShipment,
} from "@/lib/order-companion";

// `line_items` es de la 0001: da el filtro «Producto» (0300, `product_titles`).
const ORDER_COLUMNS =
  "id,store_id,shopify_order_id,name,created_at,cancelled_at,financial_status,payment_gateway,shipping_mode,customer_phone,total_amount,total_refunded,raw,tags,kapso_conversation_id,line_items";

// Las columnas de gestión (assigned_at … agency_expires_at) las añade 0047. El
// código se despliega antes que la migración, así que se intenta el conjunto
// completo y se cae al básico — el mismo "column step-down" que usan
// lib/access.ts y lib/shipments-access.ts.
const SHIPMENT_BASE_COLUMNS =
  "id,order_id,store_id,courier,guide_code,delivery_status,status_category," +
  "aliclik_attempts,reroute_attempts,delivered_source,district,province,region," +
  "delivery_address,delivery_reference,latitude,longitude," +
  "customer_name,customer_phone,created_at,updated_at,reported_status,swayp_state";
const SHIPMENT_GESTION_COLUMNS =
  ",assigned_at,dispatched_at,out_for_delivery_at,rescheduled_at,closed_at," +
  "returned_at,pickup_state,agency_branch,agency_arrived_at,agency_expires_at," +
  // Verificación de la constancia de cobro del courier (0084). Hoy solo la
  // escribe Tanders, pero la columna no es de nadie: cuando otro courier
  // suba constancia por guía, el Master ya sabe enseñarla y filtrarla.
  "payment_check_state";
// Lo que Aliclik cotizó para esta guía concreta (0054). Va en su propio escalón
// porque el costo real solo lo tienen las guías creadas por API: si la columna
// aún no existe, el cálculo sigue funcionando con las tarifas de siempre.
const SHIPMENT_COST_COLUMNS = ",quoted_delivery_cost,quoted_return_cost,created_via";
const SHIPMENT_MOM_COLUMNS =
  ",output_number,output_code,qr_token,preparation_state,custody_state," +
  "ready_at,ready_by,custody_transferred_at,custody_transferred_by";
const SHIPMENT_COLUMN_SETS = [
  SHIPMENT_BASE_COLUMNS + SHIPMENT_GESTION_COLUMNS + SHIPMENT_COST_COLUMNS + SHIPMENT_MOM_COLUMNS,
  SHIPMENT_BASE_COLUMNS + SHIPMENT_GESTION_COLUMNS + SHIPMENT_COST_COLUMNS,
  SHIPMENT_BASE_COLUMNS + SHIPMENT_GESTION_COLUMNS + SHIPMENT_MOM_COLUMNS,
  SHIPMENT_BASE_COLUMNS + SHIPMENT_GESTION_COLUMNS,
  SHIPMENT_BASE_COLUMNS,
];

/** Numérico utilizable, o null. Supabase devuelve los `numeric` como string. */
function num(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** PostgREST corta la respuesta en 1000 filas; se pagina siempre. */
const PAGE = 1000;
/** Tamaño de lote para los `.in(...)`: URLs demasiado largas fallan. */
const ID_BATCH = 200;
/** Límite del backfill de versión por tienda y cron para no competir con la operación. */
const VERSION_RECONCILE_PAGE = 250;

/**
 * UNA SUBIDA DE VERSIÓN ACOTADA (08-11-2026, `mom-v1.40`).
 *
 * Subir `MOM_RESOLUTION_VERSION` es como el cron se entera de que una regla
 * cambió: recalcula, 250 filas por tienda y pasada, todo lo que no lleve la
 * versión nueva. Eso es el histórico ENTERO (~37.500 filas el 08-11-2026: un día
 * de barrido) aunque la regla solo cambie una parte. La `mom-v1.40` solo cambia
 * los pedidos de WooCommerce (la provincia del ubigeo del formulario, MOM §38.6),
 * así que una fila de Shopify en `mom-v1.39` sigue siendo la vigente: la puerta
 * de versión recalcula las `wc-…` (~4.000) y deja las demás.
 *
 * SE APAGA SOLA. Solo vale mientras `MOM_RESOLUTION_VERSION` sea `version`: la
 * próxima subida (`mom-v1.41`) vuelve a la regla de siempre —todo lo que no
 * lleve la versión vigente está viejo, `mom-v1.39` incluida— sin que nadie
 * tenga que acordarse de quitar esto.
 */
export const NARROW_VERSION_BUMP = Object.freeze({
  version: "mom-v1.40",
  previous: "mom-v1.39",
  /** El prefijo de `order_master.shopify_order_id` de los pedidos de WooCommerce (`wc-<sitio>-<id>`, MOM §38.2). */
  idPrefix: "wc-",
});

/**
 * El filtro `or` de PostgREST para la puerta de versión cuando la subida es
 * acotada, o null si no lo es (entonces vale `macro_version <> vigente`). Pura.
 */
export function narrowVersionFilter(
  current: string,
  bump: { version: string; previous: string; idPrefix: string } = NARROW_VERSION_BUMP,
): string | null {
  if (current !== bump.version || !bump.previous || bump.previous === current) return null;
  return (
    `macro_version.not.in.("${current}","${bump.previous}"),` +
    `and(macro_version.eq."${bump.previous}",shopify_order_id.like.${bump.idPrefix}%)`
  );
}
/**
 * Cuánto reloj le toca a la tienda que viene ahora.
 *
 * POR QUÉ EXISTE ESTA FUNCIÓN, que son cuatro líneas. Hasta hoy el barrido del
 * Master era la ÚLTIMA sentencia de `runStoreSync`, y las tiendas se recorrían en
 * serie bajo un solo `maxDuration`:
 *
 *     for (const id of storeIds) await runStoreSync(id, admin);
 *
 * Sin reparto, la segunda tienda hereda lo que la primera no gastó, y lo primero
 * que muere cuando se acaba el reloj es la última línea de la segunda. Medido en
 * producción el 17-08-2026: Aurela sin un solo pedido desfasado y Kenku con 207,
 * con **50 horas de desfase medio**. La regla del barrido era correcta —el atraso
 * bajó de 955 a ~200 en cuanto se desplegó— pero a una de las dos tiendas no le
 * llegaba nunca.
 *
 * Es el mismo desperfecto que documenta `aliclik-close/route.ts`: un trabajo
 * colgado del final de otro más largo no tiene garantía de ejecutarse jamás. Se
 * arregla igual —reloj propio y repartido— y se deja escrito como función aparte
 * para poder AFIRMAR sobre ella: lo que hay que demostrar es que la última tienda
 * de la cola recibe tiempo, y eso no se ve mirando el bucle.
 */
export function budgetShareMs(remainingMs: number, storesLeft: number): number {
  if (storesLeft <= 0) return 0;
  return Math.max(0, remainingMs) / storesLeft;
}

interface OrderRecord {
  id: string;
  store_id: string;
  shopify_order_id: string;
  name: string | null;
  created_at: string | null;
  cancelled_at: string | null;
  financial_status: string | null;
  payment_gateway?: PaymentGateway | null;
  shipping_mode: string | null;
  customer_phone: string | null;
  total_amount: number | null;
  total_refunded: number | null;
  raw: unknown;
  tags?: string[] | null;
  kapso_conversation_id?: string | null;
  line_items?: unknown;
}

interface ShipmentRecord {
  id: string;
  order_id: string | null;
  store_id: string;
  courier: string;
  guide_code: string | null;
  delivery_status: string;
  status_category: string;
  aliclik_attempts: number | null;
  reroute_attempts: number | null;
  delivered_source: string | null;
  district: string | null;
  province: string | null;
  region: string | null;
  delivery_address: string | null;
  delivery_reference: string | null;
  latitude: number | null;
  longitude: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** `status · dispatch · call` de Aliclik: decide si el pedido merece otro intento. */
  reported_status?: string | null;
  /** Estado crudo de Swayp (0080): su Devolución también lo decide. */
  swayp_state?: number | null;
  assigned_at?: string | null;
  dispatched_at?: string | null;
  out_for_delivery_at?: string | null;
  rescheduled_at?: string | null;
  closed_at?: string | null;
  returned_at?: string | null;
  pickup_state?: string | null;
  agency_branch?: string | null;
  agency_arrived_at?: string | null;
  agency_expires_at?: string | null;
  payment_check_state?: string | null;
  quoted_delivery_cost?: number | null;
  quoted_return_cost?: number | null;
  created_via?: string | null;
  output_number?: number | null;
  output_code?: string | null;
  qr_token?: string | null;
  preparation_state?: string | null;
  custody_state?: string | null;
  ready_at?: string | null;
  ready_by?: string | null;
  custody_transferred_at?: string | null;
  custody_transferred_by?: string | null;
}

interface CallRecord {
  shipment_id: string;
  kind: string;
  new_status: string | null;
  occurred_at: string;
}

interface EventRecord {
  order_id: string;
  source?: string | null;
  shipment_id: string | null;
  kind: string;
  occurred_at: string;
  actor: string | null;
  courier: string | null;
  /** La guía y el estado anterior del `courier_status`: las visitas de GF Courier (`courierVisitAttempts`). */
  guide_code?: string | null;
  previous_status?: string | null;
  new_status: string | null;
  new_operational: string | null;
  reason?: string | null;
  /** Texto del hecho; el resolver lo lee solo para distinguir la custodia recibida por el motorizado. */
  note?: string | null;
  payload?: Record<string, unknown> | null;
}

interface HistoricalGeoRow {
  order_id: string;
  store_id: string;
  customer_phone: string;
  region: string;
  province: string;
  district: string;
  geo_source: string | null;
  order_created_at: string | null;
}

/** Agrupa por una clave, saltando las filas sin clave. */
function groupBy<T>(rows: T[], key: (row: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!k) continue;
    const bucket = out.get(k);
    if (bucket) bucket.push(row);
    else out.set(k, [row]);
  }
  return out;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

// Las fechas derivadas del historial (`derivedGuideDates`) viven en
// `lib/guide-dates.ts`: Envíos ancla la ventana de recuperación con el MISMO
// cálculo, y tenerlo acá lo dejaba fuera de su alcance.

function toGuideSnapshot(s: ShipmentRecord, calls: CallRecord[]): GuideSnapshot {
  const derived = derivedGuideDates(calls, { directGuide: s.created_via === FENIX_DIRECT_CREATED_VIA });
  return {
    id: s.id,
    courier: s.courier,
    guide_code: s.guide_code,
    delivery_status: s.delivery_status,
    // Aliclik reporta los intentos reales; si no los trae, las reprogramaciones
    // que gestionó el equipo son la mejor aproximación disponible.
    attempts: s.aliclik_attempts ?? s.reroute_attempts ?? 0,
    assigned_at: s.assigned_at ?? s.created_at,
    dispatched_at: s.dispatched_at ?? derived.dispatched_at,
    out_for_delivery_at: s.out_for_delivery_at ?? null,
    rescheduled_at: s.rescheduled_at ?? derived.rescheduled_at,
    closed_at: s.closed_at ?? derived.closed_at,
    returned_at: s.returned_at ?? null,
    reported_status: s.reported_status ?? null,
    swayp_state: s.swayp_state ?? null,
    pickup_state: s.pickup_state ?? null,
    agency_branch: s.agency_branch ?? null,
    agency_arrived_at: s.agency_arrived_at ?? null,
    agency_expires_at: s.agency_expires_at ?? null,
    payment_check_state: s.payment_check_state ?? null,
    // `custody_transferred_at` es una de las guardas de la corrección de
    // registro: si la caja llegó a salir, no se toca el estado.
    custody_transferred_at: s.custody_transferred_at ?? null,
    custody_state: s.custody_state ?? null,
    created_at: s.created_at,
    // Una gestión registrada por el equipo también es un movimiento del pedido.
    updated_at:
      derived.lastCallAt && (!s.updated_at || derived.lastCallAt > s.updated_at)
        ? derived.lastCallAt
        : s.updated_at,
  };
}

function toMacroGuideSnapshot(s: ShipmentRecord, calls: CallRecord[]): MacroGuideSnapshot {
  const guide = toGuideSnapshot(s, calls);
  return {
    id: guide.id,
    courier: guide.courier,
    delivery_status: guide.delivery_status,
    attempts: guide.attempts,
    assigned_at: guide.assigned_at,
    dispatched_at: guide.dispatched_at,
    out_for_delivery_at: guide.out_for_delivery_at,
    rescheduled_at: guide.rescheduled_at,
    returned_at: guide.returned_at,
    pickup_state: guide.pickup_state,
    preparation_state: s.preparation_state ?? null,
    custody_state: s.custody_state ?? null,
    reported_status: guide.reported_status ?? null,
    swayp_state: guide.swayp_state ?? null,
    closed_at: guide.closed_at,
    updated_at: guide.updated_at,
    created_at: guide.created_at,
  };
}

/** El último override manual: congela el estado frente al recálculo automático. */
function latestOverride(events: EventRecord[]): StatusOverride | null {
  let best: EventRecord | null = null;
  for (const e of events) {
    if (e.kind !== "status_override") continue;
    if (!best || e.occurred_at > best.occurred_at) best = e;
  }
  if (!best || !isGeneralStatus(best.new_status)) return null;
  return {
    general_status: best.new_status,
    operational_status: isOperationalStatus(best.new_operational) ? best.new_operational : null,
    occurred_at: best.occurred_at,
  };
}

async function fetchOrders(admin: SupabaseClient, ids: string[]): Promise<OrderRecord[]> {
  const out: OrderRecord[] = [];
  for (const batch of chunk(ids, ID_BATCH)) {
    const { data, error } = await admin.from("orders").select(ORDER_COLUMNS).in("id", batch);
    if (error) throw new Error(`order_master: no se pudieron leer los pedidos — ${error.message}`);
    out.push(...((data ?? []) as unknown as OrderRecord[]));
  }
  return out;
}

/**
 * Antecedentes de ubicación por tienda + teléfono.
 *
 * No se toma “el último y listo”: para poblar sin intervención tiene que haber
 * dos antecedentes completos que coincidan, o una corrección manual previa.
 * Si hay ubicaciones distintas, no se adivina y el pedido queda Por revisar.
 */
async function fetchHistoricalGeo(
  admin: SupabaseClient,
  orders: readonly OrderRecord[],
): Promise<Map<string, HistoricalGeoRow[]>> {
  const phones = [...new Set(orders.map((o) => o.customer_phone).filter((v): v is string => Boolean(v)))];
  const stores = [...new Set(orders.map((o) => o.store_id))];
  const out = new Map<string, HistoricalGeoRow[]>();
  if (!phones.length || !stores.length) return out;

  for (const phoneBatch of chunk(phones, 50)) {
    const { data, error } = await admin
      .from("order_master")
      .select("order_id,store_id,customer_phone,region,province,district,geo_source,order_created_at")
      .in("customer_phone", phoneBatch);
    if (error) return out;
    for (const row of (data ?? []) as unknown as HistoricalGeoRow[]) {
      if (!stores.includes(row.store_id)) continue;
      if (!row.region || !row.province || !row.district) continue;
      const key = `${row.store_id}|${row.customer_phone}`;
      const bucket = out.get(key);
      if (bucket) bucket.push(row);
      else out.set(key, [row]);
    }
  }
  return out;
}

function historicalGeoSuggestion(
  order: OrderRecord,
  history: Map<string, HistoricalGeoRow[]>,
): HistoricalGeoRow | null {
  if (!order.customer_phone) return null;
  const rows = (history.get(`${order.store_id}|${order.customer_phone}`) ?? []).filter(
    (row) =>
      row.order_id !== order.id &&
      (!order.created_at || !row.order_created_at || row.order_created_at < order.created_at),
  );
  if (!rows.length) return null;

  const key = (row: HistoricalGeoRow) =>
    [row.region, row.province, row.district]
      .map((v) => normalizeDistrict(v))
      .join("|");
  const distinct = new Set(rows.map(key));
  if (distinct.size !== 1) return null;
  const manual = rows.find((row) => row.geo_source === "manual");
  return manual ?? (rows.length >= 2 ? rows[0]! : null);
}

async function fetchShipments(admin: SupabaseClient, ids: string[]): Promise<ShipmentRecord[]> {
  const out: ShipmentRecord[] = [];
  let columnIndex = 0;
  for (const batch of chunk(ids, ID_BATCH)) {
    let data: unknown[] | null = null;
    for (; columnIndex < SHIPMENT_COLUMN_SETS.length; columnIndex++) {
      const columns = SHIPMENT_COLUMN_SETS[columnIndex]!;
      const res = await readAllPages<unknown>((from, to) =>
        admin.from("shipments").select(columns).order("id").range(from, to).in("order_id", batch),
      );
      if (!res.error) {
        data = res.rows;
        break;
      }
      // Última alternativa agotada: es un error real, no un desfase de migración.
      if (columnIndex === SHIPMENT_COLUMN_SETS.length - 1) {
        throw new Error(`order_master: no se pudieron leer las guías — ${res.error.message}`);
      }
    }
    out.push(...((data ?? []) as unknown as ShipmentRecord[]));
  }
  return out;
}

async function fetchCalls(admin: SupabaseClient, shipmentIds: string[]): Promise<CallRecord[]> {
  if (!shipmentIds.length) return [];
  const out: CallRecord[] = [];
  for (const batch of chunk(shipmentIds, ID_BATCH)) {
    const { rows, error } = await readAllPages<CallRecord>((from, to) =>
      admin
        .from("shipment_calls")
        .select("shipment_id,kind,new_status,occurred_at")
        .order("id")
        .range(from, to)
        .in("shipment_id", batch),
    );
    if (error) throw new Error(`order_master: no se pudo leer el historial — ${error.message}`);
    out.push(...rows);
  }
  return out;
}

/**
 * Los hechos de los pedidos, TODOS. Un lote de 200 pedidos pasa de largo las
 * 1000 filas que devuelve PostgREST, y lo que se cortaba eran los hechos más
 * nuevos: el 03-11-2026 el barrido borró así 16 «Entregado» puestos a mano esa
 * tarde (lib/postgrest-pages.ts). Por eso se pagina.
 */
async function fetchEvents(admin: SupabaseClient, ids: string[]): Promise<EventRecord[]> {
  const out: EventRecord[] = [];
  for (const batch of chunk(ids, ID_BATCH)) {
    const { rows, error } = await readAllPages<EventRecord>((from, to) =>
      admin
        .from("order_events")
        .select("order_id,shipment_id,kind,occurred_at,actor,courier,guide_code,previous_status,new_status,new_operational,reason,note,payload,source")
        .order("id")
        .range(from, to)
        .in("order_id", batch),
    );
    if (error) throw new Error(`order_master: no se pudieron leer los eventos — ${error.message}`);
    out.push(...rows);
  }
  return out;
}

interface CoverageProbe {
  order_id: string;
  store_id: string;
  region: string | null;
  province: string | null;
  district: string | null;
  latitude: number | null;
  longitude: number | null;
}

/**
 * Cobertura canónica desde la base (0104).
 *
 * `order_coverage_for` decide la cobertura COD por nombre de tarifa Y por
 * cercanía a un punto donde Aliclik ya entregó COD (0100). La versión de
 * TypeScript solo sabe lo primero, así que reimplementarla aquí producía filas
 * donde `coverage` decía `provincia_cod` y `macro_operation` decía `agencia`
 * —y el pedido se quedaba esperando un abono que su modalidad no pide—.
 *
 * Devuelve un mapa vacío si la 0104 todavía no está aplicada; quien llama cae
 * entonces a la clasificación por nombre, que es lo que había hasta ahora.
 */
async function fetchCanonicalCoverage(
  admin: SupabaseClient,
  probes: CoverageProbe[],
  day: string,
): Promise<Map<string, OrderCoverage>> {
  const out = new Map<string, OrderCoverage>();
  if (!probes.length) return out;
  for (const batch of chunk(probes, ID_BATCH)) {
    const { data, error } = await admin.rpc("order_coverage_batch", {
      p_rows: batch,
      p_day: day,
    });
    // Sin la migración no hay nada que reconciliar: se sigue con la reserva.
    if (error) return new Map();
    for (const row of (data ?? []) as { order_id: string; coverage: string | null }[]) {
      if (row.coverage) out.set(row.order_id, row.coverage as OrderCoverage);
    }
  }
  return out;
}

/**
 * Provincia por distrito (tabla de referencia 0046). Shopify Perú no entrega el
 * nivel intermedio del ubigeo, así que sin esto el filtro de provincia (§13)
 * solo funcionaría para los pedidos que pasaron por un Excel de Aliclik.
 */
async function fetchGeo(
  admin: SupabaseClient,
  districtKeys: string[],
): Promise<Map<string, { province: string; department: string | null }>> {
  const out = new Map<string, { province: string; department: string | null }>();
  if (!districtKeys.length) return out;
  for (const batch of chunk(districtKeys, ID_BATCH)) {
    const { data, error } = await admin
      .from("peru_districts")
      .select("district_key,province,department")
      .in("district_key", batch);
    // La tabla puede estar aún sin sembrar: el Master funciona igual, solo que
    // la provincia queda en blanco. No es motivo para abortar el recálculo.
    if (error) return out;
    for (const row of (data ?? []) as { district_key: string; province: string; department: string | null }[]) {
      out.set(row.district_key, { province: row.province, department: row.department });
    }
  }
  return out;
}

interface DraftAddress {
  district: string | null;
  province: string | null;
  region: string | null;
  customer_name: string | null;
  address1: string | null;
  referencia: string | null;
}

/** Dirección del pedido para los pedidos sin guía (Lima, sobre todo). */
async function fetchDraftAddresses(
  admin: SupabaseClient,
  orders: OrderRecord[],
): Promise<Map<string, DraftAddress>> {
  const out = new Map<string, DraftAddress>();
  const gids = orders.map((o) => `gid://shopify/Order/${o.shopify_order_id}`);
  if (!gids.length) return out;
  const byGid = new Map(orders.map((o) => [`gid://shopify/Order/${o.shopify_order_id}`, o.id]));
  for (const batch of chunk(gids, ID_BATCH)) {
    const { data, error } = await admin
      .from("draft_orders")
      .select("order_gid,district,province,region,customer_name,address1,referencia")
      .in("order_gid", batch);
    if (error) return out;
    for (const row of (data ?? []) as (DraftAddress & { order_gid: string })[]) {
      const orderId = byGid.get(row.order_gid);
      if (orderId) {
        out.set(orderId, {
          district: row.district,
          province: row.province,
          region: row.region,
          customer_name: row.customer_name,
          address1: row.address1,
          referencia: row.referencia,
        });
      }
    }
  }
  return out;
}

interface PaymentSignals {
  payments: PaymentSnapshot[];
  hasKey: boolean;
  shared: boolean;
}

/**
 * Señales de cobro y clave por pedido (§"Información visible en el Master").
 * Se leen aparte porque las tablas de la fase 3 pueden no existir todavía: si
 * fallan, el Master funciona igual y los indicadores quedan vacíos.
 */
async function fetchPaymentSignals(
  admin: SupabaseClient,
  ids: string[],
): Promise<Map<string, PaymentSignals>> {
  const out = new Map<string, PaymentSignals>();
  const ensure = (orderId: string): PaymentSignals => {
    const found = out.get(orderId);
    if (found) return found;
    const fresh: PaymentSignals = { payments: [], hasKey: false, shared: false };
    out.set(orderId, fresh);
    return fresh;
  };

  for (const batch of chunk(ids, ID_BATCH)) {
    const { rows, error } = await readAllPages<{ order_id: string; kind: string; validation_status: string; amount: number | null }>(
      (from, to) =>
        admin
          .from("order_payments")
          .select("order_id,kind,validation_status,amount")
          .order("id")
          .range(from, to)
          .in("order_id", batch),
    );
    if (error) return out; // la fase 3 aún no está aplicada
    for (const row of rows) {
      ensure(row.order_id).payments.push({
        kind: row.kind,
        validation_status: row.validation_status,
        order_id: row.order_id,
        amount: row.amount,
      });
    }
  }
  for (const batch of chunk(ids, ID_BATCH)) {
    const { data } = await admin.from("shalom_pickup_keys").select("order_id").in("order_id", batch);
    for (const row of (data ?? []) as { order_id: string }[]) ensure(row.order_id).hasKey = true;
  }
  for (const batch of chunk(ids, ID_BATCH)) {
    const { rows } = await readAllPages<{ order_id: string }>((from, to) =>
      admin.from("pickup_key_shares").select("order_id").order("id").range(from, to).in("order_id", batch),
    );
    for (const row of rows) ensure(row.order_id).shared = true;
  }
  return out;
}

/**
 * Tarifas logísticas de las organizaciones implicadas (§17). Se congelan en la
 * fila del Master durante el recálculo en vez de resolverse en cada render: son
 * datos con vigencia, y recalcularlos al leer haría que un cambio de tarifa
 * moviera cifras históricas.
 *
 * Dos fuentes: `cost_tariffs` (Costos › Costos logísticos) para los couriers
 * externos y el Tarifario de Grupo GF (`logistics_district_tariffs`,
 * lib/gf-tariff.ts) para «propio» (MOM §14, §29.8).
 */
async function fetchTariffs(
  admin: SupabaseClient,
  storeIds: string[],
): Promise<{
  tariffs: CostTariff[];
  /** El Tarifario de Grupo GF de esas organizaciones: proveedor, contratos y tarifas. */
  gfTariffs: GfTariffBook;
  orgByStore: Map<string, string>;
  confirmationActivationByStore: Map<string, string>;
  confirmationCycleByStore: Map<string, number>;
  /** Días de la ventana de Reproprovincia: el MISMO número que la recuperación
   *  por WhatsApp (`return_recovery_max_days`), para que no haya dos ventanas. */
  recoveryWindowByStore: Map<string, number>;
}> {
  const out = {
    tariffs: [] as CostTariff[],
    gfTariffs: EMPTY_GF_TARIFF_BOOK,
    orgByStore: new Map<string, string>(),
    confirmationActivationByStore: new Map<string, string>(),
    confirmationCycleByStore: new Map<string, number>(),
    recoveryWindowByStore: new Map<string, number>(),
  };
  const { orgByStore, confirmationActivationByStore, confirmationCycleByStore, recoveryWindowByStore } = out;
  if (!storeIds.length) return out;

  for (const batch of chunk(storeIds, ID_BATCH)) {
    const { data, error } = await admin
      .from("stores")
      .select("id,org_id,confirmation_activation_date,confirmation_cycle_days,return_recovery_max_days")
      .in("id", batch);
    let storeRows = (data ?? []) as unknown as {
      id: string;
      org_id: string;
      confirmation_activation_date?: string | null;
      confirmation_cycle_days?: number | null;
      return_recovery_max_days?: number | null;
    }[];
    // Despliegue compatible: durante los segundos entre código y migración se
    // usa el corte acordado, sin detener la sincronización del Master.
    if (error) {
      const fallback = await admin.from("stores").select("id,org_id").in("id", batch);
      storeRows = (fallback.data ?? []) as unknown as {
        id: string;
        org_id: string;
        confirmation_activation_date?: string | null;
        confirmation_cycle_days?: number | null;
        return_recovery_max_days?: number | null;
      }[];
    }
    for (const row of storeRows) {
      orgByStore.set(row.id, row.org_id);
      confirmationActivationByStore.set(
        row.id,
        row.confirmation_activation_date ?? "2026-06-01",
      );
      confirmationCycleByStore.set(
        row.id,
        confirmationCycleDays(row.confirmation_cycle_days ?? DEFAULT_CONFIRMATION_CYCLE_DAYS),
      );
      recoveryWindowByStore.set(row.id, row.return_recovery_max_days ?? RECOVERY_DEFAULT_MAX_DAYS);
    }
  }
  const orgIds = [...new Set(orgByStore.values())];
  if (!orgIds.length) return out;

  // EN MEMORIA, CON CADUCIDAD. Eran 745 filas (~370 KB) descargadas en CADA
  // recálculo: 45.000 al día, 33 millones de filas servidas en 24 horas, la
  // partida más grande del egress de Supabase (333 GB sobre 250). Las tarifas
  // cambian cuando alguien las edita; recordarlas unos minutos por instancia
  // se lleva casi todas esas lecturas. Ver `lib/ttl-cache.ts`.
  const cacheKey = [...orgIds].sort().join(",");
  const tariffs = await tariffCache.get(cacheKey, Date.now(), async () => {
    const { data, error } = await admin
      .from("cost_tariffs")
      .select("id,org_id,store_id,courier,region,province,district,concept,amount,effective_from,effective_to")
      .in("org_id", orgIds);
    // La fase 4 puede no estar aplicada todavía: sin tarifas, el costo queda vacío.
    if (error) return [];
    return (data ?? []) as unknown as CostTariff[];
  });
  out.tariffs.push(...tariffs);
  // El Tarifario de Grupo GF, con la misma memoria: tres lecturas por instancia
  // cada cinco minutos, no tres por recálculo ni una por pedido. Una lectura
  // que falló no se recuerda: el siguiente recálculo vuelve a intentarlo, en
  // vez de dejar cinco minutos de pedidos sin tarifa.
  out.gfTariffs = await gfTariffCache.get(cacheKey, Date.now(), () => loadGfTariffBook(admin, orgIds));
  if (out.gfTariffs.unreadable) gfTariffCache.clear();
  return out;
}

/** Cuánto se recuerdan las tarifas dentro de una instancia. */
export const TARIFF_CACHE_MS = 5 * 60_000;
const tariffCache = ttlCache<CostTariff[]>(TARIFF_CACHE_MS);
const gfTariffCache = ttlCache<GfTariffBook>(TARIFF_CACHE_MS);
/** Para pruebas y para quien edite tarifas en la misma instancia (las dos fuentes). */
export function clearTariffCache(): void {
  tariffCache.clear();
  gfTariffCache.clear();
}

/** El costo logístico de una fila del Master y los conceptos que no tienen tarifa. */
export interface MasterLogisticsCost {
  /** S/ del envío, o null si falta alguna tarifa: nunca un cero inventado. */
  cost: number | null;
  missing: CostConcept[];
}

export interface LogisticsCostSnapshot extends MasterLogisticsCost {
  /**
   * El courier con el que se buscó la tarifa (`costCourier`): el vigente, o en
   * una entrega sin courier o «por definir», el de la entrega. Vacío o «por
   * definir» si no se sabe quién la llevó.
   */
  courier: string | null;
  district: string | null;
  /** Día (YYYY-MM-DD) al que se imputa el costo (`costDay`): la tarifa tiene que regir ese día. */
  day: string;
  /**
   * Solo con «propio» y sin tarifa: por qué el Tarifario de Grupo GF no se la
   * dio y, si la de ese distrito empieza después del día, desde cuándo rige
   * (`resolveGfCostTariff`, lib/gf-tariff.ts). Lo cita el aviso de la conciliación.
   */
  tarifario?: GfTariffGap;
}

/**
 * El costo que se guarda en `order_master.logistics_cost`. Puro, probado en
 * test/pedidos-logistics-cost.test.ts.
 *
 * FALTA NO ES CERO (MOM §14, §29.8). Hasta la auditoría del 14-10-2026 se
 * guardaba el total de `computeLogisticsCost` aunque viniera con conceptos en
 * `missing`, así que un pedido sin tarifa —todo Grupo GF y Urpi, que no tienen
 * ninguna en `cost_tariffs`— quedaba con S/ 0, y la conciliación de la Mesa de
 * cierre, que solo miraba `null`, lo habría cerrado con flete cero: 4.586 de
 * los 4.629 pedidos de Lima en «Pendiente de liquidación». Ahora, si a algún
 * concepto le falta tarifa, el costo es null: la pantalla enseña «—» y la
 * conciliación se bloquea diciendo qué tarifa falta.
 *
 * Un cero LEGÍTIMO sigue siendo cero: una tarifa configurada en S/ 0 (las hay:
 * devoluciones de Aliclik), el precio real del courier en cero, o el pedido
 * acompañante que viaja en la caja del principal (el flete ya está en el
 * principal, MOM §32).
 *
 * Grupo GF («propio») se calcula con la tarifa de su Tarifario que llega en
 * `ownDistrictRate` (lib/gf-tariff.ts, mom-v1.31); sin ella, también null.
 */
export function masterLogisticsCost(
  tariffs: readonly CostTariff[],
  input: LogisticsCostInput & { ridesInHostBox?: boolean },
): MasterLogisticsCost {
  if (input.ridesInHostBox) return { cost: 0, missing: [] };
  const breakdown = computeLogisticsCost(tariffs, input);
  return breakdown.missing.length
    ? { cost: null, missing: breakdown.missing }
    : { cost: breakdown.total, missing: [] };
}

/**
 * Recalcula el pedido y devuelve el costo logístico que quedó escrito, con lo
 * que le falta. Lo usa «Conciliar liquidación» (MOM §14): decide sobre el costo
 * de AHORA y no sobre el último recálculo, que pudo ser de antes de cargar la
 * tarifa —subir una tarifa no recalcula los pedidos— o de antes de que el
 * Master dejara de guardar S/ 0 por una tarifa ausente.
 *
 * Olvida las tarifas recordadas de esta instancia antes de recalcular: quien
 * acaba de cargar la que faltaba no tiene que esperar cinco minutos. Es una
 * acción manual y rara; la lectura de más no se nota.
 *
 * null si el pedido no se pudo recalcular (no existe o no se escribió).
 */
export async function freshLogisticsCost(
  admin: SupabaseClient,
  orderId: string,
): Promise<LogisticsCostSnapshot | null> {
  clearTariffCache();
  let snapshot: LogisticsCostSnapshot | null = null;
  const result = await recomputeOrderMaster(admin, [orderId], {
    onLogisticsCost: (id, cost) => {
      if (id === orderId) snapshot = cost;
    },
  });
  return result.written > 0 ? snapshot : null;
}

function confirmationRollup(
  events: readonly EventRecord[],
  cycleDays: number = DEFAULT_CONFIRMATION_CYCLE_DAYS,
) {
  const contacts = new Set<string>(CONFIRMATION_CONTACT_KINDS);
  const followups = new Set<string>(CONFIRMATION_FOLLOWUP_KINDS);
  const latest = (allowed: Set<string>) =>
    events.reduce<EventRecord | null>(
      (best, event) =>
        allowed.has(event.kind) && (!best || event.occurred_at > best.occurred_at)
          ? event
          : best,
      null,
    );
  const contact = latest(contacts);
  const followup = latest(followups);
  const followupWins = Boolean(
    followup && (!contact || followup.occurred_at >= contact.occurred_at),
  );
  const nextContact = followupWins
    ? typeof followup?.payload?.next_contact_on === "string"
      ? followup.payload.next_contact_on
      : null
    : null;
  const reminderDue = !followupWins && contact
    ? typeof contact.payload?.reminder_due_at === "string"
      ? contact.payload.reminder_due_at
      : null
    : null;
  return {
    dayCount: confirmationDayCount(events),
    lastContactAt: contact?.occurred_at ?? null,
    nextContactOn: nextContact,
    // El ciclo solo existe donde falta el compromiso: si el intento dejó fecha
    // pactada, esa fecha es el próximo contacto y Kapta no inventa otra.
    cycleDueOn: nextContact
      ? null
      : confirmationCycleDueOn(contact?.occurred_at ?? null, cycleDays),
    reminderDueAt: reminderDue,
    lastActor: contact?.actor ?? null,
  };
}

interface GeoOverride {
  order_id: string;
  region: string | null;
  province: string | null;
  district: string | null;
  address: string | null;
  reference: string | null;
  latitude: number | null;
  longitude: number | null;
}

/**
 * Correcciones manuales de ubicación (0051). Ganan sobre Shopify, los reportes
 * de courier y el ubigeo: si alguien del equipo se tomó el trabajo de arreglar
 * una dirección, ninguna sincronización posterior la vuelve a romper.
 */
async function fetchGeoOverrides(
  admin: SupabaseClient,
  ids: string[],
): Promise<Map<string, GeoOverride>> {
  const out = new Map<string, GeoOverride>();
  for (const batch of chunk(ids, ID_BATCH)) {
    const { data, error } = await admin
      .from("order_geo_overrides")
      .select("order_id,region,province,district,address,reference,latitude,longitude")
      .in("order_id", batch);
    if (error) return out; // la migración puede no estar aplicada todavía
    for (const row of (data ?? []) as unknown as GeoOverride[]) out.set(row.order_id, row);
  }
  return out;
}


/**
 * Las paradas de Grupo GF de cada pedido, con el motorizado de su ruta: los
 * intentos del motorizado propio y el «Salió con» (MOM §9.3). Si la tabla no
 * responde, el recálculo sigue sin ellas.
 */
async function fetchRiderStops(admin: SupabaseClient, ids: string[]): Promise<Map<string, RiderStop[]>> {
  const out = new Map<string, RiderStop[]>();
  for (const batch of chunk(ids, ID_BATCH)) {
    type Row = { id: string; order_id: string; status: string | null; shipment_id: string | null; delivery_routes: { riders: { full_name: string | null } | null } | null };
    const { rows, error } = await readAllPages<Row>((from, to) =>
      admin
        .from("delivery_stops")
        .select("id,order_id,status,shipment_id,delivery_routes(riders(full_name))")
        .order("id")
        .range(from, to)
        .in("order_id", batch),
    );
    if (error) return out;
    for (const row of rows) {
      const stop: RiderStop = { id: row.id, status: row.status, shipment_id: row.shipment_id, rider: row.delivery_routes?.riders?.full_name ?? null };
      out.set(row.order_id, [...(out.get(row.order_id) ?? []), stop]);
    }
  }
  return out;
}

/**
 * Intentos que reportó Urpi, por pedido (MOM §30.11). Es un dato de la fila,
 * no decide la etapa: si la tabla no responde, el recálculo sigue sin ellos.
 */
async function fetchUrpiAttempts(admin: SupabaseClient, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const batch of chunk(ids, ID_BATCH)) {
    const { rows, error } = await readAllPages<{ order_id: string; result_code: string | null }>((from, to) =>
      admin
        .from("urpi_report_rows")
        .select("order_id,result_code")
        .order("org_id")
        .order("urpi_row")
        .range(from, to)
        .in("order_id", batch),
    );
    if (error) return out;
    const byOrder = groupBy(rows, (row) => row.order_id);
    for (const [orderId, rows] of byOrder) out.set(orderId, urpiAttempts(rows));
  }
  return out;
}

export interface RecomputeResult {
  requested: number;
  written: number;
  /** Pedidos que no se pudieron recalcular. Solo lo llena el barrido, que va por
   *  tandas y sigue adelante en vez de abortar; si no es cero, quedan etapas
   *  viejas en pantalla y hay que mirar por qué. */
  failed?: number;
  /** Pedidos que no cupieron en el reloj de la pasada. Distinto de `failed`: no
   *  se intentaron, y vuelven solos en la siguiente. */
  deferred?: number;
  /**
   * El fallo de la puerta del desfase, si la hubo.
   *
   * VIAJA HASTA QUIEN LLAMA A PROPÓSITO. Antes solo se escribía con
   * `console.error`, y un `console.error` dentro de una función de Vercel es
   * silencioso en la práctica: nadie lee esos registros salvo que ya sospeche
   * algo. Con la puerta muerta el barrido se ve IDÉNTICO a un barrido sano —
   * `requested` bajo puede significar «no hay nada que hacer» o «no puedo
   * mirar», y son cosas opuestas.
   *
   * El caso que lo destapó: la 0123 se desplegó sin aplicar en la base, así que
   * el RPC `order_master_stale` no existía y la cuarta puerta llevaba horas sin
   * detectar nada mientras el informe salía en verde.
   */
  staleDoorError?: string | null;
}

/**
 * Recalcula `order_master` para los pedidos indicados. Idempotente: se puede
 * llamar tantas veces como haga falta con el mismo resultado.
 *
 * Si alguno es parte de un vínculo de pedido acompañante (MOM §32), el otro
 * pedido del vínculo se recalcula en la misma pasada, y `requested`/`written`
 * lo cuentan.
 */
/**
 * ¿El upsert falló porque `order_master.product_titles` (0300) todavía no
 * existe? PostgREST lo dice como «Could not find the 'product_titles' column…»
 * (PGRST204) y Postgres como «column "product_titles" … does not exist».
 */
export function isMissingProductTitles(message: string | null | undefined): boolean {
  return /product_titles/i.test(message ?? "") && /(could not find|does not exist|schema cache)/i.test(message ?? "");
}

export async function recomputeOrderMaster(
  admin: SupabaseClient,
  orderIds: readonly string[],
  opts: {
    now?: string;
    /** Lo que quedó de costo logístico en cada fila, con lo que le falta. */
    onLogisticsCost?: (orderId: string, cost: LogisticsCostSnapshot) => void;
  } = {},
): Promise<RecomputeResult> {
  const requested = [...new Set(orderIds.filter(Boolean))];
  if (!requested.length) return { requested: 0, written: 0 };
  const now = opts.now ?? new Date().toISOString();

  // PEDIDO ACOMPAÑANTE (MOM §32): los dos pedidos de un vínculo se recalculan
  // JUNTOS. El acompañante hereda la salida del principal, así que recalcularlo
  // sin las guías ni los hechos del principal lo devolvería a su propia
  // situación —sin caja— y lo escribiría así. Y al revés: lo que mueve la guía
  // es el recálculo del PRINCIPAL (el reporte del courier, el barrido del
  // desfase), así que es ese recálculo el que tiene que arrastrar al
  // acompañante. Los vínculos se leen de los propios eventos, que ya se traen:
  // sin vínculos no cuesta ni una consulta más.
  const requestedEvents = await fetchEvents(admin, requested);
  const known = new Set(requested);
  const partners = companionPartnerIds(requestedEvents).filter((id) => !known.has(id));
  const ids = partners.length ? [...requested, ...partners] : requested;
  const events = partners.length
    ? requestedEvents.concat(await fetchEvents(admin, partners))
    : requestedEvents;

  const orders = await fetchOrders(admin, ids);
  if (!orders.length) return { requested: ids.length, written: 0 };

  const shipments = await fetchShipments(admin, ids);
  const calls = await fetchCalls(admin, shipments.map((s) => s.id));
  const drafts = await fetchDraftAddresses(admin, orders);
  const geoOverrides = await fetchGeoOverrides(admin, ids);
  const signals = await fetchPaymentSignals(admin, ids);
  const urpiAttemptsByOrder = await fetchUrpiAttempts(admin, ids);
  const riderStopsByOrder = await fetchRiderStops(admin, ids);
  const {
    tariffs,
    gfTariffs,
    orgByStore,
    confirmationActivationByStore,
    confirmationCycleByStore,
    recoveryWindowByStore,
  } = await fetchTariffs(
    admin,
    [...new Set(orders.map((o) => o.store_id))],
  );
  const historicalGeo = await fetchHistoricalGeo(admin, orders);

  const shipmentsByOrder = groupBy(shipments, (s) => s.order_id);
  const callsByShipment = groupBy(calls, (c) => c.shipment_id);
  const eventsByOrder = groupBy(events, (e) => e.order_id);
  // El vínculo vigente de cada acompañante y las salidas por id, para prestarle
  // la caja del principal (`lentShipment`).
  const companionLinks = new Map(activeCompanionLinks(events).map((link) => [link.companionOrderId, link]));
  const shipmentsById = new Map(shipments.map((s) => [s.id, s]));

  // Resolver provincia necesita un ida y vuelta más, así que primero se junta
  // el distrito de cada pedido y luego se consulta el ubigeo de una sola vez.
  //
  // EL UBIGEO DEL FORMULARIO DE LA WEB (08-11-2026, MOM §38.6). Un pedido de
  // WooCommerce trae en `_cod_territorio` el departamento, la provincia y el
  // distrito que la clienta eligió de una lista; la dirección con forma de
  // Shopify solo trae distrito y departamento. Cuando sigue siendo el del pedido
  // (`territorioForOrder`: mismo departamento y mismo distrito que la corrección
  // del equipo o la dirección), manda sobre todo salvo la corrección manual:
  // la provincia ya no se deduce del nombre del distrito, que es por donde
  // entraron «Ayacucho → CORACORA» y «Puno → San Roman».
  const districtByOrder = new Map<string, string | null>();
  const territorioByOrder = new Map<string, WooTerritorio>();
  for (const order of orders) {
    const address = shopifyShippingAddress(order.raw);
    const guides = shipmentsByOrder.get(order.id) ?? [];
    const draft = drafts.get(order.id);
    const historical = historicalGeoSuggestion(order, historicalGeo);
    const override = geoOverrides.get(order.id);
    const territorio = territorioForOrder(wooTerritorio(order.raw), {
      region: override?.region ?? text(address?.province),
      district: override?.district ?? text(address?.city),
    });
    if (territorio) territorioByOrder.set(order.id, territorio);
    districtByOrder.set(
      order.id,
      override?.district ??
        territorio?.district ??
        text(address?.city) ??
        guides.find((g) => g.district)?.district ??
        draft?.district ??
        historical?.district ??
        null,
    );
  }
  const geo = await fetchGeo(
    admin,
    [...new Set([...districtByOrder.values()].map((d) => normalizeDistrict(d)).filter(Boolean))],
  );

  // Primera pasada: resolver la UBICACIÓN de cada pedido. Se corta aquí porque
  // la cobertura ya no se calcula en TypeScript —se le pregunta a la base—, y
  // para preguntarla hacen falta región, provincia, distrito y coordenada ya
  // resueltas. Ver `fetchCanonicalCoverage`.
  const geoContexts = orders.map((order) => {
    const guides = shipmentsByOrder.get(order.id) ?? [];
    const orderEvents = eventsByOrder.get(order.id) ?? [];
    const address = shopifyShippingAddress(order.raw);
    const draft = drafts.get(order.id);
    const historical = historicalGeoSuggestion(order, historicalGeo);

    const geoOverride = geoOverrides.get(order.id) ?? null;
    const district = districtByOrder.get(order.id) ?? null;
    const territorio = territorioByOrder.get(order.id) ?? null;
    const territorioDepartment = territorio ? territorioRegion(territorio) : null;
    // EL DEPARTAMENTO DEL PROPIO PEDIDO manda sobre lo aprendido por nombre de
    // distrito (25-10-2026). `peru_districts` va por nombre y los nombres se
    // repiten: con «miraflores → arequipa» aprendido de un pedido de Arequipa,
    // los de Miraflores de Lima salieron cuatro días con provincia «arequipa»
    // (#KP143872, #AUR178625, #AUR178621, #KP143948). Lo aprendido, y la
    // provincia de una guía —que la copió de esta misma fila—, solo valen si
    // caben en el departamento del pedido (lib/district-learning.ts).
    const ownRegion =
      geoOverride?.region ??
      territorioDepartment ??
      text(address?.province) ??
      guides.find((g) => g.region)?.region ??
      draft?.region ??
      null;

    // El punto del mapa, de más fiable a menos:
    //
    //   1. La corrección manual del equipo, que gana siempre.
    //   2. Lo que el courier geolocalizó al ir FÍSICAMENTE a la puerta. Es la
    //      verdad de campo: alguien estuvo ahí.
    //   3. Lo que Shopify geocodificó de la dirección escrita. Es una
    //      estimación a partir de texto, así que va después de las dos
    //      anteriores — pero llega desde el minuto cero del pedido, mientras
    //      que las otras dos solo existen después de un intento de entrega o de
    //      una corrección a mano.
    //
    // El punto 3 estuvo en `orders.raw` todo el tiempo sin usarse: la consulta
    // GraphQL no pedía `latitude`/`longitude`, así que solo lo traían los
    // pedidos que entraban por webhook. Es la coordenada que Aliclik exige para
    // cotizar y crear una guía. Se resuelve ANTES que la provincia porque es
    // la prueba con que se juzga el homónimo de Lima (abajo).
    const geoPin = guides.find((g) => g.latitude != null && g.longitude != null);
    const latitude = geoOverride?.latitude ?? geoPin?.latitude ?? address?.latitude ?? null;
    const longitude = geoOverride?.longitude ?? geoPin?.longitude ?? address?.longitude ?? null;

    // EL HOMÓNIMO DE LIMA CONTRA EL PIN (02-11-2026, #KP142611). Un distrito de
    // Lima Metropolitana que se repite en provincia —La Victoria también es
    // Chiclayo— no toma provincia Lima/Callao de lo aprendido, de una guía, del
    // carrito ni del historial si el pin está claramente fuera de Lima, si el
    // ubigeo de la primera guía de Aliclik es de otro departamento, o si el
    // «departamento» del pedido no es uno («Chiclayo», una provincia, se lee
    // como Lambayeque). Ver `limaProvinceTrusted`. La corrección manual manda
    // igual que siempre.
    const ubigeo = firstAliclikUbigeo(orderEvents);
    const limaTrusted = limaProvinceTrusted(district, {
      region: ownRegion,
      latitude,
      longitude,
      ubigeoDepartment: ubigeo?.department ?? null,
    });
    const fitsLimaEvidence = (p: string | null | undefined) => limaTrusted || !isLimaOrCallaoProvince(p);
    const learned = learnedDistrictFits(geo.get(normalizeDistrict(district)), ownRegion, district);
    const geoHit = limaTrusted || !learnedIsLima(learned) ? learned : null;

    // Prioridad de la ubicación, de mayor a menor:
    //   1. corrección manual del equipo (0051),
    //   2. el ubigeo que la clienta eligió en el formulario de la web
    //      (`_cod_territorio`, 08-11-2026): es una elección de una lista
    //      cerrada, con código del INEI, no un nombre que adivinar,
    //   3. lo que reportó el courier (conoce la zona mejor que el formulario
    //      escrito a mano),
    //   4. Shopify / lo aprendido por distrito / el draft order / el historial.
    // Sin Lima para el homónimo, la provincia que Aliclik sacó del pin va
    // después de lo aprendido: es la que casa con la evidencia.
    const province =
      geoOverride?.province ??
      territorio?.province ??
      guides.find((g) => guideProvinceFits(g.province, ownRegion, district) && fitsLimaEvidence(g.province))?.province ??
      geoHit?.province ??
      (limaTrusted ? null : ubigeoProvinceFor(ubigeo, ownRegion)) ??
      (fitsLimaEvidence(draft?.province) ? draft?.province : null) ??
      (fitsLimaEvidence(historical?.province) ? historical?.province : null) ??
      null;
    // Shopify llama `province` al DEPARTAMENTO (Perú no tiene un tercer nivel).
    const region =
      geoOverride?.region ??
      territorioDepartment ??
      text(address?.province) ??
      guides.find((g) => g.region)?.region ??
      geoHit?.department ??
      draft?.region ??
      historical?.region ??
      null;
    const guideAddress = guides.find((g) => g.delivery_address);
    const streetAddress =
      geoOverride?.address ?? text(address?.address1) ?? guideAddress?.delivery_address ?? draft?.address1 ?? null;
    const reference =
      geoOverride?.reference ??
      text(address?.address2) ??
      guideAddress?.delivery_reference ??
      draft?.referencia ??
      null;
    const geoSource = geoOverride
      ? "manual"
      : geoPin
        ? "courier"
        : address?.latitude != null
          ? "shopify"
          : // El ubigeo del formulario es «la dirección del pedido en su
            // tienda»: el valor de siempre, que la ficha dice con la
            // plataforma («según WooCommerce», `geoSourceLabel`).
            territorio
            ? "shopify"
            : guides.some((g) => g.province || g.district)
            ? "courier"
            : geoHit
              ? "ubigeo"
              : historical
                ? "history"
              : address
                ? "shopify"
                : draft
                  ? "draft"
                  : null;

    return {
      order,
      guides,
      orderEvents,
      address,
      draft,
      district,
      province,
      region,
      streetAddress,
      reference,
      latitude,
      longitude,
      geoSource,
    };
  });

  // La cobertura la decide `order_coverage_for` en la base, que es su
  // definición canónica: además del match por nombre de tarifa comprueba si el
  // pedido cae cerca de un punto donde Aliclik ya entregó COD (0100). Calcularla
  // aquí en TypeScript dejaba fuera esa regla y contradecía a la columna.
  const coverageByOrder = await fetchCanonicalCoverage(
    admin,
    geoContexts.map((ctx) => ({
      order_id: ctx.order.id,
      store_id: ctx.order.store_id,
      region: ctx.region,
      province: ctx.province,
      district: ctx.district,
      latitude: ctx.latitude,
      longitude: ctx.longitude,
    })),
    now.slice(0, 10),
  );

  const rows = geoContexts.map((ctx) => {
    const {
      order,
      guides,
      orderEvents,
      address,
      draft,
      district,
      province,
      region,
      streetAddress,
      reference,
      latitude,
      longitude,
      geoSource,
    } = ctx;

    // PEDIDO ACOMPAÑANTE (MOM §32). La caja del principal decide el estado de
    // este pedido como si fuera suya —despacho, entrega, devolución,
    // Reproprovincia—, junto con los hechos de esa caja y la liquidación del
    // principal. Lo demás sigue siendo propio: la ubicación, el cliente, el
    // candado y el costo (el flete se paga una vez y está en el principal).
    const ride = lentShipment(companionLinks.get(order.id), shipmentsById);
    const rideEvents = ride?.order_id
      ? borrowedHostEvents(eventsByOrder.get(ride.order_id) ?? [], ride.id)
      : [];
    const stateEvents = rideEvents.length ? [...orderEvents, ...rideEvents] : orderEvents;
    const stateShipments = ride ? [...guides, ride] : guides;

    const eventSnapshots: OrderEventSnapshot[] = stateEvents.map((e) => ({
      kind: e.kind,
      source: e.source,
      shipment_id: e.shipment_id,
      occurred_at: e.occurred_at,
      courier: e.courier,
      new_status: e.new_status,
      new_operational: e.new_operational,
    }));
    const override = latestOverride(orderEvents);

    const paymentSignals = signals.get(order.id) ?? null;
    const voucherState = paymentSignals
      ? paymentState(paymentSignals.payments, order.total_amount)
      : null;
    // EL PREPAGO WEB TAMBIÉN ES ESTADO DE COBRO. `paymentState` solo sabe de
    // comprobantes, así que un pedido cobrado en el checkout salía `sin_pago` —
    // y de ese valor cuelgan la macroetapa (que lo dejaba en «pendiente de pago
    // de diferencia») y el monto que se le manda al courier.
    //
    // Se resuelve acá, en el único sitio que tiene delante las dos vías, y no
    // dentro de `paymentState`: esa función es pura sobre comprobantes y la usan
    // sitios que no conocen a Shopify.
    // Por dónde entró el dinero: la columna si el ingest ya la puso; si no, se
    // lee del payload guardado (los que llegaron por webhook lo traen). Sin
    // dato, `null`, y manda la regla indirecta. Ver lib/payment-gateway.ts.
    const paymentGateway = order.payment_gateway ?? paymentGatewayOf(order.raw);
    const paymentFacts = {
      financialStatus: order.financial_status,
      totalRefunded: order.total_refunded,
      paymentState: voucherState,
      paymentGateway,
    };
    let resolvedPaymentState = isWebPrepaid(paymentFacts) ? "pago_completo" : voucherState;
    // `classifyOrderCoverage` queda como reserva para el caso en que la 0104 no
    // esté aplicada todavía: resuelve solo por nombre, así que da el mismo
    // resultado que la base salvo en los destinos que dependen del mapa COD.
    // Las nueve provincias de Lima que no son la metropolitana van por Agencia
    // también en lo GUARDADO (`storedOrderCoverage`), no solo al leer: así el
    // filtro «Cobertura» y los conteos coinciden con la etiqueta (09-11-2026).
    const resolvedCoverage = storedOrderCoverage(
      { province, district },
      coverageByOrder.get(order.id) ??
        classifyOrderCoverage(
          {
            storeId: order.store_id,
            orgId: orgByStore.get(order.store_id) ?? null,
            region,
            province,
            district,
          },
          tariffs,
          now.slice(0, 10),
        ),
    );
    // La ventana de recuperación es por operación (owner, 03-11-2026): Lima tiene
    // la suya (`LIMA_RECOVERY_DAYS`); Provincia y Agencia, la de la tienda. El
    // estado y la macroetapa usan la misma, con la operación que ve el resolvedor.
    // La misma operación decide además si la no entrega de Aliclik que vuelve
    // abre la recuperación sin esperar la anulación: solo en Lima (owner,
    // 02-12-2026, `aliclikNoEntregaVuelveLima`).
    const recoveryOperation = classifyOperation(
      { shipping_mode: order.shipping_mode, coverage: resolvedCoverage, region, province, district },
      stateShipments.map((s) => ({ courier: s.courier })),
    );
    const recoveryDays = recoveryWindowDaysForOperation(
      recoveryOperation,
      recoveryWindowByStore.get(order.store_id) ?? RECOVERY_DEFAULT_MAX_DAYS,
    );

    const state = resolveOrderState({
      order: {
        created_at: order.created_at,
        cancelled_at: order.cancelled_at,
        financial_status: order.financial_status,
        shipping_mode: order.shipping_mode,
      },
      guides: stateShipments.map((s) => toGuideSnapshot(s, callsByShipment.get(s.id) ?? [])),
      events: eventSnapshots,
      override,
      now,
      recoveryWindowDays: recoveryDays,
      recoveryOperation,
    });
    const macroInput: Parameters<typeof resolveMacroStage>[0] = {
      order: {
        created_at: order.created_at,
        confirmation_activation_date:
          confirmationActivationByStore.get(order.store_id) ?? "2026-06-01",
        cancelled_at: order.cancelled_at,
        financial_status: order.financial_status,
        total_refunded: order.total_refunded,
        shipping_mode: order.shipping_mode,
        coverage: resolvedCoverage,
        region,
        province,
        district,
      },
      guides: [
        ...guides.map((s) => toMacroGuideSnapshot(s, callsByShipment.get(s.id) ?? [])),
        ...(ride ? [{ ...toMacroGuideSnapshot(ride, callsByShipment.get(ride.id) ?? []), borrowed: true }] : []),
      ],
      events: stateEvents.map((event) => ({
        kind: event.kind,
        source: event.source,
        new_status: event.new_status,
        occurred_at: event.occurred_at,
        shipment_id: event.shipment_id,
        reason: event.reason ?? null,
        note: event.note ?? null,
        payload: event.payload ?? null,
      })),
      legacy: {
        general: state.general,
        operational: state.operational,
        since: state.since,
      },
      paymentState: resolvedPaymentState,
      recoveryWindowDays: recoveryDays,
      recoveryOperation,
      now,
    };
    let macro = resolveMacroStage(macroInput);
    // EL ENVÍO PAGADO EN LA AGENCIA (owner, 01-11-2026, lib/agency-shipping.ts).
    // Con el paquete recogido, hasta S/ 15 que faltan son el envío que la
    // clienta pagó en el mostrador: el pedido está pagado completo. Se decide
    // con la operación que acaba de resolver la macroetapa, y se vuelve a
    // resolver con el pago completo (puro: misma entrada, otro estado de cobro).
    if (
      resolvedPaymentState !== "pago_completo" &&
      paymentSignals &&
      agencyShippingPaid({
        operation: macro.operation,
        pickedUp: state.general === "entregado" || state.pickupState === "recogido",
        payments: paymentSignals.payments,
        orderTotal: order.total_amount,
      }) !== null
    ) {
      resolvedPaymentState = "pago_completo";
      macro = resolveMacroStage({ ...macroInput, paymentState: resolvedPaymentState });
    }

    // El costo REAL del envío, cuando el courier nos lo dijo. Solo lo tienen las
    // guías creadas por API: al cotizar, Aliclik devuelve lo que va a cobrar por
    // ESE destino concreto, y se guardó en la guía. Se usa el de la guía VIGENTE
    // —no la primera ni la más barata— porque es la que está entregando.
    //
    // Las tarifas de `cost_tariffs` son una aproximación por distrito que existe
    // porque históricamente el courier no nos daba el precio de cada guía; un
    // precio exacto siempre le gana, y además el margen deja de depender de que
    // alguien mantenga la tabla al día.
    const activeGuide = state.guideCode
      ? guides.find((g) => g.guide_code === state.guideCode)
      : undefined;
    const actualCost =
      activeGuide?.created_via === "aliclik_api"
        ? {
            delivery: num(activeGuide.quoted_delivery_cost),
            return: num(activeGuide.quoted_return_cost),
          }
        : null;
    // El acompañante que va en la caja del principal no paga flete: la guía es
    // una y su costo ya está en el principal (MOM §32). Sin esto, la tarifa del
    // distrito se cobraba dos veces por un solo paquete.
    const ridesInHostBox = Boolean(ride?.guide_code) && state.guideCode === ride?.guide_code;
    // Con quién salió: cada motorizado de Grupo GF y cada courier externo
    // cuya guía llegó a salir (0266, lib/dispatched-with.ts). Se calcula una
    // vez: la fila lo guarda y el costo de una entrega sin courier lo usa.
    const dispatched = dispatchedWith({
      guides,
      stops: riderStopsByOrder.get(order.id) ?? [],
      events: orderEvents,
      urpiAttempts: urpiAttemptsByOrder.get(order.id) ?? 0,
    });
    // La tarifa se busca con el courier vigente; en una entrega sin courier o
    // «por definir», con el de la entrega (MOM §14, lib/delivery-courier.ts).
    const courierForCost = costCourier({
      generalStatus: state.general,
      currentCourier: state.currentCourier,
      lastCourier: state.lastCourier,
      deliveredCourier: state.deliveredCourier,
      dispatchedWith: dispatched,
    });
    // El día al que se imputa el costo: la tarifa tiene que regir ESE día, no
    // hoy (MOM §14). Va también al aviso de la conciliación. El último
    // movimiento, con cualquier courier: también con Grupo GF.
    const logisticsDay = costDay({
      last_movement_at: state.lastMovementAt,
      order_created_at: order.created_at,
    }, now);
    const own = isOwnCourier(courierForCost);
    // Grupo GF cobra lo de su Tarifario, no lo de `cost_tariffs` (MOM §14,
    // §29.8; decisión del dueño del 19-10-2026): la tarifa del distrito que
    // regía ese día, la del contrato de la tienda si la hay.
    const ownTariff = own
      ? resolveGfCostTariff(gfTariffs, {
          orgId: orgByStore.get(order.store_id) ?? null,
          storeId: order.store_id,
          district,
          day: logisticsDay,
        })
      : null;
    const logistics = masterLogisticsCost(tariffs, {
      ridesInHostBox,
      ctx: {
        storeId: order.store_id,
        courier: courierForCost,
        region,
        province,
        district,
      },
      // Grupo GF cobra solo los intentos de sus propias salidas: los de una
      // guía de Aliclik o Swayp anterior no son visitas suyas, y cobrarlos a la
      // tarifa de su Tarifario inventaría un flete (MOM §14). Hoy esas salidas
      // no reportan intentos —sus visitas viven en las paradas—: el primero.
      attempts: own
        ? stateShipments
            .filter((s) => isOwnCourier(s.courier))
            .reduce((sum, s) => sum + Math.max(0, s.aliclik_attempts ?? s.reroute_attempts ?? 0), 0)
        : state.attemptCount,
      generalStatus: state.general,
      agency: Boolean(state.pickupState) || order.shipping_mode === "agency",
      day: logisticsDay,
      actual: actualCost ?? undefined,
      ownDistrictRate: ownTariff?.kind === "found" ? ownTariff.amount : null,
    });
    opts.onLogisticsCost?.(order.id, {
      ...logistics,
      courier: courierForCost,
      district,
      day: logisticsDay,
      ...(ownTariff?.kind === "missing" && logistics.cost === null
        ? { tarifario: { reason: ownTariff.reason, since: ownTariff.since } }
        : {}),
    });

    // «Programar envío» (0267, MOM §6.2): la fecha acordada para despachar y,
    // desde la 0348, su courier; solo mientras sigue sin guía en Por generar rótulo.
    const dispatchProgram = macro.stage === "preparacion" && macro.substage === "por_generar_rotulo"
      ? currentDispatchDate(orderEvents, guides.map((g) => g.created_at))
      : null;

    return {
      store_id: order.store_id,
      order_id: order.id,
      order_name: order.name,
      shopify_order_id: order.shopify_order_id,
      order_created_at: order.created_at,
      customer_name:
        text(address?.name) ?? guides.find((g) => g.customer_name)?.customer_name ?? draft?.customer_name ?? null,
      customer_phone:
        order.customer_phone ?? guides.find((g) => g.customer_phone)?.customer_phone ?? null,
      region,
      province,
      district,
      // La cobertura la recalcula la base en un trigger (migración 0083) y este
      // valor se descarta: la columna es derivada y `order_coverage_for` es su
      // definición canónica. Se sigue mandando para que la fila quede completa
      // aunque el trigger no esté aplicado todavía.
      coverage: resolvedCoverage,
      address: streetAddress,
      reference,
      latitude,
      longitude,
      geo_source: geoSource,
      shipping_mode: order.shipping_mode,
      // Por dónde se generó (formulario web, asesora, chatbot…): el filtro
      // «Canal» del Master (0264, lib/sales-channel.ts).
      sales_channel: salesChannel(order.tags, order.kapso_conversation_id),
      // Los productos del pedido, sin variante: el filtro «Producto» del Master
      // (0300, lib/order-product-titles.ts). Si la columna aún no existe, el
      // upsert de abajo la quita y sigue.
      product_titles: orderProductTitles(order.line_items),
      order_total: order.total_amount,
      general_status: state.general,
      operational_status: state.operational,
      macro_stage: macro.stage,
      macro_substage: macro.substage,
      macro_reasons: macro.reasons,
      macro_operation: macro.operation,
      macro_version: macro.version,
      macro_since: macro.since,
      dispatch_scheduled_on: dispatchProgram?.date ?? null,
      // Con qué courier se programó (0348, Repro Lima 16-11-2026): la guía GF
      // automática no toma uno programado con otro courier.
      dispatch_courier: dispatchProgram?.courier ?? null,
      // Cómo se cobró: lo necesitan la compuerta de la clave, el panel del
      // drawer y el rótulo, y los tres leen esta tabla (0128).
      financial_status: order.financial_status,
      total_refunded: order.total_refunded ?? 0,
      payment_gateway: paymentGateway,
      // El adelanto pagado en la web con Flow (0360, MOM §38.19): la chapa
      // «Adelanto por web» de la tabla. Del payload, como lo registra la entrada.
      web_advance_amount: wooWebAdvance(order.raw)?.amount ?? null,
      status_since: state.since,
      status_source: state.source,
      // Que EXISTA un override no basta: uno anterior a la anulación en Shopify
      // deja de aplicarse, y el candado sobre un estado que ya no decidió nadie
      // a mano manda a buscar un cambio manual que no está gobernando nada.
      status_locked: state.overrideApplied,
      current_courier: state.currentCourier,
      last_courier: state.lastCourier,
      courier_count: state.courierCount,
      // Lo que reportan los couriers, más las paradas de nuestros motorizados
      // y los intentos del reporte de Urpi. El costo logístico no usa esta
      // columna: sigue con `state.attemptCount`, y Grupo GF solo con los de sus
      // propias salidas (mom-v1.31; si un «no estaba» también cobra, lo
      // confirma el dueño). Sumar estas visitas a la tarifa de otro courier (un
      // pedido que luego salió con Aliclik) inventaría un costo.
      attempt_count:
        state.attemptCount +
        // Swayp, Tanders y GF Courier no mandan el número: se deduce de sus estados, y solo
        // suma lo que pase de lo que ya traía la guía (las reprogramaciones).
        guides.reduce(
          (sum, g) => sum + Math.max(0, courierVisitAttempts(g, orderEvents) - (g.aliclik_attempts ?? g.reroute_attempts ?? 0)),
          0,
        ) +
        ownRiderAttempts(stateEvents, riderStopsByOrder.get(order.id) ?? []) +
        (urpiAttemptsByOrder.get(order.id) ?? 0),
      dispatched_with: dispatched,
      guide_code: state.guideCode,
      // De la guía VIGENTE, igual que el costo real de arriba: si un pedido
      // salió dos veces, lo que importa es el cobro de la que está entregando.
      payment_check_state: activeGuide?.payment_check_state ?? null,
      dispatched_at: state.dispatchedAt,
      delivered_at: state.deliveredAt,
      delivered_courier: state.deliveredCourier,
      returned_at: state.returnedAt,
      last_movement_at: state.lastMovementAt,
      logistics_cost: logistics.cost,
      comment_count: orderEvents.filter((e) => e.kind === "comment").length,
      payment_state: resolvedPaymentState,
      key_state: paymentSignals
        ? keyState({
            orderId: order.id,
            generalStatus: state.general,
            pickupState: state.pickupState,
            payments: paymentSignals.payments,
            orderTotal: order.total_amount,
            hasKey: paymentSignals.hasKey,
            shared: paymentSignals.shared,
            // Sin esto, el indicador del listado decía «clave bloqueada» en un
            // pedido que el drawer sí deja abrir: dos cálculos de lo mismo con
            // entradas distintas. Es la divergencia que destapó #KP126188.
            paymentFacts,
          })
        : null,
      pickup_state: state.pickupState,
      agency_branch: state.agencyBranch,
      agency_arrived_at: state.agencyArrivedAt,
      agency_expires_at: state.agencyExpiresAt,
      recomputed_at: now,
      ...(() => {
        const confirmation = confirmationRollup(
          orderEvents,
          confirmationCycleByStore.get(order.store_id) ?? DEFAULT_CONFIRMATION_CYCLE_DAYS,
        );
        return {
          confirmation_active:
            macro.stage === "por_confirmar" && macro.substage !== "historico_sin_gestion",
          confirmation_day_count: confirmation.dayCount,
          confirmation_last_contact_at: confirmation.lastContactAt,
          confirmation_next_contact_on: confirmation.nextContactOn,
          confirmation_cycle_due_on: confirmation.cycleDueOn,
          confirmation_reminder_due_at: confirmation.reminderDueAt,
          confirmation_last_actor: confirmation.lastActor,
        };
      })(),
    };
  });

  let written = 0;
  for (let batch of chunk(rows, ID_BATCH)) {
    let { error } = await admin.from("order_master").upsert(batch, { onConflict: "order_id" });
    // Deploy compatible con la 0300: si el código llega antes que la columna
    // `product_titles`, el Master se sigue escribiendo sin ella. La migración
    // rellena después todas las filas desde `orders.line_items`, así que no se
    // pierde nada de lo escrito mientras tanto.
    if (error && isMissingProductTitles(error.message)) {
      batch = batch.map(({ product_titles: _omit, ...row }) => row) as typeof batch;
      ({ error } = await admin.from("order_master").upsert(batch, { onConflict: "order_id" }));
    }
    // Deploy compatible: si el código llega antes que 0059, el Master antiguo
    // continúa recalculándose. Tras aplicar la migración, el siguiente barrido
    // llena automáticamente las columnas MOM.
    if (
      error &&
      /(macro_(stage|substage|reasons|operation|version|since)|confirmation_(active|day_count|last_contact_at|next_contact_on|cycle_due_on|reminder_due_at|last_actor))/i.test(
        error.message,
      )
    ) {
      const legacyBatch = batch.map((row) => {
        const copy = { ...row } as Record<string, unknown>;
        delete copy.macro_stage;
        delete copy.macro_substage;
        delete copy.macro_reasons;
        delete copy.macro_operation;
        delete copy.macro_version;
        delete copy.macro_since;
        delete copy.confirmation_active;
        delete copy.confirmation_day_count;
        delete copy.confirmation_last_contact_at;
        delete copy.confirmation_next_contact_on;
        delete copy.confirmation_cycle_due_on;
        delete copy.confirmation_reminder_due_at;
        delete copy.confirmation_last_actor;
        return copy;
      });
      ({ error } = await admin.from("order_master").upsert(legacyBatch, { onConflict: "order_id" }));
    }
    if (error) throw new Error(`order_master: no se pudo escribir — ${error.message}`);
    written += batch.length;
  }

  // Las tareas son una proyección operativa. Cuando la fuente de verdad ya
  // movió el pedido, se cierran solas para no dejar trabajo fantasma en la cola.
  const leftConfirmation = rows
    .filter((row) => row.macro_stage !== "por_confirmar")
    .map((row) => row.order_id);
  for (const batch of chunk(leftConfirmation, ID_BATCH)) {
    await admin
      .from("order_tasks")
      .update({ status: "cancelled", resolution_note: "El pedido salió de Por confirmar." })
      .in("order_id", batch)
      .eq("status", "pending")
      .in("kind", ["confirmation_reminder", "confirmation_followup"]);
  }
  const cancelledOrders = orders.filter((order) => order.cancelled_at).map((order) => order.id);
  for (const batch of chunk(cancelledOrders, ID_BATCH)) {
    await admin
      .from("order_tasks")
      .update({
        status: "completed",
        completed_at: now,
        resolution_note: "Shopify reportó el pedido anulado.",
      })
      .in("order_id", batch)
      .eq("status", "pending")
      .eq("kind", "shopify_cancellation_review");
  }
  return { requested: ids.length, written };
}

/** Recalcula a partir de guías: resuelve sus pedidos y delega. */
export async function recomputeOrderMasterForShipments(
  admin: SupabaseClient,
  shipmentIds: readonly string[],
): Promise<RecomputeResult> {
  const ids = [...new Set(shipmentIds.filter(Boolean))];
  if (!ids.length) return { requested: 0, written: 0 };
  const orderIds: string[] = [];
  for (const batch of chunk(ids, ID_BATCH)) {
    const { data, error } = await admin.from("shipments").select("order_id").in("id", batch);
    if (error) throw new Error(`order_master: no se pudo resolver el pedido — ${error.message}`);
    for (const row of (data ?? []) as { order_id: string | null }[]) {
      if (row.order_id) orderIds.push(row.order_id);
    }
  }
  return recomputeOrderMaster(admin, orderIds);
}

/** Qué pasó con un recálculo best-effort. */
export interface RecomputeOutcome {
  requested: number;
  written: number;
  /** El mensaje del fallo si el recálculo lanzó; null si no lanzó. */
  error: string | null;
}

/**
 * ¿Quedaron pedidos sin refrescar?
 *
 * Las dos formas del desperfecto cuentan igual, y por eso no basta con mirar la
 * excepción: el recálculo puede **no lanzar** y aun así escribir menos filas de
 * las pedidas —un pedido que ya no está, una tanda que se quedó a medias— y el
 * resultado para quien mira el Master es idéntico: una fila con el estado viejo.
 */
export function recomputeFellShort(outcome: RecomputeOutcome): boolean {
  return Boolean(outcome.error) || outcome.written < outcome.requested;
}

/** La huella que se escribe cuando el recálculo se quedó corto. */
export function describeRecompute(outcome: RecomputeOutcome): string | null {
  if (!recomputeFellShort(outcome)) return null;
  if (outcome.error) {
    return `order_master: el recálculo falló para ${outcome.requested} pedido(s) — ${outcome.error}`;
  }
  const missing = outcome.requested - outcome.written;
  return `order_master: ${missing} de ${outcome.requested} pedido(s) no se refrescaron`;
}

/**
 * Recálculo best-effort: nunca lanza. Para los puntos donde el recálculo es un
 * efecto secundario y no debe tumbar la operación principal (una gestión
 * registrada no se pierde porque el Master no se haya podido refrescar; el
 * barrido del cron lo arreglará).
 *
 * BEST-EFFORT NO ES SIN RASTRO, y la diferencia costó dos meses. Este `catch`
 * vacío se tragó el recálculo de 42 pedidos de Aurela entregados entre el 19-06
 * y el 27-07-2026: sus guías decían «entregado» y su Master seguía en «Por
 * confirmar», así que la cola de llamadas siguió pidiendo confirmar pedidos que
 * el cliente ya tenía en casa. No hubo log, ni contador, ni fila que mirar.
 *
 * Sigue sin lanzar —esa parte era correcta— pero ahora DEVUELVE lo que pasó, y
 * quien lo llame decide dónde dejarlo escrito. `console.error` es el mínimo:
 * que el fallo llegue al menos a los logs de ejecución.
 *
 * Y VA POR TANDAS. Llamar con mil pedidos de una vez hace que uno solo que
 * reviente cueste los mil: todos se quedan con la etapa que tuvieran. Con tandas
 * un fallo cuesta `SAFE_BATCH`, y al reintentar la tanda rota en trozos
 * pequeños, `SAFE_RETRY_BATCH`. No es la causa del incidente del 09-08 —aquello
 * fue SQL a mano, que nunca pasa por aquí— sino el mismo riesgo por otra puerta:
 * el import de Aliclik llega a llamar con más de mil pedidos de golpe.
 */
export interface SafeRecomputeReport {
  requested: number;
  written: number;
  /** Pedidos que se quedaron sin recalcular. Si no es cero, hay etapas viejas. */
  failed: number;
  /** El primer fallo, para que el rastro diga POR QUÉ y no solo cuántos. */
  error: string | null;
  /** Pedidos que no cupieron en el reloj de esta pasada. No es un fallo: vuelven
   *  en la siguiente porque el barrido se ancla en el desfase, no en una lista.
   *  Si no baja nunca, el presupuesto se quedó corto y eso hay que mirarlo. */
  deferred: number;
}

/** Tamaño de tanda del recálculo best-effort. */
const SAFE_BATCH = 100;
/** Trozo del reintento cuando una tanda falla entera. */
const SAFE_RETRY_BATCH = 10;

/**
 * Recorre los ids por tandas y aísla los fallos. Separada de su único uso para
 * poder probarla: lo que hay que demostrar es que un id que revienta cuesta un
 * trozo y no la lista entera, y eso no se ve pasando por Supabase.
 */
export async function recomputeInBatches(
  ids: readonly string[],
  run: (batch: string[]) => Promise<number>,
  opts: { batch?: number; retry?: number; deadline?: number; now?: () => number } = {},
): Promise<SafeRecomputeReport> {
  const unique = [...new Set(ids.filter(Boolean))];
  const size = opts.batch ?? SAFE_BATCH;
  const retrySize = opts.retry ?? SAFE_RETRY_BATCH;
  const clock = opts.now ?? Date.now;
  const report: SafeRecomputeReport = {
    requested: unique.length,
    written: 0,
    failed: 0,
    error: null,
    deferred: 0,
  };
  const note = (error: unknown) => {
    if (report.error === null) {
      report.error = error instanceof Error ? error.message : String(error);
    }
  };

  let done = 0;
  for (const batch of chunk(unique, size)) {
    // El corte va ENTRE tandas, nunca dentro: una tanda a medias dejaría unos
    // recalculados y otros no sin que nadie sepa cuáles. Lo que no cupo se
    // cuenta en `deferred` y entra en la pasada siguiente — el barrido se ancla
    // en el desfase, así que lo aplazado vuelve solo.
    if (opts.deadline !== undefined && clock() > opts.deadline) {
      report.deferred = unique.length - done;
      break;
    }
    done += batch.length;
    try {
      report.written += await run(batch);
      continue;
    } catch (error) {
      // Cae al reintento en trozos: un solo pedido que reviente no debería
      // llevarse por delante a los otros de su tanda.
      note(error);
    }
    for (const small of chunk(batch, retrySize)) {
      try {
        report.written += await run(small);
      } catch (error) {
        note(error);
        report.failed += small.length;
      }
    }
  }

  return report;
}

/**
 * Reescribe `confirmation_cycle_due_on` de una tienda cuando cambia su ciclo.
 *
 * NO pasa por `recomputeOrderMaster`: ese recalcula el pedido entero —eventos,
 * guías, costos, cobertura— y cambiar el ciclo tocaría los ~500 pedidos en
 * confirmación de una tienda, que es medio minuto de trabajo para mover una
 * fecha derivada. La regla es la misma (`confirmationCycleDueOn`) y el siguiente
 * barrido escribirá exactamente estos valores.
 *
 * Los pedidos se agrupan POR FECHA RESULTANTE: los días distintos de último
 * contacto son pocos, así que quinientos pedidos se resuelven en un puñado de
 * `update`, no en quinientos.
 */
export async function applyConfirmationCycleToStore(
  admin: SupabaseClient,
  storeId: string,
  cycleDays: number,
): Promise<number> {
  const { data, error } = await admin
    .from("order_master")
    .select("order_id,confirmation_last_contact_at")
    .eq("store_id", storeId)
    .eq("macro_stage", "por_confirmar")
    .is("confirmation_next_contact_on", null)
    .not("confirmation_last_contact_at", "is", null);
  if (error) return 0;

  const byDueDate = new Map<string, string[]>();
  for (const row of (data ?? []) as {
    order_id: string;
    confirmation_last_contact_at: string;
  }[]) {
    const due = confirmationCycleDueOn(row.confirmation_last_contact_at, cycleDays);
    if (!due) continue;
    const bucket = byDueDate.get(due);
    if (bucket) bucket.push(row.order_id);
    else byDueDate.set(due, [row.order_id]);
  }

  let touched = 0;
  for (const [due, ids] of byDueDate) {
    for (const batch of chunk(ids, ID_BATCH)) {
      const { error: updateError } = await admin
        .from("order_master")
        .update({ confirmation_cycle_due_on: due })
        .in("order_id", batch);
      if (!updateError) touched += batch.length;
    }
  }
  return touched;
}

export async function recomputeOrderMasterSafe(
  admin: SupabaseClient,
  orderIds: readonly string[],
): Promise<RecomputeOutcome> {
  const report = await recomputeInBatches(
    orderIds,
    async (batch) => (await recomputeOrderMaster(admin, batch)).written,
  );
  // `failed` no necesita viajar aparte: quien llama ya se entera por
  // `written < requested`, que es la misma pregunta —¿quedaron etapas viejas?—
  // y la que entienden `recomputeFellShort` y `describeRecompute`.
  const outcome: RecomputeOutcome = {
    requested: report.requested,
    written: report.written,
    error: report.error,
  };
  const trace = describeRecompute(outcome);
  if (trace) console.error(trace);
  return outcome;
}

export async function recomputeOrderMasterForShipmentsSafe(
  admin: SupabaseClient,
  shipmentIds: readonly string[],
): Promise<RecomputeOutcome> {
  const requested = new Set(shipmentIds.filter(Boolean)).size;
  try {
    const { requested: asked, written } = await recomputeOrderMasterForShipments(admin, shipmentIds);
    // `requested` aquí son GUÍAS y `asked` son los PEDIDOS a los que apuntan:
    // no son comparables, así que la cuenta que vale es la de pedidos.
    const outcome = { requested: asked, written, error: null };
    const trace = describeRecompute(outcome);
    if (trace) console.error(trace);
    return outcome;
  } catch (error) {
    const outcome = {
      requested,
      written: 0,
      error: error instanceof Error ? error.message : String(error),
    };
    console.error(describeRecompute(outcome));
    return outcome;
  }
}

/**
 * Barrido de reconciliación: pedidos cuya fila del Master falta o quedó vieja.
 * Es la red de seguridad frente a cualquier ruta que escriba en `shipments` sin
 * recalcular. Se ejecuta desde el cron de sincronización.
 *
 * QUÉ CUENTA COMO «VIEJA». Eran tres cosas —fila ausente, `recomputed_at`
 * anterior a un `staleBefore` que pasara quien llama, y versión del MOM
 * anticuada—, y ninguna miraba las guías. Un pedido con su fila puesta, la
 * versión vigente y una guía escrita DESPUÉS del último recálculo era invisible
 * por las tres a la vez. Como la lista de candidatos salía además de los pedidos
 * más recientes de la tienda, un pedido viejo que se moviera no tenía forma de
 * volver a entrar.
 *
 * LO QUE LO DESTAPÓ, Y POR QUÉ ESTA PUERTA ES LA QUE IMPORTA. El 09-08 se
 * enlazaron 71 guías huérfanas a sus pedidos con SQL a mano contra la base (53 a
 * las 19:24 y 18 a las 21:25, verificado en `pg_stat_statements`). Ninguna ruta
 * de la aplicación intervino, así que no hubo recálculo que pudiera fallar: esos
 * pedidos recibieron su PRIMERA guía y su Master siguió respondiendo lo que
 * habían calculado cuando no tenían ninguna — «Por confirmar · Sin llamar»—,
 * incluyendo pedidos con la guía ya ENTREGADA.
 *
 * Ahí está la lección: no basta con que cada ruta se acuerde de recalcular,
 * porque la escritura puede venir de fuera de la aplicación. El read-model tiene
 * que reconciliarse contra los DATOS. Por eso el ancla es el `updated_at` de la
 * guía y no una llamada: funciona igual si quien escribió fue un import, una
 * acción manual, un cron o una consola de SQL.
 */
export async function reconcileOrderMaster(
  admin: SupabaseClient,
  storeIds: readonly string[],
  opts: { limit?: number; staleBefore?: string; deadline?: number } = {},
): Promise<RecomputeResult> {
  if (!storeIds.length) return { requested: 0, written: 0 };
  const limit = opts.limit ?? PAGE;
  // Pedidos sin fila en el Master todavía. PostgREST no hace anti-joins, así que
  // se comparan los ids ya presentes contra los pedidos recientes de la tienda.
  const { data: orderRows, error: orderErr } = await admin
    .from("orders")
    .select("id")
    .in("store_id", storeIds as string[])
    .order("created_at", { ascending: false })
    .limit(limit);
  if (orderErr) return { requested: 0, written: 0 };
  const candidateIds = ((orderRows ?? []) as { id: string }[]).map((r) => r.id);
  if (!candidateIds.length) return { requested: 0, written: 0 };

  const known = new Set<string>();
  for (const batch of chunk(candidateIds, ID_BATCH)) {
    const { data } = await admin
      .from("order_master")
      .select("order_id,recomputed_at")
      .in("order_id", batch);
    for (const row of (data ?? []) as { order_id: string; recomputed_at: string }[]) {
      if (!opts.staleBefore || row.recomputed_at >= opts.staleBefore) known.add(row.order_id);
    }
  }
  const pending = candidateIds.filter((id) => !known.has(id));

  // CUARTA PUERTA: guías escritas después del último recálculo de su pedido.
  //
  // Se ancla en el DESFASE, no en una ventana de recencia, y esa diferencia es
  // la que costó 381 pedidos. La primera versión (#453) pedía las 2.000 guías
  // tocadas más recientemente y comparaba en TypeScript, porque PostgREST no
  // sabe comparar dos columnas de tablas distintas. Funcionaba mientras el
  // pedido siguiera dentro de esa ventana — y un pedido que cae por debajo no
  // podía volver a entrar jamás: cada guía nueva lo hundía un poco más. Medido
  // el 18-08-2026 en Kenku: 487 desfasados, 381 de ellos bajo la línea, mientras
  // el barrido recalculaba 620 pedidos por hora. No es que no le diera tiempo:
  // no los veía.
  //
  // Ahora la pregunta la responde la base (`order_master_stale`, 0123), que es
  // donde la comparación se puede hacer de verdad y donde vive ya la única
  // definición del desfase. Sobre la tienda ENTERA desde la 0240: el tope de
  // 20.000 filas dejaba fuera lo recién recalculado, que son los pedidos vivos.
  const seenPending = new Set(pending);
  let staleDoorError: string | null = null;
  const roomForStale = Math.max(0, limit - pending.length);
  if (roomForStale > 0) {
    for (const storeId of storeIds) {
      if (pending.length >= limit) break;
      const { data, error } = await admin.rpc("order_master_stale", {
        p_store_id: storeId,
        p_limit: Math.max(0, limit - pending.length),
      });
      // Un fallo acá no tumba el barrido: las otras puertas ya llenaron su parte
      // y la siguiente pasada lo reintenta. Pero deja rastro — un desfase que no
      // se detecta es una etapa vieja en pantalla, y eso no puede ser silencioso.
      if (error) {
        // Se guarda para que SUBA al informe del cron. El `console.error` se
        // queda como mínimo, pero no es el rastro que alguien va a mirar.
        staleDoorError ??= error.message;
        console.error(`order_master: puerta del desfase — ${error.message}`);
        continue;
      }
      for (const row of (data ?? []) as { order_id: string }[]) {
        if (seenPending.has(row.order_id) || pending.length >= limit) continue;
        pending.push(row.order_id);
        seenPending.add(row.order_id);
      }
    }
  }

  // Una fase nueva puede cambiar el resultado aun cuando ninguna fuente del
  // pedido haya sido tocada. Recalcula por tandas las filas de versiones
  // anteriores; al escribir la versión vigente dejan de aparecer en el
  // siguiente cron. Así el histórico completo converge sin exponer secretos en
  // un backfill local ni bloquear una sincronización normal.
  // Había aquí una consulta por `macro_version is null` que no podía devolver
  // nada: la columna es NOT NULL en la base. Se quita en vez de dejarla como
  // adorno — una puerta que no abre es peor que no tenerla, porque se cuenta
  // como cobertura cuando se revisa por qué un pedido no se recalculó.
  const remaining = Math.min(VERSION_RECONCILE_PAGE, Math.max(0, limit - pending.length));
  if (remaining > 0) {
    const staleIds: string[] = [];
    {
      // Con una subida acotada (`NARROW_VERSION_BUMP`), una sola consulta igual
      // que la de siempre: la misma tabla, el mismo recorrido, otro filtro.
      const narrow = narrowVersionFilter(MOM_RESOLUTION_VERSION);
      const base = admin.from("order_master").select("order_id").in("store_id", storeIds as string[]);
      const { data: oldVersion } = await (narrow
        ? base.or(narrow)
        : base.neq("macro_version", MOM_RESOLUTION_VERSION)
      ).limit(remaining);
      staleIds.push(...((oldVersion ?? []) as { order_id: string }[]).map((row) => row.order_id));
    }
    const seen = new Set(pending);
    for (const id of staleIds) {
      if (!seen.has(id)) {
        pending.push(id);
        seen.add(id);
      }
    }
  }
  // QUINTA PUERTA: la ventana de recuperación vence SOLA.
  //
  // Las otras cuatro se disparan porque algo se escribió —un pedido nuevo, una
  // guía tocada, una versión nueva—. El paso de «En gestión Reproprovincia» a
  // «Recuperación vencida» no escribe nada: solo pasa el tiempo. Medido al
  // cuadrar Envíos con el Master (10-09-2026): #AUR174406 con la ventana
  // vencida a las 23:14 seguía en gestión a la mañana siguiente, porque nada lo
  // había tocado. `macro_since` es justo el cierre que ancla la ventana (el
  // resolvedor lo escribe así), de modo que «vencido» es `macro_since` anterior
  // a hoy menos la ventana de SU tienda. Recalcular es idempotente: si la
  // tienda tiene una ventana más larga que la que se usó, la fila vuelve igual.
  //
  // Tanders tiene su propia ventana (`TANDERS_RECOVERY_DAYS`), así que se busca
  // aparte: con el corte de la tienda, sus filas entre los 30 y los 65 días se
  // recalcularían en cada pasada sin cambiar nada, ocupando el cupo del barrido.
  // Lima también tiene la suya (`LIMA_RECOVERY_DAYS`, 03-11-2026): «Por
  // reprogramar Lima» se corta con ella y «En gestión Reproprovincia» con la de
  // la tienda.
  if (pending.length < limit) {
    const { data: storeRows } = await admin
      .from("stores")
      .select("id,return_recovery_max_days")
      .in("id", storeIds as string[]);
    const seenVencidas = new Set(pending);
    const tandersCutoff = new Date(Date.now() - TANDERS_RECOVERY_DAYS * 86_400_000).toISOString();
    const limaCutoff = new Date(Date.now() - LIMA_RECOVERY_DAYS * 86_400_000).toISOString();
    for (const store of (storeRows ?? []) as { id: string; return_recovery_max_days: number | null }[]) {
      const windowDays = store.return_recovery_max_days ?? RECOVERY_DEFAULT_MAX_DAYS;
      const cutoff = new Date(Date.now() - windowDays * 86_400_000).toISOString();
      for (const [substage, tanders, since] of [
        ["gestion_reproprovincia", false, cutoff],
        ["por_reprogramar_lima", false, limaCutoff],
        ["gestion_reproprovincia", true, tandersCutoff],
        ["por_reprogramar_lima", true, tandersCutoff],
      ] as const) {
        if (pending.length >= limit) break;
        let query = admin
          .from("order_master")
          .select("order_id")
          .eq("store_id", store.id)
          .eq("operational_status", "pendiente_nuevo_courier")
          .eq("macro_substage", substage);
        query = tanders
          ? query.eq("last_courier", "tanders").lt("macro_since", since)
          : query.or("last_courier.is.null,last_courier.neq.tanders").lt("macro_since", since);
        const { data: vencidas } = await query.limit(limit - pending.length);
        for (const row of (vencidas ?? []) as { order_id: string }[]) {
          if (seenVencidas.has(row.order_id) || pending.length >= limit) continue;
          pending.push(row.order_id);
          seenVencidas.add(row.order_id);
        }
      }
    }
  }
  if (!pending.length) return { requested: 0, written: 0 };
  // Por tandas y sin abortar: el barrido es justamente lo que tiene que seguir
  // funcionando cuando un pedido concreto revienta, y hasta ahora un solo fallo
  // dejaba sin recalcular a los otros 999 de la pasada.
  const done = await recomputeInBatches(
    pending,
    async (batch) => (await recomputeOrderMaster(admin, batch)).written,
    { deadline: opts.deadline },
  );
  const trace = describeRecompute({
    requested: done.requested,
    written: done.written,
    error: done.error,
  });
  if (trace) console.error(trace);
  return {
    requested: pending.length,
    written: done.written,
    failed: done.failed,
    deferred: done.deferred,
    staleDoorError,
  };
}
