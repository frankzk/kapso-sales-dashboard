import "server-only";

// Sacar un pedido por el primer courier de su distrito (MOM §29.17, «Primer
// courier por distrito»; owner, 28-12-2026). La regla está en
// lib/lima-district-courier.ts; quien la llama, la pasada de la guía GF
// automática (lib/gf-auto-guide-server.ts), que ya filtró Lima, los acuerdos de
// Repro Lima, los acompañantes, las guías vivas y los pedidos que la tienda
// todavía está cambiando.
//
// Crea por los MISMOS caminos que las personas: `createAliclikGuideFor` (sus
// compuertas, el candado y la intención antes del POST) y
// `emitirGuiaSwaypDirecta` (stock, cobertura, vínculo de productos).
//
// LO DELICADO: una guía de más. Si el courier dijo que no, el pedido sigue por
// GF Courier. Si no se sabe (un timeout, un 5xx, una guía emitida sin guardar),
// no se crea otra: `en_curso` si el barrido lo resuelve solo, `revisar` si lo
// tiene que mirar una persona.

import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { limaTodayKey } from "@/lib/shipments";
import { limaTimeHHMM } from "@/lib/aliclik-geo";
import {
  aliclikContextFor,
  aliclikReadScopeFor,
  createAliclikGuideFor,
  previewAliclikGuideFor,
  type AliclikGuideOrigin,
} from "@/lib/aliclik-guide";
import { isAutoecom } from "@/lib/aliclik-lima";
import { emitirGuiaSwaypDirecta } from "@/lib/swayp-directa";
import { DIRECT_GUIDE_ORDER_COLUMNS, type DirectGuideOrderRecord } from "@/lib/swayp-reenvio";
import { isWebPrepaid } from "@/lib/order-paid";
import type { PaymentGateway } from "@/lib/payment-gateway";
import { locateRetryOrder, retryAgentReadForStore, retryGeocodeKeyForStore, retryKapsoReader } from "@/lib/lima-retry-location";
import { retryCoordinateNote, retryGpsSource } from "@/lib/lima-retry-auto";
import { programDayLabel } from "@/lib/dispatch-day";
import {
  aliclikAttemptState,
  isFirstSend,
  limaFirstCourierCreated,
  limaFirstCourierReason,
  limaFirstCourierSkipped,
  swaypAttemptState,
  swaypDistrictDay,
  type AttemptState,
  type FirstSendOutput,
  type LimaFirstCourier,
} from "@/lib/lima-district-courier";
import type { OrderMasterRow } from "@/lib/types";

export const LIMA_DISTRICT_POLICY = "lima-distrito-v1";

export type DistrictSendResult =
  | { outcome: "creada"; guide: string | null; detail: string }
  /** Hay una creación sin respuesta que el barrido resuelve: no se crea otra y no se avisa. */
  | { outcome: "en_curso"; detail: string }
  /** El courier pudo haber creado la guía: lo mira una persona antes de crear otra. */
  | { outcome: "revisar"; detail: string }
  /** El courier del distrito no puede llevarlo: sigue por GF Courier. */
  | { outcome: "sigue_gf"; detail: string }
  /** La regla no aplica (el pedido ya salió, o ya tuvo guía de ese courier): GF Courier, sin nota. */
  | { outcome: "no_aplica" };

type Attempt = { state: AttemptState; error?: string };

async function aliclikAttempt(admin: SupabaseClient, orderId: string): Promise<Attempt> {
  const [requests, guides] = await Promise.all([
    admin.from("aliclik_order_requests").select("status,http_status").eq("order_id", orderId).order("created_at", { ascending: false }).limit(1),
    admin.from("shipments").select("id").eq("order_id", orderId).eq("courier", "aliclik").limit(1),
  ]);
  const error = requests.error?.message ?? guides.error?.message;
  if (error) return { state: "en_curso", error };
  const last = ((requests.data ?? []) as { status: string | null; http_status: number | null }[])[0] ?? null;
  return { state: aliclikAttemptState(last, (guides.data ?? []).length > 0) };
}

async function swaypAttempt(admin: SupabaseClient, orderId: string): Promise<Attempt> {
  const { data, error } = await admin.from("swayp_guide_emissions").select("state,child_id").eq("order_id", orderId);
  if (error) return { state: "en_curso", error: error.message };
  return { state: swaypAttemptState((data ?? []) as { state: string; child_id: string | null }[]) };
}

/** Lo que se dice cuando no se puede crear otra guía todavía, o null si el camino está libre. */
function held(courier: "Aliclik" | "Swayp", attempt: Attempt, why?: string | null): DistrictSendResult | null {
  if (attempt.state === "libre") return null;
  if (attempt.error) return { outcome: "en_curso", detail: `No se pudo leer si ${courier} ya tiene una guía de este pedido (${attempt.error}): se mira en la pasada siguiente.` };
  if (attempt.state === "en_curso") {
    return { outcome: "en_curso", detail: `${courier} no respondió a tiempo y la guía puede existir: no se crea otra; el barrido lo resuelve.` };
  }
  return {
    outcome: "revisar",
    detail: `No se sabe si ${courier} creó la guía de este pedido${why ? ` (${why.trim().replace(/\.+$/, "")})` : ""}. Búscala en el panel de ${courier} antes de crear otra por cualquier courier.`,
  };
}

async function sendByAliclik(admin: SupabaseClient, row: OrderMasterRow, rule: LimaFirstCourier, today: string): Promise<DistrictSendResult> {
  const skip = (why: string): DistrictSendResult => ({ outcome: "sigue_gf", detail: limaFirstCourierSkipped(rule, why) });
  const before = held("Aliclik", await aliclikAttempt(admin, row.order_id));
  if (before) return before;
  if (!env.aliclikWriteEnabled()) return skip("la escritura de Aliclik está apagada en el servidor");

  // La misma ubicación que usan los reintentos de Lima (§9.5): la del pedido, la
  // que la clienta mandó por WhatsApp, la del agente de IA o el edificio en Google.
  const [geocodeKey, agent] = await Promise.all([retryGeocodeKeyForStore(admin, row.store_id), retryAgentReadForStore(admin, row.store_id)]);
  const chatbyKey = env.chatbyApiKey();
  const { located } = await locateRetryOrder(admin, row, geocodeKey, {
    chatby: chatbyKey ? { apiKey: chatbyKey } : null,
    kapso: retryKapsoReader(admin),
    agent,
  });
  if ("miss" in located) return skip("el pedido no tiene ubicación y Aliclik la exige");
  const point = located.coordinate;

  const { scope, error: scopeError } = await aliclikReadScopeFor(admin, row.store_id);
  if (!scope) return skip(scopeError ?? "no se pudo leer la organización de la tienda");
  const { ctx, error: ctxError } = await aliclikContextFor(row, null, { blockAgencia: true });
  if (!ctx) return skip(ctxError ?? "no se pudo preparar la conexión con Aliclik");
  const coordinate = point ? { coordinate: point.value } : {};
  const preview = await previewAliclikGuideFor(ctx, { modality: "cod", ...coordinate }, scope);
  if (!preview.ok) return skip(preview.error ?? "no se pudo cotizar con Aliclik");
  // Solo AUTOECOM: es el que ganó en el comparativo. ALIDRIVER no lo reemplaza.
  const transport = preview.couriers?.find((c) => isAutoecom(c.transportName)) ?? null;
  if (!transport) return skip("Aliclik no ofrece AUTOECOM para esta dirección");
  if (!transport.selectable) return skip(transport.reason ?? "AUTOECOM no se puede agendar ahora");

  const origin: AliclikGuideOrigin = { kind: "distrito_lima", scheduledOn: today, reason: limaFirstCourierReason(rule) };
  const result = await createAliclikGuideFor(
    ctx,
    { transportId: transport.transportId, expectedCollectTotal: preview.collectTotal ?? null, motivoSalidaAdicional: null, note: null, ...coordinate },
    scope,
    origin,
    point ? { source: retryGpsSource(point.source) } : undefined,
  );
  const guide = result.orderNumber?.trim() || null;
  if (!result.error) {
    return { outcome: "creada", guide, detail: limaFirstCourierCreated(rule, point ? `Con la ${retryCoordinateNote(point.source)}.` : null) };
  }
  if (result.locked || result.timedOut) return { outcome: "en_curso", detail: result.error };
  if (guide) return held("Aliclik", { state: "revisar" }, result.error)!;
  return held("Aliclik", await aliclikAttempt(admin, row.order_id), result.error) ?? skip(result.error);
}

async function sendBySwayp(admin: SupabaseClient, row: OrderMasterRow, rule: LimaFirstCourier, today: string, now: Date): Promise<DistrictSendResult> {
  const skip = (why: string): DistrictSendResult => ({ outcome: "sigue_gf", detail: limaFirstCourierSkipped(rule, why) });
  const before = held("Swayp", await swaypAttempt(admin, row.order_id));
  if (before) return before;
  if (!env.swaypEnabled()) return skip("la integración Swayp está apagada en el servidor");

  const [order, payments] = await Promise.all([
    admin.from("orders").select(`${DIRECT_GUIDE_ORDER_COLUMNS},financial_status,payment_gateway`).eq("id", row.order_id).maybeSingle(),
    admin.from("order_payments").select("id").eq("order_id", row.order_id).neq("validation_status", "rechazado").limit(1),
  ]);
  if (order.error || !order.data) return skip(`no se pudo leer el pedido${order.error ? ` (${order.error.message})` : ""}`);
  if (payments.error) return skip(`no se pudieron leer los pagos del pedido (${payments.error.message})`);
  const record = order.data as unknown as DirectGuideOrderRecord & { financial_status: string | null; payment_gateway: PaymentGateway | null };
  // La guía Swayp cobra en la puerta el total del pedido, sin descontar lo ya
  // pagado: con un pago de por medio, la clienta pagaría dos veces.
  const prepaid = isWebPrepaid({ financialStatus: record.financial_status, totalRefunded: Number(record.total_refunded ?? 0), paymentGateway: record.payment_gateway });
  if (prepaid || (payments.data ?? []).length > 0) return skip("tiene un pago registrado y Swayp cobraría el total en la puerta");

  const [hours, minutes] = limaTimeHHMM(now).split(":").map(Number);
  const day = swaypDistrictDay(today, hours! * 60 + minutes!);
  const emitted = await emitirGuiaSwaypDirecta(admin, {
    order: record,
    actorId: null,
    dispatchDateIso: `${day}T00:00:00.000Z`,
    note: limaFirstCourierReason(rule),
    motivoSalidaAdicional: null,
    automatico: { politica: LIMA_DISTRICT_POLICY, origen: "distrito_lima", distrito: rule.district, dia: day },
  });
  if (!("error" in emitted)) {
    return { outcome: "creada", guide: emitted.code, detail: limaFirstCourierCreated(rule, `Despacho el ${programDayLabel(day)}.`) };
  }
  return held("Swayp", await swaypAttempt(admin, row.order_id), emitted.error) ?? skip(emitted.error);
}

/**
 * Intenta el pedido por el primer courier de su distrito. Quien llama ya
 * comprobó que está por generar rótulo, sin guía viva y sin acuerdo.
 */
export async function sendByDistrictCourier(admin: SupabaseClient, row: OrderMasterRow, rule: LimaFirstCourier, now: Date = new Date()): Promise<DistrictSendResult> {
  const { data, error } = await admin
    .from("shipments")
    .select("courier,delivery_status,custody_state,dispatched_at,custody_transferred_at,returned_at")
    .eq("order_id", row.order_id);
  if (error) return { outcome: "sigue_gf", detail: limaFirstCourierSkipped(rule, `no se pudieron leer sus salidas (${error.message})`) };
  if (!isFirstSend(rule.courier, (data ?? []) as FirstSendOutput[])) return { outcome: "no_aplica" };
  const today = limaTodayKey(now);
  return rule.courier === "aliclik" ? sendByAliclik(admin, row, rule, today) : sendBySwayp(admin, row, rule, today, now);
}
