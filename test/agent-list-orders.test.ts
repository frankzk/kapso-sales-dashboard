// `listar_pedidos` (MOM §42.10) y el botón «Confirmar pedido» de Chatby
// (`chatbyConfirmButtonAt`, MOM §6.1). Lo que se fija:
//   - la etapa entera por páginas, con el total, solo en las tiendas del token;
//   - lo que dijo Chatby sale de `chatby_auto_checks`, sin leer Chatby;
//   - «confirmó con mensaje» es el mensaje completo; el botón dice si es el de la
//     compra o el de después, que vale para la guía del agente (§42.15);
//   - el botón cuenta solo si es de este pedido.
// Sin red ni base real.

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentContext, AgentScope } from "@/lib/agent-auth";
import { AGENT_TOOLS, LIST_SCAN_MAX, agentChatbyState, type AgentToolDeps } from "@/lib/agent-tools";
import { chatbyConfirmButtonAt, evaluateChatbyConfirmation } from "@/lib/chatby-autoconfirm";
import type { ChatbyMessage } from "@/lib/chatby-conversation";

// ---------------------------------------------------------------------------
// Una base en memoria con orden, rango y conteo.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

function memoryDb(tables: Record<string, Row[]>) {
  const calls: { table: string; ops: unknown[][] }[] = [];
  function builder(table: string) {
    const ops: unknown[][] = [];
    calls.push({ table, ops });
    const filters: ((r: Row) => boolean)[] = [];
    const orders: { col: string; asc: boolean }[] = [];
    let count = false;
    let range: [number, number] | null = null;
    let limit: number | null = null;
    function run() {
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => String(a[o.col] ?? "").localeCompare(String(b[o.col] ?? "")) * (o.asc ? 1 : -1));
      }
      const total = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      // PostgREST nunca entrega más de 1.000 filas por consulta.
      rows = rows.slice(0, 1000);
      return { data: rows.map((r) => ({ ...r })), error: null, count: count ? total : null };
    }
    const q = {
      select(_cols: string, o?: { count?: string }) {
        ops.push(["select", _cols]);
        if (o?.count) count = true;
        return q;
      },
      eq(col: string, v: unknown) {
        ops.push(["eq", col, v]);
        filters.push((r) => r[col] === v);
        return q;
      },
      in(col: string, vs: unknown[]) {
        ops.push(["in", col, vs]);
        filters.push((r) => vs.includes(r[col]));
        return q;
      },
      gte(col: string, v: string) {
        ops.push(["gte", col, v]);
        filters.push((r) => String(r[col] ?? "") >= v);
        return q;
      },
      lt(col: string, v: string) {
        ops.push(["lt", col, v]);
        filters.push((r) => String(r[col] ?? "") < v);
        return q;
      },
      order(col: string, o?: { ascending?: boolean }) {
        orders.push({ col, asc: o?.ascending !== false });
        return q;
      },
      range(a: number, b: number) {
        range = [a, b];
        return q;
      },
      limit(n: number) {
        limit = n;
        return q;
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return q;
  }
  return { client: { from: (t: string) => builder(t) } as unknown as SupabaseClient, calls };
}

const KENKU = { id: "00000000-0000-4000-8000-000000000001", name: "Kenku Peru" };
const AURELA = { id: "00000000-0000-4000-8000-000000000002", name: "Aurela" };
const OTHER = "00000000-0000-4000-8000-0000000000ff";

const ctx: AgentContext = {
  tokenId: "tok-1",
  orgId: "org-1",
  userId: "user-1",
  label: "Grok",
  scopes: new Set<AgentScope>(["pedidos.leer"]),
  stores: [KENKU, AURELA],
};

function order(n: number, over: Row = {}): Row {
  return {
    order_id: `o${n}`,
    store_id: KENKU.id,
    order_name: `#KP2040${String(n).padStart(2, "0")}`,
    order_created_at: `2026-11-0${(n % 8) + 1}T12:00:00Z`,
    customer_name: `Clienta ${n}`,
    customer_phone: "51987654321",
    district: "Arequipa",
    province: "Arequipa",
    region: "Arequipa",
    order_total: 149,
    macro_stage: "por_confirmar",
    macro_substage: "por_confirmar",
    macro_operation: "provincia_cod",
    guide_code: null,
    last_movement_at: null,
    ...over,
  };
}

const check = (orderId: string, outcome: string, reason: string | null, evidence: Row = {}) => ({
  order_id: orderId,
  outcome,
  reason,
  evidence,
  checked_at: "2026-11-08T17:00:00Z",
});

function deps(tables: Record<string, Row[]>) {
  const db = memoryDb(tables);
  const d: AgentToolDeps = {
    admin: db.client,
    now: new Date("2026-11-08T18:00:00Z"),
    kapsoKey: async () => null,
    transcript: async () => [],
    conversationByPhone: async () => null,
  };
  return { d, calls: db.calls };
}

const tool = AGENT_TOOLS.find((t) => t.name === "listar_pedidos")!;
const run = (args: Record<string, unknown>, d: AgentToolDeps) => tool.run(ctx, tool.input.parse(args), d);

// ---------------------------------------------------------------------------

const CREATED_AT = "2026-11-08T15:00:00Z";

describe("lo que dijo Chatby", () => {
  it("el mensaje completo es «confirmó con mensaje», con el motivo si quedó para una persona", () => {
    expect(agentChatbyState(check("o1", "confirmado", null), CREATED_AT)).toMatchObject({ estado: "confirmo_con_mensaje", motivo: null });
    const held = agentChatbyState(check("o1", "para_asesora", "direccion_incompleta"), CREATED_AT);
    expect(held).toMatchObject({ estado: "confirmo_con_mensaje", motivo: "direccion_incompleta" });
    expect(held.que_dijo).toContain("quedó para una persona: La dirección no tiene el nombre de la calle");
    expect(agentChatbyState(check("o1", "para_asesora", "sin_ubicacion_cerrado"), CREATED_AT).que_dijo).toContain("Kapta dejó de mirar el chat");
  });

  it("el botón de después del pedido vale para la guía; el de la compra no; un rechazo es un rechazo", () => {
    const pressed = check("o1", "sin_confirmacion", "sin_confirmacion", { boton_confirmar_at: "2026-11-08T16:27:00Z" });
    const button = agentChatbyState(pressed, "2026-11-08T16:00:00Z");
    expect(button).toMatchObject({ estado: "pulso_confirmar", pulso_confirmar: "2026-11-08T16:27:00Z" });
    expect(button.que_dijo).toContain("vale para pedir la guía por tu cuenta");
    for (const created of ["2026-11-08T16:27:03Z", null]) {
      const purchase = agentChatbyState(pressed, created);
      expect(purchase.estado).toBe("pulso_confirmar");
      expect(purchase.que_dijo).toContain("ese botón es la compra, no la confirmación");
    }
    expect(agentChatbyState(check("o1", "sin_confirmacion", "sin_confirmacion"), CREATED_AT)).toMatchObject({ estado: "sin_respuesta" });
    expect(agentChatbyState(check("o1", "sin_conversacion", "sin_conversacion"), CREATED_AT)).toMatchObject({ estado: "sin_respuesta" });
    expect(agentChatbyState(check("o1", "para_asesora", "rechazo"), CREATED_AT)).toMatchObject({ estado: "rechazo", que_dijo: "La clienta escribió que no quiere el pedido." });
    expect(agentChatbyState(check("o1", "para_asesora", "anulado_en_chat"), CREATED_AT)).toMatchObject({ estado: "rechazo" });
  });

  it("sin lectura o con la lectura fallida: «no_leido»", () => {
    expect(agentChatbyState(null, CREATED_AT)).toMatchObject({ estado: "no_leido", leido: null });
    expect(agentChatbyState(check("o1", "error", "chatby"), CREATED_AT)).toMatchObject({ estado: "no_leido" });
  });
});

describe("listar_pedidos", () => {
  it("la etapa por páginas, con el total y solo en las tiendas del token", async () => {
    const orders = [...Array.from({ length: 7 }, (_, i) => order(i + 1)), order(90, { store_id: OTHER }), order(91, { macro_stage: "preparacion" })];
    const { d, calls } = deps({ order_master: orders, chatby_auto_checks: [check("o1", "para_asesora", "sin_ubicacion")] });
    const out = await run({ etapa: "por_confirmar", por_pagina: 3, pagina: 2 }, d);
    expect(out).toMatchObject({ ok: true, data: { total: 7, pagina: 2, por_pagina: 3, paginas: 3 } });
    const data = (out as { data: { pedidos: { pedido: string; cobertura: string; destino: string; chatby: { estado: string } }[] } }).data;
    expect(data.pedidos).toHaveLength(3);
    expect(data.pedidos[0]).toMatchObject({ cobertura: "Provincia contra entrega", destino: "Arequipa" });
    const master = calls.find((c) => c.table === "order_master")!;
    expect(master.ops).toContainEqual(["in", "store_id", [KENKU.id, AURELA.id]]);
    expect(master.ops).toContainEqual(["eq", "macro_stage", "por_confirmar"]);
    // Lo de Chatby se lee solo para los pedidos de la página.
    const checks = calls.find((c) => c.table === "chatby_auto_checks")!;
    expect((checks.ops.find((o) => o[0] === "in")![2] as string[]).length).toBe(3);
  });

  it("filtra por lo que dijo Chatby: la confirmación expresa, el botón, el rechazo", async () => {
    const tables = {
      order_master: [order(1), order(2), order(3), order(4), order(5), order(6, { macro_operation: "agencia" })],
      chatby_auto_checks: [
        check("o1", "para_asesora", "direccion_incompleta"),
        check("o2", "para_asesora", "mensaje_posterior"),
        check("o3", "sin_confirmacion", "sin_confirmacion", { boton_confirmar_at: "2026-11-08T16:27:00Z" }),
        check("o4", "para_asesora", "rechazo"),
        check("o5", "sin_confirmacion", "sin_confirmacion"),
      ],
    };
    const names = async (args: Record<string, unknown>) => {
      const out = await run({ etapa: "por_confirmar", ...args }, deps(tables).d);
      return ((out as { data: { pedidos: { pedido: string }[] } }).data.pedidos).map((p) => p.pedido).sort();
    };
    expect(await names({ chatby: "confirmo_con_mensaje" })).toEqual(["#KP204001", "#KP204002"]);
    expect(await names({ chatby: "pulso_confirmar" })).toEqual(["#KP204003"]);
    expect(await names({ chatby: "rechazo" })).toEqual(["#KP204004"]);
    expect(await names({ chatby: "sin_respuesta" })).toEqual(["#KP204005"]);
    expect(await names({ chatby: "no_leido" })).toEqual(["#KP204006"]);
    expect(await names({ chatby: "no_leido", cobertura: "provincia_cod" })).toEqual([]);
    const out = await run({ etapa: "por_confirmar", chatby: "confirmo_con_mensaje", por_pagina: 1, pagina: 2 }, deps(tables).d);
    expect(out).toMatchObject({ ok: true, data: { total: 2, paginas: 2, pedidos: [{ chatby: { motivo: expect.any(String) } }] } });
  });

  it("la subetapa tiene que ser de la etapa; la tienda, del token", async () => {
    const { d } = deps({ order_master: [], chatby_auto_checks: [] });
    expect(await run({ etapa: "por_confirmar", subetapa: "en_transito" }, d)).toMatchObject({ ok: false, code: "subetapa_invalida", message: expect.stringContaining("sin_llamar") });
    expect(await run({ etapa: "por_confirmar", tienda: "Biru" }, d)).toMatchObject({ ok: false, code: "tienda_desconocida" });
    expect(await run({ etapa: "por_confirmar", subetapa: "sin_llamar" }, d)).toMatchObject({ ok: true, data: { total: 0, nota: expect.stringContaining("Ningún pedido") } });
  });

  it("con filtro de Chatby y una etapa enorme, pide acotar", async () => {
    const many = Array.from({ length: LIST_SCAN_MAX + 1 }, (_, i) => order(i, { order_id: `x${i}`, macro_stage: "finalizado" }));
    const { d } = deps({ order_master: many, chatby_auto_checks: [] });
    expect(await run({ etapa: "finalizado", chatby: "rechazo" }, d)).toMatchObject({ ok: false, code: "lista_muy_grande" });
  });

  it("hasta 50 por página", () => {
    expect(tool.input.safeParse({ etapa: "por_confirmar", por_pagina: 51 }).success).toBe(false);
    expect(tool.input.safeParse({ etapa: "por_confirmar", estado: "confirmado" }).success).toBe(false);
  });

  it("más de 1.000 pedidos con filtro de Chatby: se leen todos, no solo los primeros 1.000", async () => {
    const many = Array.from({ length: 1200 }, (_, i) => order(i, { order_id: `x${String(i).padStart(5, "0")}` }));
    const { d, calls } = deps({ order_master: many, chatby_auto_checks: [check("x01150", "para_asesora", "rechazo")] });
    expect(await run({ etapa: "por_confirmar", chatby: "rechazo" }, d)).toMatchObject({ ok: true, data: { total: 1 } });
    expect(calls.filter((c) => c.table === "order_master")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Por fecha y con su origen (MOM §42.19)
// ---------------------------------------------------------------------------

describe("listar_pedidos por fecha", () => {
  const tiktok = { order_id: "o1", utm_source: "tiktok", utm_medium: "paid", utm_campaign: "CBO Instinto | 2412", utm_content: "fk.mp4_1885113530627090", source_type: "utm", landing_url: "https://ejemplo.pe/p" };
  const on = (id: number, at: string, over: Row = {}) => order(id, { order_created_at: at, sales_channel: "web_formulario", general_status: "pendiente", ...over });
  const tables = () => ({
    order_master: [
      on(1, "2026-12-30T05:00:00Z"),
      on(2, "2026-12-31T04:59:00Z", { general_status: "anulado" }),
      on(3, "2026-12-31T05:00:00Z", { sales_channel: "asesora" }),
      on(4, "2026-12-30T04:59:00Z"),
      on(5, "2026-12-30T12:00:00Z", { general_status: "entregado", macro_stage: "finalizado" }),
    ],
    chatby_auto_checks: [],
    order_attribution: [tiktok],
    orders: [
      { id: "o1", cancelled_at: null, line_items: [{ title: "Semilla", variant_title: null, quantity: 2, price: 70 }, { title: "Guía", quantity: 1, price: 0 }] },
      { id: "o2", cancelled_at: null, line_items: [] },
      { id: "o5", cancelled_at: null, line_items: [] },
    ],
    sync_state: [
      { store_id: KENKU.id, source: "woo_orders", status: "ok", last_run_at: "2026-12-31T15:00:00Z" },
      { store_id: AURELA.id, source: "woo_orders", status: "ok", last_run_at: "2026-12-31T14:30:00Z" },
    ],
  });
  type Listed = { ok: true; data: { total: number; datos_actualizados_a: unknown; nota_origen?: string; pedidos: Record<string, unknown>[] } };
  const list = async (args: Record<string, unknown>, t: Record<string, Row[]> = tables()) => (await run(args, deps(t).d)) as Listed;
  const ids = (out: Listed) => out.data.pedidos.map((p) => p.pedido).sort();

  it("los días son de Lima, los dos incluidos, y la etapa es opcional", async () => {
    const out = await list({ fecha_desde: "2026-12-30", fecha_hasta: "2026-12-30" });
    expect(ids(out)).toEqual(["#KP204001", "#KP204002", "#KP204005"]);
    expect(out.data.datos_actualizados_a).toEqual({ pedidos: "2026-12-31T09:30:00-05:00" });
    expect(ids(await list({ fecha_desde: "2026-12-30", fecha_hasta: "2026-12-30", etapa: "finalizado" }))).toEqual(["#KP204005"]);
  });

  it("cada pedido dice de dónde vino, qué lleva y si es una venta", async () => {
    const out = await list({ fecha_desde: "2026-12-30", fecha_hasta: "2026-12-30" });
    const by = (n: string) => out.data.pedidos.find((p) => p.pedido === n)!;
    expect(by("#KP204001")).toMatchObject({
      fecha_lima: "2026-12-30T00:00:00-05:00", canal: "web_formulario", plataforma: "tiktok", atribucion: "utm",
      utm_campaign: "CBO Instinto | 2412", utm_id: null, landing_url: "https://ejemplo.pe/p", venta: "real", anulado: false, entregado: false,
      productos: [{ producto: "Semilla", variante: null, cantidad: 2 }, { producto: "Guía", variante: null, cantidad: 1, regalo: true }],
    });
    expect(by("#KP204002")).toMatchObject({ plataforma: "sin_dato", atribucion: "sin_atribuir", utm_source: null, venta: "no_entregada", anulado: true });
    expect(by("#KP204005")).toMatchObject({ venta: "real", entregado: true });
  });

  it("filtra por canal, plataforma y utm_source", async () => {
    const days = { fecha_desde: "2026-12-30", fecha_hasta: "2026-12-31" };
    expect(ids(await list({ ...days, canal: "asesora" }))).toEqual(["#KP204003"]);
    expect(ids(await list({ ...days, plataforma: "tiktok" }))).toEqual(["#KP204001"]);
    expect(ids(await list({ ...days, utm_source: "TikTok" }))).toEqual(["#KP204001"]);
    expect((await list({ ...days, plataforma: "sin_dato" })).data.total).toBe(3);
  });

  it("sin la tienda sincronizada no inventa la hora de los datos; antes del 01-12 avisa", async () => {
    const t = tables();
    t.sync_state.pop();
    t.order_master.push(on(6, "2026-11-20T12:00:00Z"));
    const out = await list({ fecha_desde: "2026-11-20", fecha_hasta: "2026-11-20" }, t);
    expect(out.data.datos_actualizados_a).toEqual({ pedidos: null });
    expect(out.data.nota_origen).toContain("2026-12-01");
  });

  it("lo que trae por etapa no cambia si no se pide el origen", async () => {
    const out = await list({ etapa: "finalizado" });
    expect(Object.keys(out.data.pedidos[0]!)).not.toContain("utm_source");
    expect(out.data).not.toHaveProperty("datos_actualizados_a");
  });

  it("fechas que no valen y filtros sin lo que necesitan", async () => {
    expect(await list({ chatby: "pulso_confirmar" })).toMatchObject({ ok: false, code: "faltan_datos" });
    expect(await list({ fecha_desde: "2026-12-30", subetapa: "sin_llamar" })).toMatchObject({ ok: false, code: "faltan_datos" });
    expect(await list({ etapa: "finalizado", fecha_hasta: "2026-12-30" })).toMatchObject({ ok: false, code: "faltan_datos" });
    for (const bad of [["2026-02-30", "2026-03-01"], ["2026-12-31", "2026-12-30"], ["2026-11-01", "2026-12-02"]]) {
      expect(await list({ fecha_desde: bad[0], fecha_hasta: bad[1] })).toMatchObject({ ok: false, code: "fechas_invalidas" });
    }
    expect(tool.input.safeParse({ fecha_desde: "30/12/2026" }).success).toBe(false);
  });
});

describe("pedidos_resumen", () => {
  const resumen = AGENT_TOOLS.find((t) => t.name === "pedidos_resumen")!;
  const counted = [{ dia: "2026-12-30", hora: 9, canal: "web_formulario", utm_source: "tiktok", utm_medium: null, utm_campaign: "CBO", utm_content: null, utm_id: null, source_type: "utm", creados: 4, anulados: 1, no_entregados: 0, entregados: 1, ventas: 420 }];
  const call = async (args: Record<string, unknown>, rpc: (fn: string, a: Row) => unknown = (_f, a) => ({ data: a.p_lines ? [] : counted, error: null })) => {
    const { d } = deps({ sync_state: [{ store_id: KENKU.id, source: "woo_orders", status: "ok", last_run_at: "2026-12-31T15:00:00Z" }] });
    const asked: Row[] = [];
    (d.admin as unknown as { rpc: unknown }).rpc = async (fn: string, a: Row) => (asked.push({ fn, ...a }), rpc(fn, a));
    return { out: await resumen.run(ctx, resumen.input.parse(args), d), asked };
  };

  it("pide los días a la base y devuelve el total, los grupos y la hora de los datos", async () => {
    const { out, asked } = await call({ tienda: "Kenku", fecha_desde: "2026-12-30", fecha_hasta: "2026-12-30", agrupar_por: "campana" });
    expect(asked).toEqual([{ fn: "agent_order_sales", p_store: KENKU.id, p_from: "2026-12-30", p_to: "2026-12-30", p_lines: false }]);
    expect(out).toMatchObject({
      ok: true,
      data: {
        moneda: "PEN", zona_horaria: "America/Lima", datos_actualizados_a: { pedidos: "2026-12-31T10:00:00-05:00" },
        total: { creados: 4, reales: 3, ventas_pen: 420, ticket_promedio: 140, porcentaje_con_utm: 100 },
        grupos: [{ plataforma: "tiktok", campana: "CBO", campana_id: null, creados: 4 }],
      },
    });
  });

  it("con más de una tienda hay que decir cuál; por hora, hasta una semana", async () => {
    expect((await call({ fecha_desde: "2026-12-30" })).out).toMatchObject({ ok: false, code: "tienda_desconocida" });
    expect((await call({ tienda: "Kenku", fecha_desde: "2026-12-01", fecha_hasta: "2026-12-08", agrupar_por: "hora" })).out).toMatchObject({ ok: false, code: "fechas_invalidas" });
  });

  it("antes del 01-12 no dice un porcentaje con UTM", async () => {
    expect((await call({ tienda: "Kenku", fecha_desde: "2026-11-20", fecha_hasta: "2026-11-25" })).out).toMatchObject({ ok: true, data: { total: { con_utm: null, porcentaje_con_utm: null }, nota_origen: expect.any(String) } });
  });

  it("sin la migración lo dice; con la base caída, otra cosa", async () => {
    expect((await call({ tienda: "Kenku", fecha_desde: "2026-12-30", fecha_hasta: "2026-12-30" }, () => ({ data: null, error: { code: "PGRST202" } }))).out).toMatchObject({ ok: false, code: "falta_migracion" });
    expect((await call({ tienda: "Kenku", fecha_desde: "2026-12-30", fecha_hasta: "2026-12-30" }, () => ({ data: null, error: { code: "57014" } }))).out).toMatchObject({ ok: false, code: "base_no_disponible" });
  });
});

// ---------------------------------------------------------------------------
// El botón «Confirmar pedido»
// ---------------------------------------------------------------------------

const msg = (over: Partial<ChatbyMessage>): ChatbyMessage => ({
  id: Math.random().toString(36).slice(2),
  kind: "cliente",
  at: "2026-11-08T16:30:00.000Z",
  text: "",
  template: null,
  button: false,
  media: null,
  mediaUrl: null,
  error: false,
  agent: null,
  location: null,
  ...over,
});

describe("chatbyConfirmButtonAt", () => {
  const created = "2026-11-08T16:00:00Z";

  it("el último botón «Confirmar pedido» de la clienta, después del pedido", () => {
    const messages = [
      msg({ kind: "bot", at: "2026-11-08T16:05:00Z", text: "Hola, tu pedido #KP204286 por S/ 149. ¿Confirmas?", template: "confirmacion" }),
      msg({ at: "2026-11-08T16:27:00Z", text: "Confirmar pedido", button: true }),
    ];
    expect(chatbyConfirmButtonAt(messages, "#KP204286", created)).toBe("2026-11-08T16:27:00Z");
  });

  it("no cuenta: antes del pedido, otro botón, lo escrito o la plantilla de otro pedido", () => {
    expect(chatbyConfirmButtonAt([msg({ at: "2026-11-08T15:00:00Z", text: "Confirmar pedido", button: true })], "#KP204286", created)).toBeNull();
    expect(chatbyConfirmButtonAt([msg({ text: "Hablar con un asesor", button: true })], "#KP204286", created)).toBeNull();
    expect(chatbyConfirmButtonAt([msg({ text: "confirmo", button: false })], "#KP204286", created)).toBeNull();
    const other = [
      msg({ kind: "bot", at: "2026-11-08T16:05:00Z", text: "Tu pedido #KP204300 por S/ 89. ¿Confirmas?" }),
      msg({ at: "2026-11-08T16:27:00Z", text: "Confirmar pedido", button: true }),
    ];
    expect(chatbyConfirmButtonAt(other, "#KP204286", created)).toBeNull();
  });

  it("y el botón sigue sin confirmar el pedido", () => {
    const messages = [msg({ at: "2026-11-08T16:27:00Z", text: "Confirmar pedido", button: true })];
    expect(
      evaluateChatbyConfirmation({ messages, orderName: "#KP204286", orderCreatedAt: created, totalAmount: 149, order: { address: "Calle Lima 123" } }),
    ).toEqual({ confirm: false, final: false, reason: "sin_confirmacion" });
  });
});
