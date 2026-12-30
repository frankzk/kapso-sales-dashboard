// La base no respondió ≠ no tienes permisos (30-12-2026).
//
// POR QUÉ. Ese día la base se reinició once veces por falta de memoria. En cada corte, las lecturas de «¿qué rol
// tiene esta persona?» y «¿qué tiendas ve?» fallaron (unas 2.100 en el día) y Kapta las tomaba como una lista vacía:
// el menú se quedaba sin opciones y las pantallas decían «Acceso restringido». A una persona «se le quitaron todos
// los permisos por momentos». Nadie le quitó nada: no se pudieron leer.
//
// LA REGLA. Una lectura de acceso que falla por algo pasajero se repite una vez y, si sigue fallando:
//   - al pintar una pantalla, se lanza `BaseUnavailableError` y la persona ve «No pudimos leer tus permisos», que
//     reintenta solo (`app/dashboard/layout.tsx` y `app/dashboard/error.tsx`);
//   - en una acción o una ruta de API, la respuesta es la de siempre: sin permiso. Nunca se concede nada por un fallo.
// Lo que NO es pasajero (la tabla todavía no existe) sigue como antes: sin esas filas.
//
// Sin `server-only`: la pantalla de error usa `isBaseUnavailable` en el navegador.

import { cache } from "react";

/** Viaja como `digest`: en producción el mensaje de un error del servidor no llega al navegador, y esto sí. */
export const BASE_UNAVAILABLE_DIGEST = "KAPTA_BASE_NO_RESPONDE";

export class BaseUnavailableError extends Error {
  readonly digest = BASE_UNAVAILABLE_DIGEST;
  constructor(what: string) {
    super(`La base no respondió al leer ${what}.`);
    this.name = "BaseUnavailableError";
  }
}

export function isBaseUnavailable(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { digest?: unknown }).digest === BASE_UNAVAILABLE_DIGEST;
}

export interface ReadFailure {
  code?: string | null;
  message?: string | null;
}

/** Códigos de Postgres y PostgREST de una base que no atiende: conexión, recursos, apagado, tiempo agotado. */
const TEMPORARY_CODE = /^(08|53|57)|^PGRST00[0-3]$/;
/** Sin respuesta HTTP, el cliente deja el motivo solo en el texto. */
const TEMPORARY_TEXT = /fetch failed|network|timed? ?out|timeout|aborted|terminated|socket|ECONN|EAI_AGAIN/i;

/**
 * ¿Falló por algo que se arregla solo? Manda el estado HTTP (0 = no hubo respuesta; 5xx = la base o su puerta caídas);
 * sin él, el código. Una tabla que falta (404 o 400 con su código) o un permiso negado (401, 403) no son pasajeros.
 */
export function isTemporaryReadError(error: ReadFailure | null | undefined, status?: number | null): boolean {
  if (!error) return false;
  const code = (error.code ?? "").trim();
  if (TEMPORARY_CODE.test(code)) return true;
  if (typeof status === "number") return status === 0 || status === 429 || status >= 500;
  return !code && TEMPORARY_TEXT.test(error.message ?? "");
}

/** ¿La sesión no se pudo comprobar porque Auth no respondió? (distinto de «no hay sesión»). */
export function isTemporaryAuthError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, status } = error as { name?: unknown; status?: unknown };
  return name === "AuthRetryableFetchError" || (typeof status === "number" && status >= 500);
}

// React solo recuerda dentro de un render del servidor: allí las dos llamadas devuelven el mismo objeto; en una acción,
// una ruta de API o el navegador, dos distintos.
const renderProbe = cache(() => ({}));
export function insideServerRender(): boolean {
  return renderProbe() === renderProbe();
}

/** Espera antes del segundo intento. El cliente de Supabase ya repite por su cuenta los 503, 520 y cortes de red. */
export const ACCESS_RETRY_MS = 600;
/** Pasado este tiempo no se repite: la persona ya esperó bastante y la pantalla reintenta sola. */
export const ACCESS_RETRY_BUDGET_MS = 4_000;

type ReadResult<T> = { data: T | null; error: ReadFailure | null; status?: number | null };

/**
 * Una lectura de la que depende el acceso (roles, permisos, tiendas). Devuelve los datos; si falla por algo
 * pasajero, la repite una vez y después aplica la regla de arriba. Con cualquier otro error, `null`, como siempre.
 */
export async function readAccess<T>(
  what: string,
  read: () => PromiseLike<ReadResult<T>>,
  deps: { rendering?: () => boolean; wait?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<T | null> {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();
  for (let attempt = 0; ; attempt++) {
    const { data, error, status } = await read();
    if (!error) return data;
    if (!isTemporaryReadError(error, status)) return null;
    if (attempt === 0 && now() - started < ACCESS_RETRY_BUDGET_MS) {
      await wait(ACCESS_RETRY_MS);
      continue;
    }
    // Una línea por fallo, sin datos de nadie: qué se leía y con qué estado.
    console.warn(`[acceso] sin respuesta de la base: ${what} (${status ?? error.code ?? "sin estado"})`);
    if ((deps.rendering ?? insideServerRender)()) throw new BaseUnavailableError(what);
    return null;
  }
}

// ── El reintento de la pantalla ──────────────────────────────────────────────

const RETRY_STEPS_MS = [6_000, 12_000, 25_000, 45_000];

/**
 * Cuánto espera la pantalla antes de volver a pedir. Cada vez más, para no caerle encima a una base que se está
 * levantando, y con hasta 40 % de azar, para que las pestañas de todo el equipo no vuelvan en el mismo segundo.
 */
export function screenRetryDelayMs(attempt: number, random: number = Math.random()): number {
  const base = RETRY_STEPS_MS[Math.min(Math.max(attempt, 0), RETRY_STEPS_MS.length - 1)]!;
  return Math.round(base * (1 + 0.4 * Math.min(Math.max(random, 0), 1)));
}
