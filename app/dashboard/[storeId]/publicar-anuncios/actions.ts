"use server";

// «Publicar videos en una campaña» (MOM §17.9): las acciones cortas. Elegir el
// modelo, revisar lo que se va a crear y abrir la tanda. Subir los videos no
// pasa por aquí: lo hace por pasos la ruta `/api/meta-publish/step`.
//
// Solo quien administra la tienda. El token de Meta nunca sale del servidor.

import { listMetaAdAccounts } from "@/lib/meta-marketing";
import {
  AD_REVIEW_GONE,
  countAdReviews,
  listAdSetReview,
  listPublishAdSets,
  listPublishAds,
  listPublishCampaigns,
  type AdReview,
  type AdReviewState,
  type PublishAd,
  type PublishAdSet,
  type PublishCampaign,
} from "@/lib/meta-ads-publish";
import { publishJobView, retryPublishJob, type PublishJob, type PublishJobView, type PublishStore } from "@/lib/meta-publish-job";
import { listPublishGroup, retryErrorText, supabasePublishStore } from "@/lib/meta-publish-store";
import {
  bareAccount,
  createPublishBatch,
  publishContext,
  publishCreds,
  publishPreview,
  resolvePublishPlan,
  resumePublishAccount,
  type PublishContext,
  type PublishCreds,
  type PublishInput,
  type PublishPreview,
} from "@/lib/meta-publish-server";

const NO_ACCESS = "Solo quien administra la tienda puede publicar anuncios.";
const NO_TOKEN = "Esta tienda no tiene access token de Meta. Pégalo en Ajustes › Meta Ads.";

/** Un anuncio para elegir de modelo: sin el creativo crudo, solo lo que se enseña. */
export type PublishAdOption = Omit<PublishAd, "creative">;

type Opened = { ok: true; ctx: PublishContext; creds: PublishCreds } | { ok: false; error: string };

async function open(storeId: string, accountId?: string): Promise<Opened> {
  const ctx = await publishContext(storeId);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const creds = await publishCreds(storeId, ctx.admin);
  if (!creds) return { ok: false, error: NO_TOKEN };
  if (accountId != null && !creds.accounts.some((a) => a.id === bareAccount(accountId))) {
    return { ok: false, error: "Esa cuenta publicitaria no está guardada en esta tienda." };
  }
  return { ok: true, ctx, creds };
}

export async function loadPublishCampaigns(
  storeId: string,
  accountId: string,
): Promise<{ campaigns: PublishCampaign[]; currency: string | null } | { error: string }> {
  const o = await open(storeId, accountId);
  if (!o.ok) return { error: o.error };
  const [campaigns, accounts] = await Promise.all([listPublishCampaigns(o.creds.token, accountId), listMetaAdAccounts(o.creds.token)]);
  if (!campaigns.ok) return { error: `Meta rechazó la consulta: ${campaigns.error}` };
  const currency = accounts.ok ? (accounts.accounts.find((a) => bareAccount(a.id) === bareAccount(accountId))?.currency ?? null) : null;
  return { campaigns: campaigns.campaigns, currency };
}

export async function loadPublishAdSets(
  storeId: string,
  accountId: string,
  campaignId: string,
): Promise<{ adsets: PublishAdSet[] } | { error: string }> {
  const o = await open(storeId, accountId);
  if (!o.ok) return { error: o.error };
  if (!/^\d{5,30}$/.test(campaignId)) return { error: "Campaña inválida." };
  const res = await listPublishAdSets(o.creds.token, campaignId);
  if (!res.ok) return { error: `Meta rechazó la consulta: ${res.error}` };
  // Solo conjuntos de la cuenta elegida, que es una de las de la tienda.
  return { adsets: res.adsets.filter((s) => s.accountId === bareAccount(accountId)) };
}

export async function loadPublishAds(
  storeId: string,
  accountId: string,
  adsetId: string,
): Promise<{ ads: PublishAdOption[] } | { error: string }> {
  const o = await open(storeId, accountId);
  if (!o.ok) return { error: o.error };
  if (!/^\d{5,30}$/.test(adsetId)) return { error: "Conjunto inválido." };
  const res = await listPublishAds(o.creds.token, adsetId);
  if (!res.ok) return { error: `Meta rechazó la consulta: ${res.error}` };
  return {
    ads: res.ads
      .filter((a) => a.accountId === bareAccount(accountId))
      .map(({ creative: _creative, ...ad }) => ad),
  };
}

/** «Revisar»: qué se crearía, sin crear nada. */
export async function previewPublish(storeId: string, input: PublishInput): Promise<{ preview: PublishPreview } | { error: string }> {
  const o = await open(storeId);
  if (!o.ok) return { error: o.error };
  const res = await resolvePublishPlan(o.creds, input);
  return "error" in res ? res : { preview: publishPreview(res.plan) };
}

/**
 * «Crear en pausa»: abre el lote. Aquí todavía no se escribe nada en Meta: los
 * conjuntos nuevos y los anuncios los crean, en pausa, los pasos. Con más de 50
 * archivos son varias tandas: devuelve la primera.
 */
export async function createPublish(storeId: string, input: PublishInput): Promise<{ jobId: string } | { error: string }> {
  const o = await open(storeId);
  if (!o.ok) return { error: o.error };
  const res = await resolvePublishPlan(o.creds, input);
  if ("error" in res) return res;
  const created = await createPublishBatch(o.ctx.admin, { storeId, userId: o.ctx.userId }, res.plan);
  return "error" in created ? created : { jobId: created.batch.jobIds[0]! };
}

type OpenedJob = { ok: true; ctx: PublishContext; store: PublishStore; job: PublishJob } | { ok: false; error: string };

async function jobOf(storeId: string, jobId: string): Promise<OpenedJob> {
  const ctx = await publishContext(storeId);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return { ok: false, error: "Tanda inválida." };
  const store = supabasePublishStore(ctx.admin);
  const job = await store.getJob(jobId).catch(() => null);
  if (!job || job.store_id !== storeId) return { ok: false, error: "No se encontró la tanda." };
  return { ok: true, ctx, store, job };
}

export async function loadPublishJob(storeId: string, jobId: string): Promise<{ job: PublishJobView } | { error: string }> {
  const o = await jobOf(storeId, jobId);
  if (!o.ok) return { error: o.error };
  return { job: publishJobView(o.job, await o.store.listItems(jobId)) };
}

/** Una parte de un lote de más de 50 archivos, para saltar de una a otra. */
export interface PublishPart {
  id: string;
  part: number;
  adsetName: string;
  status: PublishJobView["status"];
  counts: PublishJobView["counts"];
}

/** Todas las partes del lote de una tanda, en orden. */
export async function loadPublishParts(storeId: string, jobId: string): Promise<{ parts: PublishPart[] } | { error: string }> {
  const o = await jobOf(storeId, jobId);
  if (!o.ok) return { error: o.error };
  try {
    const jobs = await listPublishGroup(o.ctx.admin, o.job.batch_group_id, [storeId]);
    return { parts: jobs.map(({ view }) => ({ id: view.id, part: view.part, adsetName: view.adsetName, status: view.status, counts: view.counts })) };
  } catch {
    return { error: "No se pudieron leer las partes del lote." };
  }
}

/**
 * «Ya lo resolví: continuar»: una persona levantó la retención de Meta en Ads
 * Manager o cambió el token, y no hace falta esperar a la hora anotada.
 */
export async function resumePublish(storeId: string, jobId: string): Promise<{ job: PublishJobView } | { error: string }> {
  const o = await jobOf(storeId, jobId);
  if (!o.ok) return { error: o.error };
  await resumePublishAccount(o.ctx.admin, o.job.account_id);
  await o.store.updateJob(jobId, { next_retry_at: null, wait_kind: null, wait_reason: null });
  return loadPublishJob(storeId, jobId);
}

/** «Reintentar lo que falló»: reabre los archivos fallidos; lo ya creado no se toca. */
export async function retryPublish(storeId: string, jobId: string): Promise<{ job: PublishJobView } | { error: string }> {
  const o = await jobOf(storeId, jobId);
  if (!o.ok) return { error: o.error };
  try {
    await resumePublishAccount(o.ctx.admin, o.job.account_id);
    await retryPublishJob(o.store, jobId);
  } catch (e) {
    return { error: retryErrorText(e) };
  }
  const job = await o.store.getJob(jobId);
  if (!job) return { error: "No se encontró la tanda." };
  return { job: publishJobView(job, await o.store.listItems(jobId)) };
}

/** Lo que Meta dice ahora de cada anuncio creado por la tanda (MOM §17.9, «Comprobaciones»). */
export interface PublishReview {
  /** Por id de anuncio de Meta. */
  ads: Record<string, AdReview>;
  /** Cuántos anuncios hay en cada estado. */
  counts: Record<AdReviewState, number>;
  /** false: Meta devolvió el estado pero no los motivos. */
  detail: boolean;
  checkedAt: string;
}

/**
 * La revisión de Meta de los anuncios ya creados. Solo lee, en vivo: no guarda
 * nada ni cambia el estado de la tanda. Un anuncio que Kapta creó y que ya no
 * sale en el conjunto se marca como borrado.
 */
export async function loadPublishReview(storeId: string, jobId: string): Promise<{ review: PublishReview } | { error: string }> {
  const o = await jobOf(storeId, jobId);
  if (!o.ok) return { error: o.error };
  const checkedAt = new Date().toISOString();
  const adIds = (await o.store.listItems(jobId)).flatMap((item) => (item.status === "done" && item.ad_id ? [item.ad_id] : []));
  if (!o.job.new_adset_id || !adIds.length) return { review: { ads: {}, counts: countAdReviews([]), detail: true, checkedAt } };
  const creds = await publishCreds(storeId, o.ctx.admin);
  if (!creds) return { error: NO_TOKEN };
  const res = await listAdSetReview(creds.token, o.job.new_adset_id);
  if (!res.ok) return { error: `Meta no devolvió la revisión de los anuncios: ${res.error}` };
  const ads: Record<string, AdReview> = {};
  for (const id of adIds) ads[id] = res.ads.get(id) ?? AD_REVIEW_GONE;
  return { review: { ads, counts: countAdReviews(Object.values(ads)), detail: res.detail, checkedAt } };
}
