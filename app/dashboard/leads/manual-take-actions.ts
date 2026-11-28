"use server";

import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { resolveAgentName } from "@/lib/agent-names";
import { appointmentLockMessage } from "@/lib/lead-appointment-reassign";
import { hasOrgPermission } from "@/lib/permissions-access";

export type ManualTakeOrigin = "busqueda" | "venta_telefonica";
/** Cuando otra asesora tiene la cita y quien mira puede reasignarla (0359). */
export interface ReassignOffer { leadId: string; holderName: string | null }
type ManualTakeState = { error?: string; manualException?: boolean; reassign?: ReassignOffer };

/** Actor comes from the verified session. Database rechecks store, flag,
 * appointments, live claims and capacity atomically under locks. */
export async function takeLeadManually(leadId: string, origin: ManualTakeOrigin, preview = false): Promise<ManualTakeState> {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(leadId)
    || !["busqueda", "venta_telefonica"].includes(origin)) return { error: "Solicitud de toma puntual inválida." };
  const sb = await createServerSupabase();
  const { data } = await sb.auth.getClaims();
  const actor = data?.claims?.sub;
  if (!actor) return { error: "Tu sesión terminó. Vuelve a ingresar." };
  // RLS is the first boundary, before any service-role read.
  const visible = await sb.from("leads").select("id").eq("id", leadId).maybeSingle();
  if (visible.error || !visible.data) return { error: "Sin acceso a la tienda de este lead." };
  const admin = createAdminSupabase();
  const result = await admin.rpc(preview ? "lead_manual_take_check" : "claim_manual_lead",
    { p_actor: actor, p_lead: leadId, ...preview ? {} : { p_origin: origin } });
  if (result.error || !result.data) return { error: "No se pudo comprobar la toma puntual. Intenta nuevamente." };
  const status = result.data as { ok: boolean; reason?: string; holder?: string; manualException?: boolean; releasesAt?: string | null; byReply?: boolean };
  if (status.ok) return { manualException: status.manualException ?? false };
  const who = status.holder ? await resolveAgentName(status.holder, admin).catch(() => null) : null;
  if (status.reason === "claimed") return { error: `${who ?? "Otra asesora"} está atendiendo este lead. Pide a coordinación que lo reasigne si corresponde.` };
  if (status.reason === "appointment") {
    // 0359: quien coordina (`leads.reassign` en la organización del lead) puede
    // moverla desde el mismo aviso; las demás saben cuándo se suelta sola.
    const canReassign = await canReassignLead(leadId).catch(() => false);
    return {
      error: appointmentLockMessage({ holderName: who, releasesAt: status.releasesAt ?? null, byReply: status.byReply === true, canReassign, nowMs: Date.now() }),
      ...(canReassign ? { reassign: { leadId, holderName: who } } : {}),
    };
  }
  if (status.reason === "capacity") return { error: "Ya tienes dos leads abiertos. Cierra uno para tomar este." };
  if (status.reason === "permission") return { error: "Este lead está fuera de tus bloques. Necesitas el permiso «Puede tomar leads fuera de sus bloques» en Equipo → Leads." };
  return { error: "Sin acceso a la tienda de este lead." };
}

/** ¿Quien mira tiene `leads.reassign` en la organización de este lead? */
async function canReassignLead(leadId: string): Promise<boolean> {
  const admin = createAdminSupabase();
  const { data: lead } = await admin.from("leads").select("store_id").eq("id", leadId).maybeSingle();
  const storeId = (lead as { store_id?: string } | null)?.store_id;
  if (!storeId) return false;
  const { data: store } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
  const orgId = (store as { org_id?: string } | null)?.org_id;
  return orgId ? hasOrgPermission(orgId, "leads.reassign") : false;
}
