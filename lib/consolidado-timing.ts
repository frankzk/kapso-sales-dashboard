// Los bloques que llegan después del resumen se relacionan por el id de la
// petición en Vercel. Solo se anotan nombres de etapas, tiempos y cantidades.
// Segunda semana (03-12-2026): el owner volvió a ver lento el Consolidado
// («me ha demorado en cargar leads y consolidado») y la primera medición había
// vencido el 23-11. Tercera (16-12-2026): «mucho en cargarlo de consolidado,
// demasiado»; los leads y las conversaciones del mes pasan a leerse por días en
// paralelo y esta medición comprueba cuánto bajó. Mide hasta el martes 22 de
// diciembre, fin del día en Lima.

export const CONSOLIDADO_TIMING_UNTIL = "2026-12-23T05:00:00Z";

/** La primera página que sirve esta instancia del servidor es «en frío». */
let warm = false;

export interface ConsolidadoTimer {
  /** Mide una consulta: anota cuánto tardó, resuelva o falle, y la devuelve igual. */
  time<T>(label: string, promise: Promise<T>): Promise<T>;
  done(extra?: Record<string, number | null>): Record<string, unknown> | null;
}

export function consolidadoTimer(opts: { now?: () => number; log?: (line: string) => void; until?: string } = {}): ConsolidadoTimer {
  const now = opts.now ?? (() => performance.now());
  const start = now();
  const cold = !warm;
  warm = true;
  const marks: Record<string, number> = {};
  return {
    time<T>(label: string, promise: Promise<T>): Promise<T> {
      const s = now();
      return promise.finally(() => {
        marks[label] = Math.round(now() - s);
      });
    },
    done(extra = {}) {
      if (Date.now() >= Date.parse(opts.until ?? CONSOLIDADO_TIMING_UNTIL)) return null;
      const entries = Object.entries(marks);
      const slowest = entries.reduce<[string, number] | null>((a, e) => (!a || e[1] > a[1] ? e : a), null);
      const line = { bloque: "principal", totalMs: Math.round(now() - start), cold, slowest: slowest?.[0] ?? null, ...extra, ms: marks };
      (opts.log ?? ((l: string) => console.info(l)))(`[consolidado-timing] ${JSON.stringify(line)}`);
      return line;
    },
  };
}

export async function measureConsolidadoBlock<T>(bloque: "pulso" | "operacion" | "ltv" | "cabecera", read: () => Promise<T>): Promise<T> {
  if (Date.now() >= Date.parse(CONSOLIDADO_TIMING_UNTIL)) return read();
  const start = performance.now();
  let ok = false;
  try {
    const result = await read();
    ok = true;
    return result;
  } finally {
    console.info(`[consolidado-timing] ${JSON.stringify({ bloque, totalMs: Math.round(performance.now() - start), ok })}`);
  }
}
