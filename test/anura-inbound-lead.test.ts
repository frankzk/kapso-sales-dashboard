// Las llamadas que entran por Anura, en la ficha del lead (owner, 02-12-2026): la clienta devolvió la llamada a las
// 5:12 pm y nadie contestó; Anura avisó, pero la entrante no se ligaba a ningún lead. Ahora el hecho va al historial
// del lead con ese número y, si nadie contestó, el lead sube a «Atender ahora» con «Te devolvió la llamada».

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/anura-fake-db";
import { anuraWebhookToken } from "@/lib/anura/token";
import { handleAnuraWebhook } from "@/lib/anura/webhook";
import {
  ANURA_MISSED_CALL_BADGE,
  ANURA_MISSED_CALL_HANDOFF,
  inboundLeadNote,
  inboundLeadPhone,
  missedCallHandoffContext,
  pickInboundLeads,
  showsMissedCallBadge,
} from "@/lib/anura/inbound-lead";
import { sortHandoffWithPendingVouchers } from "@/lib/pending-voucher";

const KEY = "clave-de-prueba-no-es-la-real";
const ORG = "0d6f6f3e-7c1b-4b8e-9d5a-1a2b3c4d5e6f";
const AURELA = "4c6522f9-1111-4222-8333-444444444444";
const KENKU = "dcab8bf5-1111-4222-8333-444444444444";
const ADVISOR = "7a7a7a7a-1111-4222-8333-444444444444";
const TOKEN = anuraWebhookToken(ORG, KEY);
const NOW = new Date("2026-12-02T22:12:40.000Z");
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

let db: FakeDb;
type Row = Record<string, any>;
const leads = (): Row[] => db.tables.leads!;
const calls = (): Row[] => db.tables.lead_calls!;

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
    ...over,
  };
}

function send(body: Record<string, unknown>) {
  return handleAnuraWebhook(
    { org: ORG, token: TOKEN, body: JSON.stringify(body) },
    { admin: db.client, key: KEY, now: NOW, defer: () => {} },
  );
}

const entrante = (over: Record<string, unknown> = {}) => ({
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

beforeEach(() => {
  db = createFakeDb({
    anura_calls: [],
    anura_webhook_events: [],
    order_events: [],
    anura_extensions: [{ id: "e1", org_id: ORG, user_id: ADVISOR, extension: "101", active: true }],
    stores: [
      { id: AURELA, org_id: ORG, timezone: "America/Lima" },
      { id: KENKU, org_id: ORG, timezone: "America/Lima" },
    ],
    leads: [lead()],
    lead_calls: [],
  });
});

describe("las piezas", () => {
  it("el número que llamó, en el formato del lead", () => {
    expect(inboundLeadPhone("983349996")).toBe("51983349996");
    expect(inboundLeadPhone("51983349996")).toBe("51983349996");
    expect(inboundLeadPhone("0051983349996")).toBe("51983349996");
    expect(inboundLeadPhone("+51 983 349 996")).toBe("51983349996");
    // Oculto, corto o ya enmascarado: no sirve para buscar.
    for (const raw of ["", null, "anonymous", "12345", "98••••996"]) expect(inboundLeadPhone(raw), String(raw)).toBeNull();
  });

  it("qué leads son de la llamada: los de los últimos 30 días, o el más reciente", () => {
    const now = NOW.getTime();
    const a = { id: "a", store_id: AURELA, last_interaction_at: "2026-12-02T10:00:00.000Z" };
    const k = { id: "k", store_id: KENKU, last_interaction_at: "2026-11-30T10:00:00.000Z" };
    const viejo = { id: "v", store_id: KENKU, last_interaction_at: "2026-08-01T10:00:00.000Z" };
    expect(pickInboundLeads([], now)).toEqual([]);
    expect(pickInboundLeads([a, k], now).map((l) => l.id)).toEqual(["a", "k"]);
    expect(pickInboundLeads([a, viejo], now).map((l) => l.id)).toEqual(["a"]);
    expect(pickInboundLeads([viejo, { ...viejo, id: "v2", last_interaction_at: "2026-09-01T10:00:00.000Z" }], now).map((l) => l.id)).toEqual(["v2"]);
  });

  it("las notas: perdida y contestada, con el número enmascarado", () => {
    expect(inboundLeadNote({ status: "perdida", maskedPhone: "98••••996", extension: "101", billSeconds: 8 }))
      .toBe("Llamada perdida: el 98••••996 llamó a la central (anexo 101) y nadie contestó. Devuélvele la llamada.");
    expect(inboundLeadNote({ status: "contestada", maskedPhone: "98••••996", extension: "101", billSeconds: 80 }))
      .toBe("Llamada entrante del 98••••996 (anexo 101): contestó, 1 min 20 s.");
  });

  it("lo que lee la asesora en «Atender ahora», con la hora de Lima", () => {
    expect(flat(missedCallHandoffContext({ extension: "101", at: NOW.toISOString() })))
      .toBe("Llamó a la central (anexo 101) el mié 2/12 a las 5:12 p. m. y nadie contestó. Devuélvele la llamada.");
  });

  it("la chapa, solo mientras está en «Atender ahora»", () => {
    const now = NOW.getTime();
    const l = { handoff_reason: ANURA_MISSED_CALL_HANDOFF, needs_attention: true, handoff_at: NOW.toISOString() };
    expect(showsMissedCallBadge(l, now)).toBe(true);
    expect(showsMissedCallBadge({ ...l, needs_attention: false }, now)).toBe(false);
    expect(showsMissedCallBadge({ ...l, handoff_reason: "agente_voz" }, now)).toBe(false);
    expect(showsMissedCallBadge({ ...l, handoff_at: "2026-11-30T10:00:00.000Z" }, now)).toBe(false);
    expect(ANURA_MISSED_CALL_BADGE).toBe("Te devolvió la llamada");
  });

  it("«Atender ahora»: primero los comprobantes, luego las llamadas perdidas, luego el resto", () => {
    const rows = [
      { id: "1", handoff_reason: "notify_team" },
      { id: "2", handoff_reason: ANURA_MISSED_CALL_HANDOFF },
      { id: "3", handoff_reason: "notify_team", pending_voucher: { since: "2026-12-02T10:00:00.000Z" } },
      { id: "4", handoff_reason: ANURA_MISSED_CALL_HANDOFF },
    ];
    expect(sortHandoffWithPendingVouchers(rows).map((r) => r.id)).toEqual(["3", "2", "4", "1"]);
  });
});

describe("el aviso de Anura", () => {
  it("perdida: la nota en el historial del lead y el lead a «Atender ahora», sin cambiarle el estado", async () => {
    const r = await send(entrante());
    expect(r).toEqual({ status: 200, body: { ok: true, outcome: "aplicado" } });
    expect(db.tables.anura_calls[0]).toMatchObject({ mode: "entrante", status: "perdida", phone: "98••••996" });

    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({
      lead_id: "lead-aurela",
      store_id: AURELA,
      vendedora: null,
      kind: "system",
      note: "Llamada perdida: el 98••••996 llamó a la central (anexo 101) y nadie contestó. Devuélvele la llamada.",
    });
    const l = leads()[0]!;
    expect(l).toMatchObject({
      status: "no_responde",
      category: "open",
      needs_attention: true,
      handoff_reason: ANURA_MISSED_CALL_HANDOFF,
      handoff_at: NOW.toISOString(),
      last_interaction_at: NOW.toISOString(),
    });
    expect(flat(l.handoff_context)).toContain("anexo 101) el mié 2/12 a las 5:12 p. m.");
    expect(db.tables.anura_webhook_events.at(-1)!.detail).toContain("1 lead a «Atender ahora»");
    // El número entero no queda guardado en ningún lado.
    expect(JSON.stringify(db.tables.anura_calls) + JSON.stringify(db.tables.anura_webhook_events)).not.toContain("983349996");
  });

  it("con START, TALK y END: la nota una sola vez, al terminar", async () => {
    await send(entrante({ event: "START", status: "DIALING", billSeconds: "0" }));
    await send(entrante({ event: "TALK", status: "TALKING", billSeconds: "0" }));
    expect(calls()).toHaveLength(0);
    await send(entrante());
    await send(entrante());
    expect(calls()).toHaveLength(1);
    expect(leads()[0]!.needs_attention).toBe(true);
  });

  it("contestada por una asesora: solo la nota, a su nombre, sin «Atender ahora»", async () => {
    await send(entrante({ billSeconds: "80", answerExtension: "101" }));
    expect(db.tables.anura_calls[0]).toMatchObject({ status: "contestada" });
    expect(calls()[0]).toMatchObject({ vendedora: ADVISOR, note: "Llamada entrante del 98••••996 (anexo 101): contestó, 1 min 20 s." });
    expect(leads()[0]).toMatchObject({ needs_attention: false, handoff_reason: null });
  });

  it("sin lead con ese número: nada en Leads, y la bitácora lo dice", async () => {
    await send(entrante({ calling: "912345678" }));
    expect(calls()).toHaveLength(0);
    expect(db.tables.anura_webhook_events.at(-1)!.detail).toContain("sin lead con ese número");
  });

  it("el lead que espera la validación de su Yape conserva su motivo: solo la nota", async () => {
    leads()[0] = lead({ status: "yape_por_verificar", category: "hot", needs_attention: true, handoff_reason: "yape" });
    await send(entrante());
    expect(calls()).toHaveLength(1);
    expect(leads()[0]).toMatchObject({ handoff_reason: "yape", status: "yape_por_verificar" });
  });

  it("la central es de las dos tiendas: el lead reciente de cada una", async () => {
    leads().push(lead({ id: "lead-kenku", store_id: KENKU, last_interaction_at: "2026-11-29T10:00:00.000Z" }));
    await send(entrante());
    expect(calls().map((c) => c.lead_id).sort()).toEqual(["lead-aurela", "lead-kenku"]);
  });

  it("solo leads de la organización del aviso", async () => {
    db.tables.stores = [{ id: "otra", org_id: "11111111-2222-4333-8444-555555555555", timezone: "America/Lima" }];
    await send(entrante());
    expect(calls()).toHaveLength(0);
  });
});

describe("la pantalla y el MOM", () => {
  it("la fila lleva la chapa y la ficha el título", () => {
    // Desde el 08-12-2026 la chapa dice a quién buscaba (lib/lead-callback.ts); la regla roja es la misma.
    expect(read("components/leads.tsx")).toContain("const cb = callbackBadge(lead, {");
    expect(read("components/leads-drawer.tsx")).toContain("ANURA_MISSED_CALL_TITLE");
  });

  it("«Atender ahora» ordena igual sin comprobantes", () => {
    expect(read("lib/leads-access.ts")).toContain("if (!index || !index.size) return sortHandoffWithPendingVouchers(handoffs);");
  });

  it("el MOM documenta la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("Las llamadas que entran, en la ficha del lead (owner, 02-12-2026)");
    expect(mom).toContain("«Te devolvió la llamada»");
    expect(mom).toContain("`recordInboundOnLead`");
  });
});
