import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ANURA_OUTGOING_MODES, anuraReachedHistory } from "@/lib/anura/events";
import { anuraPhoneBusyText, anuraPhoneCallContextLine, anuraPhoneCallIsFor } from "@/lib/anura/phone-ui";
import { anuraEndedFollowUp } from "@/lib/anura/ui";
import { recordAnuraLeadFact, type AnuraCallRow } from "@/lib/anura/calls";

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

function row(over: Partial<AnuraCallRow> = {}): AnuraCallRow {
  return {
    id: "c1",
    org_id: "o1",
    store_id: "s1",
    order_id: null,
    user_id: "u1",
    mode: "lead",
    direction: "out",
    extension: "102",
    phone: "987654321",
    status: "contestada",
    status_rank: 100,
    anura_call_id: "cdr",
    anura_status: "ANSWER",
    bill_seconds: 80,
    answer_extension: null,
    was_recorded: true,
    failure_reason: null,
    closed_by_timeout: false,
    recording_status: "pendiente",
    recording_path: null,
    recording_expires_at: null,
    recording_attempts: 0,
    requested_at: "2026-12-01T15:00:00Z",
    started_at: null,
    answered_at: null,
    ended_at: "2026-12-01T15:02:00Z",
    last_event_at: null,
    ...over,
  };
}

describe("«Llamar con Anura» desde Leads", () => {
  it("las salientes de Kapta incluyen las del lead (una viva por persona y por línea)", () => {
    expect([...ANURA_OUTGOING_MODES]).toEqual(["pedido", "prueba", "lead"]);
    const sql = read("db", "migrations", "0361_anura_lead_calls.sql");
    expect(sql).toContain("add column if not exists lead_id uuid references public.leads(id) on delete cascade");
    // Los dos índices de llamada viva cuentan también las de leads.
    expect(sql.match(/array\['pedido'::text, 'prueba'::text, 'lead'::text\]\) and/g)?.length).toBe(2);
    expect(sql).toContain("(mode = 'lead') and (lead_id is not null) and (store_id is not null) and (order_id is null)");
  });

  it("el teléfono reconoce la llamada de ESE lead", () => {
    const meta = { origin: "lead" as const, orderId: null, leadId: "L1" };
    expect(anuraPhoneCallIsFor(meta, { origin: "lead", leadId: "L1" })).toBe(true);
    expect(anuraPhoneCallIsFor(meta, { origin: "lead", leadId: "L2" })).toBe(false);
    expect(anuraPhoneCallIsFor(meta, { origin: "pedido", orderId: "L1" })).toBe(false);
  });

  it("la tarjeta global y el aviso de ocupado nombran el lead", () => {
    const meta = { origin: "lead" as const, orderId: null, leadId: "L1", orderLabel: "Ana", storeLabel: "Aurela" };
    expect(anuraPhoneCallContextLine(meta)).toBe("Lead Ana · Aurela");
    expect(anuraPhoneBusyText(meta)).toContain("la llamada del lead Ana");
  });

  it("al terminar con aviso de Anura queda en el historial del lead", () => {
    expect(anuraReachedHistory(row())).toBe(true);
    expect(anuraReachedHistory(row({ closed_by_timeout: true }))).toBe(false);
    expect(anuraEndedFollowUp({ mode: "lead", orderId: null, inHistory: true }, "")).toEqual({ inHistory: true, otherOrderId: null });
  });

  it("el hecho va a lead_calls como `system`, con la nota de siempre y sin el número entero", async () => {
    const inserts: Record<string, unknown>[] = [];
    const admin = {
      from(table: string) {
        if (table === "anura_calls") {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { lead_id: "L1" }, error: null }) }) }),
          };
        }
        expect(table).toBe("lead_calls");
        return {
          insert: async (r: Record<string, unknown>) => {
            inserts.push(r);
            return { error: null };
          },
        };
      },
    };
    expect(await recordAnuraLeadFact(admin as never, row())).toBeNull();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ lead_id: "L1", store_id: "s1", vendedora: "u1", kind: "system", occurred_at: "2026-12-01T15:02:00Z" });
    expect(String(inserts[0]?.note)).toMatch(/^Llamada con Anura .*\(anexo 102\): contestó/);
    expect(String(inserts[0]?.note)).not.toContain("987654321");
    // Ni de un pedido ni viva: nada.
    expect(await recordAnuraLeadFact(admin as never, row({ mode: "pedido" }))).toBeNull();
    expect(await recordAnuraLeadFact(admin as never, row({ status: "en_curso", status_rank: 20 }))).toBeNull();
    expect(inserts).toHaveLength(1);
  });

  it("quien ve el lead llama sin `master.edit`; el webhook manda el hecho al lead", () => {
    const server = read("lib", "anura", "server.ts");
    const forLead = server.slice(server.indexOf("export async function startAnuraCallForLead"), server.indexOf("export async function anuraPhoneForLead"));
    expect(forLead).not.toContain("master.edit");
    expect(forLead).toContain('mode: "lead"');
    expect(server).toContain("const routing = await getLeadRoutingScope([row.store_id], leadId);");
    expect(read("lib", "anura", "webhook.ts")).toContain("recordAnuraLeadFact(admin, updated, now)");
  });

  it("el cajón de Leads: «Llamar con Anura» arriba, sin el QR", () => {
    const drawer = read("components", "leads-drawer.tsx");
    expect(drawer).toContain("<AnuraCallButton");
    expect(drawer).toContain("leadId={lead.id}");
    expect(drawer).not.toContain("CallQr");
    expect(drawer).toContain('data-lead-section="resultado"');
  });
});
