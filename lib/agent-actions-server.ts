import "server-only";

// Lo de afuera de las acciones del agente de IA (MOM §42.9; 0323): los permisos
// de quien lo conectó, Kapso y Aliclik. La orquestación y los frenos viven en
// lib/agent-actions-flow.ts; aquí solo se enchufan las funciones de siempre:
//
//   · permisos: los mismos tres orígenes que la pantalla (`memberships`,
//     `user_permissions` y `membership_roles` de ESA organización), leídos con
//     service_role filtrando por la persona y la organización del token;
//   · WhatsApp: `sendWhatsappText`, el mismo envío que Leads;
//   · guía: `aliclikContextFor` + `previewAliclikGuideFor` +
//     `aliclikCreateGates` + `createAliclikGuideFor`, el camino del botón y del
//     envío programado, sin persona (`userId` null: el agente no puede
//     justificar otra salida ni levantar excepciones) y con origen `agente_ia`;
//   · lo que sostiene la guía (MOM §42.15): el pedido, el Chatby y el Kapso de la
//     clienta, leídos en el momento, y el registro de su confirmación
//     (`register_confirmation_attempt_v2`, el mismo de la mesa y de Chatby).

import type { SupabaseClient } from "@supabase/supabase-js";
import { getStoreCreds } from "@/lib/ingest";
import { permissionsFor, type Permission } from "@/lib/permissions";
import { fetchChatbyConversation } from "@/lib/chatby-api";
import { CHATBY_PIN_MAX_DAYS_BEFORE_ORDER, chatbyOperationId, type ChatbyCandidate } from "@/lib/chatby-autoconfirm";
import type { ChatbyMessage } from "@/lib/chatby-conversation";
import { env } from "@/lib/env";
import { fetchConversationTranscript, fetchLastInboundAt, listConversationsByPhone, mergeTranscripts, sendWhatsappText, type ConversationMessage } from "@/lib/kapso";
import { normalizePhone } from "@/lib/phone";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import {
  aliclikContextFor,
  aliclikCreateGates,
  aliclikReadScopeFor,
  createAliclikGuideFor,
  previewAliclikGuideFor,
  type AliclikGuideOrigin,
} from "@/lib/aliclik-guide";
import { sundayPickupNotice } from "@/lib/aliclik-dispatch-date";
import { autoTransport } from "@/lib/aliclik-scheduled";
import { AGENT_EVENT_SOURCE, AGENT_GUIDE_ORIGIN_KIND } from "@/lib/agent-actions";
import { duplicateItems, sharesDuplicateItem } from "@/lib/aliclik-duplicate";
import { AGENT_CHAT_SALE_MAX_HOURS, agentChatMessages, isChatSale, type AgentConfirmation, type AgentGuideFacts } from "@/lib/agent-guide-confirmation";
import {
  createAgentActions,
  type AgentActions,
  type AgentActionsExternal,
  type AgentGuideCreated,
  type AgentGuideQuote,
  type AgentOrderRef,
} from "@/lib/agent-actions-flow";
import type { OrderMasterRow } from "@/lib/types";

/** Los permisos efectivos de una persona en una organización, leídos con service_role. */
export async function agentCreatorPermissions(admin: SupabaseClient, orgId: string, userId: string): Promise<Set<Permission> | null> {
  const [membership, grants, functions] = await Promise.all([
    admin.from("memberships").select("role").eq("org_id", orgId).eq("user_id", userId).maybeSingle(),
    admin.from("user_permissions").select("permission,granted").eq("org_id", orgId).eq("user_id", userId),
    admin.from("membership_roles").select("role").eq("org_id", orgId).eq("user_id", userId),
  ]);
  if (membership.error) return null;
  const role = (membership.data as { role?: string } | null)?.role;
  if (!role) return new Set<Permission>();
  // Como la pantalla (lib/permissions-access.ts): sin esas tablas, los permisos salen solo del rol.
  return permissionsFor(
    [role],
    grants.error ? [] : ((grants.data ?? []) as { permission: string; granted: boolean | null }[]).map((g) => ({ permission: g.permission, granted: g.granted ?? true })),
    functions.error ? [] : ((functions.data ?? []) as { role: string }[]).map((r) => r.role),
  );
}

type GuideSetup =
  | { ok: true; ctx: NonNullable<Awaited<ReturnType<typeof aliclikContextFor>>["ctx"]>; scope: NonNullable<Awaited<ReturnType<typeof aliclikReadScopeFor>>["scope"]> }
  | { ok: false; code: string; message: string };

/** El pedido leído de nuevo, la organización de Aliclik y su cliente. */
async function guideSetup(admin: SupabaseClient, order: AgentOrderRef): Promise<GuideSetup> {
  const { data, error } = await admin.from("order_master").select("*").eq("order_id", order.orderId).eq("store_id", order.storeId).maybeSingle();
  if (error || !data) return { ok: false, code: "base_no_disponible", message: "No se pudo leer el pedido ahora. Reintenta en unos segundos." };
  const resolved = await aliclikReadScopeFor(admin, order.storeId);
  if (!resolved.scope) return { ok: false, code: "base_no_disponible", message: resolved.error ?? "No se pudo leer la organización de la tienda." };
  const { ctx, error: ctxError } = await aliclikContextFor(data as OrderMasterRow, null, { blockAgencia: true });
  if (!ctx) return { ok: false, code: "regla_kapta", message: ctxError ?? "No se pudo preparar la conexión con Aliclik." };
  return { ok: true, ctx, scope: resolved.scope };
}

function origin(reason: string, scheduledOn: string): AliclikGuideOrigin {
  return { kind: AGENT_GUIDE_ORIGIN_KIND, scheduledOn, reason };
}

async function quoteGuide(admin: SupabaseClient, order: AgentOrderRef, today: string, coordinate: string | null): Promise<AgentGuideQuote> {
  const setup = await guideSetup(admin, order);
  if (!setup.ok) return setup;
  const preview = await previewAliclikGuideFor(setup.ctx, { modality: "cod", coordinate }, setup.scope);
  if (!preview.ok) {
    if (preview.notReady) return { ok: false, code: "sin_direccion_todavia", message: preview.error ?? "Shopify todavía no manda la dirección. Reintenta en unos minutos." };
    if (preview.needsCoordinate) {
      return { ok: false, code: "sin_ubicacion", message: "El pedido no tiene la ubicación (coordenada) que Aliclik exige y la clienta no la mandó por WhatsApp: que una persona la complete en la ficha." };
    }
    if (preview.pinSinCorroborar) return { ok: false, code: "pin_sin_respaldo", message: preview.pinSinCorroborar };
    return { ok: false, code: "no_cotiza", message: preview.error ?? "Aliclik no cotizó este envío." };
  }
  if (preview.writeBlocked) return { ok: false, code: "escritura_cerrada", message: preview.writeBlocked };
  if (preview.additionalOutput && (preview.additionalOutput.blocked || preview.additionalOutput.requiresReason)) {
    return { ok: false, code: "otra_salida", message: `${preview.additionalOutput.message} El agente no escribe motivos: lo decide una persona.` };
  }
  // Las compuertas de la creación (venta anulada, pago adelantado, rechazos,
  // duplicados, riesgo, salidas), sin crear nada: lo que dice la vista previa
  // es lo que hará la creación.
  const gates = await aliclikCreateGates(setup.ctx, {}, setup.scope, origin("", today));
  if (!gates.ok) return { ok: false, code: gates.kaptaBlock ? "regla_kapta" : "base_no_disponible", message: gates.error };
  const transport = autoTransport(preview.couriers);
  if (!transport) return { ok: false, code: "sin_courier", message: "Ninguna transportadora de Aliclik se puede agendar ahora para este destino." };
  const warnings = [...(preview.warnings ?? [])];
  if (preview.dispatch?.fallsOnSunday) warnings.push(sundayPickupNotice(preview.dispatch.date));
  return {
    ok: true,
    transportId: transport.transportId,
    transportName: transport.transportName ?? null,
    deliveryCost: transport.deliveryCost,
    collectTotal: preview.collectTotal ?? null,
    orderTotal: preview.orderTotal ?? null,
    warnings,
    pickupDate: preview.dispatch?.date ?? null,
  };
}

async function createGuide(
  admin: SupabaseClient,
  order: AgentOrderRef,
  quote: { transportId: number; collectTotal: number | null },
  how: { reason: string; scheduledOn: string; coordinate: string | null },
): Promise<AgentGuideCreated> {
  const setup = await guideSetup(admin, order);
  if (!setup.ok) return { status: setup.code === "regla_kapta" ? "rechazada" : "error", code: setup.code, orderNumber: null, message: setup.message };
  const result = await createAliclikGuideFor(
    setup.ctx,
    { transportId: quote.transportId, expectedCollectTotal: quote.collectTotal, note: null, coordinate: how.coordinate },
    setup.scope,
    origin(how.reason, how.scheduledOn),
    // De dónde salió el GPS (`payload.gps`); el del pedido lo rotula la creación.
    how.coordinate ? { source: "whatsapp" } : null,
  );
  if (result.locked) {
    return { status: "rechazada", code: "otra_creacion_en_curso", orderNumber: null, message: result.error ?? "Otra creación de la guía de este pedido está en curso." };
  }
  if (result.timedOut) {
    return { status: "incierta", code: "sin_respuesta_aliclik", orderNumber: result.orderNumber ?? null, message: `Aliclik no respondió a tiempo y pudo haberla creado. ${result.error ?? ""}`.trim() };
  }
  if (result.error && result.orderNumber) {
    return {
      status: "incierta",
      code: "no_guardada",
      orderNumber: result.orderNumber,
      message: `Se creó en Aliclik (${result.orderNumber}) pero no se guardó en Kapta: que una persona la vincule.`,
    };
  }
  if (result.error) return { status: result.kaptaBlock ? "rechazada" : "error", code: result.kaptaBlock ? "regla_kapta" : "guia_no_creada", orderNumber: null, message: result.error };
  return { status: "hecha", code: null, orderNumber: result.orderNumber ?? null, message: result.notice ?? null };
}

// ---------------------------------------------------------------------------
// Lo que sostiene la guía por su cuenta (MOM §42.15)
// ---------------------------------------------------------------------------

const FACTS_UNREADABLE = { ok: false as const, code: "base_no_disponible", message: "No se pudo leer el pedido ahora. Reintenta en unos segundos." };
const CHAT_UNREADABLE = {
  ok: false as const,
  code: "chat_no_disponible",
  message: "No se pudo leer la conversación completa de la clienta ahora, y sin ella no se sabe si escribió algo más. Reintenta en unos minutos.",
};

/** Las conversaciones de Kapso que se leen de una clienta: Kapso parte un mismo chat en varias. */
const KAPSO_CONVERSATIONS_MAX = 10;

/**
 * Lo que la clienta escribió en Chatby y en Kapso en esta compra. Un chat que
 * la tienda no tiene (sin clave) no cuenta; uno que no se pudo leer es un error:
 * ahí podría estar el «ya no lo quiero». null: no se pudo leer.
 */
async function readChats(admin: SupabaseClient, order: AgentOrderRef, phone: string, createdAt: string): Promise<AgentGuideFacts["messages"] | null> {
  const chatby = async (): Promise<readonly ChatbyMessage[] | null> => {
    const c = await fetchChatbyConversation({ phone, apiKey: env.chatbyApiKey() });
    if (c.status === "ok") return c.messages;
    return c.status === "error" ? null : [];
  };
  const kapso = async (): Promise<ConversationMessage[] | null> => {
    const creds = await getStoreCreds(order.storeId, admin);
    if (!creds?.kapso_api_key) return [];
    const opts = { apiKey: creds.kapso_api_key };
    const conversations = await listConversationsByPhone(opts, phone, null, true);
    // Las que siguieron vivas en esta compra: su ubicación pudo llegar unos días antes del pedido (`chatbyGuidePin`).
    const since = new Date(Date.parse(createdAt) - CHATBY_PIN_MAX_DAYS_BEFORE_ORDER * 86_400_000).toISOString().slice(0, 10);
    const alive = conversations.filter((c) => c.id && (!c.last_active_at || String(c.last_active_at) >= since));
    if (alive.length > KAPSO_CONVERSATIONS_MAX) return null;
    return mergeTranscripts(await Promise.all(alive.map((c) => fetchConversationTranscript(opts, String(c.id), 3))));
  };
  const [a, b] = await Promise.all([chatby().catch(() => null), kapso().catch(() => null)]);
  return a && b ? agentChatMessages(a, b) : null;
}

const FACTS_MASTER_COLUMNS =
  "order_id,store_id,macro_stage,macro_substage,shipping_mode,coverage,region,province,district,address,reference,payment_state,customer_phone," +
  "latitude,longitude,geo_source,dispatch_scheduled_on,sales_channel";

/** Las etapas en que un pedido todavía va a llegarle a la clienta. */
const ON_ITS_WAY_STAGES = ["preparacion", "por_despachar", "en_curso"];

/**
 * El otro pedido de la clienta que ya se prepara o va en camino con alguno de los
 * mismos productos, o null; `undefined` si no se pudo leer. El freno de §8.3 solo
 * mira paquetes que ya salieron: a #KP217406 le creó la guía con la de #KP216615,
 * igual, creada y sin despachar (28-12-2026). Si los productos no se pueden
 * comparar, cuenta como repetido: lo ve una persona.
 */
async function findRepeatedOrder(
  admin: SupabaseClient,
  order: AgentOrderRef,
  others: readonly { order_id: string; order_name: string | null; store_id: string }[],
): Promise<string | null | undefined> {
  if (!others.length) return null;
  const { data: rows, error: itemsError } = await admin.from("orders").select("id,line_items").in("id", [order.orderId, ...others.map((o) => o.order_id)]);
  if (itemsError || !rows) return undefined;
  const items = new Map((rows as { id: string; line_items: unknown }[]).map((r) => [r.id, duplicateItems(r.line_items)]));
  const mine = items.get(order.orderId);
  const same = others.find((o) => {
    const hers = items.get(o.order_id);
    return !mine || !hers || sharesDuplicateItem(mine, hers, o.store_id === order.storeId) !== false;
  });
  return same ? (same.order_name ?? "sin número") : null;
}

/** El pedido y los dos chats, para decidir la guía. */
async function guideFacts(
  admin: SupabaseClient,
  order: AgentOrderRef,
  opts: { onlyForPoint: boolean },
): Promise<{ ok: true; facts: AgentGuideFacts } | { ok: false; code: string; message: string }> {
  const [master, sale, contacts, draft] = await Promise.all([
    admin.from("order_master").select(FACTS_MASTER_COLUMNS).eq("order_id", order.orderId).eq("store_id", order.storeId).maybeSingle(),
    admin
      .from("orders")
      .select("name,created_at,cancelled_at,total_amount,total_refunded,currency,shopify_note")
      .eq("id", order.orderId)
      .maybeSingle(),
    admin.from("order_events").select("note").eq("order_id", order.orderId).eq("kind", "confirmation_contact").limit(200),
    admin.from("shalom_order_drafts").select("order_id").eq("order_id", order.orderId).limit(1),
  ]);
  if (master.error || sale.error || contacts.error || draft.error || !master.data || !sale.data) return FACTS_UNREADABLE;
  const row = master.data as unknown as ChatbyCandidate["master"] & {
    latitude: number | null;
    longitude: number | null;
    geo_source: string | null;
    dispatch_scheduled_on: string | null;
    sales_channel: string | null;
  };
  const saleRow = sale.data as unknown as ChatbyCandidate["order"];
  const hasCoordinate = row.latitude != null && row.longitude != null;
  const phone = normalizePhone(row.customer_phone ?? order.customerPhone);

  let messages: AgentGuideFacts["messages"] = [];
  let otherOrders: string[] = [];
  let previousOrdersAt: string[] = [];
  let repeatedOrder: string | null = null;
  if (phone && !(opts.onlyForPoint && hasCoordinate)) {
    const read = await readChats(admin, order, phone, saleRow.created_at);
    if (!read) return CHAT_UNREADABLE;
    messages = read;
  }
  if (phone && !opts.onlyForPoint) {
    // Las dos marcas comparten el Chatby: un «confirmo» puede ser de la otra tienda.
    const { data: store, error: storeError } = await admin.from("stores").select("org_id").eq("id", order.storeId).maybeSingle();
    const { data: siblings, error: siblingsError } = store
      ? await admin.from("stores").select("id").eq("org_id", (store as { org_id: string }).org_id)
      : { data: null, error: null };
    if (storeError || siblingsError || !siblings) return FACTS_UNREADABLE;
    const theirs = (columns: string) =>
      admin
        .from("order_master")
        .select(columns)
        .in("store_id", (siblings as { id: string }[]).map((x) => x.id))
        .in("customer_phone", [phone, phone.replace(/^51(?=9\d{8}$)/, "")])
        .neq("order_id", order.orderId);
    const { data: others, error: othersError } = await theirs("order_name").eq("macro_stage", "por_confirmar").limit(20);
    if (othersError) return FACTS_UNREADABLE;
    otherOrders = ((others ?? []) as unknown as { order_name: string | null }[]).map((o) => o.order_name ?? "sin número");
    const { data: onTheWay, error: onTheWayError } = await theirs("order_id,order_name,store_id").in("macro_stage", ON_ITS_WAY_STAGES).limit(50);
    if (onTheWayError) return FACTS_UNREADABLE;
    const repeated = await findRepeatedOrder(admin, order, (onTheWay ?? []) as unknown as { order_id: string; order_name: string | null; store_id: string }[]);
    if (repeated === undefined) return FACTS_UNREADABLE;
    repeatedOrder = repeated;
    // En una venta por chat el «sí» es de antes del pedido: si en esas horas se
    // registró otro, en la etapa que esté, pudo ser el de aquel.
    if (isChatSale(row.sales_channel)) {
      const since = new Date(Date.parse(saleRow.created_at) - AGENT_CHAT_SALE_MAX_HOURS * 3600_000).toISOString();
      const { data: recent, error: recentError } = await theirs("order_created_at").gte("order_created_at", since).limit(50);
      if (recentError) return FACTS_UNREADABLE;
      previousOrdersAt = ((recent ?? []) as unknown as { order_created_at: string }[])
        .map((o) => o.order_created_at)
        .filter((x) => Date.parse(x) <= Date.parse(saleRow.created_at));
    }
  }
  return {
    ok: true,
    facts: {
      candidate: {
        master: row,
        order: saleRow,
        contactNotes: ((contacts.data ?? []) as { note: string | null }[]).map((c) => c.note),
      },
      scheduledOn: row.dispatch_scheduled_on,
      hasShalomDraft: (draft.data ?? []).length > 0,
      point: { hasCoordinate, source: row.geo_source },
      otherOrders,
      salesChannel: row.sales_channel,
      previousOrdersAt,
      repeatedOrder,
      messages,
    },
  };
}

/** La confirmación, por el registro atómico de la mesa (§6.1). El mismo mensaje da siempre el mismo intento: no se duplica. */
async function registerConfirmation(
  admin: SupabaseClient,
  order: AgentOrderRef,
  input: { confirmation: AgentConfirmation; note: string; agent: string },
  now: Date,
): Promise<string | null> {
  const c = input.confirmation;
  const { error } = await admin.rpc("register_confirmation_attempt_v2", {
    p_store_id: order.storeId,
    p_order_id: order.orderId,
    p_actor: null,
    // Con un mensaje de Chatby, el mismo id que usaría la pasada de Chatby.
    p_operation_id: chatbyOperationId(order.orderId, c.channel === "chatby" ? c.id : `kapso:${c.id}`),
    p_result: "confirmado",
    p_channel: "mensaje",
    p_note: input.note,
    p_next_contact_on: null,
    p_occurred_at: now.toISOString(),
    p_reminder_due_at: null,
    p_source: AGENT_EVENT_SOURCE,
    p_payload_extra: { agente: { label: input.agent, chat: c.channel, message_id: c.id, message_at: c.at, ...(c.button ? { button: true } : {}), ...(c.sale ? { sale: true } : {}), ...(c.payment ? { payment: true } : {}) } },
  });
  if (error) return error.message;
  await recomputeOrderMasterSafe(admin, [order.orderId]);
  return null;
}

/** Las acciones del agente con lo de verdad. Una por llamada a `/api/mcp`. */
export function agentActionsFor(admin: SupabaseClient, now: () => Date = () => new Date()): AgentActions {
  const ext: AgentActionsExternal = {
    admin,
    now,
    permissions: (orgId, userId) => agentCreatorPermissions(admin, orgId, userId),
    kapso: {
      creds: async (storeId) => {
        const creds = await getStoreCreds(storeId, admin);
        return creds?.kapso_api_key ? { apiKey: creds.kapso_api_key, phoneNumberId: creds.whatsapp_phone_number_id ?? null } : null;
      },
      conversations: (opts, phone) => listConversationsByPhone(opts, phone),
      lastInboundAt: fetchLastInboundAt,
      sendText: sendWhatsappText,
    },
    aliclik: {
      quote: (order, coordinate) => quoteGuide(admin, order, new Date(now().getTime() - 5 * 3600_000).toISOString().slice(0, 10), coordinate),
      create: (order, quote, how) => createGuide(admin, order, quote, how),
    },
    guide: {
      facts: (order, opts) => guideFacts(admin, order, opts),
      confirm: (order, input) => registerConfirmation(admin, order, input, now()),
    },
    recompute: async (orderIds) => {
      await recomputeOrderMasterSafe(admin, orderIds);
    },
  };
  return createAgentActions(ext);
}
