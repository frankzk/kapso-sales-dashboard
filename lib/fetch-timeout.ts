// Un tope de espera para las lecturas de Supabase con la sesión (owner, 03-12-2026: «revisalo», sobre los cortes de
// Productividad). El 30-11-2026 a las 3:23 pm, ocho aperturas de Productividad se quedaron esperando una respuesta
// que no llegó: la base cortó 22 peticiones por tiempo («Thread killed by timeout manager») y el cliente de Supabase,
// sin tope propio, esperó hasta que Vercel mató la página a los 5 minutos. Leads y Pedidos, en ese mismo minuto,
// andaban bien.
//
// Con la sesión, la base no deja pasar una consulta de más de 8 s (`statement_timeout` del rol `authenticated`), así
// que 30 s sin respuesta solo puede ser una respuesta perdida: la lectura falla y cada pantalla hace lo que ya hace
// con un error (mostrar lo que tiene o avisar), en vez de colgarse cinco minutos.

/** Tope de una petición a Supabase con la sesión de quien mira. */
export const SESSION_FETCH_TIMEOUT_MS = 30_000;

/**
 * `fetch` que se rinde a los `ms`. Si quien llama ya trae su propia señal (p. ej. una lectura que se cancela al
 * cerrar la ficha), vale la primera de las dos. `base` se resuelve en cada llamada para usar el `fetch` que Next
 * deje puesto.
 */
export function fetchWithTimeout(ms: number, base?: typeof fetch): typeof fetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return (base ?? globalThis.fetch)(input, { ...init, signal });
  };
}
