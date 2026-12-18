// Resumen diario del gasto en Meta por correo (owner, 14-12-2026, MOM §17.8).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { adsDigestEmail, windowLabel, type DigestStore } from "@/lib/ads-digest";
import type { ProductCpaRow, StoreProductCpa } from "@/lib/producto-cpa";
import { resendRequest } from "@/lib/resend-client";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const row = (over: Partial<ProductCpaRow>): ProductCpaRow => ({
  key: "k", title: "Producto", spend: 100, orders: 10, revenue: 1000, ticket: 100, cpa: 10, ratio: 0.1, signal: "escalar",
  attributedOrders: 5, attributedCpa: 20, campaigns: 1, ads: 0, byCampaign: [], byAd: [], campaignOnlyOrders: 0, otherOrders: [], ordersByVia: { whatsapp: 0, web: 0, otros: 0, sin_dato: 0 }, earlierLeadOrders: 0, action: null,
  fatiguedAds: 0, unsold: false, pendingSpend: 0, pendingCampaigns: 0, undecided: false, ...over,
});
const store = (over: Partial<StoreProductCpa> = {}): StoreProductCpa => ({
  storeId: "dcab8bf5-23ec-49f5-8e20-f75a8f978297", currency: "PEN", window: { from: "2026-12-11", to: "2026-12-13" }, cut: true,
  spend: 5780, assignedSpend: 5386, choices: [], unknownCurrencies: [], channelsMissing: false, leadAdsMissing: false,
  rows: [
    row({ key: "a", title: "Magnesio 12 en 1", spend: 1052, ratio: 0.14, signal: "escalar", action: { kind: "subir", level: "campaña", id: "c1", name: "CBO Magnesio", text: "Sube el presupuesto de «CBO Magnesio»: el mejor CPA atribuido (S/ 25.00 por pedido, 6 pedidos). Hasta 20 % por día para no reiniciar el aprendizaje de Meta." } }),
    row({ key: "b", title: "Ethiopian Black Seed Oil <60>", spend: 2058, ratio: 0.296, signal: "reducir", action: { kind: "bajar", level: "anuncio", id: "a9", name: "aceite 0903", text: "Baja primero el anuncio «aceite 0903»: el más caro (S/ 97.98 por pedido)." },
      byAd: [{ id: "a9", name: "aceite 0903", campaignName: "CBO Ethiopian", spend: 900, attributedOrders: 2, attributedCpa: 450, fatigue: { adId: "a9", ctrNow: 0.025, ctrBefore: 0.04, frequencyNow: 1.25, frequencyBefore: 1.1 } }], fatiguedAds: 1 }),
    row({ key: "c", title: "Super Human Ácido R-alfa", signal: "mantener", ratio: 0.165 }),
  ],
  campaigns: [
    { campaignId: "120200000000000001", campaignName: "CBO Pulsera Cobre", spend: 86, adLevelSpend: 0, confirmed: null, leader: null, attributedOrders: 1, suggested: false },
    { campaignId: "120200000000000002", campaignName: "CBO Magnesio", spend: 951, adLevelSpend: 0, confirmed: { productName: "Magnesio", skus: [], confirmedAt: null }, leader: null, attributedOrders: 6, suggested: false },
  ],
  ...over,
});
const RANGE = { from: "2026-12-10", to: "2026-12-14" };
const kenku = (data: StoreProductCpa | null, error: string | null = null): DigestStore => ({ storeId: "dcab8bf5-23ec-49f5-8e20-f75a8f978297", name: "Kenku Peru", data, error });

describe("el correo del día", () => {
  it("asunto con lo que hay que hacer: escalar, reducir, gasto sin producto y fatiga", () => {
    const mail = adsDigestEmail({ stores: [kenku(store())], siteUrl: "https://kapso-sales-dashboard.vercel.app", range: RANGE });
    expect(mail.subject).toBe("Gasto Meta 11 dic al 13 dic: escalar 1 · reducir 1 · S/ 394 sin producto · 1 con fatiga");
    expect(mail.counts).toEqual({ escalar: 1, reducir: 1, unassigned: 394, fatigued: 1 });
  });

  it("cada producto con su decisión y su acción; la fatiga y lo por asignar; el enlace al tablero", () => {
    const mail = adsDigestEmail({ stores: [kenku(store())], siteUrl: "https://kapso-sales-dashboard.vercel.app", range: RANGE });
    expect(mail.text).toContain("Escalar (1)\n- Magnesio 12 en 1 · S/ 1,052 · CPA ÷ ticket 14 %\n  Sube el presupuesto de «CBO Magnesio»: el mejor CPA atribuido (S/ 25.00 por pedido, 6 pedidos).");
    expect(mail.text).toContain("Reducir (1)\n- Ethiopian Black Seed Oil <60> · S/ 2,058 · CPA ÷ ticket 29.6 %\n  Baja primero el anuncio «aceite 0903»");
    expect(mail.text).toContain("Mantener (1): Super Human Ácido R-alfa");
    expect(mail.text).toContain("Anuncios con fatiga (1)\n- aceite 0903 (Ethiopian Black Seed Oil <60>)\n  El CTR bajó de 4.0 % a 2.5 %");
    // Por asignar: la campaña sin producto, no la confirmada.
    expect(mail.text).toContain("Por asignar: S/ 394 (campañas sin producto)\n- CBO Pulsera Cobre · S/ 86");
    expect(mail.text).not.toContain("- CBO Magnesio · S/ 951");
    expect(mail.text).toContain("Abrir en Kapta: https://kapso-sales-dashboard.vercel.app/dashboard/dcab8bf5-23ec-49f5-8e20-f75a8f978297?from=2026-12-10&to=2026-12-14");
    // El HTML escapa lo que viene de los nombres.
    expect(mail.html).toContain("Ethiopian Black Seed Oil &lt;60&gt;");
    expect(mail.html).not.toContain("<60>");
  });

  it("una tienda que no se pudo calcular lo dice, sin tumbar el correo", () => {
    const mail = adsDigestEmail({ stores: [kenku(null, "las ventas del periodo no se pudieron leer enteras"), { ...kenku(store()), name: "Aurela", storeId: "4c6522f9-c775-4be3-95b0-160a3c16d27a" }], siteUrl: "https://x", range: RANGE });
    expect(mail.text).toContain("Kenku Peru\nNo se pudo calcular: las ventas del periodo no se pudieron leer enteras.");
    expect(mail.text).toContain("Aurela");
    expect(windowLabel({ from: "2026-12-13", to: "2026-12-13" })).toBe("13 dic");
  });
});

describe("el envío: una vez al día, a los dueños, con las lecturas del tablero", () => {
  it("Resend recibe la clave de idempotencia (el reintento del cron no manda dos correos)", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "e1" }), { status: 200 }));
    await resendRequest("re_test", "/emails", { json: { to: ["x@y.z"] }, idempotencyKey: "ads-digest-org-2026-12-14" }, fetchImpl as unknown as typeof fetch);
    const headers = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("ads-digest-org-2026-12-14");
  });

  it("a los dueños de la organización, cada mañana a las 8:37 de Lima, con el rango «3 días»", () => {
    const src = read("lib/ads-digest-server.ts");
    expect(src).toContain('.eq("role", "owner")');
    expect(src).toContain("idempotencyKey: `ads-digest-${orgId}-${day}`");
    expect(src).toContain("export const ADS_DIGEST_DAYS = 4;");
    expect(src).toContain("await asService(() =>");
    expect(src).toContain('import { asService } from "@/lib/service-context";');
    const crons = JSON.parse(read("vercel.json")).crons as { path: string; schedule: string }[];
    expect(crons.find((c) => c.path === "/api/cron/ads-digest")?.schedule).toBe("37 13 * * *");
    expect(read("app/api/cron/ads-digest/route.ts")).toContain("internalAuthorized(req)");
  });

  it("lee el CPA por producto con las mismas funciones que el tablero de la tienda", () => {
    const page = read("app/dashboard/[storeId]/page.tsx");
    const loader = read("lib/producto-cpa-server.ts");
    for (const fn of ["getOriginSales", "getMetaAdPerformance", "getPeriodCpaInputs", "getSalesProductOrders", "getCampaignLeadsForDashboard", "getWebAdOrders", "getCampaignProducts", "getOrdersByIds", "getAdNames", "getAdFatigue", "getOrderChannels", "getOrderLeadAds", "ordersWithoutPeriodLead", "getMetaAdCatalog", "attributedOrders", "productCpaResult"]) {
      expect(page, fn).toContain(`${fn}(`);
      expect(loader, fn).toContain(`${fn}(`);
    }
  });

  it("el contexto de servicio solo existe dentro de asService", async () => {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    const { inServiceContext } = await import("@/lib/db");
    const { asService } = await import("@/lib/service-context");
    expect(inServiceContext()).toBe(false);
    await asService(async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(inServiceContext()).toBe(true);
    });
    expect(inServiceContext()).toBe(false);
    expect(read("lib/db.ts")).toContain("if (inServiceContext()) return createAdminSupabase();");
    // lib/db.ts no importa nada de Node: también lo procesa el empaquetador del navegador.
    expect(read("lib/db.ts")).not.toMatch(/^import .*node:async_hooks/m);
  });
});
