// Kapso Platform API client.
// Base: https://api.kapso.ai/platform/v1  — header: X-API-Key.
//
// Endpoints (confirmed against docs.kapso.ai):
//   GET /whatsapp/conversations                     — list (cursor pagination)
//   GET /whatsapp/messages                          — list (cursor pagination)
//   GET /whatsapp/phone_numbers                     — list connected numbers (page pagination)
//   GET /whatsapp/phone_numbers/{id}/health         — live number health
//   GET /api_logs                                   — external API call logs
//
// The "operativo" family (family 4) is best-effort: number health + api_logs
// give errors/latency directly; 24h activity is derived from conversations.

import { EMAIL_SOURCES } from "@/lib/order-origin";
import { env } from "@/lib/env";
import { type ConversationRow } from "@/lib/types";
import { normalizePhone } from "@/lib/phone";
import { leadProductHandle } from "@/lib/leads";
import { mentionsKnownPlace } from "@/lib/lead-coverage";
import { parseWebLocation, type WebLocation } from "@/lib/web-location";
import { withContactTag } from "@/lib/lead-callback";
import { coordinateInText, inPeru } from "@/lib/chatby-conversation";

export interface KapsoClientOpts {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface KapsoPage<T> {
  data: T[];
  paging?: {
    cursors?: { before?: string | null; after?: string | null };
    next?: string | null;
    [k: string]: unknown;
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface KapsoConversation {
  id: string;
  phone_number?: string | null;
  phone_number_id?: string | null;
  status?: string | null;
  created_at?: string | null;
  last_active_at?: string | null;
  messages_count?: number | null;
  kapso?: {
    messages_count?: number | null;
    last_message_timestamp?: string | null;
    [k: string]: unknown;
  } | null;
  [k: string]: any;
}

export interface KapsoApiLog {
  id?: string;
  endpoint?: string;
  status_code?: number;
  duration_ms?: number | null;
  latency_ms?: number | null;
  created_at?: string;
  [k: string]: any;
}

export interface KapsoHealth {
  status: string;
  timestamp: string;
  error?: string | null;
  checks?: Record<string, unknown> | null;
}

function baseFor(opts: KapsoClientOpts): string {
  return (opts.baseUrl ?? env.kapsoApiBase()).replace(/\/$/, "");
}

// Fallos PASAJEROS del upstream: la app de Kapso está detrás de Cloudflare, que
// devuelve 502/503/504 cuando el origen se cae un momento o va sobrecargado
// ("the origin web server returned an invalid or incomplete response"), y 429 al
// limitar la tasa. Sin reintento, un solo hipo de un segundo tumbaba el paso
// entero del sync (kapso + leads quedaban en error hasta la corrida siguiente).
// Los 4xx NO se reintentan: una clave mala o un id inexistente no mejoran solos.
const KAPSO_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const KAPSO_MAX_ATTEMPTS = 3;
const KAPSO_RETRY_BASE_MS = 400; // 400ms, 800ms → ≤1.2s extra en el peor caso

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET a la API de Kapso, con reintento acotado ante fallos pasajeros del
 *  upstream. Solo para GET: son idempotentes, así que repetirlos no duplica
 *  nada. Los envíos de WhatsApp (POST) deliberadamente NO reintentan — ver
 *  postWhatsappMessage, donde un reintento podría duplicar un mensaje. */
async function kapsoGet<T>(
  opts: KapsoClientOpts,
  path: string,
  params?: Record<string, unknown>,
): Promise<T> {
  const url = new URL(baseFor(opts) + path);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") {
        url.searchParams.set(k, String(v));
      }
    }
  }
  const doFetch = opts.fetchImpl ?? fetch;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < KAPSO_MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(KAPSO_RETRY_BASE_MS * 2 ** (attempt - 1));
    let res: Response;
    try {
      res = await doFetch(url.toString(), {
        headers: { "X-API-Key": opts.apiKey, Accept: "application/json" },
      });
    } catch (e) {
      // Corte de red / DNS / timeout: también es pasajero, se reintenta.
      lastError = e instanceof Error ? e : new Error(String(e));
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    const text = await res.text().catch(() => "");
    const error = new Error(`Kapso API HTTP ${res.status}: ${text.slice(0, 300)}`);
    if (!KAPSO_RETRY_STATUSES.has(res.status)) throw error; // 4xx → error real, falla ya
    lastError = error;
  }
  throw lastError ?? new Error("Kapso API: sin respuesta");
}

export interface ListConversationsParams {
  phoneNumberId?: string;
  status?: "active" | "ended";
  createdAfter?: string;
  createdBefore?: string;
  lastActiveAfter?: string;
  lastActiveBefore?: string;
  limit?: number;
  after?: string;
  before?: string;
}

export function listConversations(
  opts: KapsoClientOpts,
  p: ListConversationsParams = {},
): Promise<KapsoPage<KapsoConversation>> {
  return kapsoGet<KapsoPage<KapsoConversation>>(opts, "/whatsapp/conversations", {
    phone_number_id: p.phoneNumberId,
    status: p.status,
    created_after: p.createdAfter,
    created_before: p.createdBefore,
    last_active_after: p.lastActiveAfter,
    last_active_before: p.lastActiveBefore,
    limit: p.limit ?? 100,
    after: p.after,
    before: p.before,
  });
}

/**
 * All Kapso conversations for a customer phone (newest-first), across the
 * project's connected business numbers. A customer who wrote to two of the
 * store's numbers has one conversation per number. Optionally scoped to one
 * business number. Never throws ([] on error).
 */
export async function listConversationsByPhone(
  opts: KapsoClientOpts,
  phone: string,
  phoneNumberId?: string | null,
  /** Que un fallo de Kapso sea un error y no «sin conversaciones»: para quien no puede confundir las dos cosas. */
  orThrow = false,
): Promise<KapsoConversation[]> {
  if (!phone) return [];
  let page: KapsoPage<KapsoConversation>;
  try {
    page = await kapsoGet<KapsoPage<KapsoConversation>>(opts, "/whatsapp/conversations", {
      phone_number: phone,
      phone_number_id: phoneNumberId ?? undefined,
      // Techo de descubrimiento: acota cuántas sesiones puede fundir el drawer
      // (MAX_DRAWER_CONVERSATIONS). Con 20 y un cliente que escribió a dos
      // números, el hilo se quedaba corto antes de llegar a ese tope.
      limit: 50,
    });
  } catch (e) {
    if (orThrow) throw e;
    return [];
  }
  return (page.data ?? []).slice().sort((a, b) => {
    const ta = String(a.last_active_at ?? a.created_at ?? "");
    const tb = String(b.last_active_at ?? b.created_at ?? "");
    return tb.localeCompare(ta); // newest first
  });
}

/**
 * Find the most-recent Kapso conversation id for a customer phone (null if none).
 * Lets the lead drawer show a WhatsApp transcript even when the lead's
 * `kapso_conversation_id` wasn't captured at ingest (e.g. some ad/cart leads).
 * Optionally scoped to a business number. Never throws.
 */
export async function findConversationIdByPhone(
  opts: KapsoClientOpts,
  phone: string,
  phoneNumberId?: string | null,
): Promise<string | null> {
  const convs = await listConversationsByPhone(opts, phone, phoneNumberId);
  const id = convs[0]?.id;
  return id != null ? String(id) : null;
}

export interface ListMessagesParams {
  phoneNumberId?: string;
  conversationId?: string;
  direction?: "inbound" | "outbound";
  status?: string;
  messageType?: string;
  limit?: number;
  after?: string;
  /** Kapso field selector, e.g. `kapso(default)` to include media_url/direction. */
  fields?: string;
}

export function listMessages(
  opts: KapsoClientOpts,
  p: ListMessagesParams = {},
): Promise<KapsoPage<any>> {
  return kapsoGet<KapsoPage<any>>(opts, "/whatsapp/messages", {
    phone_number_id: p.phoneNumberId,
    conversation_id: p.conversationId,
    direction: p.direction,
    status: p.status,
    message_type: p.messageType,
    limit: p.limit ?? 100,
    after: p.after,
    fields: p.fields,
  });
}

export type WhatsappSendResult =
  | { ok: true; id: string | null }
  | { ok: false; error: string; code?: number; ambiguous?: boolean };

/**
 * POST a pre-built message payload to Kapso's Meta proxy
 * (`{origin}/meta/whatsapp/v24.0/{phoneNumberId}/messages`, header `X-API-Key`).
 * Shared by the text and template senders. Never throws — network/HTTP errors
 * come back as { ok:false }, surfacing Meta's error `code` when present (e.g.
 * 131047 = closed 24h window; 132xxx = template problems).
 */
async function postWhatsappMessage(
  opts: KapsoClientOpts,
  phoneNumberId: string,
  payload: Record<string, unknown>,
): Promise<WhatsappSendResult> {
  const origin = new URL(baseFor(opts)).origin;
  const url = `${origin}/meta/whatsapp/v24.0/${encodeURIComponent(phoneNumberId)}/messages`;
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      method: "POST",
      headers: {
        "X-API-Key": opts.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch (e: any) {
    // The request may have reached Meta even though its response never reached
    // us. Mark it ambiguous so callers do not auto-retry and duplicate a send.
    return { ok: false, error: e?.message ?? "network error", ambiguous: true };
  }
  const raw = typeof res.text === "function" ? await res.text().catch(() => "") : "";
  let json: any = null;
  try {
    json = raw ? JSON.parse(raw) : typeof res.json === "function" ? await res.json() : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const failure = kapsoSendFailure(json, raw);
    // Lo que respondió Kapso, sin la clave ni el texto del mensaje: un 422 solo
    // decía «HTTP 422» y no había cómo saber por qué (owner, 23-11-2026, #KP208482).
    console.error(
      `[kapso] envío rechazado HTTP ${res.status}`,
      JSON.stringify({ phoneNumberId, type: payload.type ?? null, response: raw.slice(0, 600) }),
    );
    return { ok: false, error: failure.message ?? `HTTP ${res.status}`, code: failure.code };
  }
  const id = json?.messages?.[0]?.id;
  return { ok: true, id: typeof id === "string" ? id : null };
}

export type KapsoContactTagResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: string; status?: number };

/** Tope de cada pedido a Kapso al etiquetar un contacto: corre después de responder a Anura, pero no debe colgarse. */
export const KAPSO_CONTACT_TAG_TIMEOUT_MS = 4_000;

/**
 * Agrega una etiqueta al contacto de WhatsApp en Kapso (`metadata.tags`), sin borrar las que ya tiene ni el resto
 * de sus metadatos: lee el contacto (`GET {origin}/meta/whatsapp/v24.0/{phoneNumberId}/contacts/{waId}`) y, si le
 * falta, lo escribe con la lista unida (`PATCH` al mismo camino). `waId` = el número con código de país (51…).
 * Nunca lanza; sin reintentos (lo llama un aviso de Anura, best effort). Owner, 08-12-2026: «Devolvieron la llamada».
 */
export async function addKapsoContactTag(
  opts: KapsoClientOpts,
  phoneNumberId: string,
  waId: string,
  tag: string,
  timeoutMs = KAPSO_CONTACT_TAG_TIMEOUT_MS,
): Promise<KapsoContactTagResult> {
  const digits = waId.replace(/\D/g, "");
  if (!digits || !phoneNumberId) return { ok: false, error: "sin número" };
  const origin = new URL(baseFor(opts)).origin;
  const url = `${origin}/meta/whatsapp/v24.0/${encodeURIComponent(phoneNumberId)}/contacts/${encodeURIComponent(digits)}`;
  const doFetch = opts.fetchImpl ?? fetch;
  const headers = { "X-API-Key": opts.apiKey, Accept: "application/json" };
  const call = async (init: RequestInit): Promise<{ res: Response | null; json: any; error?: string }> => {
    try {
      const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const raw = typeof res.text === "function" ? await res.text().catch(() => "") : "";
      let json: any = null;
      try {
        json = raw ? JSON.parse(raw) : null;
      } catch {
        json = null;
      }
      return { res, json };
    } catch (e: any) {
      return { res: null, json: null, error: e?.name === "TimeoutError" ? "Kapso no respondió a tiempo" : e?.message ?? "error de red" };
    }
  };

  const got = await call({ method: "GET", headers });
  if (!got.res) return { ok: false, error: got.error ?? "error de red" };
  if (!got.res.ok) return { ok: false, status: got.res.status, error: kapsoSendFailure(got.json).message ?? `HTTP ${got.res.status}` };
  const contact = got.json?.data && typeof got.json.data === "object" ? got.json.data : got.json;
  const { changed, metadata } = withContactTag(contact?.metadata, tag);
  if (!changed) return { ok: true, changed: false };

  const put = await call({ method: "PATCH", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ metadata }) });
  if (!put.res) return { ok: false, error: put.error ?? "error de red" };
  if (!put.res.ok) return { ok: false, status: put.res.status, error: kapsoSendFailure(put.json).message ?? `HTTP ${put.res.status}` };
  return { ok: true, changed: true };
}

/**
 * El motivo de un envío rechazado, venga como venga: el error de Meta
 * (`{ error: { message, code, error_data: { details } } }`), el de Kapso como
 * texto (`{ error: "…" }`), una lista (`{ errors: [{ detail }] }`), `{ message }`
 * o un texto corto que no es JSON. Sin motivo legible, `message` es null y quien
 * llama dice el código HTTP. Pura.
 */
export function kapsoSendFailure(json: unknown, raw = ""): { message: string | null; code?: number } {
  const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
  const body = (json && typeof json === "object" ? json : {}) as Record<string, any>;
  const first = Array.isArray(body.errors) ? body.errors[0] : undefined;
  const err = body.error ?? first;
  if (text(err)) return { message: text(err) };
  if (err && typeof err === "object") {
    const message = text(err.message) ?? text(err.error_user_msg) ?? text(err.detail) ?? text(err.title);
    const details = text(err.error_data?.details);
    const code = typeof err.code === "number" ? err.code : undefined;
    if (message || details) {
      return { message: message && details && !message.includes(details) ? `${message} · ${details}` : message ?? details, code };
    }
    if (code !== undefined) return { message: null, code };
  }
  const own = text(body.message) ?? text(body.detail);
  if (own) return { message: own };
  const plain = text(raw);
  if (plain && !json && plain.length <= 200 && !plain.startsWith("<")) return { message: plain };
  return { message: null };
}

/**
 * Send a free-text WhatsApp *session* message via Kapso's Meta proxy. Only valid
 * inside the 24h customer-service window — outside it WhatsApp rejects with
 * error 131047, which we surface as { ok:false, code }. Never throws.
 */
export async function sendWhatsappText(
  opts: KapsoClientOpts,
  params: { phoneNumberId: string; to: string; body: string },
): Promise<WhatsappSendResult> {
  return postWhatsappMessage(opts, params.phoneNumberId, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "text",
    text: { preview_url: false, body: params.body },
  });
}

/**
 * Send a WhatsApp **template** (HSM) message via Kapso's Meta proxy. Templates
 * are the only way to open a conversation OUTSIDE the 24h window (cold
 * re-engagement) and must be pre-approved by Meta. `bodyParams` fill the
 * positional body variables ({{1}}, {{2}}, …) in order. Quick-reply buttons in
 * the template carry no variables, so no button component is needed here.
 * Never throws; a rejected template surfaces as { ok:false, code } (e.g. 132xxx).
 */
export async function sendWhatsappTemplate(
  opts: KapsoClientOpts,
  params: {
    phoneNumberId: string;
    to: string;
    templateName: string;
    language: string;
    bodyParams?: string[];
    /**
     * Documento (PDF) para una plantilla aprobada con cabecera de tipo
     * documento — el ticket de Shalom en `guias_shalom_imagen`. Meta lo baja
     * de `link` al enviar, así que tiene que ser una URL pública o firmada y
     * viva en ese momento. `filename` es lo que ve el cliente.
     */
    headerDocument?: { link: string; filename?: string };
    /**
     * Imagen para una plantilla aprobada con cabecera de tipo imagen: la foto
     * del producto del carrito (prueba de 0233). Meta la baja de `link` al
     * enviar y solo acepta JPG o PNG, por eso pasa por /api/wa-image.
     */
    headerImage?: { link: string };
    /**
     * La parte variable de los botones de URL DINÁMICA, uno por botón y en el
     * orden en que están en la plantilla. Meta solo deja una variable por
     * botón y tiene que ir AL FINAL de la URL aprobada: la plantilla guarda
     * `https://…/kenku-peru/?wa={{1}}` y acá va solo `51945425593`.
     */
    buttonUrlParams?: string[];
  },
): Promise<WhatsappSendResult> {
  const components: Record<string, unknown>[] = [];
  if (params.headerDocument) {
    components.push({
      type: "header",
      parameters: [
        {
          type: "document",
          document: {
            link: params.headerDocument.link,
            ...(params.headerDocument.filename ? { filename: params.headerDocument.filename } : {}),
          },
        },
      ],
    });
  }
  if (params.headerImage) {
    components.push({
      type: "header",
      parameters: [{ type: "image", image: { link: params.headerImage.link } }],
    });
  }
  if (params.bodyParams?.length) {
    components.push({
      type: "body",
      parameters: params.bodyParams.map((text) => ({ type: "text", text })),
    });
  }
  (params.buttonUrlParams ?? []).forEach((text, index) => {
    components.push({
      type: "button",
      sub_type: "url",
      index: String(index),
      parameters: [{ type: "text", text }],
    });
  });
  return postWhatsappMessage(opts, params.phoneNumberId, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "template",
    template: {
      name: params.templateName,
      language: { code: params.language },
      components,
    },
  });
}

/**
 * Send an **image** message via Kapso's Meta proxy, by public link (Meta fetches
 * the image from `imageUrl` at send time, so it must be a public HTTPS URL).
 * Valid only inside the 24h session window, like free text. Never throws.
 */
export async function sendWhatsappImage(
  opts: KapsoClientOpts,
  params: { phoneNumberId: string; to: string; imageUrl: string; caption?: string },
): Promise<WhatsappSendResult> {
  return postWhatsappMessage(opts, params.phoneNumberId, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "image",
    image: { link: params.imageUrl, ...(params.caption ? { caption: params.caption } : {}) },
  });
}

/**
 * Send a **document** (PDF/boleta/etc.) by public link. `filename` is what the
 * recipient sees in WhatsApp. Valid inside the 24h window. Never throws.
 */
export async function sendWhatsappDocument(
  opts: KapsoClientOpts,
  params: { phoneNumberId: string; to: string; documentUrl: string; filename?: string; caption?: string },
): Promise<WhatsappSendResult> {
  return postWhatsappMessage(opts, params.phoneNumberId, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "document",
    document: {
      link: params.documentUrl,
      ...(params.filename ? { filename: params.filename } : {}),
      ...(params.caption ? { caption: params.caption } : {}),
    },
  });
}

/**
 * Send a **video** (mp4/3gpp) by public link. Valid inside the 24h window.
 * Never throws.
 */
export async function sendWhatsappVideo(
  opts: KapsoClientOpts,
  params: { phoneNumberId: string; to: string; videoUrl: string; caption?: string },
): Promise<WhatsappSendResult> {
  return postWhatsappMessage(opts, params.phoneNumberId, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "video",
    video: { link: params.videoUrl, ...(params.caption ? { caption: params.caption } : {}) },
  });
}

/** Latest inbound (customer) message time in ms for a conversation, or null. */
export async function fetchLastInboundAt(
  opts: KapsoClientOpts,
  conversationId: string,
): Promise<number | null> {
  let page: KapsoPage<any>;
  try {
    page = await listMessages(opts, { conversationId, direction: "inbound", limit: 5 });
  } catch {
    return null;
  }
  let max: number | null = null;
  for (const m of page.data ?? []) {
    const t = msgTimeMs(m);
    if (t != null && (max == null || t > max)) max = t;
  }
  return max;
}

export function getPhoneHealth(
  opts: KapsoClientOpts,
  phoneNumberId: string,
): Promise<KapsoHealth> {
  return kapsoGet<KapsoHealth>(
    opts,
    `/whatsapp/phone_numbers/${encodeURIComponent(phoneNumberId)}/health`,
  );
}

/** A connected WhatsApp number as returned by GET /whatsapp/phone_numbers.
 *  Only the label-relevant fields are typed; the rest are passed through. */
export interface KapsoPhoneNumber {
  phone_number_id?: string | null;
  name?: string | null;
  verified_name?: string | null;
  display_name?: string | null;
  display_phone_number?: string | null;
  display_phone_number_normalized?: string | null;
  is_coexistence?: boolean | null;
  kind?: string | null; // Kapso lifecycle: 'production' | 'sandbox'
  status?: string | null;
  [k: string]: any;
}

interface KapsoNumbersPage {
  data: KapsoPhoneNumber[];
  meta?: { page?: number; per_page?: number; total_pages?: number; total_count?: number } | null;
}

/** List every WhatsApp number connected to the project for this API key (most
 *  recent first), paging through all pages. Used to auto-populate the
 *  `whatsapp_numbers` label lookup during sync. */
export async function listWhatsappNumbers(opts: KapsoClientOpts): Promise<KapsoPhoneNumber[]> {
  const out: KapsoPhoneNumber[] = [];
  const maxPages = 20; // safety bound; a project has a handful of numbers
  for (let page = 1; page <= maxPages; page++) {
    const res = await kapsoGet<KapsoNumbersPage>(opts, "/whatsapp/phone_numbers", {
      per_page: 100,
      page,
    });
    out.push(...(res.data ?? []));
    const totalPages = res.meta?.total_pages ?? 1;
    if (!res.data?.length || page >= totalPages) break;
  }
  return out;
}

export interface ListApiLogsParams {
  endpoint?: string;
  statusCode?: number;
  errorsOnly?: boolean;
  period?: string;
  limit?: number;
  after?: string;
}

export function listApiLogs(
  opts: KapsoClientOpts,
  p: ListApiLogsParams = {},
): Promise<KapsoPage<KapsoApiLog>> {
  return kapsoGet<KapsoPage<KapsoApiLog>>(opts, "/api_logs", {
    endpoint: p.endpoint,
    status_code: p.statusCode,
    errors_only: p.errorsOnly,
    period: p.period,
    limit: p.limit ?? 100,
    after: p.after,
  });
}

/** Extract the "next page" cursor from a Kapso paging object, if any. */
export function nextCursor(page: KapsoPage<unknown>): string | null {
  const c = page.paging?.cursors?.after ?? page.paging?.next ?? null;
  return c ? String(c) : null;
}

/**
 * Page through conversations following the `after` cursor. Bounded by
 * `maxPages` to avoid runaway loops on a single sync run.
 */
export async function listAllConversations(
  opts: KapsoClientOpts,
  params: ListConversationsParams,
  maxPages = 50,
): Promise<KapsoConversation[]> {
  const out: KapsoConversation[] = [];
  let after = params.after;
  for (let i = 0; i < maxPages; i++) {
    const page = await listConversations(opts, { ...params, after });
    out.push(...(page.data ?? []));
    const next = nextCursor(page);
    if (!next || (page.data?.length ?? 0) === 0) break;
    after = next;
  }
  return out;
}

/** Map a Kapso conversation object to a `conversations` row. Defensive about
 *  field names (platform list vs. webhook payload vs. kapso() extension). */
export function mapKapsoConversation(
  c: KapsoConversation,
  storeId: string,
): ConversationRow {
  return {
    store_id: storeId,
    kapso_conversation_id: String(c.id),
    phone_number_id: c.phone_number_id ?? null,
    started_at: c.created_at ?? null,
    status: c.status ?? null,
    message_count: c.kapso?.messages_count ?? c.messages_count ?? 0,
    last_message_at:
      c.last_active_at ?? c.kapso?.last_message_timestamp ?? null,
    raw: c,
  };
}

// ---------------------------------------------------------------------------
// Message timing — best-effort first-response time + inbound count per conv.
// Defensive about the message payload shape (direction + timestamp field names)
// and bounded to a single page; most sales conversations fit in 100 messages.
// ---------------------------------------------------------------------------

/** El instante de un mensaje crudo de Kapso, en ms. Null si no trae uno legible. */
export function messageTimeMs(m: unknown): number | null {
  return msgTimeMs(m);
}

function msgTimeMs(m: any): number | null {
  const t =
    m?.created_at ?? m?.timestamp ?? m?.inserted_at ?? m?.sent_at ?? m?.occurred_at ??
    m?.message_timestamp ?? m?.wa_timestamp ?? m?.kapso?.timestamp;
  if (t == null) return null;
  if (typeof t === "number") return t < 1e12 ? t * 1000 : t; // seconds → ms
  const s = String(t).trim();
  if (/^\d+$/.test(s)) {
    // Kapso sends the timestamp as a unix epoch *string* (e.g. "1782249525").
    const n = Number(s);
    return n < 1e12 ? n * 1000 : n; // seconds → ms (else already ms)
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function msgDirection(m: any): "inbound" | "outbound" | null {
  const d = String(m?.direction ?? m?.kapso?.direction ?? "").toLowerCase();
  if (d.includes("in")) return "inbound";
  if (d.includes("out")) return "outbound";
  if (typeof m?.is_inbound === "boolean") return m.is_inbound ? "inbound" : "outbound";
  if (typeof m?.from_me === "boolean") return m.from_me ? "outbound" : "inbound"; // bot = from_me
  return null;
}

/** Best-effort text of a message, across WhatsApp/Kapso payload shapes. */
function msgText(m: any): string {
  const t =
    m?.text?.body ??
    (typeof m?.text === "string" ? m.text : null) ??
    m?.body ??
    (typeof m?.content === "string" ? m.content : m?.content?.text) ??
    m?.message?.text?.body ??
    m?.message?.body ??
    (typeof m?.message?.content === "string" ? m.message.content : null) ??
    // Kapso's canonical rendered body — this is where TEMPLATE (HSM) messages
    // keep their text (the browse re-engagement template, etc.); they have no
    // `text.body`, so without this they rendered as empty bubbles.
    (typeof m?.kapso?.content === "string" ? m.kapso.content : null) ??
    m?.caption ??
    m?.kapso?.text ??
    "";
  return typeof t === "string" ? t : "";
}

function coordinateNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * La ubicación que trae un mensaje de Kapso (owner, 08-12-2026: «al menos que ya
 * la haya proporcionado por esa via en chatby o kapso»): la de un mensaje de
 * ubicación de WhatsApp (`location.latitude` / `location.longitude`, también
 * dentro de `message` o de `kapso`) o una coordenada escrita, como un enlace de
 * Google Maps con `?q=-12.12,-77.03` (`coordinateInText`, la misma regla que
 * Chatby). Solo un punto del Perú. Null si no trae ninguna. Pura.
 */
export function kapsoMessageLocation(m: any): { lat: number; lng: number } | null {
  const loc = m?.location ?? m?.message?.location ?? m?.kapso?.location ?? m?.kapso?.message_type_data?.location ?? null;
  const lat = coordinateNumber(loc?.latitude ?? loc?.lat);
  const lng = coordinateNumber(loc?.longitude ?? loc?.lng ?? loc?.long);
  if (lat !== null && lng !== null && inPeru(lat, lng)) return { lat, lng };
  return coordinateInText(msgText(m));
}

export interface ParsedMsg {
  t: number;
  dir: "inbound" | "outbound";
  text: string;
  image?: boolean; // image/media attachment (Yape voucher, product photo, …)
  id?: string | null; // Kapso message id (for dedup of vision checks)
  mediaUrl?: string | null; // stored media URL (to fetch the image bytes)
}

export type MediaKind = "image" | "audio" | "video" | "document" | "sticker";

/** Classify a message's media attachment (null = plain text / no media). */
function msgMediaKind(m: any): MediaKind | null {
  const t = m?.type ?? m?.message?.type;
  if (t === "image" || t === "audio" || t === "video" || t === "document" || t === "sticker") return t;
  if (m?.image) return "image";
  if (m?.sticker) return "sticker";
  if (m?.video) return "video";
  if (m?.audio) return "audio";
  if (m?.document) return "document";
  const ct: string =
    m?.kapso?.media_data?.content_type ??
    m?.kapso?.message_type_data?.content_type ??
    m?.media_data?.content_type ??
    "";
  if (typeof ct === "string" && ct) {
    if (ct.startsWith("image/")) return "image";
    if (ct.startsWith("audio/")) return "audio";
    if (ct.startsWith("video/")) return "video";
    if (ct.startsWith("application/") || ct.startsWith("text/")) return "document";
  }
  return null;
}

/** Kapso's stored, stable media URL for a message (null if none). Prefers the
 *  `kapso.media_url` extension (returned with `fields=kapso(default)`); the
 *  Meta `image.url`/`lookaside.fbsbx.com` link expires + needs auth, so it's a
 *  last resort only. Must be requested through the authenticated media proxy. */
function msgMediaUrl(m: any): string | null {
  const u = m?.kapso?.media_url ?? m?.kapso?.media_data?.url ?? m?.media_data?.url ?? null;
  return typeof u === "string" && u ? u : null;
}

/** Caption that travels with an image/video/document (separate from a text body). */
function msgCaption(m: any): string {
  const c =
    m?.image?.caption ??
    m?.video?.caption ??
    m?.document?.caption ??
    m?.kapso?.message_type_data?.caption ??
    null;
  return typeof c === "string" ? c : "";
}

/** Template (HSM) name + body parameters, when the message is a template send. */
function msgTemplate(m: any): { name: string | null; params: string[] } | null {
  const tpl = m?.template ?? m?.kapso?.message_type_data ?? m?.message_type_data ?? null;
  if (!tpl || typeof tpl !== "object") return null;
  const name = typeof tpl.name === "string" ? tpl.name : null;
  const comps = Array.isArray(tpl.components) ? tpl.components : [];
  const body = comps.find((c: any) => c?.type === "body");
  const params = Array.isArray(body?.parameters)
    ? body.parameters.map((p: any) => String(p?.text ?? "").trim()).filter(Boolean)
    : [];
  if (!name && !params.length) return null;
  return { name, params };
}

/** A conversation message normalized for display in the lead drawer. */
export interface ConversationMessage {
  id: string | null;
  dir: "inbound" | "outbound";
  t: number; // epoch ms
  text: string; // text body or media caption
  mediaKind: MediaKind | null;
  mediaUrl: string | null; // Kapso stored URL — fetch via the authenticated proxy
  status: string | null; // WhatsApp delivery status (sent/delivered/read/failed) — outbound
  /** La ubicación que trae el mensaje (`kapsoMessageLocation`), si trae una del Perú (08-12-2026). */
  location?: { lat: number; lng: number };
  templateName?: string | null; // template (HSM) name, when this is a template send
  templateParams?: string[]; // template body params (e.g. [nombre, producto])
}

/**
 * Normalize a raw Kapso message page (fetched with `fields=kapso(default)`) into
 * an ordered, display-ready transcript: text + media (Yape vouchers, product
 * photos) with their stable `media_url`. Pure + defensive about payload shapes;
 * messages without a usable timestamp are dropped, unknown direction defaults to
 * inbound. Oldest first.
 */
export function parseConversationMessages(rawMsgs: any[]): ConversationMessage[] {
  return (rawMsgs ?? [])
    .map((m): ConversationMessage | null => {
      const t = msgTimeMs(m);
      if (t == null) return null;
      const caption = msgCaption(m);
      const status = m?.kapso?.status ?? m?.status;
      const tpl = msgTemplate(m);
      const location = kapsoMessageLocation(m);
      return {
        id: m?.id != null ? String(m.id) : null,
        dir: msgDirection(m) ?? "inbound",
        t,
        text: msgText(m) || caption,
        mediaKind: msgMediaKind(m),
        mediaUrl: msgMediaUrl(m),
        status: typeof status === "string" ? status : null,
        ...(location ? { location } : {}),
        ...(tpl?.name ? { templateName: tpl.name } : {}),
        ...(tpl?.params.length ? { templateParams: tpl.params } : {}),
      };
    })
    .filter((m): m is ConversationMessage => m != null)
    .sort((a, b) => a.t - b.t);
}

/**
 * The product a re-engagement template was sent about: the LAST body parameter
 * of the first OUTBOUND message whose template name matches `templateName`. Our
 * browse template's params are [nombre, producto], so the product is last. Used
 * to recover a browse lead's product when its `cart_summary` was lost. Null when
 * no matching template message is found.
 */
export function templateProductParam(
  messages: ConversationMessage[],
  templateName: string | null | undefined,
): string | null {
  if (!templateName) return null;
  for (const m of messages) {
    if (m.dir === "outbound" && m.templateName === templateName && m.templateParams?.length) {
      return m.templateParams[m.templateParams.length - 1] ?? null;
    }
  }
  return null;
}

/**
 * Fetch a lead's full WhatsApp transcript for the drawer, oldest-first. Kapso
 * caps `limit` at 100, so page through the cursor (bounded by `maxPages`) and
 * concatenate. Requested with `fields=kapso(default)` so each message carries
 * its stable `media_url`. The first page may throw (the caller surfaces the
 * error); a later page failing just returns what was gathered so far.
 */
export async function fetchConversationTranscript(
  opts: KapsoClientOpts,
  conversationId: string,
  maxPages = 5,
): Promise<ConversationMessage[]> {
  const raw: any[] = [];
  let after: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    let page: KapsoPage<any>;
    try {
      page = await listMessages(opts, { conversationId, limit: 100, fields: "kapso(default)", after });
    } catch (e) {
      if (i === 0) throw e; // couldn't fetch even the first page → real error
      break; // already have some pages; stop on a later failure
    }
    const batch = page.data ?? [];
    raw.push(...batch);
    if (batch.length < 100) break; // partial page ⇒ last page
    const next = page.paging?.cursors?.after ?? page.paging?.next ?? null;
    if (!next) break;
    after = String(next);
  }
  // Dedupe by id (cursor pages shouldn't overlap, but be safe) + normalize.
  const seen = new Set<string>();
  const deduped = raw.filter((m) => {
    const id = m?.id != null ? String(m.id) : null;
    if (id == null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return parseConversationMessages(deduped);
}

/**
 * Merge several conversations' transcripts into ONE oldest-first stream, deduped
 * by id. Kapso splits a contact's chat into session-window "conversations" (each
 * its own id), so the drawer — which wants the whole history for a number —
 * concatenates their per-conversation transcripts and re-sorts by timestamp (`t`,
 * epoch ms; id as a stable tiebreak). Pure.
 */
export function mergeTranscripts(perConversation: ConversationMessage[][]): ConversationMessage[] {
  const seen = new Set<string>();
  const out: ConversationMessage[] = [];
  for (const list of perConversation) {
    for (const m of list) {
      const id = m.id != null ? String(m.id) : null;
      if (id != null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      out.push(m);
    }
  }
  return out.sort((a, b) => a.t - b.t || String(a.id ?? "").localeCompare(String(b.id ?? "")));
}

/**
 * A normalized Click-to-WhatsApp (CTWA) ad referral. Meta attaches a top-level
 * `referral` object to the FIRST inbound message of an ad/post-sourced
 * conversation; its presence means the lead came from a paid Meta entry point.
 */
export interface LeadReferral {
  // "meta_ad" = a structured Click-to-WhatsApp referral (a real, provable ad click,
  // carries the ad_id). "fb_web" = the weaker fallback: the customer reached the
  // SITE from a Facebook/IG link (utm_source=facebook, fbclid, a placement macro)
  // and then opened WhatsApp from a web button — could be paid OR organic, and
  // there's no ad_id to tie it to a specific campaign. Kept separate so the
  // "Meta Ads (campañas)" bucket stays trustworthy (only real ad clicks).
  //
  // "web" = the store's own WhatsApp button on a product page (WooCommerce,
  // 29-10-2026): «Hola, quiero pedir <producto>. Soy de … / … / …. <link>».
  // No Meta signal at all — before this they were null and counted as organic.
  //
  // "email" = the same button, opened from a marketing email: the product URL in
  // the message carries the email's mark (utm_source=resend…&utm_medium=email,
  // cod-core 0.10.75; owner, 05-12-2026). Same rule as the order drawer's
  // «Llegó por: Correo» (`orderArrival`).
  source: "meta_ad" | "fb_web" | "web" | "email";
  ad_id: string | null; // referral.source_id (Meta ad id) — null for fb_web and web
  ad_headline: string | null; // referral.headline (ad creative headline)
  ctwa_clid: string | null; // referral.ctwa_clid (click id, for Meta CAPI matching)
}

// Paid-Meta signals embedded in a pre-filled wa.me opening message (ad → site →
// "tengo una consulta" WhatsApp button) rather than a structured CTWA referral.
// These tokens essentially only appear in Meta ad destination URLs, so a customer
// message carrying one came from a Facebook/Instagram ad. No ad_id is available
// from the URL here, so we attribute the channel (Campaña) without a specific ad.
const META_AD_HINT_RE =
  /fbclid=|utm_source=(?:facebook|fb|meta|instagram|ig)\b|(?:facebook|instagram)_(?:mobile_feed|desktop_feed|feed|stories|reels|marketplace)/i;

/** Pull the Meta ad attribution off a raw Kapso message page (null = organic).
 *  Prefers the structured CTWA `referral` (carries the real ad_id); falls back to
 *  a Meta ad link inside the customer's opening message (channel only, no ad_id). */
export function extractReferral(rawMsgs: any[]): LeadReferral | null {
  // 1) Structured CTWA referral — preferred (has the real ad_id).
  for (const m of rawMsgs ?? []) {
    const ref = m?.referral ?? m?.message?.referral ?? m?.kapso?.referral;
    if (ref && typeof ref === "object" && (ref.source_id || ref.source_type || ref.ctwa_clid || ref.headline)) {
      return {
        source: "meta_ad",
        ad_id: ref.source_id != null ? String(ref.source_id) : null,
        ad_headline: typeof ref.headline === "string" ? ref.headline : null,
        ctwa_clid: typeof ref.ctwa_clid === "string" ? ref.ctwa_clid : null,
      };
    }
  }
  // 2) Fallback: a Facebook/IG link in a customer (inbound) message — they reached
  //    the SITE from Meta and opened WhatsApp from a web button. NOT a direct ad
  //    click (no CTWA referral, no ad_id) and possibly organic, so it's the weaker
  //    "fb_web" source, kept out of the provable "meta_ad" (campañas) bucket.
  for (const m of rawMsgs ?? []) {
    if (msgDirection(m) !== "inbound") continue;
    if (META_AD_HINT_RE.test(msgText(m))) {
      return { source: "fb_web", ad_id: null, ad_headline: null, ctwa_clid: null };
    }
  }
  // 3) A marketing email: a customer message whose link carries an email's mark
  //    (cod-core 0.10.75 adds it to the web button's product URL). After Meta, so
  //    a real ad click wins; before the plain web button, which it refines.
  for (const m of rawMsgs ?? []) {
    if (msgDirection(m) !== "inbound") continue;
    if (hasEmailMark(msgText(m))) {
      return { source: "email", ad_id: null, ad_headline: null, ctwa_clid: null };
    }
  }
  // 4) The store's own web button (MOM §17.4): a customer message that is the
  //    button's prefilled text. Last, so a Meta signal always wins.
  for (const m of rawMsgs ?? []) {
    if (msgDirection(m) !== "inbound") continue;
    if (isWebButtonMessage(msgText(m))) {
      return { source: "web", ad_id: null, ad_headline: null, ctwa_clid: null };
    }
  }
  return null;
}

/**
 * ¿Algún enlace del texto trae la marca de un correo? `utm_source` de un remitente
 * de correo o `utm_medium` e-mail/newsletter: la regla de «Llegó por: Correo»
 * (`orderArrival`, lib/order-origin.ts; MOM §17.4.2).
 */
export function hasEmailMark(text: string | null | undefined): boolean {
  if (!text || !/utm_/i.test(text)) return false;
  for (const raw of text.match(/https?:\/\/\S+/gi) ?? []) {
    let url: URL;
    try {
      url = new URL(raw.replace(/[),.;:!?»"']+$/, ""));
    } catch {
      continue;
    }
    const source = (url.searchParams.get("utm_source") ?? "").trim().toLowerCase();
    const medium = (url.searchParams.get("utm_medium") ?? "").trim().toLowerCase();
    if (EMAIL_SOURCES.has(source) || /(^|[^a-z])e-?mail([^a-z]|$)|newsletter/.test(medium)) return true;
  }
  return false;
}

/** The product page's WhatsApp button: «quiero pedir … https://…/products/…»,
 *  or the location it asks for first («Soy de Lima / Lima / Ate»). */
const WEB_BUTTON_RE = /\bquiero pedir\b[\s\S]*https?:\/\/\S+\/products\//i;

export function isWebButtonMessage(text: string | null | undefined): boolean {
  if (!text) return false;
  return WEB_BUTTON_RE.test(text) || parseWebLocation(text) !== null;
}

export interface OrderSignals {
  district: string | null;
  /**
   * «Soy de Depto / Provincia / Distrito»: lo que la clienta eligió en la web
   * antes de saltar al WhatsApp (lib/web-location.ts). Si lo trae, su distrito
   * es `district`: está elegido de una lista, no escrito en el chat.
   */
  web_location: WebLocation | null;
  cart_value: number | null;
  cart_item_count: number | null;
  cart_summary: string | null;
}

// Frases de TOTAL que anclan un "pedido armado" en un mensaje del bot. El ancla
// es siempre una frase de total con monto — nunca una mera mención de producto —
// para que "carrito" siga significando pedido armado. Orden: explícitas primero.
// "total del envío: S/ 10" NO calza en ninguna (el genérico exige el monto
// inmediatamente después de "total", sin palabras de por medio).
const ORDER_TOTAL_RES: RegExp[] = [
  /(?:total\s+a\s+pagar|total\s+del?\s+pedido|monto\s+(?:total|a\s+pagar))\s*:?\s*(?:es\s+|ser[ií]an?\s+|de\s+)?s\/\.?\s*([\d.,]+)/i,
  /(?:total\s+a\s+pagar|total\s+del?\s+pedido|monto\s+(?:total|a\s+pagar))\s*:?\s*(?:es\s+|ser[ií]an?\s+|de\s+)?([\d.,]+)\s*soles\b/i,
  /\btotal\s*:?\s*(?:es\s+|ser[ií]an?\s+|de\s+)?s\/\.?\s*([\d.,]+)/i,
  /\btotal\s*:?\s*(?:es\s+|ser[ií]an?\s+|de\s+)?([\d.,]+)\s*soles\b/i,
];

function matchOrderTotal(text: string): number | null {
  for (const re of ORDER_TOTAL_RES) {
    const m = text.match(re);
    if (m) return Number(m[1]!.replace(/,/g, "")) || null;
  }
  return null;
}

/** Líneas de ítems dentro de un resumen de pedido (solo se llama sobre mensajes
 *  que YA calzaron un total): "- 3 x Producto", "- 2 unidades de Producto" y
 *  "• Producto x2". Títulos que son puro precio se descartan. */
function parseSummaryItems(text: string): { qty: number; title: string }[] {
  const items: { qty: number; title: string }[] = [];
  const push = (qty: number, title: string) => {
    const t = title.trim();
    if (t && !/^s\/\.?\s*[\d.,]*$/i.test(t)) items.push({ qty, title: t });
  };
  for (const line of text.split(/\n/)) {
    let m = line.match(/^[\s\-•*]*(\d+)\s*x\s+(.+)$/i);
    if (m) {
      push(Number(m[1]), m[2]!);
      continue;
    }
    m = line.match(/^[\s\-•*]*(\d+)\s*(?:und\.?|unid\.?|unidad(?:es)?)\s*(?:de\s+)?(.+)$/i);
    if (m) {
      push(Number(m[1]), m[2]!);
      continue;
    }
    m = line.match(/^[\s\-•*]*(.{3,}?)\s+x\s?(\d+)\s*(?:[-–—:(].*)?$/i);
    if (m && !/^(?:talla|color|tama[nñ]o|medida)\b/i.test(m[1]!.trim())) {
      push(Number(m[2]), m[1]!);
    }
  }
  return items;
}

// Respuestas que NO son un lugar: puro relleno conversacional ("ok gracias",
// "sí claro") o una cantidad ("3", "3x2") — el cliente suele contestar la
// promo, no el distrito.
const LOCATION_FILLER_RE =
  /^(?:(?:ok(?:ay)?|s[ií]|ya|no|gracias|listo|bueno|claro|hola|buenas|dale|perfecto|genial)\b[\s!.,]*)+$/i;
// Arranques que delatan que la captura NO es un lugar: frase conversacional
// ("cuando quieras ver más modelos…", "que lo veas"), marketing ("todas las
// ciudades", "a nivel nacional", "a domicilio"), tiempos ("en el transcurso
// del día", "en la tarde") o residuos ("vivo en un departamento", "estoy en
// camino/casa/el trabajo"). Se evalúa tras quitar el artículo inicial.
const NOT_A_PLACE_RE =
  /^(?:en|de|del|al|tod[oa]s?|cualquier|nivel|domicilio|provincias|cuando|que|como|si|d[oó]nde|donde|gratis|recibir|coordinar|confirmar|transcurso|horario|d[ií]as?|madrugada|mañana|tarde|noche|semana|departamento|provincia|ciudad|distrito|zona|casa|depa|camino|trabajo|oficina|centro|momento|reuni[oó]n)\b/i;

/** ¿El texto PARECE un lugar? Corto (≤4 palabras — cubre "San Juan de
 *  Lurigancho"), sin dígitos y sin arranque de frase/relleno. Mata capturas
 *  conversacionales del eco ("te lo envío para cuando quieras…"). */
function looksLikePlace(s: string): boolean {
  if (s.length < 3 || /\d/.test(s)) return false;
  if (s.split(/\s+/).length > 4) return false;
  return !NOT_A_PLACE_RE.test(s);
}

// Palabras que delatan que la respuesta es conversación y no un lugar: el
// saludo con que abre un anuncio («¡Hola! Quiero más información»), el precio,
// el aplazamiento («Gracias mañana te llamo»), la talla, el medio de envío
// («Shalom», «agencia») o la respuesta a otro botón («Sí, la misma»). Sacadas de
// los 705 distritos distintos de la cola del 04-10-2026: todas estaban
// guardadas como distrito. Un lugar que las contenga y que reconocemos
// («Arequipa cuanto tarda en llegar», «huancayo mismo») pasa igual, porque eso
// se mira antes.
const CONVERSATIONAL_RE =
  /\b(?:hola|buen[oa]s (?:d[ií]as|tardes?|noches)|gracias|graias|precios?|cu[aá]nt[oa]s?|cuesta|costo|caros?|estafa|quiero|quisiera|kiero|queria|deseo|busco|duda|informaci[oó]n|info|deja|dejen|escrib\w*|comunic\w*|consult\w*|confirm\w*|avis\w*|momento|despu[eé]s|luego|hoy|ma[ñn]ana|lunes|martes|mi[eé]rcoles|jueves|viernes|semana|llamo|llamar|llamen|llamada|ok|okey|vale|bien|todav[ií]a|favor|porfa\w*|verdad|ocupad[oa]|interesa|amig[oa]|se[ñn]orita|srta|joven|estimad[oa]|tallas?|modelos?|cat[aá]logo|pedido|pedir|pido|pide|dinero|pagar?|compr[ao]r?|compre|tratamiento|consumir|producto|sirve|garant[ií]a|receta|yape|tengo|tiene|tienen|puedo|puede|mism[oa]|agencia|shalom|olva|oficina|delivery|muy|pero|tambi[eé]n|es[aeo]|algun\w*|alg[uú]n|ningun\w*|c[oó]mo|cu[aá]l(?:es)?|cu[aá]ndo|necesit\w*|disculp\w*|trabajar|ficha|env[ií]ame|m[aá]ndame|d[ií]game|d[eé]jame|dame|efecto|herpes|peso|di[aá]lisis|diab[eé]tic\w*|colesterol|ri[ñn]ones|h[ií]gado|c[aá]ncer|enero|febrero|marzo|abril|junio|julio|agosto|se(?:p|)tiembre|octubre|noviembre|diciembre)\b/i;

// Frases del propio bot. El eco las tomaba por distrito cuando el cliente no
// contestaba («…el envío para indicarte bien 🚚», 130 leads de la cola): un
// verbo con pronombre pegado (indicarte, coordinarlo, dejártelo,
// coordinándolo), un «tu», la pregunta «¿Lima o provincia?» o el formato del
// bot (asteriscos, dos puntos) no son nunca un lugar.
const BOT_PHRASE_RE =
  /\b(?:tu|tus)\b|\b[a-záéíóúñ]+(?:ar|er|ir|ár|ér|ír|ando|endo|ándo|éndo)(?:te|lo|la|los|las|le|les|me|se|telo|tela|selo)\b|\blima o\b|\bo (?:en )?provincias?\b|[*:]/i;

const TAPPED_OPTION_RE = /^\s*selected:\s*/i;

/**
 * La opción que tocó la clienta, si el mensaje es la respuesta a un botón o a una
 * lista del bot: Kapso la entrega como «Selected: Lima». Null si la escribió. Pura.
 */
export function tappedOption(text: string | null | undefined): string | null {
  const t = text ?? "";
  return TAPPED_OPTION_RE.test(t) ? t.replace(TAPPED_OPTION_RE, "").trim() || null : null;
}

const REACTION_RE = /^\s*reacted with (\S+) to message\b/i;

/**
 * El emoji, si el mensaje es una reacción a otro: Kapso la entrega como «Reacted
 * with 👍 to message wamid.…». Null si no lo es. Pura.
 */
export function reactionEmoji(text: string | null | undefined): string | null {
  return REACTION_RE.exec(text ?? "")?.[1] ?? null;
}

function cleanReply(text: string): string {
  return text.replace(TAPPED_OPTION_RE, "").trim().replace(/\s+/g, " ");
}

/**
 * ¿La respuesta del cliente a la pregunta de ubicación es un lugar?
 *
 * Antes bastaba con que fuera corta y no fuera pregunta, y así se guardaron
 * como distrito «Precio», «¡Hola! Quiero más información» o «Gracias mañana te
 * llamo». Ahora pasa un lugar que reconocemos (lib/lead-coverage.ts), la
 * respuesta al botón «¿Lima o provincia?», o un texto corto, sin números y sin
 * palabras de conversación — que es como se ve un distrito chico que no está
 * en ninguna lista («Chocope», «Huantar»), y no hay que perderlo.
 */
export function isPlaceReply(text: string): boolean {
  const d = cleanReply(text);
  if (!d || d.length > 40 || d.includes("?")) return false;
  if (LOCATION_FILLER_RE.test(d) || /^[\d\sx×]+$/i.test(d)) return false;
  if (/^(?:lima|provincias?)$/i.test(d)) return true;
  if (mentionsKnownPlace(d)) return true;
  return (
    d.split(" ").length <= 4 &&
    !/\d/.test(d) &&
    /[a-záéíóúñü]{3}/i.test(d) && // ni «👍» ni «M»
    !CONVERSATIONAL_RE.test(d) &&
    !BOT_PHRASE_RE.test(d)
  );
}

/**
 * Extract buyer-intent signals from a conversation's messages. The bots collect
 * these in-chat (no Shopify draft order is created):
 *   - district: la respuesta del cliente al ÚLTIMO prompt de ubicación del bot.
 *     "distrito" vale siempre (bot clásico de Aurela); ciudad/provincia/
 *     departamento/"¿dónde…enviamos?" solo si el mensaje es una PREGUNTA (para
 *     no confundir marketing — "envíos a todas las ciudades" — con un prompt).
 *     Fallbacks: el eco del bot ("Envío: gratis a Ate") y, al final, la
 *     ubicación espontánea del cliente ("soy de Arequipa", "vivo en Comas") —
 *     clave para Kenku, que vende a nivel nacional y cuyo guion no siempre
 *     pregunta "distrito".
 *   - cart: el resumen de pedido del bot, anclado en una frase de total con
 *     monto (variantes en ORDER_TOTAL_RES) + líneas de ítems.
 * Pure + defensive: unknown formats just yield nulls.
 */
export function parseOrderSignals(msgs: ParsedMsg[]): OrderSignals {
  // District. The bot re-asks several times, so the FIRST reply is usually
  // about something else (qty). Use the LAST prompt's reply.
  const isLocationPrompt = (text: string): boolean =>
    /distrito/i.test(text) ||
    (/[?¿]/.test(text) && /(?:provincia|ciudad|departamento|d[oó]nde\s+.{0,24}(?:env[ií]|entreg))/i.test(text));
  let district: string | null = null;
  let web_location: WebLocation | null = null;
  for (const m of msgs) {
    if (m.dir !== "inbound") continue;
    const loc = parseWebLocation(m.text);
    if (loc) web_location = loc; // last wins
  }
  if (web_location) district = web_location.district.slice(0, 40);
  for (let i = msgs.length - 1; !district && i >= 0; i--) {
    if (msgs[i]!.dir !== "outbound" || !isLocationPrompt(msgs[i]!.text)) continue;
    const reply = msgs.slice(i + 1).find((x) => x.dir === "inbound" && x.text.trim());
    if (reply && isPlaceReply(reply.text)) district = cleanReply(reply.text);
    break; // last prompt wins
  }
  if (!district) {
    for (const m of msgs) {
      if (m.dir !== "outbound") continue;
      const echo =
        m.text.match(/env[ií]o[^\n]*?\s(?:a|para)\s+([A-Za-zÁÉÍÓÚÑáéíóúñ][^\n.,!?]*)/i) ??
        m.text.match(/entrega\s+(?:en|para|a)\s+([A-Za-zÁÉÍÓÚÑáéíóúñ][^\n.,!?]*)/i);
      if (echo) {
        const e = echo[1]!.trim().replace(/\s+/g, " ");
        // El eco sale de una PREGUNTA del bot («¿El envío es para Lima o
        // provincia?»): eso es lo que pregunta, no lo que el cliente contestó.
        const after = m.text.slice((echo.index ?? 0) + echo[0].length).trimStart();
        if (after.startsWith("?")) continue;
        // Valida SIN el artículo ("La Molina" → "Molina" pasa el filtro) pero
        // guarda el texto original. Y tiene que ser un lugar que reconocemos:
        // el texto del bot dice de todo después de «envío … para» —«para
        // indicarte bien 🚚», «para dejártelo listo», «a tu zona»—, y cuando el
        // cliente no contestaba, eso quedaba como su distrito.
        if (looksLikePlace(e.replace(/^(?:el|la|los|las|un|una)\s+/i, "")) && mentionsKnownPlace(e)) {
          district = e.slice(0, 40); // last wins
        }
      }
    }
  }
  // Último recurso: el cliente lo dice espontáneamente. Se limpia el artículo y
  // el "departamento/ciudad de …"; un residuo que no es lugar se descarta.
  if (!district) {
    for (const m of msgs) {
      if (m.dir !== "inbound") continue;
      const v = m.text.match(
        /(soy de|vivo en|estoy en|me encuentro en|mi (?:distrito|ciudad|provincia) es)\s+([a-záéíóúñü][a-záéíóúñü\s]{1,38}?)(?=\s+(?:y|pero|que|para|porque|cerca)\b|[.,;!?\n]|$)/i,
      );
      if (!v) continue;
      let d = v[2]!.trim().replace(/\s+/g, " ");
      d = d.replace(/^(?:el|la|los|las|un|una|mi)\s+/i, "");
      d = d.replace(/^(?:departamento|provincia|ciudad|distrito|zona)\s+(?:de\s+)?/i, "");
      // «Estoy en» dice dónde está ahora, no dónde vive («estoy en diálisis»,
      // «estoy en clase»): solo cuenta si nombra un lugar que reconocemos.
      const situacion = /^(?:estoy|me encuentro)/i.test(v[1]!);
      if (looksLikePlace(d) && !CONVERSATIONAL_RE.test(d) && (!situacion || mentionsKnownPlace(d))) {
        district = d.slice(0, 40); // last wins
      }
    }
  }

  // Cart: the bot's order summary, anchored on a money-total phrase.
  let cart_value: number | null = null;
  let cart_item_count: number | null = null;
  let cart_summary: string | null = null;
  for (const m of msgs) {
    if (m.dir !== "outbound") continue;
    const total = matchOrderTotal(m.text);
    if (total == null) continue;
    cart_value = total;
    const items = parseSummaryItems(m.text);
    if (items.length) {
      cart_item_count = items.reduce((s, it) => s + it.qty, 0);
      const titles = items
        .map((it) => it.title.replace(/\s*\(.*$/, "").replace(/:\s*s\/.*$/i, "").trim())
        .filter(Boolean);
      cart_summary =
        titles.slice(0, 3).join(", ") + (titles.length > 3 ? ` +${titles.length - 3}` : "");
    } else {
      cart_item_count = 1; // summary present but no parseable line items
    }
    break; // first summary wins
  }
  return { district, web_location, cart_value, cart_item_count, cart_summary: cart_summary || null };
}

// Payment / Yape-Shalom detection. Aurela's bot reserves a Shalom-pickup order
// by asking for a Yape "adelanto" (advance) + a "voucher" screenshot; the
// customer replies with the receipt as an IMAGE (no text, so the cart/text
// parser alone can't see it). A real advance is signalled by any of:
//   - the bot/agent confirming it ("pago recibido", "recibí tu voucher"), or
//   - the customer sending an image right after the bot requested the adelanto, or
//   - the customer stating they paid ("ya yapeé", "número de operación", …).
const PAYMENT_CONFIRMED_RE =
  /pago\s+(recibido|confirmado|verificado)|recib[ií]\s+(tu|el)\s+(pago|yape|voucher|adelanto|comprobante)|adelanto\s+(recibido|confirmado)/i;
const CUSTOMER_PAID_RE =
  /\b(ya\s+)?(te\s+)?yape[eé]|yapead|ya\s+(pagu[eé]|deposit[eé]|transfer[ií])|ya\s+(hice|realic[eé])[^.]{0,18}(pago|adelanto|dep[oó]sito)|comprobante|constancia|n[uú]mero\s+de\s+operaci[oó]n|operaci[oó]n\s*[:#]/i;

/**
 * Detect a Yape/Shalom advance payment from a conversation's messages.
 * Confirmed ONLY from TEXT/caption signals: the customer states they paid
 * (`CUSTOMER_PAID_RE` — "ya yapeé", "comprobante", "número de operación", …) or
 * the bot/agent confirms receipt (`PAYMENT_CONFIRMED_RE`).
 *
 * A bare inbound IMAGE is deliberately NOT treated as a voucher: a screenshot of
 * a conversation, a product, or a document must not fire the "Yape/Shalom por
 * verificar" alert. Telling a real Yape receipt apart from any other image needs
 * its CONTENT (Yape logo/interfaz, monto, fecha/hora, destinatario "Grupo GF
 * SAC", estado "Pago realizado/Transferencia exitosa/Yapeaste", nº de operación)
 * — i.e. vision/OCR, which layers on separately when enabled. Image captions ARE
 * scanned (folded into `text` upstream), so a voucher sent with "ya pagué" still
 * fires.
 */
export function detectYapePayment(msgs: ParsedMsg[]): boolean {
  for (const m of msgs) {
    const text = m.text ?? "";
    if (m.dir === "outbound") {
      if (PAYMENT_CONFIRMED_RE.test(text)) return true;
    } else if (CUSTOMER_PAID_RE.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * A bare inbound IMAGE that the text detector could NOT confirm as a payment,
 * but which arrived after the bot/agent asked for the Yape "adelanto"/voucher —
 * i.e. a candidate the vision layer should look at before firing the alert.
 */
export interface VoucherCandidate {
  messageId: string;
  mediaUrl: string;
}

// The bot/agent asking the customer to pay the advance and send the receipt
// ("adelanto", "yapéame al …", "envíame el voucher/comprobante/captura"). An
// inbound image AFTER such a request — with no confirming text — is the exact
// case where a screenshot could be a real voucher OR just an unrelated capture,
// so it's what the vision check is for. Deliberately does NOT match a bare
// "Yape" (payment-method mention, e.g. "aceptamos Yape") — only a request/action
// ("yapéa(me)", "adelanto", "voucher", …) opens the candidate window.
const VOUCHER_REQUEST_RE =
  /adelanto|voucher|comprobante|constancia|dep[oó]sito|pantallazo|captura|yape[aá]|n[uú]mero\s+de\s+cuenta/i;

/**
 * Collect inbound images that MIGHT be Yape vouchers: an image, sent by the
 * customer, after the bot/agent requested the advance/voucher. Bare screenshots
 * with no request context are skipped (they'd be product photos, chats, etc.).
 * Deduped by message id; needs both a message id and a media URL to be fetchable.
 * Pure + exported for testing.
 */
export function collectVoucherCandidates(msgs: ParsedMsg[]): VoucherCandidate[] {
  let requestedAt: number | null = null;
  for (const m of msgs) {
    if (m.dir === "outbound" && VOUCHER_REQUEST_RE.test(m.text)) {
      requestedAt = m.t;
      break; // first request opens the window
    }
  }
  if (requestedAt == null) return [];
  const out: VoucherCandidate[] = [];
  const seen = new Set<string>();
  for (const m of msgs) {
    if (m.dir !== "inbound" || !m.image || m.t < requestedAt) continue;
    const id = m.id ?? null;
    const url = m.mediaUrl ?? null;
    if (!id || !url || seen.has(id)) continue;
    seen.add(id);
    out.push({ messageId: id, mediaUrl: url });
  }
  return out;
}

/** Cap for the stored first-message snippet — it's an opener hint for the
 *  advisor, not a transcript.
 *
 *  Subió de 240 a 600. En 240 se cortaban 494 mensajes, 413 de ellos con el
 *  link de un producto, y el corte caía a veces DENTRO de la URL: de ahí salían
 *  handles rotos como `…-60-softge` o `keratin`. El producto ya no depende de
 *  este campo —se extrae del mensaje ENTERO antes de recortar, ver
 *  `last_product_handle`—, pero un gancho partido a la mitad tampoco le sirve a
 *  quien va a llamar. */
export const FIRST_INBOUND_TEXT_MAX = 600;

/**
 * El último producto que la clienta enlazó, mirando la conversación entera.
 *
 * Recorre de atrás hacia adelante y para en el primer link que encuentra: es el
 * más reciente, y es el único que describe lo que quiere hoy.
 */
function ultimoProductoEnlazado(
  msgs: readonly { dir: "inbound" | "outbound"; text: string }[],
): string | null {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i]!;
    if (m.dir !== "inbound") continue;
    const handle = leadProductHandle(m.text);
    if (handle) return handle;
  }
  return null;
}

export interface ConversationSignals extends OrderSignals {
  /** Customer-only evidence for product attribution, before text truncation. */
  product_messages?: { text: string; at: string; id: string | null; direction: string }[];
  inbound_count: number;
  first_response_seconds: number | null;
  /** What the customer actually wrote first (text or media caption), trimmed.
   *  Null when the opener carried no words (e.g. a bare image). */
  first_inbound_text: string | null;
  /**
   * El handle del ÚLTIMO producto que la clienta enlazó en la conversación.
   *
   * Es el que contesta «qué quiere AHORA», que es la pregunta de la cola. Tres
   * cosas lo separan de mirar `first_inbound_text`:
   *
   *   1. Mira TODOS los mensajes entrantes, no el primero. 1.301 leads abren
   *      con un «hola» corto y mandan el link después; para ellos el primer
   *      mensaje no dice nada.
   *   2. Gana el ÚLTIMO. Quien vuelve meses después por otro producto trae uno
   *      nuevo, y el lead es la misma fila de siempre (`store_id, phone`).
   *   3. Se lee del texto COMPLETO, antes del recorte, así que un mensaje largo
   *      ya no parte la URL.
   */
  last_product_handle: string | null;
  yape: boolean;
  referral: LeadReferral | null;
  // Inbound images (post voucher-request) the text detector did not confirm — a
  // vision check reads these to decide the alert. Empty when the flow doesn't
  // apply. Always present so the ingest gate can iterate without a null check.
  voucherCandidates: VoucherCandidate[];
}

/**
 * First-response timing + inbound count + buyer-intent signals (district, cart)
 * for a conversation, from a single message page. Returns null if messages
 * can't be read. Never throws.
 */
export async function fetchConversationSignals(
  opts: KapsoClientOpts,
  conversationId: string,
): Promise<ConversationSignals | null> {
  let page: KapsoPage<any>;
  try {
    page = await listMessages(opts, { conversationId, limit: 100 });
  } catch {
    return null;
  }
  const referral = extractReferral(page.data ?? []);
  const msgs = (page.data ?? [])
    // Fold the image caption into `text` so a voucher sent WITH a payment note
    // ("ya pagué", "mi comprobante") still trips the Yape text detector, while a
    // bare screenshot (no words) does not. Keep id + media URL so a bare voucher
    // image can be handed to the vision check (collectVoucherCandidates).
    .map((m) => ({
      t: msgTimeMs(m),
      dir: msgDirection(m),
      text: [msgText(m), msgCaption(m)].filter(Boolean).join(" ").trim(),
      // Strictly an image (not any media): a voice note / document must not be
      // sent to the vision check as a fake image. `msgMediaKind` reads the real
      // type/content-type, so a captionless audio is classified as audio, not
      // image.
      image: msgMediaKind(m) === "image",
      id: m?.id != null ? String(m.id) : null,
      mediaUrl: msgMediaUrl(m),
    }))
    .filter(
      (
        m,
      ): m is {
        t: number;
        dir: "inbound" | "outbound";
        text: string;
        image: boolean;
        id: string | null;
        mediaUrl: string | null;
      } => m.t != null && m.dir != null,
    )
    .sort((a, b) => a.t - b.t);
  if (!msgs.length) return null;

  const inbound_count = msgs.filter((m) => m.dir === "inbound").length;
  const firstInbound = msgs.find((m) => m.dir === "inbound");
  let first_response_seconds: number | null = null;
  if (firstInbound) {
    const reply = msgs.find((m) => m.dir === "outbound" && m.t >= firstInbound.t);
    if (reply) first_response_seconds = Math.max(0, Math.round((reply.t - firstInbound.t) / 1000));
  }
  return {
    inbound_count,
    first_response_seconds,
    product_messages: msgs.filter((m) => m.dir === "inbound").map((m) => ({
      text: m.text, at: new Date(m.t).toISOString(), id: m.id, direction: m.dir,
    })),
    first_inbound_text: (firstInbound?.text ?? "").trim().slice(0, FIRST_INBOUND_TEXT_MAX) || null,
    last_product_handle: ultimoProductoEnlazado(msgs),
    yape: detectYapePayment(msgs),
    referral,
    voucherCandidates: collectVoucherCandidates(msgs),
    ...parseOrderSignals(msgs),
  };
}

// Only ever pull media from Kapso's own hosts (the stored blob on app.kapso.ai,
// or a future api.kapso.ai variant). Message data is external input, so this
// allowlist stops a crafted media_url from turning the fetch into an SSRF.
const KAPSO_MEDIA_HOSTS = new Set(["app.kapso.ai", "api.kapso.ai"]);
const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const MAX_IMAGE_REDIRECTS = 4;
// Cap raw bytes so a huge upload can't blow the request budget; the Messages API
// rejects images over ~5MB base64 anyway (base64 inflates ~33%).
const MAX_IMAGE_BYTES = 3_500_000;

function isAllowedMediaUrl(u: URL): boolean {
  return u.protocol === "https:" && KAPSO_MEDIA_HOSTS.has(u.hostname);
}

/**
 * Fetch a Kapso-hosted image and return it base64-encoded (+ its content-type),
 * authenticated with the store's Kapso key. Host-allowlisted, size-capped,
 * timeout-bounded. Returns null on any problem — NEVER throws (callers treat a
 * null as "couldn't read the image", not an error).
 *
 * Redirects are followed MANUALLY (Kapso 3xx's the stored blob to a signed
 * storage CDN) so the store's `X-API-Key` is sent ONLY while the request stays
 * on an allowlisted Kapso host. Node's `fetch` (undici) does NOT strip custom
 * headers on cross-origin redirects, so `redirect: "follow"` would leak the key
 * to the CDN. Once we leave Kapso, the (signed) URL needs no key, so we drop it.
 */
export async function fetchKapsoImageBase64(
  opts: KapsoClientOpts,
  mediaUrl: string,
): Promise<{ base64: string; contentType: string | null } | null> {
  let url: URL;
  try {
    url = new URL(mediaUrl);
  } catch {
    return null;
  }
  if (!isAllowedMediaUrl(url)) return null;

  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop++) {
      const onKapso = isAllowedMediaUrl(url);
      const res = await doFetch(url.toString(), {
        // Send the key only on Kapso's own hosts; never carry it to a CDN.
        headers: onKapso ? { "X-API-Key": opts.apiKey } : {},
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return null;
        let next: URL;
        try {
          next = new URL(loc, url); // resolve relative Location against current
        } catch {
          return null;
        }
        if (next.protocol !== "https:") return null; // never downgrade / non-http scheme
        url = next;
        continue; // re-evaluate auth for the new origin on the next hop
      }
      if (!res.ok) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
      return {
        base64: Buffer.from(buf).toString("base64"),
        contentType: res.headers.get("content-type"),
      };
    }
    return null; // too many redirects
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Leads: rich conversation fetch (page-based) + lead extraction + handoff parse
// ---------------------------------------------------------------------------

export interface KapsoPaged<T> {
  data: T[];
  meta?: { page?: number; per_page?: number; total_pages?: number; total_count?: number };
  paging?: KapsoPage<T>["paging"];
}

export interface ListRichParams {
  phoneNumberId?: string;
  status?: "active" | "ended";
  lastActiveAfter?: string;
  page?: number;
  perPage?: number;
}

export function listConversationsRichPage(
  opts: KapsoClientOpts,
  p: ListRichParams = {},
): Promise<KapsoPaged<KapsoConversation>> {
  return kapsoGet<KapsoPaged<KapsoConversation>>(opts, "/whatsapp/conversations", {
    phone_number_id: p.phoneNumberId,
    status: p.status,
    last_active_after: p.lastActiveAfter,
    page: p.page ?? 1,
    per_page: p.perPage ?? 100,
  });
}

/** Page through conversations (rich fields). Stops at `sinceIso` or maxPages. */
export async function fetchAllConversationsRich(
  opts: KapsoClientOpts,
  p: ListRichParams,
  sinceIso?: string | null,
  maxPages = 50,
): Promise<KapsoConversation[]> {
  const out: KapsoConversation[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await listConversationsRichPage(opts, { ...p, page });
    const batch = res.data ?? [];
    out.push(...batch);
    const total = res.meta?.total_pages ?? page;
    const oldest = batch[batch.length - 1]?.last_active_at;
    if (!batch.length || page >= total) break;
    if (sinceIso && oldest && oldest <= sinceIso) break; // list is newest-first
  }
  return out;
}

export interface LeadSeed {
  /** NULL cuando el cliente adoptó un username y dejó de compartir su número
   *  (0105). En ese caso la identidad es `bsuid`, que pasa a ser obligatorio. */
  phone: string | null;
  wa_id: string | null;
  /** BSUID: identidad de WhatsApp scopeada al portfolio. Ver 0103. Desde la 0105
   *  es la clave ALTERNATIVA cuando no hay teléfono. */
  bsuid: string | null;
  username: string | null;
  name: string | null;
  kapso_conversation_id: string;
  phone_number_id: string | null; // destination WhatsApp business number
  last_interaction_at: string | null;
  first_seen_at: string | null;
  last_inbound_at?: string | null;
}

/** Un BSUID es `PE.xxxx…`, con el segmento ENT en la variante "parent". Se valida
 *  la forma antes de guardarlo para que un teléfono mal ruteado no termine en la
 *  columna de identidad (ni al revés). */
const BSUID_RE = /^[A-Za-z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;
const asBsuid = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s && BSUID_RE.test(s) ? s : null;
};

/**
 * Extract the lead identity from a Kapso conversation (null if no phone).
 *
 * Devolver null descarta la conversación ENTERA: el lead no se crea. Desde la
 * 0105 eso solo pasa cuando NO HAY NINGUNA identidad — ni teléfono ni BSUID —
 * porque una fila así no se puede contactar ni volver a encontrar en la próxima
 * sincronización. Un cliente que adoptó un username llega sin teléfono y sí
 * genera lead, con `bsuid` como clave. `syncStoreLeads` sigue contando los que
 * vienen sin número en `sinTelefono`, que ahora mide adopción y no pérdida.
 */
export function conversationToLeadSeed(c: KapsoConversation): LeadSeed | null {
  const phone = normalizePhone((c.phone_number as string) ?? null);
  const bsuid = asBsuid(c.business_scoped_user_id) ?? asBsuid(c.kapso?.business_scoped_user_id);
  if (!phone && !bsuid) return null;
  return {
    phone,
    // OJO: `wa_id` cae al BSUID por compatibilidad histórica, pero son cosas
    // distintas — uno es telefónico y el otro no. La identidad nueva va en su
    // propia columna (`bsuid`), que es la que hay que leer.
    wa_id: (c.wa_id as string) ?? (c.business_scoped_user_id as string) ?? null,
    bsuid,
    username:
      (typeof c.username === "string" && c.username.trim()) ||
      (typeof c.kapso?.username === "string" && c.kapso.username.trim()) ||
      null,
    name: (c.contact_name as string) ?? c.kapso?.contact_name ?? null,
    kapso_conversation_id: String(c.id),
    phone_number_id: (c.phone_number_id as string) ?? null,
    last_interaction_at: (c.last_active_at as string) ?? c.kapso?.last_message_timestamp ?? null,
    first_seen_at: (c.created_at as string) ?? null,
    last_inbound_at:
      ((c.kapso?.last_inbound_at as string | null | undefined) ??
        (c.last_inbound_at as string | null | undefined)) ||
      null,
  };
}

export interface HandoffInfo {
  conversationId: string | null;
  phone: string | null;
  /** Identidad alternativa cuando el cliente no comparte su número (0105). Sale
   *  del MISMO objeto `conversation` del webhook que el teléfono, así que un
   *  handoff sin número igual llega identificado. */
  bsuid: string | null;
  username: string | null;
  name: string | null;
  reason: string | null;
  context: string | null;
}

/**
 * Decide how to handle an incoming Kapso webhook. Kapso runs two webhook
 * systems that can target the same endpoint:
 *   - Platform webhooks → `workflow.execution.handoff` (hot lead).
 *   - WhatsApp webhooks  → `whatsapp.conversation.ended` / `.inactive` (abandono).
 * Delivery-status message events update the reliable outbox. An inbound
 * message (`whatsapp.message.received`) is routed to the button auto-replies
 * (lib/wa-button-replies.ts); everything else it may carry is still ignored —
 * the lead transcript comes from the periodic sync, not from here. Routing
 * prefers the `X-Webhook-Event` header (passed in as `event`) and falls back to
 * the shape.
 */
export type KapsoEventKind = "handoff" | "conversation" | "message_status" | "inbound_message" | "skip";

export function classifyKapsoEvent(event: string | null | undefined, body: any): KapsoEventKind {
  const e = (event ?? body?.event ?? body?.type ?? "").toString().toLowerCase();
  if (e.includes("workflow.execution.handoff")) return "handoff";
  if (e.startsWith("whatsapp.conversation.")) return "conversation";
  if (
    e.startsWith("whatsapp.message.") &&
    (["sent", "delivered", "read", "failed"].some((status) => e.endsWith(`.${status}`)) ||
      [body?.status, body?.message?.status, body?.data?.message?.status].some((status) =>
        ["sent", "delivered", "read", "failed"].includes(String(status ?? "").toLowerCase()),
      ))
  ) {
    return "message_status";
  }
  // Lo que escribió (o pulsó) el cliente. Se distingue por el nombre del evento
  // o, si el nombre no lo dice, por la dirección que Kapso pone en el mensaje.
  if (
    e.startsWith("whatsapp.message.") &&
    (e.endsWith(".received") ||
      e.endsWith(".inbound") ||
      [body?.message?.kapso?.direction, body?.data?.message?.kapso?.direction, body?.kapso?.direction].some(
        (d) => String(d ?? "").toLowerCase() === "inbound",
      ))
  ) {
    return "inbound_message";
  }
  if (e.startsWith("whatsapp.message.")) return "skip";
  // No/unknown event header — infer from payload shape.
  if (
    body?.reason != null ||
    body?.context_summary != null ||
    body?.execution != null ||
    body?.workflow_execution != null
  ) {
    return "handoff";
  }
  if (body?.conversation != null) return "conversation";
  // Sin cabecera solo cuenta si Kapso DICE que es entrante: un aviso de estado
  // también trae `id` y `from`, y tomarlo por un mensaje contestaría al aire.
  if (parseInboundMessage(body)?.direction === "inbound") return "inbound_message";
  if (
    Array.isArray(body?.statuses) ||
    Array.isArray(body?.data?.statuses) ||
    (Array.isArray(body?.entry) && body.entry.some((entry: any) =>
      entry?.changes?.some((change: any) => Array.isArray(change?.value?.statuses)),
    ))
  ) {
    return "message_status";
  }
  return "skip";
}

/**
 * Un mensaje ENTRANTE normalizado: quién lo mandó, por qué número entró y, si
 * fue un botón, qué botón.
 */
export interface InboundMessage {
  /** `wamid.…`. Es la clave de deduplicación: Kapso reintenta los webhooks. */
  id: string;
  /** Celular del cliente, solo dígitos. */
  from: string;
  /** El número de la tienda por el que entró. Por ESE se contesta. */
  phoneNumberId: string | null;
  conversationId: string | null;
  /** Lo que Kapso declara. `null` cuando el payload no lo trae. */
  direction: "inbound" | "outbound" | null;
  type: string;
  /** Texto del mensaje, o el rótulo del botón pulsado. */
  text: string;
  /** Rótulo del botón (quick reply o interactivo), si lo hubo. */
  buttonText: string | null;
  /** Payload / id del botón, si lo hubo. */
  buttonPayload: string | null;
  /** `image` | `document` | … cuando el mensaje trae un adjunto. */
  mediaKind: MediaKind | null;
  /** URL de Kapso para bajar el adjunto (autenticada, ver
   *  `fetchKapsoImageBase64`). Nunca la de Meta: caduca. */
  mediaUrl: string | null;
}

/**
 * Lee un mensaje entrante del webhook de Kapso. Pura y defensiva, como
 * `parseWhatsappStatusEvents`: el mensaje puede venir plano, bajo `message`,
 * bajo `data.message`, o en la forma de Meta Cloud (`entry[].changes[].value.
 * messages[]`). Los campos siguen la forma REAL que devuelve la API de Kapso:
 *
 *   { type: "button", button: { text, payload }, from, id,
 *     kapso: { direction: "inbound", phone_number_id, whatsapp_conversation_id } }
 *   { type: "interactive", interactive: { type: "button_reply",
 *     button_reply: { id, title } }, … }
 *
 * Devuelve `null` si no hay ni id ni remitente: sin eso no se puede contestar
 * ni deduplicar, y adivinar es peor que registrar la anomalía.
 */
export function parseInboundMessage(body: any): InboundMessage | null {
  let m: any = body?.message ?? body?.data?.message ?? null;
  let metadataPhoneNumberId: string | null = null;
  if (!m && Array.isArray(body?.entry)) {
    for (const entry of body.entry) {
      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        const first = change?.value?.messages?.[0];
        if (first) {
          m = first;
          metadataPhoneNumberId = change?.value?.metadata?.phone_number_id ?? null;
          break;
        }
      }
      if (m) break;
    }
  }
  if (!m && (body?.type || body?.from)) m = body;
  if (!m || typeof m !== "object") return null;

  const id = m.id != null ? String(m.id) : null;
  const rawFrom = m.from ?? m.kapso?.phone_number ?? m.phone_number ?? body?.phone_number ?? null;
  const from = rawFrom != null ? String(rawFrom).replace(/\D/g, "") : "";
  if (!id || !from) return null;

  const type = String(m.type ?? "").toLowerCase() || "unknown";
  const buttonText: string | null =
    (typeof m.button?.text === "string" && m.button.text) ||
    (typeof m.interactive?.button_reply?.title === "string" && m.interactive.button_reply.title) ||
    (typeof m.interactive?.list_reply?.title === "string" && m.interactive.list_reply.title) ||
    null;
  const buttonPayload: string | null =
    (typeof m.button?.payload === "string" && m.button.payload) ||
    (typeof m.interactive?.button_reply?.id === "string" && m.interactive.button_reply.id) ||
    (typeof m.interactive?.list_reply?.id === "string" && m.interactive.list_reply.id) ||
    null;
  const text = msgText(m) || buttonText || "";

  const pnId =
    m.kapso?.phone_number_id ??
    m.phone_number_id ??
    body?.phone_number_id ??
    body?.data?.phone_number_id ??
    metadataPhoneNumberId ??
    null;
  const convId = m.kapso?.whatsapp_conversation_id ?? m.conversation_id ?? body?.conversation?.id ?? null;
  const mediaKind = msgMediaKind(m);
  const mediaUrl = msgMediaUrl(m);

  const dir = msgDirection(m);

  return {
    id,
    from,
    phoneNumberId: pnId != null ? String(pnId) : null,
    conversationId: convId != null ? String(convId) : null,
    direction: dir,
    type,
    text,
    buttonText,
    buttonPayload,
    mediaKind,
    mediaUrl,
  };
}

/**
 * Best-effort extraction of a Kapso `workflow.execution.handoff` payload.
 *
 * Hay DOS emisores con formas distintas y los dos son reales:
 *
 *   1. Las funciones propias (`notify-team`, `check-coverage`), que arman el
 *      cuerpo a mano: `phone_number`, `conversation_id`, `reason` en la raíz.
 *   2. El webhook NATIVO de plataforma de Kapso, que manda
 *      `{channel, event, handoff, occurred_at, project_id, status,
 *        whatsapp_conversation_id, workflow_execution_id, workflow_id}` —
 *      sin `conversation`, sin `execution` y sin `reason` en la raíz.
 *
 * El segundo se descartaba ENTERO: ninguna de las rutas de identidad daba en el
 * blanco, así que `applyHandoff` no tenía con qué encontrar al cliente y lo
 * dejaba caer devolviendo 200. Fueron 68 el 2026-08-06 y 39 el 08-07 antes de
 * que la superficie de anomalías lo hiciera visible.
 */
export function parseHandoffPayload(body: any): HandoffInfo {
  const conv = body?.conversation ?? body?.data?.conversation ?? {};
  const exec = body?.execution ?? body?.workflow_execution ?? body?.data ?? {};
  // El nativo mete el motivo dentro de `handoff`, no en la raíz.
  const handoff = body?.handoff ?? {};
  const reason =
    body?.reason ??
    handoff?.reason ??
    handoff?.handoff_reason ??
    exec?.reason ??
    exec?.handoff_reason ??
    exec?.context?.reason ??
    null;
  const context =
    body?.context_summary ??
    handoff?.context_summary ??
    handoff?.summary ??
    exec?.context_summary ??
    exec?.context?.context_summary ??
    exec?.contextData?.context_summary ??
    exec?.input?.context_summary ??
    null;
  return {
    conversationId:
      conv?.id ??
      body?.conversation_id ??
      // La ÚNICA identidad que trae el webhook nativo. Sin esta ruta no hay
      // teléfono, ni BSUID, ni conversación: el handoff se pierde entero.
      body?.whatsapp_conversation_id ??
      exec?.conversation_id ??
      null,
    phone: normalizePhone(conv?.phone_number ?? body?.phone_number ?? null),
    // Mismas rutas y mismo guardián de forma que en conversationToLeadSeed: el
    // objeto `conversation` del webhook es la misma conversación de Kapso, así
    // que si el BSUID se leyera distinto en cada sitio el handoff y el sync
    // terminarían creando DOS leads para la misma persona.
    bsuid:
      asBsuid(conv?.business_scoped_user_id) ??
      asBsuid(conv?.kapso?.business_scoped_user_id) ??
      asBsuid(body?.business_scoped_user_id),
    username:
      (typeof conv?.username === "string" && conv.username.trim()) ||
      (typeof conv?.kapso?.username === "string" && conv.kapso.username.trim()) ||
      null,
    name: conv?.contact_name ?? conv?.kapso?.contact_name ?? null,
    reason: reason ? String(reason) : null,
    context: context ? String(context) : null,
  };
}

/**
 * Qué guardar de un handoff que se descartó por no traer ninguna identidad.
 *
 * POR QUÉ existe. El sample anterior era `{ reason }` a secas y no alcanzó: los
 * 68 descartes del 2026-08-07 (62 en Kenku, 6 en Aurela) llegaron TODOS con
 * `reason: null`, y ninguna de las cuatro funciones de Kapso puede mandar eso —
 * las dos `notify-team` cortan con `if (!reason) return;` y las dos
 * `check-coverage` codifican el motivo a mano (ver docs/kapso-functions). O sea
 * que el emisor no es ninguna de ellas, y con el motivo vacío no quedaba NADA
 * con qué identificarlo.
 *
 * Las dos hipótesis que esto separa, que llevan a decisiones opuestas:
 *   a) Un webhook de plataforma suscrito a `workflow.execution.*`: los eventos
 *      que no son handoff igual caen acá, porque `classifyKapsoEvent` infiere
 *      "handoff" cuando ve `body.execution`. No se pierde nada; sobra el ruido.
 *   b) Handoffs de verdad con una forma de cuerpo que `parseHandoffPayload` no
 *      sabe leer. Serían ~68 clientes al día que no suben a "Atender ahora".
 *
 * SE GUARDAN LAS CLAVES, NUNCA LOS VALORES. La forma del cuerpo es lo que
 * distingue a un emisor de otro, así que los valores no aportan al diagnóstico —
 * y sí serían un problema: `ingest_anomalies` la lee cualquier miembro de la
 * tienda por RLS (0107), y un cuerpo de handoff lleva teléfono, nombre y el
 * resumen de la conversación. La única excepción es el nombre del evento, que es
 * un identificador acotado y es justo el discriminador que se busca.
 */
export function handoffDiscardSample(
  body: any,
  info: HandoffInfo,
  eventHeader?: string | null,
): Record<string, unknown> {
  // Un tope por si alguna vez llega un cuerpo enorme: esto va a una tabla que se
  // lee entera para el informe, no a un log.
  const keys = (v: unknown): string[] =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.keys(v as Record<string, unknown>).sort().slice(0, 12)
      : [];
  const name = eventHeader ?? body?.event ?? body?.type ?? null;
  return {
    // Dice si el emisor se anunció como handoff o si lo clasificó la forma del
    // cuerpo. El header manda sobre el cuerpo, igual que en classifyKapsoEvent.
    event: name == null ? null : String(name).slice(0, 60),
    reason: info.reason,
    claves: keys(body),
    clavesData: keys(body?.data),
    clavesExec: keys(body?.execution ?? body?.workflow_execution),
    clavesConv: keys(body?.conversation ?? body?.data?.conversation),
    // Faltaba, y era justo donde vivía el motivo del webhook nativo: el primer
    // informe salió con `reason: null` y sin nada que explicara por qué.
    clavesHandoff: keys(body?.handoff),
  };
}
