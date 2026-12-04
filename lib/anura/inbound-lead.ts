// Las llamadas que entran por Anura, en la ficha del lead (owner, 02-12-2026: «¿Quieres que Kapta registre las
// llamadas perdidas de Anura en la ficha del lead y lo marque como "te devolvió la llamada"?» → «siiiii»).
//
// EL CASO. Una clienta de Aurela escribió por la web a las 2:17 am; Grace la llamó con Anura a las 12:06 y 12:07 pm
// (1 y 5 s, no llegaron a hablar) y la dejó en «No responde». A las 5:12 pm la clienta devolvió la llamada al anexo
// 101 y nadie contestó. Anura avisó a Kapta (la entrante quedó en `anura_calls` como `perdida`, con el número
// enmascarado), pero no se ligaba a nadie: el lead seguía en «No responde» y la llamada solo se supo por el correo de
// Anura.
//
// LA REGLA. Cuando una entrante termina, Kapta busca el lead por el número que llamó (el mismo `phone` que guarda el
// lead, `51` + 9 dígitos) en las tiendas de la organización —Kenku y Aurela comparten la central— y:
//   · deja el hecho en el historial del lead (`lead_calls`, «system»), con el número enmascarado;
//   · si nadie contestó (`perdida`), lo sube a «Atender ahora» como lo hace el bot cuando deriva: `needs_attention`,
//     `handoff_reason = llamada_perdida`, `handoff_context` con a qué anexo y a qué hora llamó, `handoff_at` y
//     `last_interaction_at`. No cambia su estado: lo que la asesora haya registrado se conserva, y su próxima gestión
//     apaga la atención como siempre.
// Si el número no es de ningún lead no se escribe nada en Leads (queda en la bitácora del aviso).
//
// Pura: sin base ni red. La usa `lib/anura/webhook.ts`.

import { normalizePhone } from "@/lib/phone";

/** `leads.handoff_reason` de una llamada perdida: la fila dice «Te devolvió la llamada». */
export const ANURA_MISSED_CALL_HANDOFF = "llamada_perdida";

/** La chapa de la fila en Leads. */
export const ANURA_MISSED_CALL_BADGE = "Te devolvió la llamada";

/** El título del recuadro en la ficha del lead. */
export const ANURA_MISSED_CALL_TITLE = "Llamada perdida";

/** Días hacia atrás en que un lead cuenta como «el de esta llamada» si hay más de uno con el número. */
export const INBOUND_LEAD_RECENT_DAYS = 30;

/**
 * El número que llamó, en el formato del lead (`51` + 9 dígitos), o null si no sirve para buscar: oculto, fijo corto
 * o ya enmascarado. Un móvil peruano de 9 dígitos gana el `51`; uno con `51` o `0051` queda igual.
 */
export function inboundLeadPhone(calling: string | null | undefined): string | null {
  const raw = String(calling ?? "");
  if (raw.includes("•")) return null;
  const phone = normalizePhone(raw);
  if (!phone || phone.length < 11) return null;
  return phone;
}

export interface InboundLeadCandidate {
  id: string;
  store_id: string;
  last_interaction_at: string | null;
}

/**
 * Qué leads son «de esta llamada». Normalmente hay uno; con la central compartida puede haber uno por tienda. Cuentan
 * los que tuvieron interacción en los últimos `INBOUND_LEAD_RECENT_DAYS` días; si ninguno, el más reciente (quien
 * llama es alguien con quien ya hablamos). Pura.
 */
export function pickInboundLeads<T extends InboundLeadCandidate>(leads: readonly T[], nowMs: number): T[] {
  if (!leads.length) return [];
  const cutoff = nowMs - INBOUND_LEAD_RECENT_DAYS * 86_400_000;
  const recent = leads.filter((l) => {
    const at = Date.parse(l.last_interaction_at ?? "");
    return Number.isFinite(at) && at >= cutoff;
  });
  if (recent.length) return recent;
  const newest = [...leads].sort((a, b) => (b.last_interaction_at ?? "").localeCompare(a.last_interaction_at ?? ""))[0]!;
  return [newest];
}

/** «5:12 p. m.» del instante en Lima (o la zona de la tienda). */
function horaLocal(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("es-PE", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
}

/** «mié 2/12» del instante en Lima (o la zona de la tienda). */
function diaLocal(iso: string, tz: string): string {
  const d = new Date(iso);
  const wd = new Intl.DateTimeFormat("es-PE", { timeZone: tz, weekday: "short" }).format(d).replace(".", "");
  const day = new Intl.DateTimeFormat("es-PE", { timeZone: tz, day: "numeric", month: "numeric" }).format(d);
  return `${wd} ${day}`;
}

function duracion(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

/**
 * La nota del historial del lead. Perdida: «Llamada perdida: el 98••••996 llamó a la central (anexo 101) y nadie
 * contestó. Devuélvele la llamada.»; contestada: «Llamada entrante del 98••••996 (anexo 101): contestó, 1 min 20 s.».
 */
export function inboundLeadNote(input: {
  status: string;
  maskedPhone: string | null;
  extension: string | null;
  billSeconds: number | null;
}): string {
  const who = input.maskedPhone ? `el ${input.maskedPhone}` : "la clienta";
  const where = input.extension ? ` (anexo ${input.extension})` : "";
  if (input.status === "contestada") {
    return `Llamada entrante del ${input.maskedPhone ?? "número de la clienta"}${where}: contestó, ${duracion(input.billSeconds)}.`;
  }
  return `Llamada perdida: ${who} llamó a la central${where} y nadie contestó. Devuélvele la llamada.`;
}

/**
 * Lo que lee la asesora en «Atender ahora» (`leads.handoff_context`): «Llamó a la central (anexo 101) el mié 2/12 a
 * las 5:12 p. m. y nadie contestó. Devuélvele la llamada.»
 */
export function missedCallHandoffContext(input: { extension: string | null; at: string; tz?: string }): string {
  const tz = input.tz || "America/Lima";
  const where = input.extension ? ` (anexo ${input.extension})` : "";
  return `Llamó a la central${where} el ${diaLocal(input.at, tz)} a las ${horaLocal(input.at, tz)} y nadie contestó. Devuélvele la llamada.`;
}

/** ¿La fila de Leads lleva la chapa «Te devolvió la llamada»? Solo mientras está en «Atender ahora». Pura. */
export function showsMissedCallBadge(
  lead: { handoff_reason?: string | null; needs_attention?: boolean | null; handoff_at?: string | null },
  nowMs: number,
  freshHours = 24,
): boolean {
  if (lead.handoff_reason !== ANURA_MISSED_CALL_HANDOFF || !lead.needs_attention || !lead.handoff_at) return false;
  const at = Date.parse(lead.handoff_at);
  return Number.isFinite(at) && at >= nowMs - freshHours * 3_600_000;
}
