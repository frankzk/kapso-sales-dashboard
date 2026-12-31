// La organización de una tienda y sus tiendas hermanas, recordadas (31-12-2026, docs/plan/rendimiento-carga.md).
//
// El 30-12-2026, de 15:00 a 16:00, Kapta preguntó 3,297 veces de qué organización es una tienda y 1,043 qué tiendas
// tiene una organización. Lo primero no cambia nunca; lo segundo, solo al crear una tienda.
//
// SOLO con el cliente de servicio y para saber a qué organización pertenece algo que ya se autorizó. Quien lee
// `stores` con la sesión de la persona lo hace para comprobar que la ve: eso no pasa por aquí.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sharedCache } from "@/lib/ttl-cache";

const orgs = sharedCache<string | null>({ ttlMs: 10 * 60_000, maxEntries: 500, keep: (org) => org !== null });
const siblings = sharedCache<string[]>({ ttlMs: 60_000, maxEntries: 200, keep: (ids) => ids.length > 0 });

/** Null si la tienda no existe; lanza si la base falla. */
export function storeOrgId(admin: SupabaseClient, storeId: string): Promise<string | null> {
  return orgs.get(storeId, async () => {
    const { data, error } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
    if (error) throw new Error(error.message);
    return ((data as { org_id?: string | null } | null)?.org_id ?? null) || null;
  });
}

/** Las tiendas de la organización, activas o no. Lanza si la base falla. */
export async function orgStoreIds(admin: SupabaseClient, orgId: string): Promise<string[]> {
  const ids = await siblings.get(orgId, async () => {
    const { data, error } = await admin.from("stores").select("id").eq("org_id", orgId);
    if (error) throw new Error(error.message);
    return ((data as { id: string }[] | null) ?? []).map((store) => store.id);
  });
  return [...ids];
}

/** Para pruebas. */
export function forgetStoreOrgs(): void {
  orgs.clear();
  siblings.clear();
}
