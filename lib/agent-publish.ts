// El agente de IA sube videos e imágenes a Meta como anuncios EN PAUSA (MOM
// §42.17): qué hay para elegir, abrir el lote, cómo va y reintentar lo que
// falló. Las reglas de lo que se crea son las de «Publicar videos» (MOM §17.9):
// aquí solo se decide quién puede y cómo se le cuenta al agente. Meta, Drive y
// la base entran por `AgentPublishExternal` (lib/agent-publish-server.ts).
//
// Nada de aquí activa un anuncio, un conjunto ni una campaña, y no hay una
// herramienta para hacerlo: eso es de una persona, en Ads Manager.

import type { AgentContext, AgentStore } from "@/lib/agent-auth";
import type { AgentToolOutcome } from "@/lib/agent-tools";
import { createActionCore, no, yes, type ActionCoreExternal } from "@/lib/agent-actions-core";
import { DriveError, type DriveFolder } from "@/lib/google-drive";
import {
  adsManagerAdSetUrl,
  linkDomain,
  type CopyOverrides,
  type MetaResult,
  type MetaTokenPermissions,
  type PublishAd,
  type PublishAdSet,
  type PublishCampaign,
} from "@/lib/meta-ads-publish";
import { PUBLISH_MAX_FILES, PUBLISH_MAX_VIDEOS, type PublishItem, type PublishJob } from "@/lib/meta-publish-job";
import { META_PACE } from "@/lib/meta-pacing";
import type { PublishBatch, PublishCreds, PublishInput, PublishPlan, PublishRequester } from "@/lib/meta-publish-server";
import type { PublishGroupEntry } from "@/lib/meta-publish-store";

export interface AgentPublishExternal extends ActionCoreExternal {
  /** El token de Meta de la tienda y sus cuentas; null si no tiene. */
  creds(storeId: string): Promise<PublishCreds | null>;
  meta: {
    permissions(token: string): Promise<MetaResult<MetaTokenPermissions>>;
    campaigns(token: string, accountId: string): Promise<MetaResult<{ campaigns: PublishCampaign[] }>>;
    adsets(token: string, campaignId: string): Promise<MetaResult<{ adsets: PublishAdSet[] }>>;
    ads(token: string, adsetId: string): Promise<MetaResult<{ ads: PublishAd[] }>>;
  };
  drive: {
    /** El correo de Kapta con el que se comparte la carpeta. */
    shareEmail(): string | null;
    /** Lanza `DriveError` con el motivo. */
    folder(link: string): Promise<DriveFolder>;
  };
  plan(creds: PublishCreds, input: PublishInput): Promise<{ plan: PublishPlan } | { error: string }>;
  /** El último lote igual: abierto, o terminado desde `finishedSince`. */
  findBatch(storeId: string, plan: PublishPlan, finishedSince: string): Promise<{ batch: { groupId: string; jobIds: string[]; open: boolean } | null } | { error: string }>;
  createBatch(who: PublishRequester, plan: PublishPlan): Promise<{ batch: PublishBatch } | { error: string }>;
  /** Las tandas de un lote (o una sola), solo de esas tiendas. */
  group(ref: AgentBatchRef, storeIds: string[]): Promise<PublishGroupEntry[]>;
  /** Reabre lo que falló de una tanda; devuelve cuántos archivos. */
  retry(jobId: string): Promise<number>;
}

export interface AgentResourcesInput {
  accountId?: string;
  campaignId?: string;
  adsetId?: string;
  folder?: string;
}

export interface AgentBatchInput extends Omit<PublishInput, "copy"> {
  copy: CopyOverrides;
  allowRepeated: boolean;
}

export type AgentBatchRef = { jobId: string } | { groupId: string };

export interface AgentPublish {
  resources(ctx: AgentContext, store: AgentStore, input: AgentResourcesInput): Promise<AgentToolOutcome>;
  create(ctx: AgentContext, store: AgentStore, input: AgentBatchInput): Promise<AgentToolOutcome>;
  status(ctx: AgentContext, ref: AgentBatchRef): Promise<AgentToolOutcome>;
  retry(ctx: AgentContext, ref: AgentBatchRef): Promise<AgentToolOutcome>;
}

/** Cuánto se mira atrás para no volver a crear los mismos archivos en la misma campaña. */
export const AGENT_PUBLISH_REPEAT_MS = 24 * 3600_000;

const NO_WRITE_TOKEN =
  "El token de Meta de esta tienda no tiene el permiso ads_management: con él Kapta solo puede leer. El dueño lo cambia en Ajustes › Meta Ads.";

const ITEM_STATE: Record<PublishItem["status"], string> = {
  pending: "pendiente",
  uploading: "subiendo",
  processing: "en_meta_sin_anuncio",
  done: "creado_en_pausa",
  failed: "fallido",
};

const JOB_STATE: Record<PublishJob["status"], string> = { pending: "en_cola", running: "en_marcha", done: "terminada", failed: "detenida" };

/** Cuánto tarda en crearse un lote al ritmo seguro: dos creaciones por archivo y una por conjunto. PURA. */
export function publishMinutes(files: number): number {
  const creations = files * 2 + Math.ceil(files / PUBLISH_MAX_VIDEOS);
  return Math.max(1, Math.ceil((creations / META_PACE.maxCreations) * (META_PACE.windowMs / 60_000)));
}

const budgetKind = (c: PublishCampaign) => (c.campaignBudget ? "CBO" : "ABO");

/** Una tanda como la lee el agente. PURA. */
export function agentJobView({ items, view }: Pick<PublishGroupEntry, "items" | "view">) {
  return {
    job_id: view.id,
    parte: view.part,
    estado: view.counts.failed && view.status === "done" ? "terminada_con_fallidos" : JOB_STATE[view.status],
    conjunto: {
      nombre: view.adsetName,
      adset_id: view.newAdsetId,
      estado_en_meta: view.newAdsetId ? "PAUSED" : null,
      ver_en_ads_manager: view.newAdsetId ? adsManagerAdSetUrl(view.accountId, view.newAdsetId) : null,
    },
    error: view.error,
    aviso: view.warning,
    espera: view.wait && { motivo: view.wait.reason, next_retry_at: view.wait.until },
    archivos: items.map((item) => ({
      archivo: item.file_name,
      tipo: item.media_type === "image" ? "imagen" : "video",
      anuncio: item.ad_name,
      estado: ITEM_STATE[item.status],
      ad_id: item.ad_id,
      error: item.error,
      next_retry_at: item.status === "done" || item.status === "failed" ? null : (item.next_check_at ?? view.wait?.until ?? null),
    })),
  };
}

function totals(entries: PublishGroupEntry[]) {
  const items = entries.flatMap((e) => e.items);
  const count = (status: PublishItem["status"]) => items.filter((i) => i.status === status).length;
  return {
    total: items.length,
    pendientes: count("pending"),
    subiendo: count("uploading"),
    en_meta_sin_anuncio: count("processing"),
    creados_en_pausa: count("done"),
    fallidos: count("failed"),
  };
}

export function createAgentPublish(ext: AgentPublishExternal): AgentPublish {
  const { permissionBlock } = createActionCore(ext);
  const at = (storeId: string) => ({ storeId, orderId: null });

  /** El permiso de quien conectó el agente y el token de la tienda, con permiso para crear. */
  async function open(ctx: AgentContext, store: AgentStore): Promise<{ creds: PublishCreds } | { out: AgentToolOutcome }> {
    const blocked = await permissionBlock(ctx, at(store.id), "stores.manage");
    if (blocked) return { out: blocked };
    const creds = await ext.creds(store.id);
    if (!creds) return { out: no(at(store.id), "sin_token_meta", "Esta tienda no tiene access token de Meta. El dueño lo pega en Ajustes › Meta Ads.") };
    return { creds };
  }

  async function openGroup(ctx: AgentContext, ref: AgentBatchRef): Promise<{ entries: PublishGroupEntry[]; storeId: string } | { out: AgentToolOutcome }> {
    let entries: PublishGroupEntry[];
    try {
      entries = await ext.group(ref, ctx.stores.map((s) => s.id));
    } catch {
      return { out: { ok: false, code: "base_no_disponible", message: "No se pudo leer el lote ahora. Reintenta en unos segundos." } };
    }
    // Uno de otra tienda contesta lo mismo que uno que no existe.
    if (!entries.length) return { out: { ok: false, code: "lote_desconocido", message: "No encontré esa tanda en las tiendas de este token." } };
    const storeId = entries[0]!.job.store_id;
    const blocked = await permissionBlock(ctx, at(storeId), "stores.manage");
    return blocked ? { out: blocked } : { entries, storeId };
  }

  return {
    async resources(ctx, store, input) {
      const where = at(store.id);
      const opened = await open(ctx, store);
      if ("out" in opened) return opened.out;
      const { token, accounts } = opened.creds;
      const accountId = input.accountId?.replace(/^act_/, "");
      if (accountId && !accounts.some((a) => a.id === accountId)) {
        return no(where, "cuenta_desconocida", "Esa cuenta publicitaria no está guardada en esta tienda. Pide la lista sin `ad_account_id`.");
      }
      if (input.campaignId && !accountId) return no(where, "faltan_datos", "Para ver los conjuntos de una campaña indica también `ad_account_id`.");
      if (input.adsetId && !input.campaignId) return no(where, "faltan_datos", "Para ver los anuncios de un conjunto indica también `campaign_id`.");
      const rejected = (e: string) => no(where, "meta_rechazo", `Meta rechazó la consulta: ${e}`);

      const permissions = await ext.meta.permissions(token);
      if (!permissions.ok) return rejected(permissions.error);
      const data: Record<string, unknown> = {
        tienda: { store_id: store.id, nombre: store.name },
        puede_publicar: permissions.canPublish,
        ...(permissions.canPublish ? {} : { por_que_no: NO_WRITE_TOKEN }),
        cuentas: accounts.map((a) => ({ ad_account_id: a.id, nombre: a.name })),
        correo_para_compartir_drive: ext.drive.shareEmail(),
      };

      if (accountId) {
        const res = await ext.meta.campaigns(token, accountId);
        if (!res.ok) return rejected(res.error);
        data.campanas = res.campaigns.map((c) => ({
          campaign_id: c.id,
          nombre: c.name,
          estado: c.status,
          objetivo: c.objective,
          presupuesto: budgetKind(c),
          presupuesto_diario: c.dailyBudget,
        }));
        if (input.campaignId) {
          const campaign = res.campaigns.find((c) => c.id === input.campaignId);
          if (!campaign) return no(where, "campana_desconocida", "Esa campaña no está en esa cuenta, o no está activa ni en pausa.");
          const adsets = await ext.meta.adsets(token, campaign.id);
          if (!adsets.ok) return rejected(adsets.error);
          data.conjuntos = adsets.adsets.map((s) => ({
            template_adset_id: s.id,
            nombre: s.name,
            estado: s.status,
            optimiza_para: s.optimizationGoal,
            presupuesto_diario: s.dailyBudget,
            no_sirve_de_modelo_porque: s.blocked,
          }));
          if (input.adsetId) {
            if (!adsets.adsets.some((s) => s.id === input.adsetId)) return no(where, "conjunto_desconocido", "Ese conjunto no está en esa campaña.");
            const ads = await ext.meta.ads(token, input.adsetId);
            if (!ads.ok) return rejected(ads.error);
            data.anuncios_modelo = ads.ads.map((ad) => ({
              template_ad_id: ad.id,
              nombre: ad.name,
              estado: ad.status,
              textos: ad.summary?.bodies ?? [],
              titulos: ad.summary?.titles ?? [],
              descripciones: ad.summary?.descriptions ?? [],
              enlace: ad.summary?.link ?? null,
              boton: ad.summary?.cta ?? null,
              no_sirve_de_modelo_porque: ad.blocked,
            }));
          }
        }
      }

      if (input.folder) {
        try {
          const folder = await ext.drive.folder(input.folder);
          data.carpeta = {
            drive_folder_id: folder.id,
            nombre: folder.name,
            videos: folder.videos.length,
            imagenes: folder.files.length - folder.videos.length,
            otros_archivos_que_no_se_publican: folder.skipped,
            ...(folder.truncated ? { aviso: "La carpeta tiene más archivos de los que Kapta lista: esta no es la lista completa." } : {}),
            archivos: folder.files.map((f) => ({
              drive_file_id: f.id,
              nombre: f.name,
              tipo: f.mediaType === "image" ? "imagen" : "video",
              mb: Math.round((f.size / 1024 ** 2) * 10) / 10,
            })),
          };
        } catch (e) {
          return no(where, "drive_no_disponible", e instanceof DriveError ? e.message : "No se pudo leer la carpeta de Drive.");
        }
      }
      return yes(where, data);
    },

    async create(ctx, store, input) {
      const where = at(store.id);
      const opened = await open(ctx, store);
      if ("out" in opened) return opened.out;
      const resolved = await ext.plan(opened.creds, input);
      if ("error" in resolved) return no(where, "no_se_puede_crear", resolved.error);
      const { plan } = resolved;

      const since = new Date(ext.now().getTime() - AGENT_PUBLISH_REPEAT_MS).toISOString();
      const found = await ext.findBatch(store.id, plan, since);
      if ("error" in found) return no(where, "base_no_disponible", found.error);
      if (found.batch && !found.batch.open && !input.allowRepeated) {
        return no(
          where,
          "ya_publicado",
          `Estos mismos archivos ya se publicaron en esta campaña en las últimas 24 horas (batch_group_id ${found.batch.groupId}). Si quien te lo pidió quiere repetirlos, manda \`permitir_repetidos\`: true.`,
        );
      }

      const created = await ext.createBatch({ storeId: store.id, userId: ctx.userId, agentTokenId: ctx.tokenId }, plan);
      if ("error" in created) return no(where, "base_no_disponible", created.error);
      const { batch } = created;
      const files = plan.folder.files;
      const modelDomain = plan.ad.conversionDomain ?? linkDomain(plan.ad.summary?.link);
      const newDomain = linkDomain(plan.copy?.link_url);
      // En una ABO cada conjunto gasta lo suyo: un lote de cuatro partes son cuatro presupuestos.
      const budget = plan.adset.campaignBudget ? null : (plan.dailyBudget ?? plan.adset.dailyBudget);
      const warnings = [
        budget != null && plan.partNames.length > 1
          ? `Son ${plan.partNames.length} conjuntos con ${budget} al día cada uno: ${Math.round(budget * plan.partNames.length * 100) / 100} al día en total si se activan todos.`
          : null,
        plan.capIgnored ? "Se ignoró `daily_spend_cap`: solo vale en campañas CBO. En una ABO usa `daily_budget`." : null,
        plan.missingPagePermissions.length ? `Al token de Meta le falta ${plan.missingPagePermissions.join(" y ")}: Meta puede rechazar los anuncios de la página.` : null,
        newDomain && modelDomain && newDomain !== modelDomain ? `El enlace nuevo es de ${newDomain} y el del modelo de ${modelDomain}: confirma que es la página correcta.` : null,
      ].filter(Boolean);
      return yes(where, {
        batch_group_id: batch.groupId,
        job_ids: batch.jobIds,
        archivos_en_cola: batch.queued,
        videos: files.filter((f) => f.mediaType === "video").length,
        imagenes: files.filter((f) => f.mediaType === "image").length,
        conjuntos: batch.existing ? undefined : plan.partNames,
        estado_en_meta: "PAUSED",
        presupuesto: plan.adset.campaignBudget
          ? { tipo: "CBO", tope_diario_del_conjunto: plan.dailySpendCap }
          : { tipo: "ABO", diario_del_conjunto: plan.dailyBudget ?? plan.adset.dailyBudget, heredado_del_modelo: plan.dailyBudget == null, por_cada_conjunto: true },
        ya_estaba_en_cola: batch.existing,
        minutos_estimados: publishMinutes(batch.queued),
        avisos: warnings,
        siguiente:
          "Kapta los sube solo, en segundo plano. Consulta el avance con estado_tanda_anuncios cada varios minutos. Todo queda en pausa: lo activa una persona en Ads Manager.",
      });
    },

    async status(ctx, ref) {
      const opened = await openGroup(ctx, ref);
      if ("out" in opened) return opened.out;
      const { entries, storeId } = opened;
      const views = entries.map((e) => e.view);
      const open = views.some((v) => v.status === "pending" || v.status === "running");
      const counts = totals(entries);
      return yes(at(storeId), {
        batch_group_id: views[0]!.groupId,
        campana: views[0]!.campaignName,
        carpeta: views[0]!.folderName,
        en_marcha: open,
        archivos: counts,
        se_puede_reintentar: !open && (counts.fallidos > 0 || views.some((v) => v.status === "failed")),
        tandas: entries.map(agentJobView),
      });
    },

    async retry(ctx, ref) {
      const opened = await openGroup(ctx, ref);
      if ("out" in opened) return opened.out;
      const { entries, storeId } = opened;
      const where = at(storeId);
      const candidates = entries.filter((e) => e.view.counts.failed > 0 || e.view.status === "failed");
      if (!candidates.length) return no(where, "nada_que_reintentar", "Ningún archivo de ese lote está fallido.");
      let files = 0;
      const jobIds: string[] = [];
      const problems: string[] = [];
      for (const { job } of candidates) {
        try {
          files += await ext.retry(job.id);
          jobIds.push(job.id);
        } catch (e) {
          problems.push(`Parte ${job.part}: ${e instanceof Error ? e.message : "no se pudo reabrir"}`);
        }
      }
      if (!jobIds.length) return no(where, "no_se_pudo_reintentar", problems.join(" "));
      return yes(where, {
        batch_group_id: entries[0]!.view.groupId,
        job_ids: jobIds,
        archivos_reabiertos: files,
        ya_creados_que_no_se_tocan: totals(entries).creados_en_pausa,
        avisos: problems,
        siguiente: "Kapta los vuelve a intentar en segundo plano, en pausa. Si Meta frenó la cuenta, primero espera a que se libere.",
      });
    },
  };
}

export const AGENT_PUBLISH_LIMITS = { files: PUBLISH_MAX_FILES, perAdSet: PUBLISH_MAX_VIDEOS } as const;
