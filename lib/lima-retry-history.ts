// El historial de cada variante de reintento Aliclik de Lima (MOM §9.5,
// «Qué tan seguido se entrega cada reintento», owner, 06-12-2026).
//
// POR QUÉ. La bandeja «Reintentos Aliclik» tenía 86 pedidos y todos se veían
// igual. No lo son: un «no contestó» de AUTOECOM que vuelve a salir por
// ALIDRIVER se entregó 3 de 8 veces, y un «otro» (Aliclik lo reporta
// cancelado) 3 de 68. El owner pidió clasificarlos «en base a la data y los
// éxitos en las entregas» para saber cuáles se pueden reenviar sin persona.
//
// LA REGLA. Una variante es el paso de la cadena por el motivo del intento que
// falló (lib/lima-retry-auto.ts, las dieciséis del panel). Su historial son los
// reintentos que YA salieron por esta bandeja —«Aprobar» de una persona o la
// pasada automática (`lima_retry_approved`)— en los últimos 90 días, contados
// por cómo terminó su guía (de Aliclik, o de GF Courier desde el 08-12-2026):
// entregada, no entregada o todavía en camino. Solo esos: un reintento que la tienda acordó por teléfono no es
// comparable (la clienta ya dijo que sí) y no pasa por la bandeja.
//
// Con al menos 5 guías cerradas, la variante cae en una de tres clases según
// cuántas se entregaron: 30 % o más «Suele entregarse», menos de 15 % «Casi no
// se entrega», y en medio «A veces se entrega». Con menos, «Pocos datos». Es
// una lectura: no bloquea «Aprobar» ni decide qué hace la pasada automática
// (eso lo enciende el owner, variante por variante, en Automatizaciones).
//
// Pura: sin base ni red. La lectura está en lib/lima-retry-history-access.ts.

import { parseChainFailureText } from "@/lib/lima-retry-chain";
import { RETRY_CHOICE_STEP, isRetryHistoryVariant, type RetryHistoryVariant, type RetryStep } from "@/lib/lima-retry-auto";

/** Cuántos días atrás se cuentan los reintentos. */
export const RETRY_HISTORY_DAYS = 90;
/** Guías cerradas que hacen falta para decir algo de una variante. */
export const RETRY_HISTORY_MIN_CLOSED = 5;
/** Desde esta parte de entregadas, «Suele entregarse». */
export const RETRY_HISTORY_GOOD_RATE = 0.3;
/** Por debajo de esta parte, «Casi no se entrega». */
export const RETRY_HISTORY_POOR_RATE = 0.15;

/** Las clases, en el orden en que se enseñan. */
export const RETRY_HISTORY_TIERS = ["buena", "media", "baja", "sin_datos"] as const;
export type RetryHistoryTier = (typeof RETRY_HISTORY_TIERS)[number];

export const RETRY_HISTORY_TIER_LABEL: Record<RetryHistoryTier, string> = {
  buena: "Suele entregarse",
  media: "A veces se entrega",
  baja: "Casi no se entrega",
  sin_datos: "Pocos datos",
};

/** Qué significa cada clase (al pasar el mouse sobre su filtro). */
export const RETRY_HISTORY_TIER_HINT: Record<RetryHistoryTier, string> = {
  buena: "Se entregó el 30 % o más de los reintentos iguales.",
  media: "Se entregó entre el 15 % y el 30 % de los reintentos iguales.",
  baja: "Se entregó menos del 15 % de los reintentos iguales: conviene llamar antes de reenviar.",
  sin_datos: "Menos de 5 reintentos iguales con resultado: no alcanza para clasificarlo.",
};

/** Las guías de los reintentos de una variante, por cómo terminaron. */
export interface RetryHistoryCount {
  delivered: number;
  failed: number;
  /** Todavía en camino: no cuentan para la clase. */
  open: number;
}

export type RetryHistory = Partial<Record<RetryHistoryVariant, RetryHistoryCount>>;

/**
 * La variante de un hecho «Aprobar» (`lima_retry_approved`). Desde el
 * 06-12-2026 el hecho la guarda (`payload.variant`), a mano o automático; los
 * anteriores hechos a mano traen el intento, de cuántos, el transporte y el
 * texto del fallo, y con eso se deduce. Null si no se puede saber. Pura.
 */
export function retryEventVariant(payload: Record<string, unknown> | null | undefined): RetryHistoryVariant | null {
  if (!payload) return null;
  if (isRetryHistoryVariant(payload.variant)) return payload.variant;
  const failed = parseChainFailureText(typeof payload.failed === "string" ? payload.failed : null);
  if (!failed) return null;
  const transport = String(payload.transport ?? "").trim().toUpperCase();
  const of = Number(payload.of);
  let step: RetryStep | typeof RETRY_CHOICE_STEP | null = null;
  if (transport === "AUTOECOM") {
    step = failed.carrier === "alexis" ? "alexis_autoecom" : failed.carrier === "urpi" ? "urpi_autoecom" : null;
  } else if (transport === "ALIDRIVER" && failed.carrier === "autoecom") {
    // La cadena de dos por ALIDRIVER ya no es un paso automático (08-12-2026), pero
    // una persona la puede elegir (26-12-2026): se cuenta aparte.
    step = of === 3 ? "autoecom_alidriver_3" : of === 2 ? RETRY_CHOICE_STEP : null;
  }
  const variant = step ? `${step}:${failed.reason}` : null;
  return isRetryHistoryVariant(variant) ? variant : null;
}

/** Cómo terminó la guía de un reintento por su `delivery_status`. Pura. */
export function retryGuideOutcome(deliveryStatus: string | null | undefined): keyof RetryHistoryCount {
  const status = (deliveryStatus ?? "").trim().toLowerCase();
  if (status === "entregado") return "delivered";
  if (!status || status === "pendiente" || status === "en_ruta") return "open";
  return "failed";
}

/**
 * El historial por variante. Cada entrada es un reintento que salió: su
 * variante y el `delivery_status` de su guía. Sin variante no se cuenta. Pura.
 */
export function buildRetryHistory(
  retries: readonly { variant: RetryHistoryVariant | null; deliveryStatus: string | null | undefined }[],
): RetryHistory {
  const out: RetryHistory = {};
  for (const retry of retries) {
    if (!retry.variant) continue;
    const count = (out[retry.variant] ??= { delivered: 0, failed: 0, open: 0 });
    count[retryGuideOutcome(retry.deliveryStatus)] += 1;
  }
  return out;
}

/** Las guías cerradas: las que ya se sabe cómo terminaron. Pura. */
export function retryHistoryClosed(count: RetryHistoryCount | null | undefined): number {
  return (count?.delivered ?? 0) + (count?.failed ?? 0);
}

/** La clase de una variante por su historial. Pura. */
export function retryHistoryTier(count: RetryHistoryCount | null | undefined): RetryHistoryTier {
  const closed = retryHistoryClosed(count);
  if (!count || closed < RETRY_HISTORY_MIN_CLOSED) return "sin_datos";
  const rate = count.delivered / closed;
  if (rate >= RETRY_HISTORY_GOOD_RATE) return "buena";
  return rate < RETRY_HISTORY_POOR_RATE ? "baja" : "media";
}

/** «3 de 8» entregadas sobre cerradas, o null sin ninguna cerrada. Pura. */
export function retryHistoryFraction(count: RetryHistoryCount | null | undefined): string | null {
  const closed = retryHistoryClosed(count);
  return closed ? `${count!.delivered} de ${closed}` : null;
}

/** La frase larga de la chapa (al pasar el mouse y para el lector de pantalla). Pura. */
export function retryHistoryHint(count: RetryHistoryCount | null | undefined): string {
  const closed = retryHistoryClosed(count);
  const scope = `con este mismo paso y motivo que salieron por la bandeja en los últimos ${RETRY_HISTORY_DAYS} días`;
  if (!closed) return `Todavía no hay reintentos ${scope}.`;
  const open = count!.open ? ` Hay ${count!.open} más en camino.` : "";
  const few = closed < RETRY_HISTORY_MIN_CLOSED ? ` Son pocos para clasificarlo (hacen falta ${RETRY_HISTORY_MIN_CLOSED}).` : "";
  return `De ${closed} ${closed === 1 ? "reintento" : "reintentos"} ${scope}, ${count!.delivered === 1 ? "se entregó 1" : `se entregaron ${count!.delivered}`}.${open}${few}`;
}

/**
 * La línea de cada interruptor en Automatizaciones (owner, 08-12-2026: «para
 * activar la automatizacion sobre los motivos que realmente funcionan»):
 * «Entregó 3 de 8 (38 %) · 2 en camino», o que todavía no hay reintentos.
 * Solo cuentan los que salieron (Activo o «Aprobar»): la simulación no crea
 * guías. Pura.
 */
export function retryHistoryPanelText(count: RetryHistoryCount | null | undefined): string {
  const closed = retryHistoryClosed(count);
  const open = count?.open ? `${count.open} en camino` : null;
  if (!closed) return open ? `Sin resultado todavía · ${open}` : `Sin reintentos en ${RETRY_HISTORY_DAYS} días`;
  const pct = Math.round((count!.delivered / closed) * 100);
  return [`Entregó ${count!.delivered} de ${closed} (${pct} %)`, open].filter(Boolean).join(" · ");
}
