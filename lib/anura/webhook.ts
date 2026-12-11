// Los avisos de Anura («Llamar con Anura», fase 1). SERVIDOR.
//
// Anura manda START, TALK y END de cada llamada de los anexos con la
// plantilla de `ANURA_EVENT_TEMPLATE`, sin autenticación propia: el token va
// en la URL (`?org=<orgId>&t=<token>`, lib/anura/token.ts; también se acepta
// `Authorization: Bearer`).
//
//   · Token malo → 401. TODO lo demás → 200, aunque se ignore o falle: si no,
//     Anura reintenta. Lo ocurrido queda en `anura_webhook_events`.
//   · La llamada se encuentra primero por `custom1` (`kapta-<id>`) y después
//     por `callId` (el `cdrid`, que se guarda con el primer aviso).
//   · El rango solo sube; un aviso repetido no cambia nada (idempotente).
//   · Entrante sin fila: se registra como hecho informativo (`entrante`),
//     con el número enmascarado.
//   · Al terminar una entrante, va a la ficha del lead con ese número (owner,
//     02-12-2026, lib/anura/inbound-lead.ts): el hecho en su historial y, si
//     nadie contestó, el lead sube a «Atender ahora» («Te devolvió la llamada»).
//     Saliente que no se pidió desde Kapta: se ignora (como Rentabilify).
//   · Al terminar una llamada de pedido, el hecho va al historial del pedido;
//     si trae grabación de un host de Anura, se copia a Storage después de
//     responder (cualquier otro enlace se descarta y queda en la bitácora).

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ANURA_EVENT_RETENTION_DAYS,
  applyAnuraEvent,
  callIdFromCustom1,
  eventTarget,
  maskPhone,
  maskedEventPayload,
  normalizeAnuraExtension,
  parseAnuraEvent,
  type AnuraEvent,
  type AnuraTransition,
} from "@/lib/anura/events";
import { anuraWebhookTokenValid } from "@/lib/anura/token";
import { env } from "@/lib/env";
import { ANURA_CALL_COLUMNS, recordAnuraLeadFact, recordAnuraOrderFact, type AnuraCallRow } from "@/lib/anura/calls";
import { anuraCallCountsAsNoAnswer } from "@/lib/repro-provincia-anura";
import { RECORDING_CALL_COLUMNS, recordingExpiresAt, saveAnuraRecording, type RecordingCallRow } from "@/lib/anura/recording";
import {
  ANURA_MISSED_CALL_HANDOFF,
  inboundLeadNote,
  inboundLeadPhone,
  missedCallHandoffContext,
  pickInboundLeads,
} from "@/lib/anura/inbound-lead";
import { LEAD_CALLBACK_KAPSO_TAG, pickCallbackAdvisor } from "@/lib/lead-callback";
import { addKapsoContactTag } from "@/lib/kapso";
import { decryptOrNull } from "@/lib/crypto";

/** El cuerpo de un aviso es pequeño; más que esto no es de Anura. */
export const ANURA_WEBHOOK_MAX_BYTES = 32 * 1024;

export type AnuraWebhookOutcome = "aplicado" | "repetido" | "ignorado" | "error";

export interface AnuraWebhookInput {
  org: string | null;
  token: string | null;
  authorization?: string | null;
  body: string;
}

export interface AnuraWebhookDeps {
  admin: SupabaseClient;
  now?: Date;
  /** ENCRYPTION_KEY; por defecto la del entorno. */
  key?: string;
  /** Trabajo después de responder (`after` en la ruta). Sin él, se espera. */
  defer?: (work: () => Promise<unknown>) => void;
  fetchImpl?: typeof fetch;
  /** Hosts extra de grabación; por defecto `ANURA_RECORDING_HOSTS`. */
  extraRecordingHosts?: readonly string[];
}

export interface AnuraWebhookResult {
  status: 200 | 401;
  body: { ok: boolean; outcome?: AnuraWebhookOutcome; error?: string };
}

interface Processed {
  outcome: AnuraWebhookOutcome;
  detail: string;
  callId: string | null;
  recording?: { callId: string; url: string };
  /** Contactos de Kapso a etiquetar con `devolvio_llamada` después de responder (owner, 08-12-2026). */
  kapsoTags?: KapsoTagJob[];
}

/** Un contacto de WhatsApp a etiquetar en Kapso: la tienda (su clave), el número de la tienda y el de la clienta. */
export interface KapsoTagJob {
  storeId: string;
  phoneNumberId: string;
  waId: string;
}

/** Lo que dejó una entrante en Leads: el texto para la bitácora y los contactos a etiquetar. */
export interface InboundLeadOutcome {
  detail: string;
  kapsoTags: KapsoTagJob[];
}

function bearer(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(.+)$/i.exec((header ?? "").trim());
  return m ? m[1]!.trim() : null;
}

/**
 * Los anexos activos de la org que son de una persona: anexo → persona. Una
 * línea compartida (0313) no tiene dueña: una entrante a ella no la «toma
 * una asesora» (Kapta no recibe llamadas).
 */
async function advisorExtensions(admin: SupabaseClient, orgId: string): Promise<Map<string, string>> {
  const { data } = await admin.from("anura_extensions").select("extension,user_id").eq("org_id", orgId).eq("active", true);
  const out = new Map<string, string>();
  for (const r of (data ?? []) as { extension: string; user_id: string | null }[]) if (r.user_id) out.set(r.extension, r.user_id);
  return out;
}

async function findCall(admin: SupabaseClient, orgId: string, ev: AnuraEvent): Promise<{ row: AnuraCallRow | null; ours: boolean }> {
  const own = callIdFromCustom1(ev.custom1);
  if (own) {
    const { data } = await admin.from("anura_calls").select(ANURA_CALL_COLUMNS).eq("id", own).eq("org_id", orgId).maybeSingle();
    if (data) return { row: data as unknown as AnuraCallRow, ours: true };
  }
  if (ev.callId) {
    const { data } = await admin
      .from("anura_calls")
      .select(ANURA_CALL_COLUMNS)
      .eq("org_id", orgId)
      .eq("anura_call_id", ev.callId)
      .maybeSingle();
    if (data) return { row: data as unknown as AnuraCallRow, ours: true };
  }
  return { row: null, ours: own !== null };
}

/** Lo que el aviso escribe en la fila, además del estado. */
function patchFor(row: AnuraCallRow, ev: AnuraEvent, t: AnuraTransition | null, exts: Map<string, string>, now: Date): Record<string, unknown> {
  const nowIso = now.toISOString();
  const patch: Record<string, unknown> = { last_event_at: nowIso };
  if (!row.anura_call_id && ev.callId) patch.anura_call_id = ev.callId;
  if (!t) return patch;
  patch.status = t.status;
  patch.status_rank = t.rank;
  patch.closed_by_timeout = false;
  patch.failure_reason = t.failureReason;
  if (!row.started_at) patch.started_at = nowIso;
  if ((t.status === "en_curso" || t.status === "contestada") && !row.answered_at) patch.answered_at = nowIso;
  if (t.final) {
    patch.ended_at = nowIso;
    patch.bill_seconds = ev.billSeconds;
    patch.anura_status = ev.status;
    patch.answer_extension = normalizeAnuraExtension(ev.answerExtension);
    patch.was_recorded = ev.wasRecorded;
    if (row.direction === "in" && !row.user_id && ev.answerExtension && exts.has(ev.answerExtension)) {
      patch.user_id = exts.get(ev.answerExtension);
    }
    if (ev.recordingUrl && row.recording_status !== "guardada") {
      patch.recording_status = "pendiente";
      patch.recording_expires_at = recordingExpiresAt(now);
      patch.recording_attempts = 0;
      patch.recording_error = null;
    }
  }
  return patch;
}

/** Aplica el aviso a una fila conocida, con concurrencia optimista sobre el estado. */
async function applyToRow(
  admin: SupabaseClient,
  initial: AnuraCallRow,
  ev: AnuraEvent,
  exts: Map<string, string>,
  now: Date,
): Promise<Processed> {
  let row = initial;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const t = applyAnuraEvent({ status: row.status, closedByTimeout: row.closed_by_timeout }, ev, row.direction, new Set(exts.keys()));
    const patch = patchFor(row, ev, t, exts, now);
    const { data, error } = await admin
      .from("anura_calls")
      .update(patch)
      .eq("id", row.id)
      .eq("status", row.status)
      .select(ANURA_CALL_COLUMNS);
    if (error) return { outcome: "error", detail: `No se pudo actualizar la llamada: ${error.message}`.slice(0, 200), callId: row.id };
    const updated = ((data ?? []) as unknown as AnuraCallRow[])[0];
    if (!updated) {
      // Otro aviso la movió entre la lectura y la escritura: se vuelve a leer.
      const { data: fresh } = await admin.from("anura_calls").select(ANURA_CALL_COLUMNS).eq("id", row.id).maybeSingle();
      if (!fresh) return { outcome: "ignorado", detail: "La llamada ya no existe.", callId: null };
      row = fresh as unknown as AnuraCallRow;
      continue;
    }
    if (!t) return { outcome: "repetido", detail: "Sin cambio: aviso repetido o fuera de orden.", callId: row.id };
    let detail = `${row.status} → ${t.status}`;
    let kapsoTags: KapsoTagJob[] = [];
    if (t.final) {
      if (updated.direction === "in") {
        const inbound = await recordInboundOnLead(admin, updated, ev, now);
        detail += inbound.detail;
        kapsoTags = inbound.kapsoTags;
      } else if (updated.mode === "lead") {
        const factError = await recordAnuraLeadFact(admin, updated, now);
        if (factError) detail += ` (historial del lead: ${factError.slice(0, 120)})`;
      } else {
        const factError = await recordAnuraOrderFact(admin, updated, now);
        if (factError) detail += ` (historial del pedido: ${factError.slice(0, 120)})`;
        // Sin respuesta → «No contesta» en la guía Pendiente del pedido, una vez
        // por día (owner, 11-12-2026, lib/repro-provincia-anura-server.ts). Nunca
        // tumba el aviso: la llamada ya quedó aplicada.
        if (anuraCallCountsAsNoAnswer(updated)) {
          try {
            const { registerAnuraNoAnswerOnGuide } = await import("@/lib/repro-provincia-anura-server");
            const attempt = await registerAnuraNoAnswerOnGuide(admin, updated, now);
            if (attempt) detail += ` (${attempt})`;
          } catch (e) {
            detail += ` (gestión automática: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)})`;
          }
        }
      }
    }
    return {
      outcome: "aplicado",
      detail,
      callId: row.id,
      ...(t.final && ev.recordingUrl && updated.recording_status === "pendiente" ? { recording: { callId: row.id, url: ev.recordingUrl } } : {}),
      ...(kapsoTags.length ? { kapsoTags } : {}),
    };
  }
  return { outcome: "error", detail: "La llamada cambió tres veces mientras se aplicaba el aviso.", callId: row.id };
}

/**
 * Una entrante que terminó, en la ficha del lead con ese número (owner, 02-12-2026, lib/anura/inbound-lead.ts).
 *
 * Busca el lead por el número que llamó (`ev.calling`, que solo se lee aquí: la fila lo guarda enmascarado) en las
 * tiendas de la organización. Deja el hecho en su historial y, si nadie contestó, lo sube a «Atender ahora» sin
 * cambiarle el estado y guarda que devolvió la llamada y a quién (lib/lead-callback.ts). El final llega una sola vez
 * por llamada (el rango solo sube), así que el hecho no se repite. Nunca lanza: devuelve lo que pasó para la bitácora
 * del aviso y los contactos de Kapso a etiquetar después de responder.
 */
export async function recordInboundOnLead(admin: SupabaseClient, row: AnuraCallRow, ev: AnuraEvent, now: Date): Promise<InboundLeadOutcome> {
  const out = (detail: string, kapsoTags: KapsoTagJob[] = []): InboundLeadOutcome => ({ detail, kapsoTags });
  if (row.direction !== "in" || (row.status !== "perdida" && row.status !== "contestada")) return out("");
  try {
    const phone = inboundLeadPhone(ev.calling);
    if (!phone) return out(" · sin número para buscar el lead");
    const { data: stores, error: storesError } = await admin.from("stores").select("id,timezone").eq("org_id", row.org_id);
    if (storesError) return out(` · lead: ${storesError.message.slice(0, 100)}`);
    const tzByStore = new Map(((stores ?? []) as { id: string; timezone: string | null }[]).map((s) => [s.id, s.timezone || "America/Lima"]));
    if (!tzByStore.size) return out(" · sin tiendas en la organización");
    const { data: leads, error: leadsError } = await admin
      .from("leads")
      .select("id,store_id,status,last_interaction_at,wa_phone_number_id")
      .in("store_id", [...tzByStore.keys()])
      .eq("phone", phone);
    if (leadsError) return out(` · lead: ${leadsError.message.slice(0, 100)}`);
    type Pick = { id: string; store_id: string; status: string | null; last_interaction_at: string | null; wa_phone_number_id: string | null };
    const picks = pickInboundLeads((leads ?? []) as Pick[], now.getTime());
    if (!picks.length) return out(" · sin lead con ese número");

    const nowIso = now.toISOString();
    const at = row.ended_at ?? nowIso;
    const note = inboundLeadNote({ status: row.status, maskedPhone: row.phone, extension: row.extension, billSeconds: row.bill_seconds });
    const { error: factError } = await admin.from("lead_calls").insert(
      picks.map((l) => ({
        lead_id: l.id,
        store_id: l.store_id,
        // Contestada: la asesora del anexo que la tomó. Perdida: nadie.
        vendedora: row.status === "contestada" ? row.user_id : null,
        kind: "system",
        occurred_at: at,
        note,
      })),
    );
    if (factError) return out(` · historial del lead: ${factError.message.slice(0, 100)}`);
    if (row.status !== "perdida") return out(` · en el historial de ${picks.length} lead${picks.length === 1 ? "" : "s"}`);

    // «Atender ahora», por el mismo camino que el bot cuando deriva. Sin tocar el estado. El lead que espera la
    // validación de su Yape conserva su motivo (la pestaña Yape lo lee de ahí): solo se le deja la nota.
    let raised = 0;
    for (const l of picks) {
      if (l.status === "yape_por_verificar") continue;
      const { error } = await admin
        .from("leads")
        .update({
          handoff_reason: ANURA_MISSED_CALL_HANDOFF,
          handoff_context: missedCallHandoffContext({ extension: row.extension, at, tz: tzByStore.get(l.store_id) }),
          handoff_at: nowIso,
          needs_attention: true,
          last_interaction_at: nowIso,
        })
        .eq("id", l.id);
      if (!error) raised += 1;
    }
    let detail = ` · ${raised} lead${raised === 1 ? "" : "s"} a «Atender ahora»`;
    detail += await recordCallbacks(admin, picks, at);
    const kapsoTags = picks
      .filter((l) => !!l.wa_phone_number_id)
      .map((l) => ({ storeId: l.store_id, phoneNumberId: l.wa_phone_number_id!, waId: phone }));
    if (kapsoTags.length) detail += ` · etiqueta Kapso en cola (${kapsoTags.length})`;
    return out(detail, kapsoTags);
  } catch (err) {
    return out(` · lead: ${(err instanceof Error ? err.message : String(err)).slice(0, 100)}`);
  }
}

/**
 * «Devolvieron la llamada» (owner, 08-12-2026, lib/lead-callback.ts): cuándo, cuántas veces y a quién. Va aparte de
 * «Atender ahora» para que, si sus columnas (0372) faltan o algo falla, lo de arriba quede igual. Nunca lanza.
 */
async function recordCallbacks(admin: SupabaseClient, picks: readonly { id: string }[], at: string): Promise<string> {
  try {
    const ids = picks.map((l) => l.id);
    const { data: prev, error: prevError } = await admin.from("leads").select("id,callback_count").in("id", ids);
    if (prevError) return ` · devolvió la llamada: ${prevError.message.slice(0, 80)}`;
    const countById = new Map(((prev ?? []) as { id: string; callback_count: number | null }[]).map((r) => [r.id, r.callback_count ?? 0]));
    let named = 0;
    for (const id of ids) {
      const [{ data: anura }, { data: calls }] = await Promise.all([
        admin
          .from("anura_calls")
          .select("user_id,requested_at")
          .eq("lead_id", id)
          .eq("direction", "out")
          .not("user_id", "is", null)
          .lte("requested_at", at)
          .order("requested_at", { ascending: false })
          .limit(1),
        admin
          .from("lead_calls")
          .select("vendedora,occurred_at")
          .eq("lead_id", id)
          .eq("kind", "call")
          .not("vendedora", "is", null)
          .lte("occurred_at", at)
          .order("occurred_at", { ascending: false })
          .limit(1),
      ]);
      const userId = pickCallbackAdvisor({
        at,
        anura: (anura ?? []) as { user_id: string | null; requested_at: string | null }[],
        calls: (calls ?? []) as { vendedora: string | null; occurred_at: string | null }[],
      });
      const { error } = await admin
        .from("leads")
        .update({ callback_at: at, callback_user_id: userId, callback_count: (countById.get(id) ?? 0) + 1 })
        .eq("id", id);
      if (error) return ` · devolvió la llamada: ${error.message.slice(0, 80)}`;
      if (userId) named += 1;
    }
    return ` · devolvió la llamada (${named} con asesora)`;
  } catch (err) {
    return ` · devolvió la llamada: ${(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
  }
}

/**
 * La etiqueta `devolvio_llamada` en el contacto de WhatsApp de Kapso, después de responder a Anura. Con la clave de
 * Kapso de la tienda del lead; sin clave, se salta. Lo que pasó queda en el registro del servidor, sin el número.
 */
async function tagKapsoContacts(admin: SupabaseClient, jobs: readonly KapsoTagJob[], deps: AnuraWebhookDeps): Promise<void> {
  const keyByStore = new Map<string, string | null>();
  for (const job of jobs) {
    let apiKey = keyByStore.get(job.storeId);
    if (apiKey === undefined) {
      const { data } = await admin.from("stores").select("kapso_api_key_enc").eq("id", job.storeId).maybeSingle();
      try {
        apiKey = decryptOrNull((data as { kapso_api_key_enc?: string | null } | null)?.kapso_api_key_enc ?? null, deps.key);
      } catch {
        apiKey = null;
      }
      keyByStore.set(job.storeId, apiKey);
    }
    if (!apiKey) {
      console.info("[anura] etiqueta Kapso: la tienda no tiene clave de Kapso", JSON.stringify({ storeId: job.storeId }));
      continue;
    }
    const r = await addKapsoContactTag({ apiKey, fetchImpl: deps.fetchImpl }, job.phoneNumberId, job.waId, LEAD_CALLBACK_KAPSO_TAG);
    console.info(
      "[anura] etiqueta Kapso",
      JSON.stringify({ storeId: job.storeId, tag: LEAD_CALLBACK_KAPSO_TAG, ...(r.ok ? { ok: true, changed: r.changed } : { ok: false, status: r.status ?? null, error: r.error.slice(0, 160) }) }),
    );
  }
}

/** Una entrante que Kapta no conoce: se registra como hecho informativo. */
async function createInbound(admin: SupabaseClient, orgId: string, ev: AnuraEvent, exts: Map<string, string>, now: Date): Promise<Processed> {
  if (!ev.callId) return { outcome: "ignorado", detail: "Entrante sin callId.", callId: null };
  const t = eventTarget(ev, "in", new Set(exts.keys()));
  if (!t) return { outcome: "ignorado", detail: "Aviso que Kapta no usa.", callId: null };
  const nowIso = now.toISOString();
  const answerExt = normalizeAnuraExtension(ev.answerExtension);
  const accountExt = normalizeAnuraExtension(ev.accountExtension);
  const ext = answerExt ?? accountExt;
  const withRecording = t.final && !!ev.recordingUrl;
  const { data, error } = await admin
    .from("anura_calls")
    .insert({
      org_id: orgId,
      mode: "entrante",
      direction: "in",
      extension: ext,
      user_id: ext ? exts.get(ext) ?? null : null,
      // Nadie la pidió ni la ve en la fase 1: se guarda enmascarado.
      phone: maskPhone(ev.calling) || null,
      status: t.status,
      status_rank: t.rank,
      anura_call_id: ev.callId,
      requested_at: nowIso,
      started_at: nowIso,
      answered_at: t.status === "en_curso" || t.status === "contestada" ? nowIso : null,
      ended_at: t.final ? nowIso : null,
      last_event_at: nowIso,
      bill_seconds: t.final ? ev.billSeconds : null,
      anura_status: t.final ? ev.status : null,
      answer_extension: answerExt,
      was_recorded: t.final ? ev.wasRecorded : null,
      recording_status: withRecording ? "pendiente" : "sin_grabacion",
      recording_expires_at: withRecording ? recordingExpiresAt(now) : null,
    })
    .select(ANURA_CALL_COLUMNS);
  if (error) {
    if (error.code === "23505") {
      // Otro aviso de la misma llamada la creó a la vez: se aplica sobre esa.
      const { data: existing } = await admin
        .from("anura_calls")
        .select(ANURA_CALL_COLUMNS)
        .eq("org_id", orgId)
        .eq("anura_call_id", ev.callId)
        .maybeSingle();
      if (existing) return applyToRow(admin, existing as unknown as AnuraCallRow, ev, exts, now);
    }
    return { outcome: "error", detail: `No se pudo registrar la entrante: ${error.message}`.slice(0, 200), callId: null };
  }
  const row = ((data ?? []) as unknown as AnuraCallRow[])[0];
  // Llegó directo el final (sin START ni TALK): también va a la ficha del lead.
  const inbound: InboundLeadOutcome = t.final && row ? await recordInboundOnLead(admin, row, ev, now) : { detail: "", kapsoTags: [] };
  return {
    outcome: "aplicado",
    detail: `Entrante: ${t.status}${inbound.detail}`,
    callId: row?.id ?? null,
    ...(withRecording && row ? { recording: { callId: row.id, url: ev.recordingUrl! } } : {}),
    ...(inbound.kapsoTags.length ? { kapsoTags: inbound.kapsoTags } : {}),
  };
}

/** Qué hace un aviso ya autenticado. Puede lanzar: quien llama lo anota. */
export async function processAnuraEvent(admin: SupabaseClient, orgId: string, ev: AnuraEvent, now: Date): Promise<Processed> {
  if (ev.hook === "OTRO") return { outcome: "ignorado", detail: `Aviso que Kapta no usa (${ev.rawEvent ?? "sin evento"}).`, callId: null };
  const exts = await advisorExtensions(admin, orgId);
  const { row, ours } = await findCall(admin, orgId, ev);
  if (row) return applyToRow(admin, row, ev, exts, now);
  if (ours) return { outcome: "ignorado", detail: "La llamada de custom1 no existe en esta organización.", callId: null };
  const direction = ev.direction;
  if (direction === "in") return createInbound(admin, orgId, ev, exts, now);
  if (direction === "out") return { outcome: "ignorado", detail: "Llamada saliente que no se pidió desde Kapta.", callId: null };
  return { outcome: "ignorado", detail: "Aviso sin dirección ni llamada de Kapta.", callId: null };
}

async function logEvent(admin: SupabaseClient, orgId: string, ev: AnuraEvent | null, p: Processed, now: Date): Promise<void> {
  try {
    await admin.from("anura_webhook_events").insert({
      org_id: orgId,
      received_at: now.toISOString(),
      event: ev?.rawEvent ?? null,
      direction: ev?.direction ?? null,
      anura_status: ev?.status ?? null,
      anura_call_id: ev?.callId ?? null,
      custom1: ev?.custom1 ?? null,
      call_id: p.callId,
      outcome: p.outcome,
      detail: p.detail.slice(0, 300),
      payload: ev ? maskedEventPayload(ev) : {},
      recording_url: ev?.recordingUrl ?? null,
    });
  } catch {
    // La bitácora no puede tumbar el aviso.
  }
}

/** Borra la bitácora de más de 30 días de la org. */
export async function pruneAnuraEvents(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - ANURA_EVENT_RETENTION_DAYS * 86_400_000).toISOString();
  await admin.from("anura_webhook_events").delete().eq("org_id", orgId).lt("received_at", cutoff);
}

/** El aviso entero: token, cuerpo, proceso, bitácora y trabajo diferido. */
export async function handleAnuraWebhook(input: AnuraWebhookInput, deps: AnuraWebhookDeps): Promise<AnuraWebhookResult> {
  const orgId = (input.org ?? "").trim().toLowerCase();
  const token = (input.token ?? "").trim() || bearer(input.authorization);
  if (!anuraWebhookTokenValid(orgId, token, deps.key)) {
    return { status: 401, body: { ok: false, error: "token" } };
  }
  const now = deps.now ?? new Date();
  const admin = deps.admin;
  const extraHosts = deps.extraRecordingHosts ?? env.anuraRecordingHosts();

  let ev: AnuraEvent | null = null;
  let processed: Processed;
  if (input.body.length > ANURA_WEBHOOK_MAX_BYTES) {
    processed = { outcome: "ignorado", detail: "El aviso es demasiado grande.", callId: null };
  } else {
    let json: unknown = null;
    try {
      json = JSON.parse(input.body);
    } catch {
      json = null;
    }
    ev = parseAnuraEvent(json, { extraRecordingHosts: extraHosts });
    if (!ev) {
      processed = { outcome: "ignorado", detail: "El aviso no es un JSON con la plantilla de Kapta.", callId: null };
    } else {
      try {
        processed = await processAnuraEvent(admin, orgId, ev, now);
      } catch (err) {
        processed = {
          outcome: "error",
          detail: `Error al procesar el aviso: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
          callId: null,
        };
      }
    }
  }
  if (ev?.recordingRejectedHost) {
    processed = { ...processed, detail: `${processed.detail} · Grabación descartada: el enlace no es de Anura (${ev.recordingRejectedHost}).` };
  }
  await logEvent(admin, orgId, ev, processed, now);

  const work = async () => {
    if (processed.recording) {
      const { data } = await admin.from("anura_calls").select(RECORDING_CALL_COLUMNS).eq("id", processed.recording.callId).maybeSingle();
      if (data) {
        await saveAnuraRecording(admin, data as unknown as RecordingCallRow, processed.recording.url, {
          fetchImpl: deps.fetchImpl,
          now,
          extraHosts,
        });
      }
    }
    if (processed.kapsoTags?.length) await tagKapsoContacts(admin, processed.kapsoTags, deps).catch(() => {});
    if (ev?.hook === "END") await pruneAnuraEvents(admin, orgId, now).catch(() => {});
  };
  if (deps.defer) deps.defer(() => work().catch(() => {}));
  else await work().catch(() => {});

  return { status: 200, body: { ok: true, outcome: processed.outcome } };
}

