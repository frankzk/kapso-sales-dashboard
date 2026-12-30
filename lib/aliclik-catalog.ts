// Catálogo de Aliclik: espejo local, mapeo SKU→EAN y el resolutor que decide si
// un pedido es creable.
//
// La parte que importa (`resolveAliclikItems`) es PURA y está testeada: es la
// que contesta "¿este pedido se puede crear en Aliclik, y si no, por qué?".
// Contestar eso ANTES de llamar a la API es lo que permite mostrar una cola de
// trabajo — y no descubrir el problema con un 400 delante de la clienta.
//
// Reglas que impone Aliclik y que aquí se comprueban en local:
//   * `products[].ean` debe existir en SU catálogo.
//   * Todos los productos del pedido, del MISMO almacén (varios almacenes son
//     pedidos independientes).
//   * Agencia: solo SKUs marcados como despachables por Shalom, con stock, y
//     un máximo de 6 unidades en total.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/db";
import { pickOperationalWarehouse } from "@/lib/aliclik-warehouse";
import {
  listAgencies,
  listAllProducts,
  listPackageSizes,
  type AliclikClientOpts,
  type AliclikProduct,
} from "@/lib/aliclik";
import {
  listActiveShopifyCatalogVariants,
  shopifyFailureDetail,
  type ActiveShopifyCatalogVariant,
  type ShopifyClientOpts,
} from "@/lib/shopify";
import { WooError, type WooClientOpts } from "@/lib/woocommerce";
import { hasWooApiCredentials, loadWooStoreCreds, wooClientOpts } from "@/lib/woocommerce-intake";
import { listWooCatalogVariants, type WooCatalogListing } from "@/lib/woocommerce-orders";
import { isWooMigrationMissing } from "@/lib/woocommerce-settings";
import { catalogSourceName, type CatalogPlatform } from "@/lib/catalog-source";
import { backfillOpenOrderLineSkus } from "@/lib/order-line-sku-backfill-server";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

/** Una fila del espejo del catálogo (subconjunto que usa el resolutor). */
export interface AliclikSkuRow {
  ean: string;
  sku: string | null;
  product_name: string | null;
  stock_virtual: number | null;
  warehouse_id: number | null;
  warehouse_name: string | null;
  format_time_agency: string | null;
  shalom_origin_in: string | null;
  is_agency_eligible: boolean;
  /** Última sincronización en la que Aliclik trajo este producto. */
  synced_at?: string | null;
}

export interface AliclikSkuMapRow {
  shopify_sku: string;
  ean: string;
}

/** Lo que el resolutor necesita de cada línea del pedido. */
export interface OrderLineInput {
  title: string | null;
  variantTitle?: string | null;
  sku: string | null;
  productId?: string | null;
  variantId?: string | null;
  quantity: number;
  price: number | null;
}

export interface ResolvedItem {
  ean: string;
  quantity: number;
  price: number;
  title: string | null;
  stockVirtual: number | null;
}

export type ResolveBlockerKind =
  | "sin_lineas"
  | "sin_sku"
  | "sku_sin_mapeo"
  | "ean_desconocido"
  | "multi_almacen"
  | "sin_almacen"
  | "no_apto_agencia"
  | "sin_stock"
  | "max_6_unidades"
  | "precio_invalido";

export interface ResolveBlocker {
  kind: ResolveBlockerKind;
  /** Mensaje listo para enseñar. En español, concreto, con los productos. */
  message: string;
  /** Los títulos/SKUs implicados, para poder señalarlos en la interfaz. */
  offenders: string[];
}

export type ResolveResult =
  | {
      ok: true;
      warehouseId: number;
      warehouseName: string | null;
      /** Almacenes que contienen todos los EAN, en orden de preferencia. */
      warehouseCandidates: { id: number; name: string | null }[];
      items: ResolvedItem[];
      /** Hora de corte del almacén (solo relevante en agencia). */
      formatTimeAgency: string | null;
      /** Avisos que NO bloquean (p. ej. stock justo en contraentrega). */
      warnings: string[];
    }
  | { ok: false; blocker: ResolveBlocker };

/** Máximo de unidades por pedido de agencia, impuesto por Aliclik. */
export const AGENCY_MAX_UNITS = 6;

/**
 * Normaliza un SKU para comparar. Sin esto "ABC ", "abc" y "ABC" serían tres
 * productos distintos, y el mapeo se llenaría de duplicados invisibles.
 */
export function normalizeSku(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase();
}

/**
 * Sufijo de tienda que Aliclik añade al nombre de cada producto de la cuenta,
 * p. ej. "… (30 mL) - AUR5X". No es parte del producto: es la marca del
 * proveedor dentro de su catálogo.
 */
const STORE_SUFFIX_RE = /\s*[-–—]\s*AUR\d?X?[A-Z0-9]*\s*$/i;

/**
 * Normaliza el NOMBRE de un producto para poder emparejar Shopify con Aliclik.
 *
 * POR QUÉ HACE FALTA. Los SKUs de las dos plataformas no tienen nada que ver
 * (Shopify usa numéricos como "818531465", Aliclik códigos como "SXOW1"), así
 * que emparejar por SKU no encuentra nada. El nombre, en cambio, es casi
 * idéntico — Aliclik solo le añade el sufijo de tienda:
 *
 *   Shopify: "FEEL VIRGIN – Gel Íntimo … (30 mL)"
 *   Aliclik: "FEEL VIRGIN – Gel Íntimo … (30 mL) - AUR5X"
 *
 * Se neutraliza todo lo que varía sin cambiar el producto: el sufijo, los
 * símbolos ™/® (158 de los 337 productos los llevan), los acentos, los guiones
 * de distinto tipo y los espacios de más.
 *
 * NO es una coincidencia difusa: tras normalizar se exige igualdad exacta. Un
 * emparejamiento por parecido podría mandar el producto equivocado a una
 * clienta, y eso es peor que dejarlo sin mapear.
 */
export function normalizeProductName(raw: string | null | undefined): string {
  return (raw ?? "")
    .replace(STORE_SUFFIX_RE, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // acentos
    .replace(/[™®©]/g, "")
    .replace(/[–—]/g, "-") // guion largo → corto
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function label(line: { title: string | null; sku: string | null }): string {
  return line.title?.trim() || line.sku?.trim() || "(sin nombre)";
}

// ---------------------------------------------------------------------------
// El resolutor
// ---------------------------------------------------------------------------

/**
 * ¿Es creable este pedido en Aliclik? Devuelve los items listos para el body, o
 * el primer bloqueo encontrado con un mensaje accionable.
 *
 * El orden de comprobación no es casual: va de lo más barato de arreglar (falta
 * mapear un SKU) a lo más estructural (los productos son de almacenes distintos
 * y hay que partir el pedido), para que el mensaje que ve la operadora sea el
 * de la acción más útil.
 */
export function resolveAliclikItems(
  lines: readonly OrderLineInput[],
  mapping: readonly AliclikSkuMapRow[],
  skus: readonly AliclikSkuRow[],
  opts: { modality: "cod" | "agency" },
): ResolveResult {
  const real = lines.filter((l) => (l.quantity ?? 0) > 0);
  if (!real.length) {
    return {
      ok: false,
      blocker: { kind: "sin_lineas", message: "El pedido no tiene productos.", offenders: [] },
    };
  }

  const bySku = new Map(mapping.map((m) => [normalizeSku(m.shopify_sku), m.ean]));
  const mappedEans = new Set(mapping.map((m) => m.ean));
  const operationalWarehouseId = pickOperationalWarehouse(skus, mappedEans);
  const byEan = new Map<string, AliclikSkuRow[]>();
  for (const row of skus) {
    const rows = byEan.get(row.ean) ?? [];
    rows.push(row);
    byEan.set(row.ean, rows);
  }

  // El mismo EAN puede existir en varios almacenes. Se prioriza el almacén
  // operativo de la tienda y se deja un desempate estable para no depender del
  // orden arbitrario de Postgres.
  const pickSkuRow = (ean: string): AliclikSkuRow | null => {
    const rows = byEan.get(ean) ?? [];
    const eligible =
      opts.modality === "agency" ? rows.filter((row) => row.is_agency_eligible) : rows;
    const candidates = eligible.length ? eligible : rows;
    return (
      candidates
        .slice()
        .sort((a, b) => {
          const aPreferred = a.warehouse_id === operationalWarehouseId ? 1 : 0;
          const bPreferred = b.warehouse_id === operationalWarehouseId ? 1 : 0;
          if (aPreferred !== bPreferred) return bPreferred - aPreferred;
          return (a.warehouse_id ?? Number.MAX_SAFE_INTEGER) -
            (b.warehouse_id ?? Number.MAX_SAFE_INTEGER);
        })[0] ?? null
    );
  };

  // 1. ¿Todas las líneas traen SKU?
  const noSku = real.filter((l) => !normalizeSku(l.sku));
  if (noSku.length) {
    return {
      ok: false,
      blocker: {
        kind: "sin_sku",
        message:
          "Hay productos sin SKU en Shopify, así que no se pueden identificar en Aliclik. Corrige el SKU en el producto de Shopify.",
        offenders: noSku.map(label),
      },
    };
  }

  // 2. ¿Están todos mapeados a un EAN?
  const unmapped = real.filter((l) => !bySku.has(normalizeSku(l.sku)));
  if (unmapped.length) {
    return {
      ok: false,
      blocker: {
        kind: "sku_sin_mapeo",
        message:
          "Estos SKUs todavía no están asociados a un producto de Aliclik. Mapéalos en Envíos → Catálogo Aliclik.",
        offenders: unmapped.map((l) => `${label(l)} (${normalizeSku(l.sku)})`),
      },
    };
  }

  // 3. ¿El EAN mapeado sigue existiendo en el catálogo?
  const resolved = real.map((l) => {
    const ean = bySku.get(normalizeSku(l.sku))!;
    return { line: l, ean, sku: pickSkuRow(ean) };
  });
  const unknown = resolved.filter((r) => !r.sku);
  if (unknown.length) {
    return {
      ok: false,
      blocker: {
        kind: "ean_desconocido",
        message:
          "Estos productos están mapeados a un EAN que ya no aparece en el catálogo de Aliclik. Vuelve a sincronizar el catálogo o corrige el mapeo.",
        offenders: unknown.map((r) => `${label(r.line)} (EAN ${r.ean})`),
      },
    };
  }

  // El mismo EAN puede existir en varios almacenes. Para un respaldo seguro
  // necesitamos la INTERSECCIÓN: solo son compatibles los almacenes que
  // contienen todos los productos del pedido.
  const uniqueEans = [...new Set(resolved.map((r) => r.ean))];
  const compatibleIds = uniqueEans.reduce<Set<number> | null>((common, ean) => {
    const ids = new Set(
      (byEan.get(ean) ?? [])
        .filter((row) => opts.modality !== "agency" || row.is_agency_eligible)
        .map((row) => row.warehouse_id)
        .filter((id): id is number => id !== null && id !== undefined),
    );
    if (common === null) return ids;
    return new Set([...common].filter((id) => ids.has(id)));
  }, null);
  const warehouseNames = new Map<number, string | null>();
  for (const row of skus) {
    if (row.warehouse_id != null && !warehouseNames.has(row.warehouse_id)) {
      warehouseNames.set(row.warehouse_id, row.warehouse_name ?? null);
    }
  }
  const warehouseCandidates = [...(compatibleIds ?? new Set<number>())]
    .sort((a, b) => {
      if (a === operationalWarehouseId) return -1;
      if (b === operationalWarehouseId) return 1;
      return a - b;
    })
    .map((id) => ({ id, name: warehouseNames.get(id) ?? null }));

  // 4. Agencia: el SKU tiene que estar habilitado para Shalom.
  if (opts.modality === "agency") {
    const notAgency = resolved.filter((r) => !r.sku!.is_agency_eligible);
    if (notAgency.length) {
      return {
        ok: false,
        blocker: {
          kind: "no_apto_agencia",
          message:
            "Estos productos no se pueden despachar por agencia Shalom (su almacén no está habilitado o no tiene stock). Usa contraentrega.",
          offenders: notAgency.map((r) => label(r.line)),
        },
      };
    }
  }

  // 5. Un solo almacén. Es la regla estructural: si falla, hay que partir el
  //    pedido, no corregir un dato.
  const warehouses = new Map<number, string | null>();
  for (const r of resolved) {
    const id = r.sku!.warehouse_id;
    if (id === null || id === undefined) {
      return {
        ok: false,
        blocker: {
          kind: "sin_almacen",
          message:
            "El catálogo de Aliclik no indica almacén para estos productos. Vuelve a sincronizar el catálogo.",
          offenders: [label(r.line)],
        },
      };
    }
    warehouses.set(id, r.sku!.warehouse_name ?? null);
  }
  if (warehouses.size > 1) {
    const names = [...warehouses.entries()].map(([id, name]) => name ?? `almacén ${id}`);
    return {
      ok: false,
      blocker: {
        kind: "multi_almacen",
        message: `Los productos salen de almacenes distintos (${names.join(", ")}). Aliclik exige un pedido por almacén: hay que dividirlo.`,
        offenders: resolved.map((r) => `${label(r.line)} → ${r.sku!.warehouse_name ?? r.sku!.warehouse_id}`),
      },
    };
  }
  const only = [...warehouses.entries()][0];
  if (!only) {
    return {
      ok: false,
      blocker: { kind: "sin_almacen", message: "No se pudo determinar el almacén.", offenders: [] },
    };
  }
  const [warehouseId, warehouseName] = only;

  // 6. Cantidades. Varias líneas pueden compartir EAN: se agregan, porque
  //    Aliclik valida stock y el tope de 6 por EAN, no por línea.
  const agg = new Map<string, ResolvedItem>();
  for (const r of resolved) {
    const price = r.line.price;
    if (price === null || price === undefined || !Number.isFinite(price) || price < 0) {
      return {
        ok: false,
        blocker: {
          kind: "precio_invalido",
          message: "Hay productos sin precio válido; Aliclik exige un precio unitario ≥ 0.",
          offenders: [label(r.line)],
        },
      };
    }
    const prev = agg.get(r.ean);
    if (prev) {
      prev.quantity += r.line.quantity;
    } else {
      agg.set(r.ean, {
        ean: r.ean,
        quantity: r.line.quantity,
        price,
        title: r.line.title,
        stockVirtual: r.sku!.stock_virtual ?? null,
      });
    }
  }
  const items = [...agg.values()];

  // 7. Tope de 6 unidades — solo en agencia; en contraentrega no existe.
  if (opts.modality === "agency") {
    const total = items.reduce((n, i) => n + i.quantity, 0);
    if (total > AGENCY_MAX_UNITS) {
      return {
        ok: false,
        blocker: {
          kind: "max_6_unidades",
          message: `Un pedido por agencia admite como máximo ${AGENCY_MAX_UNITS} unidades y este tiene ${total}.`,
          offenders: items.map((i) => `${i.title ?? i.ean} ×${i.quantity}`),
        },
      };
    }
  }

  // 8. Stock. En agencia bloquea (el servidor de Aliclik lo exige igualmente);
  //    en contraentrega solo avisa, porque `stockVirtual` es stock RESERVABLE y
  //    nuestro espejo puede llevar horas de retraso: bloquear con un dato viejo
  //    frenaría ventas buenas.
  const short = items.filter((i) => i.stockVirtual !== null && i.stockVirtual < i.quantity);
  if (short.length && opts.modality === "agency") {
    return {
      ok: false,
      blocker: {
        kind: "sin_stock",
        message: "Aliclik no tiene stock suficiente para estos productos.",
        offenders: short.map((i) => `${i.title ?? i.ean}: piden ${i.quantity}, hay ${i.stockVirtual}`),
      },
    };
  }

  // 9. Lo que Aliclik ya no trae en su catálogo. Avisa y no bloquea: puede
  //    estar agotado un rato, y es Aliclik quien decide al crear la guía. Su
  //    stock guardado es de cuando se vio por última vez, así que no se menciona.
  const latest = latestSyncedAt(skus);
  const goneByEan = new Map<string, { title: string | null; since: string }>();
  for (const r of resolved) {
    const since = goneFromAliclik(r.sku!.synced_at, latest);
    if (since) goneByEan.set(r.ean, { title: r.line.title, since });
  }

  const warnings = [
    ...[...goneByEan].map(([ean, g]) => goneWarning(g.title, ean, g.since)),
    ...short
      .filter((i) => !goneByEan.has(i.ean))
      .map((i) => `Stock ajustado en ${i.title ?? i.ean}: piden ${i.quantity}, el catálogo marcaba ${i.stockVirtual}.`),
  ];

  const formatTimeAgency =
    resolved.map((r) => r.sku!.format_time_agency).find((t) => t && t.trim()) ?? null;

  return {
    ok: true,
    warehouseId,
    warehouseName,
    warehouseCandidates:
      warehouseCandidates.length > 0
        ? warehouseCandidates
        : [{ id: warehouseId, name: warehouseName }],
    items,
    formatTimeAgency,
    warnings,
  };
}

function normalizeShopifyResourceId(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  return value.match(/([^/]+)$/)?.[1]?.toLowerCase() ?? "";
}

function uniqueSku(
  variants: readonly ActiveShopifyCatalogVariant[],
): string | null {
  const skus = [
    ...new Set(variants.map((variant) => normalizeSku(variant.sku)).filter(Boolean)),
  ];
  return skus.length === 1 ? skus[0]! : null;
}

/**
 * Repara el SKU de una línea histórica usando el catálogo ACTUAL de Shopify.
 *
 * Shopify permite asignar el SKU después de haber creado el pedido. En ese
 * caso `orders.line_items` conserva el SKU vacío para siempre, aunque el
 * catálogo y el mapeo de Aliclik ya estén correctos. La identidad estable es
 * la variante (preferida) o, para productos de una sola variante, el producto.
 * El nombre solo se usa si produce exactamente un SKU; nunca se adivina entre
 * dos tallas, colores o presentaciones.
 */
export function hydrateOrderLineSkusFromCatalog(
  lines: readonly OrderLineInput[],
  variants: readonly ActiveShopifyCatalogVariant[],
): OrderLineInput[] {
  const usable = variants.filter((variant) => normalizeSku(variant.sku));
  const byVariantId = new Map<string, ActiveShopifyCatalogVariant[]>();
  const byProductId = new Map<string, ActiveShopifyCatalogVariant[]>();
  const byTitle = new Map<string, ActiveShopifyCatalogVariant[]>();

  for (const variant of usable) {
    const variantId = normalizeShopifyResourceId(variant.variantId);
    const productId = normalizeShopifyResourceId(variant.productId);
    const title = normalizeProductName(variant.productTitle);
    if (variantId) byVariantId.set(variantId, [...(byVariantId.get(variantId) ?? []), variant]);
    if (productId) byProductId.set(productId, [...(byProductId.get(productId) ?? []), variant]);
    if (title) byTitle.set(title, [...(byTitle.get(title) ?? []), variant]);
  }

  return lines.map((line) => {
    if (normalizeSku(line.sku)) return line;

    const variantId = normalizeShopifyResourceId(line.variantId);
    const productId = normalizeShopifyResourceId(line.productId);
    const title = normalizeProductName(line.title);
    const variantTitle = normalizeProductName(line.variantTitle);

    let sku = variantId ? uniqueSku(byVariantId.get(variantId) ?? []) : null;
    if (!sku && productId) sku = uniqueSku(byProductId.get(productId) ?? []);

    const titleCandidates = title ? (byTitle.get(title) ?? []) : [];
    if (!sku && variantTitle) {
      sku = uniqueSku(
        titleCandidates.filter(
          (candidate) => normalizeProductName(candidate.variantTitle) === variantTitle,
        ),
      );
    }
    if (!sku) sku = uniqueSku(titleCandidates);

    return sku ? { ...line, sku } : line;
  });
}

// ---------------------------------------------------------------------------
// Sincronización (impura)
// ---------------------------------------------------------------------------

/** Aplana la respuesta del catálogo a filas de `aliclik_skus`. */
export function flattenCatalog(
  products: readonly AliclikProduct[],
  isAgency: boolean,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const p of products) {
    for (const s of p.skus ?? []) {
      const ean = (s.ean ?? "").trim();
      if (!ean) continue; // sin EAN no sirve: es la clave con la que se pide
      out.push({
        ean,
        sku: s.sku?.trim() || null,
        product_id: p.id ?? null,
        product_name: p.name ?? null,
        sku_name: s.name ?? null,
        category: p.category ?? null,
        url_image: p.urlImage ?? null,
        regular_price: s.regularPrice ?? null,
        drop_price: s.dropPrice ?? null,
        stock_virtual: s.stockVirtual ?? null,
        warehouse_id: s.warehouseId ?? null,
        warehouse_name: s.warehouseName ?? null,
        format_time_agency: s.formatTimeAgency ?? null,
        shalom_origin_in: s.shalomOriginIn ?? null,
        is_agency_eligible: isAgency,
      });
    }
  }
  return out;
}

/** Columnas que solo trae la pasada `isAgency=true`. */
const AGENCY_COLUMNS = ["is_agency_eligible", "format_time_agency", "shalom_origin_in"] as const;

/**
 * Une las dos pasadas del catálogo en filas de `aliclik_skus`.
 *
 * `agency` es `null` cuando la pasada de agencia falló. Entonces las filas salen
 * SIN las columnas de agencia y el upsert no las toca: cada EAN conserva la
 * elegibilidad y la hora de corte de la última pasada buena, y los EAN nuevos
 * entran con el valor por defecto (no apto). Antes se escribían los valores de
 * la pasada normal —`is_agency_eligible = false` para todos—, así que un error
 * pasajero de Aliclik dejaba el catálogo entero como no despachable por agencia
 * hasta el sync siguiente, y cada pedido de agencia se bloqueaba con
 * `no_apto_agencia` sin que nada avisara del porqué.
 *
 * Todas las filas llevan las mismas columnas, a propósito: supabase-js arma la
 * lista de columnas con la unión de las claves y rellena con NULL las que le
 * falten a una fila, e `is_agency_eligible` es NOT NULL.
 */
export function buildCatalogRows(
  base: readonly AliclikProduct[],
  agency: readonly AliclikProduct[] | null,
): Record<string, unknown>[] {
  const rows = new Map<string, Record<string, unknown>>();
  for (const r of flattenCatalog(base, false)) rows.set(String(r.ean), r);

  if (!agency) {
    return [...rows.values()].map((r) => {
      const row = { ...r };
      for (const column of AGENCY_COLUMNS) delete row[column];
      return row;
    });
  }

  for (const r of flattenCatalog(agency, true)) {
    const prev = rows.get(String(r.ean));
    // La pasada de agencia gana en sus campos propios y marca la elegibilidad,
    // pero no debe perder lo que solo trae la pasada normal.
    rows.set(String(r.ean), prev ? { ...prev, ...r, is_agency_eligible: true } : r);
  }
  return [...rows.values()];
}

export interface CatalogSyncResult {
  ok: boolean;
  skus: number;
  /** SKU de la tienda (su catálogo y el historial de pedidos), de Shopify o de WooCommerce. */
  shopifySkus: number;
  /** De dónde salió la lista de productos de la tienda (MOM §38.12). */
  sourcePlatform: CatalogPlatform;
  agencySkus: number;
  agencies: number;
  packageSizes: number;
  autoMapped: number;
  /**
   * Pedidos abiertos a los que se les completó el SKU que no guardaron al
   * venderse (17-11-2026, lib/order-line-sku-backfill.ts).
   */
  ordersSkuFilled: number;
  errors: string[];
}

/** Cuánto historial de pedidos mira la sincronización como respaldo del catálogo de la tienda. */
export const CATALOG_ORDER_DAYS_FULL = 365;
const CATALOG_ORDER_DAYS_RECENT = 30;
const CATALOG_FULL_HOUR_LIMA = 3;

/**
 * El cron de cada hora mira el año entero una vez al día, a las 3 a. m. de Lima, y los últimos 30 días en las demás
 * (30-12-2026). Leer un año son 56 páginas de mil pedidos con su contenido completo, cada hora, para sembrar códigos
 * que casi siempre ya estaban. El botón de sincronizar sigue mirando el año. Pura.
 */
export function catalogOrderDays(now: Date): number {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Lima", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour === CATALOG_FULL_HOUR_LIMA ? CATALOG_ORDER_DAYS_FULL : CATALOG_ORDER_DAYS_RECENT;
}

/**
 * Refresca el espejo del catálogo de una tienda.
 *
 * Dos pasadas contra el mismo endpoint, como manda la documentación: la normal
 * y la de `isAgency=true`, que es la que dice qué SKUs son despachables por
 * Shalom y añade la hora de corte del almacén.
 *
 * El sync NO borra el mapeo manual: solo siembra los `source='auto'` por
 * igualdad exacta de SKU, que es el caso mayoritario, y deja el resto al equipo.
 */
export async function syncAliclikCatalog(
  storeId: string,
  opts: AliclikClientOpts,
  admin: SupabaseClient = createAdminSupabase(),
  source?: ShopifyClientOpts | SkuCatalogSource,
  sync: { orderDays?: number } = {},
): Promise<CatalogSyncResult> {
  const skuSource = toSkuSource(source);
  const out: CatalogSyncResult = {
    ok: true,
    skus: 0,
    shopifySkus: 0,
    sourcePlatform: skuSource.platform,
    agencySkus: 0,
    agencies: 0,
    packageSizes: 0,
    autoMapped: 0,
    ordersSkuFilled: 0,
    errors: [],
  };

  const base = await listAllProducts(opts, {});
  if (!base.ok) {
    return { ...out, ok: false, errors: [`Catálogo: ${base.error}`] };
  }
  const agency = await listAllProducts(opts, { isAgency: true });
  if (!agency.ok) {
    out.errors.push(
      `Catálogo de agencia: ${agency.error} (se conserva la elegibilidad para agencia de la sincronización anterior)`,
    );
  } else {
    out.agencySkus = agency.data.reduce((n, p) => n + (p.skus?.length ?? 0), 0);
  }

  const rows = buildCatalogRows(base.data, agency.ok ? agency.data : null);
  const payload: Record<string, unknown>[] = rows.map((r) => ({
    ...r,
    store_id: storeId,
    synced_at: new Date().toISOString(),
  }));
  out.skus = payload.length;

  if (payload.length) {
    const { error } = await admin.from("aliclik_skus").upsert(payload, { onConflict: "store_id,ean" });
    if (error) {
      out.ok = false;
      out.errors.push(`Guardar catálogo: ${error.message}`);
    }
  }

  // Siembra automática del mapeo. Dos señales, en este orden:
  //
  //   1. Mismo SKU en ambas plataformas. Es lo ideal, pero en la práctica casi
  //      nunca ocurre: Shopify usa numéricos ("818531465") y Aliclik códigos
  //      propios ("SXOW1"), así que por sí sola encuentra casi nada.
  //   2. Mismo NOMBRE normalizado. Aliclik replica el título del producto y solo
  //      le añade su sufijo de tienda, así que tras normalizar coinciden exacto.
  //      Esta es la que realmente hace el trabajo.
  //
  // `ignoreDuplicates` protege las decisiones del equipo: una fila que ya existe
  // (manual o auto) no se toca nunca.
  const seeds = new Map<string, { shopify_sku: string; ean: string }>();

  for (const r of payload) {
    const s = typeof r.sku === "string" ? normalizeSku(r.sku) : "";
    if (s) seeds.set(s, { shopify_sku: s, ean: String(r.ean) });
  }

  // Para asociar por nombre se usa primero el catálogo de la tienda: el activo
  // de Shopify o, en una tienda que ya crea en WooCommerce, el publicado de
  // WooCommerce (MOM §38.12). Los productos observados en pedidos quedan como
  // respaldo histórico. La sincronización lee WooCommerce de nuevo (`fresh`):
  // quien acaba de poner un SKU allí y sincroniza tiene que verlo.
  const storeDetails = await loadShopifySkuDetails(storeId, admin, sync.orderDays ?? CATALOG_ORDER_DAYS_FULL, skuSource, {
    fresh: true,
    onSourceError: (detail) => out.errors.push(skuSourceErrorText(skuSource.platform, detail)),
  });
  const shopifyProducts = skuNamesOf(storeDetails);
  out.shopifySkus = shopifyProducts.size;

  // EL SKU QUE EL PEDIDO NO GUARDÓ (17-11-2026, #AUR900965). Con el catálogo
  // recién leído, los pedidos abiertos que se vendieron cuando su producto no
  // tenía SKU lo reciben ahora, solo por la identidad de la variante. Así GF,
  // Swayp, Aliclik y los rótulos lo ven. Un fallo aquí no corta la sincronización.
  try {
    const filled = await backfillOpenOrderLineSkus(
      admin,
      storeId,
      [...storeDetails.values()],
      catalogSourceName(skuSource.platform) ?? "la tienda",
    );
    out.ordersSkuFilled = filled.orders.length;
    out.errors.push(...filled.errors);
  } catch (e) {
    out.errors.push(`SKU de pedidos: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (shopifyProducts.size) {
    // Un nombre que apunta a DOS EAN distintos es ambiguo: no se siembra ninguno
    // y queda para que lo decida una persona.
    const byName = new Map<string, string | null>();
    for (const r of payload) {
      const name = normalizeProductName(r.product_name as string | null);
      if (!name) continue;
      const ean = String(r.ean);
      if (!byName.has(name)) byName.set(name, ean);
      else if (byName.get(name) !== ean) byName.set(name, null); // ambiguo
    }
    for (const [shopifySku, title] of shopifyProducts) {
      if (seeds.has(shopifySku)) continue; // el SKU ya ganó
      const ean = byName.get(normalizeProductName(title));
      if (ean) seeds.set(shopifySku, { shopify_sku: shopifySku, ean });
    }
  }

  if (seeds.size) {
    const { error, count } = await admin.from("aliclik_sku_map").upsert(
      [...seeds.values()].map((s) => ({ ...s, store_id: storeId, source: "auto" as const })),
      { onConflict: "store_id,shopify_sku", ignoreDuplicates: true, count: "exact" },
    );
    if (error) out.errors.push(`Mapeo automático: ${error.message}`);
    else out.autoMapped = count ?? 0;
  }

  // Directorio de agencias. Su fallo NO invalida el sync: el catálogo ya sirve
  // para contraentrega, y por eso mismo lo cacheamos (su origen puede dar 502).
  const agencies = await listAgencies(opts);
  if (!agencies.ok) {
    out.errors.push(`Agencias: ${agencies.error}`);
  } else {
    const rowsA = agencies.data
      .filter((a) => a.id !== null && a.id !== undefined && String(a.id).trim())
      .map((a) => ({
        store_id: storeId,
        agency_id: String(a.id),
        name: a.name ?? null,
        address: a.address ?? null,
        department: a.department ?? null,
        province: a.province ?? null,
        district: a.district ?? null,
        synced_at: new Date().toISOString(),
      }));
    out.agencies = rowsA.length;
    if (rowsA.length) {
      const { error } = await admin
        .from("aliclik_agencies")
        .upsert(rowsA, { onConflict: "store_id,agency_id" });
      if (error) out.errors.push(`Guardar agencias: ${error.message}`);
    }
  }

  const sizes = await listPackageSizes(opts);
  if (!sizes.ok) {
    out.errors.push(`Tamaños de paquete: ${sizes.error}`);
  } else {
    const rowsP = sizes.data
      .filter((s) => (s.title ?? "").trim())
      .map((s, i) => ({
        store_id: storeId,
        title: (s.title ?? "").trim(),
        position: i,
        synced_at: new Date().toISOString(),
      }));
    out.packageSizes = rowsP.length;
    if (rowsP.length) {
      const { error } = await admin
        .from("aliclik_package_sizes")
        .upsert(rowsP, { onConflict: "store_id,title" });
      if (error) out.errors.push(`Guardar tamaños: ${error.message}`);
    }
  }

  return out;
}

/**
 * SKU → título de los productos de Shopify de una tienda.
 *
 * La fuente primaria es el catálogo activo de Shopify, paginado directamente
 * desde la Admin API. Los `orders.line_items` recientes se conservan como
 * respaldo para SKUs históricos o productos que ya no estén activos.
 */
export interface ShopifySkuDetails {
  shopifySku: string | null;
  title: string;
  variantTitle: string | null;
  productId: string | null;
  variantId: string | null;
  /**
   * WooCommerce: el SKU que tiene el producto padre cuando esta variación no
   * tiene el suyo (17-11-2026). Dice cómo se arregla: el SKU está puesto, pero
   * en el producto y no en la variación.
   */
  parentSku?: string | null;
}

const SHOPIFY_NO_SKU_PREFIX = "__SHOPIFY_NO_SKU__:";

/**
 * Conserva también las variantes activas que todavía no tienen SKU. No pueden
 * mapearse a Aliclik, pero deben ser visibles para que el equipo pueda corregir
 * el dato en Shopify en vez de confundir "sin SKU" con "no sincronizado".
 */
export function collectActiveShopifyCatalogDetails(
  variants: readonly (ActiveShopifyCatalogVariant & { parentSku?: string | null })[],
  out = new Map<string, ShopifySkuDetails>(),
): Map<string, ShopifySkuDetails> {
  for (const variant of variants) {
    const sku = normalizeSku(variant.sku);
    const title = variant.productTitle.trim();
    if (!title) continue;
    const rowKey = sku || `${SHOPIFY_NO_SKU_PREFIX}${variant.variantId || variant.productId}`;
    out.set(rowKey, {
      shopifySku: sku || null,
      title,
      variantTitle: variant.variantTitle,
      productId: variant.productId || null,
      variantId: variant.variantId || null,
      ...(!sku && variant.parentSku ? { parentSku: variant.parentSku } : {}),
    });
  }
  return out;
}

type ShopifySkuItem = {
  sku?: string | null;
  title?: string | null;
  name?: string | null;
  variant_title?: string | null;
  variantTitle?: string | null;
  variant?: { title?: string | null } | null;
};

function normalizedVariantTitle(item: ShopifySkuItem): string | null {
  const value = (
    item.variant_title ??
    item.variantTitle ??
    item.variant?.title ??
    ""
  ).trim();
  return value && value.toLowerCase() !== "default title" ? value : null;
}

/**
 * Las sincronizaciones antiguas no copiaban la variante a `line_items`, pero
 * el webhook original sí quedó completo en `raw`. Se combinan ambas fuentes
 * para reparar el catálogo histórico sin esperar una venta nueva.
 */
function skuItemsFromOrder(lineItems: unknown, raw: unknown): ShopifySkuItem[] {
  const stored = Array.isArray(lineItems) ? (lineItems as ShopifySkuItem[]) : [];
  if (!raw || typeof raw !== "object") return stored;

  const payload = raw as {
    line_items?: unknown;
    lineItems?: { edges?: Array<{ node?: ShopifySkuItem | null }> } | null;
  };
  const rest = Array.isArray(payload.line_items)
    ? (payload.line_items as ShopifySkuItem[])
    : [];
  const graphql = Array.isArray(payload.lineItems?.edges)
    ? payload.lineItems.edges
        .map((edge) => edge?.node)
        .filter((item): item is ShopifySkuItem => Boolean(item))
    : [];

  return [...stored, ...rest, ...graphql];
}

export function collectShopifySkuDetails(
  rows: Array<{ line_items: unknown; raw: unknown }>,
  out = new Map<string, ShopifySkuDetails>(),
): Map<string, ShopifySkuDetails> {
  for (const row of rows) {
    for (const item of skuItemsFromOrder(row.line_items, row.raw)) {
      const sku = normalizeSku(item.sku);
      const title = (item.title ?? item.name ?? "").trim();
      if (!sku || !title) continue;

      const variantTitle = normalizedVariantTitle(item);
      const current = out.get(sku);
      if (!current) {
        out.set(sku, {
          shopifySku: sku,
          title,
          variantTitle,
          productId: null,
          variantId: null,
        });
      } else if (!current.variantTitle && variantTitle) {
        out.set(sku, { ...current, variantTitle });
      }
    }
  }
  return out;
}

/** Opciones de la carga de SKU de la tienda. */
export interface SkuLoadOpts {
  /**
   * El catálogo activo de Shopify no se pudo leer y se siguió solo con el
   * historial de pedidos. Recibe por qué, en corto y sin nada de la respuesta.
   */
  onShopifyError?: (detail: string) => void;
  /**
   * El catálogo de la tienda (Shopify o WooCommerce) no se pudo leer, o se leyó
   * a medias, y se siguió (o se completó) con el historial de pedidos. Recibe
   * por qué, en corto y sin nada de la respuesta.
   */
  onSourceError?: (detail: string) => void;
  /** WooCommerce: leer el catálogo de nuevo aunque haya uno reciente en memoria. */
  fresh?: boolean;
}

// ---------------------------------------------------------------------------
// La fuente de la lista: Shopify o WooCommerce (MOM §38.12)
// ---------------------------------------------------------------------------

/**
 * De dónde sale la lista de productos de la tienda:
 *
 *   · `shopify`: el catálogo activo de Shopify, con su token (sin token, solo el
 *     historial de pedidos, como siempre);
 *   · `woocommerce`: el catálogo publicado de WooCommerce, con las claves de la
 *     tienda. `woo: null` es una tienda en WooCommerce cuyas claves no se pueden
 *     usar: solo el historial, y `problem` dice por qué;
 *   · `platform: null`: no se pudo leer la tienda; solo el historial.
 */
export type SkuCatalogSource =
  | { platform: "shopify"; shopify?: ShopifyClientOpts }
  | { platform: "woocommerce"; woo: WooClientOpts | null; problem?: string }
  | { platform: null; problem: string };

/** Las llamadas viejas pasan las opciones de Shopify a secas: siguen igual. */
function toSkuSource(source: ShopifyClientOpts | SkuCatalogSource | undefined): SkuCatalogSource {
  if (!source) return { platform: "shopify" };
  if ("platform" in source) return source;
  return { platform: "shopify", shopify: source };
}

/**
 * La fuente de una tienda, por `stores.platform` (MOM §38.1): con `woocommerce`
 * y sus claves de la API, WooCommerce; con `shopify` (o sin la 0274), Shopify
 * con su token, exactamente como antes. Solo lee la base; no llama a ninguna API.
 */
export async function loadSkuCatalogSource(
  admin: SupabaseClient,
  storeId: string,
  shopifyCreds: { shopify_domain: string; shopify_token: string | null } | null | undefined,
): Promise<SkuCatalogSource> {
  const shopify: SkuCatalogSource = {
    platform: "shopify",
    shopify: shopifyCreds?.shopify_token
      ? { domain: shopifyCreds.shopify_domain, token: shopifyCreds.shopify_token }
      : undefined,
  };
  const { creds, error } = await loadWooStoreCreds(admin, storeId);
  if (error) {
    if (isWooMigrationMissing({ message: error })) return shopify;
    return { platform: null, problem: "No se pudo leer la plataforma de la tienda." };
  }
  if (!creds || creds.platform !== "woocommerce") return shopify;
  if (!hasWooApiCredentials(creds)) {
    return {
      platform: "woocommerce",
      woo: null,
      problem: "Sus claves de la API no se pueden usar: revísalas en Ajustes → WooCommerce.",
    };
  }
  return { platform: "woocommerce", woo: wooClientOpts(creds) };
}

/** El aviso de la sincronización cuando el catálogo de la tienda falló o quedó a medias. */
export function skuSourceErrorText(platform: CatalogPlatform, detail: string): string {
  if (platform === "shopify") {
    return `Catálogo activo de Shopify: ${detail} Se asoció con el historial de pedidos.`;
  }
  const name = catalogSourceName(platform);
  return `${name ? `Catálogo de ${name}` : "Catálogo de la tienda"}: ${detail} Se asoció con el historial de pedidos.`;
}

/** Por qué falló WooCommerce, en corto: el `WooError` ya viene sin secretos ni URL. */
function wooFailureDetail(e: unknown): string {
  return e instanceof WooError ? e.message : "No se pudo leer el catálogo de WooCommerce.";
}

/**
 * El catálogo de WooCommerce de cada tienda, unos minutos en memoria. Cada
 * acción de la pantalla (asociar, vincular Swayp) la vuelve a pintar, y leer
 * WooCommerce entero cada vez son decenas de llamadas: la lista se reusa y
 * «Sincronizar catálogo» la lee de nuevo (`fresh`). Una lectura en curso se
 * comparte; una que falló no se guarda.
 */
export const WOO_CATALOG_CACHE_MS = 5 * 60_000;
const wooCatalogCache = new Map<string, { at: number; listing: Promise<WooCatalogListing> }>();

/** Solo pruebas. */
export function clearWooCatalogCache(): void {
  wooCatalogCache.clear();
}

function loadWooCatalogCached(
  key: string,
  client: WooClientOpts,
  fresh: boolean,
): Promise<WooCatalogListing> {
  const hit = wooCatalogCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < WOO_CATALOG_CACHE_MS) return hit.listing;
  const listing = listWooCatalogVariants(client);
  const entry = { at: Date.now(), listing };
  wooCatalogCache.set(key, entry);
  listing.catch(() => {
    if (wooCatalogCache.get(key) === entry) wooCatalogCache.delete(key);
  });
  return listing;
}

/**
 * SKU → producto y variante de Shopify.
 *
 * La variante forma parte de la identidad del SKU. Dos filas pueden compartir
 * el producto y diferir solo en talla, color o presentación.
 */
export async function loadShopifySkuDetails(
  storeId: string,
  admin: SupabaseClient = createAdminSupabase(),
  sinceDays = 365,
  source?: ShopifyClientOpts | SkuCatalogSource,
  opts: SkuLoadOpts = {},
): Promise<Map<string, ShopifySkuDetails>> {
  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
  const out = new Map<string, ShopifySkuDetails>();
  const skuSource = toSkuSource(source);
  const shopifyOpts = skuSource.platform === "shopify" ? skuSource.shopify : undefined;

  // Una tienda que ya crea en WooCommerce (MOM §38.12): su catálogo publicado,
  // por la API de WooCommerce y solo leyendo. Shopify no se consulta. Si
  // WooCommerce falla o no alcanza el tiempo, sigue (o se completa) con el
  // historial de pedidos de abajo, como con Shopify caído.
  if (skuSource.platform === "woocommerce") {
    if (!skuSource.woo) {
      opts.onSourceError?.(skuSource.problem ?? "Sus claves de la API no se pueden usar.");
    } else {
      try {
        const key = `${storeId}|${skuSource.woo.siteUrl}`;
        const listing = await loadWooCatalogCached(key, skuSource.woo, Boolean(opts.fresh));
        collectActiveShopifyCatalogDetails(listing.variants, out);
        if (!listing.complete) {
          opts.onSourceError?.(
            `Se leyó en parte (${listing.incompleteReason ?? "incompleto"}).`,
          );
        }
      } catch (e) {
        opts.onSourceError?.(wooFailureDetail(e));
      }
    }
  } else if (skuSource.platform === null) {
    opts.onSourceError?.(skuSource.problem);
  }

  // Fuente primaria: catálogo activo real. Antes esta pantalla se armaba solo
  // con productos que ya habían aparecido en `orders.line_items`; por eso un
  // producto nuevo como Astaxantina era invisible hasta conseguir una venta.
  //
  // Si Shopify falla —caído, sin permiso o con la tienda dada de baja (Kenku y
  // Aurela salen de Shopify el 28-10-2026)— no se corta nada: se sigue con el
  // historial de pedidos de abajo, que es como funcionaba antes. Lo único que se
  // pierde es el producto que todavía no se vendió nunca. Antes el error subía:
  // el sync del catálogo de Aliclik se cortaba después de guardar los SKU y sin
  // mapeo automático, agencias ni tamaños, y la pantalla de mapeo no cargaba.
  if (shopifyOpts) {
    let variants: ActiveShopifyCatalogVariant[] | null = null;
    try {
      variants = await listActiveShopifyCatalogVariants(shopifyOpts);
    } catch (e) {
      const detail = shopifyFailureDetail(e);
      opts.onShopifyError?.(detail);
      opts.onSourceError?.(detail);
    }
    if (variants) collectActiveShopifyCatalogDetails(variants, out);
  }

  // Paginado: PostgREST corta en 1000 filas por respuesta.
  const PAGE = 1000;
  for (let from = 0; from < 50_000; from += PAGE) {
    const { data, error } = await admin
      .from("orders")
      .select(
        "created_at,line_items,raw_line_items:raw->line_items,raw_graphql_line_items:raw->lineItems",
      )
      .eq("store_id", storeId)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error || !data?.length) break;

    collectShopifySkuDetails(
      (
        data as Array<{
          created_at: string;
          line_items: unknown;
          raw_line_items: unknown;
          raw_graphql_line_items: unknown;
        }>
      ).map((row) => ({
        line_items: row.line_items,
        raw: {
          line_items: row.raw_line_items,
          lineItems: row.raw_graphql_line_items,
        },
      })),
      out,
    );
    if (data.length < PAGE) break;
  }
  return out;
}

/** Compatibilidad para el mapeo automático, que solo compara nombres. */
export async function loadShopifySkuNames(
  storeId: string,
  admin: SupabaseClient = createAdminSupabase(),
  sinceDays = 365,
  source?: ShopifyClientOpts | SkuCatalogSource,
  opts: SkuLoadOpts = {},
): Promise<Map<string, string>> {
  return skuNamesOf(await loadShopifySkuDetails(storeId, admin, sinceDays, source, opts));
}

/** SKU → título, de los que tienen SKU. */
function skuNamesOf(details: Map<string, ShopifySkuDetails>): Map<string, string> {
  return new Map(
    [...details.values()]
      .filter((item): item is ShopifySkuDetails & { shopifySku: string } => Boolean(item.shopifySku))
      .map((item) => [item.shopifySku, item.title]),
  );
}

/** Columnas del espejo que necesita el resolutor. */
const SKU_COLUMNS =
  "ean,sku,product_name,sku_name,stock_virtual,warehouse_id,warehouse_name," +
  "format_time_agency,shalom_origin_in,is_agency_eligible,synced_at";

/** PostgREST corta cada respuesta en `db-max-rows` (1000 en Supabase). */
const PAGE = 1000;

/**
 * Lee TODAS las filas de una tabla del catálogo, paginando.
 *
 * Sin esto se leen solo las primeras 1000. Con un catálogo de 3.666 SKUs eso
 * significaba que el resolutor daba "ean_desconocido" para mapeos correctos, y
 * que la pantalla no ofrecía dos tercios de los productos — un fallo silencioso
 * y de los peores, porque el sistema parece funcionar y simplemente miente.
 */
async function readAll<T>(
  admin: SupabaseClient,
  table: string,
  columns: string,
  storeId: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from(table)
      .select(columns)
      .eq("store_id", storeId)
      .order("ean", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error || !data?.length) break;
    out.push(...(data as T[]));
    if (data.length < PAGE) break;
    // Tope de seguridad: 50.000 filas es mucho más de lo que cabe esperar y
    // evita un bucle infinito si el orden no fuera estable.
    if (out.length >= 50_000) break;
  }
  return out;
}

/** Carga el catálogo y el mapeo de una tienda (para el resolutor). */
export async function loadCatalogFor(
  storeId: string,
  admin: SupabaseClient = createAdminSupabase(),
): Promise<{ skus: AliclikSkuRow[]; mapping: AliclikSkuMapRow[] }> {
  const [skus, mapping] = await Promise.all([
    readAll<AliclikSkuRow>(admin, "aliclik_skus", SKU_COLUMNS, storeId),
    readAll<AliclikSkuMapRow>(admin, "aliclik_sku_map", "shopify_sku,ean", storeId),
  ]);
  return { skus, mapping };
}

/**
 * Hora de la última sincronización: la MÁS RECIENTE de todo el espejo.
 *
 * No sirve la de una fila cualquiera. El sync hace upsert y no borra, así que un
 * producto que su proveedor retiró del catálogo de Aliclik conserva para siempre
 * la hora de la última vez que apareció. La pantalla leía la primera fila por
 * EAN —un producto de otro proveedor que desapareció el 22-09— y el 2-10, recién
 * sincronizada, anunciaba «sincronizado 22/9».
 */
export function latestSyncedAt(
  rows: readonly { synced_at?: string | null }[],
): string | null {
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const row of rows) {
    const ms = row.synced_at ? Date.parse(row.synced_at) : NaN;
    if (Number.isFinite(ms) && ms > latestMs) {
      latest = row.synced_at ?? null;
      latestMs = ms;
    }
  }
  return latest;
}

/**
 * Horas que un producto puede faltar en la sincronización antes de darlo por
 * retirado. Se sincroniza cada hora: tres pasadas seguidas sin traerlo no son
 * una lectura suelta que salió corta.
 */
export const ALICLIK_GONE_AFTER_HOURS = 3;

/**
 * ¿Aliclik retiró este producto de su catálogo? Devuelve cuándo se vio por
 * última vez (dd/mm/aaaa, hora de Lima), o null si sigue.
 *
 * #KP216235 (26-12-2026): el shampoo REBROTA estaba asociado a un EAN que Aliclik
 * dejó de traer el 12-11. El sync no borra filas, así que la pantalla lo enseñaba
 * con ✓ y «stock 965», y Aliclik rechazó la guía siete veces: «No se encontraron
 * los siguientes SKUs/EANs o son privados».
 *
 * Se compara con la última sincronización de la tienda, no con la hora de ahora:
 * si la sincronización lleva un día caída, ningún producto se da por retirado.
 * Pura.
 */
export function goneFromAliclik(
  syncedAt: string | null | undefined,
  latest: string | null | undefined,
): string | null {
  const seen = syncedAt ? Date.parse(syncedAt) : NaN;
  const last = latest ? Date.parse(latest) : NaN;
  if (!Number.isFinite(seen) || !Number.isFinite(last)) return null;
  if (last - seen <= ALICLIK_GONE_AFTER_HOURS * 3_600_000) return null;
  const [y, m, d] = new Date(seen - 5 * 3_600_000).toISOString().slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** Desde cuándo cuenta como vigente un producto: el corte de `goneFromAliclik`, para la consulta. Pura. */
export function aliclikLiveSince(latest: string | null | undefined): string | null {
  const last = latest ? Date.parse(latest) : NaN;
  return Number.isFinite(last) ? new Date(last - ALICLIK_GONE_AFTER_HOURS * 3_600_000).toISOString() : null;
}

/** El aviso de la cotización. Pura. */
export function goneWarning(title: string | null, ean: string, since: string): string {
  return (
    `${title ?? "Un producto"} (EAN ${ean}) no aparece en el catálogo de Aliclik desde el ${since}: ` +
    "puede estar agotado o tener otro EAN. Si Aliclik rechaza la guía, corrige su asociación en Catálogo de productos."
  );
}

/**
 * Qué hacer cuando Aliclik rechaza la guía porque no conoce el EAN («No se
 * encontraron los siguientes SKUs/EANs o son privados: 1400039731262»). Vacío
 * con cualquier otro rechazo. Pura.
 */
export function aliclikUnknownEanHint(error: string | null | undefined): string {
  return /no se encontraron los siguientes skus/i.test(error ?? "")
    ? " Ese producto ya no está en Aliclik con ese EAN: corrige su asociación en Catálogo de productos y vuelve a cotizar. Repetir no lo arregla."
    : "";
}

/** Igual que `loadCatalogFor`, pero con las columnas que la pantalla muestra. */
export async function loadAllAliclikSkus(
  storeId: string,
  admin: SupabaseClient = createAdminSupabase(),
): Promise<(AliclikSkuRow & { sku_name: string | null; synced_at: string })[]> {
  return readAll(admin, "aliclik_skus", SKU_COLUMNS, storeId);
}
