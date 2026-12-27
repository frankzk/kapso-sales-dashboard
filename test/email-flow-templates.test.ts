// Los 8 correos de los flujos (MOM §46.8), dibujados: qué monto dicen, que el asunto no nombra el producto, que siempre
// llevan la baja y que nada de lo que escribió la persona entra como HTML.

import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EMAIL_FLOW_STEPS, EMAIL_FLOWS } from "@/lib/email-flows";
import { flowBrandFor } from "@/lib/email-flow-brands";
import { discountedTotal, flowEmail, type FlowEmailInput, type FlowPay, type FlowProduct } from "@/lib/email-flow-templates";

const brand = flowBrandFor("https://www.kenku.pe", "https://kapta.test")!;
const product: FlowProduct = {
  id: "2012",
  title: "Nattokinase – Mejora de Circulación Arterial (90 cápsulas)",
  url: "https://kenku.pe/products/x/?utm_source=resend",
  image: "https://kenku.pe/x.jpg",
  price: 149,
  pack: true,
  kind: "suplemento",
};
const input = (key: FlowEmailInput["key"], over: Partial<FlowEmailInput> = {}): FlowEmailInput => ({
  brand,
  key,
  name: "MARIA elena",
  unsubscribeUrl: "https://kapta.test/correo/baja/abc",
  product,
  quantity: 3,
  others: 0,
  total: 298,
  ctaUrl: "https://kenku.pe/products/x/#cod-recuperar=abc",
  discount: key === "descuento" ? { percent: 10, expiresAt: new Date("2026-12-30T20:15:00Z") } : null,
  order: ["gracias", "uso", "complemento", "recompra"].includes(key) ? { number: "#KP1", lines: [{ title: product.title, quantity: 3 }], pay: { kind: "contra_entrega", amount: 298 } } : null,
  cards: key === "mas_pedidos" || key === "complemento" ? [product, { ...product, id: "2", title: "Cayenne Pepper – Botánico" }] : [],
  ...over,
});
const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ");

describe("los 8 correos", () => {
  for (const flow of EMAIL_FLOWS) {
    for (const { key, step } of EMAIL_FLOW_STEPS[flow]) {
      it(`${flow} ${step}: asunto sin el producto, banner propio, baja y texto plano`, () => {
        const e = flowEmail(input(key));
        expect(e.subject).not.toMatch(/nattokinase|cayenne/i);
        expect(e.subject.length).toBeLessThanOrEqual(60);
        expect(existsSync(`public/email/kenku-flujo-${key}.jpg`)).toBe(true);
        expect(e.html).toContain(`https://kapta.test/email/kenku-flujo-${key}.jpg`);
        expect(e.html).toContain('href="https://kapta.test/correo/baja/abc"');
        expect(e.text).toContain("https://kapta.test/correo/baja/abc");
        expect(e.html + e.text + e.subject).not.toMatch(/undefined|null|NaN|\{\{/);
        expect([...e.html].every((c) => c.charCodeAt(0) < 128)).toBe(true);
        // Gmail corta los correos de más de 102 KB.
        expect(e.html.length).toBeLessThan(60_000);
      });
    }
  }

  it("el descuento dice el precio final, el de antes y hasta cuándo vale", () => {
    const e = flowEmail(input("descuento"));
    const t = plain(e.html);
    expect(t).toContain("S/ 268.20 S/ 298");
    expect(t).toContain("Ahorras S/ 29.80");
    expect(t).toContain("vence el miércoles 30 de diciembre a las 3:15 p. m. No se suma");
    expect(t).toContain("No se suma al descuento por pagar online");
    expect(discountedTotal(149, 10)).toBe(134.1);
  });

  it("«gracias» dice cuánto pagar según el pedido, y nunca cobra uno ya pagado", () => {
    const say = (pay: FlowPay) => plain(flowEmail(input("gracias", { order: { number: "#KP1", lines: [], pay } })).html);
    expect(say({ kind: "contra_entrega", amount: 298 })).toContain("Ten listos S/ 298");
    expect(say({ kind: "resto", amount: 119 })).toContain("Te falta pagar S/ 119");
    expect(say({ kind: "coordinar", amount: 149 })).toContain("coordinar el pago");
    const paid = say({ kind: "pagado" });
    expect(paid).toContain("Tu pedido ya está pagado");
    expect(paid).not.toMatch(/Ten listos|Te falta pagar/);
  });

  it("la nota de salud va con los suplementos y no con lo demás", () => {
    expect(plain(flowEmail(input("retomar")).html)).toContain("consulta a un profesional de la salud");
    expect(plain(flowEmail(input("retomar", { product: { ...product, kind: "otro", title: "Shampoo" } })).html)).not.toContain("profesional de la salud");
  });

  it("sin la oferta general no promete «paga 2»", () => {
    const e = flowEmail(input("recompra", { product: { ...product, pack: false } }));
    expect(plain(e.html)).not.toMatch(/Pagas 2|3 unidades/);
    expect(plain(flowEmail(input("recompra")).html)).toContain("3 unidades por S/ 298");
  });

  it("lo que escribió la persona nunca entra como HTML", () => {
    const e = flowEmail(input("retomar", { name: "<img src=x>", product: { ...product, title: '<script>alert(1)</script>"' } }));
    expect(e.html).not.toContain("<script>");
    expect(e.html).not.toContain("<img src=x>");
  });

  it("solo Kenku tiene flujos por ahora", () => {
    expect(flowBrandFor("https://aurela.pe", "https://kapta.test")).toBeNull();
    expect(flowBrandFor(null, "https://kapta.test")).toBeNull();
  });
});
