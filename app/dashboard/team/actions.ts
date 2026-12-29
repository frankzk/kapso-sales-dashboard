"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabase, createAdminSupabase } from "@/lib/db";
import type { Role } from "@/lib/types";
import { GRANTED_ONE_BY_ONE, permissionsFor, type Permission } from "@/lib/permissions";
import {
  canAddMember,
  canRemoveMember,
  canSetFunctionRole,
  canSetPaymentValidator,
  canSetRole,
  isRole,
  type MemberLite,
} from "@/lib/team";
import { hasOrgPermission } from "@/lib/permissions-access";
import { GROUP_GF_RIDER_COURIER } from "@/lib/couriers/catalog";
import { parseScheduleInput } from "@/lib/productivity-week";
import { parseLeadRouting } from "@/lib/lead-routing";

export async function saveTeamLeadRouting(orgId: string, revision: number, input: unknown): Promise<TeamActionState> {
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso para configurar el equipo." };
  const parsed = parseLeadRouting(input);
  if (!parsed || !Number.isInteger(revision) || revision < 0) return { error: "Revisa los bloques, las horas y los porcentajes por tienda (100 % en total)." };
  const { error } = await createAdminSupabase().rpc("save_lead_routing", {
    p_org: orgId, p_actor: actor.userId, p_revision: revision, p_enabled: parsed.enabled,
    p_hours: parsed.freshHours, p_assignments: parsed.assignments,
  });
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  revalidatePath("/dashboard/leads");
  return { notice: parsed.enabled ? "Reparto guardado y activo. Se conservan reservas y citas." : "Configuración guardada. El reparto por bloques sigue desactivado." };
}

export interface TeamActionState {
  error?: string;
  notice?: string;
}

/**
 * Verify the caller manages the team of `orgId` —owner/admin, or the
 * «Gestionar el equipo» permission of the «Administración» role (MOM §16)—;
 * returns their access role or null. What each one may do lives in lib/team.ts.
 */
async function requireOrgAdmin(orgId: string): Promise<{ userId: string; role: Role } | null> {
  if (!orgId) return null;
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  const { data } = await sb
    .from("memberships")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!data) return null;
  if (data.role !== "owner" && data.role !== "admin" && !(await hasOrgPermission(orgId, "team.manage"))) return null;
  return { userId: user.id, role: data.role as Role };
}

async function orgMembers(admin: SupabaseClient, orgId: string): Promise<MemberLite[]> {
  const { data } = await admin.from("memberships").select("user_id, role").eq("org_id", orgId);
  return (data as MemberLite[]) ?? [];
}

/**
 * Quién tiene HOY un permiso de concesión individual.
 *
 * Recibe cuál: antes miraba siempre `payments.validate`, así que al añadir el
 * segundo permiso la comprobación de «no dejes a la organización sin nadie»
 * habría contado a los validadores para decidir sobre los correctores — y
 * habría dejado quitar al último corrector mientras hubiera un validador.
 */
async function orgGrantHolderIds(
  admin: SupabaseClient,
  orgId: string,
  members: MemberLite[],
  permission: Permission,
): Promise<{ ids: string[]; error?: string }> {
  const { data, error } = await admin
    .from("user_permissions")
    .select("user_id, permission, granted")
    .eq("org_id", orgId)
    .in("permission", [...GRANTED_ONE_BY_ONE.map((g) => g.permission), "shalom.validate_payment"]);
  if (error) return { ids: [], error: error.message };
  // Los roles acumulables también dan permisos (0250). Sin la tabla, ninguno.
  const { data: functionRows } = await admin.from("membership_roles").select("user_id, role").eq("org_id", orgId);
  const functionsByUser = new Map<string, string[]>();
  for (const row of (functionRows as { user_id: string; role: string }[] | null) ?? []) {
    functionsByUser.set(row.user_id, [...(functionsByUser.get(row.user_id) ?? []), row.role]);
  }
  const grantsByUser = new Map<string, { permission: string; granted: boolean }[]>();
  for (const row of
    (data as { user_id: string; permission: string; granted: boolean }[]) ?? []) {
    const grants = grantsByUser.get(row.user_id) ?? [];
    grants.push({ permission: row.permission, granted: row.granted });
    grantsByUser.set(row.user_id, grants);
  }
  return {
    ids: members
      .filter((member) =>
        permissionsFor([member.role], grantsByUser.get(member.user_id) ?? [], functionsByUser.get(member.user_id) ?? []).has(permission),
      )
      .map((member) => member.user_id),
  };
}

async function findUserIdByEmail(admin: SupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data) break;
    const hit = data.users.find((u) => (u.email ?? "").toLowerCase() === email);
    if (hit) return hit.id;
    if (data.users.length < 200) break;
  }
  return null;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------

export async function addMember(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const orgId = String(formData.get("org_id") ?? "");
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso en esta organización." };

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = String(formData.get("role") ?? "viewer");
  if (!email) return { error: "Email requerido." };
  const guard = canAddMember(role, actor.role);
  if (!guard.ok) return { error: guard.reason };

  const admin = createAdminSupabase();
  let userId = await findUserIdByEmail(admin, email);
  let invited = false;
  let notice: string | undefined;

  if (!userId) {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email);
    if (!error && data?.user) {
      userId = data.user.id;
      invited = true;
    } else {
      // El correo no salió (Supabase sin SMTP propio): la cuenta se crea igual y
      // la persona entra con Google usando ese mismo correo.
      const created = await admin.auth.admin.createUser({ email, email_confirm: false });
      if (created.error || !created.data?.user) {
        return { error: `No se pudo invitar/crear al usuario: ${error?.message ?? errMsg(created.error)}` };
      }
      userId = created.data.user.id;
      notice = `Usuario ${email} creado (sin email de invitación); que entre con «Continuar con Google» usando ese correo.`;
    }
  }

  const { error: upErr } = await admin
    .from("memberships")
    .upsert({ user_id: userId, org_id: orgId, role }, { onConflict: "user_id,org_id" });
  if (upErr) return { error: upErr.message };

  revalidatePath("/dashboard/team");
  return { notice: notice ?? (invited ? `Invitación enviada a ${email}.` : `${email} agregado como ${role}.`) };
}

export async function setMemberRole(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const orgId = String(formData.get("org_id") ?? "");
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso." };

  const userId = String(formData.get("user_id") ?? "");
  const role = String(formData.get("role") ?? "");
  if (!isRole(role)) return { error: "Rol inválido." };

  const admin = createAdminSupabase();
  const members = await orgMembers(admin, orgId);
  const guard = canSetRole(members, userId, role, actor.role);
  if (!guard.ok) return { error: guard.reason };

  const { error } = await admin
    .from("memberships")
    .update({ role })
    .eq("org_id", orgId)
    .eq("user_id", userId);
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  return { notice: "Rol actualizado." };
}

export async function removeMember(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const orgId = String(formData.get("org_id") ?? "");
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso." };

  const userId = String(formData.get("user_id") ?? "");
  const admin = createAdminSupabase();
  const members = await orgMembers(admin, orgId);
  const guard = canRemoveMember(members, userId, actor.role);
  if (!guard.ok) return { error: guard.reason };

  // Sacar a alguien del equipo le quita TODOS sus permisos individuales, así
  // que hay que mirarlos uno a uno. Con la comprobación fijada en
  // `payments.validate` se podía echar a la última persona capaz de corregir un
  // pago y nadie se enteraba hasta que hiciera falta corregir uno.
  for (const entry of GRANTED_ONE_BY_ONE) {
    if (!entry.lastOneMatters) continue;
    const holders = await orgGrantHolderIds(admin, orgId, members, entry.permission);
    if (holders.error) return { error: holders.error };
    const holderGuard = canSetPaymentValidator(
      members,
      userId,
      false,
      actor.role,
      holders.ids,
      entry.label,
    );
    if (!holderGuard.ok) return { error: holderGuard.reason };
  }

  // Revoke per-store access for this org's stores, then drop the membership.
  const { data: stores } = await admin.from("stores").select("id").eq("org_id", orgId);
  const ids = (stores ?? []).map((s: { id: string }) => s.id);
  if (ids.length) {
    await admin.from("user_store_access").delete().eq("user_id", userId).in("store_id", ids);
  }
  // A removed member must not recover old exceptional permissions if invited
  // again later. The membership delete and this cleanup are deliberately
  // explicit because user_permissions belongs to the organization, not a store.
  const { error: permissionError } = await admin
    .from("user_permissions")
    .delete()
    .eq("org_id", orgId)
    .eq("user_id", userId);
  if (permissionError) return { error: permissionError.message };
  const { error } = await admin
    .from("memberships")
    .delete()
    .eq("org_id", orgId)
    .eq("user_id", userId);
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  return { notice: "Miembro removido." };
}

export async function setStoreAccess(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const orgId = String(formData.get("org_id") ?? "");
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso." };

  const userId = String(formData.get("user_id") ?? "");
  const storeId = String(formData.get("store_id") ?? "");
  const grant = String(formData.get("grant") ?? "") === "1";

  const admin = createAdminSupabase();
  // The store must belong to this org and the user must be a member.
  const { data: store } = await admin
    .from("stores")
    .select("id, org_id")
    .eq("id", storeId)
    .maybeSingle();
  if (!store || store.org_id !== orgId) return { error: "La tienda no pertenece a la organización." };
  const { data: mem } = await admin
    .from("memberships")
    .select("user_id")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!mem) return { error: "El usuario no es miembro." };

  if (grant) {
    const { error } = await admin
      .from("user_store_access")
      .upsert({ user_id: userId, store_id: storeId }, { onConflict: "user_id,store_id" });
    if (error) return { error: error.message };
  } else {
    const { error } = await admin
      .from("user_store_access")
      .delete()
      .eq("user_id", userId)
      .eq("store_id", storeId);
    if (error) return { error: error.message };
  }
  revalidatePath("/dashboard/team");
  return { notice: "Acceso actualizado." };
}

/**
 * Concede o revoca uno de los permisos de concesión individual.
 *
 * El permiso llega en el formulario, PERO se comprueba contra
 * `GRANTED_ONE_BY_ONE` antes de escribir nada: sin esa comprobación, cualquiera
 * que pudiera abrir Equipo podría concederse `closure.refund` cambiando un
 * campo oculto del navegador.
 */
export async function setPaymentValidationPermission(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const orgId = String(formData.get("org_id") ?? "");
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso." };

  // Por defecto el de siempre: un formulario viejo en una pestaña abierta desde
  // antes del cambio sigue concediendo lo que su casilla decía.
  const permission = String(formData.get("permission") ?? "payments.validate");
  const entry = GRANTED_ONE_BY_ONE.find((g) => g.permission === permission);
  if (!entry) return { error: "Ese permiso no se concede desde acá." };

  const userId = String(formData.get("user_id") ?? "");
  const grant = String(formData.get("grant") ?? "") === "1";
  const admin = createAdminSupabase();
  const members = await orgMembers(admin, orgId);
  const holders = await orgGrantHolderIds(admin, orgId, members, entry.permission);
  if (holders.error) return { error: holders.error };

  const guard = canSetPaymentValidator(
    members,
    userId,
    grant,
    actor.role,
    holders.ids,
    entry.lastOneMatters ? entry.label : null,
    entry.ownerOnly ? entry.label : null,
  );
  if (!guard.ok) return { error: guard.reason };

  const { error } = await admin.from("user_permissions").upsert(
    {
      user_id: userId,
      org_id: orgId,
      permission: entry.permission,
      granted: grant,
      granted_by: actor.userId,
    },
    { onConflict: "user_id,org_id,permission" },
  );
  if (error) return { error: error.message };

  revalidatePath("/dashboard/team");
  return {
    notice: grant ? `Ahora puede: ${entry.label}.` : `Permiso retirado: ${entry.label}.`,
  };
}

// ---------------------------------------------------------------------------
// Motorizados (riders). Vive en Equipo, solo owner/admin. La ficha es distinta
// del usuario: un motorizado puede existir sin login; se le vincula un usuario
// solo si va a entrar a /reparto (segundo cotejo desde su celular).
// ---------------------------------------------------------------------------

export interface RiderInput {
  orgId: string;
  id?: string | null;
  storeId?: string | null;
  courier?: string | null; // vacío conserva compatibilidad y se formaliza como Grupo GF Courier
  fullName: string;
  docNumber?: string | null;
  phone?: string | null;
  note?: string | null;
}

function cleanText(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  return s || null;
}

/** Crea o actualiza la ficha de un motorizado (nunca la borra). */
export async function saveRider(input: RiderInput): Promise<TeamActionState> {
  const auth = await requireOrgAdmin(input.orgId);
  if (!auth) return { error: "Sin acceso a esta organización." };

  const fullName = (input.fullName ?? "").trim();
  if (fullName.length < 2) return { error: "Indica el nombre del motorizado." };

  const admin = createAdminSupabase();
  const fields = {
    store_id: input.storeId || null,
    courier: cleanText(input.courier) ?? GROUP_GF_RIDER_COURIER,
    full_name: fullName,
    doc_number: cleanText(input.docNumber),
    phone: cleanText(input.phone),
    note: cleanText(input.note),
  };

  try {
    if (input.id) {
      const { error } = await admin
        .from("riders")
        .update(fields)
        .eq("id", input.id)
        .eq("org_id", input.orgId);
      if (error) throw error;
    } else {
      const { error } = await admin
        .from("riders")
        .insert({ org_id: input.orgId, ...fields, created_by: auth.userId });
      if (error) throw error;
    }
  } catch (e) {
    const msg = errMsg(e);
    if (/riders_doc_idx/.test(msg)) {
      return { error: "Ya existe un motorizado con ese DNI en esta organización." };
    }
    return { error: msg };
  }
  revalidatePath("/dashboard/team");
  return { notice: input.id ? "Motorizado actualizado." : "Motorizado registrado." };
}

/** Activa o desactiva sin borrar: las rutas pasadas conservan su motorizado. */
export async function setRiderActive(
  orgId: string,
  riderId: string,
  active: boolean,
): Promise<TeamActionState> {
  const auth = await requireOrgAdmin(orgId);
  if (!auth) return { error: "Sin acceso a esta organización." };
  const admin = createAdminSupabase();
  const { error } = await admin.from("riders").update({ active }).eq("id", riderId).eq("org_id", orgId);
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  return { notice: active ? "Motorizado activado." : "Motorizado desactivado." };
}

/** Vincula un usuario ya miembro de la org, para darle acceso a /reparto. */
export async function linkRiderUser(
  orgId: string,
  riderId: string,
  email: string,
): Promise<TeamActionState> {
  const auth = await requireOrgAdmin(orgId);
  if (!auth) return { error: "Sin acceso a esta organización." };
  const clean = (email ?? "").trim().toLowerCase();
  if (!clean) return { error: "Indica el correo del usuario." };

  const admin = createAdminSupabase();
  const userId = await findUserIdByEmail(admin, clean);
  if (!userId) {
    return { error: "No hay ningún usuario con ese correo. Invítalo primero en Usuarios y accesos." };
  }
  const { data: mem } = await admin
    .from("memberships")
    .select("user_id")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!mem) return { error: "Ese usuario no es miembro de la organización. Invítalo primero." };

  const { error } = await admin.from("riders").update({ user_id: userId }).eq("id", riderId).eq("org_id", orgId);
  if (error) {
    if (/riders_user_idx/.test(error.message)) {
      return { error: "Ese usuario ya está vinculado a otro motorizado." };
    }
    return { error: error.message };
  }
  revalidatePath("/dashboard/team");
  return { notice: "Usuario vinculado. Ya puede entrar a /reparto." };
}

export async function unlinkRiderUser(orgId: string, riderId: string): Promise<TeamActionState> {
  const auth = await requireOrgAdmin(orgId);
  if (!auth) return { error: "Sin acceso a esta organización." };
  const admin = createAdminSupabase();
  const { error } = await admin.from("riders").update({ user_id: null }).eq("id", riderId).eq("org_id", orgId);
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  return { notice: "Usuario desvinculado." };
}

// ---------------------------------------------------------------------------
// Horarios (migración 0245): la meta de horas por semana y el horario de cada
// persona, que Productividad compara con sus horas activas.

/** Guarda la meta y el horario de una persona de la organización. */
export async function saveAdvisorSchedule(input: {
  orgId: string;
  userId: string;
  weeklyHours: string;
  days: number[];
  start: string | null;
  end: string | null;
}): Promise<TeamActionState> {
  const actor = await requireOrgAdmin(input.orgId);
  if (!actor) return { error: "Sin permiso en esta organización." };
  const parsed = parseScheduleInput(input);
  if ("error" in parsed) return { error: parsed.error };
  const admin = createAdminSupabase();
  const members = await orgMembers(admin, input.orgId);
  if (!members.some((m) => m.user_id === input.userId)) return { error: "Esa persona no es de esta organización." };
  const { schedule } = parsed;
  const { error } = await admin.from("advisor_schedules").upsert(
    {
      org_id: input.orgId,
      user_id: input.userId,
      weekly_hours: schedule.weeklyHours,
      days: schedule.days,
      start_time: schedule.start,
      end_time: schedule.end,
      updated_by: actor.userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "org_id,user_id" },
  );
  if (error) {
    // Sin la migración 0245 la tabla no existe: que se entienda qué falta.
    return {
      error: /advisor_schedules/.test(error.message)
        ? "Falta aplicar la migración 0245 (horarios) en la base de datos."
        : error.message,
    };
  }
  revalidatePath("/dashboard/team");
  revalidatePath("/dashboard/productividad");
  return { notice: "Horario guardado." };
}

/** Quita el horario: la persona vuelve a la meta por defecto (48 h, lunes a sábado). */
export async function clearAdvisorSchedule(orgId: string, userId: string): Promise<TeamActionState> {
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso en esta organización." };
  const admin = createAdminSupabase();
  const { error } = await admin.from("advisor_schedules").delete().eq("org_id", orgId).eq("user_id", userId);
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  revalidatePath("/dashboard/productividad");
  return { notice: "Vuelve a la meta por defecto: 48 h, lunes a sábado, sin horario." };
}

/**
 * Da o quita un rol acumulable (MOM §16, 0250). Solo el dueño (lib/team.ts).
 * Darlo dos veces no duplica; quitar uno que no tenía no falla.
 */
export async function setMemberFunctionRole(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const orgId = String(formData.get("org_id") ?? "");
  const actor = await requireOrgAdmin(orgId);
  if (!actor) return { error: "Sin permiso." };

  const userId = String(formData.get("user_id") ?? "");
  const role = String(formData.get("role") ?? "");
  const grant = String(formData.get("grant") ?? "") === "1";
  const admin = createAdminSupabase();
  const members = await orgMembers(admin, orgId);
  const guard = canSetFunctionRole(members, userId, role, actor.role);
  if (!guard.ok) return { error: guard.reason };

  const { error } = grant
    ? await admin
        .from("membership_roles")
        .upsert({ user_id: userId, org_id: orgId, role, granted_by: actor.userId }, { onConflict: "user_id,org_id,role", ignoreDuplicates: true })
    : await admin.from("membership_roles").delete().eq("user_id", userId).eq("org_id", orgId).eq("role", role);
  if (error) return { error: error.message };
  revalidatePath("/dashboard/team");
  return { notice: grant ? "Rol asignado." : "Rol quitado." };
}
