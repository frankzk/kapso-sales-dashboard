// La lectura de la ubicación que propuso el agente de IA (MOM §42.11 y §9.5,
// owner 06-12-2026). La regla está en lib/agent-location.ts.
//
// Solo servidor (cliente de servicio). No lleva `server-only`: la carga
// `loadReproLima`, cuyas pruebas no simulan ese paquete.

import type { SupabaseClient } from "@supabase/supabase-js";
import { courierRowsByIds } from "@/lib/courier-flow";
import { agentLocationSuggestion, type AgentLocationSuggestion } from "@/lib/agent-location";

type NoteRow = { order_id: string; body: string | null; details: Record<string, unknown> | null; created_at: string };

/**
 * La sugerencia de cada pedido, de sus notas de ubicación hechas. Se leen
 * solo las que empiezan por «Ubicación», que es como las escribe la rutina y
 * la herramienta. Lanza si la lectura falla.
 */
export async function loadAgentLocationSuggestions(
  admin: Pick<SupabaseClient, "from">,
  orderIds: readonly string[],
): Promise<Map<string, AgentLocationSuggestion>> {
  const out = new Map<string, AgentLocationSuggestion>();
  const ids = [...new Set(orderIds.filter(Boolean))];
  if (!ids.length) return out;
  const { data } = await courierRowsByIds<NoteRow>(ids, (chunk) => admin
    .from("agent_actions")
    .select("order_id,body,details,created_at")
    .in("order_id", chunk)
    .eq("action", "nota")
    .eq("status", "hecha")
    .ilike("body", "ubicaci%") as unknown as PromiseLike<{ data: NoteRow[] | null; error: { message: string } | null }>, 50);
  const byOrder = new Map<string, NoteRow[]>();
  for (const row of data) byOrder.set(row.order_id, [...(byOrder.get(row.order_id) ?? []), row]);
  for (const [orderId, rows] of byOrder) {
    const suggestion = agentLocationSuggestion(rows);
    if (suggestion) out.set(orderId, suggestion);
  }
  return out;
}
