// Quién creó la guía, dicho en la nota del historial del lead (16-10-2026,
// pedido de Frankz).
//
// La nota «Guía de Aliclik creada · …» va SIN vendedora a propósito: firmarla le
// daría la venta a quien creó la guía y no a la asesora que la cerró (ver
// `computeAdvisorConversionByDay`). Sin firma, la Actividad la enseñaba como
// «Automático (Leads)», y una guía creada a mano por una vendedora parecía
// salida de la nada (#KP134581). El nombre va en el texto, que no atribuye nada.
//
// Pura.

/**
 * «por millonestania5@gmail.com», «automáticamente (envío programado)»,
 * «automáticamente (confirmó por Chatby)», «automáticamente (confirmó por
 * Chatby · GPS de la entrega de #KP140751)», «automáticamente (reintento Lima)»,
 * «por el agente de IA» o «por el sistema». `automatic` es el origen de la guía
 * automática (`true` es el del día programado, como antes). `gpsFrom`: la guía de
 * Chatby que va con el GPS de una entrega anterior de la clienta (MOM §6.1, 0317).
 */
export function guideCreatorPhrase(
  creator: string | null | undefined,
  automatic: boolean | "envio_programado" | "confirmado_chatby" | "reintento_lima" | "agente_ia" | "dia_programado_lima" | "distrito_lima" = false,
  gpsFrom?: string | null,
): string {
  // La que pidió el agente de IA por el conector (MOM §42.9): no es una persona.
  if (automatic === "agente_ia") return "por el agente de IA";
  if (automatic === "confirmado_chatby") {
    const from = gpsFrom?.trim();
    return from ? `automáticamente (confirmó por Chatby · GPS de la entrega de ${from})` : "automáticamente (confirmó por Chatby)";
  }
  // El reintento de la cadena de Lima que encendió el owner (MOM §9.5, entrega 3).
  if (automatic === "reintento_lima") return "automáticamente (reintento Lima)";
  // La guía del día programado en Lima, desde Repro Lima (0349, 16-11-2026).
  if (automatic === "dia_programado_lima") return "automáticamente (día programado en Lima)";
  // El primer courier del distrito (MOM §29.17, 28-12-2026).
  if (automatic === "distrito_lima") return "automáticamente (primer courier del distrito)";
  if (automatic) return "automáticamente (envío programado)";
  const who = creator?.trim();
  return who ? `por ${who}` : "por el sistema";
}
