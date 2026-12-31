import "server-only";

// Lo que comparten la pantalla de «Publicar videos», su ruta de pasos, el cron
// y el agente de IA (MOM §17.9 y §42.17): con qué token, la validación de lo
// que se va a crear y cómo se abre un lote. Nada de aquí llega al navegador: el
// token de Meta se descifra, se usa y se suelta.
//
// Solo `publishContext` mira la sesión. Todo lo demás recibe la tienda ya
// autorizada por quien llama.

import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getStoreCreds } from "@/lib/ingest";
import { hasOrgPermission } from "@/lib/permissions-access";
import { DriveError, downloadDriveRange, driveAccessToken, parseDriveFolderId, readDriveFolder, type DriveFolder, type DriveMedia } from "@/lib/google-drive";
import { readAccountCurrency } from "@/lib/meta-ads-budget";
import * as metaApi from "@/lib/meta-ads-publish";
import {
  COPY_LIMITS,
  adNameFromFile,
  applyCopyOverrides,
  buildImageCreative,
  buildVideoCreative,
  imageSpecWarnings,
  linkDomain,
  metaTokenPermissions,
  readPublishAd,
  readPublishAdSet,
  readPublishCampaign,
  videoSpecUnknown,
  videoSpecWarnings,
  PUBLISH_PERMISSION,
  type CopyOverrides,
  type MetaWriteOpts,
  type PublishAd,
  type PublishAdSetDetail,
  type TemplateSummary,
} from "@/lib/meta-ads-publish";
import { createAccountPacer } from "@/lib/meta-pacing";
import {
  PUBLISH_MAX_FILES,
  PUBLISH_MAX_VIDEOS,
  partAdSetName,
  splitIntoParts,
  uniqueAdNames,
  type PublishDeps,
  type PublishMetaApi,
} from "@/lib/meta-publish-job";
import { isPublishMigrationMissing, supabasePacingStore, supabasePublishStore } from "@/lib/meta-publish-store";

export interface PublishContext {
  admin: SupabaseClient;
  orgId: string;
  userId: string;
  storeName: string;
}

/**
 * Quien administra la tienda («Administrar tiendas», MOM §16): owner, admin o
 * el rol Administración. `null` = sin sesión, sin tienda o sin permiso.
 */
export async function publishContext(storeId: string): Promise<PublishContext | null> {
  if (!/^[0-9a-f-]{36}$/i.test(storeId)) return null;
  const admin = createAdminSupabase();
  const { data: store } = await admin.from("stores").select("id, org_id, name").eq("id", storeId).maybeSingle();
  if (!store) return null;
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return null;
  if (!(await hasOrgPermission(store.org_id, "stores.manage"))) return null;
  return { admin, orgId: store.org_id, userId: user.id, storeName: store.name ?? "Tienda" };
}

export interface PublishCreds {
  token: string;
  /** Cuentas publicitarias guardadas en Ajustes, sin `act_`. */
  accounts: { id: string; name: string }[];
}

export const bareAccount = (id: string) => String(id ?? "").replace(/^act_/, "");

/** El token de Meta de la tienda y sus cuentas. `null`: no hay token guardado. */
export async function publishCreds(storeId: string, admin: SupabaseClient): Promise<PublishCreds | null> {
  const creds = await getStoreCreds(storeId, admin, { renewOwnApp: false });
  const token = creds?.meta_access_token?.trim();
  if (!creds || !token) return null;
  return { token, accounts: creds.meta_ad_accounts.map((a) => ({ id: bareAccount(a.id), name: a.name || bareAccount(a.id) })) };
}

export interface PublishInput {
  accountId: string;
  campaignId: string;
  adsetId: string;
  adId: string;
  folderLink: string;
  adsetName: string;
  /** En la moneda de la cuenta. null o 0: sin tope. */
  dailySpendCap: number | null;
  /** Solo estos archivos de la carpeta. Vacío: todos. */
  fileIds?: string[] | null;
  /** Presupuesto diario propio del conjunto nuevo, solo en ABO. null: el del modelo. */
  dailyBudget?: number | null;
  /** Textos o enlace distintos de los del anuncio de modelo. */
  copy?: CopyOverrides | null;
}

export interface PublishPlan {
  accountId: string;
  /** La campaña donde se crea. Suele ser la del modelo; el agente puede traer el modelo de otra igual. */
  campaign: { id: string; name: string | null };
  adset: PublishAdSetDetail;
  ad: PublishAd;
  folder: DriveFolder;
  /** Un nombre de anuncio por archivo, en el orden de `folder.files`, sin repetidos. */
  adNames: string[];
  adsetName: string;
  /** El nombre del conjunto de cada parte: uno por cada 50 archivos. */
  partNames: string[];
  /** Presupuesto diario propio (ABO); null: hereda el del conjunto de modelo. */
  dailyBudget: number | null;
  /** Lo pedido distinto del modelo, ya limpio; null si nada. */
  copy: CopyOverrides | null;
  /** El dominio que va en el anuncio: el del enlace pedido si cambió de página. */
  conversionDomain: string | null;
  /** Moneda de la cuenta; solo se lee cuando se pide un presupuesto. */
  currency: string | null;
  /** El tope que se va a pedir a Meta; null si no se pidió o no aplica. */
  dailySpendCap: number | null;
  /** true: se pidió tope pero la campaña no lleva el presupuesto, así que no aplica. */
  capIgnored: boolean;
  /** Permisos de página que el token no tiene (MOM §17.9, «Comprobaciones»): avisa, no frena. */
  missingPagePermissions: string[];
}

const META_ID = /^\d{5,30}$/;

/** Sin `ads_management` Meta rechaza todo: se dice antes de leer nada más. */
export const NO_PUBLISH_PERMISSION = `El token de Meta guardado no tiene el permiso ${PUBLISH_PERMISSION}: con él Kapta solo puede leer. Cámbialo en Ajustes › Meta Ads por uno que lo tenga.`;

/** Los conjuntos con presupuesto propio se piden solo en monedas de dos decimales, como §42.16. */
const BUDGET_CURRENCIES = ["PEN", "USD"];

/** Los textos y el enlace pedidos, limpios; null si no se pidió ninguno. PURA. */
export function cleanCopy(copy: CopyOverrides | null | undefined): { copy: CopyOverrides | null } | { error: string } {
  const out: CopyOverrides = {};
  const label: Record<keyof CopyOverrides, string> = { primary_text: "El texto principal", headline: "El título", description: "La descripción", link_url: "El enlace" };
  for (const key of Object.keys(label) as (keyof CopyOverrides)[]) {
    const text = typeof copy?.[key] === "string" ? copy[key]!.trim() : "";
    if (!text) continue;
    if (text.length > COPY_LIMITS[key]) return { error: `${label[key]} no puede pasar de ${COPY_LIMITS[key]} caracteres.` };
    if (key === "link_url" && !linkDomain(text)) return { error: "El enlace tiene que ser una dirección completa que empiece con https://." };
    out[key] = text;
  }
  return { copy: Object.keys(out).length ? out : null };
}

/**
 * La campaña donde se crea. Con el modelo de otra campaña (una recién duplicada
 * todavía no tiene conjuntos), las dos tienen que ser de la misma cuenta, con el
 * mismo objetivo y el mismo tipo de presupuesto: un conjunto de ABO lleva su
 * presupuesto y Meta no lo admite en una CBO, ni al revés.
 */
async function destination(token: string, accountId: string, campaignId: string, adset: PublishAdSetDetail): Promise<{ campaign: PublishPlan["campaign"] } | { error: string }> {
  if (adset.campaignId === campaignId) return { campaign: { id: campaignId, name: adset.campaignName } };
  const read = await readPublishCampaign(token, campaignId);
  if (!read.ok) return { error: `Meta no devolvió la campaña de destino: ${read.error}` };
  const { campaign } = read;
  if (campaign.accountId !== accountId) return { error: "Esa campaña no es de esa cuenta publicitaria." };
  if (campaign.status === "DELETED" || campaign.status === "ARCHIVED") return { error: `La campaña «${campaign.name}» está archivada o eliminada.` };
  if (campaign.objective !== adset.campaignObjective) {
    return { error: `El modelo es de una campaña con otro objetivo (${adset.campaignObjective ?? "desconocido"}) que «${campaign.name}» (${campaign.objective ?? "desconocido"}). Elige un modelo de una campaña con el mismo objetivo.` };
  }
  if (campaign.campaignBudget !== adset.campaignBudget) {
    const kind = (cbo: boolean) => (cbo ? "CBO (presupuesto en la campaña)" : "ABO (presupuesto en cada conjunto)");
    return { error: `El modelo es de una campaña ${kind(adset.campaignBudget)} y «${campaign.name}» es ${kind(campaign.campaignBudget)}. Elige un modelo de una campaña del mismo tipo.` };
  }
  return { campaign: { id: campaign.id, name: campaign.name } };
}

/**
 * Valida lo que se pidió contra Meta y Drive, tal como están AHORA, y devuelve
 * lo que se crearía. No escribe nada. La usan «Revisar», «Crear en pausa» y el
 * agente: quien crea no confía en lo que mostró la revisión.
 */
export async function resolvePublishPlan(creds: PublishCreds, input: PublishInput): Promise<{ plan: PublishPlan } | { error: string }> {
  const accountId = bareAccount(input.accountId);
  if (!creds.accounts.some((a) => a.id === accountId)) return { error: "Esa cuenta publicitaria no está guardada en esta tienda." };
  for (const id of [input.campaignId, input.adsetId, input.adId]) {
    if (!META_ID.test(String(id ?? ""))) return { error: "Elige la campaña, el conjunto de modelo y el anuncio de modelo." };
  }
  const adsetName = String(input.adsetName ?? "").replace(/\s+/g, " ").trim();
  if (!adsetName) return { error: "Ponle nombre al conjunto nuevo." };
  if (adsetName.length > 250) return { error: "El nombre del conjunto no puede pasar de 250 caracteres." };
  const cap = input.dailySpendCap == null || input.dailySpendCap === 0 ? null : Number(input.dailySpendCap);
  if (cap != null && (!Number.isFinite(cap) || cap < 0)) return { error: "El tope de gasto diario tiene que ser un monto mayor que cero." };
  const budget = input.dailyBudget == null ? null : Number(input.dailyBudget);
  if (budget != null && (!Number.isFinite(budget) || budget <= 0)) return { error: "El presupuesto diario tiene que ser un monto mayor que cero." };
  const cleaned = cleanCopy(input.copy);
  if ("error" in cleaned) return cleaned;
  const fileIds = [...new Set(input.fileIds ?? [])];
  if (fileIds.length > PUBLISH_MAX_FILES) return { error: `Son ${fileIds.length} archivos: se publican hasta ${PUBLISH_MAX_FILES} de una vez. Sepáralos en dos pedidos.` };
  const folderId = parseDriveFolderId(input.folderLink);
  if (!folderId) return { error: "Pega el enlace de la carpeta de Drive que tiene los videos." };

  const permissions = await metaTokenPermissions(creds.token);
  if (!permissions.ok) return { error: `Meta rechazó el token: ${permissions.error}` };
  if (!permissions.canPublish) return { error: NO_PUBLISH_PERMISSION };

  const [adsetRes, adRes] = await Promise.all([readPublishAdSet(creds.token, input.adsetId), readPublishAd(creds.token, input.adId)]);
  if (!adsetRes.ok) return { error: `Meta no devolvió el conjunto de modelo: ${adsetRes.error}` };
  if (!adRes.ok) return { error: `Meta no devolvió el anuncio de modelo: ${adRes.error}` };
  const { adset } = adsetRes;
  const { ad } = adRes;
  if (adset.accountId !== accountId) return { error: "El conjunto de modelo no pertenece a esa campaña de esa cuenta." };
  if (adset.dynamicCreative) return { error: "El conjunto de modelo usa creatividad dinámica: Meta solo le admite un anuncio. Elige otro." };
  if (ad.accountId !== accountId || ad.adsetId !== adset.id) return { error: "El anuncio de modelo no pertenece a ese conjunto." };
  if (ad.blocked || !ad.creative) return { error: `El anuncio de modelo no sirve: ${ad.blocked ?? "Meta no devolvió su creativo."}` };

  const target = await destination(creds.token, accountId, input.campaignId, adset);
  if ("error" in target) return target;

  let currency: string | null = null;
  if (budget != null) {
    if (adset.campaignBudget) {
      return {
        error:
          "Esta campaña lleva el presupuesto ella misma (CBO): el conjunto nuevo no puede tener uno propio. Quita el presupuesto diario; si quieres limitar cuánto gasta el conjunto, usa el tope de gasto diario.",
      };
    }
    if (adset.lifetimeBudget) return { error: "El conjunto de modelo tiene un presupuesto total, no diario: el nuevo no puede llevar uno diario. Elige otro conjunto de modelo o quita el presupuesto." };
    const read = await readAccountCurrency(creds.token, accountId);
    if (!read.ok) return { error: `Meta no devolvió la moneda de la cuenta: ${read.error}` };
    currency = read.currency;
    if (!BUDGET_CURRENCIES.includes(currency ?? "")) {
      return { error: `La cuenta está en ${currency ?? "una moneda desconocida"}: el presupuesto diario solo se pone en ${BUDGET_CURRENCIES.join(" o ")}.` };
    }
  }

  const copied = applyCopyOverrides(ad.creative, cleaned.copy);
  if (!copied.ok) return { error: copied.error };

  let folder: DriveFolder;
  try {
    folder = await readDriveFolder(folderId, await driveAccessToken(), { fileIds });
  } catch (e) {
    return { error: e instanceof DriveError ? e.message : "No se pudo leer la carpeta de Drive." };
  }
  if (folder.missing.length) {
    const shown = folder.missing.slice(0, 5).join(", ");
    return {
      error: `${folder.missing.length === 1 ? "1 archivo pedido no está" : `${folder.missing.length} archivos pedidos no están`} en la carpeta «${folder.name}», o no es un video ni una imagen: ${shown}${folder.missing.length > 5 ? "…" : ""}.`,
    };
  }
  if (!folder.files.length) return { error: `La carpeta «${folder.name}» no tiene videos ni imágenes.` };
  if (folder.files.length > PUBLISH_MAX_FILES || folder.truncated) {
    return {
      error: `La carpeta «${folder.name}» tiene ${folder.truncated ? "demasiados" : folder.files.length} archivos y se publican hasta ${PUBLISH_MAX_FILES} de una vez. Sepáralos en dos carpetas.`,
    };
  }
  // El modelo tiene que servir para lo que trae la carpeta, con los textos pedidos.
  const probes = [
    folder.files.some((f) => f.mediaType === "video") ? buildVideoCreative(copied.template, { videoId: "1", thumbnailUrl: "https://example.invalid/t.jpg", name: "x" }) : null,
    folder.files.some((f) => f.mediaType === "image") ? buildImageCreative(copied.template, { imageHash: "00000000", name: "x" }) : null,
  ];
  for (const probe of probes) if (probe && !probe.ok) return { error: `El anuncio de modelo no sirve: ${probe.error}` };

  const parts = splitIntoParts(folder.files).length;
  const newDomain = linkDomain(cleaned.copy?.link_url);
  const keepsDomain = !newDomain || !ad.conversionDomain || newDomain === ad.conversionDomain || newDomain.endsWith(`.${ad.conversionDomain}`);
  return {
    plan: {
      accountId,
      campaign: target.campaign,
      adset,
      ad,
      folder,
      adNames: uniqueAdNames(folder.files.map((f) => adNameFromFile(f.name))),
      adsetName,
      partNames: Array.from({ length: parts }, (_, i) => partAdSetName(adsetName, i + 1, parts)),
      dailyBudget: budget,
      copy: cleaned.copy,
      conversionDomain: keepsDomain ? ad.conversionDomain : newDomain,
      currency,
      dailySpendCap: adset.campaignBudget ? cap : null,
      capIgnored: cap != null && !adset.campaignBudget,
      missingPagePermissions: permissions.missingPage,
    },
  };
}

export interface PreviewVideo {
  fileName: string;
  mediaType: DriveMedia["mediaType"];
  adName: string;
  size: number;
  /** Según Drive; null si no lo dio. */
  durationMs: number | null;
  width: number | null;
  height: number | null;
  /** Lo que no encaja con los límites de Meta, en frases. Vacío: nada que avisar. */
  warnings: string[];
}

/** Lo que «Revisar» le enseña a la persona antes de crear nada. */
export interface PublishPreview {
  campaignName: string | null;
  /** true: el presupuesto es de la campaña y Meta lo reparte entre conjuntos. */
  campaignBudget: boolean;
  modelAdsetName: string;
  modelAdName: string;
  summary: TemplateSummary | null;
  folderName: string;
  videos: PreviewVideo[];
  /** Videos con algún aviso de requisitos de Meta (MOM §17.9, «Comprobaciones»): avisa, no frena. */
  warnedVideos: number;
  /** Videos de los que Drive no dio medidas o duración: no se pudieron comparar. */
  uncheckedVideos: number;
  totalBytes: number;
  /** Archivos de la carpeta que no son videos ni imágenes y no se publican. */
  skipped: number;
  adsetName: string;
  /** Los conjuntos que se van a crear: uno por cada 50 archivos. */
  partNames: string[];
  dailySpendCap: number | null;
  capIgnored: boolean;
  /** Permisos de página que le faltan al token: los anuncios pueden salir rechazados. */
  missingPagePermissions: string[];
}

/** Lo que no encaja de un archivo con los límites de Meta. PURA. */
export function fileWarnings(file: DriveMedia): string[] {
  return file.mediaType === "image" ? imageSpecWarnings(file) : videoSpecWarnings(file);
}

export function publishPreview(plan: PublishPlan): PublishPreview {
  const videos = plan.folder.files.map(
    (v, i): PreviewVideo => ({
      fileName: v.name,
      mediaType: v.mediaType,
      adName: plan.adNames[i]!,
      size: v.size,
      durationMs: v.durationMs,
      width: v.width,
      height: v.height,
      warnings: fileWarnings(v),
    }),
  );
  return {
    campaignName: plan.campaign.name,
    campaignBudget: plan.adset.campaignBudget,
    modelAdsetName: plan.adset.name,
    modelAdName: plan.ad.name,
    summary: plan.ad.summary,
    folderName: plan.folder.name,
    videos,
    warnedVideos: videos.filter((v) => v.warnings.length > 0).length,
    uncheckedVideos: plan.folder.videos.filter(videoSpecUnknown).length,
    totalBytes: videos.reduce((sum, v) => sum + v.size, 0),
    skipped: plan.folder.skipped,
    adsetName: plan.adsetName,
    partNames: plan.partNames,
    dailySpendCap: plan.dailySpendCap,
    capIgnored: plan.capIgnored,
    missingPagePermissions: plan.missingPagePermissions,
  };
}

// ── Abrir el lote ──────────────────────────────────────────────────────────

/** Quién lo pide: una persona en la pantalla, o un agente con su token. */
export interface PublishRequester {
  storeId: string;
  userId: string;
  agentTokenId?: string | null;
}

export interface PublishBatch {
  groupId: string;
  jobIds: string[];
  /** Archivos en cola. */
  queued: number;
  /** true: ya había un lote abierto con lo mismo; no se creó otro. */
  existing: boolean;
}

export const NO_PUBLISH_TABLES = "Faltan aplicar las migraciones 0382 y 0394 en la base de datos.";

/** La huella de lo pedido: misma campaña, modelo, carpeta y archivos. PURA. */
export function publishRequestKey(plan: Pick<PublishPlan, "accountId" | "campaign" | "ad" | "folder">): string {
  const files = plan.folder.files.map((f) => f.id).sort();
  return createHash("sha256")
    .update(JSON.stringify([plan.accountId, plan.campaign.id, plan.ad.id, plan.folder.id, files]))
    .digest("hex");
}

/** Lo que devuelve la base por cada parte de un lote ya creado. */
interface BatchRow {
  id: string;
  batch_group_id: string;
  part: number;
  created_at: string;
  status: string;
}

/**
 * El lote más reciente con la misma huella: el que sigue abierto o, con
 * `finishedSince`, también uno que terminó desde entonces.
 */
export async function findPublishBatch(
  admin: SupabaseClient,
  storeId: string,
  requestKey: string,
  finishedSince?: string,
): Promise<{ batch: { groupId: string; jobIds: string[]; open: boolean } | null } | { error: string }> {
  const { data, error } = await admin
    .from("meta_publish_jobs")
    .select("id, batch_group_id, part, created_at, status")
    .eq("store_id", storeId)
    .eq("request_key", requestKey)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return { error: isPublishMigrationMissing(error) ? NO_PUBLISH_TABLES : "No se pudo leer la base de datos. Vuelve a intentar." };
  const rows = (data ?? []) as BatchRow[];
  const isOpen = (r: BatchRow) => r.status === "pending" || r.status === "running";
  const hit = rows.find(isOpen) ?? (finishedSince ? rows.find((r) => r.status === "done" && r.created_at >= finishedSince) : undefined);
  if (!hit) return { batch: null };
  const group = rows.filter((r) => r.batch_group_id === hit.batch_group_id).sort((a, b) => a.part - b.part);
  return { batch: { groupId: hit.batch_group_id, jobIds: group.map((r) => r.id), open: group.some(isOpen) } };
}

/**
 * Abre el lote: una tanda por cada 50 archivos, unidas por `batch_group_id`.
 * Aquí todavía no se escribe nada en Meta: los conjuntos y los anuncios los
 * crean, EN PAUSA, los pasos. El mismo pedido dos veces devuelve el lote abierto.
 */
export async function createPublishBatch(
  admin: SupabaseClient,
  who: PublishRequester,
  plan: PublishPlan,
): Promise<{ batch: PublishBatch } | { error: string }> {
  const requestKey = publishRequestKey(plan);
  const already = async (): Promise<{ batch: PublishBatch } | { error: string } | null> => {
    const found = await findPublishBatch(admin, who.storeId, requestKey);
    if ("error" in found) return found;
    return found.batch ? { batch: { groupId: found.batch.groupId, jobIds: found.batch.jobIds, queued: plan.folder.files.length, existing: true } } : null;
  };
  const before = await already();
  if (before) return before;

  const groupId = randomUUID();
  const parts = splitIntoParts(plan.folder.files.map((file, i) => ({ file, adName: plan.adNames[i]! })));
  const jobIds = parts.map(() => randomUUID());
  const undo = () => admin.from("meta_publish_jobs").delete().eq("batch_group_id", groupId);

  const jobs = await admin.from("meta_publish_jobs").insert(
    parts.map((_, i) => ({
      id: jobIds[i],
      batch_group_id: groupId,
      part: i + 1,
      parts: parts.length,
      request_key: requestKey,
      store_id: who.storeId,
      created_by: who.userId,
      agent_token_id: who.agentTokenId ?? null,
      account_id: plan.accountId,
      campaign_id: plan.campaign.id,
      campaign_name: plan.campaign.name,
      model_adset_id: plan.adset.id,
      model_adset_name: plan.adset.name,
      model_ad_id: plan.ad.id,
      model_ad_name: plan.ad.name,
      template: plan.ad.creative,
      conversion_domain: plan.conversionDomain,
      drive_folder_id: plan.folder.id,
      drive_folder_name: plan.folder.name,
      adset_name: plan.partNames[i]!,
      daily_spend_cap: plan.dailySpendCap,
      daily_budget: plan.dailyBudget,
      copy_overrides: plan.copy,
      // Hasta que sus archivos estén guardados, el cron no la toma: vacía, la daría por terminada.
      locked_until: new Date(Date.now() + 60_000).toISOString(),
      next_retry_at: new Date(Date.now() + 60_000).toISOString(),
    })),
  );
  if (jobs.error) {
    // Otro pedido igual entró a la vez: el suyo es el bueno.
    if (jobs.error.code === "23505") {
      const winner = await already();
      if (winner) return winner;
    }
    return { error: isPublishMigrationMissing(jobs.error) ? NO_PUBLISH_TABLES : `No se pudo abrir la tanda: ${jobs.error.message}` };
  }
  const items = await admin.from("meta_publish_items").insert(
    parts.flatMap((rows, i) =>
      rows.map(({ file, adName }, index) => ({
        job_id: jobIds[i],
        store_id: who.storeId,
        position: index + 1,
        drive_file_id: file.id,
        file_name: file.name,
        file_size: file.size,
        media_type: file.mediaType,
        mime_type: file.mimeType,
        ad_name: adName,
      })),
    ),
  );
  if (items.error) {
    await undo();
    return { error: `No se pudo abrir la tanda: ${items.error.message}` };
  }
  const ready = await admin.from("meta_publish_jobs").update({ locked_until: null, next_retry_at: null }).eq("batch_group_id", groupId);
  // Si no se pudo soltar, se suelta sola en un minuto: el lote ya está completo.
  if (ready.error) console.warn("[meta-publish] el lote nuevo espera un minuto:", ready.error.message);
  return { batch: { groupId, jobIds, queued: plan.folder.files.length, existing: false } };
}

// ── Avanzar ────────────────────────────────────────────────────────────────

/** Meta recomienda JPG o PNG: un .webp se convierte antes de subirlo. */
async function prepareImage(bytes: Uint8Array, mimeType: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (mimeType !== "image/webp") return { bytes, mimeType };
  const { default: sharp } = await import("sharp");
  const out = await sharp(bytes).flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
  return { bytes: new Uint8Array(out), mimeType: "image/jpeg" };
}

/** Las llamadas a Meta con el uso de la cuenta anotado en cada respuesta. */
function boundMetaApi(opts: MetaWriteOpts): PublishMetaApi {
  return {
    copyAdSetPaused: (t, a, c) => metaApi.copyAdSetPaused(t, a, c, opts),
    nameAdSet: (t, a, i) => metaApi.nameAdSet(t, a, i, opts),
    uploadImageToMeta: (t, a, i) => metaApi.uploadImageToMeta(t, a, i, opts),
    startVideoUpload: (t, a, size) => metaApi.startVideoUpload(t, a, size, opts),
    transferVideoChunk: (t, a, session, start, bytes) => metaApi.transferVideoChunk(t, a, session, start, bytes, opts),
    finishVideoUpload: (t, a, session, title) => metaApi.finishVideoUpload(t, a, session, title, opts),
    videoStatus: (t, id) => metaApi.videoStatus(t, id, opts),
    videoThumbnail: (t, id) => metaApi.videoThumbnail(t, id, opts),
    buildVideoCreative: metaApi.buildVideoCreative,
    buildImageCreative: metaApi.buildImageCreative,
    createAdCreative: (t, a, params) => metaApi.createAdCreative(t, a, params, opts),
    createPausedAd: (t, a, input) => metaApi.createPausedAd(t, a, input, opts),
    findAdByName: (t, a, name) => metaApi.findAdByName(t, a, name, opts),
  };
}

/** Lo que necesita un paso de la tanda en una cuenta. Lo usan la pantalla y el cron. */
export function publishDeps(admin: SupabaseClient, creds: PublishCreds, accountId: string): PublishDeps {
  const pacer = createAccountPacer(supabasePacingStore(admin));
  return {
    store: supabasePublishStore(admin),
    token: creds.token,
    pacer,
    meta: boundMetaApi({ onUsage: (usage) => pacer.observe(accountId, usage) }),
    prepareImage,
    driveRange: async (fileId, start, end) => downloadDriveRange(fileId, start, end, await driveAccessToken()),
  };
}

/** Una persona dice que ya resolvió la retención o el token: la cuenta vuelve a probar. */
export async function resumePublishAccount(admin: SupabaseClient, accountId: string): Promise<void> {
  await createAccountPacer(supabasePacingStore(admin)).resume(accountId);
}
