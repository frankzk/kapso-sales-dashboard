"use server";

// Acciones del Master de Pedidos.
//
// Patrón del repo: cada acción AUTORIZA con el cliente RLS (así confirma que el
// usuario puede ver ese pedido), escribe con el service role, deja el rastro en
// `order_events` — que es append-only — y recalcula `order_master`.
//
// En la primera etapa el Master es sobre todo visualización, control y registro
// (§11): registrar estados, comentarios y devoluciones, y corregir vínculos. No
// gestiona despachos ni asignaciones: eso sigue en Repro Provincia.

import { revalidatePath } from "next/cache";
import { SWAYP_ADDRESS_NOT_SENT, swaypLiveGuides, type SwaypGuideRow } from "@/lib/swayp-address";
import { returnManifestEntriesForShipments } from "@/lib/return-manifest-access";
import { loadAliclikDuplicateHold } from "@/lib/aliclik-duplicate-access";
import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { describeShalomError } from "@/lib/shalom/client";
import { shalomVoucherPdf, signedDocUrl } from "@/lib/shalom/label-cache";
import { loadStoreShalom } from "@/lib/shalom/session";
import {
  CHATBY_ATTACHMENT_BUCKET,
  CHATBY_ATTACHMENT_URL_SECONDS,
  chatbyAttachmentDisplayName,
  chatbyAttachmentFolder,
  chatbyAttachmentKind,
  chatbyAttachmentNote,
  chatbyAttachmentSizeProblem,
  chatbyAttachmentTypeOfPath,
  isChatbyAttachmentPath,
  shalomTicketShipment,
  type ChatbyAttachmentRequest,
} from "@/lib/chatby-attachments";
import {
  ORDER_COMMENT_PHOTO_BUCKET,
  ORDER_COMMENT_PHOTO_MAX_BYTES,
  orderCommentPhotoExt,
  orderCommentPhotoFolder,
  validateOrderCommentPhotos,
} from "@/lib/order-comment-photos";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { kapsoInboxUrl, kapsoThreadMessages, orderKapsoMediaHref, type OrderKapsoConversation } from "@/lib/order-kapso";
import { getStoreCreds } from "@/lib/ingest";
import { normalizePhone } from "@/lib/phone";
import {
  fetchConversationTranscript,
  listConversationsByPhone,
  sendWhatsappDocument,
  sendWhatsappImage,
  sendWhatsappText,
} from "@/lib/kapso";
import { legacySaleSendBlock } from "@/lib/legacy-sale-cancel-access";
import { prepayGuideBlock, prepayOrderCheck, type PrepayOrderRow } from "@/lib/prepay-list-server";
import { getMasterPermissions, hasOrgPermission } from "@/lib/permissions-access";
import { getCurrentUser } from "@/lib/access";
import { orderPlatformOf } from "@/lib/shipment-order-capture";
import { orderPlatformName } from "@/lib/order-admin-url";
import { applyConfirmationCycleToStore, freshLogisticsCost, recomputeOrderMasterSafe } from "@/lib/order-master";
import { processWooSaleReturn } from "@/lib/woo-sale-return-server";
import { wooSaleGfToCancel } from "@/lib/woo-sale-return";
import { cancelGfGuideFor, confirmGfGuideFor } from "@/lib/gf-courier-guide";
import {
  ACTIVE_OUTPUTS_ERROR,
  activeOutputs,
  gfOpenRouteBlock,
  gfOpenRouteError,
  liquidationCostBlock,
  logisticsCostFactsFromRow,
  type ClosureGfDelivery,
} from "@/lib/closure-blocks";
import { pickLatestStop, type GfStop } from "@/lib/gf-delivery";
import { bulkAllSkippedError, bulkDeliveredSkips, bulkStatusNotice } from "@/lib/bulk-status-guard";
import { courierKey } from "@/lib/dispatch";
import { coverageLabel, recordCoverageChanges } from "@/lib/coverage-change";
import {
  VOICE_STORE_COLUMNS,
  loadVoiceQueue,
  placeVoiceCall,
  realCallsToday,
  voiceLanes,
  type VoiceStoreSettings,
} from "@/lib/voice-recovery-server";
import { voiceAgentNumberFor } from "@/lib/voice-recovery";
import {
  VOICE_EXCLUSION_LABEL,
  VOICE_SUNDAY_START_HOUR,
  withinVoiceHours,
  type VoiceExclusion,
} from "@/lib/voice-recovery-queue";
import type { VoiceAgentPanelData } from "@/lib/voice-recovery-labels";
import { webrtcConfigFromEnv, webrtcLoginToken } from "@/lib/telnyx-webrtc";
import { telnyxPeruE164 } from "@/lib/telnyx";
import { browserCallNote, parseBrowserCallReport } from "@/lib/browser-call";
import {
  getOrderConfirmationBrief,
  getOrderMasterDetail,
  OrderMasterReadError,
  searchOrderMaster,
  type OrderConfirmationBrief,
  type OrderMasterDetail,
} from "@/lib/orders-master-access";
import {
  SET_STATUS_DENIED,
  closedStatusChangeError,
  defaultOperationalFor,
  isGeneralStatus,
  isOperationalStatus,
  isTerminalGeneral,
  type GeneralStatus,
} from "@/lib/order-status";
import { etiquetaDiceTerminoSinEntregar } from "@/lib/aliclik-status";
import { limaTodayKey, normalizeDistrict } from "@/lib/shipments";
import { districtLearnVerdict, type LearnedDistrict } from "@/lib/district-learning";
import {
  DISPATCH_DATE_CLEARED,
  DISPATCH_DATE_SET,
  DISPATCH_NEEDS_LOCATION_ERROR,
  carriedDispatchDay,
  currentDispatchDate,
  dispatchCoordinateInput,
  dispatchCoordinateMissing,
  dispatchDateError,
  dispatchDateLabel,
  dispatchLocationMissing,
  DISPATCH_COURIER_LABEL,
  isDispatchCourier,
} from "@/lib/dispatch-date";
import { confirmationProgramsDispatch, programmedConfirmationError } from "@/lib/confirmation-dispatch";
import { loadGroupGfCourierRouteCheck } from "@/lib/grupo-gf-courier-route-access";
import { loadGfCoveredUbigeos } from "@/lib/gf-coverage-server";
import { writeGfDispatchProgram } from "@/lib/gf-dispatch-program";
import { agencyPaymentReady, classifyOperation, type OperationKind } from "@/lib/order-macro-stage";
import {
  CONFIRMATION_CYCLE_MAX_DAYS,
  CONFIRMATION_CYCLE_MIN_DAYS,
  CONFIRMATION_MAX_DAYS,
  confirmationReminderDueAt,
  confirmationResult,
  isConfirmationChannel,
} from "@/lib/order-confirmation";
import {
  COURIER_TBD,
  FENIX_DIRECT_CREATED_VIA,
  MANUAL_ROUTE_CREATED_VIA,
  MAX_OUTPUTS_PER_ORDER,
  ROUTE_OUTPUT_FILLED,
  canRepeatCourier,
  fenixOutputIsCancelable,
  filledShipmentIds,
  manualRouteGuideCode,
  manualOutputIsCancelable,
  normalizeOrderCode,
  restoredRouteOutputPatch,
  salidasQueEstorban,
} from "@/lib/shipment-output";
import { reprogramOutputReason } from "@/lib/gf-retry";
import { cancelGuides, swaypOptsFromEnv } from "@/lib/swayp";
import { env } from "@/lib/env";
import { fetchChatbyConversation, forgetChatbyConversation, sendChatbyReply } from "@/lib/chatby-api";
import {
  CHATBY_REPLY_PAUSE_MINUTES,
  chatbyReplyText,
  chatbyReplyWindow,
  type ChatbyConversation,
} from "@/lib/chatby-conversation";
import {
  CHATBY_ASK_PURPOSE,
  chatbyAskBannerReason,
  chatbyAskEvidence,
  chatbyLocationHoldFrom,
  type ChatbyHeldCheck,
  type ChatbyLocationHold,
} from "@/lib/chatby-location-ask";
import { chatbyAskKindFor } from "@/lib/chatby-reask";
import { orderGeocodeFinding } from "@/lib/geocode-google-server";
import {
  decideLabelAction,
  labelCreatesOutput,
  listNames,
  nonLimaLabelMessage,
  type OutputForDecision,
} from "@/lib/labels/resolve-output";
import {
  AGENCY_ATTESTED_CREATED_VIA,
  AGENCY_ATTESTED_MATCH,
  attestedShipmentNote,
  attestedShipmentState,
  isAgencyCourierChoice,
  needsAttestedAgencyShipment,
  type AgencyCourier,
} from "@/lib/agency-attested-shipment";
import type { RouteKey } from "@/lib/order-route-plan";
import type { OrderMasterRow } from "@/lib/types";
import { ADELANTO_MINIMO, ADELANTO_MINIMO_LABEL } from "@/lib/adelanto-minimo";
import { formatOlvaTracking, parseOlvaTracking, type OlvaTrackingId } from "@/lib/olva/tracking";
import { olvaTrackingTakenBy } from "@/lib/olva/link";
import { orderFullyPaid } from "@/lib/order-paid";
import { saveOrderCoordinate } from "@/lib/order-coordinate-save";
import { discardRecovery, validarMotivoDescarte } from "@/lib/recovery-discard";

export interface MasterActionState {
  error?: string;
  notice?: string;
  /** El marcado se rechazó porque el pedido de agencia no tiene ninguna salida y
   *  hace falta decir por qué agencia se envió. La pantalla lo usa para abrir el
   *  desplegable en vez de mostrar el error a secas. */
  needsAgencyCourier?: boolean;
}

const MASTER_PATH = "/dashboard/pedidos";

interface OrderContext {
  userId: string;
  storeId: string;
  row: OrderMasterRow;
}

/**
 * Confirma que el usuario puede ver este pedido (la consulta va por RLS, así que
 * un pedido de otra tienda simplemente no aparece) y devuelve su estado actual,
 * que hace falta para registrar el "antes" en la auditoría.
 */
async function authorizeOrder(orderId: string): Promise<OrderContext | null> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  const { data, error } = await sb
    .from("order_master")
    .select("*")
    .eq("order_id", orderId)
    .maybeSingle();
  // Que la consulta falle no significa que el pedido sea de otra tienda. Sin
  // esto, un error de la base salía como "Sin acceso a este pedido" y mandaba a
  // revisar permisos que estaban bien.
  if (error) throw new OrderMasterReadError("el pedido", error);
  if (!data) return null;
  const row = data as unknown as OrderMasterRow;
  return { userId: user.id, storeId: row.store_id, row };
}

/**
 * ¿Puede quien pide cambiar A MANO el estado de este pedido? Owner o admin de
 * la organización de su tienda (`master.set_status`, MOM §16, 15-10-2026).
 *
 * No la unión de `getMasterPermissions()`: con ella, ser admin en una empresa
 * habilitaba el cambio en los pedidos de otra donde se es vendedora. La tienda
 * se lee por RLS, como el pedido; si no se puede leer, no se concede.
 */
async function canSetStatusIn(ctx: OrderContext): Promise<boolean> {
  const sb = await createServerSupabase();
  const { data: store, error } = await sb.from("stores").select("org_id").eq("id", ctx.storeId).maybeSingle();
  const orgId = (store as { org_id?: string | null } | null)?.org_id;
  if (error || !orgId) return false;
  return hasOrgPermission(orgId, "master.set_status");
}

/** Escribe un movimiento en la línea de tiempo. Nunca se puede borrar (0045). */
async function recordEvent(
  admin: ReturnType<typeof createAdminSupabase>,
  ctx: OrderContext,
  event: {
    kind: string;
    source?: string;
    courier?: string | null;
    guideCode?: string | null;
    previousStatus?: string | null;
    newStatus?: string | null;
    previousOperational?: string | null;
    newOperational?: string | null;
    reason?: string | null;
    note?: string | null;
    commentType?: string | null;
    shipmentId?: string | null;
    occurredAt?: string;
    payload?: Record<string, unknown>;
  },
): Promise<string | null> {
  const { error } = await admin.from("order_events").insert({
    store_id: ctx.storeId,
    order_id: ctx.row.order_id,
    kind: event.kind,
    occurred_at: event.occurredAt ?? new Date().toISOString(),
    actor: ctx.userId,
    source: event.source ?? "manual",
    courier: event.courier ?? null,
    guide_code: event.guideCode ?? null,
    previous_status: event.previousStatus ?? null,
    new_status: event.newStatus ?? null,
    previous_operational: event.previousOperational ?? null,
    new_operational: event.newOperational ?? null,
    reason: event.reason ?? null,
    note: event.note ?? null,
    comment_type: event.commentType ?? null,
    shipment_id: event.shipmentId ?? null,
    payload: event.payload ?? {},
  });
  return error ? error.message : null;
}

// ---------------------------------------------------------------------------
// Lecturas
// ---------------------------------------------------------------------------

export async function loadOrderDetail(
  orderId: string,
): Promise<{ detail: OrderMasterDetail } | { error: string }> {
  try {
    const ctx = await authorizeOrder(orderId);
    if (!ctx) return { error: "Sin acceso a este pedido." };
    // Con la cobertura de GF de la tienda: GF no se sugiere fuera de su contrato (owner, 09-12-2026, #KP211317).
    const detail = await getOrderMasterDetail(orderId, undefined, { gfCoverage: loadGfCoveredUbigeos });
    if (!detail) return { error: "No encontrado." };
    // El historial de manifiestos de devolución de cada salida (0307). Si
    // falla, la ficha sale sin él.
    const returnManifestEntries = await returnManifestEntriesForShipments(detail.guides.map((g) => g.id)).catch((cause) => {
      console.error("[order-detail] returnManifestEntries", orderId, cause);
      return {};
    });
    return { detail: { ...detail, returnManifestEntries, browserCallEnabled: webrtcConfigFromEnv() !== null } };
  } catch (cause) {
    // El drawer enseña este texto y nada más, así que tiene que decir la verdad:
    // "No encontrado" solo cuando la base respondió que no hay fila. Si respondió
    // un error, va el error — es la diferencia entre borrar un pedido de la
    // cabeza del equipo y ver "column ... does not exist" y aplicar la migración.
    if (cause instanceof OrderMasterReadError) return { error: cause.message };
    throw cause;
  }
}

/**
 * La conversación de WhatsApp de la clienta con el bot de Chatby (MOM §25,
 * «Chatby», 26-10-2026): a pedido, al abrir esa pestaña de la ficha, y solo
 * para leer. Solo quien ya puede leer el pedido (RLS, como la ficha); la clave
 * de Chatby no sale del servidor y la conversación no se guarda en Kapta.
 */
export async function loadOrderChatby(
  orderId: string,
): Promise<ChatbyConversation & { hold?: ChatbyLocationHold | null }> {
  try {
    const ctx = await authorizeOrder(orderId);
    if (!ctx) return { status: "error", message: "Sin acceso a este pedido.", inboxUrl: null };
    const conversation = await fetchChatbyConversation({ phone: ctx.row.customer_phone, apiKey: env.chatbyApiKey() });
    // El aviso «la clienta confirmó, pero…» (MOM §6.1, owner 08-11-2026). Solo
    // se lee la marca de la confirmación por Chatby si el pedido podría
    // tenerlo: Provincia COD en Por confirmar.
    const hold = await chatbyLocationHoldFor(await createServerSupabase(), ctx.row, conversation).catch((cause) => {
      console.error("[chatby] aviso de ubicación", orderId, cause);
      return null;
    });
    return { ...conversation, hold };
  } catch (cause) {
    if (cause instanceof OrderMasterReadError) return { status: "error", message: cause.message, inboxUrl: null };
    throw cause;
  }
}

/**
 * La pestaña «Kapso» de la ficha (MOM §25, 08-11-2026): la conversación de
 * WhatsApp de la clienta con el bot de Kapso, solo para leer. Se busca en este
 * orden: la que guardó el pedido (`orders.kapso_conversation_id`, la del bot de
 * pedidos), la del lead de ese celular en la tienda, y si no, la más reciente
 * de ese celular en Kapso. Con la clave de Kapso de la tienda del pedido, que
 * nunca sale al navegador.
 */
/**
 * La conversación de Kapso de la clienta del pedido: la guardada en el pedido,
 * la de su lead o la última de ese celular. La comparten la pestaña y el envío.
 */
async function resolveOrderKapsoConversation(
  ctx: OrderContext,
  orderId: string,
  admin: ReturnType<typeof createAdminSupabase>,
): Promise<
  | {
      status: "ok";
      opts: { apiKey: string };
      creds: NonNullable<Awaited<ReturnType<typeof getStoreCreds>>>;
      phone: string | null;
      conversationId: string;
      source: "pedido" | "lead" | "celular";
    }
  | { status: "sin_kapso" | "sin_celular" | "sin_conversacion" }
> {
  const creds = await getStoreCreds(ctx.storeId, admin, { renewOwnApp: false });
  if (!creds?.kapso_api_key) return { status: "sin_kapso" };
  const phone = normalizePhone(ctx.row.customer_phone);
  const [{ data: order }, lead] = await Promise.all([
    admin.from("orders").select("kapso_conversation_id").eq("id", orderId).maybeSingle(),
    phone
      ? admin.from("leads").select("kapso_conversation_id").eq("store_id", ctx.storeId).eq("phone", phone).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const opts = { apiKey: creds.kapso_api_key };
  let conversationId = ((order as { kapso_conversation_id?: string | null } | null)?.kapso_conversation_id ?? "").trim() || null;
  let source: "pedido" | "lead" | "celular" = "pedido";
  if (!conversationId) {
    conversationId = ((lead.data as { kapso_conversation_id?: string | null } | null)?.kapso_conversation_id ?? "").trim() || null;
    source = "lead";
  }
  if (!conversationId) {
    if (!phone) return { status: "sin_celular" };
    const conversations = await listConversationsByPhone(opts, phone);
    const latest = [...conversations].sort((a, b) =>
      String(b.last_active_at ?? b.kapso?.last_message_timestamp ?? "").localeCompare(String(a.last_active_at ?? a.kapso?.last_message_timestamp ?? "")),
    )[0];
    conversationId = latest?.id != null ? String(latest.id) : null;
    source = "celular";
  }
  if (!conversationId) return { status: "sin_conversacion" };
  return { status: "ok", opts, creds, phone, conversationId, source };
}

export async function loadOrderKapso(orderId: string): Promise<OrderKapsoConversation> {
  try {
    const ctx = await authorizeOrder(orderId);
    if (!ctx) return { status: "error", message: "Sin acceso a este pedido." };
    const admin = createAdminSupabase();
    const found = await resolveOrderKapsoConversation(ctx, orderId, admin);
    if (found.status !== "ok") return { status: found.status };
    const transcript = await fetchConversationTranscript(found.opts, found.conversationId, 3);
    return {
      status: "ok",
      conversationId: found.conversationId,
      inboxUrl: kapsoInboxUrl(found.creds.kapso_project_id, found.conversationId),
      // Las fotos de la clienta se ven en el hilo (owner 14-12-2026), por la ruta de Kapta.
      messages: kapsoThreadMessages(transcript, undefined, { mediaHref: (url) => orderKapsoMediaHref(orderId, url) }),
      source: found.source,
    };
  } catch (cause) {
    if (cause instanceof OrderMasterReadError) return { status: "error", message: cause.message };
    console.error("[kapso] conversación del pedido", orderId, cause);
    return { status: "error", message: "No se pudo leer la conversación en Kapso. Reintenta con «Actualizar»." };
  }
}

/**
 * Responder a la clienta por Kapso desde la pestaña de la ficha (MOM §25,
 * «Kapso», owner 11-11-2026: «permíteme responder el Kapso desde el drawer»).
 * Mismas reglas que Chatby y que Leads: quien puede editar el pedido, dentro
 * de las 24 h de WhatsApp desde el último mensaje de la clienta (lo vuelve a
 * mirar con la conversación al día), desde el número de la tienda con que
 * ella escribió. Texto, o una foto o un PDF con el texto como pie (el adjunto
 * y el ticket Shalom salen igual que en Chatby, lib/chatby-attachments.ts).
 * Queda en la Actividad con quién lo mandó.
 */
export async function sendOrderKapsoReply(
  orderId: string,
  rawText: string,
  opts: { attachment?: ChatbyAttachmentRequest | null } = {},
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite escribir a la clienta." };
  const reply = opts.attachment && !rawText.trim() ? { text: "" } : chatbyReplyText(rawText);
  if ("error" in reply) return { error: reply.error };

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();

  const found = await resolveOrderKapsoConversation(ctx, orderId, admin);
  if (found.status !== "ok") {
    return {
      error:
        found.status === "sin_kapso"
          ? "La tienda no tiene Kapso conectado."
          : found.status === "sin_celular"
            ? "El pedido no trae un celular al que escribir."
            : "Esta clienta no tiene conversación en Kapso.",
    };
  }
  if (!found.phone) return { error: "El pedido no trae un celular al que escribir." };

  // La ventana de 24 h, con la conversación al día (no la que se ve en pantalla).
  const transcript = await fetchConversationTranscript(found.opts, found.conversationId, 3);
  if (!chatbyReplyWindow(kapsoThreadMessages(transcript)).open) {
    return {
      error:
        "La clienta no escribió en las últimas 24 horas: WhatsApp no deja mandarle texto libre. Para escribirle, una plantilla desde Kapso o desde Leads.",
    };
  }

  // Desde el número de la tienda con que escribió la clienta.
  const conversations = await listConversationsByPhone(found.opts, found.phone);
  const conversationPn = conversations.find((c) => String(c.id) === found.conversationId)?.phone_number_id?.trim() || null;
  const pnId = conversationPn || found.creds.whatsapp_phone_number_id || null;
  if (!pnId) return { error: "La tienda no tiene un número de WhatsApp configurado en Kapso." };

  const attachment = opts.attachment ? await resolveChatbyAttachment(ctx, orderId, opts.attachment) : null;
  if (attachment && "error" in attachment) return { error: attachment.error };

  const caption = reply.text || undefined;
  const sent = attachment
    ? attachment.type === "image"
      ? await sendWhatsappImage(found.opts, { phoneNumberId: pnId, to: found.phone, imageUrl: attachment.url, caption })
      : await sendWhatsappDocument(found.opts, {
          phoneNumberId: pnId,
          to: found.phone,
          documentUrl: attachment.url,
          filename: kapsoDocumentFilename(attachment.record),
          caption,
        })
    : await sendWhatsappText(found.opts, { phoneNumberId: pnId, to: found.phone, body: reply.text });
  if (!sent.ok) {
    const closed = sent.code === 131047 || /24\s*h|re-?engag|outside|window|ventana/i.test(sent.error);
    // Sin el número de esta conversación se intenta con el principal de la
    // tienda; si la clienta escribió a otro, WhatsApp no deja (owner,
    // 23-11-2026, #KP208482: «Kapso no lo mandó: HTTP 422»). Se dice.
    const fromMain = conversationPn
      ? ""
      : " Se intentó desde el número principal de la tienda porque Kapso no devolvió el número de esta conversación.";
    if (!conversationPn) {
      console.error("[kapso] respuesta desde el número principal", JSON.stringify({ orderId, conversationId: found.conversationId, source: found.source, pnId, found: conversations.length }));
    }
    return {
      error: closed
        ? `Se cerró la ventana de 24 h: la clienta tiene que volver a escribir para poder responderle.${fromMain}`
        : sent.ambiguous
          ? "No pudimos confirmar si salió. No lo reenvíes todavía: revisa con «Actualizar»."
          : `Kapso no lo mandó: ${sent.error.replace(/[.\s]+$/, "")}.${fromMain}`,
    };
  }

  const eventError = await recordEvent(admin, ctx, {
    kind: "kapso_message",
    source: "kapso",
    reason: attachment && reply.text ? attachment.note : null,
    note: reply.text || attachment?.note || null,
    payload: {
      conversation_id: found.conversationId,
      phone_number_id: pnId,
      message_id: sent.id ?? null,
      ...(attachment ? { attachment: attachment.record } : {}),
    },
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  const sentWhat = attachment ? (attachment.record.kind === "shalom_ticket" ? "Ticket Shalom enviado por Kapso." : "Archivo enviado por Kapso.") : "Mensaje enviado por Kapso.";
  return eventError ? { notice: `${sentWhat} No se pudo anotar en la Actividad: ${eventError}` } : { notice: sentWhat };
}

/** El nombre del PDF que ve la clienta en WhatsApp. */
function kapsoDocumentFilename(record: Record<string, unknown>): string {
  if (record.kind === "shalom_ticket") {
    const guide = typeof record.guide_code === "string" ? record.guide_code : "";
    return guide ? `Ticket Shalom ${guide}.pdf` : "Ticket Shalom.pdf";
  }
  const name = typeof record.filename === "string" ? record.filename : "documento.pdf";
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

/**
 * Responder a la clienta por Chatby desde la pestaña de la ficha (MOM §25,
 * «Chatby», owner 02-11-2026): quien puede editar el pedido, solo texto, como
 * persona del equipo, y solo dentro de las 24 h de WhatsApp desde el último
 * mensaje de la clienta. El bot de esa clienta queda en pausa 60 minutos. El
 * texto queda en la Actividad del pedido con quién lo mandó (Chatby no sabe
 * quién es en Kapta).
 */
export async function sendOrderChatbyReply(
  orderId: string,
  rawText: string,
  opts: { purpose?: typeof CHATBY_ASK_PURPOSE; attachment?: ChatbyAttachmentRequest | null } = {},
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite escribir a la clienta." };
  // Con un adjunto el texto es opcional: es el pie del archivo (MOM §25).
  const reply = opts.attachment && !rawText.trim() ? { text: "" } : chatbyReplyText(rawText);
  if ("error" in reply) return { error: reply.error };

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  // El archivo, antes de mirar la conversación: si no se puede firmar, no se
  // manda nada (lib/chatby-attachments.ts).
  const attachment = opts.attachment ? await resolveChatbyAttachment(ctx, orderId, opts.attachment) : null;
  if (attachment && "error" in attachment) return { error: attachment.error };

  // La conversación al día (no la del minuto de caché): a quién se le escribe
  // y si la ventana de 24 h sigue abierta.
  forgetChatbyConversation(ctx.row.customer_phone);
  const conversation = await fetchChatbyConversation({ phone: ctx.row.customer_phone, apiKey: env.chatbyApiKey() });
  if (conversation.status !== "ok") {
    return {
      error:
        conversation.status === "error"
          ? conversation.message
          : conversation.status === "sin_clave"
            ? "Chatby todavía no está conectado en Kapta."
            : "Esta clienta no tiene conversación en Chatby.",
    };
  }
  if (!chatbyReplyWindow(conversation.messages).open) {
    return {
      error:
        "La clienta no escribió en las últimas 24 horas: WhatsApp no deja mandarle texto libre. Para escribirle, una plantilla desde Chatby.",
    };
  }

  const sent = await sendChatbyReply({
    userNs: conversation.userNs,
    text: reply.text,
    attachment: attachment ? { type: attachment.type, url: attachment.url } : null,
    apiKey: env.chatbyApiKey(),
    pauseMinutes: CHATBY_REPLY_PAUSE_MINUTES,
  });
  forgetChatbyConversation(ctx.row.customer_phone);
  if (sent.status === "error") return { error: sent.message };

  const admin = createAdminSupabase();
  // Si el pedido quedó para la asesora por la dirección o la ubicación, este
  // mensaje se lo pide: la pasada vuelve a leer el chat cuando ella responda
  // (MOM §6.1, owner 08-11-2026). Con cualquiera de las dos cajas.
  const askedFor = await markChatbyLocationAsked(admin, ctx.row).catch((cause) => {
    console.error("[chatby] marcar la ubicación pedida", orderId, cause);
    return null;
  });
  const eventError = await recordEvent(admin, ctx, {
    kind: "chatby_message",
    source: "chatby",
    reason:
      opts.purpose === CHATBY_ASK_PURPOSE
        ? "Pidió la ubicación a la clienta por WhatsApp."
        : attachment && reply.text
          ? attachment.note
          : null,
    note: reply.text || attachment?.note || null,
    payload: {
      paused_minutes: sent.paused ? CHATBY_REPLY_PAUSE_MINUTES : 0,
      ...(attachment ? { attachment: attachment.record } : {}),
      ...(opts.purpose === CHATBY_ASK_PURPOSE ? { purpose: CHATBY_ASK_PURPOSE } : {}),
      ...(askedFor ? { hold_reason: askedFor } : {}),
    },
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  const pause = sent.paused
    ? `El bot queda en pausa ${CHATBY_REPLY_PAUSE_MINUTES} minutos para esta clienta.`
    : "Chatby no confirmó la pausa del bot: puede seguir con sus mensajes.";
  const sentWhat = attachment ? (attachment.record.kind === "shalom_ticket" ? "Ticket Shalom enviado." : "Archivo enviado.") : "Mensaje enviado.";
  return eventError
    ? { notice: `${sentWhat} ${pause} No se pudo anotar en la Actividad: ${eventError}` }
    : { notice: `${sentWhat} ${pause}` };
}

/**
 * El archivo que va por Chatby, firmado para que Chatby lo baje (7 días): el
 * ticket de la guía Shalom del pedido o un adjunto ya subido de ESTE pedido.
 */
async function resolveChatbyAttachment(
  ctx: OrderContext,
  orderId: string,
  request: ChatbyAttachmentRequest,
): Promise<
  | { type: "image" | "file"; url: string; note: string; record: Record<string, unknown> & { kind: string } }
  | { error: string }
> {
  const admin = createAdminSupabase();
  if (request.kind === "shalom_ticket") {
    const { data, error } = await admin
      .from("shipments")
      .select("id,courier,shalom_ose_id,delivery_status,created_at,guide_code")
      .eq("order_id", orderId)
      .eq("courier", "shalom");
    if (error) return { error: `No se pudo leer la guía Shalom: ${error.message}` };
    const guide = shalomTicketShipment(
      (data ?? []) as { id: string; courier: string; shalom_ose_id: number | null; delivery_status: string | null; created_at: string | null; guide_code: string | null }[],
    );
    if (!guide?.shalom_ose_id) {
      return { error: "Este pedido no tiene una guía Shalom creada por API: su ticket se baja de pro.shalom.pe." };
    }
    const store = await loadStoreShalom(admin, ctx.storeId);
    if (!store?.shalom_pro_email) return { error: "La tienda no tiene Shalom Pro conectado en Kapta." };
    try {
      await shalomVoucherPdf(admin, ctx.storeId, store, guide.shalom_ose_id);
    } catch (cause) {
      return { error: `Shalom no entregó el ticket: ${describeShalomError(cause)}` };
    }
    const url = await signedDocUrl(admin, guide.shalom_ose_id, "voucher", CHATBY_ATTACHMENT_URL_SECONDS);
    if (!url) return { error: "No se pudo preparar el enlace del ticket. Reintenta." };
    return {
      type: "file",
      url,
      note: chatbyAttachmentNote({ kind: "shalom_ticket", guideCode: guide.guide_code }),
      record: { kind: "shalom_ticket", shipment_id: guide.id, guide_code: guide.guide_code },
    };
  }

  if (!isChatbyAttachmentPath(request.path, ctx.storeId, orderId)) {
    return { error: "El archivo no pertenece a este pedido." };
  }
  const folder = chatbyAttachmentFolder(ctx.storeId, orderId);
  const { data: stored, error: listError } = await admin.storage.from(CHATBY_ATTACHMENT_BUCKET).list(folder, { limit: 1000 });
  if (listError) return { error: `No se pudo revisar el archivo: ${listError.message}` };
  if (!(stored ?? []).some((o) => `${folder}/${o.name}` === request.path)) {
    return { error: "El archivo no terminó de subirse. Vuelve a adjuntarlo." };
  }
  const { data: signed, error: signError } = await admin.storage
    .from(CHATBY_ATTACHMENT_BUCKET)
    .createSignedUrl(request.path, CHATBY_ATTACHMENT_URL_SECONDS);
  if (signError || !signed?.signedUrl) return { error: "No se pudo preparar el enlace del archivo. Reintenta." };
  const type = chatbyAttachmentTypeOfPath(request.path);
  const filename = chatbyAttachmentDisplayName(request.filename, type === "file" ? "documento.pdf" : "foto");
  return {
    type,
    url: signed.signedUrl,
    note: chatbyAttachmentNote({ kind: "upload", filename }),
    record: { kind: "upload", path: request.path, filename, type },
  };
}

/** Prepara la subida de UN adjunto para Chatby (URL firmada de Storage). */
export async function createOrderChatbyUpload(
  orderId: string,
  contentType: string,
  size: number,
): Promise<{ path: string; token: string } | { error: string }> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite escribir a la clienta." };
  const problem = chatbyAttachmentSizeProblem(contentType, size);
  if (problem) return { error: problem };
  const kind = chatbyAttachmentKind(contentType)!;
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();
  await admin.storage.createBucket(CHATBY_ATTACHMENT_BUCKET, { public: false }).catch(() => {});
  const path = `${chatbyAttachmentFolder(ctx.storeId, orderId)}/chatby-${Date.now()}-${randomUUID().slice(0, 8)}.${kind.ext}`;
  const { data, error } = await admin.storage.from(CHATBY_ATTACHMENT_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: error?.message ?? "No se pudo preparar la subida." };
  return { path: data.path, token: data.token };
}

type ChatbyCheckRow = ChatbyHeldCheck & { message_id: string | null };

/** La marca de la confirmación por Chatby, si el pedido puede llevar el aviso (Provincia COD en Por confirmar). */
async function chatbyAskCheckFor(
  sb: SupabaseClient,
  row: OrderMasterRow,
): Promise<{ check: ChatbyCheckRow; reason: NonNullable<ReturnType<typeof chatbyAskBannerReason>> } | null> {
  // Sin leer la base cuando el pedido ni siquiera podría tenerlo.
  if (!chatbyAskBannerReason({ check: { outcome: "para_asesora", reason: "sin_ubicacion" }, master: row })) return null;
  const { data, error } = await sb
    .from("chatby_auto_checks")
    .select("outcome,reason,checked_at,evidence,message_id")
    .eq("order_id", row.order_id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const check = data as ChatbyCheckRow | null;
  const reason = chatbyAskBannerReason({ check, master: row });
  return check && reason ? { check, reason } : null;
}

/** El aviso «la clienta confirmó, pero…» de la pestaña Chatby (MOM §6.1, owner 08-11-2026). */
async function chatbyLocationHoldFor(
  sb: SupabaseClient,
  row: OrderMasterRow,
  conversation: ChatbyConversation,
): Promise<ChatbyLocationHold | null> {
  const found = await chatbyAskCheckFor(sb, row);
  if (!found) return null;
  const { check, reason } = found;
  const message =
    conversation.status === "ok" && check.message_id ? conversation.messages.find((m) => m.id === check.message_id) : undefined;
  const ask = chatbyAskKindFor({ reason, messageText: message?.text ?? null, orderAddress: row.address ?? null });
  // (0325) Qué encontró Google para la dirección actual y por qué no se usó.
  // `order_geocodes` no tiene políticas: la lee el servidor, ya autorizado el
  // pedido (`authorizeOrder`). Si falla, el aviso sale como antes.
  const google =
    reason === "direccion_incompleta"
      ? null
      : await orderGeocodeFinding(createAdminSupabase(), {
          order_id: row.order_id,
          address: row.address ?? null,
          district: row.district ?? null,
          province: row.province ?? null,
          region: row.region ?? null,
        }).catch((cause) => {
          console.error("[chatby] lo que encontró Google", row.order_id, cause);
          return null;
        });
  return chatbyLocationHoldFrom({
    google,
    reason,
    ask,
    check,
    master: row,
    now: new Date(),
    // La ventana de 24 h de la clienta alarga la de 72 h del pedido (owner, 08-11-2026).
    messages: conversation.status === "ok" ? conversation.messages : undefined,
  });
}

/**
 * Deja escrito en la marca que se le pidió la ubicación (`evidence.asked_at` y
 * `held_at`). Así la pasada de la ubicación relee el chat del que quedó por la
 * dirección incompleta. Devuelve el motivo, o null si no había nada que marcar.
 */
async function markChatbyLocationAsked(admin: SupabaseClient, row: OrderMasterRow): Promise<string | null> {
  const found = await chatbyAskCheckFor(admin, row);
  if (!found) return null;
  const { error } = await admin
    .from("chatby_auto_checks")
    .update({ evidence: chatbyAskEvidence(found.check, new Date()) })
    .eq("order_id", row.order_id)
    .eq("outcome", "para_asesora")
    .eq("reason", found.reason);
  if (error) throw new Error(error.message);
  return found.reason;
}

/** Búsqueda global, para encontrar un pedido fuera de la pestaña activa. */
export async function searchOrders(query: string): Promise<OrderMasterRow[]> {
  return searchOrderMaster(query);
}

/**
 * Huella liviana para refrescar el listado solo cuando cambió algo. Evita
 * recargar 100 filas cada pocos segundos si la operación está quieta.
 *
 * Cada pestaña abierta la pide cada 45 s, así que lo que cuesta se paga
 * multiplicado. La sesión se comprueba con `getCurrentUser` (el JWT se valida
 * en local, como en proxy.ts) y no con `auth.getUser()`, que era un viaje a
 * Supabase Auth por pestaña y por sondeo. La autorización real no cambia: la
 * lectura de abajo va bajo RLS con el mismo token.
 *
 * Y la huella solo se mueve cuando un pedido cambia DE VERDAD: desde la 0204, un
 * recálculo que deja la fila igual no toca `updated_at`.
 */
export async function getOrderMasterChangeToken(): Promise<string | null> {
  const user = await getCurrentUser();
  if (!user) return null;
  const sb = await createServerSupabase();
  const { data } = await sb
    .from("order_master")
    .select("updated_at")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { updated_at?: string } | null)?.updated_at ?? null;
}

/**
 * Cambia el ciclo de recontacto de una tienda desde la propia cola (§6.1).
 *
 * VIVE EN EL MASTER Y NO SOLO EN AJUSTES porque el efecto se mide acá: quien lo
 * mueve ve en el mismo renglón cómo cambia «Hoy». Ajustes guarda el mismo campo
 * para quien está configurando una tienda nueva.
 *
 * PIDE OWNER/ADMIN. El ciclo reparte la carga diaria de todo el equipo, así que
 * no es una preferencia de quien mira la pantalla. La comprobación va contra la
 * organización DE ESA TIENDA: ser admin en una empresa no da mando sobre otra.
 */
export async function setStoreConfirmationCycle(
  storeId: string,
  days: number,
): Promise<MasterActionState> {
  const requested = Math.trunc(Number(days));
  if (
    !Number.isFinite(requested)
    || requested < CONFIRMATION_CYCLE_MIN_DAYS
    || requested > CONFIRMATION_CYCLE_MAX_DAYS
  ) {
    return {
      error: `El ciclo debe estar entre ${CONFIRMATION_CYCLE_MIN_DAYS} y ${CONFIRMATION_CYCLE_MAX_DAYS} días.`,
    };
  }

  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  // La tienda se lee por RLS: si el usuario no la ve, no existe para él.
  const { data: store } = await sb
    .from("stores")
    .select("id,org_id,name")
    .eq("id", storeId)
    .maybeSingle();
  if (!store) return { error: "Sin acceso a esta tienda." };

  // «Administrar tiendas» (MOM §16): owner/admin, o el rol Administración.
  if (!(await hasOrgPermission((store as { org_id: string }).org_id, "stores.manage"))) {
    return { error: "Tu rol no permite cambiar el ciclo de la tienda." };
  }

  const admin = createAdminSupabase();
  const { error } = await admin
    .from("stores")
    .update({ confirmation_cycle_days: requested })
    .eq("id", storeId);
  if (error) return { error: `No se pudo guardar el ciclo: ${error.message}` };

  // Sin esto el ajuste no se notaría hasta que el barrido pasara por cada
  // pedido: la cola seguiría repartida con el ciclo viejo durante horas.
  const touched = await applyConfirmationCycleToStore(admin, storeId, requested);
  revalidatePath(MASTER_PATH);
  revalidatePath(`/dashboard/${storeId}/settings`);

  const name = (store as { name?: string }).name ?? "la tienda";
  return {
    notice:
      `Ciclo de ${name}: ${requested} ${requested === 1 ? "día" : "días"}.`
      + (touched ? ` ${touched} pedidos reprogramados.` : ""),
  };
}

// ---------------------------------------------------------------------------
// Fase 3 — salidas manuales con rótulo interno y QR
// ---------------------------------------------------------------------------

// `por_definir` es una salida rotulada sin courier decidido: el almacén arma y
// pega el rótulo, y el courier se fija cuando la caja entra a una ruta (§4).
const MANUAL_ROUTE_COURIERS = ["axel", "urpi", "propio", "olva", COURIER_TBD] as const;
export type ManualRouteCourier = (typeof MANUAL_ROUTE_COURIERS)[number];

const MANUAL_COURIER_LABEL: Record<ManualRouteCourier, string> = {
  axel: "Axel Courier",
  urpi: "Urpi",
  // Token legado hasta que la migración de rutas vincule provider_id. Toda
  // salida nueva que lo usa ya se valida contra el operador Grupo GF.
  propio: "Grupo GF Courier",
  olva: "Olva",
  [COURIER_TBD]: "Sin courier definido",
};

export interface CreateManualRouteOutputInput {
  /** Courier manual, o `por_definir` para decidirlo al entrar a la ruta (§4). */
  courier: RouteKey | ManualRouteCourier;
  dispatchDate: string;
  note?: string;
  /**
   * Solo Olva: el tracking que emite Olva («2552504-26»), si ya se tiene. Es
   * opcional al crear —la guía suele emitirse en el mostrador, después del
   * rótulo— y se puede completar luego con `setOlvaTracking` (§12).
   */
  olvaTracking?: string;
}

/** El año a dos dígitos que la página de Olva preselecciona como «emisión». */
function olvaDefaultEmision(): string {
  return limaTodayKey().slice(2, 4);
}

export interface CreateManualRouteOutputResult extends MasterActionState {
  shipmentId?: string;
  outputCode?: string;
  labelUrl?: string;
}

function isManualCourier(courier: string): courier is ManualRouteCourier {
  return (MANUAL_ROUTE_COURIERS as readonly string[]).includes(courier);
}

function routeOperation(row: OrderMasterRow, couriers: string[]): OperationKind {
  if (["lima", "provincia_cod", "agencia"].includes(row.macro_operation ?? "")) {
    return row.macro_operation as OperationKind;
  }
  return classifyOperation(row, couriers.map((courier) => ({ courier })));
}

/**
 * El día de «Programar envío» que sigue vigente antes de crear la salida, si es
 * hoy o uno que viene (`carriedDispatchDay`). Sin lectura, null: la salida se
 * crea igual.
 */
async function programmedDayForOutput(
  admin: ReturnType<typeof createAdminSupabase>,
  orderId: string,
  outputCreatedAt: readonly (string | null | undefined)[],
): Promise<string | null> {
  const { data, error } = await admin
    .from("order_events")
    .select("kind,occurred_at,reason,payload")
    .eq("order_id", orderId)
    .in("kind", [DISPATCH_DATE_SET, DISPATCH_DATE_CLEARED]);
  if (error) return null;
  const events = (data ?? []) as { kind: string; occurred_at: string; reason?: string | null; payload?: unknown }[];
  return carriedDispatchDay(currentDispatchDate(events, outputCreatedAt)?.date ?? null, limaTodayKey());
}

/**
 * Deja la fecha programada como salida programada de Grupo GF (`gf_dispatch_programs`),
 * que es lo que leen Repro Lima, Despacho del día y el plan de reparto. Un
 * programa que ya existe (Repro Lima, Despacho del día) manda y no se toca.
 */
async function carryDispatchDateToGfProgram(
  admin: ReturnType<typeof createAdminSupabase>,
  ctx: OrderContext,
  day: string,
): Promise<void> {
  const { data: existing, error } = await admin
    .from("gf_dispatch_programs")
    .select("order_id")
    .eq("order_id", ctx.row.order_id)
    .maybeSingle();
  if (error || existing) return;
  const write = await writeGfDispatchProgram(admin, {
    orderId: ctx.row.order_id,
    storeId: ctx.storeId,
    day,
    reason: "envío programado antes del rótulo",
    actor: ctx.userId,
    request: null,
    from: null,
  });
  if (write.error) console.error("carryDispatchDateToGfProgram", write.error);
}

/**
 * Registra una salida que no tiene API propia. La caja nace en custodia de la
 * empresa y con rótulo generado; recién la mesa de despacho puede marcarla
 * lista, cotejarla y transferirla al motorizado.
 */
export async function createManualRouteOutput(
  orderId: string,
  input: CreateManualRouteOutputInput,
): Promise<CreateManualRouteOutputResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite crear salidas." };
  if (!isManualCourier(input.courier)) return { error: "Ese courier usa un flujo de guía propio." };

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const dispatchDate = input.dispatchDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dispatchDate)) {
    return { error: "Elige una fecha de salida válida." };
  }
  if (dispatchDate < limaTodayKey()) return { error: "La fecha de salida no puede estar en el pasado." };

  const admin = createAdminSupabase();
  const saleBlock = await legacySaleSendBlock(admin, orderId);
  if (saleBlock) return { error: saleBlock };
  // La lista de pago adelantado (MOM §41): la salida de Grupo GF, Urpi y los
  // demás motorizados sale solo con el pedido pagado completo (cobro cero).
  const prepayBlock = await prepayGuideBlock(admin, ctx.row as unknown as PrepayOrderRow);
  if (prepayBlock) return { error: prepayBlock };
  // Las salidas se leen ANTES del cierre a propósito: para saber si un pedido
  // cerrado merece otro intento hay que preguntarle a su guía POR QUÉ se cerró.
  const { data: existing, error: existingError } = await admin
    .from("shipments")
    .select("id,courier,delivery_status,custody_state,reported_status,created_at")
    .eq("order_id", orderId)
    .order("created_at", { ascending: true });
  if (existingError) return { error: existingError.message };

  // UN PEDIDO CERRADO PORQUE LA ENTREGA FALLÓ SÍ MERECE OTRA SALIDA. El MOM §11
  // nombra «guía cancelada por courier y devolución» como entrada elegible a
  // Reproprovincia, y su sección de Swayp dice que «una salida Swayp puede
  // coexistir con la devolución Aliclik». Pero una devolución deja el pedido en
  // `devuelto` —terminal— y este guarda lo bloqueaba: con stock ya puesto en
  // provincia, no había forma de emitir la Swayp que lo aprovechara. Eran 844
  // guías sobre 842 pedidos.
  //
  // El guarda NO se quita: sigue vivo para lo que sí está cerrado de verdad. Lo
  // que se distingue es POR QUÉ se cerró, y eso no lo dice el estado del pedido
  // —`anulado` cubre tanto «lo canceló el courier» como «lo cancelamos nosotros»—
  // sino la etiqueta que Aliclik puso en la guía.
  const cerradoPorEntregaFallida = ((existing ?? []) as { reported_status?: string | null }[]).some(
    (o) => etiquetaDiceTerminoSinEntregar(o.reported_status),
  );
  if (isTerminalGeneral(ctx.row.general_status) && !cerradoPorEntregaFallida) {
    return { error: "El pedido está cerrado. Reábrelo antes de crear otra salida." };
  }
  const outputs = (existing ?? []) as {
    id: string;
    courier: string;
    delivery_status: string;
    custody_state: string | null;
    created_at?: string | null;
  }[];
  const active = outputs.filter(
    (output) =>
      output.custody_state !== "devuelto" &&
      ["pendiente", "en_ruta", "por_preparar"].includes(output.delivery_status),
  );
  const note = input.note?.trim() ?? "";
  if (active.length > 0 && !note) {
    return {
      error: `Este pedido todavía tiene ${active.length} salida${active.length === 1 ? "" : "s"} activa${active.length === 1 ? "" : "s"}. Escribe el motivo de la salida adicional.`,
    };
  }

  // Sin courier decidido no se puede juzgar la repetición por modalidad (§4):
  // esa regla se aplica cuando la salida adopta un courier al entrar a la ruta.
  // El máximo de cinco salidas sí rige siempre, porque no depende del courier.
  const courier: ManualRouteCourier = input.courier;
  const tbd = courier === COURIER_TBD;
  const operation = input.courier === "olva"
    ? "agencia"
    : routeOperation(ctx.row, outputs.map((output) => output.courier));
  if (input.courier === "propio") {
    // La tarjeta no es un permiso. Entre abrir el pedido y confirmar pudieron
    // pausar el distrito, vencer la tarifa o suspender el contrato; por eso se
    // repite exactamente la misma lectura justo antes de crear la salida.
    // La pausa gobierna el momento de ASIGNAR, no una fecha futura escrita en
    // el formulario. Elegir mañana no puede saltarse una pausa vigente hoy.
    const grupoGf = await loadGroupGfCourierRouteCheck(admin, ctx.row);
    if (!grupoGf.eligible) {
      return { error: grupoGf.reason };
    }
  }
  if (tbd) {
    if (outputs.length >= MAX_OUTPUTS_PER_ORDER) {
      return { error: "El pedido ya alcanzó el máximo de cinco salidas." };
    }
  } else {
    const priorOutputsWithCourier = outputs.filter((output) => {
      const current = output.courier.trim().toLowerCase();
      if (input.courier === "axel") return current === "axel" || current === "axel courier";
      if (input.courier === "propio") return current === "propio" || current === "motorizado propio";
      return current === input.courier;
    }).length;
    const repetition = canRepeatCourier({
      courier: MANUAL_COURIER_LABEL[input.courier],
      operation,
      priorOutputsWithCourier,
      totalOutputs: outputs.length,
    });
    if (!repetition.allowed) {
      return {
        error:
          repetition.reason === "max_outputs"
            ? "El pedido ya alcanzó el máximo de cinco salidas."
            : `${MANUAL_COURIER_LABEL[input.courier]} ya fue usado y no puede repetirse en esta modalidad.`,
      };
    }
  }

  // El adelanto de Olva. UN PEDIDO YA COBRADO NO DEBE ADELANTO: el que pagó en
  // el checkout no tiene ni una fila en `order_payments`, así que sumar
  // comprobantes validados daba «Hay S/ 0.00» y bloqueaba la salida de un
  // pedido pagado entero (#KP135087, S/ 89,10 por pasarela). Es la misma regla
  // de §12 —«un pedido pagado en el checkout no tiene cobro que gestionar»— y
  // la misma que ya aplican la guía Swayp y la clave de recojo: `orderFullyPaid`
  // decide, y los comprobantes solo se suman cuando el checkout no cobró.
  if (
    input.courier === "olva" &&
    !orderFullyPaid({
      financialStatus: ctx.row.financial_status,
      totalRefunded: ctx.row.total_refunded,
      paymentGateway: ctx.row.payment_gateway,
      paymentState: ctx.row.payment_state,
    })
  ) {
    const { data: payments, error: paymentError } = await admin
      .from("order_payments")
      .select("amount")
      .eq("order_id", orderId)
      .eq("validation_status", "validado");
    if (paymentError) return { error: `No se pudo validar el adelanto: ${paymentError.message}` };
    const validated = (payments ?? []).reduce(
      (sum, payment) => sum + Number((payment as { amount: number | string | null }).amount ?? 0),
      0,
    );
    if (validated < ADELANTO_MINIMO) {
      return {
        error: `Olva Agencia requiere al menos ${ADELANTO_MINIMO_LABEL} validados. Hay S/ ${validated.toFixed(2)}.`,
      };
    }
  }

  // El tracking de Olva, si ya se tiene al crear. Se valida ANTES de insertar:
  // un número mal tecleado no puede dejar creada una salida a medias.
  let olvaId: OlvaTrackingId | null = null;
  if (input.courier === "olva" && (input.olvaTracking ?? "").trim()) {
    const parsed = parseOlvaTracking(input.olvaTracking, olvaDefaultEmision());
    if (!parsed.ok) return { error: parsed.error };
    const dup = await olvaTrackingTakenBy(admin, parsed.value, null);
    if (dup.error) return { error: dup.error };
    if (dup.taken) {
      return {
        error: `El tracking ${formatOlvaTracking(parsed.value)} ya está en la salida de ${dup.taken.order_name ?? "otro pedido"}. Revisa el número.`,
      };
    }
    olvaId = parsed.value;
  }

  const { data: order } = await admin
    .from("orders")
    .select("line_items")
    .eq("id", orderId)
    .maybeSingle();
  const lineItems = ((order as { line_items?: { title?: string | null; quantity?: number | null }[] } | null)
    ?.line_items ?? []);
  const product = lineItems
    .map((item) => `${item.title ?? "Producto"}${(item.quantity ?? 1) > 1 ? ` ×${item.quantity}` : ""}`)
    .join(" | ") || null;

  // La fecha de «Programar envío» no se pierde al generar el rótulo de Lima
  // (12-11-2026, MOM §6.2): #KP204348 se programó para el lun 16/11 y, al
  // imprimir su rótulo «por definir», la lista lo puso a salir el jue 12/11.
  // La fecha vigente pasa a ser la salida programada de Grupo GF.
  const carriedDay = tbd && operation === "lima"
    ? await programmedDayForOutput(admin, orderId, outputs.map((output) => output.created_at))
    : null;
  const plannedDate = carriedDay && dispatchDate === limaTodayKey() ? carriedDay : dispatchDate;

  const shipmentId = crypto.randomUUID();
  // El mismo generador que usa la restauración al deshacer un relleno: si las
  // dos fórmulas divergieran, devolver una salida a «por definir» le pondría un
  // código distinto del que tuvo, y el rótulo pegado a la caja dejaría de casar.
  const guideCode = manualRouteGuideCode(ctx.row.order_name, shipmentId, input.courier);
  // El rótulo es un PDF de 100 × 150 mm: el HTML imprimía a tamaño A4 y salía
  // diminuto en una esquina de la hoja.
  const labelUrl = `/api/pedidos/rotulos?ids=${shipmentId}`;
  const assignedAt = new Date().toISOString();
  const { data: inserted, error: insertError } = await admin
    .from("shipments")
    .insert({
      id: shipmentId,
      store_id: ctx.storeId,
      courier: input.courier,
      guide_code: guideCode,
      delivery_status: "pendiente",
      status_category: "pending",
      order_id: orderId,
      matched: true,
      match_method: "manual",
      order_name: ctx.row.order_name,
      customer_name: ctx.row.customer_name,
      customer_phone: ctx.row.customer_phone,
      product,
      district: ctx.row.district,
      province: ctx.row.province,
      city: ctx.row.district,
      region: ctx.row.region,
      delivery_address: ctx.row.address,
      delivery_reference: ctx.row.reference,
      latitude: ctx.row.latitude,
      longitude: ctx.row.longitude,
      assigned_at: assignedAt,
      next_followup_at: `${plannedDate}T12:00:00-05:00`,
      preparation_state: "rotulo_generado",
      custody_state: "empresa",
      created_via: MANUAL_ROUTE_CREATED_VIA,
      label_url: labelUrl,
      ...(input.courier === "olva" ? { pickup_state: "pendiente_de_envio" } : {}),
      ...(olvaId ? { olva_tracking: olvaId.tracking, olva_emision: olvaId.emision } : {}),
    })
    .select("id,output_code")
    .single();
  if (insertError || !inserted) {
    return { error: insertError?.message ?? "No se pudo crear la salida." };
  }

  const outputCode = (inserted as { output_code?: string | null }).output_code ?? guideCode;
  const eventError = await recordEvent(admin, ctx, {
    kind: "route_output_created",
    source: input.courier === "olva" ? "olva" : "manual",
    courier: input.courier,
    guideCode,
    shipmentId,
    reason: note || null,
    note: tbd
      ? `${outputCode} creada sin courier definido; se fijará al entrar a una ruta. Salida prevista ${plannedDate}${carriedDay ? " (envío programado)" : ""}.`
      : `${outputCode} creada para ${MANUAL_COURIER_LABEL[input.courier]}; salida prevista ${plannedDate}.${
          olvaId ? ` Tracking Olva ${formatOlvaTracking(olvaId)}.` : ""
        }`,
    payload: {
      outputCode,
      dispatchDate: plannedDate,
      activeOutputsAtCreation: active.map((output) => output.id),
      labelUrl,
      ...(olvaId ? { olvaTracking: formatOlvaTracking(olvaId) } : {}),
    },
  });

  if (carriedDay) await carryDispatchDateToGfProgram(admin, ctx, carriedDay);

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  revalidatePath("/dashboard/pedidos/despacho");
  return {
    notice: `${outputCode} creada. Imprime el rótulo y entrégala a almacén para el escaneo de preparación.${tbd ? " El courier se fija cuando la caja entre a una ruta en la mesa de despacho." : ""}${eventError ? ` Aviso: no se pudo escribir el evento de auditoría (${eventError}).` : ""}`,
    shipmentId,
    outputCode,
    labelUrl,
  };
}


/**
 * Anula una salida de ruta manual que todavía no salió de la empresa (§4).
 *
 * El sistema ya exigía anular —«el pedido ya tiene una guía activa: …, anúlala
 * antes de crear otra» en los modales de Shalom y Tanders, «Cancélalas o recibe
 * su retorno antes de finalizar» en el cierre— pero solo había botón para las
 * guías de Shalom. Una salida `por_definir` creada por error bloqueaba el pedido
 * entero sin dar forma de deshacerla.
 *
 * Marca `anulado`; no borra. Ver `manualOutputIsCancelable`.
 */
/**
 * Registra —o corrige— el tracking de Olva de una salida que ya existe (§12).
 *
 * POR QUÉ APARTE DE CREAR LA SALIDA. La salida se crea al armar la caja, con el
 * rótulo interno; el tracking lo emite Olva en el mostrador, después, y llega
 * por el correo de confirmación. Casi siempre se conoce DESPUÉS de crearla.
 *
 * Es lo que hace posible el rastreo: sin tracking, el cron no tiene nada que
 * preguntar y el estado de agencia se marca a mano —que es lo que se hacía—.
 * Corregirlo escribe un evento con el valor anterior; no se borra nada.
 */
export async function setOlvaTracking(
  shipmentId: string,
  input: { tracking: string },
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite editar salidas." };

  const parsed = parseOlvaTracking(input.tracking, olvaDefaultEmision());
  if (!parsed.ok) return { error: parsed.error };
  const id = parsed.value;

  const admin = createAdminSupabase();
  const { data: shipmentRow, error: shipmentError } = await admin
    .from("shipments")
    .select("id,order_id,courier,guide_code,output_code,delivery_status,olva_tracking,olva_emision")
    .eq("id", shipmentId)
    .maybeSingle();
  if (shipmentError) return { error: `No se pudo leer la salida: ${shipmentError.message}` };
  if (!shipmentRow) return { error: "No se encontró la salida." };
  const output = shipmentRow as {
    id: string;
    order_id: string | null;
    courier: string;
    guide_code: string | null;
    output_code: string | null;
    delivery_status: string;
    olva_tracking: string | null;
    olva_emision: string | null;
  };
  if (!output.order_id) return { error: "Esa salida no está vinculada a ningún pedido." };
  if (output.courier.trim().toLowerCase() !== "olva") {
    return { error: "El tracking de Olva solo se registra en una salida de Olva." };
  }

  const ctx = await authorizeOrder(output.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const previous =
    output.olva_tracking && output.olva_emision
      ? formatOlvaTracking({ tracking: output.olva_tracking, emision: output.olva_emision })
      : null;
  const next = formatOlvaTracking(id);
  if (previous === next) return { notice: `El tracking ${next} ya estaba registrado.` };

  const dup = await olvaTrackingTakenBy(admin, id, output.id);
  if (dup.error) return { error: dup.error };
  if (dup.taken) {
    return {
      error: `El tracking ${next} ya está en la salida de ${dup.taken.order_name ?? "otro pedido"}. Revisa el número.`,
    };
  }

  const { error: updateError } = await admin
    .from("shipments")
    .update({
      olva_tracking: id.tracking,
      olva_emision: id.emision,
      // Un tracking nuevo es otro envío para Olva: lo que se sabía del
      // anterior no describe a este. El cron lo vuelve a leer en la siguiente
      // pasada.
      olva_status: null,
      olva_raw: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", output.id);
  if (updateError) {
    if (/duplicate key|23505/i.test(updateError.message)) {
      return { error: `El tracking ${next} fue registrado en otra salida mientras escribías. Revisa el número.` };
    }
    return { error: `No se pudo guardar el tracking: ${updateError.message}` };
  }

  await recordEvent(admin, ctx, {
    kind: "olva_tracking_linked",
    source: "olva",
    courier: "olva",
    guideCode: output.guide_code,
    shipmentId: output.id,
    note: previous
      ? `Tracking Olva corregido en ${output.output_code ?? output.guide_code ?? "la salida"}: ${previous} → ${next}.`
      : `Tracking Olva ${next} registrado en ${output.output_code ?? output.guide_code ?? "la salida"}.`,
    payload: { olvaTracking: next, previousOlvaTracking: previous },
  });

  revalidatePath(MASTER_PATH);
  return {
    notice: `Tracking ${next} registrado. Kapta consultará su estado en Olva cada media hora.`,
  };
}

export async function cancelManualRouteOutput(
  shipmentId: string,
  input: { note?: string } = {},
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  // Mismo permiso que crearla: es una corrección de registro interno, no una
  // escritura hacia el courier (esas piden permisos propios, ver `permissions`).
  if (!perms.can("master.edit")) return { error: "Tu rol no permite anular salidas." };

  const admin = createAdminSupabase();
  const { data: shipmentRow, error: shipmentError } = await admin
    .from("shipments")
    .select("id,order_id,courier,guide_code,output_code,delivery_status,custody_state,custody_transferred_at,created_via")
    .eq("id", shipmentId)
    .maybeSingle();
  if (shipmentError) return { error: `No se pudo leer la salida: ${shipmentError.message}` };
  if (!shipmentRow) return { error: "No se encontró la salida." };
  const output = shipmentRow as {
    id: string;
    order_id: string | null;
    courier: string;
    guide_code: string | null;
    output_code: string | null;
    delivery_status: string;
    custody_state: string | null;
    custody_transferred_at: string | null;
    created_via: string | null;
  };
  if (!output.order_id) return { error: "Esa salida no está vinculada a ningún pedido." };

  const ctx = await authorizeOrder(output.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  // Se revalida acá y no solo en la interfaz: un botón que no se pinta no es una
  // autorización, y entre que se abrió el drawer y se confirmó, la caja pudo
  // haber pasado al motorizado.
  if (output.created_via !== MANUAL_ROUTE_CREATED_VIA) {
    return {
      error:
        "Esa salida no es de ruta manual. Las guías de Aliclik, Shalom y Tanders se anulan desde su propio botón, que además avisa al courier.",
    };
  }
  if (!manualOutputIsCancelable(output)) {
    return {
      error:
        output.delivery_status !== "pendiente"
          ? `La salida está ${output.delivery_status.replace("_", " ")}: ya no es un registro por corregir. Registra su retorno desde el cierre.`
          : "La caja ya salió con el motorizado. Recibe su retorno en vez de anularla.",
    };
  }

  const label = output.output_code ?? output.guide_code ?? shipmentId.slice(0, 8).toUpperCase();
  const note = input.note?.trim() ?? "";
  if (note.length > 2000) return { error: "La nota es demasiado larga (máx. 2000)." };

  const occurredAt = new Date().toISOString();
  const { error: updateError } = await admin
    .from("shipments")
    .update({
      delivery_status: "anulado",
      status_category: "closed",
      pickup_state: null,
      next_followup_at: null,
      updated_at: occurredAt,
    })
    .eq("id", shipmentId)
    // Vuelve a exigir las condiciones EN LA ESCRITURA: si otra pestaña despachó
    // la caja entre la lectura de arriba y este update, no la anula igual.
    .eq("delivery_status", "pendiente")
    .eq("created_via", MANUAL_ROUTE_CREATED_VIA)
    .is("custody_transferred_at", null);
  if (updateError) return { error: `No se pudo anular la salida: ${updateError.message}` };

  const eventError = await recordEvent(admin, ctx, {
    kind: "route_output_cancelled",
    source: "manual",
    courier: output.courier,
    guideCode: output.guide_code,
    shipmentId,
    reason: note || null,
    note: `${label} anulada; la caja nunca salió de la empresa.${note ? ` Motivo: ${note}` : ""}`,
    occurredAt,
    payload: { outputCode: output.output_code, previousStatus: output.delivery_status },
  });

  await recomputeOrderMasterSafe(admin, [output.order_id]);
  revalidatePath(MASTER_PATH);
  revalidatePath("/dashboard/pedidos/despacho");
  return {
    notice: `${label} anulada. El pedido ya puede recibir otra salida.${eventError ? ` Aviso: no se pudo escribir el evento de auditoría (${eventError}).` : ""}`,
  };
}

/**
 * Anula la guía de Swayp de una salida que todavía no salió de la empresa, y si
 * esa salida era una «por definir» rellenada, la DEVUELVE a por definir.
 *
 * EL BOTÓN QUE FALTABA, y el pedido #AUR176830 lo enseña completo. Su salida
 * nació sin courier, se le escribió encima la guía de Swayp y al querer cambiar
 * de courier no había dónde deshacerlo: rellenar la salida le cambia la vía, así
 * que «Anular salida» deja de ofrecerse (§4, y con razón: una guía que ya existe
 * en el courier no se mata sólo de nuestro lado), y «Anular» es de Shalom. El
 * único botón alcanzable era el de Envíos, cuya disposición «cancela» significa
 * que LA CLIENTA canceló la venta — así que cerró el pedido, y Tanders se negó a
 * emitir la guía siguiente. La misma forma de #KP127639 por una tercera puerta.
 *
 * QUÉ HACE, según lo que encuentre:
 *
 *  - Si la salida fue rellenada (evento `route_output_filled`), se DESHACE el
 *    relleno: vuelve a `por definir`, `pendiente`, con su código interno
 *    reconstruido. La caja sigue armada, rotulada y en el almacén; lo único que
 *    dejó de ser cierto es quién la lleva. Ver `restoredRouteOutputPatch`.
 *  - Si nació como guía Swayp directa, se marca `anulado`, que es lo que es.
 *
 * Y SI SWAYP LA EMITIÓ DE VERDAD, se cancela allá PRIMERO. Marcarla anulada
 * acá dejándola viva del otro lado es la peor de las dos mentiras; es la misma
 * regla que sigue `cancelShalomGuide`. Una guía con código local —Swayp no la
 * emitió— es un registro nuestro y no hay a quién avisar.
 */
export async function cancelFenixOutput(
  shipmentId: string,
  input: { note?: string } = {},
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  // Mismo permiso que crear y anular una salida de ruta manual: no hay permiso
  // propio de Swayp porque las guías Swayp se crean desde Envíos, con acceso al
  // envío. Lo que se decide acá es el registro de la salida en el Master.
  if (!perms.can("master.edit")) return { error: "Tu rol no permite anular salidas." };

  const admin = createAdminSupabase();
  const { data: shipmentRow, error: shipmentError } = await admin
    .from("shipments")
    .select(
      "id,order_id,order_name,courier,guide_code,output_code,delivery_status,created_via,custody_state,custody_transferred_at,dispatched_at,swayp_guide,fenix_shipment_id",
    )
    .eq("id", shipmentId)
    .maybeSingle();
  if (shipmentError) return { error: `No se pudo leer la salida: ${shipmentError.message}` };
  if (!shipmentRow) return { error: "No se encontró la salida." };
  const output = shipmentRow as {
    id: string;
    order_id: string | null;
    order_name: string | null;
    courier: string;
    guide_code: string | null;
    output_code: string | null;
    delivery_status: string;
    created_via: string | null;
    custody_state: string | null;
    custody_transferred_at: string | null;
    dispatched_at: string | null;
    swayp_guide: string | null;
    fenix_shipment_id: string | null;
  };
  if (!output.order_id) return { error: "Esa salida no está vinculada a ningún pedido." };

  const ctx = await authorizeOrder(output.order_id);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  // Se revalida acá y no solo en la interfaz: un botón que no se pinta no es una
  // autorización, y entre que se abrió el drawer y se confirmó la caja pudo
  // haber salido con el motorizado.
  if (output.created_via !== FENIX_DIRECT_CREATED_VIA || output.courier !== "fenix") {
    return {
      error:
        "Esa salida no es una guía Swayp directa. Las de Aliclik, Shalom y Tanders se anulan desde su propio botón, y las de ruta manual desde «Anular salida».",
    };
  }
  if (!fenixOutputIsCancelable(output)) {
    return {
      error:
        output.dispatched_at || output.custody_transferred_at
          ? "La caja ya salió con el motorizado. Recibe su retorno en vez de anular la guía."
          : `La salida está ${output.delivery_status.replace("_", " ")}: ya no es una guía por corregir.`,
    };
  }

  // Swayp solo deja cancelar en estado 1 (Generada); más allá el camino es la
  // devolución. Si dice que no, se para acá: la mentira que hay que evitar es
  // una guía viva en Swayp y anulada en el panel.
  if (output.swayp_guide && env.swaypEnabled()) {
    try {
      const [outcome] = await cancelGuides(swaypOptsFromEnv(), [output.swayp_guide]);
      if (outcome && !outcome.ok) {
        return { error: `Swayp no canceló la guía ${output.swayp_guide}: ${outcome.message}` };
      }
    } catch (err) {
      return {
        error: `No se pudo avisar a Swayp para cancelar ${output.swayp_guide}: ${
          err instanceof Error ? err.message : "error desconocido"
        }. La guía sigue viva allá, así que no se tocó acá.`,
      };
    }
  }

  // ¿Esta fila fue antes una salida «por definir»? Se pregunta por el EVENTO y
  // no por la forma: una fila rellenada y una creada de cero acaban idénticas, y
  // deducirlo es lo que `cancelledAsRecordCorrection` documenta como peligroso.
  const { data: filledEvents } = await admin
    .from("order_events")
    .select("kind,shipment_id")
    .eq("order_id", output.order_id)
    .eq("kind", ROUTE_OUTPUT_FILLED);
  const wasFilled = filledShipmentIds(
    (filledEvents ?? []) as { kind: string; shipment_id: string | null }[],
  ).has(shipmentId);

  const label = output.output_code ?? output.guide_code ?? shipmentId.slice(0, 8).toUpperCase();
  const note = input.note?.trim() ?? "";
  if (note.length > 2000) return { error: "La nota es demasiado larga (máx. 2000)." };
  const occurredAt = new Date().toISOString();

  const { error: updateError } = await admin
    .from("shipments")
    .update(
      wasFilled
        ? {
            ...restoredRouteOutputPatch(output.order_name, shipmentId),
            // Los del courier los limpia quien los escribió: si quedaran, la
            // salida diría que tiene guía de Swayp sin tenerla.
            swayp_guide: null,
            swayp_state: null,
            fenix_shipment_id: null,
            next_followup_at: null,
            updated_at: occurredAt,
          }
        : {
            delivery_status: "anulado",
            status_category: "closed",
            pickup_state: null,
            next_followup_at: null,
            updated_at: occurredAt,
          },
    )
    .eq("id", shipmentId)
    // Repite en la ESCRITURA lo que se comprobó al leer: si otra pestaña despachó
    // la caja en el medio, no la pisa.
    .eq("created_via", FENIX_DIRECT_CREATED_VIA)
    .is("dispatched_at", null)
    .is("custody_transferred_at", null);
  if (updateError) return { error: `No se pudo anular la guía: ${updateError.message}` };

  const eventError = await recordEvent(admin, ctx, {
    kind: "guide_cancelled",
    source: "manual",
    courier: "fenix",
    guideCode: output.guide_code,
    shipmentId,
    reason: note || null,
    note:
      `Guía Swayp ${output.guide_code ?? label} anulada.` +
      (wasFilled ? " La salida vuelve a quedar sin courier definido; la caja no se movió." : "") +
      (note ? ` Motivo: ${note}` : ""),
    occurredAt,
    payload: {
      outputCode: output.output_code,
      restoredToTbd: wasFilled,
      swaypGuide: output.swayp_guide,
    },
  });

  await recomputeOrderMasterSafe(admin, [output.order_id]);
  revalidatePath(MASTER_PATH);
  revalidatePath("/dashboard/envios");
  return {
    notice: wasFilled
      ? `${label} vuelve a estar sin courier definido. La caja no se movió y el pedido ya puede recibir otra guía.${eventError ? ` Aviso: no se pudo escribir el evento de auditoría (${eventError}).` : ""}`
      : `Guía Swayp ${output.guide_code ?? label} anulada.${eventError ? ` Aviso: no se pudo escribir el evento de auditoría (${eventError}).` : ""}`,
  };
}

// ---------------------------------------------------------------------------
// Rótulos: resolver la salida de cada pedido (crear si hace falta)
// ---------------------------------------------------------------------------

export interface ResolveLabelsResult extends MasterActionState {
  /** Salidas a imprimir, en el orden en que se pidieron los pedidos. */
  shipmentIds: string[];
  created: number;
  reused: number;
  /**
   * Los pedidos cuyo rótulo se REIMPRIMIÓ, por nombre.
   *
   * Antes esto era solo el contador `reused`, y el aviso decía "3 rótulos
   * reimpresos" sin decir cuáles — la primera pregunta de quien lo lee, y no
   * había forma de responderla: la reimpresión no crea salida ni deja evento, o
   * sea que el dato no se podía recuperar después de ninguna manera. El bucle
   * tenía el pedido delante en el momento de decidir y lo tiraba.
   */
  reusedOrders: string[];
  /**
   * Los pedidos cuya última salida no entregó su courier y que salieron con
   * una salida NUEVA (§28, 09-10-2026): su rótulo se pega sobre la caja que
   * volvió, tapando el anterior.
   */
  reprogrammedOrders: string[];
  /** Pedidos que exigen una salida adicional justificada (§23). */
  blocked: { orderId: string; error: string }[];
}

/**
 * Prepara los rótulos de una tanda: por cada pedido, reusa la salida que sigue
 * en la empresa o crea una nueva sin courier decidido.
 *
 * El almacén pide "el rótulo", no "una salida": crear la salida es el efecto
 * interno de rotular. Por eso este paso no pregunta courier ni fecha — el
 * courier se fija cuando la caja entra a una ruta (§4).
 *
 * Reusar gana a crear: pulsar el botón dos veces no puede quemar el límite de
 * cinco salidas del pedido.
 */
export async function resolveLabelsForOrders(orderIds: string[]): Promise<ResolveLabelsResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite crear salidas.", shipmentIds: [], created: 0, reused: 0, reusedOrders: [], reprogrammedOrders: [], blocked: [] };
  }
  const unique = Array.from(new Set(orderIds.filter(Boolean)));
  if (!unique.length) {
    return { error: "No hay pedidos seleccionados.", shipmentIds: [], created: 0, reused: 0, reusedOrders: [], reprogrammedOrders: [], blocked: [] };
  }
  if (unique.length > MAX_BULK_OUTPUTS) {
    return {
      error: `Demasiados pedidos de una vez (máximo ${MAX_BULK_OUTPUTS}).`,
      shipmentIds: [], created: 0, reused: 0, reusedOrders: [], reprogrammedOrders: [], blocked: [],
    };
  }

  const admin = createAdminSupabase();
  const labelColumns =
    "id,order_id,order_name,courier,output_code,guide_code,created_via,custody_state,custody_transferred_at," +
    "delivery_status,reported_status,swayp_state,dispatched_at,returned_at,created_at,output_number";
  // Si una lectura falla no se decide nada: sin salidas a la vista, cada pedido
  // parecería no tener ninguna y se crearía una por pedido. La operación decide
  // si la salida que no entregó su courier libera el rótulo: solo en Lima (§28).
  const [{ data: shipmentRows, error: shipmentError }, { data: masterRows, error: masterError }] = await Promise.all([
    admin.from("shipments").select(labelColumns).in("order_id", unique),
    admin.from("order_master").select("order_id,order_name,macro_operation").in("order_id", unique),
  ]);
  if (shipmentError || masterError) {
    return {
      error: (shipmentError ?? masterError)!.message,
      shipmentIds: [], created: 0, reused: 0, reusedOrders: [], reprogrammedOrders: [], blocked: [],
    };
  }
  const master = (masterRows ?? []) as { order_id: string; order_name: string | null; macro_operation: string | null }[];
  const operationByOrder = new Map(master.map((row) => [row.order_id, row.macro_operation]));
  const masterNameByOrder = new Map(master.map((row) => [row.order_id, row.order_name]));
  const limaOrders = new Set(
    master.filter((row) => labelCreatesOutput(row.macro_operation)).map((row) => row.order_id),
  );

  type LabelOutputRow = OutputForDecision & {
    order_id: string | null;
    order_name: string | null;
    courier: string;
    delivery_status: string;
    guide_code: string | null;
    created_via: string | null;
    custody_transferred_at: string | null;
  };
  const byOrder = new Map<string, LabelOutputRow[]>();
  const nameByOrder = new Map<string, string>();
  for (const row of (shipmentRows ?? []) as unknown as LabelOutputRow[]) {
    if (!row.order_id) continue;
    const list = byOrder.get(row.order_id) ?? [];
    list.push(row);
    byOrder.set(row.order_id, list);
    if (row.order_name) nameByOrder.set(row.order_id, row.order_name);
  }

  const shipmentIds: string[] = [];
  const blocked: ResolveLabelsResult["blocked"] = [];
  const reusedOrders: string[] = [];
  const reprogrammedOrders: string[] = [];
  let created = 0;
  let reused = 0;

  for (const orderId of unique) {
    const decisionCtx = { lima: limaOrders.has(orderId) };
    let decision = decideLabelAction(byOrder.get(orderId) ?? [], decisionCtx);
    if (decision.kind === "create") {
      // Antes de crear, la foto del pedido se vuelve a leer: la de la tanda
      // puede tener decenas de segundos —cada creación recalcula el Master— y
      // mientras tanto otra persona pudo imprimir su salida nueva o Grupo GF
      // tomarlo. Con la foto vieja nacería una segunda salida viva para la
      // misma caja, y el motivo automático pasaría la puerta de §23 igual.
      const { data: fresh, error: freshError } = await admin.from("shipments").select(labelColumns).eq("order_id", orderId);
      if (freshError) {
        blocked.push({ orderId, error: freshError.message });
        continue;
      }
      const freshRows = (fresh ?? []) as unknown as LabelOutputRow[];
      byOrder.set(orderId, freshRows);
      for (const row of freshRows) if (row.order_name) nameByOrder.set(orderId, row.order_name);
      decision = decideLabelAction(freshRows, decisionCtx);
    }
    if (decision.kind === "reuse") {
      shipmentIds.push(decision.shipmentId);
      reused += 1;
      // El nombre sale de la salida que se reusa, que por definición existe.
      const name = nameByOrder.get(orderId);
      if (name) reusedOrders.push(name);
      continue;
    }
    // Fuera de Lima no se CREA la salida interna: la caja viaja con el rótulo
    // del courier (13-10-2026). Reusar y reimprimir siguen igual, arriba.
    if (decision.kind === "create" && !limaOrders.has(orderId)) {
      blocked.push({
        orderId,
        error: nonLimaLabelMessage(masterNameByOrder.get(orderId) ?? nameByOrder.get(orderId) ?? null, operationByOrder.get(orderId)),
      });
      continue;
    }
    if (decision.kind === "needs_justification") {
      blocked.push({
        orderId,
        error: `Tiene ${decision.activeOutputs} salida${decision.activeOutputs === 1 ? "" : "s"} todavía en la calle. Una salida adicional exige justificación: créala desde el pedido.`,
      });
      continue;
    }
    // La última salida no la entregó su courier: la nueva es su reprogramación
    // y el motivo lo escribe el sistema, porque el hecho ya lo reportó el
    // courier (§28, 09-10-2026). Sin él, la puerta de §23 la rechazaría
    // mientras la anterior siga `en_ruta` volviendo.
    const failure = decision.afterFailure ?? null;
    const note = failure
      ? reprogramOutputReason({ courier: failure.courier, returned: failure.returned, outputCode: failure.outputCode })
      : undefined;
    // La fecha prevista es solo seguimiento; hoy es la estimación honesta
    // mientras no exista la ruta que la fije de verdad.
    const result = await createManualRouteOutput(orderId, {
      courier: COURIER_TBD,
      dispatchDate: limaTodayKey(),
      note,
    });
    if (result.error || !result.shipmentId) {
      blocked.push({ orderId, error: result.error ?? "No se pudo crear la salida." });
      continue;
    }
    shipmentIds.push(result.shipmentId);
    created += 1;
    if (!failure) continue;
    const name = nameByOrder.get(orderId);
    if (name) reprogrammedOrders.push(name);
    // Si la anterior sigue viva para su courier (Tanders RETURNING, Swayp en
    // Devolución), la nueva es ADICIONAL: su justificación va en su propio
    // evento con las salidas que seguían vivas, igual que en la toma de Grupo
    // GF y en Swayp. Una vez, al nacer; quien la rellene después no la repite.
    const vivas = salidasQueEstorban((byOrder.get(orderId) ?? []).filter((o) => o.id !== result.shipmentId));
    if (vivas.length && note) {
      const ctx = await authorizeOrder(orderId);
      if (ctx) {
        await recordEvent(admin, ctx, {
          kind: "additional_output_reason",
          courier: COURIER_TBD,
          shipmentId: result.shipmentId,
          reason: note,
          note: `Salida adicional${result.outputCode ? ` ${result.outputCode}` : ""} con ${vivas.length} salida(s) todavía viva(s).`,
          payload: {
            salidas_vivas: vivas.map((o) => ({
              codigo: o.output_code ?? o.guide_code ?? null,
              courier: o.courier,
              estado: o.delivery_status,
            })),
          },
        });
      }
    }
  }

  const parts: string[] = [];
  if (created) parts.push(`${created} salida${created === 1 ? "" : "s"} creada${created === 1 ? "" : "s"}`);
  if (reused) {
    parts.push(
      `${reused} rótulo${reused === 1 ? "" : "s"} reimpreso${reused === 1 ? "" : "s"}` +
        (reusedOrders.length ? ` (${listNames(reusedOrders)})` : ""),
    );
  }
  if (reprogrammedOrders.length) {
    parts.push(
      `${reprogrammedOrders.length} con salida nueva porque su courier no entregó (${listNames(reprogrammedOrders)}): ` +
        "pega su rótulo sobre la caja que volvió, tapando el anterior",
    );
  }
  return {
    shipmentIds,
    created,
    reused,
    reusedOrders,
    reprogrammedOrders,
    blocked,
    notice: parts.length ? parts.join(" · ") : undefined,
    error: shipmentIds.length ? undefined : "Ningún pedido tiene un rótulo que imprimir.",
  };
}

// ---------------------------------------------------------------------------
// Salidas en lote
// ---------------------------------------------------------------------------

export interface BulkRouteOutputFailure {
  orderId: string;
  error: string;
}

export interface BulkRouteOutputResult extends MasterActionState {
  /** Salidas creadas, en el orden en que se pidieron los pedidos. */
  created: { orderId: string; shipmentId: string; outputCode: string }[];
  /** Pedidos que no pudieron crear su salida, con el motivo exacto de cada uno. */
  failed: BulkRouteOutputFailure[];
}

// Cuántos pedidos se procesan por tanda: evita agotar el tiempo del servidor.
// No se exporta: en un módulo "use server" solo pueden salir funciones async.
const MAX_BULK_OUTPUTS = 50;

/**
 * Crea la salida de varios pedidos con el mismo courier y fecha —el caso real
 * del almacén: "todos estos salen hoy con motorizado propio".
 *
 * Reutiliza `createManualRouteOutput` pedido por pedido a propósito: las reglas
 * (máximo de cinco salidas, motivo obligatorio si ya hay una activa, adelanto de
 * Olva) son de negocio y no pueden divergir entre la versión individual y la de
 * lote. El precio es una tanda más lenta; el beneficio, que no existan dos
 * verdades sobre cuándo se puede crear una salida.
 *
 * Un pedido que falla NO detiene a los demás: el resultado dice exactamente cuál
 * falló y por qué, porque en una tanda de cuarenta el operador necesita saber
 * qué le quedó pendiente, no un "hubo un error".
 */
export async function createManualRouteOutputsBulk(
  orderIds: string[],
  input: CreateManualRouteOutputInput,
): Promise<BulkRouteOutputResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite crear salidas.", created: [], failed: [] };
  }
  const unique = Array.from(new Set(orderIds.filter(Boolean)));
  if (!unique.length) return { error: "No hay pedidos seleccionados.", created: [], failed: [] };
  if (unique.length > MAX_BULK_OUTPUTS) {
    return {
      error: `Demasiados pedidos de una vez (máximo ${MAX_BULK_OUTPUTS}).`,
      created: [],
      failed: [],
    };
  }

  const created: BulkRouteOutputResult["created"] = [];
  const failed: BulkRouteOutputFailure[] = [];

  // Secuencial: cada salida lee y escribe las salidas previas de SU pedido, y
  // una tanda de cuarenta no justifica pelear por conexiones de base de datos.
  for (const orderId of unique) {
    try {
      const result = await createManualRouteOutput(orderId, input);
      if (result.error || !result.shipmentId) {
        failed.push({ orderId, error: result.error ?? "No se pudo crear la salida." });
        continue;
      }
      created.push({
        orderId,
        shipmentId: result.shipmentId,
        outputCode: result.outputCode ?? result.shipmentId,
      });
    } catch (error) {
      failed.push({ orderId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const notice = created.length
    ? `${created.length} salida${created.length === 1 ? "" : "s"} creada${created.length === 1 ? "" : "s"}.${failed.length ? ` ${failed.length} sin crear.` : ""}`
    : undefined;
  return {
    created,
    failed,
    notice,
    error: created.length ? undefined : "Ningún pedido pudo crear su salida.",
  };
}

export interface BulkStatusResult extends MasterActionState {
  /** Pedidos que quedaron en el estado pedido. */
  applied: string[];
  /** Los que no, con el motivo exacto de cada uno (incluye los saltados). */
  failed: BulkRouteOutputFailure[];
  /** Los que ni se intentaron: tienen una observación de cuadre abierta (§30.8). */
  skipped?: string[];
}

/**
 * El mismo gesto de «Gestión manual», aplicado a la selección: cerrar de una
 * tanda los pedidos que ya se entregaron y cobraron.
 *
 * Se hacía pedido por pedido, abriendo el drawer de cada uno. Con cincuenta
 * cerrados de la semana eso son cien clics y ninguna forma de saber cuáles
 * quedaron a medias.
 *
 * Reutiliza `setOrderStatus` y `addOrderComment` uno por uno a propósito: el
 * permiso para tocar un pedido ya cerrado, el motivo obligatorio y el registro
 * en el historial son reglas de negocio, y no pueden divergir entre la versión
 * individual y la de lote. El precio es una tanda más lenta.
 *
 * Si el estado falla, el comentario NO se escribe: un «PAGADO» sobre un pedido
 * que no cambió de estado es peor que no haber hecho nada, porque parece que sí.
 *
 * A ENTREGADO NO PASA UN PEDIDO CON OBSERVACIÓN DE CUADRE ABIERTA (MOM §30.8),
 * la misma guarda que «Aplicar al Master» desde la hoja: el motorizado cobró
 * distinto o la hoja contradice a Kapta, y quien liquida acepta el motivo
 * antes. Esos pedidos se saltan, se cuentan en el aviso y salen en la lista de
 * «con problemas» con el motivo; los demás de la tanda siguen. Si no se pueden
 * leer las observaciones no se aplica nada: «no lo sé» no es «no hay».
 */
export async function applyOrderStatusBulk(
  orderIds: string[],
  input: { general: string; operational?: string | null; reason?: string; comment?: string },
): Promise<BulkStatusResult> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite modificar pedidos.", applied: [], failed: [] };
  }
  // Sin «Registrar estado a mano» en NINGUNA organización no se intenta ni un
  // pedido. La unión solo sirve para cortar antes: quien decide pedido por
  // pedido es `setOrderStatus`, contra la organización de cada uno.
  if (!perms.can("master.set_status")) {
    return { error: SET_STATUS_DENIED, applied: [], failed: [] };
  }
  if (!isGeneralStatus(input.general)) {
    return { error: "Estado general inválido.", applied: [], failed: [] };
  }
  const comment = input.comment?.trim() ?? "";
  if (comment.length > 2000) {
    return { error: "El comentario es demasiado largo (máx. 2000).", applied: [], failed: [] };
  }

  const unique = Array.from(new Set(orderIds.filter(Boolean)));
  if (!unique.length) return { error: "No hay pedidos seleccionados.", applied: [], failed: [] };
  if (unique.length > MAX_BULK_OUTPUTS) {
    return {
      error: `Demasiados pedidos de una vez (máximo ${MAX_BULK_OUTPUTS}).`,
      applied: [],
      failed: [],
    };
  }

  let skipped: BulkRouteOutputFailure[] = [];
  if (input.general === "entregado") {
    // Solo los pedidos que quien pide puede ver (RLS): de los demás no se dice
    // nada, y `setOrderStatus` responderá «Sin acceso» como siempre.
    const sb = await createServerSupabase();
    const { data: visible, error: visibleError } = await sb
      .from("order_master")
      .select("order_id")
      .in("order_id", unique);
    if (visibleError) {
      return { error: `No se pudieron leer los pedidos (${visibleError.message}). Vuelve a intentarlo.`, applied: [], failed: [] };
    }
    const visibleIds = ((visible ?? []) as { order_id: string }[]).map((row) => row.order_id);
    const withOpen = new Set<string>();
    if (visibleIds.length) {
      const { data: open, error: openError } = await createAdminSupabase()
        .from("sheet_observations")
        .select("order_id")
        .eq("status", "abierta")
        .in("order_id", visibleIds);
      if (openError) {
        return {
          error: `No se pudieron leer las observaciones de cuadre (${openError.message}). No se aplicó nada; vuelve a intentarlo.`,
          applied: [],
          failed: [],
        };
      }
      for (const row of (open ?? []) as { order_id: string | null }[]) if (row.order_id) withOpen.add(row.order_id);
    }
    skipped = bulkDeliveredSkips(input.general, unique, withOpen);
  }
  const skippedIds = new Set(skipped.map((skip) => skip.orderId));

  const applied: string[] = [];
  const failed: BulkRouteOutputFailure[] = [];

  for (const orderId of unique) {
    if (skippedIds.has(orderId)) continue;
    try {
      const status = await setOrderStatus(orderId, {
        general: input.general,
        operational: input.operational,
        reason: input.reason,
      });
      if (status.error) {
        failed.push({ orderId, error: status.error });
        continue;
      }
      if (comment) {
        const note = await addOrderComment(orderId, { text: comment, type: "lote" });
        if (note.error) {
          // El estado SÍ cambió: decirlo fallido escondería un cambio real.
          failed.push({ orderId, error: `Estado aplicado, comentario no: ${note.error}` });
        }
      }
      applied.push(orderId);
    } catch (error) {
      failed.push({ orderId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  revalidatePath(MASTER_PATH);
  return {
    applied,
    // Los saltados primero: es lo que hay que ir a resolver a Liquidaciones 2.
    failed: [...skipped, ...failed],
    skipped: skipped.map((skip) => skip.orderId),
    notice: applied.length
      ? bulkStatusNotice({ applied: applied.length, skipped: skipped.length, failed: failed.length })
      : undefined,
    error: applied.length
      ? undefined
      : skipped.length && !failed.length
        ? bulkAllSkippedError(skipped.length)
        : "Ningún pedido pudo actualizarse.",
  };
}

// ---------------------------------------------------------------------------
// Escrituras
// ---------------------------------------------------------------------------

/**
 * Registra el estado de un pedido. Es un override manual: congela el estado
 * frente al recálculo automático hasta que alguien lo vuelva a mover a mano.
 *
 * Lo hacen solo owner y admin (`master.set_status`): decisión del dueño del
 * 15-10-2026, «solo quienes tienen acceso de Admin pueden realizar esa acción»
 * (MOM §16). Se pregunta en la organización DE ESTE PEDIDO —ser admin en una
 * empresa no da mando sobre los pedidos de otra donde se es vendedora— y antes
 * de leer o escribir nada más. `master.edit` sigue haciendo falta, y comentar,
 * devolver o corregir vínculos se queda en él.
 *
 * Cambiar un pedido ya cerrado (entregado, anulado o devuelto) exige además el
 * permiso `master.override_status` y un motivo obligatorio — §4: "los cambios
 * posteriores sobre un pedido entregado deberán requerir una modificación
 * manual y deberán quedar registrados en el historial".
 */
export async function setOrderStatus(
  orderId: string,
  input: {
    general: string;
    operational?: string | null;
    reason?: string;
    /** Por qué agencia salió, cuando el pedido es de Agencia y no consta ninguna
     *  salida. Solo se mira en ese caso; en el resto se ignora. */
    agencyCourier?: string | null;
  },
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite modificar pedidos." };
  }
  if (!isGeneralStatus(input.general)) {
    return { error: "Estado general inválido." };
  }
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!(await canSetStatusIn(ctx))) return { error: SET_STATUS_DENIED };

  const target: GeneralStatus = input.general;
  const reason = input.reason?.trim() ?? "";

  const closedError = closedStatusChangeError(ctx.row.general_status, target, perms.can("master.override_status"), reason);
  if (closedError) return { error: closedError };

  const operational =
    input.operational && isOperationalStatus(input.operational)
      ? input.operational
      : defaultOperationalFor(target);

  const admin = createAdminSupabase();

  // UN PEDIDO DE AGENCIA NO PUEDE HABER LLEGADO SIN HABER SALIDO. Si el estado
  // que se marca dice que la caja ya está en la sucursal (o más allá) y no consta
  // ninguna salida, se pide el courier y se registra la salida aquí mismo.
  //
  // Medido el 09-09-2026: de los pedidos de agencia ya recogidos o entregados,
  // los que traen su estado del rastreo de Shalom tienen salida el 100% de las
  // veces (107 de 107) y los marcados a mano fallan el 18,5% (42 de 227). Son 43
  // pedidos y S/6.140 desde agosto invisibles para todo indicador de envío, y
  // ocho siguen hoy en la agencia sin aviso de vencimiento.
  //
  // Se pregunta AQUÍ y no en un formulario aparte porque el camino aparte ya
  // existía —`createManualRouteOutput` admite Olva— y no se usó ni una vez en 40
  // días contra 866 salidas de Shalom.
  const { count: shipmentCount, error: countError } = await admin
    .from("shipments")
    .select("id", { count: "exact", head: true })
    .eq("order_id", orderId);
  // Sin saber cuántas salidas hay no se puede decidir: seguir daría por bueno un
  // pedido sin salida por un fallo de lectura, que es justo lo que se corrige.
  if (countError) {
    return { error: `No se pudieron leer las salidas del pedido (${countError.message}). Vuelve a intentarlo.` };
  }
  const needsCourier = needsAttestedAgencyShipment({
    coverage: ctx.row.coverage,
    operational,
    shipmentCount: shipmentCount ?? 0,
  });
  if (needsCourier && !isAgencyCourierChoice(input.agencyCourier)) {
    return {
      error: "Este pedido de agencia no tiene ninguna salida registrada. Elige por qué agencia se envió.",
      needsAgencyCourier: true,
    };
  }

  // ANULAR UN PEDIDO ANULA SU GUÍA DE GF COURIER QUE NO SALIÓ (17-11-2026,
  // #KP206909): se anuló en Kapta con «no desea» y la guía siguió «Por asignar»
  // en GF, con la caja armada esperando motorizado. Se anula en GF ANTES de
  // marcar: si GF no la anula (ya la asignó a un motorizado), el pedido no se
  // marca y se dice por qué — igual que al terminar una venta (#AUR900668).
  let gfNote = "";
  if (target === "anulado" && ctx.row.general_status !== "anulado") {
    const [gfShipments, gfEvents] = await Promise.all([
      admin.from("shipments").select("id,courier,guide_code,delivery_status,custody_state,dispatched_at,custody_transferred_at").eq("order_id", orderId),
      admin.from("order_events").select("kind,source,actor,shipment_id").eq("order_id", orderId).eq("kind", "returned_to_office"),
    ]);
    if (gfShipments.error || gfEvents.error) {
      return { error: "No se pudieron revisar las guías de courier del pedido. No se anuló; vuelve a intentarlo." };
    }
    const cancelled: string[] = [];
    for (const gf of wooSaleGfToCancel({ shipments: gfShipments.data ?? [], events: gfEvents.data ?? [] })) {
      const res = await cancelGfGuideFor(orderId, gf.guide_code!, {
        userId: ctx.userId, reason: reason || "Pedido anulado en Kapta",
        note: "Guía de GF Courier anulada por Kapta al anular el pedido.",
      }, admin);
      if (!res.ok) {
        return { error: `GF Courier no anuló la guía ${gf.guide_code}: ${res.error} El pedido no se anuló; si ya tiene motorizado, retíralo primero en GF.${cancelled.length ? ` (Sí se anuló ${cancelled.join(", ")}.)` : ""}` };
      }
      cancelled.push(res.requested ? `${gf.guide_code!} (anulación pedida: GF la confirma cuando saque el paquete de preparación)` : gf.guide_code!);
    }
    if (cancelled.length) gfNote = ` Guía de GF Courier ${cancelled.join(", ")} anulada en GF.`;
  }

  const eventError = await recordEvent(admin, ctx, {
    kind: "status_override",
    previousStatus: ctx.row.general_status,
    newStatus: target,
    previousOperational: ctx.row.operational_status,
    newOperational: operational,
    reason: reason || null,
  });
  if (eventError) return { error: eventError };

  // La salida se crea DESPUÉS del evento de estado y antes del recálculo: si
  // fallara, el marcado ya quedó escrito y el pedido sigue como estaba respecto
  // de la salida — el mismo agujero de siempre, no uno nuevo.
  let attested = "";
  if (needsCourier && isAgencyCourierChoice(input.agencyCourier)) {
    const problem = await attestAgencyShipment(admin, ctx, input.agencyCourier, operational);
    if (problem) return { error: problem };
    attested = ` Salida de ${input.agencyCourier === "olva" ? "Olva" : "Shalom"} registrada.`;
  }

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: `Estado actualizado a ${target.replace("_", " ")}.${attested}${gfNote}` };
}

/**
 * Registra la salida de agencia que nadie había registrado, con la firma de quien
 * marca el estado. Devuelve el mensaje de error, o cadena vacía si fue bien.
 *
 * La salida NACE EN EL ESTADO DEL PEDIDO, no en «pendiente»: el recálculo lee las
 * salidas para decidir el estado, así que una salida pendiente tiraría el pedido
 * hacia atrás y desharía el marcado que la creó.
 *
 * `custody_state` es de la agencia y no de la empresa: la caja ya no está en el
 * almacén, y decir lo contrario la metería en las colas de despacho.
 */
async function attestAgencyShipment(
  admin: ReturnType<typeof createAdminSupabase>,
  ctx: OrderContext,
  courier: AgencyCourier,
  operational: string,
): Promise<string> {
  const state = attestedShipmentState(operational);
  const shipmentId = randomUUID();
  const { error } = await admin.from("shipments").insert({
    id: shipmentId,
    store_id: ctx.storeId,
    order_id: ctx.row.order_id,
    courier,
    // EL CÓDIGO INTERNO, el mismo que usa `createManualRouteOutput`:
    // `MOM-AUR176295-OLVA-54C05FD1`. Aquí decía `null` con la razón de que «la
    // guía la tiene el mostrador y un código inventado se cotejaría contra el
    // reporte del courier». La columna es NOT NULL, así que este camino NUNCA
    // funcionó: cero salidas `agency_operator_attested` en toda la tabla desde
    // que se estrenó el 09-09-2026, y cada intento devolvía «null value in
    // column guide_code» — como valor, no como excepción, así que tampoco
    // llegó al registro de errores. Lo destapó #AUR176295 el 20-09-2026.
    //
    // El prefijo `MOM-` es justo lo que evita el cotejo: ningún courier emite
    // códigos así, y `match_method` ya dice que lo afirmó una persona. Que sea
    // función pura del pedido y del id de la fila es lo que hace que quien
    // audite pueda reconstruirlo, igual que en la salida «por definir».
    guide_code: manualRouteGuideCode(ctx.row.order_name, shipmentId, courier),
    order_name: ctx.row.order_name,
    customer_name: ctx.row.customer_name,
    customer_phone: ctx.row.customer_phone,
    district: ctx.row.district,
    province: ctx.row.province,
    region: ctx.row.region,
    delivery_address: ctx.row.address,
    delivery_reference: ctx.row.reference,
    matched: true,
    match_method: AGENCY_ATTESTED_MATCH,
    created_via: AGENCY_ATTESTED_CREATED_VIA,
    custody_state: "agencia",
    dispatched_at: new Date().toISOString(),
    ...state,
  });
  if (error) return `No se pudo registrar la salida de agencia: ${error.message}`;

  const eventError = await recordEvent(admin, ctx, {
    kind: "route_output_created",
    source: courier,
    courier,
    shipmentId,
    note: attestedShipmentNote(courier, operational),
  });
  return eventError ?? "";
}

/**
 * La ficha que se mira antes de marcar (§8): historial del cliente, duplicados
 * y cobertura. Solo lee; la autorización la impone la RLS de la consulta.
 */
export async function loadConfirmationBrief(
  orderId: string,
): Promise<{ brief: OrderConfirmationBrief } | { error: string }> {
  const [brief, duplicateHold] = await Promise.all([
    getOrderConfirmationBrief(orderId),
    loadAliclikDuplicateHold(orderId).catch(() => null),
  ]);
  if (!brief) return { error: "Sin acceso a este pedido." };
  return { brief: { ...brief, duplicateHold } };
}

/**
 * «Historial del cliente» en la pestaña Información (owner, 13-11-2026: «en
 * qué parte del drawer me puedes colocar el historial de pedidos del
 * cliente»). Los mismos pedidos del teléfono que «Antes de llamar», en
 * cualquier etapa y sin la consulta de duplicados de Aliclik. Solo lee; la
 * RLS decide qué tiendas se ven.
 */
export async function loadCustomerHistory(orderId: string): Promise<
  | { history: Pick<OrderConfirmationBrief, "priors" | "counts" | "orderCreatedAt" | "products"> & { hasPhone: boolean } }
  | { error: string }
> {
  const brief = await getOrderConfirmationBrief(orderId);
  if (!brief) return { error: "Sin acceso a este pedido." };
  return {
    history: {
      priors: brief.priors,
      counts: brief.counts,
      orderCreatedAt: brief.orderCreatedAt,
      products: brief.products,
      hasPhone: brief.hasPhone !== false,
    },
  };
}


/**
 * Descartar la recuperación de provincia, con motivo.
 *
 * Es la única puerta que MATA la venta a mano en Reproprovincia. Las otras
 * salidas del ciclo —crear la salida Swayp, reprogramar Aliclik— la continúan;
 * y el vencimiento de la ventana la cierra solo. Esta existe para el caso en
 * que la asesora habló con la clienta y no hay reenvío posible, y no puede ser
 * silenciosa: sin motivo, dentro de un mes nadie sabrá por qué un pedido con
 * stock en su ciudad se dejó ir.
 *
 * Escribe un EVENTO (`recovery_discarded`) y no un override: la regla de
 * `lib/reproprovincia.ts` lo lee y el estado del pedido vuelve a caer por su
 * cadena normal —anulado o devuelto según los hechos—, sin congelar nada.
 */
export async function descartarRecuperacion(
  orderId: string,
  motivo: string,
): Promise<{ notice?: string; error?: string }> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite descartar la recuperación." };
  }
  const motivoValidado = validarMotivoDescarte(motivo);
  if ("error" in motivoValidado) return motivoValidado;
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();
  // El mismo hecho que escribe Envíos con «Cliente no quiere»: una sola forma.
  const { error } = await discardRecovery(admin, {
    storeId: ctx.storeId,
    orderId,
    actor: ctx.userId,
    reason: motivoValidado.reason,
  });
  if (error) return { error };
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: "Recuperación descartada. El pedido pasa a cierre con el motivo registrado." };
}

/**
 * Un intento de contacto de la gestión de confirmación (§6.1 y §8).
 *
 * Hasta ahora no existía dónde registrarlo: el resolvedor de macroetapas leía
 * `confirmation_contact` y nadie lo escribía nunca, así que el 100 % de los
 * pedidos vivía en «Sin llamar» por más llamadas que hiciera el equipo. Los
 * comentarios servían de bitácora pero no mueven nada, y «Guardar estado» es un
 * override que CONGELA el pedido frente al recálculo: usarlo como registro de
 * llamadas habría ido clavando pedidos contra el propio MOM.
 *
 * Cada gesto escribe un hecho, no un estado. La subetapa y el conteo de días
 * salen de esos hechos.
 */
export async function registerConfirmationAttempt(
  orderId: string,
  input: {
    result: string;
    channel: string;
    note?: string;
    nextContactOn?: string;
    /** «Programar envío» en vivo (MOM §6.2): solo con «Confirmó el pedido». */
    dispatchOn?: string;
    /** Provincia COD sin coordenada: la que se pegó al programar (02-11-2026). */
    coordinate?: string;
    operationId?: string;
  },
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite registrar la gestión de confirmación." };
  }

  const result = confirmationResult(input.result);
  if (!result) return { error: "Resultado de contacto inválido." };
  if (!isConfirmationChannel(input.channel)) return { error: "Canal de contacto inválido." };

  const nextContactOn = input.nextContactOn?.trim() ?? "";
  if (result.schedulesFollowup) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextContactOn)) {
      return { error: "Indica la fecha del próximo contacto." };
    }
    // Una fecha ya pasada no es un compromiso: el pedido nacería vencido y la
    // cola de «Volver a contactar» dejaría de significar algo.
    if (nextContactOn < limaTodayKey()) {
      return { error: "La fecha del próximo contacto no puede ser anterior a hoy." };
    }
  }

  const note = input.note?.trim() ?? "";
  if (note.length > 2000) return { error: "La nota es demasiado larga (máx. 2000)." };

  // La fecha de envío acordada en la llamada. Se valida antes de registrar el
  // intento: un error después dejaría la confirmación sin su fecha.
  const dispatchOn = result.confirms ? input.dispatchOn?.trim() ?? "" : "";
  if (dispatchOn) {
    const dateError = dispatchDateError(dispatchOn, limaTodayKey());
    if (dateError) return { error: `Fecha de envío: ${dateError}` };
  }

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  // «CONFIRMADO · PROGRAMAR SALIDA» (MOM §6.2, 17-11-2026). En Provincia COD
  // confirmar es programar: día desde mañana y GPS, los dos obligatorios. Lo
  // que sale hoy no se confirma aquí: se crea su guía, que lo deja confirmado.
  // Va antes de registrar nada, como una fecha inválida.
  const programs = result.confirms && confirmationProgramsDispatch(classifyOperation(ctx.row));
  if (programs) {
    const programError = programmedConfirmationError({
      dispatchOn,
      todayLima: limaTodayKey(),
      coordinateMissing: dispatchCoordinateMissing(ctx.row, classifyOperation(ctx.row)),
      coordinate: input.coordinate,
    });
    if (programError) return { error: programError };
  }
  // Fuera de Provincia COD la fecha sigue siendo opcional, y por eso se puede
  // confirmar sin ella; en Provincia COD esa salida no existe.
  const withoutDate = programs ? "" : " Puedes confirmar dejando «Sale el» vacío.";
  // LA LISTA DE PAGO ADELANTADO (MOM §41). Un cliente de la lista no se
  // confirma contra entrega: paga el total antes. Se rechaza antes de registrar
  // el intento (y antes de guardar una coordenada), como la fecha inválida. Los
  // demás resultados (no contestó, volver a contactar…) se registran igual.
  if (result.confirms) {
    const prepay = await prepayOrderCheck(createAdminSupabase(), ctx.row as unknown as PrepayOrderRow, "confirmar");
    if (prepay.state !== "ok") return { error: prepay.message };
  }
  // Confirmar sin ubicación sí se puede (la clienta da la dirección después);
  // programar la salida no (MOM §6.2, #KP142558). Se rechaza antes de
  // registrar el intento, como la fecha inválida: si no, la confirmación
  // quedaría registrada y la fecha perdida a medias.
  if (dispatchOn && dispatchLocationMissing(ctx.row)) {
    return { error: `${DISPATCH_NEEDS_LOCATION_ERROR}${withoutDate}` };
  }
  // Provincia COD: sin coordenada, ese día Aliclik no crea la guía. Se guarda
  // antes del intento: una coordenada guardada no estorba si el intento falla.
  if (dispatchOn) {
    const coordinateError = await ensureDispatchCoordinate(ctx, input.coordinate);
    if (coordinateError) return { error: `${coordinateError}${withoutDate}` };
  }

  const admin = createAdminSupabase();
  const occurredAt = new Date().toISOString();
  const reminderDueAt = ["sin_respuesta", "se_deja_mensaje"].includes(result.code)
    ? confirmationReminderDueAt(occurredAt)
    : null;
  const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    input.operationId ?? "",
  )
    ? input.operationId!
    : randomUUID();
  const { data, error } = await admin.rpc("register_confirmation_attempt_v1", {
    p_store_id: ctx.storeId,
    p_order_id: orderId,
    p_actor: ctx.userId,
    p_operation_id: operationId,
    p_result: result.code,
    p_channel: input.channel,
    p_note: note || null,
    p_next_contact_on: result.schedulesFollowup ? nextContactOn : null,
    p_occurred_at: occurredAt,
    p_reminder_due_at: reminderDueAt,
  });
  if (error) return { error: `No se pudo registrar el intento: ${error.message}` };

  const response = (data ?? {}) as {
    duplicate?: boolean;
    day_count?: number;
    last_attempt?: boolean;
  };

  // Programado en vivo: el mismo actor, justo después de la confirmación. Un
  // reintento de la misma operación (`duplicate`) no lo repite.
  let scheduledNotice = "";
  if (dispatchOn && !response.duplicate) {
    const scheduleError = await recordEvent(admin, ctx, {
      kind: DISPATCH_DATE_SET,
      occurredAt: new Date(Date.parse(occurredAt) + 1).toISOString(),
      // La nota del intento es lo que dijo el cliente, no una nota del envío.
      reason: `Envío programado para el ${dispatchDateLabel(dispatchOn)}, acordado al confirmar.`,
      payload: { date: dispatchOn, at_confirmation: true },
    });
    scheduledNotice = scheduleError
      ? ` No se pudo guardar la fecha de envío (${scheduleError}): prográmala desde la ficha.`
      : ` Envío programado para el ${dispatchDateLabel(dispatchOn)}.`;
  }

  // «Confirmado» en GF Courier (owner, 20-11-2026: se llama «desde los dos lados»): si el pedido ya tiene su guía GF, GF
  // la marca confirmada y no la pone en «Por llamar» (Alexis sale solo con confirmados). No bloquea la confirmación.
  let gfNotice = "";
  if (result.confirms && !response.duplicate) {
    const gf = await confirmGfGuideFor(orderId, { userId: ctx.userId, note: note ? note.slice(0, 200) : null }, admin);
    if (gf.ok) gfNotice = " GF Courier: confirmado, sale sin volver a llamar.";
    else if (!gf.skipped) gfNotice = ` No se pudo avisar a GF Courier (${gf.error}): confírmalo en GF.`;
  }

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  const days = Number(response.day_count ?? 0);
  if (result.confirms) {
    // Agencia no queda confirmada por la palabra del cliente: el pedido sigue en
    // confirmación hasta que el abono se valide (§6.1). Decir «pasa a
    // Preparación» aquí mandaría a Milagros a buscarlo donde no está.
    const paymentReady = agencyPaymentReady(
      (ctx.row.macro_operation as OperationKind | null) ?? "desconocida",
      ctx.row.payment_state,
    );
    return {
      notice:
        (paymentReady
          ? "Pedido confirmado; pasa a Preparación."
          : "Confirmado de palabra. Sigue en confirmación hasta validar el pago exigido.") + scheduledNotice + gfNotice,
    };
  }
  if (days >= CONFIRMATION_MAX_DAYS) {
    // La anulación se hace a mano en la tienda del pedido (MOM §38.12): junto
    // al botón «Revisar en WooCommerce» no puede decir «en Shopify».
    const platform = await orderPlatformOf(admin, orderId);
    return {
      notice: `Día ${days} de ${CONFIRMATION_MAX_DAYS}: se creó la tarea para revisar y anular manualmente en ${orderPlatformName(platform)}.`,
    };
  }
  return {
    notice: response.duplicate
      ? `Este intento ya estaba registrado; no se duplicó.`
      : `Intento registrado, día ${days} de ${CONFIRMATION_MAX_DAYS}.`,
  };
}

/**
 * Provincia COD: la coordenada que pide programar (MOM §6.2, 02-11-2026). Si
 * el pedido no la tiene, la pegada al programar se valida y se guarda en
 * `order_geo_overrides` —donde la deja «Corregir ubicación» y la lee el panel
 * de Aliclik—, sin tocar lo demás que ese registro tuviera. Devuelve el error
 * a mostrar, o null (también cuando no hacía falta).
 */
async function ensureDispatchCoordinate(ctx: OrderContext, raw: string | null | undefined): Promise<string | null> {
  if (!dispatchCoordinateMissing(ctx.row, classifyOperation(ctx.row))) return null;
  const parsed = dispatchCoordinateInput(raw);
  if (!parsed.ok) return parsed.error;
  const { lat, lng } = parsed.coordinate;
  const admin = createAdminSupabase();
  const saveError = await saveOrderCoordinate(admin, { orderId: ctx.row.order_id, storeId: ctx.storeId, userId: ctx.userId, lat, lng });
  if (saveError) return saveError;
  const eventError = await recordEvent(admin, ctx, {
    kind: "comment",
    commentType: "ubicacion",
    note: `Ubicación guardada al programar el envío. coordenadas: ${lat}, ${lng}`,
  });
  return eventError;
}

/**
 * «Programar envío» (MOM §6.2, 15-10-2026): la fecha acordada para despachar
 * un pedido confirmado que todavía no tiene guía. Queda en el historial con
 * quien lo programó y la nota; programar otra vez cambia la fecha.
 */
export async function scheduleOrderDispatch(
  orderId: string,
  input: { date: string; note?: string | null; coordinate?: string | null; courier?: string | null },
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite programar envíos." };
  const date = input.date.trim();
  const dateError = dispatchDateError(date, limaTodayKey());
  if (dateError) return { error: dateError };
  const note = input.note?.trim() || null;
  if (note && note.length > 500) return { error: "La nota es demasiado larga (máx. 500)." };
  // El courier elegido (Repro Lima, 16-11-2026): opcional; uno desconocido no se guarda a ciegas.
  const courier = input.courier ? (isDispatchCourier(input.courier) ? input.courier : undefined) : null;
  if (courier === undefined) return { error: "Ese courier no se puede programar." };

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (ctx.row.macro_stage !== "preparacion" || ctx.row.macro_substage !== "por_generar_rotulo") {
    return { error: "Solo se programa un envío que todavía no tiene guía (Preparación · Por generar rótulo)." };
  }
  // Sin región, distrito o dirección no hay a dónde despacharlo (#KP142558).
  if (dispatchLocationMissing(ctx.row)) return { error: DISPATCH_NEEDS_LOCATION_ERROR };
  // Provincia COD: la coordenada para la guía Aliclik de ese día.
  const coordinateError = await ensureDispatchCoordinate(ctx, input.coordinate);
  if (coordinateError) return { error: coordinateError };

  const admin = createAdminSupabase();
  const eventError = await recordEvent(admin, ctx, {
    kind: DISPATCH_DATE_SET,
    reason: note ?? `Envío programado para el ${dispatchDateLabel(date)}${courier ? ` con ${DISPATCH_COURIER_LABEL[courier]}` : ""}.`,
    payload: { date, ...(note ? { note } : {}), ...(courier ? { courier } : {}) },
  });
  if (eventError) return { error: eventError };
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: `Envío programado para el ${dispatchDateLabel(date)}${courier ? ` con ${DISPATCH_COURIER_LABEL[courier]}` : ""}.` };
}

/** Quita la fecha programada, con motivo: el historial dice por qué ya no vale. */
export async function clearOrderDispatchDate(orderId: string, reason: string): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite cambiar la programación." };
  const why = reason.trim();
  if (why.length < 3) return { error: "Escribe por qué se quita la fecha." };
  if (why.length > 500) return { error: "El motivo es demasiado largo (máx. 500)." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  if (!ctx.row.dispatch_scheduled_on) return { error: "Este pedido no tiene un envío programado." };

  const admin = createAdminSupabase();
  const eventError = await recordEvent(admin, ctx, {
    kind: DISPATCH_DATE_CLEARED,
    reason: why,
    payload: { from: ctx.row.dispatch_scheduled_on },
  });
  if (eventError) return { error: eventError };
  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: "Se quitó la fecha programada." };
}

/** Comentario interno del equipo (§12). Complementa al estado, no lo sustituye. */
export async function addOrderComment(
  orderId: string,
  input: { text: string; type?: string | null; photoPaths?: string[] | null },
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite registrar comentarios." };
  }
  const text = input.text.trim();
  if (!text) return { error: "El comentario está vacío." };
  if (text.length > 2000) return { error: "El comentario es demasiado largo (máx. 2000)." };

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  // Las fotos de constancia (lib/order-comment-photos.ts): solo rutas de ESTE
  // pedido, y que de verdad se hayan subido. Una foto que no llegó no se
  // promete en la Actividad.
  const photos = validateOrderCommentPhotos(input.photoPaths, ctx.storeId, orderId);
  if ("error" in photos) return { error: photos.error };
  const admin = createAdminSupabase();
  if (photos.paths.length) {
    const { data: stored, error: listError } = await admin.storage
      .from(ORDER_COMMENT_PHOTO_BUCKET)
      .list(orderCommentPhotoFolder(ctx.storeId, orderId), { limit: 1000 });
    if (listError) return { error: `No se pudieron revisar las fotos: ${listError.message}` };
    const names = new Set((stored ?? []).map((o) => `${orderCommentPhotoFolder(ctx.storeId, orderId)}/${o.name}`));
    if (photos.paths.some((p) => !names.has(p))) {
      return { error: "Una de las fotos no terminó de subirse. Vuelve a adjuntarla." };
    }
  }

  const eventError = await recordEvent(admin, ctx, {
    kind: "comment",
    note: text,
    commentType: input.type?.trim() || null,
    payload: photos.paths.length ? { photos: photos.paths } : undefined,
  });
  if (eventError) return { error: eventError };

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return {
    notice: photos.paths.length
      ? `Comentario registrado con ${photos.paths.length} foto${photos.paths.length === 1 ? "" : "s"}.`
      : "Comentario registrado.",
  };
}

/**
 * Prepara la subida de UNA foto de comentario: el navegador la sube directo a
 * Storage con esta URL firmada y luego manda la ruta en `addOrderComment`.
 */
export async function createOrderCommentPhotoUpload(
  orderId: string,
  contentType: string,
  size: number,
): Promise<{ path: string; token: string } | { error: string }> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite registrar comentarios." };
  const ext = orderCommentPhotoExt(contentType);
  if (!ext) return { error: "La foto debe ser JPG, PNG, WEBP o GIF." };
  if (!(size > 0)) return { error: "La imagen está vacía." };
  if (size > ORDER_COMMENT_PHOTO_MAX_BYTES) return { error: "La foto pesa más de 15 MB." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const admin = createAdminSupabase();
  await admin.storage.createBucket(ORDER_COMMENT_PHOTO_BUCKET, { public: false }).catch(() => {});
  const path = `${orderCommentPhotoFolder(ctx.storeId, orderId)}/comment-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const { data, error } = await admin.storage.from(ORDER_COMMENT_PHOTO_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: error?.message ?? "No se pudo preparar la subida." };
  return { path: data.path, token: data.token };
}

/**
 * Registra una devolución (§3.5). Solo cierra el pedido como Devuelto cuando hay
 * evidencia de que el paquete salió: despacho previo y guía. Sin eso queda en
 * proceso de retorno, que es lo que corresponde mientras el paquete no vuelva.
 */
export async function registerReturn(
  orderId: string,
  input: { reason: string; guideCode?: string | null; occurredAt?: string },
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite registrar devoluciones." };
  }
  const reason = input.reason?.trim() ?? "";
  if (!reason) return { error: "Indica el motivo de la devolución." };

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const guideCode = input.guideCode?.trim() || ctx.row.guide_code;
  const dispatched = Boolean(ctx.row.dispatched_at);
  if (!dispatched || !guideCode) {
    // No es un fallo: es la regla. Se deja el rastro y el pedido queda visible
    // como retorno en curso, sin contabilizarse todavía como devolución.
    const admin = createAdminSupabase();
    const eventError = await recordEvent(admin, ctx, {
      kind: "return_started",
      reason,
      guideCode,
      note: "Retorno iniciado sin despacho o guía confirmados.",
    });
    if (eventError) return { error: eventError };
    await recomputeOrderMasterSafe(admin, [orderId]);
    revalidatePath(MASTER_PATH);
    return {
      notice:
        "Retorno registrado. El pedido no se marca como devuelto todavía: falta el despacho o la guía que lo respalde.",
    };
  }

  // Devolver un pedido que ya se cerró —entregado o anulado— es corregir el
  // cierre: la misma regla que «Cambiar estado» (MOM §16). Sin ella, esta
  // puerta pasaba un entregado a devuelto con solo `master.edit`.
  const closedError = closedStatusChangeError(ctx.row.general_status, "devuelto", perms.can("master.override_status"), reason);
  if (closedError) return { error: closedError };

  const admin = createAdminSupabase();
  const occurredAt = input.occurredAt || new Date().toISOString();
  const eventError = await recordEvent(admin, ctx, {
    kind: "returned",
    reason,
    guideCode,
    occurredAt,
    previousStatus: ctx.row.general_status,
    newStatus: "devuelto",
    previousOperational: ctx.row.operational_status,
    newOperational: "devuelto_al_origen",
  });
  if (eventError) return { error: eventError };
  // La devolución confirmada fija el estado; queda auditada como cualquier
  // cambio manual y el recálculo la respeta.
  const overrideError = await recordEvent(admin, ctx, {
    kind: "status_override",
    reason,
    previousStatus: ctx.row.general_status,
    newStatus: "devuelto",
    previousOperational: ctx.row.operational_status,
    newOperational: "devuelto_al_origen",
    occurredAt,
  });
  if (overrideError) return { error: overrideError };

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  return { notice: "Devolución registrada." };
}

// ---------------------------------------------------------------------------
// Fase 4 — cierre operativo, físico y financiero
// ---------------------------------------------------------------------------

export type ClosureActionKey =
  | "return_request"
  | "return_receive"
  | "inventory_restock"
  | "inventory_merma"
  | "liquidation_observe"
  | "liquidation_close"
  | "indemnity_request"
  | "indemnity_resolve"
  | "refund_request"
  | "refund_complete"
  | "customer_return_start"
  | "customer_return_resolve"
  | "finalize"
  | "reopen";

export interface ClosureActionInput {
  action: ClosureActionKey;
  note: string;
  shipmentId?: string | null;
  amount?: number | null;
  reference?: string | null;
}

const CLOSURE_EVENT: Record<ClosureActionKey, string> = {
  return_request: "return_requested",
  return_receive: "return_received",
  inventory_restock: "inventory_reconciled",
  inventory_merma: "merma_closed",
  liquidation_observe: "liquidation_observed",
  liquidation_close: "liquidation_closed",
  indemnity_request: "indemnity_requested",
  indemnity_resolve: "indemnity_resolved",
  refund_request: "refund_requested",
  refund_complete: "refund_completed",
  customer_return_start: "customer_return_started",
  customer_return_resolve: "customer_return_resolved",
  finalize: "order_finalized",
  reopen: "order_reopened",
};

function workflowIsOpen(
  events: readonly { kind: string; occurred_at: string; shipment_id?: string | null }[],
  starts: readonly string[],
  closes: readonly string[],
  shipmentId?: string | null,
): boolean {
  const scoped = shipmentId
    ? events.filter((event) => event.shipment_id === shipmentId)
    : events;
  const latest = (kinds: readonly string[]) =>
    scoped
      .filter((event) => kinds.includes(event.kind))
      .reduce<{ kind: string; occurred_at: string } | null>(
        (best, event) => (!best || event.occurred_at > best.occurred_at ? event : best),
        null,
      );
  const opened = latest(starts);
  const closed = latest(closes);
  return Boolean(opened && (!closed || closed.occurred_at < opened.occurred_at));
}

/**
 * La parada vigente de cada salida propia, con el estado de su ruta: lo que
 * necesita `gfOpenRouteBlock`. Elige la parada con la misma regla que la ficha
 * (`loadGfDeliveries`, lib/orders-master-access.ts): las del cuaderno sin
 * `shipment_id` se cuelgan de la salida propia más reciente y gana la última
 * reportada (`pickLatestStop`). Si no se puede leer devuelve vacío: el cierre
 * sigue bloqueado y solo se pierde la explicación precisa.
 */
async function loadClosureGfDeliveries(
  admin: ReturnType<typeof createAdminSupabase>,
  orderId: string,
  shipments: readonly { id: string; courier: string | null }[],
): Promise<ClosureGfDelivery[]> {
  const own = shipments.filter((shipment) => courierKey(shipment.courier) === "propio");
  if (!own.length) return [];
  const { data, error } = await admin
    .from("delivery_stops")
    .select("id,route_id,shipment_id,status,reported_at,delivery_routes(route_date,status)")
    .eq("order_id", orderId);
  if (error) {
    console.error("[closure] paradas de Grupo GF", orderId, error.message);
    return [];
  }
  type Row = {
    id: string;
    route_id: string | null;
    shipment_id: string | null;
    status: string;
    reported_at: string | null;
    delivery_routes: { route_date: string | null; status: string | null } | { route_date: string | null; status: string | null }[] | null;
  };
  const toStop = (row: Row): GfStop & { routeId: string | null } => {
    const route = Array.isArray(row.delivery_routes) ? row.delivery_routes[0] ?? null : row.delivery_routes;
    return {
      id: row.id,
      status: row.status as GfStop["status"],
      outcomeReason: null,
      note: null,
      reportedAt: row.reported_at,
      paymentMethod: null,
      collectedAmount: null,
      photoPath: null,
      voucherPath: null,
      pickupConfirmed: null,
      routeDate: route?.route_date ?? null,
      routeStatus: route?.status ?? null,
      riderName: null,
      seq: null,
      routeId: row.route_id,
    };
  };
  const rows = (data ?? []) as unknown as Row[];
  const ownIds = new Set(own.map((shipment) => shipment.id));
  const orphans = rows.filter((row) => !row.shipment_id || !ownIds.has(row.shipment_id)).map(toStop);
  const latestId = own[own.length - 1]!.id;
  return own.map((shipment) => {
    const mine = rows.filter((row) => row.shipment_id === shipment.id).map(toStop);
    const stop = pickLatestStop(shipment.id === latestId ? [...mine, ...orphans] : mine) as (GfStop & { routeId: string | null }) | null;
    return {
      shipmentId: shipment.id,
      stop: stop ? { status: stop.status, routeStatus: stop.routeStatus, routeId: stop.routeId } : null,
    };
  });
}

/**
 * ¿Está anulado en Shopify? Lo mismo que lee la puerta a «entregado»
 * (`orders.cancelled_at`, lib/master-door.ts), que es lo que decide si cerrar
 * la ruta lo marca entregado. Solo elige el texto del bloqueo: Finalizar se
 * niega igual. Si no se puede leer, el estado del Master como respaldo
 * (`anulado`), sabiendo que también cubre anulados solo en Kapta.
 */
async function loadShopifyCancelled(
  admin: ReturnType<typeof createAdminSupabase>,
  orderId: string,
  generalStatus: string | null,
): Promise<boolean> {
  const { data, error } = await admin.from("orders").select("cancelled_at").eq("id", orderId).maybeSingle();
  if (error) {
    console.error("[closure] anulación en Shopify", orderId, error.message);
    return generalStatus === "anulado";
  }
  return Boolean((data as { cancelled_at: string | null } | null)?.cancelled_at);
}

/**
 * Registra un hecho de cierre sin sobrescribir el pasado. Las acciones sensibles
 * se autorizan por dimensión y las precondiciones se vuelven a validar en el
 * servidor; ocultar un botón en el navegador nunca es la única protección.
 */
export async function registerClosureAction(
  orderId: string,
  input: ClosureActionInput,
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  const action = input.action;
  if (!Object.prototype.hasOwnProperty.call(CLOSURE_EVENT, action)) {
    return { error: "La acción de cierre no es válida." };
  }
  const canAct =
    (["return_request", "return_receive", "customer_return_start", "customer_return_resolve"] as ClosureActionKey[])
      .includes(action)
      ? perms.can("closure.return")
      : (["inventory_restock", "inventory_merma"] as ClosureActionKey[]).includes(action)
        ? perms.can("closure.inventory")
        : (["liquidation_observe", "liquidation_close", "indemnity_request", "indemnity_resolve", "refund_request"] as ClosureActionKey[])
            .includes(action)
          ? perms.can("closure.finance")
          : action === "refund_complete"
            ? perms.can("closure.refund")
            : action === "reopen"
              ? perms.can("master.override_status") && perms.can("closure.finalize")
              : perms.can("closure.finalize");
  if (!canAct) return { error: "Tu rol no permite realizar esta acción de cierre." };

  const note = input.note?.trim() ?? "";
  const reference = input.reference?.trim() || null;
  if (!note) return { error: "Escribe una nota breve. El cierre debe quedar auditado." };
  if (note.length > 2000) return { error: "La nota es demasiado larga (máx. 2000)." };
  if (reference && reference.length > 500) {
    return { error: "La referencia o evidencia es demasiado larga (máx. 500)." };
  }
  const amount = input.amount == null ? null : Number(input.amount);
  if (amount != null && (!Number.isFinite(amount) || amount < 0)) {
    return { error: "El monto no es válido." };
  }

  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();
  const [{ data: guides, error: guidesError }, { data: events, error: eventsError }] = await Promise.all([
    admin
      .from("shipments")
      .select("id,courier,guide_code,delivery_status,custody_state,returned_at")
      .eq("order_id", orderId)
      // La más reciente al final: a ella se cuelgan las paradas del cuaderno
      // sin salida, como en la ficha (`loadClosureGfDeliveries`).
      .order("created_at", { ascending: true }),
    admin
      .from("order_events")
      .select("kind,occurred_at,shipment_id")
      .eq("order_id", orderId)
      .order("occurred_at", { ascending: true }),
  ]);
  if (guidesError) return { error: guidesError.message };
  if (eventsError) return { error: eventsError.message };

  const shipmentRows = (guides ?? []) as {
    id: string;
    courier: string | null;
    guide_code: string | null;
    delivery_status: string;
    custody_state: string | null;
    returned_at: string | null;
  }[];
  const eventRows = (events ?? []) as { kind: string; occurred_at: string; shipment_id: string | null }[];
  const selectedShipment = input.shipmentId
    ? shipmentRows.find((shipment) => shipment.id === input.shipmentId)
    : null;
  if (input.shipmentId && !selectedShipment) {
    return { error: "La salida elegida no pertenece a este pedido." };
  }

  if (
    [
      "return_request",
      "return_receive",
      "inventory_restock",
      "inventory_merma",
      "indemnity_request",
      "indemnity_resolve",
    ].includes(action) &&
    !selectedShipment
  ) {
    return { error: "Elige la salida física concreta sobre la que registrarás la acción." };
  }
  if (["return_request", "return_receive"].includes(action) && selectedShipment?.custody_state === "empresa") {
    return { error: "Esta salida todavía figura en la empresa; no existe custodia externa que retornar." };
  }
  if (["return_request", "return_receive"].includes(action) && selectedShipment?.delivery_status === "entregado") {
    return { error: "Una entrega confirmada no se recibe como retorno del courier; abre una devolución del cliente." };
  }
  if (action === "return_request" && selectedShipment?.custody_state === "retorno") {
    return { error: "El retorno de esta salida ya fue solicitado." };
  }
  if (
    ["return_request", "return_receive"].includes(action) &&
    (selectedShipment?.custody_state === "devuelto" || Boolean(selectedShipment?.returned_at))
  ) {
    return { error: "Esta salida ya fue recibida físicamente en almacén." };
  }
  // Una caja de Grupo GF que sigue en la caja de un motorizado se recibe por
  // «Recibir en oficina» (Despacho del día, «Devoluciones» o su QR): eso la
  // saca de la caja. Registrarla aquí la dejaba devuelta pero dentro de la caja,
  // y al recibirla después volvía a «por asignar» (0248, MOM §29.13).
  if (action === "return_receive" && selectedShipment && (selectedShipment.courier ?? "").toLowerCase() === "propio") {
    const { data: boxItem } = await admin
      .from("dispatch_manifest_items")
      .select("id,dispatch_manifests!inner(courier,driver_name)")
      .eq("shipment_id", selectedShipment.id)
      .is("removed_at", null)
      .eq("dispatch_manifests.courier", "propio")
      .limit(1)
      .maybeSingle();
    if (boxItem) {
      const manifest = (boxItem as { dispatch_manifests: { driver_name: string | null } | { driver_name: string | null }[] }).dispatch_manifests;
      const rider = (Array.isArray(manifest) ? manifest[0]?.driver_name : manifest?.driver_name) ?? "un motorizado";
      return { error: `Esta salida sigue en la caja de ${rider}: recíbela en Despacho del día («En devolución» o «Devoluciones», o escaneando su QR). Eso la saca de la caja.` };
    }
  }
  const selectedReturnReceived =
    selectedShipment?.custody_state === "devuelto" || Boolean(selectedShipment?.returned_at);
  if (["inventory_restock", "inventory_merma"].includes(action) && !selectedReturnReceived) {
    return { error: "Primero registra la recepción física de la devolución." };
  }
  if (
    ["inventory_restock", "inventory_merma"].includes(action) &&
    selectedShipment &&
    eventRows.some(
      (event) =>
        event.shipment_id === selectedShipment.id &&
        ["inventory_reconciled", "merma_closed"].includes(event.kind),
    )
  ) {
    return { error: "Esta salida ya fue conciliada en inventario." };
  }
  if (["liquidation_observe", "liquidation_close"].includes(action) && ctx.row.general_status !== "entregado") {
    return { error: "Solo se puede conciliar una liquidación cuando la entrega ya está confirmada." };
  }
  // FALTA NO ES CERO (MOM §14, §29.8). Se decide sobre el costo recalculado
  // AHORA: el de la fila pudo escribirse antes de cargar la tarifa (subir una
  // tarifa no recalcula pedidos) o cuando el Master aún guardaba S/ 0 por una
  // tarifa ausente. Así quien acaba de cargarla concilia sin esperar a nadie, y
  // nadie concilia con un flete cero que nadie configuró.
  if (action === "liquidation_close") {
    let fresh: Awaited<ReturnType<typeof freshLogisticsCost>>;
    try {
      fresh = await freshLogisticsCost(admin, orderId);
    } catch (cause) {
      return {
        error: `No se pudo recalcular el costo logístico (${cause instanceof Error ? cause.message : String(cause)}). Vuelve a intentarlo.`,
      };
    }
    // Sin recálculo, la fila guardada con la misma regla del courier y del día
    // que la Mesa. Quien no administra Costos —o, para Grupo GF, su Tarifario—
    // no puede cargar la tarifa: se le dice a quién pedírsela.
    const costBlock = liquidationCostBlock({
      ...(fresh ?? logisticsCostFactsFromRow(ctx.row)),
      canManageCosts: perms.can("costs.manage"),
      canManageLogistics: perms.can("logistics.manage"),
    });
    if (costBlock) return { error: costBlock };
  }
  if (action === "indemnity_request") {
    if (selectedShipment?.courier?.toLowerCase() !== "aliclik") {
      return { error: "La indemnización formal solo aplica a una salida Aliclik." };
    }
    if (!amount || amount <= 0) return { error: "Indica el valor del producto reclamado." };
  }
  if (
    action === "indemnity_resolve" &&
    (selectedShipment?.courier?.toLowerCase() !== "aliclik" ||
      !workflowIsOpen(
        eventRows,
        // Una pérdida declarada al resolver un duplicado (MOM §8.3) también la
        // abre: sin esto la macroetapa la mostraría pendiente y nadie podría
        // cerrarla.
        ["indemnity_requested", "courier_loss_declared"],
        ["indemnity_resolved"],
        selectedShipment.id,
      ))
  ) {
    return { error: "No hay una indemnización abierta para resolver." };
  }
  if (action === "refund_complete") {
    if (!workflowIsOpen(eventRows, ["refund_requested"], ["refund_completed"])) {
      return { error: "No hay un reembolso pendiente." };
    }
    if (!amount || amount <= 0) return { error: "Indica el monto que Frankz ya reembolsó." };
  }
  if (action === "refund_request" && (!amount || amount <= 0)) {
    return { error: "Indica el monto que se solicita reembolsar." };
  }
  if (action === "customer_return_start" && ctx.row.general_status !== "entregado") {
    return { error: "La devolución del cliente se abre sobre un pedido previamente entregado." };
  }
  if (
    action === "customer_return_resolve" &&
    !workflowIsOpen(eventRows, ["customer_return_started"], ["customer_return_resolved"])
  ) {
    return { error: "No hay una devolución del cliente abierta." };
  }
  if (action === "reopen" && ctx.row.macro_stage !== "finalizado") {
    return { error: "Solo se reabre un pedido que ya está Finalizado." };
  }
  if (action === "finalize") {
    if (activeOutputs(shipmentRows).length) {
      // La salida de Grupo GF entregada en una ruta abierta no se finaliza: la
      // cierra la ruta, que escribe la entrega y manda el pedido a liquidación
      // (MOM §29.13). Decirlo evita buscar una salida que «cancelar». Si está
      // anulado en Shopify, cerrar la ruta no lo marca entregado (§11.4): el
      // texto lo dice en vez de prometerlo.
      const [deliveries, cancelledInShopify] = await Promise.all([
        loadClosureGfDeliveries(admin, orderId, shipmentRows),
        loadShopifyCancelled(admin, orderId, ctx.row.general_status),
      ]);
      const commercialBlock = await legacySaleSendBlock(admin, orderId);
      if (commercialBlock) return { error: `${commercialBlock} Resuelve las salidas, retornos y liquidaciones por sus flujos antes de finalizar.` };
      const gfBlock = gfOpenRouteBlock(shipmentRows, deliveries, { cancelledInShopify });
      return { error: gfBlock ? gfOpenRouteError(gfBlock) : ACTIVE_OUTPUTS_ERROR };
    }
    const blockers = (ctx.row.macro_reasons ?? []).filter(
      (reason) => reason !== "validacion_cierre_pendiente",
    );
    if (blockers.length) {
      return { error: `Resuelve primero: ${blockers.join(", ").replaceAll("_", " ")}.` };
    }
  }

  const occurredAt = new Date().toISOString();
  const eventError = await recordEvent(admin, ctx, {
    kind: CLOSURE_EVENT[action],
    source: "manual",
    courier: selectedShipment?.courier ?? null,
    guideCode: selectedShipment?.guide_code ?? null,
    shipmentId: selectedShipment?.id ?? null,
    reason: note,
    note,
    occurredAt,
    payload: {
      amount,
      reference,
      phase: 4,
    },
  });
  if (eventError) return { error: eventError };

  if (action === "return_request" && selectedShipment) {
    const { error } = await admin
      .from("shipments")
      .update({ custody_state: "retorno", pickup_state: "retorno_solicitado" })
      .eq("id", selectedShipment.id)
      .eq("order_id", orderId);
    if (error) return { error: `La solicitud quedó auditada, pero no se pudo actualizar la salida: ${error.message}` };
  }
  if (action === "return_receive" && selectedShipment) {
    const { error } = await admin
      .from("shipments")
      // Sello de persona, con nombre (0118). Es el único de los tres que no
      // tiene constancia del courier detrás, y la cola de recuperación lo
      // muestra distinto por eso: de acá sale un mensaje pidiendo un adelanto.
      .update({
        custody_state: "devuelto",
        returned_at: occurredAt,
        pickup_state: "devuelto",
        returned_source: "manual",
        returned_by: ctx.userId,
      })
      .eq("id", selectedShipment.id)
      .eq("order_id", orderId);
    if (error) return { error: `La recepción quedó auditada, pero no se pudo actualizar la salida: ${error.message}` };
  }

  await recomputeOrderMasterSafe(admin, [orderId]);
  revalidatePath(MASTER_PATH);
  if (action === "inventory_restock") {
    const stock = await processWooSaleReturn(admin,orderId);
    if (stock.state === "synced") return { notice: "Inventario registrado. WooCommerce confirmó la cancelación tras el retorno." };
    if (stock.state === "pending") return { notice: "Inventario registrado. El stock sigue pendiente en WooCommerce; revisa Actividad. Se volverá a intentar." };
  }
  return { notice: "Acción de cierre registrada. El expediente fue recalculado." };
}

/**
 * Corrige el vínculo entre una guía y un pedido (§11). Mueve la guía al pedido
 * indicado y recalcula AMBOS: el que la pierde y el que la gana.
 */
export async function relinkGuide(
  guideCode: string,
  targetOrderId: string,
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite corregir vínculos." };
  }
  const code = guideCode.trim();
  if (!code) return { error: "Indica la guía a vincular." };

  const ctx = await authorizeOrder(targetOrderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const sb = await createServerSupabase();
  const { data: guide } = await sb
    .from("shipments")
    .select("id,order_id,store_id,courier,guide_code")
    .eq("guide_code", code)
    .maybeSingle();
  if (!guide) return { error: `No se encontró la guía ${code}.` };

  const previousOrderId = (guide as { order_id: string | null }).order_id;
  const admin = createAdminSupabase();
  const { error: updateError } = await admin
    .from("shipments")
    .update({
      order_id: targetOrderId,
      store_id: ctx.storeId,
      order_name: ctx.row.order_name,
      matched: true,
      match_method: "manual",
    })
    .eq("id", (guide as { id: string }).id);
  if (updateError) return { error: updateError.message };

  await recordEvent(admin, ctx, {
    kind: "guide_registered",
    guideCode: code,
    courier: (guide as { courier: string }).courier,
    note: previousOrderId
      ? `Guía re-vinculada desde otro pedido (corrección manual).`
      : `Guía vinculada manualmente.`,
  });

  const affected = [targetOrderId, previousOrderId].filter((v): v is string => Boolean(v));
  await recomputeOrderMasterSafe(admin, affected);
  revalidatePath(MASTER_PATH);
  revalidatePath("/dashboard/envios");
  return { notice: `Guía ${code} vinculada a ${ctx.row.order_name ?? "el pedido"}.` };
}

// ---------------------------------------------------------------------------
// Corrección de la ubicación (§11 "corregir información")
// ---------------------------------------------------------------------------

export interface OrderGeoInput {
  region?: string | null;
  province?: string | null;
  district?: string | null;
  address?: string | null;
  reference?: string | null;
  latitude?: string | number | null;
  longitude?: string | number | null;
  note?: string | null;
  /** Recordar el par distrito→provincia para los próximos pedidos de ese distrito. */
  rememberDistrict?: boolean;
}

function coord(value: string | number | null | undefined, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || Math.abs(n) > max) return null;
  return n;
}

function trimmed(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v || null;
}

/**
 * Corrige la ubicación de un pedido. La dirección de Shopify sale del formulario
 * que llenó el cliente y Shopify mismo la marca como problemática a menudo; el
 * punto del mapa suele estar desplazado y la provincia se infiere del distrito,
 * que puede venir mal escrito.
 *
 * La corrección se guarda APARTE de `orders` (que es el reflejo de Shopify y se
 * reescribe en cada sincronización) y gana sobre todas las demás fuentes al
 * recalcular. Mismo criterio que `shipments.address_override`.
 */
export async function updateOrderGeo(
  orderId: string,
  input: OrderGeoInput,
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) {
    return { error: "Tu rol no permite corregir la ubicación." };
  }
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const latitude = coord(input.latitude, 90);
  const longitude = coord(input.longitude, 180);
  if ((input.latitude && latitude === null) || (input.longitude && longitude === null)) {
    return { error: "Coordenadas inválidas. Usa grados decimales, p. ej. -12.0464, -77.0428." };
  }
  // Media coordenada no ubica nada: o las dos o ninguna.
  if ((latitude === null) !== (longitude === null)) {
    return { error: "Indica latitud y longitud, o ninguna de las dos." };
  }

  const patch = {
    order_id: orderId,
    store_id: ctx.storeId,
    region: trimmed(input.region),
    province: trimmed(input.province),
    district: trimmed(input.district),
    address: trimmed(input.address),
    reference: trimmed(input.reference),
    latitude,
    longitude,
    note: trimmed(input.note),
    updated_by: ctx.userId,
    updated_at: new Date().toISOString(),
  };

  const admin = createAdminSupabase();
  const { error } = await admin
    .from("order_geo_overrides")
    .upsert(patch, { onConflict: "order_id" });
  if (error) return { error: error.message };

  // Si el equipo arregló la provincia de un distrito, se aprende para los
  // siguientes pedidos de ese distrito: el ubigeo del INEI no siempre está
  // cargado y esta es la forma barata de irlo completando con datos reales.
  //
  // CON GUARDA (25-10-2026): la tabla va por nombre y los nombres se repiten.
  // Recordar «Miraflores → Arequipa» de un pedido de Arequipa dejó cuatro días
  // los de Miraflores de Lima con provincia «arequipa». Nunca se recuerda un
  // departamento que no se reconoce, una provincia que no es de él ni un
  // distrito que ya está en OTRO departamento (`districtLearnVerdict`); la
  // corrección de ESTE pedido vale igual.
  //
  // SOLO DISTRITOS NUEVOS (08-11-2026, MOM §19.0.1). Desde la ficha no se
  // cambia la provincia de un distrito que `peru_districts` ya tiene: se
  // INSERTA, nunca se actualiza. «ayacucho → CORACORA» y «puno → San Roman»
  // salieron de reescribir una fila buena con la corrección de un solo pedido.
  // La guarda pura lo dice con su porqué y el `insert` lo sostiene en la base:
  // si otra persona guardó el mismo distrito entre la lectura y la escritura,
  // choca con la clave y no pisa nada.
  let learned = false;
  let notLearned: string | null = null;
  if (input.rememberDistrict && patch.district && patch.province) {
    const key = normalizeDistrict(patch.district);
    const { data: existing } = key
      ? await admin.from("peru_districts").select("province,department").eq("district_key", key).maybeSingle()
      : { data: null };
    const verdict = districtLearnVerdict(
      { district: patch.district, province: patch.province, department: patch.region },
      (existing as LearnedDistrict | null) ?? null,
    );
    if (!verdict.ok) notLearned = verdict.reason;
    if (key && verdict.ok) {
      const { error: geoError } = await admin.from("peru_districts").insert({
        district_key: key,
        district: patch.district,
        province: patch.province,
        department: patch.region,
        source: "manual",
        updated_at: new Date().toISOString(),
      });
      learned = !geoError;
      if (geoError?.code === "23505") {
        notLearned = `No se recordó para ${patch.district}: ya estaba guardado. La corrección vale solo para este pedido.`;
      }
    }
  }

  const detail = [
    patch.district && `distrito: ${patch.district}`,
    patch.province && `provincia: ${patch.province}`,
    patch.region && `región: ${patch.region}`,
    patch.address && `dirección: ${patch.address}`,
    latitude !== null && `coordenadas: ${latitude}, ${longitude}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const eventError = await recordEvent(admin, ctx, {
    kind: "comment",
    commentType: "ubicacion",
    reason: patch.note,
    note: `Ubicación corregida manualmente. ${detail}`.trim(),
  });
  if (eventError) return { error: eventError };

  await recomputeOrderMasterSafe(admin, [orderId]);
  // Si la corrección movió la cobertura —p. ej. un pedido de «Provincia COD»
  // que era de Lima—, queda escrito con el antes y el después (MOM §19.0.1).
  const coverage = await recordCoverageChanges(
    admin,
    [{ order_id: orderId, store_id: ctx.storeId, coverage: ctx.row.coverage ?? null }],
    { cause: "ubicacion_corregida", actor: ctx.userId, reason: patch.note },
  );
  revalidatePath(MASTER_PATH);
  const moved = coverage.changed[0];
  return {
    notice: [
      learned
        ? "Ubicación corregida. La provincia queda recordada para los próximos pedidos de ese distrito."
        : "Ubicación corregida.",
      notLearned,
      moved ? `Cobertura: ${coverageLabel(moved.from)} → ${coverageLabel(moved.to)}.` : null,
      coverage.error,
      // Una guía Swayp viva no recibe la corrección (MOM §11.6.2, KP143594-S02).
      await (async () => {
        const { data } = await admin
          .from("shipments")
          .select("courier,guide_code,swayp_guide,delivery_status,status_category,swayp_state")
          .eq("order_id", orderId);
        const guides = swaypLiveGuides((data ?? []) as SwaypGuideRow[]);
        return guides.length ? SWAYP_ADDRESS_NOT_SENT(guides) : null;
      })(),
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** Devuelve la corrección vigente, para poblar el formulario. */
export async function loadOrderGeo(
  orderId: string,
): Promise<OrderGeoInput & { hasOverride: boolean }> {
  const sb = await createServerSupabase();
  const { data } = await sb
    .from("order_geo_overrides")
    .select("region,province,district,address,reference,latitude,longitude,note")
    .eq("order_id", orderId)
    .maybeSingle();
  const row = data as (OrderGeoInput & Record<string, unknown>) | null;
  return { ...(row ?? {}), hasOverride: Boolean(row) };
}

/**
 * Quita la corrección manual y devuelve el pedido a lo que digan Shopify, los
 * reportes y el ubigeo. No borra el rastro: el historial conserva el cambio.
 */
export async function clearOrderGeo(orderId: string): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite corregir la ubicación." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };

  const admin = createAdminSupabase();
  const { error } = await admin.from("order_geo_overrides").delete().eq("order_id", orderId);
  if (error) return { error: error.message };

  await recordEvent(admin, ctx, {
    kind: "comment",
    commentType: "ubicacion",
    note: "Corrección manual de ubicación retirada: vuelve a la dirección de origen.",
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  const coverage = await recordCoverageChanges(
    admin,
    [{ order_id: orderId, store_id: ctx.storeId, coverage: ctx.row.coverage ?? null }],
    { cause: "ubicacion_restaurada", actor: ctx.userId },
  );
  revalidatePath(MASTER_PATH);
  const moved = coverage.changed[0];
  return {
    notice: [
      "Corrección retirada.",
      moved ? `Cobertura: ${coverageLabel(moved.from)} → ${coverageLabel(moved.to)}.` : null,
      coverage.error,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * Agente de voz (MOM §11.8) — panel del drawer en Reproprovincia.
 *
 * Tres acciones: leer el estado (si entra a la cola, por qué no, y sus
 * llamadas), llamar a la clienta con el agente, y probar el agente con la
 * ficha de ESTE pedido llamando a otro teléfono sin escribir nada sobre él.
 * Las tres pasan por las mismas funciones que el barrido.
 */
export async function loadVoiceAgentPanel(
  orderId: string,
): Promise<{ data: VoiceAgentPanelData } | { error: string }> {
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();
  const { data: storeRow } = await admin
    .from("stores")
    .select(VOICE_STORE_COLUMNS)
    .eq("id", ctx.storeId)
    .maybeSingle();
  const store = storeRow as VoiceStoreSettings | null;
  if (!store) return { error: "Tienda no encontrada." };

  const [{ data: callRows }, queue] = await Promise.all([
    admin
      .from("voice_calls")
      .select("id, mode, status, outcome, queued_at, outcome_payload, error")
      .eq("order_id", orderId)
      .order("queued_at", { ascending: false })
      .limit(10),
    loadVoiceQueue(admin, store, new Date(), orderId),
  ]);
  const reasonCode = queue.reasons[orderId] as VoiceExclusion | undefined;
  return {
    data: {
      enabled: store.voice_recovery_enabled,
      configured: Boolean(store.voice_recovery_agent_number?.trim() && store.voice_recovery_zadarma_sip?.trim()),
      eligible: queue.candidates.some((c) => c.orderId === orderId),
      reason: reasonCode ? VOICE_EXCLUSION_LABEL[reasonCode] : null,
      calls: ((callRows ?? []) as {
        id: string;
        mode: "real" | "test";
        status: string;
        outcome: string | null;
        queued_at: string;
        outcome_payload: Record<string, unknown> | null;
        error: string | null;
      }[]).map((c) => ({
        id: c.id,
        mode: c.mode,
        status: c.status,
        outcome: c.outcome,
        queued_at: c.queued_at,
        resumen: typeof c.outcome_payload?.resumen === "string" ? c.outcome_payload.resumen : null,
        no_llamar: c.outcome_payload?.no_llamar === true,
        propone_descartar: c.outcome_payload?.accion === "propose_discard",
        error: c.error,
      })),
    },
  };
}

async function voiceStoreFor(storeId: string): Promise<VoiceStoreSettings | null> {
  const { data } = await createAdminSupabase()
    .from("stores")
    .select(VOICE_STORE_COLUMNS)
    .eq("id", storeId)
    .maybeSingle();
  return (data as VoiceStoreSettings | null) ?? null;
}

/** Llama a la clienta con el agente. Pasa por la misma cola que el barrido. */
export async function llamarConAgente(orderId: string): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite llamar con el agente." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const store = await voiceStoreFor(ctx.storeId);
  if (!store?.voice_recovery_enabled) {
    return { error: "El agente de voz no está habilitado en esta tienda (Ajustes)." };
  }
  const now = new Date();
  if (!withinVoiceHours(now, store.voice_recovery_hour_start, store.voice_recovery_hour_end)) {
    return {
      error:
        `El agente llama de ${store.voice_recovery_hour_start}:00 a ${store.voice_recovery_hour_end}:00; ` +
        `los domingos, desde las ${Math.max(store.voice_recovery_hour_start, VOICE_SUNDAY_START_HOUR)}:00.`,
    };
  }
  const admin = createAdminSupabase();
  const used = await realCallsToday(admin, store.id, now);
  if (used === null) return { error: "No se pudo leer el tope de llamadas de hoy. Intenta de nuevo." };
  if (used >= store.voice_recovery_daily_cap) {
    return { error: "La tienda ya llegó al tope de llamadas del agente de hoy." };
  }
  const queue = await loadVoiceQueue(admin, store, now, orderId);
  const candidate = queue.candidates.find((c) => c.orderId === orderId);
  if (!candidate) {
    const code = queue.reasons[orderId] as VoiceExclusion | undefined;
    return { error: code ? VOICE_EXCLUSION_LABEL[code] : "Este pedido no está en gestión Reproprovincia." };
  }
  const placed = await placeVoiceCall(
    admin,
    {
      storeId: store.id,
      orderId,
      phone: candidate.phone,
      mode: "real",
      triggeredBy: ctx.userId,
      agentNumber: store.voice_recovery_agent_number ?? "",
      sip: store.voice_recovery_zadarma_sip ?? "",
    },
    now,
  );
  if (!placed.ok) return { error: placed.error };
  revalidatePath(MASTER_PATH);
  return { notice: "Llamando. Cuando la clienta conteste, la atiende el agente." };
}

/**
 * Prueba el agente con la ficha de este pedido llamando a OTRO teléfono. Modo
 * prueba: no escribe nada sobre el pedido (§11.8). No exige la cola encendida.
 */
export async function probarAgenteEnMiTelefono(
  orderId: string,
  phone: string,
  telephony: "zadarma" | "telnyx" | "elevenlabs" = "zadarma",
): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite probar el agente." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const store = await voiceStoreFor(ctx.storeId);
  if (!store) return { error: "Tienda no encontrada." };
  // ElevenLabs sale por la línea Telnyx con otro motor.
  const route = {
    telephony: telephony === "zadarma" ? ("zadarma" as const) : ("telnyx" as const),
    engine: telephony === "elevenlabs" ? ("elevenlabs" as const) : ("grok" as const),
  };
  const placed = await placeVoiceCall(createAdminSupabase(), {
    storeId: store.id,
    orderId,
    phone,
    mode: "test",
    triggeredBy: ctx.userId,
    // El mismo número que usa ese agente en el barrido: con los agentes en
    // paralelo, una prueba de ElevenLabs no ocupa el número de Daaph.
    agentNumber: voiceAgentNumberFor(store.voice_recovery_agent_number ?? "", route, voiceLanes()),
    sip: store.voice_recovery_zadarma_sip ?? "",
    telephony: route.telephony,
    engine: route.engine,
  });
  if (!placed.ok) return { error: placed.error };
  return {
    notice:
      telephony === "elevenlabs"
        ? "Te llama el Agente ElevenLabs (número +1). Es una prueba: nada se escribe sobre el pedido."
        : telephony === "telnyx"
        ? "Te llama el Agente Telnyx (número +1). Es una prueba: nada se escribe sobre el pedido."
        : "Te estamos llamando. Es una prueba: nada se escribe sobre el pedido.",
  };
}

// ---------------------------------------------------------------------------
// Llamar desde la computadora (MOM §8.5)
// ---------------------------------------------------------------------------

export type BrowserCallSetup =
  | { ok: true; token: string; to: string; from: string }
  | { ok: false; error: string };

/**
 * Lo que el navegador necesita para llamar a la clienta: el token de la línea
 * (24 horas, de la credencial de quien llama), a quién marca y con qué número.
 * La clave de Telnyx no sale del servidor.
 */
export async function startBrowserCall(orderId: string): Promise<BrowserCallSetup> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { ok: false, error: "Tu rol no permite llamar desde Kapta." };
  const cfg = webrtcConfigFromEnv();
  if (!cfg) return { ok: false, error: "La línea para llamar desde la computadora todavía no está configurada." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { ok: false, error: "Sin acceso a este pedido." };
  const to = telnyxPeruE164(ctx.row.customer_phone);
  if (!to) return { ok: false, error: "El teléfono del cliente no es un número peruano válido." };
  const login = await webrtcLoginToken(createAdminSupabase(), cfg, ctx.userId);
  if ("error" in login) return { ok: false, error: login.error };
  return { ok: true, token: login.token, to, from: cfg.fromNumber };
}

/**
 * Deja la llamada en el historial del pedido (`browser_call`), con quién llamó,
 * a qué número, desde cuál y cuánto se habló. Es un hecho, no la gestión: el
 * resultado («confirma», «no contesta»…) se sigue registrando en la mesa de
 * confirmación. Una misma llamada se guarda una sola vez.
 */
export async function recordBrowserCall(orderId: string, raw: unknown): Promise<MasterActionState> {
  const perms = await getMasterPermissions();
  if (!perms.can("master.edit")) return { error: "Tu rol no permite llamar desde Kapta." };
  const report = parseBrowserCallReport(raw);
  if (!report) return { error: "La llamada llegó incompleta y no se guardó." };
  const ctx = await authorizeOrder(orderId);
  if (!ctx) return { error: "Sin acceso a este pedido." };
  const admin = createAdminSupabase();
  const { data: existing, error: readError } = await admin
    .from("order_events")
    .select("id")
    .eq("order_id", orderId)
    .eq("kind", "browser_call")
    .eq("payload->>call_id", report.callId)
    .limit(1);
  if (readError) return { error: `No se pudo guardar la llamada: ${readError.message}` };
  if (existing?.length) return { notice: "La llamada ya estaba guardada." };
  const to = telnyxPeruE164(ctx.row.customer_phone) ?? ctx.row.customer_phone ?? "";
  const from = webrtcConfigFromEnv()?.fromNumber ?? "";
  const eventError = await recordEvent(admin, ctx, {
    kind: "browser_call",
    source: "telnyx",
    note: browserCallNote(report, to, from),
    payload: {
      call_id: report.callId,
      answered: report.answered,
      talk_seconds: report.talkSeconds,
      total_seconds: report.totalSeconds,
      cause: report.cause,
      sip_code: report.sipCode,
      to,
      from,
    },
  });
  if (eventError) return { error: `No se pudo guardar la llamada: ${eventError}` };
  return { notice: "Llamada guardada en el historial." };
}
