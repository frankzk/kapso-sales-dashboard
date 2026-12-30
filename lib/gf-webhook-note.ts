// La línea del historial del pedido que deja un aviso de GF Courier con motivo (owner, 15-11-2026: «la tienda recibe
// todas las actualizaciones de sus guías»). Puro: la ruta del webhook la escribe como `courier_report`, igual que el
// resultado de Swayp, para que se lea «Resultado informado por el courier» sin mover el estado del pedido.
//   - order.delivery_date_changed con motivo: «No respondió antes de salir (1 de 2)» → nueva fecha de salida.
//   - order.status_changed con motivo: el de la anulación («No respondió 3 veces antes de salir: guía anulada»).
//   - order.status_changed con una visita nueva: la observación del motorizado u oficina (gfWebhookVisit, 09-12-2026).
//   - order.note_changed: la nota de la oficina de GF, con su propio tipo `courier_note` (gfOfficeNote, 30-12-2026).
// Sin motivo no hay línea: el cambio de estado ya deja la suya (`courier_status`).

export interface GfWebhookLike {
  type: string;
  data?: Record<string, unknown> | null;
}

const ddmm = (iso: unknown): string | null =>
  typeof iso === "string" && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : null;

// Quién lo hizo en GF (056, owner 17-11-2026): GF lo manda solo a Kapta. «— por Daysi (GF)», «— por Alexis (motorizado)».
const ROLE: Record<string, string> = { GF: "GF", RIDER: "motorizado", STORE: "tienda" };
const GF_STATUS: Record<string, string> = { CREATED: "generada", READY_FOR_PICKUP: "lista para recojo", OUT_FOR_DELIVERY: "en reparto",
  INCIDENT: "novedad en la visita", DELIVERED: "entregada", REFUSED: "rechazada en puerta", RETURNING: "en devolución", RETURNED: "devuelta",
  CANCEL_REQUESTED: "anulada (GF desarma la caja)", CANCELLED: "anulada" };

export function gfPerformedBy(data: Record<string, unknown>): string | null {
  const who = data.performed_by && typeof data.performed_by === "object" ? data.performed_by as Record<string, unknown> : null;
  const name = typeof who?.name === "string" ? who.name.trim() : "";
  if (!name) return null;
  const role = typeof who?.role === "string" ? ROLE[who.role] : undefined;
  return role ? `${name} (${role})` : name;
}

// LA OBSERVACIÓN DE LA VISITA (owner, 09-12-2026: «estas observaciones se las pasas a Kapta para ponerlas en la
// actividad del pedido»). GF manda en order.status_changed la última visita con su motivo tal como lo escribió el
// motorizado o la oficina («No contestó: Alexis 20:08 reenvía ficha…», el mismo texto de la Observación de la hoja de
// ruta). GF repite esa misma visita en los avisos de etapa (asignado, cotejado) horas después: la ruta del webhook
// guarda la llave de cada visita escrita en el payload y no la escribe dos veces. La llave es lo único que decide
// (09-12-2026): la oficina pasa en el Cierre del motorizado visitas con la hora de la visita (18:00), horas antes del
// aviso, y también son nuevas. Una visita de antes del aviso (más de VISIT_LATE_MINUTES) dice su día: «visita 1 del 03/12».
export interface GfVisit {
  attempt: number | null;
  outcome: string | null;
  reason: string;
  occurredAt: string | null;
  requestedDate: string | null;
  /** La visita es de antes del aviso (la pasó la oficina después, o GF la repite): la línea dice su día. */
  late: boolean;
}

const VISIT_LATE_MINUTES = 15;
const REASON_MAX = 500;

export function gfWebhookVisit(envelope: GfWebhookLike): GfVisit | null {
  if (envelope.type !== "order.status_changed") return null;
  const data = envelope.data ?? {};
  const visit = data.visit && typeof data.visit === "object" ? data.visit as Record<string, unknown> : null;
  const reason = typeof visit?.reason === "string" ? visit.reason.replace(/\s+/g, " ").trim() : "";
  if (!visit || !reason) return null;
  const occurredAt = typeof visit.occurred_at === "string" ? visit.occurred_at : null;
  const visitAt = occurredAt ? Date.parse(occurredAt) : NaN;
  const eventAt = typeof data.occurred_at === "string" ? Date.parse(data.occurred_at) : NaN;
  const late = Number.isFinite(visitAt) && Number.isFinite(eventAt) && eventAt - visitAt > VISIT_LATE_MINUTES * 60_000;
  return {
    attempt: typeof visit.attempt === "number" ? visit.attempt : null,
    outcome: typeof visit.outcome === "string" ? visit.outcome : null,
    reason,
    occurredAt,
    requestedDate: typeof visit.customer_requested_date === "string" ? visit.customer_requested_date : null,
    late,
  };
}

/** Llave de la visita en `order_events.payload.gf_visit`: un texto corregido es otra línea; el mismo, no. El texto va
 *  resumido (FNV-1a) para que la llave sea corta y viaje sin problemas en el filtro de la consulta. */
export function gfVisitKey(visit: GfVisit): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < visit.reason.length; i++) { h ^= visit.reason.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return [visit.attempt ?? "", visit.occurredAt ?? "", visit.outcome ?? "", h.toString(16).padStart(8, "0")].join("|");
}

function gfVisitLine(envelope: GfWebhookLike, visit: GfVisit): string {
  const data = envelope.data ?? {};
  const status = data.status && typeof data.status === "object" ? String((data.status as Record<string, unknown>).code ?? "") : "";
  let reason = visit.reason.replace(/[.\s]+$/, "");
  if (reason.length > REASON_MAX) reason = `${reason.slice(0, REASON_MAX - 1).trimEnd()}…`;
  const day = visit.late ? ddmm(visit.occurredAt) : null;
  const which = visit.attempt ? `visita ${visit.attempt}${day ? ` del ${day}` : ""}` : day ? `visita del ${day}` : null;
  const extras = [which, ddmm(visit.requestedDate) ? `fecha pedida ${ddmm(visit.requestedDate)}` : null]
    .filter(Boolean).join(" · ");
  const prefix = data.correction ? "resultado corregido · " : status === "DELIVERED" ? "entregada · " : "";
  const text = `GF Courier: ${prefix}${reason}${extras ? ` (${extras})` : ""}`;
  return /[?!…]$/.test(text) ? text : `${text}.`;
}

// LA NOTA DE LA OFICINA DE GF (owner, 30-12-2026: «que se refleje la nota en el historial del pedido en Kapta»). La
// oficina de GF anota lo que indicó la clienta al llamarla; sale en la guía, en la app del motorizado y en el punto, y GF
// avisa cada cambio con `order.note_changed`. No es la nota de la tienda (`observations`): esa la escribe Kapta y no deja
// línea (MOM, «La nota del pedido en el rótulo de GF»). Va con su propio tipo, `courier_note`: no es un resultado de visita
// ni el motivo de un estado, así que ni se une a otra línea ni cuenta como «No contestó» aunque la nota lo diga.
export const GF_NOTE_EVENT_KIND = "courier_note";

export function gfOfficeNote(envelope: GfWebhookLike): { text: string; occurredAt: string | null } | null {
  if (envelope.type !== "order.note_changed") return null;
  const data = envelope.data ?? {};
  const clean = (value: unknown) => {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX - 1).trimEnd()}…` : text;
  };
  const note = clean(data.note), previous = clean(data.previous_note), who = gfPerformedBy(data);
  if (note === previous) return null;
  const said = !note ? `Borró la nota: «${previous}»` : previous ? `«${note}» (antes: «${previous}»)` : `«${note}»`;
  const at = typeof data.occurred_at === "string" ? Date.parse(data.occurred_at) : NaN;
  return { text: `${said}${who ? ` — por ${who}` : ""}.`, occurredAt: Number.isFinite(at) ? new Date(at).toISOString() : null };
}

export function gfWebhookNote(envelope: GfWebhookLike, opts: { visitIsNew?: boolean } = {}): string | null {
  const data = envelope.data ?? {};
  const visit = opts.visitIsNew ? gfWebhookVisit(envelope) : null;
  const note = visit ? gfVisitLine(envelope, visit) : gfWebhookReason(envelope), who = gfPerformedBy(data);
  if (!who) return note;
  let line = note;
  if (!line) {
    const stage = data.stage && typeof data.stage === "object" ? data.stage as Record<string, unknown> : null;
    const status = data.status && typeof data.status === "object" ? data.status as Record<string, unknown> : null;
    if (envelope.type === "order.status_changed") {
      const what = typeof stage?.name === "string" ? stage.name : GF_STATUS[String(status?.code ?? "")] ?? String(status?.code ?? "");
      line = what ? `GF Courier: ${what}.` : null;
    } else if (envelope.type === "order.delivered") line = "GF Courier: entregada.";
    else if (envelope.type === "order.delivery_date_changed") { const d = ddmm(data.new_date); line = `GF Courier: fecha de entrega cambiada${d ? ` al ${d}` : ""}.`; }
  }
  return line ? `${line.replace(/\.$/, "")} — por ${who}.` : null;
}

function gfWebhookReason(envelope: GfWebhookLike): string | null {
  const data = envelope.data ?? {};
  // Etapa en GF (owner, 17-11-2026): al asignarse a un motorizado queda la línea «asignado a Alexis».
  const stage = data.stage && typeof data.stage === "object" ? data.stage as Record<string, unknown> : null;
  if (envelope.type === "order.status_changed" && stage?.code === "AWAITING_OFFICE_CHECK" && typeof stage.rider_name === "string") {
    const day = ddmm(stage.route_date);
    return `GF Courier: asignado a ${stage.rider_name}${day ? ` para la ruta del ${day}` : ""}.`;
  }
  const reason = typeof data.reason === "string" ? data.reason.trim() : "";
  if (!reason) return null;
  if (envelope.type === "order.delivery_date_changed") {
    const date = ddmm(data.new_date);
    if (data.changed_by) return `GF Courier: fecha de entrega cambiada${date ? ` al ${date}` : ""} (${reason}), con la misma guía.`;
    return `GF Courier: ${reason}.${date ? ` Vuelve a salir el ${date}, con la misma guía.` : ""}`;
  }
  if (envelope.type === "order.status_changed") return `GF Courier: ${reason}.`;
  return null;
}
