"use server";

// La gestión de cada persona en Repro Lima (owner, 08-12-2026; MOM §9.5): el
// panel de arriba del tablero la pide por periodo. La puerta es la del
// tablero (`repro_lima.manage` y sus tiendas).

import { createAdminSupabase } from "@/lib/db";
import { requireReproLima } from "@/lib/repro-lima-access";
import { limaClock } from "@/lib/grupo-gf-courier";
import { loadReproTeam, type ReproTeamData } from "@/lib/repro-lima-team-access";
import { TEAM_MAX_DAYS, validTeamRange, type TeamRange } from "@/lib/repro-lima-team";

export async function getReproLimaTeam(range: TeamRange): Promise<{ data: ReproTeamData } | { error: string }> {
  const scope = await requireReproLima();
  if ("error" in scope) return { error: scope.error };
  if (scope.retriesOnly) return { error: "La gestión del equipo es de quien atiende Repro Lima." };
  const today = limaClock(new Date()).day;
  if (!validTeamRange(range, today)) return { error: `Elige días de hasta hoy, de ${TEAM_MAX_DAYS} días como mucho.` };
  try {
    return { data: await loadReproTeam(createAdminSupabase(), { storeIds: [...scope.storeIds], range, today }) };
  } catch (e) {
    console.warn(`[repro-lima-team] ${e instanceof Error ? e.message : String(e)}`);
    return { error: "No se pudo leer la gestión del equipo. Vuelve a intentarlo." };
  }
}
