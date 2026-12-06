// Filtros y orden del listado del Master. Puro + testeado, igual que
// lib/shipment-sort.ts: el board de React solo compone estado; la decisión de
// qué fila entra y en qué orden vive aquí, donde se puede probar.
//
// Todos los filtros son combinables (§13) y los de dimensión (tienda, estado,
// courier, región, provincia, distrito, modalidad) son multi-selección:
// un conjunto VACÍO significa "todas", nunca "ninguna".

import type { OrderMasterRow } from "@/lib/types";
import { confirmationQueueBucket, limaDayKey } from "@/lib/order-confirmation";
import type { AgencyPaymentWindow } from "@/lib/agency-payment-cohort";
import type { LimaDeliveryListFilter } from "@/lib/lima-delivery";
import { scheduledWithoutLocation } from "@/lib/dispatch-date";

export interface MasterFilters {
  /** Pending balance in the Shalom/Olva shipment cohort selected in Consolidado. */
  agencyUnpaid?: AgencyPaymentWindow | null;
  agencyPaymentView?: "all" | "complete" | "collect" | "validate" | "review";
  historicalPaid?: boolean;
  /**
   * Los pedidos de un resultado de «Entrega Lima» (MOM §17.1.1): los de Lima
   * despachados en esos días que hoy están entregados, anulados, devueltos o
   * en proceso. Lo ponen los enlaces del panel; la lista sale de
   * `order_master_lima_delivery` (0365).
   */
  limaDelivery?: LimaDeliveryListFilter | null;
  stores: Set<string>;
  generalStatuses: Set<string>;
  operationalStatuses: Set<string>;
  couriers: Set<string>;
  /**
   * Verificación de la constancia de cobro del courier: `validado`,
   * `rechazado`, `pendiente`, `revisado`, y `sin` para los pedidos cuyo
   * courier no sube constancia por guía.
   *
   * `sin` existe para que el filtro no mienta: sin él, pedir «validado» sacaría
   * de la lista todo lo que no es Tanders y parecería que nada más está
   * cobrado, cuando lo que pasa es que esos couriers se liquidan de otra forma
   * (rider_settlements) y esta columna nunca se les escribe.
   */
  paymentChecks: Set<string>;
  /** Estado del pago del pedido, agrupado para la operación. Vacío = todos. */
  paymentStates: Set<string>;
  shippingModes: Set<string>;
  regions: Set<string>;
  provinces: Set<string>;
  districts: Set<string>;
  coverages: Set<string>;
  /**
   * Disponibilidad Swayp del pedido (`order_master.swayp_availability`): ok,
   * sin_stock, sin_cobertura. La misma pregunta que el filtro «Swayp» de Repro
   * Provincia, sobre pedidos en vez de guías.
   */
  swaypAvailability: Set<string>;
  /** Canal de venta (lib/sales-channel.ts). Vacío = no filtra. */
  salesChannels: Set<string>;
  /** «Salió con» (lib/dispatched-with.ts): basta con uno. Vacío = no filtra. */
  dispatchedWith: Set<string>;
  /**
   * «Producto» (0300, lib/order-product-titles.ts): títulos de producto sin la
   * variante. Basta con que el pedido lleve uno. Vacío = no filtra.
   */
  products: Set<string>;
  /** «Programar envío» (lib/dispatch-date.ts): «» = no filtra. */
  dispatchDate: DispatchDateFilter;
  /** YYYY-MM-DD; extremos inclusive, vacío = sin límite. */
  createdFrom: string;
  createdTo: string;
  dispatchedFrom: string;
  dispatchedTo: string;
  movementFrom: string;
  movementTo: string;
  deliveredFrom: string;
  deliveredTo: string;
  withComments: boolean;
  /** Sin movimientos en los últimos `staleDays` días. 0 = filtro apagado. */
  staleDays: number;
  multiCourier: boolean;
  /** Intentos de entrega: 0, 1, 2 o 3 exactos; `ATTEMPTS_OR_MORE` es «4 a
   *  más». `null` = filtro apagado. Reemplaza a «Más de un intento» (15-10-2026). */
  attempts: number | null;
  /** Sub-estados del flujo de agencia (§10). Vacío = no filtra. */
  pickupStates: Set<string>;
  /** Solo pedidos en agencia con el plazo de recojo a punto de vencer. */
  expiringSoon: boolean;
  /**
   * «Comprobante por validar» (MOM §16.1): la clienta ya mandó su pago y espera
   * a que alguien lo valide o lo rechace. Viaja por la URL como `pv=1`.
   */
  pendingVoucher: boolean;
  /**
   * Los pedidos que ese filtro trae, RESUELTOS EN EL SERVIDOR antes de consultar
   * (lib/pending-voucher-access.ts). No viaja por la URL: es una lectura en vivo
   * de `order_payments`, no una columna del Master. Sin resolver (o con la
   * lectura caída) el filtro no trae ningún pedido, nunca todos.
   */
  pendingVoucherOrderIds?: readonly string[] | null;
  /**
   * «Pagado sin aviso» (MOM §12): en la agencia, con el plazo por vencer o
   * vencido, ya pagado y sin ningún aviso de llegada enviado. Viaja por la URL
   * como `pa=1`.
   */
  paidUnnotified: boolean;
  /** Los pedidos que trae, resueltos en el servidor como los de `pendingVoucher`
   *  (lib/agency-pickup-alert-access.ts). Sin resolver, ninguno. */
  paidUnnotifiedOrderIds?: readonly string[] | null;
  /**
   * «Programado sin ubicación» (MOM §6.2, owner 30-10-2026): con envío
   * programado —hoy, vencido o a futuro— y la cobertura «Por revisar» sin
   * región, distrito o dirección. Son columnas del Master, así que se filtra
   * en la base sin resolver nada antes. Viaja por la URL como `su=1`.
   */
  scheduledNoLocation: boolean;
  /** Búsqueda libre sobre código, cliente, teléfono y guía. */
  search: string;
  /** Cola de Volver a contactar: vencido | hoy | proximo. */
  confirmationDue: "" | "vencido" | "hoy" | "proximo";
  /**
   * Días distintos con gestión (`confirmation_day_count`), como cadenas «0»…«7».
   *
   * Sirve para atacar por profundidad de gestión: los de 1 día son los que
   * todavía no se han trabajado y los de 4+ son los que llevan media escalera
   * gastada sin cerrar. Son dos colas distintas y antes no había forma de
   * separarlas — la columna se veía pero no se podía filtrar por ella.
   */
  managementDays: Set<string>;
}

/**
 * La escalera de gestión, de 0 a 7 días distintos con llamada.
 *
 * Es una lista FIJA, no una faceta, por el mismo motivo que «Cobro del
 * courier»: que hoy no haya ningún pedido en «6/7 días» es justo lo que uno
 * quiere poder comprobar. Medido el 15-09-2026 en «Por confirmar»: 0→5, 1→137,
 * 2→139, 3→75, 4→7 y nadie más arriba.
 */
export const MANAGEMENT_DAY_STEPS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

/** El denominador que se enseña junto al paso: «3/7 días». */
export const MANAGEMENT_DAYS_TOTAL = 7;

/**
 * Caracteres mínimos para que el buscador del Master busque.
 *
 * Tres, porque es lo que necesitan los índices trigram de la búsqueda (0069,
 * 0204): con menos no hay trigrama que buscar y la base recorre la tabla
 * entera para devolver miles de filas que nadie va a leer. Ningún código de
 * pedido, guía o teléfono se identifica con dos letras.
 */
export const MASTER_SEARCH_MIN_CHARS = 3;

/**
 * El término de búsqueda normalizado, o `""` si no alcanza para buscar.
 *
 * Vive aquí, y no en el servidor, porque lo miran los DOS lados: el servidor
 * decide con esto si la búsqueda ignora la pestaña, y la pantalla, si enseña
 * «Resultados de búsqueda». Si cada uno normalizara por su cuenta, un día
 * dejarían de coincidir — el `#` que se pega desde WhatsApp es justo eso.
 */
export function masterSearchTerm(f: Pick<MasterFilters, "search">): string {
  const term = f.search.trim().replace(/^#/, "").trim();
  return term.length >= MASTER_SEARCH_MIN_CHARS ? term : "";
}

/** Etiqueta del paso, la MISMA que pinta la columna Gestión de la tabla. */
export function managementDayLabel(step: number | string): string {
  return `${step}/${MANAGEMENT_DAYS_TOTAL} días`;
}

export function emptyFilters(): MasterFilters {
  return {
    stores: new Set(),
    generalStatuses: new Set(),
    operationalStatuses: new Set(),
    couriers: new Set(),
    paymentChecks: new Set(),
    paymentStates: new Set(),
    shippingModes: new Set(),
    regions: new Set(),
    provinces: new Set(),
    districts: new Set(),
    coverages: new Set(),
    swaypAvailability: new Set(),
    salesChannels: new Set(),
    dispatchedWith: new Set(),
    products: new Set(),
    dispatchDate: "",
    createdFrom: "",
    createdTo: "",
    dispatchedFrom: "",
    dispatchedTo: "",
    movementFrom: "",
    movementTo: "",
    deliveredFrom: "",
    deliveredTo: "",
    withComments: false,
    staleDays: 0,
    multiCourier: false,
    attempts: null,
    pickupStates: new Set(),
    expiringSoon: false,
    pendingVoucher: false,
    paidUnnotified: false,
    scheduledNoLocation: false,
    agencyUnpaid: null,
    agencyPaymentView: "collect",
    historicalPaid: false,
    limaDelivery: null,
    search: "",
    confirmationDue: "",
    managementDays: new Set(),
  };
}

/** El filtro de «Programar envío»: con fecha a futuro, sale hoy, su día pasó, o sin fecha. */
export type DispatchDateFilter = "" | "programado" | "hoy" | "vencido" | "sin";
export const DISPATCH_DATE_FILTERS: readonly Exclude<DispatchDateFilter, "">[] = ["programado", "hoy", "vencido", "sin"];

/** ¿Cumple el filtro de envío programado? `today` es hoy en Lima (YYYY-MM-DD). Pura. */
export function matchesDispatchDate(date: string | null, filter: DispatchDateFilter, today: string): boolean {
  if (!filter) return true;
  if (filter === "sin") return !date;
  if (!date) return false;
  if (filter === "programado") return date > today;
  if (filter === "hoy") return date === today;
  return date < today;
}

/** El último valor del filtro de intentos: «4 a más». */
export const ATTEMPTS_OR_MORE = 4;

/** ¿Cumple el filtro de intentos? 0-3 exactos, 4 = cuatro o más, null = todos. Pura. */
export function matchesAttempts(count: number, filter: number | null): boolean {
  if (filter === null) return true;
  return filter >= ATTEMPTS_OR_MORE ? count >= ATTEMPTS_OR_MORE : count === filter;
}

/** ¿Hay algún filtro activo? Para poder ofrecer "limpiar filtros". */
export function hasActiveFilters(f: MasterFilters): boolean {
  return (
    Boolean(f.agencyUnpaid) || !!f.historicalPaid || Boolean(f.limaDelivery) ||
    f.stores.size > 0 ||
    f.generalStatuses.size > 0 ||
    f.operationalStatuses.size > 0 ||
    f.couriers.size > 0 ||
    f.paymentChecks.size > 0 ||
    f.paymentStates.size > 0 ||
    f.shippingModes.size > 0 ||
    f.regions.size > 0 ||
    f.provinces.size > 0 ||
    f.districts.size > 0 ||
    f.coverages.size > 0 ||
    f.swaypAvailability.size > 0 ||
    f.salesChannels.size > 0 ||
    f.dispatchedWith.size > 0 ||
    f.products.size > 0 ||
    Boolean(f.dispatchDate) ||
    Boolean(f.createdFrom || f.createdTo) ||
    Boolean(f.dispatchedFrom || f.dispatchedTo) ||
    Boolean(f.movementFrom || f.movementTo) ||
    Boolean(f.deliveredFrom || f.deliveredTo) ||
    f.withComments ||
    f.staleDays > 0 ||
    f.multiCourier ||
    f.attempts !== null ||
    f.pickupStates.size > 0 ||
    f.expiringSoon ||
    f.pendingVoucher ||
    f.paidUnnotified ||
    f.scheduledNoLocation ||
    f.search.trim().length > 0
    || Boolean(f.confirmationDue)
    || f.managementDays.size > 0
  );
}

/** Margen con el que un recojo se considera "próximo a vencer": 3 días. */
export const EXPIRING_WINDOW_MS = 3 * 86_400_000;

/**
 * Sub-estados en los que el paquete SIGUE ESPERANDO en la agencia y, por
 * tanto, puede vencer. Un pedido ya recogido, entregado o devuelto conserva su
 * `agency_expires_at` —es un hecho, no se borra— pero ya no tiene nada que
 * vencer. Se vio con Olva (#KP134959, 25-09-2026): el rastreo fija la fecha
 * al llegar a la oficina y la deja puesta al entregar, y el pedido salía en
 * «Próximos a vencer» con el drawer diciendo «Entregado».
 */
const AWAITING_PICKUP_STATES = new Set([
  "disponible_para_recojo",
  "cliente_notificado",
  "pendiente_de_recojo",
  "proximo_a_vencer",
]);

/** ¿Puede vencer todavía? Solo si sigue esperando en la agencia. Pura. */
export function canStillExpire(row: Pick<OrderMasterRow, "pickup_state" | "agency_expires_at">): boolean {
  return Boolean(row.agency_expires_at) && AWAITING_PICKUP_STATES.has(row.pickup_state ?? "");
}

/** Valor con el que se pide «sin verificación de cobro» (la columna en null). */
export const PAYMENT_CHECK_NONE = "sin";

/**
 * Las opciones del filtro «Swayp», con el mismo texto que el de Repro
 * Provincia. Viven acá y no en lib/master-swayp-availability.ts porque esa
 * escribe en la base y la pantalla no debe arrastrarla al navegador.
 */
export const SWAYP_AVAILABILITY_OPTIONS: { value: "ok" | "sin_stock" | "sin_cobertura"; label: string }[] = [
  { value: "ok", label: "Swayp ok · con stock" },
  { value: "sin_stock", label: "Sin stock Swayp" },
  { value: "sin_cobertura", label: "Fuera de cobertura" },
];

/** Las opciones del filtro, en el orden en que se enseñan. */
export const PAYMENT_CHECK_OPTIONS: { value: string; label: string }[] = [
  { value: "validado", label: "Cobro validado" },
  { value: "rechazado", label: "Cobro rechazado" },
  { value: "pendiente", label: "Cobro sin verificar aún" },
  { value: "revisado", label: "Revisado a mano" },
  { value: PAYMENT_CHECK_NONE, label: "Courier sin constancia por guía" },
];

export const PAYMENT_STATUS_OPTIONS = [
  { value: "pago_completo", label: "Pago completo" },
  { value: "pendiente_validacion", label: "Pago pendiente de validar" },
  { value: "pago_parcial", label: "Pago parcial" },
  { value: "sin_pago", label: "Sin pago registrado" },
] as const;

// `payment_state` ya incluye el prepago web confirmado. Un posible duplicado
// sigue pendiente de revisión; nunca equivale a un pago confirmado.
const PAYMENT_STATUS_GROUPS: Readonly<Record<string, readonly (string | null)[]>> = {
  pago_completo: ["pago_completo"],
  pendiente_validacion: ["adelanto_cargado", "diferencia_cargada", "pago_total_cargado", "posible_duplicado"],
  pago_parcial: ["adelanto_validado"],
  // NULL significa que el Master no tiene señales de pago registradas. No
  // afirma que el cliente deba dinero ni que un courier no lo haya cobrado.
  sin_pago: ["sin_pago", null],
};

/** El MISMO agrupamiento para el listado en memoria y la consulta del servidor. */
export function paymentStatesForFilter(selected: ReadonlySet<string>): (string | null)[] {
  return [...new Set([...selected].flatMap((value) =>
    Object.hasOwn(PAYMENT_STATUS_GROUPS, value) ? (PAYMENT_STATUS_GROUPS[value] ?? []) : [],
  ))];
}

/** Un conjunto vacío no filtra; si no, la fila debe pertenecer al conjunto. */
function inSet(set: Set<string>, value: string | null | undefined): boolean {
  if (!set.size) return true;
  return value != null && set.has(value);
}

/** Rango de fechas sobre un timestamp ISO, comparando por día calendario. */
/**
 * El día en Lima (owner, 17-11-2026): un pedido creado a las 20:00 de Lima es el
 * día siguiente en UTC y caía fuera de «Creación: hoy». Una fecha sola
 * (`YYYY-MM-DD`) ya es un día y se deja igual. Pura.
 */
export function masterFilterDay(iso: string): string {
  return iso.length <= 10 ? iso : limaDayKey(iso) || iso.slice(0, 10);
}

function inDateRange(iso: string | null | undefined, from: string, to: string): boolean {
  if (!from && !to) return true;
  if (!iso) return false;
  const day = masterFilterDay(iso);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

/** Normaliza para la búsqueda libre: minúsculas y sin el `#` del código. */
function haystack(row: OrderMasterRow): string {
  return [row.order_name, row.customer_name, row.customer_phone, row.guide_code]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function matchesFilters(
  row: OrderMasterRow,
  f: MasterFilters,
  now: string = new Date().toISOString(),
): boolean {
  if (!inSet(f.stores, row.store_id)) return false;
  if (!inSet(f.generalStatuses, row.general_status)) return false;
  if (!inSet(f.operationalStatuses, row.operational_status)) return false;
  if (!inSet(f.shippingModes, row.shipping_mode)) return false;
  const paymentStates = paymentStatesForFilter(f.paymentStates);
  if (paymentStates.length && !paymentStates.includes(row.payment_state ?? null)) return false;
  if (!inSet(f.regions, row.region)) return false;
  if (!inSet(f.provinces, row.province)) return false;
  if (!inSet(f.districts, row.district)) return false;
  if (!inSet(f.coverages, row.coverage)) return false;
  if (!inSet(f.swaypAvailability, row.swayp_availability)) return false;
  if (!inSet(f.salesChannels, row.sales_channel)) return false;
  if (f.dispatchedWith.size && !(row.dispatched_with ?? []).some((code) => f.dispatchedWith.has(code))) return false;
  // «Producto» (0300): basta con uno, como en la base (`&&`).
  if (f.products.size && !(row.product_titles ?? []).some((title) => f.products.has(title))) return false;
  if (!matchesDispatchDate(row.dispatch_scheduled_on ?? null, f.dispatchDate, limaDayKey(now))) return false;

  // El filtro de courier mira el actual Y el último: buscar "los pedidos que
  // tocó Fenix" no debe perder los que ya pasaron a otra guía.
  if (f.couriers.size) {
    const matches =
      (row.current_courier != null && f.couriers.has(row.current_courier)) ||
      (row.last_courier != null && f.couriers.has(row.last_courier));
    if (!matches) return false;
  }

  // `sin` (= la columna en null) es una opción como las demás: un courier que
  // no sube constancia por guía no es «no cobrado», es «por otra vía».
  if (f.paymentChecks.size) {
    const value = row.payment_check_state ?? PAYMENT_CHECK_NONE;
    if (!f.paymentChecks.has(value)) return false;
  }

  if (!inDateRange(row.order_created_at, f.createdFrom, f.createdTo)) return false;
  if (!inDateRange(row.dispatched_at, f.dispatchedFrom, f.dispatchedTo)) return false;
  if (!inDateRange(row.last_movement_at, f.movementFrom, f.movementTo)) return false;
  if (!inDateRange(row.delivered_at, f.deliveredFrom, f.deliveredTo)) return false;

  if (f.withComments && row.comment_count <= 0) return false;
  if (f.multiCourier && row.courier_count <= 1) return false;
  if (!matchesAttempts(row.attempt_count, f.attempts)) return false;

  if (!inSet(f.pickupStates, row.pickup_state)) return false;

  if (f.expiringSoon) {
    // "Próximo a vencer" es lo que hay que trabajar HOY para que el paquete no
    // se devuelva: se incluye tanto lo que vence pronto como lo ya vencido —
    // y solo lo que sigue en la agencia (ver `canStillExpire`).
    if (!canStillExpire(row)) return false;
    const left = Date.parse(row.agency_expires_at!) - Date.parse(now);
    if (!Number.isFinite(left) || left > EXPIRING_WINDOW_MS) return false;
  }

  // Lo trae la fila ya decorada (lib/pending-voucher.ts, `withPendingVouchers`).
  if (f.pendingVoucher && !row.pending_voucher) return false;
  // Igual: lo trae la fila decorada (lib/agency-pickup-alert.ts).
  if (f.paidUnnotified && !row.paid_unnotified) return false;
  // «Programado sin ubicación» (MOM §6.2): la misma regla que la base.
  if (f.scheduledNoLocation && !(row.scheduled_no_location ?? scheduledWithoutLocation(row))) return false;

  if (f.staleDays > 0) {
    // "Sin movimientos recientes": un pedido que nunca se movió también cuenta —
    // es justamente el que nadie está mirando.
    const cutoff = Date.parse(now) - f.staleDays * 86_400_000;
    const last = row.last_movement_at ? Date.parse(row.last_movement_at) : null;
    if (last !== null && Number.isFinite(last) && last > cutoff) return false;
  }

  // La columna pinta `confirmation_day_count ?? 0`, así que el filtro tiene que
  // leer lo mismo: un pedido sin gestiones se ve como «0/7 días» y pedir el 0
  // tiene que traerlo, no dejarlo fuera por ser nulo.
  if (!inSet(f.managementDays, String(row.confirmation_day_count ?? 0))) return false;

  const q = f.search.trim().toLowerCase().replace(/^#/, "");
  if (q && !haystack(row).includes(q)) return false;

  if (f.confirmationDue) {
    // La cola de «Fecha pactada» es de Por confirmar. Fuera de esa etapa el
    // filtro no casa con nada, y no es un detalle: `cq` sobrevive al cambio de
    // pestaña, y desde que «sin ninguna fecha» significa Hoy, sin esta guarda
    // «Hoy» en «Todos» traería cada pedido entregado o anulado de la base.
    if (row.macro_stage !== "por_confirmar") return false;
    // Una sola definición de la cola, compartida con el drawer y con la consulta
    // del servidor: `confirmationQueueBucket` decide quién manda entre la fecha
    // pactada, el recordatorio de dos horas y el ciclo automático.
    const bucket = confirmationQueueBucket(
      {
        nextContactOn: row.confirmation_next_contact_on,
        cycleDueOn: row.confirmation_cycle_due_on,
        reminderDueAt: row.confirmation_reminder_due_at,
      },
      now,
    );
    if (bucket !== f.confirmationDue) return false;
  }

  return true;
}

export function applyFilters(
  rows: readonly OrderMasterRow[],
  f: MasterFilters,
  now?: string,
): OrderMasterRow[] {
  return rows.filter((r) => matchesFilters(r, f, now));
}

export type MasterSortKey =
  | "created"
  | "movement"
  | "status_age"
  | "attempts"
  | "couriers"
  | "total";

/**
 * Orden del listado. El Master abre por "fecha de creación", que deja el
 * correlativo corrido; "último movimiento" está a un clic para detectar lo que
 * se quedó quieto. Los nulos van siempre al final: un pedido sin fecha no debe
 * encabezar la tabla por accidente.
 */
export function sortRows(
  rows: readonly OrderMasterRow[],
  key: MasterSortKey,
  direction: "asc" | "desc" = "desc",
): OrderMasterRow[] {
  const dir = direction === "asc" ? 1 : -1;
  const value = (r: OrderMasterRow): number | null => {
    switch (key) {
      case "created":
        return r.order_created_at ? Date.parse(r.order_created_at) : null;
      case "movement":
        return r.last_movement_at ? Date.parse(r.last_movement_at) : null;
      case "status_age":
        return r.status_since ? Date.parse(r.status_since) : null;
      case "attempts":
        return r.attempt_count;
      case "couriers":
        return r.courier_count;
      case "total":
        return r.order_total;
    }
  };
  return [...rows].sort((a, b) => {
    const av = value(a);
    const bv = value(b);
    if (av === null && bv === null) return 0;
    if (av === null) return 1; // nulos al final, en ambas direcciones
    if (bv === null) return -1;
    return av === bv ? 0 : (av < bv ? -1 : 1) * dir;
  });
}

/** Valores presentes en las filas, para poblar los selectores multi-opción. */
export function facetValues(
  rows: readonly OrderMasterRow[],
  field:
    | "region"
    | "province"
    | "district"
    | "current_courier"
    | "operational_status"
    | "pickup_state"
    | "agency_branch",
): string[] {
  const seen = new Set<string>();
  for (const r of rows) {
    const v = r[field];
    if (typeof v === "string" && v) seen.add(v);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, "es"));
}

/**
 * El recorrido EN CURSO de los envíos por agencia, en orden físico.
 *
 * No lleva total ni estados terminales a propósito: el panel existe para ver lo
 * que todavía pide algo. «Entregados» y «Devueltos» ya no piden nada y solo
 * diluyen a los que sí; el total, con el desglose delante, no añade nada.
 * Tampoco se calculan: eran tres conteos por carga a cambio de nada.
 */
export interface AgencySummary {
  pendienteDeEnvio: number;
  enTransito: number;
  disponibles: number;
  proximosAVencer: number;
  retornoIniciado: number;
}

/**
 * Sub-estados que cuentan como "disponible para recojo" en el resumen.
 *
 * SE EXPORTA PARA QUE NO HAYA DOS LISTAS. El resumen existe dos veces —acá en
 * cliente y en `getAgencySummary` de servidor— y allá se contaba
 * `pickup_state = 'disponible'`, un valor que no existe en el catálogo. No
 * fallaba: devolvía 0, y el panel enseñaba "0 disponibles para recojo" con 49
 * paquetes esperando en destino. Un contador equivocado que no rompe se lee
 * como "no hay nada que hacer".
 */
export const AGENCY_AVAILABLE_STATES = [
  "disponible_para_recojo",
  "pendiente_de_recojo",
] as const;

/**
 * Resumen del seguimiento de agencia (§10). Es la pantalla que evita la
 * devolución: entre el 5 % y el 6 % de estos pedidos termina devuelto por no
 * recogerse a tiempo, y lo que hay que mirar cada día es qué está disponible y
 * qué está a punto de vencer.
 */
/**
 * ¿Hay algo en curso que enseñar? Sustituye al `total`, que se dejó de calcular.
 *
 * No es una suma: «próximos a vencer» se solapa con «disponibles» —un paquete
 * puede estar en los dos—, así que sumarlos daría un número inflado. Acá solo
 * interesa si la tira tiene contenido.
 */
export function agencyHasActivity(s: AgencySummary): boolean {
  return (
    s.pendienteDeEnvio > 0 ||
    s.enTransito > 0 ||
    s.disponibles > 0 ||
    s.proximosAVencer > 0 ||
    s.retornoIniciado > 0
  );
}

export function agencySummary(
  rows: readonly OrderMasterRow[],
  now: string = new Date().toISOString(),
): AgencySummary {
  const nowMs = Date.parse(now);
  let disponibles = 0;
  let proximosAVencer = 0;
  let retornoIniciado = 0;
  let pendienteDeEnvio = 0;
  let enTransito = 0;

  for (const r of rows) {
    const inAgency = Boolean(r.pickup_state) || r.shipping_mode === "agency";
    if (!inAgency) continue;
    if (r.general_status === "devuelto") continue;
    if (r.pickup_state === "retorno_iniciado") retornoIniciado++;
    if (AGENCY_AVAILABLE_STATES.includes(r.pickup_state as (typeof AGENCY_AVAILABLE_STATES)[number])) {
      disponibles++;
    }
    if (r.pickup_state === "pendiente_de_envio") pendienteDeEnvio++;
    if (r.pickup_state === "en_transito") enTransito++;
    if (canStillExpire(r)) {
      const left = Date.parse(r.agency_expires_at!) - nowMs;
      if (Number.isFinite(left) && left <= EXPIRING_WINDOW_MS) proximosAVencer++;
    }
  }
  return { pendienteDeEnvio, enTransito, disponibles, proximosAVencer, retornoIniciado };
}
