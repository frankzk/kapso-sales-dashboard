import "server-only";

// Lo de afuera del presupuesto que cambia el agente de IA (MOM §42.15): el token
// de Meta de la tienda, la API de Meta y el «CPA por producto» del panel.

import type { SupabaseClient } from "@supabase/supabase-js";
import { defaultRange } from "@/lib/access";
import { AGENT_BUDGET_DAYS } from "@/lib/agent-budget";
import { createAgentBudget, type AgentBudget } from "@/lib/agent-budget-flow";
import { agentCreatorPermissions } from "@/lib/agent-actions-server";
import { listAccountBudgets, readAccountCurrency, readBudgetTarget, writeDailyBudget } from "@/lib/meta-ads-budget";
import { metaTokenPermissions } from "@/lib/meta-ads-publish";
import { publishCreds } from "@/lib/meta-publish-server";
import { loadStoreProductCpa } from "@/lib/producto-cpa-server";
import type { StoreProductCpa } from "@/lib/producto-cpa";
import { asService } from "@/lib/service-context";

/**
 * «CPA por producto» de la tienda en los últimos días, con las mismas lecturas
 * que el resumen diario. `asService`: aquí no hay sesión, y la tienda ya salió
 * de las del token (`pickAgentStore`).
 */
async function storeCpa(admin: SupabaseClient, storeId: string, now: Date): Promise<StoreProductCpa | null> {
  const { data, error } = await admin.from("stores").select("id,currency,timezone").eq("id", storeId).maybeSingle();
  if (error || !data) throw new Error("no se pudo leer la tienda");
  const row = data as { id: string; currency: string | null; timezone: string | null };
  const store = { id: row.id, currency: row.currency || "PEN", timezone: row.timezone || "America/Lima" };
  const nowIso = now.toISOString();
  const result = await asService(() => loadStoreProductCpa(store, defaultRange(AGENT_BUDGET_DAYS, store.timezone, nowIso), nowIso));
  if (!result) return null;
  if (result.status === "error") throw new Error(result.message);
  return result.data.stores.find((s) => s.storeId === storeId) ?? null;
}

export function agentBudgetFor(admin: SupabaseClient, now: () => Date = () => new Date()): AgentBudget {
  return createAgentBudget({
    admin,
    now,
    permissions: (orgId, userId) => agentCreatorPermissions(admin, orgId, userId),
    creds: (storeId) => publishCreds(storeId, admin),
    meta: {
      permissions: (token) => metaTokenPermissions(token),
      list: (token, accountId) => listAccountBudgets(token, accountId),
      read: (token, id, level) => readBudgetTarget(token, id, level),
      currency: (token, accountId) => readAccountCurrency(token, accountId),
      write: (token, id, dailyMinor) => writeDailyBudget(token, id, dailyMinor),
    },
    cpa: (storeId) => storeCpa(admin, storeId, now()),
  });
}
