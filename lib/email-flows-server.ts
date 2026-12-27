import "server-only";

// Flujos de correo del lado del servidor (MOM §46.8, 0392). El cron llama a
// `runEmailFlows`: inscribe a los nuevos, saca a quien ya pidió y manda lo que
// toca. Cada correo se reserva en `email_flow_sends` ANTES de mandarlo (la llave
// única por inscripción y paso) y sale con `Idempotency-Key`: ni dos pasadas a la
// vez ni un corte de red mandan dos veces lo mismo.
//
// Los registros no llevan correos ni celulares, solo cuentas.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/db";
import { env } from "@/lib/env";
import { setResendContactTopic, resendRequest, type ResendFetch } from "@/lib/resend-client";
import { RESEND_TYPO_DOMAINS } from "@/lib/resend-marketing";
import { resendKeyFor } from "@/lib/resend-marketing-server";
import { loadWooStoreCreds, type WooStoreCreds } from "@/lib/woocommerce-intake";
import { listaNegraMarksAmong } from "@/lib/lista-negra-server";
import { pagoOnlineListedKey, pagoOnlinePhoneKey } from "@/lib/pago-online";
import { flowBrandFor, type FlowBrandConfig } from "@/lib/email-flow-brands";
import { FlowCatalog } from "@/lib/email-flow-products";
import { flowEmail, type FlowEmail, type FlowEmailInput, type FlowPay } from "@/lib/email-flow-templates";
import {
  EMAIL_FLOWS,
  EMAIL_FLOW_STEPS,
  FLOW_DISCOUNT_HOURS,
  FLOW_DISCOUNT_PERCENT,
  advanceFlow,
  decideFlow,
  flowStep,
  flowUrl,
  isEmailFlow,
  recoveryUrl,
  supplyDaysOf,
  withinFlowHours,
  type EmailFlow,
  type FlowEnrollment,
  type FlowFacts,
} from "@/lib/email-flows";

/** Correos por tienda y pasada: con 84 pasadas al día, sobra. */
const BATCH = 60;
/** Una reserva más nueva que esto es de otra pasada que sigue corriendo. */
const CLAIM_FRESH_MS = 10 * 60_000;
/** Resend recuerda la llave 24 horas: después ya no se puede reintentar sin riesgo de repetir. */
const CLAIM_RETRY_MS = 20 * 3600_000;
const HOUR = 3600_000;

export const EMAIL_FLOWS_MIGRATION = "Falta la migración 0392.";

export function isEmailFlowsMigrationMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return ["42P01", "42883", "42703", "PGRST202", "PGRST204", "PGRST205"].includes(error.code ?? "");
}

interface EnrollmentRow extends FlowEnrollment {
  org_id: string;
  store_id: string;
  source_key: string;
  email: string;
  phone: string | null;
  name: string | null;
  opt_out_token: string;
}

interface FormProduct {
  nombre?: string;
  precio?: number | string;
  cantidad?: number | string;
  producto_id?: number | string;
}

interface FormRow {
  draft_order_gid: string;
  status: string;
  total_amount: number | string | null;
  raw: { body?: { recuperacion?: string; productos?: FormProduct[] } } | null;
}

interface OrderRow {
  id: string;
  name: string | null;
  customer_phone: string | null;
  cancelled_at: string | null;
  line_items: { title?: string | null; quantity?: number | null; product_id?: string | null }[] | null;
}

interface MasterRow {
  order_id: string;
  general_status: string | null;
  delivered_at: string | null;
  coverage: string | null;
  financial_status: string | null;
  payment_gateway: string | null;
  web_advance_amount: number | string | null;
  order_total: number | string | null;
}

export interface EmailFlowStoreReport {
  storeId: string;
  enrolled: Record<EmailFlow, number>;
  stopped: number;
  sent: number;
  failed: number;
  waiting: number;
  /** Los que habría mandado (con `?dry=1`). */
  wouldSend?: number;
  skipped?: "sin_marca" | "sin_clave" | "tope_del_dia";
  error?: string;
}

export interface EmailFlowsReport {
  ok: boolean;
  off?: "apagados" | "fuera_de_hora" | "sin_migracion";
  stores: EmailFlowStoreReport[];
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** Cuánto paga al recibir, según lo que ya sabe el Master. */
export function flowPayOf(m: Pick<MasterRow, "coverage" | "financial_status" | "payment_gateway" | "web_advance_amount" | "order_total">): FlowPay | null {
  const total = num(m.order_total);
  if (!total || total <= 0) return null;
  if (m.financial_status === "paid") return { kind: "pagado" };
  const advance = num(m.web_advance_amount) ?? 0;
  if (advance > 0) return advance >= total ? { kind: "pagado" } : { kind: "resto", amount: Math.round((total - advance) * 100) / 100 };
  // Contra entrega de verdad: con cobertura y elegido como tal. Lo demás se coordina.
  if (m.payment_gateway === "cod" && (m.coverage === "lima" || m.coverage === "provincia_cod")) return { kind: "contra_entrega", amount: total };
  return { kind: "coordinar", amount: total };
}

export async function runEmailFlows(opts: { now?: Date; dry?: boolean; admin?: SupabaseClient; fetchImpl?: ResendFetch } = {}): Promise<EmailFlowsReport> {
  const now = opts.now ?? new Date();
  const admin = opts.admin ?? createAdminSupabase();
  const { data, error } = await admin.from("email_flow_settings").select("store_id, flow, org_id").eq("enabled", true);
  if (isEmailFlowsMigrationMissing(error)) return { ok: true, off: "sin_migracion", stores: [] };
  if (error) throw new Error(`No se leyó qué flujos están encendidos: ${error.message}`);
  const rows = (data ?? []) as { store_id: string; flow: EmailFlow; org_id: string }[];
  if (!rows.length) return { ok: true, off: "apagados", stores: [] };
  if (!withinFlowHours(now)) return { ok: true, off: "fuera_de_hora", stores: [] };

  const stores = new Map<string, { orgId: string; flows: EmailFlow[] }>();
  for (const r of rows) {
    const s = stores.get(r.store_id) ?? { orgId: r.org_id, flows: [] };
    s.flows.push(r.flow);
    stores.set(r.store_id, s);
  }
  const reports: EmailFlowStoreReport[] = [];
  for (const [storeId, s] of stores) {
    const report: EmailFlowStoreReport = { storeId, enrolled: { sin_pedido: 0, con_pedido: 0 }, stopped: 0, sent: 0, failed: 0, waiting: 0 };
    reports.push(report);
    try {
      await runStore(admin, storeId, s.orgId, s.flows, now, report, { dry: !!opts.dry, fetchImpl: opts.fetchImpl ?? fetch });
    } catch (e) {
      report.error = e instanceof Error ? e.message : String(e);
    }
  }
  return { ok: reports.every((r) => !r.error), stores: reports };
}

async function runStore(
  admin: SupabaseClient,
  storeId: string,
  orgId: string,
  flows: EmailFlow[],
  now: Date,
  report: EmailFlowStoreReport,
  opts: { dry: boolean; fetchImpl: ResendFetch },
): Promise<void> {
  const { creds, error: credsError } = await loadWooStoreCreds(admin, storeId);
  if (credsError) throw new Error(`No se leyó la tienda: ${credsError}`);
  const brand = flowBrandFor(creds?.siteUrl, env.siteUrl());
  if (!brand) {
    report.skipped = "sin_marca";
    return;
  }
  // En seco no se escribe nada: ni se inscribe a los nuevos.
  if (!opts.dry) {
    const tick = await admin.rpc("email_flow_tick", { p_store: storeId, p_exclude_domains: [...RESEND_TYPO_DOMAINS] });
    if (tick.error) throw new Error(`No se inscribió a los nuevos: ${tick.error.message}`);
    const t = (tick.data ?? {}) as { sin_pedido?: number; con_pedido?: number; detenidos?: number };
    report.enrolled = { sin_pedido: t.sin_pedido ?? 0, con_pedido: t.con_pedido ?? 0 };
    report.stopped = t.detenidos ?? 0;
  }

  const { data: dueRows, error: dueError } = await admin
    .from("email_flow_enrollments")
    .select("id, org_id, store_id, flow, source_key, email, phone, name, anchor_at, had_orders, next_step, next_at, opt_out_token")
    .eq("store_id", storeId)
    .eq("status", "activo")
    .in("flow", flows)
    .lte("next_at", now.toISOString())
    // «Sin pedido» primero: es el que caduca antes si el tope del día se llena.
    .order("flow", { ascending: false })
    .order("next_at", { ascending: true })
    .limit(BATCH);
  if (dueError) throw new Error(`No se leyó a quién le toca: ${dueError.message}`);
  const due = (dueRows ?? []) as EnrollmentRow[];
  if (!due.length) return;

  const [key, settings, usedRes] = await Promise.all([
    resendKeyFor(admin, orgId),
    admin.from("resend_settings").select("topics, flow_daily_cap").eq("org_id", orgId).maybeSingle(),
    admin
      .from("email_flow_sends")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .in("status", ["reservado", "enviado"])
      .gte("created_at", new Date(now.getTime() - 24 * HOUR).toISOString()),
  ]);
  if (!key) {
    report.skipped = "sin_clave";
    return;
  }
  if (settings.error || usedRes.error) throw new Error("No se leyó el tope de correos del día.");
  const cfg = (settings.data ?? {}) as { topics?: Record<string, string> | null; flow_daily_cap?: number | null };
  const topicId = cfg.topics?.[storeId] ?? null;
  let left = (cfg.flow_daily_cap ?? 90) - (usedRes.count ?? 0);

  const ctx = await loadContext(admin, orgId, storeId, due);
  const catalog = new FlowCatalog(brand, creds, opts.fetchImpl);

  for (const e of due) {
    const facts = ctx.facts(e);
    const decision = decideFlow(e, facts, now);
    if (decision.action === "stop") {
      if (!opts.dry) await patchEnrollment(admin, e.id, { status: "detenido", stop_reason: decision.reason });
      report.stopped += 1;
      continue;
    }
    if (decision.action === "finish") {
      if (!opts.dry) await patchEnrollment(admin, e.id, { status: "terminado" });
      continue;
    }
    if (decision.action === "wait") {
      if (!opts.dry) await patchEnrollment(admin, e.id, { next_step: decision.step, next_at: decision.at });
      report.waiting += 1;
      continue;
    }
    if (left <= 0) {
      report.skipped = "tope_del_dia";
      continue;
    }
    if (opts.dry) {
      report.wouldSend = (report.wouldSend ?? 0) + 1;
      left -= 1;
      continue;
    }

    const claim = await claimStep(admin, e, decision.step, now);
    if (claim.state === "busy") continue;
    if (claim.state === "done") {
      await advance(admin, e, decision.step, facts, now);
      continue;
    }
    let email: FlowEmail | null;
    try {
      email = await buildFlowEmail({ brand, creds, catalog, enrollment: e, step: decision.step, claimedAt: claim.claimedAt, form: ctx.form(e), order: ctx.order(e) });
    } catch (err) {
      // La tienda no contestó: se suelta la reserva y se intenta en la próxima pasada.
      await admin.from("email_flow_sends").delete().eq("id", claim.id);
      throw err;
    }
    if (!email) {
      // No hay con qué armarlo (el producto ya no está): se salta este paso.
      await patchSend(admin, claim.id, { status: "fallido", error: "sin_datos" });
      report.failed += 1;
      await advance(admin, e, decision.step, facts, now);
      continue;
    }
    const res = await resendRequest<{ id?: string }>(
      key,
      "/emails",
      {
        json: sendPayload(brand, e, email, { topicId, step: decision.step }),
        idempotencyKey: `flow-${e.id}-${decision.step}`,
      },
      opts.fetchImpl,
    );
    // 409: Resend ya aceptó un correo con esta llave.
    if (res.ok || res.error.status === 409) {
      await patchSend(admin, claim.id, { status: "enviado", resend_id: res.ok ? res.data?.id ?? null : null, sent_at: now.toISOString(), error: null });
      await advance(admin, e, decision.step, facts, now);
      report.sent += 1;
      left -= 1;
      continue;
    }
    const code = `${res.error.status ?? "red"} ${res.error.name ?? ""}`.trim();
    // El rechazo es de esta dirección. Uno del remitente, del tema o de la clave es de la cuenta: va abajo, y no gasta a nadie.
    if ((res.error.status === 422 || res.error.status === 400) && /[`'"]to[`'"]|recipient|email address/i.test(res.error.message ?? "")) {
      await patchSend(admin, claim.id, { status: "fallido", error: code });
      await patchEnrollment(admin, e.id, { status: "detenido", stop_reason: "correo_rechazado" });
      report.failed += 1;
      continue;
    }
    if (res.error.status === null || res.error.status >= 500) {
      // No se sabe si salió: queda reservado y se reintenta con la misma llave.
      await patchSend(admin, claim.id, { error: code });
      report.failed += 1;
      continue;
    }
    // La cuenta: sin cupo (429), la clave no sirve (401, 403) o algo mal configurado (422). No salió: se suelta y se corta la pasada.
    await admin.from("email_flow_sends").delete().eq("id", claim.id);
    throw new Error(`Resend no acepta más correos por ahora (${code})`);
  }
}

function sendPayload(brand: FlowBrandConfig, e: Pick<EnrollmentRow, "email" | "flow" | "opt_out_token">, email: FlowEmail, extra: { topicId: string | null; step: number }) {
  const site = env.siteUrl();
  return {
    from: brand.from,
    to: [e.email],
    reply_to: brand.replyTo,
    subject: email.subject,
    html: email.html,
    text: email.text,
    // La baja que se hizo desde una campaña también corta los flujos.
    ...(extra.topicId ? { topic_id: extra.topicId } : {}),
    headers: {
      "List-Unsubscribe": `<${site}/api/correo/baja/${e.opt_out_token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    tags: [
      { name: "flujo", value: e.flow },
      { name: "paso", value: String(extra.step) },
    ],
  };
}

async function patchEnrollment(admin: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await admin
    .from("email_flow_enrollments")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "activo");
  if (error) throw new Error(`No se guardó el avance: ${error.message}`);
}

async function patchSend(admin: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await admin.from("email_flow_sends").update(patch).eq("id", id);
  if (error) throw new Error(`No se guardó el envío: ${error.message}`);
}

async function advance(admin: SupabaseClient, e: EnrollmentRow, step: number, facts: FlowFacts, now: Date): Promise<void> {
  const next = advanceFlow(e, step, facts, now);
  await patchEnrollment(admin, e.id, next ? { next_step: next.step, next_at: next.at } : { status: "terminado" });
}

type Claim = { state: "mine"; id: string; claimedAt: Date } | { state: "busy" } | { state: "done" };

/** Reserva el paso. Si ya hay una reserva, dice si se puede reintentar. */
async function claimStep(admin: SupabaseClient, e: EnrollmentRow, step: number, now: Date): Promise<Claim> {
  const row = { enrollment_id: e.id, org_id: e.org_id, store_id: e.store_id, flow: e.flow, step, created_at: now.toISOString() };
  const ins = await admin.from("email_flow_sends").insert(row).select("id").single();
  if (!ins.error) return { state: "mine", id: (ins.data as { id: string }).id, claimedAt: now };
  if (ins.error.code !== "23505") throw new Error(`No se reservó el correo: ${ins.error.message}`);
  const { data, error } = await admin.from("email_flow_sends").select("id, status, created_at").eq("enrollment_id", e.id).eq("step", step).maybeSingle();
  if (error) throw new Error(`No se leyó la reserva: ${error.message}`);
  if (!data) return { state: "busy" };
  const prev = data as { id: string; status: string; created_at: string };
  if (prev.status !== "reservado") return { state: "done" };
  const age = now.getTime() - Date.parse(prev.created_at);
  if (age < CLAIM_FRESH_MS) return { state: "busy" };
  if (age > CLAIM_RETRY_MS) {
    await patchSend(admin, prev.id, { status: "fallido", error: "sin_confirmar" });
    return { state: "done" };
  }
  return { state: "mine", id: prev.id, claimedAt: new Date(prev.created_at) };
}

interface FlowContext {
  facts(e: EnrollmentRow): FlowFacts;
  form(e: EnrollmentRow): FormRow | null;
  order(e: EnrollmentRow): { order: OrderRow; master: MasterRow | null } | null;
}

/** Todo lo que se mira antes de mandar, leído en este momento y de una vez para la tanda. */
async function loadContext(admin: SupabaseClient, orgId: string, storeId: string, due: EnrollmentRow[]): Promise<FlowContext> {
  const phones = [...new Set(due.map((e) => e.phone).filter((p): p is string => !!p))];
  const emails = [...new Set(due.map((e) => e.email))];
  const forms = due.filter((e) => e.flow === "sin_pedido").map((e) => e.source_key);
  const orderIds = due.filter((e) => e.flow === "con_pedido").map((e) => e.source_key);
  const oldest = Math.min(...due.map((e) => Date.parse(e.anchor_at))) - 24 * HOUR;
  const none = Promise.resolve({ data: [] as unknown[], error: null });

  const [optEmails, optPhones, optLeads, formRows, orderRows, masterRows, newer, marks] = await Promise.all([
    admin.from("email_opt_outs").select("email").eq("store_id", storeId).in("email", emails),
    phones.length ? admin.from("contact_opt_outs").select("phone").eq("store_id", storeId).in("phone", phones) : none,
    phones.length ? admin.from("leads").select("phone").eq("store_id", storeId).in("phone", phones).not("contact_opt_out_at", "is", null) : none,
    forms.length ? admin.from("draft_orders").select("draft_order_gid, status, total_amount, raw").eq("store_id", storeId).in("draft_order_gid", forms) : none,
    orderIds.length ? admin.from("orders").select("id, name, customer_phone, cancelled_at, line_items").in("id", orderIds) : none,
    orderIds.length
      ? admin
          .from("order_master")
          .select("order_id, general_status, delivered_at, coverage, financial_status, payment_gateway, web_advance_amount, order_total")
          .in("order_id", orderIds)
      : none,
    phones.length
      ? admin
          .from("orders")
          .select("id, customer_phone, created_at")
          .eq("store_id", storeId)
          .in("customer_phone", phones)
          .gte("created_at", new Date(oldest).toISOString())
          .limit(1000)
      : none,
    listaNegraMarksAmong(admin, [orgId], phones),
  ]);
  for (const [what, r] of [
    ["las bajas de correo", optEmails],
    ["las bajas de WhatsApp", optPhones],
    ["las bajas de Leads", optLeads],
    ["los formularios", formRows],
    ["los pedidos", orderRows],
    ["el Master", masterRows],
    ["los pedidos nuevos", newer],
  ] as const) {
    // Sin una de estas lecturas no se sabe a quién NO mandarle: no se manda a nadie.
    if (r.error) throw new Error(`No se leyeron ${what}: ${r.error.message}`);
  }
  const offEmails = new Set((optEmails.data as { email: string }[]).map((r) => r.email));
  const offPhones = new Set([...(optPhones.data as { phone: string }[]), ...(optLeads.data as { phone: string }[])].map((r) => r.phone));
  const formByGid = new Map((formRows.data as FormRow[]).map((r) => [r.draft_order_gid, r]));
  const orderById = new Map((orderRows.data as OrderRow[]).map((r) => [r.id, r]));
  const masterById = new Map((masterRows.data as MasterRow[]).map((r) => [r.order_id, r]));
  const ordersByPhone = new Map<string, { id: string; at: number }[]>();
  for (const o of newer.data as { id: string; customer_phone: string; created_at: string }[]) {
    const list = ordersByPhone.get(o.customer_phone) ?? [];
    list.push({ id: o.id, at: Date.parse(o.created_at) });
    ordersByPhone.set(o.customer_phone, list);
  }

  return {
    form: (e) => formByGid.get(e.source_key) ?? null,
    order: (e) => {
      const order = orderById.get(e.source_key);
      return order ? { order, master: masterById.get(e.source_key) ?? null } : null;
    },
    facts(e) {
      const anchor = Date.parse(e.anchor_at);
      const own = e.phone ? ordersByPhone.get(e.phone) ?? [] : [];
      const phone9 = pagoOnlinePhoneKey(e.phone);
      const base: FlowFacts = {
        optedOut: offEmails.has(e.email) || (!!e.phone && offPhones.has(e.phone)),
        blacklisted: !!phone9 && marks.has(pagoOnlineListedKey(orgId, phone9)),
      };
      if (e.flow === "sin_pedido") {
        return { ...base, formOpen: formByGid.get(e.source_key)?.status === "open", orderedSince: own.some((o) => o.at >= anchor - 24 * HOUR) };
      }
      const order = orderById.get(e.source_key);
      const master = masterById.get(e.source_key);
      const main = mainLine(order);
      return {
        ...base,
        orderDead: !order || !!order.cancelled_at || master?.general_status === "anulado" || master?.general_status === "devuelto",
        orderedSince: own.some((o) => o.id !== e.source_key && o.at > anchor),
        deliveredAt: master?.general_status === "entregado" ? master.delivered_at : null,
        supplyDays: main ? supplyDaysOf(main.title, main.quantity) : null,
      };
    },
  };
}

/** El producto principal de un pedido: el de más unidades; con empate, el primero. */
function mainLine(order: OrderRow | undefined): { id: string | null; title: string; quantity: number } | null {
  const lines = (order?.line_items ?? []).filter((l) => (l.quantity ?? 0) > 0 && l.title);
  if (!lines.length) return null;
  const top = lines.reduce((a, b) => ((b.quantity ?? 0) > (a.quantity ?? 0) ? b : a));
  return { id: top.product_id ?? null, title: top.title!, quantity: top.quantity ?? 1 };
}

/** Arma el correo de un paso; null si falta lo que ese correo necesita. */
async function buildFlowEmail(input: {
  brand: FlowBrandConfig;
  creds: WooStoreCreds | null;
  catalog: FlowCatalog;
  enrollment: EnrollmentRow;
  step: number;
  claimedAt: Date;
  form: FormRow | null;
  order: { order: OrderRow; master: MasterRow | null } | null;
}): Promise<FlowEmail | null> {
  const { brand, creds, catalog, enrollment: e, form, order } = input;
  const def = flowStep(e.flow, input.step);
  if (!def) return null;
  const content = `paso${input.step}`;
  const base = {
    brand,
    key: def.key,
    name: e.name,
    unsubscribeUrl: `${env.siteUrl()}/correo/baja/${e.opt_out_token}`,
    discount: null,
    order: null,
    cards: [],
    others: 0,
    quantity: 1,
    total: null,
  } satisfies Partial<FlowEmailInput>;

  if (e.flow === "sin_pedido") {
    if (def.key === "mas_pedidos") {
      const cards = await catalog.toFlowProducts((await catalog.bestSellers()).slice(0, 4), e.flow, content);
      const packs = cards.filter((c) => c.pack).slice(0, 3);
      if (packs.length < 2) return null;
      return flowEmail({ ...base, product: null, ctaUrl: flowUrl(`${brand.siteUrl}/`, e.flow, content), cards: packs });
    }
    const lines = (form?.raw?.body?.productos ?? []).map((p) => ({ id: String(p.producto_id ?? ""), quantity: Math.max(1, num(p.cantidad) ?? 1) }));
    const main = lines.length ? lines.reduce((a, b) => (b.quantity > a.quantity ? b : a)) : null;
    let discount: { percent: number; expiresAt: Date } | null = null;
    let token: { percent: number; expires: number; secret: string } | undefined;
    if (def.key === "descuento") {
      // Sin el secreto de la tienda el descuento no se puede firmar: no se promete.
      if (!creds?.webhookSecret) return null;
      const expires = Math.floor(input.claimedAt.getTime() / 1000) + FLOW_DISCOUNT_HOURS * 3600;
      discount = { percent: FLOW_DISCOUNT_PERCENT, expiresAt: new Date(expires * 1000) };
      token = { percent: FLOW_DISCOUNT_PERCENT, expires, secret: creds.webhookSecret };
    }
    const ctaUrl = recoveryUrl(form?.raw?.body?.recuperacion, content, token);
    if (!ctaUrl) return null;
    const found = main ? await catalog.products([main.id]) : [];
    // Agotado: no se le pide que termine un pedido que no se puede enviar.
    if (found[0] && !found[0].inStock) return null;
    const [product] = await catalog.toFlowProducts(found, e.flow, content);
    return flowEmail({
      ...base,
      product: product ?? null,
      quantity: main?.quantity ?? 1,
      others: Math.max(0, lines.length - 1),
      total: num(form?.total_amount),
      ctaUrl,
      discount,
    });
  }

  if (!order) return null;
  const main = mainLine(order.order);
  if (!main) return null;
  const found = main.id ? await catalog.products([main.id]) : [];
  const [product] = await catalog.toFlowProducts(found, e.flow, content);
  const number = order.order.name ?? "";
  const home = flowUrl(`${brand.siteUrl}/`, e.flow, content);
  if (def.key === "gracias") {
    const pay = order.master ? flowPayOf(order.master) : null;
    if (!pay) return null;
    const lines = (order.order.line_items ?? []).filter((l) => l.title && (l.quantity ?? 0) > 0).map((l) => ({ title: l.title!, quantity: l.quantity ?? 1 }));
    return flowEmail({ ...base, product: product ?? null, quantity: main.quantity, ctaUrl: product?.url ?? home, order: { number, lines, pay } });
  }
  if (!product) return null;
  if (def.key === "complemento") {
    const cards = await catalog.toFlowProducts(await catalog.complements(product.id, 2), e.flow, content);
    return cards.length ? flowEmail({ ...base, product, ctaUrl: cards[0]!.url, cards }) : null;
  }
  if (def.key === "recompra" && !found[0]!.inStock) return null;
  return flowEmail({ ...base, product, quantity: main.quantity, ctaUrl: product.url, order: { number, lines: [], pay: { kind: "pagado" } } });
}

// --- La baja ---

export type OptOutLookup = { brand: string; storeId: string; done: boolean } | null;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function enrollmentByToken(admin: SupabaseClient, token: string) {
  if (!UUID_RE.test(token)) return null;
  const { data, error } = await admin.from("email_flow_enrollments").select("org_id, store_id, email").eq("opt_out_token", token).maybeSingle();
  if (error && !isEmailFlowsMigrationMissing(error)) throw new Error(error.message);
  return (data ?? null) as { org_id: string; store_id: string; email: string } | null;
}

/** De qué marca es el enlace de baja, y si ya se dio de baja. No cambia nada. */
export async function lookupEmailOptOut(token: string, admin: SupabaseClient = createAdminSupabase()): Promise<OptOutLookup> {
  const row = await enrollmentByToken(admin, token);
  if (!row) return null;
  const [{ data: store }, { data: off }] = await Promise.all([
    admin.from("stores").select("name").eq("id", row.store_id).maybeSingle(),
    admin.from("email_opt_outs").select("email").eq("store_id", row.store_id).eq("email", row.email).maybeSingle(),
  ]);
  const { creds } = await loadWooStoreCreds(admin, row.store_id);
  const brand = flowBrandFor(creds?.siteUrl, env.siteUrl())?.name ?? (store as { name?: string } | null)?.name ?? "la tienda";
  return { brand, storeId: row.store_id, done: !!off };
}

/** Da de baja el correo de ese enlace: sale de los flujos y, si está en Resend, también de las campañas. */
export async function emailOptOut(token: string, opts: { admin?: SupabaseClient; fetchImpl?: ResendFetch } = {}): Promise<boolean> {
  const admin = opts.admin ?? createAdminSupabase();
  const row = await enrollmentByToken(admin, token);
  if (!row) return false;
  const { error } = await admin.from("email_opt_outs").upsert({ store_id: row.store_id, email: row.email, source: "correo" }, { onConflict: "store_id,email", ignoreDuplicates: true });
  if (error) throw new Error(`No se guardó la baja: ${error.message}`);
  await admin
    .from("email_flow_enrollments")
    .update({ status: "detenido", stop_reason: "baja", updated_at: new Date().toISOString() })
    .eq("store_id", row.store_id)
    .eq("email", row.email)
    .eq("status", "activo");
  try {
    const [key, { data }] = await Promise.all([resendKeyFor(admin, row.org_id), admin.from("resend_settings").select("topics").eq("org_id", row.org_id).maybeSingle()]);
    const topicId = (data as { topics?: Record<string, string> | null } | null)?.topics?.[row.store_id];
    if (key && topicId) await setResendContactTopic(key, row.email, topicId, "opt_out", opts.fetchImpl);
  } catch (e) {
    // La baja ya quedó en Kapta; Resend se corrige solo al no volver a subir ese correo.
    console.warn("[email-flows] la baja no llegó a Resend", e instanceof Error ? e.message : e);
  }
  return true;
}

// --- La pantalla ---

export interface EmailFlowView {
  flow: EmailFlow;
  enabled: boolean;
  enabledAt: string | null;
  active: number;
  ordered: number;
  sentByStep: Record<number, number>;
}

export interface EmailFlowStoreView {
  storeId: string;
  storeName: string;
  orgId: string;
  brand: string;
  from: string;
  hasKey: boolean;
  dailyCap: number;
  /** La tienda ya dice quién aceptó ofertas (COD Core 0.10.97). Sin eso «sin pedido» no se enciende. */
  formsSayConsent: boolean;
  flows: EmailFlowView[];
}

export async function loadEmailFlows(
  admin: SupabaseClient,
  stores: readonly { id: string; name: string; org_id: string }[],
): Promise<{ migrationMissing: boolean; stores: EmailFlowStoreView[] }> {
  const orgIds = [...new Set(stores.map((s) => s.org_id))];
  if (!stores.length) return { migrationMissing: false, stores: [] };
  const [settingsRes, capRes, statsRes, brands] = await Promise.all([
    admin.from("email_flow_settings").select("store_id, flow, enabled, enabled_at").in("store_id", stores.map((s) => s.id)),
    admin.from("resend_settings").select("org_id, api_key_enc, flow_daily_cap").in("org_id", orgIds),
    Promise.all(orgIds.map((id) => admin.rpc("email_flow_stats", { p_org: id }))),
    Promise.all(stores.map(async (s) => flowBrandFor((await loadWooStoreCreds(admin, s.id)).creds?.siteUrl, env.siteUrl()))),
  ]);
  if ([settingsRes.error, capRes.error, ...statsRes.map((r) => r.error)].some(isEmailFlowsMigrationMissing)) return { migrationMissing: true, stores: [] };
  const settings = (settingsRes.data ?? []) as { store_id: string; flow: EmailFlow; enabled: boolean; enabled_at: string | null }[];
  const caps = new Map(((capRes.data ?? []) as { org_id: string; api_key_enc: string | null; flow_daily_cap: number }[]).map((r) => [r.org_id, r]));
  const stats = statsRes.flatMap((r) => (r.data ?? []) as { store_id: string; flow: EmailFlow; step: number; sent: number; active: number; ordered: number }[]);
  const withBrand = stores.map((s, i) => ({ s, brand: brands[i] })).filter((x): x is { s: (typeof stores)[number]; brand: FlowBrandConfig } => !!x.brand);
  const consent = await Promise.all(withBrand.map(({ s }) => formsSayConsent(admin, s.id)));
  return {
    migrationMissing: false,
    stores: withBrand.map(({ s, brand }, i) => ({
      storeId: s.id,
      storeName: s.name,
      orgId: s.org_id,
      brand: brand.name,
      from: brand.from,
      hasKey: !!caps.get(s.org_id)?.api_key_enc,
      dailyCap: caps.get(s.org_id)?.flow_daily_cap ?? 90,
      formsSayConsent: consent[i]!,
      flows: EMAIL_FLOWS.map((flow) => {
        const row = settings.find((x) => x.store_id === s.id && x.flow === flow);
        const mine = stats.filter((x) => x.store_id === s.id && x.flow === flow);
        const total = mine.find((x) => x.step === 0);
        return {
          flow,
          enabled: !!row?.enabled,
          enabledAt: row?.enabled ? row.enabled_at : null,
          active: Number(total?.active ?? 0),
          ordered: Number(total?.ordered ?? 0),
          sentByStep: Object.fromEntries(EMAIL_FLOW_STEPS[flow].map((st) => [st.step, Number(mine.find((x) => x.step === st.step)?.sent ?? 0)])),
        };
      }),
    })),
  };
}

/** ¿Algún formulario de la última semana dice si la persona aceptó ofertas? */
export async function formsSayConsent(admin: SupabaseClient, storeId: string): Promise<boolean> {
  const { data } = await admin
    .from("draft_orders")
    .select("id")
    .eq("store_id", storeId)
    .eq("platform", "woocommerce")
    .gte("updated_at", new Date(Date.now() - 7 * 24 * HOUR).toISOString())
    .not("raw->body->cliente->suscripcion", "is", null)
    .limit(1);
  return !!data?.length;
}

/** Un correo de muestra: productos reales de la tienda, persona y pedido inventados. */
export async function sampleFlowEmail(admin: SupabaseClient, storeId: string, flow: EmailFlow, step: number, fetchImpl: ResendFetch = fetch): Promise<{ email: FlowEmail; brand: FlowBrandConfig } | null> {
  const def = flowStep(flow, step);
  if (!def || !isEmailFlow(flow)) return null;
  const { creds } = await loadWooStoreCreds(admin, storeId);
  const brand = flowBrandFor(creds?.siteUrl, env.siteUrl());
  if (!brand) return null;
  const catalog = new FlowCatalog(brand, creds, fetchImpl);
  const content = `paso${step}`;
  const best = await catalog.toFlowProducts((await catalog.bestSellers()).slice(0, 4), flow, content);
  const product = best[0] ?? null;
  const cards =
    def.key === "mas_pedidos" ? best.filter((c) => c.pack).slice(0, 3) : def.key === "complemento" && product ? await catalog.toFlowProducts(await catalog.complements(product.id, 2), flow, content) : [];
  const total = product?.price ? product.price * (product.pack ? 2 : 1) : 149;
  const quantity = product?.pack ? 3 : 1;
  return {
    brand,
    email: flowEmail({
      brand,
      key: def.key,
      name: "María",
      unsubscribeUrl: `${env.siteUrl()}/correo/baja/prueba`,
      product,
      quantity,
      others: 0,
      total,
      ctaUrl: product && def.key !== "mas_pedidos" ? product.url : flowUrl(`${brand.siteUrl}/`, flow, content),
      discount: def.key === "descuento" ? { percent: FLOW_DISCOUNT_PERCENT, expiresAt: new Date(Date.now() + FLOW_DISCOUNT_HOURS * HOUR) } : null,
      order: flow === "con_pedido" ? { number: "#KP000000", lines: product ? [{ title: product.title, quantity }] : [], pay: { kind: "contra_entrega", amount: total } } : null,
      cards,
    }),
  };
}

export async function sendFlowSample(admin: SupabaseClient, input: { orgId: string; storeId: string; flow: EmailFlow; step: number; to: string }, fetchImpl: ResendFetch = fetch): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = await resendKeyFor(admin, input.orgId);
  if (!key) return { ok: false, error: "Primero guarda la clave de Resend." };
  const sample = await sampleFlowEmail(admin, input.storeId, input.flow, input.step, fetchImpl);
  if (!sample) return { ok: false, error: "Esa tienda todavía no tiene flujos de correo." };
  const res = await resendRequest(
    key,
    "/emails",
    { json: { from: sample.brand.from, to: [input.to], reply_to: sample.brand.replyTo, subject: `[Prueba] ${sample.email.subject}`, html: sample.email.html, text: sample.email.text } },
    fetchImpl,
  );
  return res.ok ? { ok: true } : { ok: false, error: `Resend no lo mandó (${res.error.status ?? "red"} ${res.error.name ?? ""})`.replace(" )", ")") };
}
