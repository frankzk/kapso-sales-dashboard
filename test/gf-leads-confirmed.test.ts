// La venta que cerró una vendedora en Leads entra a GF como confirmada (owner, 10-12-2026: «algo que cierre en Leads Tania
// Millones o Rosario Millones Albornoz o cualquiera de ellas debería entrar directamente como confirmado a GF Courier»).
// La guía automática de esa venta lleva `confirmed: true` y GF no la pone en «Por llamar». Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const createOrder = vi.fn();
vi.mock("@/lib/gf-courier", async (orig) => ({ ...(await orig<typeof import("@/lib/gf-courier")>()), gfCourier: { createOrder } }));
vi.mock("@/lib/crypto", () => ({ decryptOrNull: (v: string | null) => (v ? "tok" : null) }));
vi.mock("@/lib/env", () => ({ env: { gfCourierWriteEnabled: () => true } }));
vi.mock("@/lib/salida-activa-server", () => ({ SALIDA_ACTIVA_COLUMNS: "id", withLastCourierChange: async (_a: unknown, _o: string, rows: unknown[]) => rows }));
vi.mock("@/lib/route-output-fill", () => ({ writeCourierGuide: vi.fn(async () => ({ id: "ship-1" })) }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: async () => undefined }));

const { createGfGuideFor } = await import("@/lib/gf-courier-guide");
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

describe("venta cerrada en Leads → «Confirmado» en GF (owner, 10-12-2026)", () => {
  beforeEach(() => { createOrder.mockReset(); createOrder.mockResolvedValue(CREATED); });

  it("la guía automática de una venta de vendedora nace confirmada", async () => {
    const r = await createGfGuideFor(ORDER, { userId: null }, fakeAdmin({ data: [{ order_id: ORDER }], error: null }));
    expect(r).toMatchObject({ ok: true, trackingId: "KENKU-KP900003" });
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

  it("la regla pura: persona, día acordado o venta en Leads", () => {
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null, closedInLeads: true })).toBe(true);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null, closedInLeads: false })).toBe(false);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null })).toBe(false);
  });

  it("el MOM lo documenta", () => {
    const mom = readFileSync(join(process.cwd(), "docs/mom/master-pedidos-v1.md"), "utf8");
    expect(mom).toContain("**Venta cerrada en Leads (owner, 10-12-2026).**");
  });
});
