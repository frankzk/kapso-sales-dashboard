// El paso en que el tablero de Repro Lima vio cada pedido (owner, 08-12-2026;
// MOM §9.5). El tablero lo anota cada vez que clasifica; la ficha y «Programar»
// lo mandan al guardar la gestión (`lima_repro_calls.from_step`, 0373). Así el
// paso de donde salió el pedido queda en la gestión sin pasar por la ficha.
// Vive en la memoria de la pestaña: si la ficha se abrió sin el tablero, no hay
// paso y la gestión se guarda sin él.

import { LIMA_STEPS, type LimaStep } from "@/lib/repro-lima-blocks";

const hints = new Map<string, LimaStep>();
const STEP_SET = new Set<string>(LIMA_STEPS);

/** El tablero anota el paso de cada pedido que clasificó. */
export function setReproStepHints(classes: ReadonlyMap<string, { step: LimaStep }>): void {
  for (const [orderId, cls] of classes) hints.set(orderId, cls.step);
}

/** El paso en que se vio el pedido, o null. */
export function reproStepHint(orderId: string): LimaStep | null {
  return hints.get(orderId) ?? null;
}

/** ¿Es un paso del flujo? (lo que llega del navegador se valida). */
export function isLimaStep(v: unknown): v is LimaStep {
  return typeof v === "string" && STEP_SET.has(v);
}
