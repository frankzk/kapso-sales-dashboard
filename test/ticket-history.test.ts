// «Ticket promedio» se abre (owner, 18-12-2026: «cuando en consolidado le doy
// click a ticket promedio que me abra un drawer con el comparativo en
// diferentes periodos del ticket promedio … ayer, 3 dias, 7 dias, 30 dias, 90
// dias, mes actual, mes anterior (noviembre) y asi 2 meses más atrás»).
// MOM §17.4. Fictitious stores and amounts.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultRange } from "@/lib/access";
import { PeriodFigures, periodHeadline, periodLinks } from "@/components/executive-dashboard";
import { TicketPanelBody } from "@/components/ticket-history";
import type { OriginDayRow } from "@/lib/consolidado-origen";
import type { WindowPlan } from "@/lib/sales-coverage";
import {
  ticketChange,
  ticketHistory,
  ticketPeriods,
  ticketRangeLabel,
  ticketSpan,
  type TicketHistoryResponse,
} from "@/lib/ticket-history";
import type { StoreSummary } from "@/lib/types";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const LIMA = "America/Lima";
/** 18-12-2026, 3 p. m. en Lima. */
const NOW = "2026-12-18T20:00:00.000Z";

const STORE_A: StoreSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  org_id: "org",
  name: "Tienda Uno",
  shopify_domain: "uno.example",
  currency: "PEN",
  timezone: LIMA,
  status: "active",
};

const row = (storeId: string, date: string, orders: number, revenue: number): OriginDayRow => ({
  storeId,
  date,
  channel: "web",
  orders,
  revenue,
  cancelled: 0,
});

const plan = (windows: { storeId: string; floor: string }[], extra: Partial<WindowPlan> = {}): WindowPlan => ({
  windows: windows.map((w) => ({ storeId: w.storeId, from: w.floor, to: "2026-12-18", floor: w.floor, cause: "tienda", clipped: true })),
  later: [],
  excluded: [],
  multiStore: windows.length > 1,
  ...extra,
});

describe("los periodos del panel", () => {
  const periods = ticketPeriods(LIMA, NOW);

  it("son los que pidió el owner, en su orden", () => {
    expect(periods.map((p) => p.label)).toEqual([
      "Ayer",
      "3 días",
      "7 días",
      "30 días",
      "90 días",
      "Este mes",
      "Noviembre",
      "Octubre",
      "Septiembre",
    ]);
    expect(periods.map((p) => p.group)).toEqual(["dias", "dias", "dias", "dias", "dias", "meses", "meses", "meses", "meses"]);
    expect(Object.fromEntries(periods.map((p) => [p.label, p.range]))).toEqual({
      Ayer: { from: "2026-12-17", to: "2026-12-17" },
      "3 días": { from: "2026-12-15", to: "2026-12-18" },
      "7 días": { from: "2026-12-12", to: "2026-12-18" },
      "30 días": { from: "2026-11-19", to: "2026-12-18" },
      "90 días": { from: "2026-09-20", to: "2026-12-18" },
      "Este mes": { from: "2026-12-01", to: "2026-12-18" },
      Noviembre: { from: "2026-11-01", to: "2026-11-30" },
      Octubre: { from: "2026-10-01", to: "2026-10-31" },
      Septiembre: { from: "2026-09-01", to: "2026-09-30" },
    });
  });

  it("son los mismos rangos que los chips del periodo", () => {
    const links = periodLinks({ stores: [STORE_A], scope: "all", range: { from: "2026-12-15", to: "2026-12-18" }, timezone: LIMA, now: NOW });
    const hrefOf = (label: string) => [...links.periods, ...links.monthChips].find((p) => p.label === label)?.href;
    for (const p of periods.slice(0, 7)) {
      expect(hrefOf(p.label), p.label).toBe(`/dashboard?from=${p.range.from}&to=${p.range.to}`);
    }
    for (const d of [4, 7, 30, 90]) {
      const r = defaultRange(d, LIMA, NOW);
      expect(periods.some((p) => p.range.from === r.from && p.range.to === r.to)).toBe(true);
    }
  });

  it("de noche en Lima sigue siendo el día de Lima", () => {
    const late = ticketPeriods(LIMA, "2026-12-19T04:30:00.000Z");
    expect(late[0]!.range).toEqual({ from: "2026-12-17", to: "2026-12-17" });
    expect(late[5]!.range).toEqual({ from: "2026-12-01", to: "2026-12-18" });
  });

  it("en enero, los meses del año pasado llevan su año", () => {
    const jan = ticketPeriods(LIMA, "2027-01-05T18:00:00.000Z");
    expect(jan.slice(5).map((p) => p.label)).toEqual(["Este mes", "Diciembre 2026", "Noviembre 2026", "Octubre 2026"]);
    expect(jan[6]!.range).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("se leen de una vez: del más antiguo a hoy", () => {
    expect(ticketSpan(periods)).toEqual({ from: "2026-09-01", to: "2026-12-18" });
  });
});

describe("el ticket de cada periodo", () => {
  const periods = ticketPeriods(LIMA, NOW);
  const B = "22222222-2222-4222-8222-222222222222";

  it("es ingresos ÷ pedidos de todas las ventas del periodo, de todas las tiendas", () => {
    const rows = [
      row(STORE_A.id, "2026-12-17", 4, 600),
      row(B, "2026-12-17", 1, 100),
      row(STORE_A.id, "2026-12-16", 10, 1500),
      row(STORE_A.id, "2026-11-30", 2, 400),
      row(STORE_A.id, "2026-09-10", 5, 750),
    ];
    const out = ticketHistory(rows, plan([{ storeId: STORE_A.id, floor: "2026-07-04" }, { storeId: B, floor: "2026-07-04" }]), periods);
    const by = Object.fromEntries(out.map((r) => [r.label, r]));
    expect(by.Ayer).toMatchObject({ orders: 5, revenue: 700, aov: 140, countsFrom: null, missing: [] });
    expect(by["3 días"]).toMatchObject({ orders: 15, revenue: 2200, aov: 146.67 });
    expect(by.Noviembre).toMatchObject({ orders: 2, revenue: 400, aov: 200 });
    expect(by.Octubre).toMatchObject({ orders: 0, revenue: 0, aov: null });
    expect(by.Septiembre).toMatchObject({ orders: 5, aov: 150 });
    // 90 días empieza el 20-09: la venta del 10-09 no entra.
    expect(by["90 días"]).toMatchObject({ orders: 17, revenue: 2600 });
  });

  it("una tienda que empezó a contar dentro del periodo lo dice; antes, no entra", () => {
    const out = ticketHistory([], plan([{ storeId: STORE_A.id, floor: "2026-07-04" }, { storeId: B, floor: "2026-10-15" }]), periods, (id) =>
      id === B ? "Tienda Dos" : "Tienda Uno",
    );
    const by = Object.fromEntries(out.map((r) => [r.label, r]));
    expect(by.Octubre).toMatchObject({ countsFrom: "2026-10-15", missing: [] });
    expect(by["90 días"]).toMatchObject({ countsFrom: "2026-10-15", missing: [] });
    expect(by.Septiembre).toMatchObject({ countsFrom: null, missing: ["Tienda Dos"] });
    expect(by.Noviembre).toMatchObject({ countsFrom: null, missing: [] });
  });

  it("se compara como la celda: el que ves contra el de ese periodo", () => {
    expect(ticketChange(165, 170)).toBe(-2.94);
    expect(ticketChange(170, 165)).toBe(3.03);
    expect(ticketChange(165, null)).toBeNull();
    expect(ticketChange(165, 0)).toBeNull();
  });

  it("las fechas se escriben a mano, iguales en el servidor y el navegador", () => {
    expect(ticketRangeLabel({ from: "2026-12-17", to: "2026-12-17" })).toBe("17 dic");
    expect(ticketRangeLabel({ from: "2026-12-15", to: "2026-12-18" })).toBe("15 – 18 dic");
    expect(ticketRangeLabel({ from: "2026-09-20", to: "2026-12-18" })).toBe("20 sep – 18 dic");
    expect(ticketRangeLabel({ from: "2026-12-28", to: "2027-01-03" })).toBe("28 dic 2026 – 3 ene 2027");
  });
});

describe("la celda abre el panel", () => {
  const range = { from: "2026-12-15", to: "2026-12-18" };
  const okOrigin = {
    status: "ok" as const,
    rows: [row(STORE_A.id, "2026-12-16", 4, 660)],
    prevRows: null,
    plan: plan([{ storeId: STORE_A.id, floor: "2026-07-04" }]),
  };
  const ticket = { tienda: null, range, meta: "15 – 18 dic · Tienda Uno" };

  it("con todas las ventas, «Ticket promedio» es un botón que abre un diálogo", () => {
    const h = periodHeadline({ stores: [STORE_A], range, currency: "PEN", rollups: [], prevRollups: [], origin: okOrigin });
    const html = renderToStaticMarkup(createElement(PeriodFigures, { h, currency: "PEN", ticket }));
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("Ticket promedio<span class=\"sr-only\">: ver en otros periodos</span>");
    expect(html).toMatch(/S\/\s?165/);
  });

  it("sin `ticket`, o con solo los pedidos del bot, la celda se queda como cifra", () => {
    const h = periodHeadline({ stores: [STORE_A], range, currency: "PEN", rollups: [], prevRollups: [], origin: okOrigin });
    expect(renderToStaticMarkup(createElement(PeriodFigures, { h, currency: "PEN" }))).not.toContain("aria-haspopup");
    const bot = periodHeadline({ stores: [STORE_A], range, currency: "PEN", rollups: [], prevRollups: [], origin: { status: "sin_migracion" } });
    const html = renderToStaticMarkup(createElement(PeriodFigures, { h: bot, currency: "PEN", ticket }));
    expect(html).toContain("Ticket promedio del bot");
    expect(html).not.toContain("aria-haspopup");
  });

  it("el panel pone cada periodo con su ticket y lo compara con el que se ve", () => {
    const periods = ticketPeriods(LIMA, NOW);
    const rows = ticketHistory(
      [row(STORE_A.id, "2026-12-16", 4, 660), row(STORE_A.id, "2026-11-10", 10, 1700)],
      plan([{ storeId: STORE_A.id, floor: "2026-07-04" }]),
      periods,
    );
    const data: TicketHistoryResponse = { status: "ok", rows, notCounted: ["Tienda Tres"], timezone: LIMA };
    const html = renderToStaticMarkup(
      createElement(TicketPanelBody, {
        load: { state: "done", data, at: 0 },
        viewed: { range, aov: 165, orders: 4 },
        currency: "PEN",
        onRetry: () => {},
      }),
    );
    for (const label of ["Últimos días", "Por mes", "Ayer", "3 días", "90 días", "Este mes", "Noviembre", "Octubre", "Septiembre"]) {
      expect(html).toContain(label);
    }
    // «3 días» es el que se ve: lo dice y no se compara consigo mismo.
    expect(html).toContain("El que ves");
    expect(html).toContain("es este");
    // Noviembre: S/ 170 → el que se ve (165) está −2.9 % debajo.
    expect(html).toContain("−2.9");
    expect(html).toContain("sin ventas");
    expect(html).toContain("Tienda Tres todavía no cuenta todas sus ventas en Kapta");
  });

  it("cargando, sin la migración o con error lo dice; nunca ceros", () => {
    const viewed = { range, aov: 165, orders: 4 };
    const render = (load: Parameters<typeof TicketPanelBody>[0]["load"]) =>
      renderToStaticMarkup(createElement(TicketPanelBody, { load, viewed, currency: "PEN", onRetry: () => {} }));
    expect(render({ state: "loading" })).toContain('aria-busy="true"');
    expect(render({ state: "failed" })).toContain("Reintentar");
    expect(render({ state: "done", data: { status: "sin_migracion" }, at: 0 })).toContain("Falta aplicar la migración 0268");
    expect(render({ state: "done", data: { status: "error", message: "boom" }, at: 0 })).toContain("boom");
  });
});

describe("lo conecta todo", () => {
  it("el Consolidado y la vista de una tienda le pasan el rango y el alcance", () => {
    const page = read("app/dashboard/page.tsx");
    expect(page).toContain("ticket={{ tienda: null, range, meta: links.periodMeta }}");
    expect(page).toContain("<PeriodFigures h={h} currency={currency} ticket={ticket} />");
    const dash = read("components/executive-dashboard.tsx");
    expect(dash).toContain('ticket={{ tienda: scope === "all" ? null : scope, range, meta: periodMeta }}');
    expect(dash).toContain("{ticket && period ? (");
  });

  it("el panel lee al abrirse, con las puertas de la página", () => {
    const route = read("app/api/dashboard/ticket/route.ts");
    expect(route).toContain("role.isVendedoraOnly || role.isRiderOnly || !stores.length");
    expect(route).toContain("accessible.filter((s) => s.id === tienda)");
    expect(route).toContain("getOriginRows(");
    expect(route).toContain("ticketSpan(periods)");
    const ui = read("components/ticket-history.tsx");
    expect(ui).toContain("fetch(`/api/dashboard/ticket${qs}`");
    expect(ui).toContain("onPointerEnter={prefetch}");
  });
});
