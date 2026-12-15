import "server-only";

// Lo que comparten las acciones de «Publicar videos» y su ruta de pasos
// (MOM §17.9): quién puede, con qué token, y la validación de lo que se va a
// crear. Nada de aquí llega al navegador: el token de Meta se descifra, se usa
// y se suelta.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getStoreCreds } from "@/lib/ingest";
import { hasOrgPermission } from "@/lib/permissions-access";
import { DriveError, driveAccessToken, parseDriveFolderId, readDriveFolder, type DriveFolder } from "@/lib/google-drive";
import {
  adNameFromFile,
  metaTokenPermissions,
  readPublishAd,
  readPublishAdSet,
  videoSpecUnknown,
  videoSpecWarnings,
  PUBLISH_PERMISSION,
  type PublishAd,
  type PublishAdSetDetail,
  type TemplateSummary,
} from "@/lib/meta-ads-publish";
import { PUBLISH_MAX_VIDEOS, uniqueAdNames } from "@/lib/meta-publish-job";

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
}

export interface PublishPlan {
  accountId: string;
  adset: PublishAdSetDetail;
  ad: PublishAd;
  folder: DriveFolder;
  /** Un nombre de anuncio por video, en el orden de `folder.videos`, sin repetidos. */
  adNames: string[];
  adsetName: string;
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

/**
 * Valida lo que la persona eligió contra Meta y Drive, tal como están AHORA, y
 * devuelve lo que se crearía. No escribe nada. La usan «Revisar» y «Crear en
 * pausa»: lo segundo no confía en lo que mostró lo primero.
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
  if (adset.accountId !== accountId || adset.campaignId !== input.campaignId) {
    return { error: "El conjunto de modelo no pertenece a esa campaña de esa cuenta." };
  }
  if (adset.dynamicCreative) return { error: "El conjunto de modelo usa creatividad dinámica: Meta solo le admite un anuncio. Elige otro." };
  if (ad.accountId !== accountId || ad.adsetId !== adset.id) return { error: "El anuncio de modelo no pertenece a ese conjunto." };
  if (ad.blocked || !ad.creative) return { error: `El anuncio de modelo no sirve: ${ad.blocked ?? "Meta no devolvió su creativo."}` };

  let folder: DriveFolder;
  try {
    folder = await readDriveFolder(folderId, await driveAccessToken());
  } catch (e) {
    return { error: e instanceof DriveError ? e.message : "No se pudo leer la carpeta de Drive." };
  }
  if (!folder.videos.length) return { error: `La carpeta «${folder.name}» no tiene videos.` };
  if (folder.videos.length > PUBLISH_MAX_VIDEOS) {
    return {
      error: `La carpeta «${folder.name}» tiene ${folder.videos.length} videos y Meta admite ${PUBLISH_MAX_VIDEOS} anuncios por conjunto. Sepáralos en dos carpetas.`,
    };
  }

  return {
    plan: {
      accountId,
      adset,
      ad,
      folder,
      adNames: uniqueAdNames(folder.videos.map((v) => adNameFromFile(v.name))),
      adsetName,
      dailySpendCap: adset.campaignBudget ? cap : null,
      capIgnored: cap != null && !adset.campaignBudget,
      missingPagePermissions: permissions.missingPage,
    },
  };
}

export interface PreviewVideo {
  fileName: string;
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
  /** Archivos de la carpeta que no son videos y no se publican. */
  skipped: number;
  adsetName: string;
  dailySpendCap: number | null;
  capIgnored: boolean;
  /** Permisos de página que le faltan al token: los anuncios pueden salir rechazados. */
  missingPagePermissions: string[];
}

export function publishPreview(plan: PublishPlan): PublishPreview {
  const videos = plan.folder.videos.map(
    (v, i): PreviewVideo => ({
      fileName: v.name,
      adName: plan.adNames[i]!,
      size: v.size,
      durationMs: v.durationMs,
      width: v.width,
      height: v.height,
      warnings: videoSpecWarnings(v),
    }),
  );
  return {
    campaignName: plan.adset.campaignName,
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
    dailySpendCap: plan.dailySpendCap,
    capIgnored: plan.capIgnored,
    missingPagePermissions: plan.missingPagePermissions,
  };
}
