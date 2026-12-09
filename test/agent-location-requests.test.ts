// Kapta le pide la ubicación al agente de IA (Grok) y usa su «Domicilio
// localizado» de hasta 300 m (owner, 08-12-2026; MOM §9.5, §42.11 y §42.13):
// «se me ocurre que se pueda mandar un webhook o solicitud a mi agente de grok
// y el nos devuelva la ubicacion», «ambos puede ser?» y «puede ser con
// precisión de hasta 300m?».

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const h = vi.hoisted(() => ({
  today: "2026-12-08",
  xai: "xai-secreta" as string | null,
  token: "kagt_secreto" as string | null,
  geocoded: [] as Row[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({
  env: {
    xaiApiKey: () => h.xai,
    kaptaAgentToken: () => h.token,
    xaiLocationModel: () => "grok-prueba",
    siteUrl: () => "https://kapta.test",
    googleGeocodingApiKey: () => "k",
    chatbyApiKey: () => "",
  },
}));
vi.mock("@/lib/shipments", () => ({ limaTodayKey: () => h.today }));
vi.mock("@/lib/geocode-google-server", () => ({
  geocodeOrderAddress: async (_admin: unknown, order: Row) => {
    h.geocoded.push(order);
    return { kind: "ok", lat: -12.2, lng: -77.2 };
  },
  latestGeocodeLimaRun: async () => null,
  googlePinnedOrderIds: async () => new Set(),
}));
vi.mock("@/lib/chatby-api", () => ({ fetchChatbyConversation: async () => ({ status: "sin_conversacion" }) }));

import {
  AGENT_REQUEST_DAILY_CAP,
  agentLocationTask,
  agentQueueTodayText,
  agentRequestAnswered,
  agentRequestToSend,
  limaDayMinus,
  shouldRequestAgentLocation,
} from "@/lib/agent-location-requests";
import { loadAgentLocationQueue, requestAgentLocation, requestAgentLocations, settleAnsweredRequests } from "@/lib/agent-location-requests-server";
import {
  GROK_LOCATION_TOOLS,
  enqueueGfNovedades,
  grokErrorText,
  grokLocationRequestBody,
  limaDayStartIso,
  runGrokLocationRequests,
} from "@/lib/grok-location-request-server";
import { AGENT_AUTO_MAX_METERS, agentLocationAutoUsable, agentLocationDetails, agentLocationNoteBody, agentLocationOf } from "@/lib/agent-location";
import { agentBearerToken } from "@/lib/agent-auth";
import { AGENT_TOOLS } from "@/lib/agent-tools";
import { locateRetryOrder, retryAgentModeFrom } from "@/lib/lima-retry-location";
import {
  RETRY_AGENT_COORDINATE_NOTE,
  retryAgentRequestDetail,
  retryAgentWouldDetail,
  retryCoordinateNote,
  retryGpsSource,
  retryLocationMissing,
} from "@/lib/lima-retry-auto";
import { gpsSourceLabel } from "@/lib/guide-gps";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

/** Una base en memoria con lo que usan la cola, el conector y la pasada de Grok. */
function fakeDb(seed: Record<string, Row[]>) {
  const db: Record<string, Row[]> = Object.fromEntries(Object.entries(seed).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))]));
  const ctl = { fail: null as null | ((table: string, op: string, value: any) => { code?: string; message: string } | null) };
  let seq = 1;
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op = "select";
    let value: any = null;
    let head = false;
    let returning = false;
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    const q: any = {};
    q.select = (_cols?: string, opts?: { head?: boolean }) => {
      if (op !== "select") returning = true;
      head = !!opts?.head;
      return q;
    };
    q.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; };
    q.in = (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return q; };
    q.gte = (c: string, v: string) => { filters.push((r) => r[c] != null && String(r[c]) >= v); return q; };
    q.ilike = (c: string, v: string) => { const re = new RegExp(`^${v.replace(/%/g, ".*")}$`, "i"); filters.push((r) => re.test(String(r[c] ?? ""))); return q; };
    q.like = (c: string, v: string) => { filters.push((r) => String(r[c] ?? "").startsWith(v.replace(/%$/, ""))); return q; };
    q.is = (c: string, v: unknown) => { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return q; };
    q.upsert = (v: any, o: { onConflict?: string; ignoreDuplicates?: boolean } = {}) => { op = "upsert"; value = v; upsertOpts = o; return q; };
    q.order = () => q;
    q.limit = () => q;
    q.insert = (v: any) => { op = "insert"; value = v; return q; };
    q.update = (v: any) => { op = "update"; value = v; return q; };
    const run = () => {
      const failed = ctl.fail?.(table, op, value);
      if (failed) return { data: null, error: failed, count: null };
      const rows = (db[table] ??= []);
      const match = (r: Row) => filters.every((f) => f(r));
      if (op === "select") {
        // Copias, como las de la base: cambiar la fila no cambia lo que ya se leyó.
        const out = rows.filter(match).map((r) => ({ ...r }));
        return { data: head ? null : out, error: null, count: out.length };
      }
      if (op === "insert" || op === "upsert") {
        const keys = (upsertOpts.onConflict ?? "").split(",").filter(Boolean);
        const added = [];
        for (const v of Array.isArray(value) ? value : [value]) {
          if (op === "upsert" && keys.length && rows.some((r) => keys.every((k) => r[k] === v[k]))) continue;
          const row = { id: `r${seq++}`, status: "pendiente", attempts: 0, requested_at: "2026-12-08T15:40:00.000Z", ...v };
          rows.push(row);
          added.push(row);
        }
        return { data: added, error: null };
      }
      const hit = rows.filter(match);
      for (const r of hit) Object.assign(r, value);
      return { data: returning ? hit.map((r) => ({ id: r.id })) : null, error: null };
    };
    q.then = (ok: (v: unknown) => void, ko: (e: unknown) => void) => Promise.resolve().then(run).then(ok, ko);
    q.maybeSingle = () => ({ then: (ok: (v: unknown) => void, ko: (e: unknown) => void) => Promise.resolve().then(run).then((r: any) => ({ data: r.data?.[0] ?? null, error: r.error })).then(ok, ko) });
    return q;
  };
  return { admin: { from } as never, db, ctl };
}

const ORG = "org-1";
const request = (extra: Row = {}): Row => ({
  id: "q1", org_id: ORG, store_id: "s1", order_id: "o1", order_name: "#AUR902411", lima_day: "2026-12-08",
  status: "pendiente", attempts: 0, requested_at: "2026-12-08T15:40:00.000Z", sent_at: null, answered_at: null, error: null, ...extra,
});
const note = (order_id: string, created_at: string, body = "Ubicación (revisión 08-12-2026): domicilio localizado. Coordenadas: -12.01, -77.01.") =>
  ({ order_id, created_at, body, action: "nota", status: "hecha" });

beforeEach(() => {
  h.today = "2026-12-08";
  h.xai = "xai-secreta";
  h.token = "kagt_secreto";
  h.geocoded = [];
});

// ---------------------------------------------------------------------------

describe("sin persona, solo un «Domicilio localizado» a 300 m o menos", () => {
  it("la regla de los 300 m", () => {
    expect(AGENT_AUTO_MAX_METERS).toBe(300);
    expect(agentLocationAutoUsable({ clase: "domicilio_localizado", precisionM: 300 })).toBe(true);
    expect(agentLocationAutoUsable({ clase: "domicilio_localizado", precisionM: 301 })).toBe(false);
    expect(agentLocationAutoUsable({ clase: "domicilio_localizado" })).toBe(false);
    expect(agentLocationAutoUsable({ clase: "gps_cliente", precisionM: 10 })).toBe(false);
    expect(agentLocationAutoUsable(null)).toBe(false);
  });

  it("la precisión va en la nota y en el dato, y se lee de vuelta de los dos", () => {
    const body = agentLocationNoteBody({ clase: "domicilio_localizado", lat: -12.0915, lng: -77.0242, fuente: "OSM, lote 12", precisionM: 40, today: "2026-12-08" });
    expect(body).toContain("Precisión: unos 40 m.");
    expect(agentLocationOf({ body })).toEqual({ clase: "domicilio_localizado", lat: -12.0915, lng: -77.0242, precisionM: 40 });
    const details = agentLocationDetails({ clase: "domicilio_localizado", lat: -12.0915, lng: -77.0242, fuente: "OSM", precisionM: 40 });
    expect(details).toEqual({ ubicacion: { clase: "domicilio_localizado", lat: -12.0915, lng: -77.0242, precision_m: 40, fuente: "OSM" } });
    expect(agentLocationOf({ details, body: null })).toMatchObject({ precisionM: 40 });
    // Sin precisión, el dato queda como antes del 08-12-2026.
    expect(agentLocationOf({ body: "Ubicación (revisión 01-12-2026): domicilio localizado. Coordenadas: -12.0123, -77.0123." })).toEqual({ clase: "domicilio_localizado", lat: -12.0123, lng: -77.0123 });
  });

  it("`proponer_ubicacion` acepta `precision_m` de 1 a 5000 y lo dice en su descripción", () => {
    const tool = AGENT_TOOLS.find((t) => t.name === "proponer_ubicacion")!;
    const base = { pedido: "#AUR1", clase: "domicilio_localizado", latitud: -12.09, longitud: -77.02, fuente: "OSM", origen: "rutina" };
    expect(tool.input.safeParse({ ...base, precision_m: 40 }).success).toBe(true);
    expect(tool.input.safeParse({ ...base, precision_m: 0 }).success).toBe(false);
    expect(tool.input.safeParse({ ...base, precision_m: 5001 }).success).toBe(false);
    expect(JSON.stringify((tool.input as any).shape.precision_m.description)).toContain("300 m o menos");
  });
});

describe("dónde entra en la búsqueda de los reintentos: después de WhatsApp y antes de Google", () => {
  const ORDER = { order_id: "o1", store_id: "s1", coverage: "lima", latitude: null, longitude: null, address: "Av. Las Flores, Paradero 21", district: "San Juan de Lurigancho" };
  const HOUSE = { clase: "domicilio_localizado" as const, lat: -12.0915, lng: -77.0242, at: "2026-12-08T16:00:00Z", precisionM: 40 };
  const admin = { from: () => { throw new Error("no lee la base"); } } as never;

  it("Activo: con el domicilio a 300 m o menos no se le pregunta a Google", async () => {
    const where = await locateRetryOrder(admin, ORDER, "k", { agent: { mode: "activo", load: async () => HOUSE } });
    expect(where.located).toEqual({ coordinate: { value: "-12.0915, -77.0242", source: "agente" } });
    expect(h.geocoded).toEqual([]);
  });

  it("Simulación: sigue a Google y dice con cuál se habría cotizado", async () => {
    const where = await locateRetryOrder(admin, ORDER, "k", { agent: { mode: "simulacion", load: async () => HOUSE } });
    expect(where.located).toEqual({ coordinate: { value: "-12.2, -77.2", source: "google" } });
    expect(where.agentWould).toEqual(HOUSE);
  });

  it("de más de 300 m, sin precisión, de otra clase o si la lectura falla: no hay punto del agente", async () => {
    for (const load of [async () => ({ ...HOUSE, precisionM: 301 }), async () => ({ ...HOUSE, precisionM: undefined }), async () => ({ ...HOUSE, clase: "gps_cliente" as const }), async () => { throw new Error("x"); }]) {
      const where = await locateRetryOrder(admin, ORDER, "k", { agent: { mode: "activo", load } });
      expect(where.located).toEqual({ coordinate: { value: "-12.2, -77.2", source: "google" } });
      expect(where.agentWould).toBeUndefined();
    }
  });

  it("el modo guardado y lo que dicen el log, el aviso y la guía", () => {
    expect([retryAgentModeFrom("activo"), retryAgentModeFrom("simulacion"), retryAgentModeFrom("apagado"), retryAgentModeFrom(undefined)]).toEqual(["activo", "simulacion", null, null]);
    expect(retryCoordinateNote("agente")).toBe(RETRY_AGENT_COORDINATE_NOTE);
    expect(`Con la ${retryCoordinateNote("agente")}.`).toBe("Con la ubicación del domicilio que localizó el agente de IA (300 m o menos).");
    expect(retryLocationMissing({ ok: false, pinSinCorroborar: "Cae en otro distrito." }, "agente")).toContain("El domicilio que localizó el agente de IA no la respalda el pedido: Cae en otro distrito");
    expect(retryGpsSource("agente")).toBe("agente");
    expect(gpsSourceLabel({ source: "agente" })).toBe("domicilio localizado por el agente de IA");
    expect(retryAgentWouldDetail(40)).toBe("En Activo, «Usar la ubicación del agente» lo cotizaría con el domicilio que localizó el agente de IA (a unos 40 m).");
    expect([retryAgentRequestDetail("pedida"), retryAgentRequestDetail("ya_pedida"), retryAgentRequestDetail("pediria")]).toEqual([
      "Se le pidió la ubicación al agente de IA.", "La ubicación ya se le pidió al agente de IA.", "Se le pediría la ubicación al agente de IA.",
    ]);
  });

  it("«Aprobar» lo usa solo en Activo", () => {
    expect(read("app/dashboard/pedidos/repro-lima/retry-actions.ts")).toContain("agent: await retryAgentReadForStore(admin, row.store_id),");
    expect(read("lib/lima-retry-location.ts")).toContain('=== "activo" ? { mode: "activo" } : null;');
  });
});

describe("la cola: una vez cada 3 días por pedido; sale cuando el agente propone", () => {
  it("lo puro", () => {
    expect(limaDayMinus("2026-12-01", 2)).toBe("2026-11-29");
    expect(shouldRequestAgentLocation([], "2026-12-08")).toBe(true);
    expect(shouldRequestAgentLocation([{ lima_day: "2026-12-06" }], "2026-12-08")).toBe(false);
    expect(shouldRequestAgentLocation([{ lima_day: "2026-12-05" }], "2026-12-08")).toBe(true);
    expect(agentRequestAnswered({ requested_at: "2026-12-08T15:00:00Z" }, [{ created_at: "2026-12-07T10:00:00Z" }])).toBeNull();
    expect(agentRequestAnswered({ requested_at: "2026-12-08T15:00:00Z" }, [{ created_at: "2026-12-08T16:00:00Z" }, { created_at: "2026-12-08T15:30:00Z" }])).toBe("2026-12-08T15:30:00Z");
    expect([
      agentRequestToSend({ status: "pendiente", attempts: 0 }),
      agentRequestToSend({ status: "fallo", attempts: 1 }),
      agentRequestToSend({ status: "fallo", attempts: 2 }),
      agentRequestToSend({ status: "enviada", attempts: 1 }),
      agentRequestToSend({ status: "respondida", attempts: 1 }),
    ]).toEqual([true, true, false, false, false]);
    expect(agentQueueTodayText(null)).toBeNull();
    expect(agentQueueTodayText({ pendiente: 0, enviada: 0, respondida: 0, fallo: 0 })).toBe("Hoy ningún pedido le pidió la ubicación al agente.");
    expect(agentQueueTodayText({ pendiente: 1, enviada: 1, respondida: 2, fallo: 1 })).toBe(
      "Hoy: 5 pedidos en la cola del agente · 2 con su propuesta · 2 esperando · 1 sin respuesta de Grok.",
    );
  });

  it("ponerlo: una fila; dentro de los 3 días o con la fila ya puesta, «ya_pedida»; un error se devuelve", async () => {
    const { admin, db, ctl } = fakeDb({ agent_location_requests: [] });
    const input = { orgId: ORG, storeId: "s1", orderId: "o1", orderName: "#AUR902411", today: "2026-12-08" };
    expect(await requestAgentLocation(admin, input)).toBe("pedida");
    expect(db.agent_location_requests).toEqual([expect.objectContaining({ org_id: ORG, store_id: "s1", order_id: "o1", order_name: "#AUR902411", lima_day: "2026-12-08" })]);
    expect(await requestAgentLocation(admin, { ...input, today: "2026-12-10" })).toBe("ya_pedida");
    expect(await requestAgentLocation(admin, { ...input, today: "2026-12-11" })).toBe("pedida");
    ctl.fail = (_t, op) => (op === "insert" ? { code: "23505", message: "duplicate" } : null);
    expect(await requestAgentLocation(admin, { ...input, orderId: "o2" })).toBe("ya_pedida");
    ctl.fail = (_t, op) => (op === "select" ? { code: "42P01", message: 'relation "agent_location_requests" does not exist' } : null);
    expect(await requestAgentLocation(admin, { ...input, orderId: "o3" })).toEqual({ error: "Falta aplicar la migración 0377 (agent_location_requests)." });
  });

  it("darlas por respondidas: con una nota de ubicación de cualquier clase hecha después de pedirla", async () => {
    const rows = [request(), request({ id: "q2", order_id: "o2", order_name: "#AUR2" })];
    const { admin, db } = fakeDb({
      agent_location_requests: rows,
      agent_actions: [note("o1", "2026-12-08T16:00:00.000Z", "Ubicación (revisión 08-12-2026): no localizado."), note("o2", "2026-12-07T10:00:00.000Z")],
    });
    const settled = await settleAnsweredRequests(admin, rows as never, new Date("2026-12-08T17:00:00Z"));
    expect(settled.answered.map((r) => r.order_id)).toEqual(["o1"]);
    expect(settled.open.map((r) => r.order_id)).toEqual(["o2"]);
    expect(db.agent_location_requests![0]).toMatchObject({ status: "respondida", answered_at: "2026-12-08T16:00:00.000Z" });
  });
});

describe("las novedades de GF Courier sin coordenada entran solas a la cola (09-12-2026)", () => {
  const gf = (id: string, reported: string, extra: Row = {}) => ({
    id: `sh-${id}`, order_id: id, store_id: "s1", courier: "gf_courier", delivery_status: "pendiente", returned_at: null, reported_status: reported, ...extra,
  });
  const order = (id: string, extra: Row = {}) => ({ order_id: id, store_id: "s1", order_name: `#${id}`, coverage: "lima", macro_stage: "en_curso", latitude: null, longitude: null, ...extra });
  const base = (settings: Row[]) => ({
    lima_retry_auto_settings: settings,
    stores: [{ id: "s1", org_id: ORG, status: "active" }, { id: "s2", org_id: "org-2", status: "active" }],
    shipments: [
      gf("o1", "INCIDENT:NO_ANSWER"),
      gf("o2", "INCIDENT:ORDER_DROPPED"),
      gf("o3", "INCIDENT:NO_ANSWER"),
      gf("o4", "REFUSED"),
      gf("o5", "INCIDENT:CUSTOMER_ABSENT"),
      gf("o6", "INCIDENT:OTHER", { store_id: "s2" }),
    ],
    order_master: [order("o1"), order("o2"), order("o3", { latitude: -12.1, longitude: -77.0 }), order("o4"), order("o5"), order("o6", { store_id: "s2" })],
    agent_actions: [note("o5", "2026-12-07T12:00:00.000Z", "Ubicación (revisión 07-12-2026): domicilio localizado. Coordenadas: -12.0123, -77.0123. Precisión: unos 40 m.")],
    agent_location_requests: [] as Row[],
  });
  const on = [{ org_id: ORG, daily_cap: 25, agent_location_mode: "simulacion", agent_ask_enabled: false }];

  it("las de la cadena, sin coordenada y sin un domicilio del agente a 300 m o menos; solo donde algo usa la cola", async () => {
    const { admin, db } = fakeDb(base(on));
    expect(await enqueueGfNovedades(admin, "2026-12-08")).toEqual({ requested: 2 });
    expect(db.agent_location_requests!.map((r) => [r.order_id, r.org_id, r.store_id, r.order_name, r.lima_day])).toEqual([
      ["o1", ORG, "s1", "#o1", "2026-12-08"], ["o2", ORG, "s1", "#o2", "2026-12-08"],
    ]);
    // Una vez cada 3 días.
    expect(await enqueueGfNovedades(admin, "2026-12-09")).toEqual({ requested: 0 });
    expect(db.agent_location_requests).toHaveLength(2);
  });

  it("con todo apagado o sin la 0377, nada", async () => {
    const off = fakeDb(base([{ org_id: ORG, daily_cap: 25, agent_location_mode: "apagado", agent_ask_enabled: false }]));
    expect(await enqueueGfNovedades(off.admin, "2026-12-08")).toEqual({ requested: 0 });
    const old = fakeDb(base([{ org_id: ORG, daily_cap: 25 }]));
    expect(await enqueueGfNovedades(old.admin, "2026-12-08")).toEqual({ requested: 0 });
    // Con «Pedirle la ubicación a Grok» encendido, sí.
    const ask = fakeDb(base([{ org_id: ORG, daily_cap: 25, agent_location_mode: "apagado", agent_ask_enabled: true }]));
    expect(await enqueueGfNovedades(ask.admin, "2026-12-08")).toEqual({ requested: 2 });
  });

  it("varias de una vez: una lectura, sin repetir lo de los 3 días ni duplicar", async () => {
    const { admin, db } = fakeDb({ agent_location_requests: [request({ order_id: "o1", lima_day: "2026-12-07" })] });
    const items = [
      { orgId: ORG, storeId: "s1", orderId: "o1", orderName: "#o1" },
      { orgId: ORG, storeId: "s1", orderId: "o2", orderName: "#o2" },
      { orgId: ORG, storeId: "s1", orderId: "o2", orderName: "#o2" },
    ];
    expect(await requestAgentLocations(admin, items, "2026-12-08")).toEqual({ requested: 1 });
    expect(db.agent_location_requests!.map((r) => r.order_id)).toEqual(["o1", "o2"]);
    expect(await requestAgentLocations(admin, [], "2026-12-08")).toEqual({ requested: 0 });
  });

  it("el cron las pone en la cola antes de pedírselas a Grok", async () => {
    const { admin, db } = fakeDb(base([{ org_id: ORG, daily_cap: 25, agent_location_mode: "simulacion", agent_ask_enabled: false }]));
    const report = await runGrokLocationRequests(admin, { now: new Date("2026-12-08T20:45:00Z"), fetchImpl: (async () => new Response("{}")) as never });
    expect(report.novedades).toBe(2);
    expect(db.agent_location_requests).toHaveLength(2);
  });
});

describe("B. La rutina la lee: `pedidos_sin_ubicacion`", () => {
  const tool = AGENT_TOOLS.find((t) => t.name === "pedidos_sin_ubicacion")!;
  const ctx = { tokenId: "t", orgId: ORG, userId: "u", label: "Grok", scopes: new Set(["pedidos.leer"]), stores: [{ id: "s1", name: "Aurela" }, { id: "s2", name: "Kenku" }] };
  const seed = () => fakeDb({
    agent_location_requests: [
      request(),
      request({ id: "q2", order_id: "o2", order_name: "#AUR2", requested_at: "2026-12-08T16:40:00.000Z", status: "fallo" }),
      request({ id: "q3", order_id: "o3", order_name: "#KP3", store_id: "s2" }),
      request({ id: "q4", order_id: "o4", order_name: "#AUR4", lima_day: "2026-12-01" }),
      request({ id: "q5", order_id: "o5", order_name: "#AUR5", store_id: "s9" }),
    ],
    agent_actions: [note("o3", "2026-12-08T17:00:00.000Z")],
    order_master: [
      { order_id: "o1", district: "San Juan de Lurigancho", province: "Lima", address: "Av. Las Flores, Paradero 21" },
      { order_id: "o2", district: "Ate", province: "Lima", address: "Jr. Los Pinos 120" },
    ],
  });

  it("es de lectura, con `pedidos.leer`", () => {
    expect(tool.scope).toBe("pedidos.leer");
    expect(tool.input.safeParse({ limite: 31 }).success).toBe(false);
  });

  it("las abiertas de los últimos 3 días de sus tiendas, sin las que ya respondió, con distrito y dirección", async () => {
    const { admin } = seed();
    const out = await tool.run(ctx as never, {}, { admin, now: new Date("2026-12-08T18:00:00Z") } as never);
    expect(out).toMatchObject({ ok: true, data: { cantidad: 2 } });
    expect((out as any).data.pedidos).toEqual([
      { pedido: "#AUR902411", tienda: "Aurela", distrito: "San Juan de Lurigancho", provincia: "Lima", direccion: "Av. Las Flores, Paradero 21", pedida_el: "2026-12-08T15:40:00.000Z", estado: "Por pedir" },
      { pedido: "#AUR2", tienda: "Aurela", distrito: "Ate", provincia: "Lima", direccion: "Jr. Los Pinos 120", pedida_el: "2026-12-08T16:40:00.000Z", estado: "No se pudo pedir" },
    ]);
  });

  it("por tienda, y vacía lo dice", async () => {
    const { admin } = seed();
    const kenku = await tool.run(ctx as never, { tienda: "Kenku" }, { admin, now: new Date("2026-12-08T18:00:00Z") } as never);
    expect(kenku).toMatchObject({ ok: true, storeId: "s2", data: { pedidos: [], cantidad: 0, nota: "No hay pedidos esperando su ubicación." } });
    const queue = await loadAgentLocationQueue(admin, { today: "2026-12-08", storeIds: [], limit: 10 });
    expect(queue.items).toEqual([]);
  });

  it("sin la 0377: «no disponible», sin inventar nada", async () => {
    const { admin, ctl } = seed();
    ctl.fail = (table) => (table === "agent_location_requests" ? { code: "42P01", message: "missing" } : null);
    const out = await tool.run(ctx as never, {}, { admin, now: new Date("2026-12-08T18:00:00Z") } as never);
    expect(out).toMatchObject({ ok: false, code: "base_no_disponible" });
  });
});

describe("A. Kapta se la pide a Grok por la API de xAI", () => {
  const NOW = new Date("2026-12-08T18:45:00Z");
  const settings = (ask: boolean) => [{ org_id: ORG, daily_cap: 25, agent_location_mode: "simulacion", agent_ask_enabled: ask }];
  const calls: Row[] = [];
  /** Grok deja su propuesta durante la llamada (como por el conector), o no. */
  const grok = (db: Record<string, Row[]>, opts: { propose?: boolean; status?: number; body?: string } = {}) => async (url: string, init: Row) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, body });
    const orderName = /pedido (#\w+)/.exec(body.input[1].content)?.[1];
    const row = db.agent_location_requests!.find((r) => r.order_name === orderName);
    if (opts.propose !== false && row) db.agent_actions!.push(note(row.order_id, "2026-12-08T18:46:00.000Z"));
    return new Response(opts.body ?? "{}", { status: opts.status ?? 200 });
  };
  beforeEach(() => {
    calls.length = 0;
  });

  it("el cuerpo: el modelo, la tarea del pedido y dos herramientas, el conector de Kapta con el token y la búsqueda web", () => {
    const body = grokLocationRequestBody({ model: "grok-prueba", mcpUrl: "https://kapta.test/api/mcp", token: "kagt_x", orderName: "#AUR902411", storeName: "Aurela" });
    expect(body.model).toBe("grok-prueba");
    expect(body.tools).toEqual([
      { type: "mcp", server_url: "https://kapta.test/api/mcp", server_label: "kapta", authorization: "kagt_x", allowed_tools: ["obtener_pedido", "leer_conversacion", "proponer_ubicacion"] },
      { type: "web_search" },
    ]);
    expect(GROK_LOCATION_TOOLS).not.toContain("enviar_whatsapp");
    const task = body.input[1]!.content;
    expect(task).toBe(agentLocationTask({ orderName: "#AUR902411", storeName: "Aurela" }));
    expect(task).toContain("Busca la ubicación de entrega del pedido #AUR902411 (tienda Aurela)");
    expect(task).toContain("Su reintento por Aliclik en Lima necesita la coordenada y el pedido no la tiene.");
    expect(task).toContain("`precision_m`");
    expect(task).toContain("No le escribas a la clienta ni crees guías.");
    expect(body.input[0]!.content).toContain("300 m o menos");
  });

  it("un error de xAI sale corto y sin claves", () => {
    expect(grokErrorText(400, '{"error":{"message":"Model grok-x not found for key xai-abc123"}}')).toBe("xAI respondió 400: Model grok-x not found for key xai-…");
    expect(grokErrorText(null, "fetch failed kagt_secreto")).toBe("xAI no respondió: fetch failed kagt_…");
    expect(limaDayStartIso("2026-12-08")).toBe("2026-12-08T05:00:00.000Z");
  });

  it("encendido: se la pide, la toma antes de llamar y, con la propuesta, la da por respondida", async () => {
    const { admin, db } = fakeDb({ agent_location_requests: [request()], agent_actions: [], lima_retry_auto_settings: settings(true), stores: [{ id: "s1", name: "Aurela" }] });
    const report = await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db) as never });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://api.x.ai/v1/responses", auth: "Bearer xai-secreta" });
    expect(calls[0]!.body.tools[0]).toMatchObject({ server_url: "https://kapta.test/api/mcp", authorization: "kagt_secreto" });
    expect(calls[0]!.body.input[1].content).toContain("(tienda Aurela)");
    expect(db.agent_location_requests![0]).toMatchObject({ status: "respondida", attempts: 1, answered_at: "2026-12-08T18:46:00.000Z", error: null });
    expect(report).toMatchObject({ sent: 1, failed: 0, items: [{ orderName: "#AUR902411", outcome: "respondida" }] });
  });

  it("sin propuesta o con error de xAI: «fallo» con el porqué; al segundo intento ya no se vuelve a pedir", async () => {
    const { admin, db } = fakeDb({ agent_location_requests: [request()], agent_actions: [], lima_retry_auto_settings: settings(true), stores: [] });
    await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db, { propose: false }) as never });
    expect(db.agent_location_requests![0]).toMatchObject({ status: "fallo", attempts: 1, error: "Grok respondió sin proponer la ubicación." });
    await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db, { propose: false, status: 500, body: '{"error":"overloaded"}' }) as never });
    expect(db.agent_location_requests![0]).toMatchObject({ status: "fallo", attempts: 2, error: "xAI respondió 500: overloaded No se vuelve a pedir." });
    await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db) as never });
    expect(calls).toHaveLength(2);
  });

  it("apagado: no llama a Grok, pero da por respondidas las que la rutina ya contestó", async () => {
    const { admin, db } = fakeDb({
      agent_location_requests: [request(), request({ id: "q2", order_id: "o2", order_name: "#AUR2" })],
      agent_actions: [note("o2", "2026-12-08T17:00:00.000Z")],
      lima_retry_auto_settings: settings(false),
    });
    const report = await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db) as never });
    expect(calls).toEqual([]);
    expect(report.answered).toBe(1);
    expect(db.agent_location_requests!.map((r) => r.status)).toEqual(["pendiente", "respondida"]);
  });

  it("sin las claves no se pide nada y lo dice", async () => {
    h.xai = null;
    const { admin, db } = fakeDb({ agent_location_requests: [request()], agent_actions: [], lima_retry_auto_settings: settings(true) });
    const report = await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db) as never });
    expect(calls).toEqual([]);
    expect(report.skipped).toBe("Faltan XAI_API_KEY en el entorno: no se le pide nada a Grok.");
    expect(db.agent_location_requests![0]!.status).toBe("pendiente");
  });

  it("hasta 4 por pasada y el tope del día por organización", async () => {
    const many = Array.from({ length: 6 }, (_, i) => request({ id: `q${i}`, order_id: `o${i}`, order_name: `#AUR${i}` }));
    const { admin, db } = fakeDb({ agent_location_requests: many, agent_actions: [], lima_retry_auto_settings: settings(true) });
    await runGrokLocationRequests(admin, { now: NOW, fetchImpl: grok(db) as never });
    expect(calls).toHaveLength(4);
    calls.length = 0;
    // Con el tope ya gastado hoy, no sale ninguna.
    const sentToday = Array.from({ length: AGENT_REQUEST_DAILY_CAP }, (_, i) => request({ id: `d${i}`, order_id: `d${i}`, status: "respondida", sent_at: "2026-12-08T14:00:00.000Z" }));
    const capped = fakeDb({ agent_location_requests: [...sentToday, request()], agent_actions: [], lima_retry_auto_settings: settings(true) });
    await runGrokLocationRequests(capped.admin, { now: NOW, fetchImpl: grok(capped.db) as never });
    expect(calls).toEqual([]);
  });

  it("otra pasada que ya la tomó: no la manda dos veces", async () => {
    const { admin, db, ctl } = fakeDb({ agent_location_requests: [request()], agent_actions: [], lima_retry_auto_settings: settings(true) });
    // La toma condicional no encuentra la fila como estaba (otra pasada la cambió).
    ctl.fail = null;
    db.agent_location_requests![0]!.attempts = 0;
    const realFrom = (admin as any).from;
    const racing = { from: (t: string) => {
      const q = realFrom(t);
      const update = q.update;
      q.update = (v: any) => { if (t === "agent_location_requests" && v.status === "enviada") db.agent_location_requests![0]!.status = "enviada"; return update(v); };
      return q;
    } } as never;
    await runGrokLocationRequests(racing, { now: NOW, fetchImpl: grok(db) as never });
    expect(calls).toEqual([]);
  });
});

describe("el token del conector por la API de xAI", () => {
  it("con «Bearer», sin él o con uno de más", () => {
    expect(agentBearerToken("Bearer kagt_abc")).toBe("kagt_abc");
    expect(agentBearerToken("kagt_abc")).toBe("kagt_abc");
    expect(agentBearerToken("Bearer Bearer kagt_abc")).toBe("kagt_abc");
    expect(agentBearerToken("bearer  kagt_abc ")).toBe("kagt_abc");
    expect(agentBearerToken("Bearer sk_live_123")).toBe("sk_live_123");
    expect(agentBearerToken("sk_live_123")).toBeNull();
    expect(agentBearerToken(null)).toBeNull();
  });
});

describe("el cron, el panel y el MOM", () => {
  it("el cron: solo en producción, con la clave interna, a los :45 y :55 de 8:45 a 21:55 de Lima", () => {
    const route = read("app/api/cron/agent-location/route.ts");
    expect(route).toContain("if (!internalAuthorized(req))");
    expect(route).toContain('if (process.env.VERCEL_ENV !== "production")');
    const crons = JSON.parse(read("vercel.json")).crons as { path: string; schedule: string }[];
    expect(crons.find((c) => c.path === "/api/cron/agent-location")?.schedule).toBe("45,55 0-2,13-23 * * *");
    expect(crons.find((c) => c.path === "/api/cron/lima-retry-auto")?.schedule).toBe("35 0,2,13-18 * * *");
  });

  it("la migración: los dos interruptores nacen apagados y la cola es de una fila por pedido y día", () => {
    const sql = read("db/migrations/0377_agent_location_requests.sql");
    expect(sql).toContain("add column if not exists agent_location_mode text not null default 'apagado'");
    expect(sql).toContain("add column if not exists agent_ask_enabled boolean not null default false");
    expect(sql).toContain("check (agent_location_mode in ('apagado', 'simulacion', 'activo'))");
    expect(sql).toContain("check (status in ('pendiente', 'enviada', 'respondida', 'fallo'))");
    expect(sql).toContain("on public.agent_location_requests (order_id, lima_day);");
    expect(sql).toContain("revoke all on public.agent_location_requests from anon, authenticated;");
  });

  it("el panel: Activo y encender piden confirmación; encender pide las claves", () => {
    const panel = flat(read("components/automations-panel.tsx"));
    expect(panel).toContain("¿Poner en Activo «Usar la ubicación del agente»?");
    expect(panel).toContain("¿Pedirle la ubicación a Grok?");
    const actions = flat(read("app/dashboard/automatizaciones/actions.ts"));
    expect(actions).toContain("const missing = agentAskMissingKeys(); if (missing.length) return { error: `Faltan ${missing.join(\" y \")} en Vercel: no se puede encender.` };");
  });

  it("el MOM cita al owner y dice la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("### 42.13 Kapta le pide la ubicación al agente (08-12-2026; 0377)");
    expect(mom).toContain("«se me ocurre que se pueda mandar un webhook o solicitud a mi agente de grok y el nos devuelva la ubicacion»");
    expect(mom).toContain("«ambos puede ser?»");
    expect(mom).toContain("«puede ser con precisión de hasta 300m?»");
    expect(mom).toContain("el pedido, Chatby, Kapso, **el agente** y, al final, Google (`locateRetryOrder`)");
    expect(mom).toContain("| `pedidos_sin_ubicacion` | `pedidos.leer` |");
  });
});
