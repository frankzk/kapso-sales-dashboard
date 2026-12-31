"use server";
import { kapsoAttachmentText, kapsoBlobUrl } from "@/lib/kapso-attachment";
import { getLeadStoreDistribution } from "@/lib/lead-store-distribution-access";
export async function loadLeadStoreDistribution(scope: string[]) {
  return getLeadStoreDistribution(scope);
}
import { withProductOpeners } from "@/lib/lead-products-server";

import { measureLeadRead, type LeadReadTiming } from "@/lib/leads-read-timing";
import { randomUUID } from "node:crypto";
import { getPedidosRecientesPorTelefono } from "@/lib/leads-access";
import { avisoDuplicado, cuandoLabel } from "@/lib/pedido-duplicado";
import { debeGuardarTelefono } from "@/lib/lead-sin-numero";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createServerSupabase, createAdminSupabase } from "@/lib/db";
import { resolveAgentName, resolveAgentNames } from "@/lib/agent-names";
import {
  getCustomerCarts,
  getCustomerHistory,
  getCustomerKnownAddresses,
  getLeadQueueSnapshot,
  type LeadCounts,
  getLeadWithCalls,
  getStoreLeads,
  historyAsksShopify,
  type CustomerHistory,
  type LeadView,
  type PriorOrder,
  type StoreScope,
} from "@/lib/leads-access";
import {
  AUTO_FOLLOWUP_STATUSES,
  CLAIM_TTL_MINUTES,
  MAX_OPEN_LEADS,
  claimCapHolders,
  claimsBlocking,
  canDispositionLead,
  cartLinesOf,
  categoryOf,
  defaultFollowupAt,
  isClaimActive,
  isValidStatus,
  labelOf,
  leadSearchPasses,
  usableAddress,
  type CartLine,
  type ClaimCapHolder,
} from "@/lib/leads";
import { asOrderCoverage, leadDeliveryProbe } from "@/lib/lead-delivery-coverage";
import type { OrderCoverage } from "@/lib/order-coverage";
import { limaTodayKey, normalizeDistrict } from "@/lib/shipments";
import { shopifyShippingAddress } from "@/lib/shopify-address";
import { firstProductWithImage, type CatalogImage } from "@/lib/cart-image-test";
import { productPhotosThatLoad } from "@/lib/product-photos";
import { OFFER_TTL_MS, leadsNeedingOffer, planYapeOffers, type RoutingLead } from "@/lib/yape-routing";
import { SCOPE_CONCURRENCY, createBlockedLeadChecker, mapBounded } from "@/lib/lead-routing-batch";
import { claimYapeReconcileTick } from "@/lib/yape-reconcile-tick";
import { onlineVendedorasForStore } from "@/lib/presence";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LeadCallRow, LeadRow } from "@/lib/types";
import type { LeadsDeltaRequest, LeadsDeltaResult } from "@/lib/leads-delta";
import type { PackedRows } from "@/lib/packed-rows";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import { insertOrderIfAbsent, recomputeRollupsForLocalDay, recordOrderSale } from "@/lib/order-sale";
import { getMasterPermissions, hasOrgPermission } from "@/lib/permissions-access";
import { getRecentStoreCreds, getStoreCreds } from "@/lib/ingest";
import { openLeadAccess, type AuthorizedLeadContext } from "@/lib/open-lead-access";
import {
  completeDraftOrder,
  createDraftOrder,
  deleteDraftOrder,
  extractNumericId,
  getCustomerRecentOrders,
  getDraftOrderForEdit,
  getDraftOrderOrder,
  priceMismatchRejection,
  resolveOrderDiscount,
  searchCatalogProducts,
  updateDraftOrder,
  type PriceMismatchCleanup,
  type ProductSearchResult,
} from "@/lib/shopify";
import { mapWooOrder } from "@/lib/woocommerce";
import {
  claimWooFormSale,
  finishWooFormClaim,
  noteWooFormOrder,
  rearmWooFormClaim,
  releaseWooFormClaim,
  wooFormPostUnansweredText,
} from "@/lib/woo-sale-guard";
import {
  buildWooSaleOrder,
  createWooSaleOrder,
  WOO_CART_SALE_CHANNEL,
  WOO_SALE_CHANNEL,
  isWooVariantRef,
  LOCAL_SALE_IN_WOO_STORE,
  loadStoreOrderPlatform,
  SHOPIFY_CART_IN_WOO_STORE,
  normalizeWooRequestId,
  searchWooCatalog,
  wooCleanupText,
  wooConflictRejection,
  wooLineRejection,
  wooOrderAdminUrl,
  wooSaleClient,
  wooSaleLinesProblem,
  wooVariableSkuLines,
  type WooApiCreds,
} from "@/lib/woocommerce-orders";
import {
  fetchConversationTranscript,
  fetchLastInboundAt,
  listConversationsByPhone,
  mergeTranscripts,
  sendWhatsappDocument,
  sendWhatsappImage,
  sendWhatsappTemplate,
  sendWhatsappText,
  sendWhatsappVideo,
  templateProductParam,
  type ConversationMessage,
} from "@/lib/kapso";
import { isSendablePhone, sanitizeTemplateParam } from "@/lib/leads-ingest";
import {
  parseReplyParams,
  renderReplyPreview,
  resolveReplyParams,
  validateReplyParams,
  type ReplyLeadFacts,
  type ReplyTemplate,
} from "@/lib/wa-reply-templates";
import { getAccessibleStores, getCurrentUser, getWaNumbers } from "@/lib/access";
import { MISSED_CALL_ALERT_HOURS, type AdvisorAlerts, type AdvisorYapeAlert, type MissedCallAlert } from "@/lib/advisor-alerts";
import { ANURA_MISSED_CALL_HANDOFF } from "@/lib/anura/inbound-lead";
import { getLeadsInsights, type LeadsInsights } from "@/lib/leads-insights";
import { drawerConversationIds } from "@/lib/lead-drawer";
import {
  applyWhatsappStatusEvents,
  isMissingWhatsappOutbox,
  isRetryableWhatsappFailure,
  listLeadWhatsappOutbox,
  mergeTranscriptWithOutbox,
  normalizeWhatsappStatus,
  type WhatsappOutboxRow,
} from "@/lib/whatsapp-outbox";
import { shopifyOrderAdminUrl } from "@/lib/shopify-urls";
import { mergePriorOrders } from "@/lib/order-admin-url";
import { normalizePhone, peruMobileProblem } from "@/lib/phone";
import { orgOfStore, prepayEntryRequirementFor } from "@/lib/prepay-list-server";
import { listaNegraAutoBrakes, listaNegraAutoMark, listaNegraManualMark, listaNegraMergeMarks, type ListaNegraMark } from "@/lib/lista-negra";
import { LN_GENERATE_NOTICE, lnGenerateRefused } from "@/lib/lista-negra-copy";
import { pagoOnlineLookupAny } from "@/lib/pago-online-lookup";
import {
  LEAD_VOICE_KIND,
  LEAD_VOICE_NOTE_SIGNER,
  LEAD_VOICE_PURPOSE,
  leadVoicePhone,
  type LeadCaptura,
} from "@/lib/voice-leads";
import { type LeadVoiceCallSummary, type LeadVoicePanelData } from "@/lib/voice-lead-labels";
import {
  buildLeadContext,
  leadVoiceConfigured,
  loadLeadVoiceStore,
  placeLeadCall,
  type LeadVoiceQueueEntry,
} from "@/lib/voice-leads-server";
import { loadDoNotCallPhones } from "@/lib/voice-recovery-server";
import { zadarmaLocalPeru } from "@/lib/zadarma";
import { resolveOrderDistrict } from "@/lib/peru-districts";
import { cartLineNeedsVariant, variableLinesProblem } from "@/lib/cart-line-variant";
import { filterRoutedLeads, getLeadRoutingScope, readRoutingForActor, getLeadManualTakeStores, filterManualSearchLeads } from "@/lib/lead-routing-access";
import { callbackReturnsFor, RETURN_HOLD_MINUTES, type CallbackReturn, type CallbackReturnCallRow, type CallbackReturnLeadRow } from "@/lib/callback-returns";

export interface LeadActionState {
  error?: string;
  /** Pérdida de reserva confirmada por la base; no un fallo transitorio de lectura. */
  claimLost?: true;
  /** El error es un aviso que el asesor puede saltarse volviendo a confirmar. */
  requiereConfirmacion?: boolean;
  notice?: string;
  /** Con el aviso del tope: las reservas propias que lo ocupan, para soltarlas. */
  capHolders?: ClaimCapHolder[];
  windowClosed?: boolean; // the 24h WhatsApp session window is closed (retry won't help)
  savedCall?: LeadCallRow;
  leadPatch?: Partial<
    Pick<LeadRow, "status" | "category" | "needs_attention" | "next_followup_at" | "last_interaction_at" | "call_queue_ready" | "call_attempt_count">
  >;
  sentMessage?: LeadConversationMessage;
  generatedOrder?: {
    /**
     * Id de la TIENDA (el de Shopify, o el `wc-<clave>-<id>` de WooCommerce).
     * Sirve para enlazar a su panel, no para nada interno.
     */
    id: string;
    /** Dónde se creó (MOM §38.12): decide el texto del enlace. Sin él, Shopify. */
    platform?: "shopify" | "woocommerce";
    /**
     * Id INTERNO (`orders.id`). Es el que usan `order_master`, `shipments` y el
     * panel de guías de Aliclik: crear la guía desde Leads o desde el Master
     * escribe la MISMA fila porque ambas cuelgan de este id.
     */
    orderId: string;
    name: string;
    total: number;
    currency: string;
    adminUrl: string | null;
    confirmationSent: boolean;
  };
}

/**
 * Recorta un alcance pedido por el cliente a las tiendas que quien llama puede
 * ver de verdad.
 *
 * La RLS ya impediría leer una tienda ajena, así que esto no es la única
 * defensa — pero una acción de servidor es una API pública: cualquiera puede
 * invocarla con la lista de ids que quiera. Sin este recorte, pedir cien ids
 * ajenos daría cien consultas que la base tiene que resolver (y descartar) en
 * cada llamada. Aquí se corta antes de tocar la base, y de paso el alcance que
 * llega a los conteos y a los gráficos es exactamente el que se ve en pantalla.
 */
async function allowedScope(requested: StoreScope): Promise<StoreScope> {
  const accessible = new Set((await getAccessibleStores()).map((store) => store.id));
  return requested.filter((id) => accessible.has(id));
}

/** Load the analytical panel after the queue is interactive. Keeping these
 * heavier aggregates out of the page's critical path makes store/view changes
 * commit as soon as the list is ready. Every query remains RLS-scoped. */
export async function loadLeadsInsightsPanel(
  storeIds: StoreScope,
  timezone: string,
): Promise<LeadsInsights | { error: string }> {
  try {
    return await getLeadsInsights(await allowedScope(storeIds), timezone);
  } catch {
    return { error: "No se pudo cargar el tablero." };
  }
}

/**
 * Firma de la cola para el refresco en vivo. Es DELIBERADAMENTE lo más barato
 * que existe en este módulo: un recorrido de `leads` acotado a la tienda que
 * devuelve "cuántos hay + cuándo se tocó el último".
 *
 * El board la pide cada 30 s y solo recarga la página cuando cambió. Antes
 * recargaba siempre: cada asesora con Leads abierto pedía los ~2.500 leads de
 * la cola, los siete conteos y el panel de gráficos DOS VECES POR MINUTO,
 * hubiera pasado algo o no. Ese era el goteo constante que ponía lento no solo
 * el panel, sino todo lo demás que compite por la misma base de datos.
 *
 * RLS-scoped: una tienda que no puedes ver devuelve la firma vacía.
 */
export async function pollLeadsQueueSignature(storeIds: StoreScope): Promise<string | null> {
  return (await pollLeadsQueue(storeIds))?.signature ?? null;
}

/**
 * La firma Y los contadores. El board los necesita juntos para decidir si una
 * recarga es urgente («Atender ahora» o Yapes cambiaron) o puede esperar
 * (lib/leads-live-refresh.ts). Mismo recorrido barato que la firma sola.
 */
export async function pollLeadsQueue(
  storeIds: StoreScope,
): Promise<{ signature: string; counts: LeadCounts } | null> {
  try {
    const snap = await getLeadQueueSnapshot(await allowedScope(storeIds));
    return { signature: snap.signature, counts: snap.counts };
  } catch {
    return null; // el board se queda con la firma que tenía y reintenta luego
  }
}

/**
 * La recarga parcial de «Por llamar» (28-11-2026, lib/leads-delta.ts): los
 * leads que cambiaron desde la última lectura, con la huella de la cola para
 * que el navegador compruebe que su lista es la del servidor. Si la persona
 * perdió una tienda de la vista, o cualquier cosa no cuadra, contesta
 * `{ ok: false }` y el tablero recarga la cola entera.
 */
export async function loadLeadsQueueDelta(
  storeIds: StoreScope,
  input: LeadsDeltaRequest,
): Promise<LeadsDeltaResult<LeadRow[] | PackedRows>> {
  try {
    const stores = await getAccessibleStores();
    const accessible = new Set(stores.map((store) => store.id));
    const scope = storeIds.filter((id) => accessible.has(id));
    if (!scope.length || scope.length !== storeIds.length) return { ok: false, reason: "alcance" };
    // Se carga al usarse: trae la lista negra y los nombres de asesoras (solo servidor).
    const { readLeadsQueueDelta } = await import("@/lib/leads-delta-server");
    return await readLeadsQueueDelta(scope, stores, input);
  } catch {
    return { ok: false, reason: "lectura" };
  }
}

/** A Yape/Shalom lead awaiting verification, surfaced to advisors as a pop-up. */
export type YapeAlert = AdvisorYapeAlert;

/** Fetch only the drawer's critical lead + call history. External Shopify/Kapso
 * enrichment is deliberately split into `loadLeadCustomerHistory` below. */
export async function loadLeadDetail(
  leadId: string,
): Promise<{ lead: LeadRow; calls: LeadCallRow[] } | { error: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const detail = await getLeadWithCalls(leadId);
  if (!detail) return { error: "No encontrado." };

  const names = await resolveAgentNames(
    detail.calls.map((c) => c.vendedora).filter((id): id is string => !!id),
  );
  const calls = detail.calls.map((c) => ({
    ...c,
    // Lo que escribe el agente de voz de leads no lleva vendedora (no es una
    // persona, MOM §33): sin firma se vería igual que el drip o el archivado.
    vendedora_name: c.vendedora
      ? (names[c.vendedora] ?? null)
      : c.kind === LEAD_VOICE_KIND
        ? LEAD_VOICE_NOTE_SIGNER
        : null,
  }));
  return { lead: detail.lead, calls };
}

/** El carrito del siguiente lead, con lo que `cart_summary` no guarda. */
export interface NextLeadCart {
  lines: CartLine[];
  /** Cuándo armó el carrito (el borrador de Shopify). */
  createdAt: string | null;
  /** La foto del catálogo, servida por /api/wa-image (mismo origen, en JPG). */
  photoUrl: string | null;
}

/**
 * Lo que la tarjeta del siguiente lead pone primero (DESIGN.md › Leads): los
 * artículos del carrito con su cantidad y la foto del producto. Salen del
 * borrador de Shopify (`draft_orders.line_items`) y del espejo de catálogo
 * (`shopify_product_images`), con la regla de casado de la prueba de imagen
 * (lib/cart-image-test): por `product_id`, y si no viene, por el título. Sin
 * carrito o sin foto, la tarjeta se queda con `cart_summary` y sin foto. Si
 * Shopify ya no sirve las fotos de la tienda, solo la foto con su copia
 * guardada (MOM §39): la otra ya no carga. Si Storage no contesta, sin foto.
 */
export async function loadNextLeadCart(leadId: string): Promise<NextLeadCart | { error: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const { data: lead } = await admin.from("leads").select("draft_order_gid").eq("id", leadId).maybeSingle();
  const gid = (lead as { draft_order_gid: string | null } | null)?.draft_order_gid ?? null;
  if (!gid) return { lines: [], createdAt: null, photoUrl: null };
  const [draftRes, catalogRes] = await Promise.all([
    admin
      .from("draft_orders")
      .select("line_items, created_at")
      .eq("store_id", ctx.storeId)
      .eq("draft_order_gid", gid)
      .maybeSingle(),
    admin
      .from("shopify_product_images")
      .select("product_id, catalog_title, image_url")
      .eq("store_id", ctx.storeId)
      .not("image_url", "is", null),
  ]);
  const draft = draftRes.data as { line_items: unknown; created_at: string | null } | null;
  const catalog = draft
    ? ((await productPhotosThatLoad(
        admin,
        ctx.storeId,
        (catalogRes.data as (CatalogImage & { image_url?: string | null })[] | null) ?? [],
        Date.now(),
      )) ?? [])
    : [];
  const productId = draft ? firstProductWithImage(draft.line_items, catalog) : null;
  return {
    lines: cartLinesOf(draft?.line_items),
    createdAt: draft?.created_at ?? null,
    photoUrl: productId ? `/api/wa-image/${ctx.storeId}/${productId}.jpg` : null,
  };
}

/**
 * La cobertura de entrega del lead, la MISMA del Master: `order_coverage_for`
 * con la dirección del carrito (`lib/lead-delivery-coverage.ts`, MOM §11). La
 * tarjeta del siguiente lead y la ficha la ponen en «Entrega». Sin un distrito
 * que sirva, o si la base no responde, null: la línea se queda con lo que ya
 * decía.
 */
export async function loadLeadDeliveryCoverage(
  leadId: string,
): Promise<{ coverage: OrderCoverage | null } | { error: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const { data } = await admin
    .from("leads")
    .select("district, province, region, draft_order_gid")
    .eq("id", leadId)
    .maybeSingle();
  const lead = data as { district: string | null; province: string | null; region: string | null; draft_order_gid: string | null } | null;
  if (!lead || !usableAddress(lead.district)) return { coverage: null };
  const [geoRes, draftRes] = await Promise.all([
    admin
      .from("peru_districts")
      .select("province, department")
      .eq("district_key", normalizeDistrict(lead.district))
      .maybeSingle(),
    lead.draft_order_gid
      ? admin
          .from("draft_orders")
          .select("shippingAddress:raw->shippingAddress, shipping_address:raw->shipping_address")
          .eq("store_id", ctx.storeId)
          .eq("draft_order_gid", lead.draft_order_gid)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const probe = leadDeliveryProbe(
    lead,
    (geoRes.data as { province: string | null; department: string | null } | null) ?? null,
    shopifyShippingAddress(draftRes.data),
  );
  if (!probe) return { coverage: null };
  const { data: coverage, error } = await admin.rpc("order_coverage_for", {
    p_store_id: ctx.storeId,
    p_region: probe.region,
    p_province: probe.province,
    p_district: probe.district,
    p_lat: probe.latitude,
    p_lng: probe.longitude,
    p_day: limaTodayKey(),
  });
  return { coverage: error ? null : asOrderCoverage(coverage) };
}

/**
 * `stores.woo_site_url` y `stores.platform` (0274), en una sola lectura chica.
 *
 *   · `wooSiteUrl`: el sitio con el que «Pedidos anteriores» enlaza un pedido de
 *     WooCommerce (MOM §38.12). No es secreto. Se lee aparte porque
 *     `getStoreCreds` no lee nada de WooCommerce (38.11). Sin la columna, sin
 *     fila o si la lectura falla, null: ese pedido queda sin enlace, nunca con
 *     el de Shopify.
 *   · `platform`: dónde crea la tienda sus pedidos. En una de WooCommerce la
 *     ficha no le pregunta a Shopify por los pedidos anteriores
 *     (`historyAsksShopify`, 08-12-2026). Null si no se pudo leer: entonces se
 *     pregunta, como antes.
 */
async function storeHistoryFacts(
  admin: SupabaseClient,
  storeId: string,
): Promise<{ wooSiteUrl: string | null; platform: string | null }> {
  try {
    const { data, error } = await admin.from("stores").select("woo_site_url,platform").eq("id", storeId).maybeSingle();
    if (error) return { wooSiteUrl: null, platform: null };
    const row = data as { woo_site_url?: unknown; platform?: unknown } | null;
    const url = row?.woo_site_url;
    return {
      wooSiteUrl: typeof url === "string" && url.trim() ? url.trim() : null,
      platform: typeof row?.platform === "string" ? row.platform : null,
    };
  } catch {
    return { wooSiteUrl: null, platform: null };
  }
}

/** Non-critical customer context loaded progressively after the drawer is
 * usable. Shopify and legacy Kapso recovery can take seconds and must not block
 * the forms, call history, or lead metadata. */
export async function loadLeadCustomerHistory(
  leadId: string,
): Promise<
  { customerHistory: CustomerHistory | null; cartSummary: string | null } | { error: string }
> {
  return measureLeadRead("history", "history", (timing) => loadLeadCustomerHistoryTimed(leadId, timing));
}

async function loadLeadCustomerHistoryTimed(leadId: string, timing: LeadReadTiming): ReturnType<typeof loadLeadCustomerHistory> {
  const ctx = await timing.time("authorize", () => authorizeLead(leadId));
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const [leadRes, creds, storeFacts] = await Promise.all([
    timing.time("db.lead", () => admin
      .from("leads")
      .select("phone,order_id,source,cart_summary,kapso_conversation_id,draft_order_gid")
      .eq("id", leadId)
      .maybeSingle()),
    timing.time("db.credentials", () => getStoreCreds(ctx.storeId, admin)),
    // Una lectura chica de `stores`, junto a las credenciales: no es una etapa aparte.
    storeHistoryFacts(admin, ctx.storeId),
  ]);
  const wooSiteUrl = storeFacts.wooSiteUrl;
  const lead = leadRes.data as {
    phone: string | null;
    order_id: string | null;
    source: string | null;
    cart_summary: string | null;
    kapso_conversation_id: string | null;
    draft_order_gid: string | null;
  } | null;
  if (!lead) return { error: "No encontrado." };

  const [customerHistory, carts, knownAddresses] = await Promise.all([
    timing.time("db.history", () => getCustomerHistory(
      ctx.storeId,
      lead.phone,
      lead.order_id,
      creds?.shopify_domain ?? null,
      wooSiteUrl,
    )),
    // Sus carritos anteriores (MOM §11, 25-10-2026): un aviso, no un dato del
    // lead. Si falla, la ficha sale sin el bloque.
    timing.time("db.carts", () => getCustomerCarts(ctx.storeId, lead.phone, lead.draft_order_gid)).catch(() => null),
    // Datos de entrega conocidos (MOM §37.9, 07-11-2026): a dónde ya se le
    // mandó. Si falla, la ficha sale sin la tarjeta.
    timing.time("db.addresses", () => getCustomerKnownAddresses(ctx.storeId, lead.phone, lead.order_id)).catch(() => null),
  ]);
  if (customerHistory) {
    customerHistory.carts = carts;
    customerHistory.knownAddresses = knownAddresses;
  }
  // Solo en una tienda que no crea sus pedidos en WooCommerce (MOM §38.12,
  // 08-12-2026): allí el token viejo de Shopify contesta 403 y la lista local ya
  // trae sus pedidos de Shopify.
  if (customerHistory && lead.phone && creds?.shopify_token && historyAsksShopify(storeFacts.platform, creds.shopify_token)) {
    try {
      const shopOrders = await timing.time("shopify.history", () => getCustomerRecentOrders(
        { domain: creds.shopify_domain, token: creds.shopify_token!, fetchImpl: timing.fetch("shopify") },
        lead.phone,
        { excludeName: customerHistory.currentOrderName, limit: 3 },
      ));
      // La lista de Shopify manda, pero no conoce los pedidos de WooCommerce de
      // la misma tienda: esos se conservan de la lista local (MOM §38.12).
      if (shopOrders.length) {
        customerHistory.recentOrders = mergePriorOrders<PriorOrder>(shopOrders, customerHistory.recentOrders);
      }
    } catch {
      /* keep the local fallback list */
    }
  }

  let cartSummary = lead.cart_summary;
  if (lead.source === "abandoned_browse" && !cartSummary && creds?.kapso_api_key && creds.browse_template_name) {
    try {
      let convId = lead.kapso_conversation_id;
      if (!convId && lead.phone) {
        const convs = await timing.time("kapso.discovery", () => listConversationsByPhone({ apiKey: creds.kapso_api_key!, fetchImpl: timing.fetch("kapso") }, lead.phone!));
        convId = convs[0]?.id != null ? String(convs[0].id) : null;
      }
      if (convId) {
        const msgs = await timing.time("kapso.transcript", () => fetchConversationTranscript({ apiKey: creds.kapso_api_key!, fetchImpl: timing.fetch("kapso") }, convId!));
        const product = templateProductParam(msgs, creds.browse_template_name);
        if (product) {
          cartSummary = product;
          await timing.time("db.cart", () => admin
            .from("leads")
            .update({ cart_summary: product })
            .eq("id", leadId)
            .is("cart_summary", null));
        }
      }
    } catch {
      /* best-effort recovery — never break the drawer */
    }
  }
  // Candado del panel de guías: el drawer lo renderiza si hay `currentOrderId`,
  // así que quien no puede crear guías no debe recibirlo. Se cierra aquí, en el
  // servidor, y no en el componente: un `viewer` vería el panel y solo
  // descubriría el bloqueo al pulsar "Cotizar". Las server actions vuelven a
  // comprobar el permiso antes de escribir — esto es la puerta, no la cerradura.
  if (customerHistory?.currentOrderId) {
    const perms = await timing.time("permissions", () => getMasterPermissions());
    if (!perms.can("aliclik.create_guide")) customerHistory.currentOrderId = null;
  }

  return { customerHistory, cartSummary };
}

/**
 * Lightweight liveness poll for the open drawer: just the lead's order/status
 * signal, so the client can detect when a pending lead flips to won (an order
 * placed via Yape/bot links a few seconds later) and refresh itself — instead of
 * showing a stale "pendiente" state and, e.g., letting an advisor mistakenly mark
 * a real sale as lost. RLS-scoped, cheap (one indexed row), never throws.
 */
export async function pollLeadState(
  leadId: string,
): Promise<{ hasOrder: boolean; status: string | null; category: string | null; claimLost?: true; claimError?: string } | { error: string }> {
  // El estado y quién lo atiende se leen siempre frescos, con la sesión de quien mira (RLS).
  const ctx = await authorizeOpenLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const sb = await createServerSupabase();
  const { data, error } = await sb.from("leads").select("has_order, status, category, claimed_by, claimed_at").eq("id", leadId).maybeSingle();
  if (error) return { error: "No se pudo comprobar el estado del lead." };
  const l = data as { has_order: boolean; status: string | null; category: string | null; claimed_by: string | null; claimed_at: string | null } | null;
  if (!l) return { error: "No encontrado." };
  if (l.claimed_by && l.claimed_by !== ctx.userId && isClaimActive(l.claimed_at)) {
    const who = await resolveAgentName(l.claimed_by, createAdminSupabase()).catch(() => null);
    return { hasOrder: !!l.has_order, status: l.status, category: l.category, claimLost: true, claimError: `${who ?? "Otra asesora"} está atendiendo este lead.` };
  }
  return { hasOrder: !!l.has_order, status: l.status, category: l.category };
}

/**
 * Search leads in a store by name OR phone, across ALL stages (RLS-scoped, so a
 * user only ever matches rows in stores they may access). Powers the leads
 * search box. Two ILIKE passes (name + phone digits) merged + deduped, most
 * recent first, capped. Returns [] for queries shorter than 2 chars.
 */
/**
 * Universo COMPLETO de una vista, para exportar la audiencia sin el tope de
 * carga de la página (que existe para que la vista abra rápido). Se pide solo
 * al pulsar "Audiencia Meta": exportar 200 de 1125 daría un público incompleto
 * y silenciosamente equivocado. RLS-scoped vía getStoreLeads.
 */
export async function loadLeadsForAudience(
  storeIds: StoreScope,
  view: LeadView,
): Promise<LeadRow[]> {
  // La audiencia de Meta se sube a UNA cuenta publicitaria. Con varias tiendas
  // el archivo mezclaría públicos de marcas distintas: el público parece más
  // grande y rinde peor, sin que nada avise. La UI deshabilita el botón; esto lo
  // vuelve a comprobar acá, porque una acción de servidor es una API pública.
  const scope = await allowedScope(storeIds);
  if (scope.length !== 1) return [];
  return withProductOpeners(createAdminSupabase(), await getStoreLeads(scope, view, null));
}

/** La búsqueda de antes de la 0399: una consulta por columna, con la RLS de quien busca. */
async function searchLeadsByColumn(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  scope: StoreScope,
  passes: ReturnType<typeof leadSearchPasses>,
): Promise<LeadRow[][]> {
  const like = (v: string) => `%${v.replace(/[\\%_]/g, (m) => `\\${m}`)}%`; // escape LIKE wildcards
  const settled = await Promise.all(
    passes.map((p) =>
      sb
        .from("leads")
        .select("*")
        .in("store_id", scope)
        .ilike(p.col, like(p.value))
        .order("last_interaction_at", { ascending: false })
        .limit(40),
    ),
  );
  return settled.map(({ data }) => (data as LeadRow[] | null) ?? []);
}

export async function searchLeads(storeIds: StoreScope, query: string): Promise<LeadRow[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const scope = await allowedScope(storeIds);
  if (!scope.length) return [];
  const sb = await createServerSupabase();
  // Qué columnas se buscan lo decide `leadSearchPasses` (puro y con tests): acá
  // solo se traduce a consultas.
  const passes = leadSearchPasses(q);
  const byId = new Map<string, LeadRow>();

  // BUSCAR VA POR SU PROPIA FUNCIÓN (0399). Con la política de `leads` de por
  // medio, `ilike` no puede usar los índices de la 0208 y cada búsqueda recorría
  // la tabla entera. `lead_search` hace la misma búsqueda con los índices y
  // acota a las tiendas de quien llama, así que no ve más que la RLS.
  const term = (col: string) => passes.find((p) => p.col === col)?.value ?? null;
  const res = await sb.rpc("lead_search", {
    p_store_ids: scope,
    p_name: term("name"),
    p_phone: term("phone"),
    p_username: term("username"),
    p_bsuid: term("bsuid"),
  });
  if (!res.error) {
    for (const r of (res.data as LeadRow[] | null) ?? []) byId.set(r.id!, r);
  } else {
    // Sin la función (el código salió antes que la migración), el camino de
    // siempre: más lento, con los mismos resultados.
    console.error("[leads] lead_search", res.error.code, res.error.message);
    for (const rows of await searchLeadsByColumn(sb, scope, passes)) {
      for (const r of rows) byId.set(r.id!, r);
    }
  }
  const [routing, manualStores] = await Promise.all([getLeadRoutingScope(scope), getLeadManualTakeStores(scope)]);
  return filterManualSearchLeads([...byId.values()], routing, manualStores)
    .sort((a, b) => (b.last_interaction_at ?? "").localeCompare(a.last_interaction_at ?? ""))
    .slice(0, 40);
}

/**
 * Revalidar sin que la respuesta traiga la pantalla (06-12-2026). En Next 16,
 * cualquier `revalidatePath` dentro de una acción —de la ruta que sea— hace
 * que la respuesta traiga la página ENTERA en la que está la persona: en Leads,
 * la cola de ~16.000 leads (2 a 11 s el 05-12). Quien llama estas acciones pide
 * la cola por su cuenta al terminar (`refreshQueueRef` del tablero, parcial
 * cuando se puede; `router.refresh()` en la venta por teléfono del Master), así
 * que esa pantalla era una segunda carga entera. Los archivos por WhatsApp
 * quedan como los mensajes y las plantillas, que ya lo hacían así: la fila se
 * pone al día con el sondeo del tablero. Estas rutas no tienen caché del
 * servidor; se revalidan igual, después de responder, por si algún día la tienen.
 */
function revalidateAfterResponse(...paths: string[]) {
  after(() => {
    for (const path of paths) revalidatePath(path);
  });
}

/** Authorize: the caller must be able to SEE the lead under RLS. Returns the
 * small core fields reused by chat/window/send actions, avoiding a duplicate
 * read of the same lead immediately after authorization. */
async function authorizeLead(leadId: string): Promise<AuthorizedLeadContext | null> {
  const sb = await createServerSupabase();
  // `getClaims()` verifies the signed JWT locally for asymmetric-key projects.
  // `getUser()` performs a network request to Auth on every drawer action, which
  // made calls, chat reads and sends all pay an avoidable round trip.
  const { data: claimsData } = await sb.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) redirect("/login");
  const { data } = await sb
    .from("leads")
    .select("store_id,phone,kapso_conversation_id,wa_phone_number_id")
    .eq("id", leadId)
    .maybeSingle();
  if (!data) return null;
  const routing = await getLeadRoutingScope([data.store_id as string], leadId);
  if (!routing.allowed) return null;
  return {
    userId,
    storeId: data.store_id as string,
    phone: (data.phone as string | null) ?? null,
    kapsoConversationId: (data.kapso_conversation_id as string | null) ?? null,
    waPhoneNumberId: (data.wa_phone_number_id as string | null) ?? null,
    routingEnabled: routing.enabled,
  };
}

/**
 * El mismo permiso, de hace 30 segundos como mucho: SOLO para lo que una ficha
 * ABIERTA relee sola (lib/open-lead-access.ts). Lo demás usa `authorizeLead`.
 */
async function authorizeOpenLead(leadId: string): Promise<AuthorizedLeadContext | null> {
  const user = await getCurrentUser();
  if (!user) return authorizeLead(leadId);
  return openLeadAccess(user.id, leadId, () => authorizeLead(leadId));
}

/** Claim a lead (one at a time). Succeeds if free, stale, or already mine. */
export async function claimLead(leadId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const admin = createAdminSupabase();
  const cutoff = new Date(Date.now() - CLAIM_TTL_MINUTES * 60_000).toISOString();

  // EL TOPE: MAX_OPEN_LEADS reservas vivas por asesora. Se cuentan las suyas
  // dentro del TTL, sin la de este lead —reabrir uno propio no cuenta— y con
  // nombre, para que el aviso diga cuáles tiene que soltar y no solo «no».
  //
  // Es leer-y-luego-escribir, no atómico: dos pestañas que tomen a la vez
  // pueden quedar en tres. La ventana es de milisegundos, el daño dura lo que
  // el TTL, y cerrarlo del todo exigiría una función en la base para un tope
  // que es de cortesía. Se acepta y se deja escrito.
  const { data: mine } = await admin
    .from("leads")
    .select("id,name,phone,claimed_by,claimed_at,category")
    .eq("claimed_by", ctx.userId)
    .gt("claimed_at", cutoff)
    .neq("id", leadId);
  type Mine = {
    id: string;
    name: string | null;
    phone: string | null;
    claimed_by: string | null;
    claimed_at: string | null;
    category: string | null;
  };
  // La consulta ya filtra por asesora, TTL y lead; `claimsBlocking` vuelve a
  // aplicar la misma regla en memoria para que la prueba pura y la acción no
  // puedan discrepar. Es ahí, y solo ahí, donde se descartan los leads ya
  // ganados o perdidos: por eso la consulta trae `category`.
  const abiertos = claimsBlocking((mine ?? []) as Mine[], ctx.userId, leadId);
  if (abiertos.length >= MAX_OPEN_LEADS) {
    const capHolders = claimCapHolders(abiertos);
    const nombres = capHolders.map((h) => h.label).join(" y ");
    return {
      error: `Ya tienes ${abiertos.length} leads abiertos (${nombres}). Cierra uno para tomar este.`,
      capHolders,
    };
  }

  // NOTE: keep this update on the CORE columns only. Opening any lead calls
  // claimLead, so it must never depend on the Yape-routing columns (a lead that
  // gets claimed leaves the rotation anyway — listYapeAlerts/reconcile exclude
  // claimed leads). This keeps the drawer working even if migration 0020 lags.
  // `authorizeLead` already read this lead's scope (same actor, store and lead):
  // React `cache()` does not dedupe inside a Server Action, so reading it again
  // here cost a second `lead_routing_scope` per claim (0312).
  const { data, error } = ctx.routingEnabled
    ? await admin.rpc("claim_routed_lead", { p_actor: ctx.userId, p_lead: leadId }).maybeSingle()
    : await admin
    .from("leads")
    .update({ claimed_by: ctx.userId, claimed_at: new Date().toISOString() })
    .eq("id", leadId)
    .or(`claimed_by.is.null,claimed_by.eq.${ctx.userId},claimed_at.lt.${cutoff}`)
    .select("id")
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) {
    // The claim failed because someone else holds a fresh one — name them so the
    // advisor sees exactly who's on it (not a generic "otro vendedor").
    const { data: held } = await admin
      .from("leads")
      .select("claimed_by")
      .eq("id", leadId)
      .maybeSingle();
    const holderId = (held as { claimed_by: string | null } | null)?.claimed_by ?? null;
    const who = holderId && holderId !== ctx.userId ? await resolveAgentName(holderId, admin) : null;
    return { error: who ? `${who} está atendiendo este lead.` : "Otro vendedor está atendiendo este lead." };
  }
  return { notice: "Lead tomado." };
}

/** Claim + critical drawer data in one browser round trip. The two server tasks
 * run concurrently; customer history and old WhatsApp sessions remain separate
 * progressive reads. */
export async function openLeadDrawer(
  leadId: string,
): Promise<{ lead: LeadRow; calls: LeadCallRow[] } | { error: string }> {
  const [claim, detail] = await Promise.all([claimLead(leadId), loadLeadDetail(leadId)]);
  if (claim.error) return { error: claim.error };
  return detail;
}

/**
 * Renueva la reserva propia mientras la ficha sigue abierta (ver
 * `CLAIM_HEARTBEAT_MS`). Solo si sigue siendo suya y está viva: si venció y
 * otra asesora lo tomó, NO se le quita — se le dice quién lo tiene.
 */
export async function renewLeadClaim(leadId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const cutoff = new Date(Date.now() - CLAIM_TTL_MINUTES * 60_000).toISOString();
  const { data, error } = await admin
    .from("leads")
    .update({ claimed_at: new Date().toISOString() })
    .eq("id", leadId)
    .eq("claimed_by", ctx.userId)
    .gt("claimed_at", cutoff)
    .select("id")
    .maybeSingle();
  if (error) return { error: error.message };
  if (data) return { notice: "Reserva renovada." };
  const { data: held, error: readError } = await admin
    .from("leads")
    .select("claimed_by, claimed_at")
    .eq("id", leadId)
    .maybeSingle();
  if (readError) return { error: "No se pudo comprobar la reserva del lead. Intenta nuevamente." };
  const h = held as { claimed_by: string | null; claimed_at: string | null } | null;
  if (h?.claimed_by === ctx.userId && isClaimActive(h.claimed_at)) return { notice: "Reserva vigente." };
  if (h?.claimed_by && h.claimed_by !== ctx.userId && isClaimActive(h.claimed_at)) {
    const who = await resolveAgentName(h.claimed_by, admin).catch(() => null);
    return { claimLost: true, error: `${who ?? "Otra asesora"} tomó este lead mientras lo tenías abierto. Coordina con ella antes de seguir.` };
  }
  return { claimLost: true, error: "Tu reserva de este lead venció. Vuelve a abrirlo para seguir." };
}

/** Release a claim (called when closing the drawer). Only releases your own. */
export async function releaseLead(leadId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso." };
  const admin = createAdminSupabase();
  await admin
    .from("leads")
    .update({ claimed_by: null, claimed_at: null })
    .eq("id", leadId)
    .eq("claimed_by", ctx.userId);
  return { notice: "Liberado." };
}

// ── Yape/Shalom advisor routing (v2) ──────────────────────────────────────────
// Each Yape is offered to ONE online advisor at a time (90s), escalating in an
// infinite loop until someone claims it. Offers are advanced lazily here on each
// poll (no cron). Cross-advisor reads use the service role; only the offered
// advisor ever sees a given Yape (others see nothing).

/** Advance the rotating offers for one store's active Yapes (lazy, on poll). */
async function reconcileYapeOffers(admin: SupabaseClient, storeId: string, nowMs: number): Promise<void> {
  const claimCutoff = new Date(nowMs - CLAIM_TTL_MINUTES * 60_000).toISOString();
  const { data } = await admin
    .from("leads")
    .select("id, claimed_by, claimed_at, yape_offered_to, yape_offered_at, yape_passed")
    .eq("store_id", storeId)
    .eq("status", "yape_por_verificar")
    .eq("has_order", false);
  const rows = (data as Array<Record<string, unknown>> | null) ?? [];
  if (!rows.length) return;
  const leads: RoutingLead[] = rows.map((r) => ({
    id: r.id as string,
    claimedBy:
      r.claimed_by && typeof r.claimed_at === "string" && r.claimed_at >= claimCutoff
        ? (r.claimed_by as string)
        : null,
    offeredTo: (r.yape_offered_to as string | null) ?? null,
    offeredAtMs: r.yape_offered_at ? new Date(r.yape_offered_at as string).getTime() : null,
    passed: Array.isArray(r.yape_passed) ? (r.yape_passed as string[]) : [],
  }));
  const advisors = await onlineVendedorasForStore(admin, storeId, nowMs);
  // Work blocks are read lazily and only for the leads that need them (0312):
  // reading every online advisor's whole queue on every poll of every tab was
  // the N+1 that saturated the database on 06-11-2026. Same answers: a single
  // lead is blocked exactly when the whole queue blocks it.
  const blockedFor = createBlockedLeadChecker(readRoutingForActor, [storeId]);
  const onlineIds = new Set(advisors.map((a) => a.id));
  const offeredBy = new Map<string, string[]>();
  for (const l of leads) {
    if (l.offeredTo && onlineIds.has(l.offeredTo)) offeredBy.set(l.offeredTo, [...(offeredBy.get(l.offeredTo) ?? []), l.id]);
  }
  const offeredBlocked = new Map(
    await mapBounded([...offeredBy], SCOPE_CONCURRENCY, async ([advisorId, ids]) => [advisorId, await blockedFor(advisorId, ids)] as const),
  );
  // Never offer a payment lead to somebody whose blocks exclude it. Expire an
  // old offer after a settings change so the eligible team need not wait 90 s.
  for (const l of leads) {
    if (l.offeredTo && offeredBlocked.get(l.offeredTo)?.has(l.id)) {
      await admin.from("leads").update({ yape_offered_at: null }).eq("id", l.id).eq("yape_offered_to", l.offeredTo);
      l.offeredTo = null; l.offeredAtMs = null;
    }
  }
  // Most polls every Yape is claimed or holds a fresh offer: nothing to plan,
  // so no candidate's blocks are read at all.
  const needing = leadsNeedingOffer(leads, nowMs);
  if (!needing.length || !advisors.length) return;
  const needingIds = needing.map((l) => l.id);
  const candidateBlocked = new Map(
    await mapBounded(advisors, SCOPE_CONCURRENCY, async (a) => [a.id, await blockedFor(a.id, needingIds)] as const),
  );
  const plans = planYapeOffers(leads, advisors, nowMs, (leadId, advisorId) => !candidateBlocked.get(advisorId)?.has(leadId));
  if (!plans.length) return;
  const offerCutoff = new Date(nowMs - OFFER_TTL_MS).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  for (const p of plans) {
    // Atomic: only (re)assign a free/expired offer, so two concurrent polls can't
    // double-assign (the loser's guard no longer matches).
    await admin
      .from("leads")
      .update({ yape_offered_to: p.offeredTo, yape_offered_at: nowIso, yape_passed: p.passed })
      .eq("id", p.leadId)
      .or(`yape_offered_at.is.null,yape_offered_at.lt.${offerCutoff}`);
  }
}

/**
 * Heartbeat + advance offers + return the Yapes currently offered to ME (fresh).
 * The caller's accessible stores come via RLS; reconciliation uses the service
 * role to see the whole advisor pool. Drives the advisor pop-up.
 */
export async function listYapeAlerts(): Promise<YapeAlert[]> {
  const ctx = await advisorAlertContext();
  if (!ctx) return [];
  return yapeAlertsFor(ctx.userId, ctx.stores.map((s) => s.id), Date.now());
}

/**
 * Los dos avisos flotantes en una sola lectura (owner, 02-12-2026: «se está
 * saturando el sistema»). El de Yapes y el de «Tu cliente respondió» se pedían
 * cada uno por su lado cada 15 s en cada pestaña visible: eran el 55 % de las
 * lecturas de Leads (42.000 al día) y cada una preguntaba por la sesión al
 * servidor de Auth. Ahora una sola vuelta trae los dos, con una sola sesión y
 * una sola lectura de tiendas. Lo que muestra cada aviso no cambia.
 *
 * Si una de las dos partes falla, esa viene en `null` y su aviso se queda con
 * lo que tenía, como cuando fallaba su lectura suelta.
 */
export async function listAdvisorAlerts(): Promise<AdvisorAlerts> {
  const ctx = await advisorAlertContext();
  if (!ctx) return { yape: [], callbacks: [], missedCalls: [] };
  const nowMs = Date.now();
  const [yape, callbacks, missedCalls] = await Promise.all([
    yapeAlertsFor(ctx.userId, ctx.stores.map((s) => s.id), nowMs).catch(() => null),
    ctx.stores.length ? callbackReturnsForUser(ctx.userId, ctx.stores, nowMs).catch(() => null) : Promise.resolve([]),
    ctx.stores.length ? missedCallAlertsFor(ctx.userId, ctx.stores.map((s) => s.id), nowMs).catch(() => null) : Promise.resolve([]),
  ]);
  return { yape, callbacks, missedCalls };
}

/**
 * «Te devolvió la llamada» (owner, 08-12-2026, lib/lead-callback.ts): los leads que esta asesora llamó, cuya clienta
 * devolvió la llamada a la central en las últimas `MISSED_CALL_ALERT_HOURS` horas sin que nadie contestara, y que
 * siguen en «Atender ahora» por eso. Usa el índice de `callback_at` (0372); sin la columna, nada.
 */
async function missedCallAlertsFor(userId: string, storeIds: string[], nowMs: number): Promise<MissedCallAlert[]> {
  const since = new Date(nowMs - MISSED_CALL_ALERT_HOURS * 3_600_000).toISOString();
  const { data, error } = await createAdminSupabase()
    .from("leads")
    .select("id,store_id,name,phone,wa_id,callback_at,callback_count,handoff_context")
    .in("store_id", storeIds)
    .gte("callback_at", since)
    .eq("callback_user_id", userId)
    .eq("needs_attention", true)
    .eq("handoff_reason", ANURA_MISSED_CALL_HANDOFF)
    .order("callback_at", { ascending: false })
    .limit(10);
  if (error || !data) return [];
  return (data as Record<string, unknown>[]).map((l) => ({
    id: l.id as string,
    storeId: l.store_id as string,
    name: (l.name as string | null) ?? null,
    phone: (l.phone as string | null) ?? (l.wa_id as string | null) ?? null,
    calledAt: l.callback_at as string,
    context: (l.handoff_context as string | null) ?? null,
    count: Number(l.callback_count ?? 1) || 1,
  }));
}

/**
 * Quién mira y sus tiendas, para los avisos. La sesión se valida con la firma
 * del token (`getCurrentUser`, la misma que la ruta de lecturas ya exigió), sin
 * otra vuelta al servidor de Auth; las tiendas salen con la sesión (RLS).
 */
async function advisorAlertContext(): Promise<{ userId: string; stores: { id: string; org_id: string }[] } | null> {
  const user = await getCurrentUser();
  if (!user) return null;
  const stores = await getAccessibleStores();
  return { userId: user.id, stores: stores.map((s) => ({ id: s.id, org_id: s.org_id })) };
}

/** Latido, rotación y los Yapes ofrecidos a esta asesora (antes, el cuerpo de `listYapeAlerts`). */
async function yapeAlertsFor(userId: string, storeIds: string[], nowMs: number): Promise<YapeAlert[]> {
  const user = { id: userId };
  const admin = createAdminSupabase();
  await admin.from("user_presence").upsert({ user_id: user.id, last_seen_at: new Date(nowMs).toISOString() });
  // One tab per store per YAPE_RECONCILE_MIN_MS advances the rotation; the
  // others only read what it offered (0312). Falls back to always reconciling.
  for (const sid of storeIds) if (await claimYapeReconcileTick(admin, sid)) await reconcileYapeOffers(admin, sid, nowMs);
  const offerCutoff = new Date(nowMs - OFFER_TTL_MS).toISOString();
  const claimCutoff = new Date(nowMs - CLAIM_TTL_MINUTES * 60_000).toISOString();
  const { data, error } = await admin
    .from("leads")
    .select("id, store_id, name, phone, cart_summary, handoff_context, last_inbound_at, last_interaction_at")
    .eq("yape_offered_to", user.id)
    .eq("status", "yape_por_verificar")
    .eq("has_order", false)
    .gte("yape_offered_at", offerCutoff)
    // Exclude one I (or anyone) already took, so it doesn't linger in the pop-up.
    .or(`claimed_by.is.null,claimed_at.lt.${claimCutoff}`)
    .order("yape_offered_at", { ascending: true })
    .limit(20);
  if (error || !data) return [];
  // Almost always empty: nothing to filter, so no `lead_routing_scope` (0312).
  if (!data.length) return [];
  const rows = data as Array<Record<string, unknown> & { id: string }>;
  // Only the offered rows (usually one) are checked, one by one, instead of the
  // advisor's whole queue on every 15 s poll. Same rows survive as filtering
  // by the whole-queue `blockedIds`.
  const blocked = await createBlockedLeadChecker(readRoutingForActor, storeIds)(user.id, rows.map((l) => l.id));
  const visible = rows.filter((l) => !!l.id && !blocked.has(l.id));
  return visible.map((l) => ({
    id: l.id as string,
    storeId: l.store_id as string,
    name: (l.name as string | null) ?? null,
    phone: l.phone as string,
    cartSummary: (l.cart_summary as string | null) ?? null,
    handoffContext: (l.handoff_context as string | null) ?? null,
    lastInboundAt: (l.last_inbound_at as string | null) ?? (l.last_interaction_at as string | null) ?? null,
  }));
}

/** "Ahora no": pass the offer to the next advisor immediately (adds me to passed). */
/**
 * «Tu cliente respondió» (0351): los leads cuya clienta escribió después de que
 * ESTA asesora agendó «Volver a llamar» y que siguen siendo solo suyos (10
 * minutos desde el mensaje). Lo lee el aviso flotante cada 15 s con la pestaña
 * visible. Solo lee: el apartado lo decide la base (`lead_routing_scope`).
 */
export async function listCallbackReturns(): Promise<CallbackReturn[]> {
  const ctx = await advisorAlertContext();
  if (!ctx || !ctx.stores.length) return [];
  return callbackReturnsForUser(ctx.userId, ctx.stores, Date.now());
}

/** «Tu cliente respondió» de esta asesora (antes, el cuerpo de `listCallbackReturns`). */
async function callbackReturnsForUser(userId: string, stores: { id: string; org_id: string }[], nowMs: number): Promise<CallbackReturn[]> {
  const user = { id: userId };
  const admin = createAdminSupabase();
  const since = new Date(nowMs - RETURN_HOLD_MINUTES * 60_000).toISOString();
  const { data: leadRows, error } = await admin
    .from("leads")
    .select("id,store_id,name,phone,wa_id,status,last_inbound_at,next_followup_at,claimed_by,claimed_at,appointment_holder,appointment_holder_for,appointment_holder_since")
    .in("store_id", stores.map((s) => s.id))
    .in("category", ["open", "hot"])
    .not("next_followup_at", "is", null)
    .gt("last_inbound_at", since)
    .lte("last_inbound_at", new Date(nowMs).toISOString())
    .limit(50);
  // Casi siempre vacío: entonces no se leen llamadas ni el reparto.
  if (error || !leadRows?.length) return [];
  const leads = (leadRows as Array<CallbackReturnLeadRow & { wa_id: string | null }>).map((l) => ({ ...l, phone: l.phone ?? l.wa_id }));
  const [{ data: callRows }, { data: routing }] = await Promise.all([
    admin
      .from("lead_calls")
      .select("id,lead_id,vendedora,occurred_at,next_followup_at")
      .in("lead_id", leads.map((l) => l.id))
      .eq("kind", "call")
      .not("vendedora", "is", null)
      .not("next_followup_at", "is", null),
    admin.from("lead_routing_settings").select("org_id").eq("enabled", true).in("org_id", [...new Set(stores.map((s) => s.org_id))]),
  ]);
  const routedOrgs = new Set(((routing as { org_id: string }[] | null) ?? []).map((r) => r.org_id));
  return callbackReturnsFor({
    userId: user.id,
    leads,
    calls: (callRows as CallbackReturnCallRow[] | null) ?? [],
    nowMs,
    routedStores: new Set(stores.filter((s) => routedOrgs.has(s.org_id)).map((s) => s.id)),
  });
}

export async function passYape(leadId: string): Promise<LeadActionState> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { error: "Sin sesión." };
  const admin = createAdminSupabase();
  const { data } = await admin
    .from("leads")
    .select("yape_passed")
    .eq("id", leadId)
    .eq("yape_offered_to", user.id)
    .maybeSingle();
  if (!data) return { notice: "Ya no estaba asignado a ti." };
  const prev = Array.isArray((data as { yape_passed?: unknown }).yape_passed)
    ? (data as { yape_passed: string[] }).yape_passed
    : [];
  const passed = prev.includes(user.id) ? prev : [...prev, user.id];
  await admin
    .from("leads")
    .update({ yape_offered_to: null, yape_offered_at: null, yape_passed: passed })
    .eq("id", leadId)
    .eq("yape_offered_to", user.id);
  return { notice: "Pasado." };
}

/** Admin override: assign a Yape directly to a vendedora (resets the lap). */
export async function assignYape(leadId: string, vendedoraId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  // Repartir leads es supervisar al equipo (MOM §16): Administración o Supervisión.
  const perms = await getMasterPermissions();
  if (!perms.can("team.manage") && !perms.can("reports.view")) {
    return { error: "Tu rol no permite asignar." };
  }
  const admin = createAdminSupabase();
  await admin
    .from("leads")
    .update({ yape_offered_to: vendedoraId, yape_offered_at: new Date().toISOString(), yape_passed: [] })
    .eq("id", leadId);
  return { notice: "Asignado." };
}

/** Vendedoras of a store (id + display name) for the admin "assign" dropdown.
 *  Returns [] for non-admins, so the UI self-gates. */
export async function listStoreVendedoras(storeId: string): Promise<{ id: string; name: string }[]> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return [];
  const perms = await getMasterPermissions();
  if (!perms.can("team.manage") && !perms.can("reports.view")) return [];
  const admin = createAdminSupabase();
  const { data: store } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
  const orgId = (store as { org_id?: string } | null)?.org_id;
  if (!orgId) return [];
  const { data: mem } = await admin
    .from("memberships")
    .select("user_id")
    .eq("org_id", orgId)
    .eq("role", "vendedora");
  const vendIds = new Set(((mem as { user_id: string }[] | null) ?? []).map((m) => m.user_id));
  const { data: acc } = await admin.from("user_store_access").select("user_id").eq("store_id", storeId);
  const ids = ((acc as { user_id: string }[] | null) ?? [])
    .map((a) => a.user_id)
    .filter((id) => vendIds.has(id));
  const names = await resolveAgentNames(ids, admin);
  return ids.map((id) => ({ id, name: names[id] ?? id.slice(0, 8) }));
}

/** Register a call: log it, apply the new status, set the next follow-up. */
export async function registerCall(
  _prev: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const startedAt = performance.now();
  let outcome = "exception";
  try {
    const result = await persistCall(formData);
    outcome = result.error ? "error" : "success";
    return result;
  } finally {
    // No lead ids, phone numbers or notes in performance telemetry.
    console.info(JSON.stringify({
      event: "leads.call.save", outcome,
      durationMs: Math.round(performance.now() - startedAt),
      commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "local",
    }));
  }
}

async function persistCall(formData: FormData): Promise<LeadActionState> {
  const leadId = String(formData.get("lead_id") ?? "");
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const status = String(formData.get("status") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim() || null;
  const followupRaw = String(formData.get("next_followup_at") ?? "").trim();
  let nextFollowup = followupRaw ? new Date(followupRaw).toISOString() : null;
  let autoFollowupLabel: string | null = null;

  if (status && !isValidStatus(status)) return { error: "Estado inválido." };

  const admin = createAdminSupabase();
  const nowIso = new Date().toISOString();

  // Don't let a manual disposition silently erase a real sale: if the lead is
  // already `won` with an ACTIVE order (not cancelled) — e.g. one placed
  // directly in Shopify, before the queue caught up — block a downgrade and
  // point the agent at the order instead of quietly losing it.
  if (status) {
    const { data: current } = await admin
      .from("leads")
      .select("category, has_order, order_id, next_followup_at")
      .eq("id", leadId)
      .maybeSingle();
    const lead = current as {
      category: string;
      has_order: boolean;
      order_id: string | null;
      next_followup_at: string | null;
    } | null;
    if (lead?.has_order && lead.order_id) {
      const { data: order } = await admin
        .from("orders")
        .select("name, cancelled_at")
        .eq("id", lead.order_id)
        .maybeSingle();
      const o = order as { name: string | null; cancelled_at: string | null } | null;
      const hasActiveOrder = !!o && !o.cancelled_at;
      if (!canDispositionLead({ currentCategory: lead.category, newStatus: status, hasActiveOrder })) {
        return {
          error: `Este lead ya tiene un pedido activo${o?.name ? ` (${o.name})` : ""}. Si el cliente canceló, anula el pedido en la tienda primero.`,
        };
      }
    }

    // "Casi cierra" / "Volver a llamar" sin fecha explícita: agenda automática
    // (hoy 18:00 si la llamada fue antes de las 16h locales; si no, mañana
    // 10:00) para que el lead reaparezca solo en la vista Seguimientos, suba
    // con atención al vencer y no lo toque el auto-archivado. Una fecha ya
    // agendada a futuro se respeta; la fecha del formulario siempre gana.
    const hasFutureFollowup = !!lead?.next_followup_at && lead.next_followup_at > nowIso;
    if (!nextFollowup && (AUTO_FOLLOWUP_STATUSES as readonly string[]).includes(status) && !hasFutureFollowup) {
      const { data: st } = await admin.from("stores").select("timezone").eq("id", ctx.storeId).maybeSingle();
      const tz = (st as { timezone: string | null } | null)?.timezone ?? "America/Lima";
      nextFollowup = defaultFollowupAt(nowIso, tz);
      autoFollowupLabel = new Intl.DateTimeFormat("es-PE", {
        weekday: "short",
        day: "numeric",
        month: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: tz,
      }).format(new Date(nextFollowup));
    }
  }

  const callPayload = {
    lead_id: leadId,
    store_id: ctx.storeId,
    vendedora: ctx.userId,
    kind: "call",
    new_status: status || null,
    note,
    next_followup_at: nextFollowup,
  };

  const patch: Record<string, unknown> = { last_interaction_at: nowIso };
  if (status) {
    patch.status = status;
    patch.category = categoryOf(status);
    patch.needs_attention = false;
  }
  if (nextFollowup) patch.next_followup_at = nextFollowup;
  // The log and lead update are independent writes. Performing them together
  // removes one database round trip from every saved call.
  const [callRes, leadRes] = await Promise.all([
    admin
      .from("lead_calls")
      .insert(callPayload)
      .select("id,lead_id,store_id,vendedora,kind,new_status,note,next_followup_at,occurred_at")
      .single(),
    admin.from("leads").update(patch).eq("id", leadId),
  ]);
  if (callRes.error) return { error: `No se pudo registrar la llamada: ${callRes.error.message}` };
  if (leadRes.error) return { error: `La llamada se registró, pero no se pudo actualizar el lead: ${leadRes.error.message}` };

  // The insert trigger consumes a pending retry and counts the saved call.
  // Read its confirmed result, never guess the attempt number in the browser.
  const { data: attempts, error: attemptsError } = await admin.from("leads")
    .select("call_queue_ready,call_attempt_count,next_followup_at")
    .eq("id", leadId).eq("store_id", ctx.storeId).maybeSingle();
  patch.call_queue_ready = false;
  if (!attemptsError && attempts) Object.assign(patch, attempts);

  // Return the confirmed write only. Revalidation would render and serialize
  // the entire queue before the action response can finish.
  const savedCall = { ...(callRes.data as LeadCallRow), vendedora_name: "Tú" };
  return {
    notice: status
      ? `Llamada registrada · ${labelOf(status)}${autoFollowupLabel ? ` · seguimiento ${autoFollowupLabel}` : ""}`
      : "Llamada registrada.",
    savedCall,
    leadPatch: patch,
  };
}

/**
 * Saca un handoff de la cola "Atender ahora" sin registrar una disposición:
 * apaga `needs_attention` (el único filtro de la cola además de handoff_at +
 * frescura) y deja una nota en el timeline. NO cambia status/category — el lead
 * sigue donde estaba, solo deja de ser urgente. Se usa para handoffs que no
 * llevan a nada (spam, ya respondió el cliente, consulta boba). En la Fase 2,
 * este mismo botón además devolverá la conversación al bot vía la API de Kapso.
 */
export async function resolveHandoff(leadId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const admin = createAdminSupabase();
  // Apagamos needs_attention Y limpiamos handoff_at: el lead sale de "Atender
  // ahora" de forma PERMANENTE. Si solo apagáramos needs_attention, un cron que
  // lo vuelva a marcar por otro motivo (un seguimiento vencido en
  // flagOverdueFollowups, una ola de carrito) dentro de la ventana de 24h lo
  // haría reaparecer aunque ya lo resolviste. handoff_at solo lo usa esta faceta
  // (y el expirador), no las métricas, así que limpiarlo es seguro. Un handoff
  // NUEVO del bot vuelve a poblar handoff_at y reaparece, que es lo correcto.
  const patch = { needs_attention: false, handoff_at: null };
  const [leadRes] = await Promise.all([
    admin.from("leads").update(patch).eq("id", leadId),
    admin.from("lead_calls").insert({
      lead_id: leadId,
      store_id: ctx.storeId,
      vendedora: ctx.userId,
      kind: "system",
      note: "✅ Handoff resuelto (sacado de Atender ahora)",
    }),
  ]);
  if (leadRes.error) return { error: `No se pudo resolver: ${leadRes.error.message}` };

  revalidateAfterResponse("/dashboard/leads");
  return { notice: "Handoff resuelto ✓", leadPatch: patch };
}

/**
 * Confirm a lead as won when it already carries an ACTIVE order but wasn't
 * auto-marked (the bot/Shopify order was linked with win=false because a later
 * call disposition took precedence — see linkOrderToLead). Only flips
 * category→won when the backing order is real and not cancelled, so it can't
 * fake a win on an order-less lead. Idempotent. The order itself already counts
 * the sale, so this is pure re-categorization (logged, not a new sale).
 */
export async function confirmLeadWon(leadId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();

  const { data: current } = await admin
    .from("leads")
    .select("category, has_order, order_id")
    .eq("id", leadId)
    .maybeSingle();
  const lead = current as { category: string; has_order: boolean; order_id: string | null } | null;
  if (!lead) return { error: "Lead no encontrado." };
  if (lead.category === "won") return { notice: "El lead ya está marcado como ganado." };
  if (!lead.has_order || !lead.order_id) {
    return { error: "Este lead no tiene un pedido activo para marcar como ganado." };
  }
  const { data: order } = await admin
    .from("orders")
    .select("name, cancelled_at")
    .eq("id", lead.order_id)
    .maybeSingle();
  const o = order as { name: string | null; cancelled_at: string | null } | null;
  if (!o || o.cancelled_at) {
    return { error: "El pedido vinculado está cancelado o no existe. No se puede marcar como ganado." };
  }

  const nowIso = new Date().toISOString();
  const patch = {
    status: "ya_tiene_pedido",
    category: "won",
    needs_attention: false,
    last_interaction_at: nowIso,
  };
  await admin.from("leads").update(patch).eq("id", leadId);
  await admin.from("lead_calls").insert({
    lead_id: leadId,
    store_id: ctx.storeId,
    vendedora: ctx.userId,
    kind: "call",
    new_status: "ya_tiene_pedido",
    note: `Confirmado como ganado — ya tiene pedido${o.name ? ` (${o.name})` : ""}.`,
  });

  revalidateAfterResponse("/dashboard/leads");
  return { notice: `Marcado como ganado${o.name ? ` · ${o.name}` : ""}.`, leadPatch: patch };
}

/**
 * Close a sale by phone (contraentrega / COD). Records a lightweight manual
 * order, marks the lead as Ganado and credits the advisor — so a sale closed on
 * a call counts in revenue, COD totals and productividad just like a bot order.
 *
 * The order is a real `orders` row tagged `kapso` (so recompute_daily_rollups
 * counts it) + `venta_manual` (so it's identifiable), with a synthetic
 * `shopify_order_id` ("manual-…") that never collides with or is touched by the
 * Shopify sync (which only upserts by numeric id). COD ⇒ financial_status
 * 'pending'. Day rollups are recomputed inline so the dashboard updates now.
 */
export async function closeSale(
  leadId: string,
  input: { amount: number; products?: string; district?: string },
): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return { error: "Ingresa un monto válido (mayor a 0)." };
  if (amount > 1_000_000) return { error: "Monto demasiado alto." };

  const admin = createAdminSupabase();
  const { data: lead } = await admin
    .from("leads")
    .select("phone, kapso_conversation_id, has_order")
    .eq("id", leadId)
    .maybeSingle();
  if (!lead) return { error: "Lead no encontrado." };
  const l = lead as { phone: string | null; kapso_conversation_id: string | null; has_order: boolean };
  if (l.has_order) return { error: "Este lead ya tiene un pedido registrado." };

  // Solo en una tienda que crea sus pedidos en Shopify (MOM §38.12, «Los
  // carritos»): en una que ya los crea en WooCommerce, esta venta solo de Kapta
  // no sería un pedido de la tienda. Si la tienda no se pudo leer, no se adivina.
  const plataforma = await loadStoreOrderPlatform(admin, ctx.storeId);
  if (!plataforma.ok) return { error: plataforma.error };
  if (plataforma.platform !== "shopify") return { error: LOCAL_SALE_IN_WOO_STORE };

  const { data: store } = await admin
    .from("stores")
    .select("currency")
    .eq("id", ctx.storeId)
    .maybeSingle();
  const currency = (store as { currency: string } | null)?.currency ?? "PEN";

  const products = (input.products ?? "").trim();
  const district = (input.district ?? "").trim();
  const nowIso = new Date().toISOString();
  const syntheticId = `manual-${crypto.randomUUID()}`;

  // 1) Manual COD order. Tagged `kapso` so it counts in the rollups; `venta_manual`
  //    so it can be told apart from bot/Shopify orders.
  const { data: order, error: orderErr } = await admin
    .from("orders")
    .insert({
      store_id: ctx.storeId,
      shopify_order_id: syntheticId,
      name: `LLAM-${syntheticId.slice(7, 13).toUpperCase()}`,
      created_at: nowIso,
      processed_at: nowIso,
      total_amount: amount,
      total_refunded: 0,
      currency,
      financial_status: "pending", // contraentrega = pago pendiente
      cancelled_at: null,
      customer_phone: l.phone,
      tags: ["kapso", "venta_manual"],
      promo_applied: false,
      stock_por_validar: false,
      shipping_mode: "cod",
      line_items: [{ title: products || "Venta por llamada", quantity: 1, price: amount }],
      kapso_conversation_id: l.kapso_conversation_id ?? null,
    })
    .select("id")
    .maybeSingle();
  if (orderErr || !order) {
    return { error: `No se pudo registrar la venta: ${orderErr?.message ?? "error desconocido"}` };
  }

  // 2) Mark the lead won + link the order (sticky).
  await admin
    .from("leads")
    .update({
      has_order: true,
      order_id: (order as { id: string }).id,
      status: "pedido_generado",
      category: "won",
      needs_attention: false,
      last_interaction_at: nowIso,
    })
    .eq("id", leadId);

  // 3) Log the sale in the lead history — this is what credits the advisor in
  //    Productividad (last caller of a won lead, with the order's net).
  const noteParts = [`Venta cerrada por llamada · ${currency} ${amount.toFixed(2)} · contraentrega (pago pendiente)`];
  if (products) noteParts.push(`Productos: ${products}`);
  if (district) noteParts.push(`Distrito: ${district}`);
  await admin.from("lead_calls").insert({
    lead_id: leadId,
    store_id: ctx.storeId,
    vendedora: ctx.userId,
    kind: "sale",
    new_status: "pedido_generado",
    note: noteParts.join(" · "),
  });
  // Y fija a quién es la venta. La línea de arriba es el historial del lead; esta
  // es la atribución, y no la puede mover ningún toque posterior.
  await recordOrderSale(admin, {
    orderId: (order as { id: string }).id,
    storeId: ctx.storeId,
    vendedora: ctx.userId,
    leadId,
    occurredAt: nowIso,
  });

  // 4) Recompute the day's rollups so revenue / COD / AOV reflect the sale now
  //    (otherwise it would only appear on the next 15-min cron).
  try {
    await recomputeRollupsForLocalDay(admin, ctx.storeId, nowIso);
  } catch {
    /* non-fatal: the next sync's rollup recompute will pick it up */
  }

  revalidatePath("/dashboard/leads");
  revalidatePath("/dashboard");
  return { notice: `Venta registrada ✓ · ${currency} ${amount.toFixed(2)} (contraentrega)` };
}

/**
 * Recover an abandoned cart: complete its Shopify draft order (→ a real COD
 * order with payment pending), then mark the lead won + credit the advisor,
 * exactly like closeSale. Requires the store's Shopify token to have
 * write_draft_orders; without it we return a clear, actionable error.
 */
export async function recoverCart(leadId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const admin = createAdminSupabase();
  const { data: lead } = await admin
    .from("leads")
    .select("phone, draft_order_gid, draft_order_name, cart_value, cart_summary, district, province, region, has_order")
    .eq("id", leadId)
    .maybeSingle();
  if (!lead) return { error: "Lead no encontrado." };
  const l = lead as {
    phone: string | null;
    draft_order_gid: string | null;
    draft_order_name: string | null;
    cart_value: number | null;
    cart_summary: string | null;
    district: string | null;
    province: string | null;
    region: string | null;
    has_order: boolean;
  };
  if (l.has_order) return { error: "Este lead ya tiene un pedido registrado." };
  if (!l.draft_order_gid) return { error: "Este lead no tiene un carrito (borrador) de Shopify." };

  // Completar el borrador crea el pedido en Shopify: solo en una tienda que crea
  // sus pedidos allí (MOM §38.12, «Los carritos»). En una que ya los crea en
  // WooCommerce, el carrito se vende con «Generar pedido». Si la tienda no se
  // pudo leer, no se adivina.
  const plataforma = await loadStoreOrderPlatform(admin, ctx.storeId);
  if (!plataforma.ok) return { error: plataforma.error };
  if (plataforma.platform !== "shopify") return { error: SHOPIFY_CART_IN_WOO_STORE };

  const creds = await getStoreCreds(ctx.storeId);
  if (!creds?.shopify_token) return { error: "La tienda no tiene Shopify configurado." };

  // La lista de pago adelantado (MOM §41): completar el borrador crea un pedido
  // contra entrega, así que se frena igual que «Generar pedido». Falla abierto.
  const prepayBlock = await generateOrderPrepayBlock(admin, ctx.storeId, [l.phone], await addressCoverage(admin, ctx.storeId, l));
  if (prepayBlock) return { error: prepayBlock };

  // 1) Complete the draft in Shopify (COD ⇒ payment pending). Tolerate "already
  //    completed" (someone closed it in Shopify) → just mark the lead won.
  let completed: Awaited<ReturnType<typeof completeDraftOrder>>;
  try {
    completed = await completeDraftOrder({
      domain: creds.shopify_domain,
      token: creds.shopify_token,
      draftGid: l.draft_order_gid,
      paymentPending: true,
    });
  } catch (e: any) {
    const msg = String(e?.message ?? e).toLowerCase();
    if (/already.*complet|complet.*already|has already|is complete/.test(msg)) {
      // Como en generateOrder: el pedido REAL del borrador, no una fila inventada.
      const real = await getDraftOrderOrder({ domain: creds.shopify_domain, token: creds.shopify_token, gid: l.draft_order_gid }).catch(() => null);
      completed = { orderGid: real?.orderGid ?? null, orderName: real?.orderName ?? null, status: "completed" };
    } else if (/write_draft_orders|access denied|not authorized|access scope|require/.test(msg)) {
      return { error: "Falta el permiso de escritura en Shopify (write_draft_orders). Re-autoriza la tienda en Ajustes." };
    } else {
      return { error: `No se pudo generar el pedido en Shopify: ${e?.message ?? "error desconocido"}` };
    }
  }

  // 2) Pull the draft's amount/products/phone for the order row.
  const { data: draft } = await admin
    .from("draft_orders")
    .select("total_amount, currency, customer_phone, line_items")
    .eq("store_id", ctx.storeId)
    .eq("draft_order_gid", l.draft_order_gid)
    .maybeSingle();
  const d = (draft as {
    total_amount: number | null;
    currency: string | null;
    customer_phone: string | null;
    line_items: unknown;
  } | null) ?? null;
  const amount = Math.round(Number(d?.total_amount ?? l.cart_value ?? 0) * 100) / 100;
  const currency = d?.currency ?? creds.currency ?? "PEN";
  const phone = d?.customer_phone ?? l.phone ?? null;
  const lineItems =
    Array.isArray(d?.line_items) && d.line_items.length
      ? (d.line_items as unknown[])
      : [{ title: l.cart_summary || "Carrito recuperado", quantity: 1, price: amount }];
  const nowIso = new Date().toISOString();

  // 3) La fila local del pedido, SOLO si el webhook no la trajo ya, y con las
  //    etiquetas que tiene en Shopify (MOM §17.3): una etiqueta local la borra la
  //    siguiente sincronización, y pisar la fila real le quitaba fecha y
  //    productos. Quién cerró lo decide `order_sales`, más abajo.
  const realOrderId = completed.orderGid ? extractNumericId(completed.orderGid) : null;
  const shopifyOrderId = realOrderId || `draft-${extractNumericId(l.draft_order_gid)}`;
  const { id: recoveredOrderId, error: orderErr } = await insertOrderIfAbsent(admin, {
    store_id: ctx.storeId,
    shopify_order_id: shopifyOrderId,
    name: completed.orderName ?? l.draft_order_name ?? `REC-${shopifyOrderId.slice(-6).toUpperCase()}`,
    created_at: nowIso,
    processed_at: nowIso,
    total_amount: amount,
    total_refunded: 0,
    currency,
    financial_status: "pending",
    cancelled_at: null,
    customer_phone: phone,
    tags: [],
    promo_applied: false,
    stock_por_validar: false,
    shipping_mode: "cod",
    line_items: lineItems,
    kapso_conversation_id: null,
  });
  if (orderErr || !recoveredOrderId) {
    return {
      error: `Pedido generado en Shopify, pero no se pudo registrar localmente: ${orderErr ?? "error"}`,
    };
  }
  const order = { id: recoveredOrderId };

  // 4) Mark the lead won + link the order; reflect the draft as completed.
  await admin
    .from("leads")
    .update({
      has_order: true,
      order_id: (order as { id: string }).id,
      status: "pedido_generado",
      category: "won",
      needs_attention: false,
      draft_order_status: "completed",
      last_interaction_at: nowIso,
    })
    .eq("id", leadId);
  await admin
    .from("draft_orders")
    .update({ status: "completed", completed_at: nowIso, order_gid: completed.orderGid })
    .eq("store_id", ctx.storeId)
    .eq("draft_order_gid", l.draft_order_gid);

  // 5) Log the recovery — credits the advisor in Productividad (like closeSale).
  const noteParts = [`Carrito recuperado · pedido generado en Shopify · ${currency} ${amount.toFixed(2)} · contraentrega`];
  if (l.cart_summary) noteParts.push(`Productos: ${l.cart_summary}`);
  if (l.district) noteParts.push(`Distrito: ${l.district}`);
  await admin.from("lead_calls").insert({
    lead_id: leadId,
    store_id: ctx.storeId,
    vendedora: ctx.userId,
    kind: "sale",
    new_status: "pedido_generado",
    note: noteParts.join(" · "),
  });
  await recordOrderSale(admin, {
    orderId: (order as { id: string }).id,
    storeId: ctx.storeId,
    vendedora: ctx.userId,
    leadId,
    occurredAt: nowIso,
  });

  // 6) Recompute the day's rollups so revenue / COD reflect the recovery now.
  try {
    await recomputeRollupsForLocalDay(admin, ctx.storeId, nowIso);
  } catch {
    /* non-fatal: the next sync's rollup recompute will pick it up */
  }

  revalidatePath("/dashboard/leads");
  revalidatePath("/dashboard");
  return { notice: `Pedido generado ✓ · ${currency} ${amount.toFixed(2)} (contraentrega)` };
}

const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Is the lead's WhatsApp 24h session window open? (i.e. the customer sent a
 * message within the last 24h, so we may reply with free text). Reads the last
 * inbound message time live from Kapso.
 */
export async function getLeadWindow(
  leadId: string,
  conversationId?: string,
): Promise<{ open: boolean; lastInboundAt: string | null; reason?: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { open: false, lastInboundAt: null, reason: "Sin acceso." };
  // Per-conversation window: a multi-number lead has its own 24h window per number,
  // so honour the active thread's conversation when given.
  const convId = conversationId ?? ctx.kapsoConversationId;
  if (!convId) return { open: false, lastInboundAt: null, reason: "Sin conversación de WhatsApp." };
  const creds = await getStoreCreds(ctx.storeId);
  if (!creds?.kapso_api_key) return { open: false, lastInboundAt: null, reason: "Tienda sin Kapso configurado." };
  const lastMs = await fetchLastInboundAt({ apiKey: creds.kapso_api_key }, convId);
  if (lastMs == null) return { open: false, lastInboundAt: null, reason: "El cliente aún no ha escrito." };
  return { open: Date.now() - lastMs < WINDOW_MS, lastInboundAt: new Date(lastMs).toISOString() };
}

/** One message of the live WhatsApp transcript shown in the drawer. `mediaUrl`
 *  is the Kapso stored URL — it must be loaded through `/api/leads/[id]/media`
 *  (the authenticated proxy), never put in an <img> src directly. */
export interface LeadConversationMessage {
  id: string | null;
  direction: "inbound" | "outbound";
  at: string; // ISO timestamp
  text: string;
  mediaKind: "image" | "audio" | "video" | "document" | "sticker" | null;
  mediaUrl: string | null;
  status: string | null; // WhatsApp delivery status (sent/delivered/read/failed)
  outboxId?: string;
  retryable?: boolean;
  error?: string | null;
}

/** One WhatsApp thread for a lead: the customer wrote to this business number.
 *  A lead can have several (one per connected Kapso number). */
export interface LeadThread {
  conversationId: string;
  phoneNumberId: string | null;
  label: string; // friendly number name (e.g. "Aurela")
  displayPhone: string | null; // e.g. "+51 917 173 327"
  lastActiveAt: string | null;
}

export interface LeadConversation {
  messages: LeadConversationMessage[];
  threads: LeadThread[]; // all conversations for this phone (drives the number selector)
  threadsUnchanged?: boolean; // transcript-only response; retain this thread's selector
  activeConversationId: string | null;
  activePhoneNumberId: string | null; // the number to reply FROM for the active thread
  reason?: string; // set (with messages: []) when the transcript can't be shown
}

function toLeadConversationMessages(parsed: ConversationMessage[]): LeadConversationMessage[] {
  return parsed.map((m) => {
    // El texto que Kapso pone a un archivo («Image attached (…) URL: …») no se
    // muestra bajo la foto: solo el pie que escribió la persona (14-12-2026).
    const attached = kapsoAttachmentText(m.text);
    const mediaKind = m.mediaKind ?? attached?.kind ?? null;
    return {
      id: m.id,
      direction: m.dir,
      at: new Date(m.t).toISOString(),
      text: attached && mediaKind ? attached.caption : m.text,
      mediaKind,
      mediaUrl: m.mediaUrl ?? (mediaKind && kapsoBlobUrl(attached?.url) ? attached!.url : null),
      status: m.status,
    };
  });
}

/** Webhooks are the primary lifecycle signal. Transcript polling also repairs
 * missed/out-of-order webhooks in the background without delaying chat paint. */
function reconcileTranscriptStatuses(storeId: string, messages: LeadConversationMessage[]): void {
  const events = messages.flatMap((message) => {
    const status = normalizeWhatsappStatus(message.status);
    if (message.direction !== "outbound" || !message.id || !status) return [];
    return [{
      providerMessageId: message.id,
      status,
      at: message.at,
      errorCode: null,
      errorMessage: null,
    }];
  });
  if (!events.length) return;
  after(async () => {
    try {
      await applyWhatsappStatusEvents(createAdminSupabase(), storeId, events);
    } catch {
      // Best-effort repair; the next webhook/poll will retry.
    }
  });
}

/**
 * Load a lead's WhatsApp conversation (text + media) from Kapso. Also returns the
 * list of THREADS — one per connected number the customer wrote to — so the drawer
 * can show a selector when there's more than one (a customer who messaged both of
 * the store's numbers). `conversationId` picks which thread to read (validated to
 * belong to this lead's phone); otherwise the stored or most-recent one is used.
 * The active number's session-conversations are MERGED so the full history shows,
 * not just the newest session. Requested with `fields=kapso(default)` for stable
 * media URLs. RLS-authorized.
 */
export async function loadLeadConversation(
  leadId: string,
  conversationId?: string,
  includeOlder = true,
  refreshActiveOnly = false,
): Promise<LeadConversation> {
  return measureLeadRead("chat", refreshActiveOnly && !includeOlder ? "active_poll" : conversationId ? "selected_thread" : includeOlder ? "history" : "first_paint",
    (timing) => loadLeadConversationTimed(leadId, conversationId, includeOlder, refreshActiveOnly, timing));
}

async function loadLeadConversationTimed(
  leadId: string, conversationId: string | undefined, includeOlder: boolean, refreshActiveOnly: boolean, timing: LeadReadTiming,
): Promise<LeadConversation> {
  const empty = (reason?: string): LeadConversation => ({
    messages: [],
    threads: [],
    activeConversationId: null,
    activePhoneNumberId: null,
    reason,
  });
  // La ficha abierta que se relee sola recuerda el permiso y las credenciales
  // 30 segundos; abrirla o cambiar de conversación pregunta siempre.
  const live = refreshActiveOnly && !includeOlder;
  const ctx = await timing.time("authorize", () => (live ? authorizeOpenLead(leadId) : authorizeLead(leadId)));
  if (!ctx) return empty("Sin acceso a este lead.");
  const outboxPromise = timing.time("db.outbox", () => listLeadWhatsappOutbox(createAdminSupabase(), ctx.storeId, leadId)).catch(() => []);

  const creds = await timing.time("db.credentials", () => (live ? getRecentStoreCreds(ctx.storeId) : getStoreCreds(ctx.storeId)));
  const lead = {
    kapso_conversation_id: ctx.kapsoConversationId,
    phone: ctx.phone,
    wa_phone_number_id: ctx.waPhoneNumberId,
  };
  if (!creds?.kapso_api_key) return empty("La tienda no tiene Kapso configurado.");
  const apiKey = creds.kapso_api_key;
  const fetchImpl = timing.fetch("kapso");

  // The transcript is the slow part the user waits on. Fetch it for the best-known
  // conversation id CONCURRENTLY with the conversation list (which only drives the
  // multi-number selector) instead of strictly after it — that halves the Kapso
  // round-trip latency on open. Capped to 2 pages (200 msgs) for a fast first paint.
  const storedId = (conversationId && conversationId.trim()) || lead?.kapso_conversation_id || null;

  // Common first-paint path: the lead already carries its active conversation
  // id. Show that session immediately instead of waiting for Kapso's slower
  // phone-wide conversation discovery and the WhatsApp-number labels. The client
  // requests the full multi-session context silently right after this response.
  // An explicit id is trusted only when it matches the RLS-authorized lead's
  // stored conversation. Other numbers/ids still go through phone discovery.
  const knownActivePoll = refreshActiveOnly && conversationId === lead.kapso_conversation_id;
  if (!includeOlder && storedId && (!conversationId || knownActivePoll)) {
    try {
      const activeMsgs = await timing.time("kapso.transcript", () => fetchConversationTranscript({ apiKey, fetchImpl }, storedId, knownActivePoll ? 2 : 1));
      const providerMessages = toLeadConversationMessages(activeMsgs);
      reconcileTranscriptStatuses(ctx.storeId, providerMessages);
      const messages = mergeTranscriptWithOutbox(
        providerMessages,
        await outboxPromise,
        lead?.wa_phone_number_id ?? null,
      );
      return {
        messages,
        threads: [],
        threadsUnchanged: true,
        activeConversationId: storedId,
        activePhoneNumberId: lead?.wa_phone_number_id ?? null,
        reason: messages.length ? undefined : "Sin mensajes en esta conversación todavía.",
      };
    } catch {
      const messages = mergeTranscriptWithOutbox(
        [],
        await outboxPromise,
        lead?.wa_phone_number_id ?? null,
      );
      return {
        messages,
        threads: [],
        threadsUnchanged: true,
        activeConversationId: storedId,
        activePhoneNumberId: lead?.wa_phone_number_id ?? null,
        reason: messages.length ? undefined : "No se pudo cargar la conversación de WhatsApp.",
      };
    }
  }

  const [convs, storedTranscript] = await Promise.all([
    lead?.phone ? timing.time("kapso.discovery", () => listConversationsByPhone({ apiKey, fetchImpl }, lead.phone!)) : Promise.resolve([]),
    storedId ? timing.time("kapso.transcript", () => fetchConversationTranscript({ apiKey, fetchImpl }, storedId, 2)).catch(() => null) : Promise.resolve(null),
  ]);
  const labels = await timing.time("db.labels", () => getWaNumbers(convs.map((c) => (c.phone_number_id as string | null) ?? null)));
  const threadsRaw: LeadThread[] = convs.map((c) => {
    const pnid = (c.phone_number_id as string | null) ?? null;
    const wn = pnid ? labels[pnid] : null;
    return {
      conversationId: String(c.id),
      phoneNumberId: pnid,
      label: wn?.name || wn?.displayPhone || pnid || "WhatsApp",
      displayPhone: wn?.displayPhone ?? null,
      lastActiveAt:
        (c.last_active_at as string | null) ?? (c.kapso?.last_message_timestamp as string | null) ?? null,
    };
  });
  // Un tab por NÚMERO: varias conversaciones de Kapso en el mismo phone_number_id
  // se colapsan en una sola (la más reciente). El selector solo aparece si el
  // cliente escribió de verdad a más de un número.
  const byNumber = new Map<string, LeadThread>();
  for (const t of threadsRaw) {
    const key = t.phoneNumberId ?? "__none__";
    const prev = byNumber.get(key);
    if (!prev || (t.lastActiveAt ?? "") > (prev.lastActiveAt ?? "")) byNumber.set(key, t);
  }
  const threads = [...byNumber.values()].sort((a, b) =>
    (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""),
  );
  const pnidOfConv = new Map(threadsRaw.map((t) => [t.conversationId, t.phoneNumberId ?? "__none__"]));

  // Resolve the active NUMBER → its representative (newest) conversation:
  //   explicit param → stored conv's number → lead's number → most recent number.
  let activeKey: string | null = null;
  if (conversationId && pnidOfConv.has(conversationId)) activeKey = pnidOfConv.get(conversationId)!;
  else if (lead?.kapso_conversation_id && pnidOfConv.has(lead.kapso_conversation_id))
    activeKey = pnidOfConv.get(lead.kapso_conversation_id)!;
  else if (lead?.wa_phone_number_id && byNumber.has(lead.wa_phone_number_id))
    activeKey = lead.wa_phone_number_id;
  else if (threads[0]) activeKey = threads[0].phoneNumberId ?? "__none__";
  let activeId: string | null = activeKey ? (byNumber.get(activeKey)?.conversationId ?? null) : null;
  if (!activeId) activeId = lead?.kapso_conversation_id ?? null;
  if (!activeId) return empty("Este lead no tiene conversación de WhatsApp todavía.");

  const activeThread = threads.find((t) => t.conversationId === activeId) ?? null;
  const activePhoneNumberId = activeThread?.phoneNumberId ?? lead?.wa_phone_number_id ?? null;

  // Kapso splits a contact's chat into session-window "conversations" (each its
  // own id). The drawer wants the FULL history for the active number, so gather
  // ALL its conversation ids (newest-first, bounded) and merge their transcripts —
  // otherwise only the newest session shows and older messages look truncated.
  const activeConvIds = threadsRaw
    .filter((t) => (t.phoneNumberId ?? "__none__") === activeKey)
    .sort((a, b) => (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""))
    .map((t) => t.conversationId);
  const idsToFetch = drawerConversationIds(activeId, activeConvIds, includeOlder);
  const olderIds = idsToFetch.filter((id) => id !== activeId);

  // The active (newest) conversation is the primary read — a failure there is a
  // real error. Older sessions are best-effort (a failing one is just skipped),
  // and we reuse the transcript prefetched in parallel above wherever it matches.
  let activeMsgs: ConversationMessage[];
  try {
    activeMsgs =
      activeId === storedId && storedTranscript
        ? storedTranscript
        : await timing.time("kapso.transcript", () => fetchConversationTranscript({ apiKey, fetchImpl }, activeId!, 2));
  } catch {
    const messages = mergeTranscriptWithOutbox([], await outboxPromise, activePhoneNumberId);
    return {
      messages,
      threads,
      activeConversationId: activeId,
      activePhoneNumberId,
      reason: messages.length ? undefined : "No se pudo cargar la conversación de WhatsApp.",
    };
  }
  // Sesiones VIEJAS: 1 página (100 msgs) en vez de 2. Una ventana de sesión rara
  // vez pasa de 100 mensajes, y así se puede cubrir el doble de sesiones sin
  // sumar requests — la sesión ACTIVA sigue leyendo 2 páginas, que es donde de
  // verdad se acumulan los mensajes.
  const olderMsgs = await Promise.all(
    olderIds.map((id) =>
      id === storedId && storedTranscript
        ? Promise.resolve(storedTranscript)
        : timing.time("kapso.older", () => fetchConversationTranscript({ apiKey, fetchImpl }, id, 1)).catch(() => [] as ConversationMessage[]),
    ),
  );
  const parsed = mergeTranscripts([activeMsgs, ...olderMsgs]);
  const providerMessages = toLeadConversationMessages(parsed ?? []);
  reconcileTranscriptStatuses(ctx.storeId, providerMessages);
  const messages = mergeTranscriptWithOutbox(
    providerMessages,
    await outboxPromise,
    activePhoneNumberId,
  );
  return {
    messages,
    threads,
    activeConversationId: activeId,
    activePhoneNumberId,
    reason: messages.length ? undefined : "Sin mensajes en esta conversación todavía.",
  };
}

/**
 * Send a free-text WhatsApp message to the lead. Only works inside the 24h
 * session window; outside it WhatsApp rejects the send and we say so. The sent
 * message is logged to the lead history (kind="message").
 */
export async function sendLeadMessage(
  leadId: string,
  text: string,
  phoneNumberId?: string,
  clientToken?: string,
  retryOf?: string,
): Promise<LeadActionState> {
  const body = text.trim();
  if (!body) return { error: "Escribe un mensaje." };
  if (body.length > 4000) return { error: "Mensaje demasiado largo (máx. 4000 caracteres)." };
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const admin = createAdminSupabase();
  const phone = ctx.phone;
  if (!phone) return { error: "El lead no tiene teléfono." };

  const creds = await getStoreCreds(ctx.storeId, admin);
  // Reply FROM the active thread's number (multi-number leads); fall back to the store's.
  const pnId = (phoneNumberId && phoneNumberId.trim()) || creds?.whatsapp_phone_number_id;
  if (!creds?.kapso_api_key || !pnId) {
    return { error: "La tienda no tiene WhatsApp/Kapso configurado." };
  }

  const token = (clientToken ?? randomUUID()).trim();
  if (!token || token.length > 100) return { error: "Identificador de envío inválido." };
  if (retryOf) {
    const { data: previous } = await admin
      .from("whatsapp_outbox")
      .select("body,phone_number_id,status,retryable")
      .eq("id", retryOf)
      .eq("lead_id", leadId)
      .eq("store_id", ctx.storeId)
      .maybeSingle();
    if (
      !previous ||
      previous.status !== "failed" ||
      previous.retryable !== true ||
      previous.body !== body ||
      previous.phone_number_id !== pnId
    ) {
      return { error: "Este mensaje no se puede reintentar de forma segura." };
    }
  }
  let outbox: WhatsappOutboxRow | null = null;
  const { data: inserted, error: insertError } = await admin
    .from("whatsapp_outbox")
    .insert({
      store_id: ctx.storeId,
      lead_id: leadId,
      client_token: token,
      retry_of: retryOf ?? null,
      phone_number_id: pnId,
      to_phone: phone,
      kind: "text",
      body,
      status: "pending",
    })
    .select("*")
    .single();
  if (insertError?.code === "23505") {
    const { data: existing } = await admin
      .from("whatsapp_outbox")
      .select("*")
      .eq("store_id", ctx.storeId)
      .eq("client_token", token)
      .maybeSingle();
    if (!existing) return { error: "No se pudo verificar el envío. Actualiza la conversación." };
    const row = existing as WhatsappOutboxRow;
    return {
      notice: row.status === "pending" ? "El envío ya está en proceso." : "Este envío ya fue procesado.",
      sentMessage: {
        id: row.provider_message_id ?? `outbox:${row.id}`,
        direction: "outbound",
        at: row.created_at,
        text: row.body ?? body,
        mediaKind: null,
        mediaUrl: null,
        status: row.status,
        outboxId: row.id,
        retryable: row.retryable,
        error: row.error_message,
      },
    };
  }
  if (insertError && !isMissingWhatsappOutbox(insertError)) {
    return { error: "No se pudo preparar el envío. Intenta nuevamente." };
  }
  outbox = inserted ? (inserted as WhatsappOutboxRow) : null;

  const res = await sendWhatsappText(
    { apiKey: creds.kapso_api_key },
    { phoneNumberId: pnId, to: phone, body },
  );
  if (!res.ok) {
    const closed = res.code === 131047 || /24\s*h|re-?engag|outside|window/i.test(res.error);
    const ambiguous = res.ambiguous === true;
    const status = ambiguous ? "unknown" : "failed";
    const retryable = !ambiguous && !closed && isRetryableWhatsappFailure(res.code);
    if (outbox) {
      const failedAt = new Date().toISOString();
      const { data } = await admin
        .from("whatsapp_outbox")
        .update({
          status,
          retryable,
          error_code: res.code != null ? String(res.code) : null,
          error_message: res.error,
          failed_at: ambiguous ? null : failedAt,
          updated_at: failedAt,
        })
        .eq("id", outbox.id)
        .eq("store_id", ctx.storeId)
        .select("*")
        .single();
      if (data) outbox = data as WhatsappOutboxRow;
    }
    return {
      windowClosed: closed,
      sentMessage: outbox
        ? {
            id: outbox.provider_message_id ?? `outbox:${outbox.id}`,
            direction: "outbound",
            at: outbox.created_at,
            text: outbox.body ?? body,
            mediaKind: null,
            mediaUrl: null,
            status: outbox.status,
            outboxId: outbox.id,
            retryable: outbox.retryable,
            error: outbox.error_message,
          }
        : undefined,
      error: closed
        ? "Se cerró la ventana de 24h: el cliente debe volver a escribirte para poder responderle."
        : ambiguous
          ? "No pudimos confirmar el resultado. No reintentes todavía para evitar duplicarlo; actualiza el chat."
          : `No se pudo enviar: ${res.error}`,
    };
  }

  const sentAt = new Date().toISOString();
  if (outbox) {
    const { data } = await admin
      .from("whatsapp_outbox")
      .update({ provider_message_id: res.id, status: "sent", sent_at: sentAt, updated_at: sentAt })
      .eq("id", outbox.id)
      .eq("store_id", ctx.storeId)
      .select("*")
      .single();
    if (data) outbox = data as WhatsappOutboxRow;
  }
  // Kapso/Meta already accepted the message. Audit logging, lead freshness and
  // cache invalidation must still complete, but they no longer hold the response
  // open while the advisor waits. Next's `after()` keeps the serverless invocation
  // alive until these writes settle.
  after(async () => {
    await Promise.all([
      admin.from("lead_calls").insert({
        lead_id: leadId,
        store_id: ctx.storeId,
        vendedora: ctx.userId,
        kind: "message",
        new_status: null,
        note: body,
      }),
      admin.from("leads").update({ last_interaction_at: sentAt }).eq("id", leadId),
    ]);
    revalidatePath("/dashboard/leads");
  });
  return {
    notice: "Mensaje enviado por WhatsApp ✓",
    sentMessage: {
      id: res.id ?? (outbox ? `outbox:${outbox.id}` : null),
      direction: "outbound",
      at: sentAt,
      text: body,
      mediaKind: null,
      mediaUrl: null,
      status: "sent",
      outboxId: outbox?.id,
      retryable: false,
    },
    leadPatch: { last_interaction_at: sentAt },
  };
}

/** Explicit retry of a provider-declared failure. Ambiguous network outcomes are
 * intentionally excluded because resending them could duplicate a message. */
export async function retryLeadMessage(leadId: string, outboxId: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const { data, error } = await admin
    .from("whatsapp_outbox")
    .select("*")
    .eq("id", outboxId)
    .eq("lead_id", leadId)
    .eq("store_id", ctx.storeId)
    .maybeSingle();
  if (error || !data) return { error: "No encontramos el intento fallido." };
  const previous = data as WhatsappOutboxRow;
  if (previous.status !== "failed" || !previous.retryable || !previous.body) {
    return { error: "Este mensaje no se puede reintentar de forma segura." };
  }
  const result = await sendLeadMessage(
    leadId,
    previous.body,
    previous.phone_number_id,
    randomUUID(),
    previous.id,
  );
  return result;
}

// Lazily ensure the public bucket for WhatsApp image sends exists (memoized per
// server instance). Service-role bypasses Storage RLS; public ⇒ Meta can fetch.
let _waMediaBucketReady = false;
async function ensureWaMediaBucket(admin: ReturnType<typeof createAdminSupabase>): Promise<void> {
  if (_waMediaBucketReady) return;
  await admin.storage.createBucket("whatsapp-media", { public: true }); // error if exists ⇒ fine
  _waMediaBucketReady = true;
}

export type WaMediaKind = "image" | "document" | "video";

/** Map a MIME type to a WhatsApp media kind, or null if not allowed. */
function waMediaKind(contentType: string): WaMediaKind | null {
  const ct = contentType.toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct === "video/mp4" || ct === "video/3gpp") return "video";
  if (ct === "application/pdf") return "document";
  return null;
}

/**
 * Mint a signed upload URL so the browser can push a media file (image/PDF/video)
 * DIRECTLY to the public Storage bucket — bypassing the ~4.5 MB Server-Action body
 * limit (videos reach 16 MB). The client then calls `sendLeadMedia` with the path.
 */
export async function createWaMediaUpload(
  leadId: string,
  contentType: string,
  filename: string,
): Promise<{ error: string } | { path: string; token: string; kind: WaMediaKind }> {
  const kind = waMediaKind(contentType);
  if (!kind) return { error: "Tipo de archivo no soportado (imagen, PDF o video mp4)." };
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };

  const admin = createAdminSupabase();
  try {
    await ensureWaMediaBucket(admin);
    const safeExt = (filename.split(".").pop() || contentType.split("/")[1] || "bin")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 8);
    const path = `${ctx.storeId}/${leadId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
    const { data, error } = await admin.storage.from("whatsapp-media").createSignedUploadUrl(path);
    if (error || !data) return { error: `No se pudo preparar la subida: ${error?.message ?? "error"}` };
    return { path: data.path, token: data.token, kind };
  } catch (e) {
    return { error: `No se pudo preparar la subida: ${(e as Error)?.message ?? "error"}` };
  }
}

/**
 * Send an already-uploaded media file (by Storage `path`) to the lead over
 * WhatsApp (inside the 24h window) — image, document (boleta/PDF) or video. Sent
 * to Meta by public link; logged to the history. The object is removed if the
 * send fails so we don't leave orphans.
 */
export async function sendLeadMedia(
  leadId: string,
  args: { path: string; kind: WaMediaKind; filename?: string; caption?: string },
  phoneNumberId?: string,
): Promise<LeadActionState> {
  const caption = (args.caption ?? "").trim();
  if (caption.length > 1024) return { error: "El texto es muy largo (máx. 1024)." };
  if (!["image", "document", "video"].includes(args.kind)) return { error: "Tipo de archivo no soportado." };
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  // The path must live under this store's prefix (defense against arbitrary sends).
  if (!args.path.startsWith(`${ctx.storeId}/`)) return { error: "Archivo inválido." };

  const admin = createAdminSupabase();
  const { data } = await admin.from("leads").select("phone").eq("id", leadId).maybeSingle();
  const phone = (data as { phone: string | null } | null)?.phone ?? null;
  if (!phone) return { error: "El lead no tiene teléfono." };

  const creds = await getStoreCreds(ctx.storeId);
  // Send FROM the active thread's number (multi-number leads); fall back to the store's.
  const pnId = (phoneNumberId && phoneNumberId.trim()) || creds?.whatsapp_phone_number_id;
  if (!creds?.kapso_api_key || !pnId) {
    return { error: "La tienda no tiene WhatsApp/Kapso configurado." };
  }

  const url = admin.storage.from("whatsapp-media").getPublicUrl(args.path).data.publicUrl;
  const k = { apiKey: creds.kapso_api_key };
  const res =
    args.kind === "image"
      ? await sendWhatsappImage(k, { phoneNumberId: pnId, to: phone, imageUrl: url, caption: caption || undefined })
      : args.kind === "video"
        ? await sendWhatsappVideo(k, { phoneNumberId: pnId, to: phone, videoUrl: url, caption: caption || undefined })
        : await sendWhatsappDocument(k, {
            phoneNumberId: pnId,
            to: phone,
            documentUrl: url,
            filename: args.filename || undefined,
            caption: caption || undefined,
          });

  if (!res.ok) {
    await admin.storage.from("whatsapp-media").remove([args.path]).catch(() => {}); // no dejes huérfanos
    const closed = res.code === 131047 || /24\s*h|re-?engag|outside|window/i.test(res.error);
    return {
      windowClosed: closed,
      error: closed
        ? "Se cerró la ventana de 24h: el cliente debe volver a escribirte para poder responderle."
        : `No se pudo enviar: ${res.error}`,
    };
  }

  const icon = args.kind === "image" ? "📷" : args.kind === "video" ? "🎥" : "📄";
  const label = args.kind === "image" ? "Imagen" : args.kind === "video" ? "Video" : args.filename || "Documento";
  await admin.from("lead_calls").insert({
    lead_id: leadId,
    store_id: ctx.storeId,
    vendedora: ctx.userId,
    kind: "message",
    new_status: null,
    note: caption ? `${icon} ${caption}` : `${icon} ${label} enviado`,
  });
  await admin.from("leads").update({ last_interaction_at: new Date().toISOString() }).eq("id", leadId);

  revalidateAfterResponse("/dashboard/leads");
  return { notice: "Enviado por WhatsApp ✓" };
}

// ---------------------------------------------------------------------------
// Quick replies (respuestas rápidas) — per-store canned messages the advisor
// inserts into the WhatsApp composer. Shared across the store's advisors.
// ---------------------------------------------------------------------------
export interface QuickReply {
  id: string;
  label: string;
  body: string;
}

export async function listQuickReplies(leadId: string): Promise<QuickReply[]> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return [];
  const admin = createAdminSupabase();
  const { data } = await admin
    .from("quick_replies")
    .select("id, label, body")
    .eq("store_id", ctx.storeId)
    .order("sort", { ascending: true })
    .order("created_at", { ascending: true });
  return (data as QuickReply[] | null) ?? [];
}

export async function createQuickReply(
  leadId: string,
  label: string,
  body: string,
): Promise<{ replies: QuickReply[] } | { error: string }> {
  const l = label.trim();
  const b = body.trim();
  if (!l || !b) return { error: "Completa el título y el mensaje." };
  if (l.length > 40) return { error: "El título es muy largo (máx. 40)." };
  if (b.length > 4000) return { error: "El mensaje es muy largo." };
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const { error } = await admin.from("quick_replies").insert({ store_id: ctx.storeId, label: l, body: b });
  if (error) return { error: error.message };
  return { replies: await listQuickReplies(leadId) };
}

export async function deleteQuickReply(
  leadId: string,
  id: string,
): Promise<{ replies: QuickReply[] } | { error: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const { error } = await admin.from("quick_replies").delete().eq("id", id).eq("store_id", ctx.storeId);
  if (error) return { error: error.message };
  return { replies: await listQuickReplies(leadId) };
}

// ===========================================================================
// Plantillas de respuesta manual — lo único que se puede enviar cuando la
// ventana de 24 h ya se cerró.
//
// Es el gemelo manual de las plantillas automáticas (drip, carritos,
// recuperación de devueltos): el mismo `sendWhatsappTemplate`, pero quien
// decide es el asesor que está mirando el chat, no el cron. Por eso los
// parámetros se PRE-RELLENAN y se dejan editar antes de mandar, en vez de
// abortar el envío cuando el dato falta.
// ===========================================================================

/** Una plantilla del catálogo, ya con los parámetros pre-rellenados del lead. */
export interface LeadReplyTemplate extends ReplyTemplate {
  /** Valores sugeridos, en el orden de `tokens`. Pueden venir con huecos. */
  defaults: string[];
}

/**
 * El catálogo de la tienda con los parámetros ya resueltos contra este lead.
 * Vacío cuando la tienda no cargó plantillas: el composer lo dice tal cual en
 * vez de ofrecer un desplegable sin opciones.
 */
export async function listLeadTemplates(leadId: string): Promise<LeadReplyTemplate[]> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return [];
  const admin = createAdminSupabase();

  const [{ data: rows }, { data: lead }, { data: store }] = await Promise.all([
    admin
      .from("wa_reply_templates")
      .select("id, label, template_name, language, body_preview, params")
      .eq("store_id", ctx.storeId)
      .eq("active", true)
      .order("sort", { ascending: true })
      .order("created_at", { ascending: true }),
    admin
      .from("leads")
      .select("name, cart_summary, cart_value, district, province")
      .eq("id", leadId)
      .maybeSingle(),
    admin.from("stores").select("name").eq("id", ctx.storeId).maybeSingle(),
  ]);
  if (!rows?.length) return [];

  const facts: ReplyLeadFacts = {
    name: (lead?.name as string | null) ?? null,
    product: (lead?.cart_summary as string | null) ?? null,
    amount: (lead?.cart_value as number | null) ?? null,
    district: ((lead?.district ?? lead?.province) as string | null) ?? null,
    storeName: (store?.name as string | null) ?? null,
  };

  return (rows as any[]).map((r) => {
    const tokens = parseReplyParams(r.params as string | null);
    return {
      id: r.id as string,
      label: r.label as string,
      templateName: r.template_name as string,
      language: (r.language as string | null) ?? "es",
      bodyPreview: (r.body_preview as string | null) ?? null,
      tokens,
      defaults: resolveReplyParams(tokens, facts),
    };
  });
}

/**
 * Envía una plantilla del catálogo. A diferencia del texto libre NO comprueba la
 * ventana de 24 h: la plantilla existe precisamente para atravesarla, y Meta la
 * acepta dentro y fuera. Quien decide cuándo ofrecerla es el composer.
 *
 * El envío se registra en el outbox con `kind='template'` y el cuerpo YA
 * renderizado, para que la transcripción muestre lo que la clienta va a leer y
 * no un nombre como `recuperacion_v3` que no le dice nada a nadie.
 */
export async function sendLeadTemplate(
  leadId: string,
  templateId: string,
  params: string[],
  phoneNumberId?: string,
  clientToken?: string,
): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const phone = ctx.phone;
  if (!phone) return { error: "El lead no tiene teléfono." };
  // Un número malformado no se rechaza: Meta lo acepta y no lo entrega. Se corta
  // acá para no gastar una plantilla —y su cupo— en un envío a la nada.
  if (!isSendablePhone(phone)) return { error: "El número del lead no es un WhatsApp válido." };

  const admin = createAdminSupabase();
  const { data: row } = await admin
    .from("wa_reply_templates")
    .select("id, label, template_name, language, body_preview, params, active")
    .eq("id", templateId)
    .eq("store_id", ctx.storeId)
    .maybeSingle();
  // Se revalida contra la tienda y contra `active`: el desplegable pudo cargarse
  // hace rato y la plantilla haberse retirado desde entonces.
  if (!row || row.active !== true) return { error: "Esa plantilla ya no está disponible." };

  const tokens = parseReplyParams(row.params as string | null);
  const values = (params ?? []).map((v) => sanitizeTemplateParam(v));
  const invalid = validateReplyParams(tokens, values);
  if (invalid) return { error: invalid };

  const creds = await getStoreCreds(ctx.storeId, admin);
  const pnId = (phoneNumberId && phoneNumberId.trim()) || creds?.whatsapp_phone_number_id;
  if (!creds?.kapso_api_key || !pnId) {
    return { error: "La tienda no tiene WhatsApp/Kapso configurado." };
  }

  // Lo que se guarda y se pinta. Sin cuerpo cargado en Ajustes no hay preview que
  // renderizar, así que queda la etiqueta — mejor eso que una burbuja vacía.
  const shown =
    renderReplyPreview(row.body_preview as string | null, values) || `[plantilla] ${row.label}`;

  const token = (clientToken ?? randomUUID()).trim();
  if (!token || token.length > 100) return { error: "Identificador de envío inválido." };

  let outbox: WhatsappOutboxRow | null = null;
  const { data: inserted, error: insertError } = await admin
    .from("whatsapp_outbox")
    .insert({
      store_id: ctx.storeId,
      lead_id: leadId,
      client_token: token,
      phone_number_id: pnId,
      to_phone: phone,
      kind: "template",
      body: shown,
      status: "pending",
    })
    .select("*")
    .single();
  if (insertError?.code === "23505") {
    return { error: "Ese envío ya se registró. Actualiza la conversación." };
  }
  if (insertError && !isMissingWhatsappOutbox(insertError)) {
    return { error: "No se pudo preparar el envío. Intenta nuevamente." };
  }
  outbox = inserted ? (inserted as WhatsappOutboxRow) : null;

  const res = await sendWhatsappTemplate(
    { apiKey: creds.kapso_api_key },
    {
      phoneNumberId: pnId,
      to: phone,
      templateName: row.template_name as string,
      language: ((row.language as string | null) ?? "es"),
      bodyParams: values,
    },
  );

  if (!res.ok) {
    const ambiguous = res.ambiguous === true;
    const at = new Date().toISOString();
    if (outbox) {
      const { data } = await admin
        .from("whatsapp_outbox")
        .update({
          status: ambiguous ? "unknown" : "failed",
          // Una plantilla rechazada NO se reintenta sola: los 132xxx son de
          // configuración (nombre, idioma, parámetros) y reintentar el mismo
          // envío repetiría el mismo rechazo. Se corrige en Ajustes y se vuelve
          // a elegir a mano.
          retryable: false,
          error_code: res.code != null ? String(res.code) : null,
          error_message: res.error,
          failed_at: ambiguous ? null : at,
          updated_at: at,
        })
        .eq("id", outbox.id)
        .eq("store_id", ctx.storeId)
        .select("*")
        .single();
      if (data) outbox = data as WhatsappOutboxRow;
    }
    return {
      error: ambiguous
        ? "No pudimos confirmar el resultado. No reintentes todavía para evitar duplicarlo; actualiza el chat."
        : `No se pudo enviar la plantilla: ${res.error}`,
      sentMessage: outbox
        ? {
            id: outbox.provider_message_id ?? `outbox:${outbox.id}`,
            direction: "outbound",
            at: outbox.created_at,
            text: shown,
            mediaKind: null,
            mediaUrl: null,
            status: outbox.status,
            outboxId: outbox.id,
            retryable: outbox.retryable,
            error: outbox.error_message,
          }
        : undefined,
    };
  }

  const sentAt = new Date().toISOString();
  if (outbox) {
    const { data } = await admin
      .from("whatsapp_outbox")
      .update({ provider_message_id: res.id, status: "sent", sent_at: sentAt, updated_at: sentAt })
      .eq("id", outbox.id)
      .eq("store_id", ctx.storeId)
      .select("*")
      .single();
    if (data) outbox = data as WhatsappOutboxRow;
  }
  after(async () => {
    await Promise.all([
      admin.from("lead_calls").insert({
        lead_id: leadId,
        store_id: ctx.storeId,
        vendedora: ctx.userId,
        kind: "message",
        new_status: null,
        note: shown,
      }),
      admin.from("leads").update({ last_interaction_at: sentAt }).eq("id", leadId),
    ]);
    revalidatePath("/dashboard/leads");
  });

  return {
    notice: "Plantilla enviada ✓",
    sentMessage: {
      id: res.id ?? (outbox ? `outbox:${outbox.id}` : null),
      direction: "outbound",
      at: sentAt,
      text: shown,
      mediaKind: null,
      mediaUrl: null,
      status: outbox?.status ?? "sent",
      outboxId: outbox?.id,
      retryable: false,
      error: null,
    },
  };
}

// ===========================================================================
// Unified order form: search catalog · pre-fill from cart · generate the order
// (supersedes closeSale + recoverCart). Cart → update+complete the draft; new
// sale → create+complete a draft. Always a REAL Shopify order, COD pago pendiente.
//
// La tienda que ya crea sus pedidos en WooCommerce (`stores.platform`, MOM
// §38.12) busca en su catálogo y crea el pedido allí (`generateWooOrder`), con
// las mismas garantías. Las demás siguen en Shopify exactamente como antes.
// ===========================================================================

/** Search the lead's store catalog for the product picker (RLS-authorized). */
export async function searchStoreProducts(
  leadId: string,
  query: string,
): Promise<ProductSearchResult[]> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return [];
  // Los ids que vuelven de WooCommerce son `woo:<id>`: nada los manda a Shopify.
  const plataforma = await loadStoreOrderPlatform(createAdminSupabase(), ctx.storeId);
  if (!plataforma.ok) return [];
  if (plataforma.platform === "woocommerce") {
    try {
      return await searchWooCatalog(wooSaleClient(plataforma.creds), { query, first: 20 });
    } catch {
      return []; // WooCommerce no responde → el formulario lo dice («Sin resultados»)
    }
  }
  const creds = await getStoreCreds(ctx.storeId);
  if (!creds?.shopify_token) return [];
  try {
    return await searchCatalogProducts({
      domain: creds.shopify_domain,
      token: creds.shopify_token,
      query,
      first: 20,
    });
  } catch {
    return []; // e.g. read_products not granted yet → picker degrades to custom items
  }
}

export interface OrderFormPrefill {
  isCart: boolean;
  draftGid: string | null;
  /**
   * Dónde se creará el pedido (`stores.platform`, MOM §38.12). En WooCommerce
   * no hay ítems manuales: cada línea va por SKU.
   */
  platform: "shopify" | "woocommerce";
  /**
   * El nombre de la tienda del lead, para decir en qué catálogo no está un
   * producto (owner, 23-11-2026: la astaxantina es de Kenku y el lead era de
   * Aurela). Null si no se pudo leer: el buscador dice «esta tienda».
   */
  storeName: string | null;
  /** `sku`: solo en WooCommerce, el del carrito guardado (`draft_orders`). */
  /** `needsVariant`: la línea del carrito llegó sin su variante (`cartLineNeedsVariant`): hay que elegirla. */
  lineItems: { variantId: string | null; title: string; quantity: number; unitPrice: number | null; sku?: string | null; needsVariant?: boolean }[];
  customerName: string | null;
  phone: string | null;
  address1: string | null;
  district: string | null;
  province: string | null;
  referencia: string | null;
  windowOpen: boolean; // 24h WhatsApp window (drives the confirmation default)
}

/** Pre-fill the order form: for a cart, read the live draft (variant ids + price
 *  + address); for a new sale, return the lead's defaults blank. Lo que el
 *  formulario no traiga lo completa la captura del agente de voz de leads. */
export async function loadOrderDraft(leadId: string): Promise<OrderFormPrefill | { error: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  const { data: lead } = await admin
    .from("leads")
    .select("phone, name, draft_order_gid, address1, district, province, referencia, kapso_conversation_id")
    .eq("id", leadId)
    .maybeSingle();
  if (!lead) return { error: "Lead no encontrado." };
  const l = lead as {
    phone: string | null;
    name: string | null;
    draft_order_gid: string | null;
    address1: string | null;
    district: string | null;
    province: string | null;
    referencia: string | null;
    kapso_conversation_id: string | null;
  };

  // En WooCommerce el carrito (un borrador de Shopify) no se completa: es el
  // prellenado del pedido nuevo, y sale de la copia local con sus SKU, sin
  // preguntarle nada a Shopify (MOM §38.12).
  // Si la tienda no se pudo leer no se adivina: el formulario abierto como de
  // Shopify ofrecería ítems manuales y líneas sin SKU que WooCommerce frena.
  const plataforma = await loadStoreOrderPlatform(admin, ctx.storeId);
  if (!plataforma.ok) return { error: plataforma.error };
  const enWoo = plataforma.platform === "woocommerce";
  // Best-effort: sin el nombre, el buscador dice «esta tienda».
  const { data: storeRow } = await admin.from("stores").select("name").eq("id", ctx.storeId).maybeSingle();

  const out: OrderFormPrefill = {
    isCart: !!l.draft_order_gid,
    draftGid: l.draft_order_gid,
    platform: enWoo ? "woocommerce" : "shopify",
    storeName: (storeRow as { name?: string | null } | null)?.name?.trim() || null,
    lineItems: [],
    customerName: l.name,
    phone: l.phone,
    // Antes era null fijo: la dirección que la asesora (o un carrito) dejó en el
    // lead no llegaba al formulario y había que volver a escribirla.
    address1: l.address1,
    district: l.district,
    province: l.province,
    referencia: l.referencia,
    windowOpen: false,
  };

  // La dirección vino de un carrito (borrador de Shopify), no de columnas
  // sueltas del lead: entonces manda sobre lo que tomó el agente.
  let addressFromCart = false;
  if (l.draft_order_gid) {
    const creds = enWoo ? null : await getStoreCreds(ctx.storeId);
    let filled = false;
    if (creds?.shopify_token) {
      try {
        const draft = await getDraftOrderForEdit({
          domain: creds.shopify_domain,
          token: creds.shopify_token,
          gid: l.draft_order_gid,
        });
        if (draft) {
          out.lineItems = draft.lineItems;
          out.customerName = draft.address.name ?? l.name;
          out.address1 = draft.address.address1;
          out.district = draft.address.city ?? l.district;
          out.province = draft.address.province ?? l.province;
          out.referencia = draft.address.address2 ?? l.referencia;
          addressFromCart = Boolean(draft.address.address1?.trim());
          filled = true;
        }
      } catch {
        /* live fetch failed → fall back to stored draft_orders data below */
      }
    }
    if (!filled) {
      const { data: d } = await admin
        .from("draft_orders")
        .select("line_items, address1, district, province, referencia, customer_name")
        .eq("store_id", ctx.storeId)
        .eq("draft_order_gid", l.draft_order_gid)
        .maybeSingle();
      const dd = d as {
        line_items: unknown;
        address1: string | null;
        district: string | null;
        province: string | null;
        referencia: string | null;
        customer_name: string | null;
      } | null;
      if (dd) {
        out.lineItems = (Array.isArray(dd.line_items) ? dd.line_items : []).map((li: any) => ({
          variantId: null,
          title: String(li?.title ?? ""),
          quantity: Number(li?.quantity ?? 1),
          unitPrice: li?.price != null ? Number(li.price) : null,
          // El mismo SKU que en Shopify (brief de WooCommerce): con él la línea
          // se crea en WooCommerce. Sin SKU queda como ítem manual y se frena.
          ...(enWoo ? { sku: typeof li?.sku === "string" && li.sku.trim() ? li.sku.trim() : null } : {}),
          // La clienta dejó el formulario de la web sin elegir talla ni color (COD Core, 19-11-2026).
          ...(cartLineNeedsVariant(li) ? { needsVariant: true } : {}),
        }));
        addressFromCart = Boolean(dd.address1?.trim());
        out.address1 = dd.address1 ?? out.address1;
        out.district = dd.district ?? out.district;
        out.province = dd.province ?? out.province;
        out.referencia = dd.referencia ?? out.referencia;
        out.customerName = dd.customer_name ?? out.customerName;
      }
    }
  }

  // Lo que tomó el agente de voz de leads al pasar el lead a «Atender ahora»
  // (MOM §33). Productos no: el agente no cotiza líneas, las elige la asesora.
  //
  // La dirección va EN BLOQUE: si la persona dictó una dirección en la
  // llamada y el formulario no trae la de un carrito, se toman juntas su
  // dirección, distrito, región y referencia. Mezclar campo por campo dejaba
  // una calle de San Juan de Lurigancho con el distrito «Lima» que el bot
  // adivinó del chat, y no la cobertura que el agente le explicó. Sin
  // dirección dictada, solo se llena lo que quedó vacío.
  const captura = await capturaDelAgente(admin, ctx.storeId, leadId);
  if (captura) {
    const vacio = (v: string | null) => !v?.trim();
    // El campo «provincia» del formulario es la región de Shopify (el
    // departamento: lo normaliza matchPeruRegion); la provincia queda de
    // respaldo si el agente no anotó el departamento.
    const region = captura.departamento || captura.provincia;
    if (captura.direccion && !addressFromCart) {
      out.address1 = captura.direccion;
      out.district = captura.distrito || out.district;
      out.province = region || out.province;
      out.referencia = captura.referencia || out.referencia;
    } else {
      if (vacio(out.address1) && captura.direccion) out.address1 = captura.direccion;
      if (vacio(out.district) && captura.distrito) out.district = captura.distrito;
      if (vacio(out.province) && region) out.province = region;
      if (vacio(out.referencia) && captura.referencia) out.referencia = captura.referencia;
    }
    // Sin carrito, el nombre es el del perfil de WhatsApp: el que dio en la
    // llamada para el pedido manda.
    if (captura.nombre && (!l.draft_order_gid || vacio(out.customerName))) out.customerName = captura.nombre;
  }

  // 24h window (drives the confirmation checkbox default).
  if (l.kapso_conversation_id) {
    const w = await getLeadWindow(leadId);
    out.windowOpen = w.open;
  }
  return out;
}

/** Días hacia atrás que vale la captura del agente para prellenar el pedido. */
const CAPTURA_AGENTE_DIAS = 7;

/**
 * La captura de la última llamada REAL del agente de leads que terminó en
 * «quiere comprar» (`atender_ahora`) en los últimos 7 días, o null.
 *
 * Vive en `voice_calls.outcome_payload.captura` y no en `leads.*` a propósito
 * (decisión 3 de §33): la sincronización pisa esas columnas y el reenvío Swayp
 * las usa como dirección. Una llamada de PRUEBA no cuenta: lo que se dijo ahí
 * lo dijo quien probaba, no el lead. Si la lectura falla (pre-0247) el
 * formulario queda como antes: es solo un prellenado.
 */
async function capturaDelAgente(
  admin: SupabaseClient,
  storeId: string,
  leadId: string,
): Promise<Pick<LeadCaptura, "direccion" | "distrito" | "provincia" | "departamento" | "referencia" | "nombre"> | null> {
  const since = new Date(Date.now() - CAPTURA_AGENTE_DIAS * 86_400_000).toISOString();
  const { data, error } = await admin
    .from("voice_calls")
    .select("outcome_payload")
    .eq("store_id", storeId)
    .eq("lead_id", leadId)
    .eq("purpose", LEAD_VOICE_PURPOSE)
    .eq("mode", "real")
    .eq("outcome", "atender_ahora")
    .gte("queued_at", since)
    .order("queued_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  const raw = (data as { outcome_payload: { captura?: unknown } | null }).outcome_payload?.captura;
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    direccion: str(c.direccion),
    distrito: str(c.distrito),
    provincia: str(c.provincia),
    departamento: str(c.departamento),
    referencia: str(c.referencia),
    nombre: str(c.nombre),
  };
}

export interface GenerateOrderInput {
  /**
   * `sku`: el del producto elegido en el catálogo. Shopify no lo usa (va por
   * `variantId`); WooCommerce crea cada línea por él (MOM §38.12).
   */
  lineItems: {
    variantId?: string | null;
    title?: string | null;
    quantity: number;
    unitPrice: number | null;
    sku?: string | null;
  }[];
  customerName?: string;
  phone?: string;
  address1: string;
  district: string;
  province?: string;
  /** El ubigeo del distrito elegido de la lista (MOM §37.10). */
  ubigeo?: string;
  referencia?: string;
  note?: string;
  sendConfirmation?: boolean;
  confirmationText?: string;
  discount?: { kind: "fixed" | "percent"; value: number } | null;
  /**
   * Este pedido es NUEVO: no reutilices el borrador de Shopify del anterior.
   *
   * Antes se llamaba `allowExisting` y hacía dos cosas — levantar el bloqueo de
   * «este lead ya tiene pedido» y decidir sobre el borrador—. El bloqueo se fue
   * (lo cubre `avisoDuplicado`), así que el nombre viejo ya no describía nada de
   * lo que hace.
   */
  noReutilizarBorrador?: boolean;
  /** El asesor vio el aviso de duplicado y aun así quiere crear el pedido. */
  confirmarDuplicado?: boolean;
  /**
   * El id de ESTE intento del formulario: el mismo en cada reintento hasta que
   * sale bien. En WooCommerce viaja como `kapta_request_id` y es lo que impide
   * que un doble clic o un reintento creen dos pedidos (MOM §38.12). Shopify no
   * lo usa.
   */
  requestId?: string;
  /**
   * El formulario ya mandó este `requestId` antes (otro clic que falló o que
   * pidió confirmar un duplicado). Entonces se busca siempre el pedido del
   * intento anterior en WooCommerce, aunque el candado lo vea por primera vez:
   * un clic anterior pudo llegar a WooCommerce sin candado (03-11-2026).
   */
  requestIdSent?: boolean;
}

function defaultConfirmation(o: {
  name: string | null;
  products: { title: string; quantity: number }[];
  amount: number;
  currency: string;
  district: string;
  address1: string;
  orderCode: string | null;
}): string {
  const items = o.products.map((p) => `• ${p.quantity}× ${p.title}`).join("\n");
  const hi = o.name ? ` ${o.name.split(/\s+/)[0]}` : "";
  const orderLine = o.orderCode ? `Código de pedido: ${o.orderCode}\n` : "";
  return (
    `¡Hola${hi}! 🎉 Tu pedido quedó confirmado:\n${orderLine}${items}\n` +
    `Total: ${o.currency} ${o.amount.toFixed(2)} (pago contraentrega)\n` +
    `Entrega: ${o.address1}, ${o.district}\n¡Gracias por tu compra! 📦`
  );
}

/**
 * La cobertura de una dirección con la regla del pedido (`order_coverage_for`,
 * MOM §5), para la Lista negra en Lima (§41.12). Null si no se puede saber:
 * entonces la lista automática pide lo de siempre.
 */
async function addressCoverage(
  admin: ReturnType<typeof createAdminSupabase>,
  storeId: string,
  address: { district: string | null | undefined; province?: string | null; region?: string | null },
): Promise<OrderCoverage | null> {
  try {
    const district = usableAddress(address.district ?? null);
    if (!district) return null;
    const { data: geo } = await admin
      .from("peru_districts")
      .select("province, department")
      .eq("district_key", normalizeDistrict(district))
      .maybeSingle();
    const probe = leadDeliveryProbe(
      { district, province: address.province?.trim() || null, region: address.region?.trim() || null },
      (geo as { province: string | null; department: string | null } | null) ?? null,
      null,
    );
    if (!probe) return null;
    const { data, error } = await admin.rpc("order_coverage_for", {
      p_store_id: storeId,
      p_region: probe.region,
      p_province: probe.province,
      p_district: probe.district,
      p_lat: null,
      p_lng: null,
      p_day: limaTodayKey(),
    });
    return error ? null : asOrderCoverage(data);
  } catch {
    return null;
  }
}

/**
 * Lo que pide la Lista negra (MOM §41 y §41.11) para el celular del pedido o el
 * del lead: el alta a mano (la que pide más, si está en las dos) o la
 * automática vigente. Null si no está o no se pudo leer (falla abierto: las
 * compuertas de confirmación y de guías lo vuelven a mirar).
 */
async function generateOrderListaNegra(
  admin: ReturnType<typeof createAdminSupabase>,
  storeId: string,
  phones: (string | null | undefined)[],
  coverage: OrderCoverage | null,
): Promise<ListaNegraMark | null> {
  try {
    const orgId = await orgOfStore(admin, storeId);
    if (!orgId) return null;
    let manual: ListaNegraMark | null = null;
    for (const phone of phones) {
      const entry = await prepayEntryRequirementFor(admin, orgId, phone);
      if (entry) {
        manual = listaNegraManualMark({ reason: entry.reason, requirement: entry.requirement });
        break;
      }
    }
    // En Lima la automática no frena (owner, 16-11-2026, MOM §41.12); el alta
    // a mano, sí. Sin cobertura conocida, pide lo de siempre.
    if (!listaNegraAutoBrakes(coverage)) return manual;
    const auto = await pagoOnlineLookupAny(admin, orgId, phones);
    return listaNegraMergeMarks(manual, auto.state === "listed" ? listaNegraAutoMark(auto.who, auto.requirement) : null);
  } catch {
    return null;
  }
}

/**
 * El mensaje que frena «Generar pedido» (y «Recuperar carrito»), o null: con
 * «Pago total» no se crea —la venta va por la web, online— (lib/lista-negra-copy.ts,
 * `lnGenerateRefused`). Con «Adelanto de S/ 20» SÍ se crea: el adelanto se
 * registra en el pedido («Cómo sale el pedido», §25.2).
 */
async function generateOrderPrepayBlock(
  admin: ReturnType<typeof createAdminSupabase>,
  storeId: string,
  phones: (string | null | undefined)[],
  coverage: OrderCoverage | null,
): Promise<string | null> {
  const mark = await generateOrderListaNegra(admin, storeId, phones, coverage);
  return mark?.requirement === "pago_completo" ? lnGenerateRefused(mark.motivo) : null;
}

/**
 * Lo que se añade a «Pedido generado» para un celular de la Lista negra con
 * «Adelanto de S/ 20»: «· Lista negra: no sale sin el adelanto de S/ 20
 * validado.» Vacío si no aplica o no se pudo leer.
 */
async function generatedOrderPagoOnlineNote(
  admin: ReturnType<typeof createAdminSupabase>,
  storeId: string,
  phones: (string | null | undefined)[],
  coverage: OrderCoverage | null,
): Promise<string> {
  const mark = await generateOrderListaNegra(admin, storeId, phones, coverage);
  return mark?.requirement === "adelanto" ? ` ${LN_GENERATE_NOTICE}` : "";
}

/**
 * Generate the order from the unified form. Validates required data (≥1 product,
 * address + distrito), then: cart → updateDraftOrder + completeDraftOrder; new →
 * createDraftOrder + completeDraftOrder. Records the order (tag:kapso so it counts),
 * marks the lead won, credits the advisor, recomputes rollups, and — if asked and
 * the 24h window is open — sends a WhatsApp confirmation from the lead's number.
 */
export async function generateOrder(
  leadId: string,
  input: GenerateOrderInput,
): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  // Crear el pedido escribe hacia AFUERA: descuenta stock y arranca un envío
  // real. Tener acceso a la cola no habilita a vender a nombre de la tienda.
  const perms = await getMasterPermissions();
  if (!perms.can("orders.create")) {
    return { error: "Tu rol no permite generar pedidos." };
  }

  const items = (input.lineItems ?? []).filter(
    (li) => (li.variantId || (li.title ?? "").trim()) && Number(li.quantity) > 0,
  );
  if (!items.length) return { error: "Agrega al menos un producto." };
  const address1 = (input.address1 ?? "").trim();
  if (!address1) return { error: "La dirección es obligatoria." };
  // EL DISTRITO, DE LA LISTA (MOM §37.10). A la tienda, la guía y la cobertura
  // va el nombre oficial con su región, no lo tecleado: «San Martín de portes»
  // (#AUR900990, 16-11-2026) viajaba tal cual hasta el courier. El formulario
  // manda el ubigeo elegido; sin él, el nombre tiene que estar tal cual en la
  // lista. De aquí en adelante `input` lleva el distrito y la región oficiales.
  const place = resolveOrderDistrict({ ubigeo: input.ubigeo, district: input.district, province: input.province });
  if (!place.ok) return { error: place.error };
  const district = place.district.name;
  input = { ...input, district, province: place.district.department };

  const admin = createAdminSupabase();
  const { data: lead } = await admin
    .from("leads")
    .select("phone, name, wa_phone_number_id, kapso_conversation_id, draft_order_gid, has_order")
    .eq("id", leadId)
    .maybeSingle();
  if (!lead) return { error: "Lead no encontrado." };
  const l = lead as {
    phone: string | null;
    name: string | null;
    wa_phone_number_id: string | null;
    kapso_conversation_id: string | null;
    draft_order_gid: string | null;
    has_order: boolean;
  };
  // NO se bloquea por `has_order`. Ese candado nació para evitar dobles
  // accidentales, pero no sabía distinguir: frenaba igual al que recompra un mes
  // después que al que se está registrando dos veces la misma venta. Ahora eso
  // lo decide `avisoDuplicado`, que mira el ESTADO del pedido anterior, sus
  // productos y su fecha — y solo frena cuando de verdad huele a duplicado.

  // AVISO DE DUPLICADO, ahora que ya se sabe QUÉ lleva el pedido.
  //
  // El aviso de la pantalla previa solo podía mirar el estado y la fecha; el de
  // aquí compara los productos, que es lo que distingue «amplió su pedido» de
  // «se está cobrando dos veces lo mismo».
  //
  // Solo frena el riesgo `duplicado` —pedido VIVO, mismos productos, ≤48 h—, que
  // en 120 días son 148 casos. Los otros avisos informan y no estorban: el 69 %
  // de los pares con pedido previo vienen de uno ANULADO que se rehizo, y frenar
  // ahí convertiría la alerta en ruido que se aprende a ignorar.
  if (l.phone && !input.confirmarDuplicado) {
    const previos = await getPedidosRecientesPorTelefono(ctx.storeId, l.phone);
    const aviso = avisoDuplicado(
      previos,
      items.map((li) => String(li.title ?? "")),
      new Date().toISOString(),
    );
    if (aviso?.riesgo === "duplicado") {
      const p = aviso.pedido;
      return {
        error:
          `Este cliente ya tiene ${p.name ?? "un pedido"} con los mismos productos ` +
          `(${cuandoLabel(aviso.horas)}, ${(p.general_status ?? "").replace(/_/g, " ")}). ` +
          `Revísalo antes de crear otro; si aun así corresponde, vuelve a confirmar.`,
        requiereConfirmacion: true,
      };
    }
  }

  // LA LISTA DE PAGO ADELANTADO (MOM §41). Kapta crea los pedidos siempre
  // contra entrega (`WOO_COD_METHOD` en WooCommerce): a un celular de la lista
  // no se le crea ninguno. Se mira el celular del pedido y el del lead. Si la
  // lista no se pudo leer, se deja pasar: el pedido se vuelve a frenar al
  // confirmarlo y al crear su guía.
  const prepayBlock = await generateOrderPrepayBlock(
    admin,
    ctx.storeId,
    [(input.phone ?? "").trim() || null, l.phone],
    await addressCoverage(admin, ctx.storeId, { district: input.district, province: input.province ?? null }),
  );
  if (prepayBlock) return { error: prepayBlock };

  // DÓNDE SE CREA (MOM §38.12). `stores.platform = 'woocommerce'` → el pedido
  // se crea en WooCommerce; si no, en Shopify, por el camino de siempre. Si la
  // tienda no se pudo leer no se adivina: después del cierre, un pedido
  // mandado a Shopify sería una venta perdida.
  const plataforma = await loadStoreOrderPlatform(admin, ctx.storeId);
  if (!plataforma.ok) return { error: plataforma.error };
  if (plataforma.platform === "woocommerce") {
    return generateWooOrder({ admin, ctx, leadId, l, input, items, address1, district, woo: plataforma.creds });
  }
  // Un producto del catálogo de WooCommerce (`woo:<id>`, de un formulario
  // abierto antes de volver a Shopify) no es una variante de Shopify: no se
  // manda.
  if (items.some((li) => isWooVariantRef(li.variantId))) {
    return {
      error:
        "La tienda volvió a crear sus pedidos en Shopify y hay productos del catálogo de WooCommerce en el pedido: quítalos y agrégalos de nuevo desde «Producto del catálogo».",
    };
  }

  const creds = await getStoreCreds(ctx.storeId);
  if (!creds?.shopify_token) return { error: "La tienda no tiene Shopify configurado." };
  const currency = creds.currency ?? "PEN";
  // El teléfono se NORMALIZA antes de salir hacia Shopify. Sin esto, lo tecleado
  // viajaba crudo hasta `toE164`, que solo quita lo que no es dígito y antepone
  // `+`: unos 9 dígitos sueltos se convertían en `+988805509` —sin código de
  // país—, Shopify los rechazaba, y el reintento de más abajo creaba el pedido
  // SIN teléfono sin decírselo a nadie.
  //
  // El formulario ya bloquea el envío con `peruMobileProblem`, pero esto es un
  // server action: no puede fiarse de la interfaz, y además el camino de abajo
  // —caer al teléfono del lead cuando el campo va vacío— nunca pasa por el
  // formulario.
  const phone = normalizePhone((input.phone ?? "").trim() || l.phone);
  // Se comprueba solo lo que ESCRIBIÓ una persona. El del lead viene de WhatsApp
  // y ya es bueno por construcción; rechazarlo acá bloquearía ventas por un
  // número que el propio cliente usa para escribirnos.
  const typedProblem = (input.phone ?? "").trim() ? peruMobileProblem(input.phone) : null;
  if (typedProblem) return { error: typedProblem };


  const lineItemsInput = items.map((li) => ({
    variantId: li.variantId ?? null,
    title: (li.title ?? "").trim() || null,
    quantity: Math.max(1, Math.floor(Number(li.quantity))),
    unitPrice: li.unitPrice != null ? Math.round(Number(li.unitPrice) * 100) / 100 : null,
  }));
  const subtotal = Math.round(lineItemsInput.reduce((s, li) => s + (li.unitPrice ?? 0) * li.quantity, 0) * 100) / 100;
  if (subtotal <= 0) return { error: "El monto del pedido debe ser mayor a 0." };
  // Order-level discount (Monto/Porcentaje) → net total + Shopify appliedDiscount.
  const { total: amount, discountAmount, appliedDiscount } = resolveOrderDiscount(subtotal, input.discount);
  // COD orders are collected on delivery: the total must be > 0. A S/ 0 total
  // makes Shopify mark the order "paid" (nothing to collect), which we never want.
  if (amount <= 0) return { error: "El total del pedido no puede ser 0. Revisa el descuento." };

  const address = {
    name: (input.customerName ?? l.name ?? "").trim() || null,
    phone,
    address1,
    address2: (input.referencia ?? "").trim() || null,
    city: district,
    province: (input.province ?? "").trim() || null,
    country: "Peru",
  };
  const sclient = { domain: creds.shopify_domain, token: creds.shopify_token };
  const sourceDraftGid = l.draft_order_gid;
  let reuseExistingDraft = false;
  // El nombre del borrador (#D…) solo sirve para NOMBRARLO en un rechazo.
  let draftName: string | null = null;

  // "Generar nuevo pedido" is explicit: never mutate/re-complete the previous
  // draft. In the normal cart flow, only reuse it when Shopify confirms it is
  // still active. A completed/paid (or unverifiable) draft becomes prefill/history,
  // while this sale gets a fresh draft and therefore a genuinely new order.
  if (sourceDraftGid && !input.noReutilizarBorrador) {
    try {
      const liveDraft = await getDraftOrderForEdit({ ...sclient, gid: sourceDraftGid });
      reuseExistingDraft = liveDraft?.status === "open" || liveDraft?.status === "invoice_sent";
      if (reuseExistingDraft) draftName = liveDraft?.name ?? null;
    } catch {
      reuseExistingDraft = false;
    }
  }
  let draftGid: string | null = reuseExistingDraft ? sourceDraftGid : null;

  // Build+run the draft (create for a new sale, update for a cart). withPhone=false
  // is the retry path when Shopify rejects the phone ("Phone is invalid") — a bad
  // phone must never block the sale; the lead keeps the number anyway.
  // Precios que Shopify guardó distintos a los pactados. Se recogen aquí y se
  // RECHAZAN abajo, antes de completar el borrador: durante meses Shopify
  // ignoró el precio que mandábamos y facturó el de catálogo sin decir nada —
  // así se perdieron los regalos de las promos (#AUR176302: papel de freidora
  // de S/0 a S/79)— y después dejó a S/ 0 las líneas libres (#AUR177461). Un
  // pedido creado con otro precio del pactado no es un fallo que se pueda
  // callar ni avisar: es un rechazo en la puerta, porque se cobra contra entrega.
  let desajustes: Awaited<ReturnType<typeof updateDraftOrder>>["priceMismatches"] = [];
  const runDraft = async (withPhone: boolean): Promise<string> => {
    const addr = { ...address, phone: withPhone ? phone : null };
    const ph = withPhone ? phone : null;
    const base = { note: input.note ?? null, appliedDiscount, currencyCode: currency };
    if (reuseExistingDraft && sourceDraftGid) {
      const upd = await updateDraftOrder({
        ...sclient,
        gid: sourceDraftGid,
        input: { ...base, lineItems: lineItemsInput, address: addr, phone: ph },
      });
      desajustes = upd.priceMismatches;
      return sourceDraftGid;
    }
    const created = await createDraftOrder({
      ...sclient,
      input: { ...base, lineItems: lineItemsInput, address: addr, phone: ph, tags: ["venta_manual"] },
    });
    desajustes = created.priceMismatches;
    draftName = created.name;
    return created.gid;
  };

  // 1) Create/update the draft, then complete it (COD ⇒ payment pending).
  let completed: Awaited<ReturnType<typeof completeDraftOrder>>;
  // Si Shopify acaba rechazando el número, el pedido se crea igual pero HAY QUE
  // DECIRLO. Callarlo es lo que hizo que un pedido llegara sin celular y la
  // asesora jurara —con razón— que lo había escrito: el aviso decía solo
  // "Pedido generado ✓" y nadie tenía forma de enterarse (#KP129725).
  let phoneRejected = false;
  try {
    try {
      draftGid = await runDraft(true);
    } catch (e: any) {
      if (/phone/i.test(String(e?.message ?? e))) {
        // Una venta no se cae por un teléfono: se crea sin él y se avisa.
        draftGid = await runDraft(false);
        phoneRejected = true;
      } else {
        throw e;
      }
    }
    // EL PRECIO SE COMPRUEBA ANTES DE COMPLETAR, no después. Hasta hoy el
    // desajuste se detectaba y se avisaba con el pedido YA creado: una frase al
    // final de «Pedido generado ✓» que nadie leyó, y cuatro ventas salieron a
    // S/ 0 (#AUR177461, #AUR177106, #KP133922, #KP134910). En contraentrega un
    // pedido con otro precio del pactado no es un aviso: es un rechazo en la
    // puerta o una venta regalada. Se rechaza aquí, se borra el borrador propio
    // —el carrito del cliente se deja sin completar, que no es nuestro— y
    // queda constancia en el lead, que es donde la asesora y el admin miran.
    if (desajustes.length) {
      let cleanup: PriceMismatchCleanup;
      if (reuseExistingDraft) {
        cleanup = "kept_cart";
      } else {
        try {
          await deleteDraftOrder({ ...sclient, draftGid: draftGid! });
          cleanup = "deleted";
        } catch {
          cleanup = "delete_failed";
        }
      }
      const rechazo = priceMismatchRejection({ desajustes, currency, draftName, cleanup });
      await admin.from("lead_calls").insert({
        lead_id: leadId,
        store_id: ctx.storeId,
        vendedora: ctx.userId,
        kind: "system",
        new_status: null,
        note: rechazo.note,
      });
      return { error: rechazo.error };
    }
    completed = await completeDraftOrder({ ...sclient, draftGid: draftGid!, paymentPending: true });
  } catch (e: any) {
    const msg = String(e?.message ?? e).toLowerCase();
    if (/already.*complet|complet.*already|has already|is complete/.test(msg)) {
      // Shopify ya lo completó (la clienta, o un primer intento que sí llegó):
      // se busca el pedido REAL del borrador. Sin él la venta quedaba en una fila
      // `draft-<id>` al lado del pedido verdadero y el canal de cierre la contaba
      // dos veces (MOM §17.3). Si Shopify no lo devuelve, queda el respaldo.
      const real = draftGid ? await getDraftOrderOrder({ ...sclient, gid: draftGid }).catch(() => null) : null;
      completed = { orderGid: real?.orderGid ?? null, orderName: real?.orderName ?? null, status: "completed" };
    } else if (/write_draft_orders|access denied|not authorized|access scope|require/.test(msg)) {
      return { error: "Falta el permiso de escritura en Shopify (write_draft_orders). Re-autoriza la tienda en Ajustes." };
    } else {
      return { error: `No se pudo generar el pedido en Shopify: ${e?.message ?? "error desconocido"}` };
    }
  }

  // 2) La fila local del pedido, SOLO si el webhook de Shopify no la trajo ya
  //    (MOM §17.3). Antes era un upsert con la etiqueta `kapso`, que en Shopify
  //    no existe: pisaba la fila real (fecha, productos con id) y la etiqueta
  //    duraba hasta la siguiente sincronización. La venta de la asesora no se
  //    decide por etiquetas: la registra `order_sales` más abajo.
  const nowIso = new Date().toISOString();
  const realOrderId = completed.orderGid ? extractNumericId(completed.orderGid) : null;
  const shopifyOrderId = realOrderId || `draft-${extractNumericId(draftGid!)}`;
  const products = lineItemsInput.map((li) => ({
    title: li.title || "Producto",
    quantity: li.quantity,
    price: li.unitPrice,
  }));
  const { id: internalOrderId, error: orderErr } = await insertOrderIfAbsent(admin, {
    store_id: ctx.storeId,
    shopify_order_id: shopifyOrderId,
    name: completed.orderName ?? `PED-${shopifyOrderId.slice(-6).toUpperCase()}`,
    created_at: nowIso,
    processed_at: nowIso,
    total_amount: amount,
    total_refunded: 0,
    currency,
    financial_status: "pending",
    cancelled_at: null,
    customer_phone: phone,
    // Lo mismo que lleva en Shopify: `venta_manual` en un borrador nuevo; el
    // carrito reusado conserva las etiquetas del suyo, que llegan con el webhook.
    tags: reuseExistingDraft ? [] : ["venta_manual"],
    promo_applied: false,
    stock_por_validar: false,
    shipping_mode: "cod",
    line_items: products,
    // El borrador no lleva la conversación de Kapso, así que Shopify la trae
    // vacía; con la del lead, el Master vería «Chatbot» hasta el webhook.
    kapso_conversation_id: null,
  });
  if (orderErr || !internalOrderId) {
    return { error: `Pedido generado en Shopify, pero no se pudo registrar localmente: ${orderErr ?? "error"}` };
  }

  const phoneNote = phoneRejected
    ? ` · ⚠️ Shopify RECHAZÓ el celular ${phone ?? ""}: el pedido quedó sin teléfono. Corrígelo en Shopify.`
    : "";
  // Un precio distinto al pactado ya no llega hasta aquí: se rechaza antes de
  // completar el borrador, con el borrador borrado y la constancia en el lead.
  return registrarVentaGenerada({
    admin,
    ctx,
    leadId,
    l,
    input,
    creds,
    tienda: "Shopify",
    internalOrderId,
    nowIso,
    phone,
    amount,
    discountAmount,
    currency,
    products,
    district,
    address1,
    address,
    origen: reuseExistingDraft ? "Carrito recuperado" : "Venta nueva",
    borradorCompletado: reuseExistingDraft && draftGid ? { draftGid, orderGid: completed.orderGid } : null,
    orderCode: completed.orderName?.trim() || null,
    phoneNote,
    generatedOrder: {
      id: shopifyOrderId,
      name: completed.orderName ?? `PED-${shopifyOrderId.slice(-6).toUpperCase()}`,
      adminUrl: realOrderId ? shopifyOrderAdminUrl(creds.shopify_domain, realOrderId) : null,
    },
  });
}

/**
 * Lo que sigue a un pedido ya creado en la tienda y registrado en `orders`,
 * IGUAL en Shopify y en WooCommerce (MOM §38.12): la fila del Master, el lead
 * ganado (con el celular tecleado si no tenía), el espejo del borrador que se
 * completó, la venta de la asesora (`lead_calls` + `order_sales`), los rollups
 * del día y la confirmación por WhatsApp. Un solo camino para las dos tiendas:
 * dos copias acabarían divergiendo, y la que se olvide de algo deja una venta
 * sin dueña.
 */
async function registrarVentaGenerada(v: {
  admin: SupabaseClient;
  ctx: AuthorizedLeadContext;
  leadId: string;
  l: { phone: string | null; wa_phone_number_id: string | null };
  input: GenerateOrderInput;
  creds: { kapso_api_key: string | null; whatsapp_phone_number_id: string | null };
  tienda: "Shopify" | "WooCommerce";
  internalOrderId: string;
  nowIso: string;
  phone: string | null;
  amount: number;
  discountAmount: number;
  currency: string;
  products: { title: string; quantity: number; price: number | null }[];
  district: string;
  address1: string;
  address: { name: string | null; address2: string | null };
  /** «Venta nueva» o «Carrito recuperado», para la nota de la venta. */
  origen: string;
  /** El borrador (carrito) de Shopify que se completó, o null. */
  borradorCompletado: { draftGid: string; orderGid: string | null } | null;
  /**
   * WooCommerce: la venta recuperó el carrito abierto del lead sin completar
   * su borrador (no hay dónde, MOM §38.12). El lead queda con el carrito
   * `completed`, como en Shopify; la copia del borrador no se toca: refleja lo
   * que dice Shopify.
   */
  carritoRecuperado?: boolean;
  /** El número del pedido para la confirmación (`#KP…`). */
  orderCode: string | null;
  /** Un aviso que va al final del mensaje (el celular rechazado por Shopify). */
  phoneNote: string;
  generatedOrder: { id: string; name: string; adminUrl: string | null; platform?: "shopify" | "woocommerce" };
  /**
   * WooCommerce: se llama apenas la venta queda registrada (`order_sales` y la
   * nota «sale»), antes de la confirmación por WhatsApp. Cierra el candado del
   * intento (MOM §38.12). Shopify no lo pasa.
   */
  onSaleRecorded?: () => Promise<void>;
}): Promise<LeadActionState> {
  const { admin, ctx, leadId, l, input, creds, tienda, internalOrderId, nowIso, phone, amount, discountAmount } = v;
  const { currency, products, district, address1, address, origen, borradorCompletado, orderCode, phoneNote } = v;

  // `order_master` NO es una vista: es una tabla derivada que alguien tiene que
  // rellenar. Hasta ahora esta acción escribía en `orders` y la fila del Master
  // aparecía segundos después, cuando el webhook de Shopify ingestaba el pedido.
  // Eso basta para el Master —nadie lo mira en ese instante— pero no para crear
  // la guía de Aliclik aquí mismo: el panel arranca buscando en `order_master` y
  // sin fila respondería "Sin acceso a este pedido", que es un error falso.
  await recomputeOrderMasterSafe(admin, [internalOrderId]);

  // 3) Lead won + draft mirror.
  //
  // EL CELULAR TECLEADO SE QUEDA EN EL LEAD cuando el lead no traía ninguno, y
  // no es cosmética: desde agosto de 2026 una parte creciente de los clientes
  // escribe con NOMBRE DE USUARIO de WhatsApp y Meta no entrega su número, así
  // que el lead nace con `phone` vacío (0% en junio-julio, 4,8% en septiembre).
  // Ese hueco cuesta tres cosas a la vez:
  //
  //   - El courier no tiene a quién llamar para coordinar la entrega.
  //   - «Venta telefónica» busca por `(store_id, phone)`, no encuentra el lead
  //     y crea uno NUEVO: la venta se le acredita a un clon sin `ad_id` y el
  //     anuncio que la trajo figura como si no hubiera vendido.
  //   - La siguiente vez que ese cliente escriba, vuelve a pasar.
  //
  // Copiarlo es seguro: medido sobre 4.465 pedidos, el número del pedido es el
  // mismo que el del lead en 4.461 (99,9%). Y solo se RELLENA el hueco — nunca
  // se pisa un número que el lead ya tenía, porque ese vino de WhatsApp y es la
  // identidad del cliente, mientras que el del formulario puede ser el de quien
  // recibe el paquete.
  const guardaTelefono = debeGuardarTelefono(l.phone, phone);
  const leadPatch = {
    has_order: true,
    order_id: internalOrderId,
    status: "pedido_generado",
    category: "won",
    needs_attention: false,
    last_interaction_at: nowIso,
    ...(borradorCompletado || v.carritoRecuperado ? { draft_order_status: "completed" } : {}),
  };
  // El teléfono se intenta APARTE del resto del parche. `leads` tiene índice
  // único en (store_id, phone), así que si un duplicado anterior ya se quedó con
  // ese número el update entero fallaría y el lead se quedaría SIN marcar como
  // ganado — sin `order_id`, sin acreditación, justo lo contrario de lo que se
  // viene a arreglar. Ante el choque se reintenta sin el teléfono: el hueco es
  // molesto, perder la venta del lead es grave.
  const leadUpdate = (async () => {
    if (guardaTelefono) {
      const { error } = await admin
        .from("leads")
        .update({ ...leadPatch, phone })
        .eq("id", leadId);
      if (!error) return;
      if (error.code !== "23505") return; // otro fallo: no se insiste
    }
    await admin.from("leads").update(leadPatch).eq("id", leadId);
  })();
  const draftMirror = borradorCompletado
    ? admin
        .from("draft_orders")
        .update({ status: "completed", completed_at: nowIso, order_gid: borradorCompletado.orderGid })
        .eq("store_id", ctx.storeId)
        .eq("draft_order_gid", borradorCompletado.draftGid)
    : null;

  // 4) Log the sale (credits the advisor in Productividad).
  const discLabel =
    discountAmount > 0
      ? input.discount?.kind === "percent"
        ? ` · desc. ${Math.min(100, input.discount.value)}% (−${currency} ${discountAmount.toFixed(2)})`
        : ` · desc. ${currency} ${discountAmount.toFixed(2)}`
      : "";
  const note = [
    `${origen} · pedido generado en ${tienda} · ${currency} ${amount.toFixed(2)}${discLabel} · contraentrega`,
    `Productos: ${products.map((p) => `${p.quantity}× ${p.title}`).join(", ")}`,
    `Entrega: ${district}${address.address2 ? " · " + address.address2 : ""}`,
  ].join(" · ");
  // Las tres escrituras (lead ganado, espejo del borrador, registro de la venta)
  // son independientes entre sí: encadenarlas solo sumaba viajes a la base
  // mientras la asesora miraba el botón en "Generando…".
  const saleLog = admin.from("lead_calls").insert({
    lead_id: leadId,
    store_id: ctx.storeId,
    vendedora: ctx.userId,
    kind: "sale",
    new_status: "pedido_generado",
    note,
  });
  // La atribución va en el mismo lote: es independiente de las otras tres y
  // esperar por ella en serie solo sumaría un viaje con la asesora mirando
  // "Generando…".
  const saleAttribution = recordOrderSale(admin, {
    orderId: internalOrderId,
    storeId: ctx.storeId,
    vendedora: ctx.userId,
    leadId,
    occurredAt: nowIso,
  });
  await Promise.all([leadUpdate, draftMirror, saleLog, saleAttribution].filter(Boolean));
  if (v.onSaleRecorded) await v.onSaleRecorded();

  // 5) Recompute today's rollups so revenue/COD reflect it now — DESPUÉS de
  // responder. Es el paso más caro de toda la acción (recorre el día entero de
  // la tienda) y nadie lo está esperando: alimenta el consolidado, no el drawer.
  // Si fallara, el siguiente sync lo recalcula igual.
  after(async () => {
    try {
      // El día LOCAL de la tienda: después de las 19:00 de Lima el día UTC ya
      // es el siguiente, y se recalculaba el día equivocado.
      await recomputeRollupsForLocalDay(admin, ctx.storeId, nowIso);
    } catch {
      /* next sync recomputes */
    }
  });

  // 6) Confirmation WhatsApp (best-effort; only if asked + a number is set).
  let confirmNote = "";
  if (input.sendConfirmation && phone) {
    const pnId = l.wa_phone_number_id ?? creds.whatsapp_phone_number_id;
    if (creds.kapso_api_key && pnId) {
      const customBody = (input.confirmationText ?? "").trim();
      const body = customBody
        ? orderCode && !customBody.includes(orderCode)
          ? `${customBody}\nCódigo de pedido: ${orderCode}`
          : customBody
        : defaultConfirmation({ name: address.name, products, amount, currency, district, address1, orderCode });
      const res = await sendWhatsappText({ apiKey: creds.kapso_api_key }, { phoneNumberId: pnId, to: phone, body });
      if (res.ok) {
        await admin.from("lead_calls").insert({
          lead_id: leadId,
          store_id: ctx.storeId,
          vendedora: ctx.userId,
          kind: "message",
          new_status: null,
          note: body,
        });
        confirmNote = " · confirmación enviada ✓";
      } else {
        confirmNote = " · (no se envió la confirmación: ventana de 24h cerrada o error)";
      }
    }
  }

  // La Lista negra con adelanto (MOM §41.11): el pedido nace, y el aviso dice
  // que no sale sin el adelanto validado.
  const pagoOnlineNote = await generatedOrderPagoOnlineNote(
    admin,
    ctx.storeId,
    [phone, l.phone],
    await addressCoverage(admin, ctx.storeId, { district: input.district, province: input.province ?? null }),
  );
  const notice = `Pedido generado ✓ · ${currency} ${amount.toFixed(2)} (contraentrega)${confirmNote}${phoneNote}${pagoOnlineNote}`;
  const confirmationSent = confirmNote.toLowerCase().includes("enviada");

  revalidateAfterResponse("/dashboard/leads", "/dashboard");
  return {
    notice,
    generatedOrder: {
      ...v.generatedOrder,
      orderId: internalOrderId,
      total: amount,
      currency,
      confirmationSent,
    },
  };
}

/**
 * «Generar pedido» en WooCommerce (MOM §38.12): la tienda ya crea sus pedidos
 * nuevos allí (`stores.platform = 'woocommerce'`). Las mismas validaciones y
 * el mismo rastro que en Shopify (`registrarVentaGenerada`); cambian dos
 * cosas:
 *
 *   · cómo se crea el pedido: `createWooSaleOrder` lo crea `pending` (que no
 *     entra al Master), compara lo que guardó WooCommerce con lo pactado con
 *     las reglas de `priceMismatches` y recién entonces lo pasa a
 *     `processing`; si no cuadra, lo borra y la venta se rechaza con el mismo
 *     texto y la misma constancia en el lead que en Shopify;
 *   · la fila local es la que escribiría la entrada (`mapWooOrder` sobre la
 *     respuesta de WooCommerce, id `wc-<clave>-<id>`, `platform =
 *     woocommerce`), insertada solo si falta: el webhook y la pasada que
 *     lleguen después la actualizan, no la duplican.
 *
 * Antes de llamar a WooCommerce toma el candado del intento, el mismo del bot
 * (`claimWooFormSale`, `bot_order_requests` con la llave `form-<requestId>`,
 * MOM §38.12 «El candado del formulario»): un doble clic no llega dos veces a
 * WooCommerce, y un POST sin respuesta deja el candado puesto hasta que
 * WordPress haya podido guardar el pedido, para que el reintento lo encuentre.
 *
 * No hay borrador que completar: el carrito de Shopify del lead solo prellenó
 * el formulario (por SKU). Si estaba abierto (según la copia local) y la venta
 * no es un «pedido nuevo», el lead queda con el carrito recuperado, como en
 * Shopify; el borrador de Shopify no se toca. Nada de aquí llama a Shopify.
 */
async function generateWooOrder(args: {
  admin: SupabaseClient;
  ctx: AuthorizedLeadContext;
  leadId: string;
  l: { phone: string | null; name: string | null; wa_phone_number_id: string | null; draft_order_gid: string | null };
  input: GenerateOrderInput;
  items: GenerateOrderInput["lineItems"];
  address1: string;
  district: string;
  woo: WooApiCreds;
}): Promise<LeadActionState> {
  const { admin, ctx, leadId, l, input, items, address1, district, woo } = args;
  // Kapso, el número de WhatsApp y la moneda. Sin renovar ningún token de
  // Shopify: esta venta no pasa por allí.
  const creds = await getStoreCreds(ctx.storeId, admin, { renewOwnApp: false });
  if (!creds) return { error: "No se pudo leer la tienda. Intenta de nuevo en unos segundos." };
  const currency = creds.currency ?? "PEN";
  // El teléfono, con la misma regla que en Shopify: normalizado, y comprobado
  // solo si lo escribió una persona.
  const phone = normalizePhone((input.phone ?? "").trim() || l.phone);
  const typedProblem = (input.phone ?? "").trim() ? peruMobileProblem(input.phone) : null;
  if (typedProblem) return { error: typedProblem };

  const lineItemsInput = items.map((li) => ({
    variantId: li.variantId ?? null,
    title: (li.title ?? "").trim(),
    quantity: Math.max(1, Math.floor(Number(li.quantity))),
    unitPrice: li.unitPrice != null ? Math.round(Number(li.unitPrice) * 100) / 100 : null,
    sku: (li.sku ?? "").trim() || null,
  }));
  // Cada línea va por SKU y con su precio fijado: un ítem manual, una
  // variación sin SKU propio o un producto sin precio se frenan antes de
  // llamar a la tienda.
  const lineasProblema = wooSaleLinesProblem(lineItemsInput);
  if (lineasProblema) return { error: lineasProblema };
  // El SKU de un producto con variaciones, sin talla ni color (19-11-2026,
  // #AUR901173: el formulario abandonado de COD Core): se frena antes de crear
  // nada en WooCommerce, en vez de crearlo y borrarlo.
  const sinVariante = variableLinesProblem(await wooVariableSkuLines(wooSaleClient(woo), lineItemsInput));
  if (sinVariante) return { error: sinVariante };
  const subtotal = Math.round(lineItemsInput.reduce((s, li) => s + (li.unitPrice ?? 0) * li.quantity, 0) * 100) / 100;
  if (subtotal <= 0) return { error: "El monto del pedido debe ser mayor a 0." };
  const { total: amount, discountAmount } = resolveOrderDiscount(subtotal, input.discount);
  if (amount <= 0) return { error: "El total del pedido no puede ser 0. Revisa el descuento." };

  const address = {
    name: (input.customerName ?? l.name ?? "").trim() || null,
    address2: (input.referencia ?? "").trim() || null,
  };
  // Sin id del formulario (un cliente viejo) cada llamada es un intento nuevo,
  // como en Shopify: el aviso de duplicado sigue siendo la red.
  const requestId = normalizeWooRequestId(input.requestId) ?? randomUUID();
  // El carrito del lead, como en Shopify: «Carrito recuperado» solo si estaba
  // abierto (la copia local de su borrador) y la venta no es un pedido nuevo.
  // Se decide ANTES de crear el pedido: su canal sale de aquí (owner,
  // 23-10-2026: el carrito completado es «Web · carrito completado», como el
  // borrador reusado de Shopify).
  let carritoAbierto = false;
  if (l.draft_order_gid && !input.noReutilizarBorrador) {
    const { data: carrito } = await admin
      .from("draft_orders")
      .select("status")
      .eq("store_id", ctx.storeId)
      .eq("draft_order_gid", l.draft_order_gid)
      .maybeSingle();
    const estado = String((carrito as { status?: string | null } | null)?.status ?? "").toLowerCase();
    carritoAbierto = estado === "open" || estado === "invoice_sent";
  }
  const { body, expected } = buildWooSaleOrder({
    leadId,
    requestId,
    channel: carritoAbierto ? WOO_CART_SALE_CHANNEL : WOO_SALE_CHANNEL,
    lines: lineItemsInput,
    discountAmount,
    address: {
      name: address.name,
      phone,
      address1,
      address2: address.address2,
      city: district,
      province: (input.province ?? "").trim() || null,
    },
    note: input.note ?? null,
  });
  // EL CANDADO DEL INTENTO (MOM §38.12, 25-10-2026), el mismo del bot
  // (`bot_order_requests`, 0277, con la llave `form-<requestId>`): dos llamadas
  // a la vez con este id no llegan las dos a WooCommerce, y un POST sin
  // respuesta deja el candado puesto hasta que WordPress haya podido guardar el
  // pedido, para que el reintento lo encuentre en vez de crear otro.
  const guard = await claimWooFormSale({ admin, storeId: ctx.storeId, requestId, bodyHash: expected.fingerprint });
  if (guard.kind === "busy" || guard.kind === "expired" || guard.kind === "error") return { error: guard.message };
  const claim = guard.kind === "claim" ? guard.claim : null;

  const outcome = await createWooSaleOrder({
    client: wooSaleClient(woo),
    body,
    expected,
    requestId,
    // El pedido que ya creó un intento anterior de este formulario: se lee por
    // su id a cualquier edad, antes que la búsqueda de las últimas 2 horas.
    knownOrderId: claim?.wooOrderId ?? null,
    // Primera vez que el candado ve este formulario: nada que buscar en WooCommerce.
    firstAttempt: claim != null && claim.attempts === 1 && claim.wooOrderId == null && input.requestIdSent !== true,
    onCreated: claim ? (wooId) => noteWooFormOrder(admin, claim, wooId) : undefined,
  });

  // El candado: un POST sin respuesta lo deja puesto (re-armado desde ahora);
  // un pedido vivo lo cierra con el pedido; lo demás lo suelta (`failed`) y el
  // reintento lo retoma enseguida. Si la base no contesta, el candado vence
  // solo (`BOT_ORDER_CLAIM_TTL_MS`) y el reintento lee el pedido por su id.
  const guardLog = (paso: string) => (e: unknown) =>
    console.error(`[woo-form-guard] ${JSON.stringify({ event: `${paso}_failed`, store: ctx.storeId, error: e instanceof Error ? e.message.slice(0, 120) : "error" })}`);
  if (claim && outcome.kind !== "created" && outcome.kind !== "adopted") {
    if (outcome.kind === "error" && outcome.postUnanswered) {
      await rearmWooFormClaim(admin, claim).catch(guardLog("rearm"));
    } else {
      const code =
        outcome.kind === "price" ? "price_mismatch" : outcome.kind === "lines" ? "order_mismatch" : outcome.kind === "conflict" ? "conflict" : "woocommerce_unavailable";
      await releaseWooFormClaim(admin, claim, code).catch(guardLog("release"));
    }
  }

  /** La constancia en el lead, donde la asesora y el admin miran. */
  const constancia = (note: string) =>
    admin.from("lead_calls").insert({
      lead_id: leadId,
      store_id: ctx.storeId,
      vendedora: ctx.userId,
      kind: "system",
      new_status: null,
      note,
    });

  if (outcome.kind === "price" || outcome.kind === "lines") {
    // Como en Shopify: rechazo en la puerta, el pedido pendiente borrado (o
    // anulado, si un plugin ya lo dejó vivo) y la constancia en el lead.
    const rechazo =
      outcome.kind === "price"
        ? priceMismatchRejection({
            desajustes: outcome.desajustes,
            currency,
            draftName: outcome.orderLabel,
            tienda: "WooCommerce",
            limpieza: wooCleanupText(outcome.cleanup, outcome.orderLabel),
          })
        : wooLineRejection({ problemas: outcome.problemas, orderLabel: outcome.orderLabel, cleanup: outcome.cleanup });
    await constancia(rechazo.note);
    return { error: rechazo.error };
  }
  if (outcome.kind === "conflict") {
    // El pedido de un intento anterior está vivo, pero no es lo que dice el
    // formulario ahora: ni se registra como esta venta ni se crea otro.
    const rechazo = wooConflictRejection({
      orderLabel: outcome.orderLabel,
      lineas: outcome.lineas,
      desajustes: outcome.desajustes,
      currency,
    });
    await constancia(rechazo.note);
    return { error: rechazo.error };
  }
  if (outcome.kind === "error") {
    // Un POST sin respuesta (y el pedido sin aparecer): con el candado, la
    // asesora espera a que WordPress termine; sin él (sin la 0277), el texto
    // de siempre.
    if (outcome.postUnanswered && claim) return { error: wooFormPostUnansweredText(outcome.message) };
    const limpieza = outcome.cleanup ? ` ${wooCleanupText(outcome.cleanup, outcome.orderLabel)}` : "";
    return { error: `${outcome.message}${limpieza}` };
  }

  const order = outcome.order;
  const adoptado = outcome.kind === "adopted";
  const row = mapWooOrder(order, { id: ctx.storeId, woo_site_key: woo.siteKey });
  // Vivo: el candado se cierra con el pedido (`done`) recién cuando la venta
  // quedó registrada (`onSaleRecorded`), o al salir por cualquier otro camino
  // (`finally`). Mientras tanto sigue `processing` y otro clic con este intento
  // recibe «ya se está generando»: si lo retomara antes de `order_sales`,
  // adoptaría el pedido sin ver la venta y la registraría otra vez (dos notas
  // «sale» y dos WhatsApp de confirmación). Si la función se corta, el candado
  // vence solo y el reintento lee el pedido por su id.
  let candadoCerrado = false;
  const cerrarCandado = async () => {
    if (!claim || candadoCerrado) return;
    candadoCerrado = true;
    const numero = String(order.number ?? "").trim().replace(/^#/, "") || String(order.id);
    await finishWooFormClaim(admin, claim, {
      wooOrderId: Number.isInteger(Number(order.id)) && Number(order.id) > 0 ? Number(order.id) : null,
      orderId: row?.shopify_order_id ?? `wc-${woo.siteKey}-${order.id}`,
      orderName: row?.name ?? `#${numero}`,
      total: row?.total_amount ?? null,
      currency: row?.currency ?? currency,
    }).catch(guardLog("done"));
  };
  try {
    if (!row) {
      return { error: "WooCommerce devolvió el pedido en un estado que no entra al Master. Revísalo en WooCommerce." };
    }
    const adminUrl = wooOrderAdminUrl(woo.siteUrl, order.id);
    const total = row.total_amount ?? amount;
    // La fila que escribiría la entrada, solo si el webhook no la trajo ya.
    const { id: internalOrderId, error: orderErr } = await insertOrderIfAbsent(admin, { ...row });
    if (orderErr || !internalOrderId) {
      return {
        error: `Pedido ${row.name} generado en WooCommerce, pero no se pudo registrar localmente: ${orderErr ?? "error"}. Entra al Master con la sincronización.`,
      };
    }

    // Un reintento que encontró el pedido de su intento anterior (con lo mismo
    // que pide el formulario ahora): si ese intento ya dejó la venta
    // registrada, no se registra dos veces.
    if (adoptado) {
      const { data: venta } = await admin.from("order_sales").select("order_id").eq("order_id", internalOrderId).maybeSingle();
      if (venta) {
        revalidateAfterResponse("/dashboard/leads");
        return {
          notice: `Pedido ya generado ✓ · ${row.name}: este intento ya lo había creado en WooCommerce, no se creó otro.`,
          generatedOrder: {
            id: row.shopify_order_id,
            platform: "woocommerce",
            orderId: internalOrderId,
            name: row.name ?? row.shopify_order_id,
            total,
            currency,
            adminUrl,
            confirmationSent: false,
          },
        };
      }
    }

    // Adoptado o creado, el pedido es exactamente lo que dice el formulario
    // (misma huella, mismos precios): la nota y la confirmación salen de él.
    const products = lineItemsInput.map((li) => ({ title: li.title || "Producto", quantity: li.quantity, price: li.unitPrice }));
    const origen = carritoAbierto ? "Carrito recuperado" : "Venta nueva";
    return await registrarVentaGenerada({
      admin,
      ctx,
      leadId,
      l,
      input,
      creds,
      tienda: "WooCommerce",
      internalOrderId,
      nowIso: new Date().toISOString(),
      phone,
      amount: total,
      discountAmount,
      currency,
      products,
      district,
      address1,
      address,
      origen: adoptado ? `${origen} (de un intento anterior)` : origen,
      borradorCompletado: null,
      carritoRecuperado: carritoAbierto,
      orderCode: row.name,
      phoneNote: "",
      generatedOrder: { id: row.shopify_order_id, name: row.name ?? row.shopify_order_id, adminUrl, platform: "woocommerce" },
      onSaleRecorded: cerrarCandado,
    });
  } finally {
    await cerrarCandado();
  }
}

// ===========================================================================
// Agente de voz para leads (MOM §33) — panel del drawer de Leads.
//
// Dos acciones: leer lo que el agente ya hizo con el lead, y probar el agente
// con la ficha de ESTE lead llamando a quien prueba, sin escribir nada sobre
// él. A ciegas a propósito (§33.3): el panel no dice si el lead entra a la
// cola ni a qué brazo del sorteo cayó, y no hay llamada a mano. Una asesora
// que sabe «a este lo llama el agente» o «este es de control» lo trabaja
// distinto, y la comparación deja de medir al agente: quién llama y cuándo lo
// decide solo el barrido. Sin revalidatePath, como el resto de las acciones.
// ===========================================================================

/** Lo que muestra el panel. Lectura: va por /api/leads/read, no escribe. */
export async function loadLeadVoicePanel(
  leadId: string,
): Promise<{ data: LeadVoicePanelData } | { error: string }> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const admin = createAdminSupabase();
  // Una tienda que no se puede leer (o pre-0247, sin las columnas) deja el
  // agente como apagado, no un error en cada drawer.
  const store = await loadLeadVoiceStore(admin, ctx.storeId).catch(() => null);
  const [{ data: callRows }, { data: optRow }] = await Promise.all([
    admin
      .from("voice_calls")
      .select("id, mode, status, outcome, queued_at, outcome_payload, error")
      .eq("lead_id", leadId)
      .eq("purpose", LEAD_VOICE_PURPOSE)
      .order("queued_at", { ascending: false })
      .limit(10),
    // Aparte del lead del drawer: pre-0247 la columna no existe y esta lectura
    // falla sola (= no pidió nada) sin tumbar el panel.
    admin.from("leads").select("contact_opt_out_at").eq("id", leadId).maybeSingle(),
  ]);
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    data: {
      enabled: store?.settings.enabled ?? false,
      configured: leadVoiceConfigured(),
      optOut: Boolean((optRow as { contact_opt_out_at?: string | null } | null)?.contact_opt_out_at),
      calls: ((callRows ?? []) as {
        id: string;
        mode: "real" | "test";
        status: string;
        outcome: string | null;
        queued_at: string;
        outcome_payload: Record<string, unknown> | null;
        error: string | null;
      }[]).map(
        (c): LeadVoiceCallSummary => ({
          id: c.id,
          mode: c.mode,
          status: c.status,
          outcome: c.outcome,
          queued_at: c.queued_at,
          resumen: text(c.outcome_payload?.resumen),
          motivo: text(c.outcome_payload?.motivo),
          error: c.error,
        }),
      ),
    },
  };
}

/**
 * Prueba el agente con la ficha y el chat de ESTE lead llamando a quien prueba.
 * Modo prueba: nada se escribe sobre el lead (§33). No exige el agente
 * encendido ni que el lead sea elegible: sirve para escucharlo antes de
 * encenderlo. Lo que NO deja: marcar el número del lead (sería llamarlo a mano
 * por fuera del sorteo, y su «no me llamen» se perdería por ser prueba) ni un
 * número que pidió no ser contactado en esta tienda.
 */
export async function probarAgenteLeadEnMiTelefono(leadId: string, phone: string): Promise<LeadActionState> {
  const ctx = await authorizeLead(leadId);
  if (!ctx) return { error: "Sin acceso a este lead." };
  const tel = leadVoicePhone(phone);
  if (!tel) return { error: "Escribe tu celular peruano: 9 dígitos que empiezan en 9." };
  const admin = createAdminSupabase();
  // El permiso de la organización de ESTE lead, no la unión de todas las tuyas.
  const { data: storeOrg } = await admin.from("stores").select("org_id").eq("id", ctx.storeId).maybeSingle();
  const orgId = (storeOrg as { org_id?: string | null } | null)?.org_id;
  if (!orgId || !(await hasOrgPermission(orgId, "master.edit"))) {
    return { error: "Tu rol no permite probar el agente." };
  }
  const store = await loadLeadVoiceStore(admin, ctx.storeId);
  if (!store) return { error: "Tienda no encontrada." };
  const { data: row } = await admin
    .from("leads")
    .select(
      "id, store_id, phone, name, status, category, has_order, order_id, source, ad_id, inbound_count, " +
        "first_seen_at, last_inbound_at, claimed_at, next_followup_at, handoff_at, first_inbound_text, district, " +
        "ad_headline, kapso_conversation_id",
    )
    .eq("id", leadId)
    .maybeSingle();
  if (!row) return { error: "Lead no encontrado." };
  const lead = row as unknown as Omit<LeadVoiceQueueEntry["lead"], "contact_opt_out_at">;
  if (leadVoicePhone(lead.phone) === tel) {
    return { error: "Ese es el número del lead. Usa tu propio celular: la prueba nunca llama al lead." };
  }
  // Tampoco el de OTRO lead de la tienda: recibiría la ficha y el chat de este
  // (datos ajenos) y sería una llamada por fuera del sorteo.
  const { data: otroLead, error: otroLeadError } = await admin
    .from("leads")
    .select("id")
    .eq("store_id", store.id)
    .in("phone", [tel, tel.slice(2)])
    .limit(1);
  if (otroLeadError) return { error: "No se pudo revisar el número. Intenta de nuevo." };
  if ((otroLead ?? []).length > 0) {
    return { error: "Ese número es de un lead de la tienda. Usa tu propio celular." };
  }
  // Un número que pidió no ser contactado no recibe ni una prueba. Si la
  // lista no se puede leer, no se llama.
  let noLlamar: Set<string>;
  try {
    noLlamar = await loadDoNotCallPhones(admin, store.id);
  } catch {
    return { error: "No se pudo revisar la lista «no llamar». Intenta de nuevo." };
  }
  const { data: optOutRow, error: optOutError } = await admin
    .from("leads")
    .select("id")
    .eq("store_id", store.id)
    .eq("phone", tel)
    .not("contact_opt_out_at", "is", null)
    .limit(1);
  if (optOutError) return { error: "No se pudo revisar la lista «no llamar». Intenta de nuevo." };
  if (noLlamar.has(zadarmaLocalPeru(tel) ?? "") || (optOutRow ?? []).length > 0) {
    return { error: "Ese número pidió no ser contactado. Usa otro celular." };
  }
  // La ficha sale de este lead como si fuera su primera llamada.
  const entry: LeadVoiceQueueEntry = {
    lead: { ...lead, contact_opt_out_at: null },
    kind: "primera",
    arm: "tratamiento",
    attempt: 1,
    campaignId: null,
  };
  const now = new Date();
  const context = await buildLeadContext(admin, store, entry, now, "test");
  const placed = await placeLeadCall(
    admin,
    { storeId: store.id, leadId, phone: tel, mode: "test", triggeredBy: ctx.userId, context },
    now,
  );
  if (!placed.ok) return { error: placed.error };
  return { notice: "Te llama el agente de leads. Es una prueba: nada se escribe sobre el lead." };
}
