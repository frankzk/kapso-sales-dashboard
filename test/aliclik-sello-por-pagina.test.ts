// El barrido de Aliclik deja de pedir y reescribir cada guía que no cambió
// (owner, 15-12-2026, con la factura de Vercel: «sí, optimiza los dos procesos
// automáticos»).
//
// EL COSTE (medido el 14-12-2026 en los registros de la base). Cada 20 minutos,
// unas 2.000 guías dos veces (las dos tiendas listan lo mismo): por cada una,
// una lectura de su fila y una escritura de los sellos. 227.000 lecturas y
// 186.000 escrituras al día sobre `shipments`, iguales de madrugada que de día.
//
// LO QUE SE FIJA AQUÍ:
//   - el resultado en la base es EL MISMO con el camino de siempre y con el
//     nuevo: mismas filas, mismos eventos, mismos recálculos;
//   - una guía sin novedad no cuesta ninguna consulta propia: su sello de
//     lectura va en UNA escritura por página;
//   - la fila que trae el barrido solo sirve para NO escribir: cualquier cambio
//     de verdad vuelve a leer la fila (un aviso que llegó entre medias no se
//     pisa con una fila vieja);
//   - la ruta: dos lecturas y una escritura por página, más lo que sí cambió.
// Sin red ni base real.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sinDiferencias, soloMueveLaLectura } from "@/lib/aliclik-snapshot-diff";

const h = vi.hoisted(() => ({
  recompute: vi.fn(async () => undefined),
  pages: [] as unknown[][],
  admin: null as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: h.recompute }));
vi.mock("@/lib/db", () => ({ createAdminSupabase: () => h.admin }));
vi.mock("@/lib/ingest", () => ({ getStoreCreds: async () => ({ aliclik_api_token: "tok" }) }));
vi.mock("@/lib/env", async (orig) => {
  const real = await orig<typeof import("@/lib/env")>();
  return { ...real, env: { ...real.env, cronSecret: () => "secreto" } };
});
vi.mock("@/lib/aliclik", async (orig) => ({
  ...(await orig<typeof import("@/lib/aliclik")>()),
  listOrders: async (_opts: unknown, q: { page: number }) => ({
    ok: true,
    data: { data: h.pages[q.page - 1] ?? [], pagination: { totalPages: Math.max(1, h.pages.length) } },
  }),
}));

type Row = Record<string, unknown> & { id: string };

const T1 = "2026-12-14T07:00:00.000Z";
/** Como lo devuelve Postgres: el mismo instante, escrito distinto. */
const T1_PG = "2026-12-14T07:00:00+00:00";
const T2 = "2026-12-14T09:30:00.000Z";

function guia(n: number, over: Record<string, unknown> = {}): Row {
  const code = `AUR5X00000000000${n}`;
  return {
    id: `ship-${n}`,
    store_id: "store-1",
    order_id: `order-${n}`,
    courier: "aliclik",
    guide_code: code,
    external_order_number: code,
    delivery_status: "en_ruta",
    status_category: "in_route",
    reported_status: "PENDING_DELIVERY · IN_TRANSIT · CONFIRMED",
    reported_collect_amount: 89,
    last_report_at: T1_PG,
    api_report_at: "2026-12-14T06:40:00+00:00",
    api_updated_at: T1_PG,
    preparation_state: "listo_despacho",
    custody_state: "courier",
    ready_at: "2026-12-13T15:00:00+00:00",
    custody_transferred_at: "2026-12-13T18:00:00+00:00",
    next_followup_at: null,
    returned_at: null,
    returned_source: null,
    closed_at: null,
    pickup_state: null,
    delivered_source: null,
    dispatched_at: "2026-12-13T18:00:00+00:00",
    updated_at: "2026-12-13T18:00:00+00:00",
    ...over,
  };
}

const snap = (n: number, over: Record<string, unknown> = {}) => ({
  orderNumber: `AUR5X00000000000${n}`,
  status: "PENDING_DELIVERY",
  callStatus: "CONFIRMED",
  dispatchStatus: "IN_TRANSIT",
  total: 89,
  updatedAt: T1,
  ...over,
});

interface Call {
  table: string;
  op: "select" | "update" | "insert" | "upsert";
  filters: [string, string, unknown][];
  patch?: Record<string, unknown>;
}

/**
 * Doble de PostgREST con memoria: aplica los `update` sobre las filas (por
 * `eq` e `in`), devuelve COPIAS al leer y anota cada consulta que se lanza.
 */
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
      const hit = rows.filter((r) => matches(r, q.filters));
      if (q.op === "update") {
        for (const r of hit) Object.assign(r, q.patch);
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
      b.select = same;
      b.order = same;
      b.limit = same;
      b.not = same;
      b.or = same;
      b.lt = same;
      b.match = same;
      b.update = (patch: Record<string, unknown>) => {
        q.op = "update";
        q.patch = patch;
        return b;
      };
      b.insert = (payload: Record<string, unknown>) => {
        q.op = "insert";
        q.patch = payload;
        return b;
      };
      b.upsert = (payload: Record<string, unknown>) => {
        q.op = "upsert";
        q.patch = payload;
        return b;
      };
      for (const kind of ["eq", "in", "is"]) {
        b[kind] = (col: string, val: unknown) => {
          q.filters.push([kind, col, val]);
          return b;
        };
      }
      b.maybeSingle = async () => {
        const out = run(q);
        return { data: (out.data as unknown[])[0] ?? null, error: null };
      };
      b.single = b.maybeSingle;
      b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run(q)).then(ok, ko);
      return b;
    },
  };
  const on = (table: string, op: Call["op"]) => calls.filter((c) => c.table === table && c.op === op);
  return { admin: admin as never, rows, calls, events, on };
}

const INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * La fila sin el reloj de «cuándo miramos», que por definición es «ahora», y
 * con cada fecha como la guarda la base: un instante, se escriba `…000Z` o
 * `…+00:00` (este doble guarda el texto tal cual; Postgres no).
 */
const sinReloj = (rows: Row[]) =>
  rows.map(({ api_report_at: _reloj, ...rest }) =>
    Object.fromEntries(
      Object.entries(rest).map(([k, v]) => [k, typeof v === "string" && INSTANTE.test(v) ? new Date(v).toISOString() : v]),
    ),
  );

/** El escenario de una página: de todo un poco. */
const escenario = () => ({
  filas: [
    guia(1), // sin novedad
    guia(2), // sin novedad
    guia(3), // Aliclik la movió: pasa a entregada
    guia(4, { last_report_at: "2026-12-14T08:00:00+00:00" }), // un Excel la tocó después: el barrido la salta
    guia(5), // Aliclik tocó la fecha pero no el contenido: sellos distintos
    guia(6, { reported_status: "RARO · X · Y" }), // estado sin traducir, ya registrado
    guia(7, { external_order_number: null }), // entró por Excel: falta enlazar el identificador
  ],
  snapshots: [
    snap(1),
    snap(2),
    snap(3, { status: "DELIVERED", dispatchStatus: "DELIVERED", updatedAt: T2 }),
    snap(4),
    snap(5, { updatedAt: T2 }),
    snap(6, { status: "RARO", dispatchStatus: "X", callStatus: "Y" }),
    snap(7),
    snap(9), // no la conocemos
  ],
});

beforeEach(() => {
  h.recompute.mockClear();
  h.pages = [];
});

describe("los sellos, comparados", () => {
  it("solo se mueve la lectura cuando el snapshot es el que ya aplicamos", () => {
    const fila = guia(1);
    const parche = { delivery_status: "en_ruta", last_report_at: T1, api_report_at: "2026-12-14T07:20:00.000Z", api_updated_at: T1 };
    expect(soloMueveLaLectura(parche, fila)).toBe(true);
    // Otra fecha de Aliclik, otro último reporte, o un cambio de verdad: no.
    expect(soloMueveLaLectura({ ...parche, api_updated_at: T2 }, fila)).toBe(false);
    expect(soloMueveLaLectura({ ...parche, last_report_at: T2 }, fila)).toBe(false);
    expect(soloMueveLaLectura({ ...parche, delivery_status: "entregado" }, fila)).toBe(false);
    // Sin sello de lectura en el parche no hay nada que escribir en bloque.
    expect(soloMueveLaLectura({ delivery_status: "en_ruta", last_report_at: T1 }, fila)).toBe(false);
    // Una fila que no trae el sello: ante la duda, se escribe.
    const { api_updated_at: _sin, ...sinSello } = fila;
    expect(soloMueveLaLectura(parche, sinSello)).toBe(false);
  });

  it("un update que no cambiaría nada se reconoce, sellos incluidos", () => {
    const fila = guia(6, { reported_status: "RARO · X · Y" });
    expect(sinDiferencias({ reported_status: "RARO · X · Y", last_report_at: T1, api_updated_at: T1, reported_collect_amount: 89 }, fila)).toBe(true);
    expect(sinDiferencias({ reported_status: "RARO · X · Y", last_report_at: T2 }, fila)).toBe(false);
    expect(sinDiferencias({ columna_nueva: 1 }, fila)).toBe(false);
  });
});

describe("applyAliclikSnapshot con la fila del barrido", () => {
  it("deja la base IGUAL que el camino de siempre, con la décima parte de consultas", async () => {
    const { applyAliclikSnapshot } = await import("@/lib/aliclik-track");

    // Como siempre: una lectura y una escritura por guía.
    const antes = fakeDb(escenario().filas);
    const resAntes: string[] = [];
    for (const s of escenario().snapshots) resAntes.push((await applyAliclikSnapshot(s as never, antes.admin)).outcome);
    const recalculosAntes = h.recompute.mock.calls.length;
    h.recompute.mockClear();

    // Con la fila ya leída y el sello al final de la página.
    const ahora = fakeDb(escenario().filas);
    const porCodigo = new Map(ahora.rows.map((r) => [String(r.guide_code), r]));
    const sellos = new Set<string>();
    const resAhora: string[] = [];
    const leidasDePagina = ahora.rows.map((r) => ({ ...r }));
    for (const s of escenario().snapshots) {
      const known = leidasDePagina.find((r) => r.guide_code === s.orderNumber);
      const out = await applyAliclikSnapshot(
        s as never,
        ahora.admin,
        known ? { known: known as never, deferReadSeal: (id) => sellos.add(id) } : {},
      );
      resAhora.push(out.outcome);
    }
    await (ahora.admin as unknown as { from: (t: string) => { update: (p: unknown) => { in: (c: string, v: string[]) => Promise<unknown> } } })
      .from("shipments")
      .update({ api_report_at: new Date().toISOString() })
      .in("id", [...sellos]);

    // Mismo desenlace por guía, mismas filas, mismos eventos, mismos recálculos.
    expect(resAhora).toEqual(resAntes);
    expect(sinReloj(ahora.rows)).toEqual(sinReloj(antes.rows));
    expect(ahora.events).toEqual(antes.events);
    expect(h.recompute.mock.calls.length).toBe(recalculosAntes);
    expect(porCodigo.get("AUR5X000000000003")!.delivery_status).toBe("entregado");

    // El reloj de lectura quedó puesto en las mismas guías.
    const conReloj = (db: ReturnType<typeof fakeDb>) =>
      db.rows.filter((r) => String(r.api_report_at) > "2026-12-14T07:00:00").map((r) => r.id).sort();
    expect(conReloj(ahora)).toEqual(conReloj(antes));
    // (La 4 la salta la RUTA antes de llegar aquí; llamado a mano, el
    // aplicador la sella en los dos caminos. La 6 nunca lleva este sello.)
    expect(conReloj(ahora)).toEqual(["ship-1", "ship-2", "ship-3", "ship-4", "ship-5", "ship-7"]);

    // Lo que costó. Sin novedad (1, 2): ni una consulta propia, el sello va junto.
    expect([...sellos].sort()).toEqual(["ship-1", "ship-2"]);
    const propias = (db: ReturnType<typeof fakeDb>, id: string, code: string) =>
      db.calls.filter((c) => c.table === "shipments" && c.filters.some(([, , v]) => v === id || v === code)).length;
    expect(propias(ahora, "ship-1", "AUR5X000000000001")).toBe(0);
    expect(propias(antes, "ship-1", "AUR5X000000000001")).toBe(2);
    // La que no cambia nada y no se sabe traducir (6): antes un update inútil, ahora nada.
    expect(propias(ahora, "ship-6", "AUR5X000000000006")).toBe(0);
    expect(propias(antes, "ship-6", "AUR5X000000000006")).toBe(2);
    // Las que SÍ escriben (3, 4, 5, 7) vuelven a leer su fila y escriben como siempre.
    for (const n of [3, 4, 5, 7]) {
      expect(propias(ahora, `ship-${n}`, `AUR5X00000000000${n}`), `guía ${n}`).toBe(propias(antes, `ship-${n}`, `AUR5X00000000000${n}`));
    }
    expect(ahora.on("shipments", "select").length).toBeLessThan(antes.on("shipments", "select").length);
    expect(ahora.on("shipments", "update").length).toBeLessThan(antes.on("shipments", "update").length);
  });

  it("una fila vieja no pisa lo que un aviso escribió entre medias", async () => {
    const { applyAliclikSnapshot } = await import("@/lib/aliclik-track");
    // El barrido leyó la guía «en ruta»; mientras tanto el aviso de Aliclik la
    // dejó entregada con una fecha MÁS NUEVA que la del listado.
    const leida = guia(1);
    const db = fakeDb([
      guia(1, {
        delivery_status: "entregado",
        status_category: "delivered",
        reported_status: "DELIVERED · DELIVERED · CONFIRMED",
        api_updated_at: "2026-12-14T10:00:00+00:00",
        last_report_at: "2026-12-14T10:00:00+00:00",
        closed_at: "2026-12-14T10:00:00+00:00",
      }),
    ]);
    const sellos = new Set<string>();
    // El listado trae un paso intermedio, más viejo que el aviso.
    const out = await applyAliclikSnapshot(
      snap(1, { dispatchStatus: "IN_AGENCY", updatedAt: T2 }) as never,
      db.admin,
      { known: leida as never, deferReadSeal: (id) => sellos.add(id) },
    );
    // Con la fila vieja parecía un cambio; al releer, la guarda lo descarta.
    expect(out.outcome).toBe("unchanged");
    expect(db.rows[0]).toMatchObject({ delivery_status: "entregado", api_updated_at: "2026-12-14T10:00:00+00:00" });
    expect(db.on("shipments", "update")).toHaveLength(0);
    expect(db.events).toHaveLength(0);
    expect(sellos.size).toBe(0);
  });

  it("sin `deferReadSeal` no se deja ningún sello sin escribir", async () => {
    const { applyAliclikSnapshot } = await import("@/lib/aliclik-track");
    const db = fakeDb([guia(1)]);
    await applyAliclikSnapshot(snap(1) as never, db.admin, { known: guia(1) as never });
    // Nadie se comprometió a sellarla: se relee y se sella como siempre.
    expect(db.on("shipments", "update")).toHaveLength(1);
    expect(String(db.rows[0]!.api_report_at) > "2026-12-14T07:00:00").toBe(true);
  });
});

describe("la ruta del barrido", () => {
  const run = async (db: ReturnType<typeof fakeDb>) => {
    h.admin = db.admin;
    const { GET } = await import("@/app/api/cron/aliclik-reconcile/route");
    const res = await GET(new NextRequest("http://localhost/api/cron/aliclik-reconcile?storeId=store-1&secret=secreto"));
    return (await res.json()) as { ok: boolean; reports: Record<string, unknown>[] };
  };

  it("una página sin novedades: dos lecturas y una escritura, no una por guía", async () => {
    const filas = Array.from({ length: 8 }, (_, i) => guia(i + 1));
    h.pages = [filas.map((_, i) => snap(i + 1))];
    const db = fakeDb(filas);
    const body = await run(db);

    expect(body.reports[0]).toMatchObject({ scanned: 8, applied: 0, unchanged: 8, sealed: 8, unknown: 0, sweepComplete: true, errors: [] });
    expect(db.on("shipments", "select")).toHaveLength(2);
    const escrituras = db.on("shipments", "update");
    expect(escrituras).toHaveLength(1);
    expect(Object.keys(escrituras[0]!.patch!)).toEqual(["api_report_at"]);
    expect(escrituras[0]!.filters).toEqual([["in", "id", filas.map((f) => f.id)]]);
    // Las 8 quedaron con la lectura al día, y nada más se movió.
    expect(db.rows.every((r) => String(r.api_report_at) > "2026-12-14T07:00:00")).toBe(true);
    expect(sinReloj(db.rows)).toEqual(sinReloj(filas));
    expect(h.recompute).not.toHaveBeenCalled();
  });

  it("lo que sí cambió se aplica como siempre, y el resto va en el sello de la página", async () => {
    const { filas, snapshots } = escenario();
    h.pages = [snapshots];
    const db = fakeDb(filas);
    const body = await run(db);

    expect(body.reports[0]).toMatchObject({ scanned: 8, applied: 2, sealed: 2, unknown: 1, sweepComplete: true, errors: [] });
    expect(db.rows.find((r) => r.id === "ship-3")).toMatchObject({ delivery_status: "entregado", delivered_source: "aliclik_api" });
    expect(db.rows.find((r) => r.id === "ship-7")).toMatchObject({ external_order_number: "AUR5X000000000007" });
    // La que tocó un Excel después se salta sin consultas, como antes.
    expect(db.rows.find((r) => r.id === "ship-4")!.api_report_at).toBe("2026-12-14T06:40:00+00:00");
    expect(db.events.map((e) => e.new_status)).toEqual(["entregado"]);
    // El sello en bloque lleva solo a las que no tuvieron novedad.
    const bloque = db.on("shipments", "update").filter((c) => c.filters[0]![0] === "in");
    expect(bloque).toHaveLength(1);
    expect(bloque[0]!.filters[0]![2]).toEqual(["ship-1", "ship-2"]);
  });

  it("el prefiltro trae la fila entera y el sello va por página", () => {
    const src = readFileSync(resolve(process.cwd(), "app/api/cron/aliclik-reconcile/route.ts"), "utf8");
    expect(src.match(/\.select\(ALICLIK_TRACK_COLUMNS\)/g)).toHaveLength(2);
    expect(src).toContain("guide?.row ? { known: guide.row, deferReadSeal: (id) => readSeals.add(id) } : {}");
    expect(src).toContain("await sealReadGuides(admin, readSeals, report);");
    expect(src).toContain('.update({ api_report_at: new Date().toISOString() })\n    .in("id", [...ids]);');
  });
});
