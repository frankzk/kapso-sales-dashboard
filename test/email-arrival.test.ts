// «Ventas web que llegaron por un correo» (owner, 05-12-2026: «aquí faltaría añadir email marketing… ya aparece en el
// drawer del master de pedidos»). Los pedidos que la ficha muestra como «Llegó por: Correo» van en una línea aparte de
// «Fuente de las ventas del bot», sin sumarse a las del bot. Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emailArrivalSummary, NO_CAMPAIGN, type EmailArrivalRow } from "@/lib/email-arrival";
import { EMAIL_SOURCES, orderArrival } from "@/lib/order-origin";
import { SalesAttributionModule } from "@/components/sales-attribution";
import { salesAttribution } from "@/lib/metrics";
import type { OrderRow } from "@/lib/types";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const row = (over: Partial<EmailArrivalRow> = {}): EmailArrivalRow => ({
  id: "o1", store_id: "kenku", name: "#KP1", created_at: "2026-11-28T15:00:00Z", total_amount: "149.00", total_refunded: "0",
  cancelled_at: null, tags: [], campaign: "black_friday_2026", ...over,
});

describe("emailArrivalSummary", () => {
  it("suma por campaña, neto de reembolsos, sin anulados ni pedidos del bot", () => {
    const s = emailArrivalSummary([
      row({ id: "a", total_amount: "149.00" }),
      row({ id: "b", total_amount: "350.00", total_refunded: "50.00", created_at: "2026-11-29T15:00:00Z" }),
      row({ id: "c", campaign: "cyber_monday_2026", total_amount: 126 }),
      row({ id: "d", cancelled_at: "2026-11-29T10:00:00Z" }),
      row({ id: "e", tags: ["Kapso"] }),
      row({ id: "f", campaign: null, total_amount: "99.9" }),
    ]);
    expect(s.orders).toBe(4);
    expect(s.revenue).toBe(674.9);
    expect(s.campaigns.map((c) => [c.campaign, c.orders, c.revenue])).toEqual([
      ["black_friday_2026", 2, 449],
      ["cyber_monday_2026", 1, 126],
      [NO_CAMPAIGN, 1, 99.9],
    ]);
    // La lista de una campaña, del más nuevo al más viejo.
    expect(s.campaigns[0]!.list.map((o) => o.id)).toEqual(["b", "a"]);
  });

  it("la campaña se lee como en la ficha: «CBO+Navidad» → «CBO Navidad»", () => {
    expect(emailArrivalSummary([row({ campaign: "CBO+Navidad" })]).campaigns[0]!.campaign).toBe("CBO Navidad");
  });

  it("sin filas, cero", () => {
    expect(emailArrivalSummary([])).toEqual({ orders: 0, revenue: 0, campaigns: [] });
  });
});

describe("la base usa la misma regla que la ficha («Llegó por: Correo»)", () => {
  const sql = read("db/migrations/0367_email_arrival_orders.sql");
  it("los mismos remitentes de correo", () => {
    for (const source of EMAIL_SOURCES) expect(sql).toContain(`'${source}'`);
    for (const source of EMAIL_SOURCES) expect(orderArrival({ source, medium: null, campaign: null, content: null, id: null })?.kind).toBe("correo");
    expect(orderArrival({ source: "facebook", medium: "e-mail", campaign: null, content: null, id: null })?.kind).toBe("correo");
    expect(sql).toContain("(^|[^a-z])e-?mail([^a-z]|$)");
    expect(sql).toContain("newsletter");
  });
  it("con índice parcial y RLS (invoker); la consulta usa exactamente la condición del índice", () => {
    expect(sql).toContain("create index if not exists orders_email_arrival_idx");
    expect(sql).toContain("where public.order_arrival_is_email(raw);");
    expect(sql).toContain("and public.order_arrival_is_email(o.raw)");
    expect(sql).toMatch(/pedidos_llegados_por_correo[\s\S]*security invoker/);
    expect(sql).toContain("from public, anon");
  });
});

describe("en el panel «Fuente de las ventas del bot»", () => {
  const orders = [{ id: "k1", name: "#KP9", created_at: "2026-11-28T15:00:00Z", total_amount: 100, total_refunded: 0, cancelled_at: null, customer_phone: "51999", tags: ["kapso"], discount_codes: [] }] as unknown as OrderRow[];
  const attribution = salesAttribution(orders, { sourceByPhone: new Map(), advisorTouchesByPhone: new Map(), winbackByPhone: new Map() });
  const render = (emailArrivals: ReturnType<typeof emailArrivalSummary> | null) =>
    renderToStaticMarkup(createElement(SalesAttributionModule, { attribution, metaSpend: null, currency: "PEN", timezone: "America/Lima", emailArrivals }));

  it("una línea aparte con sus pedidos y campañas, que no cambia el total del bot", () => {
    const html = render(emailArrivalSummary([row({ id: "a" }), row({ id: "b", campaign: "cyber_monday_2026", total_amount: "126" })]));
    expect(html).toContain("Ventas web que llegaron por un correo");
    expect(html).toContain("No pasan por el bot: no se suman a la tabla de arriba.");
    expect(html).toContain("black_friday_2026");
    expect(html).toContain("cyber_monday_2026");
    // El total del bot sigue siendo el suyo.
    expect(html).toContain("Total</td><td class=\"px-3 py-2.5 text-right tabular-nums\">1<");
  });

  it("sin pedidos lo dice; si no se pudo leer, no hay línea", () => {
    expect(render(emailArrivalSummary([]))).toContain("Ningún pedido de la web llegó por un correo en el periodo.");
    expect(render(null)).not.toContain("Ventas web que llegaron por un correo");
  });

  it("las dos páginas del Consolidado lo leen y lo pasan", () => {
    for (const page of ["app/dashboard/page.tsx", "app/dashboard/[storeId]/page.tsx"]) {
      const src = read(page);
      expect(src).toContain("getEmailArrivalOrders(");
      expect(src).toContain("emailArrivals={emailArrivalRows ? emailArrivalSummary(emailArrivalRows) : null}");
    }
    expect(read("components/executive-dashboard.tsx")).toContain("emailArrivals={emailArrivals ?? null}");
  });
});
