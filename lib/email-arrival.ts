// Las ventas web que llegaron por un correo (owner, 05-12-2026; MOM §17.4, «Ventas web que llegaron por un correo»).
//
// «Fuente de las ventas del bot» cuenta solo los pedidos del bot. Los que llegaron por un correo de marketing entran por
// el formulario de la web: la ficha los muestra como «Llegó por: Correo · campaña» (`orderArrival`,
// lib/order-origin.ts) y el panel no los veía. El owner eligió una línea aparte debajo de la tabla, sin sumarlos a las
// ventas del bot. La base los encuentra con la misma regla (`order_arrival_is_email`, migración 0367).
//
// Pura: la lectura (`getEmailArrivalOrders`, lib/access.ts) trae las filas y esto las resume.

import { utmText } from "@/lib/order-origin";

/** Una fila de `pedidos_llegados_por_correo` (0367). */
export interface EmailArrivalRow {
  id: string;
  store_id: string;
  name: string | null;
  created_at: string | null;
  total_amount: number | string | null;
  total_refunded: number | string | null;
  cancelled_at: string | null;
  tags: string[] | null;
  campaign: string | null;
}

export interface EmailArrivalOrder {
  id: string;
  name: string | null;
  createdAt: string | null;
  net: number;
  campaign: string;
}

export interface EmailArrivalCampaign {
  campaign: string;
  orders: number;
  revenue: number;
  list: EmailArrivalOrder[];
}

export interface EmailArrivalSummary {
  orders: number;
  revenue: number;
  campaigns: EmailArrivalCampaign[];
}

/** Sin `utm_campaign` en el enlace. */
export const NO_CAMPAIGN = "Sin campaña";

const money = (v: number | string | null | undefined): number => {
  const n = typeof v === "string" ? Number(v) : v ?? 0;
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Los pedidos activos que llegaron por un correo, por campaña (de más a menos ingresos). Fuera: los anulados y los del
 * bot (etiqueta `kapso`), que ya cuenta la tabla de arriba con su fuente. Neto de reembolsos, como el resto del panel.
 */
export function emailArrivalSummary(rows: readonly EmailArrivalRow[]): EmailArrivalSummary {
  const byCampaign = new Map<string, EmailArrivalCampaign>();
  let orders = 0;
  let revenue = 0;
  for (const r of rows) {
    if (r.cancelled_at) continue;
    if ((r.tags ?? []).some((t) => t.toLowerCase() === "kapso")) continue;
    const net = round2(money(r.total_amount) - money(r.total_refunded));
    const campaign = utmText(r.campaign) ?? NO_CAMPAIGN;
    const row = byCampaign.get(campaign) ?? { campaign, orders: 0, revenue: 0, list: [] };
    row.orders += 1;
    row.revenue = round2(row.revenue + net);
    row.list.push({ id: r.id, name: r.name, createdAt: r.created_at, net, campaign });
    byCampaign.set(campaign, row);
    orders += 1;
    revenue = round2(revenue + net);
  }
  const campaigns = [...byCampaign.values()].sort((a, b) => b.revenue - a.revenue || b.orders - a.orders || a.campaign.localeCompare(b.campaign));
  for (const c of campaigns) c.list.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return { orders, revenue, campaigns };
}
