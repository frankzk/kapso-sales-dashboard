// Las llamadas de Anura en la base («Llamar con Anura», fase 1). SERVIDOR.
//
// Pedir la llamada (`placeAnuraCall`), soltar las que Anura nunca avisó
// (`releaseStaleAnuraCalls`), dejar el hecho en el historial del pedido
// (`recordAnuraOrderFact`) y la vista que recibe la ficha (`anuraCallLive`).
// Reciben el cliente service-role ya autorizado: quién puede lo decide la
// acción que los llama.

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requestClick2Dial, type Click2DialErrorKind } from "@/lib/anura/click2dial";
import {
  ANURA_STALE_REASON,
  ANURA_STALE_REQUEST_MS,
  ANURA_OUTGOING_MODES,
  ANURA_STATUS_HINT,
  ANURA_STATUS_LABEL,
  ANURA_STUCK_CALL_MS,
  ANURA_STUCK_REASON,
  anuraBusyError,
  anuraCallNote,
  anuraCallReading,
  anuraRingSeconds,
  type AnuraCallReading,
  anuraReachedHistory,
  anuraCustoms,
  isAnuraActive,
  maskPhone,
  type AnuraCallMode,
  type AnuraCallStatus,
  type AnuraDirection,
  type AnuraRecordingStatus,
} from "@/lib/anura/events";
import { ANURA_UNDIALED_REASON, ANURA_UNDIALED_RESERVATION_MS } from "@/lib/anura/pool";

/** Lo que se lee de `anura_calls`. */
export interface AnuraCallRow {
  id: string;
  org_id: string;
  store_id: string | null;
  order_id: string | null;
  user_id: string | null;
  mode: AnuraCallMode;
  direction: AnuraDirection;
  extension: string | null;
  phone: string | null;
  status: AnuraCallStatus;
  status_rank: number;
  anura_call_id: string | null;
  anura_status: string | null;
  bill_seconds: number | null;
  answer_extension: string | null;
  was_recorded: boolean | null;
  failure_reason: string | null;
  closed_by_timeout: boolean;
  recording_status: AnuraRecordingStatus;
  recording_path: string | null;
  recording_expires_at: string | null;
  recording_attempts: number | null;
  requested_at: string;
  started_at: string | null;
  answered_at: string | null;
  ended_at: string | null;
  last_event_at: string | null;
  /** Kapta reservó una línea compartida (0313). Null: anexo propio o de antes. */
  reserved_at?: string | null;
  /** Kapta pidió el Click2Dial (0313). */
  dialed_at?: string | null;
}

/** Las salientes que pide Kapta (`ANURA_OUTGOING_MODES`). */
export type AnuraOutgoingMode = (typeof ANURA_OUTGOING_MODES)[number];
export { ANURA_OUTGOING_MODES };

export const ANURA_CALL_COLUMNS =
  "id,org_id,store_id,order_id,user_id,mode,direction,extension,phone,status,status_rank,anura_call_id,anura_status," +
  "bill_seconds,answer_extension,was_recorded,failure_reason,closed_by_timeout,recording_status,recording_path," +
  "recording_expires_at,recording_attempts,requested_at,started_at,answered_at,ended_at,last_event_at,reserved_at,dialed_at";

// ---------------------------------------------------------------------------
// Lo que recibe la ficha
// ---------------------------------------------------------------------------

/** El estado de una llamada para la ficha (sondeo y tarjeta). Sin el número entero. */
export interface AnuraCallLive {
  id: string;
  mode: AnuraCallMode;
  /** El pedido de la llamada (null en una prueba o una entrante). */
  orderId: string | null;
  /**
   * Ya dejó su hecho en el historial del pedido: terminó con un aviso de fin
   * de Anura (`anuraReachedHistory`). Una petición rechazada o cerrada sola
   * por Kapta no.
   */
  inHistory: boolean;
  status: AnuraCallStatus;
  statusLabel: string;
  /** Ayuda mientras está viva; null al terminar. */
  hint: string | null;
  active: boolean;
  extension: string | null;
  toMasked: string;
  billSeconds: number | null;
  failureReason: string | null;
  requestedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  recordingStatus: AnuraRecordingStatus;
  /**
   * Kapta la cerró sola por su plazo (sin avisos de Anura), no Anura. Con el
   * teléfono de Kapta ya en la llamada, la ficha no cuelga por esto.
   */
  closedByTimeout: boolean;
  /** Cuánto sonó antes de contestar (o de terminar). */
  ringSeconds?: number | null;
  /** Una «contestada» que no fue conversación: posible buzón, o se cortó al instante. */
  reading?: AnuraCallReading | null;
}

export function anuraCallLive(row: AnuraCallRow): AnuraCallLive {
  return {
    id: row.id,
    mode: row.mode,
    orderId: row.order_id,
    inHistory: anuraReachedHistory(row),
    status: row.status,
    statusLabel: ANURA_STATUS_LABEL[row.status],
    hint: ANURA_STATUS_HINT[row.status] ?? null,
    active: isAnuraActive(row.status),
    extension: row.extension,
    toMasked: maskPhone(row.phone),
    billSeconds: row.bill_seconds,
    failureReason: row.failure_reason,
    requestedAt: row.requested_at,
    answeredAt: row.answered_at,
    endedAt: row.ended_at,
    recordingStatus: row.recording_status,
    closedByTimeout: Boolean(row.closed_by_timeout),
    ringSeconds: anuraRingSeconds(row),
    reading: anuraCallReading({ status: row.status, billSeconds: row.bill_seconds, ringSeconds: anuraRingSeconds(row) }),
  };
}

// ---------------------------------------------------------------------------
// Soltar lo que Anura nunca avisó
// ---------------------------------------------------------------------------

/**
 * Cierra como `fallida` (a) las `solicitada` sin ningún aviso a los 60 s de
 * pedir el Click2Dial («Anura no llegó a hacer la llamada»), (b) las reservas
 * de una línea compartida que no llegaron a pedirlo en 60 s («La llamada no
 * llegó a pedirse»: el navegador falló antes; no es un intento de contacto) y
 * (c) las vivas sin END a las 2 h. Se marcan `closed_by_timeout`: si el END
 * llega después, todavía cuenta (una reserva sin pedir no tiene END).
 * Acotado a una persona, a una llamada o a una org; `{ all: true }` (solo el
 * cron `/api/cron/anura-recordings`) suelta las de todas las organizaciones,
 * con las mismas reglas. Sin alcance no hace nada. Devuelve cuántas cerró.
 */
export async function releaseStaleAnuraCalls(
  admin: SupabaseClient,
  scope: StaleScope,
  now: Date = new Date(),
): Promise<number> {
  return (await releaseStaleAnuraCallsReport(admin, scope, now)).closed;
}

export type StaleScope = { userId?: string; callId?: string; orgId?: string; all?: true };

/**
 * Lo mismo, diciendo además si alguna de las pasadas falló en la base
 * (`failed`). La ficha no lo necesita (vuelve a intentarlo al abrirse); el
 * cron sí, para no reportar «0 liberadas» cuando en verdad no pudo escribir.
 */
export async function releaseStaleAnuraCallsReport(
  admin: SupabaseClient,
  scope: StaleScope,
  now: Date = new Date(),
): Promise<{ closed: number; failed: boolean }> {
  if (!scope.userId && !scope.callId && !scope.orgId && scope.all !== true) return { closed: 0, failed: false };
  const nowIso = now.toISOString();
  let closed = 0;
  let failed = false;
  /** `propio`: sin reserva (anexo propio o de antes) · `pedida`/`sin_pedir`: reserva de una línea compartida. */
  type Kind = "propio" | "pedida" | "sin_pedir" | null;
  const pass = async (statuses: AnuraCallStatus[], column: "requested_at" | "last_event_at" | "reserved_at" | "dialed_at", ms: number, reason: string, kind: Kind = null) => {
    let q = admin
      .from("anura_calls")
      .update({ status: "fallida", status_rank: 100, failure_reason: reason, closed_by_timeout: true, ended_at: nowIso })
      .in("status", statuses)
      .in("mode", [...ANURA_OUTGOING_MODES])
      .lt(column, new Date(now.getTime() - ms).toISOString());
    if (kind === "propio") q = q.is("reserved_at", null);
    if (kind === "pedida") q = q.not("reserved_at", "is", null);
    if (kind === "sin_pedir") q = q.is("dialed_at", null);
    if (scope.userId) q = q.eq("user_id", scope.userId);
    if (scope.callId) q = q.eq("id", scope.callId);
    if (scope.orgId) q = q.eq("org_id", scope.orgId);
    const { data, error } = await q.select("id");
    if (error) failed = true;
    else closed += (data ?? []).length;
  };
  // Con anexo propio (y las de antes de la 0313): desde que se pidió.
  await pass(["solicitada"], "requested_at", ANURA_STALE_REQUEST_MS, ANURA_STALE_REASON, "propio");
  // Línea compartida ya pedida: desde que se pidió el Click2Dial.
  await pass(["solicitada"], "dialed_at", ANURA_STALE_REQUEST_MS, ANURA_STALE_REASON, "pedida");
  // Línea compartida reservada que nunca llegó a pedirse: se suelta la línea.
  await pass(["solicitada"], "reserved_at", ANURA_UNDIALED_RESERVATION_MS, ANURA_UNDIALED_REASON, "sin_pedir");
  await pass(["sonando", "en_curso"], "last_event_at", ANURA_STUCK_CALL_MS, ANURA_STUCK_REASON);
  return { closed, failed };
}

/** La llamada viva de una persona (la más reciente), o null. */
export async function activeAnuraCallOf(admin: SupabaseClient, userId: string): Promise<AnuraCallRow | null> {
  const { data } = await admin
    .from("anura_calls")
    .select(ANURA_CALL_COLUMNS)
    .eq("user_id", userId)
    .in("mode", [...ANURA_OUTGOING_MODES])
    .lt("status_rank", 100)
    .order("requested_at", { ascending: false })
    .limit(1);
  return (((data ?? []) as unknown) as AnuraCallRow[])[0] ?? null;
}

// ---------------------------------------------------------------------------
// Pedir la llamada
// ---------------------------------------------------------------------------

/**
 * `ocupada`: quien llama ya tiene una viva · `linea_ocupada`: ese anexo ya
 * tiene una viva (de otra persona) · `lineas_ocupadas`: todas las líneas
 * compartidas tienen una · `sin_lineas`: no hay ninguna línea compartida
 * lista · `reserva`: la línea reservada se soltó antes de pedir la llamada (o
 * no hay reserva) · `base` · lo que respondió Click2Dial.
 */
export type AnuraStartErrorCode = "ocupada" | "linea_ocupada" | "lineas_ocupadas" | "sin_lineas" | "reserva" | "base" | Click2DialErrorKind;

export type AnuraStartResult =
  | { ok: true; callId: string; extension: string; toMasked: string }
  | { ok: false; error: string; code?: AnuraStartErrorCode; activeCallId?: string };

/**
 * Click2Dial no respondió (12 s) o se cortó la red: Anura pudo haber pedido la
 * llamada igual. La fila queda `solicitada` (la asesora no puede pedir otra
 * encima) y, si Anura no avisa nada, se cierra sola al minuto marcada
 * `closed_by_timeout`, así un fin que llegue tarde todavía se aplica.
 */
const AMBIGUOUS_CLICK2DIAL: readonly Click2DialErrorKind[] = ["tiempo", "red"];

/** El anexo ya tiene una llamada viva de otra persona (el índice por anexo de la 0313). */
export function anuraLineBusyError(extension: string): string {
  return `El anexo ${extension} ya tiene una llamada de Anura en curso. Intenta en un momento.`;
}

export interface PlaceAnuraCallInput {
  orgId: string;
  storeId: string | null;
  orderId: string | null;
  /** El lead de una llamada desde Leads (0361). */
  leadId?: string | null;
  userId: string;
  mode: AnuraOutgoingMode;
  extension: string;
  /** 9 dígitos (`anuraPeruCalled`). */
  phone: string;
  token: string;
}

export interface DialDeps {
  fetchImpl?: typeof fetch;
  now?: Date;
  timeoutMs?: number;
}

/**
 * Escribe la fila `solicitada` y pide el Click2Dial (anexo propio). Una sola
 * llamada viva por persona y una por anexo: la base lo sostiene con dos
 * índices únicos, y antes se sueltan las que Anura nunca avisó. Si Anura
 * rechaza, la fila queda `fallida` con el motivo (no es un intento de
 * contacto: no entra al historial del pedido). Si Anura no respondió o se
 * cortó la red, no se sabe si llamó: la fila sigue `solicitada` y se devuelve
 * su id para seguirla.
 */
export async function placeAnuraCall(admin: SupabaseClient, input: PlaceAnuraCallInput, deps: DialDeps = {}): Promise<AnuraStartResult> {
  const now = deps.now ?? new Date();
  await releaseStaleAnuraCalls(admin, { userId: input.userId }, now);
  const id = randomUUID();
  const { error: insertError } = await admin.from("anura_calls").insert({
    id,
    org_id: input.orgId,
    store_id: input.storeId,
    order_id: input.orderId,
    ...(input.leadId ? { lead_id: input.leadId } : {}),
    user_id: input.userId,
    mode: input.mode,
    direction: "out",
    extension: input.extension,
    phone: input.phone,
    status: "solicitada",
    status_rank: 0,
    requested_at: now.toISOString(),
    // Con anexo propio se pide en el acto: no hay reserva.
    dialed_at: now.toISOString(),
  });
  if (insertError) {
    if (insertError.code === "23505") {
      const active = await activeAnuraCallOf(admin, input.userId);
      if (active) return { ok: false, code: "ocupada", error: anuraBusyError(active.status), activeCallId: active.id };
      // No es de quien llama: el anexo ya tiene una viva de otra persona.
      return { ok: false, code: "linea_ocupada", error: anuraLineBusyError(input.extension) };
    }
    return { ok: false, code: "base", error: `No se pudo pedir la llamada: ${insertError.message}` };
  }
  return dialAnuraCall(admin, { id, mode: input.mode, extension: input.extension, phone: input.phone, token: input.token }, deps);
}

/**
 * Pide el Click2Dial de una fila `solicitada` ya escrita (la de un anexo
 * propio o la reserva de una línea compartida) y aplica lo que responde
 * Anura. Nunca vuelve a elegir anexo.
 */
export async function dialAnuraCall(
  admin: SupabaseClient,
  call: { id: string; mode: AnuraOutgoingMode; extension: string; phone: string; token: string },
  deps: DialDeps = {},
): Promise<AnuraStartResult> {
  const startedMs = Date.now();
  const placed = await requestClick2Dial(
    { token: call.token, called: call.phone, extension: call.extension, customs: anuraCustoms(call.id) },
    { fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs },
  );
  // Diagnóstico de la prueba real (06-11-2026): qué respondió Anura al
  // Click2Dial. Sin teléfono ni token; el detalle de un rechazo ya va sin token.
  console.log(
    `[anura-click2dial] ${JSON.stringify({
      call: call.id.slice(0, 8),
      mode: call.mode,
      ext: call.extension,
      ok: placed.ok,
      kind: placed.ok ? null : placed.kind,
      http: placed.ok ? 200 : placed.httpStatus,
      ms: Date.now() - startedMs,
    })}`,
  );
  if (!placed.ok && AMBIGUOUS_CLICK2DIAL.includes(placed.kind)) {
    return { ok: false, code: placed.kind, error: placed.error, activeCallId: call.id };
  }
  if (!placed.ok) {
    await admin
      .from("anura_calls")
      .update({ status: "fallida", status_rank: 100, failure_reason: placed.error, ended_at: new Date().toISOString() })
      .eq("id", call.id)
      .eq("status", "solicitada");
    return { ok: false, code: placed.kind, error: placed.error };
  }
  return { ok: true, callId: call.id, extension: call.extension, toMasked: maskPhone(call.phone) };
}

// ---------------------------------------------------------------------------
// El hecho en el historial del lead (Leads, 01-12-2026)
// ---------------------------------------------------------------------------

/**
 * Deja la línea en el historial del lead (`lead_calls`, tipo `system`) cuando
 * una llamada de lead termina. Es un HECHO, no la gestión: no cuenta como
 * intento ni cambia el estado; el resultado lo registra la asesora en
 * «Resultado de la llamada». El webhook la llama una sola vez (el paso a un
 * estado final es único por la concurrencia optimista de `applyToRow`). El
 * lead se lee aparte para no exigir la 0361 en las columnas de siempre.
 */
export async function recordAnuraLeadFact(admin: SupabaseClient, row: AnuraCallRow, now: Date = new Date()): Promise<string | null> {
  if (row.mode !== "lead" || !row.store_id || isAnuraActive(row.status)) return null;
  const { data, error: readError } = await admin.from("anura_calls").select("lead_id").eq("id", row.id).maybeSingle();
  if (readError) return readError.message;
  const leadId = (data as { lead_id?: string | null } | null)?.lead_id ?? null;
  if (!leadId) return null;
  const { error } = await admin.from("lead_calls").insert({
    lead_id: leadId,
    store_id: row.store_id,
    vendedora: row.user_id,
    kind: "system",
    occurred_at: row.ended_at ?? now.toISOString(),
    // «Llamada con Anura al ***·123 (anexo 102): contestó, 1 min 20 s…».
    note: anuraCallNote({
      status: row.status,
      billSeconds: row.bill_seconds,
      phone: row.phone,
      extension: row.extension,
      failureReason: row.failure_reason,
      ringSeconds: anuraRingSeconds(row),
    }),
  });
  return error ? error.message : null;
}

// ---------------------------------------------------------------------------
// El hecho en el historial del pedido
// ---------------------------------------------------------------------------

export const ANURA_ORDER_EVENT_KIND = "anura_call";

/**
 * Deja `anura_call` en `order_events` cuando una llamada de un pedido termina
 * (igual que `browser_call`, MOM §8.5): quién, a qué número (enmascarado en
 * la nota), con qué anexo, si contestó y cuánto se habló. Una sola vez por
 * llamada. Es un hecho, no la gestión: no recalcula el pedido.
 */
export async function recordAnuraOrderFact(admin: SupabaseClient, row: AnuraCallRow, now: Date = new Date()): Promise<string | null> {
  if (row.mode !== "pedido" || !row.order_id || !row.store_id || isAnuraActive(row.status)) return null;
  const { data: existing, error: readError } = await admin
    .from("order_events")
    .select("id")
    .eq("order_id", row.order_id)
    .eq("kind", ANURA_ORDER_EVENT_KIND)
    .eq("payload->>anura_call_id", row.id)
    .limit(1);
  if (readError) return readError.message;
  if (existing?.length) return null;
  const { error } = await admin.from("order_events").insert({
    store_id: row.store_id,
    order_id: row.order_id,
    kind: ANURA_ORDER_EVENT_KIND,
    occurred_at: (row.ended_at ?? now.toISOString()),
    actor: row.user_id,
    source: "anura",
    note: anuraCallNote({
      status: row.status,
      billSeconds: row.bill_seconds,
      phone: row.phone,
      extension: row.extension,
      failureReason: row.failure_reason,
      ringSeconds: anuraRingSeconds(row),
    }),
    payload: {
      anura_call_id: row.id,
      cdr_id: row.anura_call_id,
      status: row.status,
      answered: row.status === "contestada",
      bill_seconds: row.bill_seconds ?? 0,
      anura_status: row.anura_status,
      extension: row.extension,
      to: row.phone,
    },
  });
  return error ? error.message : null;
}
