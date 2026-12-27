// CPA del periodo (owner, 06-12-2026; MOM §17.7). «Suma las cuentas y
// divídelo entre los pedidos de la tienda»: el gasto de Meta de todas las
// cuentas ÷ todos los pedidos, solo en los días con el gasto completo.

import { describe, expect, it } from "vitest";
import type { OriginDayRow, OriginSalesResult } from "@/lib/consolidado-origen";
import {
  USD_TO_PEN,
  cpaWindow,
  lastCompleteSpendDay,
  periodCpa,
  periodCpaResult,
  type CpaStoreInput,
  type MetaSyncState,
} from "@/lib/periodo-cpa";

const sync = (storeId: string, over: Partial<MetaSyncState> = {}): MetaSyncState => ({
  storeId,
  lastRunAt: "2026-12-06T13:15:00.000Z",
  status: "ok",
  error: null,
  ...over,
});

const day = (storeId: string, date: string, orders: number, channel: OriginDayRow["channel"] = "bot_kapso"): OriginDayRow => ({
  storeId,
  date,
  channel,
  orders,
  revenue: orders * 100,
  cancelled: 0,
});

/** Kenku Perú: del 1 al 6 de diciembre, 10 pedidos al día (6 del bot y 4 de asesora). */
const kenkuRows: OriginDayRow[] = ["01", "02", "03", "04", "05", "06"].flatMap((d) => [
  day("kenku-pe", `2026-12-${d}`, 6, "bot_kapso"),
  day("kenku-pe", `2026-12-${d}`, 4, "asesora"),
]);

const input = (over: Partial<CpaStoreInput> = {}): CpaStoreInput => ({
  storeId: "kenku-pe",
  currency: "PEN",
  sync: sync("kenku-pe"),
  sales: { from: "2026-12-01", to: "2026-12-06" },
  window: { from: "2026-12-01", to: "2026-12-05" },
  spend: [],
  ...over,
});

describe("lastCompleteSpendDay", () => {
  it("la lectura de las 08:15 de Lima trae entero el día anterior", () => {
    expect(lastCompleteSpendDay("2026-12-06T13:15:00.000Z", "America/Lima")).toBe("2026-12-05");
  });

  it("la de las 05:15 todavía no: Meta puede seguir reportando el día anterior", () => {
    // 26-12-2026: a las 05:15 la cuenta Kenku Per 9 traía un 10 % del día 25.
    expect(lastCompleteSpendDay("2026-12-26T10:15:00.000Z", "America/Lima")).toBe("2026-12-24");
  });

  it("desde las 08:00 en punto cuenta el día anterior; a las 07:59, no", () => {
    expect(lastCompleteSpendDay("2026-12-06T13:00:00.000Z", "America/Lima")).toBe("2026-12-05");
    expect(lastCompleteSpendDay("2026-12-06T12:59:00.000Z", "America/Lima")).toBe("2026-12-04");
  });

  it("cuenta en el día de la tienda, no en UTC", () => {
    // 03:00 UTC del 6 son las 22:00 del 5 en Lima: el último día completo es el 4.
    expect(lastCompleteSpendDay("2026-12-06T03:00:00.000Z", "America/Lima")).toBe("2026-12-04");
  });

  it("a medianoche de Lima la última lectura sigue siendo la de ayer", () => {
    // 05:00 UTC del 6 son las 00:00 del 6 en Lima: una lectura justo a medianoche es de madrugada.
    expect(lastCompleteSpendDay("2026-12-06T05:00:00.000Z", "America/Lima")).toBe("2026-12-04");
  });

  it("cruza el cambio de mes", () => {
    expect(lastCompleteSpendDay("2026-12-01T13:15:00.000Z", "America/Lima")).toBe("2026-11-30");
    expect(lastCompleteSpendDay("2026-12-01T10:15:00.000Z", "America/Lima")).toBe("2026-11-29");
  });
});

describe("cpaWindow", () => {
  const sales = { from: "2026-12-01", to: "2026-12-06" };

  it("corta la ventana de ventas en el último día completo", () => {
    expect(cpaWindow(sales, "2026-12-05")).toEqual({ from: "2026-12-01", to: "2026-12-05" });
  });

  it("un periodo que ya terminó no se alarga", () => {
    expect(cpaWindow({ from: "2026-11-01", to: "2026-11-30" }, "2026-12-05")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("sin un día completo dentro (p. ej. «Hoy»), null", () => {
    expect(cpaWindow({ from: "2026-12-06", to: "2026-12-06" }, "2026-12-05")).toBeNull();
    expect(cpaWindow(sales, null)).toBeNull();
  });
});

describe("periodCpa", () => {
  it("suma las cuentas (US$ a soles a 3.50) y divide entre TODOS los pedidos de esos días", () => {
    const res = periodCpa(
      [input({ spend: [{ currency: "USD", spend: 100 }, { currency: "PEN", spend: 50 }, { currency: "usd", spend: 20 }] })],
      kenkuRows,
    );
    const [k] = res.stores;
    expect(k!.state).toBe("ok");
    expect(k!.spend).toBe(120 * USD_TO_PEN + 50); // 470
    expect(k!.orders).toBe(50); // del 1 al 5: el 6 todavía no tiene su gasto
    expect(k!.cpa).toBeCloseTo(9.4);
    expect(k!.cut).toBe(true);
    expect(k!.byCurrency).toEqual([
      { currency: "USD", spend: 120 },
      { currency: "PEN", spend: 50 },
    ]);
    expect(res).toMatchObject({ currency: "PEN", spend: 470, orders: 50, through: "2026-12-05", cut: true, converted: true });
    expect(res.cpa).toBeCloseTo(9.4);
  });

  it("cuenta los pedidos de asesora también, no solo los del bot", () => {
    const res = periodCpa([input({ spend: [{ currency: "PEN", spend: 100 }] })], kenkuRows.filter((r) => r.channel === "bot_kapso"));
    expect(res.stores[0]!.orders).toBe(30);
    expect(periodCpa([input({ spend: [{ currency: "PEN", spend: 100 }] })], kenkuRows).stores[0]!.orders).toBe(50);
  });

  it("no cuenta pedidos de otra tienda", () => {
    const res = periodCpa([input({ spend: [{ currency: "PEN", spend: 100 }] })], [...kenkuRows, day("otra", "2026-12-02", 99)]);
    expect(res.orders).toBe(50);
  });

  it("otra moneda no se suma y se avisa", () => {
    const res = periodCpa([input({ spend: [{ currency: "PEN", spend: 100 }, { currency: "EUR", spend: 40 }] })], kenkuRows);
    expect(res.stores[0]!.spend).toBe(100);
    expect(res.unknownCurrencies).toEqual(["EUR"]);
    expect(res.converted).toBe(false);
  });

  it("sin cortar: el periodo ya terminó y todo su gasto está", () => {
    const res = periodCpa([input({ window: { from: "2026-12-01", to: "2026-12-06" }, spend: [{ currency: "PEN", spend: 120 }] })], kenkuRows);
    expect(res.cut).toBe(false);
    expect(res.orders).toBe(60);
    expect(res.cpa).toBe(2);
  });

  it("gasto sin pedidos: CPA null, nunca infinito", () => {
    const res = periodCpa([input({ spend: [{ currency: "PEN", spend: 100 }] })], []);
    expect(res.stores[0]!.cpa).toBeNull();
    expect(res.cpa).toBeNull();
    expect(res.spend).toBe(100);
  });

  it("los estados: sin Meta, sincronización fallida y sin un día completo no entran al total", () => {
    const res = periodCpa(
      [
        input({ storeId: "a", sync: null }),
        input({ storeId: "b", sync: sync("b", { status: "error" }) }),
        input({ storeId: "c", sync: sync("c", { lastRunAt: null }) }),
        input({ storeId: "d", window: null }),
      ],
      [day("a", "2026-12-01", 5), day("b", "2026-12-01", 5)],
    );
    expect(res.stores.map((s) => s.state)).toEqual(["sin_meta", "sin_sync", "sin_sync", "sin_dias"]);
    expect(res).toMatchObject({ orders: 0, cpa: null, currency: null, noMeta: ["a"], noSync: ["b", "c"], noDays: ["d"] });
  });

  it("una sincronización parcial cuenta, pero se avisa", () => {
    const res = periodCpa([input({ sync: sync("kenku-pe", { status: "partial" }), spend: [{ currency: "PEN", spend: 100 }] })], kenkuRows);
    expect(res.stores[0]!.state).toBe("ok");
    expect(res.partial).toEqual(["kenku-pe"]);
  });

  it("varias tiendas en la misma moneda: un solo total", () => {
    const res = periodCpa(
      [
        input({ spend: [{ currency: "PEN", spend: 300 }] }),
        input({ storeId: "aurela", spend: [{ currency: "PEN", spend: 200 }], window: { from: "2026-12-01", to: "2026-12-04" } }),
      ],
      [...kenkuRows, day("aurela", "2026-12-01", 25), day("aurela", "2026-12-05", 99)],
    );
    expect(res).toMatchObject({ currency: "PEN", spend: 500, orders: 75, cpa: round2(500 / 75), through: null, cut: true });
  });

  it("tiendas en monedas distintas: no hay total, cada una con su CPA", () => {
    const res = periodCpa(
      [input({ spend: [{ currency: "PEN", spend: 100 }] }), input({ storeId: "co", currency: "COP", spend: [{ currency: "COP", spend: 500000 }] })],
      [...kenkuRows, day("co", "2026-12-02", 10)],
    );
    expect(res.currency).toBeNull();
    expect(res.spend).toBeNull();
    expect(res.cpa).toBeNull();
    expect(res.stores.map((s) => s.cpa)).toEqual([2, 50000]);
  });
});

describe("periodCpaResult", () => {
  const ok = { status: "ok", rows: kenkuRows, prevRows: null, plan: {} } as unknown as OriginSalesResult;

  it("sin la cabecera de todas las ventas no hay CPA (su divisor serían solo los del bot)", () => {
    expect(periodCpaResult({ status: "ok", inputs: [input()] }, { status: "sin_migracion" })).toBeNull();
    expect(periodCpaResult({ status: "sin_ventas" }, ok)).toBeNull();
  });

  it("un fallo se dice; no se vuelve un CPA en cero", () => {
    expect(periodCpaResult({ status: "error", message: "rls" }, ok)).toEqual({ status: "error", message: "rls" });
  });

  it("con todo, el CPA de las filas de la cabecera", () => {
    const res = periodCpaResult({ status: "ok", inputs: [input({ spend: [{ currency: "PEN", spend: 100 }] })] }, ok);
    expect(res?.status === "ok" && res.cpa.cpa).toBe(2);
  });
});

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
