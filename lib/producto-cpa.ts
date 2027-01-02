// CPA por producto (owner, 06-12-2026; MOM §17.8). Puro + testeado.
//
// «¿Cómo sacamos CPA por producto? para saber qué escalar». Y la regla del
// owner: «no tomo la decisión en base al margen, sino en base a la división
// entre el CPA / Ticket promedio: si está debajo de 16 % escalo, si no
// mantengo o si es muy alto, reduzco»; «muy alto» es mayor a 19 % (owner,
// 07-12-2026). CPA ÷ ticket = (gasto ÷ pedidos) ÷ (ventas ÷ pedidos) = gasto ÷
// ventas del producto, así que la cuenta no depende de cómo se cuenten los
// pedidos con dos productos.
//
// El gasto de Meta viene por anuncio. Cada anuncio toma su producto así:
//
// 1. El que tiene el ANUNCIO (`meta_ads.promoted_*`, «Anuncios de Meta»): manda
//    siempre. Es la excepción, p. ej. el conjunto «b12» dentro de «CBO R-alpha».
// 2. El que una persona CONFIRMÓ para su CAMPAÑA (`meta_campaign_products`,
//    0370). Kapta lo sugiere con los pedidos atribuidos a la campaña: con
//    10 o más y el mismo producto en el 80 % o más, se confirma con un clic.
//    La sugerencia no cuenta hasta que alguien la confirma.
// 3. Ninguno: ese gasto queda en «Sin producto» y se dice cuánto es.
//
// Por producto, dos cifras:
// - **CPA** = su gasto ÷ TODOS los pedidos de la tienda que lo llevan (la misma
//   base que el CPA del periodo, §17.7). Es el que decide.
// - **CPA atribuido** = su gasto ÷ los pedidos de esos días que llegaron por esos
//   anuncios y lo llevan, aunque la clienta escribiera días antes (owner,
//   17-12-2026). Más alto: no ve la venta que el anuncio empujó por otro lado.
//
// Las mismas reglas que el CPA del periodo: solo los días con el gasto
// completo, el día local de la tienda, sin cancelados, y los dólares a soles a
// `USD_TO_PEN` (3.50). Las ventas de un producto son el neto del pedido (total − reembolso)
// repartido por el valor de sus líneas.

import { atribuyePedidoWeb, construyeCatalogo, type AnuncioMeta, type WebAdOrder } from "@/lib/cod-cart-attribution";
import type { ClosingChannelKey } from "@/lib/closing-channel";
import { orderArrival, type OrderArrival } from "@/lib/order-origin";
import { spendInCurrency } from "@/lib/ltv";
import { campaignLineMatches, compactCampaignText } from "@/lib/metrics";
import type { AdMeta } from "@/lib/meta-ads";
import type { OriginSalesResult } from "@/lib/consolidado-origen";
import { cpaStoreState, type CpaStoreInput, type PeriodCpaInputs } from "@/lib/periodo-cpa";
import type { LeadRow, OrderRow } from "@/lib/types";
import type { AdFatigue } from "@/lib/ad-fatigue";

/** CPA ÷ ticket por debajo de esto: escalar (owner, 06-12-2026). */
export const SCALE_BELOW = 0.16;
/** CPA ÷ ticket por encima de esto: reducir (owner, 07-12-2026: «mayor a 19 %»). */
export const REDUCE_ABOVE = 0.19;
/** Pedidos atribuidos que necesita una campaña para que Kapta sugiera su producto. */
export const SUGGEST_MIN_ORDERS = 10;
/** Parte de esos pedidos que tiene que llevar el mismo producto. */
export const SUGGEST_MIN_SHARE = 0.8;
/**
 * Pedidos atribuidos que necesita una campaña SIN confirmar para que la fila de
 * su producto avise de su gasto (con menos, dos pedidos sueltos ya darían 100 %).
 */
export const PENDING_MIN_ORDERS = 5;
/** Cuántos productos se ofrecen para elegir a mano. */
const MAX_CHOICES = 80;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Lo que guarda la 0370: el producto que una persona confirmó para una campaña. */
export interface CampaignProductConfirmation {
  storeId: string;
  campaignId: string;
  productName: string;
  skus: string[];
  confirmedAt: string | null;
}

/** Un pedido que llegó por un anuncio: por un lead del anuncio o por la web con su `utm`. */
export interface AttributedOrder {
  storeId: string;
  adId: string | null;
  campaignId: string | null;
  order: OrderRow;
}

/**
 * Los pedidos atribuidos a Meta, sin repetir: los de los leads de anuncios y los
 * de la web. Un pedido web toma su anuncio como el panel de campañas
 * (`atribuyePedidoWeb`): el id que cite su `utm` o, si no trae ninguno, el NOMBRE
 * del anuncio dentro de su campaña (`utm_id`), solo si en esa campaña lo lleva un
 * anuncio y nada más. Si no, su campaña. Pure.
 *
 * El nombre importa (owner, 18-12-2026, «CBO KC ETHIOPIAN 0211 CINCO»: Meta 24 compras, Kapta 0 y «Bajar primero»):
 * las plantillas de URL de Kenku mandan el nombre en `utm_medium` y no el id. Del 15 al 17-12, de 299 pedidos web de
 * Kenku, 55 traían el id y 208 solo el nombre; esos caían en «Por campaña» y su anuncio salía sin pedidos.
 *
 * `catalog` son los anuncios de las campañas que citan esos pedidos (`getMetaAdCatalog`): el nombre se compara contra
 * la campaña ENTERA, con sus anuncios pausados, para no dárselo a uno cuando dos lo llevan. Cuenta igual que antes lo
 * que no gastó ni trajo leads en el periodo: un anuncio fuera de `ads` deja el pedido en su campaña, y una campaña
 * fuera de `ads`, fuera.
 */
export function attributedOrders(
  leads: readonly Pick<LeadRow, "ad_id" | "order_id">[],
  leadOrders: readonly OrderRow[],
  webOrders: readonly WebAdOrder[],
  ads: Record<string, AdMeta>,
  catalog: readonly AnuncioMeta[] = [],
): AttributedOrder[] {
  const byId = new Map(leadOrders.filter((o) => o.id).map((o) => [o.id!, o]));
  const campaigns = new Set(Object.values(ads).map((a) => a.campaignId).filter((c): c is string => !!c));
  const out = new Map<string, AttributedOrder>();
  for (const lead of leads) {
    const order = lead.order_id ? byId.get(lead.order_id) : undefined;
    if (!order?.id || out.has(order.id)) continue;
    const adId = lead.ad_id ?? null;
    out.set(order.id, { storeId: order.store_id, adId, campaignId: adId ? ads[adId]?.campaignId ?? null : null, order });
  }
  const known = new Map(catalog.filter((a) => a.adId).map((a) => [a.adId, a]));
  for (const [adId, meta] of Object.entries(ads)) {
    if (!known.has(adId)) known.set(adId, { adId, adsetId: meta.adsetId, campaignId: meta.campaignId, adName: meta.adName });
  }
  const catalogo = construyeCatalogo([...known.values()]);
  for (const web of webOrders) {
    const order = web.order;
    if (!order.id || out.has(order.id)) continue;
    const hit = atribuyePedidoWeb(web.utm, catalogo);
    const adId = hit?.adId && ads[hit.adId] ? hit.adId : null;
    const campaignId = adId ? ads[adId]!.campaignId ?? hit!.campaignId : hit?.campaignId && campaigns.has(hit.campaignId) ? hit.campaignId : null;
    if (!adId && !campaignId) continue;
    out.set(order.id, { storeId: order.store_id, adId, campaignId, order });
  }
  return [...out.values()];
}

/**
 * Las ventas cuyo anuncio hay que buscar en su lead (`getOrderLeadAds`): las que no vienen ya de un lead del periodo
 * (esas las trae la cohorte de adquisición). Pure.
 */
export function ordersWithoutPeriodLead(
  sales: readonly Pick<OrderRow, "id">[],
  periodLeads: readonly Pick<LeadRow, "order_id">[],
): string[] {
  const fromLeads = new Set(periodLeads.map((l) => l.order_id).filter(Boolean));
  return sales.map((o) => o.id).filter((id): id is string => !!id && !fromLeads.has(id));
}

export type ProductSignal = "escalar" | "mantener" | "reducir";

/** La decisión del owner para un CPA ÷ ticket: < 16 % escalar; > 19 % reducir; si no, mantener. */
export function signalOf(ratio: number): ProductSignal {
  if (ratio < SCALE_BELOW) return "escalar";
  if (ratio > REDUCE_ABOVE) return "reducir";
  return "mantener";
}

export interface ProductCpaRow {
  key: string;
  title: string;
  /** El gasto de sus anuncios en los días completos, en la moneda de la tienda. */
  spend: number;
  /** Pedidos de la tienda en esos días que llevan el producto. */
  orders: number;
  /** Su parte del neto de esos pedidos. */
  revenue: number;
  ticket: number | null;
  cpa: number | null;
  /** CPA ÷ ticket (= gasto ÷ ventas). null sin ventas. */
  ratio: number | null;
  /** null sin ventas, o si depende de confirmar campañas (`undecided`). */
  signal: ProductSignal | null;
  /** Pedidos que llegaron por sus anuncios y lo llevan. */
  attributedOrders: number;
  attributedCpa: number | null;
  /** Campañas confirmadas con este producto que gastaron. */
  campaigns: number;
  /** Anuncios con este producto puesto en el propio anuncio que gastaron. */
  ads: number;
  /**
   * El desglose (owner, 13-12-2026: «saber exactamente cuál campaña es la que está funcionando… y qué anuncio es el
   * que está trayendo las ventas»): cada campaña y cada anuncio que gastó para este producto, con sus pedidos
   * atribuidos que lo llevan y su CPA atribuido. Ordenados por pedidos y luego por gasto.
   */
  byCampaign: ProductBreakdownLine[];
  byAd: ProductBreakdownLine[];
  /** Pedidos atribuidos a una campaña sin saber el anuncio (la web con solo `utm_id`): no entran en `byAd`. */
  campaignOnlyOrders: number;
  /**
   * De dónde salieron los DEMÁS pedidos (owner, 15-12-2026: «faltan 16 pedidos por mapear, ¿dónde están esos?»):
   * los de `orders` que no trajeron sus campañas, cada uno una sola vez (`OtherOrdersLine`). Suman
   * `orders − attributedOrders`.
   */
  otherOrders: OtherOrdersLine[];
  /** TODOS sus pedidos por dónde compró la clienta (`OtherOrdersVia`): WhatsApp o la página web. */
  ordersByVia: Record<OtherOrdersVia, number>;
  /** De `attributedOrders`, los que trajo un lead que escribió antes del primer día con gasto (owner, 17-12-2026). */
  earlierLeadOrders: number;
  /** La acción sugerida para su gasto (`ProductAction`), o null. */
  action: ProductAction | null;
  /** Cuántos de sus anuncios tienen fatiga. */
  fatiguedAds: number;
  /** El producto no se vendió en el periodo: se reconoce solo por el nombre confirmado. */
  unsold: boolean;
  /**
   * Gasto de campañas SIN confirmar con 5 o más pedidos atribuidos y este
   * producto en el 80 % o más de ellos: no está en `spend` (aún no cuenta),
   * pero avisa que el CPA de la fila puede quedarse corto. 0 si no hay.
   */
  pendingSpend: number;
  pendingCampaigns: number;
  /**
   * Con su gasto sale una decisión y sumándole el de esas campañas sin
   * confirmar sale otra (p. ej. 6 % «escalar» y 24 % «reducir»): depende de
   * confirmarlas, así que no se da (`signal` null).
   */
  undecided: boolean;
}

/** Una campaña o un anuncio del desglose de un producto. */
export interface ProductBreakdownLine {
  /** El id de la campaña o del anuncio. */
  id: string;
  /** El nombre de la campaña, o el del anuncio. */
  name: string | null;
  /** En un anuncio: el nombre de su campaña. */
  campaignName: string | null;
  /** El gasto que puso en este producto, en la moneda de la tienda. */
  spend: number;
  /** Sus pedidos atribuidos de los días completos que llevan el producto. */
  attributedOrders: number;
  attributedCpa: number | null;
  /** En un anuncio: su fatiga (lib/ad-fatigue.ts), o null. */
  fatigue: AdFatigue | null;
}

/**
 * Por dónde compró la clienta (owner, 15-12-2026: «diferenciar si el origen de la venta es por WhatsApp o por página
 * web»), del canal de cierre del pedido (MOM §17.3):
 * - `whatsapp` («Leads · WhatsApp»): lo cerró una asesora (llamada o chat), el bot de Kapso o un bot de carritos.
 * - `web` («Página web»): la clienta compró sola en el formulario contra entrega de la web.
 * - `otros`: la recompra automática y lo que no trae marca (catálogo de WhatsApp, pedido a mano en Shopify…).
 * - `sin_dato`: no se pudo leer el canal.
 */
export type OtherOrdersVia = "whatsapp" | "web" | "otros" | "sin_dato";
export const OTHER_ORDERS_VIAS: readonly OtherOrdersVia[] = ["whatsapp", "web", "otros", "sin_dato"];

const VIA_OF: Record<ClosingChannelKey, OtherOrdersVia> = {
  asesora: "whatsapp",
  bot_kapso: "whatsapp",
  bot_externo: "whatsapp",
  web: "web",
  recompra_auto: "otros",
  otros: "otros",
};

/** Sin anuncio que lo marque: quién lo cerró. */
const NO_AD_LABEL: Record<ClosingChannelKey, string> = {
  asesora: "Lo cerró una asesora (llamada o chat)",
  bot_kapso: "Lo cerró el bot de Kapso",
  bot_externo: "Lo cerró un bot de carritos",
  web: "Orgánico: sin marca de anuncio",
  recompra_auto: "Recompra automática",
  otros: "Sin marca (catálogo de WhatsApp, pedido a mano…)",
};

/**
 * El anuncio del lead de un pedido (`getOrderLeadAds`), de CUALQUIER fecha (owner, 17-12-2026: en AirClip 21 de los
 * 39 «lo cerró una asesora» venían de sus propias campañas, con leads que escribieron antes del periodo). El pedido
 * cuenta para ese anuncio el día que entra: suma a su CPA atribuido.
 */
export interface OrderLeadAd {
  adId: string;
  firstSeenAt: string | null;
  /** Lo que Kapta sabe del anuncio (`meta_ads`); null si no lo tiene. */
  ad: AdMeta | null;
}

/**
 * Un grupo de los demás pedidos de un producto. Qué los trajo, en este orden (gana el primero):
 * 1. `meta`: una campaña de Meta que Kapta conoce, de OTRO producto o sin producto (`hint` lo dice).
 *    Cuenta también el lead que escribió antes del periodo (`OrderLeadAd`): ese pedido es atribuido. Un anuncio que
 *    Kapta no tiene se dice con su id, nunca como si el id fuera el nombre de una campaña.
 * 2. La marca del enlace de la web (`utm_*`), con la regla «Llegó por» (MOM §3, `orderArrival`): un anuncio de
 *    TikTok, de Meta (una campaña sin gasto en el periodo), Google, un correo u otra marca.
 * 3. `sin_anuncio`: nada; la línea dice quién lo cerró.
 */
export interface OtherOrdersLine {
  via: OtherOrdersVia;
  kind: OrderArrival["kind"] | "sin_anuncio";
  label: string;
  /** «es de Thyroid Support», «sin producto asignado»; null si no hace falta. */
  hint: string | null;
  orders: number;
}

/**
 * Qué hacer con el gasto del producto (owner, 14-12-2026: «convertir el desglose en acciones»):
 * - «Escalar» → subir el presupuesto de la campaña con el mejor CPA atribuido (con 2 pedidos o más; si ninguna los
 *   tiene, la de más pedidos).
 * - «Reducir» → bajar o pausar primero el anuncio más caro: el que más gastó sin pedidos atribuidos o, si todos
 *   tienen, el de CPA atribuido más alto. Sin anuncios, la campaña más cara.
 * «Mantener» o sin decisión: ninguna.
 */
export interface ProductAction {
  kind: "subir" | "bajar";
  level: "campaña" | "anuncio";
  id: string;
  name: string | null;
  text: string;
}

/** Pedidos atribuidos que necesita una campaña para ser «la mejor» al escalar. */
export const ACTION_MIN_ORDERS = 2;

export interface ProductChoice {
  productName: string;
  skus: string[];
  orders: number;
}

export interface CampaignProductRow {
  campaignId: string;
  campaignName: string | null;
  spend: number;
  /** Gasto de anuncios con su propio producto: no lo decide la campaña. */
  adLevelSpend: number;
  confirmed: { productName: string; skus: string[]; confirmedAt: string | null } | null;
  /** El producto que más se repite entre sus pedidos atribuidos del periodo. */
  leader: (ProductChoice & { share: number }) | null;
  /** Sus pedidos atribuidos del periodo (sin cancelados). */
  attributedOrders: number;
  /** Kapta la sugiere: sin confirmar, ≥ 10 pedidos y el mismo producto en ≥ 80 %. */
  suggested: boolean;
}

export interface StoreProductCpa {
  storeId: string;
  currency: string;
  window: { from: string; to: string };
  /** Los días con gasto terminan antes que el periodo. */
  cut: boolean;
  spend: number;
  /** El gasto con producto (del anuncio o de la campaña). */
  assignedSpend: number;
  rows: ProductCpaRow[];
  campaigns: CampaignProductRow[];
  choices: ProductChoice[];
  unknownCurrencies: string[];
  /** No se pudo leer el canal de cierre: los demás pedidos van a `sin_dato` y se dice. */
  channelsMissing: boolean;
  /** No se pudo leer el anuncio del lead de cada pedido: algunos «sin anuncio» pueden tenerlo, y se dice. */
  leadAdsMissing: boolean;
}

export interface ProductCpa {
  stores: StoreProductCpa[];
  /** Falta la 0370: solo cuenta el producto puesto en cada anuncio. */
  confirmationsMissing: boolean;
}

/**
 * Una campaña ASIGNADA (pestañas de «Producto de cada campaña», owner, 13-12-2026): con su producto confirmado, o con
 * cada anuncio trayendo el suyo («Por anuncio»). Las demás están «por asignar».
 */
export function campaignAssigned(row: Pick<CampaignProductRow, "confirmed" | "adLevelSpend" | "spend">): boolean {
  return row.confirmed != null || row.adLevelSpend >= row.spend;
}

export type ProductCpaResult = { status: "ok"; data: ProductCpa } | { status: "error"; message: string };

export interface ProductCpaInputs {
  stores: readonly { id: string; currency: string; timezone: string }[];
  /** Los de `getPeriodCpaInputs`: la ventana de cada tienda y su gasto por anuncio. */
  cpa: readonly CpaStoreInput[];
  ads: Record<string, AdMeta>;
  /** null: falta la 0370. */
  confirmations: readonly CampaignProductConfirmation[] | null;
  /** Todas las ventas del periodo con sus líneas (`getSalesProductOrders`). */
  orders: readonly OrderRow[];
  attributed: readonly AttributedOrder[];
  /** Los anuncios con fatiga (lib/ad-fatigue.ts), por id. Sin el dato, ninguno. */
  fatigue?: ReadonlyMap<string, AdFatigue>;
  /** Los pedidos web con su `utm` (`getWebAdOrders`): la marca de los que no trajeron sus campañas. */
  webOrders?: readonly WebAdOrder[];
  /** El canal de cierre de cada pedido (`getOrderChannels`). null o ausente: no se pudo leer (`sin_dato`). */
  channels?: ReadonlyMap<string, ClosingChannelKey> | null;
  /** El anuncio del lead de cada pedido, de cualquier fecha (`getOrderLeadAds`). null: no se pudo leer. */
  leadAds?: ReadonlyMap<string, OrderLeadAd> | null;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function localDate(iso: string, timeZone: string): string {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(timeZone, f);
  }
  return f.format(new Date(iso));
}

const squish = (v: unknown) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const upperSkus = (skus: readonly (string | null | undefined)[] | null | undefined) =>
  [...new Set((skus ?? []).map((s) => squish(s).toUpperCase()).filter(Boolean))].sort();

interface Group {
  key: string;
  titles: Map<string, number>;
  skus: Set<string>;
  periodOrders: Set<string>;
  windowOrders: Set<string>;
  windowRevenue: number;
}

/** Un producto = las líneas que comparten SKU, título o `product_id`, como «Productos» (§17.4.1). */
export function productGroups(orders: readonly OrderRow[], storeId: string) {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    for (let cur = x; cur !== root; ) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const nodesOf = (li: OrderRow["line_items"][number]) => {
    const sku = squish(li.sku).toUpperCase();
    const titleKey = squish(li.title).toLowerCase();
    const pid = squish(li.product_id);
    return [sku ? `s:${sku}` : null, titleKey ? `t:${titleKey}` : null, pid ? `p:${storeId}:${pid}` : null].filter(
      (n): n is string => n != null,
    );
  };
  for (const o of orders) {
    for (const li of o.line_items ?? []) {
      const nodes = nodesOf(li);
      if (!nodes.length) continue;
      for (const n of nodes) if (!parent.has(n)) parent.set(n, n);
      const head = find(nodes[0]!);
      for (const n of nodes.slice(1)) {
        const r = find(n);
        if (r !== head) parent.set(r, head);
      }
    }
  }
  /** La raíz del producto de una línea, o null si la línea no dice nada. */
  const rootOf = (li: OrderRow["line_items"][number]) => {
    const nodes = nodesOf(li);
    return nodes.length ? find(nodes[0]!) : null;
  };
  return { rootOf };
}

/** El producto que nombra una asignación (nombre + SKU) entre los vendidos. */
function matchGroup(groups: readonly Group[], productName: string, skus: readonly string[]): Group | null {
  const wanted = upperSkus(skus);
  const byOrders = (a: Group, b: Group) => b.periodOrders.size - a.periodOrders.size;
  if (wanted.length) {
    const hits = groups.filter((g) => wanted.some((s) => g.skus.has(s)));
    if (hits.length) return [...hits].sort(byOrders)[0]!;
  }
  const name = compactCampaignText(productName);
  if (!name) return null;
  const exact = groups.filter((g) => [...g.titles.keys()].some((t) => compactCampaignText(t) === name));
  if (exact.length) return [...exact].sort(byOrders)[0]!;
  const loose = groups.filter((g) => [...g.titles.keys()].some((t) => campaignLineMatches(t, null, productName, [])));
  return loose.length ? [...loose].sort(byOrders)[0]! : null;
}

function mostUsed(counts: Map<string, number>): string {
  let best = "";
  let bestN = -1;
  for (const [text, n] of counts) if (n > bestN) [best, bestN] = [text, n];
  return best;
}

function money(currency: string): (n: number) => string {
  return (n: number) => {
    try {
      return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
    } catch {
      return `${currency} ${n.toFixed(2)}`;
    }
  };
}

/** La acción sugerida para el gasto de un producto (`ProductAction`). Pure. */
export function productAction(
  row: Pick<ProductCpaRow, "signal" | "byCampaign" | "byAd">,
  fmt: (n: number) => string = money("PEN"),
): ProductAction | null {
  const label = (l: ProductBreakdownLine) => `«${l.name ?? l.id}»`;
  if (row.signal === "escalar") {
    const withOrders = row.byCampaign.filter((l) => l.attributedOrders > 0 && l.attributedCpa != null);
    if (!withOrders.length) return null;
    const solid = withOrders.filter((l) => l.attributedOrders >= ACTION_MIN_ORDERS);
    const best = solid.length
      ? [...solid].sort((a, b) => a.attributedCpa! - b.attributedCpa! || b.attributedOrders - a.attributedOrders)[0]!
      : [...withOrders].sort((a, b) => b.attributedOrders - a.attributedOrders || a.attributedCpa! - b.attributedCpa!)[0]!;
    return {
      kind: "subir",
      level: "campaña",
      id: best.id,
      name: best.name,
      text: `Sube el presupuesto de ${label(best)}: ${solid.length > 1 ? "el mejor CPA atribuido" : "la que trae los pedidos"} (${fmt(best.attributedCpa!)} por pedido, ${best.attributedOrders} ${best.attributedOrders === 1 ? "pedido" : "pedidos"}). Hasta 20 % por día para no reiniciar el aprendizaje de Meta.`,
    };
  }
  if (row.signal === "reducir") {
    const pool = row.byAd.length ? row.byAd : row.byCampaign;
    const level: ProductAction["level"] = row.byAd.length ? "anuncio" : "campaña";
    const spending = pool.filter((l) => l.spend > 0);
    if (!spending.length) return null;
    const empty = spending.filter((l) => l.attributedOrders === 0).sort((a, b) => b.spend - a.spend);
    if (empty.length) {
      const worst = empty[0]!;
      return { kind: "bajar", level, id: worst.id, name: worst.name, text: `Pausa o baja ${level === "anuncio" ? "el anuncio" : "la campaña"} ${label(worst)}: gastó ${fmt(worst.spend)} sin pedidos atribuidos.` };
    }
    const worst = [...spending].sort((a, b) => b.attributedCpa! - a.attributedCpa! || b.spend - a.spend)[0]!;
    return {
      kind: "bajar",
      level,
      id: worst.id,
      name: worst.name,
      text: `Baja primero ${level === "anuncio" ? "el anuncio" : "la campaña"} ${label(worst)}: el más caro (${fmt(worst.attributedCpa!)} por pedido).`,
    };
  }
  return null;
}

/** El CPA por producto de cada tienda con el CPA del periodo en «ok». Pure. */
export function productCpa(inputs: ProductCpaInputs): ProductCpa {
  const tzOf = new Map(inputs.stores.map((s) => [s.id, s.timezone || "America/Lima"]));
  const confirmations = new Map((inputs.confirmations ?? []).map((c) => [`${c.storeId}|${c.campaignId}`, c]));
  /** Los anuncios de los leads de antes del periodo, que `inputs.ads` puede no tener (no gastaron en él). */
  const leadAdMeta = new Map<string, AdMeta>();
  for (const l of inputs.leadAds?.values() ?? []) if (l.ad && !inputs.ads[l.adId]) leadAdMeta.set(l.adId, l.ad);
  const stores: StoreProductCpa[] = [];

  for (const input of inputs.cpa) {
    if (cpaStoreState(input) !== "ok" || !input.window) continue;
    const storeId = input.storeId;
    const w = input.window;
    const tz = tzOf.get(storeId) ?? "America/Lima";
    const inWindow = (o: OrderRow) => {
      if (!o.created_at) return false;
      const d = localDate(o.created_at, tz);
      return d >= w.from && d <= w.to;
    };
    const sales = inputs.orders.filter((o) => o.store_id === storeId && !o.cancelled_at && o.id);
    const cohort = inputs.attributed.filter((a) => a.storeId === storeId && !a.order.cancelled_at && a.order.id);
    // El día del PEDIDO manda (owner, 17-12-2026: «la gente no decide su compra el mismo día, a veces tarda días en
    // pedir; la idea es dividir el gasto del día entre los pedidos que entraron ese mismo día»). Una venta que no trajo
    // un lead del periodo pero cuyo lead llegó por un anuncio ANTES también es de ese anuncio (`OrderLeadAd`). Lo de
    // la web con `utm` y los leads del periodo ganan: ya están en `cohort`.
    const cohortIds = new Set(cohort.map((a) => a.order.id!));
    /** Los pedidos atribuidos por un lead que escribió antes del primer día con gasto. */
    const earlierLead = new Set<string>();
    const fromOlderLeads: AttributedOrder[] = [];
    for (const o of sales) {
      if (cohortIds.has(o.id!)) continue;
      const lead = inputs.leadAds?.get(o.id!);
      if (!lead) continue;
      fromOlderLeads.push({ storeId, adId: lead.adId, campaignId: (inputs.ads[lead.adId] ?? lead.ad)?.campaignId ?? null, order: o });
      if (lead.firstSeenAt && localDate(lead.firstSeenAt, tz) < w.from) earlierLead.add(o.id!);
    }
    const attributed = [...cohort, ...fromOlderLeads];

    // ── Los productos vendidos ──────────────────────────────────────────────
    const { rootOf } = productGroups([...sales, ...attributed.map((a) => a.order)], storeId);
    const groups = new Map<string, Group>();
    /**
     * Las raíces de producto de un pedido, con la parte de su valor que lleva
     * cada una. Un REGALO (una línea con precio 0 en un pedido que sí vale
     * algo) no cuenta: el pedido no «lleva» ese producto, ni para sus pedidos ni
     * para sugerir el producto de una campaña. Una línea sin precio (null) sí
     * cuenta, con parte 0: no se sabe que sea regalo.
     */
    const sharesMemo = new Map<OrderRow, Map<string, number>>();
    const shares = (o: OrderRow) => {
      const memo = sharesMemo.get(o);
      if (memo) return memo;
      const value = new Map<string, number>();
      const priced = new Set<string>();
      for (const li of o.line_items ?? []) {
        const root = rootOf(li);
        if (!root) continue;
        const v = Math.max(0, (li.price ?? 0) * (li.quantity ?? 0));
        value.set(root, (value.get(root) ?? 0) + v);
        if (li.price == null || v > 0) priced.add(root);
      }
      const total = [...value.values()].reduce((n, v) => n + v, 0);
      const out = new Map(
        [...value.entries()]
          .filter(([root]) => total <= 0 || priced.has(root))
          .map(([root, v]) => [root, total > 0 ? v / total : 1 / value.size]),
      );
      sharesMemo.set(o, out);
      return out;
    };
    const touch = (root: string) => {
      let g = groups.get(root);
      if (!g) {
        g = { key: root, titles: new Map(), skus: new Set(), periodOrders: new Set(), windowOrders: new Set(), windowRevenue: 0 };
        groups.set(root, g);
      }
      return g;
    };
    for (const o of [...sales, ...attributed.map((a) => a.order)]) {
      for (const li of o.line_items ?? []) {
        const root = rootOf(li);
        if (!root) continue;
        const g = touch(root);
        const title = squish(li.title) || squish(li.sku);
        if (title) g.titles.set(title, (g.titles.get(title) ?? 0) + (li.quantity ?? 0));
        const sku = squish(li.sku).toUpperCase();
        if (sku) g.skus.add(sku);
      }
    }
    for (const o of sales) {
      const net = (o.total_amount ?? 0) - (o.total_refunded ?? 0);
      const window = inWindow(o);
      for (const [root, share] of shares(o)) {
        const g = groups.get(root)!;
        g.periodOrders.add(o.id!);
        if (window) {
          g.windowOrders.add(o.id!);
          g.windowRevenue += net * share;
        }
      }
    }
    const groupList = [...groups.values()];
    const titleOf = (g: Group) => mostUsed(g.titles) || g.key;

    // ── El producto de cada anuncio ─────────────────────────────────────────
    type Assigned = { key: string; title: string; source: "anuncio" | "campaña"; group: Group | null };
    const productKey = new Map<string, { title: string; group: Group | null }>();
    const resolved = new Map<string, Assigned>();
    const resolve = (productName: string, skus: readonly string[], source: Assigned["source"]): Assigned => {
      const memo = `${source}|${productName}|${skus.join(",")}`;
      const hit = resolved.get(memo);
      if (hit) return hit;
      const group = matchGroup(groupList, productName, skus);
      const key = group ? group.key : `n:${compactCampaignText(productName)}`;
      if (!productKey.has(key)) productKey.set(key, { title: group ? titleOf(group) : squish(productName), group });
      const out = { key, title: productKey.get(key)!.title, source, group };
      resolved.set(memo, out);
      return out;
    };
    const adLevel = (adId: string | null): Assigned | null => {
      const ad = adId ? inputs.ads[adId] ?? leadAdMeta.get(adId) : undefined;
      const name = squish(ad?.promotedProductName);
      const skus = upperSkus(ad?.promotedSkus);
      if (!name && !skus.length) return null;
      return resolve(name || skus.join(", "), skus, "anuncio");
    };
    const campaignLevel = (campaignId: string | null): Assigned | null => {
      const c = campaignId ? confirmations.get(`${storeId}|${campaignId}`) : undefined;
      return c ? resolve(c.productName, c.skus, "campaña") : null;
    };
    const assignmentOf = (adId: string | null, campaignId: string | null) => adLevel(adId) ?? campaignLevel(campaignId);

    // ── El gasto: por producto y por campaña ────────────────────────────────
    const toStore = (byCurrency: Map<string, number>) =>
      spendInCurrency(
        [...byCurrency.entries()].map(([currency, spend]) => ({ storeId, month: w.from, currency, spend })),
        input.currency,
      );
    const add = (m: Map<string, number>, currency: string, spend: number) => m.set(currency, (m.get(currency) ?? 0) + spend);
    type SpendByCurrency = Map<string, number>;
    const productSpend = new Map<
      string,
      { byCurrency: SpendByCurrency; campaigns: Set<string>; ads: Set<string>; byCampaign: Map<string, SpendByCurrency>; byAd: Map<string, SpendByCurrency> }
    >();
    const campaignSpend = new Map<string, { byCurrency: Map<string, number>; adLevel: Map<string, number> }>();
    const totalSpend = new Map<string, number>();
    const assignedSpend = new Map<string, number>();
    for (const row of input.spend) {
      const spend = Number.isFinite(row.spend) ? row.spend : 0;
      if (!spend) continue;
      const currency = (row.currency ?? "").toUpperCase() || "?";
      const adId = row.adId ?? null;
      const campaignId = adId ? inputs.ads[adId]?.campaignId ?? null : null;
      add(totalSpend, currency, spend);
      if (campaignId) {
        let c = campaignSpend.get(campaignId);
        if (!c) campaignSpend.set(campaignId, (c = { byCurrency: new Map(), adLevel: new Map() }));
        add(c.byCurrency, currency, spend);
        if (adLevel(adId)) add(c.adLevel, currency, spend);
      }
      const assigned = assignmentOf(adId, campaignId);
      if (!assigned) continue;
      add(assignedSpend, currency, spend);
      let p = productSpend.get(assigned.key);
      if (!p) productSpend.set(assigned.key, (p = { byCurrency: new Map(), campaigns: new Set(), ads: new Set(), byCampaign: new Map(), byAd: new Map() }));
      add(p.byCurrency, currency, spend);
      if (campaignId) {
        const m = p.byCampaign.get(campaignId) ?? new Map<string, number>();
        add(m, currency, spend);
        p.byCampaign.set(campaignId, m);
      }
      if (adId) {
        const m = p.byAd.get(adId) ?? new Map<string, number>();
        add(m, currency, spend);
        p.byAd.set(adId, m);
      }
      if (assigned.source === "anuncio" && adId) p.ads.add(adId);
      if (assigned.source === "campaña" && campaignId) p.campaigns.add(campaignId);
    }

    // ── Los pedidos atribuidos: a qué producto van ──────────────────────────
    const attributedByKey = new Map<string, Set<string>>();
    /** Por producto: los pedidos atribuidos de cada campaña y de cada anuncio, y los que solo traen campaña. */
    const attributedByCampaign = new Map<string, Map<string, Set<string>>>();
    const attributedByAd = new Map<string, Map<string, Set<string>>>();
    const campaignOnly = new Map<string, Set<string>>();
    const addTo = (outer: Map<string, Map<string, Set<string>>>, key: string, id: string, orderId: string) => {
      const inner = outer.get(key) ?? new Map<string, Set<string>>();
      const set = inner.get(id) ?? new Set<string>();
      set.add(orderId);
      inner.set(id, set);
      outer.set(key, inner);
    };
    const byCampaign = new Map<string, OrderRow[]>();
    for (const a of attributed) {
      if (a.campaignId) {
        const list = byCampaign.get(a.campaignId) ?? [];
        list.push(a.order);
        byCampaign.set(a.campaignId, list);
      }
      if (!inWindow(a.order)) continue;
      const assigned = assignmentOf(a.adId, a.campaignId);
      if (!assigned?.group || !shares(a.order).has(assigned.group.key)) continue;
      const set = attributedByKey.get(assigned.key) ?? new Set<string>();
      set.add(a.order.id!);
      attributedByKey.set(assigned.key, set);
      if (a.campaignId) addTo(attributedByCampaign, assigned.key, a.campaignId, a.order.id!);
      if (a.adId) addTo(attributedByAd, assigned.key, a.adId, a.order.id!);
      else {
        const only = campaignOnly.get(assigned.key) ?? new Set<string>();
        only.add(a.order.id!);
        campaignOnly.set(assigned.key, only);
      }
    }

    // ── Filas por producto ──────────────────────────────────────────────────
    const unknown = new Set<string>();
    const nameOfCampaign = new Map<string, string>();
    for (const a of Object.values(inputs.ads)) {
      if (a.campaignId && a.campaignName && !nameOfCampaign.has(a.campaignId)) nameOfCampaign.set(a.campaignId, a.campaignName);
    }
    /** Las líneas del desglose: el gasto de cada una y sus pedidos atribuidos, por pedidos y luego por gasto. */
    const breakdown = (
      spendBy: Map<string, SpendByCurrency>,
      ordersBy: Map<string, Set<string>> | undefined,
      label: (id: string) => { name: string | null; campaignName: string | null },
    ): ProductBreakdownLine[] =>
      [...new Set([...spendBy.keys(), ...(ordersBy?.keys() ?? [])])]
        .map((id) => {
          const converted = spendBy.has(id) ? toStore(spendBy.get(id)!) : { amount: 0, unknown: [] as string[] };
          const lineSpend = round2(converted.amount);
          const lineOrders = ordersBy?.get(id)?.size ?? 0;
          return { id, ...label(id), spend: lineSpend, attributedOrders: lineOrders, attributedCpa: lineOrders ? round2(lineSpend / lineOrders) : null, fatigue: null as AdFatigue | null };
        })
        .sort((a, b) => b.attributedOrders - a.attributedOrders || b.spend - a.spend || a.id.localeCompare(b.id));
    // ── Los demás pedidos de cada producto: de dónde salieron ───────────────
    const attributedById = new Map(attributed.map((a) => [a.order.id!, a]));
    const utmById = new Map(
      (inputs.webOrders ?? []).filter((w) => w.order.store_id === storeId && w.order.id).map((w) => [w.order.id!, w.utm]),
    );
    const channels = inputs.channels ?? null;
    const viaOf = (orderId: string): OtherOrdersVia => {
      const channel = channels?.get(orderId);
      return channel ? VIA_OF[channel] : "sin_dato";
    };
    const ordersByViaOf = (group: Group | null): Record<OtherOrdersVia, number> => {
      const out: Record<OtherOrdersVia, number> = { whatsapp: 0, web: 0, otros: 0, sin_dato: 0 };
      for (const orderId of group?.windowOrders ?? []) out[viaOf(orderId)] += 1;
      return out;
    };
    /** El nombre de un anuncio de Meta. Sin campaña ni nombre en Kapta, su id va en la nota, nunca como nombre. */
    const metaName = (adId: string | null, campaignId: string | null): { label: string; note: string | null } => {
      const ad = adId ? inputs.ads[adId] ?? leadAdMeta.get(adId) : undefined;
      const campaign = (campaignId ? nameOfCampaign.get(campaignId) : null) ?? ad?.campaignName ?? null;
      if (campaign) return { label: `Campaña de Meta · ${campaign}`, note: null };
      if (ad?.adName) return { label: `Anuncio de Meta · ${ad.adName}`, note: null };
      if (campaignId) return { label: "Campaña de Meta sin nombre en Kapta", note: `id ${campaignId}` };
      return { label: "Anuncio de Meta que Kapta no conoce", note: adId ? `id ${adId}: no se sabe de qué campaña es` : null };
    };
    const joinHint = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;
    const otherOrdersOf = (key: string, group: Group | null): OtherOrdersLine[] => {
      if (!group) return [];
      const own = attributedByKey.get(key);
      const lines = new Map<string, OtherOrdersLine>();
      for (const orderId of group.windowOrders) {
        if (own?.has(orderId)) continue;
        const channel = channels?.get(orderId) ?? null;
        const via = viaOf(orderId);
        let kind: OtherOrdersLine["kind"] = "sin_anuncio";
        let label: string;
        let hint: string | null = null;
        const a = attributedById.get(orderId);
        const utm = utmById.get(orderId);
        const arrival =
          utm && (utm.utmSource || utm.utmMedium || utm.utmCampaign || utm.utmContent || utm.utmId)
            ? orderArrival({ source: utm.utmSource, medium: utm.utmMedium, campaign: utm.utmCampaign, content: utm.utmContent, id: utm.utmId })
            : null;
        if (a && (a.campaignId || a.adId)) {
          kind = "meta";
          const name = metaName(a.adId, a.campaignId);
          label = name.label;
          const assigned = assignmentOf(a.adId, a.campaignId);
          hint = joinHint(name.note, !assigned ? (name.note ? null : "sin producto asignado") : assigned.key !== key ? `es de «${assigned.title}»` : null);
        } else if (arrival) {
          kind = arrival.kind;
          label = arrival.label;
          if (arrival.kind === "meta") hint = "campaña sin gasto en Kapta en el periodo";
        } else {
          label = channel ? NO_AD_LABEL[channel] : "Sin marca de anuncio";
        }
        const lineKey = `${via}|${label}|${hint ?? ""}`;
        const line = lines.get(lineKey) ?? { via, kind, label, hint, orders: 0 };
        line.orders += 1;
        lines.set(lineKey, line);
      }
      const viaOrder = (v: OtherOrdersVia) => OTHER_ORDERS_VIAS.indexOf(v);
      const sorted = [...lines.values()].sort(
        (x, y) =>
          viaOrder(x.via) - viaOrder(y.via) ||
          Number(x.kind === "sin_anuncio") - Number(y.kind === "sin_anuncio") ||
          y.orders - x.orders ||
          x.label.localeCompare(y.label),
      );
      return sorted;
    };
    const rows: ProductCpaRow[] = [...productSpend.entries()]
      .map(([key, p]) => {
        const converted = toStore(p.byCurrency);
        converted.unknown.forEach((c) => unknown.add(c));
        const spend = round2(converted.amount);
        const info = productKey.get(key)!;
        const orders = info.group?.windowOrders.size ?? 0;
        const revenue = round2(info.group?.windowRevenue ?? 0);
        const ratio = revenue > 0 ? round4(spend / revenue) : null;
        const attributedOrders = attributedByKey.get(key)?.size ?? 0;
        return {
          key,
          title: info.title,
          spend,
          orders,
          revenue,
          ticket: orders ? round2(revenue / orders) : null,
          cpa: orders ? round2(spend / orders) : null,
          ratio,
          signal: ratio == null || spend <= 0 ? null : signalOf(ratio),
          attributedOrders,
          attributedCpa: attributedOrders ? round2(spend / attributedOrders) : null,
          campaigns: p.campaigns.size,
          ads: p.ads.size,
          byCampaign: breakdown(p.byCampaign, attributedByCampaign.get(key), (id) => ({ name: nameOfCampaign.get(id) ?? null, campaignName: null })),
          byAd: breakdown(p.byAd, attributedByAd.get(key), (id) => ({
            name: inputs.ads[id]?.adName ?? null,
            campaignName: inputs.ads[id]?.campaignId ? nameOfCampaign.get(inputs.ads[id]!.campaignId!) ?? null : null,
          })),
          campaignOnlyOrders: campaignOnly.get(key)?.size ?? 0,
          otherOrders: otherOrdersOf(key, info.group),
          earlierLeadOrders: [...(attributedByKey.get(key) ?? [])].filter((id) => earlierLead.has(id)).length,
          ordersByVia: ordersByViaOf(info.group),
          action: null,
          fatiguedAds: 0,
          unsold: !info.group,
          pendingSpend: 0,
          pendingCampaigns: 0,
          undecided: false,
        };
      })
      .sort((a, b) => b.spend - a.spend || a.title.localeCompare(b.title));
    for (const row of rows) {
      for (const line of row.byAd) line.fatigue = inputs.fatigue?.get(line.id) ?? null;
      row.fatiguedAds = row.byAd.filter((l) => l.fatigue).length;
    }
    const rowByKey = new Map(rows.map((r) => [r.key, r]));

    // ── Campañas: lo confirmado y lo que sugieren sus pedidos ───────────────
    const campaignNames = new Map<string, string>();
    for (const a of Object.values(inputs.ads)) {
      if (a.campaignId && a.campaignName && !campaignNames.has(a.campaignId)) campaignNames.set(a.campaignId, a.campaignName);
    }
    const campaignName = (id: string) => campaignNames.get(id) ?? null;
    const choiceOf = (g: Group): ProductChoice => ({ productName: titleOf(g), skus: [...g.skus].sort(), orders: g.periodOrders.size });
    const campaigns: CampaignProductRow[] = [...campaignSpend.entries()]
      .map(([campaignId, c]) => {
        const spend = round2(toStore(c.byCurrency).amount);
        const adLevelSpend = round2(toStore(c.adLevel).amount);
        const conf = confirmations.get(`${storeId}|${campaignId}`);
        const orders = byCampaign.get(campaignId) ?? [];
        const counts = new Map<string, number>();
        for (const o of orders) for (const root of shares(o).keys()) counts.set(root, (counts.get(root) ?? 0) + 1);
        let leader: CampaignProductRow["leader"] = null;
        let leaderRoot: string | null = null;
        for (const [root, n] of counts) {
          if (!leader || n > leader.orders) {
            leader = { ...choiceOf(groups.get(root)!), orders: n, share: 0 };
            leaderRoot = root;
          }
        }
        if (leader) leader.share = round4(leader.orders / orders.length);
        const suggested =
          !conf && !!leader && orders.length >= SUGGEST_MIN_ORDERS && leader.share >= SUGGEST_MIN_SHARE && adLevelSpend < spend;
        // Su gasto sin producto, si parece del producto de una fila: la fila lo avisa.
        const row = leaderRoot ? rowByKey.get(leaderRoot) : undefined;
        if (
          !conf &&
          row &&
          leader &&
          orders.length >= PENDING_MIN_ORDERS &&
          leader.share >= SUGGEST_MIN_SHARE &&
          spend - adLevelSpend > 0
        ) {
          row.pendingSpend = round2(row.pendingSpend + spend - adLevelSpend);
          row.pendingCampaigns += 1;
        }
        return {
          campaignId,
          campaignName: campaignName(campaignId),
          spend,
          adLevelSpend,
          confirmed: conf ? { productName: conf.productName, skus: [...conf.skus], confirmedAt: conf.confirmedAt } : null,
          leader,
          attributedOrders: orders.length,
          suggested,
        };
      })
      .filter((c) => c.spend > 0)
      .sort((a, b) => b.spend - a.spend);

    // La decisión solo se da si el gasto sin confirmar no la puede cambiar. Más
    // gasto solo sube el CPA ÷ ticket: «reducir» se da igual; las demás, solo si
    // sumándole ese gasto la decisión sigue siendo la misma. Si no, se confirma
    // primero.
    for (const row of rows) {
      if (!row.signal || row.pendingSpend <= 0 || row.revenue <= 0) continue;
      if (signalOf((row.spend + row.pendingSpend) / row.revenue) !== row.signal) {
        row.signal = null;
        row.undecided = true;
      }
    }
    for (const row of rows) row.action = productAction(row, money(input.currency));

    const total = toStore(totalSpend);
    total.unknown.forEach((c) => unknown.add(c));
    stores.push({
      storeId,
      currency: input.currency,
      window: w,
      cut: w.to < input.sales.to,
      spend: round2(total.amount),
      assignedSpend: round2(toStore(assignedSpend).amount),
      rows,
      campaigns,
      choices: groupList
        .filter((g) => g.periodOrders.size > 0)
        .sort((a, b) => b.periodOrders.size - a.periodOrders.size || titleOf(a).localeCompare(titleOf(b)))
        .slice(0, MAX_CHOICES)
        .map(choiceOf),
      unknownCurrencies: [...unknown].sort(),
      channelsMissing: channels == null,
      leadAdsMissing: inputs.leadAds === null,
    });
  }
  return { stores, confirmationsMissing: inputs.confirmations == null };
}

/** Lo que devuelve la lectura de la 0370 (`getCampaignProducts`). */
export type CampaignProductsRead =
  | { status: "ok"; rows: CampaignProductConfirmation[] }
  | { status: "sin_migracion" }
  | { status: "error"; message: string };

/**
 * Del fetch al tablero. null donde el CPA del periodo tampoco se muestra (la
 * cabecera no cuenta todas las ventas). Un fallo se dice; nunca se vuelve una
 * tabla vacía.
 */
export function productCpaResult(args: {
  cpa: PeriodCpaInputs;
  origin: OriginSalesResult;
  /** null: las ventas del periodo no llegaron enteras (`getSalesProductOrders`). */
  orders: readonly OrderRow[] | null;
  confirmations: CampaignProductsRead;
  stores: ProductCpaInputs["stores"];
  ads: Record<string, AdMeta>;
  attributed: readonly AttributedOrder[];
  fatigue?: ReadonlyMap<string, AdFatigue>;
  webOrders?: readonly WebAdOrder[];
  channels?: ReadonlyMap<string, ClosingChannelKey> | null;
  leadAds?: ReadonlyMap<string, OrderLeadAd> | null;
}): ProductCpaResult | null {
  if (args.cpa.status === "sin_ventas" || args.origin.status !== "ok") return null;
  if (args.cpa.status === "error") return { status: "error", message: args.cpa.message };
  if (!args.orders) return { status: "error", message: "las ventas del periodo no se pudieron leer enteras" };
  if (args.confirmations.status === "error") return { status: "error", message: args.confirmations.message };
  return {
    status: "ok",
    data: productCpa({
      stores: args.stores,
      cpa: args.cpa.inputs,
      ads: args.ads,
      confirmations: args.confirmations.status === "ok" ? args.confirmations.rows : null,
      orders: args.orders,
      attributed: args.attributed,
      fatigue: args.fatigue,
      webOrders: args.webOrders,
      channels: args.channels,
      leadAds: args.leadAds,
    }),
  };
}
