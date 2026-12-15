import "server-only";

// La pasada de gf-reconcile deja de pedir y de escribir cada guía por separado (owner, 15-12-2026, con la factura de
// Vercel: «Optimizar GF Courier»).
//
// EL COSTE. Cada 20 minutos la pasada relee en GF las ~1.100 guías vivas y, por cada una, `applyGfSnapshot` pedía su
// fila y le escribía los relojes de lectura aunque no hubiera cambiado: unas 3.000 lecturas y 3.000 escrituras por
// hora sobre `shipments` (medido el 15-12-2026 en los registros de la base, ya sin el barrido de Aliclik).
//
// QUÉ HACE. Trae las filas de a `GF_READ_AHEAD` guías justo antes de usarlas, y junta el sello de las que no
// cambiaron para escribirlo de una vez al pasar a las siguientes. Lo demás sigue igual:
//   - el sello es `api_report_at`, «cuándo la miramos» (MOM §19.2). No mueve `updated_at` (0204): una guía que GF no
//     cambió no deja su pedido desfasado ni se recalcula. Hasta el 15-12-2026 el sello llevaba también
//     `last_report_at`, que sí lo mueve: ver `lib/gf-courier-track.ts`, «los dos relojes de la guía»;
//   - la cola de la pasada se ordena por ese mismo sello (las que llevan más sin leerse, primero), así que rota igual;
//   - la fila adelantada solo sirve para NO escribir (`GfApplyOptions`): un cambio de verdad relee la guía;
//   - si la lectura por tandas falla, la guía sigue el camino de siempre (su lectura y su escritura).

import type { SupabaseClient } from "@supabase/supabase-js";
import { GF_COURIER, GF_TRACK_COLUMNS } from "@/lib/gf-courier-track";

/** Cuántas guías se leen de una vez. Con ~0,2 s por lectura de GF, la fila lleva como mucho unos 5 s de leída. */
export const GF_READ_AHEAD = 25;

/** Un código que puede ir en un filtro `in` sin escapar nada (el mismo criterio que el prefiltro de Aliclik). */
const SAFE_CODE = /^[A-Za-z0-9_-]+$/;

export interface GfReadAhead {
  /**
   * La fila de `shipments` que el aplicador encontraría para ese `tracking_id` de GF, si es de la tanda de la guía en
   * la posición `index`. Null: que el aplicador la busque como siempre.
   */
  rowFor(index: number, tracking: string | null | undefined): Promise<Record<string, unknown> | null>;
  /** El aplicador avisa que esa guía no cambió: su sello va con el de las demás. */
  seal(shipmentId: string): void;
  /** Escribe los sellos juntados. Se llama sola al cambiar de tanda; quien usa esto la llama al terminar. */
  flush(): Promise<void>;
  /** Cuántas guías se sellaron en bloque (para el informe de la pasada). */
  sealed(): number;
}

export function gfReadAhead(
  admin: SupabaseClient,
  guideCodes: readonly (string | null | undefined)[],
  onError: (message: string) => void,
): GfReadAhead {
  const chunks = new Map<number, Promise<Map<string, Record<string, unknown>>>>();
  const pending = new Set<string>();
  let lastChunk = -1;
  let sealedCount = 0;

  const load = async (chunk: number): Promise<Map<string, Record<string, unknown>>> => {
    const byTracking = new Map<string, Record<string, unknown>>();
    const codes = guideCodes
      .slice(chunk * GF_READ_AHEAD, (chunk + 1) * GF_READ_AHEAD)
      .filter((c): c is string => typeof c === "string" && SAFE_CODE.test(c));
    if (!codes.length) return byTracking;
    try {
      const { data, error } = await admin
        .from("shipments")
        .select(`${GF_TRACK_COLUMNS},external_order_number`)
        .eq("courier", GF_COURIER)
        .in("guide_code", codes);
      if (error || !Array.isArray(data)) {
        if (error) onError(`lectura por tandas: ${error.message}`);
        return byTracking;
      }
      // Por `external_order_number`, que es por donde busca el aplicador (y es único por courier).
      for (const row of data as unknown as Record<string, unknown>[]) {
        const tracking = typeof row.external_order_number === "string" ? row.external_order_number.trim() : "";
        if (tracking) byTracking.set(tracking, row);
      }
    } catch (e) {
      onError(`lectura por tandas: ${e instanceof Error ? e.message : String(e)}`);
    }
    return byTracking;
  };

  const flush = async (): Promise<void> => {
    if (!pending.size) return;
    const ids = [...pending];
    pending.clear();
    const { error } = await admin.from("shipments").update({ api_report_at: new Date().toISOString() }).in("id", ids);
    if (error) {
      onError(`sello de lectura (${ids.length} guías): ${error.message}`);
      return;
    }
    sealedCount += ids.length;
  };

  return {
    async rowFor(index, tracking) {
      const key = (tracking ?? "").trim();
      if (!key || index < 0) return null;
      const chunk = Math.floor(index / GF_READ_AHEAD);
      if (chunk !== lastChunk) {
        // Se pasó a otra tanda: lo juntado hasta aquí queda escrito antes de seguir.
        lastChunk = chunk;
        await flush();
      }
      let rows = chunks.get(chunk);
      if (!rows) {
        rows = load(chunk);
        chunks.set(chunk, rows);
      }
      return (await rows).get(key) ?? null;
    },
    seal(shipmentId) {
      pending.add(shipmentId);
    },
    flush,
    sealed: () => sealedCount,
  };
}
