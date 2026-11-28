import type { LeadRow } from "@/lib/types";

/**
 * El orden de «Por llamar»: primero los que piden atención, luego la última
 * interacción más reciente, y el id como desempate estable. Es el mismo orden
 * que antes hacía la base (`DESC` deja los nulos primero, como Postgres).
 *
 * Vive aparte de lib/leads-access.ts (servidor) porque el navegador también lo
 * usa: la recarga parcial de la cola (lib/leads-delta.ts, 28-11-2026) mezcla
 * los leads que cambiaron y vuelve a ordenar con esta misma función, así que
 * la lista queda en el mismo orden que si se hubiera recargado entera.
 */
export function sortPorLlamar<T extends Pick<LeadRow, "id" | "needs_attention" | "last_interaction_at">>(rows: T[]): T[] {
  const desc = (a: string | null | undefined, b: string | null | undefined) => {
    if (a == b) return 0;
    if (a == null) return -1;
    if (b == null) return 1;
    return a < b ? 1 : -1;
  };
  return [...rows].sort(
    (a, b) =>
      Number(Boolean(b.needs_attention)) - Number(Boolean(a.needs_attention)) ||
      desc(a.last_interaction_at, b.last_interaction_at) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
