// Flujos de correo (MOM §46.8, owner 27-12-2026): cuándo toca cada correo, a quién ya no se le manda y el enlace con
// descuento que entiende COD Core. Puro.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EMAIL_FLOW_STEPS,
  advanceFlow,
  decideFlow,
  discountToken,
  firstName,
  flowProductKind,
  recoveryUrl,
  repurchaseHours,
  shortProductName,
  supplyDaysOf,
  withinFlowHours,
  type FlowEnrollment,
  type FlowFacts,
} from "@/lib/email-flows";

const T0 = Date.parse("2026-12-28T15:00:00Z"); // 10 a. m. de Lima
const H = 3600_000;
const at = (hours: number) => new Date(T0 + hours * H);
const iso = (hours: number) => at(hours).toISOString();

const form = (over: Partial<FlowEnrollment> = {}): FlowEnrollment => ({ id: "e1", flow: "sin_pedido", anchor_at: iso(0), had_orders: false, next_step: 1, next_at: iso(1), ...over });
const order = (over: Partial<FlowEnrollment> = {}): FlowEnrollment => ({ ...form(), flow: "con_pedido", ...over });
const open: FlowFacts = { optedOut: false, blacklisted: false, formOpen: true };
const live: FlowFacts = { optedOut: false, blacklisted: false, supplyDays: 30 };

describe("sin pedido", () => {
  it("manda los 4 a la hora, a las 24 horas, el día 4 y el día 8", () => {
    expect(decideFlow(form(), open, at(1))).toEqual({ action: "send", step: 1 });
    let e = form();
    const sent: number[] = [];
    for (let h = 1; h < 24 * 12; h += 1) {
      const d = decideFlow(e, open, at(h));
      if (d.action !== "send") continue;
      sent.push(h);
      const next = advanceFlow(e, d.step, open, at(h));
      if (!next) break;
      e = { ...e, next_step: next.step, next_at: next.at };
    }
    expect(sent).toEqual([1, 24, 96, 192]);
  });

  it("se detiene si pidió, si se dio de baja, si está en la Lista negra o si el formulario ya no está abierto", () => {
    expect(decideFlow(form(), { ...open, orderedSince: true }, at(24))).toEqual({ action: "stop", reason: "pidio" });
    expect(decideFlow(form(), { ...open, optedOut: true }, at(24))).toEqual({ action: "stop", reason: "baja" });
    expect(decideFlow(form(), { ...open, blacklisted: true }, at(24))).toEqual({ action: "stop", reason: "lista_negra" });
    expect(decideFlow(form(), { ...open, formOpen: false }, at(24))).toEqual({ action: "stop", reason: "formulario_cerrado" });
  });

  it("quien ya había comprado recibe solo el recordatorio: el descuento es para quien nunca pidió", () => {
    const e = form({ had_orders: true });
    expect(decideFlow(e, open, at(1))).toEqual({ action: "send", step: 1 });
    expect(advanceFlow(e, 1, open, at(1))).toBeNull();
  });

  it("de noche espera: el primero sale a las 8 a. m. y el segundo, 12 horas después como mínimo", () => {
    expect(withinFlowHours(new Date("2026-12-28T12:59:00Z"))).toBe(false);
    expect(withinFlowHours(new Date("2026-12-28T13:00:00Z"))).toBe(true);
    expect(withinFlowHours(new Date("2026-12-29T02:59:00Z"))).toBe(true);
    expect(withinFlowHours(new Date("2026-12-29T03:00:00Z"))).toBe(false);
    // Salió 13 horas después del formulario: el de las 24 horas pasa a las 25.
    expect(advanceFlow(form(), 1, open, at(13))).toEqual({ step: 2, at: iso(25) });
  });

  it("un correo que ya no tiene sentido se salta", () => {
    expect(decideFlow(form(), open, at(16))).toEqual({ action: "wait", step: 2, at: iso(24) });
    expect(decideFlow(form({ next_step: 4, next_at: iso(192) }), open, at(24 * 12))).toEqual({ action: "finish" });
  });
});

describe("con pedido", () => {
  it("después del primero espera la entrega, y cuenta los días desde ella", () => {
    const next = advanceFlow(order(), 1, live, at(1));
    expect(next).toEqual({ step: 2, at: iso(13) });
    const e = order({ next_step: 2, next_at: iso(13) });
    expect(decideFlow(e, live, at(13))).toEqual({ action: "wait", step: 2, at: iso(25) });
    const delivered = { ...live, deliveredAt: iso(50) };
    expect(decideFlow(e, delivered, at(60))).toEqual({ action: "wait", step: 2, at: iso(98) });
    expect(decideFlow(e, delivered, at(98))).toEqual({ action: "send", step: 2 });
    expect(advanceFlow(e, 2, delivered, at(98))).toEqual({ step: 3, at: iso(50 + 240) });
  });

  it("no agradece un pedido que ya llegó", () => {
    expect(decideFlow(order(), { ...live, deliveredAt: iso(0.5) }, at(1))).toMatchObject({ action: "wait", step: 2 });
  });

  it("se detiene si el pedido se anuló, y termina si en 45 días no se entregó", () => {
    expect(decideFlow(order(), { ...live, orderDead: true }, at(1))).toEqual({ action: "stop", reason: "pedido_anulado" });
    expect(decideFlow(order({ next_step: 2 }), live, at(24 * 46))).toEqual({ action: "stop", reason: "sin_entrega" });
  });

  it("propone reponer a los 25 días, más tarde si llevó más, y nunca lo que no se gasta", () => {
    expect(repurchaseHours(30)).toBe(25 * 24);
    expect(repurchaseHours(90)).toBe(85 * 24);
    expect(repurchaseHours(150)).toBe(85 * 24);
    const e = order({ next_step: 4, next_at: iso(0) });
    const f = { ...live, deliveredAt: iso(0), supplyDays: 90 };
    expect(decideFlow(e, f, at(25 * 24))).toMatchObject({ action: "wait", step: 4 });
    expect(decideFlow(e, f, at(85 * 24))).toEqual({ action: "send", step: 4 });
    expect(decideFlow(e, { ...f, orderedSince: true }, at(85 * 24))).toEqual({ action: "finish" });
    expect(supplyDaysOf("Pulsera Magnética de Cobre Saludable", 2)).toBeNull();
    expect(advanceFlow(order(), 3, { ...f, supplyDays: null }, at(240))).toBeNull();
  });
});

describe("el enlace con descuento", () => {
  const key = "a".repeat(32);

  it("firma igual que COD Core (HMAC-SHA256 de «descuento-correo|clave|porcentaje|vence»)", () => {
    expect(discountToken(key, 10, 1800000000, "secreto")).toBe("10-1800000000-0692262da1c7454a2ab1f13848726ccb");
  });

  it("pone las marcas del correo antes de «#» y el descuento después de la clave", () => {
    const raw = `https://kenku.pe/products/x/?a=1#cod-recuperar=${key}`;
    expect(recoveryUrl(raw, "paso1")).toBe(`https://kenku.pe/products/x/?a=1&utm_source=resend&utm_medium=email&utm_campaign=flujo_sin_pedido&utm_content=paso1#cod-recuperar=${key}`);
    expect(recoveryUrl(raw, "paso2", { percent: 10, expires: 1800000000, secret: "secreto" })).toMatch(new RegExp(`#cod-recuperar=${key}~10-1800000000-[0-9a-f]{32}$`));
  });

  it("no inventa un enlace si el de la tienda no es de recuperación", () => {
    expect(recoveryUrl("https://kenku.pe/products/x/", "paso1")).toBeNull();
    expect(recoveryUrl("http://kenku.pe/#cod-recuperar=" + key, "paso1")).toBeNull();
    expect(recoveryUrl(null, "paso1")).toBeNull();
  });
});

describe("nombres", () => {
  it("acorta el producto y reconoce qué es", () => {
    expect(shortProductName("SUPER HUMAN Ethiopian Black Seed Oil – Aceite de Semilla Negra Etíope (60 softgels)")).toBe("Ethiopian Black Seed Oil");
    expect(shortProductName("BIOTIN 10X Crema Tópica con Biotina (50g)")).toBe("BIOTIN 10X Crema Tópica con Biotina");
    expect(flowProductKind("ASTAXANTINA – Antioxidante (120 Cápsulas)")).toBe("suplemento");
    expect(flowProductKind("Aceite negro", ["suplementos"])).toBe("suplemento");
    expect(flowProductKind("Pulsera Magnética de Cobre", ["suplementos"])).toBe("durable");
    expect(flowProductKind("Shampoo Biru Anticaspa")).toBe("otro");
  });

  it("usa el primer nombre solo si parece uno", () => {
    expect(firstName("MARIA elena rojas")).toBe("Maria");
    expect(firstName("José")).toBe("José");
    expect(firstName("999 111")).toBeNull();
    expect(firstName("<b>")).toBeNull();
  });
});

it("el cron corre cada 10 minutos dentro del horario de Lima, y son 4 correos por flujo", () => {
  const crons = JSON.parse(readFileSync("vercel.json", "utf8")).crons as { path: string; schedule: string }[];
  expect(crons.find((c) => c.path === "/api/cron/email-flows")?.schedule).toBe("6,16,26,36,46,56 0-2,13-23 * * *");
  expect(EMAIL_FLOW_STEPS.sin_pedido.map((s) => s.step)).toEqual([1, 2, 3, 4]);
  expect(EMAIL_FLOW_STEPS.con_pedido.map((s) => s.step)).toEqual([1, 2, 3, 4]);
});
