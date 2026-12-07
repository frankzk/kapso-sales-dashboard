"use server";

// Confirmar qué producto vende una campaña de Meta, para el «CPA por producto»
// del tablero (MOM §17.8, migración 0369).
//
// La sugerencia sale de los pedidos de la campaña, pero no cuenta hasta que una
// persona la confirma: eso es lo que hacen estas acciones. Solo reparten el
// gasto de Meta entre productos; no etiquetan leads (eso es
// `ad_product_declarations`, en Leads → Anuncios).

import { revalidatePath } from "next/cache";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getAccessibleStores, getCurrentUser } from "@/lib/access";
import { getMasterPermissions } from "@/lib/permissions-access";

export type CampaignProductActionResult = { ok: true; saved: number } | { ok: false; error: string };

const CAMPAIGN_ID = /^\d{5,25}$/;
const MAX_ITEMS = 100;

type Guard = { ok: true; userId: string } | { ok: false; error: string };

async function guard(storeId: string): Promise<Guard> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "No autenticado." };
  const perms = await getMasterPermissions();
  if (!perms.can("leads.map_ads")) return { ok: false, error: "Tu rol no permite asignar el producto de una campaña." };
  const stores = await getAccessibleStores();
  if (!stores.some((s) => s.id === storeId)) return { ok: false, error: "Tienda inválida o sin acceso." };
  return { ok: true, userId: user.id };
}

/**
 * Las campañas que de verdad gastaron en esta tienda. Bajo la RLS de quien
 * llama: nadie asigna producto a una campaña que no ve.
 */
async function campaignsOfStore(storeId: string, campaignIds: string[]): Promise<Set<string> | { error: string }> {
  const sb = await createServerSupabase();
  const found = await Promise.all(
    campaignIds.map(async (campaignId) => {
      const { data, error } = await sb
        .from("meta_ad_insights_daily")
        .select("campaign_id")
        .eq("store_id", storeId)
        .eq("campaign_id", campaignId)
        .limit(1)
        .maybeSingle();
      if (error) return { error: error.message };
      return data ? campaignId : null;
    }),
  );
  const failed = found.find((f): f is { error: string } => typeof f === "object" && f != null);
  if (failed) return { error: `No se pudo comprobar la campaña (${failed.error}).` };
  return new Set(found.filter((f): f is string => typeof f === "string"));
}

function missingTable(error: { code?: string; message?: string }) {
  return error.code === "42P01" || error.code === "PGRST205" || /meta_campaign_products/.test(error.message ?? "");
}

/**
 * Confirma el producto de una o varias campañas de una tienda: la sugerencia de
 * Kapta o el que la persona eligió. Cambiar el producto sobrescribe; queda
 * quién y cuándo.
 */
export async function confirmCampaignProducts(input: {
  storeId: string;
  items: { campaignId: string; productName: string; skus: string[] }[];
}): Promise<CampaignProductActionResult> {
  const g = await guard(input.storeId);
  if (!g.ok) return g;
  const items = new Map<string, { productName: string; skus: string[] }>();
  for (const item of input.items ?? []) {
    const campaignId = String(item.campaignId ?? "").trim();
    const productName = String(item.productName ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const skus = [...new Set((item.skus ?? []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))].slice(0, 200).sort();
    if (!CAMPAIGN_ID.test(campaignId)) return { ok: false, error: "Campaña inválida." };
    if (!productName) return { ok: false, error: "Elige el producto de la campaña." };
    items.set(campaignId, { productName, skus });
  }
  if (!items.size) return { ok: false, error: "No hay campañas que confirmar." };
  if (items.size > MAX_ITEMS) return { ok: false, error: `Máximo ${MAX_ITEMS} campañas a la vez.` };

  const known = await campaignsOfStore(input.storeId, [...items.keys()]);
  if ("error" in known) return { ok: false, error: known.error };
  const unknown = [...items.keys()].filter((id) => !known.has(id));
  if (unknown.length) return { ok: false, error: "Alguna campaña no es de esta tienda." };

  const now = new Date().toISOString();
  const { error } = await createAdminSupabase()
    .from("meta_campaign_products")
    .upsert(
      [...items.entries()].map(([campaignId, item]) => ({
        store_id: input.storeId,
        campaign_id: campaignId,
        product_name: item.productName,
        skus: item.skus,
        confirmed_by: g.userId,
        confirmed_at: now,
      })),
      { onConflict: "store_id,campaign_id" },
    );
  if (error) {
    return {
      ok: false,
      error: missingTable(error)
        ? "Falta aplicar la migración 0369 en la base: todavía no se pueden confirmar campañas."
        : `No se pudo guardar (${error.message}).`,
    };
  }
  revalidatePath("/dashboard", "layout");
  return { ok: true, saved: items.size };
}

/** Quita el producto confirmado de una campaña: su gasto vuelve a «Sin producto». */
export async function removeCampaignProduct(input: { storeId: string; campaignId: string }): Promise<CampaignProductActionResult> {
  const g = await guard(input.storeId);
  if (!g.ok) return g;
  const campaignId = String(input.campaignId ?? "").trim();
  if (!CAMPAIGN_ID.test(campaignId)) return { ok: false, error: "Campaña inválida." };
  const { error } = await createAdminSupabase()
    .from("meta_campaign_products")
    .delete()
    .eq("store_id", input.storeId)
    .eq("campaign_id", campaignId);
  if (error) {
    return {
      ok: false,
      error: missingTable(error) ? "Falta aplicar la migración 0369 en la base." : `No se pudo quitar (${error.message}).`,
    };
  }
  revalidatePath("/dashboard", "layout");
  return { ok: true, saved: 1 };
}
