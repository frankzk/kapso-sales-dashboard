// El permiso de una ficha de lead que ya está ABIERTA (30-12-2026).
//
// La ficha se relee sola: su estado cada 12 segundos y su chat cada 20. Cada vuelta volvía a leer el lead y su reparto
// para contestar lo mismo, unas 6.000 lecturas por hora. Aquí se recuerda 30 segundos el «sí» de esa persona en ese
// lead, solo para esas dos relecturas (`authorizeOpenLead`, app/dashboard/leads/actions.ts).
//
// Abrir, tomar, renovar, enviar y registrar preguntan siempre. Un «sin acceso» y un fallo no se recuerdan. El estado del
// lead y quién lo atiende se leen siempre, con la sesión de quien mira (RLS).

import { sharedCache } from "@/lib/ttl-cache";

export const OPEN_LEAD_ACCESS_MS = 30_000;

export type AuthorizedLeadContext = {
  userId: string;
  storeId: string;
  phone: string | null;
  kapsoConversationId: string | null;
  waPhoneNumberId: string | null;
  /** Lead routing (blocks) is on for this caller in the lead's store: the same
   *  single-lead scope read that authorized the lead, reused by claimLead. */
  routingEnabled: boolean;
};

const recent = sharedCache<AuthorizedLeadContext | null>({ ttlMs: OPEN_LEAD_ACCESS_MS, maxEntries: 1_000, keep: (ctx) => ctx !== null });

/** El permiso recordado de esta persona en este lead; si no hay, lo pregunta con `ask`. */
export function openLeadAccess(userId: string, leadId: string, ask: () => Promise<AuthorizedLeadContext | null>, now?: number): Promise<AuthorizedLeadContext | null> {
  return recent.get(`${userId}:${leadId}`, ask, now);
}

/** Solo para las pruebas. */
export function forgetOpenLeads(): void {
  recent.clear();
}
