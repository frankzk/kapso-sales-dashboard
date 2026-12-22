// El repaso de los links de cobro de Flow (MOM §12, 22-12-2026).
//
// EL HUECO. Kapta solo se enteraba de un pago si Flow le avisaba, y ese aviso no
// llegaba: de 67 links creados desde septiembre, ninguno se registró solo. Los
// pagos quedaban en Flow y el pedido seguía con saldo (#KP214336, orden de
// S/ 348 pagada el 22-12). Una pasarela puede fallar al avisar; el dinero no
// puede depender de eso.
//
// LA REGLA. Diez veces por hora se le pregunta a Flow por cada link sin comprobante:
// los vigentes, y los vencidos hasta que Flow los dé por cerrados (tarda unos
// días en anularlos, y mientras tanto siguen pendientes). También los que Kapta dejó de
// ofrecer: si se pagaron igual, el dinero entró. Lo pagado sigue el MISMO camino
// que el aviso (`confirmFlowPayment`) y, si completa el pedido, manda la clave.
//
// SERVER-ONLY: descifra credenciales y escribe con la clave de servicio.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { FlowClient } from "./client";
import { confirmFlowPayment, type ConfirmOutcome } from "./confirm";
import { sendKeyForFlowPayment } from "./key";
import { FLOW_STATUS, FlowApiError, isFlowPaid } from "./types";
import { storeFlowClient } from "./verify";

/** Hasta cuándo atrás se miran links. */
export const FLOW_LOOKBACK_DAYS = 120;
/** Cuánto después de vencer se sigue consultando pase lo que pase. */
export const FLOW_GRACE_HOURS = 24;

const HOUR = 3_600_000;

export interface PendingLinkRow {
  id: string;
  store_id: string;
  flow_token: string;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  /** Lo último que dijo Flow; null si nunca se le preguntó. */
  flow_status: number | null;
}

/**
 * ¿Hay que preguntarle a Flow por este link? Sí mientras esté vigente (con su
 * día de gracia) o si la última consulta fue antes de que terminara la gracia.
 * Después, solo mientras Flow lo tenga PENDIENTE: el 22-12-2026 tenía así dos
 * links vencidos hacía dos y tres días, y anulados los de cinco. Rechazado o
 * anulado, se deja. Pura.
 */
export function linkNeedsCheck(link: Pick<PendingLinkRow, "expires_at" | "created_at" | "updated_at" | "flow_status">): boolean {
  if (link.flow_status === FLOW_STATUS.pendiente) return true;
  const expires = Date.parse(link.expires_at ?? "") || Date.parse(link.created_at) + 30 * 24 * HOUR;
  return Date.parse(link.updated_at) < expires + FLOW_GRACE_HOURS * HOUR;
}

export interface ReconcileResult {
  /** Links sin comprobante que tocaba consultar. */
  pendientes: number;
  consultados: number;
  resultados: Partial<Record<ConfirmOutcome | "pagado_dry", number>>;
  claves: number;
  clavesPendientes: number;
  sinTiempo: number;
  /** Sin tokens ni datos del pagador: van al log. */
  errores: string[];
}

export async function reconcileFlowLinks(
  admin: SupabaseClient,
  opts: {
    now?: Date;
    budgetMs: number;
    dryRun?: boolean;
    /** Inyectable en las pruebas. */
    clientFor?: (storeId: string) => Promise<Pick<FlowClient, "getStatus"> | null>;
  },
): Promise<ReconcileResult> {
  const now = opts.now ?? new Date();
  const deadline = Date.now() + opts.budgetMs;
  const result: ReconcileResult = {
    pendientes: 0,
    consultados: 0,
    resultados: {},
    claves: 0,
    clavesPendientes: 0,
    sinTiempo: 0,
    errores: [],
  };
  const count = (key: ConfirmOutcome | "pagado_dry") => {
    result.resultados[key] = (result.resultados[key] ?? 0) + 1;
  };

  // Lo consultado hace más tiempo va primero: si una corrida se queda sin
  // tiempo, la siguiente empieza por lo que faltó.
  const { data, error } = await admin
    .from("flowcl_payment_links")
    .select("id,store_id,flow_token,expires_at,created_at,updated_at,flow_status")
    .is("payment_id", null)
    .is("register_error", null)
    .not("flow_token", "is", null)
    .gte("created_at", new Date(now.getTime() - FLOW_LOOKBACK_DAYS * 24 * HOUR).toISOString())
    .order("updated_at", { ascending: true })
    .limit(1000);
  if (error) {
    result.errores.push(`No se pudieron leer los links: ${error.message}`);
    return result;
  }
  const links = ((data ?? []) as PendingLinkRow[]).filter(linkNeedsCheck);
  result.pendientes = links.length;

  const clients = new Map<string, Pick<FlowClient, "getStatus"> | null>();
  for (const [i, link] of links.entries()) {
    if (Date.now() > deadline) {
      result.sinTiempo = links.length - i;
      break;
    }
    try {
      if (!clients.has(link.store_id)) {
        clients.set(link.store_id, await (opts.clientFor ?? ((id) => storeFlowClient(admin, id)))(link.store_id));
      }
      const client = clients.get(link.store_id) ?? null;
      if (!client) {
        result.errores.push(`${link.id}: la tienda no tiene las credenciales de Flow`);
        continue;
      }
      result.consultados += 1;

      if (opts.dryRun) {
        const status = await client.getStatus(link.flow_token);
        count(isFlowPaid(status.status) ? "pagado_dry" : "sin_pagar");
        continue;
      }

      const confirmed = await confirmFlowPayment(link.flow_token, { admin, client });
      count(confirmed.outcome);
      if (confirmed.outcome === "registrado" && confirmed.paymentId && confirmed.orderId && confirmed.storeId) {
        const key = await sendKeyForFlowPayment(admin, {
          storeId: confirmed.storeId,
          orderId: confirmed.orderId,
          paymentId: confirmed.paymentId,
        });
        if (key.sent) result.claves += 1;
        else if (key.pending) result.clavesPendientes += 1;
      }
    } catch (e) {
      result.errores.push(`${link.id}: ${e instanceof Error ? e.message : String(e)}`);
      // Flow no reconoce la orden en esta cuenta: repetirlo no lo arregla. Se
      // anota la consulta (también que Flow no dijo nada de ella), y un link
      // vencido no se vuelve a preguntar.
      if (!opts.dryRun && e instanceof FlowApiError && (e.status === 400 || e.status === 404) && !e.isUnknownApiKey) {
        await admin
          .from("flowcl_payment_links")
          .update({ flow_status: null, last_status: { consulta_error: e.message }, updated_at: new Date().toISOString() })
          .eq("id", link.id);
      }
    }
  }
  return result;
}
