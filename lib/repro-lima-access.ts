// «Repro Lima»: quién entra y qué ve (fase 1, entrega 1a; MOM §9.5).
//
// Entra el equipo de la tienda que llama a los clientes (`repro_lima.manage`:
// rol «Asesora», la vendedora sin roles, admin y owner; desde el 01-11-2026 ya
// no el rol «Despacho y Grupo GF»: MOM §9.5, §16), en las tiendas que tiene en
// Equipo: el mismo alcance que Despacho del día
// (`getAccessibleStores`, E36). La lista sale del Master —todo «En curso · Por
// reprogramar Lima» de esas tiendas, de cualquier courier— y se cruza con los
// casos (`lima_repro_cases`), el programa de Grupo GF y los hechos de cada
// pedido (lib/repro-lima-program.ts). Las cuatro listas son etiquetas de esta
// pantalla, no subetapas (D2).
//
// Los casos que ya no sirven (el pedido salió de la etapa, o tuvo un fallo
// posterior) se cierran después de responder (`after()`), sin evento: la fila
// ya los trata como ausentes.

import { after } from "next/server";
import { redirect } from "next/navigation";
import type { createAdminSupabase } from "@/lib/db";
import { stageClock } from "@/lib/page-load-log";
import { getAccessibleStores, getCurrentUser } from "@/lib/access";
import { getMasterPermissions } from "@/lib/permissions-access";
import { resolveAgentNames } from "@/lib/agent-names";
import { allCourierRows, allCourierRowsCounted, COURIER_ROWS_WIDE_BATCH, courierRowsByIds } from "@/lib/courier-flow";
import { limaClock, sameDayCutoffLabel } from "@/lib/grupo-gf-courier";
import { limaDay } from "@/lib/dispatch-day";
import { guideFailedAt } from "@/lib/reproprovincia";
import {
  aliclikAttemptStillOpen,
  chainFailureText,
  chainAlternative,
  chainNextIsAliclik,
  chainReadyOn,
  type ChainCarrier,
  type ChainNext,
} from "@/lib/lima-retry-chain";
import { retryHistoryVariantOf, retryVariantOf, type RetryHistoryVariant } from "@/lib/lima-retry-auto";
import type { RetryHistory } from "@/lib/lima-retry-history";
import { loadRecentRetryHistory } from "@/lib/lima-retry-history-access";
import type { AgentLocationSuggestion } from "@/lib/agent-location";
import { loadAgentLocationSuggestions } from "@/lib/agent-location-access";
import { gfIncidentOrderIds } from "@/lib/gf-incident-orders";
import { retryLocationStatus, type RetryLocationStatus } from "@/lib/retry-location-status";
import { retryAgentModeFrom } from "@/lib/lima-retry-agent-mode";
import { limaDayMinus, AGENT_REQUEST_COOLDOWN_DAYS } from "@/lib/agent-location-requests";
import type { OwnReplaceDecision } from "@/lib/gf-retry";
import { priorOutputsWith } from "@/lib/repro-box-action";
import { isReproLimaCandidate } from "@/lib/repro-lima-pending";
import {
  agreementState,
  agreementStateLabel,
  annulledBeforePickupLine,
  boxLocationLabel,
  claimView,
  cutoffNotice,
  dismantleSuggested,
  failureLine,
  gfAgreementGuidePlan,
  isAgreementBoxAction,
  isReproCourier,
  orderHasCoordinate,
  materializationPlan,
  normalizeReproChanges,
  porDecidirRank,
  programOrigin,
  reproCourierName,
  reproList,
  sortRepro,
  REPRO_COURIERS,
  type AgreementState,
  type BoxLocation,
  type ClaimView,
  type GfAgreementGuidePlan,
  type MaterializationPlan,
  type ProgramOrigin,
  type ReproChanges,
  type ReproChip,
  type ReproCourier,
  type ReproList,
} from "@/lib/repro-lima";
import {
  closeStaleReproCases,
  loadReproFacts,
  reproCaseProblem,
  REPRO_ORDER_COLUMNS,
  type ReproCaseRow,
  type ReproFacts,
  type ReproOrderRow,
  type ReproProviderRow,
} from "@/lib/repro-lima-program";

export { loadReproFacts, type ReproFacts } from "@/lib/repro-lima-program";

type Admin = ReturnType<typeof createAdminSupabase>;

/** Sin `repro_lima.manage` (E32; MOM §9.5). */
export const REPRO_NO_PERMISSION = "Repro Lima es del equipo de la tienda, que llama a los clientes (rol «Asesora»). Pide ese rol en Equipo.";
export const REPRO_NO_STORES = "No tienes tiendas asignadas. Pide acceso en Equipo.";
export const REPRO_OUTSIDE_STORE = "No tienes acceso a la tienda de este pedido.";

/** Quién mira y en qué tiendas. */
export interface ReproScope {
  userId: string;
  storeIds: ReadonlySet<string>;
}

/**
 * La puerta de la pantalla y de cada acción. Sin sesión, a /login. Sin el
 * permiso o sin tiendas, el motivo (`reason` dice cuál, para la pantalla).
 */
export async function requireReproLima(
  opts: { retries?: boolean } = {},
): Promise<(ReproScope & { retriesOnly: boolean }) | { error: string; reason: "permiso" | "tiendas" }> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // Permisos y tiendas a la vez: la pestaña de la ficha espera esta puerta.
  const [permissions, stores] = await Promise.all([getMasterPermissions(), getAccessibleStores()]);
  const manage = permissions.can("repro_lima.manage");
  // La pantalla también abre con «Reintentos Aliclik» solo (Despacho,
  // 03-11-2026); las acciones de llamar y acordar siguen pidiendo manage.
  const retriesOnly = !manage && Boolean(opts.retries) && permissions.can("repro_lima.retries");
  if (!manage && !retriesOnly) return { error: REPRO_NO_PERMISSION, reason: "permiso" };
  if (!stores.length) return { error: REPRO_NO_STORES, reason: "tiendas" };
  return { userId: user.id, storeIds: new Set(stores.map((store) => store.id)), retriesOnly };
}

/** Una fila de la pantalla: todo lo de D13 y lo que hace falta para decidir. */
export interface ReproRow {
  /** Un pendiente sin fallo usa la misma hoja para programar y registrar llamadas. */
  attentionContext?: "pending";
  orderId: string;
  storeId: string;
  storeName: string;
  orderName: string;
  customerName: string;
  customerPhone: string | null;
  district: string | null;
  /** Tiene coordenada en el Master: «Confirma fecha» con Aliclik no la pide (06-11-2026). */
  hasCoordinate: boolean;
  /**
   * La tienda tiene GF Courier por API (`ReproFacts.gfCourierApi`): la hoja
   * ofrece GF Courier primero y sin Grupo GF (owner, 15-11-2026; §9.5).
   */
  gfCourierApi: boolean;
  /**
   * Qué haría Kapta con la guía GF viva al guardar un acuerdo con GF Courier
   * (`gfAgreementGuidePlan`, sin la hora del acuerdo: toda guía viva es de
   * antes): crearla, anular la viva sin asignar y crear otra, o decir que GF ya
   * la asignó a un motorizado.
   */
  gfGuidePlan: GfAgreementGuidePlan;
  orderTotal: number;
  /** Desde cuándo está en la etapa (`order_master.macro_since`). */
  macroSince: string | null;
  /** «6 d en la etapa». */
  daysInStage: number | null;
  /** «Salidas 2 de 5 · KP…-S02 Grupo GF». */
  outputsUsed: number;
  lastOutput: { code: string | null; courier: string; courierName: string } | null;
  /** El fallo en una línea (§11.7), con la foto de la parada si hay (`/api/reparto/foto?path=`). */
  failure: { text: string; rejected: boolean; photoPath: string | null } | null;
  /** La fecha que pidió el cliente en la parada (D9). Nunca se preselecciona. */
  requestedDate: string | null;
  box: BoxLocation;
  boxLabel: string;
  /** Cuándo se recibió en oficina la caja del episodio (`ReproFacts.receivedAt`). */
  receivedAt: string | null;
  /** Reintento de otro courier: Grupo GF crea la salida al tomarlo. */
  retryAdmission: boolean;
  episodeKey: string;
  episodeAt: string | null;
  /** El caso abierto del episodio vigente; null si no hay (nace al «Atender»). */
  caseId: string | null;
  claim: { view: ClaimView; by: string | null; byName: string | null; until: string | null };
  callCount: number;
  noAnswerCount: number;
  /** La última llamada del caso: «última 11/10 16:20, Daysi». */
  /** `note`: lo que se anotó en esa llamada (la lista lo enseña en «Qué pasa»). */
  lastCall: { at: string; byName: string | null; outcome: string | null; note?: string | null } | null;
  nextCallAt: string | null;
  /** El acuerdo vigente del caso. */
  agreement: {
    callId: string;
    agreedOn: string;
    courier: string;
    courierName: string;
    changes: ReproChanges;
    boxAction: string | null;
    boxLocation: string | null;
    decidedBy: string | null;
    decidedByName: string | null;
    decidedAt: string | null;
    materializedAt: string | null;
    materializedOn: string | null;
  } | null;
  state: AgreementState;
  stateLabel: string;
  /** Cuándo se programa el acuerdo con los hechos de ahora; null sin acuerdo. */
  plan: MaterializationPlan | null;
  /** `setAt`: cuándo se escribió el programa («Agregado hoy» de Almacén, entrega 1c). */
  program: { scheduledFor: string; reason: string | null; origin: ProgramOrigin; setAt: string | null } | null;
  list: ReproList;
  /**
   * El reintento por Aliclik que toca (lib/lima-retry-chain.ts, 03-11-2026), o
   * null: sin cadena, motivo fuera, agotada, vencida, anulado o con acuerdo
   * de la tienda en este episodio (lo acordado manda).
   */
  retryChain: {
    attempt: number;
    of: number;
    next: ChainNext;
    failedText: string;
    /**
     * El paso de la cadena y el motivo del fallo (lib/lima-retry-auto.ts): con
     * ella se lee el historial de la variante (`ReproLimaData.retryHistory`).
     */
    variant: RetryHistoryVariant | null;
    /**
     * La otra opción de la fila, que elige una persona (`chainAlternative`,
     * 26-12-2026): ALIDRIVER donde la regla propone GF Courier. Con su propia
     * espera: es otra guía de Aliclik y no sale con la que falló todavía abierta.
     */
    alternative?: { next: ChainNext; variant: RetryHistoryVariant | null; ready: boolean; aliclikOpen: boolean } | null;
    /** El paquete ya está en la oficina. Informativo: no hace falta para aprobar. */
    inOffice: boolean;
    /**
     * Se puede aprobar: el intento que falló fue un día anterior a hoy. El
     * reintento sale otro día; no espera la devolución (owner, 03-11-2026).
     * Nunca con `aliclikOpen`.
     */
    ready: boolean;
    /**
     * La guía de Aliclik del intento que falló sigue abierta en Aliclik
     * (`aliclikAttemptStillOpen`, 06-12-2026): no se crea otra de Aliclik
     * encima. El reintento espera en la bandeja a que Aliclik la cierre.
     */
    aliclikOpen: boolean;
    /**
     * El courier del intento que falló. Con GF Courier, el reintento se aprueba
     * el mismo día desde las 19:30 (`chainReadyOn`, 08-12-2026).
     */
    carrier?: ChainCarrier;
  } | null;
  /**
   * La ubicación que propuso el agente de IA (lib/agent-location.ts, owner
   * 06-12-2026): solo en un pedido con reintento y SIN coordenada, y solo las
   * clases que se ofrecen. Una persona la mira en Maps y la acepta.
   */
  locationSuggestion?: AgentLocationSuggestion | null;
  /**
   * Si el reintento por Aliclik tiene GPS, para la chapa junto a «Aprobar»
   * (lib/retry-location-status.ts, owner 09-12-2026). Solo con reintento.
   */
  locationStatus?: RetryLocationStatus;
  /** `porDecidirRank` (solo cuenta en «Por decidir»). */
  rank: number;
  overdue: boolean;
  chips: ReproChip[];
  /** «Sugerido: desarmar y cerrar» (decisión 10). Solo una chapa. */
  dismantleSuggested: boolean;
  /** El «Desarmar y cerrar» del episodio vigente («Cerrados», «Volver a atender»). */
  closed: { caseId: string; at: string | null; byName: string | null; note: string | null } | null;
  /** El caso abierto reabre un «Desarmar y cerrar» (E29). */
  reopened: boolean;
  /**
   * La salida propia que se reusa (`ReproFacts.ownLive`): la del rótulo de la
   * misma salida y la de la dirección que cambió después de armar (entrega 1c).
   */
  ownOutput: { id: string; code: string | null } | null;
  /** Lo que `reproBoxAction` necesita además de lo que elige quien decide. */
  boxInputs: {
    ownLiveCourier: string | null;
    lastFailedCourier: string | null;
    otherLiveCourier: string | null;
    hadPropio: boolean;
    totalOutputs: number;
    priorByCourier: Record<ReproCourier, number>;
    ownReplace: { decision: OwnReplaceDecision; outputCode: string | null } | null;
  };
  /** El corte del mismo día del proveedor de su organización. */
  cutoff: string | null;
  // Para ordenar (`sortRepro`).
  agreedOn: string | null;
  programDay: string | null;
  closedAt: string | null;
}

export interface ReproLimaData {
  today: string;
  nowIso: string;
  /** «12:00»: el corte del proveedor (nunca fijo, D6). */
  cutoffLabel: string;
  cutoffPassed: boolean;
  /** «Lo que confirmes hasta las 12:00 sale hoy» o «Pasó el corte: lo confirmado sale mañana». */
  cutoffText: string;
  stores: { id: string; name: string }[];
  rows: ReproRow[];
  me: string;
  /**
   * Cuántos reintentos de cada variante se entregaron (lib/lima-retry-history.ts,
   * owner 06-12-2026). Solo viene si alguna fila tiene reintento; `null` si no
   * se pudo leer: la bandeja sigue sin la chapa.
   */
  retryHistory?: RetryHistory | null;
  /**
   * El reintento de las novedades de GF Courier que no tienen un caso en Repro
   * Lima (owner, 09-12-2026): la fila de «Novedad del courier» muestra
   * «Aprobar · AUTOECOM» y la ubicación del agente, como «Reintentos Aliclik».
   * Por pedido; solo los que tienen un reintento. No es una fila de la
   * pantalla: no cambia en qué lista va el pedido.
   */
  retryOnly?: Record<string, ReproRetryOnly>;
}

/** El reintento de una novedad de GF Courier sin caso (`ReproLimaData.retryOnly`). */
export interface ReproRetryOnly {
  retryChain: NonNullable<ReproRow["retryChain"]>;
  hasCoordinate: boolean;
  locationSuggestion: AgentLocationSuggestion | null;
  /** Si tiene GPS, para la chapa junto a «Aprobar» (09-12-2026). */
  locationStatus?: RetryLocationStatus;
}

/** «Usar la ubicación del agente» de cada organización (0377). Sin la lectura o sin la 0377, apagado. */
async function agentModeByOrg(admin: Admin, orgIds: readonly string[]): Promise<Map<string, ReturnType<typeof retryAgentModeFrom>>> {
  if (!orgIds.length) return new Map();
  try {
    const { data, error } = await admin.from("lima_retry_auto_settings").select("*").in("org_id", [...orgIds]);
    if (error) return new Map();
    return new Map(((data ?? []) as { org_id: string; agent_location_mode?: string }[]).map((s) => [s.org_id, retryAgentModeFrom(s.agent_location_mode)]));
  } catch {
    return new Map();
  }
}

/** Cuándo se le pidió a Grok la ubicación de cada pedido, si sigue abierta (últimos 3 días de Lima). Sin la lectura, ninguno. */
async function openAgentRequests(admin: Admin, orderIds: readonly string[], today: string): Promise<Map<string, string>> {
  try {
    type Req = { order_id: string; requested_at: string };
    const { data } = await courierRowsByIds<Req>([...orderIds], (chunk) => admin
      .from("agent_location_requests")
      .select("order_id,requested_at")
      .in("order_id", chunk)
      .in("status", ["pendiente", "enviada", "fallo"])
      .gte("lima_day", limaDayMinus(today, AGENT_REQUEST_COOLDOWN_DAYS - 1)) as unknown as PromiseLike<{ data: Req[] | null; error: { message: string } | null }>);
    const out = new Map<string, string>();
    for (const r of data) if (!out.has(r.order_id) || r.requested_at > out.get(r.order_id)!) out.set(r.order_id, r.requested_at);
    return out;
  } catch {
    return new Map();
  }
}

const DAY_MS = 86_400_000;

function daysBetweenDays(from: string | null, to: string): number | null {
  if (!from) return null;
  const a = Date.parse(`${from}T12:00:00Z`);
  const b = Date.parse(`${to}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / DAY_MS));
}

/**
 * El fallo que se enseña: la parada o la salida de otro courier, la más
 * reciente. Se comparan días (el de la ruta de la parada, el del fallo de la
 * guía) antes que horas, y en el mismo día cuenta cuándo nació la parada, no
 * su `reported_at`: este se reescribe en cada corrección del reporte
 * (`compareEpisodeStops`).
 *
 * `failedOn` ordena «Por decidir» (rango 0). De Tanders y Swayp es el día en
 * que salió el intento (`guideFailedAt`, el mismo ancla que `macro_since`): no
 * hay un sello fijo del fallo. La línea lo dice como salida, no como fallo.
 */
function failureOf(f: ReproFacts): { line: ReproRow["failure"]; failedOn: string | null } {
  const stop = f.lastStop;
  const output = f.failedOutput;
  const outputAt = output ? guideFailedAt(output, "lima") : null;
  const stopDay = stop ? stop.routeDate?.slice(0, 10) ?? limaDay(stop.reported_at) ?? "" : "";
  const outputDay = limaDay(outputAt) ?? "";
  const stopFirst = stopDay !== outputDay ? stopDay > outputDay : (stop?.created_at ?? stop?.reported_at ?? "") >= (outputAt ?? "");
  if (stop && (!output || stopFirst)) {
    const line = failureLine({
      kind: "parada",
      riderName: stop.riderName,
      routeDate: stop.routeDate,
      outcomeReason: stop.outcome_reason,
      note: stop.note,
    });
    return { line: { ...line, photoPath: stop.photo_path }, failedOn: stop.routeDate ?? limaDay(stop.reported_at) };
  }
  if (output) {
    const fromDispatch = Boolean(outputAt) && outputAt === output.dispatched_at;
    const line = failureLine({
      kind: "courier",
      courier: output.courier,
      reportedStatus: output.reported_status,
      subStatus: output.aliclik_sub_status,
      riderComment: output.aliclik_rider_comment,
      swaypState: output.swayp_state,
      failedOn: fromDispatch ? null : outputAt,
      dispatchedOn: fromDispatch ? outputAt : null,
    });
    return { line: { ...line, photoPath: null }, failedOn: limaDay(outputAt) };
  }
  // El courier anuló la guía antes de recogerla: no hubo «No entregado», la caja nunca salió (18-11-2026, #KP206971).
  const annulled = f.annulledBeforePickup;
  if (annulled) {
    return {
      line: { text: annulledBeforePickupLine(annulled.courier, annulled.closed_at), rejected: false, photoPath: null },
      failedOn: limaDay(annulled.closed_at),
    };
  }
  return { line: null, failedOn: null };
}

/** Arma la fila de un pedido con sus hechos. Pura salvo los nombres, que ya vienen. */
function buildRow(input: {
  f: ReproFacts;
  order: ReproOrderRow;
  storeName: string;
  me: string;
  now: Date;
  today: string;
  names: Record<string, string>;
  lastCall: { at: string; actor: string | null; outcome: string | null; note?: string | null } | null;
}): ReproRow {
  const { f, order, now, today, names } = input;
  // Un caso de otro episodio cuenta como ausente: se cierra después de responder.
  const open = f.open && f.open.episode_key === f.episode.key ? f.open : null;
  const courier = open?.agreed_courier && isReproCourier(open.agreed_courier) ? open.agreed_courier : null;
  const boxAction = open?.box_action && isAgreementBoxAction(open.box_action) ? open.box_action : null;
  const plan = open?.agreed_on && courier && boxAction
    ? materializationPlan({ courier, boxAction, box: f.box, retryAdmission: f.retryAdmission })
    : null;
  const program = f.program
    ? { scheduled_for: f.program.scheduled_for.slice(0, 10), reason: f.program.reason ?? null, set_at: f.program.set_at ?? null }
    : null;
  const cutoff = f.provider?.same_day_cutoff ?? null;
  // Con el minuto y el corte: un acuerdo para hoy que ya no alcanza vence hoy (E25).
  const state = agreementState({
    c: open,
    program,
    box: f.box,
    plan,
    today,
    programRemovedAt: f.programRemovedAt,
    nowMinute: limaClock(now).minute,
    cutoff,
  });
  const requestedDate = f.inStage ? f.lastStop?.requested_date?.slice(0, 10) ?? null : null;
  const listed = reproList({
    open,
    latestClosed: f.latestClosed,
    episodeKey: f.episode.key,
    state,
    program,
    now,
    today,
    requestedDate,
  });
  const failure = f.inStage ? failureOf(f) : { line: null, failedOn: null };
  const rank = porDecidirRank({ macroSince: order.macro_since, today, overdue: listed.overdue, failedOn: failure.failedOn });
  const latestOutput = [...f.outputs].sort((a, b) => (b.output_number ?? 0) - (a.output_number ?? 0))[0] ?? null;
  const closedCase: ReproCaseRow | null = !open && f.latestClosed?.close_reason === "desarmar_cerrar" && f.latestClosed.episode_key === f.episode.key
    ? f.latestClosed
    : null;
  const priorByCourier = Object.fromEntries(
    REPRO_COURIERS.map((c) => [c, priorOutputsWith(f.outputs, c)]),
  ) as Record<ReproCourier, number>;
  // Sin la hora del acuerdo: para la hoja, toda guía GF viva es de antes del acuerdo nuevo.
  const gfPlan = gfAgreementGuidePlan(f.outputs);
  return {
    ...(!f.inStage ? { attentionContext: "pending" as const } : {}),
    orderId: f.orderId,
    storeId: order.store_id,
    storeName: input.storeName,
    orderName: order.order_name ?? "Pedido sin código",
    customerName: order.customer_name ?? "Cliente sin nombre",
    customerPhone: order.customer_phone,
    district: order.district,
    hasCoordinate: orderHasCoordinate(order),
    gfCourierApi: f.gfCourierApi,
    gfGuidePlan: gfPlan,
    orderTotal: Number(order.order_total ?? 0),
    macroSince: order.macro_since,
    daysInStage: daysBetweenDays(limaDay(order.macro_since), today),
    outputsUsed: f.outputs.length,
    lastOutput: latestOutput
      ? { code: latestOutput.output_code ?? latestOutput.guide_code ?? null, courier: latestOutput.courier, courierName: reproCourierName(latestOutput.courier) }
      : null,
    failure: failure.line,
    requestedDate,
    box: f.box,
    boxLabel: boxLocationLabel(f.box),
    receivedAt: f.receivedAt,
    retryAdmission: f.retryAdmission,
    episodeKey: f.episode.key,
    episodeAt: f.episode.at,
    caseId: open?.id ?? null,
    claim: {
      view: claimView(open?.claimed_by, open?.claimed_until, input.me, now),
      by: open?.claimed_by ?? null,
      byName: open?.claimed_by ? names[open.claimed_by] ?? null : null,
      until: open?.claimed_until ?? null,
    },
    callCount: open?.call_count ?? 0,
    noAnswerCount: open?.no_answer_count ?? 0,
    lastCall: input.lastCall
      ? { at: input.lastCall.at, byName: input.lastCall.actor ? names[input.lastCall.actor] ?? null : null, outcome: input.lastCall.outcome, note: input.lastCall.note ?? null }
      : null,
    nextCallAt: open?.next_call_at ?? null,
    agreement: open?.agreed_on && open.agreement_call_id
      ? {
          callId: open.agreement_call_id,
          agreedOn: open.agreed_on.slice(0, 10),
          courier: open.agreed_courier ?? "",
          courierName: reproCourierName(open.agreed_courier),
          changes: normalizeReproChanges(open.changes),
          boxAction: open.box_action,
          boxLocation: open.box_location,
          decidedBy: open.decided_by,
          decidedByName: open.decided_by ? names[open.decided_by] ?? null : null,
          decidedAt: open.decided_at,
          materializedAt: open.materialized_at,
          materializedOn: open.materialized_on,
        }
      : null,
    state,
    stateLabel: agreementStateLabel(state, open ? { agreed_on: open.agreed_on, agreed_courier: open.agreed_courier } : null, f.box, today),
    plan,
    program: program
      ? { scheduledFor: program.scheduled_for, reason: program.reason, origin: programOrigin(program.reason), setAt: program.set_at }
      : null,
    list: listed.list,
    // Con la hora: el reintento de GF Courier se aprueba desde las 19:30 del mismo día.
    retryChain: retryChainOf(f, open, today, now),
    rank,
    overdue: listed.overdue,
    chips: listed.chips,
    // Los diez días cuentan desde la recepción de la caja que está en oficina
    // (decisión 10): con la caja con el motorizado o volviendo, no se sugiere.
    dismantleSuggested: dismantleSuggested({
      receivedAt: f.box.kind === "en_oficina" ? f.box.since : null,
      noAnswerCount: open?.no_answer_count ?? 0,
      today,
    }),
    closed: closedCase
      ? {
          caseId: closedCase.id,
          at: closedCase.closed_at,
          byName: closedCase.closed_by ? names[closedCase.closed_by] ?? null : null,
          note: closedCase.close_note,
        }
      : null,
    reopened: Boolean(open && f.reopened),
    ownOutput: f.ownLive ? { id: f.ownLive.id, code: f.ownLive.output_code ?? f.ownLive.guide_code ?? null } : null,
    boxInputs: {
      ownLiveCourier: f.ownLive?.courier ?? null,
      lastFailedCourier: f.failedOutput?.courier ?? null,
      otherLiveCourier: f.otherLiveCourier,
      hadPropio: f.hadPropio,
      totalOutputs: f.outputs.length,
      priorByCourier,
      ownReplace: f.ownReplace,
    },
    cutoff,
    agreedOn: open?.agreed_on?.slice(0, 10) ?? null,
    programDay: program?.scheduled_for ?? null,
    closedAt: closedCase?.closed_at ?? null,
  };
}

/**
 * Lo único de la bandeja que depende de quién mira: `me` y el candado de cada fila. La pantalla se lee una vez para
 * todos los que ven las mismas tiendas (lib/repro-lima-copy.ts) y esto la pone en los ojos de cada uno, con la hora de
 * su carga: un candado que venció mientras tanto ya sale libre. No toca `data`. Pura.
 */
export function reproLimaFor(data: ReproLimaData, me: string, now: Date = new Date()): ReproLimaData {
  return { ...data, me, rows: data.rows.map((row) => ({ ...row, claim: { ...row.claim, view: claimView(row.claim.by, row.claim.until, me, now) } })) };
}

/**
 * La cadena de reintentos de la fila. Solo un pedido en la etapa, no anulado y
 * sin acuerdo de la tienda en este episodio: si alguien ya llamó y acordó,
 * eso manda y la cadena se corta. Tampoco con una salida viva de otro courier
 * (`otherLiveCourier`): el reintento ya está en marcha —la guía se creó desde
 * la ficha o con «Aprobar»— y ofrecer «Aprobar» otra vez sería pedir una
 * segunda guía para el mismo paquete (#KP203491, 11-11-2026). Pura.
 */
export function retryChainOf(
  f: Pick<ReproFacts, "retryChain" | "cancelled" | "inStage" | "box" | "otherLiveCourier"> &
    Partial<Pick<ReproFacts, "otherLiveBesidesGfIncident" | "enCurso">> & { failedOutput?: ReproFacts["failedOutput"] },
  open: { agreed_on: string | null } | null,
  today: string,
  now: Date = new Date(),
): ReproRow["retryChain"] {
  const chain = f.retryChain;
  if (chain.state !== "siguiente" || f.cancelled || open?.agreed_on) return null;
  // GF Courier con incidencia (08-12-2026): el pedido sigue En curso y su guía
  // GF sigue viva, porque es el intento que falló; otra salida sí lo frena.
  const gf = chain.failed.carrier === "gf_courier";
  if (gf ? !(f.inStage || f.enCurso) : !f.inStage) return null;
  // `null` es «ninguna otra»: no se cae a `otherLiveCourier`, que nombra a la propia guía GF.
  const otherLive = gf && f.otherLiveBesidesGfIncident !== undefined ? f.otherLiveBesidesGfIncident : f.otherLiveCourier;
  if (otherLive) return null;
  // Aliclik todavía no cierra la guía que falló: el reintento (otra guía de Aliclik) espera.
  // GF Courier no espera (08-12-2026): no es una segunda guía de Aliclik, y la
  // que falló ya no es una salida activa (`otherCourierBlocksGf`).
  const aliclikOpen = chainNextIsAliclik(chain.next) && aliclikAttemptStillOpen(chain.failed, f.failedOutput);
  const sameDayOk = chainReadyOn(chain.failed, today, now);
  const alt = chainAlternative(chain);
  const altOpen = alt !== null && chainNextIsAliclik(alt) && aliclikAttemptStillOpen(chain.failed, f.failedOutput);
  return {
    attempt: chain.attempt,
    of: chain.of,
    next: chain.next,
    failedText: chainFailureText(chain.failed),
    variant: retryVariantOf(chain),
    inOffice: f.box.kind === "en_oficina",
    ready: sameDayOk && !aliclikOpen,
    aliclikOpen,
    carrier: chain.failed.carrier,
    ...(alt ? { alternative: { next: alt, variant: retryHistoryVariantOf({ ...chain, next: alt }), ready: sameDayOk && !altOpen, aliclikOpen: altOpen } } : {}),
  };
}

/**
 * La pantalla entera: los pedidos de la etapa en las tiendas a su alcance,
 * con sus hechos, en tres oleadas de lecturas por lotes. `orderIds` acota a
 * esos pedidos (la hoja relee el suyo al abrirse). Los casos que ya no sirven
 * se cierran en `after()`, salvo con `closeStale: false`: Almacén solo lee
 * (entrega 1c) y la fila ya los trata como ausentes.
 */
export async function loadReproLima(
  admin: Admin,
  scope: ReproScope,
  now: Date = new Date(),
  opts: { orderIds?: readonly string[]; attention?: boolean; defer?: (task: () => Promise<void>) => void; closeStale?: boolean; times?: Record<string, number> } = {},
): Promise<ReproLimaData> {
  // Con `times` (la pantalla) cada espera en fila deja su tiempo: `c.etapa`, `c.hechos`, `c.llamadas`.
  const mark = stageClock(opts.times);
  const clock = limaClock(now);
  const today = clock.day;
  const storeIds = [...scope.storeIds];
  const onlyOrders = opts.orderIds ? [...new Set(opts.orderIds.filter(Boolean))] : null;
  const empty = (cutoff: string | null, stores: { id: string; name: string }[]): ReproLimaData => {
    const notice = cutoffNotice(cutoff, now);
    return { today, nowIso: now.toISOString(), cutoffLabel: sameDayCutoffLabel(cutoff), cutoffPassed: notice.passed, cutoffText: notice.text, stores, rows: [], me: scope.userId };
  };
  if (!storeIds.length || (onlyOrders && !onlyOrders.length)) return empty(null, []);

  // Oleada 1: la etapa, los casos abiertos, las tiendas y el proveedor.
  const [orderRows, openCases, attentionCases, { data: storeRows }, { data: providerRows }, gfIncidents] = await Promise.all([
    // Las páginas que faltan después de la primera van a la vez (25-11-2026): eran tres en fila.
    allCourierRowsCounted<ReproOrderRow>((from, to, counted) => {
      let query = admin
        .from("order_master")
        .select(REPRO_ORDER_COLUMNS, counted ? { count: "exact" } : undefined)
        .in("store_id", storeIds);
      query = opts.attention
        ? query.eq("coverage", "lima").in("macro_stage", ["por_confirmar", "preparacion", "por_despachar", "en_curso"])
        : query.eq("macro_stage", "en_curso").eq("macro_substage", "por_reprogramar_lima");
      if (onlyOrders) query = query.in("order_id", onlyOrders);
      return query.order("order_id").range(from, to) as unknown as PromiseLike<{ data: ReproOrderRow[] | null; error: { message: string } | null; count: number | null }>;
    }),
    courierRowsByIds(storeIds, (chunk) => {
      let query = admin.from("lima_repro_cases").select("id,order_id,episode_key").in("store_id", chunk).is("closed_at", null);
      if (onlyOrders) query = query.in("order_id", onlyOrders);
      return query as unknown as PromiseLike<{ data: Array<{ id: string; order_id: string; episode_key: string }> | null; error: { message: string } | null }>;
    }).then((result) => result.data),
    opts.attention && !onlyOrders ? allCourierRows<{ order_id: string }>((from, to) => admin.from("lima_repro_cases")
      .select("order_id").in("store_id", storeIds).like("episode_key", "attention:%").order("id").range(from, to) as unknown as PromiseLike<{ data: Array<{ order_id: string }> | null; error: { message: string } | null }>) : Promise.resolve([]),
    courierRowsByIds(storeIds, (chunk) => admin.from("stores").select("id,name,org_id,gf_courier_enabled").in("id", chunk)),
    admin.from("logistics_providers").select("id,org_id,status,same_day_cutoff").eq("code", "grupo-gf-courier"),
    // Las novedades de GF Courier con reintento (09-12-2026): solo en la pantalla.
    // Best-effort: sin la lectura, la novedad sigue sin el botón, como antes.
    opts.attention && !onlyOrders ? gfIncidentOrderIds(admin, storeIds).catch(() => new Set<string>()) : Promise.resolve(new Set<string>()),
  ]);
  mark("c.etapa");
  const stores = (storeRows as Array<{ id: string; name: string; org_id: string; gf_courier_enabled?: boolean | null }>)
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
  const storeName = new Map(stores.map((store) => [store.id, store.name]));
  const storeOrg = new Map(stores.map((store) => [store.id, store.org_id]));
  // GF Courier por API de cada tienda (§29.17): la hoja ofrece sus couriers con esto.
  const gfCourierStores = new Set(stores.filter((store) => store.gf_courier_enabled).map((store) => store.id));
  const orgs = new Set(stores.map((store) => store.org_id));
  const providers = new Map(((providerRows ?? []) as ReproProviderRow[])
    .filter((provider) => orgs.has(provider.org_id))
    .map((provider) => [provider.org_id, provider]));
  const headerCutoff = (stores[0] ? providers.get(stores[0].org_id)?.same_day_cutoff : null) ?? null;
  const visibleStores = stores.map((store) => ({ id: store.id, name: store.name }));

  const knownCases = new Set([...openCases, ...attentionCases].map((c) => c.order_id));
  const rows = orderRows.filter((row) => scope.storeIds.has(row.store_id) &&
    (!opts.attention || isReproLimaCandidate(row)) &&
    (!opts.attention || onlyOrders || knownCases.has(row.order_id) || row.macro_stage === "en_curso" && row.macro_substage === "por_reprogramar_lima"));
  const inStage = new Set(rows.map((row) => row.order_id));
  // Las novedades de GF Courier En curso sin caso (owner, 09-12-2026): se leen
  // sus hechos para el reintento, pero no son filas de la pantalla.
  const retryOnlyRows = orderRows.filter((row) => scope.storeIds.has(row.store_id) && !inStage.has(row.order_id)
    && gfIncidents.has(row.order_id) && row.coverage === "lima" && row.macro_stage === "en_curso");
  // Candidatos, no cierres: la etapa se lee por páginas y un pedido que sale
  // de ella entre página y página corre a los demás. Se releen antes de cerrar.
  const outOfStage = openCases.filter((row) => !inStage.has(row.order_id) && (opts.attention || !row.episode_key?.startsWith("attention:")));

  // El historial de los reintentos (06-12-2026) se lee mientras tanto: dos
  // lecturas cortas que no dependen de los hechos. Si falla, no hay chapa.
  const historyRead: Promise<RetryHistory | null> = rows.length || retryOnlyRows.length
    ? loadRecentRetryHistory(admin, storeIds, now).catch(() => null)
    : Promise.resolve(null);

  // Oleadas 2 y 3: los hechos de cada pedido.
  mark("c.filtro");
  const factRows = [...rows, ...retryOnlyRows];
  const facts = await loadReproFacts(admin, factRows.map((row) => row.order_id), { orders: factRows, storeOrg, providers, gfCourierStores, times: opts.times });
  mark("c.hechos");

  // Casos de otro episodio, más reciente: se cierran como nuevo intento.
  const newAttempt: string[] = [];
  const outOfStageInFacts: string[] = [];
  for (const f of facts.values()) {
    if (!f.open) continue;
    const problem = reproCaseProblem(f, f.open);
    if (problem?.reason === "nuevo_intento") newAttempt.push(f.open.id);
    else if (problem?.reason === "fuera_de_etapa") outOfStageInFacts.push(f.open.id);
  }

  // Nombres: quién tiene el candado, quién decidió, quién cerró y quién llamó.
  const openIds = [...facts.values()]
    .map((f) => (f.open && f.open.episode_key === f.episode.key ? f.open.id : null))
    .filter((id): id is string => Boolean(id));
  // Todas las llamadas de cada lote de casos, por páginas y en orden fijo: una
  // respuesta trae 1000 filas como mucho y cortaría la última llamada.
  const { data: callRows } = await courierRowsByIds(openIds, (chunk) => allCourierRows((from, to) => admin
    .from("lima_repro_calls")
    .select("case_id,actor,occurred_at,outcome,channel,note")
    .in("case_id", chunk)
    .neq("channel", "sin_contacto")
    .order("case_id")
    .order("occurred_at", { ascending: false })
    .order("id")
    .range(from, to) as unknown as PromiseLike<{ data: Array<{ case_id: string; actor: string | null; occurred_at: string; outcome: string | null; channel: string | null; note?: string | null }> | null; error: { message: string } | null }>)
    .then((data) => ({ data, error: null })), COURIER_ROWS_WIDE_BATCH);
  mark("c.llamadas");
  const lastCallByCase = new Map<string, { at: string; actor: string | null; outcome: string | null; note: string | null }>();
  for (const call of callRows as Array<{ case_id: string; actor: string | null; occurred_at: string; outcome: string | null; channel: string | null; note?: string | null }>) {
    // «Desarmar y cerrar sin llamada» no es una llamada.
    if (call.channel === "sin_contacto") continue;
    const current = lastCallByCase.get(call.case_id);
    if (!current || call.occurred_at > current.at) lastCallByCase.set(call.case_id, { at: call.occurred_at, actor: call.actor, outcome: call.outcome, note: call.note?.trim() || null });
  }
  const people = new Set<string>();
  for (const f of facts.values()) {
    for (const c of [f.open, f.latestClosed]) {
      if (!c) continue;
      for (const id of [c.claimed_by, c.decided_by, c.closed_by]) if (id) people.add(id);
    }
  }
  for (const call of lastCallByCase.values()) if (call.actor) people.add(call.actor);
  let names: Record<string, string> = {};
  try {
    names = await resolveAgentNames(people, admin);
  } catch {
    names = {};
  }

  const built: ReproRow[] = [];
  for (const order of rows) {
    const f = facts.get(order.order_id);
    if (!f || f.cancelled) continue;
    const openId = f.open && f.open.episode_key === f.episode.key ? f.open.id : null;
    built.push(buildRow({
      f,
      order,
      storeName: storeName.get(order.store_id) ?? "Tienda",
      me: scope.userId,
      now,
      today,
      names,
      lastCall: openId ? lastCallByCase.get(openId) ?? null : null,
    }));
  }

  // Cierres sin evento, después de responder (`after()`). Con `closeStale:
  // false` no se programa nada: la lectura no escribe.
  const nowIso = now.toISOString();
  if (opts.closeStale !== false && (outOfStage.length || outOfStageInFacts.length || newAttempt.length)) {
    const task = async () => {
      try {
        // Lo que no vino en la lectura por páginas se relee por id: solo se
        // cierra lo que de verdad ya no está en «Por reprogramar Lima».
        const { data: still } = await courierRowsByIds([...new Set(outOfStage.map((row) => row.order_id))], (chunk) => admin
          .from("order_master")
          .select("order_id,coverage,macro_stage,macro_substage")
          .in("order_id", chunk) as unknown as PromiseLike<{ data: Array<{ order_id: string; coverage: string; macro_stage: string; macro_substage: string }> | null; error: { message: string } | null }>);
        const closeOutCandidates = outOfStage.filter((c) => !still.some((row) => row.order_id === c.order_id &&
          (c.episode_key?.startsWith("attention:")
            ? row.coverage === "lima" && ["por_confirmar", "preparacion", "por_despachar", "en_curso"].includes(row.macro_stage)
            : row.macro_stage === "en_curso" && row.macro_substage === "por_reprogramar_lima")));
        const closeOut = [...new Set([
          ...closeOutCandidates.map((row) => row.id),
          ...outOfStageInFacts,
        ])];
        await closeStaleReproCases(admin, closeOut, "fuera_de_etapa", nowIso);
        await closeStaleReproCases(admin, newAttempt, "nuevo_intento", nowIso);
      } catch (error) {
        console.error("repro-lima: cierre de casos", error instanceof Error ? error.message : error);
      }
    };
    (opts.defer ?? after)(task);
  }

  const notice = cutoffNotice(headerCutoff, now);
  // Empezó con la oleada 2 y casi siempre ya llegó: no es una espera aparte.
  const retryHistory = await historyRead;
  // La ubicación que propuso el agente, para los reintentos sin coordenada
  // (unas decenas de pedidos). Si la lectura falla, la fila sale sin ella.
  // El reintento de las novedades de GF Courier sin caso (09-12-2026).
  const retryOnly: Record<string, ReproRetryOnly> = {};
  for (const order of retryOnlyRows) {
    const f = facts.get(order.order_id);
    if (!f || f.cancelled) continue;
    const open = f.open && f.open.episode_key === f.episode.key ? f.open : null;
    const chain = retryChainOf(f, open, today, now);
    if (chain) retryOnly[order.order_id] = { retryChain: chain, hasCoordinate: orderHasCoordinate(order), locationSuggestion: null };
  }
  const unlocated = built.filter((row) => row.retryChain && !row.hasCoordinate);
  const unlocatedOnly = Object.entries(retryOnly).filter(([, r]) => !r.hasCoordinate).map(([orderId]) => orderId);
  // Y lo que hace falta para la chapa del GPS (09-12-2026): «Usar la ubicación
  // del agente» de cada organización y si ya se le pidió a Grok. Si falla, la
  // chapa dice «Sin GPS» y «Pedir GPS» lo vuelve a mirar.
  const unlocatedIds = [...unlocated.map((row) => row.orderId), ...unlocatedOnly];
  const [suggestions, agentModes, requested] = unlocatedIds.length
    ? await Promise.all([
      loadAgentLocationSuggestions(admin, unlocatedIds).catch(() => null),
      agentModeByOrg(admin, [...new Set(stores.map((store) => store.org_id))]),
      openAgentRequests(admin, unlocatedIds, today),
    ])
    : [null, new Map<string, ReturnType<typeof retryAgentModeFrom>>(), new Map<string, string>()];
  for (const row of unlocated) row.locationSuggestion = suggestions?.get(row.orderId) ?? null;
  for (const orderId of unlocatedOnly) retryOnly[orderId]!.locationSuggestion = suggestions?.get(orderId) ?? null;
  const statusOf = (orderId: string, storeId: string, hasCoordinate: boolean, suggestion: AgentLocationSuggestion | null | undefined) =>
    retryLocationStatus({ hasCoordinate, suggestion, agentMode: agentModes.get(storeOrg.get(storeId) ?? "") ?? null, requestedAt: requested.get(orderId) ?? null });
  for (const row of built) if (row.retryChain) row.locationStatus = statusOf(row.orderId, row.storeId, row.hasCoordinate, row.locationSuggestion);
  for (const order of retryOnlyRows) {
    const r = retryOnly[order.order_id];
    if (r) r.locationStatus = statusOf(order.order_id, order.store_id, r.hasCoordinate, r.locationSuggestion);
  }
  const withRetryOnly = Object.keys(retryOnly).length > 0;
  return {
    today,
    nowIso,
    cutoffLabel: sameDayCutoffLabel(headerCutoff),
    cutoffPassed: notice.passed,
    cutoffText: notice.text,
    stores: visibleStores,
    rows: sortRepro(built),
    me: scope.userId,
    // Solo con algún reintento a la vista: sin ellos no hay chapa que pintar.
    ...(built.some((row) => row.retryChain) || withRetryOnly ? { retryHistory } : {}),
    ...(withRetryOnly ? { retryOnly } : {}),
  };
}
