import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./woocommerce-fake-db";

/**
 * Mover un pago ya validado también puede completar las tres piezas (MOM §6.1).
 *
 * EL CASO. #AUR904174, 28-12-2026: a las 20:51 se guardaron el DNI y la agencia
 * de Abancay, todavía sin abono; a las 20:57 un administrador le pasó los S/ 30
 * validados desde #AUR904173 («desea 3 bolsos»). Las otras dos puertas —validar
 * y guardar el borrador— preguntan por la confirmación; esta no, y el pedido
 * amaneció en «Por confirmar · Sin llamar» con todo listo.
 */

const m = vi.hoisted(() => ({
  db: null as unknown as { client: () => Record<string, unknown> },
  recompute: vi.fn(),
  prepay: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => m.db.client(),
  createServerSupabase: async () =>
    Object.assign(m.db.client(), {
      auth: { getUser: async () => ({ data: { user: { id: "admin-1" } } }) },
    }),
}));
vi.mock("@/lib/permissions-access", () => ({
  hasOrgPermission: async () => true,
  getMasterPermissions: async () => ({ can: () => true }),
}));
vi.mock("@/lib/order-master", async (original) => ({
  ...(await original<typeof import("@/lib/order-master")>()),
  recomputeOrderMasterSafe: m.recompute,
}));
vi.mock("@/lib/prepay-list-server", async (original) => ({
  ...(await original<typeof import("@/lib/prepay-list-server")>()),
  prepayOrderCheck: m.prepay,
}));

import { overridePaymentValidation } from "@/app/dashboard/pedidos/payment-actions";

const ORIGEN = "o-173";
const DESTINO = "o-174";

let db: FakeDb;

/** Los confirmados que existían en el momento de recalcular el Master. */
let confirmadosAlRecalcular: string[] = [];

const confirmados = () =>
  db.tables.order_events!.filter((e) => e.kind === "confirmed").map((e) => String(e.order_id));

beforeEach(() => {
  vi.clearAllMocks();
  confirmadosAlRecalcular = [];
  db = new FakeDb({
    stores: [{ id: "s-1", org_id: "org-1" }],
    orders: [
      { id: ORIGEN, total_amount: "149.00" },
      { id: DESTINO, total_amount: "298.00" },
    ],
    order_master: [
      { order_id: ORIGEN, store_id: "s-1", order_name: "#AUR904173" },
      { order_id: DESTINO, store_id: "s-1", order_name: "#AUR904174" },
    ],
    order_payments: [
      {
        id: "pay-1",
        order_id: ORIGEN,
        store_id: "s-1",
        kind: "adelanto",
        amount: 30,
        validation_status: "validado",
        notes: null,
      },
    ],
    shalom_order_drafts: [
      {
        order_id: DESTINO,
        store_id: "s-1",
        document: "46033247",
        destiny_terminal_id: 15,
        destiny_terminal_name: "ABANCAY CO",
      },
    ],
    order_events: [],
  });
  m.db = db as unknown as typeof m.db;
  m.prepay.mockResolvedValue({ state: "ok" });
  m.recompute.mockImplementation(async () => {
    confirmadosAlRecalcular = confirmados();
  });
});

const mover = () =>
  overridePaymentValidation("pay-1", { targetOrderName: "#AUR904174", reason: "desea 3 bolsos" });

describe("mover un pago validado confirma el pedido que ya tenía lo demás", () => {
  it("#AUR904174: DNI, agencia y el abono que llega de otro pedido", async () => {
    const res = await mover();

    expect(res.error).toBeUndefined();
    expect(db.tables.order_payments![0]!.order_id).toBe(DESTINO);
    expect(confirmados()).toEqual([DESTINO]);
    const evento = db.tables.order_events!.find((e) => e.kind === "confirmed")!;
    expect(evento).toMatchObject({ source: "automatico", store_id: "s-1", actor: "admin-1" });
    expect(String(evento.note)).toContain("ABANCAY CO");
    expect(res.notice).toContain("queda confirmado y pasa a Preparación");
  });

  it("y lo escribe ANTES de recalcular, o el Master seguiría en Por confirmar", async () => {
    await mover();
    expect(m.recompute).toHaveBeenCalledTimes(1);
    expect(confirmadosAlRecalcular).toEqual([DESTINO]);
  });
});

describe("y no confirma de más", () => {
  it("sin agencia elegida, mover el pago solo mueve el pago", async () => {
    db.tables.shalom_order_drafts![0]!.destiny_terminal_id = null;
    const res = await mover();
    expect(db.tables.order_payments![0]!.order_id).toBe(DESTINO);
    expect(confirmados()).toEqual([]);
    expect(res.notice).not.toContain("confirmado");
  });

  it("un pago que se mueve SIN validar tampoco", async () => {
    db.tables.order_payments![0]!.validation_status = "pendiente_revision";
    await mover();
    expect(confirmados()).toEqual([]);
  });

  it("un pedido ya confirmado no recibe un segundo evento", async () => {
    db.tables.order_events!.push({ id: "e-0", order_id: DESTINO, kind: "confirmed" });
    await mover();
    expect(confirmados()).toEqual([DESTINO]);
  });

  it("el pedido de ORIGEN, que se queda sin el dinero, no se confirma", async () => {
    db.tables.shalom_order_drafts!.push({
      order_id: ORIGEN,
      store_id: "s-1",
      document: "46033247",
      destiny_terminal_id: 15,
      destiny_terminal_name: "ABANCAY CO",
    });
    await mover();
    expect(confirmados()).toEqual([DESTINO]);
  });

  it("quien debe pagar el total por adelantado (MOM §41) lo sigue confirmando una persona", async () => {
    m.prepay.mockResolvedValue({ state: "blocked" });
    await mover();
    expect(confirmados()).toEqual([]);
  });
});
