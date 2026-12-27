// El motor de los flujos de correo (MOM §46.8) contra una base en memoria: apagado no manda nada, cada paso sale una sola
// vez, quien pidió o se dio de baja no recibe, y qué pasa cuando Resend o la tienda fallan. Aquí no sale nada a la red.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ createAdminSupabase: vi.fn(), createServerSupabase: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { siteUrl: () => "https://kapta.test" } }));
vi.mock("@/lib/resend-marketing-server", () => ({ resendKeyFor: vi.fn(async () => "re_prueba") }));
vi.mock("@/lib/lista-negra-server", () => ({ listaNegraMarksAmong: vi.fn(async () => marks) }));
vi.mock("@/lib/woocommerce-intake", () => ({
  loadWooStoreCreds: vi.fn(async () => ({ creds: { siteUrl: "https://kenku.pe", siteKey: "k", consumerKey: "ck", consumerSecret: "cs", webhookSecret: "secreto" }, error: null })),
  hasWooApiCredentials: () => true,
  wooClientOpts: (_c: unknown, extra: object) => extra,
  withWooAuthFallback: async (o: unknown, fn: (o: unknown) => Promise<unknown>) => ({ value: await fn(o), auth: "basic" }),
}));
vi.mock("@/lib/woocommerce", () => ({
  wooRequest: vi.fn(async () => ({ data: [{ id: 2012, meta_data: [{ key: "_cod_relacionados_vivo", value: [1938] }] }, { id: 1938, meta_data: [{ key: "_cod_packs_mode", value: "single" }] }] })),
}));

import { emailOptOut, flowPayOf, runEmailFlows } from "@/lib/email-flows-server";

let marks = new Map<string, unknown>();
type Row = Record<string, unknown>;
let db: Record<string, Row[]>;
let rpcs: string[];

const UNIQUE: Record<string, string[]> = { email_flow_sends: ["enrollment_id", "step"], email_opt_outs: ["store_id", "email"] };
let seq = 0;

function table(name: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  let payload: Row = {};
  let single = false;
  let max = Infinity;
  const sorts: [string, boolean][] = [];
  const run = () => {
    const rows = (db[name] ??= []);
    if (op === "insert" || op === "upsert") {
      const key = UNIQUE[name];
      if (key && rows.some((r) => key.every((k) => r[k] === payload[k]))) return op === "upsert" ? { data: null, error: null } : { data: null, error: { code: "23505", message: "duplicate" } };
      const row = { id: `${name}-${(seq += 1)}`, status: "reservado", ...payload };
      rows.push(row);
      return { data: single ? row : [row], error: null };
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)));
    if (op === "update") hit.forEach((r) => Object.assign(r, payload));
    if (op === "delete") db[name] = rows.filter((r) => !hit.includes(r));
    for (const [k, asc] of [...sorts].reverse()) hit = [...hit].sort((a, b) => (String(a[k]) < String(b[k]) ? -1 : 1) * (asc ? 1 : -1));
    hit = hit.slice(0, max).map((r) => ({ ...r }));
    return { data: single ? hit[0] ?? null : hit, count: hit.length, error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q,
    insert: (p: Row) => ((op = "insert"), (payload = p), q),
    upsert: (p: Row) => ((op = "upsert"), (payload = p), q),
    update: (p: Row) => ((op = "update"), (payload = p), q),
    delete: () => ((op = "delete"), q),
    eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
    in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
    gte: (k: string, v: string) => (filters.push((r) => Date.parse(String(r[k])) >= Date.parse(v)), q),
    lte: (k: string, v: string) => (filters.push((r) => Date.parse(String(r[k])) <= Date.parse(v)), q),
    not: (k: string, _is: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), q),
    order: (k: string, o?: { ascending?: boolean }) => (sorts.push([k, o?.ascending !== false]), q),
    limit: (n: number) => ((max = n), q),
    single: () => ((single = true), q),
    maybeSingle: () => ((single = true), q),
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
  };
  return q;
}
const admin = {
  from: table,
  rpc: async (name: string) => (rpcs.push(name), { data: { sin_pedido: 1, con_pedido: 0, detenidos: 0 }, error: null }),
} as never;

const NOW = new Date("2026-12-28T16:00:00Z"); // 11 a. m. de Lima
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const KEY = "a".repeat(32);

let mails: { headers: Record<string, string>; body: { to: string[]; subject: string; html: string; topic_id?: string; headers: Record<string, string> } }[];
let resend: () => Response;
let shop: () => Response;
const product = (id: number, name: string, price: string) => ({ id, name, permalink: `https://kenku.pe/products/p${id}/`, is_in_stock: true, prices: { price, currency_minor_unit: 2 }, images: [{ src: `https://kenku.pe/${id}.jpg` }], categories: [{ slug: "suplementos" }] });
const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (u.startsWith("https://kenku.pe/")) return shop();
  if (u === "https://api.resend.com/emails") {
    mails.push({ headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
    return resend();
  }
  return new Response("{}", { status: 200 });
}) as typeof fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const enrollment = (over: Row = {}): Row => ({
  id: "e1", org_id: "o1", store_id: "s1", flow: "sin_pedido", source_key: "g1", email: "ana@gmail.com", phone: "51910000001", name: "Ana Prueba",
  anchor_at: ago(1), had_orders: false, next_step: 1, next_at: ago(0), status: "activo", opt_out_token: "11111111-1111-4111-8111-111111111111", ...over,
});
const run = (now = NOW) => runEmailFlows({ now, admin, fetchImpl });
const e1 = () => db.email_flow_enrollments!.find((r) => r.id === "e1")!;

beforeEach(() => {
  marks = new Map();
  mails = [];
  rpcs = [];
  resend = () => json({ id: "re-1" });
  shop = () => json([product(2012, "Cayenne Pepper &#8211; Suplemento (60 cápsulas)", "14900"), product(1938, "Black Seed Oil (60 cápsulas)", "14900")]);
  db = {
    email_flow_settings: [{ store_id: "s1", flow: "sin_pedido", org_id: "o1", enabled: true }, { store_id: "s1", flow: "con_pedido", org_id: "o1", enabled: true }],
    resend_settings: [{ org_id: "o1", topics: { s1: "topic-1" }, flow_daily_cap: 90 }],
    email_flow_enrollments: [enrollment()],
    email_flow_sends: [],
    draft_orders: [{ store_id: "s1", draft_order_gid: "g1", status: "open", total_amount: 298, raw: { body: { recuperacion: `https://kenku.pe/products/p2012/#cod-recuperar=${KEY}`, productos: [{ producto_id: 2012, cantidad: 3 }] } } }],
    orders: [],
    order_master: [],
  };
});

describe("cuándo no hace nada", () => {
  it("con los flujos apagados, o de noche, ni inscribe ni manda", async () => {
    expect(await run(new Date("2026-12-28T08:00:00Z"))).toEqual({ ok: true, off: "fuera_de_hora", stores: [] });
    db.email_flow_settings!.forEach((r) => (r.enabled = false));
    expect(await run()).toEqual({ ok: true, off: "apagados", stores: [] });
    expect(rpcs).toEqual([]);
    expect(mails).toEqual([]);
  });

  it("en seco cuenta a quién le mandaría y no escribe", async () => {
    const before = JSON.stringify(db);
    const r = await runEmailFlows({ now: NOW, admin, fetchImpl, dry: true });
    expect(r.stores[0]).toMatchObject({ wouldSend: 1, sent: 0 });
    expect(JSON.stringify({ ...db, contact_opt_outs: undefined, leads: undefined, email_opt_outs: undefined })).toBe(JSON.stringify({ ...JSON.parse(before) }));
    expect(rpcs).toEqual([]);
    expect(mails).toEqual([]);
  });
});

describe("sin pedido", () => {
  it("manda el primero una sola vez, con su llave, su tema y la baja de un clic", async () => {
    const r = await run();
    expect(r).toMatchObject({ ok: true, stores: [{ sent: 1, failed: 0 }] });
    expect(mails[0]!.headers["Idempotency-Key"]).toBe("flow-e1-1");
    expect(mails[0]!.body).toMatchObject({ to: ["ana@gmail.com"], subject: "Ana, tu pedido quedó a medias", topic_id: "topic-1" });
    expect(mails[0]!.body.headers["List-Unsubscribe"]).toBe("<https://kapta.test/api/correo/baja/11111111-1111-4111-8111-111111111111>");
    expect(mails[0]!.body.html).toContain(`#cod-recuperar=${KEY}"`);
    expect(e1()).toMatchObject({ status: "activo", next_step: 2 });
    await run();
    expect(mails).toHaveLength(1);
  });

  it("el segundo lleva el descuento firmado y vence 48 horas después", async () => {
    db.email_flow_enrollments = [enrollment({ anchor_at: ago(24), next_step: 2 })];
    await run();
    const expires = NOW.getTime() / 1000 + 48 * 3600;
    expect(mails[0]!.body.subject).toBe("10 % de descuento para terminar tu pedido");
    expect(mails[0]!.body.html).toMatch(new RegExp(`#cod-recuperar=${KEY}~10-${expires}-[0-9a-f]{32}"`));
  });

  it("no manda a quien pidió por cualquier lado, se dio de baja o está en la Lista negra", async () => {
    db.orders = [{ id: "x", store_id: "s1", customer_phone: "51910000001", created_at: ago(0.2) }];
    await run();
    expect(e1()).toMatchObject({ status: "detenido", stop_reason: "pidio" });
    db.orders = [];
    for (const [t, row, reason] of [
      ["email_opt_outs", { store_id: "s1", email: "ana@gmail.com" }, "baja"],
      ["contact_opt_outs", { store_id: "s1", phone: "51910000001" }, "baja"],
      ["leads", { store_id: "s1", phone: "51910000001", contact_opt_out_at: ago(9) }, "baja"],
    ] as const) {
      db.email_flow_enrollments = [enrollment()];
      db[t] = [row];
      await run();
      expect(e1()).toMatchObject({ status: "detenido", stop_reason: reason });
      db[t] = [];
    }
    db.email_flow_enrollments = [enrollment()];
    marks = new Map([["o1|910000001", {}]]);
    await run();
    expect(e1()).toMatchObject({ status: "detenido", stop_reason: "lista_negra" });
    expect(mails).toEqual([]);
  });

  it("si el producto se agotó, ese correo no sale", async () => {
    shop = () => json([{ ...product(2012, "Cayenne", "14900"), is_in_stock: false }]);
    await run();
    expect(mails).toEqual([]);
    expect(e1()).toMatchObject({ status: "activo", next_step: 2 });
  });
});

describe("cuando algo falla", () => {
  it("sin respuesta de Resend queda reservado y se reintenta con la misma llave", async () => {
    resend = () => json({ name: "internal_server_error" }, 500);
    await run();
    expect(db.email_flow_sends).toMatchObject([{ status: "reservado", step: 1 }]);
    await run(new Date(NOW.getTime() + 5 * 60_000));
    expect(mails).toHaveLength(1); // la reserva es muy nueva: puede ser de otra pasada
    resend = () => json({ name: "invalid_idempotent_request" }, 409); // el primero sí había salido
    await run(new Date(NOW.getTime() + 20 * 60_000));
    expect(mails.map((m) => m.headers["Idempotency-Key"])).toEqual(["flow-e1-1", "flow-e1-1"]);
    expect(db.email_flow_sends).toMatchObject([{ status: "enviado" }]);
    expect(e1()).toMatchObject({ next_step: 2 });
  });

  it("sin cupo en Resend corta la pasada y suelta la reserva", async () => {
    resend = () => json({ name: "daily_quota_exceeded" }, 403);
    const r = await run();
    expect(r.ok).toBe(false);
    expect(db.email_flow_sends).toEqual([]);
    expect(e1()).toMatchObject({ status: "activo", next_step: 1 });
  });

  it("un correo que Resend rechaza no se vuelve a intentar", async () => {
    resend = () => json({ name: "validation_error", message: "Invalid `to` field. The email address needs to follow the format." }, 422);
    await run();
    expect(e1()).toMatchObject({ status: "detenido", stop_reason: "correo_rechazado" });
  });

  it("un rechazo de la cuenta (el remitente, el tema) no saca a nadie del flujo", async () => {
    resend = () => json({ name: "validation_error", message: "The kenku.pe domain is not verified." }, 422);
    expect((await run()).ok).toBe(false);
    expect(db.email_flow_sends).toEqual([]);
    expect(e1()).toMatchObject({ status: "activo", next_step: 1 });
  });

  it("si la tienda no contesta, no queda nada reservado", async () => {
    shop = () => new Response("", { status: 503 });
    expect((await run()).ok).toBe(false);
    expect(db.email_flow_sends).toEqual([]);
    expect(mails).toEqual([]);
  });

  it("respeta el tope del día", async () => {
    db.resend_settings![0]!.flow_daily_cap = 1;
    db.email_flow_sends = [{ id: "z", enrollment_id: "otro", step: 1, org_id: "o1", status: "enviado", created_at: ago(3) }];
    expect((await run()).stores[0]).toMatchObject({ sent: 0, skipped: "tope_del_dia" });
    expect(mails).toEqual([]);
  });
});

describe("con pedido", () => {
  const master = { order_id: "g1", general_status: "pendiente", delivered_at: null, coverage: "lima", financial_status: "pending", payment_gateway: "cod", web_advance_amount: null, order_total: 298 };
  beforeEach(() => {
    db.email_flow_enrollments = [enrollment({ flow: "con_pedido" })];
    db.orders = [{ id: "g1", store_id: "s1", name: "#KP1", customer_phone: "51910000001", created_at: ago(1), cancelled_at: null, line_items: [{ title: "Cayenne Pepper (60 cápsulas)", quantity: 3, product_id: "2012" }] }];
    db.order_master = [{ ...master }];
  });

  it("agradece y dice cuánto tener listo; su propio pedido no lo saca del flujo", async () => {
    await run();
    expect(mails[0]!.body.subject).toBe("Gracias, Ana. Esto es lo que sigue con tu pedido");
    expect(mails[0]!.body.html).toContain("Ten listos S/&#160;298");
    expect(e1()).toMatchObject({ status: "activo", next_step: 2 });
  });

  it("anulado o devuelto, se detiene", async () => {
    for (const s of ["anulado", "devuelto"]) {
      db.email_flow_enrollments = [enrollment({ flow: "con_pedido" })];
      db.order_master = [{ ...master, general_status: s }];
      await run();
      expect(e1()).toMatchObject({ status: "detenido", stop_reason: "pedido_anulado" });
    }
    expect(mails).toEqual([]);
  });

  it("a los 10 días de la entrega recomienda los relacionados de la ficha", async () => {
    db.email_flow_enrollments = [enrollment({ flow: "con_pedido", anchor_at: ago(24 * 12), next_step: 3 })];
    db.order_master = [{ ...master, general_status: "entregado", delivered_at: ago(24 * 10) }];
    await run();
    expect(mails[0]!.body.subject).toBe("Un producto que va bien con tu pedido");
    // Su ficha es de una sola unidad: no se promete el pack.
    expect(mails[0]!.body.html).not.toContain("3 unidades por");
  });

  it("el monto sale de lo que ya sabe el Master", () => {
    expect(flowPayOf({ ...master, financial_status: "paid" })).toEqual({ kind: "pagado" });
    expect(flowPayOf({ ...master, web_advance_amount: 30 })).toEqual({ kind: "resto", amount: 268 });
    expect(flowPayOf({ ...master, coverage: "agencia" })).toEqual({ kind: "coordinar", amount: 298 });
    expect(flowPayOf({ ...master, payment_gateway: "checkout" })).toEqual({ kind: "coordinar", amount: 298 });
    expect(flowPayOf({ ...master, order_total: 0 })).toBeNull();
  });
});

describe("la baja", () => {
  it("con el enlace del correo sale de todo, y uno inventado no toca nada", async () => {
    expect(await emailOptOut("no-es-un-codigo", { admin, fetchImpl })).toBe(false);
    expect(await emailOptOut("22222222-2222-4222-8222-222222222222", { admin, fetchImpl })).toBe(false);
    expect(await emailOptOut("11111111-1111-4111-8111-111111111111", { admin, fetchImpl })).toBe(true);
    expect(db.email_opt_outs).toMatchObject([{ store_id: "s1", email: "ana@gmail.com" }]);
    expect(e1()).toMatchObject({ status: "detenido", stop_reason: "baja" });
    await run();
    expect(mails).toEqual([]);
  });
});
