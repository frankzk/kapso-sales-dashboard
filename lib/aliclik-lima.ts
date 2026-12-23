// Aliclik en Lima: AUTOECOM propuesto, ALIDRIVER a mano (MOM §9, «Aliclik en
// Lima»; 26-10-2026 y 23-12-2026, decisiones del owner).
//
// Hasta el 26-10-2026 Aliclik era solo de Provincia COD; en Lima salían Grupo
// GF, Tanders y Swayp. Desde ese día Tanders deja de crear guías y Aliclik
// entra a Lima. La cotización de Aliclik (`GET /integration/order/shipping/cost`)
// devuelve los transportes que llegan a ese punto; en Lima:
//
//   · si uno es AUTOECOM, ese viene elegido (`preferred`) aunque otro cueste
//     menos, y una persona puede cambiar a ALIDRIVER. Los demás, no;
//   · si ninguno lo es, se deja elegir el que Aliclik ofrezca (decisión del
//     owner: mejor salir con otro que no salir) y la cotización lo avisa.
//
// ALIDRIVER ESTUVO CERRADO del 26-10 al 23-12-2026: primero del todo, y desde
// el 02-11 solo para un pedido que ya hubiera salido con AUTOECOM (#KP143987).
// El owner lo abrió: «sí preseleccionado esté AutoEcom siempre, pero permíteme
// elegir manualmente Ali Driver siempre».
//
// LOS AUTOMÁTICOS NO ELIGEN. Chatby, el agente y la guía del día programado
// toman el transporte propuesto (`suggestedTransport`), que en Lima es AUTOECOM:
// abrir ALIDRIVER no los manda por él aunque sea más barato. El único que lo usa
// sin que nadie lo elija es el reintento de Lima al que le toca (§9.5).
//
// El nombre exacto no se conocía al escribir esto (Kapta nunca había cotizado
// una dirección de Lima: sus 7.476 guías eran ALIDRIVER), así que se compara
// sin espacios, guiones ni mayúsculas: «AUTOECOM», «Auto Ecom», «AUTO-ECOM».
// Confirmado el 26-10-2026: Aliclik lo llama «AutoEcom Logistic».

/** ¿El transporte de la cotización es AUTOECOM? */
export function isAutoecom(transportName: string | null | undefined): boolean {
  return (transportName ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").includes("AUTOECOM");
}

/** ¿El transporte de la cotización es ALIDRIVER? */
export function isAlidriver(transportName: string | null | undefined): boolean {
  return (transportName ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").includes("ALIDRIVER");
}

export const AUTOECOM_OR_ALIDRIVER_REASON = "En Lima se envía con AUTOECOM o ALIDRIVER.";

export const AUTOECOM_MISSING_WARNING =
  "Aliclik no ofreció AUTOECOM para esta dirección de Lima: puedes elegir el transporte que ofreció.";

/**
 * Los transportes de una cotización de Lima: AUTOECOM propuesto, ALIDRIVER
 * elegible y los demás cerrados. Un transporte que ya no se podía elegir (un
 * express fuera de hora) sigue sin poderse elegir. Pura.
 */
export function limaTransportPolicy<
  T extends { transportName?: string | null; selectable: boolean; reason?: string; preferred?: boolean },
>(couriers: readonly T[]): { couriers: T[]; warning: string | null } {
  if (!couriers.some((c) => isAutoecom(c.transportName))) {
    return { couriers: [...couriers], warning: couriers.length ? AUTOECOM_MISSING_WARNING : null };
  }
  return {
    couriers: couriers.map((c) => {
      if (isAutoecom(c.transportName)) return { ...c, preferred: true };
      return isAlidriver(c.transportName) ? c : { ...c, selectable: false, reason: AUTOECOM_OR_ALIDRIVER_REASON };
    }),
    warning: null,
  };
}

/**
 * El transporte que Kapta propone: el preferido si se puede elegir (AUTOECOM en
 * Lima); si no, el más barato de los que se pueden elegir ahora. Es el que los
 * paneles traen marcado y el que usan los automáticos. Pura.
 */
export function suggestedTransport<T extends { selectable: boolean; deliveryCost: number; preferred?: boolean }>(
  couriers: readonly T[] | null | undefined,
): T | null {
  const selectable = (couriers ?? []).filter((c) => c.selectable);
  return selectable.find((c) => c.preferred) ?? [...selectable].sort((a, b) => a.deliveryCost - b.deliveryCost)[0] ?? null;
}
