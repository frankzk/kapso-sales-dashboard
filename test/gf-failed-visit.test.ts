// Tras una visita fallida se vuelve a llamar a la clienta (owner, 22-12-2026; MOM §29.17, «Confirmado» en GF): el reintento
// tras fallar AUTOECOM y la guía hecha a mano después de una visita fallida o un «No contesta» van a «Por llamar», «salvo que
// tengan una fecha acordada con la clienta». Las demás hechas a mano seguían confirmadas hasta el
// 28-12-2026: por ahora solo confirma el día acordado (`GF_CONFIRMS_WITHOUT_DATE`). Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const createOrder = vi.fn(), confirmOrder = vi.fn();
vi.mock("@/lib/gf-courier", async (orig) => ({ ...(await orig<typeof import("@/lib/gf-courier")>()), gfCourier: { createOrder, confirmOrder } }));
vi.mock("@/lib/crypto", () => ({ decryptOrNull: (v: string | null) => (v ? "tok" : null) }));
vi.mock("@/lib/env", () => ({ env: { gfCourierWriteEnabled: () => true } }));
vi.mock("@/lib/route-output-fill", () => ({ writeCourierGuide: vi.fn(async () => ({ id: "ship-1" })) }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: async () => undefined }));
vi.mock("@/lib/shipments", async (orig) => ({ ...(await orig<typeof import("@/lib/shipments")>()), limaTodayKey: () => "2026-12-22" }));

const { confirmLeadsSalesInGf, createGfGuideFor } = await import("@/lib/gf-courier-guide");
const { gfAgreedDate, gfMustCallAgain, lastFailedVisitAt } = await import("@/lib/gf-failed-visit");
type Facts = Parameters<typeof gfMustCallAgain>[0];

const TODAY = "2026-12-22";
const facts = (f: Partial<Facts>): Facts => ({ outputs: [], stops: [], events: [], ...f });
const aliclik = (status: string, extra: Record<string, unknown> = {}) =>
  ({ courier: "aliclik", delivery_status: "anulado", reported_status: status, dispatched_at: "2026-12-18T14:00:00Z", returned_at: "2026-12-20T14:00:00Z", ...extra });
const gfFailed = { kind: "courier_status", occurred_at: "2026-12-19T20:00:00Z", new_operational: "intento_de_entrega", note: "GF Courier: pendiente · Novedad." };
const agreed = (occurred_at: string, agreed_on: string, courier = "aliclik") => ({ kind: "lima_repro_agreed", occurred_at, payload: { agreed_on, courier } });

describe("¿hubo una visita fallida?", () => {
  it("Aliclik que salió y no entregó, en cualquiera de sus motivos", () => {
    for (const status of ["CANCEL · RETURNED", "NOT_RESPOND · TO_RETURN", "REFUSED", "ANNULLED"])
      expect(gfMustCallAgain(facts({ outputs: [aliclik(status)] }), TODAY)).toBe(true);
  });

  it("una guía que nunca salió no cuenta: se rehízo por cambio de courier", () => {
    const never = { dispatched_at: null, returned_at: null };
    expect(gfMustCallAgain(facts({ outputs: [aliclik("ANNULLED", never), aliclik("PENDING_DELIVERY", never),
      { courier: "gf_courier", delivery_status: "anulado", reported_status: "CANCELLED" }] }), TODAY)).toBe(false);
    expect(gfMustCallAgain(facts({}), TODAY)).toBe(false);
  });

  it("GF: la novedad cuenta aunque la guía se haya anulado después, y también la llamada sin respuesta antes de salir", () => {
    const cancelled = { courier: "gf_courier", delivery_status: "anulado", reported_status: "CANCELLED", dispatched_at: "2026-12-19T14:00:00Z" };
    expect(gfMustCallAgain(facts({ outputs: [cancelled], events: [gfFailed] }), TODAY)).toBe(true);
    const call = { kind: "courier_report", occurred_at: "2026-12-19T15:00:00Z", payload: null,
      note: "GF Courier: No contestó la llamada de confirmación (1 de 2). Vuelve a salir el 21/12, con la misma guía." };
    expect(gfMustCallAgain(facts({ events: [call] }), TODAY)).toBe(true);
  });

  it("pidió otra fecha en la visita: no es una visita fallida", () => {
    const moved = { ...gfFailed, occurred_at: "2026-12-20T20:00:00Z", new_operational: "reprogramado" };
    expect(gfMustCallAgain(facts({ events: [moved] }), TODAY)).toBe(false);
    expect(gfMustCallAgain(facts({ events: [gfFailed, moved] }), TODAY)).toBe(false);
    expect(gfMustCallAgain(facts({ events: [moved, { ...gfFailed, occurred_at: "2026-12-21T20:00:00Z" }] }), TODAY)).toBe(true);
  });

  it("Grupo GF: «No entregado» cuenta; reprogramado o sin reporte en la oficina, no", () => {
    const stop = (outcome_reason: string, note: string | null = null) => ({ status: "no_entregado", outcome_reason, note, reported_at: "2026-12-19T20:00:00Z" });
    expect(gfMustCallAgain(facts({ stops: [stop("no_contesta")] }), TODAY)).toBe(true);
    expect(gfMustCallAgain(facts({ stops: [stop("reprogramado"), stop("otro", "Llegó a oficina sin reporte (manifiesto 12)")] }), TODAY)).toBe(false);
  });

  it("Swayp y Tanders devueltos", () => {
    const out = { delivery_status: "anulado", dispatched_at: "2026-12-18T14:00:00Z" };
    expect(lastFailedVisitAt(facts({ outputs: [{ ...out, courier: "fenix", swayp_state: 9 }] }))).toBe(Date.parse("2026-12-18T14:00:00Z"));
    expect(gfMustCallAgain(facts({ outputs: [{ ...out, courier: "tanders", reported_status: "RETURNED" }] }), TODAY)).toBe(true);
  });
});

describe("la fecha acordada con la clienta", () => {
  const failed = { outputs: [aliclik("CANCEL · RETURNED")] };
  it("posterior al fallo y vigente, con cualquier courier: confirmada", () => {
    expect(gfMustCallAgain(facts({ ...failed, events: [agreed("2026-12-21T15:00:00Z", "2026-12-23")] }), TODAY)).toBe(false);
    expect(gfMustCallAgain(facts({ ...failed, events: [agreed("2026-12-21T15:00:00Z", "2026-12-22", "gf_courier")] }), TODAY)).toBe(false);
  });
  it("anterior a la visita, o de un día que ya pasó: se vuelve a llamar", () => {
    expect(gfMustCallAgain(facts({ ...failed, events: [agreed("2026-12-16T15:00:00Z", "2026-12-23")] }), TODAY)).toBe(true);
    expect(gfMustCallAgain(facts({ ...failed, events: [agreed("2026-12-20T15:00:00Z", "2026-12-21")] }), TODAY)).toBe(true);
  });
  it("`gfAgreedDate`: vigente y posterior al fallo, si lo hubo; sin acuerdo, no", () => {
    expect(gfAgreedDate(facts({ ...failed, events: [agreed("2026-12-21T15:00:00Z", "2026-12-23")] }), TODAY)).toBe(true);
    expect(gfAgreedDate(facts({ events: [agreed("2026-12-21T15:00:00Z", "2026-12-23")] }), TODAY)).toBe(true);
    expect(gfAgreedDate(facts({ ...failed, events: [agreed("2026-12-16T15:00:00Z", "2026-12-23")] }), TODAY)).toBe(false);
    expect(gfAgreedDate(facts({ ...failed, events: [agreed("2026-12-20T15:00:00Z", "2026-12-21")] }), TODAY)).toBe(false);
    expect(gfAgreedDate(facts({ events: [agreed("2026-12-19T15:00:00Z", "2026-12-23")] }), TODAY, "2026-12-20T14:00:00Z")).toBe(false);
    expect(gfAgreedDate(facts({}), TODAY)).toBe(false);
  });
  it("el reintento de Lima trae su propio fallo, aunque las salidas no lo digan", () => {
    expect(gfMustCallAgain(facts({}), TODAY, "2026-12-18T14:00:00Z")).toBe(true);
    expect(gfMustCallAgain(facts({ events: [agreed("2026-12-21T15:00:00Z", "2026-12-23")] }), TODAY, "2026-12-18T14:00:00Z")).toBe(false);
  });
});

const ORDER = "55555555-5555-4555-8555-555555555555";
/** Supabase de mentira: `eq`/`neq`/`in`/`is` sobre columnas simples filtran; los de JSON se dan por hechos. */
function fakeAdmin(rows: Record<string, any[]>, errors: Record<string, unknown> = {}) {
  const from = (table: string) => {
    let data = [...(rows[table] ?? [])], op = "select";
    const keep = (c: string, test: (v: unknown) => boolean) => { if (!c.includes("->>")) data = data.filter((r) => test(r[c] ?? null)); return q; };
    const q: any = {
      select: () => q, order: () => q, limit: () => q, not: () => q,
      eq: (c: string, v: unknown) => keep(c, (x) => x === v), neq: (c: string, v: unknown) => keep(c, (x) => x !== v),
      in: (c: string, v: unknown[]) => keep(c, (x) => v.includes(x)), is: (c: string, v: unknown) => keep(c, (x) => x === v),
      insert: () => { op = "insert"; return q; }, update: () => { op = "update"; return q; },
      maybeSingle: async () => ({ data: op === "select" ? data[0] ?? null : null, error: null }),
      single: async () => ({ data: op === "insert" ? { id: "intent-1" } : data[0] ?? null, error: null }),
      then: (resolve: (v: any) => void) => resolve(op !== "select" ? { data: [{ id: "intent-1" }], error: null }
        : errors[table] ? { data: null, error: errors[table] } : { data, error: null }),
    };
    return q;
  };
  return { from } as any;
}
const base = (extra: Record<string, any[]> = {}) => ({
  order_master: [{ store_id: "store-1", order_id: ORDER, order_name: "#KP900009", customer_name: "Clienta Ficticia", customer_phone: "999999999",
    district: "Comas", address: "Av. Ficticia 123", reference: null, order_total: 89, dispatch_scheduled_on: null }],
  stores: [{ id: "store-1", gf_courier_enabled: true, gf_courier_api_token_enc: "enc", gf_courier_webhook_secret_enc: null }],
  orders: [{ id: ORDER, name: "#KP900009", raw: {}, financial_status: "pending", payment_gateway: "cod", total_refunded: 0,
    line_items: [{ sku: "SKU-1", title: "Pulsera Ficticia", variant_title: null, quantity: 1, price: 89 }] }],
  ...extra,
});
const returned = { id: "s1", order_id: ORDER, guide_code: "AUR5X1", ...aliclik("CANCEL · RETURNED") };
const sentInput = () => createOrder.mock.calls[0]![1] as Record<string, unknown>;

describe("la guía GF que se crea", () => {
  beforeEach(() => {
    createOrder.mockReset();
    createOrder.mockResolvedValue({ ok: true, data: { tracking_id: "KENKU-KP900009", external_id: "#KP900009", shipping_cost: 10, estimated_delivery_date: "2026-12-23", label_url: null } });
  });

  it("a mano, pedido nuevo o rehecho sin que la anterior saliera: por ahora, sin confirmar (owner, 28-12-2026)", async () => {
    expect(await createGfGuideFor(ORDER, { userId: "user-1" }, fakeAdmin(base()))).toMatchObject({ ok: true });
    expect("confirmed" in sentInput()).toBe(false);
    createOrder.mockClear();
    await createGfGuideFor(ORDER, { userId: "user-1" }, fakeAdmin(base({ shipments: [{ ...returned, dispatched_at: null, returned_at: null, reported_status: "PENDING_DELIVERY" }] })));
    expect("confirmed" in sentInput()).toBe(false);
  });

  it("a mano tras una visita fallida: sin confirmar, también si la venta es de Leads", async () => {
    const r = await createGfGuideFor(ORDER, { userId: "user-1" }, fakeAdmin(base({ shipments: [returned], order_sales: [{ order_id: ORDER }] })));
    expect(r).toMatchObject({ ok: true });
    expect("confirmed" in sentInput()).toBe(false);
  });

  it("el reintento de Lima, aprobado por una persona: sin confirmar; con el día acordado, confirmada", async () => {
    const ctx = { userId: "user-1", reason: "Reintento 2 de 2", failedVisitAt: "2026-12-18T14:00:00Z" };
    await createGfGuideFor(ORDER, ctx, fakeAdmin(base({ shipments: [returned] })));
    expect("confirmed" in sentInput()).toBe(false);
    createOrder.mockClear();
    await createGfGuideFor(ORDER, ctx, fakeAdmin(base({ shipments: [returned], order_events: [{ order_id: ORDER, ...agreed("2026-12-21T15:00:00Z", "2026-12-23") }] })));
    expect(sentInput().confirmed).toBe(true);
    createOrder.mockClear();
    await createGfGuideFor(ORDER, { ...ctx, scheduledFor: "2026-12-24" }, fakeAdmin(base({ shipments: [returned] })));
    expect(sentInput().confirmed).toBe(true);
  });

  it("si no se pueden leer las paradas, sale igual, sin confirmar", async () => {
    const r = await createGfGuideFor(ORDER, { userId: "user-1" }, fakeAdmin(base({ shipments: [{ ...returned, reported_status: "DELIVERED" }] }), { delivery_stops: { message: "boom" } }));
    expect(r).toMatchObject({ ok: true });
    expect("confirmed" in sentInput()).toBe(false);
  });
});

describe("la pasada de gf-reconcile no confirma la venta de Leads que volvió a «Por llamar» por una visita fallida", () => {
  const live = (order_id: string) => ({ id: `gf-${order_id}`, order_id, guide_code: `KENKU-${order_id}`, store_id: "store-1", courier: "gf_courier", delivery_status: "pendiente", returned_at: null, reported_status: "CREATED:TO_CALL" });
  const rows = { shipments: [live("A"), live("B"), { ...returned, order_id: "B" }], order_sales: [{ order_id: "A" }, { order_id: "B" }], stores: base().stores };
  beforeEach(() => { confirmOrder.mockReset(); confirmOrder.mockResolvedValue({ ok: true, data: {} }); });

  it("confirma la que nunca falló y salta la otra", async () => {
    expect(await confirmLeadsSalesInGf(fakeAdmin(rows), 20, true)).toEqual({ candidates: 1, confirmed: 1, errors: [] });
    expect(confirmOrder.mock.calls.map((c) => c[1])).toEqual(["KENKU-A"]);
  });

  it("si no puede leer las visitas, no confirma ninguna", async () => {
    const r = await confirmLeadsSalesInGf(fakeAdmin(rows, { delivery_stops: { message: "boom" } }), 20, true);
    expect(r).toEqual({ candidates: 0, confirmed: 0, errors: ["visitas fallidas: boom"] });
    expect(confirmOrder).not.toHaveBeenCalled();
  });
});

it("el MOM cita al owner y dice la regla", () => {
  const mom = readFileSync(join(process.cwd(), "docs/mom/master-pedidos-v1.md"), "utf8");
  expect(mom).toContain("**Después de una visita fallida se vuelve a llamar (owner, 22-12-2026).**");
  expect(mom).toContain("`gfMustCallAgain`");
});
