// La guía GF de un pedido que otro courier YA ENTREGÓ se anula sola (owner, 26-12-2026, #KP215780, #AUR903653, #KP214812 y
// #KP214235: «claro, sería lo ideal»). El reintento automático de Lima crea la guía de Aliclik sin una persona y la regla
// del 24-11 solo miraba las creadas por personas. MOM §29.17. Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./woocommerce-fake-db";

const h = vi.hoisted(() => ({ gf: { getOrder: vi.fn(), cancelOrder: vi.fn() }, recompute: vi.fn(async () => undefined) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/gf-courier", async (orig) => ({ ...(await orig<typeof import("@/lib/gf-courier")>()), gfCourier: h.gf }));
vi.mock("@/lib/crypto", () => ({ decryptOrNull: (v: string | null) => (v ? "tok" : null) }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: h.recompute }));

import { closeGhostGfGuide } from "@/lib/gf-courier-guide";
import { gfDeliveredByOther, gfDeliveredCancelNote, gfGhostCancelable, gfGhostCandidates, type GhostOtherOutput } from "@/lib/gf-ghost-guide";

const T = "KENKU-KP900001", A = "AUR5X000000000001";
const gf = (code: string, sub: string | null = null, stage: string | null = null) =>
  ({ tracking_id: T, status: { code, name: code, sub_status: sub, final: false }, stage: stage ? { code: stage } : null, shipping_cost: 10 }) as any;
const back = gf("INCIDENT", "NO_ANSWER", "BACK_IN_WAREHOUSE");
const gfCreatedAt = "2026-12-23T12:42:00Z";
const aliclik: GhostOtherOutput = {
  courier: "aliclik", guide_code: A, delivery_status: "entregado", returned_at: null,
  created_at: "2026-12-24T00:37:00Z", by_person: false, delivered_at: "2026-12-24T21:17:00Z",
};
const rule = (order: any, over: Partial<GhostOtherOutput> = {}, created = gfCreatedAt) =>
  gfDeliveredByOther({ gf: order, gfCreatedAt: created, others: [{ ...aliclik, ...over }] });

describe("otro courier ya entregó: la guía GF sobra", () => {
  it("se anula aunque la guía entregada la haya creado el reintento automático", () => {
    expect(rule(back)).toMatchObject({ guide_code: A });
    expect(rule(back, { by_person: true })).not.toBeNull();
    expect(rule(back, { courier: "fenix" })).not.toBeNull();
    // También si la guía entregada es más vieja que la de GF: Aliclik no contestó, siguió GF y al final entregó Aliclik.
    expect(rule(back, { created_at: "2026-12-20T00:00:00Z" })).not.toBeNull();
    expect(gfDeliveredCancelNote(aliclik)).toContain(`Aliclik ya entregó el pedido (guía ${A})`);
  });

  it("también la asignada a un motorizado que todavía no sale y la que nunca salió", () => {
    for (const order of [gf("INCIDENT", "NO_ANSWER", "AWAITING_OFFICE_CHECK"), gf("INCIDENT", "NO_ANSWER", "AWAITING_RIDER"),
      gf("READY_FOR_PICKUP"), gf("READY_FOR_PICKUP", null, "AWAITING_RIDER"), gf("CREATED", "TO_CALL")]) expect(rule(order)).not.toBeNull();
  });

  it("no con la caja en la calle ni con una guía que GF ya cerró o está devolviendo", () => {
    for (const order of [gf("OUT_FOR_DELIVERY"), gf("INCIDENT", "NO_ANSWER"), gf("INCIDENT", "RESCHEDULE_REQUESTED"), gf("REFUSED"), gf("RETURNING"),
      gf("DELIVERED"), gf("RETURNED"), gf("CANCELLED"), gf("CANCEL_REQUESTED"), gf("LOST")]) {
      expect(gfGhostCancelable(order), order.status.code).toBe(false);
      expect(rule(order)).toBeNull();
    }
  });

  it("no toca la guía GF creada después de saber de la entrega, ni si el otro no entregó", () => {
    expect(rule(back, {}, "2026-12-25T15:00:00Z")).toBeNull();
    expect(rule(back, { delivered_at: null })).toBeNull();
    for (const delivery_status of ["pendiente", "en_ruta", "anulado"]) expect(rule(back, { delivery_status })).toBeNull();
    expect(rule(back, { returned_at: "2026-12-25T10:00:00Z" })).toBeNull();
    for (const courier of ["propio", "gf_courier", null]) expect(rule(back, { courier })).toBeNull();
  });
});

describe("qué guías pregunta la pasada a GF", () => {
  const open = [1, 2, 3, 4].map((n) => ({ order_id: `o${n}`, store_id: "t1", guide_code: `G${n}`, created_at: "2026-12-20T00:00:00Z" }));
  it("las entregadas por otro courier van primero, sea cual sea la más nueva", () => {
    const list = gfGhostCandidates(open, [
      { order_id: "o1", delivery_status: "en_ruta", created_at: "2026-12-21T00:00:00Z" },
      { order_id: "o2", delivery_status: "en_ruta", created_at: "2026-12-19T00:00:00Z" }, // más vieja y sin entregar: no
      { order_id: "o3", delivery_status: "entregado", created_at: "2026-12-19T00:00:00Z" },
      { order_id: "o3", delivery_status: "en_ruta", created_at: "2026-12-21T00:00:00Z" },
    ]);
    expect(list.map((c) => [c.guide_code, c.delivered])).toEqual([["G3", true], ["G1", false]]);
  });
});

describe("closeGhostGfGuide", () => {
  const seed = (over: { other?: Record<string, unknown>; events?: Record<string, unknown>[] } = {}) => new FakeDb({
    order_master: [{ store_id: "t1", order_id: "o1", order_name: "#KP900001" }],
    stores: [{ id: "t1", gf_courier_enabled: true, gf_courier_api_token_enc: "enc", gf_courier_webhook_secret_enc: null }],
    shipments: [
      { id: "s1", store_id: "t1", order_id: "o1", courier: "gf_courier", guide_code: T, external_order_number: T, delivery_status: "pendiente",
        reported_status: "INCIDENT:NO_ANSWER", custody_state: "courier", preparation_state: "listo_despacho", returned_at: null, closed_at: null, created_at: gfCreatedAt },
      { id: "s2", store_id: "t1", order_id: "o1", courier: "aliclik", guide_code: A, delivery_status: "entregado", returned_at: null,
        created_at: "2026-12-24T00:37:00Z", closed_at: "2026-12-26T18:00:00Z", ...over.other },
    ],
    order_events: over.events ?? [
      { store_id: "t1", order_id: "o1", kind: "guide_registered", guide_code: A, actor: null, created_at: "2026-12-24T00:37:00Z" },
      { store_id: "t1", order_id: "o1", kind: "courier_status", guide_code: A, new_status: "entregado", created_at: "2026-12-24T21:17:00Z" },
    ],
  });
  const close = (db: FakeDb, order: any) => closeGhostGfGuide(db as never, "o1", order);

  beforeEach(() => {
    vi.resetAllMocks();
    h.gf.getOrder.mockResolvedValueOnce({ ok: true, data: back }).mockResolvedValue({ ok: true, data: gf("CANCELLED") });
    h.gf.cancelOrder.mockResolvedValue({ ok: true, data: { tracking_id: T, status: { code: "CANCELLED" }, cancel_cost: 0 } });
  });

  it("la anula en GF, la deja anulada en Kapta y dice quién entregó", async () => {
    const db = seed();
    expect(await close(db, back)).toEqual({ closed: true, replacedBy: A });
    expect(h.gf.cancelOrder).toHaveBeenCalledTimes(1);
    expect(h.gf.cancelOrder.mock.calls[0]![1]).toBe(T);
    expect(h.gf.cancelOrder.mock.calls[0]!.at(-1)).toBe("Ya lo entregó Aliclik");
    expect(db.rows("shipments").map((s) => [s.guide_code, s.delivery_status])).toEqual([[T, "anulado"], [A, "entregado"]]);
    const note = db.rows("order_events").find((e) => String(e.note ?? "").includes("anulada sola por Kapta"));
    expect(note).toMatchObject({ actor: null, guide_code: T, reason: "Ya lo entregó Aliclik" });
    expect(note!.note).toContain("ya entregó el pedido");
    expect(h.recompute).toHaveBeenCalled();
  });

  it("con la caja en reparto no pide nada a GF", async () => {
    expect(await close(seed(), gf("OUT_FOR_DELIVERY"))).toEqual({ closed: false });
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
  });

  it("si el otro courier todavía no entrega y su guía es del automático, no la toca", async () => {
    const db = seed({ other: { delivery_status: "en_ruta", closed_at: null },
      events: [{ store_id: "t1", order_id: "o1", kind: "guide_registered", guide_code: A, actor: null, created_at: "2026-12-24T00:37:00Z" }] });
    expect(await close(db, back)).toEqual({ closed: false });
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
  });

  it("cuenta el primer aviso de entrega, no el cierre: la guía GF creada después se respeta", async () => {
    const db = seed();
    db.rows("shipments")[0]!.created_at = "2026-12-25T15:00:00Z"; // después del aviso (24-12), antes del cierre (26-12)
    expect(await close(db, back)).toEqual({ closed: false });
    expect(h.gf.cancelOrder).not.toHaveBeenCalled();
  });
});

describe("dónde vive la regla", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
  it("la pasada lee todas las guías por páginas y no pasa de sus 5 minutos", () => {
    const route = read("app/api/cron/gf-reconcile/route.ts");
    expect(route).toContain('.order("id", { ascending: true }).range(from, to)');
    expect(route).not.toContain(".limit(2000)");
    expect(route).toContain("const GHOSTS_BUDGET_MS = 255_000;");
    expect(route).toContain("if (Date.now() - startedAt > GHOSTS_BUDGET_MS) { report.ghostsSkipped++; return; }");
  });
  it("el MOM la dice", () => {
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("**Si otro courier ya entregó, la guía GF se anula sola (owner, 26-12-2026");
  });
});
