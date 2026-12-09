// La cola de pedidos a los que les falta la ubicación y se la pide Kapta al
// agente de IA (Grok) (owner, 08-12-2026; MOM §42.13 y §9.5).
//
// POR QUÉ. #AUR902411 quedó «Sin ubicación»: sin GPS, sin número en la
// dirección y sin pin de WhatsApp. El owner: «se me ocurre que se pueda mandar
// un webhook o solicitud a mi agente de grok y el nos devuelva la ubicacion».
// A las dos formas propuestas, «ambos puede ser?»:
//   * A. Kapta se la pide a Grok por la API de xAI (`agent_ask_enabled`): Grok
//     entra con el conector de Kapta, investiga y deja su propuesta con
//     `proponer_ubicacion`, como hace su rutina.
//   * B. La rutina de Grok lee la misma cola con `pedidos_sin_ubicacion`.
//
// LA REGLA. La pasada de los reintentos pone en la cola un pedido que queda
// «Sin ubicación», y el cron del agente las novedades de GF Courier sin
// coordenada (09-12-2026): una vez por pedido y día de Lima, y no si ya se
// pidió en los últimos 3 días. Un pedido sale de la cola cuando el agente deja una
// propuesta de ubicación DESPUÉS de pedírsela, de la clase que sea: si dice
// «no localizado», tampoco se le vuelve a pedir ese día.
//
// Pura: sin base ni red. Lo que lee y escribe está en
// lib/agent-location-requests-server.ts.

export const AGENT_LOCATION_REQUEST_STATUSES = ["pendiente", "enviada", "respondida", "fallo"] as const;
export type AgentLocationRequestStatus = (typeof AGENT_LOCATION_REQUEST_STATUSES)[number];

export const AGENT_LOCATION_REQUEST_LABEL: Record<AgentLocationRequestStatus, string> = {
  pendiente: "Por pedir",
  enviada: "Pedida a Grok",
  respondida: "Grok respondió",
  fallo: "No se pudo pedir",
};

/** Días en que no se vuelve a pedir la ubicación del mismo pedido. */
export const AGENT_REQUEST_COOLDOWN_DAYS = 3;
/** Cuántas veces Kapta intenta pedírsela a Grok antes de rendirse (la cola sigue visible para la rutina). */
export const AGENT_REQUEST_MAX_ATTEMPTS = 2;
/** Cuántos pedidos le manda Kapta a Grok por organización y día de Lima: cada uno cuesta. */
export const AGENT_REQUEST_DAILY_CAP = 40;

export interface AgentLocationRequestRow {
  id: string;
  order_id: string;
  store_id: string;
  org_id: string;
  order_name: string | null;
  lima_day: string;
  status: AgentLocationRequestStatus;
  attempts: number;
  requested_at: string;
  sent_at?: string | null;
  answered_at?: string | null;
  error?: string | null;
}

/** El día de Lima N días antes (YYYY-MM-DD). Pura. */
export function limaDayMinus(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * ¿Se pone en la cola? No si el pedido ya tiene una pedida en los últimos 3
 * días de Lima (respondida o no). `existing` son sus pedidas, de cualquier
 * día. Pura.
 */
export function shouldRequestAgentLocation(existing: readonly Pick<AgentLocationRequestRow, "lima_day">[], today: string): boolean {
  const since = limaDayMinus(today, AGENT_REQUEST_COOLDOWN_DAYS - 1);
  return !existing.some((r) => r.lima_day >= since);
}

/**
 * ¿El agente ya respondió? Una nota de ubicación del pedido hecha después de
 * pedírsela, de la clase que sea. `notes` son las notas de ubicación del
 * pedido (`created_at`). Pura.
 */
export function agentRequestAnswered(request: Pick<AgentLocationRequestRow, "requested_at">, notes: readonly { created_at: string }[]): string | null {
  const after = notes.filter((n) => n.created_at >= request.requested_at).map((n) => n.created_at).sort();
  return after[0] ?? null;
}

/**
 * ¿Kapta se la pide (otra vez) a Grok? Las pendientes, y las enviadas sin
 * respuesta que fallaron menos de `AGENT_REQUEST_MAX_ATTEMPTS` veces. Pura.
 */
export function agentRequestToSend(request: Pick<AgentLocationRequestRow, "status" | "attempts">): boolean {
  if (request.status === "pendiente") return true;
  return request.status === "fallo" && request.attempts < AGENT_REQUEST_MAX_ATTEMPTS;
}

/** Cómo va hoy la cola del agente, en el panel: «Hoy: 3 pedidos en la cola del agente · 2 con su propuesta · …». Pura. */
export function agentQueueTodayText(today: Record<AgentLocationRequestStatus, number> | null): string | null {
  if (!today) return null;
  const total = today.pendiente + today.enviada + today.respondida + today.fallo;
  if (!total) return "Hoy ningún pedido le pidió la ubicación al agente.";
  const parts = [`Hoy: ${total} ${total === 1 ? "pedido" : "pedidos"} en la cola del agente`];
  if (today.respondida) parts.push(`${today.respondida} con su propuesta`);
  if (today.pendiente + today.enviada) parts.push(`${today.pendiente + today.enviada} esperando`);
  if (today.fallo) parts.push(`${today.fallo} sin respuesta de Grok`);
  return `${parts.join(" · ")}.`;
}

/** «Falta la ubicación de #AUR902411 (Aurela)…»: el pedido que Kapta le hace a Grok. Pura. */
export function agentLocationTask(input: { orderName: string; storeName: string }): string {
  return [
    `Busca la ubicación de entrega del pedido ${input.orderName} (tienda ${input.storeName}) de Kapta. Su reintento por Aliclik en Lima necesita la coordenada y el pedido no la tiene.`,
    "1) Lee el pedido con `obtener_pedido` (dirección, referencia, distrito) y la conversación con `leer_conversacion`: si la clienta mandó su ubicación o describió su casa, úsalo.",
    "2) Busca la dirección y la referencia en la web y en mapas (OpenStreetMap, Google Maps, negocios cercanos).",
    "3) Llama UNA vez a `proponer_ubicacion` con `origen: \"rutina\"`, la clase honesta, `latitud`, `longitud` y `precision_m` (a cuántos metros, como mucho, está la puerta de ese punto). " +
      "Si no hay evidencia de la casa, usa «calle_sector», «referencia_publica» o «no_localizado»: no inventes un «domicilio_localizado».",
    "No le escribas a la clienta ni crees guías. Responde solo con un resumen corto de lo que propusiste.",
  ].join("\n");
}
