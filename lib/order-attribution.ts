// De dónde vino un pedido y cuánto vendió cada origen, para el agente que mira
// el CPA hora a hora (MOM §42.19, 01-01-2027). PURO.
//
// Las señales salen de `order_attribution` (0404), que se llena desde
// `orders.raw`. Aquí se leen con las reglas que ya existen: la plataforma es la
// de «Llegó por» (`orderArrival`, §3), la venta es la de §17.4 (sin cancelados,
// total − reembolsado) y un producto es el de §17.8 (`productGroups`, un regalo
// no cuenta).
//
// Lo que no se sabe no se inventa: un pedido sin marcas es «sin_atribuir». Kapta
// todavía no reparte esos pedidos entre campañas.

import { EMAIL_SOURCES, orderArrival, type OrderArrival } from "@/lib/order-origin";
import { productGroups } from "@/lib/producto-cpa";
import type { OrderLineItem, OrderRow } from "@/lib/types";

/**
 * Desde qué día de Lima tiene Kapta el origen de TODOS los pedidos (0405). Uno
 * anterior solo lo tiene si se volvió a sincronizar después: sin fila, no se
 * sabe si traía marcas.
 */
export const ORIGIN_SINCE = "2026-12-01";

/** Una fila de `order_attribution`. */
export interface OrderMarks {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_id: string | null;
  utm_term?: string | null;
  source_type: string | null;
  landing_url?: string | null;
  referrer?: string | null;
  ctwa_ad_id?: string | null;
  /** La campaña de ese anuncio, si Kapta la tiene sincronizada. */
  ctwa_campaign_id?: string | null;
  ctwa_campaign?: string | null;
}

/**
 * Una campaña de Meta por su id (18 dígitos desde «120», 17 desde «238»). Las
 * hay que no dicen Facebook en ningún campo: la fuente es «an» o el nombre del
 * conjunto, y el contenido un id. Del 18 al 31-12-2026, 61 pedidos.
 */
const META_CAMPAIGN_ID = /^(120\d{15}|238\d{14})$/;

export const ORDER_MARK_COLUMNS =
  "order_id,utm_source,utm_medium,utm_campaign,utm_content,utm_term,utm_id,source_type,landing_url,referrer,ctwa_ad_id";

export const ORIGIN_PLATFORMS = ["meta", "tiktok", "google", "correo", "directo", "otro", "sin_dato"] as const;
export type OriginPlatform = (typeof ORIGIN_PLATFORMS)[number];

/**
 * Una marca como la escribió quien armó el enlace. Meta las manda con «+» por
 * espacio («CBO+Instinto+|+1912»); WooCommerce a veces ya las decodificó, y ahí
 * un «+» es un «+» («CBO GC HAIR + 2912»): si trae espacios, no se toca.
 */
export function decodeMark(v: string | null | undefined): string | null {
  const raw = (v ?? "").trim();
  if (!raw) return null;
  let out = raw;
  if (!/\s/.test(raw)) {
    out = raw.replace(/\+/g, " ");
    try {
      out = decodeURIComponent(out);
    } catch {
      /* tal cual */
    }
  }
  out = out.replace(/\s+/g, " ").trim();
  // «{{campaign.name}}» o «__CAMPAIGN_NAME__»: la plataforma no llenó el enlace.
  return !out || /^(\{\{.*\}\}|__[A-Z_]+__)$/.test(out) ? null : out;
}

/** WooCommerce llena `utm_source` también cuando nadie marcó el enlace: «(direct)», un buscador, otra web. */
function inventedByWoo(m: OrderMarks): boolean {
  return m.source_type != null && m.source_type !== "utm";
}

export interface OrderOriginView {
  plataforma: OriginPlatform;
  /** «utm»: el enlace venía marcado. «sin_atribuir»: no se sabe qué lo trajo. */
  atribucion: "utm" | "sin_atribuir";
  campana: string | null;
  campana_id: string | null;
}

/** De dónde vino, en una palabra, y con qué campaña. */
export function orderOriginView(m: OrderMarks | null): OrderOriginView {
  const none: OrderOriginView = { plataforma: "sin_dato", atribucion: "sin_atribuir", campana: null, campana_id: null };
  if (!m) return none;
  const utm = { source: m.utm_source, medium: m.utm_medium, campaign: m.utm_campaign, content: m.utm_content, id: m.utm_id };
  const marked = Object.values(utm).some(Boolean);
  if (inventedByWoo(m)) {
    return { ...none, plataforma: m.source_type === "typein" ? "directo" : marked ? arrivalPlatform(orderArrival(utm)) : "otro" };
  }
  if (!marked) return none;
  // Clic a WhatsApp: su `utm_id` es el ANUNCIO, no la campaña.
  if (m.ctwa_ad_id) {
    return { plataforma: "meta", atribucion: "utm", campana: decodeMark(m.utm_campaign) ?? m.ctwa_campaign ?? null, campana_id: m.ctwa_campaign_id ?? null };
  }
  const arrival = arrivalPlatform(orderArrival(utm));
  return {
    plataforma: arrival === "otro" && META_CAMPAIGN_ID.test(m.utm_id ?? "") ? "meta" : arrival,
    atribucion: "utm",
    campana: decodeMark(m.utm_campaign),
    campana_id: /^\d{10,20}$/.test(m.utm_id ?? "") ? m.utm_id : null,
  };
}

function arrivalPlatform(a: OrderArrival | null): OriginPlatform {
  return a?.kind ?? "sin_dato";
}

/** El anuncio que TikTok pega detrás del nombre en `utm_content` («video.mp4_1885113530627090»). */
export function tiktokAdId(m: OrderMarks | null): string | null {
  if (!m || orderOriginView(m).plataforma !== "tiktok") return null;
  return decodeMark(m.utm_content)?.match(/_(\d{15,20})$/)?.[1] ?? null;
}

/** «2026-12-31T20:05:10-05:00»: Lima no cambia de hora. */
export function limaIso(iso: string | null | undefined): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? `${new Date(t - 5 * 3_600_000).toISOString().slice(0, 19)}-05:00` : null;
}

// ---------------------------------------------------------------------------
// El resumen (`agent_order_sales`, 0404)
// ---------------------------------------------------------------------------

export const SALES_GROUPS = ["dia", "hora", "plataforma", "campana", "utm_source", "canal", "producto"] as const;
export type SalesGroup = (typeof SALES_GROUPS)[number];

/** Una fila contada de `agent_order_sales` sin productos. */
export interface SalesRow extends OrderMarks {
  dia: string;
  hora: number;
  canal: string | null;
  creados: number;
  anulados: number;
  no_entregados: number;
  entregados: number;
  ventas: number | string;
}

/** Un pedido de `agent_order_sales` con productos. */
export interface SalesOrderRow {
  dia: string;
  anulado: boolean;
  no_entregado: boolean;
  entregado: boolean;
  neto: number | string;
  lineas: OrderLineItem[] | null;
}

export interface SalesCount {
  creados: number;
  anulados: number;
  /** Creados − anulados: los «Pedidos» del Consolidado. */
  reales: number;
  /** De los reales, los que Kapta ya da por no entregados. */
  no_entregados: number;
  entregados: number;
  ventas_pen: number;
  ticket_promedio: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

class Tally {
  creados = 0;
  anulados = 0;
  no_entregados = 0;
  entregados = 0;
  ventas = 0;
  add(r: { creados: number; anulados: number; no_entregados: number; entregados: number; ventas: number | string }): this {
    this.creados += r.creados;
    this.anulados += r.anulados;
    this.no_entregados += r.no_entregados;
    this.entregados += r.entregados;
    this.ventas += Number(r.ventas) || 0;
    return this;
  }
  out(): SalesCount {
    const reales = this.creados - this.anulados;
    return {
      creados: this.creados,
      anulados: this.anulados,
      reales,
      no_entregados: this.no_entregados,
      entregados: this.entregados,
      ventas_pen: round2(this.ventas),
      ticket_promedio: reales ? round2(this.ventas / reales) : null,
    };
  }
}

/** La fuente para agrupar: la del enlace, legible. Un correo conserva su remitente. */
function sourceKey(r: SalesRow): string | null {
  const s = decodeMark(r.utm_source);
  return s && EMAIL_SOURCES.has(s.toLowerCase()) ? s.toLowerCase() : s;
}

export interface SalesSummary {
  total: SalesCount & { con_utm: number; porcentaje_con_utm: number | null };
  grupos: (Record<string, unknown> & SalesCount)[];
}

/** El total y los grupos, de más a menos pedidos (por día y por hora, en orden). */
export function summarizeSales(rows: readonly SalesRow[], by: Exclude<SalesGroup, "producto">): SalesSummary {
  const total = new Tally();
  let conUtm = 0;
  const views = rows.map((r) => orderOriginView(r));
  // Una campaña sin `utm_id` se junta con la que sí lo trae, si en esa plataforma hay una sola con ese nombre.
  const nameKey = (v: OrderOriginView) => `${v.plataforma}|${(v.campana ?? "").toLowerCase()}`;
  const idsByName = new Map<string, Set<string>>();
  for (const v of views) {
    if (!v.campana || !v.campana_id) continue;
    idsByName.set(nameKey(v), (idsByName.get(nameKey(v)) ?? new Set()).add(v.campana_id));
  }
  const groups = new Map<string, { label: Record<string, unknown>; tally: Tally }>();
  rows.forEach((r, i) => {
    const v = views[i]!;
    total.add(r);
    if (v.atribucion === "utm") conUtm += r.creados;
    let label: Record<string, unknown>;
    if (by === "dia") label = { dia: r.dia };
    else if (by === "hora") label = { dia: r.dia, hora: r.hora };
    else if (by === "canal") label = { canal: r.canal };
    else if (by === "plataforma") label = { plataforma: v.plataforma };
    else if (by === "utm_source") label = { utm_source: sourceKey(r), plataforma: v.plataforma };
    else {
      const ids = idsByName.get(nameKey(v));
      const id = v.campana_id ?? (v.campana && ids?.size === 1 ? [...ids][0]! : null);
      label = { plataforma: v.plataforma, campana: v.campana, campana_id: id };
    }
    // Con id, el nombre no separa: una campaña renombrada sigue siendo una.
    const key = by === "campana" && label.campana_id ? `id:${label.campana_id as string}` : JSON.stringify(label).toLowerCase();
    const g = groups.get(key) ?? { label, tally: new Tally() };
    if (g.label.campana === null && label.campana) g.label = label;
    g.tally.add(r);
    groups.set(key, g);
  });
  const grupos: SalesSummary["grupos"] = [...groups.values()].map((g) => ({ ...g.label, ...g.tally.out() }));
  const inOrder = by === "dia" || by === "hora";
  grupos.sort((a, b) =>
    inOrder
      ? `${a.dia as string}${String(a.hora ?? 0).padStart(2, "0")}`.localeCompare(`${b.dia as string}${String(b.hora ?? 0).padStart(2, "0")}`)
      : b.creados - a.creados,
  );
  const t = total.out();
  return { total: { ...t, con_utm: conUtm, porcentaje_con_utm: t.creados ? round2((conUtm / t.creados) * 100) : null }, grupos };
}

const isGift = (li: OrderLineItem, orderValue: number) => orderValue > 0 && li.price != null && Number(li.price) === 0;

/** Por producto: un pedido con dos productos cuenta en los dos, y su venta se parte por el valor de sus líneas. */
export function summarizeProducts(rows: readonly SalesOrderRow[], storeId: string): (Record<string, unknown> & SalesCount & { unidades: number })[] {
  const orders = rows.map((r) => ({ line_items: r.lineas ?? [] }) as unknown as OrderRow);
  const { rootOf } = productGroups(orders, storeId);
  const groups = new Map<string, { titles: Map<string, number>; unidades: number; tally: Tally }>();
  for (const r of rows) {
    const neto = Number(r.neto) || 0;
    const lines = (r.lineas ?? []).filter((li) => !isGift(li, neto));
    const value = (li: OrderLineItem) => (Number(li.price) || 0) * (Number(li.quantity) || 0);
    const whole = lines.reduce((n, li) => n + value(li), 0);
    const parts = new Map<string, { share: number; units: number }>();
    for (const li of lines) {
      const root = rootOf(li);
      if (!root) continue;
      const g = groups.get(root) ?? { titles: new Map(), unidades: 0, tally: new Tally() };
      const title = (li.title ?? "").trim();
      if (title) g.titles.set(title, (g.titles.get(title) ?? 0) + 1);
      groups.set(root, g);
      const p = parts.get(root) ?? { share: 0, units: 0 };
      p.share += whole > 0 ? value(li) / whole : 1 / lines.length;
      p.units += Number(li.quantity) || 0;
      parts.set(root, p);
    }
    for (const [root, p] of parts) {
      const g = groups.get(root)!;
      if (!r.anulado) g.unidades += p.units;
      g.tally.add({
        creados: 1,
        anulados: r.anulado ? 1 : 0,
        no_entregados: r.no_entregado ? 1 : 0,
        entregados: r.entregado ? 1 : 0,
        ventas: r.anulado ? 0 : neto * p.share,
      });
    }
  }
  return [...groups.values()]
    .map((g) => ({
      producto: [...g.titles].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
      unidades: g.unidades,
      ...g.tally.out(),
    }))
    .sort((a, b) => b.creados - a.creados);
}
