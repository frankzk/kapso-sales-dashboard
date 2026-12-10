// Lo que falta hoy en cada paso de Repro Lima (owner, 08-12-2026; MOM §9.5).
// PURO. Como «Fecha pactada» del Master (`confirmationQueueBucket`): «Faltan
// hoy» es el trabajo del día y tiene que quedar en cero; lo que se atiende
// pasa a «Atendidos hoy» hasta que le toque otra vez.
//
// El owner: «ahorita hay 114 novedades de atender, cuántos se atendieron hoy
// día y cuántos no se lograron atender» y «cuáles hay por atender hoy, el
// pendiente de hoy… eso dejarlo en cero». Sus reglas (08-12-2026):
// - Lo atendido hoy queda en «Atendidos hoy» hasta mañana (owner, 10-12-2026;
//   hasta ese día un «No contesta» volvía a «Faltan hoy» a las 2 horas y el
//   trabajo hecho desaparecía). El que ya debe volver a llamarse —«No
//   contesta» de hace más de 2 horas o con su hora de reintento cumplida,
//   «Llamar después» con su hora— se cuenta dentro: «N por volver a llamar».
// - «Llamar después» entra a «Faltan hoy» cuando llega su hora.
// - «Programados»: «Faltan hoy» son los que salen hoy sin guía; «Atendidos
//   hoy», los que salen hoy con guía.
// - Debajo, «+N resueltos hoy»: los que se atendieron hoy desde ese paso y ya
//   salieron de él (un no entregado reprogramado pasa a «Programados»).
// - Y lo que hoy no tiene tarea (owner, 08-12-2026: «no me queda claro si algo
//   ya lo llamé o es para otro día… en Nuevos dice 87, 0 y 0, no da 118»):
//   «N para otro día» (en Nuevos, los que ya tienen día y guía; en «Llamar
//   después», los de una hora que no llegó y no se llamaron hoy; en
//   «Programados», los que salen otro día). Los tres suman la cifra del paso.

import type { PendingCase } from "@/lib/repro-lima-pending";
import { limaNewWithoutGuide, type LimaRowClass, type LimaStep } from "@/lib/repro-lima-blocks";
import { limaClock } from "@/lib/grupo-gf-courier";

/** Los pasos con trabajo del día (los plegados solo se miran). */
export const DAY_WORK_STEPS: readonly LimaStep[] = ["novedad", "llamar_despues", "no_entregados", "por_sacar", "nuevos", "programados"];
const DAY_WORK_SET = new Set<LimaStep>(DAY_WORK_STEPS);

/** Un «No contesta» vuelve a «Faltan hoy» a las 2 horas, como en el Master. */
export const NO_ANSWER_RETRY_MS = 2 * 60 * 60_000;

/** `faltan`: le toca hoy y nadie lo hizo. `atendidos`: se atendió hoy y espera su próximo paso. `despues`: hoy no le toca. */
export type LimaDayWork = "faltan" | "atendidos" | "despues";
/** Los tres filtran la lista del paso (`hoy` en la URL). */
export type LimaDayFilter = LimaDayWork;

export function isLimaDayFilter(v: unknown): v is LimaDayFilter {
  return v === "faltan" || v === "atendidos" || v === "despues";
}

/** Cómo se llaman los dos mini bloques de un paso. */
export function dayWorkLabels(step: LimaStep): Record<LimaDayWork, { label: string; hint: string }> {
  if (step === "programados") {
    return {
      faltan: { label: "Sin guía hoy", hint: "Salen hoy y todavía no tienen guía ni rótulo: lo que falta para que salgan. Tiene que quedar en 0." },
      atendidos: { label: "Con guía hoy", hint: "Salen hoy y ya tienen su guía o rótulo." },
      despues: { label: "salen otro día", hint: "Programados para mañana o después: hoy no les toca nada." },
    };
  }
  if (step === "llamar_despues") {
    return {
      faltan: { label: "Faltan hoy", hint: "Ya llegó la hora que pidió la clienta y hoy nadie la llamó. Tiene que quedar en 0." },
      atendidos: { label: "Atendidos hoy", hint: "Se llamaron hoy y siguen en este paso. «Por volver a llamar»: no contestaron hace más de 2 horas o ya llegó la hora acordada." },
      despues: { label: "para más tarde", hint: "Su hora todavía no llega y hoy no se les llamó: entran a «Faltan hoy» cuando llegue." },
    };
  }
  return {
    faltan: { label: "Faltan hoy", hint: "Les toca hoy y nadie los atendió todavía. Tiene que quedar en 0." },
    atendidos: { label: "Atendidos hoy", hint: "Tuvieron al menos una gestión hoy y siguen en este paso. «Por volver a llamar»: no contestaron hace más de 2 horas (o ya llegó la hora de reintento)." },
    despues: {
      label: "para otro día",
      hint: step === "nuevos" ? "Ya tienen día y guía (o salen después de mañana): hoy no les toca nada." : "Hoy no les toca nada.",
    },
  };
}

/** ¿Al pedido le toca algo hoy en su paso, y ya se hizo? */
export function limaDayWork(cls: Pick<LimaRowClass, "step" | "agenda" | "guide" | "autoGuide">, c: Pick<PendingCase, "nextCallAt" | "lastCall"> | undefined, now: Date): LimaDayWork | null {
  if (!DAY_WORK_SET.has(cls.step)) return null;
  const today = limaClock(now).day;
  if (cls.step === "programados") {
    if (cls.agenda !== "hoy") return "despues";
    return cls.guide ? "atendidos" : "faltan";
  }
  // Lo atendido hoy queda atendido hasta mañana (owner, 10-12-2026: «ya hemos atendido un montón… ¿por qué no
  // los cuenta?»). Un «No contesta» que vuelve a tocar no regresa a «Faltan hoy»: se ve como «por volver a llamar».
  if (attendedToday(c, today)) return "atendidos";
  if (cls.step === "llamar_despues") {
    // Sin hora, ya toca. Con hora, cuando llega.
    const due = !c?.nextCallAt || Date.parse(c.nextCallAt) <= now.getTime();
    return due ? "faltan" : "despues";
  }
  // «Nuevos» con día y guía ya está en camino: hoy no le toca nada. Le toca sin día, o si sale hoy o mañana sin guía.
  if (cls.step === "nuevos" && cls.agenda && cls.agenda !== "sin_fecha" && !limaNewWithoutGuide(cls)) return "despues";
  return "faltan";
}

function attendedToday(c: Pick<PendingCase, "lastCall"> | undefined, today: string): boolean {
  const at = c?.lastCall?.at;
  return Boolean(at) && limaClock(new Date(at!)).day === today;
}

/**
 * Atendido hoy y ya le toca otra vez: un «No contesta» de hace más de 2 horas
 * (o con su hora de reintento cumplida), o un «Llamar después» cuya hora llegó.
 * Va dentro de «Atendidos hoy» como «por volver a llamar».
 */
export function limaCallAgain(cls: Pick<LimaRowClass, "step">, c: Pick<PendingCase, "nextCallAt" | "lastCall"> | undefined, now: Date): boolean {
  if (!DAY_WORK_SET.has(cls.step) || cls.step === "programados" || !attendedToday(c, limaClock(now).day)) return false;
  const outcome = c?.lastCall?.outcome;
  if (outcome === "no_contesta") {
    const retryAt = c?.nextCallAt ? Date.parse(c.nextCallAt) : Date.parse(c!.lastCall!.at) + NO_ANSWER_RETRY_MS;
    return Number.isFinite(retryAt) && retryAt <= now.getTime();
  }
  if (outcome === "llamar_despues") return Boolean(c?.nextCallAt) && Date.parse(c!.nextCallAt!) <= now.getTime();
  return false;
}

/** Una gestión de hoy con el paso de donde salió (0373). */
export interface LimaTodayMove {
  orderId: string;
  storeId: string;
  fromStep: LimaStep;
}

export interface LimaDayCounts {
  faltan: number;
  atendidos: number;
  /** De los atendidos hoy, a los que ya les toca otra llamada (`limaCallAgain`). */
  volver: number;
  /** Hoy no les toca nada: con los otros dos suman la cifra del paso. */
  despues: number;
  /** Atendidos hoy desde este paso que ya no están en él. */
  resueltos: number;
}

/**
 * Los dos mini bloques de cada paso y sus resueltos. `rows` son los pedidos a
 * la vista (con la tienda y la búsqueda puestas); `moves`, las gestiones de hoy
 * con su paso. Un pedido atendido desde un paso que ya no está en él (otro
 * paso, o fuera de la lista: entregado, anulado) es un resuelto de ese paso.
 */
export function limaDayCounts(input: {
  rows: readonly { orderId: string; storeId: string }[];
  classes: ReadonlyMap<string, LimaRowClass>;
  cases: ReadonlyMap<string, Pick<PendingCase, "nextCallAt" | "lastCall">>;
  moves: readonly LimaTodayMove[];
  now: Date;
  /** La tienda elegida: los resueltos de otra no cuentan. */
  storeId?: string | null;
}): Record<LimaStep, LimaDayCounts> {
  const out = Object.fromEntries(DAY_WORK_STEPS.map((s) => [s, { faltan: 0, atendidos: 0, volver: 0, despues: 0, resueltos: 0 }])) as Record<LimaStep, LimaDayCounts>;
  for (const row of input.rows) {
    const cls = input.classes.get(row.orderId);
    if (!cls) continue;
    const work = limaDayWork(cls, input.cases.get(row.orderId), input.now);
    if (work) out[cls.step]![work] += 1;
    if (work === "atendidos" && limaCallAgain(cls, input.cases.get(row.orderId), input.now)) out[cls.step]!.volver += 1;
  }
  const seen = new Set<string>();
  for (const m of input.moves) {
    if (!DAY_WORK_SET.has(m.fromStep) || (input.storeId && m.storeId !== input.storeId)) continue;
    const key = `${m.fromStep}|${m.orderId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (input.classes.get(m.orderId)?.step !== m.fromStep) out[m.fromStep]!.resueltos += 1;
  }
  return out;
}
