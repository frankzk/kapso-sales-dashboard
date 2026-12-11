// «Repartos del día» (10-12-2026, MOM §17.1.2): qué salió un día y cómo
// terminó, en Lima, Provincia y Agencia, y lo que pasó ese día con todas las
// salidas. Solo lee: no crea estados; clasifica con los que ya tiene cada guía.
//
// DOS VISTAS (owner, 10-12-2026: «las dos, en pestañas»):
//
//   - «Salieron»: las salidas cuya señal de despacho cae ese día
//     (`dispatchSignalAt`, la misma de «Entrega Lima» y del resumen del owner)
//     y en qué quedó cada una HOY. No la mueve una carga atrasada: el 09-12-2026
//     Tanders cargó 599 entregas de salidas de septiembre y este día no cambió.
//   - «Movimientos»: lo que se registró ese día con cualquier salida —entregas,
//     novedades, devoluciones y cierres sin entrega—. Una carga atrasada sí
//     suma aquí, y se dice: la entrega de una salida de hace más de
//     `LATE_LOAD_DAYS` días va marcada como «carga atrasada».
//
// La unidad es la SALIDA (`shipments`), no el pedido: un reintento es otra
// salida, que sale otro día. Una salida sin courier («por definir») no cuenta:
// todavía no salió con nadie. Todo es puro y en hora de Lima (UTC−5, sin
// horario de verano).

import { dispatchSignalAt } from "@/lib/mom-owner-summary";
import { aliclikChainReason, gfCourierChainReason } from "@/lib/lima-retry-chain";
import { courierDisplayName } from "@/lib/dispatched-with";

/** En qué quedó una salida. El orden es el de la barra apilada. */
export const REPARTO_OUTCOMES = ["entregado", "en_agencia", "en_ruta", "novedad", "devuelto", "anulado"] as const;
export type RepartoOutcome = (typeof REPARTO_OUTCOMES)[number];

export type RepartoView = "salieron" | "movimientos";

/** Las etiquetas de cada vista: en «Salieron» son estados; en «Movimientos», hechos del día. */
export const REPARTO_OUTCOME_LABEL: Record<RepartoView, Record<RepartoOutcome, string>> = {
  salieron: {
    entregado: "Entregadas",
    en_agencia: "En agencia",
    en_ruta: "En camino",
    novedad: "Con novedad",
    devuelto: "Devueltas",
    anulado: "Cerradas sin entrega",
  },
  movimientos: {
    entregado: "Entregas",
    en_agencia: "En agencia",
    en_ruta: "En camino",
    novedad: "Novedades",
    devuelto: "Devoluciones",
    anulado: "Cierres sin entrega",
  },
};

/** Qué quiere decir cada una, para el `title` y el lector de pantalla. */
export const REPARTO_OUTCOME_HELP: Record<RepartoView, Record<RepartoOutcome, string>> = {
  salieron: {
    entregado: "El courier la entregó (en Agencia, la clienta la recogió).",
    en_agencia: "Llegó a la agencia y espera que la clienta la recoja.",
    en_ruta: "Sigue con el courier, sin entrega ni novedad todavía.",
    novedad: "El courier reportó una visita fallida y la guía sigue viva.",
    devuelto: "Volvió o está volviendo a la oficina.",
    anulado: "El courier cerró la guía sin entregarla.",
  },
  movimientos: {
    entregado: "Salidas que se entregaron este día, salieran cuando salieran.",
    en_agencia: "",
    en_ruta: "",
    novedad: "Salidas con novedad cuyo último reporte del courier fue este día.",
    devuelto: "Salidas que volvieron a la oficina este día.",
    anulado: "Guías que el courier cerró sin entrega este día.",
  },
};

/** Las coberturas del MOM (`order_master.coverage`) en el orden del tablero. */
export const REPARTO_COVERAGES = ["lima", "provincia_cod", "agencia", "por_revisar", "sin_cobertura"] as const;
export type RepartoCoverage = (typeof REPARTO_COVERAGES)[number];

export const REPARTO_COVERAGE_LABEL: Record<RepartoCoverage, string> = {
  lima: "Lima",
  provincia_cod: "Provincia",
  agencia: "Agencia",
  por_revisar: "Por revisar",
  sin_cobertura: "Sin cobertura",
};

/**
 * Una entrega de una salida de hace más de estos días se marca «carga
 * atrasada» en «Movimientos»: el courier la reportó tarde (o se cargó su
 * Excel), no se entregó hoy.
 */
export const LATE_LOAD_DAYS = 15;

/** Lo que el tablero lee de cada salida (`shipments`). */
export interface RepartoShipment {
  id: string;
  orderId: string | null;
  courier: string | null;
  deliveryStatus: string | null;
  reportedStatus: string | null;
  aliclikSubStatus?: string | null;
  swaypState?: number | null;
  pickupState?: string | null;
  custodyState?: string | null;
  outputCode?: string | null;
  guideCode?: string | null;
  dispatchedAt: string | null;
  custodyTransferredAt: string | null;
  readyAt: string | null;
  createdAt: string | null;
  closedAt: string | null;
  returnedAt: string | null;
  lastReportAt: string | null;
  /**
   * Lo que el courier dijo de cada intento de ESTA guía (`order_events`
   * `courier_status` con su `guide_code`): entregado, visita fallida o
   * reprogramado, con su hora. Aliclik vuelve su estado a `PENDING_DELIVERY`
   * al día siguiente de un «no contesta» o un «reprogramado» (#KP209625,
   * 10-12-2026): solo el historial lo recuerda.
   */
  attempts?: readonly RepartoAttempt[];
  /**
   * El día de entrega que tiene Aliclik para la guía (`shipping.scheduleDate`
   * de su último aviso, día de Lima): su columna «Entrega». Una
   * reprogramación lo mueve (#KP209625: del 10/12 al 17/12).
   */
  scheduledOn?: string | null;
}

/** Un intento de entrega según el courier (`order_events.new_operational`). */
export interface RepartoAttempt {
  at: string;
  kind: RepartoAttemptKind;
  /** La nota del evento: «Aliclik: pendiente · NOT_RESPOND · PICKED · CONFIRMED.». */
  note: string | null;
}

/** Los `new_operational` de `courier_status` que dicen un intento de entrega. */
export const REPARTO_ATTEMPT_KINDS = ["entregado", "intento_de_entrega", "reprogramado"] as const;
export type RepartoAttemptKind = (typeof REPARTO_ATTEMPT_KINDS)[number];

/** Lo que el tablero lee del pedido (`order_master`). */
export interface RepartoOrder {
  orderId: string;
  orderName: string | null;
  customerName: string | null;
  coverage: string | null;
  district: string | null;
  province: string | null;
  /**
   * Cuándo el pedido quedó entregado y con qué courier (`order_master`). Es
   * la hora de la entrega de las guías que no escriben su cierre (`closed_at`):
   * Tanders y Shalom.
   */
  deliveredAt?: string | null;
  deliveredCourier?: string | null;
}

// ---------------------------------------------------------------------------
// Días de Lima

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isRepartoDay(value: string | null | undefined): value is string {
  if (!value || !DAY_RE.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** El día de Lima de un instante (`YYYY-MM-DD`). */
export function limaDayOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Date(ms - 5 * 3600_000).toISOString().slice(0, 10);
}

export function shiftRepartoDay(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** Desde y hasta (exclusivo) de un día de Lima, en UTC (Lima es UTC−5 todo el año). */
export function repartoDayBounds(day: string): { startIso: string; endIso: string } {
  return { startIso: `${day}T05:00:00.000Z`, endIso: `${shiftRepartoDay(day, 1)}T05:00:00.000Z` };
}

/** «miércoles 9 de diciembre». */
export function repartoDayLabel(day: string): string {
  return new Intl.DateTimeFormat("es-PE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

/** «09:42», hora de Lima. */
export function limaClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat("es-PE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Lima" }).format(new Date(ms));
}

// ---------------------------------------------------------------------------
// Clasificación

const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

/** La salida salió con alguien: tiene courier y no es «por definir». */
export function repartoHasCourier(shipment: Pick<RepartoShipment, "courier">): boolean {
  const courier = norm(shipment.courier);
  return courier !== "" && courier !== "por_definir";
}

/**
 * ¿La caja salió de verdad? La señal de despacho cae al escaneo «listo
 * despacho» cuando el courier no escribe su salida, y ese escaneo no prueba
 * que la caja dejó la empresa: el 09-12-2026 había 55 guías de GF Courier
 * armadas y todavía en la empresa (`custody_state = empresa`, sin
 * `dispatched_at`), y en el mes 328 anuladas sin haber salido. Cuenta como
 * salida lo que tiene su despacho o la custodia entregada, lo entregado, lo
 * devuelto y la caja que ya no está en la empresa. Aliclik ya exige su
 * `dispatched_at`, y en Shalom y Olva la caja va a la agencia al crear la guía
 * (MOM §17.1.1). Pura.
 */
export function repartoLeft(shipment: RepartoShipment): boolean {
  const courier = norm(shipment.courier);
  if (courier === "aliclik") return !!shipment.dispatchedAt;
  if (courier === "shalom" || courier === "olva") return true;
  if (shipment.dispatchedAt || shipment.custodyTransferredAt || shipment.returnedAt) return true;
  if (norm(shipment.deliveryStatus) === "entregado") return true;
  const custody = norm(shipment.custodyState);
  return custody !== "" && custody !== "empresa";
}

/** La señal de despacho de la salida (MOM §17.1.1): la misma que usa «Entrega Lima». */
export function repartoDispatchAt(shipment: RepartoShipment): string | null {
  return dispatchSignalAt({
    id: shipment.id,
    orderId: shipment.orderId,
    courier: shipment.courier,
    dispatchedAt: shipment.dispatchedAt,
    deliveryStatus: shipment.deliveryStatus,
    createdAt: shipment.createdAt,
    readyAt: shipment.readyAt,
    custodyTransferredAt: shipment.custodyTransferredAt,
  });
}

/** `order_master.coverage` en el vocabulario del tablero. */
export function repartoCoverage(value: string | null | undefined): RepartoCoverage {
  const coverage = norm(value);
  return (REPARTO_COVERAGES as readonly string[]).includes(coverage) && coverage !== "sin_cobertura" ? (coverage as RepartoCoverage) : "sin_cobertura";
}

/** La caja vuelve o volvió (MOM §11): el sello de retorno, la custodia o el retorno de la agencia. */
function isReturning(shipment: RepartoShipment): boolean {
  if (shipment.returnedAt) return true;
  if (norm(shipment.deliveryStatus) === "devuelto") return true;
  const custody = norm(shipment.custodyState);
  if (custody === "devuelto" || custody === "retorno") return true;
  const pickup = norm(shipment.pickupState);
  if (pickup === "retorno_iniciado" || pickup === "devuelto_al_origen") return true;
  // Swayp: 8, 9 y 12 son su devolución.
  return shipment.swaypState === 8 || shipment.swaypState === 9 || shipment.swaypState === 12;
}

/** Los estados de la agencia que esperan a la clienta (`OPERATIONAL_STATUSES`, MOM §10). */
const AGENCY_WAITING = new Set(["disponible_para_recojo", "cliente_notificado", "pendiente_de_recojo"]);

/** Los motivos de la cadena en palabras (los de la parada, MOM §29.7). */
const REASON_LABEL: Record<string, string> = {
  no_contesta: "No contesta",
  no_estaba: "No estaba",
  reprogramado: "Reprogramado",
  direccion_errada: "Dirección errada",
  sin_dinero: "Sin dinero",
  rechazado: "Rechazó el pedido",
  pedido_caido: "Se cayó el pedido",
  otro: "Otro motivo",
};
const OTHER_REASON = "Otro motivo";

/** Los estados de Aliclik que dicen una visita fallida con la guía viva. */
const ALICLIK_LIVE_FAILURES = new Set(["REFUSED", "RESCHEDULED", "NOT_RESPOND"]);

/**
 * La novedad de una salida VIVA, en palabras, o null. Lo que ya usa cada
 * courier para su cadena: GF Courier por su `INCIDENT`/`REFUSED`
 * (`gfCourierChainReason`), Aliclik por su estado o su sub estado
 * (`aliclikChainReason`) y Swayp por su estado 6 («Novedad»). Pura.
 */
export function repartoNovelty(shipment: RepartoShipment): string | null {
  const courier = norm(shipment.courier);
  if (courier === "gf_courier") {
    const reason = gfCourierChainReason(shipment.reportedStatus);
    return reason ? (REASON_LABEL[reason] ?? OTHER_REASON) : null;
  }
  if (courier === "aliclik") {
    const status = (shipment.reportedStatus ?? "").split(" · ")[0]?.trim().toUpperCase() ?? "";
    const sub = (shipment.aliclikSubStatus ?? "").trim();
    if (!ALICLIK_LIVE_FAILURES.has(status) && !sub) return null;
    return REASON_LABEL[aliclikChainReason(shipment.reportedStatus, shipment.aliclikSubStatus)] ?? OTHER_REASON;
  }
  if ((courier === "fenix" || courier === "swayp") && shipment.swaypState === 6) {
    const said = (shipment.reportedStatus ?? "").replace(/^Swayp\s*·\s*/i, "").replace(/\s*\(\d+\)\s*$/, "").trim();
    return said || "Novedad de Swayp";
  }
  return null;
}

/** «17/12». */
function shortDay(day: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${m[2]}/${m[1]}` : day;
}

/**
 * El porqué de un intento fallido, en palabras. En Aliclik la nota trae su
 * estado («Aliclik: pendiente · NOT_RESPOND · …»), que se lee con
 * `aliclikChainReason`; un reprogramado dice a qué día, si Aliclik lo sabe.
 * Pura.
 */
export function repartoAttemptReason(attempt: RepartoAttempt, shipment: Pick<RepartoShipment, "scheduledOn">): string {
  const said = /^\s*[^:]+:\s*[^·]*·\s*([A-Z_]+)/.exec(attempt.note ?? "")?.[1] ?? "";
  const reason = said ? (REASON_LABEL[aliclikChainReason(said)] ?? OTHER_REASON) : null;
  const rescheduled = attempt.kind === "reprogramado" || reason === REASON_LABEL.reprogramado;
  if (rescheduled) {
    const day = limaDayOf(attempt.at);
    return shipment.scheduledOn && day && shipment.scheduledOn > day ? `Reprogramado al ${shortDay(shipment.scheduledOn)}` : "Reprogramado";
  }
  return reason && reason !== OTHER_REASON ? reason : "Visita fallida";
}

/** El último intento fallido de la guía, o null. */
function lastFailedAttempt(shipment: RepartoShipment): RepartoAttempt | null {
  let last: RepartoAttempt | null = null;
  for (const attempt of shipment.attempts ?? []) {
    if (attempt.kind === "entregado") continue;
    if (!last || attempt.at > last.at) last = attempt;
  }
  return last;
}

/**
 * En qué quedó una salida, con lo que dice su guía hoy y lo que el courier
 * dijo antes. Pura. El orden manda: lo entregado, lo que vuelve, lo cerrado
 * sin entrega, la novedad (la de su estado o, si la guía sigue viva, el último
 * intento fallido de su historial: un reprogramado de Aliclik que volvió a
 * «PENDING_DELIVERY» no está «en camino»), la espera en agencia y, si nada
 * de eso, en camino.
 */
export function repartoOutcome(shipment: RepartoShipment): { outcome: RepartoOutcome; reason: string | null } {
  const status = norm(shipment.deliveryStatus);
  if (status === "entregado") return { outcome: "entregado", reason: null };
  if (isReturning(shipment)) return { outcome: "devuelto", reason: null };
  if (status === "anulado") return { outcome: "anulado", reason: null };
  const failed = lastFailedAttempt(shipment);
  const novelty = repartoNovelty(shipment);
  if (novelty) {
    // El estado vigente dice la novedad; el historial, si fue reprogramación y a qué día.
    const rescheduled = failed && (failed.kind === "reprogramado" || novelty === REASON_LABEL.reprogramado);
    return { outcome: "novedad", reason: rescheduled ? repartoAttemptReason(failed, shipment) : novelty };
  }
  if (failed) return { outcome: "novedad", reason: repartoAttemptReason(failed, shipment) };
  if (AGENCY_WAITING.has(norm(shipment.pickupState))) return { outcome: "en_agencia", reason: null };
  return { outcome: "en_ruta", reason: null };
}

/**
 * Los días de reparto de una salida (días de Lima). Para casi todos los
 * couriers es el día en que salió (`dispatchSignalAt`): GF Courier reparte el
 * mismo día, y Shalom y Olva van a la agencia. Aliclik no: recoge un día y
 * entrega otro (en Provincia, días después), y reprograma. Sus días son los de
 * sus intentos —entregado, visita fallida o reprogramado, de su historial— y,
 * si la guía sigue viva, el día de entrega que Aliclik le tiene
 * (`scheduledOn`). Sin nada de eso, el día de su cierre o el de su salida.
 * Pura (owner, 11-12-2026: «los de Aliclik los tomas en base a la fecha de
 * despacho y no en base a la fecha de entrega»).
 */
export function repartoDays(shipment: RepartoShipment): string[] {
  const left = limaDayOf(repartoDispatchAt(shipment));
  if (norm(shipment.courier) !== "aliclik") return left ? [left] : [];
  const days = new Set<string>();
  for (const attempt of shipment.attempts ?? []) {
    const day = limaDayOf(attempt.at);
    if (day) days.add(day);
  }
  const status = norm(shipment.deliveryStatus);
  const alive = status !== "entregado" && status !== "anulado" && !isReturning(shipment);
  if (alive && shipment.scheduledOn && isRepartoDay(shipment.scheduledOn)) days.add(shipment.scheduledOn);
  if (!days.size) {
    const closed = (status === "entregado" || status === "anulado") && shipment.dispatchedAt ? limaDayOf(shipment.closedAt) : null;
    const fallback = closed ?? left;
    if (fallback) days.add(fallback);
  }
  return [...days].sort();
}

/**
 * Lo que se registró ESE día con la salida, si algo: una sola cosa por salida,
 * la más final (entrega, devolución, cierre sin entrega, novedad). Pura.
 */
export function repartoDayEvent(
  shipment: RepartoShipment,
  day: string,
  order?: Pick<RepartoOrder, "deliveredAt" | "deliveredCourier"> | null,
): { outcome: RepartoOutcome; at: string; reason: string | null } | null {
  const status = norm(shipment.deliveryStatus);
  if (status === "entregado") {
    // La primera vez que el courier dijo «entregado» (el `closed_at` de Aliclik
    // se corre con cada relectura de una guía ya entregada); si no, el cierre;
    // y Tanders y Shalom, que no escriben `closed_at`, la entrega del pedido con
    // ese courier.
    const firstDelivered = (shipment.attempts ?? []).filter((a) => a.kind === "entregado").map((a) => a.at).sort()[0] ?? null;
    const deliveredAt =
      firstDelivered ??
      shipment.closedAt ??
      (order?.deliveredAt && norm(order.deliveredCourier) === norm(shipment.courier) ? order.deliveredAt : null);
    if (limaDayOf(deliveredAt) === day) return { outcome: "entregado", at: deliveredAt!, reason: null };
  }
  if (limaDayOf(shipment.returnedAt) === day) return { outcome: "devuelto", at: shipment.returnedAt!, reason: null };
  if (status === "anulado" && limaDayOf(shipment.closedAt) === day) {
    // Solo lo que salió: anular una guía que nunca salió no es un reparto.
    const left = repartoDispatchAt(shipment);
    if (repartoLeft(shipment) && left && Date.parse(left) <= Date.parse(shipment.closedAt!)) return { outcome: "anulado", at: shipment.closedAt!, reason: null };
    return null;
  }
  // La novedad del día: un intento fallido que el courier reportó ese día (su
  // historial), y si no hay, la guía viva con novedad reportada ese día.
  const failedThatDay = (shipment.attempts ?? [])
    .filter((a) => a.kind !== "entregado" && limaDayOf(a.at) === day)
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  if (failedThatDay) return { outcome: "novedad", at: failedThatDay.at, reason: repartoAttemptReason(failedThatDay, shipment) };
  if (status !== "entregado" && status !== "anulado" && limaDayOf(shipment.lastReportAt) === day) {
    const novelty = repartoNovelty(shipment);
    if (novelty) return { outcome: "novedad", at: shipment.lastReportAt!, reason: novelty };
  }
  return null;
}

// ---------------------------------------------------------------------------
// El tablero

export type RepartoCounts = Record<RepartoOutcome, number>;

export function emptyRepartoCounts(): RepartoCounts {
  return { entregado: 0, en_agencia: 0, en_ruta: 0, novedad: 0, devuelto: 0, anulado: 0 };
}

/** Una fila de la lista: una salida, con lo que la pantalla enseña. */
export interface RepartoRow {
  id: string;
  orderId: string | null;
  orderName: string;
  customer: string | null;
  place: string | null;
  coverage: RepartoCoverage;
  courier: string;
  courierLabel: string;
  outcome: RepartoOutcome;
  /** El porqué de una novedad, en palabras. */
  reason: string | null;
  /** «Salió» en «Salieron»; la hora del hecho en «Movimientos». */
  at: string | null;
  /** Una entrega de una salida de hace más de `LATE_LOAD_DAYS` días (solo «Movimientos»). */
  late: boolean;
  /** Código de la salida (o la guía), para reconocerla en la lista. */
  code: string | null;
}

export interface RepartoBand {
  coverage: RepartoCoverage | "total";
  label: string;
  total: number;
  counts: RepartoCounts;
}

export interface RepartoCourierLine {
  coverage: RepartoCoverage;
  courier: string;
  label: string;
  total: number;
  counts: RepartoCounts;
}

export interface RepartoViewData {
  /** «Todo el Perú» primero y después cada cobertura con algo. */
  bands: RepartoBand[];
  couriers: RepartoCourierLine[];
  rows: RepartoRow[];
}

export interface RepartosDia {
  day: string;
  today: string;
  salieron: RepartoViewData & {
    /** Cajas con su señal ese día que no salieron (siguen en la empresa o se anularon sin salir). */
    notLeft: number;
  };
  movimientos: RepartoViewData & {
    /** Entregas de salidas de hace más de `LATE_LOAD_DAYS` días, y de qué couriers. */
    lateDeliveries: number;
    lateCouriers: string[];
  };
}

function rowOf(
  shipment: RepartoShipment,
  order: RepartoOrder | undefined,
  outcome: RepartoOutcome,
  reason: string | null,
  at: string | null,
  late: boolean,
): RepartoRow {
  const courier = norm(shipment.courier);
  return {
    id: shipment.id,
    orderId: shipment.orderId,
    orderName: order?.orderName ?? "Pedido sin nombre",
    customer: order?.customerName ?? null,
    place: order?.district || order?.province || null,
    coverage: repartoCoverage(order?.coverage),
    courier,
    courierLabel: courierDisplayName(courier),
    outcome,
    reason,
    at,
    late,
    code: shipment.outputCode || shipment.guideCode || null,
  };
}

/** Bandas y couriers a partir de las filas. Pura. */
export function summarizeRepartoRows(rows: readonly RepartoRow[]): Pick<RepartoViewData, "bands" | "couriers"> {
  const total: RepartoBand = { coverage: "total", label: "Todo el Perú", total: 0, counts: emptyRepartoCounts() };
  const byCoverage = new Map<RepartoCoverage, RepartoBand>();
  const byCourier = new Map<string, RepartoCourierLine>();
  for (const row of rows) {
    total.total += 1;
    total.counts[row.outcome] += 1;
    let band = byCoverage.get(row.coverage);
    if (!band) {
      band = { coverage: row.coverage, label: REPARTO_COVERAGE_LABEL[row.coverage], total: 0, counts: emptyRepartoCounts() };
      byCoverage.set(row.coverage, band);
    }
    band.total += 1;
    band.counts[row.outcome] += 1;
    const key = `${row.coverage}|${row.courier}`;
    let line = byCourier.get(key);
    if (!line) {
      line = { coverage: row.coverage, courier: row.courier, label: row.courierLabel, total: 0, counts: emptyRepartoCounts() };
      byCourier.set(key, line);
    }
    line.total += 1;
    line.counts[row.outcome] += 1;
  }
  const coverageOrder = (c: RepartoCoverage) => REPARTO_COVERAGES.indexOf(c);
  // Lima, Provincia y Agencia siempre (un cero también informa); las demás, si tienen algo.
  const bands = REPARTO_COVERAGES.filter((c) => byCoverage.has(c) || c === "lima" || c === "provincia_cod" || c === "agencia").map(
    (c) => byCoverage.get(c) ?? { coverage: c, label: REPARTO_COVERAGE_LABEL[c], total: 0, counts: emptyRepartoCounts() },
  );
  const couriers = [...byCourier.values()].sort(
    (a, b) => coverageOrder(a.coverage) - coverageOrder(b.coverage) || b.total - a.total || a.label.localeCompare(b.label, "es"),
  );
  return { bands: [total, ...bands], couriers };
}

const OUTCOME_ORDER = (outcome: RepartoOutcome) => REPARTO_OUTCOMES.indexOf(outcome);

/**
 * El tablero de un día. `cohort` son las salidas candidatas a «Salieron»
 * (cualquier señal de despacho en el día: el filtro fino es este) y `events`
 * las candidatas a «Movimientos»; pueden repetirse entre las dos. Pura.
 */
export function buildRepartosDia(input: {
  day: string;
  today: string;
  cohort: readonly RepartoShipment[];
  events: readonly RepartoShipment[];
  orders: ReadonlyMap<string, RepartoOrder>;
}): RepartosDia {
  const { day } = input;
  const seen = new Set<string>();
  const salieronRows: RepartoRow[] = [];
  let notLeft = 0;
  for (const shipment of input.cohort) {
    if (seen.has(shipment.id) || !repartoHasCourier(shipment)) continue;
    if (!repartoDays(shipment).includes(day)) continue;
    seen.add(shipment.id);
    const left = repartoDispatchAt(shipment);
    if (!repartoLeft(shipment)) {
      notLeft += 1;
      continue;
    }
    const { outcome, reason } = repartoOutcome(shipment);
    // La hora del día: la de su intento ese día (Aliclik), si no, la de su salida.
    const attemptThatDay = (shipment.attempts ?? []).filter((a) => limaDayOf(a.at) === day).map((a) => a.at).sort().pop();
    salieronRows.push(rowOf(shipment, shipment.orderId ? input.orders.get(shipment.orderId) : undefined, outcome, reason, attemptThatDay ?? left, false));
  }
  salieronRows.sort((a, b) => OUTCOME_ORDER(a.outcome) - OUTCOME_ORDER(b.outcome) || (a.at ?? "").localeCompare(b.at ?? ""));

  const lateBefore = Date.parse(repartoDayBounds(shiftRepartoDay(day, -LATE_LOAD_DAYS)).startIso);
  const eventSeen = new Set<string>();
  const movimientosRows: RepartoRow[] = [];
  const lateCouriers = new Set<string>();
  let lateDeliveries = 0;
  for (const shipment of input.events) {
    if (eventSeen.has(shipment.id) || !repartoHasCourier(shipment)) continue;
    const event = repartoDayEvent(shipment, day, shipment.orderId ? input.orders.get(shipment.orderId) : null);
    if (!event) continue;
    eventSeen.add(shipment.id);
    const left = repartoDispatchAt(shipment);
    const late = event.outcome === "entregado" && (!left || Date.parse(left) < lateBefore);
    if (late) {
      lateDeliveries += 1;
      lateCouriers.add(courierDisplayName(shipment.courier));
    }
    movimientosRows.push(rowOf(shipment, shipment.orderId ? input.orders.get(shipment.orderId) : undefined, event.outcome, event.reason, event.at, late));
  }
  movimientosRows.sort((a, b) => OUTCOME_ORDER(a.outcome) - OUTCOME_ORDER(b.outcome) || Number(a.late) - Number(b.late) || (b.at ?? "").localeCompare(a.at ?? ""));

  return {
    day,
    today: input.today,
    salieron: { ...summarizeRepartoRows(salieronRows), rows: salieronRows, notLeft },
    movimientos: {
      ...summarizeRepartoRows(movimientosRows),
      rows: movimientosRows,
      lateDeliveries,
      lateCouriers: [...lateCouriers].sort((a, b) => a.localeCompare(b, "es")),
    },
  };
}

/** «72 %» con la tasa sobre el total, o null sin total. */
export function repartoRate(part: number, total: number): string | null {
  if (!total) return null;
  const pct = (part / total) * 100;
  // Una cifra mayor que cero nunca se lee «0 %».
  if (part > 0 && pct < 0.5) return "<1 %";
  return `${new Intl.NumberFormat("es-PE", { maximumFractionDigits: 0 }).format(pct)} %`;
}
