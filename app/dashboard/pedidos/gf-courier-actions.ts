"use server";

// Acciones del Master para GF Courier por API (MOM §29.17). Toda la lógica vive en lib/gf-courier-guide.ts (sin
// "use server"); aquí solo se autoriza: permiso propio y acceso al pedido por RLS (order_master con la sesión).
// Las llama la tarjeta «GF Courier» de la Mesa de ruta (components/order-route-desk.tsx); cuándo se ofrece lo decide
// el plan de rutas (lib/order-route-plan.ts), no un panel aparte.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getMasterPermissions } from "@/lib/permissions-access";
import { cancelGfGuideFor, createGfGuideFor, sendGfWithAnotherBoxFor } from "@/lib/gf-courier-guide";
import { GF_COURIER } from "@/lib/gf-courier-track";
import { gfCancelRequested, gfCancelRequestedText } from "@/lib/gf-courier-status";

const MASTER_PATH = "/dashboard/pedidos";
export interface GfActionResult {
  notice?: string; error?: string; allowed?: unknown[]; pending?: boolean;
  /** Hubo un error, pero algo ya cambió (la guía anterior quedó anulada): la ficha se relee. */
  changed?: boolean;
}

async function access(orderId: string) {
  const sb = await createServerSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) redirect("/login");
  const { data } = await sb.from("order_master").select("order_id,store_id,shipping_mode").eq("order_id", orderId).maybeSingle();
  return data ? { userId: user.id, row: data as { order_id: string; store_id: string; shipping_mode: string | null } } : null;
}

export async function createGfCourierGuide(orderId: string): Promise<GfActionResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("gf_courier.create_guide")) return { error: "Tu rol no permite crear guías de GF Courier." };
  const ctx = await access(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const result = await createGfGuideFor(orderId, { userId: ctx.userId });
  revalidatePath(MASTER_PATH);
  if (!result.ok) return { error: result.error, ...(result.allowed ? { allowed: result.allowed } : {}), ...(result.pending ? { pending: true } : {}) };
  return { notice: `${result.adopted ? "Guía existente vinculada" : "Guía creada"} en GF Courier: ${result.trackingId} · envío S/ ${result.shippingCost.toFixed(2)} · entrega estimada ${result.estimatedDeliveryDate}.${result.nextDayNote ? ` ${result.nextDayNote}` : ""}` };
}

/** Anula la guía GF viva (GF solo lo permite antes de la preparación, sin costo) y aplica el estado devuelto. */
export async function cancelGfCourierGuide(orderId: string, reason: string, shipmentId?: string): Promise<GfActionResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("gf_courier.cancel_guide")) return { error: "Tu rol no permite anular guías de GF Courier." };
  const ctx = await access(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const why = reason.trim();
  if (why.length < 5) return { error: "Escribe el motivo de la anulación." };
  const admin = createAdminSupabase();
  let query = admin.from("shipments").select("id,guide_code,reported_status").eq("order_id", orderId).eq("courier", GF_COURIER)
    .in("delivery_status", ["pendiente", "en_ruta"]);
  if (shipmentId) query = query.eq("id", shipmentId);
  const { data } = await query.limit(1);
  const live = data?.[0] as { id: string; guide_code: string | null; reported_status: string | null } | undefined;
  if (!live?.guide_code) return { error: "El pedido no tiene una guía de GF Courier viva." };
  // Ya pedida: otra vez no la acelera, solo repite el pedido en GF.
  if (gfCancelRequested(live.reported_status)) return { notice: `Ya pediste anular ${live.guide_code}. ${gfCancelRequestedText(live.guide_code)}`, pending: true };
  const res = await cancelGfGuideFor(orderId, live.guide_code, { userId: ctx.userId, reason: why, note: "Guía de GF Courier anulada desde Kapta." }, admin);
  if (!res.ok) return { error: res.error };
  revalidatePath(MASTER_PATH);
  const cost = res.cancelCost > 0 ? ` Costo de anular: S/ ${res.cancelCost.toFixed(2)}.` : "";
  if (res.requested) return { notice: `${gfCancelRequestedText(res.trackingId)}${cost}`, pending: true };
  return { notice: `Guía ${res.trackingId} anulada en GF Courier${res.cancelCost > 0 ? ` (costo de anular S/ ${res.cancelCost.toFixed(2)})` : ", sin costo"}.` };
}

/**
 * «Sacar con otra caja» (owner, 26-12-2026, #AUR903818): la visita falló y la caja sigue con el motorizado. Anula esa
 * guía en GF y crea la siguiente. `day` (opcional): el día que acordó la clienta después de la visita; sin él, GF la
 * llama antes de salir. Pide los dos permisos: anular y crear.
 */
export async function sendGfCourierAnotherBox(orderId: string, input: { reason: string; day?: string | null; shipmentId: string }): Promise<GfActionResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("gf_courier.cancel_guide") || !perms.can("gf_courier.create_guide")) return { error: "Tu rol no permite anular y crear guías de GF Courier." };
  const ctx = await access(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const why = input.reason.trim();
  if (why.length < 5) return { error: "Escribe por qué sale con otra caja." };
  const admin = createAdminSupabase();
  const { data } = await admin.from("shipments").select("id,guide_code").eq("order_id", orderId).eq("courier", GF_COURIER)
    .in("delivery_status", ["pendiente", "en_ruta"]).eq("id", input.shipmentId).limit(1);
  const live = data?.[0] as { id: string; guide_code: string | null } | undefined;
  if (!live?.guide_code) return { error: "Esa guía de GF Courier ya no está viva. Recarga el pedido." };
  const res = await sendGfWithAnotherBoxFor(orderId, { shipmentId: live.id, trackingId: live.guide_code }, { userId: ctx.userId, reason: why, scheduledFor: input.day?.trim() || null }, admin);
  revalidatePath(MASTER_PATH);
  if (!res.ok) return { error: res.error, ...(res.allowed ? { allowed: res.allowed } : {}), ...(res.pending ? { pending: true } : {}), ...(res.cancelled ? { changed: true } : {}) };
  const cost = res.cancelCost > 0 ? ` (costo de anular S/ ${res.cancelCost.toFixed(2)})` : "";
  return { notice: `Guía nueva ${res.guide.trackingId} en GF Courier · envío S/ ${res.guide.shippingCost.toFixed(2)} · entrega estimada ${res.guide.estimatedDeliveryDate}.${res.guide.nextDayNote ? ` ${res.guide.nextDayNote}` : ""} La guía ${res.cancelled} quedó anulada${cost}: avisa al motorizado que tiene esa caja que no la entregue y que la devuelva a GF.` };
}
