// La guía por su cuenta (MOM §42.15), la parte que sale de Kapta: qué chats se
// leen, cuándo no se puede decidir, qué se le manda a Aliclik y cómo se registra
// la confirmación. Más la lista de trabajo del agente leída de la base.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  chatby: vi.fn(),
  conversations: vi.fn(),
  transcript: vi.fn(),
  unsynced: vi.fn(),
  creds: vi.fn(),
  preview: vi.fn(),
  gates: vi.fn(),
  create: vi.fn(),
  recompute: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/chatby-api", () => ({ fetchChatbyConversation: m.chatby }));
vi.mock("@/lib/kapso", async (orig) => ({ ...(await orig<typeof import("@/lib/kapso")>()), listConversationsByPhone: m.conversations, fetchConversationTranscript: m.transcript, listAllConversations: m.unsynced }));
vi.mock("@/lib/ingest", async (orig) => ({ ...(await orig<typeof import("@/lib/ingest")>()), getStoreCreds: m.creds }));
vi.mock("@/lib/order-master", async (orig) => ({ ...(await orig<typeof import("@/lib/order-master")>()), recomputeOrderMasterSafe: m.recompute }));
vi.mock("@/lib/aliclik-guide", async (orig) => ({
  ...(await orig<typeof import("@/lib/aliclik-guide")>()),
  aliclikReadScopeFor: async () => ({ scope: { orgId: "org-1" } }),
  aliclikContextFor: async () => ({ ctx: { storeId: "s1" } }),
  previewAliclikGuideFor: m.preview,
  aliclikCreateGates: m.gates,
  createAliclikGuideFor: m.create,
}));

import { agentActionsFor } from "@/lib/agent-actions-server";
import { loadAgentGuideQueue } from "@/lib/agent-guide-queue";
import type { AgentContext } from "@/lib/agent-auth";
import type { AgentOrderRef } from "@/lib/agent-actions-flow";
import type { ChatbyMessage } from "@/lib/chatby-conversation";

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-27T18:00:00Z");

/** Una base en memoria con lo que usan estas consultas. */
function memoryDb(tables: Record<string, Row[]>, broken: string[] = []) {
  const rpc = vi.fn(async (_name: string, _args: Row): Promise<{ data: unknown; error: { message: string } | null }> => ({ data: null, error: null }));
  let seq = 0;
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let mode: "select" | "insert" | "update" = "select";
    let payload: Row = {};
    let range: [number, number] | null = null;
    let one = false;
    let head = false;
    const run = () => {
      if (broken.includes(table)) return { data: null, error: { message: "boom", code: "XX000" }, count: null };
      const rows = (tables[table] ??= []);
      if (mode === "insert") {
        const row = { id: `id-${++seq}`, created_at: NOW.toISOString(), resolved_at: null, details: {}, ...payload };
        rows.push(row);
        return { data: one ? row : [row], error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") hit.forEach((r) => Object.assign(r, payload));
      if (head) return { data: null, error: null, count: hit.length };
      const out = range ? hit.slice(range[0], range[1] + 1) : hit;
      return { data: one ? (out[0] ?? null) : out, error: null, count: hit.length };
    };
    const q: Record<string, unknown> = {
      select: (_c?: string, o?: { head?: boolean }) => ((head = o?.head ?? false), q),
      insert: (r: Row) => ((mode = "insert"), (payload = r), q),
      update: (r: Row) => ((mode = "update"), (payload = r), q),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
      match: (o: Row) => (filters.push((r) => Object.entries(o).every(([c, v]) => r[c] === v)), q),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
      gte: (c: string, v: string) => (filters.push((r) => String(r[c] ?? "") >= v), q),
      order: () => q,
      limit: () => q,
      range: (a: number, b: number) => ((range = [a, b]), q),
      maybeSingle: async () => ((one = true), run()),
      single: async () => ((one = true), run()),
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
    };
    return q;
  }
  return { client: { from, rpc } as unknown as SupabaseClient, rpc, tables };
}

const order: AgentOrderRef = { orderId: "11111111-1111-4111-8111-111111111111", storeId: "s1", storeName: "Kenku Peru", orderName: "#KP300001", customerPhone: "51900000001" };
const ctx = { tokenId: "tok-1", orgId: "org-1", userId: "u1", label: "Grok", scopes: new Set(["aliclik.crear_guia"]), stores: [{ id: "s1", name: "Kenku Peru" }] } as unknown as AgentContext;
const SAID = "Confirmo mi pedido";

const seed = (over: { master?: Row; extra?: Row[]; settings?: Row } = {}): Record<string, Row[]> => ({
  memberships: [{ org_id: "org-1", user_id: "u1", role: "owner" }],
  user_permissions: [],
  membership_roles: [],
  stores: [{ id: "s1", org_id: "org-1" }, { id: "s2", org_id: "org-1" }],
  agent_action_settings: [{ org_id: "org-1", whatsapp_mode: "simulacion", guide_mode: "activo", whatsapp_daily_cap: 20, guide_daily_cap: 10, ...over.settings }],
  order_master: [
    {
      order_id: order.orderId, store_id: "s1", order_name: order.orderName, macro_stage: "por_confirmar", macro_substage: "sin_llamar", macro_operation: "provincia_cod",
      shipping_mode: null, coverage: "contraentrega", region: "Arequipa", province: "Arequipa", district: "Yanahuara", address: "Jr. Los Olivos 245", reference: null,
      payment_state: "sin_pago", customer_phone: "51900000001", latitude: null, longitude: null, geo_source: "shopify", dispatch_scheduled_on: null, ...over.master,
    },
    ...(over.extra ?? []),
  ],
  orders: [{ id: order.orderId, name: order.orderName, created_at: "2026-12-26T15:00:00Z", cancelled_at: null, total_amount: 178, total_refunded: 0, currency: "PEN", shopify_note: null }],
});

const msg = (id: string, at: string, text: string, over: Partial<ChatbyMessage> = {}): ChatbyMessage => ({
  id, kind: "cliente", at, text, template: null, button: false, media: null, mediaUrl: null, error: false, agent: null, location: null, ...over,
});
const chat = (...messages: ChatbyMessage[]) => ({ status: "ok", userNs: "x", name: null, inboxUrl: "", messages });

beforeEach(() => {
  vi.resetAllMocks();
  m.creds.mockResolvedValue({ kapso_api_key: "kk" });
  m.conversations.mockResolvedValue([]);
  m.transcript.mockResolvedValue([]);
  m.unsynced.mockResolvedValue([]);
  m.chatby.mockResolvedValue(chat(msg("c1", "2026-12-26T16:00:00Z", SAID), msg("c2", "2026-12-26T16:01:00Z", "Ubicación", { location: { lat: -16.39, lng: -71.54 } })));
  m.gates.mockResolvedValue({ ok: true });
  m.preview.mockResolvedValue({
    ok: true, collectTotal: 178, orderTotal: 178, warnings: [],
    couriers: [{ transportId: 7, transportName: "Urbano", deliveryCost: 12, selectable: true, preferred: true }],
  });
  m.create.mockResolvedValue({ orderNumber: "ALI-1", notice: "Guía creada." });
});

const preview = (db: ReturnType<typeof memoryDb>, input: { origin: "chat" | "rutina"; confirmation?: string } = { origin: "rutina", confirmation: SAID }) =>
  agentActionsFor(db.client, () => NOW).previewGuide(ctx, order, input);

describe("el aviso del domingo", () => {
  it("la vista previa dice que lo recogen el lunes, y ningún otro día avisa", async () => {
    const quoted = { ok: true, collectTotal: 178, orderTotal: 178, warnings: [], couriers: [{ transportId: 7, transportName: "Urbano", deliveryCost: 12, selectable: true, preferred: true }] };
    m.preview.mockResolvedValue({ ...quoted, dispatch: { date: "2026-12-28", fallsOnSunday: true } });
    const sunday = await preview(memoryDb(seed()));
    expect(sunday).toMatchObject({ ok: true, data: { recojo: "2026-12-28", avisos: [expect.stringContaining("Lo recogen el lunes 28/12, no el domingo.")] } });
    m.preview.mockResolvedValue({ ...quoted, dispatch: { date: "2026-12-29", fallsOnSunday: false } });
    expect(await preview(memoryDb(seed()))).toMatchObject({ ok: true, data: { recojo: "2026-12-29", avisos: [] } });
  });
});

describe("los chats de la clienta", () => {
  it("lee Chatby y todas las conversaciones de Kapso de esta compra, y cotiza con la ubicación que ella mandó", async () => {
    m.conversations.mockResolvedValue([
      { id: "nueva", last_active_at: "2026-12-26T18:00:00Z" },
      { id: "antes", last_active_at: "2026-12-24T18:00:00Z" },
      { id: "vieja", last_active_at: "2026-11-01T18:00:00Z" },
    ]);
    const out = await preview(memoryDb(seed()));
    expect(out).toMatchObject({ ok: true, data: { paso: "vista_previa", confirmacion: { mensaje: SAID, chat: "Chatby" } } });
    expect(m.conversations).toHaveBeenCalledWith({ apiKey: "kk" }, "51900000001", null, true);
    expect(m.transcript.mock.calls.map((c) => c[1])).toEqual(["nueva", "antes"]);
    expect(m.preview).toHaveBeenCalledWith(expect.anything(), { modality: "cod", coordinate: expect.stringMatching(/^-16\.39\d*, -71\.54/) }, expect.anything());
  });

  it("si un chat no se pudo leer, no se decide; si la tienda no lo usa, no cuenta", async () => {
    m.chatby.mockResolvedValueOnce({ status: "error", message: "500", inboxUrl: null });
    expect(await preview(memoryDb(seed()))).toMatchObject({ ok: false, code: "chat_no_disponible" });
    m.conversations.mockRejectedValueOnce(new Error("Kapso 500"));
    expect(await preview(memoryDb(seed()))).toMatchObject({ ok: false, code: "chat_no_disponible" });
    m.conversations.mockResolvedValueOnce([{ id: "a", last_active_at: "2026-12-26T18:00:00Z" }]);
    m.transcript.mockRejectedValueOnce(new Error("Kapso 500"));
    expect(await preview(memoryDb(seed()))).toMatchObject({ ok: false, code: "chat_no_disponible" });
    m.conversations.mockResolvedValueOnce(Array.from({ length: 11 }, (_, i) => ({ id: `c${i}`, last_active_at: "2026-12-26T18:00:00Z" })));
    expect(await preview(memoryDb(seed()))).toMatchObject({ ok: false, code: "chat_no_disponible" });
    expect(m.preview).not.toHaveBeenCalled();
    m.creds.mockResolvedValue({ kapso_api_key: null });
    expect(await preview(memoryDb(seed()))).toMatchObject({ ok: true });
  });

  it("si la base falla, tampoco", async () => {
    for (const table of ["shalom_order_drafts", "order_events", "orders"]) {
      expect(await preview(memoryDb(seed(), [table])), table).toMatchObject({ ok: false, code: "base_no_disponible" });
    }
    expect(m.preview).not.toHaveBeenCalled();
  });

  it("otro pedido por confirmar del mismo celular, también en la otra tienda", async () => {
    const other = { order_id: "o2", store_id: "s2", order_name: "#AUR900111", macro_stage: "por_confirmar", customer_phone: "51900000001" };
    expect(await preview(memoryDb(seed({ extra: [other] })))).toMatchObject({ ok: false, code: "varios_pedidos" });
    expect(await preview(memoryDb(seed({ extra: [{ ...other, store_id: "ajena" }] })))).toMatchObject({ ok: true });
    expect(await preview(memoryDb(seed({ extra: [{ ...other, macro_stage: "entregado" }] })))).toMatchObject({ ok: true });
  });

  it("otro pedido con el mismo producto que ya se prepara o va en camino lo ve una persona (#KP217406)", async () => {
    const item = (sku: string) => [{ product_id: 1, variant_id: null, sku, quantity: 1 }];
    const db = (over: { stage?: string; sku?: string | null; store?: string; phone?: string } = {}) => {
      const tables = seed({ extra: [{ order_id: "o2", store_id: over.store ?? "s1", order_name: "#KP299999", macro_stage: over.stage ?? "preparacion", customer_phone: over.phone ?? "51900000001" }] });
      tables.orders![0]!.line_items = item("CREMA-100G");
      tables.orders!.push({ id: "o2", line_items: over.sku === null ? null : item(over.sku ?? "crema-100g") });
      return memoryDb(tables);
    };
    const no = await preview(db());
    expect(no).toMatchObject({ ok: false, code: "pedido_repetido" });
    expect(JSON.stringify(no)).toContain("#KP299999");
    expect(m.preview).not.toHaveBeenCalled();
    for (const stage of ["por_despachar", "en_curso"]) expect(await preview(db({ stage })), stage).toMatchObject({ ok: false, code: "pedido_repetido" });
    // Con productos que no se pueden comparar, tampoco sale solo.
    expect(await preview(db({ sku: null }))).toMatchObject({ ok: false, code: "pedido_repetido" });
    expect(await preview(db({ store: "s2" }))).toMatchObject({ ok: false, code: "pedido_repetido" });
    for (const over of [{ sku: "OTRO-1" }, { stage: "finalizado" }, { stage: "por_cerrar" }, { phone: "51900000002" }, { store: "ajena" }]) {
      expect(await preview(db(over)), JSON.stringify(over)).toMatchObject({ ok: true });
    }
  });

  it("desde el chat, con el GPS en el pedido, no se leen los chats", async () => {
    expect(await preview(memoryDb(seed({ master: { latitude: -16.4, longitude: -71.5 } })), { origin: "chat" })).toMatchObject({ ok: true, data: { ubicacion: "La del pedido." } });
    expect(m.chatby).not.toHaveBeenCalled();
    expect(m.preview).toHaveBeenCalledWith(expect.anything(), { modality: "cod", coordinate: null }, expect.anything());
    // Sin GPS, sí: puede estar en el chat.
    expect(await preview(memoryDb(seed()), { origin: "chat" })).toMatchObject({ ok: true, data: { ubicacion: "La que la clienta mandó por WhatsApp." } });
  });
});

describe("la venta que se cerró en otro chat (#AUR904134, #KP217851)", () => {
  const input = { origin: "rutina" as const, confirmation: "Si claro" };
  const WHO = "PE.1234567890";
  const said = (dir: "inbound" | "outbound", at: string, text: string, over: Row = {}) => ({ id: `k-${at}`, dir, t: Date.parse(at), text, mediaKind: null, mediaUrl: null, status: null, ...over });
  const conv = (id: string, over: Row = {}): Row => ({
    store_id: "s1", kapso_conversation_id: id, started_at: "2026-12-26T14:40:00Z", last_message_at: "2026-12-26T14:58:00Z",
    phone: null, bsuid: WHO, "raw->>business_scoped_user_id": WHO, ...over,
  });
  const SALE = [
    said("outbound", "2026-12-26T14:55:00Z", "¿Confirmamos tu pedido?"),
    said("inbound", "2026-12-26T14:57:00Z", "Si claro"),
    said("inbound", "2026-12-26T14:58:00Z", "", { location: { lat: -16.39, lng: -71.54 } }),
  ];
  /** El pedido del bot, con el celular de la entrega; el chat «venta» no aparece buscando por ese celular. */
  const sold = (over: { conversations?: Row[]; extra?: Row[]; orders?: Row[]; cursor?: string | null } = {}) => {
    const tables = seed({ master: { sales_channel: "chatbot" }, extra: over.extra });
    Object.assign(tables.orders![0]!, { store_id: "s1", kapso_conversation_id: "venta", line_items: [{ sku: "CREMA-100G", quantity: 1 }] });
    tables.orders!.push(...(over.orders ?? []));
    tables.conversations = over.conversations ?? [conv("venta")];
    tables.sync_state = over.cursor === null ? [] : [{ store_id: "s1", source: "kapso", cursor: over.cursor ?? "2026-12-27T17:56:00Z" }];
    return tables;
  };
  const chats = (byId: Record<string, unknown[]>) => m.transcript.mockImplementation(async (_o: unknown, id: string) => byId[id] ?? []);
  const NO = [said("inbound", "2026-12-27T15:00:00Z", "Ya no lo quiero, gracias")];

  beforeEach(() => {
    m.chatby.mockResolvedValue(chat());
    chats({ venta: SALE });
  });

  it("si WhatsApp no mostró su número, se lee el chat donde compró", async () => {
    const out = await preview(memoryDb(sold()), input);
    expect(out).toMatchObject({ ok: true, data: { confirmacion: { mensaje: "Si claro", chat: "Kapso", venta_por_chat: true }, ubicacion: "La que la clienta mandó por WhatsApp." } });
    expect(m.transcript.mock.calls.map((c) => c[1])).toEqual(["venta"]);
    expect(m.unsynced).toHaveBeenCalledWith({ apiKey: "kk" }, { lastActiveAfter: "2026-12-27T17:56:00Z" }, 3);
    expect(m.chatby).toHaveBeenCalledTimes(1);
    // Desde el chat también: ahí puede estar la ubicación.
    expect(await preview(memoryDb(sold()), { origin: "chat" })).toMatchObject({ ok: true, data: { ubicacion: "La que la clienta mandó por WhatsApp." } });
  });

  it("lo que escribió después en otra conversación también cuenta, sincronizada o no", async () => {
    chats({ venta: SALE, despues: NO });
    const later = conv("despues", { started_at: "2026-12-27T14:59:00Z", last_message_at: "2026-12-27T15:00:00Z" });
    expect(await preview(memoryDb(sold({ conversations: [conv("venta"), later] })), input)).toMatchObject({ ok: false, code: "rechazo" });
    m.unsynced.mockResolvedValue([{ id: "despues", business_scoped_user_id: WHO }, { id: "ajena", business_scoped_user_id: "PE.999" }]);
    m.transcript.mockClear();
    expect(await preview(memoryDb(sold()), input)).toMatchObject({ ok: false, code: "rechazo" });
    expect(m.transcript.mock.calls.map((c) => c[1])).toEqual(["venta", "despues"]);
    // La de otra persona o la que se apagó antes de esta compra, no.
    m.unsynced.mockResolvedValue([{ id: "ajena", business_scoped_user_id: "PE.999" }]);
    const others = [conv("venta"), { ...later, "raw->>business_scoped_user_id": "PE.999" }, conv("despues", { started_at: "2026-12-20T10:00:00Z", last_message_at: "2026-12-20T11:00:00Z" })];
    expect(await preview(memoryDb(sold({ conversations: others })), input)).toMatchObject({ ok: true });
  });

  it("si dejó otro celular para la entrega, se miran los dos: sus chats y sus pedidos", async () => {
    const conversations = [conv("venta", { phone: "51900000009" })];
    expect(await preview(memoryDb(sold({ conversations })), input)).toMatchObject({ ok: true });
    expect(m.chatby.mock.calls.map((c) => c[0].phone)).toEqual(["51900000001", "51900000009"]);
    const other = { order_id: "o2", store_id: "s2", order_name: "#AUR900111", macro_stage: "por_confirmar", customer_phone: "51900000009" };
    expect(await preview(memoryDb(sold({ conversations, extra: [other] })), input)).toMatchObject({ ok: false, code: "varios_pedidos" });
    m.chatby.mockImplementation(async ({ phone }: { phone: string }) => (phone === "51900000009" ? { status: "error", message: "500", inboxUrl: null } : chat()));
    expect(await preview(memoryDb(sold({ conversations })), input)).toMatchObject({ ok: false, code: "chat_no_disponible" });
  });

  it("los otros pedidos que salieron de ese chat son suyos, aunque lleven otro celular", async () => {
    const other = (over: Row = {}) => ({ order_id: "o2", store_id: "s1", order_name: "#KP299999", macro_stage: "por_confirmar", customer_phone: "51900000005", order_created_at: "2026-12-20T15:00:00Z", ...over });
    const row = (over: Row = {}) => ({ id: "o2", store_id: "s1", kapso_conversation_id: "venta", line_items: [{ sku: "CREMA-100G", quantity: 1 }], ...over });
    const run = (extra: Row, orders: Row) => preview(memoryDb(sold({ extra: [extra], orders: [orders] })), input);
    expect(await run(other(), row())).toMatchObject({ ok: false, code: "varios_pedidos" });
    expect(await run(other({ macro_stage: "en_curso" }), row())).toMatchObject({ ok: false, code: "pedido_repetido" });
    expect(await run(other({ macro_stage: "en_curso", order_created_at: "2026-12-26T14:59:00Z" }), row({ line_items: [{ sku: "OTRO-1", quantity: 1 }] }))).toMatchObject({ ok: false, code: "varios_pedidos" });
    expect(await run(other(), row({ kapso_conversation_id: "ajena" }))).toMatchObject({ ok: true });
  });

  it("si ese chat no se puede ubicar o la sincronización está parada, no se decide", async () => {
    const no = { ok: false, code: "chat_no_disponible" };
    expect(await preview(memoryDb(sold({ conversations: [] })), input)).toMatchObject(no);
    expect(await preview(memoryDb(sold({ conversations: [conv("venta", { bsuid: null })] })), input)).toMatchObject(no);
    expect(await preview(memoryDb(sold({ cursor: null })), input)).toMatchObject(no);
    expect(await preview(memoryDb(sold(), ["conversations"]), input)).toMatchObject(no);
    m.unsynced.mockResolvedValueOnce(Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, business_scoped_user_id: "PE.999" })));
    expect(await preview(memoryDb(sold()), input)).toMatchObject(no);
    m.unsynced.mockRejectedValueOnce(new Error("Kapso 500"));
    expect(await preview(memoryDb(sold()), input)).toMatchObject(no);
    expect(m.preview).not.toHaveBeenCalled();
  });

  it("si compró con el celular del pedido, todo sigue como estaba", async () => {
    m.conversations.mockResolvedValue([{ id: "venta", last_active_at: "2026-12-26T15:01:00Z" }]);
    expect(await preview(memoryDb(sold({ conversations: [conv("venta", { phone: "+51 900 000 001" })], cursor: null })), input)).toMatchObject({ ok: true });
    expect(m.unsynced).not.toHaveBeenCalled();
    expect(m.chatby).toHaveBeenCalledTimes(1);
  });
});

describe("la creación y la confirmación", () => {
  const code = (out: unknown) => (out as { data: { codigo_confirmacion: string } }).data.codigo_confirmacion;

  it("crea con esa ubicación, dice de dónde salió y registra la confirmación como la mesa", async () => {
    const db = memoryDb(seed());
    const actions = agentActionsFor(db.client, () => NOW);
    const out = await actions.confirm(ctx, order, "guia_aliclik", code(await actions.previewGuide(ctx, order, { origin: "rutina", confirmation: SAID })));
    expect(out).toMatchObject({ ok: true, data: { estado: "hecha", guia: "ALI-1", confirmacion_registrada: true } });
    const [, input, , origin, gps] = m.create.mock.calls[0]!;
    expect(input).toMatchObject({ transportId: 7, expectedCollectTotal: 178, coordinate: expect.stringContaining("-16.39") });
    expect(origin).toMatchObject({ kind: "agente_ia", scheduledOn: "2026-12-27" });
    expect(gps).toEqual({ source: "whatsapp" });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    const [name, args] = db.rpc.mock.calls[0]!;
    expect(name).toBe("register_confirmation_attempt_v2");
    expect(args).toMatchObject({
      p_store_id: "s1", p_order_id: order.orderId, p_actor: null, p_result: "confirmado", p_channel: "mensaje", p_source: "agente_ia", p_occurred_at: NOW.toISOString(),
      p_payload_extra: { agente: { label: "Grok", chat: "chatby", message_id: "c1", message_at: "2026-12-26T16:00:00Z" } },
    });
    expect(args.p_operation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.recompute).toHaveBeenLastCalledWith(db.client, [order.orderId]);
  });

  it("con el botón «Confirmar pedido» también, y queda dicho que fue el botón", async () => {
    const button = (at: string) => chat(msg("b1", at, "Confirmar pedido", { button: true }), msg("c2", "2026-12-26T16:01:00Z", "Ubicación", { location: { lat: -16.39, lng: -71.54 } }));
    m.chatby.mockResolvedValue(button("2026-12-26T16:00:00Z"));
    const db = memoryDb(seed());
    const actions = agentActionsFor(db.client, () => NOW);
    const seen = await actions.previewGuide(ctx, order, { origin: "rutina", confirmation: "Confirmar pedido" });
    expect(seen).toMatchObject({ ok: true, data: { confirmacion: { mensaje: "Confirmar pedido", chat: "Chatby", boton: true } } });
    expect(await actions.confirm(ctx, order, "guia_aliclik", code(seen))).toMatchObject({ ok: true, data: { estado: "hecha", confirmacion_registrada: true } });
    const args = db.rpc.mock.calls[0]![1];
    expect(args.p_note).toContain("pulsó el botón «Confirmar pedido»");
    expect(args.p_payload_extra).toEqual({ agente: { label: "Grok", chat: "chatby", message_id: "b1", message_at: "2026-12-26T16:00:00Z", button: true } });
    expect(db.tables.agent_actions![0]).toMatchObject({ status: "hecha", details: { confirmacion: { canal: "chatby", mensaje_id: "b1", boton: true } } });

    // El que hizo el pedido, segundos antes, es la compra.
    m.create.mockClear();
    m.chatby.mockResolvedValue(button("2026-12-26T14:59:57Z"));
    expect(await preview(memoryDb(seed()), { origin: "rutina", confirmation: "Confirmar pedido" })).toMatchObject({ ok: false, code: "boton_de_la_compra" });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("en una venta por chat vale el «sí» de antes del pedido, y queda dicho", async () => {
    // El pedido se registró a las 15:00; el bot preguntó y ella aceptó minutos antes, en Kapso.
    m.chatby.mockResolvedValue(chat());
    m.conversations.mockResolvedValue([{ id: "venta", last_active_at: "2026-12-26T15:01:00Z" }]);
    const said = (dir: "inbound" | "outbound", at: string, text: string, over: Row = {}) => ({ id: `k-${at}`, dir, t: Date.parse(at), text, mediaKind: null, mediaUrl: null, status: null, ...over });
    m.transcript.mockResolvedValue([
      said("outbound", "2026-12-26T14:55:00Z", "¿Confirmamos tu pedido?"),
      said("inbound", "2026-12-26T14:57:00Z", "Si claro"),
      said("inbound", "2026-12-26T14:58:00Z", "", { location: { lat: -16.39, lng: -71.54 } }),
    ]);
    const input = { origin: "rutina" as const, confirmation: "Si claro" };
    const db = memoryDb(seed({ master: { sales_channel: "chatbot" } }));
    const actions = agentActionsFor(db.client, () => NOW);
    const seen = await actions.previewGuide(ctx, order, input);
    expect(seen).toMatchObject({ ok: true, data: { confirmacion: { mensaje: "Si claro", chat: "Kapso", venta_por_chat: true }, ubicacion: "La que la clienta mandó por WhatsApp." } });
    expect(await actions.confirm(ctx, order, "guia_aliclik", code(seen))).toMatchObject({ ok: true, data: { estado: "hecha", confirmacion_registrada: true } });
    const args = db.rpc.mock.calls[0]![1];
    expect(args.p_note).toContain("Con eso cerró la venta por chat, antes de que se registrara el pedido.");
    expect(args.p_payload_extra).toMatchObject({ agente: { chat: "kapso", sale: true } });
    expect(db.tables.agent_actions![0]).toMatchObject({ details: { confirmacion: { canal: "kapso", venta_por_chat: true } } });

    // Un pedido de la web, no.
    expect(await preview(memoryDb(seed({ master: { sales_channel: "web_formulario" } })), input)).toMatchObject({ ok: false, code: "antes_del_pedido" });

    // Otro pedido suyo registrado después de ese «sí», aunque ya esté en otra etapa: pudo ser el de aquel.
    const other = (at: string, over: Row = {}) => ({ order_id: "o2", store_id: "s2", order_name: "#AUR900111", macro_stage: "preparacion", customer_phone: "51900000001", order_created_at: at, ...over });
    const with2 = (extra: Row) => {
      const tables = seed({ master: { sales_channel: "chatbot" }, extra: [extra] });
      tables.orders![0]!.line_items = [{ sku: "CREMA-100G", quantity: 1 }];
      tables.orders!.push({ id: "o2", line_items: [{ sku: "OTRO-1", quantity: 1 }] });
      return preview(memoryDb(tables), input);
    };
    expect(await with2(other("2026-12-26T14:59:00Z"))).toMatchObject({ ok: false, code: "varios_pedidos" });
    expect(await with2(other("2026-12-26T14:50:00Z"))).toMatchObject({ ok: true });
    expect(await with2(other("2026-12-26T14:59:00Z", { store_id: "ajena" }))).toMatchObject({ ok: true });
  });

  it("en Simulación no crea ni confirma nada", async () => {
    const db = memoryDb(seed({ settings: { guide_mode: "simulacion" } }));
    const actions = agentActionsFor(db.client, () => NOW);
    const out = await actions.confirm(ctx, order, "guia_aliclik", code(await actions.previewGuide(ctx, order, { origin: "rutina", confirmation: SAID })));
    expect(out).toMatchObject({ ok: true, data: { estado: "simulada" } });
    expect(m.create).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });
});

describe("la lista de trabajo, de la base", () => {
  const row = (id: string, over: Row = {}): Row => ({ ...seed().order_master![0]!, order_id: id, order_name: `#${id}`, order_created_at: "2026-12-26T15:00:00Z", ...over });
  const base = (mode: string): Record<string, Row[]> => ({
    agent_action_settings: [{ org_id: "org-1", guide_mode: mode }],
    order_master: [row("libre"), row("hecha"), row("simulada"), row("fallo"), row("tope"), row("lima", { macro_operation: "lima" }), row("ajena", { store_id: "s9" }), row("otra-etapa", { macro_stage: "preparacion" })],
    chatby_auto_checks: [],
    agent_actions: [
      { id: "1", order_id: "hecha", action: "guia_aliclik", status: "hecha" },
      { id: "2", order_id: "simulada", action: "guia_aliclik", status: "simulada" },
      { id: "3", order_id: "libre", action: "nota", status: "hecha" },
    ],
    agent_tool_calls: [
      { id: "1", token_id: "tok-1", tool: "crear_guia_aliclik", ok: false, order_id: "fallo", error_code: "mensaje_posterior", created_at: "2026-12-27T15:00:00Z" },
      { id: "2", token_id: "tok-1", tool: "crear_guia_aliclik", ok: false, order_id: "tope", error_code: "tope_por_minuto", created_at: "2026-12-27T15:00:00Z" },
      { id: "3", token_id: "tok-1", tool: "crear_guia_aliclik", ok: false, order_id: "libre", error_code: "mensaje_posterior", created_at: "2026-12-27T05:00:00Z" },
    ],
  });
  const load = (db: ReturnType<typeof memoryDb>) => loadAgentGuideQueue(db.client, { orgId: "org-1", tokenId: "tok-1", storeIds: ["s1", "s2"], now: NOW });

  it("solo Provincia contraentrega de sus tiendas; lo simulado sale mientras siga en Simulación", async () => {
    const sim = await load(memoryDb(base("simulacion")));
    expect(sim).toMatchObject({ mode: "simulacion", resting: 1 });
    expect(sim!.items.map((i) => i.row.order_id)).toEqual(["libre", "tope"]);
    const active = await load(memoryDb(base("activo")));
    expect(active!.items.map((i) => i.row.order_id)).toEqual(["libre", "simulada", "tope"]);
  });

  it("si algo no se pudo leer, no hay lista", async () => {
    for (const table of ["order_master", "agent_actions", "agent_tool_calls", "chatby_auto_checks", "agent_action_settings"]) {
      expect(await load(memoryDb(base("activo"), [table])), table).toBeNull();
    }
  });
});
