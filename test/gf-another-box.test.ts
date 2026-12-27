// «Sacar con otra caja» (owner, 26-12-2026, #AUR903818: «esta vez lo quiero sacar con otro motorizado interno», «Alexis me
// lo va a retornar en unos días todavía»). La visita de GF falló, la caja sigue con el motorizado y el pedido sale ya con
// otra: Kapta comprueba la guía nueva, anula la anterior con la caja en la calle y crea la siguiente. MOM §29.17.
// Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./woocommerce-fake-db";

const h = vi.hoisted(() => ({
  db: null as unknown, visible: true, denied: new Set<string>(),
  gf: { validateOrder: vi.fn(), getOrder: vi.fn(), cancelOrder: vi.fn(), createOrder: vi.fn() },
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/gf-courier", async (orig) => ({ ...(await orig<typeof import("@/lib/gf-courier")>()), gfCourier: h.gf }));
vi.mock("@/lib/crypto", () => ({ decryptOrNull: (v: string | null) => (v ? "tok" : null) }));
vi.mock("@/lib/env", () => ({ env: { gfCourierWriteEnabled: () => true } }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: async () => undefined }));
vi.mock("@/lib/route-output-fill", () => ({
  writeCourierGuide: async (admin: FakeDb, _order: string, row: Record<string, unknown>) => { admin.rows("shipments").push({ id: `s${admin.rows("shipments").length + 1}`, ...row }); return { id: "nueva" }; },
}));
vi.mock("@/lib/permissions-access", () => ({ getMasterPermissions: async () => ({ can: (p: string) => !h.denied.has(p) }) }));
vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => h.db,
  createServerSupabase: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "asesora" } } }) },
    from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.visible ? { order_id: "o1", store_id: "t1" } : null }) }; return q; },
  }),
}));

import { sendGfCourierAnotherBox } from "@/app/dashboard/pedidos/gf-courier-actions";
import { OrderRouteDesk } from "@/components/order-route-desk";
import { gfAnotherBoxBlocked, gfAnotherBoxOffered, gfCancelBlockedByRider, gfCancelledBoxPending } from "@/lib/gf-courier-status";
import { buildOrderRoutePlan, type RouteDeskGate } from "@/lib/order-route-plan";
import { limaTodayKey } from "@/lib/shipments";

const T1 = "AURELA-AUR900001", T2 = "AURELA-AUR900001-S2";
const status = (code: string, sub: string | null = null, stage: unknown = null) => ({
  ok: true, data: { tracking_id: T1, status: { code, name: code, sub_status: sub, final: false }, stage, shipping_cost: 10 },
});
const fail = (message: string, code = "X") => ({ ok: false, status: 422, timedOut: false, error: { code, message } });

function seed(shipments: Record<string, unknown>[] = []) {
  const db = new FakeDb({
    order_master: [{ store_id: "t1", order_id: "o1", order_name: "#AUR900001", customer_name: "Clienta Ficticia", customer_phone: "999999999",
      district: "Pueblo Libre", address: "Av. Ficticia 123", order_total: 178, dispatch_scheduled_on: null }],
    stores: [{ id: "t1", gf_courier_enabled: true, gf_courier_api_token_enc: "enc", gf_courier_webhook_secret_enc: null }],
    orders: [{ id: "o1", name: "#AUR900001", raw: {}, financial_status: "pending", payment_gateway: "cod", total_refunded: 0,
      line_items: [{ sku: "AIR-3", title: "Producto FICTICIO", variant_title: null, quantity: 1, price: 178 }] }],
    shipments: [{ id: "s1", store_id: "t1", order_id: "o1", courier: "gf_courier", guide_code: T1, external_order_number: T1, delivery_status: "pendiente",
      reported_status: "INCIDENT:NO_ANSWER", custody_state: "courier", preparation_state: "listo_despacho", returned_at: null, closed_at: null }, ...shipments],
    order_events: [{ store_id: "t1", order_id: "o1", kind: "courier_status", courier: "gf_courier", guide_code: T1, occurred_at: "2026-12-24T23:00:00Z", new_operational: "intento_de_entrega" }],
  });
  h.db = db;
  return db;
}
const send = (over: Record<string, unknown> = {}) => sendGfCourierAnotherBox("o1", { reason: "Lo lleva Yhony", shipmentId: "s1", ...over });

beforeEach(() => {
  vi.resetAllMocks(); h.visible = true; h.denied.clear(); seed();
  h.gf.validateOrder.mockResolvedValue({ ok: true, data: { valid: true } });
  h.gf.getOrder.mockResolvedValueOnce(status("INCIDENT", "NO_ANSWER")).mockResolvedValue(status("CANCEL_REQUESTED"));
  h.gf.cancelOrder.mockResolvedValue({ ok: true, data: { tracking_id: T1, status: { code: "CANCEL_REQUESTED" }, cancel_cost: 0 } });
  h.gf.createOrder.mockImplementation(async (_o: unknown, input: any) => ({ ok: true,
    data: { tracking_id: T2, external_id: input.external_id, shipping_cost: 10, estimated_delivery_date: "2026-12-28", label_url: null } }));
});

describe("qué guía se puede sacar con otra caja", () => {
  const order = (code: string, sub: string | null = null, stage: string | null = null) =>
    ({ status: { code, name: "Etapa", sub_status: sub, final: false } as any, stage: stage ? { code: stage, rider_name: "Yhony" } : null });

  it("la visita falló y la caja sigue con el motorizado", () => {
    for (const sub of ["NO_ANSWER", "CUSTOMER_ABSENT", "WRONG_ADDRESS", "RESCHEDULE_OTHER_COURIER", null]) {
      expect(gfAnotherBoxBlocked(order("INCIDENT", sub))).toBeNull();
      expect(gfAnotherBoxOffered(sub ? `INCIDENT:${sub}` : "INCIDENT")).toBe(true);
    }
  });
  it("no con la visita en curso, rechazada, reprogramada con el mismo motorizado ni con la caja de vuelta en GF", () => {
    expect(gfAnotherBoxBlocked(order("OUT_FOR_DELIVERY"))).toContain("todavía tiene este pedido en reparto");
    expect(gfAnotherBoxBlocked(order("REFUSED"))).toContain("rechazó");
    expect(gfAnotherBoxBlocked(order("RETURNING"))).toContain("devolución");
    expect(gfAnotherBoxBlocked(order("INCIDENT", "RESCHEDULE_REQUESTED"))).toContain("mismo motorizado");
    expect(gfAnotherBoxBlocked(order("INCIDENT", "NO_ANSWER", "BACK_IN_WAREHOUSE"))).toContain("ya volvió al almacén de GF");
    expect(gfAnotherBoxBlocked(order("INCIDENT", "NO_ANSWER", "AWAITING_RIDER"))).toContain("asignada a Yhony");
    expect(gfAnotherBoxBlocked(order("CANCELLED"))).toContain("Recarga");
    for (const s of ["INCIDENT:RESCHEDULE_REQUESTED", "OUT_FOR_DELIVERY", "REFUSED", "CANCEL_REQUESTED", "READY_FOR_PICKUP:AWAITING_RIDER", "", null])
      expect(gfAnotherBoxOffered(s)).toBe(false);
  });
  it("«Anular guía» sigue sin anularla en la calle, y dice qué usar", () => {
    expect(gfCancelBlockedByRider(order("INCIDENT", "NO_ANSWER"))).toContain("usa «Sacar con otra caja»");
    expect(gfCancelBlockedByRider(order("INCIDENT", "RESCHEDULE_REQUESTED"))).not.toContain("otra caja");
    expect(gfCancelBlockedByRider(order("OUT_FOR_DELIVERY"))).not.toContain("otra caja");
  });
  it("la primera caja queda por volver hasta que GF la cierra", () => {
    const s = { deliveryStatus: "anulado", custodyState: "courier", reportedStatus: "CANCEL_REQUESTED" };
    expect(gfCancelledBoxPending(s)).toBe(true);
    expect(gfCancelledBoxPending({ ...s, reportedStatus: "CANCELLED" })).toBe(false);
    expect(gfCancelledBoxPending({ ...s, custodyState: "empresa" })).toBe(false);
  });
});

describe("«Sacar con otra caja»", () => {
  it("comprueba la nueva, anula la anterior y crea la -S2, en ese orden", async () => {
    const db = h.db as FakeDb;
    const r = await send();
    expect(r.error).toBeUndefined();
    expect(r.notice).toContain(`Guía nueva ${T2}`);
    expect(r.notice).toContain(`La guía ${T1} quedó anulada: avisa al motorizado que tiene esa caja que no la entregue`);
    const at = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;
    expect(at(h.gf.validateOrder)).toBeLessThan(at(h.gf.cancelOrder));
    expect(at(h.gf.cancelOrder)).toBeLessThan(at(h.gf.createOrder));
    expect(h.gf.validateOrder.mock.calls[0]![1].external_id).toBe("#AUR900001-S2");
    expect(h.gf.createOrder.mock.calls[0]![1].external_id).toBe("#AUR900001-S2");
    expect(h.gf.cancelOrder.mock.calls[0]!.slice(1, 3)).toEqual([T1, "MERCHANT_CANCELLED"]);
    // Las dos salidas quedan, cada una con lo suyo.
    expect(db.rows("shipments").map((s) => [s.guide_code, s.delivery_status, s.reported_status ?? null, s.custody_state ?? null])).toEqual([
      [T1, "anulado", "CANCEL_REQUESTED", "courier"], [T2, "pendiente", null, null]]);
    const note = db.rows("order_events").find((e) => e.payload?.box_to_return);
    expect(note).toMatchObject({ kind: "courier_status", guide_code: T1, actor: "asesora", reason: "Lo lleva Yhony" });
    expect(note!.note).toContain("debe devolverla a GF");
    expect(db.rows("order_events").find((e) => e.kind === "guide_registered")).toMatchObject({ guide_code: T2, reason: `Otra caja: reemplaza a ${T1}. Lo lleva Yhony` });
  });

  it("sin día va a «Por llamar»; con el día que acordó la clienta, confirmada", async () => {
    await send();
    expect(h.gf.createOrder.mock.calls[0]![1].confirmed).not.toBe(true);
    seed(); h.gf.createOrder.mockClear();
    h.gf.getOrder.mockReset().mockResolvedValueOnce(status("INCIDENT", "NO_ANSWER")).mockResolvedValue(status("CANCEL_REQUESTED"));
    await send({ day: limaTodayKey() });
    expect(h.gf.createOrder.mock.calls[0]![1].confirmed).toBe(true);
  });

  it("si GF no aceptaría la nueva, no anula nada", async () => {
    h.gf.validateOrder.mockResolvedValue(fail("El SKU AIR-3 está agotado.", "OUT_OF_STOCK"));
    const r = await send();
    expect(r.error).toBe("No se anuló nada. La guía nueva no se puede crear: El SKU AIR-3 está agotado.");
    expect(r.changed).toBeUndefined();
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
    expect((h.db as FakeDb).rows("shipments")[0]!.delivery_status).toBe("pendiente");
  });

  it("con otra salida activa u otra guía GF viva tampoco", async () => {
    seed([{ id: "a1", order_id: "o1", courier: "aliclik", guide_code: "ALI-FICTICIA", delivery_status: "pendiente" }]);
    expect((await send()).error).toContain("Aliclik ya tiene una salida activa");
    seed([{ id: "g2", order_id: "o1", courier: "gf_courier", guide_code: T2, delivery_status: "pendiente" }]);
    expect((await send()).error).toContain("ya tiene una guía de GF Courier viva");
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["la caja ya volvió", status("INCIDENT", "NO_ANSWER", { code: "BACK_IN_WAREHOUSE" }), "ya volvió al almacén de GF"],
    ["volvió a salir", status("OUT_FOR_DELIVERY"), "todavía tiene este pedido en reparto"],
    ["GF no responde", fail("GF no responde."), `No se pudo leer la guía ${T1} en GF Courier`],
  ])("decide GF, no lo guardado: %s", async (_name, now, text) => {
    h.gf.getOrder.mockReset().mockResolvedValue(now);
    const r = await send();
    expect(r.error).toContain(text);
    expect(r.error).toContain("No se creó la guía nueva.");
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
    expect(h.gf.createOrder).not.toHaveBeenCalled();
  });

  it("sin respuesta de GF no afirma lo que no sabe", async () => {
    const lost = { ok: false, status: null, timedOut: true, error: { code: "TIMEOUT", message: "El pedido pudo haberse creado." } };
    h.gf.validateOrder.mockResolvedValueOnce(lost);
    expect((await send()).error).toBe("No se anuló nada: GF Courier no respondió a tiempo. Inténtalo de nuevo.");
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
    h.gf.cancelOrder.mockResolvedValue(lost);
    expect((await send()).error).toBe(`GF no respondió al anular ${T1}: puede haber quedado anulada. Recarga el pedido en unos minutos. No se creó la guía nueva.`);
    expect(h.gf.createOrder).not.toHaveBeenCalled();
  });

  it("si la guía ya estaba anulada en GF, Kapta se pone al día", async () => {
    h.gf.getOrder.mockReset().mockResolvedValue(status("CANCEL_REQUESTED"));
    expect((await send()).error).toContain("Recarga el pedido");
    expect((h.db as FakeDb).rows("shipments")[0]).toMatchObject({ delivery_status: "anulado", reported_status: "CANCEL_REQUESTED" });
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
  });

  it("si GF no confirma la anulación, no crea la nueva", async () => {
    h.gf.getOrder.mockReset().mockResolvedValue(status("INCIDENT", "NO_ANSWER"));
    expect((await send()).error).toContain("todavía no confirma la anulación");
    expect(h.gf.createOrder).not.toHaveBeenCalled();
  });

  it("anulada y sin la nueva: lo dice y la ficha se relee", async () => {
    h.gf.createOrder.mockResolvedValue(fail("Dirección no válida."));
    const r = await send();
    expect(r).toMatchObject({ changed: true });
    expect(r.error).toBe(`La guía ${T1} quedó anulada, pero falta la nueva: Dirección no válida. Corrígelo y pulsa «Crear guía en GF Courier».`);
    h.gf.createOrder.mockResolvedValue({ ok: false, status: 0, timedOut: true, error: { code: "TIMEOUT", message: "GF no respondió a tiempo." } });
    seed(); h.gf.getOrder.mockReset().mockResolvedValueOnce(status("INCIDENT", "NO_ANSWER")).mockResolvedValue(status("CANCEL_REQUESTED"));
    expect(await send()).toMatchObject({ changed: true, pending: true });
  });

  it("pide los dos permisos, acceso al pedido, el motivo y una guía de ese pedido", async () => {
    for (const p of ["gf_courier.cancel_guide", "gf_courier.create_guide"]) {
      h.denied = new Set([p]);
      expect((await send()).error).toContain("Tu rol no permite");
    }
    h.denied.clear();
    expect((await send({ reason: " ya " })).error).toContain("Escribe por qué");
    expect((await send({ shipmentId: "ajena" })).error).toContain("ya no está viva");
    h.visible = false;
    expect((await send()).error).toBe("Sin acceso a este pedido.");
    expect(h.gf.validateOrder).not.toHaveBeenCalled();
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
  });
});

describe("la tarjeta GF Courier de la Mesa de ruta", () => {
  const render = (reportedStatus: string, over: { gate?: RouteDeskGate; anotherBox?: null } = {}) => renderToStaticMarkup(createElement(OrderRouteDesk, {
    plan: buildOrderRoutePlan({ operation: "lima", gfCourier: { enabled: true },
      outputs: [{ id: "s1", courier: "gf_courier", deliveryStatus: "pendiente", guideCode: T1, custodyState: "courier", reportedStatus }] }),
    gate: over.gate, actionEnabled: () => true, onSelect: () => {},
    gfCourier: { canCancel: true, pending: false, result: null, onCancel: async () => true,
      anotherBox: over.anotherBox === null ? null : { today: "2026-12-26", onSend: async () => true } },
  }));

  it("lo ofrece con la visita fallida, junto a «Anular guía»", () => {
    const html = render("INCIDENT:NO_ANSWER");
    expect(html).toContain("Sacar con otra caja");
    expect(html).toContain("Anular guía");
    expect(html).toContain("La visita de GF Courier falló");
  });
  it("no con otro estado, sin los dos permisos ni con el pedido cerrado", () => {
    for (const s of ["OUT_FOR_DELIVERY", "INCIDENT:RESCHEDULE_REQUESTED", "READY_FOR_PICKUP:AWAITING_ASSIGNMENT"]) expect(render(s)).not.toContain("Sacar con otra caja");
    expect(render("INCIDENT:NO_ANSWER", { anotherBox: null })).not.toContain("Sacar con otra caja");
    expect(render("INCIDENT:NO_ANSWER", { gate: { blockedActions: ["gf_courier"], blockers: [] } })).not.toContain("Sacar con otra caja");
  });
  it("la ficha la conecta y dice que la primera caja falta", () => {
    const drawer = readFileSync("components/order-drawer.tsx", "utf8");
    expect(drawer).toContain("anotherBox: canCancelGfGuide && canCreateGfGuide");
    expect(drawer).toContain("Esta caja ya no se entrega: el motorizado la devuelve y GF la cierra.");
    expect(drawer).toContain("if (!result.error || result.changed) {");
  });
  it("la regla está en el MOM", () => {
    const mom = readFileSync("docs/mom/master-pedidos-v1.md", "utf8").replace(/\s+/g, " ");
    expect(mom).toContain("«Sacar con otra caja»: la visita falló y la caja sigue con el motorizado (owner, 26-12-2026, #AUR903818");
    expect(mom).toContain("con GF Courier por API, «Sacar con otra caja» en la Mesa de ruta (§29.17, 26-12-2026)");
  });
});
