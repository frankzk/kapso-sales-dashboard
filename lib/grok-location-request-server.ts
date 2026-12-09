import "server-only";

// Kapta le pide la ubicación al agente de IA (Grok) por la API de xAI (owner,
// 08-12-2026: «se me ocurre que se pueda mandar un webhook o solicitud a mi
// agente de grok y el nos devuelva la ubicacion»; MOM §42.13 y §9.5).
//
// CÓMO. Una vez por pedido de la cola `agent_location_requests` (la llena la
// pasada de los reintentos de Lima con lo que queda «Sin ubicación»), Kapta
// llama a `POST https://api.x.ai/v1/responses` con dos herramientas: el
// conector de Kapta (MCP, `/api/mcp`, con el token KAPTA_AGENT_TOKEN, MOM §42.5)
// y la búsqueda web. Grok lee el pedido y su conversación, lo busca y deja su
// propuesta con `proponer_ubicacion`, como en su rutina. Kapta no lee la
// respuesta de Grok: lo que cuenta es la nota que dejó (`settleAnsweredRequests`).
//
// LOS FRENOS. Solo con «Pedirle la ubicación a Grok» encendido
// (`lima_retry_auto_settings.agent_ask_enabled`) y las dos claves en el
// entorno; hasta AGENT_REQUEST_DAILY_CAP por organización y día de Lima; dos
// intentos por pedido; 4 por pasada, en paralelo, con 110 s cada uno. El token
// solo puede lo que el owner le dio (leer pedidos y conversaciones y dejar
// notas): no escribe a la clienta ni crea guías.

import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { limaTodayKey } from "@/lib/shipments";
import {
  AGENT_REQUEST_DAILY_CAP,
  AGENT_REQUEST_MAX_ATTEMPTS,
  agentLocationTask,
  agentRequestAnswered,
  agentRequestToSend,
  type AgentLocationRequestRow,
} from "@/lib/agent-location-requests";
import {
  AGENT_REQUESTS_TABLE,
  agentLocationNoteTimes,
  openAgentLocationRequests,
  requestAgentLocations,
  settleAnsweredRequests,
} from "@/lib/agent-location-requests-server";
import { gfIncidentOrderIds } from "@/lib/gf-incident-orders";
import { courierRowsByIds } from "@/lib/courier-flow";
import { agentLocationAutoUsable } from "@/lib/agent-location";
import { loadAgentLocationSuggestions } from "@/lib/agent-location-access";

export const XAI_RESPONSES_URL = "https://api.x.ai/v1/responses";
/** Cuánto se espera a Grok por pedido: lee, busca y propone en la misma llamada. */
export const GROK_REQUEST_TIMEOUT_MS = 110_000;
/** Cuántos pedidos por pasada (en paralelo): la función dura 300 s como mucho. */
export const GROK_REQUESTS_PER_RUN = 4;
/** Las herramientas del conector que Grok puede usar en este pedido. */
export const GROK_LOCATION_TOOLS = ["obtener_pedido", "leer_conversacion", "proponer_ubicacion"] as const;

const GROK_LOCATION_SYSTEM =
  "Eres el agente de ubicaciones de Kapta, de las tiendas Kenku y Aurela en el Perú. Te piden la ubicación de entrega de UN pedido " +
  "cuyo reintento en Lima no tiene coordenada. Usa el conector «kapta» para leer el pedido y su conversación, y la búsqueda web para " +
  "ubicar la dirección. Deja tu resultado SOLO con `proponer_ubicacion` (origen «rutina»), una vez. Sé honesto con la clase y con " +
  "`precision_m`: Kapta usa sin persona solo un «domicilio_localizado» de 300 m o menos, y un punto equivocado manda al courier a otra casa.";

/** El cuerpo del pedido a la API de xAI. Pura. */
export function grokLocationRequestBody(input: { model: string; mcpUrl: string; token: string; orderName: string; storeName: string }) {
  return {
    model: input.model,
    input: [
      { role: "system", content: GROK_LOCATION_SYSTEM },
      { role: "user", content: agentLocationTask({ orderName: input.orderName, storeName: input.storeName }) },
    ],
    tools: [
      { type: "mcp", server_url: input.mcpUrl, server_label: "kapta", authorization: input.token, allowed_tools: [...GROK_LOCATION_TOOLS] },
      { type: "web_search" },
    ],
  };
}

/** Las claves que faltan en el entorno para pedirle la ubicación a Grok. */
export function agentAskMissingKeys(): string[] {
  return [!env.xaiApiKey() && "XAI_API_KEY", !env.kaptaAgentToken() && "KAPTA_AGENT_TOKEN"].filter((k): k is string => !!k);
}

/** El primer día de Lima en UTC (Lima no cambia de hora: UTC−5). Pura. */
export function limaDayStartIso(day: string): string {
  return `${day}T05:00:00.000Z`;
}

/** Un error de la API, corto y sin la clave. Pura. */
export function grokErrorText(status: number | null, body: string): string {
  let message = body;
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const error = parsed.error as { message?: unknown } | string | undefined;
    message = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : typeof parsed.message === "string" ? parsed.message : body;
  } catch {
    // No era JSON: queda el texto.
  }
  const clean = message.replace(/\bxai-[A-Za-z0-9_-]+/g, "xai-…").replace(/\bkagt_[A-Za-z0-9_-]+/g, "kagt_…").replace(/\s+/g, " ").trim();
  return `${status ? `xAI respondió ${status}` : "xAI no respondió"}${clean ? `: ${clean}` : ""}`.slice(0, 480);
}

export interface GrokLocationRunReport {
  today: string;
  skipped: string | null;
  /** Novedades de GF Courier sin coordenada que entraron hoy a la cola (09-12-2026). */
  novedades: number;
  /** Pedidas que el agente ya respondió (en esta pasada se dieron por respondidas). */
  answered: number;
  sent: number;
  failed: number;
  items: { orderName: string | null; outcome: "respondida" | "enviada" | "fallo"; detail?: string }[];
  errors: string[];
}

type Fetch = typeof fetch;

/**
 * Las novedades de GF Courier sin coordenada, a la cola del agente (owner,
 * 09-12-2026: «implementar lo mismo para la sección de novedades»). Lima, En
 * curso, con la guía de GF Courier viva en una incidencia de la cadena (no
 * contesta, no estaba, se cayó el pedido u otro), sin coordenada en el pedido
 * y sin un domicilio del agente a 300 m o menos. Solo en las organizaciones
 * donde algo usa la cola («Usar la ubicación del agente» fuera de Apagado o
 * «Pedirle la ubicación a Grok»). Una vez cada 3 días por pedido. Nunca lanza.
 */
export async function enqueueGfNovedades(admin: SupabaseClient, today: string, onlyOrg?: string): Promise<{ requested: number; error?: string }> {
  try {
    const { data: settingsRows, error: settingsError } = await admin.from("lima_retry_auto_settings").select("*");
    if (settingsError) return { requested: 0, error: settingsError.message };
    const orgs = ((settingsRows ?? []) as { org_id: string; agent_location_mode?: string; agent_ask_enabled?: boolean }[])
      .filter((s) => (!onlyOrg || s.org_id === onlyOrg) && ((s.agent_location_mode ?? "apagado") !== "apagado" || s.agent_ask_enabled === true))
      .map((s) => s.org_id);
    if (!orgs.length) return { requested: 0 };
    const { data: storeRows, error: storesError } = await admin.from("stores").select("id,org_id").in("org_id", orgs).eq("status", "active");
    if (storesError) return { requested: 0, error: storesError.message };
    const storeOrg = new Map(((storeRows ?? []) as { id: string; org_id: string }[]).map((s) => [s.id, s.org_id]));
    const incidents = await gfIncidentOrderIds(admin, [...storeOrg.keys()]);
    if (!incidents.size) return { requested: 0 };
    type OrderRow = { order_id: string; store_id: string; order_name: string | null; coverage: string | null; macro_stage: string | null; latitude: number | null; longitude: number | null };
    // Por lotes: unas 170 novedades no caben en una sola dirección.
    const { data: orders } = await courierRowsByIds<OrderRow>([...incidents], (chunk) => admin
      .from("order_master")
      .select("order_id,store_id,order_name,coverage,macro_stage,latitude,longitude")
      .in("order_id", chunk) as unknown as PromiseLike<{ data: OrderRow[] | null; error: { message: string } | null }>);
    const unlocated = orders.filter((o) =>
      storeOrg.has(o.store_id) && o.coverage === "lima" && o.macro_stage === "en_curso" && (o.latitude == null || o.longitude == null));
    if (!unlocated.length) return { requested: 0 };
    const suggestions = await loadAgentLocationSuggestions(admin, unlocated.map((o) => o.order_id));
    const items = unlocated
      .filter((o) => !agentLocationAutoUsable(suggestions.get(o.order_id)))
      .map((o) => ({ orgId: storeOrg.get(o.store_id)!, storeId: o.store_id, orderId: o.order_id, orderName: o.order_name }));
    return await requestAgentLocations(admin, items, today);
  } catch (e) {
    return { requested: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Pide UNA ubicación. Nunca lanza: devuelve el error. */
async function askGrok(
  fetchImpl: Fetch,
  input: { apiKey: string; body: ReturnType<typeof grokLocationRequestBody> },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GROK_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(XAI_RESPONSES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify(input.body),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: grokErrorText(res.status, await res.text().catch(() => "")) };
    await res.text().catch(() => "");
    return { ok: true };
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, error: aborted ? `Grok no terminó en ${GROK_REQUEST_TIMEOUT_MS / 1000} s.` : grokErrorText(null, e instanceof Error ? e.message : String(e)) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Una pasada: da por respondidas las pedidas que el agente ya contestó (de
 * todas las organizaciones, también las que solo usa la rutina) y, en las
 * organizaciones con «Pedirle la ubicación a Grok» encendido, le manda a Grok
 * las que faltan, con su tope.
 */
export async function runGrokLocationRequests(
  admin: SupabaseClient,
  opts: { now?: Date; orgId?: string; fetchImpl?: Fetch } = {},
): Promise<GrokLocationRunReport> {
  const now = opts.now ?? new Date();
  const today = limaTodayKey(now);
  const report: GrokLocationRunReport = { today, skipped: null, novedades: 0, answered: 0, sent: 0, failed: 0, items: [], errors: [] };

  // Las novedades de GF Courier sin coordenada entran a la cola (owner, 09-12-2026).
  const queued = await enqueueGfNovedades(admin, today, opts.orgId);
  report.novedades = queued.requested;
  if (queued.error) report.errors.push(`No se pudieron poner las novedades de GF Courier en la cola: ${queued.error}`);

  const listed = await openAgentLocationRequests(admin, { today });
  if (listed.error) {
    report.skipped = listed.error;
    return report;
  }
  const rows = opts.orgId ? listed.rows.filter((r) => r.org_id === opts.orgId) : listed.rows;
  let open: AgentLocationRequestRow[];
  try {
    const settled = await settleAnsweredRequests(admin, rows, now);
    report.answered = settled.answered.length;
    report.errors.push(...settled.errors);
    open = settled.open;
  } catch (e) {
    report.errors.push(`No se pudieron leer las propuestas del agente: ${e instanceof Error ? e.message : String(e)}`);
    return report;
  }

  const apiKey = env.xaiApiKey();
  const token = env.kaptaAgentToken();
  const orgIds = [...new Set(open.filter(agentRequestToSend).map((r) => r.org_id))];
  if (!orgIds.length) return report;
  const { data: settingsRows, error: settingsError } = await admin.from("lima_retry_auto_settings").select("*").in("org_id", orgIds);
  if (settingsError) {
    report.errors.push(`No se pudo leer «Pedirle la ubicación a Grok»: ${settingsError.message}`);
    return report;
  }
  const askOrgs = new Set(((settingsRows ?? []) as { org_id: string; agent_ask_enabled?: boolean }[]).filter((s) => s.agent_ask_enabled === true).map((s) => s.org_id));
  if (!askOrgs.size) return report;
  if (!apiKey || !token) {
    report.skipped = `Faltan ${agentAskMissingKeys().join(" y ")} en el entorno: no se le pide nada a Grok.`;
    return report;
  }

  // El tope del día por organización: las que ya salieron hoy.
  const capLeft = new Map<string, number>();
  for (const orgId of askOrgs) {
    const { count, error } = await admin
      .from(AGENT_REQUESTS_TABLE)
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .gte("sent_at", limaDayStartIso(today));
    if (error) {
      report.errors.push(`No se pudo contar lo pedido hoy: ${error.message}`);
      continue;
    }
    capLeft.set(orgId, Math.max(0, AGENT_REQUEST_DAILY_CAP - (count ?? 0)));
  }
  const picked: AgentLocationRequestRow[] = [];
  for (const row of open) {
    if (picked.length >= GROK_REQUESTS_PER_RUN) break;
    if (!askOrgs.has(row.org_id) || !agentRequestToSend(row)) continue;
    const left = capLeft.get(row.org_id) ?? 0;
    if (left <= 0) continue;
    capLeft.set(row.org_id, left - 1);
    picked.push(row);
  }
  if (!picked.length) return report;

  const storeIds = [...new Set(picked.map((r) => r.store_id))];
  const { data: stores } = await admin.from("stores").select("id,name").in("id", storeIds);
  const storeName = new Map(((stores ?? []) as { id: string; name: string | null }[]).map((s) => [s.id, s.name ?? "la tienda"]));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const model = env.xaiLocationModel();
  const mcpUrl = `${env.siteUrl()}/api/mcp`;

  await Promise.all(picked.map(async (row) => {
    const label = row.order_name ?? row.order_id;
    const attempts = row.attempts + 1;
    // Se toma antes de llamar: otra pasada que corra a la vez no la manda otra vez.
    const sentAt = new Date().toISOString();
    const { data: claimed, error: claimError } = await admin
      .from(AGENT_REQUESTS_TABLE)
      .update({ status: "enviada", attempts, sent_at: sentAt, error: null, updated_at: sentAt })
      .eq("id", row.id)
      .eq("status", row.status)
      .eq("attempts", row.attempts)
      .select("id");
    if (claimError) {
      report.errors.push(`No se pudo tomar ${label}: ${claimError.message}`);
      return;
    }
    if (!((claimed ?? []) as unknown[]).length) return;

    const asked = await askGrok(fetchImpl, {
      apiKey,
      body: grokLocationRequestBody({ model, mcpUrl, token, orderName: row.order_name ?? label, storeName: storeName.get(row.store_id) ?? "la tienda" }),
    });
    // ¿Dejó su propuesta? Grok la deja durante la misma llamada.
    let answeredAt: string | null = null;
    try {
      const notes = await agentLocationNoteTimes(admin, [row.order_id]);
      answeredAt = agentRequestAnswered(row, notes.get(row.order_id) ?? []);
    } catch {
      // Sin poder leerlo, la pasada siguiente lo da por respondido.
    }
    const doneAt = new Date().toISOString();
    if (answeredAt) {
      const { error } = await admin.from(AGENT_REQUESTS_TABLE).update({ status: "respondida", answered_at: answeredAt, error: null, updated_at: doneAt }).eq("id", row.id);
      if (error) report.errors.push(`No se pudo guardar la respuesta de ${label}: ${error.message}`);
      report.sent += 1;
      report.items.push({ orderName: row.order_name, outcome: "respondida" });
      return;
    }
    const error = asked.ok ? "Grok respondió sin proponer la ubicación." : asked.error;
    const last = attempts >= AGENT_REQUEST_MAX_ATTEMPTS;
    const { error: saveError } = await admin
      .from(AGENT_REQUESTS_TABLE)
      .update({ status: "fallo", error: last ? `${error} No se vuelve a pedir.`.slice(0, 500) : error.slice(0, 500), updated_at: doneAt })
      .eq("id", row.id);
    if (saveError) report.errors.push(`No se pudo guardar el fallo de ${label}: ${saveError.message}`);
    if (asked.ok) report.sent += 1;
    report.failed += 1;
    report.items.push({ orderName: row.order_name, outcome: "fallo", detail: error });
  }));
  return report;
}
