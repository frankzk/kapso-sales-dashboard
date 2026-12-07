// La recarga parcial de «Por llamar» contra una base simulada (28-11-2026).
//
// Lo que se prueba es la promesa al owner: la recarga parcial deja en el
// navegador EXACTAMENTE la cola que dejaría una recarga entera, y cuando no lo
// puede asegurar, pide la entera. La «página» y la «recarga parcial» leen de
// la misma base simulada; después de cada cambio se compara la cola mezclada
// con la que armaría la página en ese momento.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeadRow } from "@/lib/types";

type Row = LeadRow & { updated_at: string };

const db = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  blocked: new Set<string>(),
  routed: false,
  catalogs: new Map<string, string | null>(),
  marks: new Map<string, { source: "manual"; motivo: string; requirement: "adelanto" }>(),
  agentNames: {} as Record<string, string>,
  capped: false,
  versionsFail: false,
  listaNegraFail: false,
  beforeWide: null as (() => void) | null,
}));

const inQueue = (r: Record<string, unknown>) =>
  (r.category === "open" || r.category === "hot") && r.status !== "yape_por_verificar";
const narrow = (r: Record<string, unknown>) => ({
  id: r.id, updated_at: r.updated_at, store_id: r.store_id, phone: r.phone, ad_id: r.ad_id,
  wa_phone_number_id: r.wa_phone_number_id, claimed_by: r.claimed_by, claimed_at: r.claimed_at,
});

vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "in", "eq"]) q[k] = () => q;
      (q as { then: unknown }).then = (resolve: (v: unknown) => void) => resolve({ count: 0 });
      return q;
    },
  }),
  createServerSupabase: async () => ({}),
}));
vi.mock("@/lib/access", () => ({
  getAdNames: async (ids: (string | null)[]) => Object.fromEntries(ids.filter(Boolean).map((id) => [id, { adName: `Anuncio ${id}` }])),
  getWaNumbers: async () => ({}),
}));
vi.mock("@/lib/ad-products-access", () => ({ getAdProductMap: async () => new Map() }));
vi.mock("@/lib/agent-names", () => ({ resolveAgentNames: async () => ({ ...db.agentNames }) }));
vi.mock("@/lib/lead-products-server", () => ({
  loadOpenerCatalogs: async (_admin: unknown, ids: Iterable<string>) => new Map([...ids].map((id) => [id, db.catalogs.has(id) ? db.catalogs.get(id) : "base"])),
  leadCatalogVersion: (c: string | null) => (c ? `v:${c}` : "sin"),
  withProductOpeners: async (_admin: unknown, leads: unknown[]) => leads,
}));
vi.mock("@/lib/lead-routing-access", () => ({
  getLeadRoutingScope: vi.fn(async () => ({ enabled: db.routed, blocks: [], blockedIds: [...db.blocked], allowed: true, signature: "r" })),
  filterRoutedLeads: <T extends { id?: string }>(rows: T[], scope: { enabled: boolean; blockedIds: string[] }) =>
    scope.enabled ? rows.filter((r) => !scope.blockedIds.includes(r.id!)) : rows,
}));
vi.mock("@/lib/lista-negra-server", () => ({
  listaNegraMarksAmong: async () => {
    if (db.listaNegraFail) throw new Error("caída");
    return new Map(db.marks);
  },
}));
vi.mock("@/lib/leads-access", () => ({
  getPorLlamarVersions: async () => ({
    rows: [...db.rows.values()].filter(inQueue).map(narrow),
    capped: db.capped,
    failed: db.versionsFail,
  }),
  getLeadIdsChangedSince: async (_scope: string[], fromIso: string) => ({
    versions: new Map([...db.rows.values()].filter((r) => Date.parse(r.updated_at as string) >= Date.parse(fromIso)).map((r) => [r.id as string, r.updated_at as string])),
    over: false,
  }),
  getPorLlamarRowsByIds: async (_scope: string[], ids: string[]) => {
    db.beforeWide?.();
    return ids.map((id) => db.rows.get(id)).filter((r) => r && inQueue(r)).map((r) => ({ ...r }));
  },
  getLeadQueueSnapshot: async () => {
    const visible = [...db.rows.values()].filter((r) => inQueue(r) && (!db.routed || !db.blocked.has(String(r.id))));
    const sinLlamar = visible.filter((r) => isInCallQueue({ ...r, status: String(r.status) })).length;
    return { counts: { por_llamar: visible.length, sin_llamar: sinLlamar }, signature: "s" };
  },
  getLeadPriorCoverage: async () => ({}),
  getDistrictCoverageRules: async () => [],
  getLeadShopifyLocations: async () => ({}),
}));

import { readLeadsQueueDelta } from "@/lib/leads-delta-server";
import { getLeadRoutingScope } from "@/lib/lead-routing-access";
import { isInCallQueue } from "@/lib/lead-call-queue";
import { fetchLeadsDelta } from "@/lib/leads-delta-client";
import * as reads from "@/lib/leads-read-client";
import { buildLeadsDeltaState, deltaMatches, listaNegraByLead, mergeLeadsDelta, queueMembership, type LeadsDeltaState } from "@/lib/leads-delta";
import { sortPorLlamar } from "@/lib/lead-queue-order";
import { withListaNegra } from "@/lib/lista-negra";
import { unpackRows } from "@/lib/packed-rows";

const STORE = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const stores = [{ id: STORE, org_id: ORG }];
const T0 = Date.parse("2026-11-28T15:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString().replace("Z", "000+00:00");
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const phone = (n: number) => `51999${String(n).padStart(6, "0")}`;

function seed(count: number) {
  db.rows.clear();
  for (let n = 1; n <= count; n++) {
    db.rows.set(id(n), {
      id: id(n), store_id: STORE, phone: phone(n), name: `Lead ${n}`, category: n % 3 ? "open" : "hot", status: "nuevo",
      needs_attention: n % 7 === 0, last_interaction_at: at(T0 - n * 60_000), ad_id: n % 2 ? `ad-${n % 5}` : null,
      wa_phone_number_id: null, claimed_by: null, claimed_at: null, updated_at: at(T0 - n * 3_600_000),
    });
  }
}

const listaKey = (n: number) => `${ORG}|${phone(n).slice(-9)}`;

/** Lo que armaría la página ahora mismo: la cola, marcada, ordenada, y su estado de arranque. */
function page(since: number): { rows: Row[]; state: LeadsDeltaState } {
  const visible = [...db.rows.values()].filter(inQueue).filter((r) => !db.routed || !db.blocked.has(r.id as string)).map((r) => ({ ...r })) as unknown as Row[];
  const marked = withListaNegra(sortPorLlamar(visible), db.listaNegraFail ? null : new Map(db.marks), new Map([[STORE, ORG]]), (l) => l.phone) as Row[];
  const adNames = Object.fromEntries(marked.map((r) => r.ad_id).filter(Boolean).map((a) => [a, { adName: `Anuncio ${a}` }]));
  const state = buildLeadsDeltaState({
    since: new Date(since).toISOString(),
    rows: marked,
    maps: { adNames, waNumbers: {}, adDeclarations: {}, agentNames: { ...db.agentNames }, priorCoverage: {}, shopifyLocations: {}, coverageRules: [] },
    listaNegra: listaNegraByLead(marked, !db.listaNegraFail),
    catalogs: { [STORE]: `v:${db.catalogs.has(STORE) ? db.catalogs.get(STORE) : "base"}` },
  })!;
  return { rows: marked, state };
}

async function delta(base: { rows: Row[]; state: LeadsDeltaState }, now: number) {
  const result = await readLeadsQueueDelta([STORE], stores, { since: base.state.since, hashes: base.state.hashes, catalogs: base.state.catalogs }, () => now);
  return result;
}

/** El navegador: mezcla y comprueba la huella. */
async function client(base: { rows: Row[]; state: LeadsDeltaState }, now: number) {
  const result = await delta(base, now);
  if (!result.ok) return { ok: false as const, reason: result.reason };
  const rows = mergeLeadsDelta(base.rows, { ...result, rows: unpackRows<Row>(result.rows as Row[]) });
  return { ok: true as const, rows, matches: deltaMatches(rows, result.digest), result };
}

const touch = (n: number, ms: number, patch: Record<string, unknown> = {}) => {
  const row = db.rows.get(id(n))!;
  db.rows.set(id(n), { ...row, ...patch, updated_at: at(ms) });
};

beforeEach(() => {
  seed(60);
  db.blocked.clear();
  db.routed = false;
  db.catalogs.clear();
  db.marks.clear();
  db.agentNames = {};
  db.capped = false;
  db.versionsFail = false;
  db.listaNegraFail = false;
  db.beforeWide = null;
});

describe("la recarga parcial deja la misma cola que una entera", () => {
  it("si cambia una ficha en plena lectura, el navegador acepta la segunda versión con sus mapas, reparto y conteos", async () => {
    db.routed = true;
    const base = page(T0);
    const now = T0 + 60_000;
    touch(4, T0 + 500);
    const wideRead = vi.fn().mockImplementationOnce(() => {
      touch(4, T0 + 1200, { name: "segunda versión", ad_id: "anuncio-nuevo" });
      touch(7, T0 + 1300, { category: "won" });
      touch(8, T0 + 1300);
      db.blocked.add(id(8));
    });
    db.beforeWide = wideRead;
    const http = vi.spyOn(reads, "loadLeadsQueueDelta").mockImplementation((scope, input) =>
      readLeadsQueueDelta(scope, stores, input, () => now));
    try {
      const out = await fetchLeadsDelta([STORE], { ...base, fullAt: T0 });
      expect(wideRead).toHaveBeenCalledTimes(2);
      expect(http).toHaveBeenCalledTimes(1);
      expect(getLeadRoutingScope).toHaveBeenLastCalledWith([STORE], null, { fresh: true });
      expect(out).toMatchObject({ ok: true, versionRetried: true });
      if (!out.ok) return;
      expect(out.base.rows).toEqual(page(now).rows);
      expect(out.changes.rows.map((r) => r.id)).toEqual([id(4)]);
      expect(out.changes.maps.adNames).toHaveProperty("anuncio-nuevo");
      expect(out.changes.snapshot.counts).toEqual({ por_llamar: 58, sin_llamar: 58 });
    } finally {
      http.mockRestore();
    }
  });
  it("reconcilia una reasignación, una salida y un borrado aunque las fichas visibles conserven su versión", async () => {
    db.routed = true;
    db.blocked.add(id(20));
    const base = page(T0);
    db.blocked.delete(id(20));
    db.blocked.add(id(21));
    db.rows.delete(id(23));
    touch(24, T0 + 60_000, { category: "won" });
    const now = T0 + 5 * 60_000;
    const result = await readLeadsQueueDelta([STORE], stores, {
      ...base.state, membership: queueMembership(base.rows),
    }, () => now);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const merged = mergeLeadsDelta<LeadRow>(base.rows, { ...result, rows: unpackRows<LeadRow>(result.rows) });
    expect(merged).toEqual(page(now).rows);
    expect(deltaMatches(merged, result.digest)).toBe(true);
    expect(result.removed).toEqual([]);
  });
  it("leads editados, uno nuevo y dos que salieron: misma lista, mismo orden, mismo contenido", async () => {
    const base = page(T0);
    const now = T0 + 5 * 60_000;
    touch(3, T0 + 60_000, { name: "Lead 3 editado", needs_attention: true });
    touch(10, T0 + 90_000, { last_interaction_at: at(T0 + 90_000) });
    touch(4, T0 + 100_000, { category: "won" }); // salió de la cola
    touch(5, T0 + 110_000, { status: "yape_por_verificar" }); // a la pestaña de Yapes
    db.rows.set(id(99), { ...db.rows.get(id(1))!, id: id(99), phone: phone(99), name: "Nuevo", updated_at: at(T0 + 120_000) });

    const out = await client(base, now);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.matches).toBe(true);
    expect(out.rows).toEqual(page(now).rows);
    // Viajó lo que cambió, no la cola entera.
    expect(unpackRows(out.result.rows).length).toBe(3);
    expect(out.result.removed.map(([r]) => r).sort()).toEqual([id(4), id(5)].sort());
  });

  it("un cambio dentro del margen (empezó antes de la última lectura) también llega", async () => {
    const base = page(T0);
    touch(7, T0 - 60_000, { name: "Guardado en el borde" }); // versión anterior a la base, dentro del margen
    const out = await client(base, T0 + 5 * 60_000);
    expect(out.ok && out.matches).toBe(true);
    if (out.ok) expect(out.rows).toEqual(page(T0 + 5 * 60_000).rows);
  });

  it("varias recargas parciales seguidas siguen dando la cola entera de cada momento", async () => {
    let base = page(T0);
    for (let round = 1; round <= 5; round++) {
      const now = T0 + round * 5 * 60_000;
      touch(round * 3, now - 30_000, { name: `ronda ${round}` });
      touch(round * 3 + 1, now - 20_000, { category: round % 2 ? "lost" : "hot" });
      const out = await client(base, now);
      expect(out.ok && out.matches).toBe(true);
      if (!out.ok) return;
      expect(out.rows).toEqual(page(now).rows);
      base = { rows: out.rows, state: { since: out.result.since, digest: out.result.digest, hashes: out.result.hashes, catalogs: out.result.catalogs } };
    }
  });

  it("la lista negra nueva de un lead que no cambió se pone igual que en la entera", async () => {
    const base = page(T0);
    db.marks.set(listaKey(12), { source: "manual", motivo: "No recibió", requirement: "adelanto" });
    const out = await client(base, T0 + 5 * 60_000);
    expect(out.ok && out.matches).toBe(true);
    if (!out.ok) return;
    expect(out.result.listaNegra).toBeDefined();
    expect(out.rows).toEqual(page(T0 + 5 * 60_000).rows);
    expect(out.rows.find((r) => r.id === id(12))?.lista_negra?.motivo).toBe("No recibió");
  });

  it("solo viaja el mapa que cambió", async () => {
    const base = page(T0);
    db.agentNames = { "asesora-1": "Tania" };
    const out = await client(base, T0 + 5 * 60_000);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(Object.keys(out.result.maps)).toEqual(["agentNames"]);
    expect(out.result.listaNegra).toBeUndefined();
  });
});

describe("cuando no puede asegurar la misma cola, pide la entera", () => {
  it("si en ambos intentos la ficha cambia algo que arma los mapas (la reserva), pide la entera después del segundo", async () => {
    const base = page(T0);
    touch(4, T0 + 500, { name: "primera versión" });
    let reads = 0;
    db.beforeWide = () => { reads += 1; touch(4, T0 + 1200 * reads, { claimed_by: `asesora-${reads}`, claimed_at: at(T0 + 1200 * reads) }); };
    expect(await delta(base, T0 + 60_000)).toEqual({ ok: false, reason: "huella", versionRetried: true });
    expect(reads).toBe(2);
  });
  it("una ficha que solo cambió su contenido durante la lectura (otro mensaje) entra con su versión nueva, sin reintento (07-12-2026)", async () => {
    const base = page(T0);
    touch(4, T0 + 500, { name: "primera versión" });
    touch(9, T0 + 600);
    let reads = 0;
    // Entre la lectura ligera y la ancha llegan dos mensajes más a cada uno.
    db.beforeWide = () => {
      reads += 1;
      touch(4, T0 + 1_200, { last_interaction_at: at(T0 + 1_200), name: "segunda versión" });
      touch(9, T0 + 1_300, { needs_attention: true });
    };
    const now = T0 + 60_000;
    const out = await client(base, now);
    expect(reads).toBe(1);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result).not.toHaveProperty("versionRetried");
    expect(out.matches).toBe(true);
    expect(out.rows).toEqual(page(now).rows);
    expect(out.rows.find((r) => r.id === id(4))!.name).toBe("segunda versión");
  });
  it("una ficha que salió de la cola durante la lectura sigue pidiendo el reintento", async () => {
    const base = page(T0);
    touch(4, T0 + 500);
    let reads = 0;
    db.beforeWide = () => { reads += 1; if (reads === 1) touch(4, T0 + 1_200, { category: "won" }); };
    const out = await client(base, T0 + 60_000);
    expect(reads).toBe(2);
    expect(out.ok && out.matches).toBe(true);
    if (out.ok) expect(out.rows.some((r) => r.id === id(4))).toBe(false);
  });
  it("el reparto oculta un lead que no cambió: la huella no coincide", async () => {
    db.routed = true;
    const base = page(T0);
    db.blocked.add(id(20));
    const out = await client(base, T0 + 5 * 60_000);
    // El servidor contestó bien; es la huella la que lo detecta.
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.matches).toBe(false);
  });

  it("el reparto suelta un lead que no cambió: la huella no coincide", async () => {
    db.routed = true;
    db.blocked.add(id(21));
    const base = page(T0);
    db.blocked.clear();
    const out = await client(base, T0 + 5 * 60_000);
    // El servidor contestó bien; es la huella la que lo detecta.
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.matches).toBe(false);
  });

  it("un lead borrado: la huella no coincide", async () => {
    const base = page(T0);
    db.rows.delete(id(30));
    const out = await client(base, T0 + 5 * 60_000);
    // El servidor contestó bien; es la huella la que lo detecta.
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.matches).toBe(false);
  });

  it("un guardado más largo que el margen: la huella no coincide", async () => {
    const base = page(T0);
    touch(31, T0 - 10 * 60_000, { name: "Guardado larguísimo" });
    const out = await client(base, T0 + 5 * 60_000);
    // El servidor contestó bien; es la huella la que lo detecta.
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.matches).toBe(false);
  });

  it("cambió el catálogo de productos de la tienda", async () => {
    const base = page(T0);
    db.catalogs.set(STORE, "nuevo");
    expect(await delta(base, T0 + 5 * 60_000)).toEqual({ ok: false, reason: "catalogo" });
  });

  it("la cola pasó el tope, falló una lectura o la lista negra", async () => {
    const base = page(T0);
    db.capped = true;
    expect(await delta(base, T0 + 60_000)).toEqual({ ok: false, reason: "tope" });
    db.capped = false;
    db.versionsFail = true;
    expect(await delta(base, T0 + 60_000)).toEqual({ ok: false, reason: "lectura" });
    db.versionsFail = false;
    db.listaNegraFail = true;
    expect(await delta(base, T0 + 60_000)).toEqual({ ok: false, reason: "lista_negra" });
  });

  it("una base de hace más de dos horas, o una tienda fuera de la vista", async () => {
    const base = page(T0);
    expect(await delta(base, T0 + 2 * 60 * 60_000 + 1)).toEqual({ ok: false, reason: "vieja" });
    const ajena = { ...base.state.catalogs, "33333333-3333-4333-8333-333333333333": "v:base" };
    expect(await readLeadsQueueDelta([STORE], stores, { since: base.state.since, hashes: base.state.hashes, catalogs: ajena }, () => T0 + 60_000))
      .toEqual({ ok: false, reason: "alcance" });
  });
});

describe("la línea de tiempos de la lectura parcial", () => {
  const lineOf = (calls: unknown[][]) => {
    const line = calls.map((c) => String(c[0])).find((l) => l.startsWith("[leads-parcial] carga "));
    return line ? (JSON.parse(line.slice("[leads-parcial] carga ".length)) as Record<string, unknown>) : null;
  };

  it("deja una línea por lectura, con sus etapas y solo números", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const base = page(T0);
    touch(3, T0 + 60_000, { name: "editado" });
    await delta(base, T0 + 5 * 60_000);
    const data = lineOf(spy.mock.calls);
    spy.mockRestore();
    expect(data).not.toBeNull();
    for (const stage of ["versiones", "cambios", "reparto", "cola", "coberturaAnterior", "filas", "listaNegra", "catalogos", "anuncios", "productos"]) {
      expect(data).toHaveProperty(stage);
    }
    expect(Object.values(data!).every((v) => typeof v === "number")).toBe(true);
    expect(data).toMatchObject({ cambiados: 1, filas: 60 });
  });

  it("la que pide la cola entera deja el motivo como conteo", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const base = page(T0);
    db.catalogs.set(STORE, "nuevo");
    await delta(base, T0 + 5 * 60_000);
    const data = lineOf(spy.mock.calls);
    spy.mockRestore();
    expect(data).toMatchObject({ entera_catalogo: 1 });
  });
});
