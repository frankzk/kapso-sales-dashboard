// Qué hecho es cada movimiento de la Actividad de la ficha, para darle icono y
// tono (pedido del owner, 13-10-2026: «que los importantes tipo entregado o
// reprogramado o pedido generado tengan su icono, para que sean más
// digeribles»).
//
// DOS NIVELES. Los HITOS cambian el rumbo del pedido (se generó, se confirmó,
// salió, se reprogramó, se entregó, volvió, se anuló, se cobró) y llevan el
// tono de la parte del recorrido a la que pertenecen: los matices de
// macroetapa del MOM §25 (ámbar confirmación y pagos, celeste preparación,
// índigo despacho, cian seguimiento, naranja cierre, verde completado). El
// resto —llamadas, mensajes, notas, claves, barridos del courier— lleva su
// icono en gris de consulta, para que los hitos se lean primero.
//
// EL ESTADO NUEVO MANDA SOBRE EL TIPO. Un `courier_status`, un cambio manual o
// una gestión de Repro que dejan el pedido en «Entregado» son la entrega,
// aunque su tipo no lo diga: antes el punto miraba solo `kind` y la entrega de
// Swayp salía gris (#KP140633).
//
// El texto del movimiento dice lo mismo, así que ni el icono ni el color son
// nunca la única señal. Puro: lo prueba `test/order-timeline-fact.test.ts`.

import type { TimelineEntry } from "@/lib/orders-master-access";
import { courierDisplayName } from "@/lib/dispatched-with";
import { isAlidriver, isAutoecom } from "@/lib/aliclik-lima";

/** El dibujo del marcador; la ficha lo traduce a un icono de `components/icons`. */
export type TimelineIcon =
  | "pedido"
  | "confirmado"
  | "llamada"
  | "agente"
  | "mensaje"
  | "nota"
  | "pago"
  | "guia"
  | "paquete"
  | "programado"
  | "despacho"
  | "motorizado"
  | "entregado"
  | "reprogramado"
  | "fallo"
  | "devuelto"
  | "anulado"
  | "expediente"
  | "clave"
  | "automatico"
  | "ubicacion"
  | "estado"
  // Lo que dejó el agente de IA por el conector (MOM §42.9): su propio marcador.
  | "agente_ia";

/** Las macroetapas del MOM cuyo matiz toma un hito. */
export type TimelineStage = "por_confirmar" | "preparacion" | "por_despachar" | "en_curso" | "por_cerrar" | "finalizado";

export interface TimelineFact {
  /** null: un movimiento sin dibujo propio; la ficha pinta un punto. */
  icon: TimelineIcon | null;
  /** null: no es hito y va en gris de consulta. */
  stage: TimelineStage | null;
}

export type TimelineFactInput = Pick<TimelineEntry, "kind" | "newStatus" | "origin"> & {
  leadStatus?: string | null;
  /** `agente_ia`: lo dejó el agente de IA (nota o WhatsApp) y lleva su marcador. */
  source?: string | null;
};

const hito = (icon: TimelineIcon, stage: TimelineStage): TimelineFact => ({ icon, stage });
const consulta = (icon: TimelineIcon | null): TimelineFact => ({ icon, stage: null });

/** Tipos cuyo estado nuevo es el de la salida o del pedido (no el de un pago). */
const PAGO_KINDS = new Set(["payment", "payment_recipient_exception"]);

const POR_KIND: Record<string, TimelineFact> = {
  // Confirmación (ámbar): nace el pedido y el cliente dice que sí.
  created: hito("pedido", "por_confirmar"),
  lead_sale: hito("pedido", "por_confirmar"),
  confirmed: hito("confirmado", "por_confirmar"),
  confirmation_contact: consulta("llamada"),
  browser_call: consulta("llamada"),
  anura_call: consulta("llamada"),
  confirmation_followup: consulta("programado"),
  aliclik_risk_exception: consulta("pago"),
  aliclik_route_risk_exception: consulta("guia"),
  payment_recipient_exception: consulta("pago"),

  // Preparación (celeste): la guía o la salida existe.
  guide_created: hito("guia", "preparacion"),
  guide_registered: hito("guia", "preparacion"),
  route_output_created: hito("guia", "preparacion"),
  route_output_filled: consulta("guia"),
  guide_link_updated: consulta("guia"),
  guide_check: consulta("guia"),
  courier_assigned: consulta("guia"),
  courier_change: consulta("guia"),
  olva_tracking_linked: consulta("guia"),
  additional_output_reason: consulta("guia"),
  package_ready: consulta("paquete"),
  package_added: consulta("paquete"),
  package_removed: consulta("paquete"),
  manifest_created: consulta("paquete"),
  companion_linked: consulta("paquete"),
  companion_unlinked: consulta("paquete"),
  dispatch_programmed: consulta("programado"),
  dispatch_program_cleared: consulta("programado"),
  dispatch_program_overridden: consulta("programado"),
  dispatch_date_set: consulta("programado"),
  dispatch_date_cleared: consulta("programado"),
  aliclik_auto_guide_failed: consulta("guia"),
  gf_auto_guide_failed: consulta("guia"),
  chatby_confirmation_held: consulta("mensaje"),
  // MOM §6.1, «Guía automática para clientas con entregas» (0317): la guía de
  // Chatby salió con el GPS de una entrega anterior; el motivo nombra el pedido.
  chatby_history_guide: consulta("ubicacion"),
  // MOM §25, «Chatby» (02-11-2026): una persona le escribió a la clienta desde la ficha.
  chatby_message: consulta("mensaje"),
  // MOM §25, «Kapso» (11-11-2026): una persona le escribió a la clienta desde la ficha.
  kapso_message: consulta("mensaje"),
  // El WhatsApp que mandó el agente de IA por el conector (MOM §42.9).
  agent_whatsapp: consulta("mensaje"),

  // Despacho (índigo): el paquete sale de nuestras manos.
  swayp_desde_por_confirmar: hito("despacho", "por_despachar"),
  dispatched: hito("despacho", "por_despachar"),
  handed_to_courier: hito("despacho", "por_despachar"),
  custody_transferred: hito("despacho", "por_despachar"),
  pickup_checked: hito("despacho", "por_despachar"),
  logistics_request_accepted: consulta("despacho"),
  dispatch_route_assigned: consulta("despacho"),
  dispatch_route_reassigned: consulta("despacho"),
  office_checked: consulta("expediente"),

  // Seguimiento (cian): en la calle, y lo que pasa allí.
  out_for_delivery: hito("despacho", "en_curso"),
  reschedule: hito("reprogramado", "en_curso"),
  reroute: hito("reprogramado", "en_curso"),
  logistics_request_rescheduled: hito("reprogramado", "en_curso"),
  lima_repro_agreed: hito("reprogramado", "en_curso"),
  attempt_failed: hito("fallo", "en_curso"),
  pickup_declined: hito("fallo", "en_curso"),
  courier_status: consulta("despacho"),
  courier_report: consulta("fallo"),
  // Lo que anotó la oficina de GF para el motorizado (MOM §29.17, 30-12-2026).
  courier_note: consulta("nota"),
  stop_reported: consulta("motorizado"),
  novelty_solved: consulta("estado"),
  urpi_observation_resolved: consulta("estado"),
  lima_repro_call: consulta("llamada"),
  lima_repro_closed: consulta("expediente"),
  // La bandeja «Reintentos Aliclik» (03-11-2026).
  lima_retry_approved: hito("reprogramado", "en_curso"),
  lima_retry_dismissed: consulta("expediente"),
  lima_retry_auto_failed: consulta("guia"),
  call: consulta("llamada"),

  // Completado (verde).
  delivered: hito("entregado", "finalizado"),
  delivery_declared: hito("entregado", "finalizado"),
  delivered_unconfirmed_pickup: hito("entregado", "finalizado"),
  liquidation_closed: hito("pago", "finalizado"),
  order_finalized: hito("expediente", "finalizado"),

  // Cierre (naranja): vuelve, se anula o queda una cuenta abierta.
  cancelled_shopify: hito("anulado", "por_cerrar"),
  cancelled_woocommerce: hito("anulado", "por_cerrar"),
  return_started: hito("devuelto", "por_cerrar"),
  return_requested: hito("devuelto", "por_cerrar"),
  return_received: hito("devuelto", "por_cerrar"),
  returned: hito("devuelto", "por_cerrar"),
  returned_to_office: hito("devuelto", "por_cerrar"),
  customer_return_started: hito("devuelto", "por_cerrar"),
  customer_return_resolved: hito("devuelto", "por_cerrar"),
  refund_requested: hito("pago", "por_cerrar"),
  refund_completed: hito("pago", "por_cerrar"),
  liquidation_observed: hito("pago", "por_cerrar"),
  indemnity_requested: hito("pago", "por_cerrar"),
  indemnity_resolved: hito("pago", "por_cerrar"),
  courier_loss_declared: hito("fallo", "por_cerrar"),
  inventory_reconciled: consulta("paquete"),
  merma_closed: consulta("expediente"),
  guide_cancelled: consulta("anulado"),
  route_output_cancelled: consulta("anulado"),
  manifest_cancelled: consulta("anulado"),
  recovery_discarded: consulta("anulado"),
  confirmation_cancellation_task_created: consulta("anulado"),

  // Consulta (gris).
  order_reopened: consulta("expediente"),
  // El pedido vuelve a estar vivo en WooCommerce (MOM §38.3): su macroetapa la
  // decide el Master, no este hecho.
  reactivated_woocommerce: consulta("estado"),
  woo_processing_kapta: consulta("estado"),
  customer_name_update_requested: consulta("expediente"),
  customer_name_updated: consulta("expediente"),
  route_reopened: consulta("expediente"),
  key_registered: consulta("clave"),
  key_view: consulta("clave"),
  key_shared: consulta("clave"),
  key_not_sent: consulta("clave"),
  flow_payment_held: consulta("pago"),
  whatsapp_template: consulta("mensaje"),
  coverage_changed: consulta("ubicacion"),
  aliclik_duplicate_resolution: consulta("estado"),
  status_override: consulta("estado"),
  state_change: consulta("estado"),
  comment: consulta("nota"),
  note: consulta("nota"),
  system: consulta("automatico"),
  lead_call: consulta("llamada"),
  lead_message: consulta("mensaje"),
  lead_note: consulta("nota"),
  lead_state_change: consulta("estado"),
  lead_system: consulta("automatico"),
  lead_voice_agent: consulta("agente"),
};

/**
 * De dónde salió un movimiento, para la línea de la fecha: «Repro Provincia»,
 * «Leads», «WooCommerce» (los hechos que escribe la entrada de WooCommerce,
 * MOM §38.3), «Chatby» (la confirmación automática, MOM §6.1), «Agente de IA»
 * (lo que hizo el agente por el conector, MOM §42.9) o la fuente
 * guardada tal cual (`shopify`, `aliclik`, `manual`…).
 */
export function timelineOriginLabel(t: Pick<TimelineEntry, "origin" | "source">): string {
  if (t.origin === "gestion") return "Repro Provincia";
  if (t.origin === "leads") return "Leads";
  if (t.source === "woocommerce") return "WooCommerce";
  // La confirmación automática por Chatby (MOM §6.1, 01-11-2026).
  if (t.source === "chatby") return "Chatby";
  // «Llamar con Anura» (MOM §8.7): el hecho lo escribe el aviso de Anura.
  if (t.source === "anura") return "Anura";
  // Lo que confirmó la pasarela, sin persona (MOM §12).
  if (t.source === "flow") return "Flow";
  // Lo que hizo el agente de IA por el conector (MOM §42.9): notas y WhatsApp.
  if (t.source === "agente_ia") return "Agente de IA";
  return t.source;
}

export function timelineFact(t: TimelineFactInput): TimelineFact {
  // Lo que hizo el agente de IA se reconoce de un vistazo (owner, 09-11-2026):
  // su nota o su WhatsApp, nunca un hito.
  if (t.source === "agente_ia") return consulta("agente_ia");
  // De Leads: el lead pasó a «Pedido generado». Es el nacimiento del pedido
  // aunque lo escriba el automático o una llamada.
  if (t.origin === "leads" && t.leadStatus === "pedido_generado") return hito("pedido", "por_confirmar");

  // Un pago lleva su propio estado (validado, rechazado…), no el del pedido.
  if (t.kind === "payment") {
    if (t.newStatus === "validado" || t.newStatus === "rechazado") return hito("pago", "por_confirmar");
    return consulta("pago");
  }
  if (!PAGO_KINDS.has(t.kind)) {
    if (t.newStatus === "entregado") return hito("entregado", "finalizado");
    if (t.newStatus === "devuelto") return hito("devuelto", "por_cerrar");
    if (t.newStatus === "anulado") {
      // El pedido anulado a mano es un hito; una guía que el courier da por
      // anulada (el barrido de Aliclik, una gestión de Repro) es una corrección.
      return t.kind === "status_override" ? hito("anulado", "por_cerrar") : consulta("anulado");
    }
  }
  return POR_KIND[t.kind] ?? consulta(null);
}

/**
 * El nombre del courier de un hecho de la Actividad (owner, 16-11-2026: «en este
 * historial falta el nombre del courier»): «Aliclik · ALIDRIVER», «GF Courier»,
 * «Swayp». Con Aliclik, su transporte (el de la guía); sin courier, null.
 */
export function courierEventName(courier: string | null | undefined, transportName?: string | null): string | null {
  const code = courier?.trim();
  if (!code) return null;
  const name = courierDisplayName(code);
  if (code.toLowerCase() !== "aliclik") return name;
  const transport = isAutoecom(transportName) ? "AUTOECOM" : isAlidriver(transportName) ? "ALIDRIVER" : transportName?.trim() || null;
  return transport ? `${name} · ${transport}` : name;
}

/** Los hechos que informa un courier: su título nombra al courier en vez de «el courier». */
const COURIER_EVENT_TITLE: Record<string, string> = {
  courier_status: "Estado informado por",
  courier_report: "Resultado informado por",
  courier_note: "Nota de",
};

/** El título de un hecho de la Actividad que dice qué courier lo informó; null para el resto. */
export function courierEventTitle(entry: Pick<TimelineEntry, "kind" | "courier"> & { courierName?: string | null }): string | null {
  const head = COURIER_EVENT_TITLE[entry.kind];
  if (!head) return null;
  const name = entry.courierName ?? courierEventName(entry.courier);
  return name ? `${head} ${name}` : null;
}

/** Segundos entre el cambio de estado y su motivo para leerlos como un solo aviso de GF Courier. */
export const GF_REASON_WINDOW_SECONDS = 120;

/**
 * EL ESTADO Y SU MOTIVO, EN UNA SOLA LÍNEA (owner, 19-11-2026: «¿estas dos no
 * deberían ir juntas?»). Un aviso de GF Courier con motivo deja dos hechos: el
 * cambio de estado que escribe la relectura (`courier_status`, «GF Courier:
 * anulado · Anulada.») y su motivo (`courier_report`, «GF Courier: sin
 * cobertura — por Frankz Kastner (GF).», lib/gf-webhook-note.ts), con
 * segundos de diferencia. La Actividad los muestra juntos: el motivo pasa a
 * `extraNote` del cambio de estado de la MISMA guía dentro de
 * `GF_REASON_WINDOW_SECONDS`, el más cercano, y deja de ser una fila aparte.
 * Un motivo sin cambio de estado cerca (una fecha nueva, una nota) sigue solo.
 * Solo la vista: los hechos guardados no cambian. Pura; la línea llega ordenada.
 */
export function mergeGfStatusReasons<T extends Pick<TimelineEntry, "id" | "kind" | "courier" | "guideCode" | "occurredAt" | "note"> & { extraNote?: string | null }>(timeline: readonly T[]): T[] {
  const isGf = (t: T) => (t.courier ?? "").toLowerCase() === "gf_courier" && Boolean(t.guideCode);
  const statuses = timeline.filter((t) => t.kind === "courier_status" && isGf(t));
  if (!statuses.length) return [...timeline];
  const extra = new Map<string, string[]>();
  const merged = new Set<string>();
  for (const report of timeline) {
    if (report.kind !== "courier_report" || !isGf(report) || !report.note?.trim()) continue;
    const at = Date.parse(report.occurredAt);
    let best: T | null = null;
    let bestGap = Infinity;
    for (const status of statuses) {
      if (status.guideCode !== report.guideCode || extra.get(status.id)?.length) continue;
      const gap = Math.abs(Date.parse(status.occurredAt) - at);
      if (gap <= GF_REASON_WINDOW_SECONDS * 1000 && gap < bestGap) { best = status; bestGap = gap; }
    }
    if (!best) continue;
    extra.set(best.id, [report.note.trim()]);
    merged.add(report.id);
  }
  return timeline.filter((t) => !merged.has(t.id)).map((t) => (extra.has(t.id) ? { ...t, extraNote: extra.get(t.id)!.join(" ") } : t));
}
