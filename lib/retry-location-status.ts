// Si el reintento por Aliclik tiene GPS, junto a «Aprobar» (owner, 09-12-2026:
// «junto al boton azul de Aprobar, ponme si tenemos las coordenadas o no, para
// no estar presionando el boton por las puras. y quizas… un boton que diga
// pedir GPS y se vaya a buscar en los chats y en grok»). MOM §9.5.
//
// Lo que se sabe al cargar la pantalla, sin llamar a nadie: el GPS del pedido,
// el domicilio del agente que «Aprobar» usaría (con «Usar la ubicación del
// agente» en Activo), una propuesta del agente que mira una persona, o que ya
// se le pidió a Grok. El pin de WhatsApp y Google se miran al pulsar «Pedir
// GPS» (o «Aprobar»): cuestan una llamada por pedido.
//
// Pura: sin base ni red.

import { agentLocationAutoUsable, type AgentLocationSuggestion } from "@/lib/agent-location";

export type RetryLocationStatus =
  /** El pedido tiene su coordenada. */
  | { kind: "pedido" }
  /** «Aprobar» la tiene de otra fuente: el pin de WhatsApp, Google o el domicilio del agente. */
  | { kind: "encontrado"; source: "chatby" | "kapso" | "google" | "agente"; precisionM?: number | null }
  /**
   * El agente propone una ubicación que tiene que mirar una persona («Usar esta
   * ubicación»). `clientPin`: es el GPS que mandó la clienta y el agente copió
   * del chat (09-12-2026).
   */
  | { kind: "sugerencia"; clientPin?: boolean }
  /** Sin GPS, y ya se le pidió a Grok. */
  | { kind: "pedida"; at: string }
  | { kind: "sin_gps" };

/**
 * El estado al cargar la pantalla. El domicilio del agente cuenta como GPS
 * solo si «Aprobar» lo usaría: a 300 m o menos y con el interruptor en Activo.
 * Pura.
 */
export function retryLocationStatus(input: {
  hasCoordinate: boolean;
  suggestion: AgentLocationSuggestion | null | undefined;
  agentMode: "apagado" | "simulacion" | "activo" | null | undefined;
  requestedAt: string | null | undefined;
}): RetryLocationStatus {
  if (input.hasCoordinate) return { kind: "pedido" };
  if (input.agentMode === "activo" && agentLocationAutoUsable(input.suggestion)) {
    return { kind: "encontrado", source: "agente", precisionM: input.suggestion?.precisionM ?? null };
  }
  if (input.suggestion) return input.suggestion.clase === "gps_cliente" ? { kind: "sugerencia", clientPin: true } : { kind: "sugerencia" };
  if (input.requestedAt) return { kind: "pedida", at: input.requestedAt };
  return { kind: "sin_gps" };
}

/** ¿Ya hay GPS con el que «Aprobar» cotiza? Pura. */
export function retryLocationReady(status: RetryLocationStatus): boolean {
  return status.kind === "pedido" || status.kind === "encontrado";
}

/** La chapa junto a «Aprobar»: el texto, el tono y lo que explica al pasar el mouse. Pura. */
export function retryLocationBadge(status: RetryLocationStatus): { text: string; tone: "ok" | "info" | "warn"; hint: string } {
  switch (status.kind) {
    case "pedido":
      return { text: "Con GPS", tone: "ok", hint: "El pedido tiene su coordenada: «Aprobar» cotiza con ella." };
    case "encontrado":
      if (status.source === "agente") {
        const near = status.precisionM != null ? ` · a unos ${status.precisionM} m` : "";
        return { text: `GPS del agente${near}`, tone: "ok", hint: "El domicilio que localizó el agente de IA: «Aprobar» cotiza con él." };
      }
      if (status.source === "google") {
        return { text: "GPS por dirección (Google)", tone: "ok", hint: "Google dio el edificio de la dirección: «Aprobar» cotiza con ese punto." };
      }
      return { text: "GPS de WhatsApp", tone: "ok", hint: "La ubicación que la clienta mandó por WhatsApp: «Aprobar» cotiza con ella." };
    case "sugerencia":
      return status.clientPin
        ? { text: "Sin GPS en el pedido · la clienta mandó uno", tone: "info", hint: "«Pedir GPS» comprueba si «Aprobar» lo toma del chat de WhatsApp; «Usar esta ubicación» lo guarda en el pedido." }
        : { text: "Sin GPS · el agente propone uno", tone: "info", hint: "Míralo en Maps y pulsa «Usar esta ubicación» para guardarlo en el pedido." };
    case "pedida":
      return { text: "Sin GPS · pedido a Grok", tone: "info", hint: "Kapta ya le pidió la ubicación al agente: su propuesta aparece aquí." };
    default:
      return { text: "Sin GPS", tone: "warn", hint: "«Pedir GPS» lo busca en los chats de WhatsApp y en Google y, si no está, se lo pide a Grok." };
  }
}
