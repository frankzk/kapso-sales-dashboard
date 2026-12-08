import "server-only";

// Con qué coordenada se cotiza y se crea la guía de un reintento Aliclik de
// Lima (MOM §9.5): la del pedido, o la de su dirección en Google (el
// edificio). Una sola regla para la pasada automática y para «Aprobar» de Repro
// Lima (owner, 08-11-2026: «mismo candado»). Google se usa solo si:
//   * el owner encendió «Usar la ubicación por dirección (Google) si el pedido
//     no tiene» (`lima_retry_auto_settings.geocode_enabled`),
//   * la clave `GOOGLE_GEOCODING_API_KEY` está, y
//   * la ÚLTIMA medición de Lima cumple B con el edificio (`geocodeLimaGate`).
// Y solo con el edificio (`geocodeOrderAddress`, caché `order_geocodes`). El
// pin del pedido se usa tal cual, salvo que sea el punto de Google de ese
// mismo pedido (`googlePinnedOrderIds`): ese lo puso Kapta, no la clienta, y
// pasa por el mismo candado.
//
// Antes de Google, la ubicación que la clienta YA mandó por WhatsApp (owner,
// 08-11-2026): su conversación de Chatby (`fetchChatbyConversation`) y su
// último pin desde 3 días antes del pedido (`chatbyGuidePin`, la misma regla de
// la confirmación, MOM §6.1). Sin mandarle nada. Si el mismo celular tiene otro
// pedido creado entre este y ese pin (más 3 días), el pin puede ser del otro:
// no se usa. Salvo que Kapta le haya pedido la ubicación PARA ESTE pedido
// (0324, «Pedir la ubicación por WhatsApp») y el pin llegó después: ese pin es
// la respuesta, el mensaje nombra el pedido.
//
// Y la que mandó por WhatsApp en KAPSO (owner, 08-12-2026: «pedirla por
// whatsapp no es opcion, al menos que ya la haya proporcionado por esa via en
// chatby o kapso»): las tiendas que venden por el bot de Kapso (Aurela) no
// tienen Chatby, y su pin nunca se usaba. La misma regla: su último pin desde
// 3 días antes del pedido, en sus conversaciones de Kapso de ese teléfono, y no
// si otro pedido suyo se creó entre este y ese pin. Sin escribirle nada.
//
// Y el DOMICILIO QUE LOCALIZÓ EL AGENTE DE IA (owner, 08-12-2026: «puede ser
// con precisión de hasta 300m?»): después de WhatsApp y antes de Google, solo
// un «Domicilio localizado» que el agente declaró a 300 m o menos
// (`agentLocationAutoUsable`) y solo con «Usar la ubicación del agente» en
// Activo. En Simulación no se usa: se dice que se habría usado (`agentWould`).

import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { geocodeLimaGate } from "@/lib/geocode-google";
import { geocodeOrderAddress, googlePinnedOrderIds, latestGeocodeLimaRun } from "@/lib/geocode-google-server";
import { fetchChatbyConversation } from "@/lib/chatby-api";
import { fetchConversationTranscript, listConversationsByPhone, mergeTranscripts, type ConversationMessage } from "@/lib/kapso";
import { CHATBY_PIN_MAX_DAYS_BEFORE_ORDER, chatbyGuidePin } from "@/lib/chatby-autoconfirm";
import type { RetryGeocodeMiss } from "@/lib/lima-retry-auto";
import { RETRY_ASK_PURPOSE } from "@/lib/lima-retry-chatby-ask";
import { agentLocationAutoUsable, type AgentLocationSuggestion } from "@/lib/agent-location";
import { loadAgentLocationSuggestions } from "@/lib/agent-location-access";

/**
 * La coordenada con la que se cotiza y se crea cuando no es la del pedido: la
 * que mandó la clienta por WhatsApp (`chatby`) o la del edificio en Google.
 */
export type RetryCoordinate = { value: string; source: "google" | "chatby" | "kapso" | "agente" };
/** @deprecated nombre anterior de `RetryCoordinate`. */
export type GoogleCoordinate = RetryCoordinate;

/** Con qué coordenada se cotiza: la del pedido (`null`), la de WhatsApp o Google, o por qué no hay. */
export type RetryLocated = { coordinate: RetryCoordinate | null } | { miss: RetryGeocodeMiss };

/** Leer la conversación de Chatby de la clienta: la clave (`CHATBY_API_KEY`). */
export interface RetryChatbyRead {
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/**
 * Leer las conversaciones de Kapso de la clienta: la clave de Kapso de la tienda
 * del pedido (`getStoreCreds`), o null si no tiene. Sin esto no se lee Kapso.
 */
export interface RetryKapsoRead {
  key: (storeId: string) => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

/**
 * El lector de Kapso de verdad: la clave de cada tienda con `getStoreCreds`
 * (descifrada en el servidor), una vez por tienda. Se importa al usarla: este
 * archivo lo cargan pruebas que no traen las credenciales.
 */
export function retryKapsoReader(admin: SupabaseClient): RetryKapsoRead {
  const keys = new Map<string, Promise<string | null>>();
  return {
    key: (storeId) => {
      let key = keys.get(storeId);
      if (!key) {
        key = import("@/lib/ingest")
          .then(({ getStoreCreds }) => getStoreCreds(storeId, admin))
          .then((creds) => creds?.kapso_api_key ?? null)
          .catch(() => null);
        keys.set(storeId, key);
      }
      return key;
    },
  };
}

/** Cuántas conversaciones de Kapso del teléfono se leen como mucho (Kapso parte el chat por ventanas). */
const KAPSO_PIN_MAX_CONVERSATIONS = 3;

/**
 * Usar el domicilio que localizó el agente de IA (0377,
 * `lima_retry_auto_settings.agent_location_mode`): en Activo se cotiza con él;
 * en Simulación solo se dice. `load` lee la propuesta del pedido (por omisión,
 * `loadAgentLocationSuggestions`).
 */
export interface RetryAgentRead {
  mode: "simulacion" | "activo";
  load?: (orderId: string) => Promise<AgentLocationSuggestion | null>;
}

/** El modo guardado, como lo usa la búsqueda: null si está apagado. Pura. */
export function retryAgentModeFrom(value: unknown): RetryAgentRead["mode"] | null {
  return value === "simulacion" || value === "activo" ? value : null;
}

/** La propuesta del agente que sirve sin persona, o null; lo que falla es «sin propuesta». */
async function agentRetryPoint(admin: SupabaseClient, row: RetryLocationRow, agent: RetryAgentRead): Promise<AgentLocationSuggestion | null> {
  try {
    const suggestion = agent.load
      ? await agent.load(row.order_id)
      : (await loadAgentLocationSuggestions(admin, [row.order_id])).get(row.order_id) ?? null;
    return agentLocationAutoUsable(suggestion) ? suggestion : null;
  } catch {
    return null;
  }
}

/** Lo que `locateRetryOrder` necesita del pedido. */
export interface RetryLocationRow {
  order_id: string;
  store_id: string;
  coverage?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  geo_source?: string | null;
  customer_phone?: string | null;
  order_created_at?: string | null;
  address?: string | null;
  district?: string | null;
  province?: string | null;
  region?: string | null;
}

/**
 * La clave de Google para esta organización, con el interruptor ya encendido:
 * solo si la clave está en el entorno y la ÚLTIMA medición de Lima sigue
 * cumpliendo B con el edificio (`geocodeLimaGate`). Si una medición nueva ya no
 * lo cumple, deja de usarse aunque el interruptor siga encendido. Lo que no se
 * pudo leer no enciende nada (`error`).
 */
export async function retryGeocodeKey(admin: SupabaseClient, orgId: string): Promise<{ key: string | null; error?: string }> {
  const key = env.googleGeocodingApiKey();
  if (!key) return { key: null };
  try {
    const latest = await latestGeocodeLimaRun(admin, orgId);
    return { key: geocodeLimaGate(latest?.summary ?? null).ok ? key : null };
  } catch (e) {
    return { key: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * La clave de Google para «Aprobar» de un pedido: lee el interruptor de su
 * organización y aplica `retryGeocodeKey`. Apagado, sin fila o sin poder
 * leerlo: null (sin Google, como la pasada).
 */
export async function retryGeocodeKeyForStore(admin: SupabaseClient, storeId: string): Promise<string | null> {
  const { data: store } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
  const orgId = (store as { org_id?: string | null } | null)?.org_id ?? null;
  if (!orgId) return null;
  // `*`: sin la 0308, `geocode_enabled` no viene y se lee como apagado.
  const { data: settings, error } = await admin.from("lima_retry_auto_settings").select("*").eq("org_id", orgId).maybeSingle();
  if (error || (settings as { geocode_enabled?: boolean } | null)?.geocode_enabled !== true) return null;
  return (await retryGeocodeKey(admin, orgId)).key;
}

/**
 * «Usar la ubicación del agente» para «Aprobar» de un pedido (0377): solo en
 * Activo, como la pasada en Activo. Apagado, en Simulación, sin fila, sin la
 * 0377 o sin poder leerlo: null.
 */
export async function retryAgentReadForStore(admin: SupabaseClient, storeId: string): Promise<RetryAgentRead | null> {
  const { data: store } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
  const orgId = (store as { org_id?: string | null } | null)?.org_id ?? null;
  if (!orgId) return null;
  const { data: settings, error } = await admin.from("lima_retry_auto_settings").select("*").eq("org_id", orgId).maybeSingle();
  if (error) return null;
  return retryAgentModeFrom((settings as { agent_location_mode?: string } | null)?.agent_location_mode) === "activo" ? { mode: "activo" } : null;
}

/**
 * El pin que la clienta ya mandó por WhatsApp para este pedido, como «lat, lng»,
 * o null: sin clave, sin celular, sin conversación o sin pin de esta compra, o
 * si el mismo celular tiene otro pedido creado entre este y ese pin (más 3
 * días). Nunca lanza: lo que falla es «sin pin» y sigue Google.
 */
export async function chatbyRetryPin(admin: SupabaseClient, row: RetryLocationRow, chatby: RetryChatbyRead | null | undefined): Promise<string | null> {
  if (!chatby?.apiKey || !row.customer_phone || !row.order_created_at) return null;
  try {
    const conversation = await fetchChatbyConversation({ phone: row.customer_phone, apiKey: chatby.apiKey, fetchImpl: chatby.fetchImpl });
    if (conversation.status !== "ok") return null;
    const pin = chatbyGuidePin(conversation.messages, row.order_created_at);
    if (!pin) return null;
    const until = new Date(Date.parse(pin.at) + CHATBY_PIN_MAX_DAYS_BEFORE_ORDER * 86_400_000).toISOString();
    const { data, error } = await admin.from("order_master").select("order_id")
      .eq("customer_phone", row.customer_phone).neq("order_id", row.order_id)
      .gt("order_created_at", row.order_created_at).lte("order_created_at", until).limit(1);
    if (error) return null;
    if ((data ?? []).length && !(await askedBefore(admin, row.order_id, pin.at))) return null;
    return pin.coordinate;
  } catch {
    return null;
  }
}

/**
 * Los mensajes de Kapso en la forma que lee `chatbyGuidePin`: los de la clienta
 * son «cliente» y los de la tienda no cuentan. Pura.
 */
export function kapsoPinMessages(messages: readonly ConversationMessage[]): { kind: "cliente" | "equipo"; location: { lat: number; lng: number } | null; at: string }[] {
  return [...messages]
    .sort((a, b) => a.t - b.t)
    .map((m) => ({ kind: m.dir === "inbound" ? "cliente" as const : "equipo" as const, location: m.location ?? null, at: new Date(m.t).toISOString() }));
}

/**
 * El pin que la clienta ya mandó por WhatsApp en Kapso para este pedido, como
 * «lat, lng», o null (08-12-2026). Lee sus conversaciones de Kapso de ese
 * teléfono que siguieron activas desde 3 días antes del pedido (hasta
 * `KAPSO_PIN_MAX_CONVERSATIONS`) y aplica la regla de Chatby
 * (`chatbyGuidePin`): su último pin, desde 3 días antes del pedido. No vale si
 * otro pedido del mismo celular se creó entre este y ese pin (más 3 días).
 * Nunca lanza: lo que falla es «sin pin» y sigue Google.
 */
export async function kapsoRetryPin(admin: SupabaseClient, row: RetryLocationRow, kapso: RetryKapsoRead | null | undefined): Promise<string | null> {
  if (!kapso || !row.customer_phone || !row.order_created_at) return null;
  const created = Date.parse(row.order_created_at);
  if (!Number.isFinite(created)) return null;
  try {
    const apiKey = await kapso.key(row.store_id);
    if (!apiKey) return null;
    const opts = { apiKey, ...(kapso.fetchImpl ? { fetchImpl: kapso.fetchImpl } : {}) };
    const since = created - CHATBY_PIN_MAX_DAYS_BEFORE_ORDER * 86_400_000;
    const conversations = (await listConversationsByPhone(opts, row.customer_phone))
      .filter((c) => {
        const last = Date.parse(String(c.last_active_at ?? c.updated_at ?? c.created_at ?? ""));
        return !Number.isFinite(last) || last >= since;
      })
      .slice(0, KAPSO_PIN_MAX_CONVERSATIONS);
    if (!conversations.length) return null;
    const transcripts = await Promise.all(conversations.map((c) => fetchConversationTranscript(opts, String(c.id), 2).catch(() => [])));
    const pin = chatbyGuidePin(kapsoPinMessages(mergeTranscripts(transcripts)), row.order_created_at);
    if (!pin) return null;
    return (await pinOfOtherOrder(admin, row, pin.at)) ? null : pin.coordinate;
  } catch {
    return null;
  }
}

/** ¿Otro pedido del mismo celular se creó entre este y ese pin (más 3 días)? Entonces el pin puede ser del otro. */
async function pinOfOtherOrder(admin: SupabaseClient, row: RetryLocationRow, pinAt: string): Promise<boolean> {
  const until = new Date(Date.parse(pinAt) + CHATBY_PIN_MAX_DAYS_BEFORE_ORDER * 86_400_000).toISOString();
  const { data, error } = await admin.from("order_master").select("order_id")
    .eq("customer_phone", row.customer_phone!).neq("order_id", row.order_id)
    .gt("order_created_at", row.order_created_at!).lte("order_created_at", until).limit(1);
  if (error) return true;
  return (data ?? []).length > 0;
}

/** ¿Kapta le pidió la ubicación para este pedido antes de ese pin? (0324) */
async function askedBefore(admin: SupabaseClient, orderId: string, pinAt: string): Promise<boolean> {
  const { data, error } = await admin.from("order_events").select("occurred_at,payload")
    .eq("order_id", orderId).eq("kind", "chatby_message").lte("occurred_at", pinAt);
  if (error) return false;
  return ((data ?? []) as { payload: Record<string, unknown> | null }[]).some((e) => e.payload?.auto === true && e.payload?.purpose === RETRY_ASK_PURPOSE);
}

/**
 * Con qué coordenada se cotiza el reintento de este pedido: su pin; si no, el
 * que la clienta mandó por WhatsApp (con `chatby`); si no, el edificio en
 * Google con el candado. `lookedUp` dice si se le preguntó a Google (la pasada
 * lo cuenta) y `quotaHit` si Google dijo que se acabó el cupo del día (la
 * pasada no le pregunta más). Con `quotaHit` de entrada no se le pregunta.
 */
export async function locateRetryOrder(
  admin: SupabaseClient,
  row: RetryLocationRow,
  geocodeKey: string | null,
  opts: { quotaHit?: boolean; chatby?: RetryChatbyRead | null; kapso?: RetryKapsoRead | null; agent?: RetryAgentRead | null } = {},
): Promise<{ located: RetryLocated; lookedUp: boolean; quotaHit: boolean; agentWould?: AgentLocationSuggestion }> {
  let agentWould: AgentLocationSuggestion | undefined;
  const done = (located: RetryLocated, lookedUp = false, quotaHit = false) => ({ located, lookedUp, quotaHit, ...(agentWould ? { agentWould } : {}) });
  if (row.latitude != null && row.longitude != null) {
    let google: boolean;
    try {
      google = (await googlePinnedOrderIds(admin, [row])).has(row.order_id);
    } catch {
      // Sin saber de dónde salió el pin, no se cotiza con él: se reintenta.
      return done({ miss: "error" });
    }
    if (!google) return done({ coordinate: null });
  }
  const whatsapp = await chatbyRetryPin(admin, row, opts.chatby);
  if (whatsapp) return done({ coordinate: { value: whatsapp, source: "chatby" } });
  // La que mandó por WhatsApp en Kapso (08-12-2026), antes de Google.
  const kapsoPin = await kapsoRetryPin(admin, row, opts.kapso);
  if (kapsoPin) return done({ coordinate: { value: kapsoPin, source: "kapso" } });
  // El domicilio que localizó el agente de IA, a 300 m o menos (08-12-2026), antes de Google.
  if (opts.agent) {
    const point = await agentRetryPoint(admin, row, opts.agent);
    if (point && opts.agent.mode === "activo") return done({ coordinate: { value: `${point.lat}, ${point.lng}`, source: "agente" } });
    if (point) agentWould = point;
  }
  if (!geocodeKey || row.coverage !== "lima") return done({ miss: "apagado" });
  if (opts.quotaHit) return done({ miss: "sin_cupo" });
  try {
    const geo = await geocodeOrderAddress(admin, {
      order_id: row.order_id,
      store_id: row.store_id,
      address: row.address ?? null,
      district: row.district ?? null,
      province: row.province ?? null,
      region: row.region ?? null,
    }, { key: geocodeKey });
    if (geo.kind === "ok") return done({ coordinate: { value: `${geo.lat}, ${geo.lng}`, source: "google" } }, true);
    if (geo.kind === "rejected") return done({ miss: "sin_edificio" }, true);
    if (geo.reason === "sin_cupo") return done({ miss: "sin_cupo" }, true, true);
    if (geo.reason === "sin_direccion") return done({ miss: "sin_direccion" }, true);
    if (geo.reason === "sin_clave") return done({ miss: "apagado" }, true);
    return done({ miss: "error" }, true);
  } catch {
    return done({ miss: "error" }, true);
  }
}
