// «Devolvieron la llamada» (owner, 08-12-2026, sobre la llamada perdida de Anura de lib/anura/inbound-lead.ts).
//
// EL PEDIDO. «cómo se hace para que el leads le salga a quien llamó que esta persona está volviendo a llamar y que
// quede, digamos, en un segmento» → «ambas». Hasta hoy, cuando la clienta devolvía la llamada y nadie contestaba, el
// lead subía a «Atender ahora» con «Te devolvió la llamada», igual para todas, y la chapa se iba en cuanto alguien lo
// gestionaba.
//
// LA REGLA.
//   · El lead guarda cuándo devolvió la llamada (`callback_at`), cuántas veces (`callback_count`) y a quién se la
//     devolvía (`callback_user_id`): la última asesora que la llamó desde Kapta con Anura antes de ese momento; si
//     no hay, la última que registró una llamada en su historial. Si tampoco, nadie (la chapa no nombra a nadie).
//   · La fila lo dice según quién mira: a esa asesora, «Te devolvió la llamada»; a las demás, «Devolvió la llamada a
//     {nombre}». Mientras el lead está en «Atender ahora» la chapa es roja; ya atendido, solo se ve en la pestaña.
//   · Pestaña «📞 Devolvieron la llamada»: los leads con `callback_at` en los últimos 7 días, el más reciente
//     primero, aunque ya se hayan atendido. No la filtra el reparto: es un segmento para mirar, como Ganados.
//   · Al entrar a Leads, la asesora ve un aviso con los suyos que siguen esperando (24 h, como la chapa).
//   · En Kapso el contacto de WhatsApp gana la etiqueta `devolvio_llamada` (para campañas). Si Kapso no responde,
//     no pasa nada: el lead ya quedó marcado.
//
// Pura: sin base ni red.

import { ANURA_MISSED_CALL_HANDOFF } from "@/lib/anura/inbound-lead";

/** Días que un lead se queda en «Devolvieron la llamada». */
export const LEAD_CALLBACK_DAYS = 7;

/** La etiqueta del contacto en Kapso. */
export const LEAD_CALLBACK_KAPSO_TAG = "devolvio_llamada";

/** El título de la pestaña. */
export const LEAD_CALLBACK_VIEW_TITLE = "📞 Devolvieron la llamada";

/** Horas que el aviso y la chapa roja siguen (las mismas que «Atender ahora»). */
export const LEAD_CALLBACK_ALERT_HOURS = 24;

export interface CallbackLead {
  callback_at?: string | null;
  callback_user_id?: string | null;
  callback_count?: number | null;
  handoff_reason?: string | null;
  needs_attention?: boolean | null;
  handoff_at?: string | null;
}

/** Desde cuándo cuenta la pestaña. */
export function callbackSinceIso(nowMs: number, days = LEAD_CALLBACK_DAYS): string {
  return new Date(nowMs - days * 86_400_000).toISOString();
}

/** ¿El lead está en «Devolvieron la llamada»? */
export function inCallbackView(lead: CallbackLead, nowMs: number, days = LEAD_CALLBACK_DAYS): boolean {
  const at = Date.parse(lead.callback_at ?? "");
  return Number.isFinite(at) && at >= nowMs - days * 86_400_000;
}

/** ¿Sigue esperando en «Atender ahora» por la llamada perdida? (la misma regla que la chapa roja). */
export function callbackPending(lead: CallbackLead, nowMs: number, hours = LEAD_CALLBACK_ALERT_HOURS): boolean {
  if (lead.handoff_reason !== ANURA_MISSED_CALL_HANDOFF || !lead.needs_attention || !lead.handoff_at) return false;
  const at = Date.parse(lead.handoff_at);
  return Number.isFinite(at) && at >= nowMs - hours * 3_600_000;
}

/** El nombre corto de la asesora: «Grace» de «Grace Huamán»; sin nombre, null. */
function firstName(name: string | null | undefined): string | null {
  const n = (name ?? "").trim();
  if (!n) return null;
  return n.split(/\s+/)[0]!;
}

export interface CallbackBadge {
  label: string;
  /** La chapa es de quien mira. */
  mine: boolean;
  /** Roja: sigue en «Atender ahora». */
  pending: boolean;
  title: string;
}

/**
 * La chapa de la fila según quién mira. Null si no va: el lead no devolvió la llamada, o ya se atendió y no estamos en
 * la pestaña. Pura.
 */
export function callbackBadge(
  lead: CallbackLead,
  input: { nowMs: number; currentUserId: string | null; names: Readonly<Record<string, string>>; inView?: boolean; context?: string | null },
): CallbackBadge | null {
  const pending = callbackPending(lead, input.nowMs);
  if (!pending && !(input.inView && inCallbackView(lead, input.nowMs))) return null;
  const owner = lead.callback_user_id ?? null;
  const mine = !!owner && owner === input.currentUserId;
  const times = (lead.callback_count ?? 0) > 1 ? ` (${lead.callback_count} veces)` : "";
  const name = owner ? firstName(input.names[owner]) : null;
  const label = mine
    ? `Te devolvió la llamada${times}`
    : name
      ? `Devolvió la llamada a ${name}${times}`
      : `Devolvió la llamada${times}`;
  const who = mine ? "Te buscaba a ti: fuiste la última que la llamó." : name ? `Buscaba a ${input.names[owner!]}: fue la última que la llamó.` : "No se sabe a quién buscaba.";
  const title = [input.context, who].filter(Boolean).join(" ");
  return { label, mine, pending, title };
}

/**
 * A quién le devolvía la llamada: la última llamada de Anura que una asesora le hizo desde Kapta hasta ese momento;
 * si no hay, la última llamada registrada en su historial. Null si ninguna. Pura.
 */
export function pickCallbackAdvisor(input: {
  at: string;
  anura: readonly { user_id: string | null; requested_at: string | null }[];
  calls: readonly { vendedora: string | null; occurred_at: string | null }[];
}): string | null {
  const atMs = Date.parse(input.at);
  const until = Number.isFinite(atMs) ? atMs : Number.POSITIVE_INFINITY;
  const latest = <T>(rows: readonly T[], user: (r: T) => string | null, when: (r: T) => string | null): string | null => {
    let best: { user: string; ms: number } | null = null;
    for (const r of rows) {
      const u = user(r);
      const ms = Date.parse(when(r) ?? "");
      if (!u || !Number.isFinite(ms) || ms > until) continue;
      if (!best || ms > best.ms) best = { user: u, ms };
    }
    return best?.user ?? null;
  };
  return (
    latest(input.anura, (r) => r.user_id, (r) => r.requested_at) ??
    latest(input.calls, (r) => r.vendedora, (r) => r.occurred_at)
  );
}

/**
 * Los metadatos del contacto de Kapso con la etiqueta agregada, sin tocar lo demás. `changed` es false si ya la
 * tenía (no hace falta escribir). Las etiquetas pueden venir como lista o como texto separado por comas. Pura.
 */
export function withContactTag(metadata: unknown, tag: string): { changed: boolean; metadata: Record<string, unknown> } {
  const base = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? { ...(metadata as Record<string, unknown>) } : {};
  const raw = base.tags;
  const tags = (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [])
    .map((t) => String(t ?? "").trim())
    .filter(Boolean);
  if (tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return { changed: false, metadata: { ...base, tags } };
  return { changed: true, metadata: { ...base, tags: [...tags, tag] } };
}

/** Los suyos que siguen esperando, para el aviso al entrar a Leads. Pura. */
export function myPendingCallbacks<T extends CallbackLead & { id: string }>(rows: readonly T[], me: string | null, nowMs: number): T[] {
  if (!me) return [];
  return rows
    .filter((r) => r.callback_user_id === me && callbackPending(r, nowMs))
    .sort((a, b) => (b.handoff_at ?? "").localeCompare(a.handoff_at ?? ""));
}

/** Las asesoras a nombrar en las chapas de la lista (se suman a las de «Tomado» en el mapa de nombres). Pura. */
export function callbackHolders(rows: Iterable<CallbackLead>, nowMs: number = Date.now()): string[] {
  const ids = new Set<string>();
  for (const r of rows) if (r.callback_user_id && inCallbackView(r, nowMs)) ids.add(r.callback_user_id);
  return [...ids];
}
