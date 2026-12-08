// «Devolvieron la llamada» (owner, 08-12-2026): cuando la clienta devuelve la llamada a la central y nadie contesta,
// el lead guarda a quién buscaba (la última asesora que la llamó), cuándo y cuántas veces; la fila se lo dice a esa
// asesora («Te devolvió la llamada») y a las demás («Devolvió la llamada a Grace»); la pestaña «Devolvieron la
// llamada» los junta 7 días, y el contacto de WhatsApp gana la etiqueta `devolvio_llamada` en Kapso.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/anura-fake-db";
import { anuraWebhookToken } from "@/lib/anura/token";
import { handleAnuraWebhook } from "@/lib/anura/webhook";
import { encrypt, generateEncryptionKey } from "@/lib/crypto";
import { addKapsoContactTag } from "@/lib/kapso";
import { leadMembership } from "@/lib/leads-local-update";
import { LEAD_VIEWS } from "@/lib/leads-access";
import type { LeadRow } from "@/lib/types";
import {
  LEAD_CALLBACK_DAYS,
  LEAD_CALLBACK_KAPSO_TAG,
  callbackBadge,
  callbackHolders,
  inCallbackView,
  myPendingCallbacks,
  pickCallbackAdvisor,
  withContactTag,
} from "@/lib/lead-callback";

const KEY = generateEncryptionKey();
const ORG = "0d6f6f3e-7c1b-4b8e-9d5a-1a2b3c4d5e6f";
const AURELA = "4c6522f9-1111-4222-8333-444444444444";
const ANEXO_101 = "7a7a7a7a-1111-4222-8333-444444444444";
const GRACE = "9b9b9b9b-1111-4222-8333-444444444444";
const ANA = "8c8c8c8c-1111-4222-8333-444444444444";
const WA_NUMBER = "1010101010";
const TOKEN = anuraWebhookToken(ORG, KEY);
const NOW = new Date("2026-12-02T22:12:40.000Z");
const NOW_MS = NOW.getTime();
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

let db: FakeDb;
type Row = Record<string, any>;
const leadRow = (): Row => db.tables.leads![0]!;

function lead(over: Record<string, unknown> = {}) {
  return {
    id: "lead-aurela",
    store_id: AURELA,
    phone: "51983349996",
    status: "no_responde",
    category: "open",
    needs_attention: false,
    handoff_reason: null,
    handoff_context: null,
    handoff_at: null,
    last_interaction_at: "2026-12-02T17:16:45.000Z",
    wa_phone_number_id: null,
    callback_at: null,
    callback_user_id: null,
    callback_count: 0,
    ...over,
  };
}

const perdida = (over: Record<string, unknown> = {}) => ({
  callId: "178491804",
  event: "END",
  direction: "IN",
  status: "ANSWER",
  billSeconds: "8",
  answerExtension: "",
  accountExtension: "101",
  calling: "983349996",
  called: "014445566",
  custom1: "",
  ...over,
});

/** La llamada que Grace le hizo desde Kapta con Anura a las 12:06 pm. */
const graceCall = (over: Record<string, unknown> = {}) => ({
  id: "out-grace",
  org_id: ORG,
  mode: "lead",
  direction: "out",
  lead_id: "lead-aurela",
  store_id: AURELA,
  user_id: GRACE,
  status: "no_contesta",
  status_rank: 100,
  anura_call_id: "170000001",
  requested_at: "2026-12-02T17:06:00.000Z",
  ...over,
});

function send(body: Record<string, unknown>, deps: { fetchImpl?: typeof fetch; defer?: (w: () => Promise<unknown>) => void } = { defer: () => {} }) {
  return handleAnuraWebhook({ org: ORG, token: TOKEN, body: JSON.stringify(body) }, { admin: db.client, key: KEY, now: NOW, ...deps });
}

beforeEach(() => {
  db = createFakeDb({
    anura_calls: [],
    anura_webhook_events: [],
    order_events: [],
    anura_extensions: [{ id: "e1", org_id: ORG, user_id: ANEXO_101, extension: "101", active: true }],
    stores: [{ id: AURELA, org_id: ORG, timezone: "America/Lima", kapso_api_key_enc: encrypt("kapso-de-prueba", KEY) }],
    leads: [lead()],
    lead_calls: [],
  });
});

describe("a quién devolvía la llamada", () => {
  it("la última llamada de Anura de una asesora antes de la entrante; si no, la última del historial", () => {
    const at = "2026-12-02T22:12:00.000Z";
    expect(
      pickCallbackAdvisor({
        at,
        anura: [
          { user_id: ANA, requested_at: "2026-12-01T10:00:00.000Z" },
          { user_id: GRACE, requested_at: "2026-12-02T17:06:00.000Z" },
          // Después de la entrante: no cuenta.
          { user_id: ANA, requested_at: "2026-12-02T22:30:00.000Z" },
        ],
        calls: [{ vendedora: ANA, occurred_at: "2026-12-02T20:00:00.000Z" }],
      }),
    ).toBe(GRACE);
    expect(pickCallbackAdvisor({ at, anura: [], calls: [{ vendedora: ANA, occurred_at: "2026-12-02T20:00:00.000Z" }] })).toBe(ANA);
    expect(pickCallbackAdvisor({ at, anura: [{ user_id: null, requested_at: "2026-12-02T20:00:00.000Z" }], calls: [] })).toBeNull();
  });
});

describe("la chapa de la fila, según quién mira", () => {
  const pendiente = {
    callback_at: "2026-12-02T22:12:00.000Z",
    callback_user_id: GRACE,
    callback_count: 1,
    handoff_reason: "llamada_perdida",
    needs_attention: true,
    handoff_at: "2026-12-02T22:12:40.000Z",
  };
  const names = { [GRACE]: "Grace Huamán" };

  it("a Grace, «Te devolvió la llamada»; a las demás, a quién", () => {
    expect(callbackBadge(pendiente, { nowMs: NOW_MS, currentUserId: GRACE, names })).toMatchObject({ label: "Te devolvió la llamada", mine: true, pending: true });
    const other = callbackBadge(pendiente, { nowMs: NOW_MS, currentUserId: ANA, names, context: "Llamó a la central." });
    expect(other).toMatchObject({ label: "Devolvió la llamada a Grace", mine: false, pending: true });
    expect(other!.title).toBe("Llamó a la central. Buscaba a Grace Huamán: fue la última que la llamó.");
  });

  it("sin asesora conocida no nombra a nadie, y dice cuántas veces", () => {
    expect(callbackBadge({ ...pendiente, callback_user_id: null, callback_count: 3 }, { nowMs: NOW_MS, currentUserId: ANA, names })!.label).toBe(
      "Devolvió la llamada (3 veces)",
    );
  });

  it("ya atendido: fuera de la pestaña no sale; en la pestaña sale gris, 7 días", () => {
    const atendido = { ...pendiente, needs_attention: false };
    expect(callbackBadge(atendido, { nowMs: NOW_MS, currentUserId: GRACE, names })).toBeNull();
    expect(callbackBadge(atendido, { nowMs: NOW_MS, currentUserId: GRACE, names, inView: true })).toMatchObject({ pending: false, mine: true });
    const later = NOW_MS + (LEAD_CALLBACK_DAYS + 1) * 86_400_000;
    expect(callbackBadge(atendido, { nowMs: later, currentUserId: GRACE, names, inView: true })).toBeNull();
    expect(inCallbackView(atendido, later)).toBe(false);
  });

  it("los nombres a resolver y los avisos de cada asesora", () => {
    expect(callbackHolders([pendiente, { ...pendiente, callback_user_id: ANA }, { callback_at: null, callback_user_id: GRACE }], NOW_MS).sort()).toEqual(
      [ANA, GRACE].sort(),
    );
    const rows = [{ id: "a", ...pendiente }, { id: "b", ...pendiente, callback_user_id: ANA }, { id: "c", ...pendiente, needs_attention: false }];
    expect(myPendingCallbacks(rows, GRACE, NOW_MS).map((r) => r.id)).toEqual(["a"]);
    expect(myPendingCallbacks(rows, null, NOW_MS)).toEqual([]);
  });

  it("la pestaña cuenta en la reconciliación local", () => {
    const row = { ...lead(), ...pendiente, needs_attention: false } as unknown as LeadRow;
    expect(leadMembership(row, NOW_MS).devolvieron).toBe(1);
    expect(leadMembership({ ...row, callback_at: null } as LeadRow, NOW_MS).devolvieron).toBe(0);
    expect(LEAD_VIEWS.map((v) => v.key)).toContain("devolvieron");
  });
});

describe("el aviso de Anura guarda la devolución", () => {
  it("perdida: cuándo, a quién (la última que la llamó con Anura) y cuántas veces", async () => {
    db.tables.anura_calls!.push(graceCall());
    db.tables.lead_calls!.push({ id: "c0", lead_id: "lead-aurela", store_id: AURELA, vendedora: ANA, kind: "call", occurred_at: "2026-12-01T15:00:00.000Z" });
    await send(perdida());
    expect(leadRow()).toMatchObject({
      callback_at: NOW.toISOString(),
      callback_user_id: GRACE,
      callback_count: 1,
      needs_attention: true,
      handoff_reason: "llamada_perdida",
      status: "no_responde",
    });
    expect(db.tables.anura_webhook_events!.at(-1)!.detail).toContain("devolvió la llamada (1 con asesora)");
  });

  it("sin llamada de Anura, la última llamada registrada en su historial", async () => {
    db.tables.lead_calls!.push({ id: "c0", lead_id: "lead-aurela", store_id: AURELA, vendedora: ANA, kind: "call", occurred_at: "2026-12-01T15:00:00.000Z" });
    await send(perdida());
    expect(leadRow().callback_user_id).toBe(ANA);
  });

  it("otra vez: la cuenta sube", async () => {
    db.tables.leads![0] = lead({ callback_at: "2026-12-01T10:00:00.000Z", callback_count: 2, callback_user_id: GRACE });
    await send(perdida());
    expect(leadRow()).toMatchObject({ callback_count: 3, callback_at: NOW.toISOString() });
  });

  it("contestada: no es una devolución perdida", async () => {
    await send(perdida({ billSeconds: "80", answerExtension: "101" }));
    expect(leadRow()).toMatchObject({ callback_at: null, callback_count: 0 });
  });

  it("el lead que espera su Yape conserva su motivo, pero la devolución queda", async () => {
    db.tables.leads![0] = lead({ status: "yape_por_verificar", category: "hot", needs_attention: true, handoff_reason: "yape" });
    db.tables.anura_calls!.push(graceCall());
    await send(perdida());
    expect(leadRow()).toMatchObject({ handoff_reason: "yape", callback_user_id: GRACE, callback_count: 1 });
  });
});

describe("la etiqueta en Kapso", () => {
  function kapso(contact: unknown, opts: { getStatus?: number; patchStatus?: number } = {}) {
    const calls: { method: string; url: string; body: any }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const method = String(init.method);
      calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null });
      const status = method === "GET" ? opts.getStatus ?? 200 : opts.patchStatus ?? 200;
      const body = method === "GET" ? contact : { ok: true };
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }

  it("lee el contacto y agrega la etiqueta sin borrar las que tenía", async () => {
    db.tables.leads![0] = lead({ wa_phone_number_id: WA_NUMBER });
    const k = kapso({ data: { wa_id: "51983349996", metadata: { tags: ["vip"], origen: "anuncio" } } });
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const r = await send(perdida(), { fetchImpl: k.fetchImpl });
    log.mockRestore();
    expect(r.status).toBe(200);
    expect(k.calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(k.calls[0]!.url).toBe(`https://api.kapso.ai/meta/whatsapp/v24.0/${WA_NUMBER}/contacts/51983349996`);
    expect(k.calls[1]!.body).toEqual({ metadata: { tags: ["vip", LEAD_CALLBACK_KAPSO_TAG], origen: "anuncio" } });
    expect(db.tables.anura_webhook_events!.at(-1)!.detail).toContain("etiqueta Kapso en cola (1)");
  });

  it("si ya la tiene, no escribe", async () => {
    db.tables.leads![0] = lead({ wa_phone_number_id: WA_NUMBER });
    const k = kapso({ metadata: { tags: "vip, devolvio_llamada" } });
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await send(perdida(), { fetchImpl: k.fetchImpl });
    log.mockRestore();
    expect(k.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("si Kapso falla, el lead ya quedó marcado y Anura recibe 200", async () => {
    db.tables.leads![0] = lead({ wa_phone_number_id: WA_NUMBER });
    const k = kapso({ error: "not found" }, { getStatus: 404 });
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const r = await send(perdida(), { fetchImpl: k.fetchImpl });
    log.mockRestore();
    expect(r).toEqual({ status: 200, body: { ok: true, outcome: "aplicado" } });
    expect(leadRow()).toMatchObject({ needs_attention: true, callback_count: 1 });
    expect(k.calls).toHaveLength(1);
  });

  it("sin número de WhatsApp de la tienda en el lead, no se llama a Kapso", async () => {
    const k = kapso({});
    await send(perdida(), { fetchImpl: k.fetchImpl });
    expect(k.calls).toHaveLength(0);
  });

  it("después de responder, nunca antes", async () => {
    db.tables.leads![0] = lead({ wa_phone_number_id: WA_NUMBER });
    const k = kapso({});
    const deferred: (() => Promise<unknown>)[] = [];
    await send(perdida(), { fetchImpl: k.fetchImpl, defer: (w) => deferred.push(w) });
    expect(k.calls).toHaveLength(0);
    expect(deferred).toHaveLength(1);
  });

  it("las piezas: unir etiquetas y el pedido con tope de tiempo", async () => {
    expect(withContactTag(null, "x")).toEqual({ changed: true, metadata: { tags: ["x"] } });
    expect(withContactTag({ tags: ["X"] }, "x").changed).toBe(false);
    const slow = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(Object.assign(new Error("t"), { name: "TimeoutError" })))),
    ) as unknown as typeof fetch;
    expect(await addKapsoContactTag({ apiKey: "k", fetchImpl: slow }, WA_NUMBER, "51983349996", "x", 20)).toEqual({
      ok: false,
      error: "Kapso no respondió a tiempo",
    });
    expect(await addKapsoContactTag({ apiKey: "k" }, WA_NUMBER, "", "x")).toEqual({ ok: false, error: "sin número" });
  });
});

describe("la pantalla, la base y el MOM", () => {
  it("la migración agrega las columnas, el índice y rellena desde el historial", () => {
    const sql = flat(read("db/migrations/0372_lead_callbacks.sql"));
    expect(sql).toContain("alter table leads add column if not exists callback_at timestamptz;");
    expect(sql).toContain("alter table leads add column if not exists callback_user_id uuid references auth.users(id) on delete set null;");
    expect(sql).toContain("alter table leads add column if not exists callback_count integer not null default 0;");
    expect(sql).toContain("create index if not exists leads_callback_idx on leads (store_id, callback_at desc) where callback_at is not null;");
    expect(sql).toContain("note like 'Llamada perdida:%'");
  });

  it("Leads: la pestaña sin reparto y el aviso flotante a la asesora", () => {
    const access = read("lib/leads-access.ts");
    expect(access).toContain('view === "ganados" || view === "perdidos" || view === "devolvieron"');
    expect(access).toContain('.gte("callback_at", callbackSinceIso(Date.now()))');
    expect(read("components/leads.tsx")).toContain('{ key: "devolvieron", label: "Devolvieron la llamada" }');
    expect(read("app/dashboard/leads/actions.ts")).toContain('.eq("callback_user_id", userId)');
    expect(read("components/callback-return-stack.tsx")).toContain("Te devolvió la llamada");
  });

  it("el MOM documenta la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**«Devolvieron la llamada» (owner, 08-12-2026).**");
    expect(mom).toContain("`devolvio_llamada`");
    expect(mom).toContain("`callback_user_id`");
  });
});
