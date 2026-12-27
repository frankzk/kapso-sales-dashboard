// La pasada de GF Courier deja de pedir y reescribir cada guía que no cambió (owner, 15-12-2026, con la factura de
// Vercel: «Optimizar GF Courier»). Datos FICTICIOS.
//
// EL COSTE (medido el 15-12-2026 en los registros de la base). Cada 20 minutos, ~1.100 guías vivas: por cada una, una
// lectura de su fila y una escritura de los relojes de lectura. Unas 3.000 lecturas y 3.000 escrituras por hora.
//
// LO QUE SE FIJA AQUÍ:
//   - el resultado en la base es EL MISMO con el camino de siempre y con el nuevo;
//   - las filas se leen de a 25 guías y el sello de las que no cambiaron va en una escritura por tanda;
//   - la fila adelantada solo sirve para NO escribir: un cambio de verdad relee la guía;
//   - si la lectura por tandas falla, cada guía sigue el camino de siempre.
//
// Y LOS DOS RELOJES (owner, 15-12-2026: «Preparar recálculo GF»; MOM §19.2):
//   - mirar una guía que GF no cambió solo escribe `api_report_at`: `updated_at` y `last_report_at` no se mueven, así
//     que el pedido no queda desfasado ni se recalcula (eran ~1.100 pedidos recalculados cada 20 minutos);
//   - `last_report_at` se mueve solo cuando GF dice algo distinto de lo guardado;
//   - la cola de la pasada se ordena por `api_report_at`, que es el reloj que sí se mueve en cada lectura.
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
  ghosts: [] as string[],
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
  closeGhostGfGuide: async (_admin: unknown, orderId: string) => { h.ghosts.push(orderId); return { closed: false }; },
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
  order?: [string, unknown];
  range?: [number, number];
}

/** Lo que el disparador de `shipments` no cuenta como cambio de la guía (0204). */
const NO_MUEVE = new Set(["updated_at", "api_report_at", "api_updated_at"]);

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
        // Como el disparador de la base (0204): `updated_at` se mueve solo si cambia algo que no sea un sello de lectura.
        for (const r of hit) {
          const cambia = Object.entries(q.patch ?? {}).some(([k, v]) => !NO_MUEVE.has(k) && r[k] !== v);
          Object.assign(r, q.patch, cambia ? { updated_at: new Date().toISOString() } : {});
        }
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      if (q.op === "select") return { data: (q.range ? hit.slice(q.range[0], q.range[1] + 1) : hit).map((r) => ({ ...r })), error: null };
    }
    if (q.table === "order_events" && q.op === "insert") events.push(q.patch ?? {});
    return { data: [], error: null };
  };
  const admin = {
    from(table: string) {
      const q: Call = { table, op: "select", filters: [] };
      const b: Record<string, unknown> = {};
      const same = () => b;
      for (const m of ["select", "limit", "not", "or", "lt", "match"]) b[m] = same;
      b.range = (from: number, to: number) => { q.range = [from, to]; return b; };
      b.order = (col: string, o: unknown) => { q.order = [col, o]; return b; };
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

/** Las filas sin el reloj de lectura, que es «ahora» en toda guía leída. */
const sinLectura = (rows: Row[]) => rows.map(({ api_report_at: _a, ...rest }) => rest);
/** Las que se miraron en GF: su reloj de lectura quedó al día. */
const releidas = (rows: Row[]) => rows.filter((r) => r.api_report_at !== VIEJO).map((r) => r.id).sort();
/** Las que el Master daría por desfasadas (`updated_at` movido, §19.1). */
const movidas = (rows: Row[]) => rows.filter((r) => r.updated_at !== VIEJO).map((r) => r.id).sort();
/** Las que GF «reportó»: su `last_report_at` se movió. */
const reportadas = (rows: Row[]) => rows.filter((r) => r.last_report_at !== VIEJO).map((r) => r.id).sort();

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
  h.ghosts = [];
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
    await (ahora.admin as unknown as { from: (t: string) => { update: (p: unknown) => { in: (c: string, v: string[]) => Promise<unknown> } } })
      .from("shipments").update({ api_report_at: new Date().toISOString() }).in("id", [...sellos]);

    expect(resAhora).toEqual(resAntes);
    expect(resAhora).toEqual(["unchanged", "unchanged", "applied", "unchanged", "unchanged", "applied", "unknown_order"]);
    // Todo igual, también `last_report_at` y `updated_at`.
    expect(ahora.rows).toEqual(antes.rows);
    // El reloj de lectura quedó al día en todas las leídas…
    expect(releidas(ahora.rows)).toHaveLength(6);
    // …y solo las que GF cambió (3: entregada, 5: etiqueta nueva, 6: salió a ruta) quedan «movidas» y «reportadas».
    for (const db of [antes, ahora]) {
      expect(movidas(db.rows)).toEqual(["ship-3", "ship-5", "ship-6"]);
      expect(reportadas(db.rows)).toEqual(["ship-3", "ship-5", "ship-6"]);
    }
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
    // Y no deja huella de cambio: solo «la miramos».
    expect(db.on("shipments", "update").map((c) => Object.keys(c.patch!))).toEqual([["api_report_at"]]);
    expect(movidas(db.rows)).toEqual([]);
  });

  it("un aviso repetido de GF no mueve la guía ni recalcula el pedido", async () => {
    const { applyGfSnapshot } = await import("@/lib/gf-courier-track");
    // El webhook no trae fila adelantada: relee GF y aplica. GF reporta la novedad a las 13:00…
    const db = fakeDb([guia(1)]);
    expect((await applyGfSnapshot(orderOf("GF000001", "INCIDENT", "NO_ANSWER") as never, db.admin)).outcome).toBe("applied");
    const reportada = { ...db.rows[0]! };
    expect(reportada).toMatchObject({ reported_status: "INCIDENT:NO_ANSWER", last_report_at: "2026-12-15T13:00:00.000Z", updated_at: "2026-12-15T13:00:00.000Z" });
    const escrituras = db.on("shipments", "update").length;
    h.recompute.mockClear();

    // …y al día siguiente la pasada y dos avisos repetidos vuelven a leer lo mismo.
    vi.setSystemTime(new Date("2026-12-16T15:20:00.000Z"));
    for (let i = 0; i < 2; i++) {
      expect((await applyGfSnapshot(orderOf("GF000001", "INCIDENT", "NO_ANSWER") as never, db.admin)).outcome).toBe("unchanged");
    }
    expect(db.on("shipments", "update").slice(escrituras).map((c) => Object.keys(c.patch!))).toEqual([["api_report_at"], ["api_report_at"]]);
    // La novedad sigue fechada el día en que GF la reportó (Repartos del día la cuenta ESE día, no cada día).
    expect(db.rows[0]).toEqual({ ...reportada, api_report_at: "2026-12-16T15:20:00.000Z" });
    expect(db.events).toHaveLength(1);
    expect(h.recompute).not.toHaveBeenCalled();
  });

  it("cuando GF dice algo distinto, la guía queda reportada «ahora» y el pedido se recalcula", async () => {
    const { applyGfSnapshot } = await import("@/lib/gf-courier-track");
    const db = fakeDb([guia(1)]);
    const out = await applyGfSnapshot(orderOf("GF000001", "INCIDENT", "NO_ANSWER") as never, db.admin);
    expect(out.outcome).toBe("applied");
    expect(db.rows[0]).toMatchObject({
      reported_status: "INCIDENT:NO_ANSWER", last_report_at: "2026-12-15T13:00:00.000Z",
      api_report_at: "2026-12-15T13:00:00.000Z", updated_at: "2026-12-15T13:00:00.000Z",
    });
    expect(h.recompute).toHaveBeenCalledTimes(1);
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
    // Solo el reloj de lectura.
    for (const c of sellos) expect(Object.keys(c.patch!)).toEqual(["api_report_at"]);
    // Todas quedaron leídas, y NINGUNA «movida»: ningún pedido queda desfasado para el barrido del Master.
    expect(releidas(db.rows)).toHaveLength(60);
    expect(movidas(db.rows)).toEqual([]);
    expect(reportadas(db.rows)).toEqual([]);
    expect(sinLectura(db.rows)).toEqual(sinLectura(filas));
    expect(h.recompute).not.toHaveBeenCalled();
  });

  it("la cola va por el reloj de lectura: las que nunca se leyeron y las más viejas, primero", async () => {
    const db = fakeDb([guia(1)]);
    h.gf = new Map([["GF000001", { code: "OUT_FOR_DELIVERY", sub: null }]]);
    await run(db);
    const cola = db.on("shipments", "select").find((c) => c.order);
    expect(cola!.order).toEqual(["api_report_at", { ascending: true, nullsFirst: true }]);
    // Con `updated_at`, que ya no se mueve al releer, la pasada releería siempre las mismas 1.000.
    expect(cola!.filters).toContainEqual(["in", "delivery_status", ["pendiente", "en_ruta"]]);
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
    expect(movidas(db.rows)).toEqual(["ship-3", "ship-5", "ship-6"]);
    expect(reportadas(db.rows)).toEqual(["ship-3", "ship-5", "ship-6"]);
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
    // Una lectura y una escritura por guía, como antes: nada se queda sin sellar. Y sigue siendo solo el sello.
    expect(db.on("shipments", "update")).toHaveLength(4);
    for (const c of db.on("shipments", "update")) expect(Object.keys(c.patch!)).toEqual(["api_report_at"]);
    expect(releidas(db.rows)).toHaveLength(4);
    expect(movidas(db.rows)).toEqual([]);
  });

  // 26-12-2026: con 1.411 guías GF vivas, la base devolvía 1000 y el resto nunca se revisaba.
  it("busca las guías GF de más en TODAS las vivas, y empieza por las que otro courier ya entregó", async () => {
    const filas = Array.from({ length: 1_050 }, (_, i) => guia(i + 1, { created_at: "2026-12-10T00:00:00+00:00" }));
    const otra = (n: number, delivery_status: string): Row => ({ ...guia(n), id: `otra-${n}`, courier: "aliclik", guide_code: `ALI${n}`,
      external_order_number: `ALI${n}`, delivery_status, created_at: "2026-12-12T00:00:00+00:00" });
    h.gf = new Map(filas.map((f) => [String(f.guide_code), { code: "OUT_FOR_DELIVERY", sub: null }]));
    const db = fakeDb([...filas, otra(5, "en_ruta"), otra(1_040, "entregado")]);
    const report = await run(db);
    expect(h.ghosts).toEqual(["order-1040", "order-5"]);
    expect(report).toMatchObject({ ghosts: 2, ghostsClosed: 0, ghostsSkipped: 0 });
  });

  it("la ruta conserva su cola y sus topes, y sella antes de seguir", () => {
    const route = readFileSync(resolve(process.cwd(), "app/api/cron/gf-reconcile/route.ts"), "utf8");
    expect(route).toContain('.order("api_report_at", { ascending: true, nullsFirst: true }).limit(LIVE_GUIDES_PER_RUN);');
    expect(route).not.toContain('.order("updated_at"');
    expect(route).toContain("const known = await ahead.rowFor(position.get(s) ?? -1, current.data.tracking_id);");
    expect(route).toContain("known ? { known, deferReadSeal: ahead.seal } : {}");
    expect(route.indexOf("await ahead.flush();")).toBeLessThan(route.indexOf("// 4. Guías GF de más"));
    const ahead = readFileSync(resolve(process.cwd(), "lib/gf-read-ahead.ts"), "utf8");
    expect(ahead).toContain("export const GF_READ_AHEAD = 25;");
    expect(ahead).toContain('.update({ api_report_at: new Date().toISOString() }).in("id", ids);');
    expect(ahead).not.toContain("last_report_at: nowIso");
  });

  it("el MOM dice la regla de los dos relojes de GF", () => {
    const mom = readFileSync(resolve(process.cwd(), "docs/mom/master-pedidos-v1.md"), "utf8");
    expect(mom).toContain("**GF Courier: releer no es reportar (15-12-2026, owner).**");
    expect(mom).toContain("La cola de `gf-reconcile` se ordena por");
    expect(mom).toContain("**Releer no es reportar** (15-12-2026, §19.2)");
  });
});
