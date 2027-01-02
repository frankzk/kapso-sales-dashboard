import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./woocommerce-fake-db";

/**
 * La alerta de comprobante repetido dice quién lo estaba subiendo (MOM, alerta
 * 0226; owner, 02-01-2027: «¿puedes indicar en el popup quién está subiendo?»).
 *
 * El dato ya existía: cada intento bloqueado queda en la línea de tiempo del
 * pedido con su persona. Los 42 avisos de «subido a mano» que había ese día lo
 * tenían, escrito menos de un segundo antes de la alerta.
 */

const m = vi.hoisted(() => ({
  db: null as unknown as { client: () => Record<string, unknown> },
  can: vi.fn(() => true),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/ingest", () => ({ getStoreCreds: vi.fn(async () => null) }));
vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => m.db.client(),
  createServerSupabase: async () =>
    Object.assign(m.db.client(), { auth: { getUser: async () => ({ data: { user: { id: "frank" } } }) } }),
}));
vi.mock("@/lib/access", () => ({ getAccessibleStores: async () => [{ id: "kenku", name: "Kenku Peru" }] }));
vi.mock("@/lib/permissions-access", () => ({ getMasterPermissions: async () => ({ can: m.can }) }));
vi.mock("@/lib/collection-alerts-advance", () => ({ claimAdvanceTurn: () => false, advanceCollectionAlerts: vi.fn() }));
vi.mock("@/lib/agent-names", () => ({
  resolveAgentNames: async (ids: Iterable<string>) =>
    Object.fromEntries([...ids].filter((id) => id !== "sin-nombre").map((id) => [id, `${id}.demo`])),
}));

import { listMyCollectionAlerts } from "@/app/dashboard/cobranza/actions";
import { repeatedVoucherUploader } from "@/lib/repeated-voucher-alert";

const ALERTA = "2027-01-02T16:16:47.972Z";
const alert = { orderId: "o-980", createdAt: ALERTA };
const intento = (actor: string | null, created_at: string, order_id = "o-980") => ({ order_id, actor, created_at });

describe("quién lo estaba subiendo", () => {
  it("la persona del intento escrito justo antes de la alerta", () => {
    expect(repeatedVoucherUploader(alert, [intento("rosa", "2027-01-02T16:16:47.935Z")])).toBe("rosa");
  });

  it("un reintento de OTRA persona después no le cambia el nombre", () => {
    expect(
      repeatedVoucherUploader(alert, [
        intento("akemi", "2027-01-02T16:17:03.807Z"),
        intento("rosa", "2027-01-02T16:16:47.935Z"),
      ]),
    ).toBe("rosa");
  });

  it("sin intento de una persona en ese momento, no se adivina", () => {
    expect(repeatedVoucherUploader(alert, [])).toBeNull();
    // Otro pedido, otro día, o sin autor (el barrido, WhatsApp).
    expect(repeatedVoucherUploader(alert, [intento("rosa", "2027-01-02T16:16:47.935Z", "o-111")])).toBeNull();
    expect(repeatedVoucherUploader(alert, [intento("rosa", "2027-01-01T16:16:47.935Z")])).toBeNull();
    expect(repeatedVoucherUploader(alert, [intento(null, "2027-01-02T16:16:47.935Z")])).toBeNull();
    expect(repeatedVoucherUploader({ orderId: null, createdAt: ALERTA }, [intento("rosa", ALERTA)])).toBeNull();
  });
});

describe("la cola de alertas lo trae con su nombre", () => {
  let db: FakeDb;
  const fila = (over: Record<string, unknown> = {}) => ({
    id: "a-1",
    store_id: "kenku",
    kind: "comprobante_repetido",
    status: "abierta",
    order_id: "o-980",
    phone: null,
    amount: 30,
    detail: "El mismo comprobante (subido a mano) aparece en 2 pedidos.",
    created_at: ALERTA,
    passed: null,
    offered_to: null,
    ...over,
  });
  const evento = (over: Record<string, unknown> = {}) => ({
    order_id: "o-980",
    actor: "rosa",
    reason: "posible_duplicado",
    created_at: "2027-01-02T16:16:47.935Z",
    ...over,
  });

  beforeEach(() => {
    m.can.mockReturnValue(true);
    db = new FakeDb({
      collection_alerts: [fila()],
      orders: [{ id: "o-980", name: "#KP218980" }],
      order_events: [evento()],
    });
    m.db = db as unknown as typeof m.db;
  });

  it("#KP218980: «Lo subió rosa.demo»", async () => {
    const [a] = await listMyCollectionAlerts();
    expect(a).toMatchObject({ orderName: "#KP218980", uploaderName: "rosa.demo", ownerName: null });
  });

  it("otro evento del pedido no cuenta como subida", async () => {
    db.tables.order_events = [evento({ reason: null })];
    expect((await listMyCollectionAlerts())[0]!.uploaderName).toBeNull();
  });

  it("si el nombre no se puede resolver, la alerta sale igual", async () => {
    db.tables.order_events = [evento({ actor: "sin-nombre" })];
    const alerts = await listMyCollectionAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.uploaderName).toBeNull();
  });

  it("las de la cola de cobranza siguen diciendo a quién le toca, y no ponen quién subió", async () => {
    db.tables.collection_alerts = [fila({ id: "a-2", kind: "registrado", offered_to: "frank" })];
    const [a] = await listMyCollectionAlerts();
    expect(a).toMatchObject({ ownerName: "frank.demo", uploaderName: null, mine: true });
  });

  it("sin el permiso no se ve la alerta, ni por tanto el nombre", async () => {
    m.can.mockReturnValue(false);
    expect(await listMyCollectionAlerts()).toEqual([]);
  });
});

describe("las piezas", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  it("todo camino donde una persona sube a mano deja el intento ANTES de la alerta", () => {
    const pagos = read("app/dashboard/pedidos/payment-actions.ts");
    expect(pagos.match(/reason: "posible_duplicado"/g)).toHaveLength(2);
    const constancia = read("app/dashboard/pagos/constancia/actions.ts");
    const intentoEn = constancia.indexOf("reason: REPEATED_VOUCHER_ATTEMPT_REASON");
    expect(intentoEn).toBeGreaterThan(0);
    expect(intentoEn).toBeLessThan(constancia.indexOf("await raiseRepeatedVoucherAlert(admin, {"));
  });

  it("el MOM lo dice", () => {
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("La alerta de Kapta dice quién lo subió");
  });
});
