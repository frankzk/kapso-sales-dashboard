// Los correos automáticos en «Correo · Resend» (MOM §46.8), pintados: nacen apagados, «Sin pedido» no se enciende si la
// tienda no dice quién aceptó ofertas, y fuera de producción no se puede tocar nada.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/dashboard/automatizaciones/correo/actions", () => ({ setEmailFlow: vi.fn(), saveFlowCap: vi.fn(), sendFlowTest: vi.fn() }));

import { EmailFlowsPanel } from "@/components/email-flows-panel";
import type { EmailFlowStoreView, EmailFlowView } from "@/lib/email-flows-server";

const flow = (f: EmailFlowView["flow"], over: Partial<EmailFlowView> = {}): EmailFlowView => ({ flow: f, enabled: false, enabledAt: null, active: 0, ordered: 0, sentByStep: { 1: 0, 2: 0, 3: 0, 4: 0 }, ...over });
const store = (over: Partial<EmailFlowStoreView> = {}): EmailFlowStoreView => ({
  storeId: "s1", storeName: "Kenku Peru", orgId: "o1", brand: "Kenku", from: "Kenku <hola@kenku.pe>", hasKey: true, dailyCap: 90, formsSayConsent: true,
  flows: [flow("sin_pedido"), flow("con_pedido")], ...over,
});
const render = (s: EmailFlowStoreView[], writable = true) => renderToStaticMarkup(createElement(EmailFlowsPanel, { stores: s, writable }));
/** Los botones que encienden, con su `disabled`. */
const switches = (html: string) => [...html.matchAll(/<button([^>]*)>(Encender|Apagar)<\/button>/g)].map((m) => `${m[2]}${/ disabled=""/.test(m[1]!) ? " (bloqueado)" : ""}`);

describe("EmailFlowsPanel", () => {
  it("muestra los 8 correos con su vista previa, y los dos flujos apagados", () => {
    const html = render([store()]);
    expect(html.match(/Ver correo/g)).toHaveLength(8);
    expect(html).toContain("/dashboard/automatizaciones/correo/flujo?store=s1&amp;flow=con_pedido&amp;step=4");
    expect(html.match(/>Apagado</g)).toHaveLength(2);
    expect(switches(html)).toEqual(["Encender", "Encender"]);
  });

  it("sin el dato de la casilla, «Sin pedido» no se enciende y dice por qué", () => {
    const html = render([store({ formsSayConsent: false })]);
    expect(switches(html)).toEqual(["Encender (bloqueado)", "Encender"]);
    expect(html).toContain("COD Core 0.10.97");
  });

  it("encendido se puede apagar siempre, con sus cifras", () => {
    const html = render([store({ hasKey: false, flows: [flow("sin_pedido", { enabled: true, active: 12, ordered: 5, sentByStep: { 1: 340 } }), flow("con_pedido")] })]);
    expect(switches(html)).toEqual(["Apagar", "Encender (bloqueado)"]);
    expect(html).toContain("Enviados en 30 días: 340");
    expect(html).toContain("<strong>5</strong>");
  });

  it("en una vista previa no se toca nada, y sin marca no aparece", () => {
    expect(switches(render([store()], false))).toEqual(["Encender (bloqueado)", "Encender (bloqueado)"]);
    expect(render([])).toBe("");
  });
});
