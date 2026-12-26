// Un producto que Aliclik retiró de su catálogo (owner, 26-12-2026: «Agregar el
// aviso»). #KP216235: el shampoo REBROTA seguía asociado a un EAN que Aliclik
// dejó de traer el 12-11; Kapta lo enseñaba con ✓ y «stock 965», y Aliclik
// rechazó la guía siete veces.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ALICLIK_GONE_AFTER_HOURS,
  aliclikLiveSince,
  aliclikUnknownEanHint,
  goneFromAliclik,
  resolveAliclikItems,
  type AliclikSkuRow,
} from "@/lib/aliclik-catalog";
import type { CatalogRow, CatalogView } from "@/app/dashboard/envios/aliclik/actions";

vi.mock("@/app/dashboard/envios/aliclik/actions", () => ({
  mapSku: vi.fn(), mapSwaypCodbar: vi.fn(), searchAliclikSkus: vi.fn(), syncCatalog: vi.fn(), unmapSku: vi.fn(), unmapSwaypCodbar: vi.fn(),
}));

const read = (p: string) => readFileSync(p, "utf8");
const LATEST = "2026-12-26T17:07:53.856+00:00";
const GONE = "2026-11-12T12:07:50.516+00:00";

describe("goneFromAliclik: retirado es el que se quedó atrás de la última sincronización", () => {
  it("el shampoo faltaba desde el 12-11 y el que se trajo hoy, no", () => {
    expect(goneFromAliclik(GONE, LATEST)).toBe("12/11/2026");
    expect(goneFromAliclik("2026-12-26T17:07:53.849+00:00", LATEST)).toBeNull();
  });

  it("tolera tres pasadas de una hora, y no depende de la hora de ahora", () => {
    expect(ALICLIK_GONE_AFTER_HOURS).toBe(3);
    const at = (h: number) => new Date(Date.parse(LATEST) - h * 3_600_000).toISOString();
    expect(goneFromAliclik(at(3), LATEST)).toBeNull();
    expect(goneFromAliclik(at(3.01), LATEST)).toBe("26/12/2026");
    // La sincronización lleva semanas caída: todo es de la misma última pasada, nada se da por retirado.
    expect(goneFromAliclik(GONE, GONE)).toBeNull();
    expect(aliclikLiveSince(LATEST)).toBe(at(3));
  });

  it("la fecha es la de Lima, y sin datos no afirma nada", () => {
    expect(goneFromAliclik("2026-11-12T03:00:00Z", LATEST)).toBe("11/11/2026");
    for (const [seen, last] of [[null, LATEST], [undefined, LATEST], ["x", LATEST], [GONE, null], [GONE, "x"]] as const) {
      expect(goneFromAliclik(seen, last)).toBeNull();
    }
    expect(aliclikLiveSince(null)).toBeNull();
  });
});

const sku = (over: Partial<AliclikSkuRow>): AliclikSkuRow => ({
  ean: "1400039731262", sku: null, product_name: "Shampoo", stock_virtual: 965, warehouse_id: 133, warehouse_name: "GRUPO GF",
  format_time_agency: null, shalom_origin_in: null, is_agency_eligible: true, synced_at: GONE, ...over,
});
const line = { title: "Shampoo REBROTA", sku: "453375647", quantity: 1, price: 99 };
const mapping = [{ shopify_sku: "453375647", ean: "1400039731262" }];

describe("la cotización avisa y no bloquea", () => {
  it("con el producto retirado, dice desde cuándo y dónde se corrige", () => {
    const res = resolveAliclikItems([line], mapping, [sku({}), sku({ ean: "1400009770031", synced_at: LATEST })], { modality: "cod" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings).toEqual([
      "Shampoo REBROTA (EAN 1400039731262) no aparece en el catálogo de Aliclik desde el 12/11/2026: puede estar agotado o tener otro EAN. Si Aliclik rechaza la guía, corrige su asociación en Catálogo de productos.",
    ]);
  });

  it("no repite el stock viejo del retirado, y sin retirados nada cambia", () => {
    const gone = resolveAliclikItems([{ ...line, quantity: 5 }], mapping, [sku({ stock_virtual: 1 }), sku({ ean: "2", synced_at: LATEST })], { modality: "cod" });
    expect(gone.ok && gone.warnings).toHaveLength(1);
    expect(gone.ok && gone.warnings[0]).not.toContain("Stock ajustado");
    const live = resolveAliclikItems([{ ...line, quantity: 5 }], mapping, [sku({ stock_virtual: 1, synced_at: LATEST })], { modality: "cod" });
    expect(live.ok && live.warnings).toEqual(["Stock ajustado en Shampoo REBROTA: piden 5, el catálogo marcaba 1."]);
    const sinFecha = resolveAliclikItems([line], mapping, [sku({ synced_at: undefined })], { modality: "cod" });
    expect(sinFecha.ok && sinFecha.warnings).toEqual([]);
  });

  it("el rechazo de Aliclik por EAN desconocido dice qué hacer; otro rechazo no cambia", () => {
    expect(aliclikUnknownEanHint("No se encontraron los siguientes SKUs/EANs o son privados: 1400039731262")).toContain("corrige su asociación en Catálogo de productos");
    expect(aliclikUnknownEanHint("No hay stock disponible")).toBe("");
    expect(aliclikUnknownEanHint(null)).toBe("");
    expect(read("lib/aliclik-guide.ts")).toContain("`Aliclik rechazó el pedido: ${res.error}${gfNote}${aliclikUnknownEanHint(res.error)}`");
  });
});

describe("la pantalla «Catálogo de productos»", () => {
  const row = (over: Partial<CatalogRow>): CatalogRow => ({
    rowKey: "1", shopifySku: "453375647", parentSku: null, title: "Shampoo de Cebolla", variantTitle: null, ean: "1400039731262", source: "auto",
    codbar: "AURE022", codbarNombre: null, aliclikName: "Shampoo viejo", aliclikVariant: null, warehouseName: "GRUPO GF", stockVirtual: 965,
    goneSince: "12/11/2026", agencyEligible: true, suggestion: null, ...over,
  });
  const html = async (rows: CatalogRow[]) => {
    const { AliclikCatalog } = await import("@/components/aliclik-catalog");
    const view: CatalogView = {
      rows, mapped: rows.length, unmapped: 0, gone: rows.filter((r) => r.goneSince).length, swaypUnmapped: 0, missingSku: 0, catalogSize: 10,
      syncedAt: LATEST, source: "woocommerce", sourceNotice: null,
    };
    return renderToStaticMarkup(createElement(AliclikCatalog, { view, storeId: "s", storeName: "Kenku", canManage: true }));
  };

  it("el retirado: sin ✓ ni stock, desde cuándo, y se puede asociar a otro ahí mismo", async () => {
    const out = await html([row({})]);
    expect(out).toContain("Ya no está en Aliclik desde el 12/11/2026.");
    expect(out).toContain("1 producto asociado ya no está en el catálogo de Aliclik.");
    expect(out).toContain("Ya no están en Aliclik (1)");
    expect(out).toContain("Estaba asociado a EAN 1400039731262");
    expect(out).not.toContain("✓ EAN");
    expect(out).not.toContain("965");
    expect(out).toContain("Buscar producto de Aliclik");
    expect(out).not.toContain("Desasociar");
  });

  it("el vigente queda como siempre, sin aviso ni pestaña", async () => {
    const out = await html([row({ goneSince: null })]);
    expect(out).toContain("✓ EAN 1400039731262");
    expect(out).toContain("stock 965");
    expect(out).toContain("Desasociar");
    expect(out).not.toContain("Ya no est");
  });

  it("ni el buscador ni «Asociar» aceptan uno retirado", () => {
    const actions = read("app/dashboard/envios/aliclik/actions.ts");
    expect(actions).toContain('if (liveSince) sel = sel.gte("synced_at", liveSince);');
    expect(actions).toContain("if (gone) return { error: `Ese producto no aparece en el catálogo de Aliclik desde el ${gone}. Elige otro.` };");
    expect(actions).toContain("for (const s of live) {");
  });

  it("el MOM lo documenta", () => {
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("**Un producto que Aliclik retiró (owner, 26-12-2026).**");
  });
});
