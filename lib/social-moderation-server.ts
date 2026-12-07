import "server-only";

// Ocultar quejas, copias y respuestas en Leads → Redes (owner, 07-12-2026; MOM
// §25.4 fase 5). Lo puro (copias, clasificación) vive en lib/social-moderation.ts;
// ocultar en la red, en lib/social-hide.ts. Nunca lanza.
//
// - Las copias: casi el mismo texto COPY_MIN veces o más de la misma persona en
//   su tienda se ocultan todas («repetido»), sea comentario principal o respuesta.
// - Las respuestas dentro de un hilo: la IA las clasifica; insulto, spam o queja
//   se ocultan (sin responder: el privado es del comentario principal).
// - «Revisar comentarios anteriores»: lo mismo para lo que llegó antes.

import type { SupabaseClient } from "@supabase/supabase-js";
import { shouldHide, type SocialHiddenReason, type SocialModeration } from "@/lib/social-ai";
import { classifySocialComments, MODERATION_BATCH, socialAiConfigured } from "@/lib/social-ai-server";
import { hideReplyComment, hideThreadComment, settleAfterHide, type HideableThread } from "@/lib/social-hide";
import { COPY_MIN, COPY_WINDOW_DAYS, copyGroups, nearCopiesOf } from "@/lib/social-moderation";

const DAY = 86_400_000;

interface CommentMsg {
  id: string;
  thread_id: string;
  store_id: string | null;
  external_id: string | null;
  author_id: string | null;
  text: string | null;
  hidden_at: string | null;
}

export interface ModThread extends HideableThread {
  store_id: string | null;
  hidden_at?: string | null;
  post_text?: string | null;
}

const MSG_FIELDS = "id,thread_id,store_id,external_id,author_id,text,hidden_at";
const THREAD_FIELDS = "id,store_id,account_id,kind,external_id,post_id,hidden_at,post_text";

async function loadThreads(admin: SupabaseClient, ids: string[]): Promise<Map<string, ModThread>> {
  const out = new Map<string, ModThread>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const { data } = await admin.from("social_threads").select(THREAD_FIELDS).in("id", unique.slice(i, i + 200));
    for (const t of (data as ModThread[] | null) ?? []) out.set(t.id, t);
  }
  return out;
}

const isRoot = (m: { external_id: string | null }, t: ModThread) => Boolean(m.external_id) && m.external_id === t.external_id;

/** Oculta un comentario (principal o respuesta) con su motivo. */
async function hideOne(admin: SupabaseClient, msg: CommentMsg, thread: ModThread, reason: SocialHiddenReason): Promise<boolean> {
  if (msg.hidden_at) return false;
  if (isRoot(msg, thread)) {
    if (thread.hidden_at) return false;
    const h = await hideThreadComment(admin, thread, reason, null);
    if (h.ok) thread.hidden_at = new Date().toISOString();
    return h.ok;
  }
  return (await hideReplyComment(admin, thread, { id: msg.id, external_id: msg.external_id }, reason, null)).ok;
}

/**
 * Las copias de esta persona en su tienda: si con este comentario ya hay
 * COPY_MIN o más casi iguales en COPY_WINDOW_DAYS, se ocultan todas las que
 * sigan visibles («repetido»). Las ya ocultas cuentan para llegar a COPY_MIN.
 */
export async function hideCopiesFor(admin: SupabaseClient, storeId: string | null, authorId: string | null, text: string | null): Promise<{ copies: number; hidden: number }> {
  if (!storeId || !authorId || !text?.trim()) return { copies: 0, hidden: 0 };
  const { data } = await admin.from("social_messages").select(MSG_FIELDS)
    .eq("store_id", storeId).eq("author_id", authorId).eq("direction", "in").eq("channel", "comment_public")
    .gte("occurred_at", new Date(Date.now() - COPY_WINDOW_DAYS * DAY).toISOString())
    .order("occurred_at", { ascending: false }).limit(200);
  const near = nearCopiesOf(text, (data as CommentMsg[] | null) ?? []);
  if (near.length < COPY_MIN) return { copies: near.length, hidden: 0 };
  const visible = near.filter((m) => !m.hidden_at);
  const threads = await loadThreads(admin, visible.map((m) => m.thread_id));
  let hidden = 0;
  for (const m of visible) {
    const t = threads.get(m.thread_id);
    if (t?.kind === "comment" && await hideOne(admin, m, t, "repetido")) hidden++;
  }
  return { copies: near.length, hidden };
}

async function storeNames(admin: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const { data } = await admin.from("stores").select("id,name").in("id", [...new Set(ids)]);
  return new Map(((data as Array<{ id: string; name: string }> | null) ?? []).map((s) => [s.id, s.name]));
}

/**
 * Una respuesta de una clienta dentro de un hilo (no la de la tienda): primero
 * las copias; si no, la IA la clasifica y se oculta si es insulto, spam o queja.
 * No se responde. Devuelve qué hizo.
 */
export async function moderateIncomingReply(admin: SupabaseClient, thread: ModThread, comment: { id: string; authorId: string | null; text: string | null }): Promise<string[]> {
  const { data } = await admin.from("social_messages").select(MSG_FIELDS).eq("thread_id", thread.id).eq("external_id", comment.id).maybeSingle();
  const msg = data as CommentMsg | null;
  if (!msg || msg.hidden_at) return [];
  const copies = await hideCopiesFor(admin, thread.store_id, comment.authorId, comment.text);
  if (copies.hidden > 0) return ["oculto:repetido"];
  if (!socialAiConfigured() || !thread.store_id || !comment.text?.trim()) return [];
  const names = await storeNames(admin, [thread.store_id]);
  const m = (await classifySocialComments(names.get(thread.store_id) ?? "la tienda", [{ id: "c1", text: comment.text }], thread.post_text ?? null)).get("c1");
  if (!m) return [];
  await admin.from("social_messages").update({ moderation: m }).eq("id", msg.id);
  if (!shouldHide(m)) return [];
  return (await hideOne(admin, msg, thread, m)) ? [`oculto:${m}`] : [];
}

/** Guarda cómo clasificó la IA el comentario principal (en el hilo y en su mensaje). */
export async function saveRootModeration(admin: SupabaseClient, thread: { id: string; external_id: string }, m: SocialModeration): Promise<void> {
  await admin.from("social_threads").update({ moderation: m }).eq("id", thread.id);
  await admin.from("social_messages").update({ moderation: m }).eq("thread_id", thread.id).eq("external_id", thread.external_id);
}

export interface ModerateRecentResult {
  revisados: number;
  ocultos: Record<"queja" | "insulto" | "spam" | "repetido", number>;
  /** Lo que la red no dejó ocultar (queda con el error en el hilo o en el mensaje). */
  fallidos: number;
  /** Lo que no alcanzó el tiempo: se sigue apretando otra vez. */
  quedan: number;
}

/**
 * «Revisar comentarios anteriores» (owner, 07-12-2026): pasa la regla nueva por
 * lo que llegó en los últimos `days` días de las tiendas dadas. 1) Las copias de
 * cada persona. 2) Los comentarios principales sin clasificar. 3) Las respuestas
 * sin clasificar. Solo oculta: no responde ni manda privados. Para cuando se
 * acaba el tiempo y dice cuánto quedó.
 */
export async function moderateRecentComments(admin: SupabaseClient, storeIds: string[], opts: { deadline: number; days?: number }): Promise<ModerateRecentResult> {
  const out: ModerateRecentResult = { revisados: 0, ocultos: { queja: 0, insulto: 0, spam: 0, repetido: 0 }, fallidos: 0, quedan: 0 };
  if (!storeIds.length) return out;
  const since = new Date(Date.now() - (opts.days ?? 30) * DAY).toISOString();
  const timeLeft = () => Date.now() < opts.deadline;

  // 1) Copias: todo lo de cada persona en el periodo, ocultas incluidas (cuentan para llegar a COPY_MIN).
  const { data: all } = await admin.from("social_messages").select(MSG_FIELDS)
    .in("store_id", storeIds).eq("direction", "in").eq("channel", "comment_public").not("author_id", "is", null)
    .gte("occurred_at", since).order("occurred_at", { ascending: false }).limit(5000);
  const byAuthor = new Map<string, CommentMsg[]>();
  for (const m of (all as CommentMsg[] | null) ?? []) {
    const key = `${m.store_id}:${m.author_id}`;
    byAuthor.set(key, [...(byAuthor.get(key) ?? []), m]);
  }
  const copies = [...byAuthor.values()].filter((rows) => rows.length >= COPY_MIN).flatMap((rows) => copyGroups(rows).flat()).filter((m) => !m.hidden_at);
  const copyThreads = await loadThreads(admin, copies.map((m) => m.thread_id));
  for (const m of copies) {
    if (!timeLeft()) { out.quedan++; continue; }
    const t = copyThreads.get(m.thread_id);
    if (!t || t.kind !== "comment") continue;
    if (await hideOne(admin, m, t, "repetido")) { out.ocultos.repetido++; m.hidden_at = "now"; } else out.fallidos++;
  }

  if (!socialAiConfigured()) return out;
  const names = await storeNames(admin, storeIds);

  // 2) Comentarios principales sin clasificar.
  const { data: roots } = await admin.from("social_threads").select(THREAD_FIELDS)
    .in("store_id", storeIds).eq("kind", "comment").is("hidden_at", null).is("moderation", null)
    .gte("created_at", since).order("last_message_at", { ascending: false }).limit(1000);
  const rootThreads = (roots as ModThread[] | null) ?? [];
  const rootMsgs = new Map<string, CommentMsg>();
  for (let i = 0; i < rootThreads.length; i += 200) {
    const chunk = rootThreads.slice(i, i + 200);
    const { data } = await admin.from("social_messages").select(MSG_FIELDS).in("thread_id", chunk.map((t) => t.id)).eq("direction", "in");
    for (const m of (data as CommentMsg[] | null) ?? []) {
      const t = chunk.find((x) => x.id === m.thread_id);
      if (t && isRoot(m, t)) rootMsgs.set(t.id, m);
    }
  }
  // Los principales ocultados como copia en el paso 1 ya no vienen (hidden_at).
  const rootQueue = rootThreads;
  for (let i = 0; i < rootQueue.length; i += MODERATION_BATCH) {
    const batch = rootQueue.slice(i, i + MODERATION_BATCH);
    if (!timeLeft()) { out.quedan += rootQueue.length - i; break; }
    const items = batch.map((t, k) => ({ id: `c${k + 1}`, text: rootMsgs.get(t.id)?.text ?? "", t }));
    // Sin texto (una foto, un sticker): no hay nada que ocultar.
    for (const it of items.filter((x) => !x.text.trim())) await saveRootModeration(admin, it.t, "ok");
    const withText = items.filter((x) => x.text.trim());
    const result = await classifySocialComments(names.get(batch[0]!.store_id ?? "") ?? "la tienda", withText);
    for (const it of withText) {
      const m = result.get(it.id);
      if (!m) continue;
      out.revisados++;
      await saveRootModeration(admin, it.t, m);
      if (!shouldHide(m)) continue;
      const msg = rootMsgs.get(it.t.id);
      const ok = msg ? await hideOne(admin, msg, it.t, m) : (await hideThreadComment(admin, it.t, m, null)).ok;
      if (ok) out.ocultos[m]++; else out.fallidos++;
    }
  }

  // 3) Respuestas sin clasificar (de clientas; las de la tienda son «out»).
  const { data: replies } = await admin.from("social_messages").select(MSG_FIELDS)
    .in("store_id", storeIds).eq("direction", "in").eq("channel", "comment_public").is("moderation", null).is("hidden_at", null)
    .gte("occurred_at", since).order("occurred_at", { ascending: false }).limit(1500);
  const replyRows = (replies as CommentMsg[] | null) ?? [];
  const replyThreads = await loadThreads(admin, replyRows.map((m) => m.thread_id));
  const replyQueue = replyRows.filter((m) => {
    const t = replyThreads.get(m.thread_id);
    return t?.kind === "comment" && !t.hidden_at && !isRoot(m, t) && Boolean(m.text?.trim());
  });
  for (let i = 0; i < replyQueue.length; i += MODERATION_BATCH) {
    const batch = replyQueue.slice(i, i + MODERATION_BATCH);
    if (!timeLeft()) { out.quedan += replyQueue.length - i; break; }
    const items = batch.map((m, k) => ({ id: `c${k + 1}`, text: m.text ?? "", m }));
    const result = await classifySocialComments(names.get(batch[0]!.store_id ?? "") ?? "la tienda", items);
    for (const it of items) {
      const m = result.get(it.id);
      if (!m) continue;
      out.revisados++;
      await admin.from("social_messages").update({ moderation: m }).eq("id", it.m.id);
      if (!shouldHide(m)) continue;
      const t = replyThreads.get(it.m.thread_id)!;
      if (await hideOne(admin, it.m, t, m)) out.ocultos[m]++; else out.fallidos++;
    }
  }
  // Los hilos donde se ocultaron copias: que no queden «Por responder» por ellas.
  for (const id of new Set(copies.map((m) => m.thread_id))) await settleAfterHide(admin, id);
  return out;
}
