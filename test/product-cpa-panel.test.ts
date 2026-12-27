// El panel «CPA por producto» (owner, 13-12-2026): pestañas de campañas, el desglose por campaña y anuncio, y el
// buscador del producto con el catálogo de la tienda.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/dashboard/producto-cpa-actions", () => ({ confirmCampaignProducts: vi.fn(), removeCampaignProduct: vi.fn() }));
vi.mock("@/app/dashboard/actions", () => ({ searchPromotedProducts: vi.fn() }));

import { ProductCpaPanel } from "@/components/product-cpa";
import type { CampaignProductRow, ProductCpa, ProductCpaRow } from "@/lib/producto-cpa";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const productRow = (over: Partial<ProductCpaRow> = {}): ProductCpaRow => ({
  key: "s:ACE-1", title: "Aceite de Comino Negro", spend: 250, orders: 10, revenue: 2000, ticket: 200, cpa: 25, ratio: 0.125,
  signal: "escalar", attributedOrders: 8, attributedCpa: 31.25, campaigns: 2, ads: 1,
  byCampaign: [{ id: "c1", name: "CBO Aceite", campaignName: null, spend: 200, attributedOrders: 6, attributedCpa: 33.33, fatigue: null }],
  byAd: [{ id: "a1", name: "aceite video 1", campaignName: "CBO Aceite", spend: 120, attributedOrders: 4, attributedCpa: 30, fatigue: null }],
  campaignOnlyOrders: 1, otherOrders: [], ordersByVia: { whatsapp: 0, web: 0, otros: 0, sin_dato: 0 }, earlierLeadOrders: 0, action: null, fatiguedAds: 0, unsold: false, pendingSpend: 0, pendingCampaigns: 0, undecided: false, ...over,
});
const campaign = (id: string, over: Partial<CampaignProductRow> = {}): CampaignProductRow => ({
  campaignId: id, campaignName: `Campaña ${id}`, spend: 100, adLevelSpend: 0, confirmed: null, leader: null, attributedOrders: 0, suggested: false, ...over,
});
const data = (rows: ProductCpaRow[], campaigns: CampaignProductRow[]): ProductCpa => ({
  confirmationsMissing: false,
  stores: [{
    storeId: "dcab8bf5-23ec-49f5-8e20-f75a8f978297", currency: "PEN", window: { from: "2026-12-12", to: "2026-12-12" }, cut: false,
    spend: 300, assignedSpend: 250, rows, campaigns, choices: [], unknownCurrencies: [], channelsMissing: false, leadAdsMissing: false,
  }],
});
const render = (d: ProductCpa) => renderToStaticMarkup(createElement(ProductCpaPanel, { data: d, storeNames: {}, canAssign: true, single: true }));

describe("CPA por producto: el panel", () => {
  it("el título dice qué días cuentan y, si el gasto llega antes que el periodo, lo avisa (owner, 27-12-2026)", () => {
    // Del 23 al 26 elegidos, con el gasto hasta el 25: Meta mostraba S/ 404.90 y el panel S/ 174.
    const cutData = data([productRow()], []);
    cutData.stores[0] = { ...cutData.stores[0]!, window: { from: "2026-12-23", to: "2026-12-25" }, cut: true };
    const html = render(cutData).replace(/<!-- -->/g, "").replace(/\u00a0/g, " ");
    expect(html).toContain("Por producto · del 23 dic al 25 dic</h4>");
    expect(html).toContain("Cuenta el gasto y los pedidos hasta el 25 dic.");
    // Con el periodo entero, solo el título; un solo día va sin «del … al …».
    const whole = render(data([productRow()], [])).replace(/<!-- -->/g, "").replace(/\u00a0/g, " ");
    expect(whole).toContain("Por producto · 12 dic</h4>");
    expect(whole).not.toContain("Cuenta el gasto y los pedidos hasta");
  });

  it("las tres pestañas con su cantidad: Todos, Asignados y Por asignar", () => {
    const html = render(data([productRow()], [
      campaign("111111111111", { confirmed: { productName: "Aceite", skus: [], confirmedAt: null } }),
      campaign("222222222222", { adLevelSpend: 100 }),
      campaign("333333333333"),
    ]));
    expect(html).toContain('role="tablist" aria-label="Campañas"');
    expect(html).toMatch(/aria-selected="true"[^>]*>Todos<span[^>]*>3<\/span>/);
    expect(html).toMatch(/>Asignados<span[^>]*>2<\/span>/);
    expect(html).toMatch(/>Por asignar<span[^>]*>1<\/span>/);
  });

  it("cada producto ofrece ver de dónde salen sus pedidos (plegado al abrir)", () => {
    const html = render(data([productRow()], [campaign("111111111111")]));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Ver de dónde salen sus pedidos");
    // Sin desglose (sin campañas, anuncios ni demás pedidos), no hay botón.
    expect(render(data([productRow({ byCampaign: [], byAd: [] })], []))).not.toContain("Ver de dónde salen sus pedidos");
    // Solo con demás pedidos (sin campañas que vendan), también.
    expect(
      render(data([productRow({ byCampaign: [], byAd: [], otherOrders: [{ via: "web", kind: "sin_anuncio", label: "Orgánico: sin marca de anuncio", hint: null, orders: 2 }] })], [])),
    ).toContain("Ver de dónde salen sus pedidos");
  });

  it("debajo de «Por campaña», de dónde salieron los demás pedidos: WhatsApp o la página web, y qué los trajo (owner, 15-12-2026)", () => {
    const src = read("components/product-cpa.tsx");
    // El bloque va entre «Por campaña» y «Por anuncio».
    expect(src.indexOf('title="Por campaña"')).toBeLessThan(src.indexOf("<OtherOrdersTable"));
    expect(src.indexOf("<OtherOrdersTable")).toBeLessThan(src.indexOf('title="Por anuncio"'));
    expect(src).toContain("De dónde salieron los otros {ordersText(rest)}");
    expect(src).toContain('whatsapp: { title: "Leads · WhatsApp"');
    expect(src).toContain('web: { title: "Página web"');
    expect(src).toContain("Kapta no lee el gasto de TikTok");
    expect(src).toContain("No se pudo leer por dónde se cerró cada pedido");
    // Los de sus campañas con una clienta que escribió días antes (owner, 17-12-2026): suman, y la frase lo dice.
    expect(src).toContain("clientas que escribieron\"} días antes");
    expect(src).toContain("y compraron en el periodo)");
    expect(src).toContain("aunque la clienta escribiera días antes");
    expect(src).toContain("No se pudo leer el anuncio del lead de cada pedido");
    expect(src).toContain("leadAdsMissing={store.leadAdsMissing}");
  });

  it("el buscador reemplaza la lista desplegable y busca también en el catálogo de la tienda", () => {
    const src = read("components/product-cpa.tsx");
    expect(src).not.toContain("<select");
    expect(src).toContain('role="combobox"');
    expect(src).toContain("searchPromotedProducts([storeId], q)");
    expect(src).toContain("Catálogo de la tienda");
    expect(src).toContain('placeholder="Escribe el producto o su SKU…"');
  });
});
