// «Usar la ubicación del agente» de los reintentos de Lima (0377,
// `lima_retry_auto_settings.agent_location_mode`; MOM §9.5). Pura: la usan la
// búsqueda de la coordenada (solo servidor) y la lectura de Repro Lima.

/** El modo guardado, como lo usan la búsqueda y la pantalla: null si está apagado. Pura. */
export function retryAgentModeFrom(value: unknown): "simulacion" | "activo" | null {
  return value === "simulacion" || value === "activo" ? value : null;
}
