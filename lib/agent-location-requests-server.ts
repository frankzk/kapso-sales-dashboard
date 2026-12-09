// La cola `agent_location_requests` (0377; MOM §42.13 y §9.5): ponerle un
// pedido, leerla para el agente (`pedidos_sin_ubicacion`) y dar por respondidas
// las pedidas que ya tienen su propuesta. La regla está en
// lib/agent-location-requests.ts.
//
// Solo servidor (cliente de servicio). No lleva `server-only`: la usan la
// pasada de los reintentos y el conector, cuyas pruebas no simulan ese paquete.

import type { SupabaseClient } from "@supabase/supabase-js";
import { courierRowsByIds } from "@/lib/courier-flow";
import {
  AGENT_REQUEST_COOLDOWN_DAYS,
  agentRequestAnswered,
  limaDayMinus,
  shouldRequestAgentLocation,
  type AgentLocationRequestRow,
} from "@/lib/agent-location-requests";

export const AGENT_REQUESTS_TABLE = "agent_location_requests";

/** El mensaje cuando falta la 0377. */
export const AGENT_REQUESTS_MIGRATION_MISSING = "Falta aplicar la migración 0377 (agent_location_requests).";

export function isAgentRequestsMigrationMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /agent_location_requests/i.test(error.message ?? "");
}

type Admin = Pick<SupabaseClient, "from">;
type NoteTime = { order_id: string; created_at: string };

/**
 * Cuándo dejó el agente cada nota de ubicación de estos pedidos (de cualquier
 * clase: «no localizado» también es una respuesta). Lanza si la lectura falla.
 */
export async function agentLocationNoteTimes(admin: Admin, orderIds: readonly string[]): Promise<Map<string, NoteTime[]>> {
  const out = new Map<string, NoteTime[]>();
  const ids = [...new Set(orderIds.filter(Boolean))];
  if (!ids.length) return out;
  const { data } = await courierRowsByIds<NoteTime>(ids, (chunk) => admin
    .from("agent_actions")
    .select("order_id,created_at")
    .in("order_id", chunk)
    .eq("action", "nota")
    .eq("status", "hecha")
    .ilike("body", "ubicaci%") as unknown as PromiseLike<{ data: NoteTime[] | null; error: { message: string } | null }>, 50);
  for (const row of data) out.set(row.order_id, [...(out.get(row.order_id) ?? []), row]);
  return out;
}

export type AgentRequestOutcome = "pedida" | "ya_pedida" | { error: string };

/**
 * Pone el pedido en la cola, salvo que ya se haya pedido en los últimos 3 días
 * de Lima (`shouldRequestAgentLocation`). Nunca lanza.
 */
export async function requestAgentLocation(
  admin: Admin,
  input: { orgId: string; storeId: string; orderId: string; orderName: string | null; today: string },
): Promise<AgentRequestOutcome> {
  try {
    const since = limaDayMinus(input.today, AGENT_REQUEST_COOLDOWN_DAYS - 1);
    const { data, error } = await admin
      .from(AGENT_REQUESTS_TABLE)
      .select("lima_day")
      .eq("order_id", input.orderId)
      .gte("lima_day", since)
      .limit(5);
    if (error) return { error: isAgentRequestsMigrationMissing(error) ? AGENT_REQUESTS_MIGRATION_MISSING : error.message };
    if (!shouldRequestAgentLocation((data ?? []) as { lima_day: string }[], input.today)) return "ya_pedida";
    const { error: insertError } = await admin.from(AGENT_REQUESTS_TABLE).insert({
      org_id: input.orgId,
      store_id: input.storeId,
      order_id: input.orderId,
      order_name: input.orderName,
      lima_day: input.today,
    });
    if (insertError) return insertError.code === "23505" ? "ya_pedida" : { error: insertError.message };
    return "pedida";
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Pone varios pedidos en la cola de una vez (las novedades de GF Courier,
 * 09-12-2026): los que no se pidieron en los últimos 3 días de Lima. Una
 * lectura y una escritura; una fila que otra pasada ya puso no se duplica.
 * Nunca lanza.
 */
export async function requestAgentLocations(
  admin: Admin,
  items: readonly { orgId: string; storeId: string; orderId: string; orderName: string | null }[],
  today: string,
): Promise<{ requested: number; error?: string }> {
  if (!items.length) return { requested: 0 };
  try {
    const since = limaDayMinus(today, AGENT_REQUEST_COOLDOWN_DAYS - 1);
    const { data: existing } = await courierRowsByIds<{ order_id: string; lima_day: string }>(items.map((i) => i.orderId), (chunk) => admin
      .from(AGENT_REQUESTS_TABLE)
      .select("order_id,lima_day")
      .in("order_id", chunk)
      .gte("lima_day", since) as unknown as PromiseLike<{ data: { order_id: string; lima_day: string }[] | null; error: { message: string } | null }>);
    const asked = new Set(existing.map((r) => r.order_id));
    const fresh = [...new Map(items.filter((i) => !asked.has(i.orderId)).map((i) => [i.orderId, i])).values()];
    if (!fresh.length) return { requested: 0 };
    const { error } = await admin.from(AGENT_REQUESTS_TABLE).upsert(
      fresh.map((i) => ({ org_id: i.orgId, store_id: i.storeId, order_id: i.orderId, order_name: i.orderName, lima_day: today })),
      { onConflict: "order_id,lima_day", ignoreDuplicates: true },
    );
    if (error) return { requested: 0, error: isAgentRequestsMigrationMissing(error) ? AGENT_REQUESTS_MIGRATION_MISSING : error.message };
    return { requested: fresh.length };
  } catch (e) {
    return { requested: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

const OPEN_STATUSES = ["pendiente", "enviada", "fallo"] as const;
const REQUEST_COLUMNS = "id,org_id,store_id,order_id,order_name,lima_day,status,attempts,requested_at,sent_at,answered_at,error";

/**
 * Las pedidas abiertas de estas tiendas (o de todas, sin `storeIds`), de los
 * últimos 3 días de Lima, de la más antigua a la más nueva.
 */
export async function openAgentLocationRequests(
  admin: Admin,
  input: { today: string; storeIds?: readonly string[]; limit?: number },
): Promise<{ rows: AgentLocationRequestRow[]; error?: string }> {
  let query = admin
    .from(AGENT_REQUESTS_TABLE)
    .select(REQUEST_COLUMNS)
    .in("status", [...OPEN_STATUSES])
    .gte("lima_day", limaDayMinus(input.today, AGENT_REQUEST_COOLDOWN_DAYS - 1));
  if (input.storeIds) query = query.in("store_id", [...input.storeIds]);
  const { data, error } = await query.order("requested_at", { ascending: true }).limit(input.limit ?? 300);
  if (error) return { rows: [], error: isAgentRequestsMigrationMissing(error) ? AGENT_REQUESTS_MIGRATION_MISSING : error.message };
  return { rows: (data ?? []) as AgentLocationRequestRow[] };
}

/**
 * Da por respondidas las pedidas con una propuesta del agente hecha después
 * de pedirla, y devuelve las que siguen abiertas. Lanza si no puede leer las
 * notas; lo que no pudo marcar lo deja para la vez siguiente (`errors`).
 */
export async function settleAnsweredRequests(
  admin: Admin,
  rows: readonly AgentLocationRequestRow[],
  now: Date,
): Promise<{ open: AgentLocationRequestRow[]; answered: AgentLocationRequestRow[]; errors: string[] }> {
  const notes = await agentLocationNoteTimes(admin, rows.map((r) => r.order_id));
  const open: AgentLocationRequestRow[] = [];
  const answered: AgentLocationRequestRow[] = [];
  const errors: string[] = [];
  for (const row of rows) {
    const at = agentRequestAnswered(row, notes.get(row.order_id) ?? []);
    if (!at) {
      open.push(row);
      continue;
    }
    const { error } = await admin
      .from(AGENT_REQUESTS_TABLE)
      .update({ status: "respondida", answered_at: at, error: null, updated_at: now.toISOString() })
      .eq("id", row.id);
    if (error) errors.push(`${row.order_name ?? row.order_id}: ${error.message}`);
    answered.push({ ...row, status: "respondida", answered_at: at });
  }
  return { open, answered, errors };
}

/** Un pedido de la cola, como lo ve el agente. */
export interface AgentLocationQueueItem {
  request: AgentLocationRequestRow;
  district: string | null;
  province: string | null;
  address: string | null;
}

/**
 * La cola para `pedidos_sin_ubicacion`: las pedidas abiertas de estas tiendas
 * que el agente todavía no respondió, con el distrito y la dirección del
 * pedido. Solo lee.
 */
export async function loadAgentLocationQueue(
  admin: Admin,
  input: { today: string; storeIds: readonly string[]; limit: number },
): Promise<{ items: AgentLocationQueueItem[]; error?: string }> {
  if (!input.storeIds.length) return { items: [] };
  const listed = await openAgentLocationRequests(admin, { today: input.today, storeIds: input.storeIds });
  if (listed.error) return { items: [], error: listed.error };
  const notes = await agentLocationNoteTimes(admin, listed.rows.map((r) => r.order_id));
  const pending = listed.rows.filter((r) => !agentRequestAnswered(r, notes.get(r.order_id) ?? [])).slice(0, input.limit);
  if (!pending.length) return { items: [] };
  type Place = { order_id: string; district: string | null; province: string | null; address: string | null };
  const { data, error } = await admin
    .from("order_master")
    .select("order_id,district,province,address")
    .in("order_id", pending.map((r) => r.order_id));
  if (error) return { items: [], error: error.message };
  const places = new Map(((data ?? []) as Place[]).map((p) => [p.order_id, p]));
  return {
    items: pending.map((request) => {
      const place = places.get(request.order_id);
      return { request, district: place?.district ?? null, province: place?.province ?? null, address: place?.address ?? null };
    }),
  };
}
