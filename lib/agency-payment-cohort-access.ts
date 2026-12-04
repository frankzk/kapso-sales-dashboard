import type { SupabaseClient } from "@supabase/supabase-js";
import type { MasterFilters } from "@/lib/order-master-filters";

/** The same paginated source for the Master list, its counts and its export. RLS remains active. */
export function masterCohortQuery(
  sb: SupabaseClient, storeIds: string[], filters: MasterFilters,
  columns: string, options?: { count: "exact"; head: true },
) {
  // Los pedidos de un resultado de «Entrega Lima» (MOM §17.1.1, 0365). Va
  // primero: si la URL trae las dos cohortes, la lista es la que su aviso nombra.
  if (filters.limaDelivery) {
    return sb.rpc("order_master_lima_delivery", {
      p_store_ids: storeIds, p_from: filters.limaDelivery.from, p_to: filters.limaDelivery.to,
      p_outcome: filters.limaDelivery.outcome,
    }, options).select(columns);
  }
  if (!filters.agencyUnpaid && !filters.historicalPaid) return sb.from("order_master").select(columns, options);
  return sb.rpc("order_master_agency_payments", {
    p_store_ids: storeIds, p_from: filters.agencyUnpaid?.from ?? null, p_to: filters.agencyUnpaid?.to ?? null,
    p_bucket: filters.historicalPaid ? "historical" : filters.agencyPaymentView ?? "collect",
  }, options).select(columns);
}
