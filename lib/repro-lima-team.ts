// La gestión de cada persona en Repro Lima (owner, 08-12-2026; MOM §9.5). PURO:
// los rangos y las cuentas. La lectura vive en lib/repro-lima-team-access.ts y
// el panel en components/repro-lima-team.tsx.
//
// El owner: «me hace falta ver exactamente la gestión de cada persona y la
// productividad en diferentes rangos, como hoy, ayer, últimos 7 días, esta
// semana, este mes, y selección por rango… cuántos leads atendieron, cuántos
// reprogramaron, cuántos anularon… y cómo va avanzando durante el día».
//
// - ATENDIDOS: pedidos distintos que la persona gestionó en el periodo. Cada
//   uno cuenta UNA vez, por lo mejor que logró con él (anulado > reprogramado
//   > programado > llamar después > no contesta): las cinco columnas suman
//   los atendidos.
// - PROGRAMADO: la primera fecha de un pedido (venía de «Nuevos» o «Sacar a
//   reparto»). REPROGRAMADO: una fecha nueva para un pedido que ya tuvo una o
//   un intento (venía de «Novedad del courier», «No entregados», «Llamar
//   después» o «Programados»). Sin el paso guardado (antes del 08-12-2026),
//   reprogramado si el caso es de un fallo de entrega o el pedido ya tenía
//   una fecha acordada en Repro Lima.
// - ANULADO: «Desarmar y cerrar» más las ventas que la persona anuló o
//   terminó en un pedido de Repro Lima.
// - GESTIONES: cada llamada, WhatsApp o anulación registrada (un pedido puede
//   tener varias).

import { addLimaDays } from "@/lib/order-confirmation";
import { limaClock } from "@/lib/grupo-gf-courier";
import type { LimaStep } from "@/lib/repro-lima-blocks";

export type TeamRangeKey = "hoy" | "ayer" | "7d" | "semana" | "mes" | "rango";

export const TEAM_RANGES: readonly { key: Exclude<TeamRangeKey, "rango">; label: string }[] = [
  { key: "hoy", label: "Hoy" },
  { key: "ayer", label: "Ayer" },
  { key: "7d", label: "Últimos 7 días" },
  { key: "semana", label: "Esta semana" },
  { key: "mes", label: "Este mes" },
];

/** Un periodo de días de Lima, los dos inclusive (`YYYY-MM-DD`). */
export interface TeamRange {
  from: string;
  to: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Tres meses como mucho: el panel lee las gestiones una por una. */
export const TEAM_MAX_DAYS = 92;

/** El día de la semana de una clave `YYYY-MM-DD` (0 domingo … 6 sábado). */
function weekday(day: string): number {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Los días de un atajo. La semana empieza el lunes; el mes, el día 1. */
export function teamRange(key: Exclude<TeamRangeKey, "rango">, today: string): TeamRange {
  switch (key) {
    case "hoy": return { from: today, to: today };
    case "ayer": { const y = addLimaDays(today, -1); return { from: y, to: y }; }
    case "7d": return { from: addLimaDays(today, -6), to: today };
    case "semana": return { from: addLimaDays(today, -((weekday(today) + 6) % 7)), to: today };
    case "mes": return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

/** ¿Es un periodo válido? Días reales, en orden, sin futuro y de TEAM_MAX_DAYS como mucho. */
export function validTeamRange(range: Partial<TeamRange> | null | undefined, today: string): range is TeamRange {
  if (!range?.from || !range.to || !DAY.test(range.from) || !DAY.test(range.to)) return false;
  if (range.from > range.to || range.to > today) return false;
  return teamRangeDays(range as TeamRange).length <= TEAM_MAX_DAYS;
}

/** Los días del periodo, en orden. */
export function teamRangeDays(range: TeamRange): string[] {
  const out: string[] = [];
  for (let d = range.from; d <= range.to && out.length <= TEAM_MAX_DAYS; d = addLimaDays(d, 1)) out.push(d);
  return out;
}

/** El atajo que coincide con el periodo, o «rango». */
export function teamRangeKey(range: TeamRange, today: string): TeamRangeKey {
  return TEAM_RANGES.find((r) => { const x = teamRange(r.key, today); return x.from === range.from && x.to === range.to; })?.key ?? "rango";
}

/** Los bordes del periodo en ISO (Lima no cambia de hora: −05:00). `end` es exclusivo. */
export function teamRangeBounds(range: TeamRange): { start: string; end: string } {
  return { start: `${range.from}T00:00:00-05:00`, end: `${addLimaDays(range.to, 1)}T00:00:00-05:00` };
}

export type TeamOutcome = "confirma" | "llamar_despues" | "no_contesta" | "no_quiere";

/** Una gestión de Repro Lima (`lima_repro_calls`) con lo que hace falta para contarla. */
export interface TeamCall {
  actor: string;
  orderId: string;
  storeId: string;
  outcome: TeamOutcome;
  at: string;
  /** El paso en que estaba el pedido al guardarla (0373); null antes del 08-12-2026. */
  fromStep: LimaStep | null;
  /** El caso es de un fallo de entrega (`episode_key` «s:…»). */
  failedEpisode: boolean;
  /** El pedido ya tenía una fecha acordada en Repro Lima antes de esta gestión. */
  hadPriorDate: boolean;
}

/** Una venta anulada o terminada por la persona en un pedido de Repro Lima (`order_events`). */
export interface TeamCancel {
  actor: string;
  orderId: string;
  storeId: string;
  at: string;
}

export type TeamResult = "anulado" | "reprogramado" | "programado" | "llamar_despues" | "no_contesta";
/** Lo mejor que se logró con un pedido: manda el primero. */
export const TEAM_RESULTS: readonly TeamResult[] = ["anulado", "reprogramado", "programado", "llamar_despues", "no_contesta"];

const FIRST_DATE_STEPS = new Set<LimaStep>(["nuevos", "por_sacar"]);

/** ¿La fecha acordada es la primera del pedido (programado) o una nueva (reprogramado)? */
export function dateKind(call: Pick<TeamCall, "fromStep" | "failedEpisode" | "hadPriorDate">): "programado" | "reprogramado" {
  if (call.fromStep) return FIRST_DATE_STEPS.has(call.fromStep) ? "programado" : "reprogramado";
  return call.failedEpisode || call.hadPriorDate ? "reprogramado" : "programado";
}

function callResult(call: TeamCall): TeamResult {
  switch (call.outcome) {
    case "no_quiere": return "anulado";
    case "confirma": return dateKind(call);
    case "llamar_despues": return "llamar_despues";
    case "no_contesta": return "no_contesta";
  }
}

export interface TeamCounts {
  atendidos: number;
  gestiones: number;
  anulado: number;
  reprogramado: number;
  programado: number;
  llamar_despues: number;
  no_contesta: number;
  /** Con fecha o anulados: lo que ya no vuelve a la lista. */
  resueltos: number;
  firstAt: string | null;
  lastAt: string | null;
  /** Gestiones por hora de Lima (0–23), en un solo día; por día del periodo, en varios. */
  buckets: number[];
  /** Días con al menos una gestión. */
  activeDays: number;
}

export interface TeamPerson extends TeamCounts {
  userId: string;
  name: string;
}

export interface TeamSummary {
  range: TeamRange;
  /** Un solo día: los `buckets` son horas; si no, días. */
  single: boolean;
  days: string[];
  people: TeamPerson[];
  /** El equipo: cada pedido una vez, aunque lo hayan atendido dos personas. */
  team: TeamCounts;
}

function emptyCounts(buckets: number): TeamCounts {
  return { atendidos: 0, gestiones: 0, anulado: 0, reprogramado: 0, programado: 0, llamar_despues: 0, no_contesta: 0, resueltos: 0, firstAt: null, lastAt: null, buckets: new Array(buckets).fill(0), activeDays: 0 };
}

function hourOf(iso: string): number {
  return Math.floor(limaClock(new Date(iso)).minute / 60);
}

/** Las cuentas de un grupo de gestiones y anulaciones (una persona, o el equipo con `actor` ignorado). */
function countOf(calls: readonly TeamCall[], cancels: readonly TeamCancel[], days: readonly string[], single: boolean): TeamCounts {
  const out = emptyCounts(single ? 24 : days.length);
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const best = new Map<string, TeamResult>();
  const rank = (r: TeamResult) => TEAM_RESULTS.indexOf(r);
  const keep = (orderId: string, r: TeamResult) => {
    const prev = best.get(orderId);
    if (!prev || rank(r) < rank(prev)) best.set(orderId, r);
  };
  const activeDays = new Set<string>();
  const stamp = (iso: string) => {
    if (!out.firstAt || iso < out.firstAt) out.firstAt = iso;
    if (!out.lastAt || iso > out.lastAt) out.lastAt = iso;
    const day = limaClock(new Date(iso)).day;
    activeDays.add(day);
    const i = single ? hourOf(iso) : dayIndex.get(day);
    if (i != null && i >= 0 && i < out.buckets.length) out.buckets[i] = (out.buckets[i] ?? 0) + 1;
    out.gestiones += 1;
  };
  // Una anulación desde la ficha guarda la llamada «Ya no lo quiere» Y el evento: es UNA gestión.
  const calledOrders = new Set(calls.map((c) => `${c.actor}|${c.orderId}`));
  for (const c of calls) {
    stamp(c.at);
    keep(c.orderId, callResult(c));
  }
  for (const x of cancels) {
    if (!calledOrders.has(`${x.actor}|${x.orderId}`)) stamp(x.at);
    keep(x.orderId, "anulado");
  }
  for (const r of best.values()) out[r] += 1;
  out.atendidos = best.size;
  out.resueltos = out.anulado + out.reprogramado + out.programado;
  out.activeDays = activeDays.size;
  return out;
}

/** El resumen del periodo: una fila por persona (la que más atendió primero) y el equipo. */
export function summarizeReproTeam(input: {
  range: TeamRange;
  calls: readonly TeamCall[];
  cancels: readonly TeamCancel[];
  names: Readonly<Record<string, string>>;
}): TeamSummary {
  const days = teamRangeDays(input.range);
  const single = days.length === 1;
  const actors = new Set([...input.calls.map((c) => c.actor), ...input.cancels.map((c) => c.actor)]);
  const people: TeamPerson[] = [...actors].map((userId) => ({
    userId,
    name: input.names[userId] ?? "Sin nombre",
    ...countOf(input.calls.filter((c) => c.actor === userId), input.cancels.filter((c) => c.actor === userId), days, single),
  }));
  people.sort((a, b) => b.atendidos - a.atendidos || b.resueltos - a.resueltos || b.gestiones - a.gestiones || a.name.localeCompare(b.name, "es"));
  // El equipo como una sola persona: un pedido que atendieron dos cuenta una vez, por lo mejor que se logró.
  const teamCalls = input.calls.map((c) => ({ ...c, actor: "*" }));
  const teamCancels = input.cancels.map((c) => ({ ...c, actor: "*" }));
  return { range: input.range, single, days, people, team: countOf(teamCalls, teamCancels, days, single) };
}

/** «De 10 a 11 am». */
export function hourLabel(h: number): string {
  const fmt = (x: number) => (x % 12 === 0 ? 12 : x % 12);
  const suffix = (x: number) => (x < 12 || x === 24 ? "am" : "pm");
  return `${fmt(h)}${suffix(h) !== suffix(h + 1) ? ` ${suffix(h)}` : ""}–${fmt(h + 1)} ${suffix(h + 1)}`;
}

/** Las horas que se dibujan: de 8 am a 9 pm, más las que tengan gestiones fuera de eso. */
export function hourWindow(buckets: readonly number[]): { from: number; to: number } {
  let from = 8;
  let to = 21;
  buckets.forEach((n, h) => {
    if (n > 0) {
      from = Math.min(from, h);
      to = Math.max(to, h);
    }
  });
  return { from, to };
}
