/**
 * Reasignar la cita de un lead (owner, 28-11-2026; migración 0358, MOM
 * «Bloques por asesora»). Lo puro: el aviso que ve quien no puede tomar el
 * lead, los errores de la reasignación y la línea que queda en el historial.
 *
 * La regla vive en la base (`reassign_lead_appointment`, `lead_appointment_booking`,
 * `lead_routing_scope`, `lead_manual_take_check`): coordinación (`leads.reassign`)
 * pasa la cita vigente a otra asesora de la tienda o la suelta para el reparto
 * normal. Vale para ESA cita; si se agenda otra fecha, manda la llamada nueva.
 */

/** Zona de Lima: todas las horas del aviso se dicen como las vive el equipo. */
const LIMA = "America/Lima";

const dayKey = (ms: number): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: LIMA, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/** «9:59», «0:30», «18:30»: la hora sin cero a la izquierda, como se dice. */
const hour = (ms: number): string => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: LIMA, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
};

const dayMonth = (ms: number): string => {
  const parts = new Intl.DateTimeFormat("es-PE", { timeZone: LIMA, day: "numeric", month: "short" }).formatToParts(new Date(ms));
  const day = parts.find((p) => p.type === "day")?.value ?? "";
  const month = (parts.find((p) => p.type === "month")?.value ?? "").replace(".", "");
  return `${day} ${month}`;
};

/** «hoy a las 15:12», «mañana a las 9:00» o «el 2 dic a las 13:12», en hora de Lima. */
export function limaWhen(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const today = dayKey(nowMs);
  const tomorrow = dayKey(nowMs + 86_400_000);
  const day = dayKey(ms);
  if (day === today) return `hoy a las ${hour(ms)}`;
  if (day === tomorrow) return `mañana a las ${hour(ms)}`;
  return `el ${dayMonth(ms)} a las ${hour(ms)}`;
}

/** Horas después de la cita en las que la reserva se suelta sola (0322). */
const GRACE_MS = 2 * 3_600_000;

/**
 * El aviso de «No se pudo tomar el lead» cuando otra asesora tiene la cita.
 * Dice con quién, cuándo es la cita y CUÁNDO se suelta sola, para que nadie
 * tenga que adivinar. Quien puede reasignar lo sabe; quien no, sabe a quién pedirlo.
 */
export function appointmentLockMessage(input: {
  holderName: string | null;
  /** Cuándo se suelta sola (`releasesAt` de `lead_manual_take_check`). */
  releasesAt: string | null;
  /** ¿La retiene porque la clienta acaba de escribir? (10 minutos, 0351). */
  byReply: boolean;
  canReassign: boolean;
  nowMs: number;
}): string {
  const who = input.holderName?.trim() || "otra asesora";
  const tail = input.canReassign
    ? "Puedes reasignarla con «Reasignar cita»."
    : "Si no puede esperar, pide a coordinación que la reasigne.";
  if (!input.releasesAt || !Number.isFinite(Date.parse(input.releasesAt))) {
    return `Este lead tiene una cita vigente con ${who}. ${tail}`;
  }
  if (input.byReply) {
    return `La clienta acaba de escribir y el lead vuelve a ${who}, que agendó la llamada: es suyo hasta ${limaWhen(input.releasesAt, input.nowMs)}. ${tail}`;
  }
  const appointmentAt = new Date(Date.parse(input.releasesAt) - GRACE_MS).toISOString();
  return `Este lead tiene una cita con ${who} ${limaWhen(appointmentAt, input.nowMs)}. Se suelta sola ${limaWhen(input.releasesAt, input.nowMs)}, o 10 minutos después de que la clienta escriba. ${tail}`;
}

/** Lo que dice la base cuando no reasigna, en palabras de quien lo intentó. */
export const REASSIGN_ERROR: Record<string, string> = {
  store: "Sin acceso a la tienda de este lead.",
  sin_cita: "Este lead ya no tiene una cita que reasignar: lo toma quien le toque.",
  vencida: "La cita venció hace más de 2 horas: el lead ya está libre para quien le toque.",
  misma: "La cita ya es de esa asesora.",
  destino: "Esa persona no puede vender en esta tienda. Elige otra asesora.",
};

export function reassignErrorMessage(reason: string | null | undefined): string {
  return (reason && REASSIGN_ERROR[reason]) || "No se pudo reasignar la cita. Intenta nuevamente.";
}

/**
 * La línea del historial del lead (`lead_calls`, tipo `system`). Con nombres y
 * la hora de la cita, para que cualquiera entienda después por qué cambió de manos.
 */
export function reassignNote(input: {
  followupAt: string;
  fromName: string | null;
  toName: string | null;
  actorName: string | null;
  reason?: string | null;
  nowMs: number;
}): string {
  const from = input.fromName?.trim() || "otra asesora";
  const actor = input.actorName?.trim() || "coordinación";
  const when = limaWhen(input.followupAt, input.nowMs).replace(/^el /, "");
  const base = input.toName
    ? `Cita (${when}) reasignada de ${from} a ${input.toName.trim()} por ${actor}`
    : `Cita (${when}) de ${from} soltada por ${actor}: la toma quien le toque`;
  const reason = input.reason?.trim();
  return reason ? `${base} · ${reason.slice(0, 200)}` : base;
}

/** Motivo opcional: hasta 200 caracteres, sin saltos de línea. */
export function cleanReassignReason(reason: string | null | undefined): string | null {
  const text = (reason ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 200) : null;
}
