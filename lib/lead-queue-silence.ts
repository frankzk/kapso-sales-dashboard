// Los leads que ya no vuelven: fuera de «Por llamar» (owner, 07-12-2026; 0369).
//
// LA DECISIÓN. El owner: «en cierta fecha ya los leads mueren… a partir de qué
// tiempo de un lead que se quedó quieto ya nunca se generó un pedido… más un día
// por si acaso, sacarlos». Medido el 06-12-2026 en 4.276 ventas registradas
// desde la gaveta (`order_sales.source = 'sale_action'`) en las que se sabe
// exactamente cuánto llevaba callado el cliente (no escribió después de la
// venta): el 99 % se cerró antes de los 95,4 días de silencio. Corte: 96 días
// (p99 + 1). El 07-12 la cola «Todas» iba en ~17.300 leads, cerca del tope de
// lectura (20.000; desde ese día 30.000), y el corte sacaba ~1.750.
//
// LA REGLA vive en la base (`lead_queue_alive`, 0369) para que la lista, los
// conteos y el reparto digan lo mismo. La lista la lee como columna calculada
// (`queue_alive`). Un lead sigue en «Por llamar» si:
//   * el cliente escribió (`last_inbound_at`) o apareció (`first_seen_at`) en
//     los últimos 96 días, o armó un carrito en ese tiempo (`draft_orders`: el
//     reparto ya lo cuenta como señal de interés). El 07-12 eran 151 leads que
//     nunca escribieron y sí armaron un carrito; sin esto salían;
//   * o tiene una cita desde hoy en adelante (`next_followup_at`);
//   * o no tiene ninguna fecha (no se sabe cuánto lleva).
// Los 96 días se cuentan desde la medianoche de hoy en Lima: el corte se mueve
// una vez al día. No se cambia nada del lead: si el cliente vuelve a escribir o
// arma un carrito, vuelve solo. Sigue en el buscador, en Seguimientos, Ganados
// y Perdidos como siempre.

/** Días de silencio del cliente tras los que un lead sale de «Por llamar». */
export const LEAD_QUEUE_SILENCE_DAYS = 96;

/** La columna calculada de `leads` que dice si el lead sigue en la cola (0369). */
export const QUEUE_ALIVE_COLUMN = "queue_alive";

/**
 * MIENTRAS LA 0369 NO ESTÉ APLICADA. Leer la columna calculada falla; la
 * lectura que lo note lo marca aquí y las siguientes salen sin el corte, como
 * antes (los conteos de la base tampoco cortan sin la 0369, así que cuadran).
 * Se vuelve a probar cada 10 minutos: aplicada la migración, el corte entra
 * solo, sin volver a publicar.
 */
const RETRY_MS = 10 * 60_000;
let missingSince: number | null = null;

/** ¿Se puede filtrar por `queue_alive`? */
export function queueAliveAvailable(now = Date.now()): boolean {
  if (missingSince !== null && now - missingSince >= RETRY_MS) missingSince = null;
  return missingSince === null;
}

/** Si el error es el de la columna que falta, lo recuerda y dice true. */
export function noteQueueAliveError(error: { message?: string | null } | null | undefined, now = Date.now()): boolean {
  if (!error?.message || !error.message.includes(QUEUE_ALIVE_COLUMN)) return false;
  missingSince = now;
  return true;
}

/** Solo para pruebas. */
export function resetQueueAliveForTests() {
  missingSince = null;
}

/**
 * Añade el corte a una consulta de «Por llamar» sobre `leads`, si la base ya lo
 * tiene. Sin la 0369 devuelve la consulta como estaba.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withQueueAlive<Q extends { is: (column: string, value: boolean) => any }>(query: Q): Q {
  return queueAliveAvailable() ? query.is(QUEUE_ALIVE_COLUMN, true) : query;
}
