import type { EmailArrivalSummary } from "@/lib/email-arrival";
import type { ReactNode } from "react";
import Link from "next/link";
import type {
  ConversationRow,
  DailyRollupRow,
  LeadRow,
  OrderRow,
  StoreSummary,
} from "@/lib/types";
import { defaultRange, previousRange, type DateRange } from "@/lib/access";
import {
  ATTRIBUTION_SOURCE_ORDER,
  aggregateRollups,
  businessBreakdown,
  campaignBreakdown,
  campaignDailyTrend,
  cartRecovery,
  comparePeriods,
  conversationalFunnel,
  dateHourPattern,
  formatCurrency,
  formatDuration,
  funnelFineLink,
  funnelHealth,
  leadsByWaNumber,
  lossReasons,
  lostRevenueByReason,
  rollupSeries,
  soldUnits,
  topProducts,
  tzParts,
  webNoAtribuido,
  type CampaignStat,
  type ConversationSummary,
  type SalesAttribution,
  type TopProduct,
} from "@/lib/metrics";
import { prettyAdName, type AdMeta } from "@/lib/meta-ads";
import { fullMonthRange, monthView, recentMonths } from "@/lib/productivity-month";
import { waKindLabel, waLabel, type WaNumber } from "@/lib/wa-numbers";
import { cn, Skeleton } from "@/components/ui";
import { Badge, Banner, type BadgeTone } from "@/components/ops-ui";
import { opsButtonClass } from "@/components/ops-styles";
import { Change, Figure, FIGURE_FRAME, pctText as pct } from "@/components/figures";
import { ConsolidadoFilters, ConsolidadoNav, PendingDim, type PeriodLink } from "@/components/consolidado-filters";
import { ModuleBoard, type ModuleCell, type ModuleGroup } from "@/components/module-board";
import { TicketFigure } from "@/components/ticket-history";
import { BarsGlyph, ColumnsGlyph, DotsGlyph, LineGlyph, StackGlyph, type DotTone } from "@/components/dashboard-viz";
import { CHANNEL_SHADE, CLOSING_GROUP_SHADE, SOURCE_SERIES, VIZ, trendColor } from "@/components/palette";
import { DailyBars, DailyLine, SalesAttributionModule, StackedDailyBars, TrendLines } from "@/components/lazy-dashboard-modules";
import { CampaignTable } from "@/components/campaign-table";
import { BotVsAdvisor, CHANNEL_COLS } from "@/components/bot-vs-advisor";
import { ClosingChannels } from "@/components/closing-channels";
import { CLOSING_GROUPS, GROUP_LABEL, type ClosingChannelResult, type ClosingGroupKey } from "@/lib/closing-channel";
import { coverageCopy, noCoverageCopy, type WindowPlan } from "@/lib/sales-coverage";
import { USD_TO_PEN_LABEL, type PeriodCpaResult, type StoreCpa } from "@/lib/periodo-cpa";
import type { ProductCpaResult } from "@/lib/producto-cpa";
import { ProductCpaPanel } from "@/components/product-cpa";
import {
  CONVERSION_DAYS,
  SOURCE_LABEL,
  salesPeriod,
  sourceNoRateCause,
  type OriginSalesResult,
  type SalesDay,
  type SourceConversionResult,
} from "@/lib/consolidado-origen";
import { SourceConversion } from "@/components/source-conversion";
import { HorizontalFunnel } from "@/components/funnel-horizontal";
import { LossReasonBars, LostRevenueCards, sharePct } from "@/components/loss-reasons";
import { FunnelHealth, HEALTH } from "@/components/funnel-health";
import { HourPattern, WEEKDAYS } from "@/components/hour-pattern";
import { IconDownload } from "@/components/icons";

// Consolidado (DESIGN.md › Consolidado): una pantalla de mando. Arriba la
// operación del MOM (la pone la página, porque es de la organización y no del
// periodo); debajo, el periodo de ventas con sus cifras contra el anterior y
// una rejilla con cada análisis reducido a su cifra y un gráfico de bolsillo.
// El módulo entero se abre en un panel lateral. Los cálculos son los de
// lib/metrics y lib/consolidado-origen: aquí solo se decide cómo se leen.
//
// Qué cuenta qué (MOM §17.4): la cabecera, «Ventas por día», «Por tienda»,
// «Canal de cierre» y «Conversión por fuente» cuentan TODAS las ventas de la
// tienda, por quién las cerró. «Conversión del bot» y los módulos que leen los
// pedidos del bot (`orders`, `daily_rollups`) siguen siendo solo del bot, y lo
// dicen. Sin la migración 0268 la cabecera vuelve a la vista anterior —solo el
// bot— con un aviso, nunca en silencio.

interface OpsPayload {
  health?: { status?: string } | null;
  apiLogs?: {
    total?: number;
    errors?: number;
    errorRate?: number;
    avgLatencyMs?: number | null;
    p95LatencyMs?: number | null;
  } | null;
  activity24h?: { conversations?: number; activeConversations?: number } | null;
}

const nf = new Intl.NumberFormat("es-PE");
/** El separador de tramos: el «·» va pegado a la palabra de antes con un espacio duro. */
const SEP = "\u00a0· ";

function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${currency} ${Math.round(n)}`;
  }
}

function pctDelta(cur: number, prev: number): number | null {
  if (prev === 0) return cur === 0 ? 0 : null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

// ── Fechas («6 – 12 oct», «lunes 12 de octubre») ─────────────────────────────

function asDate(iso: string): Date {
  return new Date(`${iso}T12:00:00.000Z`);
}

function longDay(iso: string): string {
  const d = asDate(iso);
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("es-PE", { ...o, timeZone: "UTC" }).toLowerCase();
  return `${part({ weekday: "long" })} ${part({ day: "numeric" })} de ${part({ month: "long" })}`;
}

function shortDay(iso: string, withMonth = true): string {
  return asDate(iso)
    .toLocaleDateString("es-PE", withMonth ? { day: "numeric", month: "short", timeZone: "UTC" } : { day: "numeric", timeZone: "UTC" })
    .replace(/\./g, "");
}

function rangeLabel(r: DateRange): string {
  if (r.from === r.to) return longDay(r.from);
  const sameMonth = r.from.slice(0, 7) === r.to.slice(0, 7);
  const sameYear = r.from.slice(0, 4) === r.to.slice(0, 4);
  const to = sameYear ? shortDay(r.to) : `${shortDay(r.to)} ${r.to.slice(0, 4)}`;
  const from = sameYear ? shortDay(r.from, !sameMonth) : `${shortDay(r.from)} ${r.from.slice(0, 4)}`;
  return `${from} – ${to}`;
}

/** Cada día del rango, para que un día sin ventas sea una columna en cero y no un hueco. */
function daysOf(r: DateRange): string[] {
  const out: string[] = [];
  const d = asDate(r.from);
  const end = asDate(r.to).getTime();
  while (d.getTime() <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function sameCurrency(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();
}

/** El ROAS entregado del conjunto, con la misma regla que la tabla de anuncios: solo gasto y ventas en la misma moneda. */
function deliveredRoas(rows: CampaignStat[], currency: string): number | null {
  const matching = rows.filter((r) => sameCurrency(r.metaCurrency, currency) && r.spend > 0 && !r.currencyConflict);
  const spend = matching.reduce((s, r) => s + r.spend, 0);
  if (!spend) return null;
  return matching.reduce((s, r) => s + r.deliveredRevenue, 0) / spend;
}

function healthTone(status?: string): { tone: BadgeTone; dot: DotTone; label: string } {
  if (status === "healthy" || status === "ok" || status === "active") return { tone: "ok", dot: "ok", label: "Sana" };
  if (status === "degraded" || status === "warning") return { tone: "warn", dot: "warn", label: "Degradada" };
  if (status) return { tone: "crit", dot: "crit", label: "Con fallas" };
  return { tone: "neutral", dot: "none", label: "Sin datos" };
}

// ── Piezas de los paneles ────────────────────────────────────────────────────

function PanelSection({ title, help, aside, children }: { title: string; help?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-5 text-ink-900">{title}</h3>
          {help && <p className="mt-0.5 max-w-[68ch] text-[13px] leading-5 text-ink-500">{help}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

const TH = "px-3 py-2 text-xs font-semibold text-ink-600";

/** Una línea sin variante, dentro de un producto que sí las tiene (MOM §17.4.1). */
const NO_VARIANT = "Sin variante";

function ordersText(n: number): string {
  return `${nf.format(n)} ${n === 1 ? "orden" : "órdenes"}`;
}

/**
 * El panel «Productos» (MOM §17.4.1): cada producto con su total y, debajo, sus
 * variantes —nombre, unidades, órdenes e ingresos— de más a menos unidades. Un
 * producto sin variantes no lleva filas debajo. Tabla desde 640 px; en el
 * teléfono, una lista con hairlines y las cifras debajo del nombre.
 */
function ProductsBreakdown({ products, currency }: { products: TopProduct[]; currency: string }) {
  const top = products[0]?.quantity || 1;
  const bar = (quantity: number) => (
    <span className="mt-1.5 block h-1 w-full max-w-64 rounded-full bg-line">
      <span className="block h-full rounded-full bg-ink-500" style={{ width: `${Math.max(2, (quantity / top) * 100)}%` }} />
    </span>
  );
  return (
    <>
      <table className="hidden w-full text-sm sm:table">
        <thead>
          <tr className="border-b border-line text-left">
            <th scope="col" className={cn(TH, "pl-0")}>Producto y variante</th>
            <th scope="col" className={cn(TH, "text-right")}>Unidades</th>
            <th scope="col" className={cn(TH, "text-right")}>Órdenes</th>
            <th scope="col" className={cn(TH, "pr-0 text-right")}>Ingresos</th>
          </tr>
        </thead>
        {products.map((p) => (
          <tbody key={p.key} className="border-b border-line">
            <tr>
              <th scope="row" className={cn("pr-3 text-left font-normal", p.variants.length ? "pb-1.5 pt-2.5" : "py-2.5")}>
                <span className="block text-ink-900">{p.title}</span>
                {bar(p.quantity)}
              </th>
              <td className="px-3 py-2.5 align-top text-right font-semibold tabular-nums text-ink-900">{nf.format(p.quantity)}</td>
              <td className="px-3 py-2.5 align-top text-right tabular-nums text-ink-700">{nf.format(p.orders)}</td>
              <td className="py-2.5 pl-3 align-top text-right tabular-nums text-ink-700">{formatCurrency(p.revenue, currency)}</td>
            </tr>
            {p.variants.map((v, i) => {
              const last = i === p.variants.length - 1;
              const pad = last ? "pt-1 pb-2.5" : "py-1";
              return (
                <tr key={v.label ?? ""} className="text-[13px] leading-5">
                  <th scope="row" className={cn("pr-3 text-left font-normal", pad)}>
                    <span className={cn("block border-l border-line-strong pl-3", v.label ? "text-ink-700" : "text-ink-500")}>{v.label ?? NO_VARIANT}</span>
                  </th>
                  <td className={cn("px-3 text-right tabular-nums text-ink-900", pad)}>{nf.format(v.quantity)}</td>
                  <td className={cn("px-3 text-right tabular-nums text-ink-600", pad)}>{nf.format(v.orders)}</td>
                  <td className={cn("pl-3 text-right tabular-nums text-ink-600", pad)}>{formatCurrency(v.revenue, currency)}</td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
      <ul className="border-t border-line sm:hidden">
        {products.map((p) => (
          <li key={p.key} className="border-b border-line py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-sm text-ink-900">{p.title}</span>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-ink-900">{nf.format(p.quantity)} u</span>
            </div>
            {bar(p.quantity)}
            <p className="mt-1 text-xs leading-4 tabular-nums text-ink-500">
              {ordersText(p.orders)} · {formatCurrency(p.revenue, currency)}
            </p>
            {p.variants.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1.5 border-l border-line-strong pl-3">
                {p.variants.map((v) => (
                  <li key={v.label ?? ""} className="text-[13px] leading-5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className={cn("min-w-0", v.label ? "text-ink-700" : "text-ink-500")}>{v.label ?? NO_VARIANT}</span>
                      <span className="shrink-0 tabular-nums text-ink-900">{nf.format(v.quantity)} u</span>
                    </div>
                    <p className="text-xs leading-4 tabular-nums text-ink-500">
                      {ordersText(v.orders)} · {formatCurrency(v.revenue, currency)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

interface DayPoint {
  date: string;
  orders: number;
  revenue: number;
  conversations: number;
  /** null sin conversaciones ese día. */
  conversionRate: number | null;
}

/**
 * La tabla gemela de los gráficos por día del bot: el más reciente arriba. Sin
 * `currency` no lleva ingresos (la conversión del bot por día no los tiene).
 */
function DayTable({ days, currency, ordersLabel = "Pedidos" }: { days: DayPoint[]; currency?: string; ordersLabel?: string }) {
  return (
    <div className="max-h-80 overflow-y-auto rounded-lg ring-1 ring-line">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-white text-left shadow-[inset_0_-1px_0_var(--color-line)]">
          <tr>
            <th scope="col" className={TH}>Día</th>
            <th scope="col" className={cn(TH, "text-right")}>Conversaciones</th>
            <th scope="col" className={cn(TH, "text-right")}>{ordersLabel}</th>
            <th scope="col" className={cn(TH, "text-right")}>Conversión</th>
            {currency && <th scope="col" className={cn(TH, "text-right")}>Ingresos</th>}
          </tr>
        </thead>
        <tbody>
          {[...days].reverse().map((d) => (
            <tr key={d.date} className="border-t border-line first:border-0">
              <td className="whitespace-nowrap px-3 py-2 text-ink-700">{shortDay(d.date)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-ink-600">{nf.format(d.conversations)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-ink-900">{nf.format(d.orders)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-ink-600">{d.conversations && d.conversionRate != null ? pct(d.conversionRate) : "—"}</td>
              {currency && <td className="px-3 py-2 text-right font-semibold tabular-nums text-ink-900">{money(d.revenue, currency)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** «Día por día» de todas las ventas: los ingresos de cada grupo de cierre en su columna. */
function OriginDayTable({ days, groups, currency }: { days: SalesDay[]; groups: ClosingGroupKey[]; currency: string }) {
  return (
    <div className="max-h-80 overflow-auto rounded-lg ring-1 ring-line">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="sticky top-0 bg-white text-left shadow-[inset_0_-1px_0_var(--color-line)]">
          <tr>
            <th scope="col" className={TH}>Día</th>
            <th scope="col" className={cn(TH, "text-right")}>Pedidos</th>
            {groups.map((g) => (
              <th key={g} scope="col" className={cn(TH, "text-right")}>{GROUP_LABEL[g]}</th>
            ))}
            <th scope="col" className={cn(TH, "text-right")}>Ingresos</th>
          </tr>
        </thead>
        <tbody>
          {[...days].reverse().map((d) => (
            <tr key={d.date} className="border-t border-line first:border-0">
              <td className="whitespace-nowrap px-3 py-2 text-ink-700">{shortDay(d.date)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-ink-900">{nf.format(d.orders)}</td>
              {groups.map((g) => (
                <td key={g} className="px-3 py-2 text-right tabular-nums text-ink-600">{money(d.byGroup[g].revenue, currency)}</td>
              ))}
              <td className="px-3 py-2 text-right font-semibold tabular-nums text-ink-900">{money(d.revenue, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-600">
      {items.map((it) => (
        <li key={it.label} className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="size-2.5 shrink-0 rounded-[2px]" style={{ background: it.color }} />
          <span className="truncate">{it.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** Lo que necesita la cabecera del periodo. */
export interface PeriodHeadlineInput {
  stores: StoreSummary[];
  singleStore?: StoreSummary;
  range: DateRange;
  currency: string;
  rollups: DailyRollupRow[];
  prevRollups: DailyRollupRow[];
  origin: OriginSalesResult;
  periodCpa?: PeriodCpaResult | null;
}

/**
 * La cabecera del periodo: todas las ventas (o, sin la 0268, las del bot), el
 * periodo anterior y el CPA (MOM §17.4, §17.7). Solo lee los cierres diarios,
 * el origen y el gasto de Meta: por eso el Consolidado la enseña antes que los
 * módulos, que esperan a los leads y las conversaciones.
 */
export function periodHeadline({ stores, singleStore, range, currency, rollups, prevRollups, origin, periodCpa }: PeriodHeadlineInput) {
  // Los cierres diarios del bot (`daily_rollups`): la conversión del bot, la
  // primera respuesta, el embudo y, sin la 0268, la vista anterior de cabecera.
  const totals = aggregateRollups(rollups);
  const prev = aggregateRollups(prevRollups);
  const hasPrev = prevRollups.length > 0;
  const prevRange = previousRange(range);

  // ── Todas las ventas por origen (MOM §17.4) ────────────────────────────────
  // `period` es null si la 0268 no responde (sin migración, sin cobertura o con
  // error): la cabecera vuelve a los cierres diarios del bot y lo dice.
  const period = origin.status === "ok" ? salesPeriod(origin, rollups, prevRollups, prevRange) : null;
  const fullDay = (iso: string) => `${shortDay(iso)} ${iso.slice(0, 4)}`;
  const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? "una de las tiendas";
  const subOf = (copy: { sub: string[] } | null) => (copy?.sub.length ? `${SEP}${copy.sub.join(SEP)}` : "");
  const originCopy = origin.status === "ok" ? coverageCopy(origin.plan, storeName, fullDay) : null;
  const originNote =
    origin.status === "sin_migracion"
      ? `Falta aplicar la migración 0268 en la base: mientras tanto ${singleStore ? "estas cifras y «Ventas por día»" : "estas cifras, «Ventas por día» y «Por tienda»"} cuentan solo los pedidos del bot de Kapso.`
      : origin.status === "sin_cobertura"
        ? noCoverageCopy(origin.plan, storeName, fullDay).note
        : origin.status === "error"
          ? `No se pudieron contar todas las ventas (${origin.message}). Mientras tanto estas cifras cuentan solo los pedidos del bot de Kapso.`
          : null;
  // La cabecera: todas las ventas o, en la vista anterior, las del bot. El
  // anterior solo existe si se puede comparar (cada tienda lo contaba entero).
  const head = period
    ? {
        revenue: period.totals.revenue,
        orders: period.totals.orders,
        aov: period.totals.aov,
        cancelled: period.totals.cancelled,
        prev: period.prev ? { revenue: period.prev.revenue, orders: period.prev.orders, aov: period.prev.aov } : null,
      }
    : {
        revenue: totals.revenue,
        orders: totals.ordersCount,
        aov: totals.aov,
        cancelled: totals.cancelledOrders,
        prev: hasPrev ? { revenue: prev.revenue, orders: prev.ordersCount, aov: prev.aov } : null,
      };
  const headCmp = head.prev
    ? comparePeriods(
        { ordersCount: head.orders, revenue: head.revenue, aov: head.aov },
        { ordersCount: head.prev.orders, revenue: head.prev.revenue, aov: head.prev.aov },
      )
    : null;
  /** «del bot» en las etiquetas de la vista anterior; nada cuando cuentan todas las ventas. */
  const of = period ? "" : " del bot";
  // «Conversión del bot»: pedidos que cerró el bot ÷ conversaciones, los dos en
  // la ventana de cada tienda. En la vista anterior, los cierres diarios.
  const bot = period
    ? period.bot
    : {
        orders: totals.ordersCount,
        conversations: totals.conversationsCount,
        rate: totals.conversationsCount ? totals.conversionRate : null,
        prev: hasPrev
          ? { orders: prev.ordersCount, conversations: prev.conversationsCount, rate: prev.conversationsCount ? prev.conversionRate : null }
          : null,
      };
  const botDelta = bot.prev && bot.rate != null && bot.prev.rate != null ? (bot.rate - bot.prev.rate) * 100 : null;

  // ── CPA del periodo (MOM §17.7) ────────────────────────────────────────────
  // Solo con la cabecera de todas las ventas (`period`) y si alguna tienda tiene
  // Meta: sin Meta no hay nada que dividir y las cifras no se enseñan.
  const cpa = period && periodCpa?.status === "ok" ? periodCpa.cpa : null;
  const cpaError = period && periodCpa?.status === "error" ? periodCpa.message : null;
  const showCpa = cpaError != null || (cpa != null && cpa.stores.some((s) => s.state !== "sin_meta"));
  const cpaOf = new Map<string, StoreCpa>((cpa?.stores ?? []).map((s) => [s.storeId, s]));
  const storeCurrency = (id: string) => stores.find((s) => s.id === id)?.currency ?? currency;
  const listNames = (ids: string[]) => ids.map(storeName).join(", ");
  const cpaFigures = (() => {
    if (!showCpa) return null;
    if (cpaError || !cpa) {
      return {
        spend: "—",
        spendSub: `No se pudo leer el gasto de Meta${cpaError ? ` (${cpaError})` : ""}.`,
        value: "—",
        sub: "sin gasto no hay CPA",
      };
    }
    const okStores = cpa.stores.filter((s) => s.state === "ok");
    if (!okStores.length) {
      const why = cpa.noSync.length
        ? `La última sincronización de Meta falló${singleStore ? "" : ` en ${listNames(cpa.noSync)}`}.`
        : "Meta se sincroniza a las 5:15 am: el gasto de hoy entra mañana.";
      return { spend: "—", spendSub: why, value: "—", sub: "aún sin un día con el gasto completo" };
    }
    if (cpa.spend == null || !cpa.currency) {
      return {
        spend: "—",
        spendSub: "Las tiendas están en monedas distintas: el gasto de cada una, en «Por tienda».",
        value: "—",
        sub: "uno por tienda, en «Por tienda»",
      };
    }
    const notes: string[] = [];
    if (cpa.cut) notes.push(cpa.through ? `hasta el ${shortDay(cpa.through)}` : "hasta el último día completo de cada tienda");
    if (cpa.converted) notes.push(cpa.currency === "PEN" ? `US$ a S/ ${USD_TO_PEN_LABEL}` : `cambio fijo de ${USD_TO_PEN_LABEL} entre US$ y S/`);
    if (cpa.unknownCurrencies.length) notes.push(`sin el gasto en ${cpa.unknownCurrencies.join(", ")}`);
    if (cpa.partial.length) notes.push(`a la última sincronización le faltó alguna cuenta${singleStore ? "" : ` (${listNames(cpa.partial)})`}`);
    if (!singleStore && cpa.noMeta.length) notes.push(`${listNames(cpa.noMeta)} sin Meta: sus pedidos no cuentan`);
    if (!singleStore && cpa.noSync.length) notes.push(`${listNames(cpa.noSync)} sin sincronizar: no cuenta`);
    if (!singleStore && cpa.noDays.length) notes.push(`${listNames(cpa.noDays)} aún sin un día completo`);
    const spendSub = notes.length ? notes.join(SEP) : "todas las cuentas de Meta, sin hoy";
    return {
      spend: money(cpa.spend, cpa.currency),
      spendSub: spendSub.charAt(0).toUpperCase() + spendSub.slice(1),
      value: cpa.cpa != null ? formatCurrency(cpa.cpa, cpa.currency) : "—",
      sub: cpa.orders
        ? `${money(cpa.spend, cpa.currency)} ÷ ${nf.format(cpa.orders)} ${cpa.orders === 1 ? "pedido" : "pedidos"}${cpa.cut ? " de esos días" : ""}`
        : "sin pedidos en los días con gasto",
    };
  })();

  const originBanner = originCopy?.title ? (
    <Banner tone="info" role="status" title={originCopy.title}>
      {originCopy.body}
    </Banner>
  ) : null;
  /** «comparado con …» tras el rango, en la línea bajo «Ventas del periodo». */
  const compare = head.prev ? `${SEP}comparado con ${prevRange.from === prevRange.to ? "el " : ""}${rangeLabel(prevRange)}` : null;
  return {
    totals, prev, hasPrev, prevRange, period, fullDay, storeName, subOf, originCopy, originNote, head, headCmp, of,
    bot, botDelta, cpa, cpaError, showCpa, cpaOf, storeCurrency, listNames, cpaFigures, originBanner, compare,
  };
}
export type PeriodHeadline = ReturnType<typeof periodHeadline>;

/** Los enlaces del periodo (chips, meses, tiendas y CSV): solo dependen del rango y de las tiendas. */
export function periodLinks({
  stores,
  scope,
  range,
  timezone,
  now,
  singleStore,
}: {
  stores: StoreSummary[];
  scope: "all" | string;
  range: DateRange;
  timezone: string;
  now: string;
  singleStore?: StoreSummary;
}) {
  const exportQs = new URLSearchParams({ from: range.from, to: range.to });
  if (scope !== "all") exportQs.set("storeId", scope);
  const exportBase = exportQs.toString();

  // ── Periodo: chips, meses y enlaces de tienda ──────────────────────────────
  const basePath = scope === "all" ? "/dashboard" : `/dashboard/${scope}`;
  const hrefFor = (r: DateRange, path = basePath) => `${path}?${new URLSearchParams({ from: r.from, to: r.to })}`;
  const sameRange = (r: DateRange) => r.from === range.from && r.to === range.to;
  // Presets en el día LOCAL de la tienda, como los de Productividad.
  const localDay = (offset: number): DateRange => {
    const d = tzParts(new Date(Date.parse(now) - offset * 86_400_000).toISOString(), timezone).date;
    return { from: d, to: d };
  };
  // «3 días» (owner, 14-12-2026): hoy y los 3 días anteriores («hoy, últimos 3 días sería 10, 11, 12 y 13»).
  const lastThree = defaultRange(4, timezone, now);
  const presets: { label: string; r: DateRange; title?: string }[] = [
    { label: "Hoy", r: localDay(0) },
    { label: "Ayer", r: localDay(1) },
    { label: "3 días", r: lastThree, title: `Hoy y los 3 días anteriores (${rangeLabel(lastThree)})` },
    ...[7, 30, 90].map((d) => ({ label: `${d} días`, r: defaultRange(d, timezone, now) })),
  ];
  const periods: PeriodLink[] = presets.map(({ label, r, title }) => ({ label, href: hrefFor(r), active: sameRange(r), title }));
  const months = recentMonths(timezone, now, "2025-01", 12);
  const monthRange = (m: string, i: number) => (i === 0 ? (monthView(m, timezone, now)?.range ?? fullMonthRange(m)) : fullMonthRange(m));
  const monthChips: PeriodLink[] = months.slice(0, 2).map((m, i) => {
    const r = monthRange(m.month, i);
    return { label: i === 0 ? "Este mes" : m.label.split(" ")[0]!, href: hrefFor(r), active: sameRange(r) };
  });
  const otherMonths = months.slice(2).map((m) => ({ month: m.month, label: m.label, href: hrefFor(fullMonthRange(m.month)) }));
  const otherMonth = months.slice(2).find((m) => sameRange(fullMonthRange(m.month)))?.month ?? null;
  const storeLinks = stores.map((s) => ({ value: s.id, label: s.name, href: hrefFor(range, `/dashboard/${s.id}`) }));

  const scopeLabel = singleStore ? singleStore.name : stores.length > 1 ? "todas las tiendas" : (stores[0]?.name ?? "");
  const periodMeta = `${rangeLabel(range)}${SEP}${scopeLabel}`;
  const storeFilter = { value: scope === "all" ? "" : scope, allHref: hrefFor(range, "/dashboard") };
  return { exportBase, basePath, periods, monthChips, otherMonths, otherMonth, storeLinks, storeFilter, scopeLabel, periodMeta };
}
export type PeriodLinks = ReturnType<typeof periodLinks>;

/** El marco del tablero: el título, «Cómo van las ventas» y la operación; debajo, el periodo. */
export function ExecutiveFrame({
  stores,
  singleStore,
  today,
  operations,
  children,
}: {
  stores: StoreSummary[];
  singleStore?: StoreSummary;
  today?: ReactNode;
  operations?: ReactNode;
  children: ReactNode;
}) {
  const storeList = new Intl.ListFormat("es", { type: "conjunction" }).format(stores.map((s) => s.name));
  return (
    <ConsolidadoNav>
      <div className="flex flex-col gap-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em] text-ink-900">
              {singleStore ? singleStore.name : "Consolidado"}
            </h1>
            <p className="mt-0.5 text-sm text-ink-500">
              {singleStore ? singleStore.shopify_domain : stores.length > 1 ? `${stores.length} tiendas: ${storeList}` : storeList}
            </p>
          </div>
          {singleStore && (
            <Link href={`/dashboard/${singleStore.id}/settings`} className={opsButtonClass("secondary", "md", "pointer-coarse:h-11")}>
              Ajustes de la tienda
            </Link>
          )}
        </header>

        {today}

        {operations}

        {children}
      </div>
    </ConsolidadoNav>
  );
}

/**
 * «Ventas del periodo», sus CSV y los filtros. Solo depende del rango y de las
 * tiendas; `compare` («comparado con …») llega con las cifras y puede venir
 * dentro de su propio Suspense.
 */
export function PeriodHeading({ links, range, compare }: { links: PeriodLinks; range: DateRange; compare?: ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id="ventas-periodo" className="text-xl font-semibold leading-7 text-ink-900">
            Ventas del periodo
          </h2>
          <p className="mt-0.5 text-sm text-ink-500 first-letter:uppercase">
            {rangeLabel(range)}
            {compare}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href={`/api/export?kind=orders&${links.exportBase}`} className={opsButtonClass("ghost", "sm", "pointer-coarse:h-11")}>
            <IconDownload />
            Órdenes CSV
          </a>
          <a href={`/api/export?kind=rollups&${links.exportBase}`} className={opsButtonClass("ghost", "sm", "pointer-coarse:h-11")}>
            <IconDownload />
            Resumen diario del bot CSV
          </a>
        </div>
      </div>

      <ConsolidadoFilters
        basePath={links.basePath}
        range={range}
        periods={links.periods}
        months={links.monthChips}
        otherMonths={links.otherMonths}
        otherMonth={links.otherMonth}
        stores={links.storeLinks}
        store={links.storeFilter}
      />
    </>
  );
}

/**
 * Las cifras del periodo: ingresos, pedidos y ticket contra el anterior y, con Meta, el gasto y el CPA.
 * Con `ticket` y todas las ventas contadas, «Ticket promedio» abre su panel con
 * el ticket de otros periodos (owner, 18-12-2026; MOM §17.4).
 */
export function PeriodFigures({
  h,
  currency,
  ticket,
}: {
  h: PeriodHeadline;
  currency: string;
  ticket?: { tienda: string | null; range: DateRange; meta: string };
}) {
  const { originNote, originBanner, cpaFigures, head, headCmp, period, of } = h;
  const ticketProps = {
    label: `Ticket promedio${of}`,
    value: money(head.aov, currency),
    delta: headCmp ? <Change pct={headCmp.aovDeltaPct} /> : undefined,
    className: cpaFigures ? "col-span-2 xl:col-span-1" : "col-span-2 lg:col-span-1",
  };
  return (
    <>
      {originNote && (
        <Banner tone="warn" role="status" title="Estas cifras solo ven los pedidos del bot">
          {originNote}
        </Banner>
      )}
      {originBanner}
      <dl className={cn(FIGURE_FRAME, cpaFigures ? "grid-cols-2 xl:grid-cols-5" : "grid-cols-2 lg:grid-cols-3")}>
        <Figure
          label={`Ingresos${of}`}
          value={money(head.revenue, currency)}
          delta={headCmp ? <Change pct={headCmp.revenueDeltaPct} /> : undefined}
          sub={
            head.prev
              ? `antes ${money(head.prev.revenue, currency)}`
              : period
                ? "sin comparar: el anterior no tiene todas las ventas"
                : "sin periodo anterior con datos"
          }
        />
        <Figure
          label={`Pedidos${of}`}
          value={nf.format(head.orders)}
          delta={headCmp ? <Change pct={headCmp.ordersDeltaPct} /> : undefined}
          sub={head.cancelled ? `${nf.format(head.cancelled)} cancelados aparte` : undefined}
        />
        {/* Solo con todas las ventas: el panel compara el mismo cálculo, no el de los pedidos del bot. */}
        {ticket && period ? (
          <TicketFigure
            {...ticketProps}
            tienda={ticket.tienda}
            viewed={{ range: ticket.range, aov: head.aov, orders: head.orders }}
            currency={currency}
            meta={ticket.meta}
          />
        ) : (
          <Figure {...ticketProps} />
        )}
        {cpaFigures && (
          <>
            <Figure label="Gasto en Meta" value={cpaFigures.spend} sub={cpaFigures.spendSub} />
            <Figure label="CPA del periodo" value={cpaFigures.value} sub={cpaFigures.sub} />
          </>
        )}
      </dl>
    </>
  );
}

/** Mientras llegan las cifras: el marco de las cinco, en su sitio. */
export function PeriodFiguresSkeleton() {
  return (
    <div aria-busy="true" aria-label="Cargando las cifras del periodo" className={cn(FIGURE_FRAME, "grid-cols-2 xl:grid-cols-5")}>
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className={cn("flex flex-col bg-white px-4 py-3", i === 2 && "col-span-2 xl:col-span-1")}>
          <Skeleton className="h-4 w-20" />
          <Skeleton className="mt-1.5 h-6 w-28" />
          <Skeleton className="mt-1.5 h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

/** Mientras llegan los módulos: los cinco grupos de la rejilla, en su sitio. */
export function ModuleBoardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Cargando los módulos" className="flex flex-col gap-5">
      {[4, 4, 5, 4, 3].map((n, g) => (
        <div key={g}>
          <Skeleton className="mb-2 h-4 w-44" />
          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg bg-line shadow-control ring-1 ring-line md:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: n }).map((_, i) => (
              <div key={i} className={cn("flex flex-col bg-white px-4 py-3 md:min-h-[172px]", n === 5 && i === 4 && "md:col-span-2 xl:col-span-4")}>
                <Skeleton className="h-4 w-32" />
                <Skeleton className="mt-1.5 h-6 w-24" />
                <Skeleton className="mt-1.5 h-3 w-40" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ExecutiveDashboard({
  stores,
  scope,
  range,
  rollups,
  prevRollups,
  orders,
  productOrders,
  conversations,
  ops,
  currency,
  timezone,
  singleStore,
  leads,
  adNames,
  waNumbers,
  attribution,
  closing,
  origin,
  sourceConversion,
  metaSpend,
  emailArrivals,
  campaignDeliveries,
  campaignLeads,
  campaignOrders,
  metaAdPerformance,
  webAdOrders,
  metaAdCatalog,
  periodCpa,
  productCpa,
  canAssignProducts = false,
  today,
  operations,
  nowIso,
  part = "all",
}: {
  stores: StoreSummary[];
  scope: "all" | string;
  range: DateRange;
  rollups: DailyRollupRow[];
  prevRollups: DailyRollupRow[];
  orders: OrderRow[];
  /** Las líneas de TODAS las ventas del periodo, para «Productos» y «Patrón de horas». Sin ellas (o null: no llegaron enteras), las del bot, y lo dice. */
  productOrders?: OrderRow[] | null;
  /** Las conversaciones del periodo: su resumen (0384) o, sin él, las filas. */
  conversations: ConversationRow[] | ConversationSummary;
  ops: Record<string, unknown>;
  currency: string;
  timezone: string;
  singleStore?: StoreSummary;
  leads?: LeadRow[];
  adNames?: Record<string, AdMeta>;
  waNumbers?: Record<string, WaNumber>;
  /** OBLIGATORIA a propósito. Era opcional, y el Consolidado simplemente no la
   *  pasaba: caía a un reparto binario por etiqueta que contaba como BOT todo lo
   *  que una asesora había trabajado, y encima se quedaba sin el módulo de
   *  fuente y cierre. Que el tipo lo exija impide que vuelva a pasar en silencio. */
  attribution: SalesAttribution;
  /** Quién cerró TODAS las ventas de la tienda (MOM §17.3, función 0259). Sin
   *  él —o sin la migración— «Canal de cierre» vuelve a la vista anterior, que
   *  solo ve los pedidos del bot, y lo dice. */
  closing?: ClosingChannelResult;
  /** TODAS las ventas por tienda, día y canal (MOM §17.4, función 0268): la
   *  cabecera, «Ventas por día» y «Por tienda». Obligatoria por la misma razón
   *  que `attribution`: sin ella la cabecera volvería a contar solo el bot en
   *  silencio. Sin la migración, la vista anterior con un aviso. */
  origin: OriginSalesResult;
  /** Conversión de cada fuente de leads, cohorte de 7 días (MOM §17.4). */
  sourceConversion: SourceConversionResult;
  metaSpend?: number | null;
  /** Las ventas web que llegaron por un correo, para la línea aparte de «Fuente de las ventas del bot» (MOM §17.4). */
  emailArrivals?: EmailArrivalSummary | null;
  campaignDeliveries?: import("@/lib/types").CampaignDeliveryOutcome[];
  campaignLeads?: LeadRow[];
  campaignOrders?: OrderRow[];
  metaAdPerformance?: import("@/lib/types").MetaAdPerformance[];
  /** Los pedidos del carrito COD de la web, que no llegan por ningún lead.
   *  Sin esto, el panel enseñaba en cero a 32 campañas que sí venden. */
  webAdOrders?: import("@/lib/cod-cart-attribution").WebAdOrder[];
  metaAdCatalog?: import("@/lib/cod-cart-attribution").AnuncioMeta[];
  /** CPA del periodo (MOM §17.7): el gasto de todas las cuentas de Meta ÷ todos
   *  los pedidos, en los días con el gasto completo. null: la cabecera no
   *  cuenta todas las ventas, y el CPA no se muestra. */
  periodCpa?: PeriodCpaResult | null;
  /** CPA por producto (MOM §17.8), calculado en el servidor. null: no se muestra (como el CPA del periodo). */
  productCpa?: ProductCpaResult | null;
  /** Quien ve el tablero puede confirmar el producto de una campaña (`leads.map_ads`). */
  canAssignProducts?: boolean;
  /** «Cómo van las ventas» (MOM §17.5): hoy, la semana o el mes contra el anterior, lo primero bajo la cabecera. */
  today?: ReactNode;
  /** La operación del MOM (excepciones e indicadores), entre la cabecera y el periodo. */
  operations?: ReactNode;
  /** Para la vista previa; por defecto, ahora. */
  nowIso?: string;
  /** «all»: el tablero entero. «board»: solo la rejilla de módulos, para el
   *  Consolidado, que enseña antes el marco, los filtros y las cifras (16-12-2026). */
  part?: "all" | "board";
}) {
  const names: Record<string, string> = Object.fromEntries(stores.map((s) => [s.id, s.name]));
  const series = rollupSeries(rollups);
  const now = nowIso ?? new Date().toISOString();
  // La cabecera del periodo (todas las ventas, el anterior y el CPA): la misma
  // función la usa la página para enseñarla antes que los módulos.
  const h = periodHeadline({ stores, singleStore, range, currency, rollups, prevRollups, origin, periodCpa });
  const { totals, prev, hasPrev, prevRange, period, fullDay, storeName, subOf, originCopy, originBanner, head, headCmp, of, bot, botDelta, cpa, showCpa, cpaOf, storeCurrency } = h;
  const links = periodLinks({ stores, scope, range, timezone, now, singleStore });
  const { exportBase, periodMeta, scopeLabel } = links;
  /** La celda de una tienda en «Por tienda»: el CPA y el gasto, o por qué no hay. */
  const storeCpaCell = (id: string): { spend: string; cpa: string; note?: string } => {
    const s = cpaOf.get(id);
    if (!s) return { spend: "—", cpa: "—" };
    if (s.state === "sin_meta") return { spend: "—", cpa: "—", note: "sin Meta" };
    if (s.state === "sin_sync") return { spend: "—", cpa: "—", note: "sin sincronizar" };
    if (s.state === "sin_dias") return { spend: "—", cpa: "—", note: "sin un día completo" };
    const cur = storeCurrency(id);
    return {
      spend: money(s.spend, cur),
      cpa: s.cpa != null ? formatCurrency(s.cpa, cur) : "—",
      note: s.cut && s.window ? `hasta el ${shortDay(s.window.to)}` : undefined,
    };
  };
  /** El rango que de verdad cuenta: en una sola tienda recortada, desde su primer día. */
  const countedMeta = (plan: WindowPlan | null) => {
    const w = plan && !plan.multiStore ? plan.windows[0] : undefined;
    return w?.clipped ? `${rangeLabel({ from: w.from, to: w.to })}${SEP}${scopeLabel}` : periodMeta;
  };

  // by-store totals (from rollups, authoritative beyond the order cap)
  const storeAgg = new Map<string, { orders: number; revenue: number; conversations: number }>();
  for (const r of rollups) {
    const t = storeAgg.get(r.store_id) ?? { orders: 0, revenue: 0, conversations: 0 };
    t.orders += r.orders_count;
    t.revenue += Number(r.revenue);
    t.conversations += r.conversations_count;
    storeAgg.set(r.store_id, t);
  }
  const byStore = [...storeAgg.entries()]
    .map(([id, t]) => ({
      id,
      name: names[id] ?? id,
      orders: t.orders,
      revenue: t.revenue,
      aov: t.orders ? t.revenue / t.orders : 0,
      conv: t.conversations ? t.orders / t.conversations : null,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const fine = funnelFineLink(orders, conversations);
  const breakdown = businessBreakdown(orders);
  const products = topProducts(productOrders ?? orders, Number.POSITIVE_INFINITY);
  const productsOfAll = productOrders != null;
  // El patrón de horas de una tienda: sus ventas de cualquier canal; solo el bot
  // si no llegan las de todas (owner, 31-10-2026).
  const pattern = singleStore ? dateHourPattern(productOrders ?? orders, timezone) : null;

  // Leads-derived (Phase B)
  const leadList = leads ?? [];
  const loss = lossReasons(leadList);
  // El ticket de todas las ventas: lo que vale, en promedio, una compra.
  const lostRev = lostRevenueByReason(loss, head.aov);
  // Los canales por etiquetas de los pedidos del bot salen de la MISMA
  // atribución que alimenta el panel de «Fuente». Ya no son el «Canal de
  // cierre» de la tienda (MOM §17.3): solo los usa la vista de respaldo cuando
  // la función 0259 no responde.
  const channels = attribution.channels;
  const cartStats = cartRecovery(leadList, orders);
  const campaignStats = campaignBreakdown(
    campaignLeads ?? leadList,
    campaignOrders ?? orders,
    adNames ?? {},
    campaignDeliveries ?? [],
    metaAdPerformance ?? [],
    webAdOrders ?? [],
    metaAdCatalog ?? [],
  );
  // Lo que el carrito COD vendió y no se pudo colgar de un anuncio concreto. Se
  // enseña para que ese dinero no desaparezca de la tabla sin decir nada.
  const webSuelto = webNoAtribuido(campaignLeads ?? leadList, webAdOrders ?? [], metaAdCatalog ?? []);
  const campaignTrend = campaignDailyTrend(campaignLeads ?? leadList, adNames ?? {}, timezone);
  const waStats = leadsByWaNumber(leadList, orders);
  const funnelStages = conversationalFunnel({
    conversations,
    leads: leadList,
    orders,
    inboundMessages: totals.inboundMessages || null,
  });
  const health = funnelHealth(funnelStages);
  const hasRt = totals.avgFirstResponseSeconds != null;

  const opsStores = singleStore ? [singleStore] : stores;

  // ── Los días del periodo (con los vacíos en cero) ──────────────────────────
  // Los del bot salen de los cierres diarios; los de todas las ventas, desde el
  // primer día que cuenta alguna tienda.
  const byDate = new Map(series.map((s) => [s.date, s]));
  const legacyDays: DayPoint[] = daysOf(range).map(
    (date) => byDate.get(date) ?? { date, orders: 0, revenue: 0, conversations: 0, conversionRate: 0 },
  );
  const saleDays: { date: string; orders: number; revenue: number }[] = period ? period.days : legacyDays;
  const botDays: DayPoint[] = period
    ? period.days.map((d) => ({ date: d.date, orders: d.botOrders, revenue: 0, conversations: d.conversations, conversionRate: d.botRate }))
    : legacyDays;
  const nDays = saleDays.length;
  const soldDays = saleDays.filter((d) => d.orders > 0 || d.revenue !== 0);
  const sold = soldDays.length > 0;
  const best = sold ? soldDays.reduce((a, b) => (b.revenue > a.revenue ? b : a)) : null;
  // Los grupos de cierre que vendieron en el periodo, en su orden canónico.
  const shownGroups = period ? CLOSING_GROUPS.filter((g) => period.totals.byGroup[g].orders > 0) : [];
  const groupSeries = shownGroups.map((g) => ({ key: g, label: GROUP_LABEL[g], color: CLOSING_GROUP_SHADE[g] }));
  const groupRows = (pick: (a: { orders: number; revenue: number }) => number) =>
    (period?.days ?? []).map((d) => ({ date: d.date, ...Object.fromEntries(shownGroups.map((g) => [g, pick(d.byGroup[g])])) }));

  // ── Celdas ─────────────────────────────────────────────────────────────────
  const salesFigures = (
    <dl className={cn(FIGURE_FRAME, "grid-cols-1 shadow-none sm:grid-cols-3")}>
      <Figure label={`Ingresos${of}`} value={money(head.revenue, currency)} delta={headCmp ? <Change pct={headCmp.revenueDeltaPct} /> : undefined} />
      <Figure label={`Pedidos${of}`} value={nf.format(head.orders)} delta={headCmp ? <Change pct={headCmp.ordersDeltaPct} /> : undefined} />
      <Figure label={`Ticket promedio${of}`} value={money(head.aov, currency)} delta={headCmp ? <Change pct={headCmp.aovDeltaPct} /> : undefined} />
    </dl>
  );
  const ventasDia: ModuleCell = {
    id: "ventas-dia",
    title: "Ventas por día",
    figure: money(nDays ? head.revenue / nDays : 0, currency),
    sub: sold
      ? `promedio por día${best && nDays > 1 ? `${SEP}mejor día ${shortDay(best.date)}, ${money(best.revenue, currency)}` : ""}${period ? subOf(originCopy) : `${SEP}solo el bot`}`
      : subOf(originCopy)
        ? `Sin ventas en lo contado${subOf(originCopy)}`
        : `Sin ventas${of} en el periodo`,
    tone: sold ? undefined : "muted",
    glyph:
      nDays > 1 && sold ? (
        <ColumnsGlyph
          values={saleDays.map((d) => d.revenue)}
          highlight={best ? saleDays.findIndex((d) => d.date === best.date) : undefined}
          label={`Ingresos por día; resaltado el mejor día${best ? `, ${shortDay(best.date)}` : ""}`}
        />
      ) : undefined,
    panel: sold
      ? {
          meta: period ? `Todas las ventas${SEP}${countedMeta(origin.status === "ok" ? origin.plan : null)}` : `Pedidos del bot${SEP}${periodMeta}`,
          width: "max-w-[760px]",
          body: (
            <div className="flex flex-col gap-6">
              {originBanner}
              {salesFigures}
              {period ? (
                <>
                  <PanelSection title="Ingresos por día" help="Cada día partido por quién cerró la venta, con la regla de «Canal de cierre».">
                    <Legend items={groupSeries.map((g) => ({ label: g.label, color: g.color }))} />
                    <StackedDailyBars rows={groupRows((a) => a.revenue)} series={groupSeries} currency={currency} kind="money" />
                  </PanelSection>
                  <PanelSection title="Pedidos por día" help="El mismo eje de días; cada medida en su propio gráfico.">
                    <StackedDailyBars rows={groupRows((a) => a.orders)} series={groupSeries} kind="count" height={180} />
                  </PanelSection>
                  <PanelSection title="Día por día">
                    <OriginDayTable days={period.days} groups={shownGroups} currency={currency} />
                  </PanelSection>
                </>
              ) : (
                <>
                  <PanelSection title="Ingresos por día">
                    <DailyBars data={legacyDays.map((d) => ({ date: d.date, value: d.revenue }))} kind="money" currency={currency} name="Ingresos" />
                  </PanelSection>
                  <PanelSection title="Pedidos por día" help="El mismo eje de días; cada medida en su propio gráfico.">
                    <DailyBars data={legacyDays.map((d) => ({ date: d.date, value: d.orders }))} kind="count" name="Pedidos" height={160} />
                  </PanelSection>
                  <PanelSection title="Día por día">
                    <DayTable days={legacyDays} currency={currency} />
                  </PanelSection>
                </>
              )}
            </div>
          ),
        }
      : null,
  };

  const conversion: ModuleCell = {
    id: "conversion",
    title: "Conversión del bot",
    figure: bot.rate != null ? pct(bot.rate) : "—",
    tone: bot.conversations ? undefined : "muted",
    // Numerador y denominador solo de lo que cuenta: si alguna tienda queda
    // fuera o recortada, se dice aquí también.
    sub: bot.conversations
      ? `${nf.format(bot.orders)} pedidos del bot de ${nf.format(bot.conversations)} conversaciones${subOf(originCopy)}`
      : subOf(originCopy)
        ? `Sin conversaciones en lo contado${subOf(originCopy)}`
        : "Sin conversaciones en el periodo",
    glyph:
      botDays.length > 1 && bot.conversations ? (
        <LineGlyph values={botDays.map((d) => d.conversionRate ?? 0)} label="Conversión del bot por día" />
      ) : undefined,
    panel: bot.conversations
      ? {
          meta: period ? countedMeta(origin.status === "ok" ? origin.plan : null) : periodMeta,
          width: "max-w-[760px]",
          body: (
            <div className="flex flex-col gap-6">
              {originBanner}
              <p className="max-w-[68ch] text-[13px] leading-5 text-ink-600">
                {period
                  ? "Los pedidos que cerró el bot de Kapso sobre las conversaciones de los mismos días y tiendas. Lo que cerró una asesora, la web u otro canal no entra: eso está en «Canal de cierre» y, por fuente del lead, en «Conversión por fuente»."
                  : "Los pedidos con la etiqueta de Kapso sobre las conversaciones de cada día, de los cierres diarios: la vista anterior, que también cuenta como del bot la venta que cerró una asesora sobre un pedido del bot."}
              </p>
              <dl className={cn(FIGURE_FRAME, "grid-cols-1 shadow-none sm:grid-cols-3")}>
                <Figure
                  label="Conversión del bot"
                  value={bot.rate != null ? pct(bot.rate) : "—"}
                  delta={bot.prev ? <Change pct={botDelta} unit="pts" /> : undefined}
                />
                <Figure
                  label="Conversaciones"
                  value={nf.format(bot.conversations)}
                  delta={bot.prev ? <Change pct={pctDelta(bot.conversations, bot.prev.conversations)} /> : undefined}
                />
                <Figure
                  label="Pedidos del bot"
                  value={nf.format(bot.orders)}
                  delta={bot.prev ? <Change pct={pctDelta(bot.orders, bot.prev.orders)} /> : undefined}
                />
              </dl>
              <PanelSection title="Conversión por día" help="Pedidos del bot sobre conversaciones de cada día.">
                <DailyLine data={botDays.map((d) => ({ date: d.date, value: d.conversionRate ?? 0 }))} kind="pct" name="Conversión del bot" />
              </PanelSection>
              <PanelSection title="Conversaciones por día">
                <DailyBars data={botDays.map((d) => ({ date: d.date, value: d.conversations }))} kind="count" name="Conversaciones" height={160} />
              </PanelSection>
              <PanelSection title="Día por día">
                <DayTable days={botDays} ordersLabel="Pedidos del bot" currency={period ? undefined : currency} />
              </PanelSection>
            </div>
          ),
        }
      : null,
  };

  // «Por tienda»: todas las ventas de cada tienda en su ventana o, en la vista
  // anterior, los cierres diarios del bot.
  const storeRows = period
    ? period.stores.map((r) => ({
        id: r.storeId,
        name: names[r.storeId] ?? r.storeId,
        orders: r.orders,
        revenue: r.revenue,
        aov: r.aov,
        conv: r.botRate,
        advisorShare: r.revenue ? r.byGroup.humano.revenue / r.revenue : null,
      }))
    : byStore.map((r) => ({ ...r, advisorShare: null as number | null }));
  const topStore = storeRows[0];
  const storeCell: ModuleCell =
    singleStore && pattern
      ? {
          id: "horas",
          title: "Patrón de horas",
          figure: pattern.peak ? `${WEEKDAYS[pattern.peak.weekday]} ${String(pattern.peak.hour).padStart(2, "0")}:00` : "—",
          tone: pattern.peak ? undefined : "muted",
          sub: pattern.peak ? `el pico, con ${nf.format(pattern.peak.count)} órdenes${productsOfAll ? "" : " del bot"}${SEP}${timezone}` : productsOfAll ? "Sin órdenes en el periodo" : "Sin órdenes del bot en el periodo",
          glyph: pattern.peak ? (
            <ColumnsGlyph
              values={pattern.byHour}
              highlight={pattern.byHour.indexOf(Math.max(...pattern.byHour))}
              label={`Órdenes${productsOfAll ? "" : " del bot"} por hora del día; la hora con más resaltada`}
            />
          ) : undefined,
          panel: pattern.peak
            ? { meta: `${productsOfAll ? "Todas las ventas" : "Pedidos del bot"}${SEP}${periodMeta}${SEP}${timezone}`, width: "max-w-[640px]", body: <HourPattern pattern={pattern} /> }
            : null,
        }
      : {
          id: "tiendas",
          title: "Por tienda",
          figure: sold && topStore && head.revenue ? pct(topStore.revenue / head.revenue, 0) : "—",
          tone: sold && topStore ? undefined : "muted",
          sub:
            sold && topStore
              ? `de los ingresos${of} son de ${topStore.name}${subOf(originCopy)}`
              : subOf(originCopy)
                ? `Sin ventas en lo contado${subOf(originCopy)}`
                : storeRows.length
                  ? `Sin ventas${of} en el periodo`
                  : "Aún no hay tiendas con datos",
          glyph:
            sold && storeRows.length ? (
              <BarsGlyph rows={storeRows.slice(0, 3).map((r) => ({ label: r.name, value: r.revenue, display: money(r.revenue, currency) }))} />
            ) : undefined,
          // Sin ventas, el panel se abre igual si hay algo que decir de la
          // cobertura, como en «Canal de cierre».
          panel: (sold && storeRows.length) || originCopy?.title
            ? {
                meta: period ? `Todas las ventas${SEP}${rangeLabel(range)}` : `Pedidos del bot${SEP}${rangeLabel(range)}`,
                width: "max-w-[760px]",
                body: (
                  <div className="flex flex-col gap-4">
                    {originBanner}
                    <PanelSection
                      title="Resumen por tienda"
                      help={
                        period
                          ? `Todas las ventas de cada tienda desde el día en que cuenta. «De asesora» es la parte de los ingresos que cerró una asesora; la conversión del bot, los pedidos del bot sobre las conversaciones.${showCpa && cpa ? " El CPA es el gasto de todas las cuentas de Meta de la tienda entre todos sus pedidos, solo en los días con el gasto completo (sin hoy)." : ""}`
                          : "De los cierres diarios del bot de cada tienda; la conversión es pedidos sobre conversaciones."
                      }
                      aside={
                        period ? undefined : (
                          <a href={`/api/export?kind=rollups&${exportBase}`} className={opsButtonClass("secondary", "sm", "pointer-coarse:h-11")}>
                            <IconDownload />
                            CSV
                          </a>
                        )
                      }
                    >
                      <div className="overflow-x-auto">
                        <table className={cn("w-full text-sm", showCpa && cpa ? "min-w-[760px]" : "min-w-[600px]")}>
                          <thead>
                            <tr className="border-b border-line text-left">
                              <th scope="col" className={cn(TH, "pl-0")}>Tienda</th>
                              <th scope="col" className={cn(TH, "text-right")}>Pedidos</th>
                              <th scope="col" className={cn(TH, "text-right")}>Ingresos</th>
                              <th scope="col" className={cn(TH, "text-right")}>Ticket</th>
                              {period && <th scope="col" className={cn(TH, "text-right")}>De asesora</th>}
                              <th scope="col" className={cn(TH, showCpa && cpa ? "text-right" : "pr-0 text-right")}>{period ? "Conversión del bot" : "Conversión"}</th>
                              {showCpa && cpa && (
                                <>
                                  <th scope="col" className={cn(TH, "text-right")}>Gasto Meta</th>
                                  <th scope="col" className={cn(TH, "pr-0 text-right")}>CPA</th>
                                </>
                              )}
                            </tr>
                          </thead>
                          <tbody>
                            {storeRows.map((r) => (
                              <tr key={r.id} className="border-b border-line">
                                <td className="py-2.5 pr-3">
                                  <span className="block font-medium text-ink-900">{r.name}</span>
                                  <span className="mt-1.5 block h-1 w-full max-w-48 rounded-full bg-line">
                                    <span className="block h-full rounded-full bg-ink-500" style={{ width: `${head.revenue ? Math.max(2, (r.revenue / head.revenue) * 100) : 0}%` }} />
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{nf.format(r.orders)}</td>
                                <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-ink-900">{formatCurrency(r.revenue, currency)}</td>
                                <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{formatCurrency(r.aov, currency)}</td>
                                {period && (
                                  <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{r.advisorShare != null ? pct(r.advisorShare, 0) : "—"}</td>
                                )}
                                <td className={cn("py-2.5 text-right tabular-nums text-ink-700", showCpa && cpa ? "px-3" : "pl-3")}>{r.conv != null ? pct(r.conv) : "—"}</td>
                                {showCpa && cpa && (() => {
                                  const c = storeCpaCell(r.id);
                                  return (
                                    <>
                                      <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{c.spend}</td>
                                      <td className="py-2.5 pl-3 text-right tabular-nums">
                                        <span className="block font-semibold text-ink-900">{c.cpa}</span>
                                        {c.note && <span className="block text-xs text-ink-500">{c.note}</span>}
                                      </td>
                                    </>
                                  );
                                })()}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </PanelSection>
                  </div>
                ),
              }
            : null,
        };

  // La cifra grande son TODAS las unidades vendidas (owner, 04-12-2026): las
  // del más vendido ya salen en la primera barra, debajo (MOM §17.4.1).
  const units = soldUnits(products);
  const productos: ModuleCell = {
    id: "productos",
    title: "Productos",
    figure: products.length ? `${nf.format(units)} u` : "—",
    tone: products.length ? undefined : "muted",
    sub: products.length
      ? `unidades vendidas${productsOfAll ? "" : " por el bot"}, de ${nf.format(products.length)} ${products.length === 1 ? "producto" : "productos"}`
      : productsOfAll ? "Sin líneas de producto en el periodo" : "Sin líneas de producto del bot en el periodo",
    glyph: products.length ? (
      <BarsGlyph rows={products.slice(0, 3).map((p) => ({ label: p.title, value: p.quantity, display: `${nf.format(p.quantity)} u` }))} />
    ) : undefined,
    panel: products.length
      ? {
          meta: `${productsOfAll ? "Todas las ventas" : "Pedidos del bot"}${SEP}${periodMeta}`,
          width: "max-w-[720px]",
          body: (
            <PanelSection
              title={products.length === 1 ? "El producto vendido" : `Los ${products.length} productos, de más a menos unidades`}
              help="Debajo de cada producto, sus variantes (talla, color…) de más a menos unidades. Un producto junta sus variantes, sus SKU y su versión de Shopify y de WooCommerce. Las órdenes canceladas no cuentan."
            >
              <ProductsBreakdown products={products} currency={currency} />
            </PanelSection>
          ),
        }
      : null,
  };

  const topSource = attribution.sources[0];
  const fuente: ModuleCell = {
    id: "fuente",
    title: "Fuente de las ventas del bot",
    figure: topSource ? pct(topSource.pct / 100, 0) : "—",
    tone: topSource ? undefined : "muted",
    sub: topSource ? `de las ventas del bot vienen de ${topSource.label}` : "Sin pedidos del bot en el periodo para atribuir",
    glyph: attribution.total.orders ? (
      <StackGlyph
        parts={[...attribution.sources]
          .sort((a, b) => ATTRIBUTION_SOURCE_ORDER.indexOf(a.key) - ATTRIBUTION_SOURCE_ORDER.indexOf(b.key))
          .map((s) => ({ label: s.label, value: s.revenue, color: SOURCE_SERIES[s.key] ?? VIZ.ink300 }))}
      />
    ) : undefined,
    panel: attribution.total.orders
      ? {
          meta: `Pedidos del bot por fuente y cierre${SEP}${periodMeta}`,
          width: "max-w-[880px]",
          body: <SalesAttributionModule attribution={attribution} metaSpend={metaSpend ?? null} currency={currency} timezone={timezone} emailArrivals={emailArrivals ?? null} />,
        }
      : null,
  };

  // «Canal de cierre» (MOM §17.3): quién cerró TODAS las ventas de la tienda,
  // por la venta registrada de la asesora y no por etiquetas que la
  // sincronización con Shopify borra. Es LA tarjeta por origen (MOM §17.4): la
  // cabecera cuenta las mismas ventas. Si la función 0259 no está (deploy no
  // aplica migraciones), falla, o ninguna tienda cuenta en el periodo, vuelve la
  // vista anterior —solo pedidos del bot— con un aviso y sin cifra de cabecera:
  // su porcentaje sería el número equivocado.
  const closingSummary = closing?.status === "ok" ? closing.summary : null;
  const closingCopy = closing?.status === "ok" ? coverageCopy(closing.plan, storeName, fullDay) : null;
  const noCoverage = closing?.status === "sin_cobertura" ? noCoverageCopy(closing.plan, storeName, fullDay) : null;
  // El periodo anterior de cada canal sale de las mismas ventas por origen, y
  // solo si se puede comparar.
  const closingPrev = period?.prev ?? null;
  // Lo que cuenta qué, con los módulos que hay en ESTA página (en la de una
  // tienda «Por tienda» es «Patrón de horas»).
  const listFmt = new Intl.ListFormat("es", { type: "conjunction" });
  const allSalesModules = [
    "Las cifras de cabecera",
    "«Ventas por día»",
    ...(singleStore ? (productsOfAll ? ["«Patrón de horas»"] : []) : ["«Por tienda»"]),
    ...(productsOfAll ? ["«Productos»"] : []),
    "esta tarjeta",
    "«Conversión por fuente»",
  ];
  const botOnlyModules = [
    "«Conversión del bot»",
    ...(productsOfAll ? [] : ["Productos"]),
    "Fuente de las ventas del bot",
    "Embudo y su salud",
    "los ingresos de Carritos",
    "los ingresos de Números de WhatsApp",
    "Desglose de negocio",
    "Integridad",
    ...(singleStore && !productsOfAll ? ["Patrón de horas"] : []),
  ];
  const channelTotal = CHANNEL_COLS.reduce((s, c) => s + channels[c.key].revenue, 0);
  const legacyCanalNote =
    closing?.status === "sin_migracion"
      ? "Falta aplicar la migración 0259 en la base: mientras tanto este panel solo ve los pedidos del bot de Kapso y no puede contar las ventas de las asesoras."
      : noCoverage
        ? noCoverage.note
        : closing?.status === "error"
          ? `No se pudo calcular el canal de todas las ventas (${closing.message}). Esto es la vista anterior: solo los pedidos del bot de Kapso.`
          : null;
  const coverageSub = subOf(closingCopy);
  const closingSold = closingSummary ? closingSummary.total.revenue > 0 : false;
  const canal: ModuleCell = closingSummary
    ? {
        id: "canal",
        title: "Canal de cierre",
        figure: closingSold ? pct(closingSummary.byGroup.humano.revenue / closingSummary.total.revenue, 0) : "—",
        tone: closingSold ? undefined : "muted",
        sub: closingSold
          ? `de todas las ventas lo cerró una asesora${SEP}${money(closingSummary.byGroup.humano.revenue, currency)} de ${money(closingSummary.total.revenue, currency)}${coverageSub}`
          : coverageSub
            ? `Sin ventas en lo contado${coverageSub}`
            : "Sin ventas en el periodo",
        glyph: closingSold ? (
          <StackGlyph
            parts={CLOSING_GROUPS.map((g) => ({ label: GROUP_LABEL[g], value: closingSummary.byGroup[g].revenue, color: CLOSING_GROUP_SHADE[g] }))}
          />
        ) : undefined,
        // Sin ventas en lo contado, el panel se abre igual si hay algo que decir de
        // la cobertura: «Sin ventas» con una tienda fuera o un periodo recortado no
        // es lo mismo que una tienda sin ventas.
        panel:
          closingSold || closingCopy?.title
            ? {
                meta: `Todas las ventas de la tienda${SEP}${countedMeta(closing?.status === "ok" ? closing.plan : null)}`,
                width: "max-w-[880px]",
                body: (
                  <div className="flex flex-col gap-4">
                    {closingCopy?.title && (
                      <Banner tone="info" role="status" title={closingCopy.title}>
                        {closingCopy.body}
                      </Banner>
                    )}
                    {closingSold ? (
                      <>
                        <p className="max-w-[72ch] text-[13px] leading-5 text-ink-600">
                          Cada venta cae en un solo canal, así que los canales suman el total de la tienda: la venta que una asesora
                          registró en el dashboard es suya aunque el pedido lleve otra etiqueta. «Ayudados por asesora» marca lo que
                          cerró otro canal después de que una asesora gestionara a la clienta en los 7 días previos: ayudar no es cerrar,
                          por eso no se suma a la asesora.
                        </p>
                        <p className="max-w-[72ch] text-[13px] leading-5 text-ink-600">
                          {period
                            ? `${listFmt.format(allSalesModules)} cuentan todas las ventas${closingPrev ? ", y el cambio contra el periodo anterior sale de las mismas ventas" : "; no hay cambio contra el periodo anterior porque alguna tienda no lo contaba entero"}. ${listFmt.format(botOnlyModules)} siguen contando solo los pedidos del bot de Kapso.`
                            : "Esta tarjeta cuenta todas las ventas. Las cifras de cabecera y los demás módulos de «Ventas del periodo», salvo «Anuncios de Meta», cuentan por ahora solo los pedidos del bot de Kapso: lo dice el aviso de arriba."}
                        </p>
                        <p className="max-w-[72ch] text-[13px] leading-5 text-ink-600">
                          En los pedidos de Shopify, un carrito de EasySell que completó el bot de Kapso por WhatsApp cuenta como «Web»:
                          Shopify no le pone ninguna marca que lo distinga de uno que la clienta terminó sola. En WooCommerce el bot crea su
                          pedido con su marca y cuenta como «Bot de Kapso».
                        </p>
                        <ClosingChannels summary={closingSummary} currency={currency} prev={closingPrev} />
                      </>
                    ) : (
                      <p className="text-[13px] leading-5 text-ink-600">Sin ventas en lo contado.</p>
                    )}
                  </div>
                ),
              }
            : null,
      }
    : {
        id: "canal",
        title: "Canal de cierre",
        figure: !legacyCanalNote && channelTotal ? pct(channels.asesora.revenue / channelTotal, 0) : "—",
        tone: !legacyCanalNote && channelTotal ? undefined : "muted",
        sub: legacyCanalNote
          ? noCoverage
            ? noCoverage.sub
            : "Falta calcular todas las ventas"
          : channelTotal
            ? `lo cerró una asesora${SEP}${money(channels.asesora.revenue, currency)} de ${money(channelTotal, currency)}`
            : "Sin ventas en el periodo",
        glyph:
          !legacyCanalNote && channelTotal ? (
            <StackGlyph parts={CHANNEL_COLS.map((c) => ({ label: c.title, value: channels[c.key].revenue, color: CHANNEL_SHADE[c.key] }))} />
          ) : undefined,
        panel:
          channelTotal || legacyCanalNote
            ? {
                meta: periodMeta,
                width: "max-w-[760px]",
                body: (
                  <div className="flex flex-col gap-4">
                    {legacyCanalNote && (
                      <Banner tone="warn" role="status" title="Este panel no ve todas las ventas">
                        {legacyCanalNote}
                      </Banner>
                    )}
                    <p className="max-w-[68ch] text-[13px] leading-5 text-ink-600">
                      Tres canales y no dos: el bot asistido es una venta que cerró el bot después de que una asesora gestionara el lead. Asistir no
                      es cerrar, así que no se suma a la asesora.
                    </p>
                    <BotVsAdvisor channels={channels} currency={currency} />
                  </div>
                ),
              }
            : null,
      };

  // «Conversión por fuente» (MOM §17.4): una cohorte —los leads que llegaron
  // en el periodo y ya cumplieron 7 días— y si compraron en esos 7 días por
  // cualquier canal. No se compara con el periodo anterior: los últimos leads
  // de cualquier periodo todavía están madurando.
  const sc = sourceConversion;
  const scSummary = sc.status === "ok" ? sc.summary : null;
  const scPlan = sc.status === "ok" ? sc.plan : null;
  const scCopy = scPlan ? coverageCopy(scPlan, storeName, fullDay) : null;
  const scBorn = scSummary ? scSummary.sources.reduce((n, x) => n + x.born, 0) + scSummary.noRate.born : 0;
  const scCause = scSummary ? sourceNoRateCause(scSummary) : null;
  const scTop = scSummary ? scSummary.sources.filter((x) => x.rate != null).sort((a, b) => b.prospects - a.prospects).slice(0, 3) : [];
  const conversionFuente: ModuleCell = scSummary
    ? {
        id: "conversion-fuente",
        title: "Conversión por fuente",
        figure: scSummary.total.rate != null ? pct(scSummary.total.rate) : "—",
        tone: scSummary.total.rate != null ? undefined : "muted",
        sub:
          scSummary.total.rate != null
            ? `de ${nf.format(scSummary.total.prospects)} leads nuevos compraron en ${CONVERSION_DAYS} días${subOf(scCopy)}`
            : scCause === "ya_clientas"
              ? `Los leads con ${CONVERSION_DAYS} días ya eran clientas${subOf(scCopy)}`
              : scCause === "maduran"
                ? `${nf.format(scSummary.total.maturing)} leads todavía no cumplen ${CONVERSION_DAYS} días`
                : scCause === "sin_tasa"
                  ? "Solo leads sin tasa: venta telefónica o fuente no reconocida"
                  : `Sin leads nuevos en el periodo${subOf(scCopy)}`,
        glyph: scTop.length ? (
          <BarsGlyph rows={scTop.map((x) => ({ label: SOURCE_LABEL[x.key].title, value: x.rate ?? 0, display: pct(x.rate ?? 0) }))} />
        ) : undefined,
        panel: scBorn
          ? {
              meta: `Leads del periodo, por fuente${SEP}${countedMeta(scPlan)}`,
              width: "max-w-[880px]",
              body: (
                <div className="flex flex-col gap-4">
                  {scCopy?.title && (
                    <Banner tone="info" role="status" title={scCopy.title}>
                      {scCopy.body}
                    </Banner>
                  )}
                  <p className="max-w-[72ch] text-[13px] leading-5 text-ink-600">
                    De los leads que llegaron en el periodo y ya cumplieron {CONVERSION_DAYS} días, cuántos compraron en sus primeros{" "}
                    {CONVERSION_DAYS} días por cualquier canal: el bot, una asesora o la web. Las que ya eran clientas antes de escribir van
                    aparte: comprar otra vez no es convertir. Es una cohorte, así que no se compara con el periodo anterior.
                  </p>
                  <SourceConversion summary={scSummary} />
                  <p className="max-w-[72ch] text-[13px] leading-5 text-ink-600">
                    «Cierre de las asesoras» son las ventas que registraron en el periodo, también las que después se anularon, sobre los
                    leads distintos que trabajaron, de cualquier fuente y de cualquier fecha. Productividad suma esos leads por asesora, así
                    que allí un lead que trabajaron dos cuenta dos veces.
                  </p>
                </div>
              ),
            }
          : null,
      }
    : {
        id: "conversion-fuente",
        title: "Conversión por fuente",
        figure: "—",
        tone: "muted",
        sub:
          sc.status === "sin_migracion"
            ? "Falta aplicar la migración 0268"
            : sc.status === "sin_cobertura"
              ? noCoverageCopy(sc.plan, storeName, fullDay).sub
              : "No se pudo calcular",
        panel:
          sc.status === "error"
            ? {
                meta: periodMeta,
                width: "max-w-[560px]",
                body: (
                  <Banner tone="warn" role="status" title="No se pudo calcular la conversión por fuente">
                    {sc.message}
                  </Banner>
                ),
              }
            : null,
      };

  const roas = deliveredRoas(campaignStats, currency);
  const adSpend = campaignStats.filter((r) => sameCurrency(r.metaCurrency, currency) && !r.currencyConflict).reduce((s, r) => s + r.spend, 0);
  const adOrders = campaignStats.reduce((s, r) => s + r.pedidos, 0);
  const topAds = [...campaignStats].sort((a, b) => b.pedidos - a.pedidos || b.leads - a.leads).slice(0, 3);
  const anuncios: ModuleCell = {
    id: "anuncios",
    title: "Anuncios de Meta",
    figure: campaignStats.length ? (roas != null ? `${roas.toFixed(2)}×` : `${nf.format(adOrders)} pedidos`) : "—",
    tone: campaignStats.length ? undefined : "muted",
    sub: campaignStats.length
      ? roas != null
        ? `ROAS entregado${SEP}gasto ${money(adSpend, currency)}${SEP}${nf.format(adOrders)} pedidos`
        : `de ${nf.format(campaignStats.length)} anuncios${SEP}sin gasto comparable en ${currency}`
      : "Sin anuncios con leads o gasto en el periodo",
    glyph: topAds.length ? (
      <BarsGlyph rows={topAds.map((r) => ({ label: prettyAdName(r.label), value: r.pedidos, display: `${nf.format(r.pedidos)} ped.` }))} />
    ) : undefined,
    panel: campaignStats.length
      ? {
          meta: `${nf.format(campaignStats.length)} anuncios${SEP}${periodMeta}${SEP}gasto de Meta, ventas y entregas de Shopify y logística`,
          width: "max-w-[1320px]",
          body: (
            <div className="flex flex-col gap-4">
              {webSuelto.pedidos > 0 && (
                <Banner tone="warn" title={`${nf.format(webSuelto.pedidos)} pedidos de la web fuera de la tabla`}>
                  Llegaron por el carrito COD ({formatCurrency(webSuelto.ingresos, currency)}) sin decir de qué anuncio salieron. Se sabe la
                  campaña, no la creatividad, y repartirlos entre sus anuncios sería inventar cuál vendió. Se arregla en Meta: la plantilla de
                  URL de esas cuentas manda el nombre del anuncio donde debería mandar <code className="font-mono text-xs">{"{{ad.id}}"}</code>.
                </Banner>
              )}
              <CampaignTable
                rows={campaignStats}
                currency={currency}
                catalogStoreIds={scope === "all" ? stores.map((store) => store.id) : [scope]}
              />
            </div>
          ),
        }
      : null,
  };

  // ── CPA por producto (MOM §17.8) ───────────────────────────────────────────
  // Donde se ve el CPA del periodo: con la cabecera de todas las ventas. El
  // gasto de cada anuncio va al producto de su anuncio o de su campaña
  // confirmada; CPA ÷ ticket debajo de 16 %, escalar; más de 19 %, reducir.
  const productCpaData = period && productCpa?.status === "ok" && productCpa.data.stores.length ? productCpa.data : null;
  const productCpaError = period && productCpa?.status === "error" ? productCpa.message : null;
  const productRows = productCpaData?.stores.flatMap((st) => st.rows.map((r) => ({ ...r, currency: st.currency }))) ?? [];
  const toScale = productRows.filter((r) => r.signal === "escalar").length;
  const toKeep = productRows.filter((r) => r.signal === "mantener").length;
  const toReduce = productRows.filter((r) => r.signal === "reducir").length;
  const toConfirm = productCpaData?.stores.reduce((n, st) => n + st.campaigns.filter((c) => c.suggested).length, 0) ?? 0;
  const cpaCurrencies = new Set(productCpaData?.stores.map((st) => st.currency) ?? []);
  // El periodo elegido puede incluir hoy, que el CPA aún no cuenta: el panel dice hasta qué día llega (owner, 27-12-2026).
  const productEnds = [...new Set((productCpaData?.stores ?? []).map((s) => s.window.to))];
  const productDays = !productCpaData?.stores.some((s) => s.cut)
    ? "gasto de Meta de los días completos"
    : productEnds.length === 1
      ? `gasto y pedidos hasta el ${shortDay(productEnds[0]!)}`
      : "gasto y pedidos hasta el último día completo de cada tienda";
  const productCoverage =
    productCpaData && cpaCurrencies.size === 1
      ? (() => {
          const spend = productCpaData.stores.reduce((n, st) => n + st.spend, 0);
          return spend > 0 ? productCpaData.stores.reduce((n, st) => n + st.assignedSpend, 0) / spend : null;
        })()
      : null;
  const cpaProducto: ModuleCell | null =
    productCpaError != null
      ? {
          id: "cpa-producto",
          title: "CPA por producto",
          figure: "—",
          tone: "muted",
          sub: `No se pudo calcular (${productCpaError}).`,
        }
      : productCpaData
        ? {
            id: "cpa-producto",
            title: "CPA por producto",
            figure: productRows.length ? `${nf.format(toScale)} para escalar` : "—",
            tone: productRows.length ? (toScale ? "ok" : undefined) : "muted",
            sub: [
              productRows.length
                ? `${nf.format(toReduce)} para reducir${SEP}${nf.format(toKeep)} para mantener`
                : "Confirma el producto de cada campaña para verlo",
              productCoverage != null ? `${pct(productCoverage, 0)} del gasto con producto` : null,
              toConfirm ? `${nf.format(toConfirm)} ${toConfirm === 1 ? "campaña sugerida" : "campañas sugeridas"} por confirmar` : null,
            ]
              .filter(Boolean)
              .join(SEP),
            glyph: productRows.length ? (
              <BarsGlyph
                rows={[...productRows]
                  .sort((a, b) => b.spend - a.spend)
                  .slice(0, 3)
                  .map((r) => ({ label: r.title, value: r.spend, display: r.ratio != null ? pct(r.ratio) : "sin pedidos" }))}
              />
            ) : undefined,
            panel: {
              meta: `${periodMeta}${SEP}${productDays}${SEP}CPA ÷ ticket debajo de 16 %: escalar; más de 19 %: reducir`,
              width: "max-w-[1120px]",
              body: (
                <ProductCpaPanel data={productCpaData} storeNames={names} canAssign={canAssignProducts} single={!!singleStore || productCpaData.stores.length === 1} />
              ),
            },
          }
        : null;

  const trendDays = campaignTrend.rows.map((row) => campaignTrend.series.reduce((s, x) => s + Number(row[x.key] ?? 0), 0));
  const trendTotal = trendDays.reduce((s, v) => s + v, 0);
  const trendBySeries = campaignTrend.series.map((x, i) => ({
    ...x,
    color: trendColor(x.key, i),
    total: campaignTrend.rows.reduce((s, row) => s + Number(row[x.key] ?? 0), 0),
  }));
  const tendencia: ModuleCell = {
    id: "tendencia",
    title: "Leads por anuncio",
    figure: trendTotal ? `${nf.format(trendTotal)} leads` : "—",
    tone: trendTotal ? undefined : "muted",
    sub:
      campaignTrend.rows.length > 1
        ? `de anuncios, por día${SEP}los ${Math.min(5, campaignTrend.series.filter((s) => s.key !== "otros").length)} principales y otros`
        : trendTotal
          ? "Hace falta más de un día con leads de anuncios"
          : "Sin leads de anuncios en el periodo",
    glyph: campaignTrend.rows.length > 1 ? <LineGlyph values={trendDays} label="Leads de anuncios por día" /> : undefined,
    panel:
      campaignTrend.rows.length > 1
        ? {
            meta: periodMeta,
            width: "max-w-[880px]",
            body: (
              <div className="flex flex-col gap-6">
                <PanelSection title="Leads por día" help="Una línea por anuncio: los cinco con más leads y el resto en «Otros».">
                  <Legend items={trendBySeries.map((s) => ({ label: s.label, color: s.color }))} />
                  <TrendLines rows={campaignTrend.rows} series={campaignTrend.series} />
                </PanelSection>
                <PanelSection title="Por anuncio">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left">
                        <th scope="col" className={cn(TH, "pl-0")}>Anuncio</th>
                        <th scope="col" className={cn(TH, "text-right")}>Leads</th>
                        <th scope="col" className={cn(TH, "pr-0 text-right")}>Del total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {trendBySeries.map((s) => (
                        <tr key={s.key} className="border-b border-line">
                          <td className="py-2.5 pr-3">
                            <span className="inline-flex min-w-0 items-center gap-2 text-ink-900">
                              <span aria-hidden className="size-2.5 shrink-0 rounded-[2px]" style={{ background: s.color }} />
                              {s.label}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-ink-900">{nf.format(s.total)}</td>
                          <td className="py-2.5 pl-3 text-right tabular-nums text-ink-600">{trendTotal ? pct(s.total / trendTotal) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </PanelSection>
              </div>
            ),
          }
        : null,
  };

  const firstStage = funnelStages[0];
  const lastStage = funnelStages[funnelStages.length - 1];
  const embudo: ModuleCell = {
    id: "embudo",
    title: "Embudo conversacional",
    figure: firstStage?.value && lastStage ? pct(lastStage.value / firstStage.value) : "—",
    tone: firstStage?.value ? undefined : "muted",
    sub:
      firstStage?.value && lastStage
        ? `${nf.format(lastStage.value)} ${lastStage.label.toLowerCase()}${lastStage.key === "pedidos" ? " por el bot" : ""} de ${nf.format(firstStage.value)} ${firstStage.label.toLowerCase()}`
        : "Sin mensajes en el periodo",
    // Tres etapas con su cifra, desde la conversación: los mensajes son otra
    // unidad (varios por conversación) y con ellos el resto quedaba en puntos.
    glyph: firstStage?.value ? (
      <BarsGlyph
        rows={funnelStages
          .filter((s) => s.key === "conversaciones" || s.key === "interesados" || s.key === "pedidos")
          .map((s) => ({ label: s.label, value: s.value, display: nf.format(s.value) }))}
      />
    ) : undefined,
    panel: firstStage?.value
      ? { meta: `Pedidos del bot${SEP}${periodMeta}`, width: "max-w-[640px]", body: <HorizontalFunnel stages={funnelStages} /> }
      : null,
  };

  const critical = health.critical;
  const saludEmbudo: ModuleCell = {
    id: "salud-embudo",
    title: "Salud del embudo",
    figure: critical?.stepPct != null ? pct(critical.stepPct, 0) : "—",
    tone: critical ? (critical.status === "red" ? "crit" : critical.status === "amber" ? "warn" : undefined) : "muted",
    sub: critical ? `llega a ${critical.label.toLowerCase()}, el paso más débil` : "Sin datos para medir los pasos",
    glyph: critical ? (
      <DotsGlyph
        items={health.stages
          .filter((s) => s.stepPct != null)
          .map((s) => ({
            label: `${s.label.split(" ")[0]} ${s.stepPct != null ? Math.round(s.stepPct * 100) : 0}\u00a0%`,
            tone: HEALTH[s.status].tone as DotTone,
            state: HEALTH[s.status].label,
          }))}
      />
    ) : undefined,
    panel: critical ? { meta: `Pedidos del bot${SEP}${periodMeta}`, width: "max-w-[640px]", body: <FunnelHealth stages={health.stages} critical={critical} /> } : null,
  };

  const topReason = loss.reasons[0];
  const motivos: ModuleCell = {
    id: "motivos",
    title: "Por qué no compraron",
    figure: topReason ? sharePct(topReason.pct) : "—",
    tone: topReason ? undefined : "muted",
    sub: topReason ? `${topReason.label}${SEP}de ${nf.format(loss.total)} que no compraron` : "Sin leads sin convertir en el periodo",
    glyph: loss.reasons.length ? (
      <BarsGlyph rows={loss.reasons.slice(0, 3).map((r) => ({ label: r.label, value: r.count, display: sharePct(r.pct) }))} />
    ) : undefined,
    panel: loss.reasons.length
      ? { meta: periodMeta, width: "max-w-[640px]", body: <LossReasonBars items={loss.reasons} total={loss.total} /> }
      : null,
  };

  const impacto: ModuleCell = {
    id: "impacto",
    title: "Venta perdida estimada",
    figure: lostRev.items.length ? money(lostRev.total, currency) : "—",
    tone: lostRev.items.length ? undefined : "muted",
    sub: lostRev.items.length ? `leads sin comprar × ticket de ${money(head.aov, currency)}` : "Sin pérdidas estimadas en el periodo",
    glyph: lostRev.items.length ? (
      <BarsGlyph rows={[...lostRev.items].sort((a, b) => b.estRevenue - a.estRevenue).slice(0, 3).map((r) => ({ label: r.label, value: r.estRevenue, display: money(r.estRevenue, currency) }))} />
    ) : undefined,
    panel: lostRev.items.length
      ? {
          meta: periodMeta,
          width: "max-w-[640px]",
          body: (
            <div className="flex flex-col gap-4">
              <p className="max-w-[68ch] text-[13px] leading-5 text-ink-600">
                Una estimación gruesa: cuántos leads no compraron por cada motivo, por el ticket promedio{of} del periodo ({formatCurrency(head.aov, currency)}).
              </p>
              <LostRevenueCards items={lostRev.items} total={lostRev.total} currency={currency} />
            </div>
          ),
        }
      : null,
  };

  const carritos: ModuleCell = cartStats
    ? {
        id: "carritos",
        title: "Carritos abandonados",
        figure: pct(cartStats.tasaRecuperacion),
        sub: `${nf.format(cartStats.recuperados)} de ${nf.format(cartStats.total)} recuperados${SEP}${money(cartStats.valorEnRiesgo, currency)} por trabajar`,
        glyph: (
          <StackGlyph
            parts={[
              { label: "Recuperados", value: cartStats.recuperados, color: VIZ.ok },
              { label: "Por trabajar", value: cartStats.pendientes, color: VIZ.warn },
              { label: "Perdidos", value: cartStats.perdidos, color: VIZ.ink300 },
            ]}
          />
        ),
        panel: {
          meta: periodMeta,
          width: "max-w-[720px]",
          body: (
            <div className="flex flex-col gap-5">
              <p className="max-w-[68ch] text-[13px] leading-5 text-ink-600">
                Carritos abandonados (formulario COD o borradores de Shopify) que se convirtieron en pedido real. Los ingresos
                recuperados solo suman los pedidos del bot de Kapso; la compra de un carrito por cualquier canal está en
                «Conversión por fuente».
              </p>
              <dl className={cn(FIGURE_FRAME, "grid-cols-2 shadow-none")}>
                <Figure label="Carritos del periodo" value={nf.format(cartStats.total)} sub={`${nf.format(cartStats.pendientes)} por trabajar`} />
                <Figure label="Recuperados" value={nf.format(cartStats.recuperados)} delta={<span className="text-[13px] font-semibold tabular-nums text-ink-600">{pct(cartStats.tasaRecuperacion)}</span>} sub="se volvieron pedido" />
                <Figure
                  label="Ingresos recuperados del bot"
                  value={formatCurrency(cartStats.ingresosRecuperados, currency)}
                  sub={
                    cartStats.recuperadosBot
                      ? `ticket promedio ${formatCurrency(cartStats.ticketPromedio, currency)} en ${nf.format(cartStats.recuperadosBot)} con pedido del bot`
                      : undefined
                  }
                />
                <Figure label="Valor en riesgo" value={formatCurrency(cartStats.valorEnRiesgo, currency)} sub="carritos abiertos sin cerrar" />
              </dl>
              <StackGlyph
                parts={[
                  { label: "Recuperados", value: cartStats.recuperados, color: VIZ.ok },
                  { label: "Por trabajar", value: cartStats.pendientes, color: VIZ.warn },
                  { label: "Perdidos", value: cartStats.perdidos, color: VIZ.ink300 },
                ]}
              />
            </div>
          ),
        },
      }
    : {
        id: "carritos",
        title: "Carritos abandonados",
        figure: "—",
        tone: "muted",
        sub: "Sin carritos en el periodo",
      };

  const waLabelOf = (id: string) => (id ? waLabel(waNumbers?.[id], id) : "Sin asignar");
  const topWa = [...waStats].sort((a, b) => b.ingresos - a.ingresos)[0];
  const whatsapp: ModuleCell = {
    id: "whatsapp",
    title: "Números de WhatsApp",
    figure: waStats.length ? `${nf.format(waStats.length)} ${waStats.length === 1 ? "número" : "números"}` : "—",
    tone: waStats.length ? undefined : "muted",
    sub: topWa ? `${waLabelOf(topWa.phoneNumberId)} vende más por el bot${SEP}${money(topWa.ingresos, currency)}` : "Sin leads en el periodo",
    glyph: waStats.length ? (
      <BarsGlyph rows={[...waStats].sort((a, b) => b.leads - a.leads).slice(0, 3).map((r) => ({ label: waLabelOf(r.phoneNumberId), value: r.leads, display: `${nf.format(r.leads)} leads` }))} />
    ) : undefined,
    panel: waStats.length
      ? {
          meta: `Ingresos del bot${SEP}${periodMeta}`,
          width: "max-w-[760px]",
          body: (
            <PanelSection
              title="Leads, conversión e ingresos"
              help="Según el número por el que escribió el cliente. Los pedidos son los leads que compraron por cualquier vía; los ingresos, solo los de los pedidos del bot de Kapso."
            >
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th scope="col" className={cn(TH, "pl-0")}>Número</th>
                      <th scope="col" className={cn(TH, "text-right")}>Leads</th>
                      <th scope="col" className={cn(TH, "text-right")}>Pedidos</th>
                      <th scope="col" className={cn(TH, "text-right")}>Conversión</th>
                      <th scope="col" className={cn(TH, "pr-0 text-right")}>Ingresos del bot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {waStats.map((r) => {
                      const n = r.phoneNumberId ? waNumbers?.[r.phoneNumberId] : undefined;
                      const kind = waKindLabel(n?.kind ?? null);
                      return (
                        <tr key={r.phoneNumberId || "sin-asignar"} className="border-b border-line">
                          <td className="py-2.5 pr-3">
                            <span className={cn("block font-medium", r.phoneNumberId ? "text-ink-900" : "text-ink-500")}>{waLabelOf(r.phoneNumberId)}</span>
                            {(kind || n?.displayPhone) && (
                              <span className="mt-0.5 block text-xs tabular-nums text-ink-500">{[kind, n?.displayPhone].filter(Boolean).join(SEP)}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{nf.format(r.leads)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{nf.format(r.pedidos)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{pct(r.conversion)}</td>
                          <td className="py-2.5 pl-3 text-right font-semibold tabular-nums text-ink-900">{formatCurrency(r.ingresos, currency)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </PanelSection>
          ),
        }
      : null,
  };

  const shipping = [
    { label: "Contraentrega", value: breakdown.codOrders, color: VIZ.ink900 },
    { label: "Agencia", value: breakdown.agencyOrders, color: VIZ.ink500 },
    { label: "Otro", value: breakdown.otherShippingOrders, color: VIZ.ink300 },
  ];
  const negocio: ModuleCell = {
    id: "negocio",
    title: "Desglose de negocio",
    figure: breakdown.total ? pct(breakdown.promoPct / 100) : "—",
    tone: breakdown.total ? undefined : "muted",
    sub: breakdown.total
      ? `con promo${SEP}${nf.format(breakdown.stockValidarOrders)} con stock por validar`
      : "Sin órdenes del bot en el periodo",
    glyph: breakdown.total ? <StackGlyph parts={shipping} /> : undefined,
    panel: breakdown.total
      ? {
          meta: `Pedidos del bot${SEP}${periodMeta}`,
          width: "max-w-[640px]",
          body: (
            <div className="flex flex-col gap-6">
              <dl className={cn(FIGURE_FRAME, "grid-cols-2 shadow-none")}>
                <Figure label="Con promo" value={pct(breakdown.promoPct / 100)} sub={`${nf.format(breakdown.promoOrders)} órdenes con la etiqueta promo-whatsapp`} />
                <Figure label="Stock por validar" value={nf.format(breakdown.stockValidarOrders)} sub="órdenes marcadas" />
                <Figure label="Canceladas" value={nf.format(totals.cancelledOrders)} sub="fuera de los ingresos" />
                <Figure label="Reembolsado" value={formatCurrency(totals.refundedAmount, currency)} sub="en órdenes activas" />
              </dl>
              <PanelSection title="Modo de envío">
                <ul className="flex flex-col gap-3">
                  {shipping.map((s) => (
                    <li key={s.label}>
                      <div className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="inline-flex items-center gap-2 text-ink-900">
                          <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: s.color }} />
                          {s.label}
                        </span>
                        <span className="tabular-nums text-ink-600">
                          <span className="font-semibold text-ink-900">{nf.format(s.value)}</span>
                          {SEP}
                          {pct(breakdown.total ? s.value / breakdown.total : 0, 0)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-2 rounded-full bg-line">
                        <div className="h-full rounded-full" style={{ width: `${breakdown.total ? Math.max(s.value ? 2 : 0, (s.value / breakdown.total) * 100) : 0}%`, background: s.color }} />
                      </div>
                    </li>
                  ))}
                </ul>
              </PanelSection>
            </div>
          ),
        }
      : null,
  };

  const integridad: ModuleCell = {
    id: "integridad",
    title: "Integridad de conversión",
    figure: fine.ordersWithConversationId ? pct(fine.matchedOrders / fine.ordersWithConversationId) : "—",
    tone: fine.ordersWithConversationId ? (fine.unmatchedOrders > 0 ? "warn" : undefined) : "muted",
    sub: fine.ordersWithConversationId
      ? `de las órdenes con conversación se emparejaron${fine.unmatchedOrders ? `${SEP}${nf.format(fine.unmatchedOrders)} sin encontrar` : ""}`
      : "Ninguna orden trae id de conversación",
    glyph:
      fine.ordersWithConversationId || fine.orphanOrders ? (
        <StackGlyph
          parts={[
            { label: "Emparejadas", value: fine.matchedOrders, color: VIZ.ok },
            { label: "No encontrada", value: fine.unmatchedOrders, color: VIZ.warn },
            { label: "Sin id", value: fine.orphanOrders, color: VIZ.ink300 },
          ]}
        />
      ) : undefined,
    panel: !(fine.ordersWithConversationId || fine.orphanOrders) ? null : {
      meta: `Pedidos del bot${SEP}${periodMeta}`,
      width: "max-w-[560px]",
      body: (
        <div className="flex flex-col gap-4">
          <p className="max-w-[68ch] text-[13px] leading-5 text-ink-600">
            Cuántas órdenes se pueden unir con su conversación de Kapso por el id de conversación. Una que trae id y no se encuentra es un
            hueco de la ingesta.
          </p>
          <table className="w-full text-sm">
            <tbody>
              {[
                { k: "Órdenes con conversación", v: fine.ordersWithConversationId, tone: "text-ink-900" },
                { k: "Emparejadas", v: fine.matchedOrders, tone: "text-ok-fg" },
                { k: "Conversación no encontrada", v: fine.unmatchedOrders, tone: fine.unmatchedOrders ? "text-warn-fg" : "text-ink-900" },
                { k: "Sin id de conversación", v: fine.orphanOrders, tone: "text-ink-600" },
              ].map((r) => (
                <tr key={r.k} className="border-b border-line last:border-0">
                  <th scope="row" className="py-2.5 pr-3 text-left font-normal text-ink-700">{r.k}</th>
                  <td className={cn("py-2.5 pl-3 text-right font-semibold tabular-nums", r.tone)}>{nf.format(r.v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ),
    },
  };

  const opsRows = opsStores.map((s) => ({ store: s, p: ops[s.id] as OpsPayload | undefined }));
  const healthy = opsRows.filter((r) => healthTone(r.p?.health?.status).tone === "ok").length;
  const apiErrors = opsRows.reduce((sum, r) => sum + (r.p?.apiLogs?.errors ?? 0), 0);
  const saludOp: ModuleCell = {
    id: "salud-operativa",
    title: "Salud operativa (Kapso)",
    figure: opsRows.length ? `${healthy} de ${opsRows.length}` : "—",
    tone: !opsRows.length ? "muted" : healthy < opsRows.length ? "warn" : undefined,
    sub: opsRows.length ? `${opsRows.length === 1 ? "tienda sana" : "tiendas sanas"}${SEP}${nf.format(apiErrors)} errores de API en 24 h` : "Sin tiendas para mostrar",
    glyph: opsRows.length ? (
      <DotsGlyph
        items={opsRows.map((r) => {
          const h = healthTone(r.p?.health?.status);
          return { label: r.store.name, tone: h.dot, state: r.p ? h.label : "Sin datos" };
        })}
      />
    ) : undefined,
    panel: opsRows.length
      ? {
          meta: "Kapso, últimas 24 h, con la mejor información disponible",
          width: "max-w-[760px]",
          body: (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-sm">
                <thead>
                  <tr className="border-b border-line text-left">
                    <th scope="col" className={cn(TH, "pl-0")}>Tienda</th>
                    <th scope="col" className={TH}>Estado</th>
                    <th scope="col" className={cn(TH, "text-right")}>Errores API</th>
                    <th scope="col" className={cn(TH, "text-right")}>Latencia prom. / p95</th>
                    <th scope="col" className={cn(TH, "pr-0 text-right")}>Conversaciones</th>
                  </tr>
                </thead>
                <tbody>
                  {opsRows.map(({ store, p }) => {
                    const h = healthTone(p?.health?.status);
                    return (
                      <tr key={store.id} className="border-b border-line">
                        <td className="py-2.5 pr-3 font-medium text-ink-900">{store.name}</td>
                        <td className="px-3 py-2.5">
                          <Badge tone={h.tone}>{p ? h.label : "Sin datos aún"}</Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">
                          {p?.apiLogs ? `${nf.format(p.apiLogs.errors ?? 0)} de ${nf.format(p.apiLogs.total ?? 0)}` : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">
                          {p?.apiLogs?.avgLatencyMs != null ? `${Math.round(p.apiLogs.avgLatencyMs)} / ${p.apiLogs.p95LatencyMs ?? "—"} ms` : "—"}
                        </td>
                        <td className="py-2.5 pl-3 text-right tabular-nums text-ink-700">
                          {p?.activity24h ? `${nf.format(p.activity24h.conversations ?? 0)} (${nf.format(p.activity24h.activeConversations ?? 0)} activas)` : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ),
        }
      : null,
  };

  // «Primera respuesta» del bot: sin panel, la cifra es todo lo que hay.
  const primeraRespuesta: ModuleCell = {
    id: "primera-respuesta",
    title: "Primera respuesta del bot",
    figure: hasRt ? formatDuration(totals.avgFirstResponseSeconds) : "—",
    tone: hasRt ? undefined : "muted",
    sub: hasRt ? "promedio del periodo" : "se activa con la próxima ingesta",
  };

  // Primero toda la tienda, después por canal y, al final y con su nombre, el
  // chatbot de Kapso (owner, 31-10-2026; MOM §17.4.2).
  const groups: ModuleGroup[] = [
    { id: "ventas", label: "Ventas de toda la tienda", cells: [ventasDia, storeCell, productos, canal] },
    { id: "origen", label: "Por canal y origen", cells: [conversionFuente, anuncios, ...(cpaProducto ? [cpaProducto] : []), tendencia] },
    { id: "bot", label: "Chatbot de Kapso: sus ventas", cells: [conversion, primeraRespuesta, fuente, carritos, negocio] },
    { id: "perdida", label: "Chatbot de Kapso: lo que se pierde", cells: [embudo, saludEmbudo, motivos, impacto] },
    { id: "sistema", label: "Chatbot de Kapso: números y sistema", cells: [whatsapp, integridad, saludOp] },
  ];

  if (part === "board") {
    return (
      <PendingDim>
        <ModuleBoard groups={groups} />
      </PendingDim>
    );
  }
  return (
    <ExecutiveFrame stores={stores} singleStore={singleStore} today={today} operations={operations}>
      <section aria-labelledby="ventas-periodo" className="flex flex-col gap-4">
        <PeriodHeading links={links} range={range} compare={h.compare} />
        <PendingDim className="flex flex-col gap-6">
          <PeriodFigures h={h} currency={currency} ticket={{ tienda: scope === "all" ? null : scope, range, meta: periodMeta }} />
          <ModuleBoard groups={groups} />
        </PendingDim>
      </section>
    </ExecutiveFrame>
  );
}
