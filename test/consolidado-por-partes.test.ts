// El Consolidado llega por partes (owner, 16-12-2026: «mucho en cargarlo de
// consolidado, demasiado»). La página esperaba ~24 lecturas antes de enseñar
// nada; después leía la fatiga de los anuncios (~9.500 filas, otra vez 3,5 a
// 5,5 s) y recién entonces empezaba a pedir la operación y LTV : CPA.
//
// Ahora el marco, «Hoy», la operación y los filtros salen ya; las cifras del
// periodo llegan con los cierres, el origen y el gasto de Meta; los módulos, al
// final. Estas pruebas fijan las dos cosas: que la cabecera se calcula sola, con
// lo mismo que enseñaba el tablero entero, y que la página no la ata al resto.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ModuleBoardSkeleton,
  PeriodFigures,
  PeriodFiguresSkeleton,
  periodHeadline,
  periodLinks,
} from "@/components/executive-dashboard";
import type { DailyRollupRow, StoreSummary } from "@/lib/types";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const KENKU: StoreSummary = {
  id: "dcab8bf5-23ec-49f5-8e20-f75a8f978297",
  org_id: "org",
  name: "Kenku",
  shopify_domain: "kenku.pe",
  currency: "PEN",
  timezone: "America/Lima",
  status: "active",
};

function rollup(date: string, orders: number, revenue: number): DailyRollupRow {
  return {
    store_id: KENKU.id,
    date,
    orders_count: orders,
    revenue,
    aov: orders ? revenue / orders : 0,
    conversations_count: orders * 10,
    conversion_rate: 0.1,
    promo_orders: 0,
    stock_validar_orders: 0,
    cod_orders: 0,
    agency_orders: 0,
    cancelled_orders: 0,
    refunded_amount: 0,
    inbound_messages: 0,
    response_seconds_sum: 0,
    response_samples: 0,
  };
}

const range = { from: "2026-12-10", to: "2026-12-11" };

describe("la cabecera del periodo se calcula sola", () => {
  it("sin la 0268 cuenta los cierres del bot, lo dice y compara con el anterior", () => {
    const h = periodHeadline({
      stores: [KENKU],
      range,
      currency: "PEN",
      rollups: [rollup("2026-12-10", 3, 300), rollup("2026-12-11", 1, 100)],
      prevRollups: [rollup("2026-12-08", 2, 200)],
      origin: { status: "sin_migracion" },
      periodCpa: null,
    });
    expect(h.period).toBeNull();
    expect(h.of).toBe(" del bot");
    expect(h.head).toMatchObject({ revenue: 400, orders: 4, aov: 100 });
    expect(h.head.prev).toMatchObject({ revenue: 200, orders: 2 });
    expect(h.originNote).toContain("Falta aplicar la migración 0268");
    expect(h.compare).toMatch(/^\u00a0· comparado con /);
    // Sin todas las ventas no hay CPA del periodo (MOM §17.7).
    expect(h.cpaFigures).toBeNull();
  });

  it("sin periodo anterior no dice «comparado con»", () => {
    const h = periodHeadline({
      stores: [KENKU],
      range,
      currency: "PEN",
      rollups: [rollup("2026-12-10", 1, 50)],
      prevRollups: [],
      origin: { status: "sin_migracion" },
    });
    expect(h.head.prev).toBeNull();
    expect(h.compare).toBeNull();
  });

  it("las cifras se pintan con lo que trae la cabecera, sin los módulos", () => {
    const h = periodHeadline({
      stores: [KENKU],
      range,
      currency: "PEN",
      rollups: [rollup("2026-12-10", 3, 300)],
      prevRollups: [rollup("2026-12-08", 2, 200)],
      origin: { status: "sin_migracion" },
    });
    const html = renderToStaticMarkup(createElement(PeriodFigures, { h, currency: "PEN" }));
    expect(html).toContain("Ingresos del bot");
    expect(html).toContain("Pedidos del bot");
    expect(html).toContain("Ticket promedio del bot");
    expect(html).toContain("Estas cifras solo ven los pedidos del bot");
    expect(html).toContain("+50");
  });

  it("los filtros solo dependen del rango y de las tiendas", () => {
    const links = periodLinks({ stores: [KENKU], scope: "all", range, timezone: "America/Lima", now: "2026-12-16T20:00:00.000Z" });
    expect(links.periods.map((p) => p.label)).toEqual(["Hoy", "Ayer", "3 días", "7 días", "30 días", "90 días"]);
    expect(links.monthChips[0]?.label).toBe("Este mes");
    expect(links.storeFilter).toEqual({ value: "", allHref: "/dashboard?from=2026-12-10&to=2026-12-11" });
    expect(links.exportBase).toBe("from=2026-12-10&to=2026-12-11");
  });

  it("los esqueletos guardan el sitio de las cifras y de la rejilla", () => {
    expect(renderToStaticMarkup(createElement(PeriodFiguresSkeleton))).toContain("Cargando las cifras del periodo");
    expect(renderToStaticMarkup(createElement(ModuleBoardSkeleton))).toContain("Cargando los módulos");
  });
});

describe("la página no ata lo rápido a lo lento", () => {
  const page = read("app/dashboard/page.tsx");
  const body = page.slice(page.indexOf("async function ConsolidatedContent"), page.indexOf("function later<T>"));

  it("pinta el marco sin esperar a las lecturas del periodo", () => {
    // La única espera del contenido es el rol y las tiendas; lo demás, en su Suspense.
    expect(body.match(/\bawait\b/g)?.length).toBe(3);
    expect(body).toContain("await cookies()");
    expect(body).toContain("await Promise.all([\n    t(\"rol\"");
    expect(body).toContain("<ExecutiveFrame");
    expect(body).toContain("<PeriodFiguresLoader promise={headlinePromise}");
    expect(body).toContain("<PeriodBoardLoader promise={boardPromise}");
    expect(body).not.toContain("<ExecutiveDashboard");
  });

  it("la operación, LTV : CPA y la fatiga se piden al empezar, no después del periodo", () => {
    const board = body.indexOf("const boardPromise");
    expect(body.indexOf("const operationPromise")).toBeGreaterThan(-1);
    expect(body.indexOf("const operationPromise")).toBeLessThan(board);
    expect(body.indexOf("const ltvPromise")).toBeLessThan(board);
    expect(body.indexOf('const fatiguePromise = t("fatiga", getAdFatigue(stores))')).toBeLessThan(board);
    expect(page).not.toContain("await getAdFatigue");
    expect(page).toContain("<MomOwnerSummaryLoader promise={operationPromise} />");
  });

  it("la cabecera solo espera a los cierres, el origen y el gasto de Meta", () => {
    expect(body).toContain(
      "Promise.all([rollupsPromise, prevRollupsPromise, originPromise, cpaInputsPromise]).then(([rollups, prevRollups, origin, cpaInputs]) =>",
    );
    expect(body).toContain('measureConsolidadoBlock("cabecera"');
  });

  it("la rejilla es el mismo tablero, solo su parte de módulos", () => {
    expect(page).toContain('part="board"');
    const dash = read("components/executive-dashboard.tsx");
    expect(dash).toContain('if (part === "board") {');
    // La tienda sola sigue con el tablero entero.
    expect(read("app/dashboard/[storeId]/page.tsx")).not.toContain("part=");
  });

  it("la tienda sola tampoco lee la fatiga después de todo", () => {
    const one = read("app/dashboard/[storeId]/page.tsx");
    expect(one).not.toContain("await getAdFatigue");
    expect(one).not.toContain("await getCampaignLeadsForDashboard");
    expect(one).not.toContain("await getWebAdOrders");
  });
});
