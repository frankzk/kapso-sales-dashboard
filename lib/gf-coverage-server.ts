// La cobertura de GF Courier de una tienda, leída de GF (`GET /v1/coverage`) y guardada en Kapta (ver
// lib/gf-coverage.ts). Aparte de lib/orders-master-access.ts a propósito: aquí se descifra el token (node:crypto) y ese
// archivo también llega al navegador; la ficha recibe esta función desde su acción de servidor.
//
// La copia vive en `sync_state` y no en `unstable_cache` (29-12-2026): esa caché queda atada a la ruta que la pide, y
// cada `revalidatePath` de Pedidos —uno por cada cambio que guarda el equipo— la borraba. Kapta volvía a preguntar a GF
// decenas de veces por hora y, si GF contestaba RATE_LIMITED, no quedaba copia y la ficha volvía a ofrecer GF en un
// distrito que no cubre.
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptOrNull } from "@/lib/crypto";
import { gfCourier } from "@/lib/gf-courier";
import {
  GF_COVERAGE_SYNC_SOURCE, gfCoverageCopy, gfCoverageRows, gfCoveredUbigeos, readGfCoverageCopy, type GfCoverageRate,
} from "@/lib/gf-coverage";
import { limaTodayKey } from "@/lib/shipments";
import { createAdminSupabase } from "@/lib/db";

/** La cobertura cambia cuando GF edita el contrato, no con cada pedido. */
const FRESH_MS = 10 * 60_000;
/** Hasta cuándo sirve la copia si GF no contesta. Pasado eso Kapta ya no sabe, y no bloquea nada. */
const LAST_KNOWN_MS = 7 * 24 * 60 * 60_000;

interface SavedCoverage {
  rates: GfCoverageRate[];
  readAt: string;
  ageMs: number;
}

async function savedCoverage(admin: SupabaseClient, storeId: string): Promise<SavedCoverage | null> {
  const { data, error } = await admin.from("sync_state").select("cursor,last_run_at")
    .eq("store_id", storeId).eq("source", GF_COVERAGE_SYNC_SOURCE).maybeSingle();
  if (error) console.error("[gf-coverage]", storeId, `no se pudo leer la copia: ${error.message}`);
  const row = data as { cursor: string | null; last_run_at: string | null } | null;
  const rates = readGfCoverageCopy(row?.cursor);
  return rates?.length && row?.last_run_at ? { rates, readAt: row.last_run_at, ageMs: Date.now() - Date.parse(row.last_run_at) } : null;
}

/**
 * Los ubigeos que el contrato de la tienda cubre en GF hoy o en los días siguientes. Con una copia de menos de 10
 * minutos no se pregunta a GF; con una más vieja se vuelve a leer y, si GF no contesta, vale la última que devolvió. Se
 * guardan las tarifas con sus fechas, no el resultado: una copia de ayer se mira con el día de hoy. Null si Kapta no
 * sabe (sin token, contrato sin tarifas, o GF no respondió y no hay copia): quien la usa no bloquea nada.
 */
export async function loadGfCoveredUbigeos(storeId: string): Promise<ReadonlySet<string> | null> {
  const today = limaTodayKey();
  try {
    const admin = createAdminSupabase();
    const saved = await savedCoverage(admin, storeId);
    if (saved && saved.ageMs < FRESH_MS) return gfCoveredUbigeos(saved.rates, today);

    const { data } = await admin.from("stores").select("gf_courier_api_token_enc").eq("id", storeId).maybeSingle();
    const token = decryptOrNull((data as { gf_courier_api_token_enc?: string | null } | null)?.gf_courier_api_token_enc ?? null);
    if (!token) return null;

    const res = await gfCourier.coverage({ apiToken: token, timeoutMs: 5_000 });
    if (!res.ok) {
      const usable = saved && saved.ageMs < LAST_KNOWN_MS ? saved : null;
      console.error("[gf-coverage]", storeId, res.error.code, usable ? `se usa la copia de ${usable.readAt}` : "sin copia");
      return usable ? gfCoveredUbigeos(usable.rates, today) : null;
    }
    const rates = gfCoverageRows(res.data);
    // Sin tarifas (o una respuesta que no se entiende) Kapta no sabe: no pisa la última copia buena.
    if (!rates.length) return null;
    const { error } = await admin.from("sync_state").upsert({
      store_id: storeId, source: GF_COVERAGE_SYNC_SOURCE, cursor: gfCoverageCopy(rates),
      last_run_at: new Date().toISOString(), status: "ok", error: null,
    }, { onConflict: "store_id,source" });
    if (error) console.error("[gf-coverage]", storeId, `no se pudo guardar la copia: ${error.message}`);
    return gfCoveredUbigeos(rates, today);
  } catch (cause) {
    console.error("[gf-coverage]", storeId, cause instanceof Error ? cause.message : cause);
    return null;
  }
}
