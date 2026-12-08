import "server-only";

// Ocultar y mostrar comentarios en Leads → Redes (owner, 28-11-2026, opción B:
// automático; MOM §25.4 fase 5). Un comentario oculto solo lo ven quien lo
// escribió y los administradores de la página. Lo oculta la IA (insultos, spam
// y, desde el 07-12-2026, quejas), las copias de una misma persona
// («repetido») o una asesora a mano. Desde el 07-12-2026 también las
// respuestas dentro de un hilo, no solo el comentario principal. Nunca lanza.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SocialHiddenReason } from "@/lib/social-ai";
import { isMetaSystemNotice } from "@/lib/social-ai";
import { zernio, zernioConfigured, ZernioError } from "@/lib/zernio";

export interface HideableThread {
  id: string;
  kind: "dm" | "comment";
  account_id: string;
  external_id: string;
  post_id: string | null;
}

function errorText(e: unknown): string {
  return e instanceof ZernioError ? `Zernio: ${e.message}${e.code ? ` (${e.code})` : ""}` : e instanceof Error ? e.message : String(e);
}

/**
 * Oculta el comentario principal del hilo. Si la red lo acepta, el hilo pasa a
 * «Resueltas» con su motivo; si no, queda abierto con el error para una asesora
 * (p. ej. una publicación oscura de anuncio que la red no deje ocultar).
 */
export async function hideThreadComment(admin: SupabaseClient, thread: HideableThread, reason: SocialHiddenReason, userId: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (thread.kind !== "comment" || !thread.post_id) return { ok: false, error: "Solo se ocultan comentarios." };
  if (!zernioConfigured()) return { ok: false, error: "Falta conectar Zernio." };
  try {
    await zernio.hideComment(thread.post_id, thread.external_id, thread.account_id);
  } catch (e) {
    const error = errorText(e);
    console.warn(`[social-hide] no se pudo ocultar (hilo ${thread.id}): ${error}`);
    await admin.from("social_threads").update({ hide_error: error.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", thread.id);
    return { ok: false, error };
  }
  const at = new Date().toISOString();
  await admin.from("social_threads").update({
    hidden_at: at, hidden_reason: reason, hidden_by: userId, hide_error: null,
    status: "cerrado", updated_at: at,
  }).eq("id", thread.id);
  // El comentario principal es también un mensaje del hilo: queda marcado igual (las copias se cuentan por mensaje).
  await admin.from("social_messages").update({ hidden_at: at, hidden_reason: reason, hidden_by: userId, hide_error: null })
    .eq("thread_id", thread.id).eq("external_id", thread.external_id);
  return { ok: true };
}

/** Vuelve a mostrar el comentario. El hilo queda como estaba (resuelto); la asesora decide si lo reabre. */
export async function unhideThreadComment(admin: SupabaseClient, thread: HideableThread): Promise<{ ok: true } | { ok: false; error: string }> {
  if (thread.kind !== "comment" || !thread.post_id) return { ok: false, error: "Solo se ocultan comentarios." };
  if (!zernioConfigured()) return { ok: false, error: "Falta conectar Zernio." };
  try {
    await zernio.unhideComment(thread.post_id, thread.external_id, thread.account_id);
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
  await admin.from("social_threads").update({ hidden_at: null, hidden_reason: null, hidden_by: null, hide_error: null, updated_at: new Date().toISOString() }).eq("id", thread.id);
  await admin.from("social_messages").update({ hidden_at: null, hidden_reason: null, hidden_by: null, hide_error: null })
    .eq("thread_id", thread.id).eq("external_id", thread.external_id);
  return { ok: true };
}

export interface HideableMessage {
  id: string;
  external_id: string | null;
}

/**
 * Oculta una respuesta dentro del hilo (no el comentario principal). Si es el
 * principal, oculta el hilo entero. El hilo deja «Por responder» si lo que
 * queda visible lo dijo la tienda.
 */
export async function hideReplyComment(admin: SupabaseClient, thread: HideableThread, msg: HideableMessage, reason: SocialHiddenReason, userId: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (msg.external_id && msg.external_id === thread.external_id) return hideThreadComment(admin, thread, reason, userId);
  if (thread.kind !== "comment" || !thread.post_id || !msg.external_id) return { ok: false, error: "Solo se ocultan comentarios." };
  if (!zernioConfigured()) return { ok: false, error: "Falta conectar Zernio." };
  try {
    await zernio.hideComment(thread.post_id, msg.external_id, thread.account_id);
  } catch (e) {
    const error = errorText(e);
    console.warn(`[social-hide] no se pudo ocultar la respuesta ${msg.id}: ${error}`);
    await admin.from("social_messages").update({ hide_error: error.slice(0, 500) }).eq("id", msg.id);
    return { ok: false, error };
  }
  const at = new Date().toISOString();
  await admin.from("social_messages").update({ hidden_at: at, hidden_reason: reason, hidden_by: userId, hide_error: null }).eq("id", msg.id);
  await admin.from("social_threads").update({ replies_hidden_at: at, updated_at: at }).eq("id", thread.id);
  await settleAfterHide(admin, thread.id);
  return { ok: true };
}

/** Vuelve a mostrar una respuesta. */
export async function unhideReplyComment(admin: SupabaseClient, thread: HideableThread, msg: HideableMessage): Promise<{ ok: true } | { ok: false; error: string }> {
  if (msg.external_id && msg.external_id === thread.external_id) return unhideThreadComment(admin, thread);
  if (thread.kind !== "comment" || !thread.post_id || !msg.external_id) return { ok: false, error: "Solo se ocultan comentarios." };
  if (!zernioConfigured()) return { ok: false, error: "Falta conectar Zernio." };
  try {
    await zernio.unhideComment(thread.post_id, msg.external_id, thread.account_id);
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
  await admin.from("social_messages").update({ hidden_at: null, hidden_reason: null, hidden_by: null, hide_error: null }).eq("id", msg.id);
  return { ok: true };
}

/**
 * Después de ocultar respuestas: si lo último visible del hilo lo dijo la
 * tienda, el hilo sale de «Por responder» (quedaba ahí por la copia oculta).
 */
export async function settleAfterHide(admin: SupabaseClient, threadId: string): Promise<void> {
  const [{ data: th }, { data: rows }] = await Promise.all([
    admin.from("social_threads").select("status,hidden_at").eq("id", threadId).maybeSingle(),
    admin.from("social_messages").select("direction,text,hidden_at,status").eq("thread_id", threadId).neq("status", "fallo")
      .order("occurred_at", { ascending: false }).limit(30),
  ]);
  const thread = th as { status: string; hidden_at: string | null } | null;
  if (!thread || thread.hidden_at || thread.status === "cerrado") return;
  const visible = ((rows as Array<{ direction: "in" | "out"; text: string | null; hidden_at: string | null }> | null) ?? [])
    .filter((m) => !m.hidden_at && !(m.direction === "in" && isMetaSystemNotice(m.text)));
  const last = visible[0];
  if (!last) {
    await admin.from("social_threads").update({ status: "cerrado", unread: 0, updated_at: new Date().toISOString() }).eq("id", threadId);
  } else if (last.direction === "out") {
    await admin.from("social_threads").update({ status: "respondido", last_direction: "out", last_message_text: last.text, unread: 0, updated_at: new Date().toISOString() }).eq("id", threadId);
  }
}
