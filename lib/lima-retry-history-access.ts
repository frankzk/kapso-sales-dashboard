// La lectura del historial de cada variante de reintento Aliclik de Lima
// (MOM §9.5, «Qué tan seguido se entrega cada reintento», owner 06-12-2026).
// La regla —qué cuenta y cómo se clasifica— está en lib/lima-retry-history.ts.
//
// Dos lecturas: los hechos «Aprobar» de los últimos 90 días de las tiendas
// (`order_events_kind_idx`: tienda y tipo) y las guías de Aliclik y de GF
// Courier de esos pedidos (GF desde el 08-12-2026: «AUTOECOM → GF Courier»).
// Cada reintento se une a SU guía por el código que quedó en el hecho
// (`payload.guide`): un pedido de la cadena tiene varias guías.
//
// Solo servidor: la llama `loadReproLima` (lib/repro-lima-access.ts) con el
// cliente de servicio. No lleva `server-only`, como ese archivo: sus pruebas
// lo cargan sin simular el paquete.

import type { createAdminSupabase } from "@/lib/db";
import { allCourierRows, courierRowsByIds } from "@/lib/courier-flow";
import { CHAIN_EVENT_KINDS, gfCourierChainReason } from "@/lib/lima-retry-chain";
import { RETRY_HISTORY_DAYS, buildRetryHistory, retryEventVariant, type RetryHistory } from "@/lib/lima-retry-history";
import { sharedCache } from "@/lib/ttl-cache";

type Admin = ReturnType<typeof createAdminSupabase>;

type ApprovedEvent = { order_id: string; payload: Record<string, unknown> | null };
type GuideRow = {
  order_id: string;
  courier: string | null;
  guide_code: string | null;
  external_order_number: string | null;
  delivery_status: string | null;
  reported_status: string | null;
};

/**
 * El estado con que se cuenta la guía. GF Courier no cierra la que falla: la
 * deja «pendiente» con su incidencia (no contesta, no estaba, rechazo…), y
 * contarla «en camino» la dejaría abierta para siempre. Una incidencia que
 * reprograma sigue en camino. Pura.
 */
export function retryGuideStatus(guide: Pick<GuideRow, "courier" | "delivery_status" | "reported_status">): string | null {
  if ((guide.courier ?? "").trim().toLowerCase() !== "gf_courier" || guide.delivery_status === "entregado") return guide.delivery_status;
  const reason = gfCourierChainReason(guide.reported_status);
  return reason && reason !== "reprogramado" ? "no_entregado" : guide.delivery_status;
}

const guideKey = (orderId: string, code: string) => `${orderId}|${code.trim().toUpperCase()}`;

/**
 * El mismo historial, de hace 10 minutos como mucho (30-12-2026). Es una tasa de 90 días: un reintento más no la mueve,
 * y Repro Lima la calculaba entera en cada carga, diez lecturas de cada ochenta. Es de las tiendas, no de la persona:
 * la comparten quienes ven las mismas. Un fallo no se recuerda.
 */
const RETRY_HISTORY_TTL_MS = 10 * 60_000;
const recentHistory = sharedCache<RetryHistory>({ ttlMs: RETRY_HISTORY_TTL_MS, maxEntries: 50 });
export function loadRecentRetryHistory(admin: Admin, storeIds: readonly string[], now: Date = new Date()): Promise<RetryHistory> {
  return recentHistory.get([...storeIds].sort().join(","), () => loadRetryHistory(admin, storeIds, now), now.getTime());
}
/** Solo para las pruebas. */
export function forgetRetryHistory(): void {
  recentHistory.clear();
}

/** El historial por variante de los reintentos de estas tiendas. Lanza si una lectura falla. */
export async function loadRetryHistory(admin: Admin, storeIds: readonly string[], now: Date = new Date()): Promise<RetryHistory> {
  if (!storeIds.length) return {};
  const since = new Date(now.getTime() - RETRY_HISTORY_DAYS * 86_400_000).toISOString();
  // Por páginas y en orden fijo: una respuesta trae 1000 filas como mucho.
  const events = await allCourierRows<ApprovedEvent>((from, to) => admin
    .from("order_events")
    .select("order_id,payload")
    .in("store_id", [...storeIds])
    .eq("kind", CHAIN_EVENT_KINDS.approved)
    .gte("occurred_at", since)
    .order("occurred_at")
    .order("id")
    .range(from, to) as unknown as PromiseLike<{ data: ApprovedEvent[] | null; error: { message: string } | null }>);
  const retries = events.flatMap((event) => {
    const variant = retryEventVariant(event.payload);
    const guide = typeof event.payload?.guide === "string" ? event.payload.guide.trim() : "";
    return variant && guide ? [{ orderId: event.order_id, variant, guide }] : [];
  });
  if (!retries.length) return {};
  const { data: guides } = await courierRowsByIds<GuideRow>([...new Set(retries.map((r) => r.orderId))], (chunk) => admin
    .from("shipments")
    .select("order_id,courier,guide_code,external_order_number,delivery_status,reported_status")
    .in("order_id", chunk)
    .in("courier", ["aliclik", "gf_courier"]) as unknown as PromiseLike<{ data: GuideRow[] | null; error: { message: string } | null }>);
  const statusByGuide = new Map<string, string | null>();
  for (const guide of guides) {
    for (const code of [guide.external_order_number, guide.guide_code]) {
      if (code?.trim()) statusByGuide.set(guideKey(guide.order_id, code), retryGuideStatus(guide));
    }
  }
  // Un hecho sin su guía en Kapta (se anuló y se borró, o nunca se guardó) no se cuenta.
  return buildRetryHistory(retries.flatMap((r) => {
    const key = guideKey(r.orderId, r.guide);
    return statusByGuide.has(key) ? [{ variant: r.variant, deliveryStatus: statusByGuide.get(key) }] : [];
  }));
}
