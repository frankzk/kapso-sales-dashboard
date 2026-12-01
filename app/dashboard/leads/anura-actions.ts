"use server";

// «Llamar con Anura» desde el cajón de Leads (MOM §8.7, 01-12-2026). La
// lógica y los permisos viven en lib/anura/server.ts; aquí solo se exponen al
// navegador. Las de estado, reserva y diagnóstico son las de la ficha del
// pedido (app/dashboard/pedidos/anura-actions.ts): no dependen de qué se llama.

import { after } from "next/server";
import {
  anuraPhoneForLead,
  loadAnuraLeadPanel,
  reportAnuraPhoneRejectedFor,
  startAnuraCallForLead,
  type AnuraOrderPanel,
  type AnuraPhoneCredentialsResult,
  type AnuraStartResult,
} from "@/lib/anura/server";
import type { AnuraRegistrationFailureKind } from "@/lib/anura/sip-phone";

export async function startAnuraLeadCall(leadId: string, reservationId?: string | null): Promise<AnuraStartResult> {
  return startAnuraCallForLead(leadId, { reservationId: reservationId ?? null });
}

export async function getAnuraLeadCalls(leadId: string): Promise<AnuraOrderPanel> {
  return loadAnuraLeadPanel(leadId, {
    defer: (work) => {
      try {
        after(work);
      } catch {
        void work().catch(() => {});
      }
    },
  });
}

export async function getAnuraLeadPhone(leadId: string): Promise<AnuraPhoneCredentialsResult> {
  return anuraPhoneForLead(leadId);
}

export async function reportAnuraLeadPhoneRejected(
  leadId: string,
  input: {
    credentialVersion: string;
    kind: AnuraRegistrationFailureKind;
    status?: number | null;
    domain?: string | null;
    reservationId?: string | null;
  },
): Promise<{ ok: true; marked: boolean } | { ok: false; error: string }> {
  return reportAnuraPhoneRejectedFor({ leadId }, input);
}
