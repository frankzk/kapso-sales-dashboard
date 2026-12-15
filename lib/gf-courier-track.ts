import "server-only";

// Aplica el estado de una guía de GF Courier a su salida (MOM §29.17). Es el análogo de applyAliclikSnapshot
// (lib/aliclik-track.ts) y reutiliza sus mismas guardas: precedencia de estados (reconcileDeliveryStatus), intento
// fallido (statusAfterFailedAttempt), sello único de devolución (sealReturn), preparación y custodia monotónicas, y
// "sin cambios, sin recálculo". El webhook de GF es solo un aviso: siempre se relee GET /v1/orders/{tracking}, así que
// lo aplicado es el estado ACTUAL de GF y un evento atrasado no puede retroceder la guía.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/db";
import type { GfOrder } from "@/lib/gf-courier";
import { gfReportedStatus, mapGfStatus } from "@/lib/gf-courier-status";
import { reconcileAliclikCustodyState, reconcileAliclikPreparationState } from "@/lib/aliclik-status";
import { categoryOf, reconcileDeliveryStatus, statusAfterFailedAttempt } from "@/lib/shipments";
import { sealReturn } from "@/lib/returned-source";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import { cambiosMateriales, sinDiferencias } from "@/lib/aliclik-snapshot-diff";

export const GF_COURIER = "gf_courier";
export const GF_CREATED_VIA = "gf_courier_api";

export interface GfApplyResult {
  ok: boolean;
  outcome: "applied" | "unchanged" | "unknown_order" | "error";
  shipmentId?: string;
  orderId?: string | null;
  error?: string;
}

/** Las columnas de `shipments` que lee el aplicador; la pasada las trae de a varias guías (lib/gf-read-ahead.ts). */
export const GF_TRACK_COLUMNS =
  "id,store_id,order_id,delivery_status,guide_code,preparation_state,custody_state,ready_at,custody_transferred_at," +
  "next_followup_at,returned_at,returned_source,closed_at,status_category,reported_status,delivered_source,dispatched_at,quoted_delivery_cost";
const COLUMNS = GF_TRACK_COLUMNS;

/**
 * LOS DOS RELOJES DE LA GUÍA (MOM §19.2; owner, 15-12-2026: «Preparar recálculo GF»).
 *   - `api_report_at`: cuándo MIRAMOS la guía en GF. Se escribe en cada relectura y no mueve `updated_at` (0204).
 *   - `last_report_at`: cuándo GF dijo algo DISTINTO de lo guardado. Solo se escribe con un cambio de verdad.
 *
 * Antes las dos se ponían en «ahora» en cada relectura. `last_report_at` mueve `updated_at`, así que cada 20 minutos
 * las ~1.100 guías vivas dejaban su pedido «desfasado» (§19.1): el Master lo recalculaba, le ponía «último movimiento:
 * ahora» y cada pestaña abierta del Master se recargaba. Medido el 15-12-2026: 1.097 guías vivas, las 1.097 «movidas»
 * en los últimos 45 minutos cuando GF había cambiado 43; y 878 novedades de GF «de hoy» en Repartos del día cuando 10
 * tenían un intento reportado ese día.
 */
const readSeal = (nowIso: string) => ({ api_report_at: nowIso });

/**
 * Lo que la pasada de gf-reconcile le adelanta al aplicador (15-12-2026), igual que el barrido de Aliclik
 * (`ApplySnapshotOptions`). `known` es la fila que la pasada ya leyó, junto con otras, segundos antes: solo sirve para
 * concluir que la guía NO cambió. En ese caso el reloj de lectura (`api_report_at`) lo escribe la pasada de una vez
 * para varias guías (`deferReadSeal`). Cualquier cambio de verdad vuelve a leer la fila y sigue el camino de siempre:
 * un aviso de GF que llegó entre medias no se pisa con una fila vieja.
 */
export interface GfApplyOptions {
  known?: Record<string, any> | null;
  /** Quien llama se compromete a dejar `api_report_at` en «ahora» para esa guía. */
  deferReadSeal?: (shipmentId: string) => void;
}

export async function applyGfSnapshot(order: GfOrder, admin: SupabaseClient = createAdminSupabase(), opts: GfApplyOptions = {}): Promise<GfApplyResult> {
  const tracking = (order.tracking_id ?? "").trim();
  if (!tracking) return { ok: false, outcome: "error", error: "Snapshot sin tracking_id." };
  const known = opts.known ?? null;
  let shipment: Record<string, any> | null = known;
  if (!shipment) {
    const found = await admin.from("shipments").select(COLUMNS).eq("courier", GF_COURIER).eq("external_order_number", tracking).limit(1).maybeSingle();
    if (found.error) return { ok: false, outcome: "error", error: found.error.message };
    shipment = found.data as Record<string, any> | null;
  }
  if (!shipment) return { ok: false, outcome: "unknown_order" };

  const nowIso = new Date().toISOString();
  const mapped = mapGfStatus(order.status?.code ?? "", order.status?.sub_status ?? null);
  const reported = gfReportedStatus(order.status?.code ?? "", order.status?.sub_status ?? null);
  // Un estado que no traducimos (LOST, o uno nuevo) NO toca la guía: se registra para revisarlo.
  if (!mapped.deliveryStatus) {
    const sameLabel = sinDiferencias({ reported_status: reported }, shipment);
    if (known) {
      // Con la fila de la pasada: si la etiqueta ya es la guardada solo se mueve el reloj de lectura, que va junto al final.
      if (opts.deferReadSeal && sameLabel) {
        opts.deferReadSeal(known.id);
        return { ok: true, outcome: "unchanged", shipmentId: known.id, orderId: known.order_id };
      }
      return applyGfSnapshot(order, admin);
    }
    // La misma etiqueta: solo «la miramos». Una etiqueta nueva sí es algo que GF dijo.
    await admin.from("shipments")
      .update(sameLabel ? readSeal(nowIso) : { reported_status: reported, last_report_at: nowIso, ...readSeal(nowIso) })
      .eq("id", shipment.id);
    return { ok: true, outcome: "unchanged", shipmentId: shipment.id, orderId: shipment.order_id };
  }

  const next = statusAfterFailedAttempt({
    existingStatus: shipment.delivery_status,
    incoming: reconcileDeliveryStatus(shipment.delivery_status, mapped.deliveryStatus),
    attemptFailed: mapped.attemptFailed,
    attemptDate: nowIso.slice(0, 10),
    scheduledFor: shipment.next_followup_at,
  });
  // `last_report_at` va en el parche porque el parche entero solo se escribe con un cambio de verdad (más abajo).
  const patch: Record<string, unknown> = {
    delivery_status: next, status_category: categoryOf(next), reported_status: reported,
    last_report_at: nowIso, ...readSeal(nowIso),
    ...(typeof order.shipping_cost === "number" ? { quoted_delivery_cost: order.shipping_cost } : {}),
  };
  const seal = sealReturn(shipment as any, { returned: mapped.returned, at: nowIso, source: GF_CREATED_VIA });
  if (seal.returned_at && seal.returned_at !== shipment.returned_at) {
    patch.returned_at = seal.returned_at; patch.returned_source = seal.returned_source; patch.returned_by = null;
  }
  if (next === "entregado") { patch.closed_at = shipment.closed_at ?? nowIso; patch.delivered_source = GF_CREATED_VIA; }
  if (next === "anulado" && !shipment.closed_at) patch.closed_at = nowIso;
  if (next === "en_ruta" && shipment.delivery_status === "pendiente" && !shipment.dispatched_at) patch.dispatched_at = nowIso;
  const nextPreparation = reconcileAliclikPreparationState(shipment.preparation_state, mapped.preparationState);
  if (nextPreparation && nextPreparation !== shipment.preparation_state) {
    patch.preparation_state = nextPreparation;
    if (nextPreparation === "listo_despacho" && !shipment.ready_at) patch.ready_at = nowIso;
  }
  const nextCustody = reconcileAliclikCustodyState(shipment.custody_state, mapped.custodyState);
  if (nextCustody && nextCustody !== shipment.custody_state) {
    patch.custody_state = nextCustody;
    if (nextCustody === "courier" && !shipment.custody_transferred_at) patch.custody_transferred_at = nowIso;
  }

  // CON LA FILA DE LA PASADA, SOLO SE DECIDE NO ESCRIBIR (15-12-2026). Sin cambios: el reloj de lectura lo pone
  // la pasada para varias guías a la vez (eran una lectura y una escritura por guía, ~1.100 guías cada 20 minutos).
  // Con cualquier cambio: se relee la fila y se sigue abajo, como siempre.
  if (known) {
    if (opts.deferReadSeal && !cambiosMateriales(patch, known).length) {
      opts.deferReadSeal(known.id);
      return { ok: true, outcome: "unchanged", shipmentId: known.id, orderId: known.order_id };
    }
    return applyGfSnapshot(order, admin);
  }

  // Sin cambios (un aviso repetido de GF, o la pasada sin fila adelantada): solo «la miramos». No mueve `updated_at`,
  // el pedido no queda desfasado y no se recalcula.
  if (!cambiosMateriales(patch, shipment).length) {
    const { error } = await admin.from("shipments").update(readSeal(nowIso)).eq("id", shipment.id);
    if (error) return { ok: false, outcome: "error", error: error.message };
    return { ok: true, outcome: "unchanged", shipmentId: shipment.id, orderId: shipment.order_id };
  }
  const { error: upErr } = await admin.from("shipments").update(patch).eq("id", shipment.id);
  if (upErr) return { ok: false, outcome: "error", error: upErr.message };

  // Constancia en el pedido, solo en la transición (de estado o de etiqueta de GF).
  if (shipment.order_id && (next !== shipment.delivery_status || reported !== (shipment.reported_status ?? ""))) {
    await admin.from("order_events").insert({
      store_id: shipment.store_id, order_id: shipment.order_id, kind: "courier_status", occurred_at: nowIso, actor: null,
      source: GF_COURIER, courier: GF_COURIER, guide_code: shipment.guide_code,
      previous_status: shipment.delivery_status, new_status: next, new_operational: mapped.operational ?? null,
      note: `GF Courier: ${next} · ${order.status?.name ?? reported}.`,
    });
  }
  if (shipment.order_id) await recomputeOrderMasterSafe(admin, [shipment.order_id]);
  return { ok: true, outcome: "applied", shipmentId: shipment.id, orderId: shipment.order_id };
}
