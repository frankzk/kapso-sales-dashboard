// ¿Este update del enriquecimiento de leads cambiaría algo, o solo repite lo
// que la fila ya dice?
//
// EL COSTE QUE ESTO EVITA (medido el 14-12-2026 en los registros de la base).
// Cada 5 minutos el sync relee unas 175 conversaciones de Kapso (las activas y
// 80 de la cola abierta por tienda) y, por cada una, mandaba hasta cinco
// updates a `leads` con lo que leyó: mensajes, distrito y carrito; la
// ubicación de la web; el primer mensaje; el último producto; el anuncio. Casi
// siempre con los mismos valores de la pasada anterior, o contra un filtro que
// ya no puede coincidir (`first_inbound_text is null` en un lead que ya lo
// tiene). 172.000 updates al día sobre `leads`, 42.000 de ellos entre la 1 y
// las 6 de la madrugada, sin nadie conectado.
//
// LA REGLA. Antes de escribir se leen, de a 20 conversaciones, las columnas
// que esos updates tocan. Un update se manda solo si dejaría distinta alguna
// de las filas a las que apunta su filtro. Si no se pudo leer, si la
// conversación no trae ninguna fila o si el parche lleva una columna que no se
// leyó, se manda como siempre: ante la duda, se escribe. Lo caro era escribir
// siempre, no escribir de más una vez.
//
// LO QUE NO CAMBIA. El reloj de la rotación (`product_conversation_checked_at`)
// se sigue escribiendo en cada conversación revisada: es un dato que sí cambia
// en cada pasada, y es además lo que mueve `updated_at`.
//
// PURO salvo `loadLeadWriteState`, que hace una lectura.

import type { SupabaseClient } from "@supabase/supabase-js";

/** Las columnas de `leads` que el enriquecimiento compara antes de escribir. */
export const LEAD_WRITE_STATE_COLUMNS =
  "kapso_conversation_id,draft_order_gid,inbound_count,district,cart_value,cart_item_count,cart_summary," +
  "region,province,first_inbound_text,last_product_handle,source";

export interface LeadWriteState {
  kapso_conversation_id: string;
  draft_order_gid: string | null;
  inbound_count: number | null;
  district: string | null;
  /** `numeric`: llega como número o como texto según el cliente. */
  cart_value: number | string | null;
  cart_item_count: number | null;
  cart_summary: string | null;
  region: string | null;
  province: string | null;
  first_inbound_text: string | null;
  last_product_handle: string | null;
  source: string | null;
}

/** Las filas de cada conversación. Una conversación puede tener más de un lead. */
export type LeadWriteStateMap = Map<string, LeadWriteState[]>;

/** Cuántas conversaciones se leen de una vez, justo antes de procesarlas. */
export const LEAD_WRITE_STATE_CHUNK = 20;

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  // `cart_value` es `numeric`: «89.00» y 89 son el mismo monto.
  if (typeof a === "number" || typeof b === "number") {
    const na = Number(a);
    const nb = Number(b);
    return Number.isFinite(na) && na === nb;
  }
  return false;
}

/**
 * ¿Mandar este update cambiaría alguna fila? PURA.
 *
 * `rows` son las filas del lead de esa conversación; `applies` repite el filtro
 * del update (por ejemplo, «sin borrador»). Sin filas conocidas, o con una
 * columna del parche que no se leyó, la respuesta es sí.
 */
export function leadWriteNeeded(
  rows: readonly LeadWriteState[] | null | undefined,
  patch: Record<string, unknown>,
  applies: (row: LeadWriteState) => boolean = () => true,
): boolean {
  if (!rows || !rows.length) return true;
  const entries = Object.entries(patch);
  if (!entries.length) return false;
  return rows.some((row) => {
    if (!applies(row)) return false;
    const current = row as unknown as Record<string, unknown>;
    return entries.some(([key, value]) => !(key in current) || !sameValue(value, current[key]));
  });
}

/**
 * Deja en la copia local lo que el update acaba de escribir. PURA salvo que
 * muta `rows`.
 *
 * Hace falta porque dos updates de la misma conversación tocan la misma
 * columna: el del chat escribe `district` y, si la clienta eligió su ubicación
 * en la web, el siguiente lo vuelve a escribir. Sin esto el segundo se
 * compararía con la fila de ANTES del primero y podría saltarse justo cuando
 * tiene que deshacer lo que el primero puso.
 */
export function noteLeadWrite(
  rows: readonly LeadWriteState[] | null | undefined,
  patch: Record<string, unknown>,
  applies: (row: LeadWriteState) => boolean = () => true,
): void {
  if (!rows) return;
  for (const row of rows) {
    if (applies(row)) Object.assign(row, patch);
  }
}

/**
 * Lo que ya dicen los leads de estas conversaciones, en una lectura. Null si no
 * se pudo leer: quien llama escribe entonces como siempre. Nunca lanza.
 */
export async function loadLeadWriteState(
  admin: SupabaseClient,
  storeId: string,
  conversationIds: readonly string[],
): Promise<LeadWriteStateMap | null> {
  if (!conversationIds.length) return new Map();
  try {
    const { data, error } = await admin
      .from("leads")
      .select(LEAD_WRITE_STATE_COLUMNS)
      .eq("store_id", storeId)
      .in("kapso_conversation_id", [...conversationIds]);
    if (error || !Array.isArray(data)) return null;
    const out: LeadWriteStateMap = new Map();
    for (const row of data as unknown as LeadWriteState[]) {
      const id = row?.kapso_conversation_id;
      if (!id) continue;
      const list = out.get(id);
      if (list) list.push(row);
      else out.set(id, [row]);
    }
    return out;
  } catch {
    return null;
  }
}
