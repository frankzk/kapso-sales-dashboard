// La clave de recojo cuando Flow confirma el pago (MOM §12, 22-12-2026).
//
// EL CASO. #KP214336 pagó su saldo de S/ 348 con el link de cobro y la página de
// Flow le prometió la clave «en este mismo chat». Ninguna de las puertas de Flow
// (el aviso, la constancia subida a mano) la mandaba.
//
// Es la misma función y las mismas rejas que el resto (lib/pickup-key-delivery).
// Aquí no hay una persona delante ni un reporte que leer, así que si le tocaba
// salir y no salió, el pedido lo dice en su línea de tiempo.
//
// SERVER-ONLY.

import type { SupabaseClient } from "@supabase/supabase-js";
import { deliverPickupKey, type PickupKeyDeliveryResult } from "@/lib/pickup-key-delivery";

/** El evento del pedido cuando la clave debía salir sola y no salió. */
export const KEY_NOT_SENT = "key_not_sent";

/** Manda la clave que suelta un pago de Flow recién validado. Nunca lanza. */
export async function sendKeyForFlowPayment(
  admin: SupabaseClient,
  payment: { storeId: string; orderId: string; paymentId: string },
): Promise<PickupKeyDeliveryResult> {
  const result = await deliverPickupKey(admin, {
    storeId: payment.storeId,
    orderId: payment.orderId,
    actor: null,
    trigger: "flow",
    releasedByPaymentId: payment.paymentId,
  });
  if (!result.sent && result.pending) {
    try {
      await admin.from("order_events").insert({
        store_id: payment.storeId,
        order_id: payment.orderId,
        kind: KEY_NOT_SENT,
        source: "flow",
        note: `Pago completo confirmado por Flow. ${result.note}`,
      });
    } catch {
      // El aviso es de ayuda: el pago ya quedó validado.
    }
  }
  return result;
}
