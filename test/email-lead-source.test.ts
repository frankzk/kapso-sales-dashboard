// «Email marketing» como fuente del lead (owner, 05-12-2026). Desde cod-core 0.10.75 el mensaje del botón de WhatsApp
// de la web lleva la marca del correo con la que llegó la visita; Kapta la lee y el lead es `email`, no `web`. Datos
// FICTICIOS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { extractReferral, hasEmailMark } from "@/lib/kapso";
import { ATTRIBUTION_SOURCE_ORDER, salesAttribution } from "@/lib/metrics";
import { parseSourceConversion, SOURCE_KEYS, SOURCE_LABEL } from "@/lib/consolidado-origen";
import { SOURCE_BUCKETS } from "@/lib/productivity";
import { SOURCE_LABEL as PRODUCTIVITY_LABEL } from "@/lib/productivity-labels";
import { SOURCE_SERIES } from "@/components/palette";
import type { OrderRow } from "@/lib/types";

const inbound = (body: string) => ({ kapso: { direction: "inbound" }, text: { body } });
const button = (url: string) => inbound(`Hola, quiero pedir Aceite de semilla negra. Soy de Lima / Lima / Miraflores. ${url}`);
const PRODUCT = "https://kenku.pe/products/semilla-negra/";

describe("la marca del correo en el mensaje", () => {
  it("el botón de la web con la marca de un correo es `email`; sin ella, `web`", () => {
    expect(extractReferral([button(`${PRODUCT}?utm_source=resend&utm_medium=email&utm_campaign=serie_dic_2026&utm_content=semilla_negra`)]))
      .toEqual({ source: "email", ad_id: null, ad_headline: null, ctwa_clid: null });
    expect(extractReferral([button(PRODUCT)])?.source).toBe("web");
  });

  it("la misma regla que «Llegó por: Correo»: remitente de correo o medio e-mail", () => {
    for (const q of ["utm_source=resend", "utm_source=Brevo&utm_campaign=winback", "utm_source=x&utm_medium=email", "utm_medium=e-mail", "utm_medium=newsletter"]) {
      expect(hasEmailMark(`${PRODUCT}?${q}`), q).toBe(true);
    }
    for (const q of ["utm_source=facebook&utm_medium=paid", "utm_source=tiktok", ""]) {
      expect(hasEmailMark(`${PRODUCT}?${q}`), q).toBe(false);
    }
    expect(hasEmailMark("hola, me llegó un email")).toBe(false);
    expect(hasEmailMark(null)).toBe(false);
    // Puntuación pegada al final del enlace.
    expect(hasEmailMark(`mira (${PRODUCT}?utm_source=resend&utm_medium=email).`)).toBe(true);
  });

  it("un clic real en un anuncio manda; el mensaje del bot (saliente) no cuenta", () => {
    const ad = { kapso: { direction: "inbound" }, text: { body: "hola" }, referral: { source_type: "ad", source_id: "1208", ctwa_clid: "c1" } };
    expect(extractReferral([ad, button(`${PRODUCT}?utm_source=resend&utm_medium=email`)])?.source).toBe("meta_ad");
    const outbound = { kapso: { direction: "outbound" }, text: { body: `Mira: ${PRODUCT}?utm_source=resend&utm_medium=email` } };
    expect(extractReferral([outbound, button(PRODUCT)])?.source).toBe("web");
  });
});

describe("«Email marketing» en el Consolidado, Leads y Productividad", () => {
  it("las ventas del bot de un lead `email` van a su fila", () => {
    const orders = [{ id: "o1", name: "#KP1", created_at: "2026-12-06T15:00:00Z", total_amount: 149, total_refunded: 0, cancelled_at: null, customer_phone: "51900", tags: ["kapso"], discount_codes: [] }] as unknown as OrderRow[];
    const a = salesAttribution(orders, { sourceByPhone: new Map([["51900", "email"]]), advisorTouchesByPhone: new Map(), winbackByPhone: new Map() });
    expect(a.sources.map((s) => [s.key, s.label, s.orders])).toEqual([["email", "Email marketing", 1]]);
    expect(ATTRIBUTION_SOURCE_ORDER.indexOf("email")).toBe(ATTRIBUTION_SOURCE_ORDER.indexOf("web") + 1);
    expect(SOURCE_SERIES.email).toBe(SOURCE_SERIES.web);
  });

  it("los dos normalizadores de la fuente la conocen (no cae en «Orgánico»)", () => {
    for (const file of ["lib/access.ts", "lib/daily-summary.ts"]) {
      expect(readFileSync(resolve(process.cwd(), file), "utf8")).toMatch(/s === "web" \|\| s === "email"/);
    }
  });

  it("«Conversión por fuente» tiene su fila, y la base la cuenta (0368)", () => {
    expect(SOURCE_KEYS).toContain("email");
    expect(SOURCE_LABEL.email.title).toBe("Email marketing");
    const parsed = parseSourceConversion({ fuentes: [{ store_id: "k", fuente: "email", nacidos: 3, por_madurar: 1, ya_clientas: 0, prospectos: 2, convertidos: 1 }] });
    expect(parsed.sources[0]?.source).toBe("email");
    const sql = readFileSync(resolve(process.cwd(), "db/migrations/0368_conversion_fuente_email.sql"), "utf8");
    expect(sql).toContain("when b.source in ('meta_ad', 'fb_web', 'web', 'email', 'cod_cart', 'abandoned_browse') then b.source");
    // El resto del cuerpo es el de la 0294, letra a letra.
    const body = (s: string) => s.slice(s.indexOf("as $$")).replace(/\n\s*-- email = .*\n/, "\n").replace("'web', 'email',", "'web',");
    expect(body(sql)).toBe(body(readFileSync(resolve(process.cwd(), "db/migrations/0294_conversion_fuente_web.sql"), "utf8")));
  });

  it("Productividad y Leads también", () => {
    expect(SOURCE_BUCKETS).toContain("email");
    expect(PRODUCTIVITY_LABEL.email).toBe("Email");
    const leads = readFileSync(resolve(process.cwd(), "components/leads.tsx"), "utf8");
    expect(leads).toContain('{ key: "email", label: "Email", count: srcCounts.email }');
  });
});
