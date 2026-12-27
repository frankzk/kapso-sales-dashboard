// La caja que GF Courier ya cerró no espera una devolución (owner, 26-12-2026,
// MOM §29.17). Al anular la guía GF de un pedido que ya entregó otro courier,
// el pedido se quedaba en «Por cerrar · Devolución física pendiente» aunque GF
// hubiera confirmado (`CANCELLED`) que la caja estaba en su almacén: Kapta
// esperaba a que alguien registrara la recepción. Eran 285 pedidos.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OrderClosureDesk } from "@/components/order-closure-desk";
import { gfBoxClosed } from "@/lib/gf-courier-status";
import {
  resolveMacroStage,
  type MacroEventSnapshot,
  type MacroGuideSnapshot,
  type MacroSubstage,
  type ResolveMacroStageInput,
} from "@/lib/order-macro-stage";
import type { ShipmentRow } from "@/lib/types";

vi.mock("server-only", () => ({}));

const NOW = "2026-12-26T18:00:00.000Z";
const guide = (over: Partial<MacroGuideSnapshot> = {}): MacroGuideSnapshot => ({
  id: "gf-1",
  courier: "gf_courier",
  delivery_status: "anulado",
  attempts: 1,
  assigned_at: "2026-12-10T10:00:00.000Z",
  dispatched_at: "2026-12-11T15:00:00.000Z",
  out_for_delivery_at: null,
  rescheduled_at: null,
  returned_at: null,
  pickup_state: null,
  preparation_state: "listo_despacho",
  custody_state: "courier",
  reported_status: "CANCELLED",
  closed_at: "2026-12-20T18:41:00.000Z",
  created_at: "2026-12-10T10:00:00.000Z",
  ...over,
});
const entregadaAliclik = guide({
  id: "ali-1", courier: "aliclik", delivery_status: "entregado", reported_status: "DELIVERED · DELIVERED",
  dispatched_at: "2026-12-12T15:00:00.000Z", closed_at: "2026-12-14T15:00:00.000Z",
});
const event = (kind: string, over: Partial<MacroEventSnapshot> = {}): MacroEventSnapshot =>
  ({ kind, occurred_at: "2026-12-21T10:00:00.000Z", shipment_id: null, ...over }) as MacroEventSnapshot;

function resolve(general: string, guides: MacroGuideSnapshot[], over: Partial<ResolveMacroStageInput> = {}) {
  return resolveMacroStage({
    order: {
      created_at: "2026-12-09T10:00:00.000Z", cancelled_at: null, financial_status: "pending", shipping_mode: "cod",
      region: "Lima", province: "Lima", district: "Comas",
    },
    guides,
    events: [],
    legacy: { general, operational: general, since: "2026-12-20T18:41:00.000Z" },
    paymentState: null,
    now: NOW,
    ...over,
  } as ResolveMacroStageInput);
}

describe("gfBoxClosed: solo lo que GF confirmó", () => {
  const box = (over: Partial<Parameters<typeof gfBoxClosed>[0]> = {}) =>
    gfBoxClosed({ courier: "gf_courier", deliveryStatus: "anulado", reportedStatus: "CANCELLED", ...over });
  it("CANCELLED con la guía anulada", () => {
    expect(box()).toBe(true);
    expect(box({ courier: "GF Courier" })).toBe(true);
  });
  it("no con la anulación pedida, ni con lo que Kapta anuló sin que GF lo diga, ni de otro courier", () => {
    expect(box({ reportedStatus: "CANCEL_REQUESTED" })).toBe(false);
    expect(box({ reportedStatus: "INCIDENT:NO_ANSWER" })).toBe(false);
    expect(box({ reportedStatus: "DELIVERED" })).toBe(false);
    expect(box({ reportedStatus: null })).toBe(false);
    expect(box({ deliveryStatus: "en_ruta" })).toBe(false);
    expect(box({ courier: "aliclik" })).toBe(false);
    expect(box({ courier: "propio" })).toBe(false);
  });
});

describe("pedido entregado por otro courier con la guía GF cerrada", () => {
  it("pasa a «Pendiente de liquidación»: la caja de GF ya volvió", () => {
    const state = resolve("entregado", [guide(), entregadaAliclik]);
    expect(state).toMatchObject({ stage: "por_cerrar", substage: "pendiente_liquidacion", reasons: ["pendiente_liquidacion"] });
  });
  it("con la liquidación conciliada queda finalizado", () => {
    const state = resolve("entregado", [guide(), entregadaAliclik], { events: [event("liquidation_closed")] });
    expect(state).toMatchObject({ stage: "finalizado", substage: "entregado_cerrado" });
  });
  it("con la anulación solo pedida (la caja sigue con el motorizado) sigue esperando la devolución", () => {
    const state = resolve("entregado", [guide({ reported_status: "CANCEL_REQUESTED" }), entregadaAliclik]);
    expect(state.substage).toBe("devolucion_fisica_pendiente");
  });
  it("anulada en Kapta sin que GF lo confirme, también espera", () => {
    const state = resolve("entregado", [guide({ reported_status: "INCIDENT:NO_ANSWER" }), entregadaAliclik]);
    expect(state.substage).toBe("devolucion_fisica_pendiente");
  });
  it("si otra caja sigue afuera, manda esa", () => {
    const enRetorno = guide({ id: "ali-0", courier: "fenix", custody_state: "retorno", reported_status: null });
    expect(resolve("entregado", [guide(), enRetorno, entregadaAliclik]).substage).toBe("devolucion_fisica_pendiente");
    const otraGf = guide({ id: "gf-2", reported_status: "CANCEL_REQUESTED" });
    expect(resolve("entregado", [guide(), otraGf, entregadaAliclik]).substage).toBe("devolucion_fisica_pendiente");
  });
  it("un retorno que alguien solicitó en Kapta se cierra con su recepción, no solo", () => {
    const state = resolve("entregado", [guide(), entregadaAliclik], {
      events: [event("return_requested", { shipment_id: "gf-1" })],
    });
    expect(state.reasons).toContain("devolucion_fisica_pendiente");
  });
});

describe("pedido anulado con la guía GF cerrada: falta el inventario, no la caja", () => {
  it("pasa a «Devolución pendiente de inventario»", () => {
    const state = resolve("anulado", [guide()]);
    expect(state).toMatchObject({ stage: "por_cerrar", substage: "devolucion_pendiente_inventario" });
    expect(state.reasons).not.toContain("devolucion_fisica_pendiente");
  });
  it("venta terminada de WooCommerce: conserva la liquidación y el stock pendientes", () => {
    const state = resolve("anulado", [guide()], { events: [event("woo_sale_ended_pending_return")] });
    expect(state.substage).toBe("devolucion_pendiente_inventario");
    expect(state.reasons).toContain("stock_woo_pendiente");
    expect(state.reasons).not.toContain("devolucion_fisica_pendiente");
  });
  it("CANCELLED no cierra nada solo: recibida la caja y repuesto el stock, finaliza", () => {
    const received = guide({ custody_state: "devuelto", returned_at: "2026-12-22T10:00:00.000Z" });
    const cancelled = { created_at: "2026-12-09T10:00:00.000Z", cancelled_at: "2026-12-20T10:00:00.000Z", financial_status: "pending",
      shipping_mode: "cod", region: "Lima", province: "Lima", district: "Comas" } as ResolveMacroStageInput["order"];
    expect(resolve("anulado", [received], { order: cancelled }).substage).toBe("devolucion_pendiente_inventario");
    expect(
      resolve("anulado", [received], {
        order: cancelled,
        events: [event("inventory_reconciled", { shipment_id: "gf-1", occurred_at: "2026-12-23T10:00:00.000Z" })],
      }),
    ).toMatchObject({ stage: "finalizado", substage: "anulado_cerrado" });
  });
  it("una guía GF que nunca salió no pide inventario", () => {
    const nunca = guide({ custody_state: "empresa", dispatched_at: null });
    expect(resolve("anulado", [nunca])).toMatchObject({ stage: "finalizado", substage: "anulado_cerrado" });
  });
  it("otro courier anulado con la caja afuera no cambia", () => {
    const aliclik = guide({ courier: "aliclik", reported_status: "CANCELLED · STORE_CENTRAL" });
    expect(resolve("anulado", [aliclik]).substage).toBe("devolucion_fisica_pendiente");
  });
});

describe("Mesa de cierre: la recepción sigue a mano", () => {
  const permissions = {
    canReturn: true, canInventory: true, canFinance: true, canFinalize: true, canRefund: true, canReopen: true,
    canManageCosts: true, canManageLogistics: true,
  };
  const row = (over: Record<string, unknown> = {}) =>
    ({ id: "gf-1", courier: "gf_courier", guide_code: "KENKU-1", output_code: "KP1-S01", delivery_status: "anulado",
      custody_state: "courier", returned_at: null, reported_status: "CANCELLED", ...over }) as unknown as ShipmentRow;
  const paint = (reasons: MacroSubstage[], guides: ShipmentRow[], perms = permissions) =>
    renderToStaticMarkup(
      createElement(OrderClosureDesk, {
        stage: "por_cerrar", reasons, generalStatus: "anulado", guides, permissions: perms, pending: false,
        onAction: async () => true,
      }),
    );

  it("con la caja cerrada por GF ofrece «Recibir devolución», que el reingreso a stock necesita", () => {
    const html = paint(["devolucion_pendiente_inventario", "stock_woo_pendiente"], [row()]);
    expect(html).toContain("Recibir devolución");
    expect(html).toContain("Reingresar a inventario");
    expect(html).not.toContain("Solicitar retorno");
  });
  it("ya recibida, o sin permiso de devoluciones, no", () => {
    const received = row({ custody_state: "devuelto", returned_at: "2026-12-22T10:00:00.000Z" });
    expect(paint(["devolucion_pendiente_inventario"], [received])).not.toContain("Recibir devolución");
    expect(paint(["devolucion_pendiente_inventario"], [row()], { ...permissions, canReturn: false })).not.toContain("Recibir devolución");
  });
  it("una caja de otro courier devuelta no la vuelve a pedir", () => {
    const aliclik = row({ courier: "aliclik", custody_state: "devuelto", returned_at: "2026-12-22T10:00:00.000Z" });
    expect(paint(["devolucion_pendiente_inventario"], [aliclik])).not.toContain("Recibir devolución");
  });
});
