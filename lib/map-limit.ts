/**
 * `fn` sobre cada elemento, como mucho `limit` a la vez, con los resultados en
 * el orden de entrada. Un error rechaza el conjunto, como `Promise.all`. Lo usan
 * las lecturas del Consolidado para pedir lotes en paralelo sin saturar
 * PostgREST (16-12-2026).
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
