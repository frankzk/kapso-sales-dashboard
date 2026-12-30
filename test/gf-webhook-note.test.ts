import { describe, expect, it } from "vitest";
import { GF_NOTE_EVENT_KIND, gfOfficeNote, gfVisitKey, gfWebhookNote, gfWebhookVisit } from "@/lib/gf-webhook-note";
import { mergeGfStatusReasons, timelineFact } from "@/lib/order-timeline-fact";

describe("gfWebhookNote", () => {
  it("«No responde antes de salir» deja la línea con el intento y la nueva fecha", () => {
    expect(gfWebhookNote({ type: "order.delivery_date_changed", data: { reason: "No respondió antes de salir (1 de 2)", new_date: "2026-11-17", no_answer: { attempt: 1, limit: 2 } } }))
      .toBe("GF Courier: No respondió antes de salir (1 de 2). Vuelve a salir el 17/11, con la misma guía.");
  });
  it("la anulación dice su motivo", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { status: { code: "CANCELLED" }, reason: "No respondió 3 veces antes de salir: guía anulada" } }))
      .toBe("GF Courier: No respondió 3 veces antes de salir: guía anulada.");
  });
  it("sin motivo no hay línea (el cambio de estado ya deja la suya)", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { reason: null } })).toBeNull();
    expect(gfWebhookNote({ type: "order.delivery_date_changed", data: { new_date: "2026-11-17" } })).toBeNull();
    expect(gfWebhookNote({ type: "order.delivered", data: { reason: "x" } })).toBeNull();
  });
});

describe("GF: etapa y cambio de fecha (17-11-2026)", () => {
  it("al asignarse a un motorizado deja «asignado a Alexis para la ruta del 18/11»", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { stage: { code: "AWAITING_OFFICE_CHECK", name: "x", rider_name: "Alexis", route_date: "2026-11-18" } } }))
      .toBe("GF Courier: asignado a Alexis para la ruta del 18/11.");
  });
  it("un cambio de fecha pedido por la tienda u oficina dice el día y el motivo, con la misma guía", () => {
    expect(gfWebhookNote({ type: "order.delivery_date_changed", data: { new_date: "2026-11-19", reason: "La clienta lo quiere el jueves", changed_by: "GF" } }))
      .toBe("GF Courier: fecha de entrega cambiada al 19/11 (La clienta lo quiere el jueves), con la misma guía.");
  });
  it("las otras etapas no dejan línea propia", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { stage: { code: "AWAITING_ASSIGNMENT", name: "Por asignar" } } })).toBeNull();
  });
});

describe("quién lo hizo en GF (056, solo Kapta)", () => {
  it("añade «— por …» a la línea con motivo o etapa", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { stage: { code: "AWAITING_OFFICE_CHECK", rider_name: "Alexis", route_date: "2026-11-18" }, performed_by: { name: "Daysi", role: "GF" } } }))
      .toBe("GF Courier: asignado a Alexis para la ruta del 18/11 — por Daysi (GF).");
  });
  it("sin motivo, el cambio de etapa o estado deja su línea con quién lo hizo", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { status: { code: "READY_FOR_PICKUP" }, stage: { code: "AWAITING_ASSIGNMENT", name: "Por asignar" }, performed_by: { name: "Diana", role: "GF" } } }))
      .toBe("GF Courier: Por asignar — por Diana (GF).");
    expect(gfWebhookNote({ type: "order.status_changed", data: { status: { code: "OUT_FOR_DELIVERY" }, stage: null, performed_by: { name: "Alexis", role: "RIDER" } } }))
      .toBe("GF Courier: en reparto — por Alexis (motorizado).");
    expect(gfWebhookNote({ type: "order.delivered", data: { performed_by: { name: "GF (automático)", role: "SYSTEM" } } }))
      .toBe("GF Courier: entregada — por GF (automático).");
  });
});


describe("la observación de la visita (owner, 09-12-2026)", () => {
  const ev = (visit: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: "order.status_changed", data: {
    status: { code: "INCIDENT" }, stage: null, occurred_at: "2026-12-07T19:26:00-05:00", performed_by: { name: "Alexis", role: "RIDER" },
    visit: { attempt: 2, outcome: "REPROGRAM_REQUESTED", occurred_at: "2026-12-07T19:25:30-05:00", customer_requested_date: "2026-12-12", photos: [], ...visit }, ...extra } });

  it("deja el texto de la Observación con la visita y la fecha pedida", () => {
    const e = ev({ reason: "El cliente pidió otra fecha: Caja en poder desde 04/12. Tienda 21:45: 'PARA EL SÁBADO 12/12 A PARTIR DE LAS 5'" });
    expect(gfWebhookNote(e, { visitIsNew: true }))
      .toBe("GF Courier: El cliente pidió otra fecha: Caja en poder desde 04/12. Tienda 21:45: 'PARA EL SÁBADO 12/12 A PARTIR DE LAS 5' (visita 2 · fecha pedida 12/12) — por Alexis (motorizado).");
  });
  it("si la visita no es nueva, queda la línea de siempre", () => {
    expect(gfWebhookNote(ev({ reason: "No contesta" }))).toBe("GF Courier: novedad en la visita — por Alexis (motorizado).");
    expect(gfWebhookNote(ev({ reason: "No contesta" }), { visitIsNew: false })).toBe("GF Courier: novedad en la visita — por Alexis (motorizado).");
  });
  it("la visita que GF repite en un aviso de etapa: si ya se escribió, queda la línea de la etapa", () => {
    const stage = { stage: { code: "AWAITING_OFFICE_CHECK", rider_name: "Alexis", route_date: "2026-12-09" }, occurred_at: "2026-12-08T11:40:00-05:00",
      performed_by: { name: "Daysi", role: "GF" } };
    const old = ev({ reason: "No contesta" }, stage);
    expect(gfWebhookVisit(old)?.late).toBe(true);
    expect(gfWebhookNote(old, { visitIsNew: false })).toBe("GF Courier: asignado a Alexis para la ruta del 09/12 — por Daysi (GF).");
  });
  it("la visita que la oficina pasa después (hora de la visita, no del aviso) es nueva y dice su día", () => {
    const office = ev({ reason: "Rechazó el pedido en la puerta: No recibe", outcome: "REFUSED", occurred_at: "2026-12-03T18:00:00-05:00", customer_requested_date: null },
      { status: { code: "REFUSED" }, occurred_at: "2026-12-04T08:33:49-05:00", performed_by: { name: "Ericka Marin", role: "GF" } });
    expect(gfWebhookNote(office, { visitIsNew: true }))
      .toBe("GF Courier: Rechazó el pedido en la puerta: No recibe (visita 2 del 03/12) — por Ericka Marin (GF).");
    expect(gfWebhookNote(ev({ reason: "No contesta", attempt: null, occurred_at: "2026-12-03T18:00:00-05:00" }), { visitIsNew: true }))
      .toBe("GF Courier: No contesta (visita del 03/12 · fecha pedida 12/12) — por Alexis (motorizado).");
  });
  it("una corrección de GF dice «resultado corregido»", () => {
    const fixed = ev({ reason: "Pedido caído / no lo pidió", outcome: "INCIDENT", customer_requested_date: null },
      { occurred_at: "2026-12-07T19:40:00-05:00", correction: { reason: "La clienta sí contestó", previous_outcome: "NO_ANSWER", corrected_by: "GF" }, performed_by: { name: "Daysi", role: "GF" } });
    expect(gfWebhookNote(fixed, { visitIsNew: true })).toBe("GF Courier: resultado corregido · Pedido caído / no lo pidió (visita 2) — por Daysi (GF).");
  });
  it("entregada con motivo, sin quién y sin motivo", () => {
    expect(gfWebhookNote({ type: "order.status_changed", data: { status: { code: "DELIVERED" }, occurred_at: "2026-12-08T21:09:09-05:00",
      visit: { attempt: 1, outcome: "DELIVERED", reason: "Recibió el portero.", occurred_at: "2026-12-08T21:09:08-05:00" } } }, { visitIsNew: true }))
      .toBe("GF Courier: entregada · Recibió el portero (visita 1).");
    expect(gfWebhookVisit(ev({ reason: null }))).toBeNull();
    expect(gfWebhookVisit(ev({ reason: "   " }))).toBeNull();
    expect(gfWebhookVisit({ type: "order.returned_to_warehouse", data: ev({ reason: "x" }).data })).toBeNull();
  });
  it("la llave cambia si cambia el texto y se mantiene si es el mismo", () => {
    const a = gfWebhookVisit(ev({ reason: "No contesta" }))!, b = gfWebhookVisit(ev({ reason: "No contesta · Fuera de lima" }))!;
    expect(gfVisitKey(a)).toBe(gfVisitKey(gfWebhookVisit(ev({ reason: "No contesta" }))!));
    expect(gfVisitKey(a)).not.toBe(gfVisitKey(b));
    expect(gfVisitKey(a)).toMatch(/^2\|2026-12-07T19:25:30-05:00\|REPROGRAM_REQUESTED\|[0-9a-f]{8}$/);
  });
  it("un texto muy largo se corta", () => {
    const line = gfWebhookNote(ev({ reason: "x".repeat(900) }), { visitIsNew: true })!;
    expect(line.length).toBeLessThan(600);
    expect(line).toContain("…");
  });
});

describe("la nota de la oficina de GF (owner, 30-12-2026)", () => {
  const ev = (data: Record<string, unknown>) => ({ type: "order.note_changed", data: { tracking_id: "GF0123456789ABCDEF",
    occurred_at: "2026-12-30T10:15:00-05:00", performed_by: { name: "Persona FICTICIA", role: "GF" }, ...data } });

  it("dice la nota, quién la escribió y la hora de GF", () => {
    expect(gfOfficeNote(ev({ note: "Tocar el timbre 2,  después de las 5 pm", previous_note: null })))
      .toEqual({ text: "«Tocar el timbre 2, después de las 5 pm» — por Persona FICTICIA (GF).", occurredAt: "2026-12-30T15:15:00.000Z" });
  });
  it("al cambiarla dice la de antes, y al borrarla cuál era", () => {
    expect(gfOfficeNote(ev({ note: "Llamar al llegar", previous_note: "Timbre 2" }))?.text).toBe("«Llamar al llegar» (antes: «Timbre 2») — por Persona FICTICIA (GF).");
    expect(gfOfficeNote(ev({ note: null, previous_note: "Timbre 2" }))?.text).toBe("Borró la nota: «Timbre 2» — por Persona FICTICIA (GF).");
  });
  it("sin cambio no hay línea; sin hora válida, la del aviso; los demás avisos no son notas", () => {
    expect(gfOfficeNote(ev({ note: null, previous_note: null }))).toBeNull();
    expect(gfOfficeNote(ev({ note: "x", previous_note: null, occurred_at: "ayer", performed_by: null }))).toEqual({ text: "«x».", occurredAt: null });
    expect(gfOfficeNote({ type: "order.status_changed", data: { note: "x" } })).toBeNull();
    expect(gfWebhookNote(ev({ note: "x", previous_note: null }))).toBeNull();
  });
  it("queda en su fila, con icono de nota: no se une al cambio de estado de al lado", () => {
    const row = (id: string, kind: string, note: string) => ({ id, kind, courier: "gf_courier", guideCode: "GF1", occurredAt: "2026-12-30T15:15:00.000Z", note });
    const rows = [row("a", "courier_status", "GF Courier: por preparar."), row("b", GF_NOTE_EVENT_KIND, "«No contestó la primera vez»")];
    expect(mergeGfStatusReasons(rows)).toEqual(rows);
    expect(timelineFact({ kind: GF_NOTE_EVENT_KIND, newStatus: null, origin: "master" })).toEqual({ icon: "nota", stage: null });
  });
});
