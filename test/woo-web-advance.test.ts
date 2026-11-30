// Adelanto pagado en la web (MOM §38.19, cod-core 0.10.62): el pedido real
// trae las metas `_kapta_adelanto_web*` y entra con un comprobante `adelanto`
// validado; el pedido del adelanto (`KP…-A`, origen `cod-core-adelanto`) no
// entra. Los pedidos tienen la forma de los de la tienda local de Kenku con el
// simulador de Flow (KP200001 y KP200001-A), sin datos personales reales.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isWooOrderIngestible, mapWooOrder, WOO_DEPOSIT_CREATED_VIA, type WooOrder } from "@/lib/woocommerce";
import {
  describeWooWebAdvance,
  registerWooWebAdvance,
  WEB_ADVANCE_BADGE,
  webAdvanceBadgeTitle,
  wooWebAdvance,
} from "@/lib/woo-web-advance";

const STORE = { id: "store-kenku", woo_site_key: "kenkupe" };

const META = [
  { key: "_kapta_adelanto_web", value: "30.00" },
  { key: "_kapta_adelanto_web_flow", value: "900001" },
  { key: "_kapta_adelanto_web_fecha", value: "2026-11-28T15:34:24+00:00" },
];

function wooOrder(over: Partial<WooOrder> = {}): WooOrder {
  return {
    id: 37,
    number: "KP200001",
    status: "cod-pending",
    created_via: "cod-core-form",
    currency: "PEN",
    total: "159.80",
    date_created_gmt: "2026-11-28T15:33:50",
    date_modified_gmt: "2026-11-28T15:34:24",
    payment_method: "cod_adelanto",
    payment_method_title: "Pagar S/ 30.00 ahora y el resto antes de recoger en Shalom",
    billing: { first_name: "María", last_name: "Prueba", phone: "987650001", country: "PE", address_1: "Jr. Las Flores 123", city: "Chachapoyas", state: "AMA" },
    line_items: [{ id: 1, name: "Producto de prueba", quantity: 3, subtotal: "159.80", total: "159.80", sku: "PRUEBA" }],
    meta_data: META,
    ...over,
  } as unknown as WooOrder;
}

describe("el pedido del adelanto no es una venta", () => {
  it("origen cod-core-adelanto: no entra a `orders`, en ningún estado", () => {
    for (const status of ["completed", "processing", "cod-adelanto", "cancelled"]) {
      expect(isWooOrderIngestible({ status, created_via: WOO_DEPOSIT_CREATED_VIA })).toBe(false);
    }
    const child = wooOrder({ id: 38, number: "KP200001-A", status: "cod-adelanto", created_via: "cod-core-adelanto", total: "30.00", meta_data: [] } as Partial<WooOrder>);
    expect(mapWooOrder(child, STORE)).toBeNull();
  });

  it("los demás orígenes siguen como antes", () => {
    expect(isWooOrderIngestible({ status: "cod-pending", created_via: "cod-core-form" })).toBe(true);
    expect(isWooOrderIngestible({ status: "processing", created_via: "checkout" })).toBe(true);
    expect(isWooOrderIngestible({ status: "pending", created_via: "checkout" })).toBe(false);
  });
});

describe("el pedido real", () => {
  it("entra con el total, ni pagado ni contra entrega, y las metas del adelanto en note_attributes", () => {
    const row = mapWooOrder(wooOrder(), STORE)!;
    expect(row).not.toBeNull();
    expect(row.total_amount).toBe(159.8);
    expect(row.financial_status).toBe("pending");
    expect(row.payment_gateway).toBeNull();
    expect(wooWebAdvance(row.raw)).toEqual({ amount: 30, flowRef: "900001", paidAt: "2026-11-28T15:34:24.000Z" });
  });

  it("sin la meta del monto (adelanto sin pagar o pedido de siempre): nada que registrar", () => {
    expect(wooWebAdvance(mapWooOrder(wooOrder({ meta_data: [] } as Partial<WooOrder>), STORE)!.raw)).toBeNull();
    expect(wooWebAdvance({ note_attributes: [{ name: "kapta_adelanto_web", value: "0" }] })).toBeNull();
    expect(wooWebAdvance({ note_attributes: [{ name: "kapta_adelanto_web", value: "abc" }] })).toBeNull();
    expect(wooWebAdvance(null)).toBeNull();
  });

  it("una transacción o una fecha raras no se usan", () => {
    const advance = wooWebAdvance({
      note_attributes: [
        { name: "kapta_adelanto_web", value: "30" },
        { name: "kapta_adelanto_web_flow", value: "1; drop table" },
        { name: "kapta_adelanto_web_fecha", value: "ayer" },
      ],
    });
    expect(advance).toEqual({ amount: 30, flowRef: null, paidAt: null });
    expect(describeWooWebAdvance(advance!)).toBe("Adelanto pagado en la web con Flow · validado por la pasarela");
  });
});

function fakeAdmin(opts: { existing?: { id: string }[]; insertCode?: string } = {}) {
  const inserts: { table: string; row: Record<string, unknown> }[] = [];
  const query: any = {
    select: () => query,
    eq: () => query,
    in: () => query,
    neq: () => query,
    limit: async () => ({ data: opts.existing ?? [], error: null }),
  };
  const from = (table: string) => ({
    ...query,
    insert: async (row: Record<string, unknown>) => {
      if (table === "order_payments" && opts.insertCode) return { error: { code: opts.insertCode, message: "duplicado" } };
      inserts.push({ table, row });
      return { error: null };
    },
  });
  return { admin: { from } as any, inserts };
}

describe("registerWooWebAdvance", () => {
  const raw = mapWooOrder(wooOrder(), STORE)!.raw;
  const now = new Date("2026-11-28T15:35:00Z");

  it("registra un adelanto validado por la pasarela y lo deja en la Actividad", async () => {
    const { admin, inserts } = fakeAdmin();
    expect(await registerWooWebAdvance(admin, "store-kenku", "order-1", raw, now)).toBe("registrado");
    const pago = inserts.find((i) => i.table === "order_payments")!.row;
    expect(pago).toMatchObject({
      store_id: "store-kenku",
      order_id: "order-1",
      kind: "adelanto",
      amount: 30,
      operation_number: "900001",
      paid_at: "2026-11-28T15:34:24.000Z",
      validation_status: "validado",
      validated_at: "2026-11-28T15:35:00.000Z",
    });
    const evento = inserts.find((i) => i.table === "order_events")!.row;
    expect(evento).toMatchObject({ kind: "payment", source: "system", new_status: "validado" });
  });

  it("si el pedido ya tiene un primer pago vivo, no agrega otro", async () => {
    const { admin, inserts } = fakeAdmin({ existing: [{ id: "yape-1" }] });
    expect(await registerWooWebAdvance(admin, "store-kenku", "order-1", raw, now)).toBe("ya_tenia_pago");
    expect(inserts).toHaveLength(0);
  });

  it("dos entradas a la vez: el índice único deja una sola", async () => {
    const { admin, inserts } = fakeAdmin({ insertCode: "23505" });
    expect(await registerWooWebAdvance(admin, "store-kenku", "order-1", raw, now)).toBe("ya_tenia_pago");
    expect(inserts).toHaveLength(0);
  });

  it("sin adelanto no toca la base", async () => {
    const { admin, inserts } = fakeAdmin();
    expect(await registerWooWebAdvance(admin, "store-kenku", "order-1", { note_attributes: [] }, now)).toBe("sin_adelanto");
    expect(inserts).toHaveLength(0);
  });
});

describe("la entrada y el MOM", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("el webhook y la sincronización registran el adelanto antes de la fila del Master", () => {
    const ingest = read("lib/ingest.ts");
    expect(ingest.match(/registerWooWebAdvance\(/g)?.length).toBe(2);
  });

  it("el MOM documenta la regla", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    expect(mom).toContain("### 38.19 Adelanto pagado en la web");
    expect(mom).toContain("`cod-core-adelanto`");
    expect(mom).toContain("`kapta_adelanto_web`");
    expect(mom).toContain("**«Adelanto por web»**");
    expect(mom).toContain("`order_master.web_advance_amount` (0360)");
  });
});

describe("la chapa «Adelanto por web» del Master (0360)", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("dice qué es y, en el tooltip, cuánto y por dónde", () => {
    expect(WEB_ADVANCE_BADGE).toBe("Adelanto por web");
    expect(webAdvanceBadgeTitle(30)).toBe("Pagó S/ 30.00 de adelanto en la web con Flow (validado por la pasarela)");
  });

  it("el recálculo escribe el monto del payload; sin adelanto web, null", () => {
    const master = read("lib/order-master.ts");
    expect(master).toContain("web_advance_amount: wooWebAdvance(order.raw)?.amount ?? null");
    // Lo que escribe para el pedido de ejemplo y para uno de siempre.
    expect(wooWebAdvance(mapWooOrder(wooOrder(), STORE)!.raw)?.amount ?? null).toBe(30);
    expect(wooWebAdvance(mapWooOrder(wooOrder({ meta_data: [] } as Partial<WooOrder>), STORE)!.raw)?.amount ?? null).toBeNull();
  });

  it("el listado trae la columna y la tabla pinta la chapa en `info`, al lado de «Pagado por web»", () => {
    expect(read("lib/orders-master-access.ts")).toMatch(/MASTER_PAYMENT_COLUMNS = \[[^\]]*"web_advance_amount"/);
    const table = read("components/orders-master.tsx").replace(/\s+/g, " ");
    expect(table).toContain('<Badge tone="info" title={webAdvanceBadgeTitle(Number(r.web_advance_amount))}> {WEB_ADVANCE_BADGE} </Badge>');
    expect(table.indexOf("Pagado por web")).toBeLessThan(table.indexOf("{WEB_ADVANCE_BADGE}"));
  });

  it("la migración agrega la columna y rellena solo desde el 28-11-2026", () => {
    const sql = read("db/migrations/0360_order_master_web_advance.sql");
    expect(sql).toContain("alter table order_master add column if not exists web_advance_amount numeric(10, 2);");
    expect(sql).toContain("o.created_at >= '2026-11-28'");
    expect(sql).toContain("'kapta_adelanto_web'");
  });
});
