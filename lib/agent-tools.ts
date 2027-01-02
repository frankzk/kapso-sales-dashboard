// Las herramientas del conector de Kapta para agentes de IA (MOM §42,
// 08-11-2026). Cada una declara qué permiso del token necesita (`scope`), qué
// recibe (un esquema zod, que también se publica como JSON Schema en
// `tools/list`) y qué hace. Las cinco de lectura no escriben en la base, no
// marcan mensajes como leídos ni llaman a un courier. Las tres de escritura
// (parte 3, MOM §42.9, 0323) —nota, WhatsApp y guía de Aliclik— hacen lo suyo
// por lib/agent-actions-flow.ts, con sus frenos; aquí solo buscan el pedido.
//
// LO QUE VALE PARA TODAS.
//   · Ven solo las tiendas del token (`ctx.stores`, lib/agent-auth.ts). Un
//     pedido de otra tienda contesta lo mismo que uno que no existe.
//   · Lo que no se sabe vuelve como null («desconocido»), nunca inventado.
//   · Las respuestas son datos para el agente, en español y con los nombres de
//     pantalla de Kapta (etapa, subetapa) junto al código.
//   · Ningún dato se escribe en el registro (`agent_tool_calls` guarda solo la
//     herramienta, la tienda, el pedido y el resultado).

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentChatStop, AgentContext, AgentScope, AgentStore } from "@/lib/agent-auth";
import { AGENT_CHATBY_PAUSE_MINUTES, AGENT_CHATS_PER_HOUR, AGENT_SCOPES, pickAgentStore } from "@/lib/agent-auth";
import { botLookupItems, botLookupPayment, normalizeBotOrderName } from "@/lib/bot-order-lookup";
import { MACRO_SUBSTAGES_BY_STAGE, ORDER_MACRO_STAGES, macroStageLabel, macroSubstageLabel, type OrderMacroStage } from "@/lib/order-macro-stage";
import { CHATBY_HOLD_REASONS, type ChatbyHoldReason } from "@/lib/chatby-autoconfirm";
import { orderTotals } from "@/lib/order-totals";
import { shopifyShippingAddress } from "@/lib/shopify-address";
import { normalizePhone } from "@/lib/phone";
import { PAYMENT_STATE_LABEL, type PaymentState } from "@/lib/pickup-key";
import { courierLabel } from "@/lib/couriers/registry";
import { ADELANTO_MINIMO, ADELANTO_MINIMO_LABEL } from "@/lib/adelanto-minimo";
import { coberturaParaAgente } from "@/lib/voice-leads";
import { reactionEmoji, tappedOption, type ConversationMessage, type KapsoClientOpts } from "@/lib/kapso";
import { coordinateInText, type ChatbyConversation, type ChatbyMessage } from "@/lib/chatby-conversation";
import type { AgentActions, AgentOrderRef } from "@/lib/agent-actions-flow";
import type { AgentBudget } from "@/lib/agent-budget-flow";
import { AGENT_BUDGET_MAX_PCT } from "@/lib/agent-budget";
import type { AgentOperate } from "@/lib/agent-operate";
import { AGENT_PUBLISH_LIMITS, type AgentBatchRef, type AgentPublish } from "@/lib/agent-publish";
import { COPY_LIMITS } from "@/lib/meta-ads-publish";
import { POLICIES_FOR_AGENT_MAX, agentWrittenPolicy, policiesInForce, type StorePolicyRow } from "@/lib/store-policies";
import {
  AGENT_AUTO_MAX_METERS, AGENT_LAT_RANGE, AGENT_LNG_RANGE, AGENT_LOCATION_CLASSES, AGENT_PRECISION_RANGE, agentCoordinateOk, agentLocationDetails,
  agentLocationNoteBody,
} from "@/lib/agent-location";
import { limaDateKey, limaTimeHHMM } from "@/lib/aliclik-geo";
import { loadAgentLocationQueue, type AgentLocationQueueItem } from "@/lib/agent-location-requests-server";
import { AGENT_LOCATION_REQUEST_LABEL } from "@/lib/agent-location-requests";
import { AGENT_MODE_LABEL } from "@/lib/agent-actions";
import { AGENT_CHAT_SALE_MAX_HOURS, buttonConfirmsOrder, isChatSale } from "@/lib/agent-guide-confirmation";
import {
  ORDER_MARK_COLUMNS, ORIGIN_PLATFORMS, ORIGIN_SINCE, SALES_GROUPS, decodeMark, limaIso, orderOriginView, summarizeProducts, summarizeSales, tiktokAdId,
  type OrderMarks, type SalesOrderRow, type SalesRow,
} from "@/lib/order-attribution";
import { atribuyePedidoWeb, construyeCatalogo, idsEnUtm, type AnuncioMeta, type UtmPedido } from "@/lib/cod-cart-attribution";
import { SALES_CHANNEL_OPTIONS, type SalesChannel } from "@/lib/sales-channel";
import { AGENT_GUIDE_RETRY_HOURS, agentGuideMissing, loadAgentGuideQueue, type AgentGuideQueueItem } from "@/lib/agent-guide-queue";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export type AgentToolOutcome =
  | { ok: true; data: unknown; storeId?: string | null; orderId?: string | null }
  | { ok: false; code: string; message: string; storeId?: string | null; orderId?: string | null };

/** Lo que una herramienta usa de afuera; las pruebas lo reemplazan. */
export interface AgentToolDeps {
  admin: SupabaseClient;
  now: Date;
  /** La clave de Kapso de la tienda (`getStoreCreds`), o null si no tiene. */
  kapsoKey: (storeId: string) => Promise<string | null>;
  /** El historial de una conversación de Kapso (`fetchConversationTranscript`). */
  transcript: (opts: KapsoClientOpts, conversationId: string, maxPages: number) => Promise<ConversationMessage[]>;
  /** La conversación más reciente de un teléfono en Kapso (`findConversationIdByPhone`). */
  conversationByPhone: (opts: KapsoClientOpts, phone: string) => Promise<string | null>;
  /** La conversación con el bot de confirmación Chatby (`fetchChatbyConversation`). Sin ella, no se lee. */
  chatby?: (phone: string) => Promise<ChatbyConversation>;
  /** Si los agentes tienen que dejar de leer chats, y hasta cuándo (`agentChatStop`). */
  chatStop?: () => Promise<AgentChatStop | null>;
  /** Las acciones de escritura (lib/agent-actions-server.ts). Sin ellas, las herramientas de escritura no responden. */
  actions?: AgentActions;
  /** El presupuesto de Meta (lib/agent-budget-server.ts). Sin él, sus dos herramientas no responden. */
  budget?: AgentBudget;
  /** Los anuncios en pausa (lib/agent-publish-server.ts). Sin él, sus cinco herramientas no responden. */
  publish?: AgentPublish;
  /** Lo que enciende y mueve presupuestos en Meta (lib/agent-operate-server.ts). Sin él, sus cuatro herramientas no responden. */
  operate?: AgentOperate;
}

export interface AgentTool<S extends z.ZodType = z.ZodType> {
  name: string;
  title: string;
  description: string;
  scope: AgentScope;
  /** Solo lee, aunque su permiso sea de escritura. */
  readOnly?: true;
  input: S;
  run: (ctx: AgentContext, args: z.infer<S>, deps: AgentToolDeps) => Promise<AgentToolOutcome>;
}

function fail(code: string, message: string, extra: { storeId?: string | null; orderId?: string | null } = {}): AgentToolOutcome {
  return { ok: false, code, message, ...extra };
}

// ---------------------------------------------------------------------------
// Ayudas puras
// ---------------------------------------------------------------------------

/**
 * Lo que se busca, sin lo que podría romper el filtro de PostgREST: solo
 * letras, dígitos, espacios y `# + - . @ _`. Las comas, paréntesis, asteriscos
 * y comillas se quitan porque en `or=(…)` separan o anidan condiciones. PURA.
 */
export function sanitizeAgentQuery(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} #+\-.@_]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#+/, "")
    .slice(0, 60);
}

/** Si lo buscado parece un teléfono, sus últimos 9 dígitos (como se guardan en Perú). PURA. */
export function phoneSearchFragment(query: string): string | null {
  const digits = query.replace(/\D+/g, "");
  if (digits.length < 6 || digits.length !== query.replace(/[\s+\-.]/g, "").length) return null;
  return digits.length > 9 ? digits.slice(-9) : digits;
}

function textOrNull(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t || null;
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function paymentStateLabel(code: string | null | undefined): string | null {
  if (!code) return null;
  return PAYMENT_STATE_LABEL[code as PaymentState] ?? code;
}

/** El día de Lima (YYYY-MM-DD): a las 20:00 de Lima en UTC ya es mañana. PURA. */
export function limaDayOf(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function storeName(stores: readonly AgentStore[], id: string | null | undefined): string | null {
  return stores.find((s) => s.id === id)?.name ?? null;
}

// ---------------------------------------------------------------------------
// buscar_pedidos
// ---------------------------------------------------------------------------

const SEARCH_COLUMNS =
  "order_id,store_id,order_name,order_created_at,customer_name,customer_phone,district,order_total," +
  "general_status,macro_stage,macro_substage,current_courier,guide_code,last_movement_at";

interface SearchRow {
  order_id: string;
  store_id: string;
  order_name: string | null;
  order_created_at: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  district: string | null;
  order_total: number | string | null;
  general_status: string | null;
  macro_stage: string | null;
  macro_substage: string | null;
  current_courier: string | null;
  guide_code: string | null;
  last_movement_at: string | null;
}

/** Una fila de la búsqueda, como la ve el agente. PURA. */
export function agentSearchResult(row: SearchRow, stores: readonly AgentStore[]) {
  return {
    pedido: row.order_name,
    tienda: storeName(stores, row.store_id),
    fecha: row.order_created_at,
    cliente: textOrNull(row.customer_name),
    telefono: textOrNull(row.customer_phone),
    distrito: textOrNull(row.district),
    total: numOrNull(row.order_total),
    estado: row.general_status,
    etapa: row.macro_stage ? macroStageLabel(row.macro_stage) : null,
    subetapa: row.macro_substage ? macroSubstageLabel(row.macro_substage) : null,
    courier: row.current_courier ? courierLabel(row.current_courier) : null,
    guia: row.guide_code,
    ultimo_movimiento: row.last_movement_at,
  };
}

const searchInput = z.object({
  consulta: z.string().min(2).max(80).describe("Número de pedido (#KP123…, #AUR123…), teléfono, nombre del cliente o número de guía."),
  tienda: z.string().max(60).optional().describe("Nombre de la tienda (por ejemplo «Kenku» o «Aurela»). Sin ella se busca en todas las del token."),
  limite: z.number().int().min(1).max(20).optional().describe("Cuántos resultados como máximo (1 a 20; 10 si no se dice)."),
}).strict();

const buscarPedidos: AgentTool<typeof searchInput> = {
  name: "buscar_pedidos",
  title: "Buscar pedidos",
  description:
    "Busca pedidos de Kenku y Aurela por número (#KP…/#AUR…), teléfono, nombre del cliente o guía. Devuelve hasta 20, del más reciente al más antiguo, con su tienda, total, estado y etapa. Solo lectura.",
  scope: "pedidos.leer",
  input: searchInput,
  async run(ctx, args, deps) {
    let stores = ctx.stores;
    if (args.tienda) {
      const pick = pickAgentStore(ctx.stores, args.tienda);
      if (!pick.ok) return fail("tienda_desconocida", pick.message);
      stores = [pick.store];
    }
    const q = sanitizeAgentQuery(args.consulta);
    if (q.length < 2) return fail("consulta_invalida", "Escribe al menos 2 letras o números para buscar.");
    const limit = args.limite ?? 10;
    const storeIds = stores.map((s) => s.id);
    const phone = phoneSearchFragment(q);
    const like = `%${phone ?? q}%`;
    const conditions = phone
      ? `customer_phone.ilike.${like}`
      : `order_name.ilike.${like},guide_code.ilike.${like},customer_phone.ilike.${like},customer_name.ilike.${like}`;
    const [direct, byGuide] = await Promise.all([
      deps.admin
        .from("order_master")
        .select(SEARCH_COLUMNS)
        .in("store_id", storeIds)
        .or(conditions)
        .order("last_movement_at", { ascending: false, nullsFirst: false })
        .limit(limit),
      phone
        ? Promise.resolve({ data: [] as { order_id: string | null }[], error: null })
        : deps.admin
            .from("shipments")
            .select("order_id")
            .in("store_id", storeIds)
            .or(`guide_code.ilike.${like},swayp_guide.ilike.${like}`)
            .not("order_id", "is", null)
            .limit(limit),
    ]);
    if (direct.error) return fail("base_no_disponible", "No se pudo buscar ahora. Reintenta en unos segundos.");
    const found = (direct.data ?? []) as unknown as SearchRow[];
    const seen = new Set(found.map((r) => r.order_id));
    const extraIds = [...new Set(((byGuide.data ?? []) as { order_id: string | null }[]).map((r) => r.order_id).filter((id): id is string => !!id && !seen.has(id)))];
    if (extraIds.length) {
      const { data } = await deps.admin
        .from("order_master")
        .select(SEARCH_COLUMNS)
        .in("store_id", storeIds)
        .in("order_id", extraIds)
        .limit(limit);
      found.push(...(((data ?? []) as unknown as SearchRow[])));
    }
    const resultados = found.slice(0, limit).map((r) => agentSearchResult(r, ctx.stores));
    return {
      ok: true,
      storeId: stores.length === 1 ? stores[0]!.id : null,
      data: {
        resultados,
        cantidad: resultados.length,
        ...(resultados.length ? {} : { nota: "Ningún pedido coincide en las tiendas que ve este conector." }),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// listar_pedidos (MOM §42.10, 08-11-2026)
// ---------------------------------------------------------------------------
//
// El owner le pidió a Grok «dame el listado de 50 pedidos con confirmación
// expresa» de los 257 de Por confirmar, y `buscar_pedidos` solo busca por
// texto, de a 20. Esta herramienta lista una etapa entera, por páginas, con lo
// que la confirmación automática por Chatby (§6.1) ya leyó de cada pedido
// (`chatby_auto_checks`): sin leer Chatby otra vez.

export const LIST_PAGE_MAX = 50;
/** Con filtro de Chatby se mira la etapa entera en memoria: hasta este tope. */
export const LIST_SCAN_MAX = 1500;
/** Lo más que entrega PostgREST por consulta. */
const SCAN_PAGE = 1000;

const LIST_COLUMNS =
  "order_id,store_id,order_name,order_created_at,customer_name,customer_phone,district,province,region,order_total," +
  "macro_stage,macro_substage,macro_operation,guide_code,last_movement_at,general_status,sales_channel";

const OPERATION_LABEL: Record<string, string> = {
  lima: "Lima",
  provincia_cod: "Provincia contra entrega",
  agencia: "Agencia (con adelanto)",
  desconocida: "Por revisar",
};

export type AgentChatbyState = "confirmo_con_mensaje" | "pulso_confirmar" | "rechazo" | "sin_respuesta" | "no_leido";

export interface AgentChatbyCheck {
  outcome: string | null;
  reason: string | null;
  evidence: Record<string, unknown> | null;
  checked_at: string | null;
}

/** Motivos que guarda la pasada y no son de `evaluateChatbyConfirmation`. */
const EXTRA_HOLD_LABEL: Record<string, string> = {
  sin_ubicacion_cerrado: "Confirmó, pero no mandó su ubicación a tiempo y Kapta dejó de mirar el chat: la guía la decide una persona.",
};

function holdLabel(reason: string | null): string | null {
  if (!reason) return null;
  return CHATBY_HOLD_REASONS[reason as ChatbyHoldReason] ?? EXTRA_HOLD_LABEL[reason] ?? reason.replace(/_/g, " ");
}

/**
 * Lo que dijo Chatby de un pedido, según la última lectura de la confirmación
 * automática. «Confirmó con mensaje» es el mensaje completo de §6.1 (pedido,
 * monto, pago en casa y dirección); «pulsó Confirmar» es solo el botón. Con él la
 * confirmación automática no confirma, pero el agente puede pedir la guía si lo
 * pulsó después de hacer el pedido (§42.15): por eso hace falta su fecha. PURA.
 */
export function agentChatbyState(check: AgentChatbyCheck | null, orderCreatedAt: string | null) {
  if (!check) {
    return {
      estado: "no_leido" as AgentChatbyState,
      que_dijo: "Kapta no lee el Chatby de este pedido (Lima, Agencia o fuera de las 72 h de la confirmación automática). Para verlo, leer_conversacion.",
      motivo: null,
      pulso_confirmar: null,
      leido: null,
    };
  }
  const button = typeof check.evidence?.boton_confirmar_at === "string" ? (check.evidence.boton_confirmar_at as string) : null;
  const base = { motivo: null as string | null, pulso_confirmar: button, leido: check.checked_at };
  const rejected = check.reason === "rechazo" || check.reason === "anulado_en_chat";
  switch (check.outcome) {
    case "confirmado":
      return { ...base, estado: "confirmo_con_mensaje" as AgentChatbyState, que_dijo: "Mandó su mensaje de confirmación y Kapta lo confirmó solo." };
    case "para_asesora":
      return rejected
        ? { ...base, estado: "rechazo" as AgentChatbyState, motivo: check.reason, que_dijo: holdLabel(check.reason)! }
        : {
            ...base,
            estado: "confirmo_con_mensaje" as AgentChatbyState,
            motivo: check.reason,
            que_dijo: `Mandó su mensaje de confirmación, pero quedó para una persona: ${holdLabel(check.reason) ?? "sin motivo guardado"}`,
          };
    case "sin_confirmacion":
      return button
        ? {
            ...base,
            estado: "pulso_confirmar" as AgentChatbyState,
            que_dijo: buttonConfirmsOrder(button, orderCreatedAt)
              ? "Pulsó «Confirmar pedido» después de hacer su pedido, sin mandar su mensaje. En Provincia contraentrega ese botón vale para pedir la guía por tu cuenta (Kapta comprueba lo demás); fuera de ahí, lo cierra una llamada corta."
              : "Pulsó «Confirmar pedido» al hacer su pedido: ese botón es la compra, no la confirmación. Falta que confirme; una llamada corta lo cierra.",
          }
        : { ...base, estado: "sin_respuesta" as AgentChatbyState, que_dijo: "Todavía no mandó su confirmación por Chatby." };
    case "sin_conversacion":
      return { ...base, estado: "sin_respuesta" as AgentChatbyState, que_dijo: "No tiene conversación en Chatby." };
    default:
      return { ...base, estado: "no_leido" as AgentChatbyState, que_dijo: "La última lectura de Chatby falló; para verlo, leer_conversacion." };
  }
}

interface ListRow extends SearchRow {
  province: string | null;
  region: string | null;
  macro_operation: string | null;
  sales_channel?: string | null;
}

// --- El origen y la venta de un pedido (MOM §42.19) ---

/** Lo que trae `orders` para saber si el pedido es una venta y qué lleva. */
export interface OrderSaleFacts {
  cancelled_at: string | null;
  line_items: unknown;
  total_amount?: number | string | null;
}

const missingTable = (e: { code?: string } | null | undefined) => e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42883";
const NO_ORIGIN_YET = "Falta la migración 0404 en la base: Kapta todavía no puede decir el origen de los pedidos.";
const ORIGIN_SINCE_NOTE = `Kapta tiene el origen de todos los pedidos desde el ${ORIGIN_SINCE}. En los de antes, «sin_dato» puede ser que no lo sepamos.`;

/**
 * «real»: cuenta como venta (§17.4). «anulada»: se canceló en la tienda. «no_entregada»: no se
 * canceló en la tienda, pero Kapta ya la da por anulada (rechazo o guía anulada); en el
 * Consolidado sigue contando como venta. PURA.
 */
export function agentSaleState(cancelledAt: string | null | undefined, generalStatus: unknown): "real" | "anulada" | "no_entregada" {
  return cancelledAt ? "anulada" : generalStatus === "anulado" ? "no_entregada" : "real";
}

/** Las marcas del enlace, legibles; `null` = no venía. PURA. */
export function agentOriginFields(marks: OrderMarks | null, channel: string | null | undefined) {
  const view = orderOriginView(marks);
  return {
    canal: channel ?? null,
    plataforma: view.plataforma,
    atribucion: view.atribucion,
    utm_source: decodeMark(marks?.utm_source),
    utm_medium: decodeMark(marks?.utm_medium),
    utm_campaign: decodeMark(marks?.utm_campaign),
    utm_content: decodeMark(marks?.utm_content),
    utm_term: decodeMark(marks?.utm_term),
    utm_id: decodeMark(marks?.utm_id),
    landing_url: marks?.landing_url ?? null,
  };
}

/** Lo que lleva el pedido; una línea a S/ 0 en un pedido que se cobra es un regalo (§17.8). PURA. */
export function agentItems(lineItems: unknown, total: number | null) {
  return (Array.isArray(lineItems) ? lineItems : []).flatMap((li) => {
    const [item] = botLookupItems([li]);
    if (!item) return [];
    const price = numOrNull((li as { price?: unknown }).price);
    return [{
      producto: item.title,
      variante: item.variant,
      cantidad: item.quantity,
      ...(price === 0 && (total ?? 0) > 0 ? { regalo: true as const } : {}),
    }];
  });
}

/** Filas de una tabla por sus pedidos, de a 150 por consulta. `null`: no se pudo leer. */
async function rowsByOrder<T>(deps: AgentToolDeps, table: string, columns: string, key: string, orderIds: readonly string[]): Promise<{ rows: Map<string, T>; missing: boolean } | null> {
  const rows = new Map<string, T>();
  for (let i = 0; i < orderIds.length; i += 150) {
    const { data, error } = await deps.admin.from(table).select(columns).in(key, orderIds.slice(i, i + 150));
    if (error) return missingTable(error) ? { rows, missing: true } : null;
    for (const r of (data ?? []) as unknown as Record<string, unknown>[]) rows.set(r[key] as string, r as T);
  }
  return { rows, missing: false };
}

const LIMA_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Hasta cuántos días por consulta, contando los dos extremos. */
export const SALES_RANGE_MAX_DAYS = 31;

const dayField = z.string().regex(LIMA_DAY, "Una fecha como 2026-12-31.");

/** El rango en días de Lima, los dos incluidos, o por qué no vale. PURA. */
export function limaRange(from: string, to: string): { ok: true; startIso: string; endIso: string; days: number } | { ok: false; message: string } {
  const a = Date.parse(`${from}T00:00:00-05:00`);
  const b = Date.parse(`${to}T00:00:00-05:00`);
  const real = (day: string, t: number) => Number.isFinite(t) && new Date(t - 5 * 3_600_000).toISOString().slice(0, 10) === day;
  if (!real(from, a) || !real(to, b)) return { ok: false, message: "Esa fecha no existe. Usa AAAA-MM-DD, en hora de Lima." };
  if (b < a) return { ok: false, message: "`fecha_hasta` es anterior a `fecha_desde`." };
  const days = Math.round((b - a) / 86_400_000) + 1;
  if (days > SALES_RANGE_MAX_DAYS) return { ok: false, message: `Pide hasta ${SALES_RANGE_MAX_DAYS} días por vez (pediste ${days}).` };
  return { ok: true, startIso: new Date(a).toISOString(), endIso: new Date(b + 86_400_000).toISOString(), days };
}

/** Cuándo leyó Kapta por última vez los pedidos de esas tiendas (la más atrasada). `null`: no se sabe. */
async function ordersFreshness(deps: AgentToolDeps, storeIds: readonly string[]): Promise<{ pedidos: string | null }> {
  const { data, error } = await deps.admin.from("sync_state").select("store_id,source,status,last_run_at").in("store_id", [...storeIds]).eq("source", "woo_orders");
  const at = ((error ? [] : data ?? []) as { store_id: string; status: string | null; last_run_at: string | null }[])
    .filter((r) => r.status === "ok" && r.last_run_at)
    .map((r) => r.last_run_at!);
  return { pedidos: at.length === storeIds.length ? limaIso([...at].sort()[0]) : null };
}

/** Una fila de la lista, como la ve el agente. PURA. */
export function agentListResult(
  row: ListRow,
  check: AgentChatbyCheck | null,
  stores: readonly AgentStore[],
  origin?: { marks: OrderMarks | null; sale: OrderSaleFacts | null },
) {
  const destino = [row.district, row.province, row.region].map(textOrNull).filter((v, i, all) => v && all.indexOf(v) === i).join(", ");
  return {
    pedido: row.order_name,
    tienda: storeName(stores, row.store_id),
    fecha: row.order_created_at,
    fecha_lima: limaIso(row.order_created_at),
    cliente: textOrNull(row.customer_name),
    telefono: textOrNull(row.customer_phone),
    destino: destino || null,
    total: numOrNull(row.order_total),
    etapa: row.macro_stage ? macroStageLabel(row.macro_stage) : null,
    subetapa: row.macro_substage ? macroSubstageLabel(row.macro_substage) : null,
    cobertura: row.macro_operation ? OPERATION_LABEL[row.macro_operation] ?? row.macro_operation : null,
    guia: row.guide_code,
    ultimo_movimiento: row.last_movement_at,
    chatby: agentChatbyState(check, row.order_created_at),
    ...(origin
      ? {
          ...agentOriginFields(origin.marks, row.sales_channel),
          venta: origin.sale ? agentSaleState(origin.sale.cancelled_at, row.general_status) : null,
          anulado: origin.sale ? Boolean(origin.sale.cancelled_at) || row.general_status === "anulado" : null,
          entregado: row.general_status === "entregado",
          productos: origin.sale ? agentItems(origin.sale.line_items, numOrNull(row.order_total)) : null,
        }
      : {}),
  };
}

const STAGE_CODES = ORDER_MACRO_STAGES.map((st) => st.code) as [OrderMacroStage, ...OrderMacroStage[]];

const SALES_CHANNEL_CODES = SALES_CHANNEL_OPTIONS.map((c) => c.value) as [SalesChannel, ...SalesChannel[]];

const listInput = z.object({
  etapa: z.enum(STAGE_CODES).optional().describe(`Etapa del Master. Obligatoria si no das \`fecha_desde\`: ${ORDER_MACRO_STAGES.map((st) => `${st.code} («${st.label}»)`).join(", ")}.`),
  subetapa: z.string().max(40).optional().describe("Código de la subetapa (por ejemplo «sin_llamar» o «por_confirmar»). Sin ella, todas las de la etapa."),
  cobertura: z.enum(["lima", "provincia_cod", "agencia"]).optional().describe("Lima, Provincia contra entrega o Agencia (con adelanto)."),
  tienda: z.string().max(60).optional().describe("Nombre de la tienda. Sin ella, todas las del token."),
  chatby: z
    .enum(["confirmo_con_mensaje", "pulso_confirmar", "rechazo", "sin_respuesta", "no_leido"])
    .optional()
    .describe(
      "Lo que dijo la clienta en Chatby: «confirmo_con_mensaje» (su mensaje con pedido, monto, pago en casa y dirección), «pulso_confirmar» " +
        "(solo el botón: `que_dijo` dice si vale para la guía), «rechazo», «sin_respuesta» o «no_leido» (Kapta no lee su Chatby).",
    ),
  fecha_desde: dayField.optional().describe(`Pedidos hechos desde este día de Lima (AAAA-MM-DD, incluido). Con ella la etapa es opcional. Hasta ${SALES_RANGE_MAX_DAYS} días por consulta.`),
  fecha_hasta: dayField.optional().describe("Hasta este día de Lima, incluido. Sin ella, hoy."),
  canal: z.enum(SALES_CHANNEL_CODES).optional().describe(`Por dónde se hizo la venta: ${SALES_CHANNEL_OPTIONS.map((c) => `${c.value} («${c.label}»)`).join(", ")}.`),
  plataforma: z.enum(ORIGIN_PLATFORMS).optional().describe("De dónde llegó la clienta según el enlace: meta, tiktok, google, correo, directo, otro o sin_dato."),
  utm_source: z.string().min(1).max(120).optional().describe("El `utm_source` exacto, sin importar mayúsculas. En Meta suele ser el nombre del conjunto: para «todo Meta» usa `plataforma`."),
  con_origen: z.boolean().optional().describe("true para traer también el origen (utm_*, canal, plataforma), los productos y si es venta. Ya viene así al filtrar por fecha, canal, plataforma o utm_source."),
  pagina: z.number().int().min(1).max(100).optional().describe("Página (1 si no se dice)."),
  por_pagina: z.number().int().min(1).max(LIST_PAGE_MAX).optional().describe(`Pedidos por página (1 a ${LIST_PAGE_MAX}; 25 si no se dice).`),
}).strict();

/** Los registros de la confirmación automática de esos pedidos, de a 150 por consulta. */
async function chatbyChecksFor(deps: AgentToolDeps, orderIds: readonly string[]): Promise<Map<string, AgentChatbyCheck> | null> {
  const out = new Map<string, AgentChatbyCheck>();
  for (let i = 0; i < orderIds.length; i += 150) {
    const { data, error } = await deps.admin
      .from("chatby_auto_checks")
      .select("order_id,outcome,reason,evidence,checked_at")
      .in("order_id", orderIds.slice(i, i + 150));
    if (error) return null;
    for (const r of (data ?? []) as (AgentChatbyCheck & { order_id: string })[]) out.set(r.order_id, r);
  }
  return out;
}

const listarPedidos: AgentTool<typeof listInput> = {
  name: "listar_pedidos",
  title: "Listar pedidos por etapa o por fecha",
  description:
    "Lista los pedidos de una etapa del Master (por ejemplo «por_confirmar») o de unos días (`fecha_desde` y `fecha_hasta`, en hora de Lima), por páginas de hasta 50, con el total, del más reciente al más antiguo. " +
    "Por fecha, cada pedido trae de dónde vino (utm_*, canal, plataforma), sus productos y si es una venta real. Para contar ventas o pedidos por campaña usa pedidos_resumen: una sola llamada. " +
    "Filtra por subetapa, cobertura, tienda, canal, plataforma, utm_source y por lo que dijo la clienta en Chatby según la última lectura de la confirmación automática " +
    "(«confirmo_con_mensaje», «pulso_confirmar», «rechazo», «sin_respuesta», «no_leido»). Cada pedido trae lo que dijo en Chatby y, si quedó " +
    "para una persona, el motivo. Para leer la conversación completa de uno, leer_conversacion. Solo lectura.",
  scope: "pedidos.leer",
  input: listInput,
  async run(ctx, args, deps) {
    let stores = ctx.stores;
    if (args.tienda) {
      const pick = pickAgentStore(ctx.stores, args.tienda);
      if (!pick.ok) return fail("tienda_desconocida", pick.message);
      stores = [pick.store];
    }
    if (!args.etapa && !args.fecha_desde) return fail("faltan_datos", "Indica la `etapa` o, para ver pedidos de unos días, `fecha_desde`.");
    if (args.fecha_hasta && !args.fecha_desde) return fail("faltan_datos", "Con `fecha_hasta` indica también `fecha_desde`.");
    if (args.subetapa) {
      if (!args.etapa) return fail("faltan_datos", "Para filtrar por subetapa indica también la `etapa`.");
      const valid = MACRO_SUBSTAGES_BY_STAGE[args.etapa] as readonly string[];
      if (!valid.includes(args.subetapa)) {
        return fail("subetapa_invalida", `«${args.subetapa}» no es una subetapa de ${macroStageLabel(args.etapa)}. Son: ${valid.join(", ")}.`);
      }
    }
    const range = args.fecha_desde ? limaRange(args.fecha_desde, args.fecha_hasta ?? limaDayOf(deps.now)) : null;
    if (range && !range.ok) return fail("fechas_invalidas", range.message);
    const byOrigin = Boolean(args.plataforma || args.utm_source);
    const withOrigin = args.con_origen ?? Boolean(range || args.canal || byOrigin);
    const page = args.pagina ?? 1;
    const size = args.por_pagina ?? 25;
    const from = (page - 1) * size;
    const query = (select: string, count: boolean) => {
      let q = deps.admin
        .from("order_master")
        .select(select, count ? { count: "exact" } : undefined)
        .in("store_id", stores.map((st) => st.id));
      if (args.etapa) q = q.eq("macro_stage", args.etapa);
      if (args.subetapa) q = q.eq("macro_substage", args.subetapa);
      if (args.cobertura) q = q.eq("macro_operation", args.cobertura);
      if (args.canal) q = q.eq("sales_channel", args.canal);
      if (range?.ok) q = q.gte("order_created_at", range.startIso).lt("order_created_at", range.endIso);
      return q.order("order_created_at", { ascending: false, nullsFirst: false }).order("order_id", { ascending: true });
    };
    const storeId = stores.length === 1 ? stores[0]!.id : null;
    const unavailable = fail("base_no_disponible", "No se pudo leer la lista ahora. Reintenta en unos segundos.", { storeId });

    let rows: ListRow[];
    let total: number;
    let checks: Map<string, AgentChatbyCheck> | null;
    if (!args.chatby && !byOrigin) {
      const { data, error, count } = await query(LIST_COLUMNS, true).range(from, from + size - 1);
      if (error) return unavailable;
      rows = (data ?? []) as unknown as ListRow[];
      total = count ?? rows.length;
      checks = await chatbyChecksFor(deps, rows.map((r) => r.order_id));
      if (!checks) return unavailable;
    } else {
      // Lo de Chatby y el origen están en otras tablas: se mira todo y se filtra aquí.
      // De a 1.000, que es lo más que entrega la base por consulta: pedir más de una vez
      // las cortaba en silencio.
      let all: ListRow[] = [];
      for (let at = 0; at <= LIST_SCAN_MAX; at += SCAN_PAGE) {
        const { data, error } = await query(LIST_COLUMNS, false).range(at, at + SCAN_PAGE - 1);
        if (error) return unavailable;
        all.push(...((data ?? []) as unknown as ListRow[]));
        if ((data ?? []).length < SCAN_PAGE) break;
      }
      if (all.length > LIST_SCAN_MAX) {
        return fail("lista_muy_grande", `Hay más de ${LIST_SCAN_MAX} pedidos ${args.etapa ? `en ${macroStageLabel(args.etapa)}` : "en esos días"}: acota con menos días, subetapa, cobertura o tienda para filtrar por Chatby o por origen.`, { storeId });
      }
      if (byOrigin) {
        const marks = await rowsByOrder<OrderMarks>(deps, "order_attribution", ORDER_MARK_COLUMNS, "order_id", all.map((r) => r.order_id));
        if (!marks) return unavailable;
        if (marks.missing) return fail("falta_migracion", NO_ORIGIN_YET, { storeId });
        const wanted = args.utm_source?.trim().toLowerCase();
        all = all.filter((r) => {
          const m = marks.rows.get(r.order_id) ?? null;
          if (args.plataforma && orderOriginView(m).plataforma !== args.plataforma) return false;
          return !wanted || [m?.utm_source, decodeMark(m?.utm_source)].some((s) => s?.toLowerCase() === wanted);
        });
      }
      if (args.chatby) {
        checks = await chatbyChecksFor(deps, all.map((r) => r.order_id));
        if (!checks) return unavailable;
        all = all.filter((r) => agentChatbyState(checks!.get(r.order_id) ?? null, r.order_created_at).estado === args.chatby);
      } else {
        checks = await chatbyChecksFor(deps, all.slice(from, from + size).map((r) => r.order_id));
        if (!checks) return unavailable;
      }
      total = all.length;
      rows = all.slice(from, from + size);
    }

    const ids = rows.map((r) => r.order_id);
    const [marks, sales, datos_actualizados_a] = withOrigin
      ? await Promise.all([
          rowsByOrder<OrderMarks>(deps, "order_attribution", ORDER_MARK_COLUMNS, "order_id", ids),
          rowsByOrder<OrderSaleFacts>(deps, "orders", "id,cancelled_at,line_items", "id", ids),
          ordersFreshness(deps, stores.map((st) => st.id)),
        ])
      : [null, null, null];
    if (withOrigin && (!marks || !sales)) return unavailable;
    const pedidos = rows.map((r) =>
      agentListResult(
        r,
        checks!.get(r.order_id) ?? null,
        ctx.stores,
        withOrigin ? { marks: marks!.rows.get(r.order_id) ?? null, sale: sales!.rows.get(r.order_id) ?? null } : undefined,
      ),
    );
    return {
      ok: true,
      storeId,
      data: {
        total,
        pagina: page,
        por_pagina: size,
        paginas: Math.max(1, Math.ceil(total / size)),
        ...(datos_actualizados_a ? { datos_actualizados_a } : {}),
        ...(marks?.missing
          ? { nota_origen: NO_ORIGIN_YET }
          : withOrigin && rows.some((r) => !marks!.rows.has(r.order_id) && (limaIso(r.order_created_at) ?? "") < ORIGIN_SINCE)
            ? { nota_origen: ORIGIN_SINCE_NOTE }
            : {}),
        pedidos,
        ...(pedidos.length ? {} : { nota: total ? "Esa página está vacía: hay menos páginas." : "Ningún pedido cumple esos filtros en las tiendas que ve este conector." }),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// obtener_pedido
// ---------------------------------------------------------------------------

const MASTER_COLUMNS =
  "order_id,store_id,order_name,order_created_at,customer_name,customer_phone,region,province,district,address," +
  "coverage,shipping_mode,order_total,general_status,macro_stage,macro_substage,macro_reasons,macro_since," +
  "payment_state,current_courier,guide_code,dispatched_at,delivered_at,delivered_courier,returned_at,last_movement_at,sales_channel";
const ORDER_COLUMNS =
  "id,name,platform,created_at,total_amount,currency,financial_status,payment_gateway,total_refunded,cancelled_at," +
  "customer_phone,shipping_mode,line_items,raw";
const GUIDE_COLUMNS = "courier,guide_code,output_code,delivery_status,created_at,dispatched_at,closed_at,returned_at";
const EVENT_COLUMNS = "kind,occurred_at,source,courier,new_status,reason,note";

export interface AgentOrderSources {
  master: Record<string, unknown>;
  order: Record<string, unknown> | null;
  guides: Record<string, unknown>[];
  events: Record<string, unknown>[];
  stores: readonly AgentStore[];
  /** De dónde vino (MOM §42.19). Sin ella, no se pudo leer. */
  origin?: AgentOrderOrigin;
}

export interface AgentOrderOrigin {
  marks: OrderMarks | null;
  ads: readonly AnuncioMeta[];
  note?: string;
}

const utmOf = (m: OrderMarks): UtmPedido => ({
  utmId: m.utm_id,
  utmSource: m.utm_source,
  utmMedium: m.utm_medium,
  utmCampaign: m.utm_campaign,
  utmContent: m.utm_content,
  utmTerm: m.utm_term ?? null,
});

/** El origen con sus ids: los de Meta, con la regla de «Rendimiento por anuncio» (§17.4.3). PURA. */
export function agentOrderOrigin({ marks, ads, note }: AgentOrderOrigin, channel: string | null) {
  const fields = agentOriginFields(marks, channel);
  const meta = marks && fields.plataforma === "meta" ? atribuyePedidoWeb(utmOf(marks), construyeCatalogo(ads)) : null;
  return {
    ...fields,
    referrer: marks?.referrer ?? null,
    campana_id: meta?.campaignId ?? orderOriginView(marks).campana_id,
    conjunto_id: meta?.adsetId ?? null,
    anuncio_id: meta?.adId ?? marks?.ctwa_ad_id ?? tiktokAdId(marks),
    ...(note ? { nota: note } : {}),
  };
}

/** Las marcas del pedido y los anuncios de Meta que cita. */
async function readOrderOrigin(deps: AgentToolDeps, orderId: string, createdAt: string | null): Promise<AgentOrderOrigin> {
  const unread: AgentOrderOrigin = { marks: null, ads: [], note: "No se pudo leer el origen ahora." };
  const found = await rowsByOrder<OrderMarks>(deps, "order_attribution", ORDER_MARK_COLUMNS, "order_id", [orderId]);
  if (!found) return unread;
  if (found.missing) return { marks: null, ads: [], note: NO_ORIGIN_YET };
  const marks = found.rows.get(orderId) ?? null;
  if (!marks) return { marks, ads: [], ...((limaIso(createdAt) ?? "") < ORIGIN_SINCE ? { note: ORIGIN_SINCE_NOTE } : {}) };
  if (orderOriginView(marks).plataforma !== "meta") return { marks, ads: [] };
  const read = async (column: "campaign_id" | "ad_id", ids: string[]) => {
    if (!ids.length) return [];
    const { data, error } = await deps.admin.from("meta_ads").select("ad_id,adset_id,campaign_id,ad_name").in(column, ids).limit(1000);
    return error ? [] : ((data ?? []) as { ad_id: string; adset_id: string | null; campaign_id: string | null; ad_name: string | null }[]);
  };
  const ids = [...new Set([...idsEnUtm(utmOf(marks)), ...(marks.ctwa_ad_id ? [marks.ctwa_ad_id] : [])])];
  const rows = (await Promise.all([read("campaign_id", marks.utm_id ? [marks.utm_id] : []), read("ad_id", ids)])).flat();
  const ads = [...new Map(rows.map((a) => [a.ad_id, { adId: a.ad_id, adsetId: a.adset_id, campaignId: a.campaign_id, adName: a.ad_name }])).values()];
  return { marks, ads };
}

/** El pedido completo, como lo ve el agente. PURA. */
export function agentOrderDetail({ master, order, guides, events, stores, origin }: AgentOrderSources) {
  const raw = order?.raw ?? null;
  const ship = shopifyShippingAddress(raw);
  const totals = orderTotals(raw, numOrNull(order?.total_amount ?? master.order_total));
  const reasons = Array.isArray(master.macro_reasons) ? (master.macro_reasons as string[]) : [];
  return {
    pedido: master.order_name ?? order?.name ?? null,
    tienda: storeName(stores, master.store_id as string),
    plataforma: order?.platform ?? null,
    fecha: master.order_created_at ?? order?.created_at ?? null,
    fecha_lima: limaIso((master.order_created_at ?? order?.created_at ?? null) as string | null),
    anulado: Boolean(order?.cancelled_at) || master.general_status === "anulado",
    venta: order ? agentSaleState(order.cancelled_at as string | null, master.general_status) : null,
    cliente: {
      nombre: textOrNull(master.customer_name),
      telefono: textOrNull(master.customer_phone) ?? textOrNull(order?.customer_phone),
    },
    productos: botLookupItems(order?.line_items).map((i) => ({ producto: i.title, variante: i.variant, cantidad: i.quantity })),
    ...(origin ? { origen: agentOrderOrigin(origin, textOrNull(master.sales_channel)) } : {}),
    importes: {
      moneda: order?.currency ?? null,
      subtotal: totals.subtotal,
      descuento: totals.discounts,
      envio: totals.shipping,
      total: totals.total,
    },
    pago: {
      forma: order
        ? botLookupPayment({
            financialStatus: order.financial_status as string | null,
            paymentGateway: order.payment_gateway as string | null,
            totalRefunded: numOrNull(order.total_refunded),
            paymentState: (master.payment_state as string | null) ?? null,
          })
        : null,
      estado: paymentStateLabel(master.payment_state as string | null),
    },
    entrega: {
      modalidad: master.shipping_mode ?? order?.shipping_mode ?? null,
      cobertura: master.coverage ?? null,
      departamento: textOrNull(master.region),
      provincia: textOrNull(master.province),
      distrito: textOrNull(master.district) ?? textOrNull(ship?.city),
      direccion: textOrNull(master.address) ?? textOrNull(ship?.address1),
      referencia: textOrNull(ship?.address2),
    },
    estado: {
      general: master.general_status ?? null,
      etapa: master.macro_stage ? macroStageLabel(master.macro_stage as string) : null,
      subetapa: master.macro_substage ? macroSubstageLabel(master.macro_substage as string) : null,
      motivos: reasons.map((r) => macroSubstageLabel(r)),
      desde: master.macro_since ?? null,
      courier_actual: master.current_courier ? courierLabel(master.current_courier as string) : null,
      despachado: master.dispatched_at ?? null,
      entregado: master.delivered_at ?? null,
      entregado_por: master.delivered_courier ? courierLabel(master.delivered_courier as string) : null,
      devuelto: master.returned_at ?? null,
      ultimo_movimiento: master.last_movement_at ?? null,
    },
    guias: guides.map((g) => ({
      courier: g.courier ? courierLabel(g.courier as string) : null,
      guia: g.guide_code ?? null,
      salida: g.output_code ?? null,
      estado: g.delivery_status ?? null,
      creada: g.created_at ?? null,
      despachada: g.dispatched_at ?? null,
      cerrada: g.closed_at ?? null,
      devuelta: g.returned_at ?? null,
    })),
    movimientos_recientes: events.map((e) => ({
      fecha: e.occurred_at ?? null,
      tipo: e.kind ?? null,
      origen: e.source ?? null,
      courier: e.courier ? courierLabel(e.courier as string) : null,
      nuevo_estado: e.new_status ?? null,
      detalle: textOrNull(e.reason) ?? textOrNull(e.note),
    })),
  };
}

const orderInput = z.object({
  pedido: z.string().min(2).max(40).describe("Número de pedido, con o sin «#» (por ejemplo «#KP140122» o «AUR176161»)."),
}).strict();

/** El pedido por su número, en las tiendas del token. */
async function findMasterRow(ctx: AgentContext, deps: AgentToolDeps, rawName: string, columns: string) {
  const name = normalizeBotOrderName(rawName);
  if (!name) return { error: fail("pedido_invalido", "Eso no parece un número de pedido (por ejemplo «#KP140122»).") };
  const { data, error } = await deps.admin
    .from("order_master")
    .select(columns)
    .in("store_id", ctx.stores.map((s) => s.id))
    .eq("order_name", name)
    .limit(2);
  if (error) return { error: fail("base_no_disponible", "No se pudo leer el pedido ahora. Reintenta en unos segundos.") };
  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  if (!rows.length) return { error: fail("no_encontrado", `No encontré el pedido ${name} en las tiendas que ve este conector.`) };
  if (rows.length > 1) return { error: fail("ambiguo", `Hay más de un pedido ${name}; indica la tienda.`) };
  return { row: rows[0]! };
}

const obtenerPedido: AgentTool<typeof orderInput> = {
  name: "obtener_pedido",
  title: "Ver un pedido",
  description:
    "Devuelve el detalle de un pedido: productos y cantidades, importes y moneda, forma y estado de pago, datos de entrega, estado en el Master (etapa y subetapa), de dónde vino (utm_*, página de entrada, canal, campaña y anuncio si se conocen), guías de courier y los últimos movimientos. Solo lectura.",
  scope: "pedidos.leer",
  input: orderInput,
  async run(ctx, args, deps) {
    const found = await findMasterRow(ctx, deps, args.pedido, MASTER_COLUMNS);
    if ("error" in found) return found.error!;
    const master = found.row;
    const orderId = master.order_id as string;
    const [order, guides, events, origin] = await Promise.all([
      deps.admin.from("orders").select(ORDER_COLUMNS).eq("id", orderId).maybeSingle(),
      deps.admin.from("shipments").select(GUIDE_COLUMNS).eq("order_id", orderId).order("created_at", { ascending: true }).limit(20),
      deps.admin.from("order_events").select(EVENT_COLUMNS).eq("order_id", orderId).order("occurred_at", { ascending: false }).limit(10),
      readOrderOrigin(deps, orderId, master.order_created_at as string | null),
    ]);
    if (order.error || guides.error || events.error) {
      return fail("base_no_disponible", "No se pudo leer el pedido completo ahora. Reintenta en unos segundos.", { storeId: master.store_id as string, orderId });
    }
    return {
      ok: true,
      storeId: master.store_id as string,
      orderId,
      data: agentOrderDetail({
        master,
        order: (order.data ?? null) as Record<string, unknown> | null,
        guides: (guides.data ?? []) as Record<string, unknown>[],
        events: (events.data ?? []) as Record<string, unknown>[],
        stores: ctx.stores,
        origin,
      }),
    };
  },
};

// ---------------------------------------------------------------------------
// pedidos_resumen (MOM §42.19)
// ---------------------------------------------------------------------------

/** Por hora son 24 filas por día: hasta una semana. */
export const SALES_HOURLY_MAX_DAYS = 7;
/** Hasta cuántos grupos se devuelven; del resto se dice cuántos eran. */
export const SALES_GROUPS_MAX = 200;

const summaryInput = z.object({
  tienda: z.string().max(60).optional().describe("Kenku Peru o Aurela. Obligatoria si el conector ve más de una."),
  fecha_desde: dayField.describe("Primer día de Lima (AAAA-MM-DD), incluido."),
  fecha_hasta: dayField.optional().describe(`Último día de Lima, incluido. Sin ella, hoy. Hasta ${SALES_RANGE_MAX_DAYS} días; por hora, hasta ${SALES_HOURLY_MAX_DAYS}.`),
  agrupar_por: z.enum(SALES_GROUPS).optional().describe("dia (si no se dice), hora, plataforma, campana, utm_source, canal o producto."),
}).strict();

const pedidosResumen: AgentTool<typeof summaryInput> = {
  name: "pedidos_resumen",
  title: "Resumen de pedidos y ventas",
  description:
    "Cuenta los pedidos de una tienda entre dos días de Lima y los agrupa por día, hora, plataforma, campaña, utm_source, canal o producto: creados, anulados, reales, no entregados, entregados, ventas en soles, ticket y cuántos traen UTM. " +
    "Úsala para el CPA del día (gasto ÷ reales) en vez de recorrer listar_pedidos. Un pedido sin marcas en el enlace sale como «sin_dato»: Kapta no lo reparte entre campañas. Solo lectura.",
  scope: "pedidos.leer",
  input: summaryInput,
  async run(ctx, args, deps) {
    const pick = pickAgentStore(ctx.stores, args.tienda);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    const storeId = pick.store.id;
    const by = args.agrupar_por ?? "dia";
    const to = args.fecha_hasta ?? limaDayOf(deps.now);
    const range = limaRange(args.fecha_desde, to);
    if (!range.ok) return fail("fechas_invalidas", range.message, { storeId });
    if (by === "hora" && range.days > SALES_HOURLY_MAX_DAYS) return fail("fechas_invalidas", `Por hora, pide hasta ${SALES_HOURLY_MAX_DAYS} días (pediste ${range.days}).`, { storeId });
    const read = (lines: boolean) => deps.admin.rpc("agent_order_sales", { p_store: storeId, p_from: args.fecha_desde, p_to: to, p_lines: lines });
    const [counted, lines, datos_actualizados_a] = await Promise.all([read(false), by === "producto" ? read(true) : null, ordersFreshness(deps, [storeId])]);
    const error = counted.error ?? lines?.error;
    if (error) {
      return missingTable(error)
        ? fail("falta_migracion", "Falta la migración 0404 en la base: el resumen de pedidos todavía no está disponible.", { storeId })
        : fail("base_no_disponible", "No se pudo leer el resumen ahora. Reintenta en unos segundos.", { storeId });
    }
    const summary = summarizeSales((counted.data ?? []) as SalesRow[], by === "producto" ? "dia" : by);
    const grupos = by === "producto" ? summarizeProducts((lines!.data ?? []) as SalesOrderRow[], storeId) : summary.grupos;
    const before = args.fecha_desde < ORIGIN_SINCE;
    return {
      ok: true,
      storeId,
      data: {
        tienda: pick.store.name,
        fecha_desde: args.fecha_desde,
        fecha_hasta: to,
        zona_horaria: "America/Lima",
        moneda: "PEN",
        agrupado_por: by,
        datos_actualizados_a,
        total: before ? { ...summary.total, con_utm: null, porcentaje_con_utm: null } : summary.total,
        grupos: grupos.slice(0, SALES_GROUPS_MAX),
        ...(grupos.length > SALES_GROUPS_MAX ? { grupos_omitidos: grupos.length - SALES_GROUPS_MAX } : {}),
        ...(before ? { nota_origen: ORIGIN_SINCE_NOTE } : {}),
        ...(by === "producto" ? { nota: "Un pedido con dos productos cuenta en los dos: los grupos pueden sumar más pedidos que el total. Las ventas sí suman. Los regalos no cuentan." } : {}),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// leer_conversacion
// ---------------------------------------------------------------------------

/**
 * Lo que hizo la clienta, sin el texto que Kapso le pone: el botón o la opción que
 * tocó (`boton`, como en Chatby), el emoji con el que reaccionó o lo que escribió.
 */
function clientText(text: string): { texto: string | null; boton?: true; reaccion?: string } {
  const option = tappedOption(text);
  if (option) return { texto: option, boton: true };
  const emoji = reactionEmoji(text);
  return emoji ? { texto: null, reaccion: emoji } : { texto: text || null };
}

/** Los mensajes, como los ve el agente: los últimos `limit`, en orden. Sin enlaces a archivos. PURA. */
export function agentTranscript(messages: readonly ConversationMessage[], limit: number) {
  return [...messages]
    .sort((a, b) => a.t - b.t)
    .slice(-limit)
    .map((m) => ({
      fecha: new Date(m.t).toISOString(),
      autor: m.dir === "inbound" ? "cliente" : "tienda",
      ...(m.dir === "inbound" ? clientText(m.text) : { texto: m.text || null }),
      ...(m.mediaKind ? { adjunto: m.mediaKind } : {}),
      // La ubicación que mandó por WhatsApp (08-12-2026): antes llegaba como un mensaje vacío.
      ...(m.location ? { ubicacion: { latitud: m.location.lat, longitud: m.location.lng } } : {}),
      ...(m.templateName ? { plantilla: m.templateName } : {}),
    }));
}

const conversationInput = z.object({
  pedido: z.string().max(40).optional().describe("Número de pedido; se lee la conversación de su cliente."),
  telefono: z.string().max(40).optional().describe("Teléfono del cliente, si no hay pedido."),
  tienda: z.string().max(60).optional().describe("Tienda, si se busca por teléfono y el token ve más de una."),
  limite: z.number().int().min(1).max(100).optional().describe("Cuántos mensajes, los más recientes (1 a 100; 40 si no se dice)."),
}).strict();

const CHATBY_AUTHOR: Record<ChatbyMessage["kind"], string> = {
  cliente: "cliente",
  bot: "bot",
  equipo: "equipo",
  nota: "nota_interna",
  otro: "otro",
};

/** Los mensajes de Chatby, como los ve el agente: en orden, sin enlaces a archivos ni coordenadas. PURA. */
export function agentChatbyTranscript(messages: readonly ChatbyMessage[]) {
  return [...messages]
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""))
    .map((m) => ({
      fecha: m.at,
      autor: CHATBY_AUTHOR[m.kind] ?? "otro",
      texto: m.text || null,
      ...(m.media ? { adjunto: m.media } : {}),
      ...(m.template ? { plantilla: m.template } : {}),
      ...(m.button ? { boton: true } : {}),
      ...(m.error ? { no_entregado: true } : {}),
      // Que mandó su ubicación, sin la coordenada: la guía la usa desde Kapta.
      ...(m.location ? { ubicacion_enviada: true } : {}),
    }));
}

/** La parte de Chatby de la respuesta, o por qué no está. */
async function chatbyPart(deps: AgentToolDeps, phone: string | null): Promise<{ ok: boolean; part: Record<string, unknown>; saturado?: true }> {
  if (!deps.chatby) return { ok: false, part: { nota: "Chatby no está disponible en este conector." } };
  if (!phone) return { ok: false, part: { nota: "Sin celular para buscar en Chatby." } };
  try {
    const c = await deps.chatby(phone);
    if (c.status === "ok") {
      const mensajes = agentChatbyTranscript(c.messages);
      return { ok: true, part: { mensajes, ...(mensajes.length ? {} : { nota: "La conversación de Chatby no tiene mensajes." }) } };
    }
    if (c.status === "sin_conversacion") return { ok: true, part: { mensajes: [], nota: "Esta clienta no tiene conversación en Chatby." } };
    if (c.status === "sin_clave") return { ok: false, part: { nota: "Kapta no tiene la clave de Chatby." } };
    if (c.status === "sin_celular") return { ok: false, part: { nota: "Sin celular para buscar en Chatby." } };
    return { ok: false, part: { nota: CHATBY_UNREAD }, ...(c.saturado ? { saturado: true as const } : {}) };
  } catch {
    return { ok: false, part: { nota: CHATBY_UNREAD } };
  }
}

const CHATBY_UNREAD = "No se pudo leer Chatby ahora: no des este pedido por «sin confirmar».";

/** Por qué no se lee el chat y desde qué hora se puede, para que el agente pare en vez de insistir. PURA. */
export function agentChatStopMessage(code: AgentChatStop["code"] | "chatby_saturado", until: Date): string {
  const why =
    code === "tope_de_chats"
      ? `Ya se leyeron ${AGENT_CHATS_PER_HOUR} chats en la última hora, el tope de Kapta entre todas las conexiones.`
      : "Chatby está recibiendo demasiadas consultas y no deja leer más por ahora.";
  // Hacia arriba: a esa hora ya se puede.
  const at = limaTimeHHMM(new Date(until.getTime() + 59_999));
  return `${why} Para aquí y sigue a partir de las ${at} (hora de Lima). Los pedidos que no leíste quedan pendientes: no los des por «sin confirmar».`;
}

const leerConversacion: AgentTool<typeof conversationInput> = {
  name: "leer_conversacion",
  title: "Leer la conversación de WhatsApp",
  description:
    "Lee los mensajes de WhatsApp entre la tienda y el cliente de un pedido o de un teléfono, del más antiguo al más reciente, con fecha y autor. " +
    "`mensajes` son los de Kapso (bot de pedidos y asesoras); `chatby` son los del bot de confirmación Chatby (los últimos 20), donde muchas clientas " +
    "confirman su pedido. Mira los dos antes de decir si un pedido está confirmado. No marca nada como leído ni envía mensajes. " +
    `Se pueden leer ${AGENT_CHATS_PER_HOUR} chats por hora entre todas las conexiones: lee solo los que necesites. Si contesta ` +
    "`tope_de_chats`, `chatby_saturado` o `chatby_en_pausa`, para y sigue a la hora que dice.",
  scope: "conversaciones.leer",
  input: conversationInput,
  async run(ctx, args, deps) {
    if (!args.pedido && !args.telefono) return fail("faltan_datos", "Indica el pedido o el teléfono.");
    let store: AgentStore;
    let phone: string | null;
    let conversationId: string | null = null;
    let orderId: string | null = null;
    if (args.pedido) {
      const found = await findMasterRow(ctx, deps, args.pedido, "order_id,store_id,customer_phone");
      if ("error" in found) return found.error!;
      store = ctx.stores.find((s) => s.id === found.row.store_id)!;
      orderId = found.row.order_id as string;
      const { data: order } = await deps.admin.from("orders").select("kapso_conversation_id,customer_phone").eq("id", orderId).maybeSingle();
      conversationId = textOrNull((order as { kapso_conversation_id?: string } | null)?.kapso_conversation_id);
      phone = normalizePhone((found.row.customer_phone as string | null) ?? (order as { customer_phone?: string } | null)?.customer_phone ?? null);
    } else {
      const pick = pickAgentStore(ctx.stores, args.tienda);
      if (!pick.ok) return fail("tienda_desconocida", pick.message);
      store = pick.store;
      phone = normalizePhone(args.telefono);
      if (!phone || !/^[0-9]{8,15}$/.test(phone)) return fail("telefono_invalido", "Ese teléfono no es válido.");
      const { data: lead } = await deps.admin
        .from("leads")
        .select("kapso_conversation_id")
        .eq("store_id", store.id)
        .eq("phone", phone)
        .maybeSingle();
      conversationId = textOrNull((lead as { kapso_conversation_id?: string } | null)?.kapso_conversation_id);
    }
    const stop = await deps.chatStop?.();
    if (stop) return fail(stop.code, agentChatStopMessage(stop.code, stop.until), { storeId: store.id, orderId });
    const chatbyRead = chatbyPart(deps, phone);

    // Kapso: los mensajes, o por qué no hay. Si Kapso falla y Chatby tampoco
    // contesta, es un error; si Chatby contesta, se devuelve lo de Chatby.
    let kapso: { ok: true; mensajes: ReturnType<typeof agentTranscript>; nota?: string } | { ok: false; code: string; message: string };
    const key = await deps.kapsoKey(store.id);
    if (!key) {
      kapso = { ok: false, code: "sin_kapso", message: `${store.name} no tiene Kapso configurado.` };
    } else {
      const opts: KapsoClientOpts = { apiKey: key };
      try {
        if (!conversationId && phone) conversationId = await deps.conversationByPhone(opts, phone);
        if (!conversationId) {
          kapso = { ok: true, mensajes: [], nota: "No hay conversación de WhatsApp en Kapso con este cliente." };
        } else {
          const mensajes = agentTranscript(await deps.transcript(opts, conversationId, 2), args.limite ?? 40);
          kapso = { ok: true, mensajes, ...(mensajes.length ? {} : { nota: "La conversación no tiene mensajes." }) };
        }
      } catch {
        kapso = { ok: false, code: "kapso_no_disponible", message: "No se pudo leer la conversación en Kapso ahora. Reintenta en unos segundos." };
      }
    }
    const chatby = await chatbyRead;
    // Sin Chatby la mitad de las confirmaciones no se ven: que pare, y con esta
    // línea del registro paran también las demás conexiones.
    if (chatby.saturado) {
      const until = new Date(deps.now.getTime() + AGENT_CHATBY_PAUSE_MINUTES * 60_000);
      return fail("chatby_saturado", agentChatStopMessage("chatby_saturado", until), { storeId: store.id, orderId });
    }
    if (!kapso.ok && !chatby.ok) return fail(kapso.code, kapso.message, { storeId: store.id, orderId });
    return {
      ok: true,
      storeId: store.id,
      orderId,
      data: {
        tienda: store.name,
        telefono: phone,
        mensajes: kapso.ok ? kapso.mensajes : [],
        ...(kapso.ok ? (kapso.nota ? { nota: kapso.nota } : {}) : { nota: kapso.message }),
        chatby: chatby.part,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// consultar_politicas
// ---------------------------------------------------------------------------

const policiesInput = z.object({
  tienda: z.string().max(60).optional().describe("Tienda (por ejemplo «Kenku» o «Aurela»)."),
  distrito: z.string().max(80).optional().describe("Distrito del cliente, para saber si hay contraentrega o va por agencia."),
  provincia: z.string().max(80).optional(),
  departamento: z.string().max(80).optional(),
}).strict();

/** Las reglas que Kapta calcula, para una tienda y (si se dice) un destino. PURA salvo por la cobertura que recibe. */
export function agentCalculatedPolicies(coverageKind: string | null | undefined, place: { distrito?: string; provincia?: string; departamento?: string } | null) {
  return {
    adelanto_minimo: { monto: ADELANTO_MINIMO, moneda: "PEN", texto: `Envíos por agencia: adelanto mínimo de ${ADELANTO_MINIMO_LABEL}; el saldo se paga antes de recoger.` },
    ...(place
      ? { destino: { ...place, ...coberturaParaAgente(coverageKind ?? null) } }
      : {}),
    fuente: "Calculado por Kapta: adelanto mínimo (lib/adelanto-minimo.ts) y cobertura por distrito (order_coverage_for).",
  };
}

const consultarPoliticas: AgentTool<typeof policiesInput> = {
  name: "consultar_politicas",
  title: "Consultar políticas de la tienda",
  description:
    "Devuelve las políticas de una tienda en dos partes. «calculadas»: lo que Kapta calcula, el adelanto mínimo para envíos por agencia y, si se indica el distrito, si ese destino tiene contraentrega o va por agencia. «escritas»: las que la tienda escribió (cambios, devoluciones, garantías…), solo las vigentes hoy, con su fecha. Si ninguna cubre lo que se pregunta, no la inventes. Solo lectura.",
  scope: "politicas.leer",
  input: policiesInput,
  async run(ctx, args, deps) {
    const pick = pickAgentStore(ctx.stores, args.tienda);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    const store = pick.store;
    const place = args.distrito
      ? { distrito: args.distrito, ...(args.provincia ? { provincia: args.provincia } : {}), ...(args.departamento ? { departamento: args.departamento } : {}) }
      : null;
    let coverage: string | null = null;
    if (place) {
      const { data, error } = await deps.admin.rpc("order_coverage_for", {
        p_store_id: store.id,
        p_region: args.departamento ?? null,
        p_province: args.provincia ?? null,
        p_district: args.distrito,
        p_day: limaDayOf(deps.now),
      });
      // Sin respuesta, «por revisar»: no se afirma una cobertura que no se pudo calcular.
      coverage = !error && typeof data === "string" ? data : null;
    }
    const today = limaDayOf(deps.now);
    const written = await deps.admin
      .from("store_policies")
      .select("id,store_id,title,body,valid_from,valid_until,source,version,updated_at,retired_at")
      .eq("store_id", store.id)
      .is("retired_at", null)
      .lte("valid_from", today)
      .or(`valid_until.is.null,valid_until.gte.${today}`)
      .order("title", { ascending: true })
      .limit(POLICIES_FOR_AGENT_MAX);
    // Sin la 0315 o con la base caída, las calculadas igual; las escritas en null
    // («no se pudieron leer»), que no es lo mismo que «la tienda no escribió ninguna».
    const escritas = written.error
      ? null
      : policiesInForce((written.data ?? []) as StorePolicyRow[], today).map(agentWrittenPolicy);
    return {
      ok: true,
      storeId: store.id,
      data: {
        tienda: store.name,
        dia: today,
        calculadas: agentCalculatedPolicies(coverage, place),
        escritas,
        ...(escritas === null
          ? { nota: "No se pudieron leer las políticas escritas de la tienda ahora. No las supongas." }
          : escritas.length
            ? {}
            : { nota: "La tienda no tiene políticas escritas vigentes. Para lo que no cubren las calculadas, no inventes una." }),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// pedidos_sin_ubicacion (MOM §42.13, 08-12-2026; 0377)
// ---------------------------------------------------------------------------
//
// La cola de pedidos cuyo reintento de Lima quedó «Sin ubicación» y a los que
// Kapta le pide la ubicación al agente (owner: «ambos puede ser?»). Kapta se
// la manda a Grok por la API (`agent_ask_enabled`), y la rutina de Grok la lee
// aquí. Sale de la lista cuando el agente deja su propuesta con
// `proponer_ubicacion`, de la clase que sea.

export const QUEUE_PAGE_MAX = 30;

/** Un pedido de la cola, como lo ve el agente. PURA. */
export function agentQueueResult(item: AgentLocationQueueItem, stores: readonly AgentStore[]) {
  return {
    pedido: item.request.order_name,
    tienda: storeName(stores, item.request.store_id),
    distrito: textOrNull(item.district),
    provincia: textOrNull(item.province),
    direccion: textOrNull(item.address),
    pedida_el: item.request.requested_at,
    estado: AGENT_LOCATION_REQUEST_LABEL[item.request.status] ?? item.request.status,
  };
}

const queueInput = z.object({
  tienda: searchInput.shape.tienda,
  limite: z.number().int().min(1).max(QUEUE_PAGE_MAX).optional().describe(`Cuántos pedidos como máximo (1 a ${QUEUE_PAGE_MAX}; 10 si no se dice).`),
}).strict();

const pedidosSinUbicacion: AgentTool<typeof queueInput> = {
  name: "pedidos_sin_ubicacion",
  title: "Pedidos a los que les falta la ubicación",
  description:
    "Los pedidos de Lima cuyo reintento por Aliclik necesita la ubicación de entrega y no la tienen (los que quedaron «Sin ubicación» y las novedades de GF Courier), " +
      "del más antiguo al más nuevo, " +
    "con su distrito y dirección. Para cada uno: lee el pedido (`obtener_pedido`) y su conversación (`leer_conversacion`), búscalo en mapas y " +
    "llama UNA vez a `proponer_ubicacion` con la clase honesta y `precision_m`; con eso sale de la lista. Solo lectura.",
  scope: "pedidos.leer",
  input: queueInput,
  async run(ctx, args, deps) {
    let stores = ctx.stores;
    if (args.tienda) {
      const pick = pickAgentStore(ctx.stores, args.tienda);
      if (!pick.ok) return fail("tienda_desconocida", pick.message);
      stores = [pick.store];
    }
    let loaded: Awaited<ReturnType<typeof loadAgentLocationQueue>>;
    try {
      loaded = await loadAgentLocationQueue(deps.admin, { today: limaDateKey(deps.now), storeIds: stores.map((s) => s.id), limit: args.limite ?? 10 });
    } catch {
      return fail("base_no_disponible", "No se pudo leer la lista ahora. Reintenta en unos segundos.");
    }
    if (loaded.error) return fail("base_no_disponible", "No se pudo leer la lista ahora. Reintenta en unos segundos.");
    const pedidos = loaded.items.map((item) => agentQueueResult(item, ctx.stores));
    return {
      ok: true,
      storeId: stores.length === 1 ? stores[0]!.id : null,
      data: {
        pedidos,
        cantidad: pedidos.length,
        ...(pedidos.length ? {} : { nota: "No hay pedidos esperando su ubicación." }),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// pedidos_para_guia (MOM §42.15, 27-12-2026)
// ---------------------------------------------------------------------------
//
// Dónde mirar para crear guías por su cuenta: Provincia contraentrega en Por
// confirmar, sin guía. Que un pedido esté aquí no dice que la clienta confirmó;
// eso lo lee el agente en el chat y Kapta lo comprueba al pedir la guía.

export const GUIDE_QUEUE_PAGE_MAX = 30;

/** Un pedido de la lista, como lo ve el agente: sin nombre, celular ni dirección, que no hacen falta para elegirlo. PURA. */
export function agentGuideQueueResult(item: AgentGuideQueueItem, stores: readonly AgentStore[]) {
  const { row, check } = item;
  const chatby = agentChatbyState(check, row.order_created_at);
  return {
    pedido: row.order_name,
    tienda: storeName(stores, row.store_id),
    fecha: row.order_created_at,
    distrito: textOrNull(row.district),
    provincia: textOrNull(row.province),
    departamento: textOrNull(row.region),
    total: numOrNull(row.order_total),
    chatby: { estado: chatby.estado, que_dijo: chatby.que_dijo, leido: chatby.leido },
    venta_por_chat: isChatSale(row.sales_channel),
    ubicacion_del_pedido: row.latitude != null && row.longitude != null,
    falta: agentGuideMissing(row),
  };
}

const guideQueueInput = z.object({
  tienda: searchInput.shape.tienda,
  pagina: z.number().int().min(1).max(100).optional().describe("Página (1 si no se dice)."),
  por_pagina: z.number().int().min(1).max(GUIDE_QUEUE_PAGE_MAX).optional().describe(`Pedidos por página (1 a ${GUIDE_QUEUE_PAGE_MAX}; 15 si no se dice).`),
}).strict();

const pedidosParaGuia: AgentTool<typeof guideQueueInput> = {
  name: "pedidos_para_guia",
  title: "Pedidos a los que se les puede crear la guía",
  description:
    "Los pedidos de Provincia contraentrega que siguen en Por confirmar y todavía no tienen guía: los que hay que revisar para crear guías por tu cuenta (origen «rutina»). " +
    "Primero los que ya mandaron su mensaje por Chatby, después los que pulsaron el botón «Confirmar pedido» y las ventas por chat, y luego el resto. Estar en la lista NO quiere decir que la clienta confirmó. " +
    "Para cada uno: lee su conversación (`leer_conversacion`), busca el mensaje en el que ella confirma con sus palabras o el botón «Confirmar pedido» que pulsó después de hacer el pedido " +
    "y, si existe, llama a `crear_guia_aliclik` con ese mensaje (o el texto del botón) copiado tal cual en `confirmacion`. " +
    "Con `venta_por_chat: true` la venta la cerró el bot o una asesora conversando y el pedido se registró después: ahí también vale el «sí», el «confirmo» o el botón «Confirmar pedido» " +
    `con el que ella cerró la compra, hasta ${AGENT_CHAT_SALE_MAX_HOURS} horas antes del pedido, o que elija con qué paga («Efectivo gracias») cuando le preguntaron si confirma o cómo va a pagar; no lo descartes por ser de antes. ` +
    "Que después pregunte cuándo o a qué hora llega, o reaccione con 👍, ❤️ o 🙏 (`reaccion`), no es un cambio: " +
    "pídela igual y que decida Kapta. Si no confirmó, si pidió un día concreto o si pidió cambiar algo, pasa al siguiente. " +
    `Los que ya trabajaste salen de la lista; los que Kapta no dejó crear vuelven a las ${AGENT_GUIDE_RETRY_HOURS} horas. Solo lectura.`,
  scope: "pedidos.leer",
  input: guideQueueInput,
  async run(ctx, args, deps) {
    let stores = ctx.stores;
    if (args.tienda) {
      const pick = pickAgentStore(ctx.stores, args.tienda);
      if (!pick.ok) return fail("tienda_desconocida", pick.message);
      stores = [pick.store];
    }
    const storeId = stores.length === 1 ? stores[0]!.id : null;
    const queue = await loadAgentGuideQueue(deps.admin, { orgId: ctx.orgId, tokenId: ctx.tokenId, storeIds: stores.map((s) => s.id), now: deps.now }).catch(() => null);
    if (!queue) return fail("base_no_disponible", "No se pudo leer la lista ahora. Reintenta en unos segundos.", { storeId });
    if (queue.mode === "apagado") {
      return fail("apagado", "Las guías del agente están Apagadas en Automatizaciones › Conector de IA. Las enciende el dueño.", { storeId });
    }
    const page = args.pagina ?? 1;
    const size = args.por_pagina ?? 15;
    const pedidos = queue.items.slice((page - 1) * size, page * size).map((item) => agentGuideQueueResult(item, ctx.stores));
    return {
      ok: true,
      storeId,
      data: {
        interruptor: AGENT_MODE_LABEL[queue.mode],
        total: queue.items.length,
        en_espera: queue.resting,
        pagina: page,
        paginas: Math.max(1, Math.ceil(queue.items.length / size)),
        pedidos,
        ...(pedidos.length ? {} : { nota: queue.items.length ? "Esa página está vacía: hay menos páginas." : "No hay pedidos por revisar ahora." }),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// Las de escritura (MOM §42.9, parte 3; 0323)
// ---------------------------------------------------------------------------

const origenField = z
  .enum(["chat", "rutina"])
  .describe(
    "«chat»: quien conversa contigo te lo pidió y aprobó lo que vas a hacer en esta conversación. «rutina»: lo decides tú por tu cuenta. " +
      "Di la verdad: en Simulación lo de «rutina» solo se registra, y todo queda en el registro que revisa el dueño.",
  );
const codigoField = z.string().max(60).describe("El código de confirmación que devolvió la vista previa. Con él se hace la acción; sin él, solo se pide la vista previa.");

const ACTIONS_UNAVAILABLE = fail("no_disponible", "Las acciones del agente no están disponibles en este conector.");

/** El pedido para una acción: el mismo que ve `obtener_pedido`, en las tiendas del token. */
async function actionOrder(ctx: AgentContext, deps: AgentToolDeps, raw: string): Promise<{ order?: AgentOrderRef; error?: AgentToolOutcome }> {
  const found = await findMasterRow(ctx, deps, raw, "order_id,store_id,order_name,customer_phone");
  if ("error" in found) return { error: found.error! };
  const store = ctx.stores.find((s) => s.id === found.row.store_id)!;
  return {
    order: {
      orderId: found.row.order_id as string,
      storeId: store.id,
      storeName: store.name,
      orderName: (found.row.order_name as string | null) ?? normalizeBotOrderName(raw) ?? raw,
      customerPhone: (found.row.customer_phone as string | null) ?? null,
    },
  };
}

const noteInput = z.object({
  pedido: orderInput.shape.pedido,
  texto: z.string().min(3).max(1000).describe("La nota, en español, para el equipo. Hechos y lo que falta hacer; sin datos que no estén en Kapta."),
  origen: origenField,
}).strict();

const agregarNota: AgentTool<typeof noteInput> = {
  name: "agregar_nota",
  title: "Dejar una nota en el pedido",
  description:
    "Deja una nota en la Actividad del pedido, marcada como «Agente de IA», para que el equipo la lea. Se hace al momento (no tiene vista previa). " +
    "No cambia el estado del pedido ni avisa a la clienta. La misma nota dos veces en el mismo pedido no se repite.",
  scope: "pedidos.nota",
  input: noteInput,
  async run(ctx, args, deps) {
    if (!deps.actions) return ACTIONS_UNAVAILABLE;
    const { order, error } = await actionOrder(ctx, deps, args.pedido);
    if (!order) return error!;
    return deps.actions.note(ctx, order, { text: args.texto, origin: args.origen });
  },
};

const locationInput = z.object({
  pedido: orderInput.shape.pedido,
  clase: z.enum(AGENT_LOCATION_CLASSES).describe(
    "Qué tan precisa es la ubicación. «domicilio_localizado»: la casa o el edificio, con evidencia (número de puerta, lote o fachada). " +
      "«gps_cliente»: el punto que la clienta mandó. «manzana», «calle_sector» y «referencia_publica»: aproximaciones (un colegio, un parque, la vía). " +
      "«no_localizado»: no se encontró. Di la verdad: solo las dos primeras se le ofrecen al equipo como ubicación para el courier.",
  ),
  latitud: z.number().min(AGENT_LAT_RANGE[0]).max(AGENT_LAT_RANGE[1]).optional().describe("Latitud en grados decimales (el Perú es negativa: -12.0464)."),
  longitud: z.number().min(AGENT_LNG_RANGE[0]).max(AGENT_LNG_RANGE[1]).optional().describe("Longitud en grados decimales (el Perú es negativa: -77.0428)."),
  fuente: z.string().min(3).max(200).describe("De dónde salió el punto y qué lo sustenta (por ejemplo «OpenStreetMap, lote 12 de la Mz C» o «ubicación enviada por la clienta»). Sin datos personales."),
  precision_m: z.number().int().min(AGENT_PRECISION_RANGE[0]).max(AGENT_PRECISION_RANGE[1]).optional().describe(
    "A cuántos metros, como mucho, está la puerta de la clienta de este punto, según tu evidencia (sé honesto: un edificio con número, 20–50 m; una manzana, 100–200 m; una avenida o un mercado, 300 m o más). " +
      `Los reintentos de Kapta usan sin persona solo un «domicilio_localizado» de ${AGENT_AUTO_MAX_METERS} m o menos.`,
  ),
  pendiente: z.string().max(400).optional().describe("Lo que falta para estar seguros, si algo falta."),
  origen: origenField,
}).strict();

const proponerUbicacion: AgentTool<typeof locationInput> = {
  name: "proponer_ubicacion",
  title: "Proponer la ubicación del pedido",
  description:
    "Deja en el pedido la ubicación que investigaste, como DATO (clase, latitud y longitud) y como nota en la Actividad. Úsala en vez de `agregar_nota` " +
    "cada vez que revises la ubicación de un pedido. No cambia la ubicación del pedido ni crea guías: una persona mira el punto en el mapa y decide si lo usa. " +
    "Toda clase menos «no_localizado» lleva `latitud` y `longitud`. La misma propuesta dos veces en el mismo pedido no se repite.",
  scope: "pedidos.nota",
  input: locationInput,
  async run(ctx, args, deps) {
    if (!deps.actions) return ACTIONS_UNAVAILABLE;
    const { order, error } = await actionOrder(ctx, deps, args.pedido);
    if (!order) return error!;
    const located = agentCoordinateOk(args.latitud, args.longitud);
    if (args.clase !== "no_localizado" && !located) {
      return fail("faltan_datos", "Con esa clase indica `latitud` y `longitud`. Si no hay un punto, usa la clase «no_localizado».", { storeId: order.storeId, orderId: order.orderId });
    }
    const point = located ? { lat: args.latitud, lng: args.longitud } : {};
    return deps.actions.note(ctx, order, {
      text: agentLocationNoteBody({ clase: args.clase, ...point, fuente: args.fuente, pendiente: args.pendiente, precisionM: args.precision_m, today: limaDateKey(deps.now) }),
      origin: args.origen,
      details: agentLocationDetails({ clase: args.clase, ...point, fuente: args.fuente, precisionM: args.precision_m }),
    });
  },
};

const whatsappInput = z.object({
  pedido: orderInput.shape.pedido,
  texto: z.string().max(1000).optional().describe("El mensaje para la clienta (solo en la vista previa)."),
  origen: origenField.optional(),
  codigo: codigoField.optional(),
}).strict();

const enviarWhatsapp: AgentTool<typeof whatsappInput> = {
  name: "enviar_whatsapp",
  title: "Enviar un WhatsApp a la clienta",
  description:
    "Le escribe a la clienta del pedido por WhatsApp (Kapso), en DOS pasos. 1) Con `texto` y `origen`: vista previa, no envía nada y devuelve un " +
    "`codigo_confirmacion` de 10 minutos. 2) Con el mismo `pedido` y `codigo`: lo envía (o, en Simulación y con origen «rutina», lo registra sin enviarlo). " +
    "Con origen «chat», enséñale la vista previa a quien te lo pidió y confirma solo si la aprueba. Solo dentro de las 24 h desde el último mensaje de la clienta; " +
    "un mensaje por pedido cada 4 horas, nunca el mismo texto dos veces y con un tope diario. No sirve para cambiar estados ni anular guías.",
  scope: "whatsapp.enviar",
  input: whatsappInput,
  async run(ctx, args, deps) {
    if (!deps.actions) return ACTIONS_UNAVAILABLE;
    const { order, error } = await actionOrder(ctx, deps, args.pedido);
    if (!order) return error!;
    if (args.codigo) return deps.actions.confirm(ctx, order, "whatsapp", args.codigo);
    if (!args.texto || !args.origen) return fail("faltan_datos", "Para la vista previa indica `texto` y `origen`; para enviarlo, el `codigo` de la vista previa.", { storeId: order.storeId, orderId: order.orderId });
    return deps.actions.previewWhatsapp(ctx, order, { text: args.texto, origin: args.origen });
  },
};

const guideInput = z.object({
  pedido: orderInput.shape.pedido,
  origen: origenField.optional(),
  confirmacion: z
    .string()
    .max(2000)
    .optional()
    .describe(
      "El mensaje con el que la clienta confirmó ESTE pedido, copiado tal cual de leer_conversacion (de Kapso o de Chatby). Obligatorio con origen «rutina»; solo en la vista previa. " +
        "Kapta lo busca en el chat: si no está, si no es de ella o si después escribió algo que cambie el pedido, no hay guía. Vale el botón «Confirmar pedido» si lo pulsó después de hacer el pedido; un audio no vale. " +
        "En una venta por chat (`venta_por_chat` en pedidos_para_guia) vale el mensaje o el botón con el que cerró la compra, aunque sea de antes de que se registrara el pedido, también si contestó con qué paga.",
    ),
  codigo: codigoField.optional(),
}).strict();

const crearGuiaAliclik: AgentTool<typeof guideInput> = {
  name: "crear_guia_aliclik",
  title: "Crear la guía de Aliclik",
  description:
    "Crea la guía contra entrega de Aliclik del pedido, en DOS pasos y por el mismo camino que el botón de Kapta (las mismas compuertas: pago, " +
    "rechazos, duplicados, riesgo, salidas). 1) Con `origen`: cotiza y devuelve courier, costo, lo que se cobra en la puerta y un `codigo_confirmacion` " +
    "de 10 minutos; no crea nada. 2) Con el mismo `pedido` y `codigo`: la crea (o, en Simulación y con origen «rutina», la registra sin crearla). " +
    "Con origen «chat», enséñale la vista previa a quien te lo pidió y confirma solo si la aprueba. " +
    "Con origen «rutina» (por tu cuenta) solo vale para Provincia contraentrega en Por confirmar, y hay que indicar en `confirmacion` el mensaje exacto (o el botón) con el que la clienta " +
    "confirmó: Kapta lo comprueba en el chat antes de cotizar y otra vez al crear, y con la guía creada registra la confirmación del pedido. " +
    "Si al pedido le falta la ubicación, usa la que la clienta mandó por WhatsApp. Una guía por pedido y un tope diario. " +
    "No anula guías. Si Kapta dice que no, no insistas ni cambies el mensaje: pasa al siguiente. Si dice «incierto», no la vuelvas a pedir.",
  scope: "aliclik.crear_guia",
  input: guideInput,
  async run(ctx, args, deps) {
    if (!deps.actions) return ACTIONS_UNAVAILABLE;
    const { order, error } = await actionOrder(ctx, deps, args.pedido);
    if (!order) return error!;
    if (args.codigo) return deps.actions.confirm(ctx, order, "guia_aliclik", args.codigo);
    if (!args.origen) return fail("faltan_datos", "Para la vista previa indica `origen`; para crearla, el `codigo` de la vista previa.", { storeId: order.storeId, orderId: order.orderId });
    return deps.actions.previewGuide(ctx, order, { origin: args.origen, ...(args.confirmacion ? { confirmation: args.confirmacion } : {}) });
  },
};

// ---------------------------------------------------------------------------
// guardar_ubicacion (MOM §42.14, owner 09-12-2026; 0378)
// ---------------------------------------------------------------------------
//
// El bot del owner quiso entrar al dashboard con su computadora para pegar en
// «Corregir ubicación» los puntos que le pasó el agente de ubicaciones. El
// owner: «como el grok puede subir el GPS que le pasa el grok de
// ubicaciones?». Esta herramienta lo hace por el conector, en dos pasos y solo
// cuando se lo piden en el chat; por su cuenta el agente sigue proponiendo
// (`proponer_ubicacion`, §42.11).

const saveLocationInput = z.object({
  pedido: orderInput.shape.pedido,
  latitud: z.number().min(AGENT_LAT_RANGE[0]).max(AGENT_LAT_RANGE[1]).optional().describe("Latitud en grados decimales (el Perú es negativa: -12.0464)."),
  longitud: z.number().min(AGENT_LNG_RANGE[0]).max(AGENT_LNG_RANGE[1]).optional().describe("Longitud en grados decimales (el Perú es negativa: -77.0428)."),
  enlace: z.string().max(500).optional().describe("En vez de latitud y longitud: el enlace de Google Maps con la coordenada (por ejemplo «https://www.google.com/maps/search/?api=1&query=-12.04,-76.93»)."),
  fuente: z.string().min(3).max(200).optional().describe("De dónde salió el punto (por ejemplo «agente de ubicaciones: frente al Tambo Puruchuco, lo dijo la clienta en un audio»). Solo en la vista previa."),
  origen: z.literal("chat").optional().describe("Siempre «chat»: solo se guarda cuando una persona te lo pidió en esta conversación. Solo en la vista previa."),
  codigo: codigoField.optional(),
}).strict();

/** El punto de la herramienta: latitud y longitud, o el enlace de Maps. Pura. */
export function agentSaveLocationPoint(args: { latitud?: number; longitud?: number; enlace?: string }): { lat: number; lng: number } | null {
  if (agentCoordinateOk(args.latitud, args.longitud)) return { lat: args.latitud, lng: args.longitud as number };
  const found = args.enlace ? coordinateInText(args.enlace) : null;
  return found && agentCoordinateOk(found.lat, found.lng) ? found : null;
}

const guardarUbicacion: AgentTool<typeof saveLocationInput> = {
  name: "guardar_ubicacion",
  title: "Guardar la ubicación del pedido",
  description:
    "Guarda en el pedido la coordenada de entrega, como «Corregir ubicación» de la ficha: las guías y los reintentos de Lima la usan como GPS del pedido. " +
    "SOLO cuando una persona te lo pide en esta conversación (origen «chat»); por tu cuenta, usa proponer_ubicacion. En DOS pasos: " +
    "1) Con `latitud` y `longitud` (o `enlace` de Maps), `fuente` y `origen: \"chat\"`: vista previa con el punto nuevo, el que tiene hoy y la distancia; no guarda nada y devuelve un " +
    "`codigo_confirmacion` de 10 minutos. 2) Enséñale el enlace del mapa a quien te lo pidió y, si lo aprueba, llama con el mismo `pedido` y el `codigo`: lo guarda. " +
    "Queda en la Actividad del pedido como «Agente de IA». No crea guías ni le escribe a la clienta.",
  scope: "pedidos.ubicacion",
  input: saveLocationInput,
  async run(ctx, args, deps) {
    if (!deps.actions) return ACTIONS_UNAVAILABLE;
    const { order, error } = await actionOrder(ctx, deps, args.pedido);
    if (!order) return error!;
    if (args.codigo) return deps.actions.confirm(ctx, order, "ubicacion", args.codigo);
    const point = agentSaveLocationPoint(args);
    if (!point) {
      return fail("faltan_datos", "Indica `latitud` y `longitud` dentro del Perú, o un `enlace` de Google Maps que traiga la coordenada.", { storeId: order.storeId, orderId: order.orderId });
    }
    if (!args.fuente || !args.origen) {
      return fail("faltan_datos", "Para la vista previa indica `fuente` y `origen: \"chat\"`; para guardarla, el `codigo` de la vista previa.", { storeId: order.storeId, orderId: order.orderId });
    }
    return deps.actions.previewLocation(ctx, order, { lat: point.lat, lng: point.lng, fuente: args.fuente, origin: args.origen });
  },
};

// ---------------------------------------------------------------------------
// ver_presupuestos y cambiar_presupuesto (MOM §42.16, owner 27-12-2026; 0391)
// ---------------------------------------------------------------------------

const budgetsInput = z.object({
  tienda: z.string().max(60).optional().describe("Tienda (por ejemplo «Kenku Peru» o «Aurela»)."),
}).strict();

const verPresupuestos: AgentTool<typeof budgetsInput> = {
  name: "ver_presupuestos",
  title: "Ver los presupuestos de Meta",
  description:
    "Lista los presupuestos diarios activos de Meta Ads de una tienda (el de la campaña o, si lo lleva cada conjunto, el de cada uno) con lo que dice «CPA por producto» " +
    "de los últimos días: el CPA entre el ticket, la decisión (Escalar, Mantener o Reducir) y qué puedes hacer por tu cuenta (subir, bajar o nada). Primero los que piden un cambio. " +
    "Úsala antes de cambiar_presupuesto. Solo lectura.",
  scope: "anuncios.leer",
  input: budgetsInput,
  async run(ctx, args, deps) {
    if (!deps.budget) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.tienda);
    return pick.ok ? deps.budget.list(ctx, pick.store) : fail("tienda_desconocida", pick.message);
  },
};

const budgetInput = z.object({
  tienda: budgetsInput.shape.tienda,
  // Solo dígitos: el id va en la dirección de la API de Meta.
  id: z.string().regex(/^[0-9]{5,25}$/).describe("El `id` de la campaña o del conjunto, tal como lo devolvió ver_presupuestos."),
  nivel: z.enum(["campana", "conjunto"]).optional().describe("El `nivel` que devolvió ver_presupuestos. Solo en la vista previa."),
  presupuesto_diario: z.number().positive().max(1_000_000).optional().describe("Cuánto debe quedar al día, en la moneda de la cuenta (no el aumento). Solo en la vista previa."),
  origen: origenField.optional(),
  codigo: codigoField.optional(),
}).strict();

const cambiarPresupuesto: AgentTool<typeof budgetInput> = {
  name: "cambiar_presupuesto",
  title: "Subir o bajar un presupuesto de Meta",
  description:
    "Sube o baja el presupuesto diario de una campaña o de un conjunto activo de Meta Ads: es dinero real. En DOS pasos: " +
    "1) Con `id`, `nivel`, `presupuesto_diario` y `origen`: vista previa con el monto de hoy, el nuevo, el porcentaje y la decisión de «CPA por producto»; no cambia nada y devuelve un " +
    "`codigo_confirmacion` de 10 minutos. 2) Con el mismo `id` y el `codigo`: lo cambia en Meta (o, en Simulación y con origen «rutina», lo registra sin cambiarlo). " +
    `Hasta ${AGENT_BUDGET_MAX_PCT} % por vez, un cambio por día en cada presupuesto y un tope diario. ` +
    "Con origen «rutina» solo se permite lo que ver_presupuestos dice en `por_tu_cuenta_puedes`. Con origen «chat», enséñale la vista previa (y su `aviso`, si trae) a quien te lo pidió y confirma solo si la aprueba. " +
    "No prende, pausa ni crea campañas. Si dice «incierto», no lo vuelvas a pedir.",
  scope: "anuncios.presupuesto",
  input: budgetInput,
  async run(ctx, args, deps) {
    if (!deps.budget) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.tienda);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    if (args.codigo) return deps.budget.confirm(ctx, pick.store, args.id, args.codigo);
    if (!args.nivel || args.presupuesto_diario == null || !args.origen) {
      return fail("faltan_datos", "Para la vista previa indica `nivel`, `presupuesto_diario` y `origen`; para cambiarlo, el `codigo` de la vista previa.", { storeId: pick.store.id });
    }
    return deps.budget.preview(ctx, pick.store, { id: args.id, level: args.nivel, daily: args.presupuesto_diario, origin: args.origen });
  },
};

// ---------------------------------------------------------------------------
// El catálogo
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 15–19. Anuncios de Meta en pausa (MOM §42.17)
// ---------------------------------------------------------------------------

const metaId = (what: string) => z.string().trim().regex(/^(act_)?\d{5,30}$/, "Es un número de Meta.").describe(what);
const storeRef = z.string().trim().max(80).optional().describe("Id o nombre de la tienda. Obligatorio si el token ve más de una.");

const publishResourcesInput = z.object({
  store_id: storeRef,
  ad_account_id: metaId("Cuenta publicitaria: con ella salen sus campañas, con CBO o ABO.").optional(),
  campaign_id: metaId("Campaña: con ella salen sus conjuntos. Va con `ad_account_id`.").optional(),
  template_adset_id: metaId("Conjunto: con él salen sus anuncios, para elegir el modelo. Va con `campaign_id`.").optional(),
  drive_folder_id: z.string().trim().min(10).max(300).optional().describe("Id o enlace de una carpeta de Google Drive: con ella salen sus videos, imágenes y subcarpetas."),
}).strict();

const listarRecursosPublicador: AgentTool<typeof publishResourcesInput> = {
  name: "listar_recursos_publicador",
  title: "Ver con qué publicar en Meta",
  description:
    "Lo que se necesita para crear_tanda_anuncios, paso a paso: sin nada más, las cuentas publicitarias de la tienda y el correo con el que se comparte la carpeta de Drive; con `ad_account_id`, " +
    "sus campañas (CBO: el presupuesto es de la campaña; ABO: de cada conjunto); con `campaign_id`, sus conjuntos; con `template_adset_id`, sus anuncios con el texto, título, descripción, botón y enlace que heredaría cada anuncio nuevo (míralos antes de lanzar); " +
    "con `drive_folder_id`, los videos e imágenes de la carpeta y sus subcarpetas (`subfolders`: lo que hay dentro sale pidiendo cada una). Lo que trae `no_sirve_de_modelo_porque` no se puede usar de modelo. Solo lectura.",
  scope: "anuncios.publicar",
  readOnly: true,
  input: publishResourcesInput,
  async run(ctx, args, deps) {
    if (!deps.publish) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.store_id);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    return deps.publish.resources(ctx, pick.store, {
      accountId: args.ad_account_id,
      campaignId: args.campaign_id,
      adsetId: args.template_adset_id,
      folder: args.drive_folder_id,
    });
  },
};

/** Montos en la moneda de la cuenta, en unidades y no en centavos: la misma unidad en todas las herramientas de anuncios. */
const money = (what: string) => z.number().positive().max(100_000).describe(`${what} En unidades, no en centavos: 35 es S/ 35.00 (o US$ 35.00 si la cuenta está en dólares); hasta dos decimales.`);
const copyText = (what: string, max: number) => z.string().trim().min(1).max(max).optional().describe(what);

const createBatchInput = z.object({
  store_id: storeRef,
  ad_account_id: metaId("Cuenta publicitaria de la tienda."),
  campaign_id: metaId("Campaña de destino, que ya existe, activa o en pausa. Puede ser una vacía recién creada con duplicar_campana_meta."),
  template_adset_id: metaId("Conjunto que se copia: público, ubicaciones y optimización. Suele ser de esa campaña; también vale el de otra de la misma cuenta con el mismo objetivo y el mismo tipo de presupuesto."),
  template_ad_id: metaId("Anuncio de ese conjunto del que se heredan página, Instagram, botón, textos y enlace."),
  new_adset_name: z.string().trim().min(1).max(250).describe("Nombre del conjunto nuevo. Con más de 50 archivos, Kapta le agrega «Parte 1», «Parte 2»…"),
  drive_folder_id: z.string().trim().min(10).max(300).describe("Id o enlace de la carpeta de Google Drive, compartida con el correo de Kapta."),
  drive_file_ids: z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{10,100}$/, "Es un id de archivo de Drive.")).min(1).max(AGENT_PUBLISH_LIMITS.files).optional()
    .describe(`Solo estos archivos de la carpeta (hasta ${AGENT_PUBLISH_LIMITS.files}). Sin él, todos.`),
  daily_budget: money("Solo ABO: presupuesto diario de CADA conjunto nuevo, en la moneda de la cuenta. Sin él, el del conjunto de modelo. En una CBO se rechaza.").optional(),
  daily_spend_cap: money("Solo CBO: tope de gasto diario de CADA conjunto nuevo, en la moneda de la cuenta.").optional(),
  primary_text: copyText("Texto principal, si no quieres el del modelo.", COPY_LIMITS.primary_text),
  headline: copyText("Título, si no quieres el del modelo.", COPY_LIMITS.headline),
  description: copyText("Descripción, si no quieres la del modelo.", COPY_LIMITS.description),
  link_url: z.url({ protocol: /^https$/ }).max(COPY_LIMITS.link_url).optional().describe("Página de destino (https), si no quieres la del modelo. Las UTM del modelo se conservan."),
  permitir_repetidos: z.boolean().optional().describe("true solo si te pidieron volver a publicar los mismos archivos que ya se publicaron hoy en esta campaña."),
}).strict();

const crearTandaAnuncios: AgentTool<typeof createBatchInput> = {
  name: "crear_tanda_anuncios",
  title: "Subir videos e imágenes a Meta, en pausa",
  description:
    `Pone en cola los videos e imágenes de una carpeta de Drive (hasta ${AGENT_PUBLISH_LIMITS.files}) para crear un anuncio por archivo en conjuntos NUEVOS de una campaña que ya existe. Todo queda EN PAUSA: ` +
    `no gasta hasta que se active (una persona en Ads Manager, o activar_tanda_anuncios si este agente tiene ese permiso). Cada conjunto lleva hasta ${AGENT_PUBLISH_LIMITS.perAdSet} anuncios: con más archivos se parte en varios. ` +
    "Contesta enseguida con `batch_group_id` y `job_ids`; Kapta sube en segundo plano, despacio a propósito (unos 14 anuncios cada 5 minutos por cuenta) para que Meta no frene la cuenta. " +
    "Usa antes listar_recursos_publicador para elegir ids reales. Los textos y el enlace son los del modelo salvo los que mandes: no los inventes, usa los que te den. El mismo pedido dos veces no se duplica.",
  scope: "anuncios.publicar",
  input: createBatchInput,
  async run(ctx, args, deps) {
    if (!deps.publish) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.store_id);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    return deps.publish.create(ctx, pick.store, {
      accountId: args.ad_account_id,
      campaignId: args.campaign_id,
      adsetId: args.template_adset_id,
      adId: args.template_ad_id,
      adsetName: args.new_adset_name,
      folderLink: args.drive_folder_id,
      fileIds: args.drive_file_ids ?? null,
      dailyBudget: args.daily_budget ?? null,
      dailySpendCap: args.daily_spend_cap ?? null,
      copy: { primary_text: args.primary_text, headline: args.headline, description: args.description, link_url: args.link_url },
      allowRepeated: args.permitir_repetidos ?? false,
    });
  },
};

const batchFields = {
  store_id: z.string().trim().max(80).optional().describe("Id o nombre de la tienda de esa tanda. Opcional: sale de la propia tanda."),
  job_id: z.uuid().optional().describe("Una sola tanda (un conjunto)."),
  batch_group_id: z.uuid().optional().describe("Todo el lote, con todas sus partes."),
};
const batchRefInput = z.object(batchFields).strict();

/** El lote o la tanda que se pidió, y las tiendas donde se busca: todas las del token o solo la que diga. */
function batchTarget(ctx: AgentContext, args: z.infer<typeof batchRefInput>): { ctx: AgentContext; ref: AgentBatchRef } | { out: AgentToolOutcome } {
  const ref: AgentBatchRef | null = args.batch_group_id ? { groupId: args.batch_group_id } : args.job_id ? { jobId: args.job_id } : null;
  if (!ref) return { out: fail("faltan_datos", "Indica `batch_group_id` (todo el lote) o `job_id` (una tanda).") };
  if (!args.store_id) return { ctx, ref };
  const pick = pickAgentStore(ctx.stores, args.store_id);
  return pick.ok ? { ctx: { ...ctx, stores: [pick.store] }, ref } : { out: fail("tienda_desconocida", pick.message) };
}

const estadoTandaAnuncios: AgentTool<typeof batchRefInput> = {
  name: "estado_tanda_anuncios",
  title: "Ver cómo va una tanda de anuncios",
  description:
    "Cómo va lo que pidió crear_tanda_anuncios: cuántos archivos están pendientes, subiendo, en Meta sin anuncio todavía, creados en pausa (con `adset_id` y `ad_id`), fallidos (con el error) y cancelados. `estado_en_meta` dice cómo están ahora mismo en Meta. " +
    "Si la cuenta tiene que esperar, `espera` dice por qué y desde cuándo sigue (`next_retry_at`): no hace falta pedir nada, sigue sola. " +
    "Si `espera.motivo` dice que Meta frenó la cuenta, avísale al dueño: suele tener que verificar la cuenta en Ads Manager. Solo lectura.",
  scope: "anuncios.publicar",
  readOnly: true,
  input: batchRefInput,
  async run(ctx, args, deps) {
    if (!deps.publish) return ACTIONS_UNAVAILABLE;
    const target = batchTarget(ctx, args);
    return "out" in target ? target.out : deps.publish.status(target.ctx, target.ref);
  },
};

const reintentarTandaFallidos: AgentTool<typeof batchRefInput> = {
  name: "reintentar_tanda_fallidos",
  title: "Reintentar los anuncios que fallaron",
  description:
    "Vuelve a poner en cola SOLO los archivos fallidos de una tanda o de un lote. Los ya creados no se tocan ni se repiten. Lee antes el error con estado_tanda_anuncios: si Meta rechazó el texto, " +
    "la página o el video, reintentar da lo mismo. Todo sigue en pausa.",
  scope: "anuncios.publicar",
  input: batchRefInput,
  async run(ctx, args, deps) {
    if (!deps.publish) return ACTIONS_UNAVAILABLE;
    const target = batchTarget(ctx, args);
    return "out" in target ? target.out : deps.publish.retry(target.ctx, target.ref);
  },
};

const cancelBatchInput = z.object({
  ...batchFields,
  solo_pendientes: z.boolean().default(true).describe("true: cancela lo que todavía no es anuncio y deja los fallidos para reintentarlos. false: descarta también los fallidos."),
}).strict();

const cancelarTandaAnuncios: AgentTool<typeof cancelBatchInput> = {
  name: "cancelar_tanda_anuncios",
  title: "Cancelar lo que falta de una tanda",
  description:
    "Saca de la cola los archivos de una tanda (o de un lote) que todavía no son anuncio, para que Kapta no los suba. No borra ni pausa nada que ya esté en Meta: los anuncios creados se quedan como están. " +
    "Un archivo cancelado no se reabre; para publicarlo después, pide otra tanda. Se puede repetir sin efecto.",
  scope: "anuncios.publicar",
  input: cancelBatchInput,
  async run(ctx, args, deps) {
    if (!deps.publish) return ACTIONS_UNAVAILABLE;
    const target = batchTarget(ctx, args);
    return "out" in target ? target.out : deps.publish.cancel(target.ctx, target.ref, args.solo_pendientes);
  },
};

// ---------------------------------------------------------------------------
// 20–23. Operar anuncios que gastan (MOM §42.18)
// ---------------------------------------------------------------------------

const metaObjectId = z.string().trim().regex(/^\d{5,30}$/, "Es un id numérico de Meta.");
const REAL_MONEY = "Es dinero real y ocurre en el acto: úsala solo cuando te lo pidan. ";

const activateBatchInput = z.object({
  ...batchFields,
  activar_conjuntos: z.boolean().default(true).describe("true: enciende también los conjuntos nuevos de la tanda. false: solo los anuncios; no gastan mientras su conjunto siga en pausa."),
}).strict();

const activarTandaAnuncios: AgentTool<typeof activateBatchInput> = {
  name: "activar_tanda_anuncios",
  title: "Activar una tanda ya subida",
  description:
    `Enciende en Meta lo que creó crear_tanda_anuncios: sus anuncios y sus conjuntos nuevos. ${REAL_MONEY}` +
    "No enciende la campaña: si está en pausa, lo dice en `avisos`. Omite lo que ya estaba activo, lo archivado y lo que Meta rechazó. " +
    "Con una tanda grande puede contestar `faltan` mayor que 0: vuelve a llamar con los mismos datos y sigue donde quedó.",
  scope: "anuncios.operar",
  input: activateBatchInput,
  async run(ctx, args, deps) {
    if (!deps.operate) return ACTIONS_UNAVAILABLE;
    const target = batchTarget(ctx, args);
    return "out" in target ? target.out : deps.operate.activate(target.ctx, target.ref, args.activar_conjuntos);
  },
};

const statusInput = z.object({
  store_id: storeRef,
  ad_account_id: metaId("Cuenta publicitaria de la tienda, donde están esos elementos."),
  tipo: z.enum(["campaign", "adset", "ad"]).describe("Qué son los ids: campañas, conjuntos o anuncios. Todos del mismo tipo."),
  ids: z.array(metaObjectId).min(1).max(50).describe("De 1 a 50 ids de Meta."),
  estado: z.enum(["ACTIVE", "PAUSED"]).describe("ACTIVE enciende, PAUSED pausa. Archivar y eliminar no se puede."),
}).strict();

const cambiarEstadoMeta: AgentTool<typeof statusInput> = {
  name: "cambiar_estado_meta",
  title: "Encender o pausar en Meta",
  description:
    `Enciende o pausa hasta 50 campañas, conjuntos o anuncios que ya existen. ${REAL_MONEY}` +
    "Devuelve por cada id `antes`, `despues` (lo que Meta dice al volver a leerlo) y `error`. Uno que falla no detiene a los demás. " +
    "Al encender una campaña gastan todos sus conjuntos y anuncios que ya estaban activos. No archiva ni elimina.",
  scope: "anuncios.operar",
  input: statusInput,
  async run(ctx, args, deps) {
    if (!deps.operate) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.store_id);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    return deps.operate.setStatus(ctx, pick.store, { accountId: args.ad_account_id, level: args.tipo, ids: args.ids, status: args.estado });
  },
};

const setBudgetInput = z.object({
  store_id: storeRef,
  ad_account_id: metaId("Cuenta publicitaria de la tienda, donde está."),
  tipo: z.enum(["campaign", "adset"]).describe("«campaign» si es CBO (el presupuesto lo lleva la campaña), «adset» si es ABO (lo lleva cada conjunto)."),
  id: metaObjectId.describe("Id de la campaña o del conjunto."),
  daily_budget: money("El presupuesto diario que debe quedar, en la moneda de la cuenta (no lo que se suma)."),
}).strict();

const actualizarPresupuestoMeta: AgentTool<typeof setBudgetInput> = {
  name: "actualizar_presupuesto_meta",
  title: "Fijar un presupuesto diario en Meta",
  description:
    `Fija el presupuesto diario de una campaña CBO o de un conjunto ABO, activo o en pausa. ${REAL_MONEY}` +
    "Devuelve `antes` y `despues`. Se rechaza si el nivel no lleva el presupuesto, si es menor al mínimo de la cuenta o si pasa el tope de este agente. " +
    "Meta deja cambiar el de un conjunto 4 veces por hora. Para subir o bajar siguiendo la decisión de «CPA por producto», usa cambiar_presupuesto.",
  scope: "anuncios.operar",
  input: setBudgetInput,
  async run(ctx, args, deps) {
    if (!deps.operate) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.store_id);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    return deps.operate.setBudget(ctx, pick.store, { accountId: args.ad_account_id, level: args.tipo, id: args.id, daily: args.daily_budget });
  },
};

const duplicateInput = z.object({
  store_id: storeRef,
  ad_account_id: metaId("Cuenta publicitaria de la tienda, donde está la campaña base. La copia queda en la misma."),
  template_campaign_id: metaObjectId.describe("Campaña base que se copia: objetivo, puja y tipo de presupuesto."),
  new_campaign_name: z.string().trim().min(1).max(250).describe("Nombre de la campaña nueva."),
  daily_budget: money("Presupuesto diario de la campaña nueva, en la moneda de la cuenta. Obligatorio si la base es CBO; si es ABO no va aquí, va en crear_tanda_anuncios.").optional(),
}).strict();

const duplicarCampanaMeta: AgentTool<typeof duplicateInput> = {
  name: "duplicar_campana_meta",
  title: "Duplicar una campaña, en pausa",
  description:
    "Copia una campaña base sin sus anuncios y SIEMPRE EN PAUSA, para lanzar en ella. Devuelve `campaign_id`, listo para crear_tanda_anuncios con el conjunto y el anuncio de modelo de la campaña base. " +
    "El mismo nombre sobre la misma base no crea otra: devuelve la que ya existe. Si contesta «incierto», no la pidas otra vez hasta mirar si apareció.",
  scope: "anuncios.operar",
  input: duplicateInput,
  async run(ctx, args, deps) {
    if (!deps.operate) return ACTIONS_UNAVAILABLE;
    const pick = pickAgentStore(ctx.stores, args.store_id);
    if (!pick.ok) return fail("tienda_desconocida", pick.message);
    return deps.operate.duplicate(ctx, pick.store, { accountId: args.ad_account_id, templateId: args.template_campaign_id, name: args.new_campaign_name, daily: args.daily_budget ?? null });
  },
};

export const AGENT_TOOLS: readonly AgentTool[] = [
  buscarPedidos as unknown as AgentTool,
  listarPedidos as unknown as AgentTool,
  obtenerPedido as unknown as AgentTool,
  pedidosResumen as unknown as AgentTool,
  leerConversacion as unknown as AgentTool,
  consultarPoliticas as unknown as AgentTool,
  pedidosSinUbicacion as unknown as AgentTool,
  pedidosParaGuia as unknown as AgentTool,
  agregarNota as unknown as AgentTool,
  proponerUbicacion as unknown as AgentTool,
  guardarUbicacion as unknown as AgentTool,
  enviarWhatsapp as unknown as AgentTool,
  crearGuiaAliclik as unknown as AgentTool,
  verPresupuestos as unknown as AgentTool,
  cambiarPresupuesto as unknown as AgentTool,
  listarRecursosPublicador as unknown as AgentTool,
  crearTandaAnuncios as unknown as AgentTool,
  estadoTandaAnuncios as unknown as AgentTool,
  reintentarTandaFallidos as unknown as AgentTool,
  cancelarTandaAnuncios as unknown as AgentTool,
  activarTandaAnuncios as unknown as AgentTool,
  cambiarEstadoMeta as unknown as AgentTool,
  actualizarPresupuestoMeta as unknown as AgentTool,
  duplicarCampanaMeta as unknown as AgentTool,
];

/** Las herramientas que el token puede usar, en el orden del catálogo. PURA. */
export function agentToolsFor(scopes: ReadonlySet<AgentScope>): AgentTool[] {
  return AGENT_TOOLS.filter((t) => scopes.has(t.scope));
}

/** La herramienta como la publica `tools/list` (MCP). PURA. */
export function agentToolDescriptor(tool: AgentTool) {
  // `input`: lo que tiene un valor de fábrica no es obligatorio.
  const schema = z.toJSONSchema(tool.input, { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: schema,
    // Las de escritura lo dicen: el cliente MCP puede pedir confirmación. Ninguna
    // borra nada; WhatsApp y Aliclik salen de Kapta (`openWorldHint`).
    annotations: AGENT_SCOPES[tool.scope].write && !tool.readOnly
      ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: tool.scope !== "pedidos.nota" && tool.scope !== "pedidos.ubicacion" }
      : { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  };
}
