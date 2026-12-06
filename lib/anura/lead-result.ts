// El resultado que Kapta SUGIERE en «Resultado de la llamada» del lead cuando
// una llamada con Anura no llegó a ser una conversación (MOM §8.7, 01-12-2026).
// Puro y sin módulos de Node: lo importa el cajón de Leads.
//
// Solo se sugiere (el chip queda preseleccionado y la asesora guarda): nunca se
// registra solo, porque el resultado es la gestión y la gestión es suya. Medido
// con las primeras llamadas del 01-12-2026: de 64 «no contestó» de Anura, las
// asesoras registraron «No contestó» en casi todas; y de las 10 «contestadas»
// de 4 s o menos, ninguna fue una conversación.

import { anuraCallReading, anuraVoicemailWords, type AnuraCallStatus } from "@/lib/anura/events";

/** Pasado este rato, una llamada vieja ya no sugiere nada al abrir el lead. */
export const ANURA_SUGGESTION_MAX_AGE_MS = 15 * 60_000;

/** Los tipos de `lead_calls` que son un resultado registrado por una persona. */
const RESULT_KINDS = new Set(["call", "sale"]);

export interface AnuraLeadResultSuggestion {
  /** La llamada que lo sugiere: una sugerencia por llamada. */
  callId: string;
  /** El estado de «Resultado de la llamada» que se preselecciona. */
  status: "no_responde" | "buzon";
  /** Por qué, dicho a la asesora. */
  reason: string;
}

export function anuraLeadResultSuggestion(
  call: {
    id: string;
    active: boolean;
    status: AnuraCallStatus;
    billSeconds: number | null;
    ringSeconds?: number | null;
    requestedAt: string;
    endedAt: string | null;
  } | null,
  /** El historial del lead (`lead_calls`); null mientras carga: todavía no se sabe. */
  registered: readonly { kind: string; occurred_at?: string | null }[] | null,
  nowMs: number,
): AnuraLeadResultSuggestion | null {
  if (!call || call.active || !registered) return null;
  const ended = Date.parse(call.endedAt ?? call.requestedAt);
  if (!Number.isFinite(ended) || nowMs - ended > ANURA_SUGGESTION_MAX_AGE_MS) return null;
  // Ya registró un resultado después de esa llamada: no hay nada que sugerir.
  // (una fila recién guardada sin fecha cuenta como «de ahora»).
  if (registered.some((r) => RESULT_KINDS.has(r.kind) && (r.occurred_at ? Date.parse(r.occurred_at) : nowMs) >= ended - 1_000)) return null;

  if (call.status === "no_contestada") return { callId: call.id, status: "no_responde", reason: "no contestó." };
  if (call.status === "ocupado") return { callId: call.id, status: "no_responde", reason: "daba ocupado." };
  const reading = anuraCallReading(call);
  if (reading === "posible_buzon") {
    return { callId: call.id, status: "buzon", reason: `${anuraVoicemailWords(call.ringSeconds, call.billSeconds)}.` };
  }
  if (reading === "se_corto") {
    return { callId: call.id, status: "no_responde", reason: `contestó y se cortó a los ${call.billSeconds ?? 0} s.` };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Aplicar la sugerencia al formulario sin pisar a la asesora
// ---------------------------------------------------------------------------

/** Lo que Kapta preseleccionó por su cuenta: de qué llamada y qué estado. */
export interface AutoSuggested {
  token: string;
  status: string;
}

/**
 * Qué hacer con el estado del formulario cuando cambia la sugerencia:
 *   · si la asesora eligió otra cosa, no se toca (y Kapta olvida lo suyo);
 *   · una sugerencia nueva se aplica una sola vez por llamada (`seen`): si la
 *     asesora la quitó, no vuelve;
 *   · si la sugerencia deja de valer (empezó otra llamada, o ya se registró) y
 *     el chip lo había puesto Kapta, se quita.
 * `status: null` = dejar el formulario como está.
 */
export function applyResultSuggestion(
  state: { current: string; auto: AutoSuggested | null; seen: ReadonlySet<string> },
  suggestion: AutoSuggested | null,
): { status: string | null; auto: AutoSuggested | null; markSeen: string | null } {
  const { current, auto } = state;
  const untouched = current === "" || (auto !== null && current === auto.status);
  if (!untouched) return { status: null, auto: null, markSeen: null };
  if (suggestion) {
    if (auto?.token === suggestion.token || state.seen.has(suggestion.token)) return { status: null, auto, markSeen: null };
    return { status: suggestion.status, auto: { token: suggestion.token, status: suggestion.status }, markSeen: suggestion.token };
  }
  if (auto) return { status: "", auto: null, markSeen: null };
  return { status: null, auto: null, markSeen: null };
}
