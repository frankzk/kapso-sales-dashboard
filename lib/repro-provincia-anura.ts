// La llamada con Anura que cuenta sola como «No contesta» (owner, 11-12-2026).
//
// «¿Cómo hacemos para que se cuente la gestión en automático?»: la ficha de una
// guía de Repro Provincia decía «Pendiente · Sin llamar» con dos llamadas de
// Anura sin respuesta en su historial, y la guía seguía en la cola para que
// otra persona la volviera a llamar. Desde aquí, cuando una llamada de pedido
// termina sin respuesta, Kapta registra el «No contesta» en la guía Pendiente
// de ese pedido, a nombre de quien llamó (lib/repro-provincia-anura-server.ts).
//
// Este archivo es la regla pura: qué llamada cuenta. Sin base, para que el
// webhook la pueda mirar sin cargar nada más.

import { anuraCallReading, anuraRingSeconds, type AnuraCallStatus } from "@/lib/anura/events";

/**
 * Timbre mínimo para que un «No contestó» cuente como intento. Anura marca
 * CANCEL tanto cuando timbró hasta el final como cuando la asesora colgó al
 * segundo: medido el 11-12-2026, 27 de 104 «No contestó» de pedido timbraron
 * menos de 10 s. Una llamada que se corta así no fue un intento; si lo fue, la
 * persona lo registra a mano.
 */
export const ANURA_NO_ANSWER_MIN_RING_S = 15;

export interface AnuraNoAnswerCandidate {
  mode: string;
  direction: string;
  order_id: string | null;
  store_id: string | null;
  user_id: string | null;
  status: AnuraCallStatus;
  closed_by_timeout: boolean;
  bill_seconds: number | null;
  started_at: string | null;
  answered_at: string | null;
  ended_at: string | null;
}

/**
 * ¿Esta llamada terminada cuenta como «No contesta»? Solo una saliente de
 * pedido, con quien llamó, que Anura cerró (no Kapta por tiempo):
 * - «Ocupado».
 * - «No contestó» que timbró `ANURA_NO_ANSWER_MIN_RING_S` o más.
 * - «Contestó» que fue el buzón (`anuraCallReading` → `posible_buzon`).
 * «No se pudo llamar» no fue un intento de contacto; «Contestó» de verdad lo
 * registra la persona con lo que dijo la clienta.
 */
export function anuraCallCountsAsNoAnswer(row: AnuraNoAnswerCandidate): boolean {
  if (row.mode !== "pedido" || row.direction !== "out") return false;
  if (!row.order_id || !row.store_id || !row.user_id) return false;
  if (row.closed_by_timeout) return false;
  if (row.status === "ocupado") return true;
  const ring = anuraRingSeconds(row);
  if (row.status === "no_contestada") return (ring ?? 0) >= ANURA_NO_ANSWER_MIN_RING_S;
  if (row.status === "contestada") {
    return anuraCallReading({ status: row.status, billSeconds: row.bill_seconds, ringSeconds: ring }) === "posible_buzon";
  }
  return false;
}

/** La nota de la gestión que deja Kapta: «No contesta (llamada con Anura: ocupado)». */
export function anuraNoAnswerNote(status: AnuraCallStatus): string {
  const how = status === "ocupado" ? "ocupado" : status === "contestada" ? "buzón de voz" : "no contestó";
  return `No contesta (llamada con Anura: ${how}; registrado por Kapta).`;
}
