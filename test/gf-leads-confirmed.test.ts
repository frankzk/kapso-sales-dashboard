// La venta que cerró una vendedora en Leads entra a GF como confirmada (owner, 10-12-2026: «algo que cierre en Leads Tania
// Millones o Rosario Millones Albornoz o cualquiera de ellas debería entrar directamente como confirmado a GF Courier»).
// La guía automática de esa venta llevaba `confirmed: true` y GF no la ponía en «Por llamar». Desde el 28-12-2026, por ahora,
// ya no: «que ya no entren como con la etiqueta "confirmado"» (`GF_CONFIRMS_WITHOUT_DATE`). Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const createOrder = vi.fn(), confirmOrder = vi.fn();
vi.mock("@/lib/gf-courier", async (orig) => ({ ...(await orig<typeof import("@/lib/gf-courier")>()), gfCourier: { createOrder, confirmOrder } }));
vi.mock("@/lib/crypto", () => ({ decryptOrNull: (v: string | null) => (v ? "tok" : null) }));
vi.mock("@/lib/env", () => ({ env: { gfCourierWriteEnabled: () => true } }));
vi.mock("@/lib/salida-activa-server", () => ({ SALIDA_ACTIVA_COLUMNS: "id", withLastCourierChange: async (_a: unknown, _o: string, rows: unknown[]) => rows }));
vi.mock("@/lib/route-output-fill", () => ({ writeCourierGuide: vi.fn(async () => ({ id: "ship-1" })) }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: async () => undefined }));

const { confirmLeadsSalesInGf, createGfGuideFor } = await import("@/lib/gf-courier-guide");
const { gfGuideConfirmed } = await import("@/lib/gf-courier-order");

const ORDER = "44444444-4444-4444-8444-444444444444";
const CREATED = { ok: true, data: { tracking_id: "KENKU-KP900003", external_id: "#KP900003", shipping_cost: 10, estimated_delivery_date: "2026-12-11", label_url: null } };

/** Supabase de mentira: lo mínimo que lee la creación; `order_sales` responde lo que pide la prueba. */
function fakeAdmin(sale: { data: unknown[] | null; error: unknown }) {
  const reads: Record<string, any> = {
    order_master: { store_id: "store-1", order_id: ORDER, order_name: "#KP900003", customer_name: "Clienta Ficticia", customer_phone: "999999999",
      district: "Comas", address: "Av. Ficticia 123", reference: null, order_total: 89, dispatch_scheduled_on: null },
    stores: { id: "store-1", gf_courier_enabled: true, gf_courier_api_token_enc: "enc", gf_courier_webhook_secret_enc: null },
    orders: { name: "#KP900003", raw: {}, financial_status: "pending", payment_gateway: "cod", total_refunded: 0,
      line_items: [{ sku: "SKU-1", title: "Pulsera Ficticia", variant_title: null, quantity: 1, price: 89 }] },
  };
  const from = (table: string) => {
    let op = "select";
    const q: any = {
      select: () => q, eq: () => q, neq: () => q, in: () => q, is: () => q, not: () => q, order: () => q, limit: () => q,
      insert: () => { op = "insert"; return q; },
      update: () => { op = "update"; return q; },
      maybeSingle: async () => ({ data: op === "select" ? reads[table] ?? null : null, error: null }),
      single: async () => ({ data: op === "insert" ? { id: "intent-1" } : reads[table] ?? null, error: null }),
      then: (resolve: (v: any) => void) =>
        resolve(table === "order_sales" && op === "select" ? sale : { data: op === "update" ? [{ id: "intent-1" }] : [], error: null }),
    };
    return q;
  };
  return { from } as any;
}

const sentInput = () => createOrder.mock.calls[0]![1] as Record<string, unknown>;

describe("venta cerrada en Leads → «Por llamar» en GF, por ahora (owner, 28-12-2026)", () => {
  beforeEach(() => { createOrder.mockReset(); createOrder.mockResolvedValue(CREATED); });

  it("la guía de una venta de vendedora sale sin confirmar, automática o a mano", async () => {
    for (const userId of [null, "user-1"]) {
      createOrder.mockClear();
      const r = await createGfGuideFor(ORDER, { userId }, fakeAdmin({ data: [{ order_id: ORDER }], error: null }));
      expect(r).toMatchObject({ ok: true, trackingId: "KENKU-KP900003" });
      expect("confirmed" in sentInput()).toBe(false);
    }
  });

  it("con un día acordado con la clienta, confirmada", async () => {
    await createGfGuideFor(ORDER, { userId: null, scheduledFor: "2099-01-05" }, fakeAdmin({ data: [{ order_id: ORDER }], error: null }));
    expect(sentInput().confirmed).toBe(true);
  });

  it("sin venta en Leads (formulario web, chatbot) y sin día, no: GF la llama", async () => {
    await createGfGuideFor(ORDER, { userId: null }, fakeAdmin({ data: [], error: null }));
    expect("confirmed" in sentInput()).toBe(false);
  });

  it("si la lectura de la venta falla, la guía sale igual, sin confirmar", async () => {
    const r = await createGfGuideFor(ORDER, { userId: null }, fakeAdmin({ data: null, error: { message: "boom" } }));
    expect(r).toMatchObject({ ok: true });
    expect("confirmed" in sentInput()).toBe(false);
  });

  it("la regla anterior, si se vuelve a encender: persona, día acordado o venta en Leads", () => {
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null, closedInLeads: true }, true)).toBe(true);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null, closedInLeads: false }, true)).toBe(false);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null }, true)).toBe(false);
  });

  it("el MOM lo documenta", () => {
    const mom = readFileSync(join(process.cwd(), "docs/mom/master-pedidos-v1.md"), "utf8");
    expect(mom).toContain("**Por ahora, solo un día acordado confirma (owner, 28-12-2026).**");
    expect(mom).toContain("| Automática, venta cerrada en Leads | Confirmada | Por llamar |");
    expect(mom).toContain("`GF_CONFIRMS_WITHOUT_DATE = true`");
    expect(mom).toContain("**Venta cerrada en Leads (owner, 10-12-2026).**");
    expect(mom).toContain("`confirmLeadsSalesInGf`");
  });
});

/**
 * Supabase de mentira con filtros: `eq`/`in`/`is` sobre columnas simples filtran las filas; los de JSON (`->>`) se dan por
 * hechos (las filas de la prueba ya son las que pasan). Guarda lo que se inserta.
 */
function tableAdmin(rows: Record<string, any[]>, errors: Record<string, unknown> = {}) {
  const inserts: { table: string; row: any }[] = [];
  const from = (table: string) => {
    let data = [...(rows[table] ?? [])], op = "select";
    const plain = (c: string) => !c.includes("->>");
    const q: any = {
      select: () => q, order: () => q, limit: () => q, not: () => q, neq: () => q,
      eq: (c: string, v: unknown) => { if (plain(c)) data = data.filter((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { if (plain(c)) data = data.filter((r) => v.includes(r[c])); return q; },
      is: (c: string, v: unknown) => { data = data.filter((r) => (r[c] ?? null) === v); return q; },
      insert: (r: any) => { op = "insert"; inserts.push({ table, row: r }); return q; },
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
      then: (resolve: (v: any) => void) => resolve(op === "select" && errors[table] ? { data: null, error: errors[table] } : { data: op === "select" ? data : null, error: null }),
    };
    return q;
  };
  return { admin: { from } as any, inserts };
}

const guide = (order_id: string, guide_code: string) =>
  ({ order_id, guide_code, store_id: "store-1", courier: "gf_courier", delivery_status: "pendiente", returned_at: null, reported_status: "CREATED:TO_CALL" });
const STORES = [{ id: "store-1", gf_courier_enabled: true, gf_courier_api_token_enc: "enc", gf_courier_webhook_secret_enc: null }];

describe("venta de Leads que GF tiene en «Por llamar» → se confirma una vez (gf-reconcile, paso 5)", () => {
  beforeEach(() => { confirmOrder.mockReset(); confirmOrder.mockResolvedValue({ ok: true, data: {} }); });

  it("por ahora no confirma ninguna: la sacaría de «Por llamar» (owner, 28-12-2026)", async () => {
    const { admin, inserts } = tableAdmin({ shipments: [guide("A", "KENKU-A")], order_sales: [{ order_id: "A" }], stores: STORES });
    expect(await confirmLeadsSalesInGf(admin)).toEqual({ candidates: 0, confirmed: 0, errors: [] });
    expect(confirmOrder).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it("confirma solo la venta de Leads que Kapta nunca confirmó", async () => {
    const { admin, inserts } = tableAdmin({
      shipments: [guide("A", "KENKU-A"), guide("B", "KENKU-B"), guide("C", "KENKU-C"), guide("D", "KENKU-D")],
      order_sales: [{ order_id: "A" }, { order_id: "B" }, { order_id: "C" }],
      gf_order_requests: [{ order_id: "B" }], // nació confirmada: GF la volvió a «Por llamar» (un «No contesta»)
      order_events: [{ order_id: "C", kind: "courier_status" }], // Kapta ya la confirmó después
      stores: STORES,
    });
    const r = await confirmLeadsSalesInGf(admin, 20, true);
    expect(r).toEqual({ candidates: 1, confirmed: 1, errors: [] });
    expect(confirmOrder).toHaveBeenCalledTimes(1);
    expect(confirmOrder.mock.calls[0]![1]).toBe("KENKU-A");
    expect(confirmOrder.mock.calls[0]![3]).toBe("Venta cerrada en Leads");
    expect(inserts.find((i) => i.table === "order_events")!.row).toMatchObject({
      order_id: "A", guide_code: "KENKU-A", note: "Confirmado en GF Courier (KENKU-A): sale sin volver a llamar a la clienta.", payload: { gf_confirmed: true } });
  });

  it("si una lectura falla no confirma nada", async () => {
    const { admin } = tableAdmin({ shipments: [guide("A", "KENKU-A")], order_sales: [{ order_id: "A" }], stores: STORES }, { order_sales: { message: "boom" } });
    const r = await confirmLeadsSalesInGf(admin, 20, true);
    expect(r.confirmed).toBe(0);
    expect(r.errors[0]).toContain("boom");
    expect(confirmOrder).not.toHaveBeenCalled();
  });

  it("respeta el tope por pasada y deja el error de GF en el reporte", async () => {
    confirmOrder.mockResolvedValueOnce({ ok: false, status: 409, timedOut: false, error: { code: "X", message: "GF dijo que no" } });
    const { admin } = tableAdmin({
      shipments: [guide("A", "KENKU-A"), guide("B", "KENKU-B"), guide("C", "KENKU-C")],
      order_sales: [{ order_id: "A" }, { order_id: "B" }, { order_id: "C" }], stores: STORES,
    });
    const r = await confirmLeadsSalesInGf(admin, 2, true);
    expect(r).toMatchObject({ candidates: 3, confirmed: 1 });
    expect(r.errors).toEqual(["A (Leads): GF dijo que no"]);
    expect(confirmOrder).toHaveBeenCalledTimes(2);
  });

  it("la pasada de gf-reconcile lo corre", () => {
    const route = readFileSync(join(process.cwd(), "app/api/cron/gf-reconcile/route.ts"), "utf8");
    expect(route).toContain("const leads = await confirmLeadsSalesInGf(admin);");
  });
});
