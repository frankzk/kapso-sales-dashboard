"use server";

// «Reasignar cita» (owner, 28-11-2026; 0358, MOM «Bloques por asesora»).
// Coordinación pasa la cita vigente de un lead a otra asesora de la tienda, o
// la suelta para el reparto normal, cuando quien la agendó no está. El permiso
// es `leads.reassign` en la organización del lead; la base vuelve a comprobar
// la tienda, la asesora nueva y que la cita siga vigente, y deja el historial.

import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { resolveAgentName, resolveAgentNames } from "@/lib/agent-names";
import { hasOrgPermission } from "@/lib/permissions-access";
import { cleanReassignReason, limaWhen, reassignErrorMessage, reassignNote } from "@/lib/lead-appointment-reassign";
import { appointmentHoldState } from "@/lib/lead-appointment-hold";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Lo mismo que «en línea» en Productividad: un latido en los últimos 40 s. */
const ONLINE_MS = 40_000;

export interface ReassignAdvisor { id: string; name: string; online: boolean }
export type ReassignOptions =
  | { ok: true; holder: { id: string; name: string } | null; followupAt: string; followupLabel: string; released: boolean; advisors: ReassignAdvisor[] }
  | { ok: false; error: string };

type LeadContext = { actor: string; leadId: string; storeId: string; orgId: string; followupAt: string | null };

/** Sesión firmada, lead visible por RLS y `leads.reassign` en su organización. */
async function context(leadId: string): Promise<LeadContext | { error: string }> {
  if (!UUID.test(leadId)) return { error: "Lead inválido." };
  const sb = await createServerSupabase();
  const { data } = await sb.auth.getClaims();
  const actor = data?.claims?.sub;
  if (!actor) return { error: "Tu sesión terminó. Vuelve a ingresar." };
  // RLS primero: solo se mira un lead de una tienda que esta persona ve.
  const visible = await sb.from("leads").select("id,store_id,next_followup_at").eq("id", leadId).maybeSingle();
  const lead = visible.data as { id: string; store_id: string; next_followup_at: string | null } | null;
  if (visible.error || !lead) return { error: "Sin acceso a la tienda de este lead." };
  const admin = createAdminSupabase();
  const { data: store } = await admin.from("stores").select("org_id").eq("id", lead.store_id).maybeSingle();
  const orgId = (store as { org_id?: string } | null)?.org_id;
  if (!orgId) return { error: "Sin acceso a la tienda de este lead." };
  if (!(await hasOrgPermission(orgId, "leads.reassign"))) {
    return { error: "Tu acceso no permite reasignar citas. Lo da el permiso «Reasignar citas de leads» en Equipo." };
  }
  return { actor, leadId, storeId: lead.store_id, orgId, followupAt: lead.next_followup_at };
}

async function booking(leadId: string): Promise<{ owner: string | null; bookedAt: string | null; reassigned: boolean } | null> {
  const { data, error } = await createAdminSupabase().rpc("lead_appointment_booking", { p_lead: leadId });
  if (error) return null;
  const row = (Array.isArray(data) ? data[0] : data) as { owner?: string | null; booked_at?: string | null; reassigned?: boolean } | undefined;
  return { owner: row?.owner ?? null, bookedAt: row?.booked_at ?? null, reassigned: row?.reassigned === true };
}

export interface LeadAppointmentNotice {
  holderName: string;
  followupLabel: string;
  releasesLabel: string;
  byReply: boolean;
  canReassign: boolean;
}

/**
 * Para la ficha: la cita vigente de OTRA asesora que retiene este lead, y si
 * quien mira puede reasignarla. Quien coordina abre cualquier lead sin que la
 * cita la frene, así que sin este aviso nunca vería el botón. Nulo si no hay
 * cita que retenga, o si la cita es de quien mira.
 */
export async function loadLeadAppointmentNotice(leadId: string): Promise<LeadAppointmentNotice | null> {
  if (!UUID.test(leadId)) return null;
  const sb = await createServerSupabase();
  const { data } = await sb.auth.getClaims();
  const actor = data?.claims?.sub;
  if (!actor) return null;
  const visible = await sb.from("leads").select("store_id,next_followup_at,last_inbound_at,category").eq("id", leadId).maybeSingle();
  const lead = visible.data as { store_id: string; next_followup_at: string | null; last_inbound_at: string | null; category: string | null } | null;
  if (visible.error || !lead?.next_followup_at || !["open", "hot"].includes(lead.category ?? "")) return null;
  const current = await booking(leadId);
  if (!current?.owner || current.owner === actor) return null;
  const nowMs = Date.now();
  const hold = appointmentHoldState({ followupAt: lead.next_followup_at, bookedAt: current.bookedAt, lastInboundAt: lead.last_inbound_at }, nowMs);
  if (!hold.held) return null;
  const admin = createAdminSupabase();
  const { data: store } = await admin.from("stores").select("org_id").eq("id", lead.store_id).maybeSingle();
  const orgId = (store as { org_id?: string } | null)?.org_id;
  const [holderName, canReassign] = await Promise.all([
    resolveAgentName(current.owner, admin).catch(() => null),
    orgId ? hasOrgPermission(orgId, "leads.reassign").catch(() => false) : Promise.resolve(false),
  ]);
  return {
    holderName: holderName ?? "otra asesora",
    followupLabel: limaWhen(lead.next_followup_at, nowMs),
    releasesLabel: limaWhen(hold.releasesAt, nowMs),
    byReply: hold.reason === "respondio",
    canReassign,
  };
}

/** Quién tiene la cita y a quién se puede pasar: las asesoras de la tienda. */
export async function loadReassignOptions(leadId: string): Promise<ReassignOptions> {
  const ctx = await context(leadId);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!ctx.followupAt) return { ok: false, error: reassignErrorMessage("sin_cita") };
  const admin = createAdminSupabase();
  const current = await booking(leadId);
  if (!current) return { ok: false, error: "No se pudo leer la cita. Intenta nuevamente." };
  if (!current.owner && !current.reassigned) return { ok: false, error: reassignErrorMessage("sin_cita") };

  // Asesoras de la tienda: acceso «vendedora» o el rol «Asesora», con la tienda.
  const [{ data: members }, { data: roles }, { data: access }] = await Promise.all([
    admin.from("memberships").select("user_id,role").eq("org_id", ctx.orgId),
    admin.from("membership_roles").select("user_id").eq("org_id", ctx.orgId).eq("role", "asesora"),
    admin.from("user_store_access").select("user_id").eq("store_id", ctx.storeId),
  ]);
  const asesoras = new Set(((roles as { user_id: string }[] | null) ?? []).map((r) => r.user_id));
  const withStore = new Set(((access as { user_id: string }[] | null) ?? []).map((a) => a.user_id));
  const ids = ((members as { user_id: string; role: string }[] | null) ?? [])
    .filter((m) => (m.role === "vendedora" || asesoras.has(m.user_id)) && withStore.has(m.user_id) && m.user_id !== current.owner)
    .map((m) => m.user_id);
  const onlineSince = new Date(Date.now() - ONLINE_MS).toISOString();
  const [names, { data: presence }] = await Promise.all([
    resolveAgentNames([...ids, ...(current.owner ? [current.owner] : [])], admin),
    ids.length
      ? admin.from("user_presence").select("user_id").in("user_id", ids).gte("last_seen_at", onlineSince)
      : Promise.resolve({ data: [] as { user_id: string }[] }),
  ]);
  const online = new Set(((presence as { user_id: string }[] | null) ?? []).map((p) => p.user_id));
  const advisors = ids
    .map((id) => ({ id, name: names[id] ?? id.slice(0, 8), online: online.has(id) }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, "es"));
  return {
    ok: true,
    holder: current.owner ? { id: current.owner, name: names[current.owner] ?? current.owner.slice(0, 8) } : null,
    followupAt: ctx.followupAt,
    followupLabel: limaWhen(ctx.followupAt, Date.now()),
    released: !current.owner,
    advisors,
  };
}

/** Pasa la cita a `toUserId`, o la suelta con `null`. */
export async function reassignLeadAppointment(
  leadId: string,
  toUserId: string | null,
  reason?: string | null,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (toUserId !== null && !UUID.test(toUserId)) return { ok: false, error: "Elige a qué asesora pasarla." };
  const ctx = await context(leadId);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!ctx.followupAt) return { ok: false, error: reassignErrorMessage("sin_cita") };
  const admin = createAdminSupabase();
  const current = await booking(leadId);
  const ids = [ctx.actor, ...(toUserId ? [toUserId] : []), ...(current?.owner ? [current.owner] : [])];
  const names = await resolveAgentNames(ids, admin).catch(() => ({} as Record<string, string>));
  const toName = toUserId ? names[toUserId] ?? (await resolveAgentName(toUserId, admin).catch(() => null)) : null;
  const cleanReason = cleanReassignReason(reason);
  const note = reassignNote({
    followupAt: ctx.followupAt,
    fromName: current?.owner ? names[current.owner] ?? null : null,
    toName,
    actorName: names[ctx.actor] ?? null,
    reason: cleanReason,
    nowMs: Date.now(),
  });
  const { data, error } = await admin.rpc("reassign_lead_appointment", {
    p_actor: ctx.actor,
    p_lead: leadId,
    p_to: toUserId,
    p_reason: cleanReason,
    p_note: note,
  });
  if (error || !data) return { ok: false, error: "No se pudo reasignar la cita. Intenta nuevamente." };
  const result = data as { ok: boolean; reason?: string };
  if (!result.ok) return { ok: false, error: reassignErrorMessage(result.reason) };
  return {
    ok: true,
    message: toUserId
      ? `Listo: la cita ahora es de ${toName ?? "la asesora elegida"}. Le aparece en su cola.`
      : "Listo: la cita quedó suelta. El lead lo toma quien le toque en el reparto.",
  };
}
