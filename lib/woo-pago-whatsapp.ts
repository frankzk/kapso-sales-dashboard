// «Pago por WhatsApp» de la web (cod-core 0.10.81, MOM §38.20): cuándo Kapta pasa el pedido a «Procesando» en
// WooCommerce. Pura: la llamada y las escrituras están en lib/woo-pago-whatsapp-server.ts.
//
// Owner, 13-12-2026: «pásalo a Procesando cuando se valide el pago». La tienda crea el pedido en «Por confirmar»
// (`cod-pending`) sin ningún pago y retiene el Purchase de Meta hasta que pase a «Procesando»; la asesora cobra por
// WhatsApp el adelanto o el total. En cuanto Kapta tiene ese primer pago VALIDADO, lo pasa.

/** La marca que manda la tienda (`_kapta_pago_whatsapp` = "si" → `note_attributes`). */
export const PAGO_WHATSAPP_ATTR = "kapta_pago_whatsapp";

/** `order_events.kind` del hecho: Kapta lo pasó a «Procesando» en WooCommerce. */
export const WOO_PROCESSING_KIND = "woo_processing_kapta";

/** `order_events.source` del hecho. */
export const WOO_PROCESSING_SOURCE = "kapta";

/**
 * Los `payment_state` del Master con el primer pago ya validado: el adelanto validado (con o sin la diferencia cargada)
 * o el total. «Adelanto cargado» todavía no: falta validarlo.
 */
export const PAGO_WHATSAPP_PAID_STATES: readonly string[] = Object.freeze(["adelanto_validado", "diferencia_cargada", "pago_completo"]);

/** El estado de WooCommerce desde el que se pasa: «Por confirmar» de cod-core. */
export const PAGO_WHATSAPP_FROM_STATUS = "cod-pending";

/** Ya está como se quería (lo pasó una persona en wp-admin, o un intento anterior): no se vuelve a llamar. */
export const WOO_DONE_STATUSES: readonly string[] = Object.freeze(["processing", "completed"]);

/** Hasta cuántos días atrás se miran los pedidos (la prueba empezó el 11-12-2026). */
export const PAGO_WHATSAPP_LOOKBACK_DAYS = 30;

/** Cuántos pedidos pasa una pasada, como máximo. */
export const PAGO_WHATSAPP_BATCH = 25;

const TRUTHY = new Set(["si", "sí", "true", "1", "yes"]);

/** `wc-cod-pending` → `cod-pending`. */
export function wooStatusOf(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/^wc-/, "");
}

/** ¿El pedido trae la marca de «Pago por WhatsApp»? `attrs` es `raw.note_attributes`. */
export function isPagoWhatsapp(attrs: unknown): boolean {
  if (!Array.isArray(attrs)) return false;
  return attrs.some((a) => {
    const row = a as { name?: unknown; value?: unknown } | null;
    return String(row?.name ?? "").trim().toLowerCase() === PAGO_WHATSAPP_ATTR
      && TRUTHY.has(String(row?.value ?? "").trim().toLowerCase());
  });
}

export type PagoWhatsappAction =
  /** Pasarlo a «Procesando». */
  | "procesar"
  /** Ya está en «Procesando» o «Completado»: solo se anota, para no volver a mirarlo. */
  | "ya_procesado"
  /** No toca: sin marca, sin pago validado, anulado, ya pasado o en otro estado. */
  | null;

/** Qué hacer con un pedido. `wooStatus` es el estado de WooCommerce que tiene Kapta (o el releído). */
export function pagoWhatsappAction(input: {
  attrs: unknown;
  paymentState: string | null | undefined;
  wooStatus: unknown;
  cancelledAt: string | null | undefined;
  alreadyDone: boolean;
}): PagoWhatsappAction {
  if (input.alreadyDone || input.cancelledAt) return null;
  if (!isPagoWhatsapp(input.attrs)) return null;
  if (!PAGO_WHATSAPP_PAID_STATES.includes((input.paymentState ?? "").trim())) return null;
  const status = wooStatusOf(input.wooStatus);
  if (WOO_DONE_STATUSES.includes(status)) return "ya_procesado";
  if (status === PAGO_WHATSAPP_FROM_STATUS) return "procesar";
  return null;
}

const PAYMENT_LABEL: Readonly<Record<string, string>> = Object.freeze({
  adelanto_validado: "adelanto validado",
  diferencia_cargada: "adelanto validado",
  pago_completo: "pago completo validado",
});

/** La nota del hecho en la Actividad. */
export function wooProcessingNote(paymentState: string | null | undefined, already: boolean): string {
  const paid = PAYMENT_LABEL[(paymentState ?? "").trim()] ?? "pago validado";
  return already
    ? `Pago por WhatsApp: ${paid}. El pedido ya estaba en «Procesando» en WooCommerce.`
    : `Pago por WhatsApp: ${paid}. Kapta pasó el pedido a «Procesando» en WooCommerce (la tienda manda ahí el Purchase).`;
}
