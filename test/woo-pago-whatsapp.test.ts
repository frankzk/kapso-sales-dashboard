// «Pago por WhatsApp» con el pago validado → «Procesando» en WooCommerce (owner, 13-12-2026, MOM §38.20).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  PAGO_WHATSAPP_PAID_STATES,
  WOO_PROCESSING_KIND,
  isPagoWhatsapp,
  pagoWhatsappAction,
  wooProcessingNote,
} from "@/lib/woo-pago-whatsapp";
import { moveWooOrderToProcessing, wooProcessingOperationId } from "@/lib/woo-pago-whatsapp-server";
import { fakeWooShop } from "./woocommerce-fake-shop";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const ATTRS = [{ name: "kapta_pago_whatsapp", value: "si" }, { name: "kapta_channel", value: "web_formulario" }];
const action = (over: Partial<Parameters<typeof pagoWhatsappAction>[0]> = {}) =>
  pagoWhatsappAction({ attrs: ATTRS, paymentState: "adelanto_validado", wooStatus: "cod-pending", cancelledAt: null, alreadyDone: false, ...over });

describe("cuándo se pasa a «Procesando»", () => {
  it("con la marca y el primer pago validado (adelanto o total), desde «Por confirmar»", () => {
    expect(isPagoWhatsapp(ATTRS)).toBe(true);
    expect(isPagoWhatsapp([{ name: "kapta_pago_whatsapp", value: "Sí" }])).toBe(true);
    expect(isPagoWhatsapp([{ name: "kapta_pago_whatsapp", value: "no" }])).toBe(false);
    expect(isPagoWhatsapp(null)).toBe(false);
    expect([...PAGO_WHATSAPP_PAID_STATES]).toEqual(["adelanto_validado", "diferencia_cargada", "pago_completo"]);
    expect(action()).toBe("procesar");
    expect(action({ paymentState: "pago_completo" })).toBe("procesar");
    expect(action({ paymentState: "diferencia_cargada", wooStatus: "wc-cod-pending" })).toBe("procesar");
  });

  it("no: sin pago validado, sin marca, anulado, ya hecho o en otro estado", () => {
    expect(action({ paymentState: "adelanto_cargado" })).toBeNull();
    expect(action({ paymentState: null })).toBeNull();
    expect(action({ attrs: [{ name: "kapta_channel", value: "web_formulario" }] })).toBeNull();
    expect(action({ cancelledAt: "2026-12-13T10:00:00Z" })).toBeNull();
    expect(action({ alreadyDone: true })).toBeNull();
    expect(action({ wooStatus: "cancelled" })).toBeNull();
    expect(action({ wooStatus: "on-hold" })).toBeNull();
    // Ya en «Procesando» (lo pasó una persona): solo se anota.
    expect(action({ wooStatus: "processing" })).toBe("ya_procesado");
    expect(action({ wooStatus: "completed" })).toBe("ya_procesado");
  });

  it("la nota de la Actividad y una sola clave por pedido", () => {
    expect(wooProcessingNote("adelanto_validado", false)).toBe("Pago por WhatsApp: adelanto validado. Kapta pasó el pedido a «Procesando» en WooCommerce (la tienda manda ahí el Purchase).");
    expect(wooProcessingNote("pago_completo", true)).toBe("Pago por WhatsApp: pago completo validado. El pedido ya estaba en «Procesando» en WooCommerce.");
    const id = "14573dcd-0f44-4103-89e6-53bcebfbaf03";
    expect(wooProcessingOperationId(id)).toBe(wooProcessingOperationId(id));
    expect(wooProcessingOperationId(id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(wooProcessingOperationId(id)).not.toBe(wooProcessingOperationId("22222222-2222-4222-8222-222222222222"));
  });
});

describe("la llamada a WooCommerce: relee y solo pasa desde «Por confirmar»", () => {
  const WOO_ID = 777;
  const setup = (status: string, shop: Parameters<typeof fakeWooShop>[0] = {}) => {
    const s = fakeWooShop({ now: () => new Date("2026-12-13T15:00:00Z"), ...shop });
    s.orders.set(WOO_ID, { id: WOO_ID, status, date_modified_gmt: "2026-12-13T14:00:00", payment_method: "cod" });
    return { shop: s, client: { siteUrl: "https://kenku.pe", consumerKey: "ck_0123456789abcdef0123456789abcdef01234567", consumerSecret: "cs_0123456789abcdef0123456789abcdef01234567", fetchImpl: s.fetchImpl } };
  };

  it("«Por confirmar» → GET y PUT {status: processing}", async () => {
    const { shop, client } = setup("cod-pending");
    const out = await moveWooOrderToProcessing(client, WOO_ID);
    expect(out).toMatchObject({ kind: "processed", confirmedBy: "put" });
    expect(shop.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET /orders/${WOO_ID}`, `PUT /orders/${WOO_ID}`]);
    expect(shop.calls[1]!.body).toEqual({ status: "processing" });
  });

  it("ya en «Procesando»: no llama al PUT", async () => {
    const { shop, client } = setup("processing");
    expect((await moveWooOrderToProcessing(client, WOO_ID)).kind).toBe("already");
    expect(shop.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("anulado en WooCommerce (aunque Kapta no lo sepa): no lo toca", async () => {
    const { shop, client } = setup("cancelled");
    expect(await moveWooOrderToProcessing(client, WOO_ID)).toEqual({ kind: "skipped", status: "cancelled" });
    expect(shop.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("el PUT se aplica pero no contesta: lo confirma releyendo", async () => {
    const { client } = setup("cod-pending", { putAppliesThenTimesOut: true });
    expect(await moveWooOrderToProcessing(client, WOO_ID)).toMatchObject({ kind: "processed", confirmedBy: "reread" });
  });

  it("WooCommerce dice que no: error, se reintenta en la siguiente pasada", async () => {
    const { client } = setup("cod-pending", { failAlways: { [`PUT /orders/${WOO_ID}`]: { status: 400, body: { code: "woocommerce_rest_invalid", message: "no" } } } });
    expect((await moveWooOrderToProcessing(client, WOO_ID)).kind).toBe("error");
  });
});

describe("el cron y la Actividad", () => {
  it("cada 10 minutos, con su ruta", () => {
    const crons = JSON.parse(read("vercel.json")).crons as { path: string; schedule: string }[];
    expect(crons.find((c) => c.path === "/api/cron/woo-pago-whatsapp")?.schedule).toBe("2,12,22,32,42,52 * * * *");
    const route = read("app/api/cron/woo-pago-whatsapp/route.ts");
    expect(route).toContain("internalAuthorized(req)");
    expect(route).toContain("runPagoWhatsappProcessing");
  });

  it("el hecho tiene su nombre en la Actividad", () => {
    expect(WOO_PROCESSING_KIND).toBe("woo_processing_kapta");
    expect(read("components/order-master-shared.tsx")).toContain('woo_processing_kapta: "Procesando en WooCommerce (pago validado)"');
    expect(read("lib/order-timeline-fact.ts")).toContain('woo_processing_kapta: consulta("estado")');
  });
});
