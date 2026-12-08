import "server-only";

// Lee la gestión de cada persona en Repro Lima (owner, 08-12-2026; MOM §9.5).
// Las cuentas son puras (lib/repro-lima-team.ts). Lee con el cliente de
// servicio, acotado a las tiendas de quien mira (`requireReproLima`).

import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveAgentNames } from "@/lib/agent-names";
import { LIMA_STEPS, type LimaStep } from "@/lib/repro-lima-blocks";
import { summarizeReproTeam, teamRangeBounds, type TeamCall, type TeamCancel, type TeamOutcome, type TeamRange, type TeamSummary } from "@/lib/repro-lima-team";
import type { LimaTodayMove } from "@/lib/repro-lima-today";

/** Las anulaciones de venta que cuentan como «Anulado» si el pedido pasó por Repro Lima. */
export const TEAM_CANCEL_KINDS = ["cancelled_woocommerce", "woo_sale_ended_pending_return", "legacy_shopify_sale_cancelled"] as const;
const PAGE = 1000;
const MAX_ROWS = 20_000;
const STEP_SET = new Set<string>(LIMA_STEPS);

interface CallRow {
  actor: string | null;
  order_id: string;
  store_id: string;
  case_id: string;
  outcome: TeamOutcome;
  occurred_at: string;
  from_step: string | null;
}

async function pages<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) break;
  }
  return out;
}

function chunks<T>(xs: readonly T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

export interface ReproTeamData {
  summary: TeamSummary;
  /** Las gestiones de hoy con su paso: los «+N resueltos hoy» de cada paso. */
  todayMoves: LimaTodayMove[];
}

/** La gestión del periodo en las tiendas dadas, y las gestiones de hoy con su paso. */
export async function loadReproTeam(admin: SupabaseClient, input: { storeIds: readonly string[]; range: TeamRange; today: string }): Promise<ReproTeamData> {
  const stores = [...input.storeIds];
  const { start, end } = teamRangeBounds(input.range);
  const callRows = await pages<CallRow>((from, to) => admin.from("lima_repro_calls")
    .select("actor,order_id,store_id,case_id,outcome,occurred_at,from_step")
    .in("store_id", stores).gte("occurred_at", start).lt("occurred_at", end).not("actor", "is", null)
    .order("occurred_at", { ascending: true }).range(from, to));

  // El caso de cada fecha acordada: si es de un fallo de entrega, la fecha es una reprogramación.
  const confirmed = callRows.filter((c) => c.outcome === "confirma");
  const failedCases = new Set<string>();
  for (const ids of chunks([...new Set(confirmed.filter((c) => !c.from_step).map((c) => c.case_id))])) {
    const { data } = await admin.from("lima_repro_cases").select("id,episode_key").in("id", ids);
    for (const r of (data as Array<{ id: string; episode_key: string }> | null) ?? []) if (r.episode_key.startsWith("s:")) failedCases.add(r.id);
  }
  // Las fechas que ya tenía cada pedido (antes de cada gestión): la primera es «programado», las siguientes «reprogramado».
  const datesByOrder = new Map<string, string[]>();
  for (const ids of chunks([...new Set(confirmed.filter((c) => !c.from_step).map((c) => c.order_id))])) {
    const { data } = await admin.from("lima_repro_calls").select("order_id,occurred_at").in("order_id", ids).eq("outcome", "confirma").lt("occurred_at", end);
    for (const r of (data as Array<{ order_id: string; occurred_at: string }> | null) ?? []) {
      datesByOrder.set(r.order_id, [...(datesByOrder.get(r.order_id) ?? []), r.occurred_at]);
    }
  }
  const calls: TeamCall[] = callRows.map((c) => ({
    actor: c.actor!,
    orderId: c.order_id,
    storeId: c.store_id,
    outcome: c.outcome,
    at: c.occurred_at,
    fromStep: c.from_step && STEP_SET.has(c.from_step) ? c.from_step as LimaStep : null,
    failedEpisode: failedCases.has(c.case_id),
    hadPriorDate: (datesByOrder.get(c.order_id) ?? []).some((at) => at < c.occurred_at),
  }));

  // Las ventas anuladas o terminadas por una persona, solo en pedidos que pasaron por Repro Lima.
  const cancelRows = await pages<{ actor: string | null; order_id: string | null; store_id: string; occurred_at: string }>((from, to) => admin.from("order_events")
    .select("actor,order_id,store_id,occurred_at")
    .in("store_id", stores).in("kind", [...TEAM_CANCEL_KINDS]).gte("occurred_at", start).lt("occurred_at", end)
    .not("actor", "is", null).not("order_id", "is", null).order("occurred_at", { ascending: true }).range(from, to));
  const reproOrders = new Set<string>();
  for (const ids of chunks([...new Set(cancelRows.map((r) => r.order_id!))])) {
    const { data } = await admin.from("lima_repro_cases").select("order_id").in("order_id", ids);
    for (const r of (data as Array<{ order_id: string }> | null) ?? []) reproOrders.add(r.order_id);
  }
  const cancels: TeamCancel[] = cancelRows.filter((r) => reproOrders.has(r.order_id!))
    .map((r) => ({ actor: r.actor!, orderId: r.order_id!, storeId: r.store_id, at: r.occurred_at }));

  const names = await resolveAgentNames([...calls.map((c) => c.actor), ...cancels.map((c) => c.actor)], admin);
  const summary = summarizeReproTeam({ range: input.range, calls, cancels, names });

  // Hoy, con el paso de donde salió cada pedido (para «+N resueltos hoy»), aunque el periodo sea otro.
  const todayBounds = teamRangeBounds({ from: input.today, to: input.today });
  const todayRows = input.range.from === input.today && input.range.to === input.today
    ? callRows
    : await pages<CallRow>((from, to) => admin.from("lima_repro_calls")
      .select("actor,order_id,store_id,case_id,outcome,occurred_at,from_step")
      .in("store_id", stores).gte("occurred_at", todayBounds.start).lt("occurred_at", todayBounds.end).not("from_step", "is", null)
      .range(from, to));
  const todayMoves: LimaTodayMove[] = todayRows
    .filter((c) => c.from_step && STEP_SET.has(c.from_step))
    .map((c) => ({ orderId: c.order_id, storeId: c.store_id, fromStep: c.from_step as LimaStep }));
  return { summary, todayMoves };
}
