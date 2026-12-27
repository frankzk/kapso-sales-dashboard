// CPA del periodo (owner, 06-12-2026; MOM §17.7). Puro + testeado.
//
// «Suma las cuentas y divídelo entre los pedidos de la tienda»: el gasto de
// Meta de TODAS las cuentas guardadas de una tienda ÷ TODOS sus pedidos del
// periodo (los de la cabecera de «Ventas del periodo», §17.4: sin cancelados,
// por el día local de la tienda). No es el CPA por anuncio de «Anuncios de
// Meta», que solo cuenta los pedidos atribuidos a cada anuncio.
//
// Dos reglas lo hacen honesto:
//
// - **Solo días con el gasto completo.** Meta se lee dos veces cada mañana
//   (05:15 y 08:15 de Lima, `vercel.json`), así que el gasto de hoy no está.
//   El de ayer cuenta recién con la lectura de las 08:15: a las 05:15 Meta
//   puede no haber terminado de reportarlo (26-12-2026, la cuenta Kenku Per 9
//   trajo un 10 % del día 25). Los pedidos se cortan en ESOS mismos días:
//   dividir un gasto a medias entre los pedidos de todo el día lo bajaría en
//   falso.
// - **Una sola moneda.** Las cuentas en dólares pasan a soles con
//   `USD_TO_PEN` (3.50 desde el 19-12-2026, el cambio que fija el owner para LTV : CPA, §17.2).
//   Otra moneda no se suma y se avisa.

import { USD_TO_PEN, USD_TO_PEN_LABEL, spendInCurrency } from "@/lib/ltv";
import type { OriginDayRow, OriginSalesResult } from "@/lib/consolidado-origen";

export { USD_TO_PEN, USD_TO_PEN_LABEL };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** La fila de `sync_state` de la fuente `meta_insights` de una tienda. */
export interface MetaSyncState {
  storeId: string;
  lastRunAt: string | null;
  /** ok · partial (alguna cuenta falló) · error (ninguna se leyó). */
  status: string | null;
  error: string | null;
}

/** El día (YYYY-MM-DD) de un instante en la zona horaria dada. */
function localDate(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** La hora local desde la que una lectura de Meta ya trae entero el día anterior (la segunda lectura es a las 08:15). */
export const SPEND_SETTLED_HOUR = 8;

/** La hora (0–23) de un instante en la zona horaria dada. */
function localHour(iso: string, timeZone: string): number {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(new Date(iso)));
  return hour === 24 ? 0 : hour;
}

/**
 * El último día con el gasto de Meta completo, en el día de la tienda. Una
 * lectura desde las 08:00 trae entero el día anterior; una de madrugada (la de
 * las 05:15) todavía no: Meta puede seguir reportando ese día, así que el
 * último completo es el de antes.
 */
export function lastCompleteSpendDay(lastRunAt: string, timeZone: string): string {
  const settled = localHour(lastRunAt, timeZone) >= SPEND_SETTLED_HOUR;
  return addDays(localDate(lastRunAt, timeZone), settled ? -1 : -2);
}

/** Los días del CPA: los de la ventana de ventas, hasta el último día completo. null si no queda ninguno. */
export function cpaWindow(sales: { from: string; to: string }, through: string | null): { from: string; to: string } | null {
  if (!through) return null;
  const to = through < sales.to ? through : sales.to;
  return to >= sales.from ? { from: sales.from, to } : null;
}

/** Lo que entra al CPA de una tienda, ya leído. */
export interface CpaStoreInput {
  storeId: string;
  /** La moneda de la tienda: la del gasto convertido y la del CPA. */
  currency: string;
  /** null: la tienda no tiene Meta sincronizado. */
  sync: MetaSyncState | null;
  /** Los días de la ventana de ventas de la tienda en el periodo (§17.4). */
  sales: { from: string; to: string };
  /** `cpaWindow(sales, último día completo)`. */
  window: { from: string; to: string } | null;
  /** El gasto de Meta de esos días, por anuncio (o por cualquier corte), con su moneda. Con `adId`, el CPA por producto lo reparte (§17.8). */
  spend: readonly { adId?: string | null; currency: string | null; spend: number }[];
}

export type StoreCpaState = "ok" | "sin_meta" | "sin_sync" | "sin_dias";

/** Si la tienda entra al CPA: con Meta, con la última sincronización leída y con algún día completo. */
export function cpaStoreState(input: Pick<CpaStoreInput, "sync" | "window">): StoreCpaState {
  if (!input.sync) return "sin_meta";
  if (input.sync.status === "error" || !input.sync.lastRunAt) return "sin_sync";
  if (!input.window) return "sin_dias";
  return "ok";
}

export interface StoreCpa {
  storeId: string;
  state: StoreCpaState;
  window: { from: string; to: string } | null;
  /** El CPA termina antes que el periodo: el gasto de los últimos días todavía no llega. */
  cut: boolean;
  /** El gasto en la moneda de la tienda. */
  spend: number;
  /** Lo que se gastó en cada moneda antes de convertir. */
  byCurrency: { currency: string; spend: number }[];
  unknownCurrencies: string[];
  orders: number;
  cpa: number | null;
  /** La última sincronización terminó con alguna cuenta sin leer. */
  partial: boolean;
}

export interface PeriodCpa {
  stores: StoreCpa[];
  /** La moneda del total: la de las tiendas en «ok», si es una sola. null: monedas distintas, sin total. */
  currency: string | null;
  /** Solo las tiendas en «ok»; null si están en monedas distintas (no se suman soles con pesos). */
  spend: number | null;
  orders: number;
  cpa: number | null;
  /** El último día que cuenta, si todas las tiendas cortan el mismo. */
  through: string | null;
  cut: boolean;
  /** Hubo gasto en dólares y se convirtió. */
  converted: boolean;
  unknownCurrencies: string[];
  /** Tiendas cuya última sincronización dejó alguna cuenta sin leer. */
  partial: string[];
  /** Tiendas sin Meta: sus pedidos no entran al CPA. */
  noMeta: string[];
  /** Tiendas cuya última sincronización falló entera: no entran. */
  noSync: string[];
  /** Tiendas con Meta sin un solo día completo en el periodo (p. ej. «Hoy»). */
  noDays: string[];
}

/** El CPA del periodo por tienda y en total. Pure. */
export function periodCpa(inputs: readonly CpaStoreInput[], originRows: readonly OriginDayRow[]): PeriodCpa {
  const stores: StoreCpa[] = inputs.map((input) => {
    const base = {
      storeId: input.storeId,
      window: input.window,
      cut: false,
      spend: 0,
      byCurrency: [],
      unknownCurrencies: [],
      orders: 0,
      cpa: null,
      partial: input.sync?.status === "partial",
    };
    const state = cpaStoreState(input);
    if (state !== "ok" || !input.window) return { ...base, state };
    const w = input.window;
    const byCurrency = new Map<string, number>();
    for (const row of input.spend) {
      const currency = (row.currency ?? "").toUpperCase() || "?";
      byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + (Number.isFinite(row.spend) ? row.spend : 0));
    }
    const converted = spendInCurrency(
      [...byCurrency.entries()].map(([currency, spend]) => ({ storeId: input.storeId, month: w.from, currency, spend })),
      input.currency,
    );
    const orders = originRows
      .filter((r) => r.storeId === input.storeId && r.date >= w.from && r.date <= w.to)
      .reduce((n, r) => n + r.orders, 0);
    const spend = round2(converted.amount);
    return {
      ...base,
      state: "ok" as const,
      cut: w.to < input.sales.to,
      spend,
      byCurrency: [...byCurrency.entries()]
        .map(([currency, amount]) => ({ currency, spend: round2(amount) }))
        .sort((a, b) => b.spend - a.spend),
      unknownCurrencies: converted.unknown,
      orders,
      cpa: orders ? round2(spend / orders) : null,
    };
  });

  const ok = stores.filter((s) => s.state === "ok");
  const currencyOf = new Map(inputs.map((i) => [i.storeId, i.currency.toUpperCase()]));
  const currencies = [...new Set(ok.map((s) => currencyOf.get(s.storeId)!))];
  const currency = currencies.length === 1 ? currencies[0]! : null;
  const spend = currency ? round2(ok.reduce((n, s) => n + s.spend, 0)) : null;
  const orders = ok.reduce((n, s) => n + s.orders, 0);
  const ends = [...new Set(ok.map((s) => s.window!.to))];
  return {
    stores,
    currency,
    spend,
    orders,
    cpa: spend != null && orders ? round2(spend / orders) : null,
    through: ends.length === 1 ? ends[0]! : null,
    cut: ok.some((s) => s.cut),
    converted: ok.some((s) => s.byCurrency.some((c) => c.currency !== currencyOf.get(s.storeId) && c.spend > 0 && !s.unknownCurrencies.includes(c.currency))),
    unknownCurrencies: [...new Set(ok.flatMap((s) => s.unknownCurrencies))].sort(),
    partial: stores.filter((s) => s.partial && s.state === "ok").map((s) => s.storeId),
    noMeta: stores.filter((s) => s.state === "sin_meta").map((s) => s.storeId),
    noSync: stores.filter((s) => s.state === "sin_sync").map((s) => s.storeId),
    noDays: stores.filter((s) => s.state === "sin_dias").map((s) => s.storeId),
  };
}

/** Lo que el tablero recibe. Un fallo se dice; nunca se vuelve un CPA en cero. */
export type PeriodCpaResult = { status: "ok"; cpa: PeriodCpa } | { status: "error"; message: string };

/** Lo que devuelve `getPeriodCpaInputs` (lib/access.ts). */
export type PeriodCpaInputs =
  | { status: "ok"; inputs: CpaStoreInput[] }
  | { status: "sin_ventas" }
  | { status: "error"; message: string };

/**
 * Del fetch al tablero. null cuando la cabecera no cuenta todas las ventas
 * (sin la 0268, sin cobertura o con error): su divisor serían los pedidos del
 * bot y el CPA saldría inflado, así que no se muestra.
 */
export function periodCpaResult(inputs: PeriodCpaInputs, origin: OriginSalesResult): PeriodCpaResult | null {
  if (inputs.status === "sin_ventas" || origin.status !== "ok") return null;
  if (inputs.status === "error") return { status: "error", message: inputs.message };
  return { status: "ok", cpa: periodCpa(inputs.inputs, origin.rows) };
}
