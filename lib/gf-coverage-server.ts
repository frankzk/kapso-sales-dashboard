// La cobertura de GF Courier de una tienda, leída de GF (`GET /v1/coverage`) y recordada 10 minutos (ver
// lib/gf-coverage.ts). Aparte de lib/orders-master-access.ts a propósito: aquí se descifra el token (node:crypto) y ese
// archivo también llega al navegador; la ficha recibe esta función desde su acción de servidor.
import { unstable_cache } from "next/cache";
import { decryptOrNull } from "@/lib/crypto";
import { gfCourier } from "@/lib/gf-courier";
import { gfCoverageRows, gfCoveredUbigeos } from "@/lib/gf-coverage";
import { limaTodayKey } from "@/lib/shipments";
import { createAdminSupabase } from "@/lib/db";

/** La cobertura cambia cuando GF edita el contrato, no con cada pedido. */
const GF_COVERAGE_TTL_SECONDS = 600;

/**
 * Los ubigeos que el contrato de la tienda cubre en GF hoy o en los días siguientes. Null si no se pudo leer (sin
 * token, GF no respondió, contrato sin tarifas): quien la usa no bloquea nada. El token se descifra adentro y no entra
 * en la clave de la caché; un error no se recuerda (se lanza dentro y unstable_cache no lo guarda).
 */
export async function loadGfCoveredUbigeos(storeId: string): Promise<ReadonlySet<string> | null> {
  const today = limaTodayKey();
  const cached = unstable_cache(
    async (): Promise<string[] | null> => {
      const { data } = await createAdminSupabase().from("stores").select("gf_courier_api_token_enc").eq("id", storeId).maybeSingle();
      const token = decryptOrNull((data as { gf_courier_api_token_enc?: string | null } | null)?.gf_courier_api_token_enc ?? null);
      if (!token) return null;
      const res = await gfCourier.coverage({ apiToken: token, timeoutMs: 5_000 });
      if (!res.ok) throw new Error(`GF coverage ${res.error.code}`);
      const rows = gfCoverageRows(res.data);
      return rows.length ? [...gfCoveredUbigeos(rows, today)] : null;
    },
    ["gf-coverage", storeId, today],
    { revalidate: GF_COVERAGE_TTL_SECONDS },
  );
  try {
    const list = await cached();
    return list ? new Set(list) : null;
  } catch (cause) {
    console.error("[gf-coverage]", storeId, cause instanceof Error ? cause.message : cause);
    return null;
  }
}
