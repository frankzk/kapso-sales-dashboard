// Lo que comparten todas las acciones del agente de IA (MOM §42.9 y §42.16): el
// permiso de quien lo conectó, los interruptores, el tope del día, la fila de
// `agent_actions` y la toma del código de un solo uso. Lo usan las del pedido
// (lib/agent-actions-flow.ts) y el presupuesto de Meta (lib/agent-budget-flow.ts).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentContext } from "@/lib/agent-auth";
import type { AgentToolOutcome } from "@/lib/agent-tools";
import { PERMISSION_LABEL, type Permission } from "@/lib/permissions";
import {
  AGENT_ACTIONS_MIGRATION_MISSING,
  AGENT_COUNTED_STATUSES,
  isAgentActionsMigrationMissing,
  limaDayStartIso,
  parseAgentSettings,
  type AgentActionKind,
  type AgentActionSettings,
  type AgentActionStatus,
  type AgentOrigin,
} from "@/lib/agent-actions";
import { hashConfirmationCode } from "@/lib/agent-action-codes";

/** Sobre qué actúa, para el registro: la tienda y, si lo hay, el pedido. */
export interface AgentActionTarget {
  storeId: string;
  orderId: string | null;
}

export interface ActionCoreExternal {
  admin: SupabaseClient;
  now: () => Date;
  /** Los permisos efectivos de una persona en una organización; null si no se pudieron leer. */
  permissions: (orgId: string, userId: string) => Promise<ReadonlySet<Permission> | null>;
}

export interface ActionRow {
  id: string;
  token_id: string;
  org_id: string;
  store_id: string;
  /** null en un presupuesto: su objeto es `target_id`. */
  order_id: string | null;
  action: AgentActionKind;
  origin: AgentOrigin;
  status: AgentActionStatus;
  body: string | null;
  body_key: string | null;
  details: Record<string, unknown> | null;
  code_expires_at: string | null;
  created_at: string;
  /** La campaña o el conjunto de Meta (0391); solo si se pidió la columna. */
  target_id?: string | null;
}

export const ACTION_COLUMNS = "id,token_id,org_id,store_id,order_id,action,origin,status,body,body_key,details,code_expires_at,created_at";

/** Un «no» para el agente, con la tienda y el pedido para el registro. */
export function no(order: AgentActionTarget, code: string, message: string): AgentToolOutcome {
  return { ok: false, code, message, storeId: order.storeId, orderId: order.orderId };
}

export function yes(order: AgentActionTarget, data: Record<string, unknown>): AgentToolOutcome {
  return { ok: true, storeId: order.storeId, orderId: order.orderId, data };
}

export const CANT_READ = "No se pudo leer el registro de acciones del agente ahora. Reintenta en unos segundos.";

export function createActionCore(ext: ActionCoreExternal) {
  const { admin } = ext;

  async function permissionBlock(ctx: AgentContext, order: AgentActionTarget, permission: Permission): Promise<AgentToolOutcome | null> {
    const perms = await ext.permissions(ctx.orgId, ctx.userId).catch(() => null);
    if (!perms) return no(order, "permisos_no_disponibles", "No se pudieron leer los permisos de quien conectó el agente. Reintenta en unos segundos.");
    if (!perms.has(permission)) {
      return no(
        order,
        "sin_permiso",
        `Quien conectó este agente no tiene el permiso «${PERMISSION_LABEL[permission]}» en Kapta, así que el agente tampoco. Lo concede el dueño en Equipo.`,
      );
    }
    return null;
  }

  async function loadSettings(orgId: string): Promise<{ settings?: AgentActionSettings; error?: { code: string; message: string } }> {
    const { data, error } = await admin.from("agent_action_settings").select("*").eq("org_id", orgId).maybeSingle();
    if (error) {
      return isAgentActionsMigrationMissing(error)
        ? { error: { code: "migracion_pendiente", message: AGENT_ACTIONS_MIGRATION_MISSING } }
        : { error: { code: "base_no_disponible", message: CANT_READ } };
    }
    return { settings: parseAgentSettings(data as Record<string, unknown> | null) };
  }

  /** Cuántas cuentan hoy (día de Lima) en la organización, sin la fila `exceptId`. */
  async function countedToday(orgId: string, action: AgentActionKind, exceptId: string | null): Promise<number | null> {
    let query = admin
      .from("agent_actions")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("action", action)
      .in("status", [...AGENT_COUNTED_STATUSES])
      .gte("created_at", limaDayStartIso(ext.now()));
    if (exceptId) query = query.neq("id", exceptId);
    const { count, error } = await query;
    return error ? null : count ?? 0;
  }

  /** Cierra la fila con su resultado. Nunca falla hacia el agente. */
  async function finish(
    id: string,
    status: AgentActionStatus,
    extra: { mode?: string | null; errorCode?: string | null; details?: Record<string, unknown> } = {},
  ): Promise<void> {
    const patch: Record<string, unknown> = { status, resolved_at: ext.now().toISOString() };
    if (extra.mode !== undefined) patch.mode = extra.mode;
    if (extra.errorCode) patch.error_code = /^[a-z_]{2,40}$/.test(extra.errorCode) ? extra.errorCode : "error";
    if (extra.details) patch.details = extra.details;
    try {
      await admin.from("agent_actions").update(patch).eq("id", id);
    } catch {
      // El registro es de ayuda; la acción ya pasó o no pasó.
    }
  }

  /** `missing`: el aviso si el error es de una migración propia de esa acción. */
  async function insertAction(
    row: Record<string, unknown>,
    missing: (error: unknown) => string | null = () => null,
  ): Promise<{ id?: string; error?: { code: string; message: string } }> {
    const { data, error } = await admin.from("agent_actions").insert(row).select("id").single();
    if (error || !data) {
      const pending = missing(error);
      if (pending) return { error: { code: "migracion_pendiente", message: pending } };
      return {
        error: isAgentActionsMigrationMissing(error)
          ? { code: "migracion_pendiente", message: AGENT_ACTIONS_MIGRATION_MISSING }
          : { code: "base_no_disponible", message: CANT_READ },
      };
    }
    return { id: (data as { id: string }).id };
  }

  /**
   * Toma la fila de la vista previa con su código: del mismo token, de esta
   * acción (`matches`), sin usar y sin vencer. `out` es el «no» para el agente.
   */
  async function claim(
    order: AgentActionTarget,
    rawCode: string,
    tokenId: string,
    matches: (row: ActionRow) => boolean,
    opts: { columns?: string; mismatch?: string } = {},
  ): Promise<{ row: ActionRow } | { out: AgentToolOutcome }> {
    const code = rawCode.trim();
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(code)) return { out: no(order, "codigo_invalido", "Ese código de confirmación no es válido.") };
    const { data, error } = await admin
      .from("agent_actions")
      .select(opts.columns ?? ACTION_COLUMNS)
      .eq("code_hash", hashConfirmationCode(code))
      .eq("token_id", tokenId)
      .maybeSingle();
    if (error) {
      return { out: isAgentActionsMigrationMissing(error) ? no(order, "migracion_pendiente", AGENT_ACTIONS_MIGRATION_MISSING) : no(order, "base_no_disponible", CANT_READ) };
    }
    const row = data as unknown as ActionRow | null;
    if (!row || !matches(row)) {
      return { out: no(order, "codigo_invalido", opts.mismatch ?? "Ese código no es de esta acción ni de este pedido. Pide una vista previa nueva.") };
    }
    if (row.status !== "prevista") return { out: no(order, "codigo_usado", "Ese código ya se usó. Para otra acción, pide una vista previa nueva.") };
    if (!row.code_expires_at || Date.parse(row.code_expires_at) <= ext.now().getTime()) {
      await admin.from("agent_actions").update({ status: "rechazada", error_code: "codigo_vencido", resolved_at: ext.now().toISOString() }).eq("id", row.id).eq("status", "prevista");
      return { out: no(order, "codigo_vencido", "El código venció (dura 10 minutos). Pide una vista previa nueva.") };
    }
    // Se toma la fila una sola vez: dos confirmaciones a la vez no hacen dos envíos.
    const { data: claimed, error: claimError } = await admin
      .from("agent_actions")
      .update({ status: "en_curso" })
      .eq("id", row.id)
      .eq("status", "prevista")
      .select("id");
    if (claimError) return { out: no(order, "base_no_disponible", CANT_READ) };
    if (!(claimed ?? []).length) return { out: no(order, "codigo_usado", "Ese código ya se usó. Para otra acción, pide una vista previa nueva.") };
    return { row };
  }

  return { permissionBlock, loadSettings, countedToday, finish, insertAction, claim };
}
