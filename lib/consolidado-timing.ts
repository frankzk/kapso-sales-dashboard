// Los bloques que llegan después del resumen se relacionan por el id de la
// petición en Vercel. Solo se anotan nombres de etapas, tiempos y cantidades.

/** La primera página que sirve esta instancia del servidor es «en frío». */
let warm = false;

export interface ConsolidadoTimer {
  /** Mide una consulta: anota cuánto tardó, resuelva o falle, y la devuelve igual. */
  time<T>(label: string, promise: Promise<T>): Promise<T>;
  done(extra?: Record<string, number | null>): Record<string, unknown>;
}

export function consolidadoTimer(opts: { now?: () => number; log?: (line: string) => void } = {}): ConsolidadoTimer {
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
      const entries = Object.entries(marks);
      const slowest = entries.reduce<[string, number] | null>((a, e) => (!a || e[1] > a[1] ? e : a), null);
      const line = { bloque: "principal", totalMs: Math.round(now() - start), cold, slowest: slowest?.[0] ?? null, ...extra, ms: marks };
      (opts.log ?? ((l: string) => console.info(l)))(`[consolidado-timing] ${JSON.stringify(line)}`);
      return line;
    },
  };
}

export async function measureConsolidadoBlock<T>(bloque: "pulso" | "operacion" | "ltv", read: () => Promise<T>): Promise<T> {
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
