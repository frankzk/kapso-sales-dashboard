// Una sola vuelta por pestaña para los dos avisos flotantes (owner, 02-12-2026: «se está saturando el
// sistema»). El aviso de Yapes y el de «Tu cliente respondió» se suscriben aquí; mientras haya al menos
// uno, cada `ADVISOR_ALERTS_POLL_MS` con la pestaña visible —y en el acto al volver a ella— se pide
// `listAdvisorAlerts` una vez y se reparte a los dos. Una pregunta en curso no se repite: quien pide
// otra mientras tanto recibe la misma.
//
// La fábrica es pura (reloj, visibilidad y lectura inyectados) para poder probarla sin navegador.

import { ADVISOR_ALERTS_POLL_MS, type AdvisorAlerts } from "@/lib/advisor-alerts";

export type AdvisorAlertsListener = (alerts: AdvisorAlerts) => void;

export interface AdvisorAlertsFeedDeps {
  read: () => Promise<AdvisorAlerts>;
  isHidden: () => boolean;
  /** Programa la vuelta periódica; devuelve cómo pararla. */
  every: (ms: number, fn: () => void) => () => void;
  /** Avisa al volver a la pestaña; devuelve cómo dejar de escuchar. */
  onVisible: (fn: () => void) => () => void;
  pollMs?: number;
}

export interface AdvisorAlertsFeed {
  /** Se suma a la vuelta (y pide una en el acto). Devuelve cómo salir. */
  subscribe(listener: AdvisorAlertsListener): () => void;
  /** Pide una vuelta ya (p. ej. tras perder un Yape contra otra asesora). Con la pestaña oculta no pide nada. */
  refresh(): Promise<AdvisorAlerts | null>;
}

export function createAdvisorAlertsFeed(deps: AdvisorAlertsFeedDeps): AdvisorAlertsFeed {
  const listeners = new Set<AdvisorAlertsListener>();
  let inFlight: Promise<AdvisorAlerts | null> | null = null;
  let stop: (() => void) | null = null;

  const refresh = (): Promise<AdvisorAlerts | null> => {
    if (!listeners.size || deps.isHidden()) return Promise.resolve(null);
    if (inFlight) return inFlight;
    // `Promise.resolve().then`: un fallo al pedir (también uno síncrono) cae en el `catch` de abajo.
    inFlight = Promise.resolve()
      .then(() => deps.read())
      .then((alerts) => {
        for (const listener of [...listeners]) listener(alerts);
        return alerts;
      })
      // Un error pasajero: cada aviso se queda con lo que tenía y se reintenta en la siguiente vuelta.
      .catch(() => null)
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const start = () => {
    const stopTimer = deps.every(deps.pollMs ?? ADVISOR_ALERTS_POLL_MS, () => void refresh());
    const stopVisible = deps.onVisible(() => void refresh());
    stop = () => {
      stopTimer();
      stopVisible();
    };
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!stop) start();
      void refresh();
      return () => {
        listeners.delete(listener);
        if (!listeners.size && stop) {
          stop();
          stop = null;
        }
      };
    },
    refresh,
  };
}

let browserFeed: AdvisorAlertsFeed | null = null;

/** La vuelta de esta pestaña. Solo en el navegador. */
export function advisorAlertsFeed(read: () => Promise<AdvisorAlerts>): AdvisorAlertsFeed {
  if (!browserFeed) {
    browserFeed = createAdvisorAlertsFeed({
      read,
      isHidden: () => typeof document !== "undefined" && document.hidden,
      every: (ms, fn) => {
        const id = window.setInterval(fn, ms);
        return () => window.clearInterval(id);
      },
      onVisible: (fn) => {
        const handler = () => {
          if (!document.hidden) fn();
        };
        document.addEventListener("visibilitychange", handler);
        return () => document.removeEventListener("visibilitychange", handler);
      },
    });
  }
  return browserFeed;
}
