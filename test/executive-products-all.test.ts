import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { soldUnits, topProducts } from "@/lib/metrics";
import type { OrderRow } from "@/lib/types";

// Panel «Productos» del Consolidado (owner, 26-10-2026): la lista completa, no
// solo los 10 con más unidades.
describe("Productos del Consolidado: la lista completa", () => {
  it("el panel no corta la lista", () => {
    const src = readFileSync(resolve(process.cwd(), "components/executive-dashboard.tsx"), "utf8");
    expect(src).not.toContain("topProducts(orders, 10)");
    expect(src).toContain("topProducts(productOrders ?? orders, Number.POSITIVE_INFINITY)");
    expect(src).toContain('"Todas las ventas"');
    const page = readFileSync(resolve(process.cwd(), "app/dashboard/page.tsx"), "utf8");
    expect(page).toContain("productOrders={productOrders}");
    const access = readFileSync(resolve(process.cwd(), "lib/access.ts"), "utf8");
    const loader = access.slice(access.indexOf("export async function getSalesProductOrders"));
    expect(loader.slice(0, loader.indexOf("\n}\n"))).not.toContain('contains("tags"');
  });

  it("topProducts sin tope devuelve todos los productos, de más a menos unidades", () => {
    const orders = Array.from({ length: 14 }, (_, i) => ({
      id: `o${i}`,
      cancelled_at: null,
      line_items: [{ sku: `S${i}`, title: `P${i}`, quantity: i + 1, price: 10 }],
    })) as unknown as OrderRow[];
    const all = topProducts(orders, Number.POSITIVE_INFINITY);
    expect(all).toHaveLength(14);
    expect(all[0]?.key).toBe("S13");
  });
});

// Owner, 04-12-2026: «me confunde que diga en grande la cantidad de unidades
// vendidas el primer producto». La cifra grande es el total; el más vendido ya
// sale en la primera barra.
describe("Productos del Consolidado: la cifra grande es el total de unidades", () => {
  it("suma las unidades de todos los productos, sin las órdenes anuladas", () => {
    const orders = [
      { id: "a", cancelled_at: null, line_items: [{ sku: "NAT", title: "Nattokinase", quantity: 2, price: 90 }, { sku: "OIL", title: "Aceite", quantity: 1, price: 80 }] },
      { id: "b", cancelled_at: null, line_items: [{ sku: "NAT", title: "Nattokinase", quantity: 3, price: 90 }] },
      { id: "c", cancelled_at: "2026-12-03T15:00:00Z", line_items: [{ sku: "OIL", title: "Aceite", quantity: 9, price: 80 }] },
    ] as unknown as OrderRow[];
    const products = topProducts(orders, Number.POSITIVE_INFINITY);
    expect(products[0]?.quantity).toBe(5);
    expect(soldUnits(products)).toBe(6);
    expect(soldUnits([])).toBe(0);
  });

  it("la tarjeta muestra el total y no las unidades del primero", () => {
    const src = readFileSync(resolve(process.cwd(), "components/executive-dashboard.tsx"), "utf8");
    const card = src.slice(src.indexOf('id: "productos"'), src.indexOf("panel:", src.indexOf('id: "productos"')));
    expect(card).toContain("figure: products.length ? `${nf.format(units)} u`");
    expect(card).toContain("unidades vendidas");
    expect(card).not.toContain("topProduct.quantity");
  });
});
