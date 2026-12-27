// Flujos de correo «sin pedido» y «con pedido» (owner, 27-12-2026; MOM §46.8).
//
// «Sin pedido»: quien dejó el formulario de la web a medias y aceptó recibir
// ofertas. «Con pedido»: quien pidió en la web. Son 4 correos cada uno. Kapta los
// manda por Resend desde un cron: así revisa si la persona ya pidió justo antes de
// CADA correo, y no hay que subir a nadie a la lista de contactos de Resend.
//
// Este archivo es puro (sin base ni red): los pasos, cuándo toca cada uno, a quién
// no se le manda y el enlace con descuento. Los correos se dibujan en
// lib/email-flow-templates.ts; la base y Resend, en lib/email-flows-server.ts.

import { createHmac } from "node:crypto";

export type EmailFlow = "sin_pedido" | "con_pedido";
export const EMAIL_FLOWS: readonly EmailFlow[] = ["sin_pedido", "con_pedido"];

export interface EmailFlowStep {
  step: number;
  key: "retomar" | "descuento" | "como_llega" | "mas_pedidos" | "gracias" | "uso" | "complemento" | "recompra";
  /** Cuándo sale, para la pantalla. */
  when: string;
  /** Qué dice, para la pantalla. */
  about: string;
  /** Horas desde el ancla: la última actividad del formulario, el pedido (paso 1) o la entrega (pasos 2 a 4). */
  hours: number;
  /** Pasadas estas horas de su momento ya no tiene sentido: se salta. */
  lateHours: number;
}

export const EMAIL_FLOW_STEPS: Record<EmailFlow, readonly EmailFlowStep[]> = {
  sin_pedido: [
    { step: 1, key: "retomar", when: "1 hora después", about: "Tu pedido quedó a medias: el botón abre su formulario ya lleno.", hours: 1, lateHours: 14 },
    { step: 2, key: "descuento", when: "24 horas después", about: "10 % de descuento por 48 horas, también si paga al recibir.", hours: 24, lateHours: 24 },
    { step: 3, key: "como_llega", when: "Día 4", about: "Cómo llega su pedido y cómo se paga.", hours: 96, lateHours: 48 },
    { step: 4, key: "mas_pedidos", when: "Día 8", about: "Los más pedidos: paga 2 y se lleva 3.", hours: 192, lateHours: 72 },
  ],
  con_pedido: [
    { step: 1, key: "gracias", when: "1 hora después de pedir", about: "Gracias, qué sigue y cuánto tener listo.", hours: 1, lateHours: 14 },
    { step: 2, key: "uso", when: "2 días después de la entrega", about: "Cómo empezar a usar el producto.", hours: 48, lateHours: 72 },
    { step: 3, key: "complemento", when: "10 días después de la entrega", about: "Dos productos que van bien con el suyo.", hours: 240, lateHours: 96 },
    { step: 4, key: "recompra", when: "25 días después de la entrega", about: "Reponer antes de que se acabe. Si llevó 2 o 3 frascos, sale más tarde.", hours: 600, lateHours: 168 },
  ],
};

export function flowStep(flow: EmailFlow, step: number): EmailFlowStep | null {
  return EMAIL_FLOW_STEPS[flow].find((s) => s.step === step) ?? null;
}

export function isEmailFlow(v: unknown): v is EmailFlow {
  return v === "sin_pedido" || v === "con_pedido";
}

export const EMAIL_FLOW_LABEL: Record<EmailFlow, string> = { sin_pedido: "Sin pedido", con_pedido: "Con pedido" };

/** El descuento del segundo correo (owner, 27-12-2026: «Armar con 10%») y cuánto dura. */
export const FLOW_DISCOUNT_PERCENT = 10;
export const FLOW_DISCOUNT_HOURS = 48;

export const FORMS_WITHOUT_CONSENT =
  "La tienda todavía no dice quién aceptó recibir ofertas. Primero publica COD Core 0.10.97; después de los primeros formularios se puede encender.";

/** Los correos salen de 8 a. m. a 10 p. m. de Lima. */
export const FLOW_HOUR_START = 8;
export const FLOW_HOUR_END = 22;

/** Entre dos correos del mismo flujo pasan al menos estas horas. */
export const FLOW_MIN_GAP_HOURS = 12;

/** Sin entrega en este plazo, «con pedido» termina. */
export const FLOW_DELIVERY_WAIT_DAYS = 45;

const HOUR = 3_600_000;

export function withinFlowHours(now: Date, timeZone = "America/Lima"): boolean {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
  return h >= FLOW_HOUR_START && h < FLOW_HOUR_END;
}

export interface FlowEnrollment {
  id: string;
  flow: EmailFlow;
  anchor_at: string;
  had_orders: boolean;
  next_step: number;
  next_at: string;
}

/** Lo que se lee justo antes de mandar. */
export interface FlowFacts {
  optedOut: boolean;
  /** Está en la Lista negra: no se le insiste ni se le da un descuento. */
  blacklisted: boolean;
  /** «Sin pedido»: el formulario sigue abierto y existe. */
  formOpen?: boolean;
  /** Ya hizo un pedido: desde el día anterior al formulario, o uno más nuevo que el del flujo. */
  orderedSince?: boolean;
  /** «Con pedido»: anulado o devuelto. */
  orderDead?: boolean;
  deliveredAt?: string | null;
  /** «Con pedido»: días que dura lo que llevó (unidades × días por unidad); null si no se gasta (una pulsera). */
  supplyDays?: number | null;
}

export type FlowStopReason = "pidio" | "baja" | "lista_negra" | "formulario_cerrado" | "pedido_anulado" | "sin_entrega" | "correo_rechazado" | "apagado";

export type FlowDecision =
  | { action: "send"; step: number }
  | { action: "stop"; reason: FlowStopReason }
  | { action: "finish" }
  /** Volver a mirar en `at` (todavía no toca, o el paso se saltó). */
  | { action: "wait"; step: number; at: string };

/** Días que se espera para proponer la recompra: 25, o 5 antes de que se acabe lo que llevó (hasta 85). */
export function repurchaseHours(supplyDays: number | null | undefined): number {
  const base = 25;
  if (!supplyDays || supplyDays <= 30) return base * 24;
  return Math.min(85, supplyDays - 5) * 24;
}

/** Cuándo toca un paso; null si depende de una entrega que todavía no hay. */
export function stepDueAt(e: Pick<FlowEnrollment, "flow" | "anchor_at">, step: number, facts: Pick<FlowFacts, "deliveredAt" | "supplyDays">): number | null {
  const def = flowStep(e.flow, step);
  if (!def) return null;
  if (e.flow === "con_pedido" && step > 1) {
    const delivered = Date.parse(facts.deliveredAt ?? "");
    if (!Number.isFinite(delivered)) return null;
    const hours = def.key === "recompra" ? repurchaseHours(facts.supplyDays) : def.hours;
    return delivered + hours * HOUR;
  }
  return Date.parse(e.anchor_at) + def.hours * HOUR;
}

/** ¿Hay un paso después de este para esta persona? */
export function nextStepOf(e: Pick<FlowEnrollment, "flow" | "had_orders">, step: number, facts: Pick<FlowFacts, "supplyDays">): number | null {
  // Quien ya compró antes recibe solo el recordatorio: el descuento es para quien nunca pidió.
  if (e.flow === "sin_pedido" && e.had_orders) return null;
  const next = flowStep(e.flow, step + 1);
  if (!next) return null;
  // Lo que no se gasta no se repone.
  if (next.key === "recompra" && facts.supplyDays === null) return null;
  return next.step;
}

/** Qué hacer con una persona cuyo turno llegó. Pura. */
export function decideFlow(e: FlowEnrollment, facts: FlowFacts, now: Date): FlowDecision {
  if (facts.optedOut) return { action: "stop", reason: "baja" };
  if (facts.blacklisted) return { action: "stop", reason: "lista_negra" };
  if (e.flow === "sin_pedido") {
    if (facts.orderedSince) return { action: "stop", reason: "pidio" };
    if (!facts.formOpen) return { action: "stop", reason: "formulario_cerrado" };
  } else if (facts.orderDead) {
    return { action: "stop", reason: "pedido_anulado" };
  }

  let step: number | null = e.next_step;
  while (step !== null) {
    const def = flowStep(e.flow, step);
    if (!def) return { action: "finish" };
    // Pidió otra vez: no hace falta proponerle que reponga.
    if (def.key === "recompra" && facts.orderedSince) return { action: "finish" };
    const due = stepDueAt(e, step, facts);
    if (due === null) {
      if (now.getTime() - Date.parse(e.anchor_at) > FLOW_DELIVERY_WAIT_DAYS * 24 * HOUR) return { action: "stop", reason: "sin_entrega" };
      return { action: "wait", step, at: new Date(now.getTime() + 12 * HOUR).toISOString() };
    }
    // «Gracias por tu pedido» no sale si ya lo recibió.
    const pointless = def.key === "gracias" && !!facts.deliveredAt;
    if (!pointless && now.getTime() <= due + def.lateHours * HOUR) {
      // `next_at` puede ir después de `due` por la separación mínima entre dos correos. En los pasos que esperan la
      // entrega es solo cuándo volver a mirar.
      const waitsDelivery = e.flow === "con_pedido" && step > 1;
      const at = step === e.next_step && !waitsDelivery ? Math.max(due, Date.parse(e.next_at)) : due;
      if (now.getTime() >= at) return { action: "send", step };
      return { action: "wait", step, at: new Date(at).toISOString() };
    }
    step = nextStepOf(e, step, facts);
  }
  return { action: "finish" };
}

/** Después de mandar un paso: el que sigue y cuándo volver a mirar; null si era el último. */
export function advanceFlow(e: Pick<FlowEnrollment, "flow" | "anchor_at" | "had_orders">, sentStep: number, facts: FlowFacts, now: Date): { step: number; at: string } | null {
  const step = nextStepOf(e, sentStep, facts);
  if (step === null) return null;
  const due = stepDueAt(e, step, facts);
  const min = now.getTime() + FLOW_MIN_GAP_HOURS * HOUR;
  return { step, at: new Date(due === null ? min : Math.max(due, min)).toISOString() };
}

// --- El enlace con descuento (el contrato con COD Core 0.10.97) ---

const RECOVERY_RE = /#cod-recuperar=([A-Za-z0-9]{32})$/;

/**
 * `<porcentaje>-<vence>-<firma>`: la firma son los primeros 32 caracteres del
 * HMAC-SHA256 con el secreto de los webhooks de la tienda. Solo vale para ese
 * formulario (`clave`), un pedido y hasta `expires` (segundos Unix).
 */
export function discountToken(key: string, percent: number, expires: number, secret: string): string {
  const sig = createHmac("sha256", secret).update(`descuento-correo|${key}|${percent}|${expires}`, "utf8").digest("hex").slice(0, 32);
  return `${percent}-${expires}-${sig}`;
}

/** Añade las marcas del correo (`utm_*`) a un enlace de la tienda, sin tocar lo que va después de `#`. */
export function flowUrl(raw: string, flow: EmailFlow, content: string): string {
  const url = new URL(raw);
  url.searchParams.set("utm_source", "resend");
  url.searchParams.set("utm_medium", "email");
  url.searchParams.set("utm_campaign", `flujo_${flow}`);
  url.searchParams.set("utm_content", content);
  return url.toString();
}

/** El enlace de recuperación de COD Core con las marcas del correo y, si toca, el descuento. Null si no es uno. */
export function recoveryUrl(raw: string | null | undefined, content: string, discount?: { percent: number; expires: number; secret: string }): string | null {
  if (!raw || !/^https:\/\//i.test(raw)) return null;
  const m = RECOVERY_RE.exec(raw);
  if (!m) return null;
  const url = flowUrl(raw, "sin_pedido", content);
  return discount ? `${url}~${discountToken(m[1]!, discount.percent, discount.expires, discount.secret)}` : url;
}

// --- Productos ---

/** Lo que no se gasta: no tiene «cómo empezar» de suplemento ni recompra. */
const DURABLE_RE = /pulsera|collar|anillo|faja|brasier|bividi|polo\b|camiseta|legging|masajeador|cepillo|depiladora|plancha|dispensador|organizador|l[aá]mpara|rodillo|botella/i;

export function isDurableProduct(title: string): boolean {
  return DURABLE_RE.test(title);
}

const SUPPLEMENT_RE = /c[aá]psulas|softgel|gotas|tabletas|gomitas|suplemento|creatin/i;

/** `suplemento`: se toma (lleva la nota de salud). `durable`: no se gasta. `otro`: cremas, champús y lo demás. */
export type FlowProductKind = "suplemento" | "durable" | "otro";

/** Por las categorías de la tienda y, si faltan, por el nombre. */
export function flowProductKind(title: string, categories: readonly string[] = []): FlowProductKind {
  if (isDurableProduct(title)) return "durable";
  if (categories.includes("suplementos") || SUPPLEMENT_RE.test(title)) return "suplemento";
  return "otro";
}

/** Días que dura una unidad cuando no se sabe más: un frasco al mes. */
export const FLOW_DAYS_PER_UNIT = 30;

/** Lo que dura el producto principal de un pedido; null si no se gasta. */
export function supplyDaysOf(title: string, quantity: number): number | null {
  return isDurableProduct(title) ? null : Math.max(1, quantity) * FLOW_DAYS_PER_UNIT;
}

/** Un nombre que cabe en un correo: hasta el primer «–», «·», «(» o «:», sin «SUPER HUMAN» delante. */
export function shortProductName(title: string): string {
  const clean = title.replace(/[™®]/g, "").replace(/\s+/g, " ").trim();
  const noBrand = clean.replace(/^super\s*human\s+/i, "");
  const cut = noBrand.split(/\s[–—·|-]\s|\s*[(:]/)[0]!.trim();
  const name = cut.length >= 4 ? cut : noBrand;
  return name.length > 60 ? `${name.slice(0, 57).trimEnd()}…` : name;
}

/** El primer nombre, si parece uno («MARIA elena» → «Maria»); null si no. */
export function firstName(raw: string | null | undefined): string | null {
  const word = (raw ?? "").trim().split(/\s+/)[0] ?? "";
  if (!/^\p{L}{2,20}$/u.test(word)) return null;
  return word[0]!.toLocaleUpperCase("es-PE") + word.slice(1).toLocaleLowerCase("es-PE");
}

export function soles(n: number): string {
  const s = Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `S/ ${s}`;
}
