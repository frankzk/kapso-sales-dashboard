"use server";

// Automatizaciones › Correo · Resend (MOM §46, 0355): guardar o quitar la clave
// de Resend y subir un tramo de contactos. Con `automations.manage`, como el
// resto de Automatizaciones (§40); subir contactos pide además `data.export`
// (sacar nombres y correos de clientas de Kapta es una descarga de la base).
// Solo en producción: una vista previa no escribe en la cuenta de Resend.

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { hasOrgPermission } from "@/lib/permissions-access";
import { limaDayOf } from "@/lib/agent-tools";
import { listResendSegments } from "@/lib/resend-client";
import { importResendBucket } from "@/lib/resend-marketing-server";
import { FORMS_WITHOUT_CONSENT, isEmailFlow } from "@/lib/email-flows";
import { EMAIL_FLOWS_MIGRATION, isEmailFlowsMigrationMissing, loadEmailFlows, sendFlowSample } from "@/lib/email-flows-server";
import {
  RESEND_MIGRATION_MISSING,
  isResendBucket,
  isResendMigrationMissing,
  looksLikeResendKey,
  resendBucket,
  resendErrorMessage,
  resendKeyHint,
} from "@/lib/resend-marketing";

export interface ResendFormState {
  error?: string;
  notice?: string;
}

const PATH = "/dashboard/automatizaciones/correo";

async function requireManager(orgId: string): Promise<{ userId: string } | { error: string }> {
  if (!orgId) return { error: "Falta la organización." };
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  if (!(await hasOrgPermission(orgId, "automations.manage"))) {
    return { error: "Conectar Resend es del dueño, o de quien él autorice en Equipo («Automatizaciones»)." };
  }
  if (process.env.VERCEL_ENV !== "production") return { error: "Disponible solo en producción." };
  return { userId: user.id };
}

/** «Guardar clave»: la prueba en Resend y la guarda cifrada. No crea nada en Resend. */
export async function saveResendKey(_prev: ResendFormState, formData: FormData): Promise<ResendFormState> {
  const orgId = String(formData.get("org_id") ?? "");
  const ctx = await requireManager(orgId);
  if ("error" in ctx) return { error: ctx.error };
  const key = String(formData.get("api_key") ?? "").trim();
  if (!looksLikeResendKey(key)) return { error: "Esa no parece una clave de Resend: empieza con «re_»." };

  // Una clave de solo envío no puede leer segmentos: así se nota antes de guardarla.
  const probe = await listResendSegments(key);
  if (!probe.ok) return { error: resendErrorMessage(probe.error) };

  const admin = createAdminSupabase();
  const { error } = await admin.from("resend_settings").upsert(
    {
      org_id: orgId,
      api_key_enc: encrypt(key),
      key_hint: resendKeyHint(key),
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "org_id" },
  );
  if (error) return { error: isResendMigrationMissing(error) ? RESEND_MIGRATION_MISSING : `No se guardó: ${error.message}` };

  revalidatePath(PATH);
  // Nada se crea en Resend al guardar (26-11-2026): el plan gratis permite 3
  // segmentos y no toda tienda se sincroniza (owner: «solo vamos a sincronizar
  // Kenku»). El tema y el segmento de una tienda nacen con su primera subida.
  return { notice: "Clave guardada. Kapta crea en Resend el tema y el segmento de una tienda cuando subes su primera lista." };
}

/** «Quitar clave»: Kapta la olvida. En Resend no se borra nada. */
export async function removeResendKey(_prev: ResendFormState, formData: FormData): Promise<ResendFormState> {
  const orgId = String(formData.get("org_id") ?? "");
  const ctx = await requireManager(orgId);
  if ("error" in ctx) return { error: ctx.error };
  const admin = createAdminSupabase();
  const { error } = await admin
    .from("resend_settings")
    .update({ api_key_enc: null, key_hint: null, updated_by: ctx.userId, updated_at: new Date().toISOString() })
    .eq("org_id", orgId);
  if (error) return { error: `No se quitó: ${error.message}` };
  revalidatePath(PATH);
  return { notice: "Clave quitada. Los contactos que ya subiste siguen en Resend." };
}

/** «Subir a Resend»: un tramo de una tienda. */
export async function uploadResendBucket(_prev: ResendFormState, formData: FormData): Promise<ResendFormState> {
  const orgId = String(formData.get("org_id") ?? "");
  const storeId = String(formData.get("store_id") ?? "");
  const bucket = formData.get("bucket");
  const ctx = await requireManager(orgId);
  if ("error" in ctx) return { error: ctx.error };
  if (!(await hasOrgPermission(orgId, "data.export"))) {
    return { error: "Subir contactos pide el permiso «Descargar la base de pedidos»." };
  }
  if (!isResendBucket(bucket)) return { error: "Elige un tramo." };
  const sb = await createServerSupabase();
  // RLS: la tienda tiene que ser de la organización y verse.
  const { data: store } = await sb.from("stores").select("id, name").eq("id", storeId).eq("org_id", orgId).maybeSingle();
  if (!store) return { error: "No encontramos esa tienda." };
  const res = await importResendBucket({
    orgId,
    store: store as { id: string; name: string },
    bucket,
    userId: ctx.userId,
    day: limaDayOf(new Date()),
  });
  revalidatePath(PATH);
  if (!res.ok) return { error: res.error };
  const fmt = (n: number) => n.toLocaleString("es-PE");
  const skipped = res.value.excluded ? ` (${fmt(res.value.excluded)} correos mal escritos o repetidos quedaron fuera)` : "";
  return {
    notice: `Enviados ${fmt(res.value.rows)} contactos de ${store.name} · ${resendBucket(bucket).label.toLocaleLowerCase("es-PE")}${skipped}. Resend los procesa en unos minutos.`,
  };
}

// --- Flujos de correo (MOM §46.8, 0392) ---

async function flowStore(orgId: string, storeId: string): Promise<{ id: string; name: string } | null> {
  const sb = await createServerSupabase();
  const { data } = await sb.from("stores").select("id, name").eq("id", storeId).eq("org_id", orgId).maybeSingle();
  return (data ?? null) as { id: string; name: string } | null;
}

/** Enciende o apaga un flujo. Encender solo cuenta desde ahora: a nadie de antes le llega nada. */
export async function setEmailFlow(_prev: ResendFormState, formData: FormData): Promise<ResendFormState> {
  const orgId = String(formData.get("org_id") ?? "");
  const flow = formData.get("flow");
  const on = formData.get("enabled") === "1";
  const ctx = await requireManager(orgId);
  if ("error" in ctx) return { error: ctx.error };
  if (!isEmailFlow(flow)) return { error: "Elige un flujo." };
  const store = await flowStore(orgId, String(formData.get("store_id") ?? ""));
  if (!store) return { error: "No encontramos esa tienda." };
  const admin = createAdminSupabase();
  if (on) {
    const view = (await loadEmailFlows(admin, [{ ...store, org_id: orgId }])).stores[0];
    if (!view) return { error: "Esa tienda todavía no tiene flujos de correo." };
    if (!view.hasKey) return { error: "Primero guarda la clave de Resend." };
    if (flow === "sin_pedido" && !view.formsSayConsent) return { error: FORMS_WITHOUT_CONSENT };
  }
  const now = new Date().toISOString();
  const { error } = await admin.from("email_flow_settings").upsert(
    { store_id: store.id, flow, org_id: orgId, enabled: on, ...(on ? { enabled_at: now, last_run_at: null } : {}), updated_by: ctx.userId, updated_at: now },
    { onConflict: "store_id,flow" },
  );
  if (error) return { error: isEmailFlowsMigrationMissing(error) ? EMAIL_FLOWS_MIGRATION : `No se guardó: ${error.message}` };
  if (!on) {
    const { error: stopError } = await admin
      .from("email_flow_enrollments")
      .update({ status: "detenido", stop_reason: "apagado", updated_at: now })
      .eq("store_id", store.id)
      .eq("flow", flow)
      .eq("status", "activo");
    if (stopError) return { error: `El flujo quedó apagado, pero no se detuvo a quienes estaban en camino: ${stopError.message}` };
  }
  revalidatePath(PATH);
  return { notice: on ? "Encendido. Cuenta desde ahora: a nadie de antes le llega nada." : "Apagado. No sale ningún correo más de este flujo." };
}

/** El tope de correos de los flujos en 24 horas, para toda la organización. */
export async function saveFlowCap(_prev: ResendFormState, formData: FormData): Promise<ResendFormState> {
  const orgId = String(formData.get("org_id") ?? "");
  const ctx = await requireManager(orgId);
  if ("error" in ctx) return { error: ctx.error };
  const cap = Number(formData.get("cap"));
  if (!Number.isInteger(cap) || cap < 0 || cap > 20000) return { error: "Escribe un número entre 0 y 20000." };
  const { data, error } = await createAdminSupabase()
    .from("resend_settings")
    .update({ flow_daily_cap: cap, updated_by: ctx.userId, updated_at: new Date().toISOString() })
    .eq("org_id", orgId)
    .select("org_id");
  if (error) return { error: isEmailFlowsMigrationMissing(error) ? EMAIL_FLOWS_MIGRATION : `No se guardó: ${error.message}` };
  if (!data?.length) return { error: "Primero guarda la clave de Resend." };
  revalidatePath(PATH);
  return { notice: `Tope guardado: ${cap.toLocaleString("es-PE")} correos al día.` };
}

/** «Enviarme una prueba»: solo al correo de quien lo pide. */
export async function sendFlowTest(_prev: ResendFormState, formData: FormData): Promise<ResendFormState> {
  const orgId = String(formData.get("org_id") ?? "");
  const flow = formData.get("flow");
  const step = Number(formData.get("step"));
  const ctx = await requireManager(orgId);
  if ("error" in ctx) return { error: ctx.error };
  if (!isEmailFlow(flow) || !Number.isInteger(step)) return { error: "Elige un correo." };
  const store = await flowStore(orgId, String(formData.get("store_id") ?? ""));
  if (!store) return { error: "No encontramos esa tienda." };
  const sb = await createServerSupabase();
  const to = (await sb.auth.getUser()).data.user?.email;
  if (!to) return { error: "Tu usuario no tiene un correo." };
  try {
    const res = await sendFlowSample(createAdminSupabase(), { orgId, storeId: store.id, flow, step, to });
    return res.ok ? { notice: `Enviado a ${to}.` } : { error: res.error };
  } catch (e) {
    return { error: `No se envió: ${e instanceof Error ? e.message : "error desconocido"}.` };
  }
}
