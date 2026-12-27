// El presupuesto diario de una campaña o de un conjunto de Meta (MOM §42.15):
// leerlo y cambiarlo. Solo servidor: el token de la tienda no sale de aquí.
//
// El presupuesto vive en un solo sitio: en la campaña (CBO) o en cada conjunto.
// Los montos van en centavos de la moneda de la cuenta, como los da Meta, para
// no perder ninguno en el camino.
//
// Ninguna función lanza: devuelven `{ ok: false, error }` con lo que dijo Meta.

/* eslint-disable @typescript-eslint/no-explicit-any */

import { accountOf, act, graph, graphList, str, type MetaResult, type MetaWriteOpts } from "@/lib/meta-ads-publish";

export type BudgetLevel = "campana" | "conjunto";

export interface BudgetTarget {
  id: string;
  level: BudgetLevel;
  name: string;
  /** `effective_status` de Meta. */
  status: string | null;
  /** La cuenta publicitaria, sin `act_`. */
  accountId: string | null;
  campaignId: string;
  campaignName: string;
  /** El presupuesto diario en centavos; null si no lo lleva este nivel. */
  dailyMinor: number | null;
  /** true: tiene un presupuesto total, no diario. */
  lifetime: boolean;
}

/** Los centavos que da Meta («9900»); null si no hay o es 0 (así dice Meta «no lo lleva este nivel»). */
function minor(v: unknown): number | null {
  const n = Number(v);
  return v == null || v === "" || !Number.isInteger(n) || n <= 0 ? null : n;
}

function target(raw: any, level: BudgetLevel, campaign: { id: string; name: string }, accountId: string | null): BudgetTarget {
  return {
    id: String(raw.id),
    level,
    name: str(raw.name) ?? String(raw.id),
    status: str(raw.effective_status),
    accountId: accountOf(raw.account_id) ?? accountId,
    campaignId: campaign.id,
    campaignName: campaign.name,
    dailyMinor: minor(raw.daily_budget),
    lifetime: minor(raw.lifetime_budget) != null,
  };
}

/** Los presupuestos diarios ACTIVOS de una cuenta: el de cada campaña o, si lo llevan los conjuntos, el de cada uno. */
export async function listAccountBudgets(token: string, accountId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ budgets: BudgetTarget[] }>> {
  const fields = "id,name,effective_status,daily_budget,lifetime_budget";
  const res = await graphList(
    {
      method: "GET",
      path: `${act(accountId)}/campaigns`,
      token,
      query: { fields: `${fields},adsets.limit(100){${fields}}`, effective_status: JSON.stringify(["ACTIVE"]), limit: "100" },
      timeoutMs: 15_000,
    },
    opts,
    3,
  );
  if (!res.ok) return res;
  const account = String(accountId).replace(/^act_/, "");
  const budgets: BudgetTarget[] = [];
  for (const c of res.rows) {
    if (!str(c?.id)) continue;
    const campaign = { id: String(c.id), name: str(c.name) ?? String(c.id) };
    const own = target(c, "campana", campaign, account);
    if (own.dailyMinor != null) budgets.push(own);
    if (own.dailyMinor != null || own.lifetime) continue;
    for (const s of c.adsets?.data ?? []) {
      if (!str(s?.id)) continue;
      const set = target(s, "conjunto", campaign, account);
      if (set.status === "ACTIVE" && set.dailyMinor != null) budgets.push(set);
    }
  }
  return { ok: true, budgets };
}

/** Una campaña o un conjunto, tal como está AHORA en Meta. */
export async function readBudgetTarget(token: string, id: string, level: BudgetLevel, opts?: MetaWriteOpts): Promise<MetaResult<{ target: BudgetTarget }>> {
  const base = "id,name,account_id,effective_status,daily_budget,lifetime_budget";
  // `objective` solo existe en la campaña y `campaign` en el conjunto: con el
  // nivel equivocado Meta contesta un error en vez de otro objeto.
  const fields = level === "campana" ? `${base},objective` : `${base},campaign{id,name}`;
  const res = await graph({ method: "GET", path: id, token, query: { fields }, timeoutMs: 15_000 }, opts);
  if (!res.ok) return res;
  const d = res.data;
  if (!str(d?.id)) return { ok: false, error: "Meta no devolvió esa campaña o conjunto." };
  const campaign =
    level === "campana"
      ? { id: String(d.id), name: str(d.name) ?? String(d.id) }
      : { id: str(d.campaign?.id) ?? "", name: str(d.campaign?.name) ?? "" };
  return { ok: true, target: target(d, level, campaign, null) };
}

/** La moneda de una cuenta publicitaria («PEN»). */
export async function readAccountCurrency(token: string, accountId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ currency: string | null }>> {
  const res = await graph({ method: "GET", path: act(accountId), token, query: { fields: "currency" }, timeoutMs: 15_000 }, opts);
  return res.ok ? { ok: true, currency: str(res.data?.currency) } : res;
}

/** Cambia el presupuesto diario (en centavos). Lo único que Kapta cambia de una campaña que ya existe. */
export async function writeDailyBudget(token: string, id: string, dailyMinor: number, opts?: MetaWriteOpts): Promise<MetaResult<object>> {
  const res = await graph({ method: "POST", path: id, token, form: { daily_budget: dailyMinor }, timeoutMs: 20_000 }, opts);
  if (!res.ok) return res;
  return res.data?.success === false ? { ok: false, error: "Meta no aceptó el cambio." } : { ok: true };
}
