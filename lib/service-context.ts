import "server-only";

// El contexto de servicio (14-12-2026): dentro de `asService`, `createServerSupabase()` (lib/db.ts) devuelve el
// cliente de servicio. SOLO para lo que ya se autorizó por otra vía y no tiene sesión: el resumen diario del
// gasto (lib/ads-digest-server.ts, con el secreto del cron) y el conector de IA (lib/agent-budget-server.ts, con una
// tienda de las del token) leen con las mismas funciones del tablero, que piden el cliente de la sesión.

import { AsyncLocalStorage } from "node:async_hooks";
import { SERVICE_CONTEXT_KEY } from "@/lib/db";

const holder = globalThis as Record<symbol, AsyncLocalStorage<true> | undefined>;
const storage = (holder[SERVICE_CONTEXT_KEY] ??= new AsyncLocalStorage<true>());

/** Corre `fn` con lecturas de servicio. */
export function asService<T>(fn: () => Promise<T>): Promise<T> {
  return storage.run(true, fn);
}
