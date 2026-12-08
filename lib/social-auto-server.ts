import "server-only";

// Corre las respuestas automáticas de Leads → Redes después de guardar un aviso
// de Zernio (MOM §25.4). La regla y los textos viven en lib/social-auto.ts.
// Nada se manda dos veces: cada respuesta lleva una llave fija por comentario o
// conversación, única en `social_messages`.

import type { SupabaseClient } from "@supabase/supabase-js";
import { dmReplyMode, privateReplyAllowed, type NormalizedEvent } from "@/lib/social-inbox";
import { autoTexts, DEFAULT_COMMENT_KEYWORDS, hasBuyingIntent, whatsappLink, type SocialAutoSettings } from "@/lib/social-auto";
import { sendSocial, type SendableThread } from "@/lib/social-send";
import { loadStoreOrderPlatform, wooSaleClient } from "@/lib/woocommerce-orders";
import { wooGetPage } from "@/lib/woocommerce";
import { withWooAuthFallback } from "@/lib/woocommerce-intake";
import { zernioConfigured } from "@/lib/zernio";
import { generateSocialAiReply, socialAiConfigured, storeCatalog } from "@/lib/social-ai-server";
import { isMetaSystemNotice, isPersonUnavailable, isUnreachableError, shouldHide, type SocialAiReply } from "@/lib/social-ai";
import { hideReplyComment, hideThreadComment } from "@/lib/social-hide";
import { hideCopiesFor, moderateIncomingReply, saveRootModeration } from "@/lib/social-moderation-server";

export async function loadAutoSettings(admin: SupabaseClient, storeId: string): Promise<SocialAutoSettings | null> {
  const { data } = await admin.from("social_auto_settings").select("enabled,comment_keywords,public_text,private_text,dm_text").eq("store_id", storeId).maybeSingle();
  return (data as SocialAutoSettings | null) ?? null;
}

/** El WhatsApp principal de la tienda (`stores.whatsapp_phone_number_id`). */
export async function storeWhatsappPhone(admin: SupabaseClient, storeId: string): Promise<string | null> {
  const { data: store } = await admin.from("stores").select("whatsapp_phone_number_id").eq("id", storeId).maybeSingle();
  const id = (store as { whatsapp_phone_number_id: string | null } | null)?.whatsapp_phone_number_id;
  if (!id) return null;
  const { data: line } = await admin.from("whatsapp_numbers").select("display_phone").eq("phone_number_id", id).maybeSingle();
  return (line as { display_phone: string | null } | null)?.display_phone ?? null;
}

/**
 * El producto (y su precio en vivo) del anuncio donde comentaron: el que se
 * declaró en «Producto por anuncio». Sin anuncio, sin declaración o sin
 * precio legible, lo que falte va null (el texto cae al que no lo usa).
 */
export async function productForAd(admin: SupabaseClient, storeId: string, adId: string | null): Promise<{ title: string | null; price: number | null }> {
  if (!adId) return { title: null, price: null };
  const { data: decl } = await admin.from("ad_product_declarations").select("product_handle,valid_from")
    .eq("store_id", storeId).eq("ad_id", adId).lte("valid_from", new Date().toISOString())
    .order("valid_from", { ascending: false }).limit(1).maybeSingle();
  const handle = (decl as { product_handle: string | null } | null)?.product_handle;
  if (!handle) return { title: null, price: null };
  try {
    const platform = await loadStoreOrderPlatform(admin, storeId);
    if (platform.ok && platform.platform === "woocommerce") {
      const client = wooSaleClient(platform.creds, { timeoutMs: 8_000 });
      const result = await withWooAuthFallback(client, (opts) => wooGetPage<{ name: string; price: string; status: string }>(opts, "/products", { slug: handle, _fields: "name,price,status", per_page: 1 }));
      const p = result.value.items[0];
      if (p) {
        const price = Number(p.price);
        return { title: p.name || null, price: Number.isFinite(price) && price > 0 ? price : null };
      }
    }
  } catch {
    // Sin WooCommerce no se inventa: se busca solo el nombre.
  }
  const { data: archived } = await admin.from("shopify_history_products").select("title").eq("store_id", storeId).eq("handle", handle).maybeSingle();
  return { title: (archived as { title: string | null } | null)?.title ?? null, price: null };
}

/** Una ráfaga de mensajes seguidos se contesta una vez: se espera un momento y responde el último. */
const DM_SETTLE_MS = 8_000;
/** Si una asesora abrió el hilo hace menos de 10 minutos, la IA no se mete. */
const HUMAN_HOLD_MS = 10 * 60_000;
/** «Responder pendientes con IA»: pausa entre envíos de cada uno de los tres turnos. */
const BULK_PAUSE_MS = 2_000;

/**
 * Lo automático de un aviso ya guardado en `threadId`. No hace nada si la
 * tienda no lo encendió, si Zernio no está conectado o si el aviso no es de
 * una clienta. Con la clave de Anthropic responde la IA (Claude Haiku 5.5,
 * lib/social-ai.ts) todo lo que escribe una clienta; si la IA falla o no hay
 * clave, los textos fijos de lib/social-auto.ts. Devuelve qué mandó.
 */
export async function runSocialAutoReplies(admin: SupabaseClient, ev: NormalizedEvent, threadId: string | null): Promise<string[]> {
  if (!threadId || ev.kind === "account" || !zernioConfigured()) return [];
  if (ev.kind === "comment" && ev.comment.isOwn) return [];
  if (ev.kind === "dm" && ev.message.direction !== "in") return [];
  const thread = await loadThread(admin, threadId);
  if (!thread?.store_id) return [];
  const settings = await loadAutoSettings(admin, thread.store_id);
  if (!settings?.enabled) return [];
  if (ev.kind === "comment") {
    // Una respuesta dentro de un hilo: se revisa (copias, insulto, spam, queja) y no se responde (owner, 07-12-2026).
    if (ev.comment.id !== ev.comment.threadId) return moderateIncomingReply(admin, thread, ev.comment);
    // Casi el mismo texto 3 veces o más de la misma persona: se ocultan todas y no se responde.
    const copies = await hideCopiesFor(admin, thread.store_id, ev.comment.authorId, ev.comment.text);
    if (copies.hidden > 0) return ["oculto:repetido"];
  }
  const phone = await storeWhatsappPhone(admin, thread.store_id);

  if (socialAiConfigured()) {
    const ai = await runAi(admin, ev, thread, phone);
    if (ai) return ai;
  }
  return runTemplates(admin, ev, thread, settings, phone);
}

export type AutoThread = SendableThread & {
  ad_id: string | null; participant_name: string | null; private_reply_at: string | null; post_text: string | null;
  platform: string; claimed_by: string | null; claimed_at: string | null;
};

/**
 * Insulto, spam o queja en el comentario principal: se oculta. A la queja se le
 * escribe por privado (disculpa y WhatsApp) si todavía se puede; nunca en
 * público (owner, 07-12-2026). Devuelve qué hizo.
 */
async function hideRootAndMaybePrivate(admin: SupabaseClient, thread: AutoThread, reply: SocialAiReply, privateKey: string): Promise<string[]> {
  const done: string[] = [];
  const m = reply.moderation;
  if (!shouldHide(m)) return done;
  const h = await hideThreadComment(admin, thread, m, null);
  if (h.ok) done.push("oculto");
  if (m === "queja" && reply.privateText) {
    const { data: firstIn } = await admin.from("social_messages").select("occurred_at").eq("thread_id", thread.id)
      .eq("direction", "in").order("occurred_at").limit(1).maybeSingle();
    const commentAt = (firstIn as { occurred_at: string } | null)?.occurred_at ?? null;
    if (privateReplyAllowed({ kind: "comment", private_reply_at: thread.private_reply_at }, commentAt)) {
      const r = await sendSocial(admin, thread, { text: reply.privateText, mode: "private", userId: null, via: "auto", idempotencyKey: privateKey });
      if (r.ok) done.push("privado");
    }
  }
  return done;
}

async function loadThread(admin: SupabaseClient, threadId: string): Promise<AutoThread | null> {
  const { data } = await admin.from("social_threads")
    .select("id,store_id,account_id,kind,external_id,post_id,ad_id,participant_name,private_reply_at,post_text,platform,claimed_by,claimed_at")
    .eq("id", threadId).maybeSingle();
  return (data as AutoThread | null) ?? null;
}

/**
 * La respuesta de la IA para un hilo, sin mandarla (la usa lo automático y el
 * botón «Sugerir con IA»). "sin_turno" si lo último no es de la clienta; null
 * si la IA no pudo (sin clave, sin WhatsApp de la tienda, error, negativa).
 */
export async function draftAiReply(admin: SupabaseClient, thread: AutoThread, phone: string | null): Promise<SocialAiReply | "sin_turno" | null> {
  const storeId = thread.store_id;
  if (!storeId) return null;
  const [{ data: store }, catalog, adProduct, { data: rows }] = await Promise.all([
    admin.from("stores").select("name").eq("id", storeId).maybeSingle(),
    storeCatalog(admin, storeId),
    productForAd(admin, storeId, thread.ad_id),
    admin.from("social_messages").select("direction,text").eq("thread_id", thread.id).neq("status", "fallo")
      .order("occurred_at", { ascending: false }).limit(12),
  ]);
  const link = whatsappLink(phone, adProduct.title ? `Hola, quiero ${adProduct.title}` : "Hola, vengo de redes y quiero información");
  if (!link) return null;
  const history = ((rows as Array<{ direction: "in" | "out"; text: string | null }> | null) ?? [])
    .reverse().filter((m) => m.text?.trim() && !isMetaSystemNotice(m.text)).map((m) => ({ from: m.direction === "in" ? "cliente" as const : "tienda" as const, text: m.text! }));
  if (!history.length || history[history.length - 1]!.from !== "cliente") return "sin_turno";
  let privateAvailable: boolean | undefined;
  if (thread.kind === "comment") {
    const { data: firstIn } = await admin.from("social_messages").select("occurred_at").eq("thread_id", thread.id)
      .eq("direction", "in").order("occurred_at").limit(1).maybeSingle();
    privateAvailable = privateReplyAllowed({ kind: "comment", private_reply_at: thread.private_reply_at }, (firstIn as { occurred_at: string } | null)?.occurred_at ?? null);
  }
  return generateSocialAiReply({
    privateAvailable,
    storeName: (store as { name: string } | null)?.name ?? "la tienda",
    platform: thread.platform, kind: thread.kind, whatsapp: link, catalog,
    adProduct: adProduct.title ? { name: adProduct.title, price: adProduct.price } : null,
    postText: thread.post_text, customerName: thread.participant_name, history,
  });
}

/** El hilo con lo que necesita lo automático. */
export async function loadAutoThread(admin: SupabaseClient, threadId: string): Promise<AutoThread | null> {
  return loadThread(admin, threadId);
}

/**
 * ¿Meta ya dijo que no deja escribirle a esta persona? (#551 «no está disponible»,
 * o la ventana de 24 h cerrada). Entonces la IA no lo vuelve a intentar: lo ve
 * una asesora.
 */
async function metaRefusedBefore(admin: SupabaseClient, threadId: string): Promise<boolean> {
  const { data } = await admin.from("social_messages").select("error,created_at").eq("thread_id", threadId)
    .eq("direction", "out").eq("status", "fallo").order("created_at", { ascending: false }).limit(5);
  const lastIn = await lastRealInboundAt(admin, threadId);
  return ((data as Array<{ error: string | null; created_at: string }> | null) ?? [])
    .some((m) => isUnreachableError(m.error) && (!lastIn || Date.parse(m.created_at) > Date.parse(lastIn)));
}

/** ¿El último rechazo de Meta a esta persona fue #551 (no recibe mensajes) y ella no escribió después? */
async function personUnavailableBefore(admin: SupabaseClient, threadId: string): Promise<boolean> {
  const { data } = await admin.from("social_messages").select("error,created_at").eq("thread_id", threadId)
    .eq("direction", "out").eq("status", "fallo").order("created_at", { ascending: false }).limit(5);
  const lastIn = await lastRealInboundAt(admin, threadId);
  return ((data as Array<{ error: string | null; created_at: string }> | null) ?? [])
    .some((m) => isPersonUnavailable(m.error) && (!lastIn || Date.parse(m.created_at) > Date.parse(lastIn)));
}

/** El último mensaje de verdad de la clienta (sin los avisos que mete Meta). */
async function lastRealInboundAt(admin: SupabaseClient, threadId: string): Promise<string | null> {
  const { data } = await admin.from("social_messages").select("text,occurred_at").eq("thread_id", threadId)
    .eq("direction", "in").order("occurred_at", { ascending: false }).limit(10);
  const row = ((data as Array<{ text: string | null; occurred_at: string }> | null) ?? []).find((m) => !isMetaSystemNotice(m.text));
  return row?.occurred_at ?? null;
}

/** La IA: null si no pudo responder (se cae a los textos fijos); [] si decidió no responder o no le toca. */
async function runAi(admin: SupabaseClient, ev: Exclude<NormalizedEvent, { kind: "account" }>, initial: AutoThread, phone: string | null): Promise<string[] | null> {
  const storeId = initial.store_id!;
  let thread = initial;
  if (ev.kind === "dm") {
    await new Promise((r) => setTimeout(r, DM_SETTLE_MS));
    const fresh = await loadThread(admin, thread.id);
    if (!fresh) return [];
    thread = fresh;
    // Solo si lo último sigue siendo este mensaje de la clienta (otro más nuevo responde por todos).
    const { data: last } = await admin.from("social_messages").select("direction,external_id")
      .eq("thread_id", thread.id).neq("status", "fallo").order("occurred_at", { ascending: false }).limit(1).maybeSingle();
    const l = last as { direction: string; external_id: string | null } | null;
    if (!l || l.direction !== "in" || (ev.message.externalId && l.external_id !== ev.message.externalId)) return [];
  }
  const claimedAt = Date.parse(thread.claimed_at ?? "");
  if (thread.claimed_by && Number.isFinite(claimedAt) && Date.now() - claimedAt < HUMAN_HOLD_MS) return [];
  if (ev.kind === "dm" && (isMetaSystemNotice(ev.message.text) || await metaRefusedBefore(admin, thread.id))) return [];

  const draft = await draftAiReply(admin, thread, phone);
  if (draft === "sin_turno") return [];
  const reply = draft;
  if (!reply) return null;
  if (thread.kind === "comment" && reply.moderation) await saveRootModeration(admin, thread, reply.moderation);
  // Insulto o spam: se oculta y no se responde (28-11-2026). Queja: se oculta y solo el privado (07-12-2026).
  if (ev.kind === "comment" && thread.kind === "comment" && shouldHide(reply.moderation)) {
    return hideRootAndMaybePrivate(admin, thread, reply, `ai:priv:${ev.comment.id}`);
  }
  if (reply.skip) {
    await resolveSkipped(admin, thread.id);
    return [];
  }

  const done: string[] = [];
  if (ev.kind === "comment") {
    // Los dos: el público y el privado (owner, 25-11-2026). El privado es uno solo por comentario.
    if (reply.publicText) {
      const r = await sendSocial(admin, thread, { text: reply.publicText, mode: "public", userId: null, via: "auto", idempotencyKey: `ai:pub:${ev.comment.id}` });
      if (r.ok) done.push("publico");
    }
    if (reply.privateText && !thread.private_reply_at) {
      const r = await sendSocial(admin, thread, { text: reply.privateText, mode: "private", userId: null, via: "auto", idempotencyKey: `ai:priv:${ev.comment.id}` });
      if (r.ok) done.push("privado");
    }
    return done;
  }
  if (!reply.privateText) return null;
  const key = `ai:dm:${ev.message.externalId ?? `${thread.id}:${ev.message.occurredAt}`}`;
  const r = await sendSocial(admin, thread, { text: reply.privateText, mode: "dm", userId: null, via: "auto", idempotencyKey: key });
  if (r.ok) done.push("dm");
  return done;
}

/** Los textos fijos (sin IA): comentario con palabras de compra y primer mensaje directo. */
async function runTemplates(admin: SupabaseClient, ev: Exclude<NormalizedEvent, { kind: "account" }>, thread: AutoThread, settings: SocialAutoSettings, phone: string | null): Promise<string[]> {
  const done: string[] = [];
  if (ev.kind === "comment") {
    const keywords = settings.comment_keywords?.length ? settings.comment_keywords : DEFAULT_COMMENT_KEYWORDS;
    if (!hasBuyingIntent(ev.comment.text, keywords)) return [];
    const product = await productForAd(admin, thread.store_id!, thread.ad_id);
    const link = whatsappLink(phone, product.title ? `Hola, quiero ${product.title}` : "Hola, vengo de redes y quiero información");
    if (!link) return [];
    const texts = autoTexts(settings, { producto: product.title, precio: product.price, whatsapp: link, nombre: thread.participant_name });
    if (texts.publicText) {
      const r = await sendSocial(admin, thread, { text: texts.publicText, mode: "public", userId: null, via: "auto", idempotencyKey: `auto:pub:${ev.comment.id}` });
      if (r.ok) done.push("publico");
    }
    // El privado: uno solo por comentario, y solo si nadie lo usó.
    if (texts.privateText && !thread.private_reply_at) {
      const r = await sendSocial(admin, thread, { text: texts.privateText, mode: "private", userId: null, via: "auto", idempotencyKey: `auto:priv:${ev.comment.id}` });
      if (r.ok) done.push("privado");
    }
    return done;
  }

  // Mensaje directo: solo al primer mensaje de la clienta en la conversación.
  const { count: inbound } = await admin.from("social_messages").select("id", { count: "exact", head: true }).eq("thread_id", thread.id).eq("direction", "in");
  const { count: outbound } = await admin.from("social_messages").select("id", { count: "exact", head: true }).eq("thread_id", thread.id).eq("direction", "out");
  if ((inbound ?? 0) !== 1 || (outbound ?? 0) > 0) return [];
  const link = whatsappLink(phone, "Hola, vengo de redes y quiero información");
  if (!link) return [];
  const { dmText } = autoTexts(settings, { whatsapp: link, nombre: thread.participant_name });
  if (!dmText) return [];
  const r = await sendSocial(admin, thread, { text: dmText, mode: "dm", userId: null, via: "auto", idempotencyKey: `auto:dm:${thread.id}` });
  if (r.ok) done.push("dm");
  return done;
}

export interface PendingAiResult {
  respondidas: number;
  omitidas: number;
  /** Insultos y spam ocultados (opción B, 28-11-2026). */
  ocultas: number;
  /** Mensajes directos de más de 24 h: Meta solo deja escribir a una persona (la asesora, con «Sugerir con IA»). */
  fueraDeVentana: number;
  tomadas: number;
  fallidas: number;
}

/**
 * «Responder pendientes con IA» (owner, 25-11-2026: «¿no puedes responder todo
 * lo pendiente?»): pasa la IA por lo que está en «Por responder» de las tiendas
 * dadas. Comentario: público y privado (si aún se puede). Mensaje directo: solo
 * dentro de las 24 h (después Meta exige una persona). No toca lo que una
 * asesora abrió hace menos de 10 minutos. Las llaves son las de lo automático:
 * nada sale dos veces.
 */
export type AiAnswerOutcome = "respondida" | "oculta" | "omitida" | "fuera_de_ventana" | "tomada" | "fallida";

/**
 * Responde UNA conversación con la IA (la usa «Responder pendientes con IA» y el
 * botón «Responder con IA» del hilo). Comentario: público y privado (el privado
 * si aún se puede). Mensaje directo: solo dentro de las 24 h. `actorId` es quien
 * lo pide: su propia reserva no frena a la IA; la de otra asesora, sí.
 */
export async function answerOneWithAi(admin: SupabaseClient, threadId: string, actorId: string | null, phones = new Map<string, string | null>()): Promise<{ outcome: AiAnswerOutcome; error?: string }> {
  const thread = await loadThread(admin, threadId);
  if (!thread?.store_id) return { outcome: "fallida", error: "La conversación no tiene tienda." };
  if (thread.kind === "dm") {
    // La ventana cuenta desde el último mensaje de verdad (no los avisos de Meta), y si Meta ya dijo que no, no se insiste.
    const realIn = await lastRealInboundAt(admin, thread.id);
    if (await personUnavailableBefore(admin, thread.id)) {
      // Meta ya dijo #551 y no volvió a escribir: nadie puede escribirle, sale de «Por responder».
      await resolveSkipped(admin, thread.id);
      return { outcome: "fuera_de_ventana" };
    }
    if (dmReplyMode(realIn) !== "libre" || await metaRefusedBefore(admin, thread.id)) return { outcome: "fuera_de_ventana" };
  }
  const claimedAt = Date.parse(thread.claimed_at ?? "");
  if (thread.claimed_by && thread.claimed_by !== actorId && Number.isFinite(claimedAt) && Date.now() - claimedAt < HUMAN_HOLD_MS) return { outcome: "tomada" };
  if (!phones.has(thread.store_id)) phones.set(thread.store_id, await storeWhatsappPhone(admin, thread.store_id));
  const draft = await draftAiReply(admin, thread, phones.get(thread.store_id) ?? null);
  if (draft === "sin_turno") return { outcome: "omitida" };
  const { data: lastIn } = await admin.from("social_messages").select("id,external_id,occurred_at").eq("thread_id", thread.id)
    .eq("direction", "in").order("occurred_at", { ascending: false }).limit(1).maybeSingle();
  const last = lastIn as { id: string; external_id: string | null; occurred_at: string } | null;
  if (draft && thread.kind === "comment" && shouldHide(draft.moderation)) {
    const m = draft.moderation;
    // Lo clasificado es lo último de la clienta: si es una respuesta dentro del hilo, se oculta esa (sin privado).
    if (last && last.external_id && last.external_id !== thread.external_id) {
      await admin.from("social_messages").update({ moderation: m }).eq("id", last.id);
      const h = await hideReplyComment(admin, thread, { id: last.id, external_id: last.external_id }, m, null);
      return h.ok ? { outcome: "oculta" } : { outcome: "fallida", error: h.error };
    }
    await saveRootModeration(admin, thread, m);
    const done = await hideRootAndMaybePrivate(admin, thread, draft, `ai:priv:${thread.external_id}`);
    return done.includes("oculto") ? { outcome: "oculta" } : { outcome: "fallida", error: "La red no dejó ocultar el comentario." };
  }
  if (draft && thread.kind === "comment" && draft.moderation && (!last?.external_id || last.external_id === thread.external_id)) {
    await saveRootModeration(admin, thread, draft.moderation);
  }
  if (draft?.skip) {
    await resolveSkipped(admin, thread.id);
    return { outcome: "omitida" };
  }
  if (!draft) return { outcome: "fallida", error: "La IA no pudo responder ahora." };
  let sent = false;
  let error: string | undefined;
  if (thread.kind === "comment") {
    // Los dos: el público y el privado (owner, 25-11-2026). Una respuesta nueva de la clienta lleva llave nueva.
    const suffix = last?.external_id && last.external_id !== thread.external_id ? `:${last.external_id}` : "";
    if (draft.publicText) {
      const r = await sendSocial(admin, thread, { text: draft.publicText, mode: "public", userId: null, via: "auto", idempotencyKey: `ai:pub:${thread.external_id}${suffix}` });
      if (r.ok) sent = true; else error = r.error;
    }
    // Los 7 días cuentan desde el comentario (no desde que Kapta lo trajo).
    const { data: firstIn } = await admin.from("social_messages").select("occurred_at").eq("thread_id", thread.id)
      .eq("direction", "in").order("occurred_at").limit(1).maybeSingle();
    const commentAt = (firstIn as { occurred_at: string } | null)?.occurred_at ?? null;
    if (draft.privateText && privateReplyAllowed({ kind: "comment", private_reply_at: thread.private_reply_at }, commentAt)) {
      const r = await sendSocial(admin, thread, { text: draft.privateText, mode: "private", userId: null, via: "auto", idempotencyKey: `ai:priv:${thread.external_id}` });
      if (r.ok) sent = true; else error = r.error;
    }
  } else if (draft.privateText) {
    const key = `ai:dm:${last?.external_id ?? `${thread.id}:${last?.occurred_at ?? ""}`}`;
    const r = await sendSocial(admin, thread, { text: draft.privateText, mode: "dm", userId: null, via: "auto", idempotencyKey: key });
    if (r.ok) sent = true; else error = r.error;
  }
  if (!sent && isPersonUnavailable(error)) {
    // Nadie puede escribirle (#551): sale de «Por responder»; si vuelve a escribir, se reabre sola.
    await admin.from("social_threads").update({ status: "cerrado", updated_at: new Date().toISOString() }).eq("id", thread.id);
    return { outcome: "fuera_de_ventana", error };
  }
  return sent ? { outcome: "respondida" } : { outcome: "fallida", error };
}

/** Solo emojis, etiquetas o spam: no se responde y sale de «Por responder» (se reabre si escribe de nuevo). */
async function resolveSkipped(admin: SupabaseClient, threadId: string): Promise<void> {
  await admin.from("social_threads").update({ status: "cerrado", updated_at: new Date().toISOString() }).eq("id", threadId);
}

export async function answerPendingWithAi(admin: SupabaseClient, storeIds: string[], actorId: string | null = null): Promise<PendingAiResult> {
  const out: PendingAiResult = { respondidas: 0, omitidas: 0, ocultas: 0, fueraDeVentana: 0, tomadas: 0, fallidas: 0 };
  if (!storeIds.length || !socialAiConfigured() || !zernioConfigured()) return out;
  const { data } = await admin.from("social_threads").select("id")
    .in("store_id", storeIds).eq("status", "abierto").eq("last_direction", "in")
    .order("last_message_at", { ascending: false }).limit(80);
  const queue = ((data as Array<{ id: string }> | null) ?? []).map((r) => r.id);
  const phones = new Map<string, string | null>();
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const { outcome } = await answerOneWithAi(admin, id, actorId, phones);
      if (outcome === "respondida") out.respondidas++;
      else if (outcome === "omitida") out.omitidas++;
      else if (outcome === "oculta") out.ocultas++;
      else if (outcome === "fuera_de_ventana") out.fueraDeVentana++;
      else if (outcome === "tomada") out.tomadas++;
      else out.fallidas++;
      // Sin ráfagas: una pausa entre envíos para no parecer spam ante Meta.
      if (outcome === "respondida" || outcome === "fallida") await new Promise((r) => setTimeout(r, BULK_PAUSE_MS));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}
