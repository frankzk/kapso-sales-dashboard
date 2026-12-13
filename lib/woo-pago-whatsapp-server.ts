import "server-only";

// «Pago por WhatsApp» con el pago validado → «Procesando» en WooCommerce (owner, 13-12-2026, MOM §38.20). Lo corre el
// cron /api/cron/woo-pago-whatsapp cada 10 minutos: el pago se valida por muchos caminos (Validar pagos, link de Flow,
// Yape, comprobante por WhatsApp) y una pasada los cubre a todos sin tocar ninguno.
//
// EL ORDEN, por pedido: 1) el Master dice que el primer pago está validado; 2) se RELEE el pedido en WooCommerce: solo
// se pasa desde «Por confirmar» (`cod-pending`), nunca uno anulado allí aunque Kapta todavía no lo sepa; 3) `PUT
// {status: "processing"}` con su tope; sin respuesta clara, se relee para saber cómo quedó; 4) solo si quedó en
// «Procesando», el hecho de la Actividad (`woo_processing_kapta`, una vez por pedido: `operation_id` fijo) y la fila
// local por el camino de la entrada. Un pedido que ya estaba en «Procesando» se anota igual, para no volver a mirarlo.
//
// NUNCA OTRO ESTADO: solo `processing`, y solo desde `cod-pending`. La línea de log lleva ids, estados y tipos de
// fallo: nunca datos de la clienta ni claves.

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { applyWooOrderResponse } from "@/lib/ingest";
import { parseWooOrderId } from "@/lib/order-admin-url";
import { WooError, fetchWooOrder, wooGmt, wooRequest, type WooOrder } from "@/lib/woocommerce";
import { hasWooApiCredentials, loadWooStoreCreds, withWooAuthFallback, wooClientOpts, type WooStoreCreds } from "@/lib/woocommerce-intake";
import { WOO_SALE_TIMEOUTS } from "@/lib/woocommerce-orders";
import {
  PAGO_WHATSAPP_BATCH,
  PAGO_WHATSAPP_FROM_STATUS,
  PAGO_WHATSAPP_LOOKBACK_DAYS,
  PAGO_WHATSAPP_PAID_STATES,
  WOO_DONE_STATUSES,
  WOO_PROCESSING_KIND,
  WOO_PROCESSING_SOURCE,
  pagoWhatsappAction,
  wooProcessingNote,
  wooStatusOf,
} from "@/lib/woo-pago-whatsapp";

/** Los topes de «Generar pedido» (MOM §38.12): el PUT de estado y la relectura. */
const TIMEOUTS = { update: WOO_SALE_TIMEOUTS.update, reread: WOO_SALE_TIMEOUTS.cleanup } as const;
const ID_BATCH = 200;

/** La clave del hecho: una por pedido, así dos pasadas a la vez no escriben dos (índice de la 0122). */
export function wooProcessingOperationId(orderId: string): string {
  const hex = createHash("sha256").update(`woo-pago-whatsapp-processing|${orderId}`, "utf8").digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface PagoWhatsappReport {
  ok: boolean;
  dry: boolean;
  /** Pedidos con la marca y el primer pago validado que se miraron. */
  candidates: number;
  /** Pasados a «Procesando» en esta pasada. */
  processed: number;
  /** Ya estaban en «Procesando» o «Completado» en WooCommerce: solo se anotaron. */
  already: number;
  /** En otro estado en WooCommerce (anulado, por ejemplo): no se tocaron. */
  skipped: number;
  /** No se pudieron pasar (WooCommerce no contestó, sin claves…): la siguiente pasada lo reintenta. */
  failed: number;
  /** En modo prueba, los que se pasarían. */
  wouldProcess?: string[];
  error?: string;
}

interface Candidate {
  orderId: string;
  storeId: string;
  name: string | null;
  shopifyOrderId: string;
  paymentState: string | null;
}

const log = (event: string, data: Record<string, unknown>) => {
  const line = `[woo-pago-whatsapp] ${JSON.stringify({ event, ...data })}`;
  if (event.endsWith("failed") || event.endsWith("error")) console.error(line);
  else console.info(line);
};

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** ¿Pudo haberse aplicado el PUT aunque falló? Sin respuesta, respuesta rota o un 502/503/504 de un proxy. */
function mayHaveApplied(e: unknown): boolean {
  if (!(e instanceof WooError)) return true;
  if (e.kind === "tiempo" || e.kind === "red" || e.kind === "respuesta_invalida") return true;
  return e.status != null && [502, 503, 504].includes(e.status);
}

/** Los pedidos con la marca, el primer pago validado y sin el hecho todavía. Lanza si no se pudo leer. */
async function loadCandidates(admin: SupabaseClient, now: Date, storeId?: string): Promise<{ list: Candidate[]; status: Map<string, unknown> }> {
  const since = new Date(now.getTime() - PAGO_WHATSAPP_LOOKBACK_DAYS * 86_400_000).toISOString();
  let q = admin
    .from("order_master")
    .select("order_id,store_id,payment_state")
    .like("shopify_order_id", "wc-%")
    .in("payment_state", PAGO_WHATSAPP_PAID_STATES as string[])
    .gte("order_created_at", since)
    .limit(2000);
  if (storeId) q = q.eq("store_id", storeId);
  const { data: masters, error } = await q;
  if (error) throw new Error(`el Master (${error.message})`);
  const paid = new Map(((masters ?? []) as { order_id: string; store_id: string; payment_state: string | null }[]).map((m) => [m.order_id, m]));
  if (!paid.size) return { list: [], status: new Map() };

  const list: Candidate[] = [];
  const status = new Map<string, unknown>();
  for (const ids of chunk([...paid.keys()], ID_BATCH)) {
    const [ordersRes, doneRes] = await Promise.all([
      admin
        .from("orders")
        .select("id,store_id,shopify_order_id,name,cancelled_at,attrs:raw->note_attributes,woo_status:raw->woo->>status")
        .in("id", ids),
      admin.from("order_events").select("order_id").eq("kind", WOO_PROCESSING_KIND).in("order_id", ids),
    ]);
    if (ordersRes.error) throw new Error(`los pedidos (${ordersRes.error.message})`);
    if (doneRes.error) throw new Error(`la Actividad (${doneRes.error.message})`);
    const done = new Set(((doneRes.data ?? []) as { order_id: string }[]).map((e) => e.order_id));
    for (const o of (ordersRes.data ?? []) as unknown as {
      id: string; store_id: string; shopify_order_id: string; name: string | null; cancelled_at: string | null; attrs: unknown; woo_status: unknown;
    }[]) {
      const m = paid.get(o.id)!;
      const action = pagoWhatsappAction({ attrs: o.attrs, paymentState: m.payment_state, wooStatus: o.woo_status, cancelledAt: o.cancelled_at, alreadyDone: done.has(o.id) });
      if (!action) continue;
      list.push({ orderId: o.id, storeId: o.store_id, name: o.name, shopifyOrderId: o.shopify_order_id, paymentState: m.payment_state });
      status.set(o.id, o.woo_status);
    }
  }
  return { list, status };
}

type CallOutcome =
  | { kind: "processed"; order: WooOrder; confirmedBy: "put" | "reread" }
  | { kind: "already"; order: WooOrder }
  | { kind: "skipped"; status: string }
  | { kind: "error"; message: string };

/** Relee el pedido en WooCommerce y, si sigue en «Por confirmar», lo pasa a «Procesando». Nunca lanza. */
export async function moveWooOrderToProcessing(client: ReturnType<typeof wooClientOpts>, wooId: number): Promise<CallOutcome> {
  let auth = client.auth ?? "basic";
  let current: WooOrder;
  try {
    const res = await withWooAuthFallback({ ...client, timeoutMs: TIMEOUTS.reread }, (o) => fetchWooOrder(o, wooId));
    auth = res.auth;
    current = res.value;
  } catch (e) {
    return { kind: "error", message: `no se pudo leer el pedido (${e instanceof WooError ? e.kind : "error"})` };
  }
  const before = wooStatusOf(current.status);
  if (WOO_DONE_STATUSES.includes(before)) return { kind: "already", order: current };
  if (before !== PAGO_WHATSAPP_FROM_STATUS) return { kind: "skipped", status: before || "(sin estado)" };
  try {
    const res = await withWooAuthFallback({ ...client, auth, timeoutMs: TIMEOUTS.update }, (o) =>
      wooRequest<WooOrder>(o, { method: "PUT", path: `/orders/${wooId}`, body: { status: "processing" } }),
    );
    auth = res.auth;
    const order = res.value.data;
    if (!order || typeof order !== "object" || Array.isArray(order)) throw new WooError("respuesta_invalida", "WooCommerce no devolvió el pedido.");
    const after = wooStatusOf(order.status);
    if (WOO_DONE_STATUSES.includes(after)) return { kind: "processed", order, confirmedBy: "put" };
    return { kind: "error", message: `WooCommerce lo dejó «${after || "sin estado"}»` };
  } catch (e) {
    if (!mayHaveApplied(e)) return { kind: "error", message: `WooCommerce no lo pasó (${e instanceof WooError ? e.kind : "error"})` };
    try {
      const { value: order } = await withWooAuthFallback({ ...client, auth, timeoutMs: TIMEOUTS.reread }, (o) => fetchWooOrder(o, wooId));
      if (WOO_DONE_STATUSES.includes(wooStatusOf(order.status))) return { kind: "processed", order, confirmedBy: "reread" };
      return { kind: "error", message: "WooCommerce no confirmó el cambio" };
    } catch {
      return { kind: "error", message: "WooCommerce no contestó y no se pudo comprobar" };
    }
  }
}

/** La pasada. Nunca lanza: lo que falla queda en el informe y se reintenta en la siguiente. */
export async function runPagoWhatsappProcessing(
  admin: SupabaseClient,
  opts: { dry?: boolean; storeId?: string; now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<PagoWhatsappReport> {
  const dry = opts.dry === true;
  const now = opts.now ?? new Date();
  const report: PagoWhatsappReport = { ok: true, dry, candidates: 0, processed: 0, already: 0, skipped: 0, failed: 0 };
  let list: Candidate[];
  try {
    ({ list } = await loadCandidates(admin, now, opts.storeId));
  } catch (e) {
    return { ...report, ok: false, error: `No se pudo leer ${e instanceof Error ? e.message : "la base"}.` };
  }
  report.candidates = list.length;
  if (dry) return { ...report, wouldProcess: list.map((c) => c.name ?? c.orderId) };

  type ApiCreds = WooStoreCreds & { siteUrl: string; siteKey: string; consumerKey: string; consumerSecret: string };
  const creds = new Map<string, ApiCreds | null>();
  for (const c of list.slice(0, PAGO_WHATSAPP_BATCH)) {
    if (!creds.has(c.storeId)) {
      const { creds: row, error } = await loadWooStoreCreds(admin, c.storeId);
      creds.set(c.storeId, !error && row && hasWooApiCredentials(row) ? row : null);
    }
    const store = creds.get(c.storeId);
    const parsed = parseWooOrderId(c.shopifyOrderId);
    if (!store || !parsed || parsed.siteKey !== store.siteKey) {
      report.failed += 1;
      log("woo.processing.failed", { orderId: c.orderId, reason: !store ? "sin_claves" : "otro_sitio" });
      continue;
    }
    const wooId = Number(parsed.wooId);
    const outcome = await moveWooOrderToProcessing(wooClientOpts(store, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), wooId);
    if (outcome.kind === "skipped") {
      report.skipped += 1;
      log("woo.processing.skipped", { orderId: c.orderId, wooId, status: outcome.status });
      continue;
    }
    if (outcome.kind === "error") {
      report.failed += 1;
      log("woo.processing.failed", { orderId: c.orderId, wooId, message: outcome.message });
      continue;
    }
    const already = outcome.kind === "already";
    const { error: evErr } = await admin.from("order_events").insert({
      store_id: c.storeId,
      order_id: c.orderId,
      kind: WOO_PROCESSING_KIND,
      occurred_at: wooGmt(outcome.order.date_modified_gmt) ?? now.toISOString(),
      actor: null,
      source: WOO_PROCESSING_SOURCE,
      note: wooProcessingNote(c.paymentState, already),
      operation_id: wooProcessingOperationId(c.orderId),
      payload: {
        woo_order_id: String(wooId),
        woo_status: wooStatusOf(outcome.order.status),
        payment_state: c.paymentState,
        confirmed_by: already ? "already" : outcome.confirmedBy,
      },
    });
    if (evErr && (evErr as { code?: string }).code !== "23505") log("woo.processing.event_failed", { orderId: c.orderId, wooId, error: evErr.message });
    if (already) report.already += 1;
    else report.processed += 1;
    // La fila local, como la entrada (el webhook de WooCommerce llega igual en unos segundos).
    try {
      await applyWooOrderResponse(admin, store, outcome.order, opts.fetchImpl);
    } catch (e) {
      log("woo.processing.apply_failed", { orderId: c.orderId, wooId, error: e instanceof Error ? e.message : String(e) });
    }
    log("woo.processing.done", { orderId: c.orderId, wooId, already });
  }
  if (list.length > PAGO_WHATSAPP_BATCH) log("woo.processing.deferred", { deferred: list.length - PAGO_WHATSAPP_BATCH });
  report.ok = report.failed === 0;
  return report;
}
