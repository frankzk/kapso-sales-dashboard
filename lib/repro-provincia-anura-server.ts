// El «No contesta» que registra Kapta cuando una llamada con Anura termina sin
// respuesta (owner, 11-12-2026; la regla de qué llamada cuenta está en
// lib/repro-provincia-anura.ts). Lo llama el webhook de Anura una sola vez por
// llamada: el paso a un estado final es único (`applyToRow`).
//
// Hace lo mismo que «No contesta» en la ficha de la guía (`registerRerouteCall`):
// - solo sobre la guía Pendiente del pedido (la más nueva si hubiera dos);
// - un intento por día de Lima: si hoy ya se contó uno, no hace nada (la
//   llamada ya quedó en el historial del pedido);
// - el que llega a `MAX_INTENTOS` anula la guía y descarta la recuperación con
//   `REPRO_NO_ANSWER_CLOSE_REASON`: dos días distintos sin respuesta y ahí quedó.
// La guía se escribe con concurrencia optimista (mismo estado y mismos
// intentos que se leyeron): si la persona registró algo en ese segundo, gana
// lo suyo y Kapta no suma otro.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  attemptLabel,
  categoryOf,
  limaCalendarDayBounds,
  nextShipmentTransition,
  noAnswerCountedToday,
  REPRO_NO_ANSWER_CLOSE_REASON,
} from "@/lib/shipments";
import { anuraCallCountsAsNoAnswer, anuraNoAnswerNote, type AnuraNoAnswerCandidate } from "@/lib/repro-provincia-anura";
import type { ShipmentRow } from "@/lib/types";

/** Lo que dejó, en pocas palabras, para el registro del aviso. Null: no tocó nada. */
export async function registerAnuraNoAnswerOnGuide(
  admin: SupabaseClient,
  call: AnuraNoAnswerCandidate & { id: string },
  now: Date = new Date(),
): Promise<string | null> {
  if (!anuraCallCountsAsNoAnswer(call)) return null;
  const { data: guides, error: readError } = await admin
    .from("shipments")
    .select("id,store_id,order_id,delivery_status,reroute_attempts")
    .eq("order_id", call.order_id)
    .eq("store_id", call.store_id)
    .eq("delivery_status", "pendiente")
    .order("created_at", { ascending: false })
    .limit(1);
  if (readError) return `gestión automática: ${readError.message.slice(0, 120)}`;
  const guide = ((guides ?? []) as { id: string; store_id: string; order_id: string; reroute_attempts: number | null }[])[0];
  if (!guide) return null;

  const at = call.ended_at ?? now.toISOString();
  const atDate = new Date(at);
  const { startIso, endIso } = limaCalendarDayBounds(atDate);
  const { data: today, error: todayError } = await admin
    .from("shipment_calls")
    .select("kind,new_status,occurred_at")
    .eq("shipment_id", guide.id)
    .eq("kind", "call")
    .gte("occurred_at", startIso)
    .lt("occurred_at", endIso);
  if (todayError) return `gestión automática: ${todayError.message.slice(0, 120)}`;
  if (noAnswerCountedToday((today ?? []) as { kind: string; new_status: string | null; occurred_at: string }[], atDate)) {
    return "gestión automática: hoy ya contaba un «No contesta»";
  }

  const attempts = guide.reroute_attempts ?? 0;
  const t = nextShipmentTransition("pendiente", "no_contesta", attempts);
  const { data: moved, error: updError } = await admin
    .from("shipments")
    .update({
      delivery_status: t.status,
      status_category: categoryOf(t.status),
      reroute_attempts: t.attempts,
      // Como «No contesta» sin fecha en la ficha: sale de la cola de hoy y
      // vuelve mañana («Sin contactar hoy»).
      next_followup_at: null,
      ...(t.closed ? { claimed_by: null, claimed_at: null } : {}),
    })
    .eq("id", guide.id)
    .eq("delivery_status", "pendiente")
    .eq("reroute_attempts", attempts)
    .select("id");
  if (updError) return `gestión automática: ${updError.message.slice(0, 120)}`;
  if (!moved?.length) return "gestión automática: la guía cambió mientras tanto";

  const { error: insError } = await admin.from("shipment_calls").insert({
    shipment_id: guide.id,
    store_id: guide.store_id,
    agent: call.user_id,
    kind: "call",
    new_status: t.status,
    note: anuraNoAnswerNote(call.status),
    next_followup_at: null,
    occurred_at: at,
  });
  let detail = t.status === "anulado" ? "gestión automática: «No contesta», guía anulada" : `gestión automática: «No contesta», ${attemptLabel(t.attempts)}`;
  if (insError) detail += ` (sin fila de gestión: ${insError.message.slice(0, 80)})`;

  // Lo pesado solo cuando hace falta: el webhook no lo carga en cada aviso.
  const [{ withRecoveryState }, { discardRecovery }, { recomputeOrderMasterForShipmentsSafe }] = await Promise.all([
    import("@/lib/shipments-access"),
    import("@/lib/recovery-discard"),
    import("@/lib/order-master"),
  ]);
  if (t.status === "anulado") {
    const { data: after } = await admin
      .from("shipments")
      .select("id,store_id,courier,guide_code,delivery_status,status_category,order_id,reported_status,closed_at,returned_at,updated_at")
      .eq("id", guide.id)
      .maybeSingle();
    const decided = after ? (await withRecoveryState(admin, [after as unknown as ShipmentRow]))[0] : null;
    if (decided?.recovery === "activa") {
      const { error } = await discardRecovery(admin, {
        storeId: guide.store_id,
        orderId: guide.order_id,
        actor: call.user_id,
        reason: REPRO_NO_ANSWER_CLOSE_REASON,
        payload: { via: "sin_respuesta", shipment_id: guide.id, anura_call_id: call.id },
      });
      if (error) detail += ` (descarte: ${error.slice(0, 80)})`;
    }
  }
  await recomputeOrderMasterForShipmentsSafe(admin, [guide.id]);
  return detail;
}
