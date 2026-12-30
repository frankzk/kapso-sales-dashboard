// El tope de presupuesto diario del agente de IA (MOM §42.18, 30-12-2026;
// db/migrations/0396_agent_anuncios_operar.sql). Es lo más que un token puede
// poner de presupuesto diario a UNA campaña o conjunto, en la moneda de la
// cuenta publicitaria. No es un total: diez conjuntos de S/ 100 pasan un tope de
// S/ 1,000. PURO.

import { budgetText } from "@/lib/agent-budget";

export const CAP_CURRENCIES = ["PEN", "USD"] as const;
export type CapCurrency = (typeof CAP_CURRENCIES)[number];

/** El tope de fábrica: el de un token al que nadie le puso otro. */
export const DEFAULT_DAILY_BUDGET_CAP: Record<CapCurrency, number> = { PEN: 1_000, USD: 300 };
/** Lo más que se puede configurar; el mismo límite está en la base. */
export const DAILY_BUDGET_CAP_MAX = 100_000;

/** Los topes del token. Sin valor (o con uno inválido) vale el de fábrica. */
export type AgentBudgetCaps = Partial<Record<CapCurrency, number | null>>;

export const isCapCurrency = (v: unknown): v is CapCurrency => (CAP_CURRENCIES as readonly unknown[]).includes(v);

const valid = (v: unknown): number | null => {
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 && n <= DAILY_BUDGET_CAP_MAX ? n : null;
};

/** El tope que rige en una moneda. */
export function dailyBudgetCap(caps: AgentBudgetCaps | undefined, currency: CapCurrency): number {
  return valid(caps?.[currency]) ?? DEFAULT_DAILY_BUDGET_CAP[currency];
}

/** Las dos columnas de `agent_tokens`, como topes. */
export function capsFromRow(row: { max_daily_budget_pen?: unknown; max_daily_budget_usd?: unknown }): AgentBudgetCaps {
  return { PEN: valid(row.max_daily_budget_pen), USD: valid(row.max_daily_budget_usd) };
}

/** Lo escrito en la pantalla: vacío es «el de fábrica» (null). */
export function parseCapInput(raw: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  const text = typeof raw === "string" ? raw.trim().replace(/,(?=\d{3}\b)/g, "") : "";
  if (!text) return { ok: true, value: null };
  const n = /^\d{1,7}(\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
  if (valid(n) === null) return { ok: false, error: `El tope de presupuesto va de más de 0 a ${DAILY_BUDGET_CAP_MAX.toLocaleString("en-US")}, con dos decimales como mucho. Vacío, es el de fábrica.` };
  return { ok: true, value: n };
}

/** Centavos exactos de un monto con dos decimales como mucho; null si tiene más. PURA. */
export function toMinor(amount: number): number | null {
  const cents = Math.round(amount * 100);
  return Number.isFinite(amount) && amount > 0 && Math.abs(amount * 100 - cents) < 1e-6 ? cents : null;
}

/** El «no» del tope del token; null si no lo pasa. PURA. */
export function overCap(minorAmount: number, currency: CapCurrency, caps: AgentBudgetCaps | undefined): { code: string; message: string } | null {
  const cap = Math.round(dailyBudgetCap(caps, currency) * 100);
  if (minorAmount <= cap) return null;
  return {
    code: "supera_tope",
    message: `${budgetText(minorAmount, currency)} al día pasa el tope de este agente (${budgetText(cap, currency)} por campaña o conjunto). No lo dividas para esquivarlo: lo sube quien administra tiendas en Automatizaciones › Conector de IA.`,
  };
}
