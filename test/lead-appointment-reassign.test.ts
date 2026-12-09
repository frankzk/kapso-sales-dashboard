// «Reasignar cita» (owner, 28-11-2026; 0359, MOM «Bloques por asesora»):
// coordinación pasa la cita de un lead a otra asesora o la suelta.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appointmentLockMessage,
  cleanReassignReason,
  limaWhen,
  reassignErrorMessage,
  reassignNote,
} from "@/lib/lead-appointment-reassign";
import { callbackReturnsFor } from "@/lib/callback-returns";
import { FUNCTIONAL_ROLES, permissionsFor } from "@/lib/permissions";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
// 28-11-2026 09:53 en Lima.
const NOW = Date.parse("2026-11-28T14:53:00.000Z");

describe("aviso de la cita ajena", () => {
  it("dice con quién, cuándo es la cita y cuándo se suelta sola (caso del 28-11-2026)", () => {
    const msg = appointmentLockMessage({ holderName: "Jessica", releasesAt: "2026-12-02T20:12:00.000Z", byReply: false, canReassign: false, nowMs: NOW });
    expect(msg).toBe("Este lead tiene una cita con Jessica el 2 dic a las 13:12. Se suelta sola el 2 dic a las 15:12, o 10 minutos después de que la clienta escriba. Si no puede esperar, pide a coordinación que la reasigne.");
  });
  it("tras un mensaje de la clienta, es de quien agendó por 10 minutos", () => {
    const msg = appointmentLockMessage({ holderName: "Jessica", releasesAt: "2026-11-28T14:59:38.000Z", byReply: true, canReassign: false, nowMs: NOW });
    expect(msg).toContain("es suyo hasta hoy a las 9:59");
  });
  it("a quien puede reasignar le dice que puede, y a las demás a quién pedírselo", () => {
    const base = { holderName: "Jessica", releasesAt: "2026-11-29T15:00:00.000Z", byReply: false, nowMs: NOW };
    expect(appointmentLockMessage({ ...base, canReassign: true })).toContain("«Reasignar cita»");
    expect(appointmentLockMessage({ ...base, canReassign: false })).toContain("pide a coordinación");
    expect(appointmentLockMessage({ ...base, canReassign: false })).toContain("mañana a las 10:00");
  });
  it("sin hora conocida no inventa una", () => {
    expect(appointmentLockMessage({ holderName: null, releasesAt: null, byReply: false, canReassign: false, nowMs: NOW }))
      .toBe("Este lead tiene una cita vigente con otra asesora. Si no puede esperar, pide a coordinación que la reasigne.");
  });
  it("las horas son de Lima", () => {
    expect(limaWhen("2026-11-28T23:30:00.000Z", NOW)).toBe("hoy a las 18:30");
    expect(limaWhen("2026-11-29T05:30:00.000Z", NOW)).toBe("mañana a las 0:30");
  });
});

describe("historial y errores", () => {
  it("la línea del historial nombra la cita, de quién, a quién, quién y por qué", () => {
    expect(reassignNote({ followupAt: "2026-12-02T18:12:00.000Z", fromName: "Jessica", toName: "Ross", actorName: "Frank", reason: "no vino", nowMs: NOW }))
      .toBe("Cita (2 dic a las 13:12) reasignada de Jessica a Ross por Frank · no vino");
    expect(reassignNote({ followupAt: "2026-12-02T18:12:00.000Z", fromName: "Jessica", toName: null, actorName: null, nowMs: NOW }))
      .toBe("Cita (2 dic a las 13:12) de Jessica soltada por coordinación: la toma quien le toque");
  });
  it("el motivo es opcional, una línea y con tope", () => {
    expect(cleanReassignReason("  no\n vino  ")).toBe("no vino");
    expect(cleanReassignReason("   ")).toBeNull();
    expect(cleanReassignReason("x".repeat(300))).toHaveLength(200);
  });
  it("cada motivo de la base tiene su frase", () => {
    for (const r of ["store", "sin_cita", "vencida", "misma", "destino"]) expect(reassignErrorMessage(r)).not.toContain("Intenta nuevamente");
    expect(reassignErrorMessage("otra")).toContain("Intenta nuevamente");
  });
});

describe("permiso", () => {
  it("viene con dueño, admin y Supervisión; no con la asesora", () => {
    expect(permissionsFor(["owner"]).has("leads.reassign")).toBe(true);
    expect(permissionsFor(["admin"]).has("leads.reassign")).toBe(true);
    expect(permissionsFor(["vendedora"], [], ["supervision"]).has("leads.reassign")).toBe(true);
    expect(permissionsFor(["vendedora"], [], ["asesora"]).has("leads.reassign")).toBe(false);
    expect(permissionsFor(["vendedora"]).has("leads.reassign")).toBe(false);
    expect(FUNCTIONAL_ROLES.find((r) => r.role === "supervision")?.permissions).toContain("leads.reassign");
  });
});

describe("«Tu cliente respondió» sigue a la asesora nueva", () => {
  const ME = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const STORE = "33333333-3333-4333-8333-333333333333";
  const followup = "2026-12-02T18:12:00.000Z";
  const lead: import("@/lib/callback-returns").CallbackReturnLeadRow = {
    id: "lead-1", store_id: STORE, name: "Cliente", phone: "51999999999", status: "nuevo",
    last_inbound_at: "2026-11-28T14:50:00.000Z", next_followup_at: followup, claimed_by: null, claimed_at: null,
    appointment_holder: ME, appointment_holder_for: followup, appointment_holder_since: "2026-11-28T14:40:00.000Z",
  };
  const call = { id: "c1", lead_id: "lead-1", vendedora: OTHER, occurred_at: "2026-11-25T23:12:00.000Z", next_followup_at: followup };
  const run = (l: import("@/lib/callback-returns").CallbackReturnLeadRow, userId: string) => callbackReturnsFor({ userId, leads: [l], calls: [call], nowMs: NOW, routedStores: new Set([STORE]) });

  it("avisa a la nueva dueña y no a la que agendó", () => {
    expect(run(lead, ME)).toHaveLength(1);
    expect(run(lead, OTHER)).toEqual([]);
  });
  it("un mensaje anterior a la reasignación no cuenta", () => {
    expect(run({ ...lead, last_inbound_at: "2026-11-28T14:30:00.000Z" }, ME)).toEqual([]);
  });
  it("si se agendó otra fecha, manda la llamada nueva", () => {
    expect(run({ ...lead, appointment_holder_for: "2026-11-30T15:00:00.000Z" }, OTHER)).toHaveLength(1);
  });
  it("soltada, no avisa a nadie", () => {
    expect(run({ ...lead, appointment_holder: null }, ME)).toEqual([]);
    expect(run({ ...lead, appointment_holder: null }, OTHER)).toEqual([]);
  });
});

const mocks = vi.hoisted(() => ({ claims: vi.fn(), visible: vi.fn(), rpc: vi.fn(), from: vi.fn(), perm: vi.fn(), names: vi.fn(), name: vi.fn() }));
vi.mock("@/lib/db", () => ({
  createServerSupabase: async () => ({
    auth: { getClaims: mocks.claims },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.visible }) }) }),
  }),
  createAdminSupabase: () => ({
    rpc: mocks.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.from }) }) }),
  }),
}));
vi.mock("@/lib/permissions-access", () => ({ hasOrgPermission: mocks.perm }));
vi.mock("@/lib/agent-names", () => ({ resolveAgentNames: mocks.names, resolveAgentName: mocks.name }));

const LEAD = "00000000-0000-0000-0000-000000000001";
const ROSS = "00000000-0000-0000-0000-000000000002";
const JESSICA = "00000000-0000-0000-0000-000000000003";

describe("acción de reasignar (servidor)", () => {
  // Los avisos dicen «hoy», «mañana» o la fecha según el día en que corren:
  // se fija el reloj en NOW (28-11) para que la prueba no venza el 1-12.
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    mocks.claims.mockResolvedValue({ data: { claims: { sub: "coordinadora" } } });
    mocks.visible.mockResolvedValue({ data: { id: LEAD, store_id: "store", next_followup_at: "2026-12-02T18:12:00.000Z" } });
    mocks.from.mockResolvedValue({ data: { org_id: "org" } });
    mocks.perm.mockResolvedValue(true);
    mocks.names.mockResolvedValue({ [ROSS]: "Ross", [JESSICA]: "Jessica", coordinadora: "Frank" });
    mocks.name.mockResolvedValue("Ross");
    mocks.rpc.mockImplementation(async (fn: string) =>
      fn === "lead_appointment_booking"
        ? { data: [{ owner: JESSICA, booked_at: "2026-11-25T23:12:00.000Z", reassigned: false }] }
        : { data: { ok: true, from: JESSICA, to: ROSS } });
  });

  it("usa la sesión firmada y deja la línea del historial con nombres", async () => {
    const { reassignLeadAppointment } = await import("@/app/dashboard/leads/reassign-actions");
    const r = await reassignLeadAppointment(LEAD, ROSS, "no vino");
    expect(r).toEqual({ ok: true, message: "Listo: la cita ahora es de Ross. Le aparece en su cola." });
    expect(mocks.perm).toHaveBeenCalledWith("org", "leads.reassign");
    expect(mocks.rpc).toHaveBeenLastCalledWith("reassign_lead_appointment", {
      p_actor: "coordinadora", p_lead: LEAD, p_to: ROSS, p_reason: "no vino",
      p_note: "Cita (2 dic a las 13:12) reasignada de Jessica a Ross por Frank · no vino",
    });
  });
  it("sin el permiso no llama a la base", async () => {
    mocks.perm.mockResolvedValueOnce(false);
    const { reassignLeadAppointment } = await import("@/app/dashboard/leads/reassign-actions");
    const r = await reassignLeadAppointment(LEAD, ROSS, null);
    expect(r.ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalledWith("reassign_lead_appointment", expect.anything());
  });
  it("sin sesión o con ids raros, nada", async () => {
    const { reassignLeadAppointment } = await import("@/app/dashboard/leads/reassign-actions");
    expect((await reassignLeadAppointment("x", ROSS)).ok).toBe(false);
    expect((await reassignLeadAppointment(LEAD, "x")).ok).toBe(false);
    mocks.claims.mockResolvedValueOnce({ data: null });
    expect((await reassignLeadAppointment(LEAD, ROSS)).ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("traduce lo que dice la base", async () => {
    mocks.rpc.mockImplementation(async (fn: string) =>
      fn === "lead_appointment_booking" ? { data: [{ owner: JESSICA, booked_at: null, reassigned: false }] } : { data: { ok: false, reason: "vencida" } });
    const { reassignLeadAppointment } = await import("@/app/dashboard/leads/reassign-actions");
    expect(await reassignLeadAppointment(LEAD, ROSS)).toEqual({ ok: false, error: reassignErrorMessage("vencida") });
  });
  it("soltar manda null como asesora", async () => {
    const { reassignLeadAppointment } = await import("@/app/dashboard/leads/reassign-actions");
    const r = await reassignLeadAppointment(LEAD, null);
    expect(r.ok && r.message).toContain("quedó suelta");
    expect(mocks.rpc).toHaveBeenLastCalledWith("reassign_lead_appointment", expect.objectContaining({ p_to: null, p_reason: null }));
  });
});

describe("toma puntual: ofrece reasignar solo a quien puede", () => {
  // Los avisos dicen «hoy», «mañana» o la fecha según el día en que corren:
  // se fija el reloj en NOW (28-11) para que la prueba no venza el 1-12.
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    mocks.claims.mockResolvedValue({ data: { claims: { sub: "coordinadora" } } });
    mocks.visible.mockResolvedValue({ data: { id: LEAD } });
    mocks.from.mockResolvedValue({ data: { store_id: "store", org_id: "org" } });
    mocks.name.mockResolvedValue("Jessica");
    mocks.rpc.mockResolvedValue({ data: { ok: false, reason: "appointment", holder: JESSICA, releasesAt: "2026-12-02T20:12:00.000Z", byReply: false } });
  });
  it("con el permiso, el aviso trae el botón", async () => {
    mocks.perm.mockResolvedValue(true);
    const { takeLeadManually } = await import("@/app/dashboard/leads/manual-take-actions");
    const r = await takeLeadManually(LEAD, "busqueda", true);
    expect(r.reassign).toEqual({ leadId: LEAD, holderName: "Jessica" });
    expect(r.error).toContain("«Reasignar cita»");
  });
  it("sin el permiso, solo el aviso", async () => {
    mocks.perm.mockResolvedValue(false);
    const { takeLeadManually } = await import("@/app/dashboard/leads/manual-take-actions");
    const r = await takeLeadManually(LEAD, "busqueda", true);
    expect(r.reassign).toBeUndefined();
    expect(r.error).toContain("Se suelta sola el 2 dic a las 15:12");
  });
});

describe("la base y la especificación", () => {
  const sql = read("db/migrations/0359_lead_appointment_reassign.sql");
  it("la cola y la toma puntual usan la dueña reasignada", () => {
    expect(sql).toContain("select b.*,ap.appointment_owner,");
    expect(sql).toMatch(/lead_appointment_booking\(l\.id\)/);
    expect(sql).toContain("'releasesAt'");
  });
  it("todo es del servidor", () => {
    for (const fn of ["reassign_lead_appointment(uuid,uuid,uuid,text,text)", "lead_appointment_booking(uuid)", "lead_routing_scope(uuid,uuid[],uuid)", "lead_manual_take_check(uuid,uuid)"]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public,anon,authenticated;`);
    }
    expect(sql).toContain("alter table public.lead_appointment_reassignments enable row level security;");
  });
  it("0379: también durante los 10 minutos del mensaje, aunque la cita esté vencida", () => {
    const fix = read("db/migrations/0379_lead_reassign_reply_hold.sql");
    expect(fix).toContain("create or replace function public.reassign_lead_appointment(p_actor uuid,p_lead uuid,p_to uuid,p_reason text,p_note text)");
    // La misma retención que la toma (0351): mensaje posterior a la cita, de 10 minutos o menos.
    expect(fix).toContain("by_reply:=coalesce(cur.owner is not null and l.last_inbound_at<=now() and l.last_inbound_at>cur.booked_at");
    expect(fix).toContain("and l.last_inbound_at>now()-interval '10 minutes',false);");
    expect(fix).toContain("if expired and not by_reply then");
    // Pasarla a otra asesora con la cita vencida le da esos 10 minutos.
    expect(fix).toContain("claimed_by=case when expired and p_to is not null then p_to");
    expect(fix).toContain("revoke all on function public.reassign_lead_appointment(uuid,uuid,uuid,text,text) from public,anon,authenticated;");
    const smoke = read("scripts/sql/lead_appointment_reassign_smoke.sql");
    expect(smoke).toContain("expired appointment held by reply could not be released");
    expect(smoke).toContain("new advisor did not get the 10 minutes");
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("**También durante los 10 minutos del mensaje (09-12-2026, 0379).**");
  });
  it("la prueba de la base corre en el CI", () => {
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/lead_appointment_reassign_smoke.sql");
  });
  it("el MOM y DEPLOY lo cuentan", () => {
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("**Coordinación reasigna o suelta la cita (28-11-2026, decisión del owner; 0359).**");
    expect(read("DEPLOY.md")).toContain("0359_lead_appointment_reassign.sql");
  });
});
