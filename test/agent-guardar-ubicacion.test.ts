// El agente guarda la ubicación del pedido cuando se lo piden en el chat (MOM
// §42.14, owner 09-12-2026; 0378): «como el grok puede subir el GPS que le pasa
// el grok de ubicaciones?». `guardar_ubicacion`: permiso propio, solo desde el
// chat, en dos pasos, y guarda como «Corregir ubicación».

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AGENT_SCOPES, type AgentContext, type AgentScope } from "@/lib/agent-auth";
import type { Permission } from "@/lib/permissions";
import { AGENT_LOCATION_DAILY_CAP, agentSavedLocationNote, metersBetween } from "@/lib/agent-actions";
import { createAgentActions, type AgentActionsExternal, type AgentOrderRef } from "@/lib/agent-actions-flow";
import { AGENT_TOOLS, agentSaveLocationPoint, agentToolDescriptor, type AgentToolDeps } from "@/lib/agent-tools";

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

function memoryDb(seed: Record<string, Row[]> = {}, opts: { missing?: boolean } = {}) {
  const tables: Record<string, Row[]> = { agent_actions: [], agent_action_settings: [], order_events: [], ...seed };
  let seq = 0;
  const missingError = { code: "PGRST205", message: "Could not find the table 'public.agent_actions' in the schema cache" };

  function builder(table: string) {
    const filters: Filter[] = [];
    let mode: "select" | "insert" | "update" | "upsert" = "select";
    let conflict: string[] = [];
    let payload: Row | null = null;
    let returning = false;
    let head = false;
    let limit: number | null = null;
    let single: "one" | "maybe" | null = null;

    function run() {
      if (opts.missing && table.startsWith("agent_action")) return { data: null, error: missingError, count: null };
      const rows = (tables[table] ??= []);
      if (mode === "upsert") {
        const existing = rows.find((r) => conflict.every((k) => r[k] === payload![k]));
        if (existing) Object.assign(existing, payload);
        else rows.push({ ...payload });
        return { data: null, error: null };
      }
      if (mode === "insert") {
        const row: Row = { id: `id-${++seq}`, created_at: new Date(Date.UTC(2026, 10, 8, 15, 0, seq)).toISOString(), resolved_at: null, details: {}, ...payload };
        if (row.code_hash && rows.some((r) => r.code_hash === row.code_hash)) return { data: null, error: { code: "23505", message: "duplicate" } };
        rows.push(row);
        const data = returning ? (single ? row : [row]) : null;
        return { data, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") {
        for (const r of hit) Object.assign(r, payload);
        return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (head) return { data: null, error: null, count: hit.length };
      const out = limit == null ? hit : hit.slice(0, limit);
      if (single === "maybe") return { data: out[0] ? { ...out[0] } : null, error: null };
      if (single === "one") return out[0] ? { data: { ...out[0] }, error: null } : { data: null, error: { code: "PGRST116", message: "no rows" } };
      return { data: out.map((r) => ({ ...r })), error: null, count: out.length };
    }

    const q = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) {
        if (mode !== "select") returning = true;
        if (o?.head) head = true;
        return q;
      },
      insert(row: Row) {
        mode = "insert";
        payload = row;
        return q;
      },
      upsert(row: Row, o: { onConflict?: string } = {}) {
        mode = "upsert";
        payload = row;
        conflict = (o.onConflict ?? "").split(",").filter(Boolean);
        return q;
      },
      update(patch: Row) {
        mode = "update";
        payload = patch;
        return q;
      },
      eq(col: string, v: unknown) {
        filters.push((r) => r[col] === v);
        return q;
      },
      neq(col: string, v: unknown) {
        filters.push((r) => r[col] !== v);
        return q;
      },
      in(col: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[col]));
        return q;
      },
      gte(col: string, v: string) {
        filters.push((r) => typeof r[col] === "string" && (r[col] as string) >= v);
        return q;
      },
      limit(n: number) {
        limit = n;
        return q;
      },
      maybeSingle() {
        single = "maybe";
        return Promise.resolve(run());
      },
      single() {
        single = "one";
        return Promise.resolve(run());
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return q;
  }
  return { client: { from: (t: string) => builder(t) } as unknown as SupabaseClient, tables };
}


const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

const ORG = "00000000-0000-4000-8000-0000000000aa";
const KENKU = { id: "00000000-0000-4000-8000-000000000001", name: "Kenku Peru" };
const CREATOR = "00000000-0000-4000-8000-0000000000c1";
const NOW = new Date("2026-12-09T22:00:00Z");

const ctx: AgentContext = {
  tokenId: "tok-1",
  orgId: ORG,
  userId: CREATOR,
  label: "Cuadros Alexis",
  scopes: new Set<AgentScope>(["pedidos.leer", "pedidos.ubicacion"]),
  stores: [KENKU],
};
const order: AgentOrderRef = { orderId: "ord-1", storeId: KENKU.id, storeName: KENKU.name, orderName: "#KP210463", customerPhone: "987654321" };
const TAMBO = { lat: -12.043043, lng: -76.930258 };

function setup(over: { perms?: Permission[]; seed?: Record<string, Row[]> } = {}) {
  const db = memoryDb({
    order_master: [{ order_id: "ord-1", store_id: KENKU.id, latitude: null, longitude: null }],
    order_geo_overrides: [],
    ...(over.seed ?? {}),
  });
  const recompute = vi.fn(async () => undefined);
  const ext: AgentActionsExternal = {
    admin: db.client,
    now: () => NOW,
    permissions: async () => new Set(over.perms ?? (["master.edit"] as Permission[])),
    kapso: { creds: async () => null, conversations: async () => [], lastInboundAt: async () => null, sendText: async () => ({ ok: false, error: "x" }) },
    aliclik: { quote: async () => ({ ok: false, code: "x", message: "x" }), create: async () => ({ status: "error", code: null, orderNumber: null, message: null }) },
    guide: { facts: async () => ({ ok: false, code: "x", message: "x" }), confirm: async () => null },
    recompute,
  };
  return { actions: createAgentActions(ext), db, recompute };
}
const codeOf = (out: { ok: boolean; data?: unknown }) => (out as { data: { codigo_confirmacion: string } }).data.codigo_confirmacion;

describe("lo puro", () => {
  it("el permiso nuevo es de escritura y la herramienta no sale de Kapta", () => {
    expect(AGENT_SCOPES["pedidos.ubicacion"]).toEqual({ label: "Corregir la ubicación del pedido (GPS)", write: true });
    const tool = AGENT_TOOLS.find((t) => t.name === "guardar_ubicacion")!;
    expect(tool.scope).toBe("pedidos.ubicacion");
    expect(agentToolDescriptor(tool).annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });

  it("el punto: latitud y longitud, o el enlace de Maps; fuera del Perú, nada", () => {
    expect(agentSaveLocationPoint({ latitud: -12.043043, longitud: -76.930258 })).toEqual(TAMBO);
    expect(agentSaveLocationPoint({ enlace: "https://www.google.com/maps/search/?api=1&query=-12.043043,-76.930258" })).toEqual(TAMBO);
    expect(agentSaveLocationPoint({ enlace: "https://www.google.com/maps/search/?api=1&query=40.4,-3.7" })).toBeNull();
    expect(agentSaveLocationPoint({})).toBeNull();
  });

  it("la distancia y la nota de la Actividad", () => {
    expect(metersBetween(TAMBO, TAMBO)).toBe(0);
    expect(metersBetween({ lat: -12.0724928, lng: -77.0061674 }, { lat: -12.0724928, lng: -77.0098 })).toBeGreaterThan(390);
    expect(agentSavedLocationNote({ ...TAMBO, fuente: "frente al Tambo Puruchuco.", agente: "Cuadros Alexis", previous: null }))
      .toBe("Ubicación guardada por el agente de IA (Cuadros Alexis), pedida en el chat. coordenadas: -12.043043, -76.930258. Fuente: frente al Tambo Puruchuco. No tenía coordenada.");
    expect(agentSavedLocationNote({ ...TAMBO, fuente: "x y z", agente: "G", previous: { lat: -12.0435, lng: -76.9302 } })).toMatch(/Antes tenía -12\.0435, -76\.9302 \(a \d+ m\)\.$/);
  });
});

describe("los dos pasos", () => {
  it("la vista previa no guarda nada; con el código, lo guarda como «Corregir ubicación» y queda en la Actividad", async () => {
    const { actions, db, recompute } = setup();
    const preview = await actions.previewLocation(ctx, order, { ...TAMBO, fuente: "agente de ubicaciones: frente al Tambo Puruchuco", origin: "chat" });
    expect(preview).toMatchObject({
      ok: true,
      data: {
        accion: "ubicacion", paso: "vista_previa", pedido: "#KP210463",
        ubicacion_nueva: { latitud: -12.043043, longitud: -76.930258, mapa: "https://www.google.com/maps/search/?api=1&query=-12.043043,-76.930258" },
        ubicacion_actual: null, distancia_m: null,
      },
    });
    expect(db.tables.order_geo_overrides).toEqual([]);
    expect(db.tables.agent_actions![0]).toMatchObject({ action: "ubicacion", origin: "chat", status: "prevista", acting_user: CREATOR });

    const done = await actions.confirm(ctx, order, "ubicacion", codeOf(preview));
    expect(done).toMatchObject({ ok: true, data: { accion: "ubicacion", estado: "hecha" } });
    expect(db.tables.order_geo_overrides).toEqual([expect.objectContaining({ order_id: "ord-1", store_id: KENKU.id, latitude: TAMBO.lat, longitude: TAMBO.lng, updated_by: CREATOR })]);
    expect(db.tables.order_events).toEqual([expect.objectContaining({
      kind: "comment", comment_type: "ubicacion", source: "agente_ia", actor: null,
      note: expect.stringContaining("Ubicación guardada por el agente de IA (Cuadros Alexis), pedida en el chat. coordenadas: -12.043043, -76.930258."),
    })]);
    expect(db.tables.agent_actions![0]).toMatchObject({ status: "hecha" });
    expect(recompute).toHaveBeenCalledWith(["ord-1"]);
    // El código sirve una sola vez.
    expect(await actions.confirm(ctx, order, "ubicacion", codeOf(preview))).toMatchObject({ ok: false, code: "codigo_usado" });
  });

  it("por su cuenta (rutina) no: que proponga", async () => {
    const { actions, db } = setup();
    expect(await actions.previewLocation(ctx, order, { ...TAMBO, fuente: "rutina", origin: "rutina" })).toMatchObject({ ok: false, code: "solo_chat", message: expect.stringContaining("proponer_ubicacion") });
    expect(db.tables.agent_actions).toEqual([]);
  });

  it("sin «Gestionar pedidos» de quien lo conectó, no", async () => {
    const { actions } = setup({ perms: [] });
    expect(await actions.previewLocation(ctx, order, { ...TAMBO, fuente: "x y z", origin: "chat" })).toMatchObject({ ok: false, code: "sin_permiso" });
  });

  it("si ya tiene ese punto no hay nada que guardar; si tiene otro, lo dice con la distancia", async () => {
    const same = setup({ seed: { order_master: [{ order_id: "ord-1", latitude: -12.04305, longitude: -76.93026 }] } });
    expect(await same.actions.previewLocation(ctx, order, { ...TAMBO, fuente: "x y z", origin: "chat" })).toMatchObject({ ok: false, code: "misma_ubicacion" });
    const other = setup({ seed: { order_master: [{ order_id: "ord-1", latitude: -12.05, longitude: -76.93 }] } });
    const out = await other.actions.previewLocation(ctx, order, { ...TAMBO, fuente: "x y z", origin: "chat" });
    expect(out).toMatchObject({ ok: true, data: { ubicacion_actual: { latitud: -12.05, longitud: -76.93 }, distancia_m: expect.any(Number) } });
    expect((out as { data: { distancia_m: number } }).data.distancia_m).toBeGreaterThan(700);
  });

  it("el tope del día de Lima", async () => {
    const today = Array.from({ length: AGENT_LOCATION_DAILY_CAP }, (_, i) => ({
      id: `u${i}`, org_id: ORG, action: "ubicacion", status: "hecha", created_at: "2026-12-09T15:00:00.000Z",
    }));
    const { actions } = setup({ seed: { agent_actions: today } });
    expect(await actions.previewLocation(ctx, order, { ...TAMBO, fuente: "x y z", origin: "chat" })).toMatchObject({ ok: false, code: "tope_diario" });
  });

  it("el código de otra acción no sirve", async () => {
    const { actions } = setup();
    const preview = await actions.previewLocation(ctx, order, { ...TAMBO, fuente: "x y z", origin: "chat" });
    expect(await actions.confirm(ctx, order, "whatsapp", codeOf(preview))).toMatchObject({ ok: false, code: "codigo_invalido" });
  });
});

describe("la herramienta", () => {
  const tool = AGENT_TOOLS.find((t) => t.name === "guardar_ubicacion")!;
  function deps(actions: AgentToolDeps["actions"]): AgentToolDeps {
    const db = memoryDb({ order_master: [{ order_id: "ord-1", store_id: KENKU.id, order_name: "#KP210463", customer_phone: "987654321" }] });
    return { admin: db.client, now: NOW, kapsoKey: async () => null, transcript: async () => [], conversationByPhone: async () => null, actions };
  }
  const fake = () => ({
    note: vi.fn(async () => ({ ok: true as const, data: {} })),
    previewWhatsapp: vi.fn(async () => ({ ok: true as const, data: {} })),
    previewGuide: vi.fn(async () => ({ ok: true as const, data: {} })),
    previewLocation: vi.fn(async () => ({ ok: true as const, data: {} })),
    confirm: vi.fn(async () => ({ ok: true as const, data: {} })),
  });

  it("con el enlace de Maps pide la vista previa; con el código, confirma", async () => {
    const f = fake();
    await tool.run(ctx, { pedido: "#KP210463", enlace: "https://www.google.com/maps/search/?api=1&query=-12.043043,-76.930258", fuente: "agente de ubicaciones", origen: "chat" }, deps(f));
    expect(f.previewLocation).toHaveBeenCalledWith(ctx, expect.objectContaining({ orderId: "ord-1" }), { ...TAMBO, fuente: "agente de ubicaciones", origin: "chat" });
    await tool.run(ctx, { pedido: "KP210463", codigo: "abcdefghij" }, deps(f));
    expect(f.confirm).toHaveBeenCalledWith(ctx, expect.objectContaining({ orderId: "ord-1" }), "ubicacion", "abcdefghij");
  });

  it("sin punto o sin fuente y origen, pide lo que falta; «rutina» no es un origen válido", async () => {
    const f = fake();
    expect(await tool.run(ctx, { pedido: "#KP210463", fuente: "x y z", origen: "chat" }, deps(f))).toMatchObject({ ok: false, code: "faltan_datos" });
    expect(await tool.run(ctx, { pedido: "#KP210463", latitud: -12.04, longitud: -76.93 }, deps(f))).toMatchObject({ ok: false, code: "faltan_datos" });
    expect(tool.input.safeParse({ pedido: "#KP1", latitud: -12.04, longitud: -76.93, fuente: "x y z", origen: "rutina" }).success).toBe(false);
    expect(f.previewLocation).not.toHaveBeenCalled();
  });
});

describe("la base y el MOM", () => {
  it("la 0378 amplía los tres checks", () => {
    const sql = read("db/migrations/0378_agent_guardar_ubicacion.sql");
    expect(sql.match(/'pedidos\.ubicacion'\]::text\[\]/g)).toHaveLength(2);
    expect(sql).toContain("check (action in ('nota', 'whatsapp', 'guia_aliclik', 'ubicacion'));");
  });
  it("el MOM cita al owner y dice la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("### 42.14 El agente guarda la ubicación del pedido (09-12-2026; 0378)");
    expect(mom).toContain("«como el grok puede subir el GPS que le pasa el grok de ubicaciones?»");
    expect(mom).toContain("**por su cuenta el agente sigue solo proponiendo**");
    expect(mom).toContain("| `guardar_ubicacion` | `pedidos.ubicacion` | `master.edit` |");
  });
});
