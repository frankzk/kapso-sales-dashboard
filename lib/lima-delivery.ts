// «Entrega Lima» (MOM §17.1.1, 04-12-2026): qué pasó con los pedidos de Lima
// despachados en una ventana. Una sola regla para el indicador del Consolidado
// (`buildMomOwnerSummary`) y para el panel de detalle que abren el Consolidado y
// Repro Lima (`buildLimaDeliverySummary`). Todo puro: las lecturas viven en
// lib/lima-delivery-access.ts.
//
// POR QUÉ. Hasta el 04-12-2026 el indicador contaba un pedido como entregado
// solo si su SALIDA decía «entregado». El reparto propio y GF Courier dejan la
// salida en «pendiente» hasta que se liquida: en noviembre de 2026 el tablero
// decía 33,3 % (1.438 de 4.322) con 805 pedidos que el motorizado ya había
// reportado entregados esperando en «Validación de cierre pendiente» y otros 90
// entregados en el Master con la salida sin actualizar.

// Casi sin imports: este archivo también lo carga el navegador (el panel), y
// los ayudantes de mes de Productividad arrastran lib/metrics entero.

import { MASTER_PATH } from "@/lib/order-drawer-href";

const DAY_MS = 24 * 60 * 60 * 1000;

export type LimaDeliveryOutcome = "entregado" | "anulado" | "devuelto" | "en_proceso";

/** El orden en que se leen: lo logrado, lo perdido y lo que sigue abierto. */
export const LIMA_DELIVERY_OUTCOMES: readonly LimaDeliveryOutcome[] = ["entregado", "anulado", "devuelto", "en_proceso"];

export const LIMA_DELIVERY_OUTCOME_LABEL: Record<LimaDeliveryOutcome, string> = {
  entregado: "Entregados",
  anulado: "Anulados sin entrega",
  devuelto: "Devueltos",
  en_proceso: "En proceso",
};

/** Por qué un pedido cuenta como entregado: qué registro lo dice. */
export type LimaDeliveredBy = "salida" | "motorizado" | "master";

export const LIMA_DELIVERED_BY: readonly LimaDeliveredBy[] = ["salida", "motorizado", "master"];

export const LIMA_DELIVERED_BY_LABEL: Record<LimaDeliveredBy, string> = {
  salida: "Con la salida entregada",
  motorizado: "Reportó el motorizado · falta validar el cierre",
  master: "Entregado en el Master · la salida sin actualizar",
};

/** Lo que hace falta saber de un pedido de la cohorte. */
export interface LimaOrderFacts {
  /** Alguna de sus salidas despachadas EN LA VENTANA figura «entregado». */
  shipmentDelivered: boolean;
  /** `order_master.general_status`. */
  generalStatus: string | null;
  /** `order_master.delivered_at` presente. */
  hasDeliveredAt: boolean;
  /** `order_master.macro_stage` y `macro_substage`. */
  stage: string | null;
  substage: string | null;
}

/**
 * ¿El motorizado ya reportó la entrega y falta validar el cierre?
 *
 * Es lo que el Master llama Por cerrar › «Validación de cierre pendiente» en un
 * pedido que sigue «en proceso» (`gfRiderSignal`, lib/order-macro-stage.ts,
 * MOM §29.13). Con el pedido ya anulado, devuelto o entregado esa subetapa es
 * otra cosa —una reapertura, un terminal sin su cierre— y no un reporte.
 */
export function limaRiderDelivered(facts: Pick<LimaOrderFacts, "generalStatus" | "stage" | "substage">): boolean {
  const open = facts.generalStatus == null || facts.generalStatus === "en_proceso" || facts.generalStatus === "pendiente";
  return open && facts.stage === "por_cerrar" && facts.substage === "validacion_cierre_pendiente";
}

/**
 * Cómo se muestra ese pedido en la ficha (owner, 05-12-2026: «esos pedidos se muestran como "Entregado · por validar"
 * en vez de "En proceso"»). Daysi los estaba pasando a «Entregado» a mano, uno por uno: 2.248 pedidos de Lima de
 * septiembre a noviembre tenían la entrega reportada por el motorizado y el cierre sin validar. Solo cambia la
 * etiqueta: el estado general sigue «en proceso» y la validación del cierre sigue pendiente.
 */
export const RIDER_DELIVERED_LABEL = "Entregado · por validar";
export const RIDER_DELIVERED_HINT =
  "El motorizado reportó la entrega y falta validar el cierre (el cobro). El estado general sigue «En proceso» hasta entonces.";

/**
 * Qué registro dice que se entregó, o null si ninguno. La salida entregada va
 * primero (es lo que el indicador contó siempre); después el reporte del
 * motorizado y, si no, el estado del Master (entregado, o con `delivered_at`).
 */
export function limaDeliveredBy(facts: LimaOrderFacts): LimaDeliveredBy | null {
  if (facts.shipmentDelivered) return "salida";
  if (limaRiderDelivered(facts)) return "motorizado";
  if (facts.generalStatus === "entregado" || facts.hasDeliveredAt) return "master";
  return null;
}

/**
 * El resultado de un pedido que salió. Una entrega registrada manda sobre el
 * estado de después (un entregado que luego se anuló o devolvió, se entregó);
 * sin entrega, el estado general del Master: devuelto, anulado o, si sigue
 * abierto, en proceso. Cada pedido cae en uno solo: los cuatro suman la cohorte.
 */
export function limaOrderOutcome(facts: LimaOrderFacts): LimaDeliveryOutcome {
  if (limaDeliveredBy(facts)) return "entregado";
  if (facts.generalStatus === "devuelto") return "devuelto";
  if (facts.generalStatus === "anulado") return "anulado";
  return "en_proceso";
}

export interface LimaDeliveryRates {
  /** Entregados sobre todo lo despachado. Null sin cohorte. */
  deliveryRate: number | null;
  /**
   * «Operación completada» (owner, 04-12-2026): entregados sobre entregados más
   * anulados sin entrega. Deja fuera lo que sigue en proceso —por eso un mes en
   * curso se puede leer contra uno cerrado— y los devueltos.
   */
  completedRate: number | null;
}

export function limaDeliveryRates(outcomes: Record<LimaDeliveryOutcome, number>): LimaDeliveryRates {
  const dispatched = LIMA_DELIVERY_OUTCOMES.reduce((sum, key) => sum + outcomes[key], 0);
  const closed = outcomes.entregado + outcomes.anulado;
  return {
    deliveryRate: dispatched > 0 ? outcomes.entregado / dispatched : null,
    completedRate: closed > 0 ? outcomes.entregado / closed : null,
  };
}

// ---------------------------------------------------------------------------
// Las ventanas del panel
// ---------------------------------------------------------------------------

export type LimaDeliveryPeriodKey =
  | "month"
  | "previous_month"
  | "last7"
  | "last15"
  | "last_week"
  | "month_2"
  | "month_3";

export interface LimaDeliveryPeriod {
  key: LimaDeliveryPeriodKey;
  /** «Este mes», «Semana pasada». */
  label: string;
  /** El nombre corto del chip: «7 días». */
  chip: string;
  /** «1 – 4 dic», «24 – 30 nov», «28 nov – 4 dic». */
  range: string;
  startIso: string;
  endIso: string;
  /** Incluye hoy: su cohorte todavía no tuvo tiempo de cerrarse. */
  open: boolean;
  /** El mes (`YYYY-MM`) si la ventana es un mes entero o el mes en curso. */
  month: string | null;
  /** Su nombre: «noviembre». */
  monthName: string | null;
}

/** Los periodos que se eligen en los chips, en su orden; tras la raya, los dos meses de antes. */
export const LIMA_DELIVERY_CHIPS: readonly LimaDeliveryPeriodKey[] = ["month", "previous_month", "last7", "last15", "last_week"];
export const LIMA_DELIVERY_OLDER_CHIPS: readonly LimaDeliveryPeriodKey[] = ["month_2", "month_3"];

/** Los meses de «Mes a mes», del más viejo al mes en curso. */
export const LIMA_DELIVERY_MONTHS: readonly LimaDeliveryPeriodKey[] = ["month_3", "month_2", "previous_month", "month"];

const MONTH_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

function shiftMonth(month: string, delta: number): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthName(month: string): string {
  return MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function addDays(day: string, amount: number): string {
  return new Date(dayMs(day) + amount * DAY_MS).toISOString().slice(0, 10);
}

/** El día de Lima empieza a las 05:00 UTC (sin horario de verano). */
function limaStartIso(day: string): string {
  return `${day}T05:00:00.000Z`;
}

/** «1 – 4 dic» o «28 nov – 4 dic», del primer al último día incluidos. Pura. */
export function limaDayRange(first: string, last: string): string {
  const d1 = Number(first.slice(8, 10));
  const d2 = Number(last.slice(8, 10));
  const m1 = MONTH_SHORT[Number(first.slice(5, 7)) - 1];
  const m2 = MONTH_SHORT[Number(last.slice(5, 7)) - 1];
  if (first === last) return `${d1} ${m1}`;
  return first.slice(0, 7) === last.slice(0, 7) ? `${d1} – ${d2} ${m2}` : `${d1} ${m1} – ${d2} ${m2}`;
}

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/**
 * Las siete ventanas del panel, en días de Lima (`today` es `YYYY-MM-DD` de
 * Lima). Pura.
 *
 *   - Este mes: del 1 a hoy. Mes anterior y los dos de antes: enteros.
 *   - Últimos 7 y 15 días: con hoy dentro, como «7 días» del Consolidado.
 *   - Semana pasada: de lunes a domingo, la semana anterior a la de hoy.
 */
export function limaDeliveryPeriods(today: string): LimaDeliveryPeriod[] {
  const tomorrow = addDays(today, 1);
  const month = today.slice(0, 7);
  const monthPeriod = (key: LimaDeliveryPeriodKey, m: string, label: string): LimaDeliveryPeriod => {
    const current = m === month;
    const first = `${m}-01`;
    const end = current ? tomorrow : `${shiftMonth(m, 1)}-01`;
    return {
      key,
      label,
      chip: label,
      range: limaDayRange(first, addDays(end, -1)),
      startIso: limaStartIso(first),
      endIso: limaStartIso(end),
      open: current,
      month: m,
      monthName: monthName(m),
    };
  };
  const daysBack = (key: LimaDeliveryPeriodKey, days: number): LimaDeliveryPeriod => {
    const first = addDays(today, -(days - 1));
    return {
      key,
      label: `Últimos ${days} días`,
      chip: `${days} días`,
      range: limaDayRange(first, today),
      startIso: limaStartIso(first),
      endIso: limaStartIso(tomorrow),
      open: true,
      month: null,
      monthName: null,
    };
  };
  // Lunes de esta semana: getUTCDay() da 0 el domingo.
  const weekday = new Date(dayMs(today)).getUTCDay();
  const thisMonday = addDays(today, -((weekday + 6) % 7));
  const lastMonday = addDays(thisMonday, -7);
  return [
    monthPeriod("month", month, "Este mes"),
    monthPeriod("previous_month", shiftMonth(month, -1), "Mes anterior"),
    daysBack("last7", 7),
    daysBack("last15", 15),
    {
      key: "last_week",
      label: "Semana pasada",
      chip: "Semana pasada",
      range: limaDayRange(lastMonday, addDays(thisMonday, -1)),
      startIso: limaStartIso(lastMonday),
      endIso: limaStartIso(thisMonday),
      open: false,
      month: null,
      monthName: null,
    },
    monthPeriod("month_2", shiftMonth(month, -2), capitalized(monthName(shiftMonth(month, -2)))),
    monthPeriod("month_3", shiftMonth(month, -3), capitalized(monthName(shiftMonth(month, -3)))),
  ];
}

// ---------------------------------------------------------------------------
// El resumen del panel
// ---------------------------------------------------------------------------

/** Una fila de `lima_delivery_facts` (migración 0364): pedidos de una ventana con los mismos hechos. */
export interface LimaDeliveryFactRow extends LimaOrderFacts {
  /** La llave de la ventana (`LimaDeliveryPeriodKey`). */
  window: string;
  orders: number;
  /**
   * Anulados sin entrega que NUNCA salieron del almacén (`lima_order_never_left`,
   * migración 0365): sin «Salió con», sin ninguna salida con despacho, custodia
   * o retorno, y sin reporte de un motorizado. Solo se calcula para ese
   * resultado; en los demás es false.
   */
  neverLeft?: boolean;
}

/**
 * Desde qué día de Lima se puede saber si un pedido salió del almacén.
 *
 * «Salió con», la custodia de la salida y el reporte del motorizado empezaron a
 * registrarse de verdad la semana del 5 de octubre de 2026. Medido el
 * 04-12-2026 sobre los pedidos de Lima ENTREGADOS —que salieron seguro—: de
 * septiembre, entre el 6 % y el 56 % por semana no tenía ninguna de esas
 * señales; desde el 5 de octubre, 1 por semana como mucho (10 la del 19). Antes
 * de esa fecha «sin señal» no quiere decir «no salió»: septiembre daría 693
 * anulados «que nunca salieron» de 991, y una entrega en ruta de 81,6 % que no
 * existió. Una ventana entera anterior no lleva esa tasa; una que la cruza
 * (octubre de 2026) solo descuenta lo comprobable: `limaRouteProbeWindows`.
 */
export const LIMA_ROUTE_SIGNAL_SINCE = "2026-10-05";

/** La llave del sondeo de un periodo: sus días de ANTES de `LIMA_ROUTE_SIGNAL_SINCE`. */
export function limaRouteProbeKey(key: string): string {
  return `${key}:antes`;
}

/**
 * Las ventanas de sondeo que hay que pedir junto a las del panel. Pura.
 *
 * Octubre de 2026 empieza cuatro días antes de que se registrara con quién
 * salía cada caja. El owner pidió verlo igual (04-12-2026), con el dato firme:
 * solo se descuentan los anulados «que nunca salieron» despachados desde el 5;
 * los de esos cuatro días se quedan en el denominador, como en la entrega a
 * secas. Para saber cuáles son se pide además el tramo de antes del corte
 * (`<periodo>:antes`) y se resta: 252 − 36 = 216, y 63,3 % en vez de un 64,0 %
 * que no se puede probar. Un periodo entero posterior o anterior no lo necesita.
 */
export function limaRouteProbeWindows(
  periods: readonly Pick<LimaDeliveryPeriod, "key" | "startIso" | "endIso">[],
): Array<{ key: string; startIso: string; endIso: string }> {
  const since = limaStartIso(LIMA_ROUTE_SIGNAL_SINCE);
  return periods
    .filter((period) => period.startIso < since && period.endIso > since)
    .map((period) => ({ key: limaRouteProbeKey(period.key), startIso: period.startIso, endIso: since }));
}

/** Dónde está en el Master un grupo de pedidos sin entrega. */
export interface LimaDeliveryStageCount {
  stage: string | null;
  substage: string | null;
  /** El nombre de la subetapa en el Master («Por reprogramar Lima»). */
  label: string;
  orders: number;
}

export interface LimaDeliveryPeriodSummary extends LimaDeliveryPeriod, LimaDeliveryRates {
  /** Pedidos de Lima con al menos una salida despachada en la ventana. */
  dispatched: number;
  outcomes: Record<LimaDeliveryOutcome, number>;
  /** Los entregados, por el registro que lo dice. Suman `outcomes.entregado`. */
  deliveredBy: Record<LimaDeliveredBy, number>;
  /** Lo no entregado, por subetapa del Master, de más a menos. */
  stages: Record<Exclude<LimaDeliveryOutcome, "entregado">, LimaDeliveryStageCount[]>;
  /**
   * De los anulados sin entrega, los que nunca salieron del almacén. Null si
   * no se puede saber: la lectura no lo trae (0365 sin aplicar) o la ventana
   * entera es anterior a `LIMA_ROUTE_SIGNAL_SINCE`.
   */
  cancelledNeverLeft: number | null;
  /**
   * La ventana cruza `LIMA_ROUTE_SIGNAL_SINCE` (octubre de 2026): solo se
   * descuentan los anulados despachados desde ese día, y la tasa es un piso.
   */
  routePartial: boolean;
  /**
   * «Entrega en ruta» (owner, 04-12-2026, métrica adicional): entregados sobre
   * lo despachado SIN los anulados que nunca salieron. Null con
   * `cancelledNeverLeft` null o sin nada que saliera.
   */
  routeRate: number | null;
}

export interface LimaDeliverySummary {
  generatedAt: string;
  /** El día de Lima con el que se armaron las ventanas. */
  today: string;
  /** La base ya tiene los listados del Master por resultado (0365). */
  lists: boolean;
  periods: LimaDeliveryPeriodSummary[];
}

function emptyOutcomes(): Record<LimaDeliveryOutcome, number> {
  return { entregado: 0, anulado: 0, devuelto: 0, en_proceso: 0 };
}

/** Los hechos de cada ventana, clasificados y sumados. Pura. */
export function buildLimaDeliverySummary(input: {
  today: string;
  nowIso: string;
  rows: readonly LimaDeliveryFactRow[];
  /** El nombre de una subetapa del Master (`macroSubstageLabel`); sin él, su código. */
  substageLabel?: (substage: string | null) => string;
  /** La lectura trae `never_left` (migración 0365). Sin él no hay «Entrega en ruta» ni listados. */
  neverLeftKnown?: boolean;
  /** La lectura pidió también las ventanas de `limaRouteProbeWindows`. Sin ellas, octubre de 2026 no lleva la tasa. */
  routeProbed?: boolean;
}): LimaDeliverySummary {
  const labelOf = (substage: string | null) => input.substageLabel?.(substage) ?? substage ?? "Sin etapa";
  const neverLeftKnown = input.neverLeftKnown === true;
  const since = limaStartIso(LIMA_ROUTE_SIGNAL_SINCE);
  const periods = limaDeliveryPeriods(input.today).map((period): LimaDeliveryPeriodSummary => {
    const outcomes = emptyOutcomes();
    const deliveredBy: Record<LimaDeliveredBy, number> = { salida: 0, motorizado: 0, master: 0 };
    const stageCounts: Record<Exclude<LimaDeliveryOutcome, "entregado">, Map<string, LimaDeliveryStageCount>> = {
      anulado: new Map(),
      devuelto: new Map(),
      en_proceso: new Map(),
    };
    let neverLeft = 0;
    for (const row of input.rows) {
      if (row.window !== period.key || !(row.orders > 0)) continue;
      const by = limaDeliveredBy(row);
      if (by) {
        outcomes.entregado += row.orders;
        deliveredBy[by] += row.orders;
        continue;
      }
      const outcome = limaOrderOutcome(row) as Exclude<LimaDeliveryOutcome, "entregado">;
      outcomes[outcome] += row.orders;
      if (outcome === "anulado" && row.neverLeft === true) neverLeft += row.orders;
      const id = `${row.stage ?? ""}|${row.substage ?? ""}`;
      const group = stageCounts[outcome].get(id);
      if (group) group.orders += row.orders;
      else stageCounts[outcome].set(id, { stage: row.stage, substage: row.substage, label: labelOf(row.substage), orders: row.orders });
    }
    const sorted = (map: Map<string, LimaDeliveryStageCount>) =>
      [...map.values()].sort((a, b) => b.orders - a.orders || a.label.localeCompare(b.label));
    const dispatched = LIMA_DELIVERY_OUTCOMES.reduce((sum, key) => sum + outcomes[key], 0);
    // «Entrega en ruta»: solo donde se puede saber quién no salió. Una ventana
    // que cruza el corte descuenta solo lo comprobable: a sus «nunca salieron»
    // se les restan los que tuvieron un despacho antes del corte (el sondeo).
    const crosses = period.startIso < since && period.endIso > since;
    const routeKnown = neverLeftKnown && (period.startIso >= since || (crosses && input.routeProbed === true));
    if (routeKnown && crosses) {
      const probe = limaRouteProbeKey(period.key);
      let before = 0;
      for (const row of input.rows) {
        if (row.window === probe && row.orders > 0 && row.neverLeft === true && limaOrderOutcome(row) === "anulado") before += row.orders;
      }
      neverLeft = Math.max(0, neverLeft - before);
    }
    const onRoute = dispatched - neverLeft;
    return {
      ...period,
      dispatched,
      outcomes,
      deliveredBy,
      stages: {
        anulado: sorted(stageCounts.anulado),
        devuelto: sorted(stageCounts.devuelto),
        en_proceso: sorted(stageCounts.en_proceso),
      },
      ...limaDeliveryRates(outcomes),
      cancelledNeverLeft: routeKnown ? neverLeft : null,
      routePartial: routeKnown && crosses,
      routeRate: routeKnown && onRoute > 0 ? outcomes.entregado / onRoute : null,
    };
  });
  return { generatedAt: input.nowIso, today: input.today, lists: neverLeftKnown, periods };
}

// ---------------------------------------------------------------------------
// El listado de un resultado en el Master
// ---------------------------------------------------------------------------

/**
 * Los pedidos de un resultado, como filtro del Master (`?lima_entrega=`): días
 * de Lima, `from` incluido y `to` excluido, como la lista de Agencia.
 */
export interface LimaDeliveryListFilter {
  from: string;
  to: string;
  outcome: LimaDeliveryOutcome;
}

/** El máximo que acepta `order_master_lima_delivery` (0365): un mes. */
export const LIMA_DELIVERY_LIST_MAX_DAYS = 31;

export function isLimaDeliveryOutcome(value: string | null | undefined): value is LimaDeliveryOutcome {
  return LIMA_DELIVERY_OUTCOMES.includes(value as LimaDeliveryOutcome);
}

/** Lee el filtro de la URL. Fechas mal escritas, al revés o de más de un mes: null. Pura. */
export function limaDeliveryListFilter(
  outcome: string | null | undefined,
  from: string | null | undefined,
  to: string | null | undefined,
): LimaDeliveryListFilter | null {
  if (!isLimaDeliveryOutcome(outcome) || !from || !to) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from) || !day.test(to)) return null;
  const start = dayMs(from);
  const end = dayMs(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  // «2026-02-31» se parsea como marzo: no es la fecha que dice.
  if (new Date(start).toISOString().slice(0, 10) !== from || new Date(end).toISOString().slice(0, 10) !== to) return null;
  const days = (end - start) / DAY_MS;
  return days >= 1 && days <= LIMA_DELIVERY_LIST_MAX_DAYS ? { from, to, outcome } : null;
}

/** El enlace al Master con los pedidos de un resultado de la ventana. Pura. */
export function limaDeliveryListHref(period: { startIso: string; endIso: string }, outcome: LimaDeliveryOutcome): string {
  const qs = new URLSearchParams({ lima_entrega: outcome, lef: period.startIso.slice(0, 10), let: period.endIso.slice(0, 10) });
  return `${MASTER_PATH}?${qs}`;
}

/** «1 – 30 nov» del filtro, para el aviso del Master. Pura. */
export function limaDeliveryListRange(filter: Pick<LimaDeliveryListFilter, "from" | "to">): string {
  return limaDayRange(filter.from, addDays(filter.to, -1));
}
