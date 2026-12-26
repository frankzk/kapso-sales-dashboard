// «Novedad del courier» con el botón de «Reintentos Aliclik» (owner, 09-12-2026):
// «mira en estos pedidos de Reintento aliclik, el agente grok ya entraba a dejar
// la ubicacion. no puedes entrar a implementar lo mismo para la seccion de
// novedades? tanto que el grok entre a poner las coordenadas como implementar
// ese boton azul para crear la guia en un click». Las novedades de GF Courier
// (En curso, guía GF viva en incidencia) traen su reintento «GF Courier →
// AUTOECOM» aparte (`retryOnly`), sin volverse filas de Repro Lima, y entran a
// la cola del agente si no tienen coordenada.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/access", () => ({ getCurrentUser: async () => null, getAccessibleStores: async () => [] }));
vi.mock("@/lib/permissions-access", () => ({ getMasterPermissions: async () => ({ can: () => true }) }));
vi.mock("@/lib/agent-names", () => ({
  resolveAgentNames: async (ids: Iterable<string>) => Object.fromEntries([...ids].map((id) => [id, id.replace(/^u-/, "")])),
}));

import { loadReproLima, type ReproScope } from "@/lib/repro-lima-access";
import { GF_INCIDENT_CHAIN_REASONS, gfIncidentFollowsChain, gfIncidentOrderIds } from "@/lib/gf-incident-orders";
import { retryLocationBadge, retryLocationReady, retryLocationStatus } from "@/lib/retry-location-status";

type Row = Record<string, any>;

const MAX_ROWS = 1000;

function fakeDb(seed: Record<string, Row[]>, opts: { onRead?: (table: string, from: number | null, db: Record<string, Row[]>) => void } = {}) {
  const db: Record<string, Row[]> = Object.fromEntries(Object.entries(seed).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))]));
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let op: "select" | "update" = "select";
    let value: any = null;
    let single = false;
    let range: [number, number] | null = null;
    const q: any = {};
    q.select = () => q;
    q.eq = (col: string, v: unknown) => { filters.push((r) => r[col] === v); return q; };
    q.neq = (col: string, v: unknown) => { filters.push((r) => r[col] !== v); return q; };
    q.like = (col: string, v: string) => { filters.push((r) => String(r[col] ?? "").startsWith(v.replace(/%$/, ""))); return q; };
    q.ilike = (col: string, v: string) => { const re = new RegExp(`^${v.replace(/%/g, ".*")}$`, "i"); filters.push((r) => re.test(String(r[col] ?? ""))); return q; };
    q.gte = (col: string, v: string) => { filters.push((r) => r[col] != null && r[col] >= v); return q; };
    q.lte = (col: string, v: string) => { filters.push((r) => r[col] != null && r[col] <= v); return q; };
    q.in = (col: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[col])); return q; };
    q.is = (col: string, v: unknown) => { filters.push((r) => (v === null ? r[col] == null : r[col] === v)); return q; };
    q.gt = (col: string, v: string) => { filters.push((r) => r[col] != null && r[col] > v); return q; };
    q.not = (col: string, operator: string, v: unknown) => { filters.push((r) => (operator === "is" && v === null ? r[col] != null : r[col] !== v)); return q; };
    q.order = (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return q; };
    q.limit = () => q;
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.update = (v: any) => { op = "update"; value = v; return q; };
    const run = () => {
      const rows = (db[table] ??= []);
      const match = (r: Row) => filters.every((f) => f(r));
      if (op === "update") {
        const affected = rows.filter(match);
        for (const r of affected) Object.assign(r, value);
        return { data: affected, error: null };
      }
      let out = rows.filter(match);
      if (orders.length) {
        out = [...out].sort((a, b) => {
          for (const { col, asc } of orders) {
            const x = a[col] ?? "";
            const y = b[col] ?? "";
            if (x < y) return asc ? -1 : 1;
            if (x > y) return asc ? 1 : -1;
          }
          return 0;
        });
      }
      if (range) out = out.slice(range[0], range[1] + 1);
      out = out.slice(0, MAX_ROWS);
      opts.onRead?.(table, range?.[0] ?? null, db);
      return { data: single ? out[0] ?? null : out, error: null };
    };
    q.maybeSingle = q.single = async () => { single = true; return run(); };
    q.then = (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject);
    return q;
  };
  return { admin: { from, rpc: vi.fn(), auth: { admin: { getUserById: async () => ({ data: { user: null } }) } } } as never, db };
}


const scope: ReproScope = { userId: "u-me", storeIds: new Set(["s1"]) };

function orderRow(id: string, extra: Row = {}): Row {
  return {
    order_id: id, store_id: "s1", order_name: `#${id}`, customer_name: "Ana", customer_phone: "987654321",
    district: "Surco", region: "Lima", province: "Lima", order_total: 120, macro_since: "2026-10-10T20:00:00Z",
    macro_stage: "en_curso", macro_substage: "por_reprogramar_lima", operational_status: null, coverage: "lima", ...extra,
  };
}

function openCase(extra: Row = {}): Row {
  return {
    id: "case-1", store_id: "s1", order_id: "o1", episode_key: "s:stop-1|o:-", episode_at: "2026-10-10T20:00:00.000Z",
    opened_at: "2026-10-11T14:00:00Z", opened_by: "u-diana", claimed_by: null, claimed_until: null,
    call_count: 0, no_answer_count: 0, last_call_at: null, last_outcome: null, next_call_at: null,
    agreement_call_id: null, agreed_on: null, agreed_courier: null, changes: {}, box_action: null, box_location: null,
    decided_by: null, decided_at: null, materialized_at: null, materialized_on: null,
    closed_at: null, closed_by: null, close_reason: null, close_note: null, ...extra,
  };
}

/** KP o1: Roy no lo entregó el sáb 10/10 con su S01 (`stop-1`). */
function seed(over: { cases?: Row[]; calls?: Row[]; events?: Row[]; items?: Row[]; shipments?: Row[]; stops?: Row[] } = {}): Record<string, Row[]> {
  return {
    order_master: [orderRow("o1")],
    orders: [{ id: "o1", store_id: "s1", cancelled_at: null }],
    shipments: over.shipments ?? [{
      id: "sh1", order_id: "o1", store_id: "s1", courier: "propio", created_via: "grupo_gf_courier", delivery_status: "pendiente",
      custody_state: "empresa", custody_transferred_at: null, output_number: 1, output_code: "KP1-S01", guide_code: null,
      status_category: "pending", reported_status: null, swayp_state: null, returned_at: null, dispatched_at: "2026-10-10T14:00:00Z",
      updated_at: "2026-10-10T20:00:00Z", closed_at: null,
    }],
    delivery_stops: over.stops ?? [{
      id: "stop-1", order_id: "o1", shipment_id: "sh1", route_id: "r1", status: "no_entregado", outcome_reason: "no_contesta",
      note: null, photo_path: null, reported_at: "2026-10-10T20:00:00Z", requested_date: null, dispatch_manifest_id: "box-1",
    }],
    delivery_routes: [{ id: "r1", route_date: "2026-10-10", rider_id: "rd1" }],
    riders: [{ id: "rd1", full_name: "Roy" }],
    stores: [{ id: "s1", name: "Tienda", org_id: "org1" }],
    logistics_providers: [{ id: "p1", org_id: "org1", status: "active", same_day_cutoff: "12:00:00", code: "grupo-gf-courier" }],
    logistics_requests: [],
    gf_dispatch_programs: [],
    order_events: over.events ?? [],
    lima_repro_cases: over.cases ?? [openCase()],
    lima_repro_calls: over.calls ?? [],
    dispatch_manifest_items: over.items ?? [],
    dispatch_manifests: [{ id: "box-1", courier: "propio", route_date: "2026-10-10", rider_id: "rd1", driver_name: "Roy", state: "open", load_number: 1, delivery_route_id: "r1" }],
  };
}


const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

/** Lun 12/10 a las 10:00 de Lima. */
const NOW = new Date("2026-10-12T15:00:00Z");

/** Una novedad de GF Courier: En curso, su guía GF salió el domingo 11/10 y GF reportó la incidencia. */
function novedad(id: string, reported: string, extra: { order?: Row; shipment?: Row } = {}) {
  return {
    order: orderRow(id, { macro_stage: "en_curso", macro_substage: "en_transito", latitude: null, longitude: null, ...extra.order }),
    shipment: {
      id: `sh-${id}`, order_id: id, store_id: "s1", courier: "gf_courier", created_via: "gf_courier_api", delivery_status: "pendiente",
      custody_state: "courier", custody_transferred_at: "2026-10-11T13:00:00Z", output_number: 1, output_code: `GF-${id}`, guide_code: `KENKU-${id}`,
      status_category: "pending", reported_status: reported, swayp_state: null, returned_at: null, dispatched_at: "2026-10-11T14:52:00Z",
      updated_at: "2026-10-11T22:00:00Z", closed_at: null, ...extra.shipment,
    },
  };
}

function withNovedades(list: ReturnType<typeof novedad>[], extra: Record<string, Row[]> = {}) {
  const s = seed();
  s.order_master = [...s.order_master!, ...list.map((n) => n.order)];
  s.orders = [...s.orders!, ...list.map((n) => ({ id: n.order.order_id, store_id: "s1", cancelled_at: null }))];
  s.shipments = [...s.shipments!, ...list.map((n) => n.shipment)];
  return { ...s, ...extra };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("qué incidencias de GF Courier traen el botón", () => {
  it("no contesta, no estaba, se cayó el pedido y otro; el rechazo, la reprogramación, la dirección y sin dinero no", () => {
    expect([...GF_INCIDENT_CHAIN_REASONS].sort()).toEqual(["no_contesta", "no_estaba", "otro", "pedido_caido"]);
    expect(["INCIDENT:NO_ANSWER", "INCIDENT:CUSTOMER_ABSENT", "INCIDENT:ORDER_DROPPED", "INCIDENT:OTHER"].map(gfIncidentFollowsChain)).toEqual([true, true, true, true]);
    expect(["REFUSED", "INCIDENT:RESCHEDULE_REQUESTED", "INCIDENT:WRONG_ADDRESS", "INCIDENT:NO_CASH", "INCIDENT:DUPLICATE", "OUT_FOR_DELIVERY", null].map(gfIncidentFollowsChain))
      .toEqual([false, false, false, false, false, false, false]);
  });

  it("solo las guías GF vivas de las tiendas pedidas", async () => {
    const live = novedad("o2", "INCIDENT:NO_ANSWER").shipment;
    const { admin } = fakeDb({ shipments: [
      live,
      { ...live, id: "x1", order_id: "o3", delivery_status: "entregado" },
      { ...live, id: "x2", order_id: "o4", returned_at: "2026-10-12T10:00:00Z" },
      { ...live, id: "x3", order_id: "o5", store_id: "otra" },
      { ...live, id: "x4", order_id: "o6", reported_status: "INCIDENT:RESCHEDULE_REQUESTED" },
      { ...live, id: "x5", order_id: "o7", courier: "aliclik" },
    ] });
    expect([...(await gfIncidentOrderIds(admin as never, ["s1"]))]).toEqual(["o2"]);
    expect([...(await gfIncidentOrderIds(admin as never, []))]).toEqual([]);
  });
});

describe("la pantalla: el reintento de la novedad, sin volverla fila de Repro Lima", () => {
  it("trae «GF Courier → AUTOECOM» listo para aprobar y la ubicación que propuso el agente", async () => {
    const { admin } = fakeDb(withNovedades([novedad("o2", "INCIDENT:NO_ANSWER")], {
      agent_actions: [{
        order_id: "o2", action: "nota", status: "hecha", created_at: "2026-10-12T13:00:00Z", details: null,
        body: "Ubicación (revisión 12-10-2026): domicilio localizado. Coordenadas: -12.0915, -77.0242. Precisión: unos 40 m. Fuente: OSM.",
      }],
    }));
    const data = await loadReproLima(admin, scope, NOW, { attention: true, closeStale: false });
    expect(data.rows.map((r) => r.orderId)).toEqual(["o1"]);
    expect(data.retryOnly?.o2).toMatchObject({
      retryChain: { next: "autoecom", ready: true, carrier: "gf_courier", variant: "gfcourier_autoecom:no_contesta" },
      hasCoordinate: false,
      locationSuggestion: { clase: "domicilio_localizado", lat: -12.0915, lng: -77.0242, precisionM: 40 },
    });
  });

  it("el mismo día, desde las 19:30 (antes, sin aprobar)", async () => {
    const today = novedad("o2", "INCIDENT:CUSTOMER_ABSENT", { shipment: { dispatched_at: "2026-10-12T14:00:00Z" } });
    const before = await loadReproLima(fakeDb(withNovedades([today])).admin, scope, new Date("2026-10-12T23:00:00Z"), { attention: true, closeStale: false });
    expect(before.retryOnly?.o2?.retryChain).toMatchObject({ ready: false, carrier: "gf_courier" });
    const after = await loadReproLima(fakeDb(withNovedades([today])).admin, scope, new Date("2026-10-13T00:40:00Z"), { attention: true, closeStale: false });
    expect(after.retryOnly?.o2?.retryChain).toMatchObject({ ready: true });
  });

  it("con coordenada no busca la sugerencia; el rechazo y la reprogramación no traen nada", async () => {
    const { admin } = fakeDb(withNovedades([
      novedad("o2", "INCIDENT:ORDER_DROPPED", { order: { latitude: -12.1, longitude: -77.0 } }),
      novedad("o3", "REFUSED"),
      novedad("o4", "INCIDENT:RESCHEDULE_REQUESTED"),
    ]));
    const data = await loadReproLima(admin, scope, NOW, { attention: true, closeStale: false });
    expect(data.retryOnly?.o2).toMatchObject({ hasCoordinate: true, locationSuggestion: null, retryChain: { variant: "gfcourier_autoecom:pedido_caido" } });
    expect(Object.keys(data.retryOnly ?? {})).toEqual(["o2"]);
  });

  it("la ficha y «Aprobar» (un pedido, `orderIds`) no leen las novedades", async () => {
    const { admin } = fakeDb(withNovedades([novedad("o2", "INCIDENT:NO_ANSWER")]));
    const data = await loadReproLima(admin, scope, NOW, { attention: true, orderIds: ["o1"], closeStale: false });
    expect(data.retryOnly).toBeUndefined();
  });

  it("la fila de la novedad muestra el reintento con «Aprobar» y el texto de GF", () => {
    expect(read("components/repro-lima-board.tsx")).toContain("retryOnly={data.retryOnly}");
    const pending = flat(read("components/repro-lima-pending.tsx"));
    expect(pending).toContain("retryOnly={retryOnly?.[row.orderId]}");
    expect(pending).toContain("? { chain: retryOnly.retryChain, suggestion: retryOnly.hasCoordinate ? null : retryOnly.locationSuggestion, location: retryOnly.locationStatus }");
    expect(pending).toContain("`GF Courier lo reportó hoy: se aprueba desde las ${GF_INCIDENT_CUTOFF_LABEL}.`");
    expect(pending).toContain("El paquete sigue con GF Courier: al crear la guía, Kapta intenta anular la de GF.");
  });

  it("«Aprobar» y la pantalla cuentan las 19:30 con la hora de ahora", () => {
    const actions = read("app/dashboard/pedidos/repro-lima/retry-actions.ts");
    expect(actions).toContain("chain: retryChainOf(facts, open, limaTodayKey(), new Date())");
    expect(actions).toContain("`GF Courier lo reportó hoy: el reintento se aprueba desde las ${GF_INCIDENT_CUTOFF_LABEL}.`");
    expect(read("lib/repro-lima-access.ts")).toContain("retryChain: retryChainOf(f, open, today, now),");
  });
});

describe("si tiene GPS, junto a «Aprobar», y «Pedir GPS» (owner, 09-12-2026)", () => {
  const HOUSE = { clase: "domicilio_localizado" as const, lat: -12.0915, lng: -77.0242, at: "2026-10-12T13:00:00Z", precisionM: 40 };

  it("la regla: el pedido, el domicilio del agente que «Aprobar» usaría, una propuesta, lo pedido a Grok o nada", () => {
    expect(retryLocationStatus({ hasCoordinate: true, suggestion: HOUSE, agentMode: "activo", requestedAt: null })).toEqual({ kind: "pedido" });
    expect(retryLocationStatus({ hasCoordinate: false, suggestion: HOUSE, agentMode: "activo", requestedAt: null })).toEqual({ kind: "encontrado", source: "agente", precisionM: 40 });
    // En Simulación (o a más de 300 m) el domicilio no es GPS para «Aprobar»: lo mira una persona.
    expect(retryLocationStatus({ hasCoordinate: false, suggestion: HOUSE, agentMode: "simulacion", requestedAt: null })).toEqual({ kind: "sugerencia" });
    expect(retryLocationStatus({ hasCoordinate: false, suggestion: { ...HOUSE, precisionM: 400 }, agentMode: "activo", requestedAt: null })).toEqual({ kind: "sugerencia" });
    expect(retryLocationStatus({ hasCoordinate: false, suggestion: null, agentMode: null, requestedAt: "2026-10-12T14:00:00Z" })).toEqual({ kind: "pedida", at: "2026-10-12T14:00:00Z" });
    // El GPS que mandó la clienta y el agente copió del chat no es «un punto del agente» (09-12-2026, #AUR902168).
    const clientPin = retryLocationStatus({ hasCoordinate: false, suggestion: { ...HOUSE, clase: "gps_cliente" }, agentMode: null, requestedAt: null });
    expect(clientPin).toEqual({ kind: "sugerencia", clientPin: true });
    expect(retryLocationBadge(clientPin)).toMatchObject({ text: "Sin GPS en el pedido · la clienta mandó uno", tone: "info" });
    expect(retryLocationStatus({ hasCoordinate: false, suggestion: null, agentMode: "activo", requestedAt: null })).toEqual({ kind: "sin_gps" });
  });

  it("la chapa: verde con GPS, azul si está en camino, ámbar sin nada", () => {
    expect(retryLocationBadge({ kind: "pedido" })).toMatchObject({ text: "Con GPS", tone: "ok" });
    expect(retryLocationBadge({ kind: "encontrado", source: "agente", precisionM: 40 })).toMatchObject({ text: "GPS del agente · a unos 40 m", tone: "ok" });
    expect(retryLocationBadge({ kind: "encontrado", source: "kapso" })).toMatchObject({ text: "GPS de WhatsApp", tone: "ok" });
    expect(retryLocationBadge({ kind: "encontrado", source: "google" })).toMatchObject({ text: "GPS por dirección (Google)", tone: "ok" });
    expect(retryLocationBadge({ kind: "sugerencia" })).toMatchObject({ text: "Sin GPS · el agente propone uno", tone: "info" });
    expect(retryLocationBadge({ kind: "pedida", at: "x" })).toMatchObject({ text: "Sin GPS · pedido a Grok", tone: "info" });
    expect(retryLocationBadge({ kind: "sin_gps" })).toMatchObject({ text: "Sin GPS", tone: "warn", hint: expect.stringContaining("en los chats de WhatsApp y en Google") });
    expect([{ kind: "pedido" }, { kind: "encontrado", source: "chatby" }, { kind: "sugerencia" }, { kind: "pedida", at: "x" }, { kind: "sin_gps" }].map((st) => retryLocationReady(st as never)))
      .toEqual([true, true, false, false, false]);
  });

  it("la pantalla la calcula para cada reintento: «Usar la ubicación del agente» de la organización y lo pedido a Grok", async () => {
    const note = (order_id: string) => ({
      order_id, action: "nota", status: "hecha", created_at: "2026-10-12T13:00:00Z", details: null,
      body: "Ubicación (revisión 12-10-2026): domicilio localizado. Coordenadas: -12.0915, -77.0242. Precisión: unos 40 m. Fuente: OSM.",
    });
    const extra = {
      agent_actions: [note("o2")],
      agent_location_requests: [{ order_id: "o3", status: "pendiente", lima_day: "2026-10-12", requested_at: "2026-10-12T14:45:00Z" }],
      lima_retry_auto_settings: [{ org_id: "org1", daily_cap: 25, agent_location_mode: "activo" }],
    };
    const list = [
      novedad("o2", "INCIDENT:NO_ANSWER"),
      novedad("o3", "INCIDENT:NO_ANSWER"),
      novedad("o4", "INCIDENT:NO_ANSWER"),
      novedad("o5", "INCIDENT:NO_ANSWER", { order: { latitude: -12.1, longitude: -77.0 } }),
    ];
    const data = await loadReproLima(fakeDb(withNovedades(list, extra)).admin, scope, NOW, { attention: true, closeStale: false });
    expect(Object.fromEntries(Object.entries(data.retryOnly ?? {}).map(([id, r]) => [id, r.locationStatus]))).toEqual({
      o2: { kind: "encontrado", source: "agente", precisionM: 40 },
      o3: { kind: "pedida", at: "2026-10-12T14:45:00Z" },
      o4: { kind: "sin_gps" },
      o5: { kind: "pedido" },
    });
    // Sin «Usar la ubicación del agente» en Activo, el domicilio es una propuesta que mira una persona.
    const off = await loadReproLima(fakeDb(withNovedades(list, { ...extra, lima_retry_auto_settings: [] })).admin, scope, NOW, { attention: true, closeStale: false });
    expect(off.retryOnly?.o2?.locationStatus).toEqual({ kind: "sugerencia" });
  });

  it("la fila: la chapa junto a «Aprobar», «Ver en Maps» y «Pedir GPS» solo si falta; GF Courier no la lleva", () => {
    const pending = flat(read("components/repro-lima-pending.tsx"));
    // Desde el 26-12-2026 también en la fila de GF Courier que ofrece ALIDRIVER.
    expect(pending).toContain("const needsGps = chainNextIsAliclik(chain.next) || (other !== null && chainNextIsAliclik(other.next));");
    expect(pending).toContain("<b className=\"font-semibold text-ink-900\">La clienta mandó su GPS por WhatsApp</b> (lo encontró el agente en el chat).");
    expect(pending).toContain("const badge = needsGps && gps ? retryLocationBadge(gps.status) : null;");
    expect(pending).toContain("{needsGps && gps && !retryLocationReady(gps.status) && (");
    expect(pending).toContain('{pending && working === "gps" ? "Buscando GPS…" : "Pedir GPS"}');
    expect(pending).toContain("const result = await findRetryLocation(orderId);");
  });
});
