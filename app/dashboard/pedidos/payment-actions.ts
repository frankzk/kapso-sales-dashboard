"use server";
import { agencyShippingPaid } from "@/lib/agency-shipping";
import { hasPositivePaymentAmount, MISSING_PAYMENT_AMOUNT } from "@/lib/payment-amount";

// Pagos Yape y clave de recojo de los envíos por Shalom.
//
// El proceso: el cliente paga un ADELANTO para que el pedido se despache y, antes
// de recibir la clave con la que recoge el paquete en la agencia, paga la
// DIFERENCIA. La clave es la llave del paquete — entregarla antes de cobrar es
// perder el dinero. Por eso aquí no se confía en la interfaz: cada condición se
// vuelve a comprobar en el servidor antes de descifrar nada, y cada
// visualización queda registrada de forma imborrable (0049).

import { paymentDateNotice, paymentDateVerdict } from "@/lib/payment-date-guard";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { loadStoreCollectionAccounts } from "@/lib/collection-accounts";
import { decryptOrNull, encrypt } from "@/lib/crypto";
import { getMasterPermissions, hasOrgPermission } from "@/lib/permissions-access";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import { closeAlertsResolvedBy } from "@/lib/collection-alerts-access";
import { adjustCourierLiquidation, applyPaymentValidation } from "@/lib/payment-validation";
import { registrarConfirmacionExpresaDeAgencia } from "@/lib/confirmacion-agencia-access";
import {
  analyzeYapeVoucherFromEnv,
  extractYapeVoucherFromEnv,
} from "@/lib/vision";
import {
  checkYapeRecipient,
  describeCollectionAccount,
  yapeRecipientReadingFromVision,
  type CollectionAccount,
  type YapeRecipientCheck,
  motivoDelDesencuentro,
} from "@/lib/yape-recipient";
import { normalizePhone } from "@/lib/phone";
import { typedTheOperationNumber } from "@/lib/payment-review";
import {
  canRevealPickupKey,
  describeBlockers,
  discountException,
  DISCOUNT_EXCEPTION_MAX,
  paymentPlanProblem,
  paymentState,
  validationReleasesPickupKey,
  type PaymentSnapshot,
} from "@/lib/pickup-key";
import { KEY_MASK, keySendWindowOpen, pickupKeyMessage } from "@/lib/pickup-key-message";
import { getStoreCreds } from "@/lib/ingest";
import { deliverPickupKey, keyDeliveryContext, latestIso, liveLastInboundAt } from "@/lib/pickup-key-delivery";
import {
  describeDuplicate,
  findDuplicate,
  findOperationClash,
  normalizeManualOperationNumber,
  normalizeOperationNumber,
  type ExistingPayment,
} from "@/lib/yape-dedup";
import {
  MAX_VOUCHER_BYTES,
  VOUCHER_BUCKET,
  inspectVoucher,
} from "@/lib/voucher-inspect";
import type { OrderMasterRow } from "@/lib/types";
import { classifyOperation } from "@/lib/order-macro-stage";
import { implicitConfirmationEvent, writesImplicitConfirmation } from "@/lib/confirmation-dispatch";
import { raiseRepeatedVoucherAlert } from "@/lib/repeated-voucher-alert";
import { sendKeyForFlowPayment } from "@/lib/flow/key";
import { describeFlowReceipt, flowRegistrationStatus, type FlowReceiptCheck } from "@/lib/flow/verify";

const MASTER_PATH = "/dashboard/pedidos";
const PAYMENT_REVIEW_PATH = "/dashboard/pagos";

export interface PaymentActionState {
  error?: string;
  notice?: string;
  /** Cuando el registro se bloquea por duplicidad, qué se encontró. */
  duplicate?: { message: string; orderName: string | null; paymentId: string };
}

interface OrderContext {
  userId: string;
  storeId: string;
  orgId: string;
  row: OrderMasterRow;
}

async function authorizeOrder(orderId: string): Promise<OrderContext | null> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  const { data } = await sb.from("order_master").select("*").eq("order_id", orderId).maybeSingle();
  if (!data) return null;
  const row = data as unknown as OrderMasterRow;
  const { data: store } = await sb
    .from("stores")
    .select("org_id")
    .eq("id", row.store_id)
    .maybeSingle();
  if (!store?.org_id) return null;
  return { userId: user.id, storeId: row.store_id, orgId: String(store.org_id), row };
}

let bucketReady = false;
/**
 * Se asegura de que el bucket exista. Devuelve un mensaje si NO se pudo crear,
 * en vez de tragarse el error.
 *
 * Antes esto era un `.catch(() => {})` y el fallo se manifestaba tres líneas
 * después como un críptico "no se pudo preparar la subida": el bucket no existía
 * y nadie lo sabía. Un error que se esconde aquí reaparece disfrazado allá.
 */
async function ensureVoucherBucket(
  admin: ReturnType<typeof createAdminSupabase>,
): Promise<string | null> {
  if (bucketReady) return null;
  const { error } = await admin.storage.createBucket(VOUCHER_BUCKET, { public: false });
  // "ya existe" es el caso normal a partir de la segunda vez, no un fallo.
  const exists = error?.message?.toLowerCase().includes("already exists");
  if (error && !exists) {
    return `No se pudo preparar el almacén de comprobantes: ${error.message}`;
  }
  bucketReady = true;
  return null;
}

// ---------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------

export interface PaymentRow {
  id: string;
  order_id: string;
  kind: string;
  amount: number | null;
  operation_number: string | null;
  paid_at: string | null;
  payer_name: string | null;
  payer_phone: string | null;
  file_path: string | null;
  validation_status: string;
  registered_at: string;
  validated_at: string | null;
  notes: string | null;
  vision: unknown;
  registered_by_name?: string | null;
  validated_by_name?: string | null;
}

export interface PickupKeyPanel {
  storeId: string;
  /**
   * Las cuentas de cobro de la tienda. Viajan al navegador porque el panel
   * recalcula ahí el estado del receptor desde la auditoría guardada, y sin la
   * lista no podría distinguir «otra cuenta» de «no sabemos cuál esperar».
   */
  collectionAccounts: CollectionAccount[];
  /**
   * La clienta del pedido. Viaja por la misma razón que las cuentas: su nombre
   * leído como receptor —la nota que ella escribe en el Yape— no cuenta.
   */
  customerName: string | null;
  orderTotal: number | null;
  payments: PaymentRow[];
  paymentState: string;
  hasKey: boolean;
  canReveal: boolean;
  blockers: string;
  shares: { id: string; shared_at: string; channel: string; confirmed: boolean; note: string | null }[];
  views: { id: string; viewed_at: string; reason: string | null; override: boolean }[];
  /** Permisos del usuario actual, para que la interfaz no ofrezca lo imposible. */
  canRegister: boolean;
  canValidate: boolean;
  canViewKey: boolean;
  canManageKey: boolean;
  canOverride: boolean;
  /**
   * Puede guardar «DNI y agencia Shalom» (`saveShalomOrderDraft`): `master.edit`,
   * la misma puerta que el servidor. Lo usa el bloque de un pedido pagado por
   * web, que no tiene «Registrar un pago» que lo traiga.
   */
  canEditShalomDraft: boolean;
  /**
   * La excepción por descuento (MOM §12): si la clave está bloqueada solo
   * porque a lo validado le faltan hasta S/ 15, quien puede verla la muestra
   * dejando el motivo escrito. `eligible` se calcula aquí; el servidor lo
   * vuelve a comprobar al revelarla.
   */
  discountException: { eligible: boolean; shortfall: number; reason: string | null; max: number };
  /**
   * El envío que la clienta pagó en la agencia (S/), o null (owner, 01-11-2026,
   * lib/agency-shipping.ts): con el paquete recogido, hasta S/ 15 que le faltan
   * a lo validado. Con él, el pedido está pagado completo.
   */
  agencyShipping: number | null;
  /**
   * La guía Shalom viva del pedido, si ya existe.
   *
   * El DNI y la agencia que se apuntan acá son un BORRADOR para crear esa guía.
   * Una vez creada, la guía se lleva esos datos y los imprime en su rótulo: el
   * destinatario y el destino ya están sellados del lado de Shalom. Cambiar el
   * borrador después no cambia nada allá — solo hace que Kapta y el rótulo
   * físico digan cosas distintas, que es peor que no poder editarlo.
   */
  shalomGuide: {
    guideCode: string | null;
    codigo: string | null;
    deliveryStatus: string;
    pickupState: string | null;
  } | null;
  /**
   * La guía viva de OLVA, si el pedido va por Olva y no por Shalom: entonces el
   * paso «DNI y agencia Shalom» no pide nada y dice por dónde va.
   */
  olvaGuide: { guideCode: string | null } | null;
  /**
   * El envío automático de la clave al validar (0173), listo para que el botón
   * diga la verdad ANTES de pulsarlo.
   *
   * `preview` lleva la clave TAPADA: `loadPaymentPanel` nunca devuelve la
   * clave, y esa regla no se rompe ni para una vista previa. Sale de la misma
   * función que arma el mensaje real, así que no pueden divergir.
   */
  keyAutosend: {
    enabled: boolean;
    /** Los comprobantes cuya validación liberaría la clave. */
    unlocks: string[];
    /** Se le puede escribir texto libre ahora mismo (ventana de 24 h). */
    windowOpen: boolean;
    preview: string;
  };
}

/** Estado completo del panel de pagos y clave. NUNCA devuelve la clave. */
export async function loadPaymentPanel(
  orderId: string,
): Promise<{ panel: PickupKeyPanel } | { error: string }> {
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const [perms, canValidatePayment] = await Promise.all([
    getMasterPermissions(),
    hasOrgPermission(ctx.orgId, "payments.validate"),
  ]);
  const sb = await createServerSupabase();

  // `shalom_pickup_keys` NO se pide acá: `authenticated` no tiene ni policy
  // (0049) ni privilegio (0053), así que esa consulta solo podía devolver error.
  // La existencia de la clave se pregunta más abajo con el service role, que es
  // lo único que se expone — nunca su contenido.
  const [paymentsRes, sharesRes, viewsRes, shalomRes] = await Promise.all([
    sb.from("order_payments").select("*").eq("order_id", orderId).order("registered_at"),
    sb.from("pickup_key_shares").select("*").eq("order_id", orderId).order("shared_at", { ascending: false }),
    sb.from("pickup_key_views").select("id,viewed_at,reason,override").eq("order_id", orderId).order("viewed_at", { ascending: false }).limit(50),
    sb
      .from("shipments")
      .select("courier,guide_code,shalom_codigo,delivery_status,pickup_state,custody_state,created_at")
      .eq("order_id", orderId)
      .in("courier", ["shalom", "olva"])
      .order("created_at", { ascending: false }),
  ]);

  // UN FALLO DE LECTURA NO ES UNA RESPUESTA.
  //
  // `data ?? []` convertía cualquier error —permiso, red, PostgREST— en una
  // lista vacía, y la lista vacía se imprime como "Todavía no se ha cargado
  // ningún comprobante" y "S/ 0.00 validados": dos afirmaciones sobre el dinero
  // del cliente fabricadas a partir de una consulta que nunca respondió. Es lo
  // que se vio en #AUR175525, con el comprobante ya registrado en la base.
  //
  // Fallar acá es lo correcto: el panel enseña el error y ofrece reintentar. Eso
  // es una pantalla honesta; "no hay pagos" no lo es. Las tres consultas de
  // auditoría entran en la misma regla: "nadie consultó la clave" leído de una
  // consulta caída es la misma mentira en el marco de seguridad.
  const reads: { what: string; error: { message: string } | null }[] = [
    { what: "los pagos", error: paymentsRes.error },
    { what: "las entregas de la clave", error: sharesRes.error },
    { what: "el historial de consultas de la clave", error: viewsRes.error },
    { what: "las guías de Shalom", error: shalomRes.error },
  ];
  const failed = reads.find((r) => r.error);
  if (failed?.error) return { error: `No se pudo leer ${failed.what}: ${failed.error.message}` };

  const payments = (paymentsRes.data ?? []) as unknown as PaymentRow[];
  const admin = createAdminSupabase();
  const { data: keyRow } = await admin
    .from("shalom_pickup_keys")
    .select("order_id")
    .eq("order_id", orderId)
    .maybeSingle();

  const snapshots: PaymentSnapshot[] = payments.map((p) => ({
    id: p.id,
    kind: p.kind,
    validation_status: p.validation_status,
    order_id: p.order_id,
    amount: p.amount,
  }));
  const keyCtx = {
    orderId,
    generalStatus: ctx.row.general_status,
    pickupState: ctx.row.pickup_state,
    payments: snapshots,
    orderTotal: ctx.row.order_total,
    hasKey: Boolean(keyRow),
    // El dinero pudo entrar por el checkout: exigirle comprobantes a un pedido
    // ya pagado es pedirle al cliente que pague otra vez para poder recoger.
    paymentFacts: {
      financialStatus: ctx.row.financial_status,
      totalRefunded: ctx.row.total_refunded,
      paymentState: ctx.row.payment_state,
      paymentGateway: ctx.row.payment_gateway,
    },
  };
  const verdict = canRevealPickupKey(keyCtx);

  // Solo una guía VIVA sella el borrador. Una anulada no: después de anular hay
  // que poder corregir el DNI o la agencia y volver a crear, que es exactamente
  // lo que manda hacer el modal cuando algo salió mal.
  type ShalomShipmentRow = {
    courier: string;
    guide_code: string | null;
    shalom_codigo: string | null;
    delivery_status: string;
    pickup_state: string | null;
    custody_state: string | null;
  };
  const agencyRows = (shalomRes.data as ShalomShipmentRow[] | null) ?? [];
  const isLive = (row: ShalomShipmentRow) =>
    row.custody_state !== "devuelto" && ["pendiente", "en_ruta", "por_preparar"].includes(row.delivery_status);
  const shalomLive = agencyRows.find((row) => row.courier === "shalom" && isLive(row));
  // UN PEDIDO QUE YA VA POR OLVA no necesita el destino de Shalom (owner,
  // 01-11-2026, #KP143233): el paso 1 pedía DNI y agencia de Shalom a un pedido
  // con su guía de Olva creada. Con una guía viva de Olva, el paso lo dice.
  const olvaLive = shalomLive ? undefined : agencyRows.find((row) => row.courier === "olva" && isLive(row));
  const shalomGuide: PickupKeyPanel["shalomGuide"] = shalomLive
    ? {
        guideCode: shalomLive.guide_code,
        codigo: shalomLive.shalom_codigo,
        deliveryStatus: shalomLive.delivery_status,
        pickupState: shalomLive.pickup_state,
      }
    : null;

  // Las cuentas de cobro viajan con el panel: el navegador recalcula ahí el
  // estado del receptor de cada comprobante y sin la lista no podría hacerlo.
  const collectionAccounts = await loadStoreCollectionAccounts(
    createAdminSupabase(),
    ctx.storeId,
  );

  // Qué haría el botón si se pulsara ahora. Se calcula aquí y no en el
  // navegador porque la regla de quién libera la clave vive en el servidor, y
  // porque la ventana de 24 h se sabe leyendo cuándo escribió ella.
  const creds = await getStoreCreds(ctx.storeId, admin);
  const autosendOn = Boolean(
    creds?.shalom_pickup_key_autosend_enabled &&
      creds.kapso_api_key &&
      (creds.shalom_transit_phone_number_id ?? creds.whatsapp_phone_number_id),
  );
  const unlocks = autosendOn
    ? payments.filter((p) => validationReleasesPickupKey(keyCtx, p.id)).map((p) => p.id)
    : [];
  let keyWindowOpen = false;
  let keyPreview = "";
  if (unlocks.length) {
    const delivery = await keyDeliveryContext(admin, ctx.storeId, orderId, ctx.row.pickup_state);
    let entrante = latestIso(
      delivery.lastInboundAt,
      // El propio comprobante que se va a validar, si llegó por WhatsApp: es el
      // mensaje de la clienta aunque todavía no haya dejado otro rastro.
      ...payments
        .filter((p) => unlocks.includes(p.id) && visionSource(p.vision) === "wa_cobranza_shalom")
        .map((p) => p.registered_at),
    );
    // Lo mismo que hará el envío: si por aquí consta cerrada, se le pregunta a
    // Kapso, para que la pantalla no anuncie una ventana cerrada con el chat abierto.
    const sender = creds?.shalom_transit_phone_number_id ?? creds?.whatsapp_phone_number_id;
    if (!keySendWindowOpen(entrante, new Date().toISOString()) && delivery.phone && creds?.kapso_api_key && sender) {
      entrante = latestIso(entrante, await liveLastInboundAt(creds.kapso_api_key, delivery.phone, sender));
    }
    keyWindowOpen = keySendWindowOpen(entrante, new Date().toISOString());
    keyPreview = pickupKeyMessage(delivery.facts, KEY_MASK);
  }

  const agencyShipping = agencyShippingPaid({
    operation: ctx.row.macro_operation,
    pickedUp: ctx.row.pickup_state === "recogido" || ctx.row.general_status === "entregado",
    payments: snapshots,
    orderTotal: ctx.row.order_total,
  });

  return {
    panel: {
      storeId: ctx.storeId,
      collectionAccounts,
      customerName: ctx.row.customer_name,
      orderTotal: ctx.row.order_total,
      payments,
      paymentState: agencyShipping !== null ? "pago_completo" : paymentState(snapshots, ctx.row.order_total),
      agencyShipping,
      hasKey: Boolean(keyRow),
      canReveal: verdict.allowed,
      blockers: describeBlockers(verdict),
      shares: (sharesRes.data ?? []) as PickupKeyPanel["shares"],
      views: (viewsRes.data ?? []) as PickupKeyPanel["views"],
      canRegister: perms.can("shalom.register_payment"),
      canValidate: canValidatePayment,
      canViewKey: perms.can("shalom.reveal_pickup_key"),
      canManageKey: perms.can("shalom.view_pickup_key"),
      canOverride: perms.can("shalom.override_payment_validation"),
      canEditShalomDraft: perms.can("master.edit"),
      discountException: { ...discountException(keyCtx), max: DISCOUNT_EXCEPTION_MAX },
      shalomGuide,
      olvaGuide: olvaLive ? { guideCode: olvaLive.guide_code } : null,
      keyAutosend: {
        enabled: autosendOn,
        unlocks,
        windowOpen: keyWindowOpen,
        preview: keyPreview,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Registro del comprobante
// ---------------------------------------------------------------------------

/**
 * URL firmada para subir el comprobante directamente al bucket privado. Igual
 * que en Leads (app/dashboard/leads/actions.ts): evita el límite de ~4,5 MB del
 * cuerpo de un Server Action y no expone el bucket.
 */
export async function createVoucherUpload(
  orderId: string,
  contentType: string,
  filename: string,
): Promise<{ path: string; token: string } | { error: string }> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.register_payment")) return { error: "Tu rol no permite registrar pagos." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!contentType.startsWith("image/")) return { error: "El comprobante debe ser una imagen." };

  const admin = createAdminSupabase();
  const bucketError = await ensureVoucherBucket(admin);
  if (bucketError) return { error: bucketError };
  const ext = (filename.split(".").pop() ?? "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  const path = `${ctx.storeId}/${orderId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { data, error } = await admin.storage.from(VOUCHER_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: error?.message ?? "No se pudo preparar la subida." };
  return { path: data.path, token: data.token };
}

/**
 * Lee la imagen ya subida y le pide a Claude que confirme que es un comprobante
 * Yape real (lib/vision.ts, el mismo que ya usa la alerta de Leads). Nunca
 * lanza: si la visión no está disponible, el comprobante sigue su camino y lo
 * valida una persona.
 */
export interface VoucherPrefillFields {
  operationNumber: string | null;
  /** Con qué cuenta de cobro encajó el receptor, si encajó con alguna. */
  recipientAccount: CollectionAccount | null;
  amount: number | null;
  paidAt: string | null;
  payerName: string | null;
  recipientName: string | null;
  recipientPhoneLastDigits: string | null;
  recipientCheck: YapeRecipientCheck;
  /** La lectura vino invertida —pagador y receptor cambiados— y se corrigió. */
  recipientSwapped: boolean;
  /** Nombre de la clienta leído como receptor (la nota del Yape); no contó. */
  recipientIgnoredName: string | null;
  /** Captura de quien recibió («Te yapearon»). */
  recipientReceivedView: boolean;
  /** Esa captura trae el aviso de Yape Empresa: es de nuestra cuenta. */
  recipientYapeEmpresa: boolean;
  /** Constancia de Flow: lo que dijo Flow de su «Nº de orden» (MOM §12). */
  flow: FlowReceiptCheck | null;
}

/**
 * Lee un comprobante antes de registrarlo para que el operador pueda revisar y
 * corregir los datos. La ruta debe pertenecer al pedido actual: no aceptamos
 * una ruta arbitraria del bucket privado enviada desde el navegador.
 */
export async function readVoucherFields(
  orderId: string,
  path: string,
): Promise<
  | { fields: VoucherPrefillFields; isVoucher: boolean; notice: string }
  | { error: string }
> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.register_payment")) {
    return { error: "Tu rol no permite registrar pagos." };
  }
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!path.startsWith(`${ctx.storeId}/${orderId}/`)) {
    return { error: "El comprobante no pertenece a este pedido." };
  }

  const inspection = await inspectVoucher(
    createAdminSupabase(),
    path,
    ctx.storeId,
    ctx.row.customer_name,
  );
  if (!inspection.ok) {
    return {
      error:
        "No se pudo leer la imagen automáticamente. Revisa la API key de Anthropic " +
        "o completa los campos manualmente.",
    };
  }

  const found = [
    inspection.fields.operationNumber && "nº de operación",
    inspection.fields.amount !== null && "monto",
    inspection.fields.paidAt && "fecha y hora",
    // El titular que devuelve Yape es quien PAGÓ. No se presenta como señal de
    // la cuenta receptora porque eso confundiría al operador: la validación de
    // Grupo GF usa exclusivamente recipientName + recipientPhoneLastDigits.
    inspection.fields.payerName && "nombre del pagador",
    inspection.fields.recipientReceivedView && inspection.fields.recipientYapeEmpresa
      ? "captura de nuestro Yape Empresa («Te yapearon»)"
      : inspection.fields.recipientCheck === "verified" && "receptor verificado",
  ].filter(Boolean);

  // Constancia de Flow: lo que importa no es qué se leyó sino qué dijo Flow.
  if (inspection.fields.flow) {
    return {
      fields: inspection.fields,
      isVoucher: inspection.isVoucher,
      notice: describeFlowReceipt(inspection.fields.flow),
    };
  }

  return {
    fields: inspection.fields,
    isVoucher: inspection.isVoucher,
    notice: found.length
      ? `Datos encontrados: ${found.join(", ")}. Revísalos antes de registrar.`
      : "La imagen se leyó, pero no se encontraron datos seguros. Complétalos manualmente.",
  };
}

export interface RegisterPaymentInput {
  kind: "adelanto" | "diferencia" | "total";
  amount: number | null;
  operationNumber: string | null;
  paidAt: string | null;
  payerName: string | null;
  payerPhone: string | null;
  /** Ruta en el bucket, devuelta por createVoucherUpload. */
  path: string | null;
  /** sha256 del archivo, calculado en el navegador. */
  sha256: string | null;
  notes?: string | null;
}

/**
 * Registra un comprobante. Antes de insertar comprueba la duplicidad: si el
 * pago ya existe se BLOQUEA, se dice a qué pedido pertenece y qué datos
 * coinciden, y queda constancia de quién intentó volver a registrarlo.
 */
export async function registerPayment(
  orderId: string,
  input: RegisterPaymentInput,
): Promise<PaymentActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.register_payment")) return { error: "Tu rol no permite registrar pagos." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!["adelanto", "diferencia", "total"].includes(input.kind)) {
    return { error: "Tipo de pago inválido." };
  }

  const admin = createAdminSupabase();
  // Se lee la imagen ANTES de buscar duplicados: si el operador no tecleó el nº
  // de operación pero la imagen lo trae, ese dato entra en la comprobación. Sin
  // él, un mismo Yape recortado podría colarse en dos pedidos.
  const vision = await inspectVoucher(admin, input.path, ctx.storeId, ctx.row.customer_name);
  // Una operación escrita por una persona puede ser corta (p. ej. 5782).
  // El OCR mantiene el umbral estricto para no confundir el código de
  // seguridad de tres dígitos con el nº de operación.
  const typedOperation = normalizeManualOperationNumber(input.operationNumber);
  const readOperation = normalizeOperationNumber(vision.fields.operationNumber, {
    labelled: Boolean(vision.fields.operationLabel),
  });
  const identityDiscrepancy = Boolean(
    readOperation && typedOperation && readOperation !== typedOperation,
  );
  // Con una imagen legible, la identidad transaccional de la imagen manda.
  // Esto evita que valores de un comprobante anterior, todavía presentes en el
  // navegador, contaminen el nuevo pago y provoquen falsos duplicados.
  const operation = readOperation ?? typedOperation;
  // En el uso normal se respetan las correcciones humanas posteriores al OCR.
  // Solo si la operación del formulario pertenece claramente a otra imagen se
  // descartan también sus campos relacionados y se toma la lectura actual.
  const amount = identityDiscrepancy
    ? vision.fields.amount ?? input.amount
    : input.amount ?? vision.fields.amount;
  const paidAt = identityDiscrepancy
    ? vision.fields.paidAt ?? input.paidAt
    : input.paidAt ?? vision.fields.paidAt;
  const payerName = identityDiscrepancy
    ? vision.fields.payerName ?? input.payerName
    : input.payerName ?? vision.fields.payerName;
  const payerPhone = normalizePhone(input.payerPhone);

  const { data: currentPayments, error: currentPaymentsError } = await admin
    .from("order_payments")
    .select("kind,validation_status,amount")
    .eq("order_id", orderId)
    .neq("validation_status", "rechazado");
  // Acá el fallo de lectura no solo desinforma: abre la puerta. Sin esta
  // comprobación, un error deja `existingAmount` en 0 y `liveKinds` vacío, y
  // `paymentPlanProblem` ve un pedido sin ningún pago — deja entrar un segundo
  // adelanto, o un "total" encima de lo ya cobrado.
  if (currentPaymentsError) {
    return {
      error: `No se pudieron leer los pagos ya registrados de este pedido (${currentPaymentsError.message}). Vuelve a intentarlo.`,
    };
  }
  const liveKinds = new Set(
    ((currentPayments ?? []) as { kind: string; validation_status: string; amount: number | null }[])
      .map((p) => p.kind),
  );
  const existingAmount = (
    (currentPayments ?? []) as { kind: string; validation_status: string; amount: number | null }[]
  ).reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  const planProblem = paymentPlanProblem({
    kind: input.kind,
    existingKinds: [...liveKinds],
    existingAmount,
    amount: amount ?? null,
    orderTotal: ctx.row.order_total,
  });
  if (planProblem) return { error: planProblem };

  const candidate = {
    order_id: orderId,
    kind: input.kind,
    amount,
    operation_number: operation,
    paid_at: paidAt,
    payer_name: payerName,
    payer_phone: payerPhone,
    file_sha256: input.sha256,
  };

  // Candidatos a duplicado: por nº de operación, por huella o por monto. La
  // consulta va por el service role A PROPÓSITO — un comprobante reutilizado en
  // la tienda de otro dueño debe detectarse igual, y RLS lo ocultaría.
  const existing: ExistingPayment[] = [];
  const seen = new Set<string>();
  const lookupErrors: string[] = [];
  const push = (res: { data: unknown; error: { message: string } | null }) => {
    // Una consulta caída deja `existing` corta, y `findDuplicate` responde "no
    // hay duplicado" por falta de datos en vez de por hecho comprobado. Los
    // índices únicos de 0049 tapan el nº de operación y la huella, pero la
    // tercera señal —mismo monto y misma fecha— no tiene índice detrás: ahí el
    // silencio se cobra dos veces el mismo Yape.
    if (res.error) {
      lookupErrors.push(res.error.message);
      return;
    }
    for (const r of (res.data ?? []) as ExistingPayment[]) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        existing.push(r);
      }
    }
  };
  const COLUMNS =
    "id,order_id,kind,amount,operation_number,paid_at,payer_name,payer_phone,file_sha256,validation_status";
  if (operation) {
    push(await admin.from("order_payments").select(COLUMNS).eq("operation_number", operation));
  }
  if (input.sha256) {
    push(await admin.from("order_payments").select(COLUMNS).eq("file_sha256", input.sha256));
  }
  if (amount !== null && amount !== undefined) {
    push(await admin.from("order_payments").select(COLUMNS).eq("amount", amount));
  }
  if (lookupErrors.length) {
    return {
      error: `No se pudo comprobar si el comprobante ya estaba usado (${lookupErrors.join("; ")}). No se registró nada; vuelve a intentarlo.`,
    };
  }

  // Nombre del pedido en conflicto, para poder decirle al operador dónde está.
  const verdict = findDuplicate(candidate, existing);
  if (verdict.duplicate && verdict.conflict) {
    const { data: conflictOrder } = await admin
      .from("order_master")
      .select("order_name")
      .eq("order_id", verdict.conflict.order_id)
      .maybeSingle();
    const conflict = {
      ...verdict.conflict,
      order_name: (conflictOrder as { order_name: string | null } | null)?.order_name ?? null,
    };
    const message = describeDuplicate({ ...verdict, conflict });

    // Queda constancia del intento, aunque no se registre el pago.
    await admin.from("order_events").insert({
      store_id: ctx.storeId,
      order_id: orderId,
      kind: "payment",
      actor: ctx.userId,
      source: "manual",
      reason: "posible_duplicado",
      note: `Intento de registrar un comprobante ya usado. ${message}`,
      payload: { signals: verdict.signals, conflict_payment_id: verdict.conflict.id },
    });

    // Un comprobante que ya paga OTRO pedido es la alerta urgente (0226): se
    // bloqueó, pero alguien intentó cobrar dos pedidos con el mismo papel.
    if (!verdict.sameOrder) {
      await raiseRepeatedVoucherAlert(admin, {
        storeId: ctx.storeId,
        orderId,
        orderName: ctx.row.order_name,
        alsoIn: [conflict.order_name ?? "otro pedido"],
        operation,
        fileSha256: input.sha256 ?? null,
        amount,
        source: "subida_manual",
        actions: ["Se bloqueó al subirlo: no se registró."],
      });
    }

    return {
      error: message,
      duplicate: {
        message,
        orderName: conflict.order_name,
        paymentId: verdict.conflict.id,
      },
    };
  }

  // Un comprobante sin nº de operación NO se puede validar (ver validatePayment):
  // es el único dato que garantiza que ese Yape no se reutilice en otro pedido.
  // Entra como "información incompleta" para que alguien lo complete a mano.
  // Tampoco se rechaza solo un comprobante que la visión no reconoce: la imagen
  // por sí sola nunca vale como pago validado (§"Estados de validación").
  // Un Yape de días antes de crearse el pedido no lo paga: es de otra venta.
  // Va a revisión administrativa con el motivo (lib/payment-date-guard.ts).
  const dateVerdict = paymentDateVerdict(paidAt, ctx.row.order_created_at);
  // Constancia de Flow (MOM §12, 14-10-2026): si Flow confirmó la orden pagada
  // en nuestra cuenta, entra validada por la pasarela, igual que un pago por
  // link de Kapta. Si Flow la tiene sin pagar, es una constancia que no
  // corresponde a dinero: revisión administrativa.
  const flowCheck = vision.fields.flow;
  if (flowCheck?.state === "pagado") {
    // El mismo pago pudo entrar ya por un link de Kapta (lib/flow/confirm.ts),
    // que no escribe nº de operación: se busca por la orden de Flow.
    const { data: viaLink } = await admin
      .from("flowcl_payment_links")
      .select("order_id, payment_id")
      .eq("flow_order", Number(flowCheck.flowOrder))
      .not("payment_id", "is", null)
      .limit(1)
      .maybeSingle();
    if (viaLink) {
      const { data: otro } = await admin
        .from("order_master")
        .select("order_name")
        .eq("order_id", (viaLink as { order_id: string }).order_id)
        .maybeSingle();
      return {
        error: `Ese pago de Flow (orden ${flowCheck.flowOrder}) ya entró por el link de cobro de ${
          (otro as { order_name: string | null } | null)?.order_name ?? "otro pedido"
        }. No se registró de nuevo.`,
      };
    }
  }
  const flowStatus = flowRegistrationStatus(flowCheck, {
    operation,
    amount: amount ?? null,
    identityDiscrepancy,
    tooEarly: dateVerdict.tooEarly,
  });
  // Un pago que Flow confirmó entra como pendiente y se valida acto seguido
  // por `applyPaymentValidation`, el mismo camino de toda validación: cierra la
  // liquidación del courier, confirma la agencia y cierra alertas. Escribir
  // «validado» directo en el insert se saltaría todo eso.
  const status =
    flowStatus === "validado"
      ? "pendiente_revision"
      : flowStatus === "revision_admin" ||
          vision.fields.recipientCheck === "mismatch" ||
          identityDiscrepancy || dateVerdict.tooEarly
        ? "revision_admin"
        : !operation || !hasPositivePaymentAmount(amount) || (vision.ok && !vision.isVoucher)
          ? "info_incompleta"
          : "pendiente_revision";

  const { data: inserted, error } = await admin.from("order_payments").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    kind: input.kind,
    amount,
    operation_number: operation,
    paid_at: paidAt,
    payer_name: payerName,
    payer_phone: payerPhone,
    file_path: input.path,
    file_sha256: input.sha256,
    validation_status: status,
    registered_by: ctx.userId,
    notes:
      flowStatus === "validado" && flowCheck
        ? [input.notes, describeFlowReceipt(flowCheck).replace(" Al registrarlo entra validado por la pasarela.", "")]
            .filter(Boolean)
            .join(" · ")
        : input.notes ?? null,
    vision: {
      ...vision.payload,
      reconciliation: {
        typed_operation: typedOperation,
        extracted_operation: readOperation,
        used_operation: operation,
        discrepancy: identityDiscrepancy,
        paid_days_before_order: dateVerdict.daysBefore,
        paid_too_early: dateVerdict.tooEarly,
      },
    },
  })
    .select("id, vision")
    .single();
  if (error) {
    // Los índices únicos de 0049 son la última línea: si dos operadores suben el
    // mismo comprobante a la vez, uno de los dos choca aquí.
    if ((error as { code?: string }).code === "23505") {
      return { error: "Ese comprobante ya está registrado en el sistema." };
    }
    return { error: error.message };
  }

  // Alguien subió el comprobante a mano: si había una alerta de «llegó plata y
  // no se supo de qué pedido es» para ese celular, ya está resuelta.
  {
    const { data: pedido } = await admin
      .from("orders")
      .select("customer_phone")
      .eq("id", orderId)
      .maybeSingle();
    await closeAlertsResolvedBy(
      admin,
      {
        storeId: ctx.storeId,
        orderId,
        phone: (pedido as { customer_phone?: string | null } | null)?.customer_phone ?? null,
      },
      "el comprobante se registró a mano",
    );
  }

  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    kind: "payment",
    actor: ctx.userId,
    source: "manual",
    note:
      flowStatus === "validado"
        ? `Pago con Flow de ${input.kind} registrado (S/ ${amount}).`
        : `Yape de ${input.kind} registrado${input.amount ? ` (S/ ${input.amount})` : ""}.`,
  });

  // EL ADELANTO CONFIRMA (MOM §6.2, 17-11-2026). En Provincia COD, lo que sale
  // hoy con adelanto no pasa por «Confirmado · programar salida»: el comprobante
  // es la confirmación, y queda escrita con quien lo subió. Un comprobante que
  // va a revisión administrativa (otra cuenta, de días antes, datos cruzados) no
  // confirma nada todavía. Una vez por pedido.
  if ((input.kind === "adelanto" || input.kind === "total") && status !== "revision_admin") {
    const operation = ctx.row.macro_operation ?? classifyOperation(ctx.row);
    if (writesImplicitConfirmation({ operation, actor: ctx.userId, automatic: false, alreadyConfirmed: false })) {
      const { data: confirmed, error: confirmedError } = await admin
        .from("order_events")
        .select("id")
        .eq("order_id", orderId)
        .eq("kind", "confirmed")
        .limit(1);
      if (!confirmedError && !(confirmed ?? []).length) {
        await admin.from("order_events").insert(
          implicitConfirmationEvent({
            storeId: ctx.storeId,
            orderId,
            actor: ctx.userId,
            via: input.kind === "total" ? "pago_total" : "adelanto",
            occurredAt: new Date().toISOString(),
          }),
        );
      }
    }
  }

  // VALIDADO POR LA PASARELA. Sin persona (`actor` NULL), como el cruce con el
  // estado de cuenta: lo validó Flow, y la línea de tiempo lo dice.
  if (flowStatus === "validado" && flowCheck?.state === "pagado" && inserted) {
    const row = inserted as { id: string; vision: unknown };
    const applied = await applyPaymentValidation(admin, {
      payment: {
        id: row.id,
        order_id: orderId,
        kind: input.kind,
        validation_status: "pendiente_revision",
        amount: amount ?? null,
        vision: row.vision,
      },
      who: { storeId: ctx.storeId, actor: null, source: "flow" },
      note:
        `${describeFlowReceipt(flowCheck).replace(" Al registrarlo entra validado por la pasarela.", "")} ` +
        "Validado por la pasarela: Flow confirma el dinero en la cuenta.",
      payload: { flow: flowCheck },
      liquidationNote: "Cobro confirmado por Flow: el dinero de este pedido está confirmado.",
      onlyIfStatus: "pendiente_revision",
    });
    // Validado por la pasarela, la clave sale como con el estado de cuenta de
    // Yape: solo si este pago completa el pedido (lib/pickup-key-delivery.ts).
    const key = applied.ok
      ? await sendKeyForFlowPayment(admin, { storeId: ctx.storeId, orderId, paymentId: row.id })
      : null;
    revalidatePath(MASTER_PATH);
    revalidatePath(PAYMENT_REVIEW_PATH);
    if (applied.ok) {
      return {
        notice:
          "Pago de Flow verificado con la pasarela: quedó registrado y validado." +
          (key?.sent || key?.pending ? ` ${key.note}` : ""),
      };
    }
    return {
      notice: `Pago de Flow registrado, pero no se pudo validar solo (${applied.error}). Valídalo desde la bandeja.`,
    };
  }

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  revalidatePath(PAYMENT_REVIEW_PATH);

  if (flowCheck && flowCheck.state !== "pagado") {
    return { notice: `Comprobante cargado. ${describeFlowReceipt(flowCheck)}` };
  }

  // `vision.ok === false` NO significa "la imagen no se entiende": significa que
  // el lector no llegó a correr — clave de Anthropic ausente o inválida, modelo
  // mal escrito, o la API caída. Culpar a la captura en ese caso manda al equipo
  // a perseguir al cliente por una foto que estaba perfecta.
  if (!vision.ok) {
    return {
      notice:
        "Comprobante cargado, pero NO se pudo leer la imagen automáticamente: " +
        "revisa la API key de Anthropic en Ajustes de la tienda. " +
        "Mientras tanto, escribe el nº de operación y el monto a mano.",
    };
  }
  if (!operation) {
    return {
      notice:
        "Comprobante cargado, pero SIN nº de operación: no se puede validar así. " +
        "Si la captura está recortada, pide al cliente el comprobante completo o " +
        "escribe el nº de operación a mano en el pago.",
    };
  }
  if (status === "info_incompleta") {
    return {
      notice: "Comprobante cargado, pero la imagen no parece un Yape: queda para revisión.",
    };
  }
  if (dateVerdict.tooEarly) {
    return { notice: `Comprobante cargado. ${paymentDateNotice(dateVerdict)}` };
  }
  if (vision.fields.recipientCheck === "mismatch") {
    return {
      notice:
        "Comprobante cargado, pero el receptor no coincide con Grupo GF S.A.C. · ***309. " +
        "Quedó en revisión administrativa y no debe validarse sin revisar la imagen.",
    };
  }
  if (identityDiscrepancy) {
    return {
      notice:
        `Comprobante cargado usando la operación leída en la imagen (${operation}); ` +
        `se descartó el valor escrito (${typedOperation}) porque no coincidía. ` +
        "Quedó en revisión administrativa.",
    };
  }
  const autofilled = [
    !input.operationNumber && vision.fields.operationNumber && "nº de operación",
    input.amount === null && vision.fields.amount !== null && "monto",
    !input.paidAt && vision.fields.paidAt && "fecha y hora",
  ].filter(Boolean);
  return {
    notice: autofilled.length
      ? `Comprobante cargado (se leyó de la imagen: ${autofilled.join(", ")}). Falta validarlo.`
      : "Comprobante cargado. Falta validarlo.",
  };
}

// ---------------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------------

async function loadPayment(paymentId: string) {
  const admin = createAdminSupabase();
  const { data } = await admin
    .from("order_payments")
    .select(
      "id,order_id,store_id,kind,amount,validation_status,operation_number," +
        "operation_completed_by,vision,notes,registered_at",
    )
    .eq("id", paymentId)
    .maybeSingle();
  return data as
    | {
        id: string;
        order_id: string;
        store_id: string;
        kind: string;
        validation_status: string;
        amount: number | null;
        operation_number: string | null;
        /** Quién lo transcribió a mano; nulo si lo leyó la visión. */
        operation_completed_by: string | null;
        vision: unknown;
        notes: string | null;
        /** Cuándo entró. Si vino por WhatsApp, es cuándo escribió la clienta. */
        registered_at: string;
      }
    | null;
}

/**
 * El cierre (o la reapertura) de la liquidación del cobro del courier, hecho
 * por una persona desde la bandeja. La regla y su porqué viven en
 * `adjustCourierLiquidation` (lib/payment-validation.ts): el cruce con el
 * estado de cuenta de Yape la usa igual.
 */
async function ajustarLiquidacionDelCobro(
  admin: ReturnType<typeof createAdminSupabase>,
  ctx: { storeId: string; userId: string },
  payment: { order_id: string; kind: string; vision?: unknown },
  cerrada: boolean,
  note: string,
): Promise<void> {
  await adjustCourierLiquidation(
    admin,
    { storeId: ctx.storeId, actor: ctx.userId, source: "manual" },
    payment,
    cerrada,
    note,
  );
}

/**
 * Marca un pago como validado. Es lo que habilita la clave, así que va aparte.
 *
 * LA EXCEPCIÓN DE LA CUENTA RECEPTORA VIVE AQUÍ DENTRO, y no en una acción
 * aparte, a propósito. `overridePaymentValidation` ya podía escribir
 * `validation_status = 'validado'` a mano, pero por ese camino el pago quedaba
 * sin `validated_by`, sin `validated_at`, sin el asiento de liquidación del
 * cobro del courier y sin la confirmación expresa de agencia — y saltándose de
 * paso las dos barreras que protegen el dinero: el nº de operación obligatorio
 * y la regla de cuatro ojos. Un pago «validado» sin nada de eso es peor que el
 * atasco que venía a resolver.
 *
 * Con la excepción aquí, el camino es UNO SOLO: todas las barreras se aplican
 * igual, y lo único que cambia es que el desencuentro de la cuenta receptora
 * deja de cerrar la puerta cuando un administrador escribe por qué. Las dos
 * mitades no pueden separarse con el tiempo porque no hay dos mitades.
 */
export async function validatePayment(
  paymentId: string,
  opts: { sendKey?: boolean; recipientExceptionReason?: string | null } = {},
): Promise<PaymentActionState> {
  const payment = await loadPayment(paymentId);
  if (!payment) return { error: "Pago no encontrado." };
  const ctx = await authorizeOrder(payment.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!(await hasOrgPermission(ctx.orgId, "payments.validate"))) {
    return { error: "No estas autorizado para validar pagos." };
  }
  // Sin nº de operación no hay forma de garantizar que este mismo Yape no se
  // use en otro pedido: el índice único no puede actuar sobre un nulo. Es la
  // condición que cierra el hueco de la captura recortada.
  if (!payment.operation_number) {
    return {
      error:
        "Este pago no tiene nº de operación, así que no se puede validar. " +
        "Complétalo a mano (o pide el comprobante completo si la captura está recortada) " +
        "con «Corregir pago».",
    };
  }
  if(!hasPositivePaymentAmount(payment.amount))return {error:MISSING_PAYMENT_AMOUNT};
  // CUATRO OJOS SOBRE EL DATO QUE DETECTA DUPLICADOS. Un nº de operación
  // transcrito a mano puede llevar un dígito cambiado, y eso no falla el día
  // que se escribe: el índice único no choca con nada porque el número que se
  // guardó no existe. Sale meses después, como un cobro repetido que nadie cazó.
  //
  // Revisar mejor no es una defensa; que lo mire otra persona sí. Solo aplica
  // cuando hubo transcripción humana: si el número lo leyó la visión,
  // `operation_completed_by` es nulo y no hay nada que contrastar.
  if (typedTheOperationNumber(payment.operation_completed_by, ctx.userId)) {
    return {
      error:
        "Escribiste tú el nº de operación de este pago, así que tiene que validarlo otra " +
        "persona. Es el dato con el que se detectan los pagos duplicados: quien lo " +
        "transcribe no puede ser quien lo da por bueno.",
    };
  }
  const admin = createAdminSupabase();
  // Se recalcula contra las cuentas de cobro VIVAS de la tienda, no contra el
  // `recipient_check` que quedó escrito el día de la carga: así, dar de alta una
  // cuenta destraba también lo que ya estaba cargado.
  const accounts = await loadStoreCollectionAccounts(admin, payment.store_id);
  // Con el nombre de la clienta: si el lector copió como receptor la nota que
  // ella escribió en el Yape, ese nombre no cuenta (ver `nameIsTheCustomers`).
  const recipient = yapeRecipientReadingFromVision(
    payment.vision,
    accounts,
    ctx.row.customer_name,
  );
  const recipientException = opts.recipientExceptionReason?.trim() || null;
  if (recipient.status === "mismatch") {
    // El aviso dice QUÉ señal falló. Antes decía «el destinatario o el celular
    // no coincide» y ese «o» dejaba a quien revisa sin saber cuál mirar.
    const motivo =
      motivoDelDesencuentro(recipient, accounts) ??
      "El destinatario leído no coincide con ninguna cuenta de cobro.";
    if (!recipientException) {
      return {
        error:
          `No se puede validar. ${motivo} ` +
          "Si el dinero sí llegó a una cuenta nuestra, un administrador puede validarlo desde " +
          "la bandeja de pagos dejando escrito por qué.",
      };
    }
    // La excepción es de administrador. Quien valida a diario no puede levantar
    // la única alarma que distingue un cobro nuestro de uno ajeno.
    const perms = await getMasterPermissions();
    if (!perms.can("shalom.override_payment_validation")) {
      return {
        error:
          `No se puede validar. ${motivo} ` +
          "Levantar este bloqueo es cosa de un administrador.",
      };
    }
  }
  // Lo que viene después de decidir —estado, evento, cierre de liquidación del
  // courier, confirmación de agencia, alertas, Master— vive en
  // `applyPaymentValidation`, compartido con el cruce del estado de cuenta de
  // Yape: dos copias de «qué implica validar» acabarían dejando pedidos
  // distintos según quién validó.
  const applied = await applyPaymentValidation(admin, {
    payment: { ...payment, id: paymentId },
    who: { storeId: ctx.storeId, actor: ctx.userId, source: "manual" },
    note: recipientException
      ? `Yape de ${payment.kind} validado con excepción de cuenta receptora.`
      : `Yape de ${payment.kind} validado.`,
    // La excepción va en SU PROPIO evento, no solo en la nota del anterior: es
    // lo que hay que poder listar el día que alguien pregunte cuántos cobros se
    // dieron por buenos sin que la cuenta cuadrara, y quién lo decidió. Se
    // guarda la lectura que se saltó, para releerla sin reconstruirla.
    extraEvents: recipientException
      ? [
          {
            kind: "payment_recipient_exception",
            reason: recipientException,
            note: `Cuenta receptora no verificada; validado igualmente por un administrador.`,
            payload: {
              nombre_leido: recipient.name,
              celular_leido: recipient.phoneLastDigits,
              cuentas: accounts.map(describeCollectionAccount),
            },
          },
        ]
      : [],
    liquidationNote: "Cobro del courier validado: el dinero de este pedido está confirmado.",
  });
  if (!applied.ok) return { error: applied.error };
  const confirmado = applied.confirmado;

  // LA CLAVE, EN EL MISMO CLIC. Va DESPUÉS de recalcular el Master para que el
  // envío se decida con el pedido ya en su estado nuevo, y solo si quien pulsó
  // pidió mandarla: validar desde la bandeja no habla con nadie.
  //
  // Que falle el envío no deshace la validación —el dinero está confirmado— y
  // por eso lo que se devuelve es un aviso, no un error: quien lo pulsó tiene
  // que enterarse de si la clienta recibió su clave o si la tiene que entregar
  // a mano. Decir «Pago validado» a secas sería dar por entregada una clave que
  // nunca salió.
  let claveNota = "";
  if (opts.sendKey) {
    const envio = await deliverPickupKey(createAdminSupabase(), {
      storeId: ctx.storeId,
      orderId: payment.order_id,
      actor: ctx.userId,
      trigger: "validar",
      releasedByPaymentId: payment.id,
      // Si el comprobante entró por WhatsApp, su registro ES el mensaje de la
      // clienta: la ventana de 24 h cuenta desde ahí aunque no haya quedado
      // otro rastro suyo.
      extraInboundAt: visionSource(payment.vision) === "wa_cobranza_shalom"
        ? payment.registered_at
        : null,
      request: await requestOrigin(),
    });
    claveNota = ` ${envio.note}`;
  }

  revalidatePath(MASTER_PATH);
  revalidatePath(PAYMENT_REVIEW_PATH);
  const conExcepcion = recipientException ? " Queda registrada la excepción de cuenta receptora." : "";
  return {
    notice:
      (confirmado
        ? "Pago validado. Con el documento y la agencia ya apuntados, el pedido queda confirmado y pasa a Preparación."
        : "Pago validado.") +
      conExcepcion +
      claveNota,
  };
}

/** De dónde salió la lectura guardada con el comprobante, si consta. */
function visionSource(vision: unknown): string | null {
  const root = vision && typeof vision === "object" ? (vision as Record<string, unknown>) : {};
  return typeof root.source === "string" ? root.source : null;
}

/**
 * Separa una duda de un rechazo definitivo. Una observación continúa visible
 * en la bandeja financiera hasta que alguien corrija el dato o tome la decisión.
 */
export async function observePayment(
  paymentId: string,
  reason: string,
): Promise<PaymentActionState> {
  const motive = reason.trim();
  if (!motive) return { error: "Indica qué debe revisarse." };
  const payment = await loadPayment(paymentId);
  if (!payment) return { error: "Pago no encontrado." };
  const ctx = await authorizeOrder(payment.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!(await hasOrgPermission(ctx.orgId, "payments.validate"))) {
    return { error: "No estas autorizado para validar pagos." };
  }

  const admin = createAdminSupabase();
  const notes = [payment.notes?.trim(), `Observación: ${motive}`].filter(Boolean).join("\n");
  const { error } = await admin
    .from("order_payments")
    .update({
      validation_status: "revision_admin",
      validated_by: null,
      validated_at: null,
      notes,
    })
    .eq("id", paymentId);
  if (error) return { error: error.message };

  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: payment.order_id,
    kind: "payment",
    actor: ctx.userId,
    source: "manual",
    previous_status: payment.validation_status,
    new_status: "revision_admin",
    reason: motive,
    note: `Yape de ${payment.kind} enviado a observación.`,
  });
  // Poner en duda un cobro ya validado reabre el cierre, igual que rechazarlo:
  // «tengo dudas» no puede convivir con un pedido dado por liquidado.
  if (payment.validation_status === "validado") {
    await ajustarLiquidacionDelCobro(
      admin,
      ctx,
      payment,
      false,
      `Cobro del courier en observación: ${motive}`,
    );
  }
  // La alerta de cobranza que pedía justo esto se cierra sola: el hecho ya
  // ocurrió y pedir además un clic de confirmación es el clic que se deja de
  // dar (lib/collection-alerts-access.ts).
  await closeAlertsResolvedBy(
    admin,
    { storeId: ctx.storeId, orderId: payment.order_id, paymentId },
    "el pago se revisó en Kapta",
  );
  await recomputeOrderMasterSafe(admin, [payment.order_id]);
  revalidatePath(MASTER_PATH);
  revalidatePath(PAYMENT_REVIEW_PATH);
  return { notice: "Pago enviado a Observados." };
}

export async function rejectPayment(
  paymentId: string,
  reason: string,
): Promise<PaymentActionState> {
  const motive = reason.trim();
  if (!motive) return { error: "Indica el motivo del rechazo." };
  const payment = await loadPayment(paymentId);
  if (!payment) return { error: "Pago no encontrado." };
  const ctx = await authorizeOrder(payment.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!(await hasOrgPermission(ctx.orgId, "payments.validate"))) {
    return { error: "No estas autorizado para validar pagos." };
  }

  const admin = createAdminSupabase();
  // Rechazar NO borra el pago: se conserva con su historial, y su nº de
  // operación vuelve a quedar libre por si fue un error de carga. "El sistema
  // nunca deberá eliminar silenciosamente un pago validado."
  const { error } = await admin
    .from("order_payments")
    .update({
      validation_status: "rechazado",
      validated_by: ctx.userId,
      validated_at: new Date().toISOString(),
      notes: motive,
    })
    .eq("id", paymentId);
  if (error) return { error: error.message };

  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: payment.order_id,
    kind: "payment",
    actor: ctx.userId,
    source: "manual",
    previous_status: payment.validation_status,
    new_status: "rechazado",
    reason: motive,
    note: `Yape de ${payment.kind} rechazado.`,
  });
  // Si este cobro ya había cerrado la liquidación, retirar la firma tiene que
  // reabrirla: un pedido no puede quedarse finalizado por un cobro que después
  // resultó no serlo.
  if (payment.validation_status === "validado") {
    await ajustarLiquidacionDelCobro(
      admin,
      ctx,
      payment,
      false,
      `Se retiró la validación del cobro del courier: ${motive}`,
    );
  }
  // La alerta de cobranza que pedía justo esto se cierra sola: el hecho ya
  // ocurrió y pedir además un clic de confirmación es el clic que se deja de
  // dar (lib/collection-alerts-access.ts).
  await closeAlertsResolvedBy(
    admin,
    { storeId: ctx.storeId, orderId: payment.order_id, paymentId },
    "el pago se revisó en Kapta",
  );
  await recomputeOrderMasterSafe(admin, [payment.order_id]);
  revalidatePath(MASTER_PATH);
  revalidatePath(PAYMENT_REVIEW_PATH);
  return { notice: "Pago rechazado." };
}

// ---------------------------------------------------------------------------
// Clave de recojo
// ---------------------------------------------------------------------------

/** Registra o reemplaza la clave. Se guarda cifrada; nunca en texto plano. */
export async function setPickupKey(orderId: string, key: string): Promise<PaymentActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.view_pickup_key")) {
    return { error: "Solo un administrador puede registrar la clave de recojo." };
  }
  const value = key.trim();
  if (!value) return { error: "La clave está vacía." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const admin = createAdminSupabase();
  const { data: previous } = await admin
    .from("shalom_pickup_keys")
    .select("order_id")
    .eq("order_id", orderId)
    .maybeSingle();

  const { error } = await admin.from("shalom_pickup_keys").upsert(
    {
      order_id: orderId,
      store_id: ctx.storeId,
      key_enc: encrypt(value),
      created_by: ctx.userId,
      ...(previous ? { replaced_at: new Date().toISOString(), replaced_by: ctx.userId } : {}),
    },
    { onConflict: "order_id" },
  );
  if (error) return { error: error.message };

  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    // Registrar la clave no es darla: `key_shared` es «salió hacia la clienta»
    // y el retorno de §12 lo lee como que pudo recogerla
    // (lib/shalom/pickup-facts.ts). Es el mismo hecho que escribe Cotejar
    // Shalom cuando la toma del listado (lib/shalom/account-cotejo.ts).
    kind: "key_registered",
    actor: ctx.userId,
    source: "manual",
    note: previous ? "Clave de recojo reemplazada." : "Clave de recojo registrada.",
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: previous ? "Clave reemplazada." : "Clave registrada." };
}

/**
 * Devuelve la clave en claro. Comprueba permiso y condiciones, y **escribe la
 * auditoría antes de devolverla**: si algo fallara después, el rastro ya está.
 *
 * Un administrador con `shalom.override_payment_validation` puede saltarse las
 * condiciones, pero solo con motivo obligatorio y quedando marcado como
 * excepción en el historial.
 */
export async function revealPickupKey(
  orderId: string,
  input: { reason?: string; override?: boolean; discount?: boolean } = {},
): Promise<{ key: string } | { error: string }> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.reveal_pickup_key")) {
    return { error: "Tu rol no permite ver la clave de recojo." };
  }
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const admin = createAdminSupabase();
  const [{ data: keyRow }, { data: paymentRows }] = await Promise.all([
    admin.from("shalom_pickup_keys").select("key_enc").eq("order_id", orderId).maybeSingle(),
    admin.from("order_payments").select("kind,validation_status,order_id,amount").eq("order_id", orderId),
  ]);

  const payments = (paymentRows ?? []) as PaymentSnapshot[];
  const keyCtx = {
    orderId,
    generalStatus: ctx.row.general_status,
    pickupState: ctx.row.pickup_state,
    payments,
    orderTotal: ctx.row.order_total,
    hasKey: Boolean(keyRow),
    // El dinero pudo entrar por el checkout: exigirle comprobantes a un pedido
    // ya pagado es pedirle al cliente que pague otra vez para poder recoger.
    paymentFacts: {
      financialStatus: ctx.row.financial_status,
      totalRefunded: ctx.row.total_refunded,
      paymentState: ctx.row.payment_state,
      paymentGateway: ctx.row.payment_gateway,
    },
  };
  const verdict = canRevealPickupKey(keyCtx);

  // Dos excepciones, y las dos dejan el motivo escrito. La del administrador
  // levanta cualquier condición; la del descuento (MOM §12) solo deja pasar lo
  // que le falta a lo validado, hasta S/ 15, y la puede usar quien ya ve la
  // clave. Se vuelve a calcular aquí: el panel solo decide si ofrece el botón.
  let exception: "descuento" | "administrador" | null = null;
  let discountShortfall: number | null = null;
  if (!verdict.allowed) {
    if (input.discount) {
      if (!input.reason?.trim()) {
        return { error: "La excepción por descuento exige el motivo: quedará en el historial." };
      }
      const discount = discountException(keyCtx);
      if (!discount.eligible) return { error: discount.reason ?? describeBlockers(verdict) };
      exception = "descuento";
      discountShortfall = discount.shortfall;
    } else {
      if (!input.override) return { error: describeBlockers(verdict) };
      if (!perms.can("shalom.override_payment_validation")) {
        return { error: "Solo un administrador puede mostrar la clave sin las validaciones." };
      }
      if (!input.reason?.trim()) {
        return { error: "Una excepción exige motivo: quedará en el historial." };
      }
      exception = "administrador";
    }
    if (!keyRow) return { error: "No hay clave registrada para este pedido." };
  }

  const key = decryptOrNull((keyRow as { key_enc: string } | null)?.key_enc ?? null);
  if (!key) return { error: "No se pudo descifrar la clave. Vuelve a registrarla." };

  // Auditoría ANTES de devolverla, con el estado de los pagos en ese momento:
  // sin esto no se puede responder "¿ya estaban ambos validados cuando la vio?".
  const h = await headers();
  await admin.from("pickup_key_views").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    user_id: ctx.userId,
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    user_agent: h.get("user-agent"),
    reason: input.reason?.trim() || null,
    override: !verdict.allowed,
    payment_state: {
      state: paymentState(payments, ctx.row.order_total),
      orderTotal: ctx.row.order_total,
      paidTotal: payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0),
      payments: payments.map((p) => ({ kind: p.kind, status: p.validation_status, amount: p.amount })),
      blockers: verdict.blockers,
      exception,
      ...(discountShortfall !== null ? { discountShortfall } : {}),
    },
  });
  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    kind: "key_view",
    actor: ctx.userId,
    source: "manual",
    reason: input.reason?.trim() || null,
    note: verdict.allowed
      ? "Clave de recojo consultada."
      : exception === "descuento"
        ? `Clave consultada con EXCEPCIÓN POR DESCUENTO: faltaban S/ ${discountShortfall?.toFixed(2)} para el total.`
        : "Clave consultada como EXCEPCIÓN.",
  });

  revalidatePath(MASTER_PATH);
  return { key };
}

/** Registra que la clave se le entregó al cliente y por qué canal. */
export async function sharePickupKey(
  orderId: string,
  input: { channel: string; note?: string | null; confirmed?: boolean },
): Promise<PaymentActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.reveal_pickup_key")) {
    return { error: "Tu rol no permite entregar la clave." };
  }
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const channel = ["whatsapp", "llamada", "mensaje", "otro"].includes(input.channel)
    ? input.channel
    : "otro";

  const admin = createAdminSupabase();
  const { error } = await admin.from("pickup_key_shares").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    shared_by: ctx.userId,
    channel,
    confirmed: input.confirmed ?? true,
    note: input.note?.trim() || null,
  });
  if (error) return { error: error.message };

  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: orderId,
    kind: "key_shared",
    actor: ctx.userId,
    source: "manual",
    note: `Clave entregada al cliente por ${channel}.`,
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: "Entrega de la clave registrada." };
}

// ---------------------------------------------------------------------------
// La clave por WhatsApp (0173): lib/pickup-key-delivery.ts
// ---------------------------------------------------------------------------

/** De dónde vino la petición, para el registro de consulta de la clave (0049). */
async function requestOrigin(): Promise<{ ip: string | null; userAgent: string | null }> {
  const h = await headers();
  return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null, userAgent: h.get("user-agent") };
}

/**
 * «Enviar clave por WhatsApp» desde la ficha (10-10-2026): la clave de un pedido
 * ya pagado que no salió sola —la validó el estado de cuenta antes de que el
 * envío existiera, la ventana estaba cerrada, o la clienta la perdió—. Las
 * mismas rejas que el envío al validar, salvo el interruptor de envío
 * automático: aquí decide una persona, como cuando registra una entrega.
 */
export async function sendPickupKeyByWhatsapp(orderId: string): Promise<PaymentActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.reveal_pickup_key")) {
    return { error: "Tu rol no permite entregar la clave." };
  }
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();
  const envio = await deliverPickupKey(admin, {
    storeId: ctx.storeId,
    orderId,
    actor: ctx.userId,
    trigger: "ficha",
    request: await requestOrigin(),
  });
  if (!envio.sent) return { error: envio.note };
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: envio.note };
}

/**
 * Completa los datos que faltaban en un comprobante — típicamente el nº de
 * operación cuando la captura llegó recortada o la visión no lo pudo leer.
 *
 * NO es una excepción de administrador: es trabajo normal del equipo, así que
 * basta el permiso de registrar pagos. Lo que sí hace es volver a comprobar la
 * duplicidad con el dato nuevo, porque un nº de operación recién escrito puede
 * revelar que ese Yape ya se usó en otro pedido.
 */
export async function completePaymentData(
  paymentId: string,
  input: {
    operationNumber?: string | null;
    amount?: number | null;
    paidAt?: string | null;
    payerName?: string | null;
    payerPhone?: string | null;
  },
): Promise<PaymentActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.register_payment")) {
    return { error: "Tu rol no permite editar pagos." };
  }
  const payment = await loadPayment(paymentId);
  if (!payment) return { error: "Pago no encontrado." };
  if (payment.validation_status === "validado" && !perms.can("shalom.override_payment_validation")) {
    return { error: "Este pago ya está validado; solo un administrador puede corregirlo." };
  }
  const ctx = await authorizeOrder(payment.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const admin = createAdminSupabase();
  const operation = normalizeManualOperationNumber(input.operationNumber);
  if (input.operationNumber?.trim() && !operation) {
    return {
      error:
        "El nº de operación debe tener al menos 4 letras o números. " +
        "Revisa el comprobante y vuelve a escribirlo.",
    };
  }

  // El nº de operación es global: antes de escribirlo hay que asegurarse de que
  // no pertenece ya a otro pago.
  if (operation) {
    const other = await findOperationClash(admin, operation, paymentId);
    if (other) {
      const { data: otherOrder } = await admin
        .from("order_master")
        .select("order_name")
        .eq("order_id", other.order_id)
        .maybeSingle();
      const where =
        other.order_id === payment.order_id
          ? "este mismo pedido"
          : ((otherOrder as { order_name: string | null } | null)?.order_name ?? "otro pedido");
      await admin.from("order_events").insert({
        store_id: ctx.storeId,
        order_id: payment.order_id,
        kind: "payment",
        actor: ctx.userId,
        source: "manual",
        reason: "posible_duplicado",
        note: `Intento de asignar el nº de operación ${operation}, ya usado como ${other.kind} en ${where}.`,
      });
      if (other.order_id !== payment.order_id) {
        await raiseRepeatedVoucherAlert(admin, {
          storeId: ctx.storeId,
          orderId: payment.order_id,
          orderName: ctx.row.order_name,
          alsoIn: [where],
          operation,
          source: "subida_manual",
          actions: ["Se bloqueó al escribir el nº de operación: no se guardó."],
        });
      }
      return {
        error: `Ese nº de operación ya está registrado como ${other.kind} en ${where}.`,
        duplicate: { message: `Ya usado en ${where}.`, orderName: where, paymentId: other.id },
      };
    }
  }

  const patch: Record<string, unknown> = {};
  if (input.operationNumber !== undefined) {
    patch.operation_number = operation;
    // Queda firmado quién lo transcribió, para que `validatePayment` pueda
    // exigir que lo valide otra persona (0131). Se firma solo cuando de verdad
    // se escribió un número: al borrarlo vuelve a nulo, que es «lo leyó la
    // visión o no hay nada», y no deja a alguien atado a un dato que ya no está.
    patch.operation_completed_by = operation ? ctx.userId : null;
  }
  if (input.amount !== undefined) {
    if(input.amount!==null && !hasPositivePaymentAmount(input.amount))return {error:"El monto debe ser mayor que S/ 0.00."};
    if(payment.validation_status==="validado" && (input.amount===null || Number(input.amount)!==Number(payment.amount)))return {error:"Envía el pago a Observados antes de cambiar el monto de un pago validado. Después deberá validarse nuevamente."};
    patch.amount = input.amount;
  }
  if (input.paidAt !== undefined) patch.paid_at = input.paidAt;
  if (input.payerName !== undefined) patch.payer_name = input.payerName?.trim() || null;
  if (input.payerPhone !== undefined) patch.payer_phone = normalizePhone(input.payerPhone);
  if (!Object.keys(patch).length) return { error: "No hay nada que cambiar." };

  // Completar el nº de operación desbloquea la validación: el pago vuelve a la
  // cola normal en vez de quedarse en "información incompleta".
  if ((operation || payment.operation_number) && hasPositivePaymentAmount(input.amount === undefined ? payment.amount : input.amount) && payment.validation_status === "info_incompleta") {
    patch.validation_status = "pendiente_revision";
  }

  const { error } = await admin.from("order_payments").update(patch).eq("id", paymentId);
  if (error) {
    if ((error as { code?: string }).code === "23505") {
      return { error: "Ese nº de operación ya está en uso." };
    }
    return { error: error.message };
  }

  await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: payment.order_id,
    kind: "payment",
    actor: ctx.userId,
    source: "manual",
    note: `Datos del ${payment.kind} completados a mano${operation ? ` (op. ${operation})` : ""}.`,
  });
  // La alerta de cobranza que pedía justo esto se cierra sola: el hecho ya
  // ocurrió y pedir además un clic de confirmación es el clic que se deja de
  // dar (lib/collection-alerts-access.ts).
  await closeAlertsResolvedBy(
    admin,
    { storeId: ctx.storeId, orderId: payment.order_id, paymentId },
    "el pago se revisó en Kapta",
  );
  await recomputeOrderMasterSafe(admin, [payment.order_id]);
  revalidatePath(MASTER_PATH);
  revalidatePath(PAYMENT_REVIEW_PATH);
  return {
    notice: operation
      ? "Datos completados. El pago ya se puede validar."
      : "Datos actualizados.",
  };
}

/**
 * El pedido que se llama así, si quien pregunta puede verlo.
 *
 * Va con el cliente del USUARIO, no con el service role: la RLS es lo que
 * impide mover un pago a un pedido de una tienda ajena, y consultarlo como
 * administrador la desactivaría justo en la comprobación que importa.
 *
 * El nombre se compara sin distinguir mayúsculas y tolerando que falte el `#`,
 * porque se teclea a mano desde otra pantalla. Si hay más de una coincidencia
 * NO se elige una: mover dinero al pedido equivocado por adivinar es
 * exactamente el error que esta pantalla viene a corregir.
 */
async function resolveOrderByName(name: string): Promise<string | null> {
  const wanted = name.trim().replace(/^#/, "");
  if (!wanted) return null;
  const sb = await createServerSupabase();
  const { data, error } = await sb
    .from("order_master")
    .select("order_id")
    .ilike("order_name", `#${wanted}`)
    .limit(2);
  // Un error de lectura no puede leerse como "no existe": eso mandaría a
  // corregir un nombre que estaba bien escrito.
  if (error) return null;
  const rows = (data ?? []) as { order_id: string }[];
  return rows.length === 1 ? rows[0]!.order_id : null;
}

/**
 * Corrige un pago: cambia su estado o lo reasigna a otro pedido. Solo
 * administradores, con motivo obligatorio, y todo queda en el historial con el
 * valor anterior y el nuevo.
 *
 * EL DESTINO SE PIDE POR NOMBRE, NO POR UUID. Quien corrige está mirando
 * «#KP130243» en una pantalla, no un identificador. Y resolverlo acá, con el
 * cliente del USUARIO, hace que la RLS decida a qué pedidos puede mover: pasar
 * un uuid a pelo desde el navegador dejaba esa puerta abierta a cualquiera que
 * supiera inventarse uno.
 *
 * SE COMPRUEBA EL ACCESO A LOS DOS PEDIDOS. Antes solo se autorizaba el
 * DESTINO —`authorizeOrder(input.targetOrderId ?? payment.order_id)`—, así que
 * alguien con acceso a una tienda podía arrastrar un pago de otra a un pedido
 * suyo: el dinero cambiaba de libro sin que nadie del origen lo autorizara. La
 * acción nunca se llegó a conectar a la interfaz, así que el hueco no se
 * explotó; conectarla sin cerrarlo habría sido peor que dejarla muerta.
 */
export async function overridePaymentValidation(
  paymentId: string,
  input: { status?: string; targetOrderName?: string; reason: string },
): Promise<PaymentActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.override_payment_validation")) {
    return { error: "Solo un administrador puede corregir un pago." };
  }
  const reason = input.reason?.trim();
  if (!reason) return { error: "Una corrección exige motivo: quedará en el historial." };

  const payment = await loadPayment(paymentId);
  if (!payment) return { error: "Pago no encontrado." };

  // El pago sale de este pedido: quien lo mueve tiene que poder verlo.
  const source = await authorizeOrder(payment.order_id);
  if (!source) return { error: "Sin acceso al pedido de origen." };

  let targetOrderId: string | undefined;
  const wantedName = input.targetOrderName?.trim();
  if (wantedName) {
    const resolved = await resolveOrderByName(wantedName);
    if (!resolved) {
      return {
        error: `No se encontró el pedido ${wantedName}. Revisa el nombre tal como aparece en el Master.`,
      };
    }
    if (resolved === payment.order_id) {
      return { error: "El pago ya está en ese pedido." };
    }
    targetOrderId = resolved;
  }

  const ctx = targetOrderId ? await authorizeOrder(targetOrderId) : source;
  if (!ctx) return { error: "Sin acceso al pedido de destino." };

  const admin = createAdminSupabase();
  // Las notas se ACUMULAN, como en `observePayment`. Sobrescribirlas borraba el
  // motivo por el que el pago estaba observado justo cuando alguien lo corrige,
  // que es cuando más falta hace saber de dónde venía.
  const patch: Record<string, unknown> = {
    notes: [payment.notes?.trim(), `Corrección: ${reason}`].filter(Boolean).join("\n"),
  };
  if (input.status) patch.validation_status = input.status;
  if (targetOrderId) {
    patch.order_id = targetOrderId;
    // El pago viaja con su tienda: las dos tiendas llevan libros separados y
    // dejar el `store_id` viejo pondría el dinero en el de quien no lo cobró.
    patch.store_id = ctx.storeId;
  }

  const { error } = await admin.from("order_payments").update(patch).eq("id", paymentId);
  if (error) {
    if ((error as { code?: string }).code === "23505") {
      return {
        error:
          "Ese pedido ya tiene un pago de este tipo, o el nº de operación ya está en uso. Rechaza primero el que sobra.",
      };
    }
    return { error: error.message };
  }

  // El evento se escribe en los DOS pedidos, cada uno con SU tienda: en el
  // origen para que se vea de dónde salió el dinero, y en el destino para que
  // no aparezca de la nada. Con el `store_id` del destino en ambos, el evento
  // del origen quedaba archivado en el libro equivocado.
  const affected: { orderId: string; storeId: string }[] = [
    { orderId: payment.order_id, storeId: source.storeId },
  ];
  if (targetOrderId) affected.push({ orderId: targetOrderId, storeId: ctx.storeId });
  for (const { orderId, storeId } of affected) {
    await admin.from("order_events").insert({
      store_id: storeId,
      order_id: orderId,
      kind: "payment",
      actor: ctx.userId,
      source: "manual",
      previous_status: payment.validation_status,
      new_status: input.status ?? payment.validation_status,
      reason,
      note: targetOrderId
        ? `Pago reasignado por un administrador (excepción).`
        : `Estado del pago corregido por un administrador (excepción).`,
    });
  }
  // LA TERCERA PUERTA de la confirmación expresa (MOM §6.1), al lado de validar
  // un pago y de guardar el DNI con la agencia. Un pago ya validado que se MUEVE
  // también puede ser la pieza que faltaba, y por aquí nadie preguntaba:
  // #AUR904174 se quedó en «Por confirmar · Sin llamar» con el DNI, la sucursal
  // y S/ 30 validados, porque el abono le llegó desde #AUR904173.
  //
  // Se pregunta por el pedido donde el dinero QUEDA, y antes de recalcular: la
  // macroetapa se resuelve ya con el hecho escrito.
  const confirmado = await registrarConfirmacionExpresaDeAgencia(
    admin,
    targetOrderId ?? payment.order_id,
    ctx.storeId,
    ctx.userId,
  );
  await recomputeOrderMasterSafe(admin, affected.map((a) => a.orderId));
  revalidatePath(MASTER_PATH);
  revalidatePath(PAYMENT_REVIEW_PATH);
  const confirmadoNota = confirmado
    ? ` Con el documento y la agencia ya apuntados, ${targetOrderId ? wantedName : "el pedido"} queda confirmado y pasa a Preparación.`
    : "";
  return {
    notice:
      (targetOrderId
        ? `Pago reasignado a ${wantedName}. Queda en el historial de los dos pedidos.`
        : "Corrección registrada.") + confirmadoNota,
  };
}
