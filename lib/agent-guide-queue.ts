// La lista de trabajo de la guía por su cuenta (MOM §42.15, 27-12-2026): los
// pedidos de Provincia contraentrega que siguen en Por confirmar y en los que el
// agente de IA todavía puede hacer algo. La lee la herramienta `pedidos_para_guia`.
//
// Es una lista de DÓNDE MIRAR, no un permiso: que un pedido esté aquí no dice
// que la clienta haya confirmado. Eso lo encuentra el agente en el chat y lo
// comprueba Kapta al pedir la guía (lib/agent-guide-confirmation.ts).

import type { SupabaseClient } from "@supabase/supabase-js";
import { AGENT_COUNTED_STATUSES, parseAgentSettings, type AgentMode } from "@/lib/agent-actions";
import { buttonConfirmsOrder, isChatSale } from "@/lib/agent-guide-confirmation";
import { direccionCompleta } from "@/lib/chatby-autoconfirm";
import { readAllPages } from "@/lib/postgrest-pages";
import { esRecojoEnAgencia } from "@/lib/swayp-por-confirmar-auto";

export interface AgentGuideQueueRow {
  order_id: string;
  store_id: string;
  order_name: string | null;
  order_created_at: string | null;
  region: string | null;
  province: string | null;
  district: string | null;
  address: string | null;
  reference: string | null;
  order_total: number | string | null;
  payment_state: string | null;
  customer_phone: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  geo_source: string | null;
  dispatch_scheduled_on: string | null;
  /** Por dónde se generó: en las ventas por chat la clienta dijo que sí antes de que existiera el pedido. */
  sales_channel?: string | null;
}

const QUEUE_COLUMNS =
  "order_id,store_id,order_name,order_created_at,region,province,district,address,reference,order_total,payment_state,customer_phone," +
  "latitude,longitude,geo_source,dispatch_scheduled_on,sales_channel";

/** La última lectura de la confirmación automática de Chatby (`chatby_auto_checks`). */
export interface AgentGuideQueueCheck {
  outcome: string;
  reason: string | null;
  evidence: Record<string, unknown> | null;
  checked_at: string;
}

/** Un pedido que Kapta no dejó crear descansa este rato antes de volver a la lista: el agente no lo intenta en cada vuelta. */
export const AGENT_GUIDE_RETRY_HOURS = 6;

/** Los «no» que no dicen nada del pedido: con ellos se puede volver a intentar en la misma vuelta. */
export const AGENT_GUIDE_TRANSIENT_CODES: readonly string[] = [
  "aliclik_no_disponible",
  "apagado",
  "argumentos_invalidos",
  "base_no_disponible",
  "chat_no_disponible",
  "codigo_invalido",
  "codigo_usado",
  "codigo_vencido",
  "error_interno",
  "escritura_cerrada",
  "falta_confirmacion",
  "faltan_datos",
  "mensaje_no_encontrado",
  "migracion_pendiente",
  "no_disponible",
  "permisos_no_disponibles",
  "sin_direccion_todavia",
  "sin_permiso",
  "tope_diario",
  "tope_por_minuto",
];

/** Lo que ya decidió la lectura de Chatby y el agente no puede resolver: es de una persona. */
const CLOSED_REASONS = new Set(["rechazo", "anulado_en_chat", "shalom", "programado", "pago_online"]);

/** Lo que falta en el pedido para que salga la guía, además del mensaje de la clienta. PURA. */
export function agentGuideMissing(row: Pick<AgentGuideQueueRow, "address" | "latitude" | "longitude" | "geo_source">): string[] {
  const complete = row.geo_source === "manual" || direccionCompleta(row.address);
  const hasPoint = row.latitude != null && row.longitude != null;
  if (!complete) return ["La dirección está incompleta: sirve si la clienta mandó su ubicación por WhatsApp; si no, hay que pedírsela."];
  return hasPoint ? [] : ["No tiene ubicación: sirve la que la clienta haya mandado por WhatsApp; si no, hay que pedírsela."];
}

/** Primero los que ya mandaron su mensaje, después los que pulsaron el botón que confirma (no el de la compra) y las ventas por chat, y al final el resto. */
function rank(row: AgentGuideQueueRow, check: AgentGuideQueueCheck | null): number {
  if (check?.outcome === "para_asesora" || check?.outcome === "confirmado") return 0;
  if (isChatSale(row.sales_channel)) return 1;
  const button = check?.evidence?.boton_confirmar_at;
  return typeof button === "string" && buttonConfirmsOrder(button, row.order_created_at) ? 1 : 2;
}

export interface AgentGuideQueueItem {
  row: AgentGuideQueueRow;
  check: AgentGuideQueueCheck | null;
}

/** Los pedidos en los que el agente puede hacer algo, en orden. PURA. */
export function selectAgentGuideQueue(input: {
  rows: readonly AgentGuideQueueRow[];
  checks: ReadonlyMap<string, AgentGuideQueueCheck>;
  /** Los que el agente ya hizo (o ya simuló, mientras siga en Simulación). */
  done: ReadonlySet<string>;
  /** Los que Kapta no dejó crear hace un rato. */
  resting: ReadonlySet<string>;
}): { items: AgentGuideQueueItem[]; resting: number } {
  const open = input.rows.filter((r) => {
    if (input.done.has(r.order_id)) return false;
    if (!["", "sin_pago"].includes((r.payment_state ?? "").trim()) || r.dispatch_scheduled_on) return false;
    if (!(r.customer_phone ?? "").trim() || esRecojoEnAgencia(r.address, r.reference)) return false;
    return !CLOSED_REASONS.has(input.checks.get(r.order_id)?.reason ?? "");
  });
  const items = open
    .filter((r) => !input.resting.has(r.order_id))
    .map((row) => ({ row, check: input.checks.get(row.order_id) ?? null }))
    .sort(
      (a, b) =>
        rank(a.row, a.check) - rank(b.row, b.check) ||
        (b.row.order_created_at ?? "").localeCompare(a.row.order_created_at ?? "") ||
        a.row.order_id.localeCompare(b.row.order_id),
    );
  return { items, resting: open.length - items.length };
}

export type AgentGuideQueue = { items: AgentGuideQueueItem[]; resting: number; mode: AgentMode };

/** Lee la lista. null: no se pudo leer entera, y a medias no sirve. */
export async function loadAgentGuideQueue(
  admin: SupabaseClient,
  input: { orgId: string; tokenId: string; storeIds: readonly string[]; now: Date },
): Promise<AgentGuideQueue | null> {
  const [settings, rows, failures] = await Promise.all([
    admin.from("agent_action_settings").select("*").eq("org_id", input.orgId).maybeSingle(),
    readAllPages<AgentGuideQueueRow>((from, to) =>
      admin
        .from("order_master")
        .select(QUEUE_COLUMNS)
        .in("store_id", [...input.storeIds])
        .eq("macro_stage", "por_confirmar")
        .in("macro_substage", ["sin_llamar", "por_confirmar"])
        .eq("macro_operation", "provincia_cod")
        .order("order_id", { ascending: true })
        .range(from, to),
    ),
    readAllPages<{ order_id: string | null; error_code: string | null }>((from, to) =>
      admin
        .from("agent_tool_calls")
        .select("id,order_id,error_code")
        .eq("token_id", input.tokenId)
        .eq("tool", "crear_guia_aliclik")
        .eq("ok", false)
        .gte("created_at", new Date(input.now.getTime() - AGENT_GUIDE_RETRY_HOURS * 3600_000).toISOString())
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  if (settings.error || rows.error || failures.error) return null;
  const mode = parseAgentSettings(settings.data as Record<string, unknown> | null).guideMode;

  const ids = rows.rows.map((r) => r.order_id);
  const checks = new Map<string, AgentGuideQueueCheck>();
  const done = new Set<string>();
  // Lo simulado no frena la guía de verdad: solo sale de la lista mientras siga en Simulación.
  const statuses = [...AGENT_COUNTED_STATUSES, ...(mode === "simulacion" ? ["simulada"] : [])];
  for (let i = 0; i < ids.length; i += 150) {
    const part = ids.slice(i, i + 150);
    const [read, actions] = await Promise.all([
      admin.from("chatby_auto_checks").select("order_id,outcome,reason,evidence,checked_at").in("order_id", part),
      readAllPages<{ order_id: string }>((from, to) =>
        admin
          .from("agent_actions")
          .select("id,order_id")
          .in("order_id", part)
          .eq("action", "guia_aliclik")
          .in("status", statuses)
          .order("id", { ascending: true })
          .range(from, to),
      ),
    ]);
    if (read.error || actions.error) return null;
    for (const c of (read.data ?? []) as (AgentGuideQueueCheck & { order_id: string })[]) checks.set(c.order_id, c);
    for (const a of actions.rows) done.add(a.order_id);
  }
  const resting = new Set(
    failures.rows.filter((f) => f.order_id && !AGENT_GUIDE_TRANSIENT_CODES.includes(f.error_code ?? "")).map((f) => f.order_id!),
  );
  return { ...selectAgentGuideQueue({ rows: rows.rows, checks, done, resting }), mode };
}
