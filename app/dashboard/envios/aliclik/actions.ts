"use server";

// Acciones de la pantalla de catálogo de Aliclik: sincronizar y mapear SKUs.
//
// El mapeo SKU de Shopify → EAN de Aliclik es la pieza sin la cual no se puede
// crear ninguna guía, y no es automática por accidente: los SKUs de las dos
// plataformas no tienen ninguna relación (Shopify usa numéricos, Aliclik códigos
// propios). El sync siembra lo que puede por NOMBRE; el resto lo decide una
// persona aquí, y esa decisión (`source='manual'`) ya no la pisa ningún sync.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getAccessibleStores } from "@/lib/access";
import { getMasterPermissions } from "@/lib/permissions-access";
import { getStoreCreds } from "@/lib/ingest";
import {
  aliclikLiveSince,
  goneFromAliclik,
  latestSyncedAt,
  loadAllAliclikSkus,
  loadShopifySkuDetails,
  loadSkuCatalogSource,
  normalizeProductName,
  normalizeSku,
  syncAliclikCatalog,
} from "@/lib/aliclik-catalog";
import { catalogSkusPhrase, catalogSourceNotice, type CatalogPlatform } from "@/lib/catalog-source";
import { cargarMapaSwayp, tiendasDeLaOrg } from "@/lib/swayp-sku-map";

const PATH = "/dashboard/envios/aliclik";

export interface CatalogActionState {
  error?: string;
  notice?: string;
}

async function authorize(
  storeId: string,
): Promise<{ userId: string; admin: ReturnType<typeof createAdminSupabase> } | null> {
  const perms = await getMasterPermissions();
  if (!perms.can("aliclik.manage_catalog")) return null;

  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  // La tienda tiene que estar entre las accesibles: el mapeo escribe con el rol
  // de servicio, así que aquí no protege RLS y hay que comprobarlo a mano.
  const stores = await getAccessibleStores();
  if (!stores.some((s) => s.id === storeId)) return null;

  return { userId: user.id, admin: createAdminSupabase() };
}

/** Sincroniza el catálogo bajo demanda. Solo lectura hacia Aliclik. */
export async function syncCatalog(
  _prev: CatalogActionState,
  formData: FormData,
): Promise<CatalogActionState> {
  const storeId = String(formData.get("store_id") ?? "");
  const ctx = await authorize(storeId);
  if (!ctx) return { error: "Tu rol no permite gestionar el catálogo de Aliclik." };

  const creds = await getStoreCreds(storeId, ctx.admin);
  if (!creds?.aliclik_api_token) return { error: "Esta tienda no tiene token de Aliclik." };

  // La lista de productos sale del catálogo de la plataforma de la tienda:
  // Shopify, o WooCommerce si ya crea allí sus pedidos (MOM §38.12).
  const report = await syncAliclikCatalog(
    storeId,
    { apiToken: creds.aliclik_api_token },
    ctx.admin,
    await loadSkuCatalogSource(ctx.admin, storeId, creds),
  );
  revalidatePath(PATH);
  if (!report.ok) return { error: report.errors.join("; ") || "No se pudo sincronizar." };
  // Los avisos se muestran, igual que en Ajustes: una pasada de agencia fallida
  // deja la elegibilidad de la sincronización anterior, y quien sincroniza a
  // mano tiene que saberlo en vez de leer «actualizado» a secas.
  const notice = `Catálogo actualizado: ${catalogSkusPhrase(report.shopifySkus, report.sourcePlatform)}, ${report.skus} SKUs de Aliclik, ${report.agencies} agencias. ${report.autoMapped} mapeos nuevos automáticos.${
    report.ordersSkuFilled
      ? ` ${report.ordersSkuFilled} pedido(s) abierto(s) recibieron el SKU que no tenían.`
      : ""
  }`;
  return {
    notice: report.errors.length ? `${notice} Avisos: ${report.errors.join("; ")}` : notice,
  };
}

/** Cuándo se sincronizó por última vez el catálogo de Aliclik de la tienda. */
async function latestCatalogSync(
  admin: ReturnType<typeof createAdminSupabase>,
  storeId: string,
): Promise<string | null> {
  const { data } = await admin
    .from("aliclik_skus")
    .select("synced_at")
    .eq("store_id", storeId)
    .order("synced_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { synced_at: string | null } | null)?.synced_at ?? null;
}

/** Asocia un SKU de Shopify a un EAN de Aliclik. Decisión humana: `manual`. */
export async function mapSku(
  _prev: CatalogActionState,
  formData: FormData,
): Promise<CatalogActionState> {
  const storeId = String(formData.get("store_id") ?? "");
  const shopifySku = normalizeSku(String(formData.get("shopify_sku") ?? ""));
  const ean = String(formData.get("ean") ?? "").trim();

  const ctx = await authorize(storeId);
  if (!ctx) return { error: "Tu rol no permite gestionar el catálogo de Aliclik." };
  if (!shopifySku || !ean) return { error: "Falta el SKU o el EAN." };

  // El EAN tiene que existir en el espejo: mapear a un EAN inventado produciría
  // un 400 de Aliclik en el peor momento posible, con la clienta esperando.
  const [{ data: exists }, latest] = await Promise.all([
    ctx.admin
      .from("aliclik_skus")
      .select("ean,synced_at")
      .eq("store_id", storeId)
      .eq("ean", ean)
      .maybeSingle(),
    latestCatalogSync(ctx.admin, storeId),
  ]);
  if (!exists) return { error: "Ese EAN no está en el catálogo de Aliclik. Sincroniza primero." };
  // La sincronización no borra lo que Aliclik retiró: asociarlo daría el mismo 400.
  const gone = goneFromAliclik((exists as { synced_at: string | null }).synced_at, latest);
  if (gone) return { error: `Ese producto no aparece en el catálogo de Aliclik desde el ${gone}. Elige otro.` };

  const { error } = await ctx.admin.from("aliclik_sku_map").upsert(
    { store_id: storeId, shopify_sku: shopifySku, ean, source: "manual", created_by: ctx.userId },
    { onConflict: "store_id,shopify_sku" },
  );
  if (error) return { error: error.message };

  revalidatePath(PATH);
  return { notice: `${shopifySku} asociado.` };
}

export async function unmapSku(
  _prev: CatalogActionState,
  formData: FormData,
): Promise<CatalogActionState> {
  const storeId = String(formData.get("store_id") ?? "");
  const shopifySku = normalizeSku(String(formData.get("shopify_sku") ?? ""));

  const ctx = await authorize(storeId);
  if (!ctx) return { error: "Tu rol no permite gestionar el catálogo de Aliclik." };

  const { error } = await ctx.admin
    .from("aliclik_sku_map")
    .delete()
    .eq("store_id", storeId)
    .eq("shopify_sku", shopifySku);
  if (error) return { error: error.message };

  revalidatePath(PATH);
  return { notice: `${shopifySku} desasociado.` };
}

// ---------------------------------------------------------------------------
// Lectura para la pantalla
// ---------------------------------------------------------------------------

export interface CatalogRow {
  rowKey: string;
  shopifySku: string | null;
  /** WooCommerce: el SKU del producto cuando la variación no tiene el suyo. */
  parentSku: string | null;
  title: string;
  variantTitle: string | null;
  ean: string | null;
  source: string | null;
  /** Código de barras de Swayp. Independiente del EAN: son dos couriers. */
  codbar: string | null;
  codbarNombre: string | null;
  aliclikName: string | null;
  aliclikVariant: string | null;
  warehouseName: string | null;
  stockVirtual: number | null;
  /** Está asociado a un producto que Aliclik ya no trae: desde cuándo (dd/mm/aaaa). */
  goneSince: string | null;
  agencyEligible: boolean;
  /** Candidato propuesto por nombre, cuando no hay mapeo. */
  suggestion: { ean: string; name: string } | null;
}

export interface CatalogView {
  rows: CatalogRow[];
  mapped: number;
  unmapped: number;
  /** Asociados a un producto que ya no está en el catálogo de Aliclik (26-12-2026). */
  gone: number;
  /** Cuántos productos NO tienen codbar de Swayp: son los que no pueden salir
   *  por su API. Se cuenta aparte del de Aliclik porque son mapeos distintos. */
  swaypUnmapped: number;
  missingSku: number;
  catalogSize: number;
  syncedAt: string | null;
  /**
   * De dónde sale la lista: el catálogo de Shopify o el de WooCommerce
   * (`stores.platform`, MOM §38.12); null si no se pudo leer la tienda. Los
   * textos de la pantalla nombran esa fuente («sin SKU en WooCommerce»).
   */
  source: CatalogPlatform;
  /**
   * El catálogo de WooCommerce (o la tienda) no se pudo leer, o se leyó a
   * medias, y la lista se completó con el historial de pedidos. Null si todo
   * bien. Con Shopify siempre null, como antes.
   */
  sourceNotice: string | null;
}

/** Una opción del buscador de productos de Aliclik. */
export interface AliclikSkuOption {
  ean: string;
  label: string;
  variantLabel: string | null;
  sku: string | null;
  warehouseName: string | null;
  stockVirtual: number | null;
}

/**
 * Lo que la pantalla necesita: cada SKU de Shopify con su mapeo (si lo tiene) y,
 * si no, el candidato que sale de comparar nombres normalizados. La sugerencia
 * se calcula aquí y NO se guarda: proponerla es útil, decidir por el equipo no.
 */
export async function loadCatalogView(storeId: string): Promise<CatalogView> {
  const admin = createAdminSupabase();
  const creds = await getStoreCreds(storeId, admin);
  // Con `stores.platform = woocommerce` y sus claves, la lista sale del
  // catálogo de WooCommerce; con `shopify`, del de Shopify, como siempre.
  const source = await loadSkuCatalogSource(admin, storeId, creds);
  const sourceProblems: string[] = [];

  // `loadAllAliclikSkus` PAGINA. Sin eso se leían solo los primeros 1000 de los
  // ~3.700 del catálogo (PostgREST corta ahí), y dos tercios de los productos
  // aparecían "sin candidato automático" cuando su candidato sí existía.
  const [shopify, skus, mapRes, swaypRes] = await Promise.all([
    loadShopifySkuDetails(storeId, admin, 365, source, {
      // Shopify no avisaba en esta pantalla y sigue sin avisar (nada cambia
      // con `shopify`); WooCommerce sí, porque la lista puede quedar corta.
      onSourceError:
        source.platform === "shopify" ? undefined : (detail) => sourceProblems.push(detail),
    }),
    loadAllAliclikSkus(storeId, admin),
    admin.from("aliclik_sku_map").select("shopify_sku,ean,source").eq("store_id", storeId),
    // POR ORGANIZACIÓN, igual que la creación de la guía. La pantalla decía
    // «sin vincular» para un producto que la otra tienda de la misma
    // organización ya tenía vinculado — y al revés, desde el 15-09-2026 la guía
    // sí lo encuentra. Dos respuestas distintas a «¿está vinculado?» es cómo se
    // acaba mapeando dos veces el mismo frasco.
    cargarMapaSwayp(admin, storeId),
  ]);

  const syncedAt = latestSyncedAt(skus);
  const byEan = new Map(skus.map((s) => [s.ean, s]));
  // Lo que Aliclik retiró sigue en la tabla (el sync no borra): sirve para decir
  // desde cuándo falta, nunca para proponerlo.
  const live = skus.filter((s) => !goneFromAliclik(s.synced_at, syncedAt));
  const swaypMap = new Map(
    Array.from(swaypRes, ([sku, v]) => [
      sku,
      { shopify_sku: sku, codbar: v.codbar, nombre: v.nombre },
    ]),
  );
  const mapping = new Map(
    ((mapRes.data ?? []) as { shopify_sku: string; ean: string; source: string }[]).map((m) => [
      m.shopify_sku,
      m,
    ]),
  );

  // Índice por nombre normalizado, descartando los ambiguos (un mismo nombre en
  // dos EAN distintos no puede sugerirse: habría que adivinar).
  const byName = new Map<string, string | null>();
  for (const s of live) {
    const n = normalizeProductName(s.product_name);
    if (!n) continue;
    if (!byName.has(n)) byName.set(n, s.ean);
    else if (byName.get(n) !== s.ean) byName.set(n, null);
  }

  const rows: CatalogRow[] = [...shopify.entries()]
    .map(([rowKey, shopifyProduct]) => {
      const shopifySku = shopifyProduct.shopifySku;
      const { title, variantTitle } = shopifyProduct;
      const m = shopifySku ? mapping.get(shopifySku) : undefined;
      // La clave del mapa viene normalizada (mayúsculas, sin espacios), así que
      // la de búsqueda también: un SKU en minúsculas se leía como «sin vincular».
      const sw = shopifySku ? swaypMap.get(normalizeSku(shopifySku)) : undefined;
      const hit = m ? byEan.get(m.ean) : undefined;
      const goneSince = goneFromAliclik(hit?.synced_at, syncedAt);
      const suggestedEan = m && !goneSince ? null : (byName.get(normalizeProductName(title)) ?? null);
      const suggested = suggestedEan ? byEan.get(suggestedEan) : undefined;
      return {
        rowKey,
        shopifySku,
        parentSku: shopifySku ? null : (shopifyProduct.parentSku ?? null),
        title,
        variantTitle,
        ean: m?.ean ?? null,
        source: m?.source ?? null,
        codbar: sw?.codbar ?? null,
        codbarNombre: sw?.nombre ?? null,
        aliclikName: hit?.product_name ?? null,
        aliclikVariant: hit?.sku_name ?? null,
        warehouseName: hit?.warehouse_name ?? null,
        stockVirtual: hit?.stock_virtual ?? null,
        goneSince,
        agencyEligible: Boolean(hit?.is_agency_eligible),
        suggestion:
          suggested && suggestedEan
            ? { ean: suggestedEan, name: suggested.product_name ?? suggestedEan }
            : null,
      };
    })
    // Sin mapear primero y después lo que Aliclik retiró: es la cola de trabajo.
    .sort((a, b) => {
      if (!a.ean !== !b.ean) return a.ean ? 1 : -1;
      if (!a.goneSince !== !b.goneSince) return a.goneSince ? -1 : 1;
      return a.title.localeCompare(b.title, "es");
    });

  return {
    rows,
    mapped: rows.filter((r) => r.ean).length,
    unmapped: rows.filter((r) => !r.ean).length,
    gone: rows.filter((r) => r.goneSince).length,
    swaypUnmapped: rows.filter((r) => !r.codbar).length,
    missingSku: rows.filter((r) => !r.shopifySku).length,
    catalogSize: live.length,
    syncedAt,
    source: source.platform,
    sourceNotice: catalogSourceNotice(source.platform, sourceProblems),
  };
}

/**
 * Busca productos en el catálogo de Aliclik.
 *
 * En el SERVIDOR y no en el cliente, a propósito: el catálogo pasa de 3.600
 * SKUs, y mandarlos todos al navegador son cientos de kilobytes que alguien
 * acaba descargando con datos móviles para elegir UN producto. Además, un
 * `<select>` nativo con miles de opciones es inmanejable en el móvil — que es
 * justo desde donde se está usando esta pantalla.
 */
export async function searchAliclikSkus(
  storeId: string,
  query: string,
): Promise<AliclikSkuOption[]> {
  const ctx = await authorize(storeId);
  if (!ctx) return [];

  let sel = ctx.admin
    .from("aliclik_skus")
    .select("ean,sku,product_name,sku_name,stock_virtual,warehouse_name")
    .eq("store_id", storeId);
  // Solo lo que Aliclik trae hoy: un producto retirado sigue en la tabla con su
  // último stock y se podía volver a elegir.
  const liveSince = aliclikLiveSince(await latestCatalogSync(ctx.admin, storeId));
  if (liveSince) sel = sel.gte("synced_at", liveSince);

  // Se busca por nombre, por SKU y por EAN: quien mapea a mano tiene a la vista
  // cualquiera de los tres, según de dónde venga mirando.
  const safe = query.trim().replace(/[%,()]/g, " ").trim();
  if (safe) {
    sel = sel.or(
      `product_name.ilike.%${safe}%,sku_name.ilike.%${safe}%,sku.ilike.%${safe}%,ean.ilike.%${safe}%`,
    );
  }

  const { data } = await sel.order("product_name", { ascending: true }).limit(40);

  return (
    (data ?? []) as {
      ean: string;
      sku: string | null;
      product_name: string | null;
      sku_name: string | null;
      stock_virtual: number | null;
      warehouse_name: string | null;
    }[]
  ).map((s) => ({
    ean: s.ean,
    label: s.product_name ?? s.sku_name ?? s.ean,
    variantLabel: s.sku_name && s.sku_name !== s.product_name ? s.sku_name : null,
    sku: s.sku,
    warehouseName: s.warehouse_name,
    stockVirtual: s.stock_virtual,
  }));
}

/**
 * Traduce el error de «la tabla no existe» a algo accionable.
 *
 * Desplegar NO aplica migraciones en este proyecto: se corren a mano antes de
 * que salga el código (DEPLOY.md), y olvidarlo ya costó horas el 19-08-2026 con
 * la 0123. Postgres dice «relation "public.x" does not exist», que a quien está
 * vinculando productos no le dice nada — pulsa «Vincular» y parece que la
 * pantalla no hace nada. Nombrar la causa convierte media hora de desconcierto
 * en un comando.
 */
function explicaError(message: string, tabla: string, migracion: string): string {
  return /does not exist|no existe/i.test(message) && message.includes(tabla)
    ? `Falta aplicar la migración ${migracion} en la base de datos: la tabla «${tabla}» todavía no existe.`
    : message;
}

// ── Swayp ───────────────────────────────────────────────────────────────────
//
// El mismo mapeo, otro courier. La fila de la pantalla es el producto de
// Shopify, así que el codbar de Swayp es una columna más al lado del EAN de
// Aliclik en vez de una pantalla casi idéntica.
//
// Diferencia con Aliclik: acá NO se valida el código contra un espejo del
// catálogo, porque no hay espejo — todavía no nos han documentado el endpoint
// de referencias que alimenta su desplegable. El código se escribe a mano y un
// error se ve cuando Swayp rechace la guía, que es peor que validarlo pero
// mejor que inventar una tabla que nadie puede llenar. Cuando den el endpoint,
// esta validación es lo primero que hay que añadir.

export async function mapSwaypCodbar(
  _prev: CatalogActionState,
  formData: FormData,
): Promise<CatalogActionState> {
  const storeId = String(formData.get("store_id") ?? "");
  const shopifySku = normalizeSku(String(formData.get("shopify_sku") ?? ""));
  // Mayúsculas: los suyos son «AURE001» y una minúscula colada haría que el
  // mapa no encuentre nada sin decir por qué.
  const codbar = String(formData.get("codbar") ?? "").trim().toUpperCase();
  const nombre = String(formData.get("nombre") ?? "").trim() || null;

  const ctx = await authorize(storeId);
  if (!ctx) return { error: "Tu rol no permite gestionar el catálogo." };
  if (!shopifySku) return { error: "Este producto no tiene SKU en Shopify; sin él no hay nada que vincular." };
  if (!codbar) return { error: "Falta el código de barras de Swayp." };

  const { error } = await ctx.admin.from("swayp_sku_map").upsert(
    { store_id: storeId, shopify_sku: shopifySku, codbar, nombre, created_by: ctx.userId, updated_at: new Date().toISOString() },
    { onConflict: "store_id,shopify_sku" },
  );
  if (error) return { error: explicaError(error.message, "swayp_sku_map", "0151") };

  revalidatePath(PATH);
  return { notice: `${shopifySku} → ${codbar}.` };
}

export async function unmapSwaypCodbar(
  _prev: CatalogActionState,
  formData: FormData,
): Promise<CatalogActionState> {
  const storeId = String(formData.get("store_id") ?? "");
  const shopifySku = normalizeSku(String(formData.get("shopify_sku") ?? ""));

  const ctx = await authorize(storeId);
  if (!ctx) return { error: "Tu rol no permite gestionar el catálogo." };

  // BORRA EN TODA LA ORGANIZACIÓN, porque así es como se lee. Acotado a la
  // tienda, desvincular dejaba vivo el vínculo de la tienda hermana: la
  // pantalla decía «desvinculado» y la guía seguía saliendo con ese codbar.
  const { error } = await ctx.admin
    .from("swayp_sku_map")
    .delete()
    .in("store_id", await tiendasDeLaOrg(ctx.admin, storeId))
    .eq("shopify_sku", shopifySku);
  if (error) return { error: explicaError(error.message, "swayp_sku_map", "0151") };

  revalidatePath(PATH);
  return { notice: `${shopifySku} desvinculado de Swayp.` };
}
