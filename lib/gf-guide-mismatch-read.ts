// ¿La guía GF viva coincide con el pedido de hoy? (owner, 03-12-2026, #KP210502: GF cobraba S/ 149 de un pedido de
// S/ 350). La guía automática se creaba a los pocos minutos de entrar el pedido, mientras la tienda lo seguía
// cambiando, y Kapta no corrige una guía ya creada. La ficha lo avisa con `gfGuideMismatch` (lib/gf-courier-order.ts).
// Solo lee: la guía que se mandó (`gf_order_requests`) y lo que se cobra hoy (total − adelantos validados). Sin
// «server-only»: lo importa lib/orders-master-access.ts, que también llega al navegador (test/anura-ui.test.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { gfGuideMismatch, type GfGuideMismatch } from "@/lib/gf-courier-order";
import { isWebPrepaid } from "@/lib/order-paid";
import type { PaymentGateway } from "@/lib/payment-gateway";
import { CUSTOMER_PAYMENT_KINDS } from "@/lib/pending-voucher";

type GuideLike = { courier: string | null; guide_code: string | null; delivery_status: string | null; returned_at?: string | null };
type LineLike = { sku?: string | null; title?: string | null; quantity?: number | string | null };
type PaymentLike = { kind: string; amount: number | null; validation_status: string };

/** Sin guía GF viva, o sin poder leer lo necesario, null: es un aviso, no un dato del pedido. */
export async function loadGfGuideMismatch(
  sb: SupabaseClient,
  input: { orderId: string; orderTotal: number | string | null; guides: GuideLike[]; lines: LineLike[]; payments: PaymentLike[] | null },
): Promise<GfGuideMismatch | null> {
  const live = input.guides.find((g) => g.courier === "gf_courier" && g.guide_code && ["pendiente", "en_ruta"].includes(g.delivery_status ?? "") && !g.returned_at);
  // Sin los pagos no se sabe cuánto hay que cobrar: mejor no avisar que avisar mal.
  if (!live || input.payments === null || input.orderTotal == null) return null;
  const [sent, order] = await Promise.all([
    sb.from("gf_order_requests").select("request").eq("order_id", input.orderId).eq("tracking_id", live.guide_code!).eq("status", "sent")
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    sb.from("orders").select("financial_status,payment_gateway,total_refunded").eq("id", input.orderId).maybeSingle(),
  ]);
  if (sent.error || !sent.data || order.error || !order.data) return null;
  const kinds = new Set<string>(CUSTOMER_PAYMENT_KINDS);
  const advance = input.payments.filter((p) => kinds.has(p.kind) && p.validation_status === "validado").reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const o = order.data as { financial_status: string | null; payment_gateway: string | null; total_refunded: number | string | null };
  return gfGuideMismatch((sent.data as { request: unknown }).request, {
    orderTotal: Number(input.orderTotal),
    advancePaid: advance,
    webPrepaid: isWebPrepaid({ financialStatus: o.financial_status, totalRefunded: Number(o.total_refunded ?? 0), paymentGateway: o.payment_gateway as PaymentGateway | null }),
    lines: input.lines.map((l) => ({ sku: l.sku ?? null, title: l.title ?? null, quantity: Number(l.quantity ?? 0) })),
  });
}
