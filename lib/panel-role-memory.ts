// Quién NO es solo motorizado, para el guardia del panel (proxy.ts, 30-12-2026).
//
// POR QUÉ. El guardia corre en cada petición a /dashboard, también en las que Next adelanta al pasar por un enlace,
// y cada vez leía `memberships` solo para mandar al motorizado a /reparto: 11.600 lecturas por hora, 28 de cada 100
// de las de acceso. Esa respuesta casi no cambia en el día.
//
// QUÉ SE RECUERDA. Solo «esta persona no es solo motorizado», 10 minutos y en la memoria de cada servidor. Al
// motorizado se le vuelve a preguntar siempre, y una lectura que falló no se recuerda.
//
// No es un permiso: el layout del panel lee el rol en cada pantalla y también manda al motorizado a /reparto. Si a
// alguien le cambian el rol, lo único que tarda es este atajo.

export const PANEL_ROLE_TTL_MS = 10 * 60_000;
const MAX_PEOPLE = 500;

const seen = new Map<string, number>();

/** ¿Hace menos de 10 minutos se leyó que esta persona usa el panel? */
export function isKnownPanelUser(userId: string, now: number = Date.now()): boolean {
  const at = seen.get(userId);
  return at !== undefined && now - at >= 0 && now - at < PANEL_ROLE_TTL_MS;
}

/** Con los roles recién leídos: ¿va a /reparto? Recuerda a quien no. Sin roles leídos no se recuerda nada. */
export function sendToReparto(userId: string, roles: readonly string[], now: number = Date.now()): boolean {
  if (!roles.length) return false;
  if (roles.every((role) => role === "motorizado")) {
    seen.delete(userId);
    return true;
  }
  seen.delete(userId);
  seen.set(userId, now);
  while (seen.size > MAX_PEOPLE) seen.delete(seen.keys().next().value as string);
  return false;
}

/** Solo para las pruebas. */
export function forgetPanelUsers(): void {
  seen.clear();
}
