// La lista del día de una asesora (owner, 13-11-2026): «una persona puede
// atender unos 250 leads al día; que se le asignen 250, 90 % Aurela y 10 %
// Kenku, dando prioridad a los más prioritarios», porque «a Daphne aún le
// muestra los más de 1000 pendientes».
//
// QUÉ ES. Solo para quien tiene «Leads por día» puesto en Equipo
// (`lead_routing_assignments.daily_capacity`). De su «Por llamar», ya ordenado
// por prioridad (citas vencidas, hora dorada, el puntaje de siempre), se toman
// los primeros de cada tienda según sus porcentajes: con 250 y 90/10, 225 de
// Aurela y 25 de Kenku. Lo que una tienda no alcanza a llenar se completa con
// los siguientes más prioritarios de las otras (owner: «completar con Kenku»).
// Sin porcentajes, los `capacity` más prioritarios.
//
// ES UNA VISTA, NO UNA RESERVA (owner: «compartida»): otra asesora puede tomar
// el mismo lead. Se recalcula sola: lo gestionado sale de «Por llamar» y entra
// el siguiente; un lead nuevo y caliente entra arriba. «En seguimiento» no se
// toca. Pura.

//
// UNA PARTE PARA LOS DE HOY (owner, 18-12-2026: «Reservar para nuevos»). Las
// asesoras con lista del día veían «solo chats de días anteriores»: en Kenku,
// 21 carritos y 427 leads con distrito o producto de días anteriores puntúan
// por encima de un chat nuevo que solo saludó o conversó, y llenaban el cupo;
// un lead nuevo así entraba solo en su primera hora. Ahora el 20 % del cupo de
// cada tienda se guarda para los leads que entraron HOY (día local de la
// tienda), los más recientes primero. Lo más prioritario sigue entrando antes
// —también si es de hoy—; si no hay leads de hoy suficientes, su sitio vuelve
// a la prioridad.

import type { StoreWeights } from "@/lib/lead-store-distribution";

/** La parte del cupo de cada tienda que se guarda para los leads de hoy (owner, 18-12-2026). */
export const DAILY_NEW_SHARE = 0.2;

/** Cómo reconocer un lead de hoy y cuál entró antes; sin esto, la lista no guarda sitio. */
export interface DailyFresh<T> {
  /** ¿Entró hoy, en el día local de su tienda? */
  isNew: (row: T) => boolean;
  /** Cuándo entró (ms): el más reciente va primero. */
  seenAt: (row: T) => number;
}

/** Cuántos de un cupo se guardan para los de hoy. */
export function dailyNewReserve(quota: number): number {
  return Math.round(Math.max(0, quota) * DAILY_NEW_SHARE);
}

export interface DailyListPlan {
  /** Leads por día (1–1000). */
  capacity: number;
  /** Porcentajes por tienda (suman 100), o null: los más prioritarios sin mezcla. */
  weights: StoreWeights | null;
}

/** Cuántos de cada tienda: la parte entera y, lo que sobra, por resto mayor. */
export function dailyQuotas(capacity: number, weights: StoreWeights): Record<string, number> {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  if (!total) return {};
  const raw = entries.map(([id, w]) => ({ id, exact: (capacity * w) / total }));
  const quotas: Record<string, number> = Object.fromEntries(raw.map((r) => [r.id, Math.floor(r.exact)]));
  let left = capacity - Object.values(quotas).reduce((s, n) => s + n, 0);
  for (const r of [...raw].sort((a, b) => b.exact - Math.floor(b.exact) - (a.exact - Math.floor(a.exact)))) {
    if (left <= 0) break;
    quotas[r.id] = (quotas[r.id] ?? 0) + 1;
    left -= 1;
  }
  return quotas;
}

/**
 * Los ids de la lista del día, de `ranked` (la cola «Por llamar» YA ordenada
 * por prioridad). Cada tienda llena su cupo: primero sus más prioritarios hasta
 * dejar libre su parte para los de hoy, luego sus leads de hoy más recientes que
 * aún no entraron, y lo que falte, otra vez por prioridad. Al final se completa,
 * en orden de prioridad, con lo que quedó de cualquier tienda.
 */
export function dailyLeadList<T extends { id: string; store_id: string }>(
  ranked: readonly T[],
  plan: DailyListPlan,
  fresh?: DailyFresh<T>,
): Set<string> {
  const capacity = Math.max(0, Math.floor(plan.capacity));
  const chosen = new Set<string>();
  if (!capacity) return chosen;
  // Sin porcentajes, toda la cola es un solo cupo.
  const ALL = "\u0000todas";
  const groupOf = (row: T) => (plan.weights ? row.store_id : ALL);
  const quotas: Record<string, number> = plan.weights ? dailyQuotas(capacity, plan.weights) : { [ALL]: capacity };
  const taken: Record<string, number> = {};
  const take = (row: T) => {
    chosen.add(row.id);
    taken[groupOf(row)] = (taken[groupOf(row)] ?? 0) + 1;
  };
  const room = (group: string, upTo: number) => (taken[group] ?? 0) < upTo;

  // 1. Los más prioritarios, dejando libre la parte de los de hoy.
  for (const row of ranked) {
    const quota = quotas[groupOf(row)] ?? 0;
    const keep = fresh ? dailyNewReserve(quota) : 0;
    if (room(groupOf(row), quota - keep)) take(row);
  }
  // 2. Los de hoy que aún no entraron, los más recientes primero.
  if (fresh) {
    const newest = ranked
      .filter((row) => !chosen.has(row.id) && fresh.isNew(row))
      .sort((a, b) => fresh.seenAt(b) - fresh.seenAt(a));
    for (const row of newest) {
      if (room(groupOf(row), quotas[groupOf(row)] ?? 0)) take(row);
    }
  }
  // 3. Si no hubo leads de hoy suficientes, su sitio vuelve a la prioridad.
  for (const row of ranked) {
    if (!chosen.has(row.id) && room(groupOf(row), quotas[groupOf(row)] ?? 0)) take(row);
  }
  // 4. Lo que una tienda no llenó, con los siguientes más prioritarios de cualquiera.
  for (const row of ranked) {
    if (chosen.size >= capacity) break;
    chosen.add(row.id);
  }
  return chosen;
}

/** Lo que dice la cabecera: «Tu lista del día: 250 · 225 Aurela · 25 Kenku Peru». */
export function dailyListSummary(
  rows: readonly { store_id: string }[],
  storeNames: ReadonlyMap<string, string>,
  /** Cuántos de la lista entraron hoy: «· 50 de hoy». */
  newToday = 0,
): string {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.store_id, (by.get(r.store_id) ?? 0) + 1);
  const parts = [...by.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, n]) => `${n.toLocaleString("es-PE")} ${storeNames.get(id) ?? "otra tienda"}`);
  if (newToday > 0) parts.push(`${newToday.toLocaleString("es-PE")} de hoy`);
  return [`Tu lista del día: ${rows.length.toLocaleString("es-PE")}`, ...parts].join(" · ");
}
