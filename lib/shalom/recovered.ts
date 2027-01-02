// La guía que vuelve a contestar después de días callada (MOM §12, 02-01-2027).
//
// EL CASO. Desde el 14-12-2026 Shalom dejó de resolver por el OSE ID solo las
// guías que ya se habían movido. 25 guías hechas a mano quedaron sin estado,
// algunas 19 días. Al volver a leerlas, el cron las ve «pasar» a tránsito o a la
// agencia y encolaría el WhatsApp de ese momento con semanas de atraso.
//
// LA REGLA (decisión del owner: «Corregir sin avisos»). El estado se escribe
// igual, con su fecha real; el aviso del hito que ya pasó no sale, ni el
// recordatorio que ya tocaba. Lo que venga después —llega a la agencia, cumple el
// día 7— avisa como siempre: eso ya no es atrasado.

import type { SupabaseClient } from "@supabase/supabase-js";
import { AGENCY_AVAILABLE_STATES } from "@/lib/order-master-filters";
import { SHALOM_ORIGIN } from "@/lib/shalom/origin";
import { REMINDER_STAGES } from "@/lib/shalom/pickup-reminder";
import { shalomInstant } from "@/lib/shalom/unregistered";
import type { NoticeKind } from "@/lib/shalom/transit-notify";

const HOUR = 3_600_000;

/** Horas sin que Shalom conteste para que su respuesta cuente como recuperada. */
export const RECOVERED_SILENCE_HOURS = 48;
/** Horas desde el hito para que su aviso ya sea atrasado. */
export const LATE_NOTICE_HOURS = 24;

export const LATE_NOTICE_REASON = "Shalom estuvo sin dar el estado de esta guía: el aviso saldría atrasado";

/** ¿Llevaba días sin contestar? La que nunca contestó, desde que se registró. */
export function wasSilent(
  guide: { last_report_at?: string | null; created_at?: string | null },
  nowIso: string,
): boolean {
  const last = Date.parse(guide.last_report_at ?? guide.created_at ?? "");
  return Number.isFinite(last) && Date.parse(nowIso) - last > RECOVERED_SILENCE_HOURS * HOUR;
}

/**
 * ¿El aviso de este hito saldría con atraso por culpa del rastreo? Dos casos:
 *
 *   - la que llevaba días callada (`wasSilent`);
 *   - la HECHA A MANO que Kapta ya tenía cuando pasó el hito. Por el OSE ID Shalom
 *     a veces no callaba: contestaba «registrada» con la caja ya en la agencia. El
 *     02-01-2027 cuatro avisos salieron hasta 22 días tarde por esto.
 *
 * La que se registra en Kapta DESPUÉS del hito no es atraso del rastreo: su aviso
 * es el primero que la clienta puede recibir, y sale.
 */
export function trackedLate(
  guide: { last_report_at?: string | null; created_at?: string | null; created_via?: string | null },
  milestoneAt: string | null,
  nowIso: string,
): boolean {
  if (wasSilent(guide, nowIso)) return true;
  if (guide.created_via !== SHALOM_ORIGIN.manual) return false;
  const at = Date.parse(shalomInstant(milestoneAt) ?? "");
  const since = Date.parse(guide.created_at ?? "");
  return Number.isFinite(at) && Number.isFinite(since) && since <= at;
}

/**
 * Los avisos que no deben salir por este hito. Pura. Vacío si el hito es de hoy:
 * ese aviso llega a tiempo. Sin fecha del hito no se sabe, y no sale.
 */
export function lateNoticeKinds(pickupState: string, milestoneAt: string | null, nowIso: string): NoticeKind[] {
  const at = Date.parse(shalomInstant(milestoneAt) ?? "");
  const hours = Number.isFinite(at) ? (Date.parse(nowIso) - at) / HOUR : Number.POSITIVE_INFINITY;
  if (hours <= LATE_NOTICE_HOURS) return [];
  if (pickupState === "en_transito") return ["transito"];
  if (!(AGENCY_AVAILABLE_STATES as readonly string[]).includes(pickupState)) return [];
  return ["disponible", ...REMINDER_STAGES.shalom.filter((s) => hours / 24 >= s.day).map((s) => s.kind)];
}

/**
 * Deja esos avisos cerrados en la cola, con el motivo: la unique de guía y tipo
 * impide que nadie los vuelva a encolar. Uno que ya salió no se toca. Devuelve el
 * error, y quien llama no escribe el estado: mejor media hora más sin estado que
 * un WhatsApp de hace dos semanas.
 */
export async function silenceLateNotices(
  admin: SupabaseClient,
  guide: { id: string; store_id: string; order_id: string | null },
  kinds: readonly NoticeKind[],
): Promise<string | null> {
  if (!kinds.length) return null;
  const { error } = await admin.from("shalom_transit_notifications").upsert(
    kinds.map((kind) => ({
      store_id: guide.store_id,
      shipment_id: guide.id,
      order_id: guide.order_id,
      kind,
      courier: "shalom",
      status: "skipped",
      error: LATE_NOTICE_REASON,
    })),
    { onConflict: "shipment_id,kind", ignoreDuplicates: true },
  );
  return error?.message ?? null;
}
