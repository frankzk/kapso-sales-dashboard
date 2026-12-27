// CPA por producto (owner, 06-12-2026; MOM §17.8). «¿Cómo sacamos CPA por
// producto? para saber qué escalar» y la regla: CPA ÷ ticket debajo de 16 %,
// escalo; más de 19 %, reduzco; si no, mantengo.

import { describe, expect, it } from "vitest";
import type { WebAdOrder } from "@/lib/cod-cart-attribution";
import type { ClosingChannelKey } from "@/lib/closing-channel";
import type { OriginSalesResult } from "@/lib/consolidado-origen";
import type { AdMeta } from "@/lib/meta-ads";
import type { CpaStoreInput } from "@/lib/periodo-cpa";
import {
  PENDING_MIN_ORDERS,
  REDUCE_ABOVE,
  SCALE_BELOW,
  signalOf,
  attributedOrders,
  campaignAssigned,
  productCpa,
  productCpaResult,
  ordersWithoutPeriodLead,
  type AttributedOrder,
  type CampaignProductConfirmation,
  type OrderLeadAd,
  type ProductCpaInputs,
} from "@/lib/producto-cpa";
import type { OrderLineItem, OrderRow } from "@/lib/types";

const STORE = "kenku-pe";
// Campañas y anuncios con ids de Meta de verdad (15+ dígitos): los UTM se leen por eso.
const CAMP_ACEITE = "120200000000000001";
const CAMP_RALPHA = "120200000000000002";
const CAMP_SUELTA = "120200000000000003";
const AD_ACEITE_1 = "120210000000000001";
const AD_ACEITE_2 = "120210000000000002";
const AD_RALPHA = "120210000000000003";
const AD_B12 = "120210000000000004";
const AD_SUELTO = "120210000000000005";

const ad = (campaignId: string, campaignName: string, over: Partial<AdMeta> = {}): AdMeta => ({
  accountId: "act_1",
  campaignId,
  campaignName,
  objective: null,
  adsetId: null,
  adsetName: null,
  adName: null,
  status: "ACTIVE",
  fetchedAt: null,
  promotedProductName: null,
  promotedSkus: [],
  promotedProductUpdatedAt: null,
  ...over,
});

const ADS: Record<string, AdMeta> = {
  [AD_ACEITE_1]: ad(CAMP_ACEITE, "CBO Aceite"),
  [AD_ACEITE_2]: ad(CAMP_ACEITE, "CBO Aceite"),
  [AD_RALPHA]: ad(CAMP_RALPHA, "CBO R-alpha"),
  // El conjunto «b12» dentro de «CBO R-alpha»: su producto va en el anuncio.
  [AD_B12]: ad(CAMP_RALPHA, "CBO R-alpha", { promotedProductName: "Vitamina B12", promotedSkus: ["B12-60"] }),
  [AD_SUELTO]: ad(CAMP_SUELTA, "Prueba creativos"),
};

const ACEITE: OrderLineItem = { title: "Aceite de Comino Negro", quantity: 1, sku: "ACE-1", product_id: "11", variant_id: "111", price: 200 };
const RALPHA: OrderLineItem = { title: "R-alfa Lipoico", quantity: 1, sku: "RAL-1", product_id: "22", variant_id: "221", price: 180 };
const B12: OrderLineItem = { title: "Vitamina B12", quantity: 1, sku: "B12-60", product_id: "33", variant_id: "331", price: 160 };

let seq = 0;
/** Un pedido de Lima a mediodía del día dado (17:00 UTC). */
const order = (date: string, lines: OrderLineItem[], over: Partial<OrderRow> = {}): OrderRow => ({
  id: `o${++seq}`,
  store_id: STORE,
  shopify_order_id: `s${seq}`,
  name: null,
  created_at: `${date}T17:00:00.000Z`,
  processed_at: null,
  updated_at: null,
  total_amount: lines.reduce((n, l) => n + (l.price ?? 0) * l.quantity, 0),
  currency: "PEN",
  financial_status: null,
  cancelled_at: null,
  total_refunded: 0,
  tags: [],
  discount_codes: [],
  promo_applied: false,
  stock_por_validar: false,
  shipping_mode: "standard" as OrderRow["shipping_mode"],
  kapso_conversation_id: null,
  line_items: lines,
  ...over,
});

const cpaInput = (spend: CpaStoreInput["spend"], over: Partial<CpaStoreInput> = {}): CpaStoreInput => ({
  storeId: STORE,
  currency: "PEN",
  sync: { storeId: STORE, lastRunAt: "2026-12-06T10:15:00.000Z", status: "ok", error: null },
  sales: { from: "2026-12-01", to: "2026-12-06" },
  window: { from: "2026-12-01", to: "2026-12-05" },
  spend,
  ...over,
});

const confirmed = (campaignId: string, productName: string, skus: string[] = []): CampaignProductConfirmation => ({
  storeId: STORE,
  campaignId,
  productName,
  skus,
  confirmedAt: "2026-12-06T15:00:00.000Z",
});

const attributed = (o: OrderRow, campaignId: string | null, adId: string | null = null): AttributedOrder => ({
  storeId: STORE,
  adId,
  campaignId,
  order: o,
});

const run = (over: Partial<ProductCpaInputs>) =>
  productCpa({
    stores: [{ id: STORE, currency: "PEN", timezone: "America/Lima" }],
    cpa: [cpaInput([])],
    ads: ADS,
    confirmations: [],
    orders: [],
    attributed: [],
    ...over,
  });

const repeat = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

describe("productCpa: el reparto del gasto", () => {
  it("la campaña confirmada lleva su gasto a su producto; CPA ÷ ticket = gasto ÷ ventas", () => {
    const orders = repeat(10, () => order("2026-12-02", [ACEITE])); // 10 × S/ 200
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 200 },
        { adId: AD_ACEITE_2, currency: "PEN", spend: 100 },
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders,
    });
    const [row] = out.stores[0]!.rows;
    expect(row).toMatchObject({
      title: "Aceite de Comino Negro",
      spend: 300,
      orders: 10,
      revenue: 2000,
      ticket: 200,
      cpa: 30,
      ratio: 0.15,
      signal: "escalar",
      campaigns: 1,
      ads: 0,
      unsold: false,
    });
    expect(out.stores[0]).toMatchObject({ spend: 300, assignedSpend: 300 });
  });

  it("16 % justo ya no es «escalar»: se mantiene", () => {
    const out = run({
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend: 320 }])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: repeat(10, () => order("2026-12-02", [ACEITE])),
    });
    expect(out.stores[0]!.rows[0]!.ratio).toBe(SCALE_BELOW);
    expect(out.stores[0]!.rows[0]!.signal).toBe("mantener");
  });

  it("más de 19 % es «reducir»; 19 % justo todavía se mantiene", () => {
    const at = (spend: number) =>
      run({
        cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend }])],
        confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
        orders: repeat(10, () => order("2026-12-02", [ACEITE])), // S/ 2,000
      }).stores[0]!.rows[0]!;
    expect(at(380)).toMatchObject({ ratio: REDUCE_ABOVE, signal: "mantener" });
    expect(at(382)).toMatchObject({ ratio: 0.191, signal: "reducir" });
    expect(at(600)).toMatchObject({ ratio: 0.3, signal: "reducir" });
  });

  it("signalOf: la regla del owner", () => {
    expect([0, 0.1599, 0.16, 0.19, 0.1901, 0.5].map(signalOf)).toEqual([
      "escalar",
      "escalar",
      "mantener",
      "mantener",
      "reducir",
      "reducir",
    ]);
  });

  it("el producto puesto en el anuncio manda sobre la campaña (el «b12» dentro de «CBO R-alpha»)", () => {
    const out = run({
      cpa: [cpaInput([
        { adId: AD_RALPHA, currency: "PEN", spend: 100 },
        { adId: AD_B12, currency: "PEN", spend: 40 },
      ])],
      confirmations: [confirmed(CAMP_RALPHA, "R-alfa Lipoico")],
      orders: [order("2026-12-02", [RALPHA]), order("2026-12-03", [B12])],
    });
    const rows = out.stores[0]!.rows;
    expect(rows.map((r) => [r.title, r.spend, r.campaigns, r.ads])).toEqual([
      ["R-alfa Lipoico", 100, 1, 0],
      ["Vitamina B12", 40, 0, 1],
    ]);
    const camp = out.stores[0]!.campaigns.find((c) => c.campaignId === CAMP_RALPHA)!;
    expect(camp).toMatchObject({ spend: 140, adLevelSpend: 40 });
  });

  it("el gasto sin producto no se reparte: queda fuera de las filas y se dice cuánto es", () => {
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 300 },
        { adId: AD_SUELTO, currency: "PEN", spend: 50 },
        { adId: "999999999999999999", currency: "PEN", spend: 25 }, // anuncio que no está en meta_ads
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: [order("2026-12-02", [ACEITE])],
    });
    expect(out.stores[0]).toMatchObject({ spend: 375, assignedSpend: 300 });
    expect(out.stores[0]!.rows).toHaveLength(1);
  });

  it("sin confirmar nada no hay filas: la sugerencia no cuenta hasta que alguien la confirma", () => {
    const orders = repeat(12, () => order("2026-12-02", [ACEITE]));
    const out = run({
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend: 300 }])],
      orders,
      attributed: orders.map((o) => attributed(o, CAMP_ACEITE)),
    });
    expect(out.stores[0]!.rows).toEqual([]);
    expect(out.stores[0]!.assignedSpend).toBe(0);
    expect(out.stores[0]!.campaigns[0]!.suggested).toBe(true);
  });

  it("los dólares pasan a soles a 3.50", () => {
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "USD", spend: 40 },
        { adId: AD_ACEITE_2, currency: "PEN", spend: 50 },
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: [order("2026-12-02", [ACEITE])],
    });
    expect(out.stores[0]!.rows[0]!.spend).toBe(190);
    expect(out.stores[0]!.spend).toBe(190);
  });

  it("otra moneda no se suma y se avisa", () => {
    const out = run({
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "COP", spend: 50000 }])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: [order("2026-12-02", [ACEITE])],
    });
    expect(out.stores[0]!.rows[0]!.spend).toBe(0);
    expect(out.stores[0]!.unknownCurrencies).toEqual(["COP"]);
  });
});

describe("productCpa: los pedidos y las ventas", () => {
  const spend = [{ adId: AD_ACEITE_1, currency: "PEN", spend: 100 }];
  const conf = [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")];

  it("solo los días con el gasto completo, en el día de Lima", () => {
    const out = run({
      cpa: [cpaInput(spend)],
      confirmations: conf,
      orders: [
        order("2026-12-05", [ACEITE]),
        // 6 de diciembre: hay ventas pero aún no el gasto de ese día.
        order("2026-12-06", [ACEITE]),
        // 04:30 UTC del 6 son las 23:30 del 5 en Lima: cuenta.
        order("2026-12-05", [ACEITE], { created_at: "2026-12-06T04:30:00.000Z" }),
        // 03:00 UTC del 1 son las 22:00 del 30 de noviembre en Lima: fuera.
        order("2026-12-01", [ACEITE], { created_at: "2026-12-01T03:00:00.000Z" }),
      ],
    });
    expect(out.stores[0]!.rows[0]!.orders).toBe(2);
    expect(out.stores[0]!.cut).toBe(true);
  });

  it("sin cancelados; las ventas son el neto (total − reembolso)", () => {
    const out = run({
      cpa: [cpaInput(spend)],
      confirmations: conf,
      orders: [
        order("2026-12-02", [ACEITE], { total_refunded: 50 }),
        order("2026-12-02", [ACEITE], { cancelled_at: "2026-12-02T20:00:00.000Z" }),
      ],
    });
    expect(out.stores[0]!.rows[0]).toMatchObject({ orders: 1, revenue: 150, ticket: 150, cpa: 100 });
  });

  it("un pedido con dos productos reparte su neto por el valor de sus líneas", () => {
    // S/ 200 de aceite + S/ 180 de R-alfa, con S/ 38 de descuento: neto S/ 342.
    const both = order("2026-12-02", [ACEITE, RALPHA], { total_amount: 342 });
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 30 },
        { adId: AD_RALPHA, currency: "PEN", spend: 30 },
      ])],
      confirmations: [...conf, confirmed(CAMP_RALPHA, "R-alfa Lipoico")],
      orders: [both],
    });
    const byTitle = Object.fromEntries(out.stores[0]!.rows.map((r) => [r.title, r]));
    expect(byTitle["Aceite de Comino Negro"]).toMatchObject({ orders: 1, revenue: 180 });
    expect(byTitle["R-alfa Lipoico"]).toMatchObject({ orders: 1, revenue: 162 });
  });

  it("un regalo (línea a S/ 0) no cuenta como pedido de ese producto", () => {
    const gift: OrderLineItem = { ...RALPHA, price: 0 };
    const sinPrecio: OrderLineItem = { ...RALPHA, price: null };
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 60 },
        { adId: AD_RALPHA, currency: "PEN", spend: 30 },
      ])],
      confirmations: [...conf, confirmed(CAMP_RALPHA, "R-alfa Lipoico")],
      orders: [
        order("2026-12-02", [ACEITE, gift]), // aceite con R-alfa de regalo
        order("2026-12-02", [ACEITE, gift]),
        order("2026-12-03", [RALPHA]),
        // Sin precio no se sabe si es regalo: cuenta, con S/ 0 de ventas.
        order("2026-12-03", [ACEITE, sinPrecio]),
        // Un pedido entero a S/ 0 (cortesía): cuenta para todos sus productos.
        order("2026-12-04", [{ ...ACEITE, price: 0 }]),
      ],
    });
    const byTitle = Object.fromEntries(out.stores[0]!.rows.map((r) => [r.title, r]));
    expect(byTitle["Aceite de Comino Negro"]).toMatchObject({ orders: 4, revenue: 600, cpa: 15, ticket: 150 });
    expect(byTitle["R-alfa Lipoico"]).toMatchObject({ orders: 2, revenue: 180, cpa: 15 });
  });

  it("las variantes con SKU distinto son el mismo producto", () => {
    const grande: OrderLineItem = { ...ACEITE, sku: "ACE-2", variant_id: "112", variant_title: "250 ml", price: 300 };
    const out = run({
      cpa: [cpaInput(spend)],
      confirmations: conf,
      orders: [order("2026-12-02", [ACEITE]), order("2026-12-03", [grande])],
    });
    expect(out.stores[0]!.rows).toHaveLength(1);
    expect(out.stores[0]!.rows[0]).toMatchObject({ orders: 2, revenue: 500 });
  });

  it("el SKU confirmado manda sobre el nombre", () => {
    const out = run({
      cpa: [cpaInput(spend)],
      confirmations: [confirmed(CAMP_ACEITE, "Otro nombre cualquiera", ["RAL-1"])],
      orders: [order("2026-12-02", [ACEITE]), order("2026-12-02", [RALPHA])],
    });
    expect(out.stores[0]!.rows[0]!.title).toBe("R-alfa Lipoico");
  });

  it("un producto confirmado que no se vendió sale con su gasto y sin pedidos", () => {
    const out = run({
      cpa: [cpaInput(spend)],
      confirmations: [confirmed(CAMP_ACEITE, "Colágeno Marino")],
      orders: [order("2026-12-02", [RALPHA])],
    });
    expect(out.stores[0]!.rows[0]).toMatchObject({
      title: "Colágeno Marino",
      spend: 100,
      orders: 0,
      cpa: null,
      ratio: null,
      signal: null,
      unsold: true,
    });
  });

  it("el CPA atribuido solo cuenta los pedidos de sus anuncios que llevan el producto", () => {
    const fromAd = repeat(3, () => order("2026-12-02", [ACEITE]));
    const crossSell = order("2026-12-02", [RALPHA]); // llegó por el anuncio del aceite pero compró otra cosa
    const organic = repeat(2, () => order("2026-12-03", [ACEITE]));
    const out = run({
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend: 150 }])],
      confirmations: conf,
      orders: [...fromAd, crossSell, ...organic],
      attributed: [...fromAd.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)), attributed(crossSell, CAMP_ACEITE, AD_ACEITE_1)],
    });
    expect(out.stores[0]!.rows[0]).toMatchObject({ orders: 5, cpa: 30, attributedOrders: 3, attributedCpa: 50 });
  });
});

describe("productCpa: la sugerencia de cada campaña", () => {
  const spend = [{ adId: AD_ACEITE_1, currency: "PEN", spend: 300 }];
  const withOrders = (good: number, other: number) => {
    const orders = [...repeat(good, () => order("2026-12-02", [ACEITE])), ...repeat(other, () => order("2026-12-02", [RALPHA]))];
    return { orders, attributed: orders.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)) };
  };

  it("con 10 pedidos y el mismo producto en el 80 %, la sugiere", () => {
    const out = run({ cpa: [cpaInput(spend)], ...withOrders(8, 2) });
    expect(out.stores[0]!.campaigns[0]).toMatchObject({
      campaignId: CAMP_ACEITE,
      campaignName: "CBO Aceite",
      attributedOrders: 10,
      suggested: true,
      leader: { productName: "Aceite de Comino Negro", skus: ["ACE-1"], orders: 8, share: 0.8 },
    });
  });

  it("con 9 pedidos no: muy pocos para decir", () => {
    const out = run({ cpa: [cpaInput(spend)], ...withOrders(9, 0) });
    expect(out.stores[0]!.campaigns[0]).toMatchObject({ attributedOrders: 9, suggested: false });
    expect(out.stores[0]!.campaigns[0]!.leader?.share).toBe(1);
  });

  it("con el producto en menos del 80 % no: la campaña vende de todo", () => {
    const out = run({ cpa: [cpaInput(spend)], ...withOrders(7, 3) });
    expect(out.stores[0]!.campaigns[0]).toMatchObject({ suggested: false, leader: { share: 0.7 } });
  });

  it("el regalo que va en todos los pedidos no se vuelve el producto de la campaña", () => {
    // «CBO Hemocalm» salía con «Acondicionador» al 100 %: el regalo de cada pedido.
    const gift: OrderLineItem = { ...B12, price: 0 };
    const orders = repeat(10, () => order("2026-12-02", [ACEITE, gift]));
    const out = run({ cpa: [cpaInput(spend)], orders, attributed: orders.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)) });
    expect(out.stores[0]!.campaigns[0]).toMatchObject({
      suggested: true,
      leader: { productName: "Aceite de Comino Negro", orders: 10, share: 1 },
    });
    expect(out.stores[0]!.choices.map((c) => c.productName)).toEqual(["Aceite de Comino Negro"]);
  });

  it("la fila avisa del gasto de campañas sin confirmar que parecen de su producto", () => {
    // «Óxido Nítrico»: S/ 121 en anuncios, pero su CBO (7 pedidos) aún sin confirmar.
    const viaSuelta = repeat(5, () => order("2026-12-02", [ACEITE]));
    const viaMixta = [order("2026-12-02", [ACEITE]), order("2026-12-02", [RALPHA])];
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 100 },
        { adId: AD_SUELTO, currency: "PEN", spend: 80 },
        { adId: AD_RALPHA, currency: "PEN", spend: 40 }, // 50 % aceite: no avisa
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: [...viaSuelta, ...viaMixta],
      attributed: [
        ...viaSuelta.map((o) => attributed(o, CAMP_SUELTA, AD_SUELTO)),
        ...viaMixta.map((o) => attributed(o, CAMP_RALPHA, AD_RALPHA)),
      ],
    });
    // 6 pedidos de aceite (S/ 1,200): 100 ÷ 1,200 = 8.3 %; aun con los 80, 15 %: sigue «escalar».
    expect(out.stores[0]!.rows[0]).toMatchObject({
      spend: 100,
      pendingSpend: 80,
      pendingCampaigns: 1,
      signal: "escalar",
      undecided: false,
    });
    expect(out.stores[0]!.campaigns.find((c) => c.campaignId === CAMP_SUELTA)!.suggested).toBe(false); // 5 < 10
  });

  it("si el gasto sin confirmar puede cambiar la decisión, no se da: primero se confirma", () => {
    // «Cayenne» antes de confirmar: 6.4 % con lo de sus anuncios, 24.3 % con todo.
    const viaSuelta = repeat(5, () => order("2026-12-02", [ACEITE])); // S/ 1,000
    const keep = (spendSuelta: number, spendAceite: number) =>
      run({
        cpa: [cpaInput([
          { adId: AD_ACEITE_1, currency: "PEN", spend: spendAceite },
          { adId: AD_SUELTO, currency: "PEN", spend: spendSuelta },
        ])],
        confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
        orders: viaSuelta,
        attributed: viaSuelta.map((o) => attributed(o, CAMP_SUELTA, AD_SUELTO)),
      }).stores[0]!.rows[0]!;
    // 50 ÷ 1,000 = 5 % («escalar»), pero (50 + 150) ÷ 1,000 = 20 % («reducir»).
    expect(keep(150, 50)).toMatchObject({ ratio: 0.05, signal: null, undecided: true });
    // 17 % («mantener»), pero con todo 32 % («reducir»): tampoco se da.
    expect(keep(150, 170)).toMatchObject({ ratio: 0.17, signal: null, undecided: true });
    // 17 % y con todo 18 %: sigue «mantener».
    expect(keep(10, 170)).toMatchObject({ ratio: 0.17, signal: "mantener", undecided: false });
    // Ya en más de 19 %: más gasto solo lo sube, así que «reducir» se da igual.
    expect(keep(150, 200)).toMatchObject({ ratio: 0.2, signal: "reducir", undecided: false });
  });

  it("con menos de 5 pedidos la campaña sin confirmar no hace avisar a la fila", () => {
    // «CBO GLP-1 Activate»: 2 pedidos con champú no dicen que la campaña sea del champú.
    const two = repeat(PENDING_MIN_ORDERS - 1, () => order("2026-12-02", [ACEITE]));
    const out = run({
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 100 },
        { adId: AD_SUELTO, currency: "PEN", spend: 80 },
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: two,
      attributed: two.map((o) => attributed(o, CAMP_SUELTA, AD_SUELTO)),
    });
    expect(out.stores[0]!.rows[0]).toMatchObject({ pendingSpend: 0, pendingCampaigns: 0 });
  });

  it("una campaña ya confirmada no se vuelve a sugerir", () => {
    const out = run({ cpa: [cpaInput(spend)], confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")], ...withOrders(10, 0) });
    expect(out.stores[0]!.campaigns[0]).toMatchObject({
      suggested: false,
      confirmed: { productName: "Aceite de Comino Negro", skus: [] },
    });
  });

  it("los productos para elegir a mano: los vendidos, de más a menos pedidos", () => {
    const out = run({ cpa: [cpaInput(spend)], ...withOrders(3, 5) });
    expect(out.stores[0]!.choices.map((c) => [c.productName, c.orders])).toEqual([
      ["R-alfa Lipoico", 5],
      ["Aceite de Comino Negro", 3],
    ]);
  });
});

describe("productCpa: qué tiendas entran", () => {
  it("solo las que tienen el CPA del periodo en «ok»", () => {
    const out = run({
      cpa: [
        cpaInput([], { storeId: "sin-meta", sync: null }),
        cpaInput([], { storeId: "fallo", sync: { storeId: "fallo", lastRunAt: "2026-12-06T10:15:00.000Z", status: "error", error: "x" } }),
        cpaInput([], { storeId: "hoy", window: null }),
        cpaInput([]),
      ],
    });
    expect(out.stores.map((s) => s.storeId)).toEqual([STORE]);
  });

  it("sin la 0370 lo dice: solo cuenta el producto puesto en cada anuncio", () => {
    const out = run({
      cpa: [cpaInput([{ adId: AD_B12, currency: "PEN", spend: 40 }])],
      confirmations: null,
      orders: [order("2026-12-02", [B12])],
    });
    expect(out.confirmationsMissing).toBe(true);
    expect(out.stores[0]!.rows.map((r) => r.title)).toEqual(["Vitamina B12"]);
  });
});

describe("attributedOrders", () => {
  const utm = (over: Partial<WebAdOrder["utm"]>): WebAdOrder["utm"] => ({
    utmId: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    utmTerm: null,
    ...over,
  });

  it("junta los pedidos de leads y los de la web, sin repetir", () => {
    const a = order("2026-12-02", [ACEITE]);
    const b = order("2026-12-02", [ACEITE]);
    const out = attributedOrders(
      [{ ad_id: AD_ACEITE_1, order_id: a.id! }, { ad_id: AD_ACEITE_2, order_id: null }],
      [a],
      [
        { order: a, utm: utm({ utmId: CAMP_ACEITE }) }, // el mismo pedido: ya vino por su lead
        { order: b, utm: utm({ utmId: CAMP_ACEITE, utmContent: `KC ACEITE---${AD_ACEITE_2}` }) },
      ],
      ADS,
    );
    expect(out.map((x) => [x.order.id, x.adId, x.campaignId])).toEqual([
      [a.id, AD_ACEITE_1, CAMP_ACEITE],
      [b.id, AD_ACEITE_2, CAMP_ACEITE],
    ]);
  });

  it("un pedido web sin anuncio conocido toma su campaña; sin campaña conocida, no entra", () => {
    const a = order("2026-12-02", [ACEITE]);
    const b = order("2026-12-02", [ACEITE]);
    const out = attributedOrders(
      [],
      [],
      [
        { order: a, utm: utm({ utmId: CAMP_RALPHA }) },
        { order: b, utm: utm({ utmId: "120299999999999999", utmSource: "tiktok" }) },
      ],
      ADS,
    );
    expect(out.map((x) => [x.order.id, x.adId, x.campaignId])).toEqual([[a.id, null, CAMP_RALPHA]]);
  });

  describe("el anuncio por su nombre dentro de su campaña (owner, 18-12-2026, «CBO KC ETHIOPIAN 0211 CINCO»)", () => {
    // Kenku manda el NOMBRE del anuncio en `utm_medium` y la campaña en `utm_id`; el id del anuncio no viaja.
    const CINCO = "120247827034460658";
    const CINCO_COPIA = "120248551998360658";
    const PAUSADO = "120247827034460699";
    const ads: Record<string, AdMeta> = {
      [CINCO]: ad(CAMP_ACEITE, "CBO Ethiopian | 0903", { adName: "CBO KC ETHIOPIAN 0211 CINCO" }),
      [CINCO_COPIA]: ad(CAMP_ACEITE, "CBO Ethiopian | 0903", { adName: "CBO KC ETHIOPIAN 0211 CINCO — Cópia" }),
    };
    const catalog = [
      { adId: CINCO, adsetId: null, campaignId: CAMP_ACEITE, adName: "CBO KC ETHIOPIAN 0211 CINCO" },
      { adId: CINCO_COPIA, adsetId: null, campaignId: CAMP_ACEITE, adName: "CBO KC ETHIOPIAN 0211 CINCO — Cópia" },
      { adId: PAUSADO, adsetId: null, campaignId: CAMP_ACEITE, adName: "KC ETHIOPIAN 3107 (28)" },
    ];
    const web = (medium: string) => ({ order: order("2026-12-02", [ACEITE]), utm: utm({ utmId: CAMP_ACEITE, utmMedium: medium }) });

    it("el nombre en `utm_medium` le da el pedido a ese anuncio, no solo a la campaña", () => {
      const a = web("CBO+KC+ETHIOPIAN+0211+CINCO");
      const b = web("CBO KC ETHIOPIAN 0211 CINCO — Cópia");
      const out = attributedOrders([], [], [a, b], ads, catalog);
      expect(out.map((x) => [x.order.id, x.adId, x.campaignId])).toEqual([
        [a.order.id, CINCO, CAMP_ACEITE],
        [b.order.id, CINCO_COPIA, CAMP_ACEITE],
      ]);
    });

    it("sin el catálogo, el nombre se busca entre los anuncios que ya conoce", () => {
      const a = web("CBO KC ETHIOPIAN 0211 CINCO");
      expect(attributedOrders([], [], [a], ads).map((x) => x.adId)).toEqual([CINCO]);
    });

    it("un nombre que en su campaña llevan dos anuncios se queda en la campaña", () => {
      const dos = [...catalog, { adId: "120247827034460700", adsetId: null, campaignId: CAMP_ACEITE, adName: "CBO KC ETHIOPIAN 0211 CINCO" }];
      const a = web("CBO KC ETHIOPIAN 0211 CINCO");
      expect(attributedOrders([], [], [a], ads, dos).map((x) => [x.adId, x.campaignId])).toEqual([[null, CAMP_ACEITE]]);
    });

    it("un anuncio que no gastó ni trajo leads en el periodo deja el pedido en su campaña", () => {
      const a = web("KC ETHIOPIAN 3107 (28)");
      expect(attributedOrders([], [], [a], ads, catalog).map((x) => [x.adId, x.campaignId])).toEqual([[null, CAMP_ACEITE]]);
    });

    it("el nombre de una campaña que no gastó no entra, como antes", () => {
      const fuera = [{ adId: "120299999999999998", adsetId: null, campaignId: "120299999999999999", adName: "KC FUERA" }];
      const a = { order: order("2026-12-02", [ACEITE]), utm: utm({ utmId: "120299999999999999", utmMedium: "KC FUERA" }) };
      expect(attributedOrders([], [], [a], ads, fuera)).toEqual([]);
    });
  });
});

describe("productCpaResult", () => {
  const origin: OriginSalesResult = {
    status: "ok",
    rows: [],
    prevRows: null,
    plan: { windows: [], multiStore: false } as unknown as Extract<OriginSalesResult, { status: "ok" }>["plan"],
  };
  const base = {
    cpa: { status: "ok" as const, inputs: [cpaInput([{ adId: AD_B12, currency: "PEN", spend: 40 }])] },
    origin,
    orders: [order("2026-12-02", [B12])],
    confirmations: { status: "ok" as const, rows: [] },
    stores: [{ id: STORE, currency: "PEN", timezone: "America/Lima" }],
    ads: ADS,
    attributed: [],
  };

  it("donde el CPA del periodo no se muestra, este tampoco", () => {
    expect(productCpaResult({ ...base, origin: { status: "sin_migracion" } })).toBeNull();
    expect(productCpaResult({ ...base, cpa: { status: "sin_ventas" } })).toBeNull();
  });

  it("un fallo se dice, no se vuelve una tabla vacía", () => {
    expect(productCpaResult({ ...base, cpa: { status: "error", message: "sync" } })).toEqual({ status: "error", message: "sync" });
    expect(productCpaResult({ ...base, orders: null })?.status).toBe("error");
    expect(productCpaResult({ ...base, confirmations: { status: "error", message: "rls" } })).toEqual({ status: "error", message: "rls" });
  });

  it("sin la migración, calcula con lo que hay y avisa", () => {
    const out = productCpaResult({ ...base, confirmations: { status: "sin_migracion" } });
    expect(out?.status === "ok" && out.data.confirmationsMissing).toBe(true);
  });
});

describe("el desglose por campaña y por anuncio (owner, 13-12-2026)", () => {
  it("dice qué campaña y qué anuncio trajeron los pedidos del producto, con su CPA atribuido", () => {
    // El aceite en dos campañas: «CBO Aceite» (dos anuncios) y «Prueba creativos» (con el aceite puesto en el anuncio).
    const ads: Record<string, AdMeta> = {
      ...ADS,
      [AD_ACEITE_1]: ad(CAMP_ACEITE, "CBO Aceite", { adName: "aceite video 1" }),
      [AD_ACEITE_2]: ad(CAMP_ACEITE, "CBO Aceite", { adName: "aceite video 2" }),
      [AD_SUELTO]: ad(CAMP_SUELTA, "Prueba creativos", { adName: "aceite carrusel", promotedProductName: "Aceite de Comino Negro", promotedSkus: ["ACE-1"] }),
    };
    const a1 = repeat(4, () => order("2026-12-02", [ACEITE]));
    const a2 = repeat(1, () => order("2026-12-03", [ACEITE]));
    const suelto = repeat(2, () => order("2026-12-03", [ACEITE]));
    const soloCampana = repeat(1, () => order("2026-12-04", [ACEITE]));
    const out = run({
      ads,
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 120 },
        { adId: AD_ACEITE_2, currency: "PEN", spend: 80 },
        { adId: AD_SUELTO, currency: "PEN", spend: 50 },
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: [...a1, ...a2, ...suelto, ...soloCampana],
      attributed: [
        ...a1.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)),
        ...a2.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_2)),
        ...suelto.map((o) => attributed(o, CAMP_SUELTA, AD_SUELTO)),
        // La web solo dijo la campaña (utm_id): cuenta en la campaña, no en un anuncio.
        ...soloCampana.map((o) => attributed(o, CAMP_ACEITE, null)),
      ],
    });
    const row = out.stores[0]!.rows[0]!;
    expect(row).toMatchObject({ spend: 250, attributedOrders: 8, campaignOnlyOrders: 1 });
    expect(row.byCampaign).toEqual([
      { id: CAMP_ACEITE, name: "CBO Aceite", campaignName: null, spend: 200, attributedOrders: 6, attributedCpa: 33.33, fatigue: null },
      { id: CAMP_SUELTA, name: "Prueba creativos", campaignName: null, spend: 50, attributedOrders: 2, attributedCpa: 25, fatigue: null },
    ]);
    expect(row.byAd).toEqual([
      { id: AD_ACEITE_1, name: "aceite video 1", campaignName: "CBO Aceite", spend: 120, attributedOrders: 4, attributedCpa: 30, fatigue: null },
      { id: AD_SUELTO, name: "aceite carrusel", campaignName: "Prueba creativos", spend: 50, attributedOrders: 2, attributedCpa: 25, fatigue: null },
      { id: AD_ACEITE_2, name: "aceite video 2", campaignName: "CBO Aceite", spend: 80, attributedOrders: 1, attributedCpa: 80, fatigue: null },
    ]);
    // Las sumas cuadran con la fila.
    expect(row.byCampaign.reduce((n, l) => n + l.spend, 0)).toBe(row.spend);
    expect(row.byCampaign.reduce((n, l) => n + l.attributedOrders, 0)).toBe(row.attributedOrders);
  });

  it("un anuncio que gastó sin pedidos también sale, al final y sin CPA", () => {
    const out = run({
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend: 90 }])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: repeat(3, () => order("2026-12-02", [ACEITE])),
    });
    expect(out.stores[0]!.rows[0]!.byAd).toEqual([{ id: AD_ACEITE_1, name: null, campaignName: "CBO Aceite", spend: 90, attributedOrders: 0, attributedCpa: null, fatigue: null }]);
  });
});

describe("pestañas de «Producto de cada campaña» (owner, 13-12-2026)", () => {
  it("asignada: con producto confirmado o con todos sus anuncios con producto; si no, por asignar", () => {
    expect(campaignAssigned({ confirmed: { productName: "X", skus: [], confirmedAt: null }, adLevelSpend: 0, spend: 100 })).toBe(true);
    expect(campaignAssigned({ confirmed: null, adLevelSpend: 100, spend: 100 })).toBe(true);
    expect(campaignAssigned({ confirmed: null, adLevelSpend: 40, spend: 100 })).toBe(false);
    expect(campaignAssigned({ confirmed: null, adLevelSpend: 0, spend: 100 })).toBe(false);
  });
});

describe("de dónde salen los demás pedidos (owner, 15-12-2026)", () => {
  // «Astaxantina tiene 23 pedidos, pero por campaña solo pone 7: faltan 16 por mapear. ¿Dónde están esos? … tiene que
  // decir Leads · WhatsApp u orgánico».
  const noUtm = { utmId: null, utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, utmTerm: null };
  const web = (o: OrderRow, over: Partial<WebAdOrder["utm"]>): WebAdOrder => ({ order: o, utm: { ...noUtm, ...over } });
  const setup = () => {
    const own = repeat(3, () => order("2026-12-02", [ACEITE]));
    const tiktok = repeat(4, () => order("2026-12-02", [ACEITE]));
    const otherProduct = order("2026-12-03", [ACEITE, RALPHA]); // llegó por la campaña de R-alfa y llevó también aceite
    const noProduct = order("2026-12-03", [ACEITE]); // una campaña de Meta sin producto, cerrada por una asesora
    const advisor = repeat(2, () => order("2026-12-04", [ACEITE]));
    const bot = order("2026-12-04", [ACEITE]);
    const organic = order("2026-12-04", [ACEITE]);
    const oldMeta = order("2026-12-05", [ACEITE]); // una campaña de Meta que no gastó en el periodo
    const reorder = order("2026-12-05", [ACEITE]);
    const outside = order("2026-12-06", [ACEITE]); // fuera de los días con gasto
    const cancelled = order("2026-12-02", [ACEITE], { cancelled_at: "2026-12-03T10:00:00.000Z" });
    const channels = new Map<string, ClosingChannelKey>([
      ...[...own, ...tiktok, otherProduct, organic, oldMeta].map((o) => [o.id!, "web"] as [string, ClosingChannelKey]),
      ...[noProduct, ...advisor].map((o) => [o.id!, "asesora"] as [string, ClosingChannelKey]),
      [bot.id!, "bot_kapso"],
      [reorder.id!, "recompra_auto"],
      [outside.id!, "web"],
      [cancelled.id!, "web"],
    ]);
    const inputs: Partial<ProductCpaInputs> = {
      cpa: [cpaInput([
        { adId: AD_ACEITE_1, currency: "PEN", spend: 150 },
        { adId: AD_RALPHA, currency: "PEN", spend: 90 },
        { adId: AD_SUELTO, currency: "PEN", spend: 30 },
      ])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro"), confirmed(CAMP_RALPHA, "R-alfa Lipoico")],
      orders: [...own, ...tiktok, otherProduct, noProduct, ...advisor, bot, organic, oldMeta, reorder, outside, cancelled],
      attributed: [
        ...own.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)),
        attributed(otherProduct, CAMP_RALPHA, AD_RALPHA),
        attributed(noProduct, CAMP_SUELTA, AD_SUELTO),
      ],
      webOrders: [
        ...tiktok.map((o) => web(o, { utmSource: "tiktok", utmMedium: "paid", utmCampaign: "Aceite+%7C+26.09", utmId: "1877415529178881" })),
        web(oldMeta, { utmSource: "facebook", utmMedium: "paid", utmCampaign: "CBO Aceite vieja", utmId: "120299999999999999" }),
      ],
      channels,
    };
    return inputs;
  };
  const aceite = (out: ReturnType<typeof run>) => out.stores[0]!.rows.find((r) => r.title === "Aceite de Comino Negro")!;

  it("cada pedido que no trajeron sus campañas sale una vez: por WhatsApp, por la web u otros, y qué lo trajo", () => {
    const out = run(setup());
    const row = aceite(out);
    expect(row).toMatchObject({ orders: 15, attributedOrders: 3 });
    expect(row.otherOrders.map((l) => [l.via, l.kind, l.label, l.hint, l.orders])).toEqual([
      ["whatsapp", "meta", "Campaña de Meta · Prueba creativos", "sin producto asignado", 1],
      ["whatsapp", "sin_anuncio", "Lo cerró una asesora (llamada o chat)", null, 2],
      ["whatsapp", "sin_anuncio", "Lo cerró el bot de Kapso", null, 1],
      ["web", "tiktok", "Anuncio de TikTok · Aceite | 26.09", null, 4],
      ["web", "meta", "Anuncio de Meta · CBO Aceite vieja", "campaña sin gasto en Kapta en el periodo", 1],
      ["web", "meta", "Campaña de Meta · CBO R-alpha", "es de «R-alfa Lipoico»", 1],
      ["web", "sin_anuncio", "Orgánico: sin marca de anuncio", null, 1],
      ["otros", "sin_anuncio", "Recompra automática", null, 1],
    ]);
    // Suman lo que faltaba: pedidos − pedidos de sus campañas.
    expect(row.otherOrders.reduce((n, l) => n + l.orders, 0)).toBe(row.orders - row.attributedOrders);
    expect(out.stores[0]!.channelsMissing).toBe(false);
    // Y todos sus pedidos, también los de sus campañas, por dónde compró la clienta.
    expect(row.ordersByVia).toEqual({ whatsapp: 4, web: 10, otros: 1, sin_dato: 0 });
  });

  it("sin el canal de cierre lo dice: los anuncios se ven igual y el resto queda «sin dato»", () => {
    const out = run({ ...setup(), channels: null });
    const row = aceite(out);
    expect(out.stores[0]!.channelsMissing).toBe(true);
    expect(row.otherOrders.every((l) => l.via === "sin_dato")).toBe(true);
    expect(row.ordersByVia).toEqual({ whatsapp: 0, web: 0, otros: 0, sin_dato: 15 });
    expect(row.otherOrders.find((l) => l.kind === "tiktok")?.orders).toBe(4);
    expect(row.otherOrders.find((l) => l.kind === "sin_anuncio")).toMatchObject({ label: "Sin marca de anuncio", orders: 5 });
    expect(row.otherOrders.reduce((n, l) => n + l.orders, 0)).toBe(row.orders - row.attributedOrders);
  });

  it("si todos llegaron por sus campañas, no hay demás pedidos", () => {
    const own = repeat(3, () => order("2026-12-02", [ACEITE]));
    const out = run({
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend: 150 }])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro")],
      orders: own,
      attributed: own.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)),
      channels: new Map(own.map((o) => [o.id!, "web"])),
    });
    expect(aceite(out).otherOrders).toEqual([]);
  });
});

describe("el pedido cuenta el día que entra, aunque la clienta escribiera antes (owner, 17-12-2026)", () => {
  // AirClip, Aurela, 14–17 dic: «Lo cerró una asesora (llamada o chat)» 39, pero 21 venían de sus propias campañas
  // con leads que escribieron antes del periodo; y «Campaña de Meta · 1974555836839949» era un anuncio que Kapta no
  // tiene, mostrado con su id como si fuera el nombre de una campaña.
  const UNKNOWN_AD = "1974555836839949";
  const UNKNOWN_AD_2 = "1974555836839950";
  const OLD_RALPHA_AD = "120210000000000099"; // de CBO R-alpha, sin gasto en el periodo: no está en ADS
  const lead = (adId: string, firstSeenAt: string, adMeta: AdMeta | null = null): OrderLeadAd => ({ adId, firstSeenAt, ad: adMeta });
  const setup = () => {
    const own = repeat(3, () => order("2026-12-02", [ACEITE]));
    const earlier = repeat(2, () => order("2026-12-03", [ACEITE]));
    const inPeriod = order("2026-12-03", [ACEITE]); // lead del periodo que la cohorte no trajo: sin «antes del periodo»
    const oldOther = order("2026-12-04", [ACEITE]);
    const unknownLead = order("2026-12-04", [ACEITE]);
    const unknownAttributed = order("2026-12-04", [ACEITE]);
    const advisor = order("2026-12-05", [ACEITE]);
    const all = [...own, ...earlier, inPeriod, oldOther, unknownLead, unknownAttributed, advisor];
    const leadAds = new Map<string, OrderLeadAd>([
      ...earlier.map((o) => [o.id!, lead(AD_ACEITE_2, "2026-11-20T15:00:00.000Z", ADS[AD_ACEITE_2]!)] as [string, OrderLeadAd]),
      [inPeriod.id!, lead(AD_ACEITE_1, "2026-12-02T15:00:00.000Z", ADS[AD_ACEITE_1]!)],
      [oldOther.id!, lead(OLD_RALPHA_AD, "2026-11-28T15:00:00.000Z", ad(CAMP_RALPHA, "CBO R-alpha"))],
      [unknownLead.id!, lead(UNKNOWN_AD, "2026-11-30T15:00:00.000Z")],
      // Un pedido atribuido no mira el lead viejo: gana su atribución.
      [unknownAttributed.id!, lead(AD_ACEITE_2, "2026-11-20T15:00:00.000Z", ADS[AD_ACEITE_2]!)],
    ]);
    const inputs: Partial<ProductCpaInputs> = {
      cpa: [cpaInput([{ adId: AD_ACEITE_1, currency: "PEN", spend: 150 }])],
      confirmations: [confirmed(CAMP_ACEITE, "Aceite de Comino Negro"), confirmed(CAMP_RALPHA, "R-alfa Lipoico")],
      orders: all,
      attributed: [...own.map((o) => attributed(o, CAMP_ACEITE, AD_ACEITE_1)), attributed(unknownAttributed, null, UNKNOWN_AD_2)],
      channels: new Map(all.map((o) => [o.id!, "asesora" as ClosingChannelKey])),
      leadAds,
    };
    return inputs;
  };
  const aceite = (out: ReturnType<typeof run>) => out.stores[0]!.rows.find((r) => r.title === "Aceite de Comino Negro")!;
  const line = (row: ReturnType<typeof aceite>, label: string, hint: string | null) =>
    row.otherOrders.find((l) => l.label === label && l.hint === hint)?.orders ?? 0;

  it("el pedido cuenta para el anuncio de su lead el día que entra, aunque la clienta escribiera días antes", () => {
    // «La gente no decide su compra el mismo día, a veces tarda días en pedir. La idea es dividir el gasto del día
    // entre los pedidos que entraron ese mismo día» (owner, 17-12-2026).
    const out = run(setup());
    const row = aceite(out);
    // 3 de la cohorte + 2 de clientas que escribieron antes + 1 de un lead del periodo que la cohorte no trajo.
    expect(row).toMatchObject({ orders: 10, attributedOrders: 6, attributedCpa: 25, earlierLeadOrders: 2 });
    expect(row.byCampaign.map((l) => [l.name, l.attributedOrders])).toEqual([["CBO Aceite", 6]]);
    expect(row.byAd.map((l) => [l.id, l.spend, l.attributedOrders])).toEqual([
      [AD_ACEITE_1, 150, 4],
      [AD_ACEITE_2, 0, 2],
    ]);
    // Los demás: el lead viejo de otra campaña es de su producto; el resto, igual que antes.
    expect(line(row, "Campaña de Meta · CBO R-alpha", "es de «R-alfa Lipoico»")).toBe(1);
    expect(line(row, "Lo cerró una asesora (llamada o chat)", null)).toBe(1);
    expect(row.otherOrders.some((l) => l.label === "Campaña de Meta · CBO Aceite")).toBe(false);
    expect(row.otherOrders.reduce((n, l) => n + l.orders, 0)).toBe(row.orders - row.attributedOrders);
    expect(out.stores[0]!.leadAdsMissing).toBe(false);
  });

  it("un anuncio que Kapta no tiene se dice con su id, nunca como nombre de campaña", () => {
    const row = aceite(run(setup()));
    expect(line(row, "Anuncio de Meta que Kapta no conoce", `id ${UNKNOWN_AD}: no se sabe de qué campaña es`)).toBe(1);
    // La cohorte del periodo gana al lead viejo: este pedido sigue con su anuncio desconocido.
    expect(line(row, "Anuncio de Meta que Kapta no conoce", `id ${UNKNOWN_AD_2}: no se sabe de qué campaña es`)).toBe(1);
    expect(row.otherOrders.some((l) => l.label.includes("· 1974555836839949"))).toBe(false);
  });

  it("sin la lectura del lead lo dice, y esos pedidos vuelven a quién los cerró", () => {
    const out = run({ ...setup(), leadAds: null });
    const row = aceite(out);
    expect(out.stores[0]!.leadAdsMissing).toBe(true);
    // Sin el dato, solo cuenta la cohorte del periodo.
    expect(row).toMatchObject({ attributedOrders: 3, attributedCpa: 50, earlierLeadOrders: 0 });
    expect(line(row, "Lo cerró una asesora (llamada o chat)", null)).toBe(6);
    // Sin pasar el dato (un llamador viejo) no se avisa de nada.
    expect(run({ ...setup(), leadAds: undefined }).stores[0]!.leadAdsMissing).toBe(false);
  });

  it("solo busca el lead de las ventas que la cohorte del periodo no trajo", () => {
    expect(ordersWithoutPeriodLead([{ id: "a" }, { id: "b" }, { id: "c" }], [{ order_id: "b" }, { order_id: null }])).toEqual(["a", "c"]);
  });
});
