// El ticket promedio en otros periodos (owner, 18-12-2026: «cuando en
// consolidado le doy click a ticket promedio que me abra un drawer con el
// comparativo en diferentes periodos»). Al tocar «Ticket promedio» se abre un
// panel con el ticket de ayer, 3, 7, 30 y 90 días, este mes y los tres meses
// anteriores, cada uno contra el ticket que se está mirando.
//
// Es el mismo número que la celda: ingresos ÷ pedidos de TODAS las ventas
// (`ventas_por_origen`, MOM §17.4), los cancelados aparte, cada tienda en su día
// local y desde que Kapta cuenta todas sus ventas (lib/sales-coverage.ts). Los
// periodos son los de los chips del periodo (`periodLinks`): «3 días» es hoy y
// los 3 anteriores; los meses cerrados van enteros y este mes, del 1 a hoy.
//
// Puro y probado en test/ticket-history.test.ts. El navegador recibe las filas
// ya sumadas desde /api/dashboard/ticket.

import type { DateRange } from "@/lib/access";
import type { OriginDayRow } from "@/lib/consolidado-origen";
import type { WindowPlan } from "@/lib/sales-coverage";
import { tzParts } from "@/lib/metrics";
import { fullMonthRange, monthName, shiftMonth } from "@/lib/productivity-month";

export type TicketGroup = "dias" | "meses";

export const TICKET_GROUPS: { key: TicketGroup; label: string }[] = [
  { key: "dias", label: "Últimos días" },
  { key: "meses", label: "Por mes" },
];

export interface TicketPeriod {
  key: string;
  label: string;
  group: TicketGroup;
  range: DateRange;
  /** Lo que el nombre no dice («Hoy y los 3 días anteriores»). */
  title?: string;
}

/** Cuántos meses cerrados, además de este: «mes anterior (noviembre) y así 2 meses más atrás». */
export const TICKET_PAST_MONTHS = 3;

/** Los últimos `days` días locales contando hoy: el mismo rango que `defaultRange`. */
function lastDays(days: number, tz: string, nowMs: number): DateRange {
  return {
    from: tzParts(new Date(nowMs - (days - 1) * 86_400_000).toISOString(), tz).date,
    to: tzParts(new Date(nowMs).toISOString(), tz).date,
  };
}

/** Los periodos del panel, en el calendario local de la tienda. */
export function ticketPeriods(tz: string, nowIso: string): TicketPeriod[] {
  const nowMs = Date.parse(nowIso);
  const today = tzParts(new Date(nowMs).toISOString(), tz).date;
  const yesterday = tzParts(new Date(nowMs - 86_400_000).toISOString(), tz).date;
  const month = today.slice(0, 7);
  const monthTitle = (m: string) => {
    const name = monthName(m);
    const cap = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    // En enero, «Diciembre» es del año pasado: se dice.
    return m.slice(0, 4) === month.slice(0, 4) ? cap : `${cap} ${m.slice(0, 4)}`;
  };
  return [
    { key: "ayer", label: "Ayer", group: "dias", range: { from: yesterday, to: yesterday } },
    { key: "3d", label: "3 días", group: "dias", range: lastDays(4, tz, nowMs), title: "Hoy y los 3 días anteriores" },
    ...[7, 30, 90].map((d): TicketPeriod => ({ key: `${d}d`, label: `${d} días`, group: "dias", range: lastDays(d, tz, nowMs) })),
    { key: "mes", label: "Este mes", group: "meses", range: { from: `${month}-01`, to: today }, title: "Del 1 a hoy" },
    ...Array.from({ length: TICKET_PAST_MONTHS }, (_, i): TicketPeriod => {
      const m = shiftMonth(month, -(i + 1));
      return { key: m, label: monthTitle(m), group: "meses", range: fullMonthRange(m) };
    }),
  ];
}

/** Del primer día del periodo más antiguo al último día de todos: lo que se lee de una vez. */
export function ticketSpan(periods: readonly TicketPeriod[]): DateRange {
  let from = periods[0]?.range.from ?? "";
  let to = periods[0]?.range.to ?? "";
  for (const p of periods) {
    if (p.range.from < from) from = p.range.from;
    if (p.range.to > to) to = p.range.to;
  }
  return { from, to };
}

export interface TicketHistoryRow extends TicketPeriod {
  orders: number;
  revenue: number;
  /** null sin pedidos: no hay ticket que dividir. */
  aov: number | null;
  /** Alguna tienda empezó a contar todas sus ventas dentro del periodo: desde ese día. */
  countsFrom: string | null;
  /** Tiendas (por su nombre) que todavía no contaban todas sus ventas en ningún día del periodo. */
  missing: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Suma las ventas de cada periodo. `plan` es el de todo el tramo leído: cada
 * ventana dice desde qué día (`floor`) la tienda cuenta todas sus ventas; las
 * filas ya empiezan ahí, así que un periodo anterior a ese día sale corto y lo
 * dice en vez de inventar un ticket.
 */
export function ticketHistory(
  rows: readonly OriginDayRow[],
  plan: WindowPlan,
  periods: readonly TicketPeriod[],
  name: (storeId: string) => string = (id) => id,
): TicketHistoryRow[] {
  return periods.map((p) => {
    let orders = 0;
    let revenue = 0;
    for (const r of rows) {
      if (r.date < p.range.from || r.date > p.range.to) continue;
      orders += r.orders;
      revenue += r.revenue;
    }
    revenue = round2(revenue);
    const late = plan.windows.filter((w) => w.floor > p.range.from);
    const countsFrom = late.reduce<string | null>((acc, w) => (w.floor <= p.range.to && (!acc || w.floor > acc) ? w.floor : acc), null);
    return {
      ...p,
      orders,
      revenue,
      aov: orders ? round2(revenue / orders) : null,
      countsFrom,
      missing: late.filter((w) => w.floor > p.range.to).map((w) => name(w.storeId)),
    };
  });
}

/**
 * El ticket que se mira contra el de otro periodo, en %: la misma lectura que
 * el «−1.2 %» de la celda (sube en verde, baja en rojo). null sin base.
 */
export function ticketChange(current: number, base: number | null): number | null {
  if (base == null || base === 0) return null;
  return round2(((current - base) / base) * 100);
}

const MONTH_ABBR = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** «17 dic», «4 jul 2026»: armado a mano, igual en el servidor y en el navegador. */
export function ticketDay(iso: string, withYear = false): string {
  const text = `${Number(iso.slice(8, 10))} ${MONTH_ABBR[Number(iso.slice(5, 7)) - 1] ?? ""}`;
  return withYear ? `${text} ${iso.slice(0, 4)}` : text;
}

/** «17 dic», «15 – 18 dic», «20 sep – 18 dic»; con el año solo si el tramo cruza de año. */
export function ticketRangeLabel(r: DateRange): string {
  if (r.from === r.to) return ticketDay(r.from);
  if (r.from.slice(0, 4) !== r.to.slice(0, 4)) return `${ticketDay(r.from, true)} – ${ticketDay(r.to, true)}`;
  if (r.from.slice(0, 7) === r.to.slice(0, 7)) return `${Number(r.from.slice(8, 10))} – ${ticketDay(r.to)}`;
  return `${ticketDay(r.from)} – ${ticketDay(r.to)}`;
}

export type TicketHistoryResponse =
  | {
      status: "ok";
      rows: TicketHistoryRow[];
      /** Las tiendas fuera del total en todos los periodos, con su nombre. */
      notCounted: string[];
      timezone: string;
    }
  | { status: "sin_cobertura" }
  | { status: "sin_migracion" }
  | { status: "error"; message: string };
