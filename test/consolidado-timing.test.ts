// Una semana midiendo el Consolidado (16-11-2026).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CONSOLIDADO_TIMING_UNTIL, consolidadoTimer, measureConsolidadoBlock } from "@/lib/consolidado-timing";

describe("consolidadoTimer", () => {
  it("anota cada consulta, el total, la más lenta y si fue en frío", async () => {
    let clock = 0;
    const lines: string[] = [];
    const timer = consolidadoTimer({ now: () => clock, log: (l) => lines.push(l), until: "2999-01-01T00:00:00Z" });
    const a = timer.time("rollups", Promise.resolve(1).then((v) => { clock += 300; return v; }));
    expect(await a).toBe(1);
    const b = timer.time("pedidos", Promise.reject(new Error("x")).finally(() => { clock += 900; }));
    await expect(b).rejects.toThrow("x");
    const line = timer.done({ tiendas: 2 })!;
    expect(line).toMatchObject({ totalMs: 1200, cold: true, slowest: "pedidos", tiendas: 2, ms: { rollups: 300, pedidos: 900 } });
    expect(lines[0]).toMatch(/^\[consolidado-timing\] \{/);
    // La segunda página de la misma instancia ya no es en frío.
    expect(consolidadoTimer({ now: () => 0, log: () => {}, until: "2999-01-01T00:00:00Z" }).done()).toMatchObject({ cold: false, bloque: "principal" });
  });

  it("cada bloque diferido registra su tiempo incluso si falla y conserva su resultado", async () => {
    const date = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-05T12:00:00Z"));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(measureConsolidadoBlock("pulso", async () => 10)).resolves.toBe(10);
      await expect(measureConsolidadoBlock("ltv", async () => { throw new Error("consulta"); })).rejects.toThrow("consulta");
      const logs = info.mock.calls.map(([line]) => JSON.parse(String(line).replace("[consolidado-timing] ", "")));
      expect(logs).toEqual([
        { bloque: "pulso", totalMs: expect.any(Number), ok: true },
        { bloque: "ltv", totalMs: expect.any(Number), ok: false },
      ]);
    } finally {
      info.mockRestore();
      date.mockRestore();
    }
  });

  it("pasada la semana conserva el resultado sin escribir tiempos", async () => {
    expect(CONSOLIDADO_TIMING_UNTIL).toBe("2026-12-10T05:00:00Z");
    const lines: string[] = [];
    expect(consolidadoTimer({ log: (l) => lines.push(l), until: "2000-01-01T00:00:00Z" }).done()).toBeNull();
    expect(lines).toEqual([]);
    const date = vi.spyOn(Date, "now").mockReturnValue(Date.parse(CONSOLIDADO_TIMING_UNTIL));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(measureConsolidadoBlock("operacion", async () => 42)).resolves.toBe(42);
      expect(info).not.toHaveBeenCalled();
    } finally {
      date.mockRestore();
      info.mockRestore();
    }
  });

  it("el Consolidado mide su bloque principal", () => {
    const page = readFileSync(resolve(process.cwd(), "app/dashboard/page.tsx"), "utf8");
    expect(page).toContain("const timer = consolidadoTimer();");
    expect(page).toContain('t("rollups", getRollups(storeIds, range))');
    expect(page).toContain("timer.done(");
  });
});
