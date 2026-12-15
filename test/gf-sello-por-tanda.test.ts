// La pasada de GF Courier deja de pedir y reescribir cada guía que no cambió (owner, 15-12-2026, con la factura de
// Vercel: «Optimizar GF Courier»). Datos FICTICIOS.
//
// EL COSTE (medido el 15-12-2026 en los registros de la base). Cada 20 minutos, ~1.100 guías vivas: por cada una, una
// lectura de su fila y una escritura de los relojes de lectura. Unas 3.000 lecturas y 3.000 escrituras por hora.
//
// LO QUE SE FIJA AQUÍ:
//   - el resultado en la base es EL MISMO con el camino de siempre y con el nuevo;
//   - las filas se leen de a 25 guías y el sello de las que no cambiaron va en una escritura por tanda;
//   - el sello son los mismos dos relojes (`last_report_at` y `api_report_at`): la cola de la pasada rota igual;
//   - la fila adelantada solo sirve para NO escribir: un cambio de verdad relee la guía;
//   - si la lectura por tandas falla, cada guía sigue el camino de siempre.
// Sin red ni base real.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  recompute: vi.fn(async () => undefined),
  admin: null as unknown,
  gf: new Map<string, { code: string; sub: string | null }>(),
  failReadAhead: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: h.recompute }));
vi.mock("@/lib/db", () => ({ createAdminSupabase: () => h.admin }));
vi.mock("@/lib/env", async (orig) => {
  const real = await orig<typeof import("@/lib/env")>();
  return { ...real, env: { ...real.env, cronSecret: () => "secreto" } };
});
vi.mock("@/lib/gf-courier-guide", () => ({
  loadGfStore: async () => ({ enabled: true, token: "tok" }),
  closeGhostGfGuide: async () => ({ closed: false }),
  confirmLeadsSalesInGf: async () => ({ candidates: 0, confirmed: 0, errors: [] }),
  createGfGuideFor: async () => ({ ok: true }),
  syncGfNoteFor: async () => "same",
}));
vi.mock("@/lib/gf-courier", async (orig) => ({
  ...(await orig<typeof import("@/lib/gf-courier")>()),
  gfCourier: {
    getOrder: async (_o: unknown, guide: string) => {
      const st = h.gf.get(guide);
      return st ? { ok: true, data: orderOf(guide, st.code, st.sub) } : { ok: false, error: { code: "NOT_FOUND", message: "x" } };
    },
    findByExternalId: async () => ({ ok: false, status: 404 }),
  },
}));

function orderOf(guide: string, code: string, sub: string | null = null) {
  return {
    tracking_id: guide, external_id: `#${guide}`, service: "COD_LIMA", status: { code, sub_status: sub, name: code, final: false },
    shipping_cost: 10, currency: "PEN", estimated_delivery_date: "2026-12-16", label_url: "x", tracking_url: null,
  };
}

type Row = Record<string, unknown> & { id: string };

const VIEJO = "2026-12-15T12:40:00+00:00";

function guia(n: number, over: Record<string, unknown> = {}): Row {
  const code = `GF${String(n).padStart(6, "0")}`;
  return {
    id: `ship-${n}`, store_id: "store-1", order_id: `order-${n}`, courier: "gf_courier", guide_code: code, external_order_number: code,
    delivery_status: "en_ruta", status_category: "in_route", reported_status: "OUT_FOR_DELIVERY", quoted_delivery_cost: 10,
    preparation_state: "listo_despacho", custody_state: "courier", ready_at: "2026-12-14T15:00:00+00:00",
    custody_transferred_at: "2026-12-14T18:00:00+00:00", next_followup_at: null, returned_at: null, returned_source: null,
    closed_at: null, delivered_source: null, dispatched_at: "2026-12-14T18:00:00+00:00",
    last_report_at: VIEJO, api_report_at: VIEJO, updated_at: VIEJO,
    ...over,
  };
}

interface Call {
  table: string;
  op: "select" | "update" | "insert" | "upsert";
  filters: [string, string, unknown][];
  patch?: Record<string, unknown>;
}

/** Doble de PostgREST con memoria: aplica los `update`, devuelve copias al leer y anota cada consulta. */
function fakeDb(initial: Row[]) {
  const rows = initial.map((r) => ({ ...r }));
  const calls: Call[] = [];
  const events: Record<string, unknown>[] = [];
  const matches = (row: Row, filters: Call["filters"]) =>
    filters.every(([kind, col, val]) => {
      if (kind === "eq") return row[col] === val;
      if (kind === "in") return (val as unknown[]).includes(row[col]);
      if (kind === "is") return (row[col] ?? null) === val;
      return true;
    });
  const run = (q: Call) => {
    calls.push({ ...q, filters: [...q.filters] });
    if (q.table === "shipments") {
      if (h.failReadAhead && q.op === "select" && q.filters.some(([k, col]) => k === "in" && col === "guide_code")) {
        return { data: null, error: { message: "timeout" } };
      }
      const hit = rows.filter((r) => matches(r, q.filters));
      if (q.op === "update") {
        // Como el disparador de la base: `last_report_at` mueve `updated_at`.
        for (const r of hit) Object.assign(r, q.patch, "last_report_at" in (q.patch ?? {}) ? { updated_at: q.patch!.last_report_at } : {});
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      if (q.op === "select") return { data: hit.map((r) => ({ ...r })), error: null };
    }
    if (q.table === "order_events" && q.op === "insert") events.push(q.patch ?? {});
    return { data: [], error: null };
  };
  const admin = {
    from(table: string) {
      const q: Call = { table, op: "select", filters: [] };
      const b: Record<string, unknown> = {};
      const same = () => b;
      for (const m of ["select", "order", "limit", "not", "or", "lt", "match"]) b[m] = same;
      b.update = (patch: Record<string, unknown>) => { q.op = "update"; q.patch = patch; return b; };
      b.insert = (payload: Record<string, unknown>) => { q.op = "insert"; q.patch = payload; return b; };
      b.upsert = (payload: Record<string, unknown>) => { q.op = "upsert"; q.patch = payload; return b; };
      for (const kind of ["eq", "in", "is"]) b[kind] = (col: string, val: unknown) => { q.filters.push([kind, col, val]); return b; };
      b.maybeSingle = async () => { const out = run(q); return { data: (out.data as unknown[] | null)?.[0] ?? null, error: out.error }; };
      b.single = b.maybeSingle;
      b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run(q)).then(ok, ko);
      return b;
    },
  };
  const on = (table: string, op: Call["op"]) => calls.filter((c) => c.table === table && c.op === op);
  return { admin: admin as never, rows, calls, events, on };
}

/** Las filas sin los relojes, que por definición son «ahora». */
const sinRelojes = (rows: Row[]) => rows.map(({ last_report_at: _a, api_report_at: _b, updated_at: _c, ...rest }) => rest);
const releidas = (rows: Row[]) => rows.filter((r) => r.last_report_at !== VIEJO && r.api_report_at !== VIEJO && r.updated_at !== VIEJO).map((r) => r.id).sort();

/** Una tanda con de todo. */
const escenario = () => ({
  filas: [
    guia(1), // sigue en ruta: sin novedad
    guia(2), // sin novedad
    guia(3), // GF la entregó
    guia(4, { reported_status: "LOST" }), // estado que no traducimos, ya registrado
    guia(5), // estado que no traducimos, nuevo
    guia(6, { delivery_status: "pendiente", status_category: "pending", reported_status: "CREATED", preparation_state: null, custody_state: "empresa", dispatched_at: null }), // salió a ruta
  ],
  gf: new Map<string, { code: string; sub: string | null }>([
    ["GF000001", { code: "OUT_FOR_DELIVERY", sub: null }],
    ["GF000002", { code: "OUT_FOR_DELIVERY", sub: null }],
    ["GF000003", { code: "DELIVERED", sub: null }],
    ["GF000004", { code: "LOST", sub: null }],
    ["GF000005", { code: "LOST", sub: null }],
    ["GF000006", { code: "OUT_FOR_DELIVERY", sub: null }],
  ]),
});

beforeEach(() => {
  h.recompute.mockClear();
  h.failReadAhead = false;
  h.gf = new Map();
  // GF no da la hora del cambio: el aplicador sella con «ahora». Reloj fijo para comparar dos corridas.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T13:00:00.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("applyGfSnapshot con la fila de la pasada", () => {
  it("deja la base IGUAL que el camino de siempre", async () => {
    const { applyGfSnapshot } = await import("@/lib/gf-courier-track");
    const { filas, gf } = escenario();

    const antes = fakeDb(filas);
    const resAntes: string[] = [];
    for (const [guide, st] of gf) resAntes.push((await applyGfSnapshot(orderOf(guide, st.code, st.sub) as never, antes.admin)).outcome);
    resAntes.push((await applyGfSnapshot(orderOf("GF999999", "DELIVERED") as never, antes.admin)).outcome);
    const recalculosAntes = h.recompute.mock.calls.length;
    h.recompute.mockClear();

    const ahora = fakeDb(filas);
    const leidas = ahora.rows.map((r) => ({ ...r }));
    const sellos = new Set<string>();
    const resAhora: string[] = [];
    for (const [guide, st] of gf) {
      const known = leidas.find((r) => r.external_order_number === guide);
      resAhora.push((await applyGfSnapshot(orderOf(guide, st.code, st.sub) as never, ahora.admin, { known, deferReadSeal: (id) => sellos.add(id) })).outcome);
    }
    resAhora.push((await applyGfSnapshot(orderOf("GF999999", "DELIVERED") as never, ahora.admin)).outcome);
    const nowIso = new Date().toISOString();
    await (ahora.admin as unknown as { from: (t: string) => { update: (p: unknown) => { in: (c: string, v: string[]) => Promise<unknown> } } })
      .from("shipments").update({ last_report_at: nowIso, api_report_at: nowIso }).in("id", [...sellos]);

    expect(resAhora).toEqual(resAntes);
    expect(resAhora).toEqual(["unchanged", "unchanged", "applied", "unchanged", "unchanged", "applied", "unknown_order"]);
    expect(sinRelojes(ahora.rows)).toEqual(sinRelojes(antes.rows));
    // Los relojes quedaron al día en las mismas guías: todas las leídas.
    expect(releidas(ahora.rows)).toEqual(releidas(antes.rows));
    expect(releidas(ahora.rows)).toHaveLength(6);
    expect(ahora.events.map((e) => [e.guide_code, e.new_status])).toEqual(antes.events.map((e) => [e.guide_code, e.new_status]));
    expect(h.recompute.mock.calls.length).toBe(recalculosAntes);

    // Sin novedad (1, 2) y la que ya tenía su etiqueta sin traducir (4): ni una consulta propia.
    expect([...sellos].sort()).toEqual(["ship-1", "ship-2", "ship-4"]);
    const propias = (db: ReturnType<typeof fakeDb>, n: number) =>
      db.calls.filter((c) => c.table === "shipments" && c.filters.some(([, , v]) => v === `ship-${n}` || v === `GF00000${n}`)).length;
    for (const n of [1, 2, 4]) {
      expect(propias(ahora, n), `guía ${n}`).toBe(0);
      expect(propias(antes, n), `guía ${n}`).toBe(2);
    }
    // Las que cambian (3, 5, 6) releen su fila y escriben como siempre.
    for (const n of [3, 5, 6]) expect(propias(ahora, n), `guía ${n}`).toBe(propias(antes, n));
  });

  it("una fila vieja no pisa lo que un aviso de GF escribió entre medias", async () => {
    const { applyGfSnapshot } = await import("@/lib/gf-courier-track");
    // La pasada leyó la guía «pendiente»; el aviso de GF la dejó en ruta antes de que le tocara.
    const leida = guia(6, { delivery_status: "pendiente", status_category: "pending", reported_status: "CREATED", preparation_state: null, custody_state: "empresa", dispatched_at: null });
    const db = fakeDb([guia(6, { dispatched_at: "2026-12-15T12:50:00+00:00" })]);
    const sellos = new Set<string>();
    const out = await applyGfSnapshot(orderOf("GF000006", "OUT_FOR_DELIVERY") as never, db.admin, { known: leida, deferReadSeal: (id) => sellos.add(id) });
    // Con la fila vieja parecía una salida a ruta; al releer no hay nada que aplicar: ni evento ni recálculo repetidos.
    expect(out.outcome).toBe("unchanged");
    expect(db.events).toHaveLength(0);
    expect(h.recompute).not.toHaveBeenCalled();
    expect(db.rows[0]!.dispatched_at).toBe("2026-12-15T12:50:00+00:00");
    expect(sellos.size).toBe(0);
  });
});

describe("la pasada de gf-reconcile", () => {
  const run = async (db: ReturnType<typeof fakeDb>) => {
    h.admin = db.admin;
    const { GET } = await import("@/app/api/cron/gf-reconcile/route");
    const res = await GET(new NextRequest("http://localhost/api/cron/gf-reconcile?secret=secreto"));
    return (await res.json()) as Record<string, unknown>;
  };

  it("60 guías sin novedad: tres lecturas y tres escrituras, no 60 y 60", async () => {
    const filas = Array.from({ length: 60 }, (_, i) => guia(i + 1));
    h.gf = new Map(filas.map((f) => [String(f.guide_code), { code: "OUT_FOR_DELIVERY", sub: null }]));
    const db = fakeDb(filas);
    const report = await run(db);

    expect(report).toMatchObject({ live: 60, refreshed: 60, applied: 0, sealed: 60, skipped: 0, errors: [] });
    const tandas = db.on("shipments", "select").filter((c) => c.filters.some(([k, col]) => k === "in" && col === "guide_code"));
    expect(tandas.map((c) => (c.filters.find(([k]) => k === "in")![2] as unknown[]).length)).toEqual([25, 25, 10]);
    // Ninguna lectura de una guía sola.
    expect(db.on("shipments", "select").filter((c) => c.filters.some(([k, col]) => k === "eq" && col === "external_order_number"))).toHaveLength(0);
    const sellos = db.on("shipments", "update");
    expect(sellos.map((c) => (c.filters[0]![2] as unknown[]).length)).toEqual([25, 25, 10]);
    // Los dos relojes de siempre, y nada más.
    for (const c of sellos) expect(Object.keys(c.patch!).sort()).toEqual(["api_report_at", "last_report_at"]);
    // Todas quedaron leídas y con `updated_at` movido: la cola de la próxima pasada rota igual que antes.
    expect(releidas(db.rows)).toHaveLength(60);
    expect(sinRelojes(db.rows)).toEqual(sinRelojes(filas));
    expect(h.recompute).not.toHaveBeenCalled();
  });

  it("lo que cambió se aplica como siempre y el resto va en el sello de la tanda", async () => {
    const { filas, gf } = escenario();
    h.gf = gf;
    const db = fakeDb(filas);
    const report = await run(db);
    expect(report).toMatchObject({ live: 6, refreshed: 6, applied: 2, sealed: 3, errors: [] });
    expect(db.rows.find((r) => r.id === "ship-3")).toMatchObject({ delivery_status: "entregado", delivered_source: "gf_courier_api" });
    expect(db.rows.find((r) => r.id === "ship-6")).toMatchObject({ delivery_status: "en_ruta", custody_state: "courier" });
    expect(db.rows.find((r) => r.id === "ship-5")!.reported_status).toBe("LOST");
    expect(releidas(db.rows)).toHaveLength(6);
    expect(db.events.map((e) => e.new_status).sort()).toEqual(["en_ruta", "entregado"]);
  });

  it("si la lectura por tandas falla, cada guía sigue el camino de siempre", async () => {
    const filas = Array.from({ length: 4 }, (_, i) => guia(i + 1));
    h.gf = new Map(filas.map((f) => [String(f.guide_code), { code: "OUT_FOR_DELIVERY", sub: null }]));
    h.failReadAhead = true;
    const db = fakeDb(filas);
    const report = await run(db);
    expect(report).toMatchObject({ refreshed: 4, sealed: 0 });
    expect((report.errors as string[]).join(" ")).toContain("lectura por tandas: timeout");
    // Una lectura y una escritura por guía, como antes: nada se queda sin sellar.
    expect(db.on("shipments", "update")).toHaveLength(4);
    expect(releidas(db.rows)).toHaveLength(4);
  });

  it("la ruta conserva su cola y sus topes, y sella antes de seguir", () => {
    const route = readFileSync(resolve(process.cwd(), "app/api/cron/gf-reconcile/route.ts"), "utf8");
    expect(route).toContain('.order("updated_at", { ascending: true }).limit(LIVE_GUIDES_PER_RUN);');
    expect(route).toContain("const known = await ahead.rowFor(position.get(s) ?? -1, current.data.tracking_id);");
    expect(route).toContain("known ? { known, deferReadSeal: ahead.seal } : {}");
    expect(route.indexOf("await ahead.flush();")).toBeLessThan(route.indexOf("// 4. Guías GF de más"));
    const ahead = readFileSync(resolve(process.cwd(), "lib/gf-read-ahead.ts"), "utf8");
    expect(ahead).toContain("export const GF_READ_AHEAD = 25;");
    expect(ahead).toContain(".update({ last_report_at: nowIso, api_report_at: nowIso }).in(\"id\", ids);");
  });
});
