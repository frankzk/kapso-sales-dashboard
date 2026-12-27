// El presupuesto de Meta que cambia el agente de IA (MOM §42.16; owner,
// 27-12-2026: «construirle la posibilidad de que un agente de Grok pueda subirlo
// y bajarlo»). Reglas PURAS: cuánto se puede mover, cada cuánto y qué puede hacer
// por su cuenta. El flujo vive en lib/agent-budget-flow.ts.
//
// POR SU CUENTA (origen «rutina») el agente solo hace lo que ya recomienda «CPA
// por producto» (§17.8): sube la campaña que el panel dice que suba cuando el
// producto está en «Escalar», y baja las del producto que está en «Reducir».
// Pedido en el chat manda la persona, y la vista previa le dice la decisión.

import type { StoreProductCpa, ProductSignal } from "@/lib/producto-cpa";

/** Lo más que se mueve un presupuesto de una vez, para arriba o para abajo (§17.8: «hasta 20 % por día»). */
export const AGENT_BUDGET_MAX_PCT = 20;
/** Un cambio por presupuesto y día. 20 h y no 24: una rutina diaria que corre unos minutos antes no se traba. */
export const AGENT_BUDGET_GAP_MS = 20 * 3600_000;
export const AGENT_BUDGET_CAP_DEFAULT = 10;
export const AGENT_BUDGET_CAP_MAX = 50;
/** Los días del CPA con que decide: hoy y los 3 anteriores, como el resumen diario (§17.8). Cuentan los completos. */
export const AGENT_BUDGET_DAYS = 4;
/** Monedas con centavos que Kapta sabe convertir (§17.7). Con otra, no se toca. */
export const AGENT_BUDGET_CURRENCIES = ["PEN", "USD"] as const;
/** Cuántos presupuestos devuelve `ver_presupuestos`. */
export const AGENT_BUDGET_LIST_MAX = 60;

export type BudgetDirection = "subir" | "bajar";

export const SIGNAL_LABEL: Record<ProductSignal, string> = { escalar: "Escalar", mantener: "Mantener", reducir: "Reducir" };

const SYMBOL: Record<string, string> = { PEN: "S/", USD: "US$" };

/** «S/ 1,250.00», desde centavos. */
export function budgetText(minorAmount: number, currency: string): string {
  const n = (minorAmount / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${SYMBOL[currency] ?? currency} ${n}`;
}

/** El menor y el mayor presupuesto al que se puede llegar de una vez, en centavos. */
export function budgetBounds(currentMinor: number): { min: number; max: number } {
  return {
    min: Math.max(1, Math.round((currentMinor * (100 - AGENT_BUDGET_MAX_PCT)) / 100)),
    max: Math.round((currentMinor * (100 + AGENT_BUDGET_MAX_PCT)) / 100),
  };
}

/** El cambio en %, con un decimal: 100 → 120 es 20. */
export function budgetPct(fromMinor: number, toMinor: number): number {
  return Math.round(((toMinor - fromMinor) / fromMinor) * 1000) / 10;
}

export type BudgetChange =
  | { ok: true; nextMinor: number; pct: number; direction: BudgetDirection }
  | { ok: false; code: string; message: string };

/**
 * El monto pedido (en la moneda de la cuenta) contra el que tiene hoy.
 * `undoMinor`: a cuánto volvería deshacer el último cambio del agente; a ese
 * monto se puede volver aunque pase del 20 % (de 80 a 100 es +25 %).
 */
export function budgetChange(currentMinor: number, wanted: number, currency: string, undoMinor: number | null = null): BudgetChange {
  const nextMinor = Math.round(wanted * 100);
  if (!Number.isFinite(wanted) || nextMinor < 1 || Math.abs(wanted * 100 - nextMinor) > 1e-6) {
    return { ok: false, code: "monto_invalido", message: "El presupuesto diario tiene que ser un monto mayor que cero, con dos decimales como mucho." };
  }
  if (nextMinor === currentMinor) {
    return { ok: false, code: "mismo_presupuesto", message: `Ya tiene ${budgetText(currentMinor, currency)} al día: no hay nada que cambiar.` };
  }
  const { min, max } = budgetBounds(currentMinor);
  if ((nextMinor < min || nextMinor > max) && nextMinor !== undoMinor) {
    return {
      ok: false,
      code: "pasa_del_tope",
      message:
        `Hoy tiene ${budgetText(currentMinor, currency)} al día. El agente lo mueve hasta ${AGENT_BUDGET_MAX_PCT} % por día: ` +
        `entre ${budgetText(min, currency)} y ${budgetText(max, currency)}. Un cambio más grande lo hace una persona en Meta.`,
    };
  }
  return { ok: true, nextMinor, pct: budgetPct(currentMinor, nextMinor), direction: nextMinor > currentMinor ? "subir" : "bajar" };
}

export interface CampaignVerdictProduct {
  title: string;
  /** CPA ÷ ticket del producto; null sin ventas. */
  ratio: number | null;
  signal: ProductSignal | null;
  /** Lo que esta campaña gastó en el producto y los pedidos que le trajo. */
  spend: number;
  attributedOrders: number;
  attributedCpa: number | null;
  /** Lo que el panel sugiere hacer con el gasto del producto. */
  action: string | null;
}

/** Lo que dice «CPA por producto» de una campaña. */
export interface CampaignVerdict {
  products: CampaignVerdictProduct[];
  /** La decisión, si todos sus productos coinciden; null si no hay o no coinciden. */
  signal: ProductSignal | null;
  /** «Escalar», y es la campaña cuyo presupuesto el panel dice que suba. */
  suggestedRaise: boolean;
}

export function campaignVerdict(store: Pick<StoreProductCpa, "rows"> | null, campaignId: string): CampaignVerdict {
  const products: CampaignVerdictProduct[] = [];
  let suggestedRaise = false;
  for (const row of store?.rows ?? []) {
    const line = row.byCampaign.find((l) => l.id === campaignId);
    if (!line) continue;
    if (row.action?.kind === "subir" && row.action.id === campaignId) suggestedRaise = true;
    products.push({
      title: row.title,
      ratio: row.ratio,
      signal: row.signal,
      spend: line.spend,
      attributedOrders: line.attributedOrders,
      attributedCpa: line.attributedCpa,
      action: row.action?.text ?? null,
    });
  }
  const first = products[0]?.signal ?? null;
  const signal = first && products.every((p) => p.signal === first) ? first : null;
  return { products, signal, suggestedRaise: signal === "escalar" && suggestedRaise };
}

/** Lo que el agente puede hacer con esta campaña por su cuenta: subir, bajar o nada. */
export function routineDirection(v: CampaignVerdict): BudgetDirection | null {
  if (v.signal === "reducir") return "bajar";
  return v.suggestedRaise ? "subir" : null;
}

/** Por qué una rutina no puede hacer este cambio; null si puede. */
export function routineBlock(direction: BudgetDirection, v: CampaignVerdict): string | null {
  if (routineDirection(v) === direction) return null;
  const why = !v.products.length
    ? "la campaña no tiene un producto confirmado con gasto en esos días"
    : v.signal === null
      ? "sus productos no dan una sola decisión"
      : v.signal === "escalar" && direction === "subir"
        ? "el producto está en «Escalar», pero el panel dice que se suba otra campaña"
        : `la decisión es «${SIGNAL_LABEL[v.signal]}»`;
  return `Por tu cuenta solo puedes hacer lo que recomienda «CPA por producto», y aquí no recomienda ${direction}: ${why}. Si hace falta, que lo pida una persona en el chat.`;
}

/** El aviso para quien lo pide en el chat cuando va en contra de la decisión; null si no hay nada que avisar. */
export function chatWarning(direction: BudgetDirection, v: CampaignVerdict): string | null {
  if (!v.products.length || v.signal === null) return "«CPA por producto» no tiene una decisión para esta campaña: no hay con qué respaldar el cambio.";
  if (direction === "subir" && v.signal !== "escalar") return `Va en contra de «CPA por producto»: la decisión es «${SIGNAL_LABEL[v.signal]}», no subir.`;
  if (direction === "bajar" && v.signal === "escalar") return "Va en contra de «CPA por producto»: la decisión es «Escalar», no bajar.";
  return null;
}

export const AGENT_BUDGET_MIGRATION_MISSING =
  "Falta aplicar la migración 0391 (presupuesto de Meta del agente de IA) en la base. Hasta entonces el agente no puede cambiarlo.";

/** Sin la 0391: no existe `target_id` (42703, PGRST204) o la base no acepta la acción (23514, 23502). */
export function isBudgetMigrationMissing(error: unknown): boolean {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : null;
  return code === "42703" || code === "PGRST204" || code === "23514" || code === "23502";
}
