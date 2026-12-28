import "server-only";

// Crear la guía de GF Courier para un pedido (MOM §29.17). Mismo esqueleto que createAliclikGuideFor
// (lib/aliclik-guide.ts), sin "use server": lo llaman la acción del Master (tras `authorize`) y el cron.
//
// Compuertas, en orden:
//   1. Dos interruptores: GF_COURIER_WRITE_ENABLED y stores.gf_courier_enabled, con token guardado.
//   2. Cualquier pedido de la tienda, sin importar su modalidad: lo que decide es la cobertura de GF, que responde
//      DISTRICT_NOT_COVERED con la lista válida. Lo ya pagado por la clienta (adelanto, diferencia o total validados)
//      se descuenta del monto a cobrar, igual que con Aliclik: un pedido pagado completo viaja con cobro cero.
//   3. Ninguna guía GF viva en el pedido, ni una salida activa de otro courier (owner, 23-11-2026, #KP207468:
//      `otherCourierBlocksGf`, lib/gf-other-courier.ts).
//   4. La intención se escribe ANTES del POST; su índice único parcial impide dos intentos vivos.
//   5. Un timeout NO es un fallo: la intención queda 'pending' y el reintento usa la MISMA Idempotency-Key, así que
//      GF devuelve la misma guía. DUPLICATE_ORDER / IDEMPOTENCY_CONFLICT con tracking_id se ADOPTAN (la guía existe).
//   6. SKU_NOT_FOUND (owner, 26-11-2026, #KP201969): Kapta sube ese SKU al catálogo de la tienda en GF y reintenta con
//      la misma clave (GF no guarda un rechazo en su idempotencia). Uno por vuelta, como mucho uno por línea.
import { otherCourierBlocksGf, otherCourierLabel } from "@/lib/gf-other-courier";
import { ordersToCallAgain } from "@/lib/gf-failed-visit-server";
import { gfDeliveredByOther, gfDeliveredCancelNote, gfGhostCancelable, gfGhostCancelNote, gfGhostReplacedBy } from "@/lib/gf-ghost-guide";
import { salidaActiva, type SalidaExistente } from "@/lib/shipment-output";
import { SALIDA_ACTIVA_COLUMNS, withLastCourierChange } from "@/lib/salida-activa-server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/db";
import { env } from "@/lib/env";
import { decryptOrNull } from "@/lib/crypto";
import { gfCourier, gfIdempotencyKey, type GfOrder } from "@/lib/gf-courier";
import { gfSkuNotFound, gfSkuUploadItem } from "@/lib/gf-courier-catalog";
import { uploadGfSku } from "@/lib/gf-catalog-upload-server";
import { gfAnotherBoxBlocked, gfCancelBlockedByRider, gfDateBoxText, liveGfGuides } from "@/lib/gf-courier-status";
import { buildGfOrderInput, GF_CONFIRMS_WITHOUT_DATE, gfGuideConfirmed, gfNextDayNote, gfNotesInSync, gfOrderNote, gfRequestedDay } from "@/lib/gf-courier-order";
import { isWebPrepaid } from "@/lib/order-paid";
import { applyGfSnapshot, GF_COURIER, GF_CREATED_VIA } from "@/lib/gf-courier-track";
import { gfCancelRequestedText } from "@/lib/gf-courier-status";
import { writeCourierGuide } from "@/lib/route-output-fill";
import { categoryOf, limaTodayKey } from "@/lib/shipments";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import { courierUbigeo } from "@/lib/woo-territorio";

import { CUSTOMER_PAYMENT_KINDS } from "@/lib/pending-voucher";

export type GfGuideResult =
  | { ok: true; trackingId: string; shippingCost: number; estimatedDeliveryDate: string; adopted: boolean;
      /** GF la dejó para otro día porque hoy ya no sale (pasó su corte, o es domingo): lo dice el aviso (#KP211416). */
      nextDayNote?: string | null }
  | { ok: false; pending?: boolean; error: string; allowed?: unknown[];
      /**
       * Una regla de Kapta antes del POST (la tienda sin GF, otra salida activa, una guía GF viva, un dato que falta):
       * repetir mañana diría lo mismo. La usa el reintento automático de Lima (08-12-2026) para pasarlo a Repro Lima.
       */
      kaptaBlock?: boolean;
      /** El código del rechazo de GF (`DISTRICT_NOT_COVERED`, …), si GF respondió. */
      code?: string };

export async function loadGfStore(admin: SupabaseClient, storeId: string) {
  const { data } = await admin.from("stores").select("id,gf_courier_enabled,gf_courier_api_token_enc,gf_courier_webhook_secret_enc").eq("id", storeId).maybeSingle();
  if (!data) return null;
  return { enabled: Boolean(data.gf_courier_enabled), token: decryptOrNull(data.gf_courier_api_token_enc), webhookSecret: decryptOrNull(data.gf_courier_webhook_secret_enc) };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Día acordado en Repro Lima con GF Courier (owner, 16-11-2026: «ella lo quiere para el 18»). Al guardar el acuerdo,
 * Kapta quita la salida programada de Grupo GF; si la guía no se creó en ese momento, la Mesa de ruta (o la guía
 * automática) la crea después para el día del acuerdo, no para el siguiente día de reparto. Solo un caso abierto, con
 * GF Courier y un día que no pasó.
 */
export async function reproAgreedGfDay(admin: SupabaseClient, orderId: string): Promise<string | null> {
  const today = limaTodayKey();
  const { data } = await admin.from("lima_repro_cases").select("agreed_on,agreed_courier")
    .eq("order_id", orderId).is("closed_at", null).eq("agreed_courier", "gf_courier").not("agreed_on", "is", null)
    .order("agreed_on", { ascending: false }).limit(1);
  const day = (data?.[0]?.agreed_on as string | undefined)?.slice(0, 10) ?? null;
  return day && DAY_RE.test(day) && day >= today ? day : null;
}

export async function createGfGuideFor(
  orderId: string,
  /**
   * `reason`: lo que dice el hecho `guide_registered`; la guía automática dice que lo es.
   * `scheduledFor` (YYYY-MM-DD de Lima): el día que se le pide a GF (`scheduled_date`). Manda sobre el «Programar
   * envío» del pedido (`dispatch_scheduled_on`): Repro Lima crea la guía para el día acordado con la clienta
   * (owner, 15-11-2026; MOM §9.5). Un día que ya pasó no se manda.
   * `failedVisitAt`: cuándo falló el intento anterior, si quien la crea ya lo sabe (el reintento de Lima).
   * `replacing`: la salida (`shipments.id`) que esta reemplaza y GF ya anuló («Sacar con otra caja»): no cuenta como viva.
   */
  ctx: { userId: string | null; reason?: string | null; scheduledFor?: string | null; failedVisitAt?: string | null; replacing?: string | null },
  admin: SupabaseClient = createAdminSupabase(),
): Promise<GfGuideResult> {
  if (!env.gfCourierWriteEnabled()) return { ok: false, error: "GF Courier por API está apagado (GF_COURIER_WRITE_ENABLED)." };
  const prep = await prepareGfGuide(orderId, ctx, admin);
  if (!prep.ok) return { ok: false, error: prep.error, ...(prep.kaptaBlock ? { kaptaBlock: true } : {}) };
  const { row, store, externalId, lines, built, asked, today } = prep;

  const key = gfIdempotencyKey(orderId, externalId);
  // Si ya hay una intención con esta misma clave, se reintenta con ella: pendiente (timeout anterior) o fallida (GF la
  // rechazó, p. ej. sin cobertura, y ya se corrigió). Un rechazo de GF no queda guardado en su idempotencia, así que la
  // misma clave vuelve a evaluarse. Antes, un intento fallido bloqueaba el reintento con «creación en curso».
  const prior = await admin.from("gf_order_requests").select("id,status").eq("idempotency_key", key).maybeSingle();
  let intentId = prior.data && ["pending", "failed"].includes(prior.data.status) ? prior.data.id as string : null;
  if (intentId && prior.data?.status === "failed") {
    const reset = await admin.from("gf_order_requests").update({ status: "pending", request: built.input, http_status: null, error_code: null,
      response: null, created_by: ctx.userId, updated_at: new Date().toISOString() }).eq("id", intentId).eq("status", "failed").select("id");
    if (reset.error) return { ok: false, error: reset.error.code === "23505" ? "Ya hay una creación de guía GF en curso para este pedido." : reset.error.message };
    if (!reset.data?.length) return { ok: false, error: "Ya hay una creación de guía GF en curso para este pedido." };
  }
  if (!intentId) {
    const ins = await admin.from("gf_order_requests").insert({ store_id: row.store_id, order_id: orderId, external_id: externalId,
      idempotency_key: key, request: built.input, created_by: ctx.userId }).select("id").single();
    if (ins.error) return { ok: false, error: ins.error.code === "23505" ? "Ya hay una creación de guía GF en curso para este pedido." : ins.error.message };
    intentId = ins.data.id as string;
  }

  let res = await gfCourier.createOrder({ apiToken: store.token }, built.input, key);
  // El SKU que GF no tiene se sube a su catálogo y se reintenta (compuerta 6). Si no se puede subir, el error lo dice.
  const uploadedSkus: string[] = [];
  let uploadFailure: string | null = null;
  for (let turn = 0; turn < built.input.items.length && !res.ok && !res.timedOut; turn++) {
    const sku = gfSkuNotFound(res.error, built.input.items);
    if (!sku || uploadedSkus.some((s) => s.toUpperCase() === sku.toUpperCase())) break;
    const line = lines.find((l) => String(l.sku ?? "").trim().toUpperCase() === sku.toUpperCase()) ?? null;
    const up = await uploadGfSku(store.token, gfSkuUploadItem(sku, line));
    if (!up.ok) { uploadFailure = `Kapta intentó subir el SKU ${sku} al catálogo de GF y no pudo: ${up.error}`; break; }
    uploadedSkus.push(sku);
    res = await gfCourier.createOrder({ apiToken: store.token }, built.input, key);
  }
  let gf: GfOrder | null = null, adopted = false;
  if (res.ok) { gf = res.data; adopted = Boolean(res.replayed); }
  else if (res.timedOut) {
    return { ok: false, pending: true, error: res.error.message };
  } else if (res.error.tracking_id && ["DUPLICATE_ORDER", "IDEMPOTENCY_CONFLICT"].includes(res.error.code)) {
    const existing = await gfCourier.getOrder({ apiToken: store.token }, String(res.error.tracking_id));
    if (existing.ok) { gf = existing.data; adopted = true; }
  }
  if (!gf) {
    const error = res.ok ? { code: "UNKNOWN", message: "GF no devolvió la guía." } : res.error;
    const uploaded = uploadedSkus.length ? `Kapta subió a GF ${uploadedSkus.length === 1 ? "el SKU" : "los SKU"} ${uploadedSkus.join(", ")}.` : "";
    const message = [error.message, uploadFailure, uploaded].filter(Boolean).join(" ");
    await admin.from("gf_order_requests").update({ status: "failed", http_status: res.ok ? null : res.status, error_code: error.code,
      response: res.ok ? res.data : { error, ...(uploadFailure ? { catalog_upload_error: uploadFailure } : {}), ...(uploadedSkus.length ? { catalog_uploaded: uploadedSkus } : {}) },
      updated_at: new Date().toISOString() }).eq("id", intentId);
    return { ok: false, error: message, code: error.code, ...(!res.ok && res.error.allowed ? { allowed: res.error.allowed } : {}) };
  }
  await admin.from("gf_order_requests").update({ status: "sent", tracking_id: gf.tracking_id, response: gf, http_status: res.ok ? 201 : 409,
    updated_at: new Date().toISOString() }).eq("id", intentId);

  const written = await writeCourierGuide(admin, orderId, {
    store_id: row.store_id, courier: GF_COURIER, guide_code: gf.tracking_id, external_order_number: gf.tracking_id,
    delivery_status: "pendiente", status_category: categoryOf("pendiente"), order_id: orderId, matched: true, match_method: "manual",
    order_name: row.order_name, customer_name: row.customer_name, customer_phone: row.customer_phone,
    district: row.district, province: row.province, region: row.region, delivery_address: row.address, delivery_reference: row.reference,
    latitude: row.latitude, longitude: row.longitude, created_via: GF_CREATED_VIA, quoted_delivery_cost: gf.shipping_cost,
    label_url: gf.label_url, assigned_at: new Date().toISOString(),
  }, { createIfMissing: true });
  if ("error" in written) return { ok: false, error: `La guía se creó en GF (${gf.tracking_id}) pero no se pudo guardar: ${written.error}` };
  await admin.from("order_events").insert({
    store_id: row.store_id, order_id: orderId, kind: "guide_registered", occurred_at: new Date().toISOString(), actor: ctx.userId,
    source: GF_COURIER, courier: GF_COURIER, guide_code: gf.tracking_id, ...(ctx.reason ? { reason: ctx.reason } : {}),
    payload: { shipping_cost: gf.shipping_cost, estimated_delivery_date: gf.estimated_delivery_date, external_id: externalId, adopted,
      ...(built.input.scheduled_date ? { scheduled_date: built.input.scheduled_date } : {}),
      // Los SKU que Kapta subió al catálogo de GF para poder crear esta guía (compuerta 6).
      ...(uploadedSkus.length ? { gf_catalog_uploaded: uploadedSkus } : {}) },
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  return { ok: true, trackingId: gf.tracking_id, shippingCost: gf.shipping_cost, estimatedDeliveryDate: gf.estimated_delivery_date, adopted,
    nextDayNote: adopted ? null : gfNextDayNote({ asked, estimated: gf.estimated_delivery_date, today }) };
}

type GfPrepared = {
  row: Record<string, any>;
  store: { token: string };
  externalId: string;
  lines: { sku: string | null; title: string | null; variantTitle: string | null; quantity: number; price: number }[];
  built: Extract<ReturnType<typeof buildGfOrderInput>, { ok: true }>;
  asked: ReturnType<typeof gfRequestedDay>;
  today: string;
};

/**
 * Lo que `createGfGuideFor` lee y comprueba antes de la intención y del POST (compuertas 1 a 3 y el cuerpo), sin
 * escribir nada. Lo comparten la creación y su vista previa (`previewGfGuideFor`): si una cambia, cambian las dos.
 * `kaptaBlock` marca una regla (la tienda sin GF, una guía GF viva, otra salida activa, un dato que falta); una
 * lectura que falla no lo es.
 */
async function prepareGfGuide(
  orderId: string,
  ctx: { userId: string | null; scheduledFor?: string | null; failedVisitAt?: string | null; replacing?: string | null },
  admin: SupabaseClient,
): Promise<({ ok: true } & GfPrepared) | { ok: false; error: string; kaptaBlock?: boolean }> {
  const scheduledFor = ctx.scheduledFor?.trim() || null;
  if (scheduledFor && (!DAY_RE.test(scheduledFor) || scheduledFor < limaTodayKey())) {
    return { ok: false, error: "El día pedido para la guía de GF Courier no es válido o ya pasó." };
  }
  const master = await admin.from("order_master").select(
    "store_id,order_id,order_name,customer_name,customer_phone,region,province,district,address,reference,latitude,longitude,order_total,dispatch_scheduled_on,shipping_mode",
  ).eq("order_id", orderId).maybeSingle();
  if (master.error || !master.data) return { ok: false, error: "No se pudo leer el pedido." };
  const row = master.data as Record<string, any>;
  const store = await loadGfStore(admin, row.store_id);
  if (!store?.enabled || !store.token) return { ok: false, kaptaBlock: true, error: "La tienda no tiene GF Courier habilitado o falta su token." };

  const shipments = await admin.from("shipments").select("id,delivery_status,returned_at").eq("order_id", orderId).eq("courier", GF_COURIER);
  if (shipments.error) return { ok: false, error: shipments.error.message };
  if ((shipments.data ?? []).some((s) => ["pendiente", "en_ruta"].includes(s.delivery_status) && !s.returned_at
    && s.id !== ctx.replacing))
    return { ok: false, kaptaBlock: true, error: "El pedido ya tiene una guía de GF Courier viva." };
  // Con una salida activa de otro courier no se crea la de GF (owner, 23-11-2026, #KP207468): salían las dos.
  const others = await admin.from("shipments").select(`courier,guide_code,delivery_status,${SALIDA_ACTIVA_COLUMNS}`).eq("order_id", orderId).neq("courier", GF_COURIER);
  if (others.error) return { ok: false, error: others.error.message };
  const otherBlock = otherCourierBlocksGf(await withLastCourierChange(admin, orderId, (others.data ?? []) as any[]));
  if (otherBlock) return { ok: false, kaptaBlock: true, error: otherBlock };

  const order = await admin.from("orders").select("name,line_items,raw,financial_status,payment_gateway,total_refunded").eq("id", orderId).maybeSingle();
  if (order.error || !order.data) return { ok: false, error: "No se pudo leer el pedido." };
  const payments = await admin.from("order_payments").select("amount").eq("order_id", orderId).in("kind", [...CUSTOMER_PAYMENT_KINDS]).eq("validation_status", "validado");
  const advance = (payments.data ?? []).reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const sequence = (shipments.data ?? []).length + 1;
  const externalId = `${row.order_name ?? order.data.name}${sequence > 1 ? `-S${sequence}` : ""}`.slice(0, 100);
  const lines = ((order.data.line_items ?? []) as any[]).map((l) => ({ sku: l.sku ?? null, title: l.title ?? null, variantTitle: l.variant_title ?? null,
    quantity: Number(l.quantity), price: Number(l.price) }));
  // La venta que cerró una vendedora en Leads (`order_sales`) entraba a GF como confirmada (owner, 10-12-2026); desde el
  // 28-12-2026 no, por ahora (`GF_CONFIRMS_WITHOUT_DATE`). Siempre se registra antes que la guía automática. Si la
  // lectura falla, la guía sale igual, sin confirmar: GF la llama.
  const sale = await admin.from("order_sales").select("order_id").eq("order_id", orderId).limit(1);
  const closedInLeads = !sale.error && (sale.data ?? []).length > 0;
  const day = scheduledFor ?? (row.dispatch_scheduled_on && row.dispatch_scheduled_on >= new Date().toISOString().slice(0, 10) ? row.dispatch_scheduled_on : null)
    ?? await reproAgreedGfDay(admin, orderId);
  // Tras una visita fallida, GF la llama antes de salir, salvo fecha acordada (owner, 22-12-2026). Si no se puede leer,
  // sale sin confirmar: una llamada de más. La primera guía del pedido no tiene nada que mirar.
  const isFirst = !shipments.data?.length && !others.data?.length && !ctx.failedVisitAt;
  const again = isFirst || day ? null : await ordersToCallAgain(admin, [orderId], ctx.failedVisitAt);
  const callAgain = again ? !again.ok || again.orders.has(orderId) : false;
  const agreed = Boolean(again?.ok && again.agreed.has(orderId));
  // Hoy no se le pide a GF: decide su corte, y pasado el corte la guía sale el siguiente día de reparto (#KP211416).
  const today = limaTodayKey();
  const asked = gfRequestedDay(day, today);
  const built = buildGfOrderInput({
    externalId, customerName: row.customer_name, customerPhone: row.customer_phone, district: row.district,
    ubigeo: courierUbigeo(order.data.raw, { region: row.region, province: row.province, district: row.district }), address: row.address, reference: row.reference,
    latitude: row.latitude, longitude: row.longitude, orderTotal: Number(row.order_total), advancePaid: advance,
    webPrepaid: isWebPrepaid({ financialStatus: order.data.financial_status, totalRefunded: Number(order.data.total_refunded ?? 0), paymentGateway: order.data.payment_gateway }),
    scheduledFor: asked,
    // «Confirmado» en GF: por ahora solo con un día acordado con la clienta (owner, 28-12-2026). Cuenta el día que
    // tocaba, aunque sea hoy y no se le pida a GF.
    confirmed: gfGuideConfirmed({ actor: ctx.userId, scheduledDate: day, closedInLeads, callAgain, agreed }),
    // La nota del pedido sale en el rótulo de GF (owner, 20-11-2026).
    observations: gfOrderNote(order.data.raw),
    lines,
  });
  if (!built.ok) return { ok: false, kaptaBlock: true, error: built.reason };
  return { ok: true, row, store: { token: store.token }, externalId, lines, built, asked, today };
}

export type GfGuidePreview =
  | { ok: true; amountToCollect: number; district: string | null;
      /** GF no tiene un SKU y la creación lo subirá a su catálogo (compuerta 6): no es un fallo. */
      skuToUpload: string | null }
  | { ok: false; error: string; kaptaBlock?: boolean; code?: string; timedOut?: boolean };

/**
 * ¿Crearía `createGfGuideFor` la guía de este pedido? Las mismas lecturas y compuertas de Kapta (`prepareGfGuide`) y
 * el mismo cuerpo a POST /v1/orders/validate, que aplica las reglas de GF (cobertura, SKU, datos) sin crear, sin
 * reservar stock y sin Idempotency-Key. No escribe nada. Lo usa la simulación del reintento de Lima (08-12-2026).
 */
export async function previewGfGuideFor(orderId: string, admin: SupabaseClient, ctx: { userId: string | null; failedVisitAt?: string | null; scheduledFor?: string | null; replacing?: string | null } = { userId: null }): Promise<GfGuidePreview> {
  const prep = await prepareGfGuide(orderId, ctx, admin);
  if (!prep.ok) return prep;
  const res = await gfCourier.validateOrder({ apiToken: prep.store.token }, prep.built.input);
  const base = { amountToCollect: prep.built.input.payment.amount_to_collect, district: (prep.row.district as string | null) ?? null };
  if (res.ok) return { ok: true, ...base, skuToUpload: null };
  if (res.timedOut) return { ok: false, timedOut: true, error: `GF no respondió a tiempo: ${res.error.message}` };
  const sku = gfSkuNotFound(res.error, prep.built.input.items);
  if (sku) return { ok: true, ...base, skuToUpload: sku };
  return { ok: false, error: res.error.message, code: res.error.code };
}

/**
 * `requested`: GF recibió la anulación pero no la confirmó (CANCEL_REQUESTED: ya había preparado el paquete). La guía
 * sigue viva hasta que GF la anule; quien llama no puede tratarla como anulada (17-11-2026, #AUR901039).
 */
export type GfCancelResult =
  | { ok: true; trackingId: string; cancelCost: number; requested: boolean }
  | { ok: false; error: string };

/**
 * Anula UNA guía GF viva y aplica el estado que GF devuelve (MOM §29.17). La usan «Anular guía» de la Mesa de ruta y
 * la creación de la guía de Aliclik, que anula sola la de GF cuando una persona decide mandar el pedido por Aliclik
 * (owner, 15-11-2026). GF decide si todavía se puede: sin costo antes de preparar; después responde con el estado o
 * con el costo de anular. Lo que GF responda se devuelve tal cual.
 */
export type GfDateResult = { ok: true; trackingId: string; newDate: string; box?: GfOrder["box"] } | { ok: false; error: string; code?: string };

/**
 * Cambia el día de una guía GF viva que todavía no tiene motorizado (owner, 17-11-2026): la caja sigue armada con la
 * misma guía, sin anular ni volver a crear. GF responde ASSIGNED_TO_RIDER si ya está asignada.
 */
export async function changeGfGuideDateFor(
  orderId: string,
  trackingId: string,
  ctx: { userId: string | null; day: string; reason: string },
  admin: SupabaseClient = createAdminSupabase(),
): Promise<GfDateResult> {
  const { data: row } = await admin.from("order_master").select("store_id").eq("order_id", orderId).maybeSingle();
  const storeId = (row as { store_id?: string } | null)?.store_id;
  if (!storeId) return { ok: false, error: "No se pudo leer el pedido." };
  const store = await loadGfStore(admin, storeId);
  if (!store?.token) return { ok: false, error: "La tienda no tiene token de GF Courier." };
  const res = await gfCourier.changeDeliveryDate({ apiToken: store.token }, trackingId, ctx.day, ctx.reason,
    gfIdempotencyKey(orderId, `date-${trackingId}-${ctx.day}`));
  if (!res.ok) return { ok: false, error: res.error.message, code: res.error.code };
  await applyGfSnapshot(res.data, admin);
  const box = res.data.box;
  await admin.from("order_events").insert({ store_id: storeId, order_id: orderId, kind: "courier_status", occurred_at: new Date().toISOString(),
    actor: ctx.userId, source: GF_COURIER, courier: GF_COURIER, guide_code: trackingId, reason: ctx.reason,
    // La caja guardada en GF tras una visita fallida se desarma y se arma de nuevo ese día (owner, 25-11-2026): GF lo dice en `box`.
    note: `Fecha de la guía ${trackingId} cambiada al ${ctx.day} en GF Courier${box === "REARM" || box === "NEW_LABEL" ? ": " : ", "}${gfDateBoxText(box)}.`,
    payload: { new_date: ctx.day, label_kept: !box || box === "SAME_LABEL", ...(box ? { box } : {}) } });
  return { ok: true, trackingId, newDate: ctx.day, ...(box ? { box } : {}) };
}

/**
 * La clienta confirmó en Kapta (gestión de confirmación, «Confirmó el pedido»): si el pedido tiene una guía GF viva, se le
 * avisa a GF para que salga «Confirmado» y no pase por «Por llamar» (owner, 20-11-2026: «desde los dos lados»). Sin guía GF
 * viva no hace nada (`skipped`).
 */
export async function confirmGfGuideFor(
  orderId: string,
  ctx: { userId: string | null; note?: string | null },
  admin: SupabaseClient = createAdminSupabase(),
): Promise<{ ok: true; trackingId: string } | { ok: false; skipped?: boolean; error: string }> {
  const live = await admin.from("shipments").select("guide_code,store_id,delivery_status,returned_at").eq("order_id", orderId).eq("courier", GF_COURIER);
  if (live.error) return { ok: false, error: live.error.message };
  const guide = (live.data ?? []).find((s) => s.delivery_status === "pendiente" && !s.returned_at && s.guide_code);
  if (!guide) return { ok: false, skipped: true, error: "Sin guía GF viva." };
  const store = await loadGfStore(admin, guide.store_id as string);
  if (!store?.token) return { ok: false, error: "La tienda no tiene token de GF Courier." };
  const trackingId = String(guide.guide_code);
  const res = await gfCourier.confirmOrder({ apiToken: store.token }, trackingId, gfIdempotencyKey(orderId, `confirm-${trackingId}-${limaTodayKey()}`), ctx.note ?? undefined);
  if (!res.ok) return { ok: false, error: res.error.message };
  await admin.from("order_events").insert({ store_id: guide.store_id, order_id: orderId, kind: "courier_status", occurred_at: new Date().toISOString(),
    actor: ctx.userId, source: GF_COURIER, courier: GF_COURIER, guide_code: trackingId,
    note: `Confirmado en GF Courier (${trackingId}): sale sin volver a llamar a la clienta.`, payload: { gf_confirmed: true } });
  return { ok: true, trackingId };
}

/** Cuántas guías confirma por pasada `confirmLeadsSalesInGf`: normalmente ninguna; el 10-12-2026 eran 4. */
export const GF_LEADS_CONFIRM_PER_RUN = 20;

/**
 * La venta cerrada en Leads que GF tiene en «Por llamar» (owner, 10-12-2026: «algo que cierre en Leads… debería entrar
 * directamente como confirmado a GF Courier»). La guía nueva ya nace confirmada (`gfGuideConfirmed`); esto confirma la que
 * entró sin confirmar antes de la regla, o cuando la lectura de la venta falló al crearla. Solo la guía viva que GF reporta
 * `CREATED:TO_CALL`, con venta en `order_sales` y que Kapta nunca confirmó (ni al crearla ni después): una sola vez, así un
 * «No contesta» que GF marque luego no se pisa. Tampoco la que salió después de una visita fallida (owner, 22-12-2026,
 * `gfMustCallAgain`): esa va a «Por llamar» a propósito. Si una lectura falla, no confirma nada en esa pasada.
 *
 * Desde el 28-12-2026 no confirma nada (`GF_CONFIRMS_WITHOUT_DATE`): las ventas de Leads pasan por «Por llamar», y esto las
 * sacaría de ahí a los 20 minutos.
 */
export async function confirmLeadsSalesInGf(admin: SupabaseClient, limit = GF_LEADS_CONFIRM_PER_RUN, withoutDate = GF_CONFIRMS_WITHOUT_DATE):
  Promise<{ candidates: number; confirmed: number; errors: string[] }> {
  const out = { candidates: 0, confirmed: 0, errors: [] as string[] };
  if (!withoutDate) return out;
  const toCall = await admin.from("shipments").select("order_id,guide_code").eq("courier", GF_COURIER).eq("delivery_status", "pendiente")
    .is("returned_at", null).eq("reported_status", "CREATED:TO_CALL").not("guide_code", "is", null).limit(500);
  if (toCall.error) return { ...out, errors: [`por llamar: ${toCall.error.message}`] };
  const ids = [...new Set((toCall.data ?? []).map((s) => s.order_id as string).filter(Boolean))];
  if (!ids.length) return out;
  const [sold, created, confirmedAfter] = await Promise.all([
    admin.from("order_sales").select("order_id").in("order_id", ids),
    admin.from("gf_order_requests").select("order_id").in("order_id", ids).eq("request->>confirmed", "true"),
    admin.from("order_events").select("order_id").in("order_id", ids).eq("kind", "courier_status").eq("payload->>gf_confirmed", "true"),
  ]);
  const failed = [sold, created, confirmedAfter].find((r) => r.error);
  if (failed?.error) return { ...out, errors: [`ventas de Leads: ${failed.error.message}`] };
  const sale = new Set((sold.data ?? []).map((r) => r.order_id as string));
  const before = new Set([...(created.data ?? []), ...(confirmedAfter.data ?? [])].map((r) => r.order_id as string));
  const unconfirmed = ids.filter((id) => sale.has(id) && !before.has(id));
  const again = await ordersToCallAgain(admin, unconfirmed);
  if (!again.ok) return { ...out, errors: [`visitas fallidas: ${again.error}`] };
  const todo = unconfirmed.filter((id) => !again.orders.has(id));
  out.candidates = todo.length;
  for (const orderId of todo.slice(0, limit)) {
    const r = await confirmGfGuideFor(orderId, { userId: null, note: "Venta cerrada en Leads" }, admin);
    if (r.ok) out.confirmed++;
    else if (!r.skipped) out.errors.push(`${orderId} (Leads): ${r.error}`);
  }
  return out;
}

/**
 * La nota del pedido cambió con la guía GF ya creada (owner, 20-11-2026): la guía automática nace a los minutos del pedido y la
 * nota («CNF - ALEXIS», «entrega después de las 5 pm») a veces se escribe después. `current` es lo que GF devolvió al releer la
 * guía (gf-reconcile): si GF todavía no informa `observations` (versión anterior), no se toca. Una misma nota no se reenvía.
 */
export async function syncGfNoteFor(
  input: { token: string; orderId: string; current: GfOrder; raw: unknown },
): Promise<"same" | "unknown" | "sent" | { error: string }> {
  if (!("observations" in input.current)) return "unknown";
  const note = gfOrderNote(input.raw);
  if (gfNotesInSync(note, input.current.observations)) return "same";
  const tracking = input.current.tracking_id;
  // Sin estado guardado en Kapta: la clave cambia en cada envío y GF no duplica (la misma nota no es un cambio).
  const res = await gfCourier.updateNotes({ apiToken: input.token }, tracking, note ?? "",
    gfIdempotencyKey(input.orderId, `notes-${tracking}-${Date.now().toString(36)}`));
  return res.ok ? "sent" : { error: `${res.error.code}: ${res.error.message}` };
}

export async function cancelGfGuideFor(
  orderId: string,
  trackingId: string,
  /** `boxInStreet`: «Sacar con otra caja». La anula con la caja todavía con el motorizado; solo en ese caso. */
  ctx: { userId: string | null; reason: string; note: string; boxInStreet?: boolean },
  admin: SupabaseClient = createAdminSupabase(),
): Promise<GfCancelResult> {
  const { data: row } = await admin.from("order_master").select("store_id").eq("order_id", orderId).maybeSingle();
  const storeId = (row as { store_id?: string } | null)?.store_id;
  if (!storeId) return { ok: false, error: "No se pudo leer el pedido." };
  const store = await loadGfStore(admin, storeId);
  if (!store?.token) return { ok: false, error: "La tienda no tiene token de GF Courier." };
  // Solo en reparto con el motorizado no se anula desde Kapta (owner, 25-11-2026). Asignada pero sin salir, GF la retira de la carga.
  const before = await gfCourier.getOrder({ apiToken: store.token }, trackingId);
  if (before.ok) {
    const blocked = ctx.boxInStreet ? gfAnotherBoxBlocked(before.data) : gfCancelBlockedByRider(before.data);
    if (blocked) {
      // Lo guardado estaba atrasado (la caja volvió, ya se anuló): se pone al día con lo que GF acaba de decir.
      if (ctx.boxInStreet) await applyGfSnapshot(before.data, admin);
      return { ok: false, error: blocked };
    }
  } else if (ctx.boxInStreet) {
    // Sin saber dónde está la caja no se saca otra.
    return { ok: false, error: `No se pudo leer la guía ${trackingId} en GF Courier. Inténtalo de nuevo.` };
  }
  const res = await gfCourier.cancelOrder({ apiToken: store.token }, trackingId, "MERCHANT_CANCELLED",
    gfIdempotencyKey(orderId, `cancel-${trackingId}`), ctx.reason);
  // Sin respuesta (o con un error del servidor) la anulación pudo quedar hecha: no se dice lo contrario.
  if (!res.ok && ctx.boxInStreet && (res.status === null || res.status >= 500))
    return { ok: false, error: `GF no respondió al anular ${trackingId}: puede haber quedado anulada. Recarga el pedido en unos minutos.` };
  if (!res.ok) return { ok: false, error: res.error.message };
  const current = await gfCourier.getOrder({ apiToken: store.token }, trackingId);
  if (current.ok) await applyGfSnapshot(current.data, admin);
  // CANCELLED o CANCEL_REQUESTED: para Kapta la guía queda anulada (owner, 17-11-2026, #KP206881). Con la caja ya
  // armada, GF solo tiene pendiente desarmarla; ya no la asigna ni la hace salir. `requested` = otro estado inesperado.
  const code = String((current.ok ? current.data.status?.code : res.data.status?.code) ?? "");
  const requested = code !== "CANCELLED" && code !== "CANCEL_REQUESTED";
  await admin.from("order_events").insert({ store_id: storeId, order_id: orderId, kind: "courier_status", occurred_at: new Date().toISOString(),
    actor: ctx.userId, source: GF_COURIER, courier: GF_COURIER, guide_code: trackingId, reason: ctx.reason,
    note: requested ? `Anulación pedida a GF Courier: ${gfCancelRequestedText(trackingId)}` : ctx.note,
    payload: { cancel_cost: res.data.cancel_cost ?? 0, ...(ctx.boxInStreet ? { box_to_return: true } : {}),
      ...(requested ? { cancel_requested: true, gf_status: code || null } : {}) } });
  return { ok: true, trackingId, cancelCost: Number(res.data.cancel_cost ?? 0), requested };
}

export type GfAnotherBoxResult =
  | { ok: true; cancelled: string; cancelCost: number; guide: Extract<GfGuideResult, { ok: true }> }
  /** `cancelled`: la guía anterior ya quedó anulada y falta la nueva. Sin él, no cambió nada. */
  | { ok: false; error: string; cancelled?: string; pending?: boolean; allowed?: unknown[] };

const withPeriod = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/**
 * «Sacar con otra caja» (owner, 26-12-2026, #AUR903818; MOM §29.17): la visita falló, el motorizado devuelve la caja en
 * unos días y el pedido tiene que salir ya con otro. Anula en GF la guía con la caja en la calle (GF espera su
 * devolución) y crea la siguiente (`-S2`, `-S3`…), que el almacén arma desde stock.
 *
 * Primero comprueba la guía nueva en GF sin crearla: si no pasaría (cobertura, SKU, dirección), no se anula nada. Si GF
 * no la crea después de anular, se dice: queda «Crear guía en GF Courier», que la reintenta con la misma clave.
 */
export async function sendGfWithAnotherBoxFor(
  orderId: string,
  previous: { shipmentId: string; trackingId: string },
  ctx: { userId: string; reason: string; scheduledFor?: string | null },
  admin: SupabaseClient = createAdminSupabase(),
): Promise<GfAnotherBoxResult> {
  const { shipmentId, trackingId } = previous;
  if (!env.gfCourierWriteEnabled()) return { ok: false, error: "GF Courier por API está apagado (GF_COURIER_WRITE_ENABLED)." };
  const next = { userId: ctx.userId, scheduledFor: ctx.scheduledFor ?? null, replacing: shipmentId };
  const preview = await previewGfGuideFor(orderId, admin, next);
  if (!preview.ok) return { ok: false, error: preview.timedOut ? "No se anuló nada: GF Courier no respondió a tiempo. Inténtalo de nuevo."
    : `No se anuló nada. La guía nueva no se puede crear: ${withPeriod(preview.error)}` };
  const cancel = await cancelGfGuideFor(orderId, trackingId, {
    userId: ctx.userId, reason: ctx.reason, boxInStreet: true,
    note: "Sale con otra caja: guía de GF Courier anulada con la caja todavía con el motorizado, que debe devolverla a GF.",
  }, admin);
  if (!cancel.ok) return { ok: false, error: `${withPeriod(cancel.error)} No se creó la guía nueva.` };
  if (cancel.requested) return { ok: false, error: `GF todavía no confirma la anulación de ${trackingId}. No se creó la guía nueva: créala cuando GF la anule.` };
  const guide = await createGfGuideFor(orderId, { ...next, reason: `Otra caja: reemplaza a ${trackingId}. ${ctx.reason}` }, admin);
  if (guide.ok) return { ok: true, cancelled: trackingId, cancelCost: cancel.cancelCost, guide };
  return {
    ok: false, cancelled: trackingId, ...(guide.pending ? { pending: true } : {}), ...(guide.allowed ? { allowed: guide.allowed } : {}),
    error: `La guía ${trackingId} quedó anulada, pero falta la nueva: ${withPeriod(guide.error)}${guide.pending ? "" : " Corrígelo y pulsa «Crear guía en GF Courier»."}`,
  };
}

/**
 * Una persona manda el pedido por otro courier (owner, 17-11-2026, #KP206994: se creó la guía de Swayp y la de GF
 * seguía viva en «Por asignar»). Las guías GF vivas sin motorizado se anulan en GF, con el mismo `cancelGfGuideFor`
 * que «Anular guía GF»; si GF no la anula (ya tiene motorizado), no se crea la otra. El automático no anula guías.
 */
export async function cancelLiveGfForOtherCourier(
  admin: SupabaseClient, orderId: string,
  outputs: readonly { courier: string | null; delivery_status: string; guide_code: string | null }[],
  ctx: { userId: string; courier: string },
): Promise<{ ok: true; cancelled: string[]; notice: string | null } | { ok: false; error: string }> {
  const cancelled: string[] = [];
  const inactive: (typeof outputs)[number][] = [];
  for (const gf of liveGfGuides(outputs)) {
    // La guía GF que ya no es una salida activa (§4, owner 23-11-2026: «no contesta», o sin reporte pasado el día de su
    // ruta) no frena al otro courier (owner, 24-11-2026, #KP206970): se intenta anular, sin frenar (abajo).
    if (!salidaActiva(gf as unknown as SalidaExistente)) { inactive.push(gf); continue; }
    const res = await cancelGfGuideFor(orderId, gf.guide_code!, {
      userId: ctx.userId, reason: `Pasa a ${ctx.courier}`, note: `Guía de GF Courier anulada por Kapta al crear la guía de ${ctx.courier}.`,
    }, admin);
    if (!res.ok) return { ok: false, error: `GF Courier no anuló la guía ${gf.guide_code}: ${res.error} No se creó la guía de ${ctx.courier}.` };
    if (res.requested) return { ok: false, error: `GF todavía no confirma la anulación de ${gf.guide_code}. No se creó la guía de ${ctx.courier}.` };
    cancelled.push(gf.guide_code!);
  }
  const tried = await cancelInactiveGfGuides(admin, orderId, inactive, ctx.userId, ctx.courier);
  return { ok: true, cancelled: [...cancelled, ...tried.cancelled], notice: tried.leftOpenNotice };
}

/**
 * Guías GF que ya no son una salida activa pero siguen abiertas en GF (owner, 24-11-2026, #KP206846, #KP206937,
 * #KP206970: volvieron por «no contestó» y quedaron guardadas en el almacén de GF). Al sacar el pedido por otro courier,
 * Kapta las anula en GF para que desarme la caja y devuelva el producto al estante. Nunca frena: si GF no la anula (la
 * caja sigue con el motorizado), queda abierta y se dice para anularla cuando vuelva.
 */
export async function cancelInactiveGfGuides(
  admin: SupabaseClient, orderId: string,
  guides: readonly { guide_code?: string | null }[],
  userId: string | null, courier: string,
): Promise<{ cancelled: string[]; leftOpen: string[]; notice: string | null; leftOpenNotice: string | null }> {
  const cancelled: string[] = [], leftOpen: string[] = [];
  for (const gf of guides) {
    if (!gf.guide_code) continue;
    try {
      const res = await cancelGfGuideFor(orderId, gf.guide_code, {
        userId, reason: `Pasa a ${courier}`, note: `Guía de GF Courier anulada por Kapta al crear la guía de ${courier}.`,
      }, admin);
      (res.ok && !res.requested ? cancelled : leftOpen).push(gf.guide_code);
    } catch {
      leftOpen.push(gf.guide_code);
    }
  }
  const leftOpenNotice = leftOpen.length
    ? `La guía de GF Courier ${leftOpen.join(", ")} sigue abierta en GF (la caja no ha vuelto a su almacén): anúlala en «Salidas y guías» cuando vuelva.`
    : null;
  const parts = [cancelled.length ? `La guía de GF Courier ${cancelled.join(", ")} quedó anulada.` : null, leftOpenNotice].filter(Boolean);
  return { cancelled, leftOpen, notice: parts.length ? parts.join(" ") : null, leftOpenNotice };
}

/**
 * La guía GF que quedó de más se anula sola (owner, 24-11-2026, `lib/gf-ghost-guide.ts`): GF ya tiene la caja en su
 * almacén y el pedido salió con otro courier por decisión de una persona. También, desde el 26-12-2026, la de un pedido
 * que otro courier ya entregó, la haya creado quien la haya creado. `gf` es el estado actual que GF devolvió.
 * Nunca lanza: lo llaman el webhook de GF y gf-reconcile, y un fallo aquí no puede tumbar su pasada.
 */
export async function closeGhostGfGuide(
  admin: SupabaseClient, orderId: string, gf: GfOrder,
): Promise<{ closed: boolean; replacedBy?: string; error?: string }> {
  try {
    if (!gfGhostCancelable(gf)) return { closed: false };
    const tracking = (gf.tracking_id ?? "").trim();
    const { data: rows, error } = await admin.from("shipments").select("courier,guide_code,delivery_status,returned_at,created_at,closed_at").eq("order_id", orderId);
    if (error) return { closed: false, error: error.message };
    const gfRow = (rows ?? []).find((r) => r.courier === GF_COURIER && r.guide_code === tracking && ["pendiente", "en_ruta"].includes(r.delivery_status as string));
    if (!gfRow) return { closed: false };
    const others = (rows ?? []).filter((r) => r.courier !== GF_COURIER && r.guide_code);
    if (!others.length) return { closed: false };
    const { data: regs, error: regsError } = await admin.from("order_events").select("guide_code,actor")
      .eq("order_id", orderId).eq("kind", "guide_registered").in("guide_code", others.map((o) => o.guide_code as string));
    if (regsError) return { closed: false, error: regsError.message };
    // Cuándo supo Kapta de la entrega: el primer aviso «entregado» de esa guía; sin aviso, el cierre de la salida.
    const deliveredAt = new Map<string, string>();
    const deliveredCodes = others.filter((o) => o.delivery_status === "entregado").map((o) => o.guide_code as string);
    if (deliveredCodes.length) {
      const { data: done, error: doneError } = await admin.from("order_events").select("guide_code,created_at")
        .eq("order_id", orderId).eq("new_status", "entregado").in("guide_code", deliveredCodes).order("created_at", { ascending: true });
      if (doneError) return { closed: false, error: doneError.message };
      for (const e of (done ?? []) as { guide_code: string; created_at: string }[])
        if (!deliveredAt.has(e.guide_code)) deliveredAt.set(e.guide_code, e.created_at);
    }
    const byPerson = new Set(((regs ?? []) as { guide_code: string; actor: string | null }[]).filter((e) => e.actor).map((e) => e.guide_code));
    const outputs = others.map((o) => ({
      courier: o.courier as string | null, guide_code: o.guide_code as string, delivery_status: o.delivery_status as string,
      returned_at: o.returned_at as string | null, created_at: o.created_at as string, by_person: byPerson.has(o.guide_code as string),
      delivered_at: deliveredAt.get(o.guide_code as string) ?? (o.closed_at as string | null) ?? null,
    }));
    const rule = { gf, gfCreatedAt: gfRow.created_at as string, others: outputs };
    const delivered = gfDeliveredByOther(rule);
    const other = delivered ?? gfGhostReplacedBy(rule);
    if (!other) return { closed: false };
    const label = otherCourierLabel(other.courier) ?? "otro courier";
    const res = await cancelGfGuideFor(orderId, tracking, {
      userId: null, reason: delivered ? `Ya lo entregó ${label}` : `Ya salió con ${label}`,
      note: delivered ? gfDeliveredCancelNote(other) : gfGhostCancelNote(other),
    }, admin);
    if (!res.ok) return { closed: false, replacedBy: other.guide_code ?? undefined, error: res.error };
    await recomputeOrderMasterSafe(admin, [orderId]);
    return { closed: true, replacedBy: other.guide_code ?? undefined };
  } catch (cause) {
    return { closed: false, error: cause instanceof Error ? cause.message : String(cause) };
  }
}
