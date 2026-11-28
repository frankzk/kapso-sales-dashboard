import "server-only";

// Ocultar y mostrar comentarios en Leads → Redes (owner, 28-11-2026, opción B:
// automático; MOM §25.4 fase 5). Un comentario oculto solo lo ven quien lo
// escribió y los administradores de la página. Lo oculta la IA (insultos y spam,
// nunca quejas) o una asesora a mano. Nunca lanza.

import type { SupabaseClient } from "@supabase/supabase-js";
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
export async function hideThreadComment(admin: SupabaseClient, thread: HideableThread, reason: "insulto" | "spam" | "a_mano", userId: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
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
  await admin.from("social_threads").update({
    hidden_at: new Date().toISOString(), hidden_reason: reason, hidden_by: userId, hide_error: null,
    status: "cerrado", updated_at: new Date().toISOString(),
  }).eq("id", thread.id);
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
  return { ok: true };
}
