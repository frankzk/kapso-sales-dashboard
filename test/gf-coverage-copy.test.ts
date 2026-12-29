// La última cobertura de GF que Kapta conoce (owner, 29-12-2026: «ya quité Cieneguilla, revisa que Kapta ya no la
// ofrezca»): GF rechazaba a veces la lectura (RATE_LIMITED) y la ficha volvía a ofrecer GF. Datos FICTICIOS.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeGfCoverageCopy, gfCoverageCopy, gfCoverageGap, readGfCoverageCopy, type GfCoverageRate } from "@/lib/gf-coverage";

const coverage = vi.fn();
vi.mock("@/lib/gf-courier", () => ({ gfCourier: { coverage } }));
vi.mock("@/lib/crypto", () => ({ decryptOrNull: (v: string | null) => (v ? "tok" : null) }));
let row: { cursor: string | null; last_run_at: string } | null = null;
let token: string | null = "enc";
let saveError: { message: string } | null = null;
const upsert = vi.fn(async (r: { cursor: string; last_run_at: string }) => {
  if (!saveError) row = { cursor: r.cursor, last_run_at: r.last_run_at };
  return { error: saveError };
});
vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const q = {
        select: () => q, eq: () => q, upsert,
        maybeSingle: async () => ({ data: table === "stores" ? { gf_courier_api_token_enc: token } : row, error: null }),
      };
      return q;
    },
  }),
}));
const { loadGfCoveredUbigeos } = await import("@/lib/gf-coverage-server");

const CIENEGUILLA = "150109", MIRAFLORES = "150122";
const rate = (ubigeo: string, extra: Partial<GfCoverageRate> = {}) =>
  ({ id: "r", ubigeo, district: "x", fee_minor: 1700, enabled: true, valid_from: "2026-11-01", valid_until: null, ...extra });
const WITH = { ok: true, data: [rate(CIENEGUILLA), rate(MIRAFLORES)] };
const WITHOUT = { ok: true, data: [rate(CIENEGUILLA, { enabled: false }), rate(MIRAFLORES)] };
const LIMITED = { ok: false, status: 429, timedOut: false, error: { code: "RATE_LIMITED", message: "Espera antes de volver a solicitar." } };
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const offered = async (district = "Cieneguilla") => gfCoverageGap(district, await loadGfCoveredUbigeos("store-1")) === null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-29T17:00:00Z");
  row = null; token = "enc"; saveError = null;
  coverage.mockReset(); upsert.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("la última cobertura conocida de GF", () => {
  it("lee GF una vez y con una copia de menos de 10 minutos no vuelve a preguntar", async () => {
    coverage.mockResolvedValue(WITHOUT);
    expect(await offered()).toBe(false);
    at("2026-12-29T17:09:00Z");
    expect(await offered()).toBe(false);
    expect(await offered("Miraflores")).toBe(true);
    expect(coverage).toHaveBeenCalledTimes(1);
  });

  it("GF rechaza la lectura: vale la última copia, aunque sea de hace dos horas", async () => {
    coverage.mockResolvedValueOnce(WITHOUT).mockResolvedValue(LIMITED);
    await offered();
    at("2026-12-29T19:01:00Z");
    expect(await offered()).toBe(false);
    expect(await offered("Miraflores")).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1); // el rechazo no pisa la copia ni la hace parecer reciente
    expect(coverage).toHaveBeenCalledTimes(3);
  });

  it("al volver GF, la copia vieja se reemplaza: el distrito retirado deja de ofrecerse", async () => {
    coverage.mockResolvedValueOnce(WITH).mockResolvedValue(WITHOUT);
    expect(await offered()).toBe(true);
    at("2026-12-29T17:11:00Z");
    expect(await offered()).toBe(false);
  });

  it("la copia se mira con el día de hoy: el último día fue ayer y ya no se ofrece", async () => {
    coverage.mockResolvedValueOnce({ ok: true, data: [rate(CIENEGUILLA, { valid_until: "2026-12-29" }), rate(MIRAFLORES)] }).mockResolvedValue(LIMITED);
    expect(await offered()).toBe(true);
    at("2026-12-30T14:00:00Z");
    expect(await offered()).toBe(false);
  });

  it("sin copia, con una de más de 7 días o sin token no bloquea nada: GF decide al crear la guía", async () => {
    coverage.mockResolvedValue(LIMITED);
    expect(await loadGfCoveredUbigeos("store-1")).toBeNull();
    row = { cursor: gfCoverageCopy(WITHOUT.data), last_run_at: "2026-12-22T16:59:00Z" };
    expect(await loadGfCoveredUbigeos("store-1")).toBeNull();
    row = { cursor: gfCoverageCopy(WITHOUT.data), last_run_at: "2026-12-22T17:01:00Z" };
    expect(await offered()).toBe(false);
    token = null;
    expect(await loadGfCoveredUbigeos("store-1")).toBeNull();
  });

  it("una respuesta sin tarifas no pisa la última copia buena", async () => {
    row = { cursor: gfCoverageCopy(WITHOUT.data), last_run_at: "2026-12-29T15:00:00Z" };
    coverage.mockResolvedValue({ ok: true, data: {} });
    expect(await loadGfCoveredUbigeos("store-1")).toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("si la copia no se puede guardar, la lectura sirve igual", async () => {
    saveError = { message: "sin permiso" };
    coverage.mockResolvedValue(WITHOUT);
    expect(await offered()).toBe(false);
  });

  it("guarda distrito, encendido y fechas —no la tarifa— y Configuración muestra cuántos cubre", () => {
    const copy = gfCoverageCopy(WITHOUT.data);
    expect(copy).not.toMatch(/fee|1700/);
    expect(readGfCoverageCopy(copy)).toEqual([
      { ubigeo: CIENEGUILLA, enabled: false, valid_from: "2026-11-01", valid_until: null },
      { ubigeo: MIRAFLORES, enabled: true, valid_from: "2026-11-01", valid_until: null },
    ]);
    expect(describeGfCoverageCopy(copy, "2026-12-29")).toBe("1 distrito con cobertura");
    expect(describeGfCoverageCopy(gfCoverageCopy(WITH.data), "2026-12-29")).toBe("2 distritos con cobertura");
    for (const bad of [null, "", "no es json", "{}"]) expect(readGfCoverageCopy(bad)).toBeNull();
  });
});
