// Adelanto pagado en la web (MOM §38.19, 28-11-2026; cod-core 0.10.62 de la
// tienda, `docs/kapta/adelanto-web.md` del repo de WooCommerce).
//
// QUÉ LLEGA. Quien no tiene contra entrega puede pagar en la web S/ 30 con Flow
// y el resto antes de recoger en la agencia. Flow cobra el total del pedido que
// recibe, así que la tienda genera DOS pedidos:
//   · el REAL, por el total, con la pasarela `cod_adelanto`; llega a Kapta en
//     «Por confirmar» cuando el adelanto ya se pagó, con las metas
//     `_kapta_adelanto_web` (monto), `_kapta_adelanto_web_flow` (transacción de
//     Flow) y `_kapta_adelanto_web_fecha` (ISO 8601), que `wooNoteAttributes`
//     copia a `note_attributes` sin el «_»;
//   · el DEL ADELANTO (`KP…-A`), solo con el cargo de S/ 30 y origen
//     `cod-core-adelanto`. No es una venta: `isWooOrderIngestible` lo deja
//     fuera (la tienda tampoco lo manda por webhook, pero sale en la API).
//
// QUÉ HACE KAPTA. El adelanto del real entra como un comprobante `adelanto`
// VALIDADO por ese monto, como los cobros de los links de Flow de Kapta
// (`lib/flow/confirm.ts`): lo validó la pasarela, no una persona. Con eso el
// pedido queda en «Diferencia pendiente» y sigue el flujo de agencia de siempre
// (link de Flow por la diferencia; clave de recojo solo con el total).
//
// UNA SOLA VEZ, SIN PISAR NADA. El webhook y la sincronización pasan por aquí
// muchas veces. Si el pedido ya tiene un primer pago vivo (adelanto o total:
// este mismo, o un Yape que alguien cargó antes), no se agrega otro; el índice
// único `order_payments_initial_payment_uniq` (0092) lo garantiza también ante
// dos entradas a la vez. La transacción de Flow va como nº de operación, único
// en todo el sistema (0049): el mismo pago subido a mano después choca con él.

import type { SupabaseClient } from "@supabase/supabase-js";

export interface WooWebAdvance {
  /** Monto pagado en la web (PEN), mayor que 0. */
  amount: number;
  /** Transacción de Flow, si la tienda la anotó. */
  flowRef: string | null;
  /** Cuándo se pagó (ISO 8601), si la fecha es válida. */
  paidAt: string | null;
}

function attribute(raw: unknown, name: string): string | null {
  const attrs = (raw as { note_attributes?: unknown } | null | undefined)?.note_attributes;
  if (!Array.isArray(attrs)) return null;
  for (const a of attrs) {
    if (a && typeof a === "object" && String((a as { name?: unknown }).name ?? "").trim().toLowerCase() === name) {
      const value = String((a as { value?: unknown }).value ?? "").trim();
      return value || null;
    }
  }
  return null;
}

/** El adelanto pagado en la web que trae el pedido (en `raw.note_attributes`), o null. */
export function wooWebAdvance(raw: unknown): WooWebAdvance | null {
  const amountText = attribute(raw, "kapta_adelanto_web");
  if (!amountText) return null;
  const amount = Math.round(Number(amountText.replace(",", ".")) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const flowRef = attribute(raw, "kapta_adelanto_web_flow");
  const fecha = attribute(raw, "kapta_adelanto_web_fecha");
  const paidAt = fecha && !Number.isNaN(Date.parse(fecha)) ? new Date(fecha).toISOString() : null;
  return { amount, flowRef: flowRef && /^[A-Za-z0-9._-]{1,64}$/.test(flowRef) ? flowRef : null, paidAt };
}

/** Lo que el drawer muestra en el comprobante (no hay imagen que mirar). */
export function describeWooWebAdvance(advance: WooWebAdvance): string {
  return [
    "Adelanto pagado en la web con Flow",
    advance.flowRef ? `transacción ${advance.flowRef}` : null,
    "validado por la pasarela",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * La chapa de la tabla del Master (0360, pedido del owner 30-11-2026): al lado
 * del código, como «Pagado por web», para los pedidos que trajeron el adelanto
 * pagado en la web. Se lee de `order_master.web_advance_amount`.
 */
export const WEB_ADVANCE_BADGE = "Adelanto por web";

/** El tooltip de la chapa: cuánto y por dónde. */
export function webAdvanceBadgeTitle(amount: number): string {
  return `Pagó S/ ${amount.toFixed(2)} de adelanto en la web con Flow (validado por la pasarela)`;
}

export type WooWebAdvanceOutcome = "sin_adelanto" | "registrado" | "ya_tenia_pago" | "error";

/**
 * Registra el adelanto web del pedido (`orders.id` = `orderId`) como comprobante
 * `adelanto` validado, si lo trae y el pedido todavía no tiene un primer pago
 * vivo. No recalcula el Master: lo hace quien llama, después.
 */
export async function registerWooWebAdvance(
  admin: SupabaseClient,
  storeId: string,
  orderId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<WooWebAdvanceOutcome> {
  const advance = wooWebAdvance(raw);
  if (!advance) return "sin_adelanto";

  const { data: existing, error: readErr } = await admin
    .from("order_payments")
    .select("id")
    .eq("order_id", orderId)
    .in("kind", ["adelanto", "total"])
    .neq("validation_status", "rechazado")
    .limit(1);
  if (readErr) return "error";
  if (existing && existing.length) return "ya_tenia_pago";

  const nowIso = now.toISOString();
  const notes = describeWooWebAdvance(advance);
  const { error: insErr } = await admin.from("order_payments").insert({
    store_id: storeId,
    order_id: orderId,
    kind: "adelanto",
    amount: advance.amount,
    operation_number: advance.flowRef,
    paid_at: advance.paidAt ?? nowIso,
    // Validado por la pasarela, no por una persona (como lib/flow/confirm.ts).
    validation_status: "validado",
    validated_at: nowIso,
    notes,
  });
  if (insErr) {
    // Otra entrada lo registró a la vez (índice único): ya está.
    if ((insErr as { code?: string }).code === "23505") return "ya_tenia_pago";
    console.error(`[woo-web-advance] ${JSON.stringify({ storeId, orderId, error: insErr.message })}`);
    return "error";
  }

  // La línea de tiempo explica por qué hay un pago validado sin que nadie lo validara.
  await admin.from("order_events").insert({
    store_id: storeId,
    order_id: orderId,
    kind: "payment",
    source: "system",
    new_status: "validado",
    note: `${notes}: S/ ${advance.amount.toFixed(2)}. El dinero está confirmado por Flow; falta la diferencia antes de recoger.`,
  });
  return "registrado";
}
