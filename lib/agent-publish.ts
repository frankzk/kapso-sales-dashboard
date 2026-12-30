// El agente de IA sube videos e imágenes a Meta como anuncios EN PAUSA (MOM
// §42.17): qué hay para elegir, abrir el lote, cómo va, reintentar lo que falló
// y cancelar lo que falta. Las reglas de lo que se crea son las de «Publicar videos» (MOM §17.9):
// aquí solo se decide quién puede y cómo se le cuenta al agente. Meta, Drive y
// la base entran por `AgentPublishExternal` (lib/agent-publish-server.ts).
//
// Nada de aquí activa un anuncio, un conjunto ni una campaña: eso es de una
// persona, en Ads Manager, o del agente si además tiene el permiso
// `anuncios.operar` (lib/agent-operate.ts, MOM §42.18).

import type { AgentContext, AgentStore } from "@/lib/agent-auth";
import type { AgentToolOutcome } from "@/lib/agent-tools";
import { createActionCore, no, yes, type ActionCoreExternal } from "@/lib/agent-actions-core";
import { isCapCurrency, overCap, toMinor } from "@/lib/agent-budget-cap";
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
    /** Cómo está AHORA un conjunto y sus anuncios, por id. */
    live(token: string, adsetId: string): Promise<MetaResult<{ states: Map<string, LiveState> }>>;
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
  /** Cancela lo que todavía no es anuncio (y lo fallido, si se pide); devuelve los archivos que canceló. */
  cancel(entries: PublishGroupEntry[], includeFailed: boolean): Promise<{ jobId: string; itemId: string }[]>;
}

/** El encendido propio y lo que de verdad pasa, según Meta. */
export interface LiveState {
  status: string | null;
  effectiveStatus: string | null;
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
  cancel(ctx: AgentContext, ref: AgentBatchRef, onlyPending: boolean): Promise<AgentToolOutcome>;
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
  cancelled: "cancelado",
};

const JOB_STATE: Record<PublishJob["status"], string> = { pending: "en_cola", running: "en_marcha", done: "terminada", failed: "detenida", cancelled: "cancelada" };

/** Cuánto tarda en crearse un lote al ritmo seguro: dos creaciones por archivo y una por conjunto. PURA. */
export function publishMinutes(files: number): number {
  const creations = files * 2 + Math.ceil(files / PUBLISH_MAX_VIDEOS);
  return Math.max(1, Math.ceil((creations / META_PACE.maxCreations) * (META_PACE.windowMs / 60_000)));
}

const budgetKind = (c: PublishCampaign) => (c.campaignBudget ? "CBO" : "ABO");

/**
 * Una tanda como la lee el agente. `live` es lo que Meta dice ahora de lo ya
 * creado: nace en pausa, pero alguien pudo encenderlo. Sin leerlo, null. PURA.
 */
export function agentJobView({ items, view }: Pick<PublishGroupEntry, "items" | "view">, live: ReadonlyMap<string, LiveState> = new Map()) {
  const now = (id: string | null) => (id ? live.get(id) : undefined);
  return {
    job_id: view.id,
    parte: view.part,
    estado: view.counts.failed && view.status === "done" ? "terminada_con_fallidos" : JOB_STATE[view.status],
    conjunto: {
      nombre: view.adsetName,
      adset_id: view.newAdsetId,
      estado_en_meta: now(view.newAdsetId)?.status ?? null,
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
      estado_en_meta: now(item.ad_id)?.status ?? null,
      entrega: now(item.ad_id)?.effectiveStatus ?? null,
      error: item.error,
      next_retry_at: ["done", "failed", "cancelled"].includes(item.status) ? null : (item.next_check_at ?? view.wait?.until ?? null),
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
    cancelados: count("cancelled"),
  };
}

/** Un lote de las tiendas del token, con el permiso de quien conectó el agente. */
export async function openPublishGroup(
  group: AgentPublishExternal["group"],
  permissionBlock: ReturnType<typeof createActionCore>["permissionBlock"],
  ctx: AgentContext,
  ref: AgentBatchRef,
): Promise<{ entries: PublishGroupEntry[]; storeId: string } | { out: AgentToolOutcome }> {
  let entries: PublishGroupEntry[];
  try {
    entries = await group(ref, ctx.stores.map((s) => s.id));
  } catch {
    return { out: { ok: false, code: "base_no_disponible", message: "No se pudo leer el lote ahora. Reintenta en unos segundos." } };
  }
  // Uno de otra tienda contesta lo mismo que uno que no existe.
  if (!entries.length) return { out: { ok: false, code: "lote_desconocido", message: "No encontré esa tanda en las tiendas de este token." } };
  const storeId = entries[0]!.job.store_id;
  const blocked = await permissionBlock(ctx, { storeId, orderId: null }, "stores.manage");
  return blocked ? { out: blocked } : { entries, storeId };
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

  const openGroup = (ctx: AgentContext, ref: AgentBatchRef) => openPublishGroup(ext.group, permissionBlock, ctx, ref);

  /** Lo que Meta dice ahora de lo ya creado. De ayuda: si no se puede leer, va vacío. */
  async function liveStates(storeId: string, entries: PublishGroupEntry[]): Promise<Map<string, LiveState>> {
    // Con la cuenta frenada por Meta no se le pregunta nada más: insistir alarga el freno.
    const sets = entries.filter((e) => e.job.new_adset_id && (!e.view.wait || e.view.wait.kind === "pace"));
    const creds = sets.length ? await ext.creds(storeId).catch(() => null) : null;
    if (!creds) return new Map();
    const reads = await Promise.all(sets.map((e) => ext.meta.live(creds.token, e.job.new_adset_id!).catch(() => null)));
    return new Map(reads.flatMap((r) => (r?.ok ? [...r.states] : [])));
  }

  /** Quién enciende lo creado: el propio agente, si tiene el permiso, o una persona. */
  const whoTurnsOn = (ctx: AgentContext) =>
    ctx.scopes.has("anuncios.operar")
      ? "Todo queda en pausa: cuando te lo pidan, enciéndelo con activar_tanda_anuncios."
      : "Todo queda en pausa: lo activa una persona en Ads Manager.";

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
              // Lo que hereda cada anuncio nuevo si no se manda otra cosa. Las listas traen todos si el modelo rota varios.
              primary_text: ad.summary?.bodies[0] ?? null,
              headline: ad.summary?.titles[0] ?? null,
              description: ad.summary?.descriptions[0] ?? null,
              call_to_action: ad.summary?.cta ?? null,
              link_url: ad.summary?.link ?? null,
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
            otros_archivos_que_no_se_publican: folder.skipped - folder.subfolders.length,
            ...(folder.truncated ? { aviso: "La carpeta tiene más archivos de los que Kapta lista: ni los archivos ni las subcarpetas están completos." } : {}),
            subfolders: folder.subfolders.map((f) => ({ id: f.id, name: f.name, modified_time: f.modifiedTime })),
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
      // El mismo tope que al operar (MOM §42.18): nace en pausa, pero con ese presupuesto.
      const minorBudget = plan.dailyBudget == null ? null : toMinor(plan.dailyBudget);
      if (plan.dailyBudget != null && minorBudget === null) return no(where, "monto_invalido", "El presupuesto lleva dos decimales como mucho: 35 es 35.00 en la moneda de la cuenta.");
      const over = minorBudget != null && isCapCurrency(plan.currency) ? overCap(minorBudget, plan.currency, ctx.budgetCaps) : null;
      if (over) return no(where, over.code, over.message);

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
        plan.campaign.id !== plan.adset.campaignId
          ? `El modelo es de otra campaña («${plan.adset.campaignName ?? plan.adset.campaignId}»): los anuncios se crean en «${plan.campaign.name ?? plan.campaign.id}».`
          : null,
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
          `Kapta los sube solo, en segundo plano. Consulta el avance con estado_tanda_anuncios cada varios minutos. ${whoTurnsOn(ctx)}`,
      });
    },

    async status(ctx, ref) {
      const opened = await openGroup(ctx, ref);
      if ("out" in opened) return opened.out;
      const { entries, storeId } = opened;
      const views = entries.map((e) => e.view);
      const open = views.some((v) => v.status === "pending" || v.status === "running");
      const counts = totals(entries);
      const live = await liveStates(storeId, entries);
      return yes(at(storeId), {
        batch_group_id: views[0]!.groupId,
        campaign_id: entries[0]!.job.campaign_id,
        campana: views[0]!.campaignName,
        carpeta: views[0]!.folderName,
        en_marcha: open,
        archivos: counts,
        se_puede_reintentar: !open && (counts.fallidos > 0 || views.some((v) => v.status === "failed")),
        tandas: entries.map((e) => agentJobView(e, live)),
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

    async cancel(ctx, ref, onlyPending) {
      const opened = await openGroup(ctx, ref);
      if ("out" in opened) return opened.out;
      const { entries, storeId } = opened;
      const where = at(storeId);
      let gone: { jobId: string; itemId: string }[];
      try {
        gone = await ext.cancel(entries, !onlyPending);
      } catch {
        return no(where, "base_no_disponible", "No se pudo cancelar ahora. Vuelve a pedirlo: lo que ya se canceló no cambia.");
      }
      const ids = new Set(gone.map((g) => g.itemId));
      const before = totals(entries);
      // Un paso pudo tomar el archivo justo antes: si Meta ya estaba creando el anuncio, se crea.
      const inFlight = entries.flatMap((e) => e.items).filter((i) => ids.has(i.id) && i.status === "processing" && i.locked_until != null && Date.parse(i.locked_until) > ext.now().getTime()).length;
      const kept = onlyPending ? before.fallidos : 0;
      return yes(where, {
        batch_group_id: entries[0]!.view.groupId,
        job_ids: entries.map((e) => e.job.id),
        cancelados: gone.length,
        ya_estaban_cancelados: before.cancelados,
        ya_creados_que_no_se_tocan: before.creados_en_pausa,
        fallidos_que_quedan: kept,
        avisos: [
          gone.length ? null : "No había nada pendiente: no cambió nada.",
          inFlight ? `${inFlight === 1 ? "1 archivo se estaba" : `${inFlight} archivos se estaban`} creando en este momento: si Meta alcanzó a crear el anuncio, sale en estado_tanda_anuncios, en pausa.` : null,
          kept ? "Los fallidos siguen ahí y se pueden reintentar. Para descartarlos también, manda `solo_pendientes`: false." : null,
        ].filter(Boolean),
        siguiente: "Lo que ya está en Meta no se borró. Un archivo cancelado no se reabre: para publicarlo, pide otra tanda.",
      });
    },
  };
}

export const AGENT_PUBLISH_LIMITS = { files: PUBLISH_MAX_FILES, perAdSet: PUBLISH_MAX_VIDEOS } as const;
