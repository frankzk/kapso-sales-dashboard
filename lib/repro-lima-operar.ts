// La guía generada desde «Operar» cuenta como gestión de Repro Lima (owner,
// 20-12-2026: «que cuente la gestión y pase a siguiente pedido si genero la
// guía desde operar»; MOM §9.5, migración 0388).
//
// Solo en un pedido abierto desde el tablero de Repro Lima. Al crear su salida
// en la Mesa de ruta de la ficha, el servidor anota una gestión «Confirma» por
// el canal `operar` con el courier del acuerdo que corresponde a esa salida, y
// la ficha pasa al siguiente pedido del tablero. Si el caso ya se confirmó hoy
// en la pestaña Repro Lima (y la salida se crea después en la Mesa de ruta),
// no se anota otra: solo se pasa al siguiente. Puro.

import type { ReproCourier } from "@/lib/repro-lima";

/** Las salidas que se crean en la Mesa de ruta de la ficha. */
export type OperarSalida = "gf_courier" | "aliclik" | "swayp" | "tanders" | "urpi" | "axel" | "grupo_gf" | "shalom" | "olva";

/** El canal de la gestión anotada desde Operar (`lima_repro_calls.channel`, 0388). */
export const REPRO_OPERAR_CHANNEL = "operar";

/** La nota que deja la gestión en el historial del caso. */
export const REPRO_OPERAR_NOTE = "Guía generada desde Operar";

/**
 * El courier del acuerdo para una salida de la Mesa de ruta. Swayp es `fenix`
 * (antes Fénix) y Grupo GF es `propio`. Shalom y Olva no están entre los
 * couriers de Repro Lima: su salida pasa al siguiente sin anotar gestión.
 */
export function operarGuideCourier(salida: string | null | undefined): ReproCourier | null {
  switch (salida) {
    case "gf_courier":
      return "gf_courier";
    case "aliclik":
      return "aliclik";
    case "swayp":
      return "fenix";
    case "tanders":
      return "tanders";
    case "urpi":
      return "urpi";
    case "axel":
      return "axel";
    case "grupo_gf":
      return "propio";
    default:
      return null;
  }
}

/** Lo que respondió el servidor al anotar la gestión. */
export interface OperarGuideResult {
  recorded: boolean;
  /** `ya_confirmado`: el caso ya tenía un «Confirma» de hoy. `courier`: Shalom/Olva. */
  reason?: "ya_confirmado" | "courier" | "duplicate" | "sin_caso";
  error?: string;
}

/** El aviso que el siguiente pedido muestra arriba, sobre el que se acaba de dejar. */
export function operarHandoffText(result: OperarGuideResult | null): string {
  if (result?.recorded) return "Salida creada desde Operar · gestión registrada.";
  if (result?.reason === "ya_confirmado") return "Salida creada desde Operar · la gestión ya se contó al confirmar.";
  if (result?.reason === "courier") return "Salida creada desde Operar · este courier no suma como gestión de Repro Lima.";
  if (result?.error) return `Salida creada desde Operar · la gestión no se registró: ${result.error}`;
  return "Salida creada desde Operar.";
}
