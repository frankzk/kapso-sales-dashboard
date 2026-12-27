import "server-only";

// Los productos de los correos (MOM §46.8): foto, precio y enlace salen de la API
// pública de la tienda al momento de enviar, así un correo nunca lleva un precio
// viejo ni un producto agotado. La oferta «paga 2 y lleva 3» y los relacionados
// salen de la ficha, con las claves de la tienda.

import { flowProductKind, flowUrl, type EmailFlow } from "@/lib/email-flows";
import type { FlowBrandConfig } from "@/lib/email-flow-brands";
import type { FlowProduct } from "@/lib/email-flow-templates";
import { withWooAuthFallback, wooClientOpts, type WooStoreCreds, hasWooApiCredentials } from "@/lib/woocommerce-intake";
import { wooRequest } from "@/lib/woocommerce";

export interface CatalogProduct {
  id: string;
  title: string;
  permalink: string;
  image: string | null;
  price: number | null;
  categories: string[];
  inStock: boolean;
}

interface StoreApiProduct {
  id: number;
  name: string;
  permalink: string;
  is_in_stock?: boolean;
  prices?: { price?: string; currency_minor_unit?: number };
  images?: { src?: string; srcset?: string }[];
  categories?: { slug: string }[];
}

/** «&#8211;» y compañía: WordPress manda los nombres con entidades. */
export function decodeStoreText(raw: string): string {
  const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", ndash: "–", mdash: "—" };
  return raw
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n: string) => named[n.toLowerCase()] ?? m)
    .trim();
}

/** La foto más chica que se ve nítida en 300 px; si no hay tamaños, la original. */
export function pickImage(img: { src?: string; srcset?: string } | undefined): string | null {
  const sizes = (img?.srcset ?? "")
    .split(",")
    .map((s) => /^\s*(\S+)\s+(\d+)w\s*$/.exec(s))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ url: m[1]!, w: Number(m[2]) }))
    .filter((s) => s.w >= 560)
    .sort((a, b) => a.w - b.w);
  return sizes[0]?.url ?? img?.src ?? null;
}

export function parseStoreProduct(p: StoreApiProduct): CatalogProduct {
  const cents = Number(p.prices?.price);
  const unit = 10 ** (p.prices?.currency_minor_unit ?? 2);
  return {
    id: String(p.id),
    title: decodeStoreText(p.name),
    permalink: p.permalink,
    image: pickImage(p.images?.[0]),
    price: Number.isFinite(cents) && cents > 0 ? cents / unit : null,
    categories: (p.categories ?? []).map((c) => c.slug),
    inStock: p.is_in_stock !== false,
  };
}

/** El catálogo de una tienda durante una pasada del cron: cada cosa se pide una vez. */
export class FlowCatalog {
  private byId = new Map<string, CatalogProduct | null>();
  private meta = new Map<string, { pack: boolean; related: string[] }>();
  private popular: Promise<CatalogProduct[]> | null = null;

  constructor(
    private brand: FlowBrandConfig,
    private creds: WooStoreCreds | null,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async storeApi(params: Record<string, string>): Promise<CatalogProduct[]> {
    const url = new URL("/wp-json/wc/store/v1/products", this.brand.siteUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(20_000), cache: "no-store", headers: { "User-Agent": "kapta-dashboard" } });
    if (!res.ok) throw new Error(`la tienda contestó ${res.status} al pedir productos`);
    return ((await res.json()) as StoreApiProduct[]).map(parseStoreProduct);
  }

  async products(ids: readonly string[]): Promise<CatalogProduct[]> {
    const missing = [...new Set(ids)].filter((id) => /^\d+$/.test(id) && !this.byId.has(id));
    if (missing.length) {
      const found = await this.storeApi({ include: missing.join(","), per_page: String(Math.min(100, missing.length)) });
      for (const id of missing) this.byId.set(id, null);
      for (const p of found) this.byId.set(p.id, p);
    }
    return ids.map((id) => this.byId.get(id)).filter((p): p is CatalogProduct => !!p);
  }

  /** Los más pedidos que se pueden recomendar: con stock, foto y precio, y sin los íntimos. */
  bestSellers(): Promise<CatalogProduct[]> {
    this.popular ??= this.storeApi({ orderby: "popularity", order: "desc", per_page: "30" }).then((list) => list.filter((p) => this.recommendable(p)));
    return this.popular;
  }

  private recommendable(p: CatalogProduct): boolean {
    return p.inStock && !!p.image && !!p.price && !p.categories.some((c) => this.brand.hiddenCategories.includes(c));
  }

  /** La oferta general y los relacionados de una ficha. Si no se puede leer, sin oferta ni relacionados. */
  private async productMeta(ids: readonly string[]): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => /^\d+$/.test(id) && !this.meta.has(id));
    if (!missing.length || !hasWooApiCredentials(this.creds)) return;
    try {
      const opts = wooClientOpts(this.creds, { fetchImpl: this.fetchImpl });
      const { value } = await withWooAuthFallback(opts, (o) =>
        wooRequest<{ id: number; meta_data?: { key: string; value: unknown }[] }[]>(o, {
          path: "/products",
          query: { include: missing.join(","), per_page: Math.min(100, missing.length), _fields: "id,meta_data" },
        }),
      );
      for (const p of value.data) {
        const get = (key: string) => p.meta_data?.find((m) => m.key === key)?.value;
        const ids = [get("_cod_relacionados_vivo"), get("_cod_relacionados")].find((v): v is unknown[] => Array.isArray(v) && v.length > 0) ?? [];
        this.meta.set(String(p.id), { pack: !get("_cod_packs_mode"), related: ids.map(String) });
      }
    } catch (e) {
      console.warn("[email-flows] no se leyó la ficha", e instanceof Error ? e.message : e);
    }
  }

  async toFlowProducts(list: readonly CatalogProduct[], flow: EmailFlow, content: string): Promise<FlowProduct[]> {
    await this.productMeta(list.map((p) => p.id));
    return list.map((p) => ({
      id: p.id,
      title: p.title,
      url: flowUrl(p.permalink, flow, content),
      image: this.brand.photos[p.id] ?? p.image,
      wide: p.id in this.brand.photos,
      price: p.price,
      pack: this.meta.get(p.id)?.pack ?? false,
      kind: flowProductKind(p.title, p.categories),
    }));
  }

  /** Hasta `n` productos que van con uno: los relacionados de su ficha y, si faltan, los más pedidos de su categoría. */
  async complements(id: string, n: number): Promise<CatalogProduct[]> {
    await this.productMeta([id]);
    const related = (await this.products(this.meta.get(id)?.related ?? [])).filter((p) => p.id !== id && this.recommendable(p));
    const out = related.slice(0, n);
    if (out.length < n) {
      const own = (await this.products([id]))[0];
      const cats = new Set(own?.categories ?? []);
      for (const p of await this.bestSellers()) {
        if (out.length >= n) break;
        if (p.id !== id && !out.some((x) => x.id === p.id) && p.categories.some((c) => cats.has(c))) out.push(p);
      }
    }
    return out;
  }
}
