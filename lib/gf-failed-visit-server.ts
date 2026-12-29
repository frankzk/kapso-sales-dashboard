import "server-only";

// Lo que lee `gfMustCallAgain` (lib/gf-failed-visit.ts): las salidas, las paradas de Grupo GF y los hechos del pedido.
import type { SupabaseClient } from "@supabase/supabase-js";
import { GF_AGREED_EVENT, gfAgreedDate, gfMustCallAgain, type GfFailedVisitFacts } from "@/lib/gf-failed-visit";
import { CHAIN_EVENT_KINDS } from "@/lib/lima-retry-chain";
import { SALIDA_ACTIVA_COLUMNS } from "@/lib/salida-activa-server";
import { limaTodayKey } from "@/lib/shipments";

/** Pedidos por lectura: los hechos de un pedido son unos 15 y PostgREST corta en 1.000 filas. */
const ORDERS_PER_READ = 25;

/** Los pedidos cuya guía GF nueva va a «Por llamar», y los que tienen una fecha acordada vigente (`agreed`). Si una lectura
 * falla, lo dice y no decide. */
export async function ordersToCallAgain(
  admin: SupabaseClient, orderIds: readonly string[], failedAt?: string | null,
): Promise<{ ok: true; orders: Set<string>; agreed: Set<string> } | { ok: false; error: string }> {
  const orders = new Set<string>(), agreed = new Set<string>(), today = limaTodayKey();
  for (let i = 0; i < orderIds.length; i += ORDERS_PER_READ) {
    const ids = orderIds.slice(i, i + ORDERS_PER_READ);
    const [outputs, stops, reports, decisions] = await Promise.all([
      admin.from("shipments").select(`id,order_id,courier,guide_code,delivery_status,created_at,${SALIDA_ACTIVA_COLUMNS}`).in("order_id", ids),
      admin.from("delivery_stops").select("order_id,status,outcome_reason,note,reported_at,created_at").in("order_id", ids).eq("status", "no_entregado"),
      admin.from("order_events").select("order_id,kind,occurred_at,new_operational,note,payload").in("order_id", ids).eq("courier", "gf_courier")
        .in("kind", ["courier_status", "courier_report"]).order("occurred_at", { ascending: false }),
      admin.from("order_events").select("order_id,kind,occurred_at,payload").in("order_id", ids).in("kind", [GF_AGREED_EVENT, CHAIN_EVENT_KINDS.approved]),
    ]);
    const failed = [outputs, stops, reports, decisions].find((r) => r.error);
    if (failed?.error) return { ok: false, error: failed.error.message };
    type Row<T> = T & { order_id: string };
    const own = <T,>(rows: unknown, id: string) => ((rows ?? []) as Row<T>[]).filter((r) => r.order_id === id);
    for (const id of ids) {
      const facts: GfFailedVisitFacts = {
        outputs: own(outputs.data, id), stops: own(stops.data, id),
        events: own([...(reports.data ?? []), ...(decisions.data ?? [])], id),
      };
      if (gfMustCallAgain(facts, today, failedAt)) orders.add(id);
      if (gfAgreedDate(facts, today, failedAt)) agreed.add(id);
    }
  }
  return { ok: true, orders, agreed };
}
