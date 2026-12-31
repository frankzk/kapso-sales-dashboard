import "server-only";

// Lo de afuera de los anuncios que sube el agente de IA (MOM §42.17): Meta,
// Drive y las tablas de «Publicar videos». Es el mismo camino que la pantalla
// (lib/meta-publish-server.ts), sin sesión: la tienda ya salió de las del token.

import type { SupabaseClient } from "@supabase/supabase-js";
import { agentCreatorPermissions } from "@/lib/agent-actions-server";
import { createAgentPublish, type AgentPublish } from "@/lib/agent-publish";
import { DriveError, driveAccessToken, driveShareEmail, parseDriveFolderId, readDriveFolder } from "@/lib/google-drive";
import { listPublishAdSets, listPublishAds, listPublishCampaigns, metaTokenPermissions } from "@/lib/meta-ads-publish";
import { readAdSetWithAds } from "@/lib/meta-ads-operate";
import { retryPublishJob } from "@/lib/meta-publish-job";
import { createPublishBatch, findPublishBatch, publishCreds, publishRequestKey, resolvePublishPlan } from "@/lib/meta-publish-server";
import { cancelPublishItems, listPublishGroup, retryErrorText, supabasePublishStore } from "@/lib/meta-publish-store";

export function agentPublishFor(admin: SupabaseClient, now: () => Date = () => new Date()): AgentPublish {
  return createAgentPublish({
    admin,
    now,
    permissions: (orgId, userId) => agentCreatorPermissions(admin, orgId, userId),
    creds: (storeId) => publishCreds(storeId, admin),
    meta: {
      permissions: (token) => metaTokenPermissions(token),
      campaigns: (token, accountId) => listPublishCampaigns(token, accountId),
      adsets: (token, campaignId) => listPublishAdSets(token, campaignId),
      ads: (token, adsetId) => listPublishAds(token, adsetId),
      live: async (token, adsetId) => {
        const res = await readAdSetWithAds(token, adsetId);
        return res.ok ? { ok: true, states: new Map([[res.adset.id, res.adset], ...res.ads]) } : res;
      },
    },
    drive: {
      shareEmail: driveShareEmail,
      folder: async (link) => {
        const id = parseDriveFolderId(link);
        if (!id) throw new DriveError("Eso no parece una carpeta de Drive: manda su id o su enlace.");
        return readDriveFolder(id, await driveAccessToken());
      },
    },
    plan: resolvePublishPlan,
    findBatch: (storeId, plan, finishedSince) => findPublishBatch(admin, storeId, publishRequestKey(plan), finishedSince),
    createBatch: (who, plan) => createPublishBatch(admin, who, plan),
    group: (ref, storeIds) => ("jobId" in ref ? listPublishGroup(admin, "", storeIds, ref.jobId) : listPublishGroup(admin, ref.groupId, storeIds)),
    retry: async (jobId) => {
      try {
        return await retryPublishJob(supabasePublishStore(admin), jobId);
      } catch (e) {
        throw new Error(retryErrorText(e));
      }
    },
    cancel: (entries, includeFailed) => cancelPublishItems(admin, entries, includeFailed),
  });
}
