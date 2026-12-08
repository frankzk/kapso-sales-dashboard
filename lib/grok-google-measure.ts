// «Medir Grok + Google en Lima» (owner, 08-12-2026; MOM §42.12). Pura.
//
// POR QUÉ. La ubicación que deja Grok es solo una sugerencia (§42.11): medida
// el 06-12-2026 contra el pin real, «Domicilio localizado» quedó a 300 m o
// menos en 77 de 90 (86 %), por debajo del 90 % que Kapta exige para usar un
// punto sin persona (criterio B). El owner quiere que la guía salga sola cuando
// el pedido no tiene GPS: «hay que buscar la ubicación con el Grok Bot dentro de
// google maps». La propuesta: usar el punto solo cuando Grok y Google (el
// edificio, el mismo que ya usan los reintentos) dicen lo mismo, a 300 m o
// menos. Dos fuentes que coinciden deberían acertar más que cada una sola; esta
// medición dice si llega al 90 %, antes de decidir nada.
//
// QUÉ SE MIDE. Pedidos de Lima con un punto de Grok de las clases que se
// ofrecen (domicilio localizado o GPS de la clienta) y con el pin real del
// pedido (el de la tienda o el del courier, no uno puesto a mano en Kapta ni el
// de Google). Por cada uno: a cuánto queda Grok del pin, si Google da el
// edificio, a cuánto queda Google del pin y de Grok. La cuenta que decide:
// de los que coinciden (Grok y Google a 300 m o menos), cuántos quedan a 300 m
// o menos del pin.

import { AGENT_LOCATION_USABLE, type AgentLocationClass } from "@/lib/agent-location";
import { GEOCODE_CRITERION_B, GEOCODE_FAR_METERS, GEOCODE_SMALL_SAMPLE } from "@/lib/geocode-google";

/** Grok y Google «coinciden» a esta distancia o menos: la misma del criterio B. */
export const GROK_GOOGLE_AGREE_METERS = GEOCODE_CRITERION_B.withinMeters;
/** Hasta cuántos pedidos mide cada pulsación (cada uno, una consulta a Google como mucho, y ninguna si ya está en la caché). */
export const GROK_GOOGLE_CAP = 150;

export type GrokGoogleClass = Extract<AgentLocationClass, "domicilio_localizado" | "gps_cliente">;

export interface GrokGoogleSample {
  clase: GrokGoogleClass;
  /** Metros entre el punto de Grok y el pin real. */
  grokToPinM: number;
  /** Google dio el edificio: a cuánto quedó del pin y de Grok. Null si no lo dio. */
  google: { toPinM: number; toGrokM: number } | null;
}

export interface GrokGoogleCount {
  n: number;
  /** A 300 m o menos del pin. */
  within: number;
  /** A más de 1 km del pin. */
  far: number;
}

export interface GrokGoogleSummary {
  sampled: number;
  /** Grok solo, por clase (lo que se midió el 06-12-2026). */
  grok: Record<GrokGoogleClass, GrokGoogleCount>;
  /** Pedidos en que Google dio el edificio. */
  googleFound: number;
  /** Google solo, donde dio el edificio. */
  google: GrokGoogleCount;
  /** Grok y Google a 300 m o menos entre sí: la cuenta que decide. */
  agree: GrokGoogleCount;
  /** `agree.within / agree.n`, o null sin casos. */
  agreeRate: number | null;
  /** ¿Llega al criterio B? «pocos» con menos de 30 casos que coinciden. */
  verdict: "alcanza" | "no_alcanza" | "pocos";
}

const empty = (): GrokGoogleCount => ({ n: 0, within: 0, far: 0 });
const add = (count: GrokGoogleCount, meters: number) => {
  count.n += 1;
  if (meters <= GEOCODE_CRITERION_B.withinMeters) count.within += 1;
  if (meters > GEOCODE_FAR_METERS) count.far += 1;
};

/** La cuenta de una medición. Pura. */
export function aggregateGrokGoogle(samples: readonly GrokGoogleSample[]): GrokGoogleSummary {
  const grok: Record<GrokGoogleClass, GrokGoogleCount> = { domicilio_localizado: empty(), gps_cliente: empty() };
  const google = empty();
  const agree = empty();
  let googleFound = 0;
  for (const s of samples) {
    add(grok[s.clase], s.grokToPinM);
    if (!s.google) continue;
    googleFound += 1;
    add(google, s.google.toPinM);
    // Coinciden: se usaría el punto de Grok (el de la clienta o el del domicilio).
    if (s.google.toGrokM <= GROK_GOOGLE_AGREE_METERS) add(agree, s.grokToPinM);
  }
  const agreeRate = agree.n ? agree.within / agree.n : null;
  const verdict =
    agree.n < GEOCODE_SMALL_SAMPLE ? "pocos" : (agreeRate ?? 0) >= GEOCODE_CRITERION_B.minShare ? "alcanza" : "no_alcanza";
  return { sampled: samples.length, grok, googleFound, google, agree, agreeRate, verdict };
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)} %` : "—");

/** «77 de 90 a 300 m o menos (86 %) · 7 a más de 1 km». Pura. */
export function grokGoogleCountText(count: GrokGoogleCount): string {
  if (!count.n) return "sin casos";
  const far = count.far ? ` · ${count.far} a más de 1 km` : "";
  return `${count.within} de ${count.n} a 300 m o menos (${pct(count.within, count.n)})${far}`;
}

/** La línea que decide, en palabras. Pura. */
export function grokGoogleVerdictText(summary: GrokGoogleSummary): string {
  if (summary.verdict === "pocos") {
    return `Coinciden en ${summary.agree.n} pedidos: hacen falta al menos ${GEOCODE_SMALL_SAMPLE} para decir algo. Vuelve a medir otro día, con más pedidos revisados por Grok.`;
  }
  const rate = pct(summary.agree.within, summary.agree.n);
  return summary.verdict === "alcanza"
    ? `Cuando coinciden, aciertan en el ${rate}: llega al 90 % del criterio B. Se puede usar el punto sin persona cuando Grok y Google coinciden.`
    : `Cuando coinciden, aciertan en el ${rate}: no llega al 90 % del criterio B. El punto de Grok sigue siendo una sugerencia.`;
}

/** ¿Esta clase entra a la medición? Las mismas que se ofrecen como sugerencia. Pura. */
export function isGrokGoogleClass(clase: AgentLocationClass): clase is GrokGoogleClass {
  return AGENT_LOCATION_USABLE.includes(clase);
}
