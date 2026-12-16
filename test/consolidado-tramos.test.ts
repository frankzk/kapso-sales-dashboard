import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createServerSupabaseMock } = vi.hoisted(() => ({
  createServerSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  createServerSupabase: createServerSupabaseMock,
  createAdminSupabase: vi.fn(),
}));

import { getCampaignLeadsForDashboard, mapLimit, recencySlices } from "@/lib/access";

// Consolidado lento (owner, 16-12-2026: «mucho en cargarlo de consolidado,
// demasiado»). Las ~120.000 filas del mes se pedían de a 1.000, una página
// detrás de otra; ahora se piden por días, varios a la vez. Estas pruebas fijan
// que los tramos cubren el rango entero sin solaparse y que la cohorte de
// anuncios sale completa y en orden.

describe("recencySlices", () => {
  it("un día es un solo tramo con los mismos límites", () => {
    expect(recencySlices("2026-12-15T05:00:00.000Z", "2026-12-16T04:59:59.999999Z")).toEqual([
      { floor: "2026-12-15T05:00:00.000Z", ceil: "2026-12-16T04:59:59.999999Z" },
    ]);
  });

  it("30 días son cuatro tramos, del más reciente al más antiguo, pegados y sin solaparse", () => {
    const slices = recencySlices("2026-11-16T05:00:00.000Z", "2026-12-16T04:59:59.999999Z");
    expect(slices).toHaveLength(4);
    expect(slices[0]!.ceil).toBe("2026-12-16T04:59:59.999999Z");
    expect(slices[3]!.floor).toBe("2026-11-16T05:00:00.000Z");
    // Siete días y medio cada uno.
    expect(slices[2]!.floor).toBe("2026-11-23T17:00:00.000Z");
    for (let i = 1; i < slices.length; i++) {
      // El techo del más antiguo es un microsegundo antes del piso del más reciente.
      expect(slices[i]!.ceil).toBe(new Date(Date.parse(slices[i - 1]!.floor) - 1).toISOString().replace(/Z$/, "999Z"));
    }
  });

  it("dos días son dos tramos; nunca más tramos que días", () => {
    expect(recencySlices("2026-12-14T05:00:00.000Z", "2026-12-16T04:59:59.999999Z")).toEqual([
      { floor: "2026-12-15T05:00:00.000Z", ceil: "2026-12-16T04:59:59.999999Z" },
      { floor: "2026-12-14T05:00:00.000Z", ceil: "2026-12-15T04:59:59.999999Z" },
    ]);
  });

  it("un rango raro no se corta", () => {
    expect(recencySlices("x", "y")).toEqual([{ floor: "x", ceil: "y" }]);
  });
});

describe("mapLimit", () => {
  it("respeta el máximo a la vez y devuelve en el orden de entrada", async () => {
    let live = 0;
    let peak = 0;
    const out = await mapLimit([30, 10, 20, 5, 15, 25], 3, async (ms, i) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, ms));
      live--;
      return i;
    });
    expect(out).toEqual([0, 1, 2, 3, 4, 5]);
    expect(peak).toBe(3);
  });

  it("un error rechaza el conjunto", async () => {
    await expect(mapLimit([1, 2], 2, async (x) => {
      if (x === 2) throw new Error("falló el lote");
      return x;
    })).rejects.toThrow("falló el lote");
  });
});

interface Row {
  id: string;
  store_id: string;
  source: string;
  first_seen_at: string;
}

const STORE = "aaaaaaaa-0000-4000-8000-000000000001";
const CURSOR_RE = /^first_seen_at\.lt\."([^"]+)",and\(first_seen_at\.eq\."([^"]+)",id\.lt\.([0-9a-f-]+)\)$/;

function micros(iso: string): number {
  const fraction = /\.(\d+)/.exec(iso)?.[1] ?? "";
  return Date.parse(iso) * 1000 + Number(`${fraction}000000`.slice(3, 6));
}

let seq = 0;
function uuid(): string {
  seq += 1;
  const scrambled = (Math.imul(seq, 2654435761) >>> 0).toString(16).padStart(8, "0");
  return `${scrambled}-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
}

/** PostgREST de mentira para la cohorte: sin `range` (OFFSET), solo cursor. */
function serve(table: Row[], opts: { fail?: boolean } = {}) {
  const sorted = [...table].sort((a, b) => micros(b.first_seen_at) - micros(a.first_seen_at) || (a.id < b.id ? 1 : -1));
  const queries: { eq: Record<string, string>; gte: string; lte: string; or: string | null }[] = [];
  createServerSupabaseMock.mockResolvedValue({
    from: (name: string) => {
      expect(name).toBe("leads");
      const st = { eq: {} as Record<string, string>, gte: "", lte: "", or: null as string | null };
      const order: string[] = [];
      const q = {
        select: () => q,
        eq: (c: string, v: string) => ((st.eq[c] = v), q),
        gte: (c: string, v: string) => (expect(c).toBe("first_seen_at"), (st.gte = v), q),
        lte: (c: string, v: string) => (expect(c).toBe("first_seen_at"), (st.lte = v), q),
        or: (f: string) => ((st.or = f), q),
        order: (c: string, o: { ascending: boolean }) => (order.push(`${c}.${o.ascending ? "asc" : "desc"}`), q),
        limit: async (n: number) => {
          queries.push({ eq: { ...st.eq }, gte: st.gte, lte: st.lte, or: st.or });
          expect(order).toEqual(["first_seen_at.desc", "id.desc"]);
          if (opts.fail) return { data: null, error: { message: "canceling statement due to statement timeout" } };
          const cursor = st.or ? CURSOR_RE.exec(st.or) : null;
          const c = cursor ? micros(cursor[1]!) : null;
          const rows = sorted.filter((r) => {
            if (Object.entries(st.eq).some(([k, v]) => (r as unknown as Record<string, string>)[k] !== v)) return false;
            const m = micros(r.first_seen_at);
            if (m < micros(st.gte) || m > micros(st.lte)) return false;
            return c == null || m < c || (m === c && r.id < cursor![3]!);
          });
          return { data: rows.slice(0, n).map((r) => ({ ...r })), error: null };
        },
      };
      return q;
    },
  });
  return { queries, sorted };
}

beforeEach(() => {
  createServerSupabaseMock.mockReset();
  seq = 0;
});

describe("getCampaignLeadsForDashboard: por cursor y por días, ya no con OFFSET", () => {
  const RANGE = { from: "2026-12-01", to: "2026-12-15" };
  const TZ = "America/Lima";

  it("trae cada lead de anuncio del periodo una vez, del más reciente al más antiguo", async () => {
    const tie = "2026-12-10T15:00:00.123456+00:00";
    const table: Row[] = [
      // 1.300 leads de anuncio en el mismo instante: dos páginas en ese día.
      ...Array.from({ length: 1300 }, () => ({ id: uuid(), store_id: STORE, source: "meta_ad", first_seen_at: tie })),
      ...Array.from({ length: 900 }, (_, i) => ({
        id: uuid(),
        store_id: STORE,
        source: "meta_ad",
        first_seen_at: new Date(Date.parse("2026-12-01T05:00:00Z") + i * 1_400_000).toISOString(),
      })),
      // No son de anuncio, o están fuera del periodo en hora de Lima.
      { id: uuid(), store_id: STORE, source: "organic", first_seen_at: "2026-12-05T12:00:00Z" },
      { id: uuid(), store_id: STORE, source: "meta_ad", first_seen_at: "2026-12-01T04:59:59.999999Z" },
      { id: uuid(), store_id: STORE, source: "meta_ad", first_seen_at: "2026-12-16T05:00:00Z" },
    ];
    const { queries, sorted } = serve(table);

    const rows = await getCampaignLeadsForDashboard(STORE, RANGE, TZ);

    const want = sorted.filter(
      (r) => r.source === "meta_ad" && micros(r.first_seen_at) >= micros("2026-12-01T05:00:00Z") && micros(r.first_seen_at) < micros("2026-12-16T05:00:00Z"),
    );
    expect(want).toHaveLength(2200);
    expect(rows.map((r) => r.id)).toEqual(want.map((r) => r.id));
    expect(queries.every((q) => q.eq.store_id === STORE && q.eq.source === "meta_ad")).toBe(true);
    // Quince días de Lima, cuatro tramos.
    expect(queries.filter((q) => q.or === null)).toHaveLength(4);
  });

  it("un error de la base sigue siendo un error de la cohorte, no una cohorte corta", async () => {
    serve([{ id: uuid(), store_id: STORE, source: "meta_ad", first_seen_at: "2026-12-05T12:00:00Z" }], { fail: true });
    await expect(getCampaignLeadsForDashboard(STORE, RANGE, TZ)).rejects.toThrow(
      "No se pudo cargar la cohorte de adquisición Meta: canceling statement due to statement timeout",
    );
  });
});

describe("«Operación» del Consolidado: páginas en paralelo sin pisarse", () => {
  it("la primera página va sola y, si llega llena, las demás de a cuatro, en orden y sin repetir", async () => {
    const { readPages } = await import("@/lib/mom-owner-summary-access");
    const table = Array.from({ length: 5_432 }, (_, i) => i);
    const calls: [number, number][] = [];
    let live = 0;
    let peak = 0;
    const rows = await readPages<number>("order_master", async (from, to) => {
      calls.push([from, to]);
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 1));
      live--;
      return { data: table.slice(from, to + 1), error: null };
    });
    expect(rows).toEqual(table);
    expect(calls[0]).toEqual([0, 999]);
    expect(peak).toBe(4);
    // Seis páginas con datos; la tanda que trae la sexta (corta) no pide una séptima tanda.
    expect(calls).toHaveLength(1 + 8);
  });

  it("una lectura corta es una sola consulta", async () => {
    const { readPages } = await import("@/lib/mom-owner-summary-access");
    const load = vi.fn(async () => ({ data: [1, 2, 3], error: null }));
    expect(await readPages("dispatch_manifests", load)).toEqual([1, 2, 3]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("un error de cualquier página es un error de la lectura", async () => {
    const { readPages } = await import("@/lib/mom-owner-summary-access");
    await expect(
      readPages<number>("shipments", async (from) =>
        from === 2000 ? { data: null, error: { message: "timeout" } } : { data: Array.from({ length: 1000 }, () => 1), error: null },
      ),
    ).rejects.toThrow("shipments: timeout");
  });

  it("cada consulta paginada ordena al final por una columna única", () => {
    const src = readFileSync(resolve(process.cwd(), "lib/mom-owner-summary-access.ts"), "utf8").replace(/\s+/g, " ");
    const ranges = src.split(".range(from, to)").slice(0, -1);
    expect(ranges.length).toBeGreaterThanOrEqual(8);
    for (const before of ranges) expect(before.trimEnd().endsWith('.order("id", { ascending: true })')).toBe(true);
  });
});
