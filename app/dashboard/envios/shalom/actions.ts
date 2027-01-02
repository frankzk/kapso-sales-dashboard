"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { env } from "@/lib/env";
import { getMasterPermissions } from "@/lib/permissions-access";
import { loadShalomAccounts, refreshUnregisteredGuides } from "@/lib/shalom/unregistered-server";

export interface ShalomGuideActionState {
  error?: string;
  notice?: string;
}

const PATH = "/dashboard/envios/shalom";
const READ_ONLY = "Tu rol no permite gestionar envíos.";
/** El listado entero le cuesta a Shalom y su cupo es de todas las tiendas. */
const MIN_BETWEEN_READS_MS = 5 * 60_000;
/** Por debajo de `maxDuration` de la página: el corte tiene que ser nuestro. */
const READ_BUDGET_MS = 250_000;

/** El detalle técnico va al log; la persona lee qué falló. */
function failed(error: { message?: string }, accion: string): ShalomGuideActionState {
  console.error(`[shalom-guias] ${accion}:`, error.message ?? error);
  return { error: `No se pudo ${accion}. Inténtalo de nuevo; si vuelve a pasar, avisa a soporte.` };
}

async function session() {
  if (!(await getMasterPermissions()).can("master.edit")) return null;
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  return { sb, userId: user.id };
}

/**
 * Saca una guía de la lista («ya está revisada») o la devuelve. Queda quién,
 * cuándo y por qué. No toca la guía ni el pedido.
 */
export async function reviewShalomGuide(guideNumber: string, reviewed: boolean, note: string): Promise<ShalomGuideActionState> {
  const s = await session();
  if (!s) return { error: READ_ONLY };
  const reason = note.trim().slice(0, 300);
  if (reviewed && !reason) return { error: "Escribe qué se hizo con esta guía." };
  const { data: row } = await s.sb
    .from("shalom_unregistered_guides")
    .select("org_id,guide_number")
    .eq("guide_number", guideNumber)
    .maybeSingle();
  if (!row) return { error: "No se encontró esa guía o no tienes acceso." };
  const { error } = await createAdminSupabase()
    .from("shalom_unregistered_guides")
    .update({
      dismissed_at: reviewed ? new Date().toISOString() : null,
      dismissed_by: reviewed ? s.userId : null,
      dismiss_note: reviewed ? reason : null,
    })
    .eq("org_id", (row as { org_id: string }).org_id)
    .eq("guide_number", guideNumber);
  if (error) return failed(error, "guardar la revisión");
  revalidatePath(PATH);
  return { notice: reviewed ? `Guía ${guideNumber} marcada como revisada.` : `Guía ${guideNumber} de vuelta en la lista.` };
}

/** «Leer Shalom ahora»: la misma lectura del cron, sin cotejar ni vincular nada. */
export async function readShalomNow(): Promise<ShalomGuideActionState> {
  const startedAt = Date.now();
  const s = await session();
  if (!s) return { error: READ_ONLY };
  if (!env.shalomConfigured()) return { error: "Shalom no está habilitado en este servidor." };
  // Las organizaciones de la persona, por RLS: nunca la cuenta de otra.
  const { data: stores } = await s.sb.from("stores").select("org_id");
  const orgIds = [...new Set(((stores ?? []) as { org_id: string }[]).map((x) => x.org_id))];
  if (!orgIds.length) return { error: "No tienes tiendas asignadas." };

  const { data: reads, error } = await s.sb.from("shalom_listing_reads").select("read_at").order("read_at", { ascending: false }).limit(1);
  if (error) return failed(error, "leer Shalom");
  const last = Date.parse(((reads ?? []) as { read_at: string }[])[0]?.read_at ?? "");
  if (Number.isFinite(last) && startedAt - last < MIN_BETWEEN_READS_MS) {
    return { notice: "Shalom se leyó hace menos de 5 minutos: la lista ya está al día." };
  }

  const admin = createAdminSupabase();
  const accounts = await loadShalomAccounts(admin, orgIds).catch(() => []);
  if (!accounts.length) return { error: "Ninguna tienda tiene cuenta de Shalom Pro. Cárgala en Ajustes → Tienda → Shalom." };
  const reports = [];
  for (const account of accounts) {
    reports.push(await refreshUnregisteredGuides(admin, account, { deadlineMs: startedAt + READ_BUDGET_MS }));
  }
  console.info("[shalom-guias] a mano", JSON.stringify(reports));
  revalidatePath(PATH);
  const unread = reports.find((r) => r.listado === 0 || (r.errores.length && !r.sinRegistrar && !r.anuladas));
  if (unread?.errores.length) return { error: `No se pudo leer Shalom: ${unread.errores[0]}` };
  const total = reports.reduce((n, r) => n + r.listado, 0);
  const missing = reports.reduce((n, r) => n + r.sinRegistrar, 0);
  const unknown = reports.reduce((n, r) => n + Object.values(r.rechazos).reduce((a, b) => a + b, 0), 0);
  return {
    notice:
      `Listo: ${total.toLocaleString("es-PE")} guías leídas, ${missing} que Kapta no tiene.` +
      (unknown ? ` Shalom no dio el estado de ${unknown}.` : ""),
  };
}
