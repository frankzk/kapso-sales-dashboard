import "server-only";

// El anuncio de un comentario hecho en una publicación oscura (MOM §25.4,
// revisión del 28-11-2026). Zernio marca el comentario como de anuncio
// (`comment.ad.isDarkPost`) pero en Facebook no trae el id del anuncio: Meta no
// enlaza la publicación oscura con su anuncio. Se busca el anuncio por su
// publicación (`GET /v1/ads?effectiveObjectStoryId={pageId}_{postId}`) y se guarda
// su id de Meta en `social_threads.ad_id`, que es el que usa «Producto por
// anuncio». Nunca lanza: sin la cuenta de anuncios conectada en Zernio el hilo
// queda sin anuncio y la IA se guía por el texto de la publicación.

import type { SupabaseClient } from "@supabase/supabase-js";
import { zernio, zernioConfigured, ZernioError } from "@/lib/zernio";

/** Publicaciones sin anuncio encontrado: no se vuelven a preguntar por una hora. */
const misses = new Map<string, number>();
const MISS_TTL_MS = 60 * 60_000;

/** El id de Meta del anuncio de esta publicación, o null. */
export async function adIdForPost(admin: SupabaseClient, platform: string, postId: string): Promise<string | null> {
  if (!postId || !zernioConfigured()) return null;
  // Otro comentario de la misma publicación ya lo encontró.
  const { data: known } = await admin.from("social_threads").select("ad_id").eq("post_id", postId).not("ad_id", "is", null).limit(1).maybeSingle();
  const knownId = (known as { ad_id: string | null } | null)?.ad_id;
  if (knownId) return knownId;
  const missAt = misses.get(postId);
  if (missAt && Date.now() - missAt < MISS_TTL_MS) return null;
  try {
    const res = await zernio.listAdsByPost(platform === "instagram" ? { effectiveInstagramMediaId: postId } : { effectiveObjectStoryId: postId });
    const ad = (res.ads ?? []).find((a) => a.platformAdId) ?? null;
    if (ad?.platformAdId) return ad.platformAdId;
  } catch (e) {
    console.warn(`[social-ads] no se pudo buscar el anuncio de la publicación: ${e instanceof ZernioError ? `${e.status} ${e.code ?? ""} ${e.message}` : String(e)}`);
  }
  misses.set(postId, Date.now());
  return null;
}

/** Si el hilo es de una publicación de anuncio sin id, busca el anuncio y lo guarda. Devuelve el id o null. */
export async function enrichThreadAd(admin: SupabaseClient, threadId: string): Promise<string | null> {
  const { data } = await admin.from("social_threads").select("id,kind,platform,post_id,ad_id").eq("id", threadId).maybeSingle();
  const t = data as { id: string; kind: string; platform: string; post_id: string | null; ad_id: string | null } | null;
  if (!t || t.kind !== "comment" || t.ad_id || !t.post_id) return t?.ad_id ?? null;
  const adId = await adIdForPost(admin, t.platform, t.post_id);
  if (adId) await admin.from("social_threads").update({ ad_id: adId, updated_at: new Date().toISOString() }).eq("id", t.id);
  return adId;
}

/**
 * Para «Sincronizar redes»: completa el anuncio de los comentarios de publicaciones
 * oscuras que ya están en Kapta (los marcados así por Zernio en sus avisos).
 * Una consulta por publicación, hasta `max`.
 */
export async function backfillDarkPostAds(admin: SupabaseClient, max = 60): Promise<{ publicaciones: number; encontrados: number }> {
  const { data } = await admin.from("social_webhook_events").select("payload")
    .eq("event", "comment.received").order("received_at", { ascending: false }).limit(1000);
  const posts = new Map<string, string>();
  for (const row of (data as Array<{ payload: Record<string, unknown> }> | null) ?? []) {
    const cm = (row.payload.comment ?? {}) as { ad?: { isDarkPost?: boolean; id?: string } | null; platformPostId?: string; platform?: string };
    if (cm.ad && !cm.ad.id && cm.platformPostId && !posts.has(cm.platformPostId)) posts.set(cm.platformPostId, (cm.platform ?? "facebook").toLowerCase());
    if (posts.size >= max) break;
  }
  let encontrados = 0;
  for (const [postId, platform] of posts) {
    const { count } = await admin.from("social_threads").select("id", { count: "exact", head: true }).eq("post_id", postId).is("ad_id", null);
    if (!count) continue;
    const adId = await adIdForPost(admin, platform, postId);
    if (!adId) continue;
    await admin.from("social_threads").update({ ad_id: adId, updated_at: new Date().toISOString() }).eq("post_id", postId).is("ad_id", null);
    encontrados++;
  }
  return { publicaciones: posts.size, encontrados };
}
