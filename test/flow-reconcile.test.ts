// El repaso de los links de cobro de Flow y su aviso (MOM §12, 22-12-2026).
// #KP214336 pagó S/ 348 con el link y Kapta no se enteró: el aviso de Flow no
// llegaba (0 de 67 links desde septiembre) y nadie más preguntaba.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeFlowDb, type FlowRow } from "./helpers/flow-db";

const h = vi.hoisted(() => ({
  confirm: vi.fn(),
  key: vi.fn(),
  creds: null as Record<string, unknown> | null,
  after: [] as (() => unknown)[],
  clientOpts: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/flow/confirm", async (orig) => ({ ...(await orig<typeof import("@/lib/flow/confirm")>()), confirmFlowPayment: h.confirm }));
vi.mock("@/lib/flow/key", () => ({ sendKeyForFlowPayment: h.key }));
vi.mock("@/lib/ingest", () => ({ getStoreCreds: async () => h.creds }));
vi.mock("@/lib/db", () => ({ createAdminSupabase: () => ({}) }));
vi.mock("@/lib/flow/client", async (orig) => {
  const real = await orig<typeof import("@/lib/flow/client")>();
  return {
    ...real,
    FlowClient: class extends real.FlowClient {
      constructor(opts: ConstructorParameters<typeof real.FlowClient>[0]) {
        super(opts);
        h.clientOpts.push({ ...opts });
      }
    },
  };
});
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => unknown) => void h.after.push(fn),
}));

import { GET, POST } from "@/app/api/webhooks/flowcl/[storeId]/route";
import { linkNeedsCheck, reconcileFlowLinks } from "@/lib/flow/reconcile";
import { FlowApiError } from "@/lib/flow/types";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const NOW = new Date("2026-12-22T17:00:00Z");

const link = (over: FlowRow = {}): FlowRow => ({
  id: "l1",
  store_id: "s1",
  flow_token: "TOK-1",
  payment_id: null,
  register_error: null,
  created_at: "2026-12-21T17:00:00Z",
  updated_at: "2026-12-21T17:00:00Z",
  expires_at: "2026-12-25T17:00:00Z",
  ...over,
});

const PAID = { outcome: "registrado", message: "", paymentId: "p1", orderId: "o1", storeId: "s1", linkId: "l1" };

beforeEach(() => {
  h.confirm.mockReset().mockResolvedValue({ outcome: "sin_pagar", message: "" });
  h.key.mockReset().mockResolvedValue({ sent: true, note: "" });
  h.after.length = 0;
  h.clientOpts.length = 0;
  h.creds = { flowcl_webhook_secret: "s3creto", flowcl_api_key: "ak", flowcl_secret_key: "sk" };
});

describe("qué links se consultan", () => {
  const at = (iso: string, flow_status: number | null = null) => ({ created_at: "2026-12-10T00:00:00Z", expires_at: "2026-12-14T00:00:00Z", updated_at: iso, flow_status });

  it("vigente: en cada vuelta", () => {
    expect(linkNeedsCheck(at("2026-12-13T23:55:00Z"))).toBe(true);
  });
  it("vencido y sin consultar desde entonces: una vez más", () => {
    expect(linkNeedsCheck(at("2026-12-10T00:00:00Z"))).toBe(true);
  });
  it("vencido, y Flow ya lo cerró: nunca más", () => {
    for (const cerrado of [3, 4]) expect(linkNeedsCheck(at("2026-12-15T00:00:01Z", cerrado))).toBe(false);
  });
  it("vencido, pero Flow lo sigue teniendo pendiente: se sigue mirando", () => {
    // Flow tarda días en anularlo: #KP213209 llevaba tres vencido y pendiente.
    expect(linkNeedsCheck(at("2026-12-17T00:00:00Z", 1))).toBe(true);
  });
  it("vencido, y Flow no reconoce la orden: se preguntó una vez y se deja", () => {
    expect(linkNeedsCheck(at("2026-12-15T00:00:01Z"))).toBe(false);
  });
});

describe("reconcileFlowLinks", () => {
  const client = { getStatus: vi.fn() };
  const run = (rows: FlowRow[], over: Partial<Parameters<typeof reconcileFlowLinks>[1]> = {}) => {
    const db = fakeFlowDb({ flowcl_payment_links: rows });
    return { db, promise: reconcileFlowLinks(db.admin, { now: NOW, budgetMs: 60_000, clientFor: async () => client, ...over }) };
  };
  beforeEach(() => client.getStatus.mockReset());

  it("el pagado se registra y manda la clave", async () => {
    h.confirm.mockResolvedValue(PAID);
    const res = await run([link()]).promise;
    expect(h.confirm).toHaveBeenCalledWith("TOK-1", expect.objectContaining({ client }));
    expect(h.key).toHaveBeenCalledWith(expect.anything(), { storeId: "s1", orderId: "o1", paymentId: "p1" });
    expect(res).toMatchObject({ pendientes: 1, consultados: 1, resultados: { registrado: 1 }, claves: 1, errores: [] });
  });

  it("el que ya estaba cargado a mano NO vuelve a mandar la clave", async () => {
    h.confirm.mockResolvedValue({ ...PAID, outcome: "duplicado" });
    await run([link()]).promise;
    expect(h.key).not.toHaveBeenCalled();
  });

  it("mira los que Kapta dejó de ofrecer; deja los que ya tienen pago, motivo o ningún token", async () => {
    await run([
      link({ id: "anulado", flow_token: "A", status: "anulado" }),
      link({ id: "con-pago", flow_token: "B", payment_id: "p" }),
      link({ id: "marcado", flow_token: "C", register_error: "x" }),
      link({ id: "sin-token", flow_token: null }),
      link({ id: "viejo", flow_token: "D", created_at: "2026-06-01T00:00:00Z" }),
    ]).promise;
    expect(h.confirm.mock.calls.map((c) => c[0])).toEqual(["A"]);
  });

  it("un fallo en uno no corta los demás, y el token no sale en el error", async () => {
    h.confirm.mockRejectedValueOnce(new Error("Flow no respondió en 20000 ms (/payment/getStatus)."));
    const res = await run([link(), link({ id: "l2", flow_token: "TOK-2" })]).promise;
    expect(h.confirm).toHaveBeenCalledTimes(2);
    expect(res.errores).toHaveLength(1);
    expect(JSON.stringify(res)).not.toContain("TOK-");
  });

  it("si Flow no reconoce la orden, se anota la consulta para no repetirla siempre", async () => {
    h.confirm.mockRejectedValue(new FlowApiError("Transaction not found", 400, 105));
    const { db, promise } = run([link()]);
    await promise;
    expect(db.tables.flowcl_payment_links![0]).toMatchObject({ last_status: { consulta_error: "Transaction not found" }, payment_id: null, register_error: null });
    expect(db.tables.flowcl_payment_links![0]!.updated_at).not.toBe("2026-12-21T17:00:00Z");
  });

  it("credenciales rechazadas: no se anota como consultado (es configuración nuestra)", async () => {
    h.confirm.mockRejectedValue(new FlowApiError("Invalid signature", 401));
    const { db, promise } = run([link()]);
    expect((await promise).errores).toHaveLength(1);
    expect(db.tables.flowcl_payment_links![0]!.updated_at).toBe("2026-12-21T17:00:00Z");
  });

  it("sin tiempo: lo dice y lo deja para la siguiente", async () => {
    const res = await run([link(), link({ id: "l2" })], { budgetMs: -1 }).promise;
    expect(res).toMatchObject({ pendientes: 2, consultados: 0, sinTiempo: 2 });
  });

  it("?dry=1 pregunta a Flow y no registra ni envía nada", async () => {
    client.getStatus.mockResolvedValueOnce({ status: 2 }).mockResolvedValueOnce({ status: 1 });
    const res = await run([link(), link({ id: "l2" })], { dryRun: true }).promise;
    expect(res.resultados).toEqual({ pagado_dry: 1, sin_pagar: 1 });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.key).not.toHaveBeenCalled();
  });
});

describe("el aviso de Flow", () => {
  const ctx = { params: Promise.resolve({ storeId: "s1" }) };
  const post = (body: string, headers: Record<string, string> = {}, query = "?secret=s3creto") =>
    POST(new NextRequest(`https://kapta.test/api/webhooks/flowcl/s1${query}`, { method: "POST", body, headers }), ctx);
  const FORM = { "content-type": "application/x-www-form-urlencoded" };

  it("lee el token venga como venga", async () => {
    await post("token=ABC", FORM);
    await post("token=ABC", { "content-type": "application/x-www-form-urlencoded; charset=UTF-8" });
    await post("token=ABC", { "content-type": "text/plain" });
    await post('{"token":"ABC"}', { "content-type": "application/json" });
    await post("", FORM, "?secret=s3creto&token=ABC");
    const multipart = new FormData();
    multipart.set("token", "ABC");
    await POST(new NextRequest("https://kapta.test/api/webhooks/flowcl/s1?secret=s3creto", { method: "POST", body: multipart }), ctx);
    expect(h.confirm.mock.calls.map((c) => c[0])).toEqual(Array(6).fill("ABC"));
  });

  it("contesta antes de mandar la clave, y le da a Flow menos de 15 s", async () => {
    h.confirm.mockResolvedValue(PAID);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect((await post("token=ABC", FORM)).status).toBe(200);
    expect(h.key).not.toHaveBeenCalled();
    expect(h.after).toHaveLength(1);
    await h.after[0]!();
    expect(h.key).toHaveBeenCalledWith(expect.anything(), { storeId: "s1", orderId: "o1", paymentId: "p1" });
    expect(h.clientOpts[0]!.timeoutMs).toBeLessThan(15_000);
    expect(JSON.stringify(log.mock.calls)).not.toContain("ABC");
    log.mockRestore();
  });

  it("el aviso repetido no manda la clave otra vez", async () => {
    h.confirm.mockResolvedValue({ ...PAID, outcome: "duplicado" });
    await post("token=ABC", FORM);
    expect(h.after).toHaveLength(0);
  });

  it("cada rechazo se anota con su motivo, sin el secreto ni el token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await post("token=ABC", FORM, "")).status).toBe(401);
    expect((await post("token=ABC", FORM, "?secret=viejo")).status).toBe(401);
    expect((await post("", FORM)).status).toBe(400);
    h.creds = { flowcl_webhook_secret: "s3creto" };
    expect((await post("token=ABC", FORM)).status).toBe(500);
    h.creds = null;
    expect((await post("token=ABC", FORM)).status).toBe(401);
    await GET(new NextRequest("https://kapta.test/api/webhooks/flowcl/s1?secret=s3creto"), ctx);
    const lines = warn.mock.calls.map((c) => String(c[1]));
    expect(lines.map((l) => JSON.parse(l).motivo)).toEqual([
      "sin_secreto",
      "secreto_distinto",
      "sin_token",
      "tienda_sin_credenciales",
      "tienda_desconocida",
      "llego_como_get",
    ]);
    expect(lines.join()).not.toMatch(/s3creto|viejo|ABC/);
    warn.mockRestore();
  });

  it("un fallo contesta 500 para que Flow reintente, sin contar qué falló", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.confirm.mockRejectedValue(new Error("detalle interno"));
    const res = await post("token=ABC", FORM);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("detalle interno");
    error.mockRestore();
  });
});

describe("cableado y documentos", () => {
  it("el cron está en vercel.json, diez veces por hora, y su ruta pide la clave interna", () => {
    const { crons } = JSON.parse(read("vercel.json")) as { crons: { path: string; schedule: string }[] };
    expect(crons.filter((c) => c.path === "/api/cron/flow-reconcile")).toEqual([{ path: "/api/cron/flow-reconcile", schedule: "3,8,13,18,28,33,38,43,53,58 * * * *" }]);
    expect(read("app/api/cron/flow-reconcile/route.ts")).toContain('if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });');
  });

  it("la constancia de Flow subida a mano también suelta la clave", () => {
    const src = read("app/dashboard/pedidos/payment-actions.ts");
    expect(src).toContain("await sendKeyForFlowPayment(admin, { storeId: ctx.storeId, orderId, paymentId: row.id })");
  });

  it("los hechos nuevos tienen nombre en la línea de tiempo", () => {
    const labels = read("components/order-master-shared.tsx");
    const facts = read("lib/order-timeline-fact.ts");
    for (const kind of ["key_not_sent", "flow_payment_held"]) {
      expect(labels).toContain(`  ${kind}: "`);
      expect(facts).toContain(`  ${kind}: consulta(`);
    }
  });

  it("el MOM y DEPLOY lo cuentan", () => {
    const mom = read("docs/mom/master-pedidos-v1.md");
    expect(mom).toContain("**Kapta le pregunta a Flow, no solo espera su aviso (22-12-2026).**");
    expect(mom).toContain("`/api/cron/flow-reconcile`");
    expect(mom).toContain("`flow_payment_held`");
    expect(mom).toContain("`key_not_sent`");
    expect(read("DEPLOY.md")).toContain("### 22-12-2026 · Los pagos con link de Flow se registran solos y sueltan la clave (MOM §12)");
  });
});
