import "server-only";

// Lo de afuera de las herramientas del agente que operan anuncios (MOM §42.18):
// Meta, el ritmo de cada cuenta y `meta_agent_audit_log`. Sin sesión: la tienda
// ya salió de las del token.

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { agentCreatorPermissions } from "@/lib/agent-actions-server";
import { createAgentOperate, type AgentOperate, type MetaAuditRow } from "@/lib/agent-operate";
import { writeDailyBudget } from "@/lib/meta-ads-budget";
import {
  copyCampaignPaused,
  countCampaignAdSets,
  listAccountCampaigns,
  readAdSetWithAds,
  readOperateAccount,
  readTargets,
  renameCampaign,
  writeStatus,
} from "@/lib/meta-ads-operate";
import { metaTokenPermissions, type MetaWriteOpts } from "@/lib/meta-ads-publish";
import { createAccountPacer } from "@/lib/meta-pacing";
import { publishCreds } from "@/lib/meta-publish-server";
import { listPublishGroup, supabasePacingStore } from "@/lib/meta-publish-store";

export function agentOperateFor(admin: SupabaseClient, now: () => Date = () => new Date()): AgentOperate {
  const pacer = createAccountPacer(supabasePacingStore(admin), { now: () => now().getTime() });
  /** El uso que Meta reporta en cada respuesta se anota en su cuenta. */
  const seen = (accountId: string): MetaWriteOpts => ({ onUsage: (usage) => pacer.observe(accountId, usage) });
  return createAgentOperate({
    admin,
    now,
    permissions: (orgId, userId) => agentCreatorPermissions(admin, orgId, userId),
    creds: (storeId) => publishCreds(storeId, admin),
    group: (ref, storeIds) => ("jobId" in ref ? listPublishGroup(admin, "", storeIds, ref.jobId) : listPublishGroup(admin, ref.groupId, storeIds)),
    meta: {
      permissions: (token) => metaTokenPermissions(token),
      account: (token, accountId) => readOperateAccount(token, accountId, seen(accountId)),
      targets: (token, accountId, level, ids) => readTargets(token, level, ids, seen(accountId)),
      adset: (token, accountId, adsetId) => readAdSetWithAds(token, adsetId, seen(accountId)),
      setStatus: (token, accountId, ids, status) => writeStatus(token, ids, status, seen(accountId)),
      setBudget: (token, accountId, id, dailyMinor) => writeDailyBudget(token, id, dailyMinor, seen(accountId)),
      campaigns: (token, accountId) => listAccountCampaigns(token, accountId, seen(accountId)),
      copyCampaign: (token, accountId, campaignId) => copyCampaignPaused(token, campaignId, seen(accountId)),
      renameCampaign: (token, accountId, campaignId, input) => renameCampaign(token, campaignId, input, seen(accountId)),
      adsetCount: (token, accountId, campaignId) => countCampaignAdSets(token, campaignId, seen(accountId)),
    },
    pacer,
    audit: {
      async open(rows: MetaAuditRow[]) {
        const { error } = await admin.from("meta_agent_audit_log").insert(rows);
        if (error) {
          console.error("[agent-operate] no se pudo abrir el registro:", error.message);
          throw new Error("sin registro");
        }
      },
      async close(rows: MetaAuditRow[]) {
        // Una sola escritura para toda la lista. Si falla, las filas quedan sin
        // resultado, que se lee «no se sabe si quedó»: nunca como hecho.
        const { error } = await admin.from("meta_agent_audit_log").upsert(rows, { onConflict: "id" });
        if (error) console.error("[agent-operate] no se pudo cerrar el registro:", error.message);
      },
    },
    newId: () => randomUUID(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}
