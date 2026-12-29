// ¿Hay que volver a llamar a la clienta antes de que salga la guía GF nueva? (owner, 22-12-2026; MOM §29.17,
// «Confirmado» en GF).
//
// QUÉ PASABA. La guía GF que Kapta crea después de una visita fallida nacía «Confirmada» si la creó una persona o si la
// venta se cerró en Leads: salía otra vez sin llamar. En 14 días fueron 55 reintentos de AUTOECOM y 9 guías a mano. De 53
// reintentos que ya habían salido, se entregó 1.
//
// LA REGLA. Tras una visita fallida, la persona que crea la guía y la venta de Leads ya no confirman: son anteriores a
// la visita, o no dicen que la clienta contestó. Solo confirma una fecha acordada con ella DESPUÉS del fallo.
//   · Falló: el courier reportó que no la entregó y la caja había salido (`courierReportoNoEntrega`); la parada de Grupo
//     GF quedó «No entregado»; GF reportó novedad o rechazo; o GF llamó antes de salir y no contestó.
//   · No es una visita fallida: la guía que nunca salió, la que la clienta pidió para otra fecha (reprogramada) ni la
//     caja que llegó a la oficina sin reporte (nadie fue a la puerta).
// Desde el 28-12-2026, por ahora, tampoco confirman sin fallo previo (`GF_CONFIRMS_WITHOUT_DATE`, lib/gf-courier-order.ts).
// Pura: la alimenta `lib/gf-failed-visit-server.ts`.
import { ARRIVED_WITHOUT_REPORT_CHAIN_REASON, CHAIN_EVENT_KINDS, stopChainReason } from "@/lib/lima-retry-chain";
import { courierReportoNoEntrega, type SalidaExistente } from "@/lib/shipment-output";

export interface GfFailedVisitFacts {
  outputs: (Omit<SalidaExistente, "courier"> & { courier: string | null; created_at?: string | null })[];
  /** Paradas de los motorizados de Grupo GF. */
  stops: { status: string; outcome_reason?: string | null; note?: string | null; reported_at?: string | null; created_at?: string | null }[];
  events: { kind: string; occurred_at: string; new_operational?: string | null; note?: string | null; payload?: Record<string, unknown> | null }[];
}

export const GF_AGREED_EVENT = "lima_repro_agreed";

const at = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};
const latest = (times: (number | null)[]): number | null => times.reduce<number | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null);

/** GF llamó antes de salir y no contestó. La visita también deja su línea, con `gf_visit`: esa ya la dice su estado. */
const unansweredCall = (e: GfFailedVisitFacts["events"][number]): boolean =>
  e.kind === "courier_report" && !e.payload?.gf_visit && /^GF Courier: No (contest|respond)/i.test(e.note ?? "");

/** El instante del último intento fallido del pedido, o null si no hubo ninguno. */
export function lastFailedVisitAt(facts: GfFailedVisitFacts): number | null {
  const outputs = facts.outputs.map((o) => {
    const left = o.dispatched_at ?? o.out_for_delivery_at ?? o.custody_transferred_at ?? null;
    if (!left && !o.returned_at) return null;
    return courierReportoNoEntrega({ ...o, courier: o.courier ?? "" }) ? at(left ?? o.created_at) : null;
  });
  const stops = facts.stops.map((s) => {
    if (s.status !== "no_entregado") return null;
    const reason = stopChainReason(s.outcome_reason, s.note);
    return reason === "reprogramado" || reason === ARRIVED_WITHOUT_REPORT_CHAIN_REASON ? null : at(s.reported_at ?? s.created_at);
  });
  const events = facts.events.map((e) =>
    (e.kind === "courier_status" && e.new_operational === "intento_de_entrega") || unansweredCall(e) || e.kind === CHAIN_EVENT_KINDS.approved
      ? at(e.occurred_at) : null);
  return latest([...outputs, ...stops, ...events]);
}

/** ¿El hecho es un acuerdo de Repro Lima (con cualquier courier) cuyo día no pasó? */
const agreedAndCurrent = (e: GfFailedVisitFacts["events"][number], today: string): boolean =>
  e.kind === GF_AGREED_EVENT && String(e.payload?.agreed_on ?? "").slice(0, 10) >= today;

/**
 * ¿La clienta acordó una fecha que sigue vigente, después del último fallo si lo hubo? Es un día acordado aunque sea con
 * otro courier: la guía GF hecha con él sigue naciendo confirmada (owner, 22 y 28-12-2026).
 */
export function gfAgreedDate(facts: GfFailedVisitFacts, today: string, failedAt?: string | null): boolean {
  const failed = latest([lastFailedVisitAt(facts), at(failedAt)]);
  return facts.events.some((e) => agreedAndCurrent(e, today) && (failed === null || (at(e.occurred_at) ?? 0) > failed));
}

/**
 * ¿La guía GF nueva va a «Por llamar»? Sí si hubo un intento fallido y, después, la clienta no acordó una fecha que siga
 * vigente (Repro Lima, con cualquier courier) ni pidió otra fecha en la visita. `failedAt`: el fallo que ya conoce quien
 * crea la guía (el reintento de Lima).
 */
export function gfMustCallAgain(facts: GfFailedVisitFacts, today: string, failedAt?: string | null): boolean {
  const failed = latest([lastFailedVisitAt(facts), at(failedAt)]);
  if (failed === null) return Boolean(failedAt);
  return !facts.events.some((e) => {
    const when = at(e.occurred_at);
    if (when === null || when <= failed) return false;
    if (e.kind === GF_AGREED_EVENT) return agreedAndCurrent(e, today);
    return e.kind === "courier_status" && e.new_operational === "reprogramado";
  });
}
