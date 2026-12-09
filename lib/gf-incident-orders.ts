// Los pedidos con una guía de GF Courier viva en una incidencia que sigue la
// cadena de reintentos de Lima (MOM §9.5, «GF Courier → AUTOECOM»): no
// contesta, no estaba, se cayó el pedido u otro (`gfCourierChainReason`). Los
// usan la pantalla de Repro Lima (el botón de la novedad, 09-12-2026) y la cola
// del agente de IA (§42.13).
//
// Solo servidor (cliente de servicio). Sin `server-only`: lo cargan lecturas
// cuyas pruebas no simulan ese paquete.

import type { SupabaseClient } from "@supabase/supabase-js";
import { courierRowsByIds } from "@/lib/courier-flow";
import { gfCourierChainReason } from "@/lib/lima-retry-chain";

/** Los motivos de GF Courier que siguen la cadena (los demás tienen su flujo). */
export const GF_INCIDENT_CHAIN_REASONS: ReadonlySet<string> = new Set(["no_contesta", "no_estaba", "pedido_caido", "otro"]);

/** ¿Este reporte de GF Courier sigue la cadena? Pura. */
export function gfIncidentFollowsChain(reportedStatus: string | null | undefined): boolean {
  return GF_INCIDENT_CHAIN_REASONS.has(gfCourierChainReason(reportedStatus) ?? "");
}

/**
 * Los pedidos de estas tiendas con una guía de GF Courier viva (pendiente o en
 * ruta, sin devolver) cuyo último reporte es una incidencia de la cadena.
 * Lanza si la lectura falla.
 */
export async function gfIncidentOrderIds(admin: Pick<SupabaseClient, "from">, storeIds: readonly string[]): Promise<Set<string>> {
  if (!storeIds.length) return new Set();
  type Row = { order_id: string | null; reported_status: string | null };
  const { data } = await courierRowsByIds<Row>([...storeIds], (chunk) => admin
    .from("shipments")
    .select("order_id,reported_status")
    .in("store_id", chunk)
    .eq("courier", "gf_courier")
    .in("delivery_status", ["pendiente", "en_ruta"])
    .is("returned_at", null)
    .like("reported_status", "INCIDENT%") as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>);
  return new Set(data.filter((s) => s.order_id && gfIncidentFollowsChain(s.reported_status)).map((s) => s.order_id!));
}
