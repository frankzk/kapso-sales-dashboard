// El origen de un pedido y el resumen de ventas para el agente (MOM §42.19).
// Lo que se fija:
//   - un enlace marcado sin `utm_id` (TikTok de Kenku) tiene campaña igual;
//   - lo que WooCommerce rellena solo no es una marca;
//   - en un clic a WhatsApp el `utm_id` es el anuncio, no la campaña;
//   - anulado, real y venta son los del Consolidado (§17.4);
//   - lo que no se sabe es null, nunca 0.
// Las marcas son como llegan de verdad; los nombres y montos, inventados.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ORIGIN_SINCE, decodeMark, limaIso, orderOriginView, summarizeProducts, summarizeSales, tiktokAdId,
  type OrderMarks, type SalesOrderRow, type SalesRow,
} from "@/lib/order-attribution";

const marks = (over: Partial<OrderMarks>): OrderMarks => ({
  utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_id: null, source_type: null, ...over,
});

const TIKTOK = marks({ source_type: "utm", utm_source: "tiktok", utm_medium: "paid", utm_campaign: "CBO Instinto | 2412", utm_content: "fk (3).mp4_1885113530627090" });
const META = marks({ source_type: "utm", utm_source: "fb", utm_medium: "Facebook_Mobile_Reels", utm_campaign: "CBO+Semilla+|+1912", utm_id: "120247729650300267" });

describe("de dónde vino", () => {
  it("TikTok sin utm_id: campaña y anuncio, sin inventar el id de la campaña", () => {
    expect(orderOriginView(TIKTOK)).toEqual({ plataforma: "tiktok", atribucion: "utm", campana: "CBO Instinto | 2412", campana_id: null });
    expect(tiktokAdId(TIKTOK)).toBe("1885113530627090");
    expect(tiktokAdId(META)).toBeNull();
  });

  it("Meta: por la fuente, o por el id de la campaña si la fuente es otra cosa", () => {
    expect(orderOriginView(META)).toEqual({ plataforma: "meta", atribucion: "utm", campana: "CBO Semilla | 1912", campana_id: "120247729650300267" });
    for (const source of [null, "an", "GC+CAYENNE+0708"]) {
      expect(orderOriginView(marks({ source_type: "utm", utm_source: source, utm_medium: "paid", utm_content: "120250110897260250", utm_id: "120248108729470250" })).plataforma).toBe("meta");
    }
    expect(orderOriginView(marks({ source_type: "utm", utm_source: "otra", utm_id: "1873466038647842" })).plataforma).toBe("otro");
  });

  it("clic a WhatsApp: el utm_id es el anuncio; la campaña, la que Kapta conoce o ninguna", () => {
    const click = marks({ utm_source: "facebook", utm_medium: "ctwa", utm_id: "120251739399700267", ctwa_ad_id: "120251739399700267" });
    expect(orderOriginView(click)).toEqual({ plataforma: "meta", atribucion: "utm", campana: null, campana_id: null });
    expect(orderOriginView({ ...click, ctwa_campaign_id: "120247000000000267", ctwa_campaign: "WSP" })).toMatchObject({ campana: "WSP", campana_id: "120247000000000267" });
  });

  it("lo que WooCommerce rellena solo no es una marca", () => {
    expect(orderOriginView(marks({ source_type: "typein", utm_source: "(direct)" }))).toMatchObject({ plataforma: "directo", atribucion: "sin_atribuir", campana: null });
    expect(orderOriginView(marks({ source_type: "organic", utm_source: "google", utm_medium: "organic" }))).toMatchObject({ plataforma: "google", atribucion: "sin_atribuir" });
    expect(orderOriginView(marks({ source_type: "referral", utm_source: "bing.com", utm_medium: "referral" }))).toMatchObject({ plataforma: "otro", atribucion: "sin_atribuir" });
    for (const m of [null, marks({}), marks({ landing_url: "https://ejemplo.pe/" })]) expect(orderOriginView(m)).toMatchObject({ plataforma: "sin_dato", atribucion: "sin_atribuir" });
  });

  it("decodeMark: «+» es espacio solo si no hay espacios; una plantilla sin llenar no es un nombre", () => {
    expect(decodeMark("CBO+Instinto+%7C+1912")).toBe("CBO Instinto | 1912");
    expect(decodeMark("CBO GC HAIR + 2912")).toBe("CBO GC HAIR + 2912");
    expect(decodeMark("100%+real")).toBe("100% real");
    for (const empty of [null, "", "  ", "{{campaign.name}}", "__CAMPAIGN_NAME__"]) expect(decodeMark(empty)).toBeNull();
  });

  it("limaIso: la medianoche de Lima cae en su día", () => {
    expect(limaIso("2027-01-01T04:59:59Z")).toBe("2026-12-31T23:59:59-05:00");
    expect(limaIso("2027-01-01T05:00:00+00:00")).toBe("2027-01-01T00:00:00-05:00");
    expect(limaIso(null)).toBeNull();
  });
});

const row = (m: OrderMarks, over: Partial<SalesRow>): SalesRow => ({
  ...m, dia: "2026-12-30", hora: 10, canal: "web_formulario", creados: 1, anulados: 0, no_entregados: 0, entregados: 0, ventas: 100, ...over,
});

describe("el resumen", () => {
  const rows = [
    row(TIKTOK, { creados: 3, anulados: 1, ventas: "300.10" }),
    row(META, { creados: 2, no_entregados: 1, entregados: 1, ventas: "200.05", hora: 9 }),
    row({ ...META, utm_id: null }, { ventas: 50, dia: "2026-12-29" }),
    row(marks({}), { creados: 2, anulados: 2, ventas: 0, canal: "asesora" }),
  ];

  it("el total: reales = creados − anulados; el ticket sobre los reales", () => {
    expect(summarizeSales(rows, "dia").total).toEqual({
      creados: 8, anulados: 3, reales: 5, no_entregados: 1, entregados: 1, ventas_pen: 550.15, ticket_promedio: 110.03, con_utm: 6, porcentaje_con_utm: 75,
    });
    expect(summarizeSales([], "dia").total).toMatchObject({ creados: 0, ticket_promedio: null, porcentaje_con_utm: null });
  });

  it("los grupos siempre suman el total", () => {
    for (const by of ["dia", "hora", "plataforma", "campana", "utm_source", "canal"] as const) {
      const { total, grupos } = summarizeSales(rows, by);
      for (const k of ["creados", "anulados", "reales", "no_entregados", "entregados"] as const) {
        expect(grupos.reduce((n, g) => n + g[k], 0), `${by}.${k}`).toBe(total[k]);
      }
      expect(grupos.reduce((n, g) => n + g.ventas_pen, 0)).toBeCloseTo(total.ventas_pen, 2);
    }
  });

  it("por campaña: la que llegó sin id se junta con la suya; sin marcas, aparte", () => {
    const { grupos } = summarizeSales(rows, "campana");
    expect(grupos.map((g) => [g.plataforma, g.campana, g.campana_id, g.creados])).toEqual([
      ["tiktok", "CBO Instinto | 2412", null, 3],
      ["meta", "CBO Semilla | 1912", "120247729650300267", 3],
      ["sin_dato", null, null, 2],
    ]);
    expect(grupos[2]).toMatchObject({ reales: 0, ticket_promedio: null });
  });

  it("dos campañas con el mismo nombre no se juntan por el nombre", () => {
    const twin = { ...META, utm_id: "120247729650300999" };
    const { grupos } = summarizeSales([row(META, {}), row(twin, {}), row({ ...META, utm_id: null }, {})], "campana");
    expect(grupos.map((g) => g.campana_id).sort()).toEqual(["120247729650300267", "120247729650300999", null].sort());
  });

  it("por día y por hora, en orden", () => {
    expect(summarizeSales(rows, "dia").grupos.map((g) => g.dia)).toEqual(["2026-12-29", "2026-12-30"]);
    expect(summarizeSales(rows, "hora").grupos.map((g) => `${g.dia} ${g.hora}`)).toEqual(["2026-12-29 10", "2026-12-30 9", "2026-12-30 10"]);
  });
});

describe("por producto", () => {
  const line = (title: string, price: number, quantity = 1, sku: string | null = null) =>
    ({ title, price, quantity, sku, product_id: null, variant_id: null }) as SalesOrderRow["lineas"] extends (infer L)[] | null ? L : never;
  const order = (lineas: SalesOrderRow["lineas"], over: Partial<SalesOrderRow> = {}): SalesOrderRow =>
    ({ dia: "2026-12-30", anulado: false, no_entregado: false, entregado: false, neto: 100, lineas, ...over });

  it("el pedido cuenta en sus dos productos, la venta se parte y el regalo no cuenta", () => {
    const out = summarizeProducts([
      order([line("Semilla", 75, 1, "S1"), line("Canela", 25, 1, "C1"), line("Guía", 0)]),
      order([line("Semilla negra", 50, 2, "s1")], { entregado: true }),
      order([line("Canela", 80, 1, "C1")], { anulado: true, neto: 80 }),
      order(null),
    ], "t1");
    expect(out.map((g) => [g.producto, g.creados, g.reales, g.entregados, g.unidades, g.ventas_pen, g.ticket_promedio])).toEqual([
      ["Semilla", 2, 2, 1, 3, 175, 87.5],
      ["Canela", 2, 1, 0, 1, 25, 25],
    ]);
  });
});

describe("la base y el código dicen lo mismo", () => {
  const backfill = readFileSync("db/migrations/0405_order_attribution_backfill.sql", "utf8");
  const schema = readFileSync("db/migrations/0404_order_attribution.sql", "utf8");

  it("el relleno empieza el día que dice el código", () => {
    expect(backfill).toContain(`timestamptz '${ORIGIN_SINCE} 00:00-05'`);
  });

  it("las direcciones se guardan sin lo que sigue al «?» y la tabla es solo del servidor", () => {
    expect(schema.match(/regexp_replace\(coalesce\([^)]*\), '\[\?#\]\.\*\$', ''\)/g)).toHaveLength(2);
    expect(schema).toContain("revoke all on public.order_attribution from public, anon, authenticated");
  });
});
