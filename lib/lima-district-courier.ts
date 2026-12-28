// El primer courier de un distrito de Lima (MOM §29.17, «Primer courier por
// distrito»; owner, 28-12-2026).
//
// POR QUÉ. La «Guía GF automática» mandaba todo Lima por GF Courier. El owner
// pidió el comparativo por distrito y decidió con él: «pasa Carabayllo a
// AUTOECOM» y «Callao para Swayp». En los primeros envíos desde septiembre de
// 2026, en Carabayllo AUTOECOM entregó 41 de 65 (63 %) y GF Courier 13 de 41
// (32 %); en Callao, Swayp 12 de 21 (57 %) y GF Courier 45 de 114 (39 %).
//
// QUÉ HACE. En la misma pasada de la guía GF, el pedido de esos distritos se
// intenta primero por su courier. Si ese courier NO puede llevarlo —sin
// ubicación para Aliclik, sin stock en Swayp, un pago ya registrado…— sigue por
// GF Courier como siempre: ningún pedido se queda esperando por esta regla. Si
// no se sabe si el courier creó la guía, NO se crea otra: la mira una persona.
//
// QUÉ NO HACE. No toca los reintentos (§9.5), ni lo programado con fecha o con
// un courier elegido, ni un acuerdo de Repro Lima, ni un pedido que ya salió.
//
// Agregar un distrito es una línea en `LIMA_FIRST_COURIER`, con su decisión.
//
// Pura: lo que lee la base y llama a los couriers vive en
// lib/lima-district-courier-server.ts.

import { limaCallaoUbigeo } from "@/lib/gf-coverage";
import type { LimaAutoCourier } from "@/lib/lima-courier-auto";
import { sameCourier } from "@/lib/shipment-output";
import { firstSwaypDispatchDay } from "@/lib/swayp-dispatch-days";
import { SWAYP_NIGHT_CUTOFF_MINUTE } from "@/lib/warehouse-swayp";
import type { OrderMasterRow } from "@/lib/types";

export interface LimaFirstCourier {
  courier: LimaAutoCourier;
  /** El distrito como se dice en los textos. */
  district: string;
}

/** Por ubigeo, para que «Callao», «CALLAO» o «Carabayllo » sean el mismo distrito. Solo el distrito: Ventanilla o Bellavista no son «Callao». */
export const LIMA_FIRST_COURIER: Readonly<Record<string, LimaFirstCourier>> = {
  "150106": { courier: "aliclik", district: "Carabayllo" },
  "070101": { courier: "fenix", district: "Callao" },
};

/** Cómo se llama en los textos: con Aliclik, el transporte que se usa en Lima. */
export const LIMA_FIRST_COURIER_LABEL: Record<LimaAutoCourier, string> = { aliclik: "AUTOECOM", fenix: "Swayp" };

export type LimaFirstCourierRow = Pick<OrderMasterRow, "district" | "dispatch_courier" | "dispatch_scheduled_on">;

/**
 * El primer courier de este pedido, o null si va por GF Courier como siempre.
 * Un courier elegido a mano («Programar envío», también GF Courier) o un día
 * programado mandan sobre la regla. Pura.
 */
export function limaFirstCourier(row: LimaFirstCourierRow): LimaFirstCourier | null {
  if (row.dispatch_courier || row.dispatch_scheduled_on) return null;
  const ubigeo = limaCallaoUbigeo(row.district);
  return ubigeo ? (LIMA_FIRST_COURIER[ubigeo] ?? null) : null;
}

/** Lo que hace falta de cada salida del pedido para saber si este es su primer envío. */
export interface FirstSendOutput {
  courier: string | null;
  delivery_status: string | null;
  custody_state?: string | null;
  dispatched_at?: string | null;
  custody_transferred_at?: string | null;
  returned_at?: string | null;
}

const OUT_CUSTODY: ReadonlySet<string> = new Set(["courier", "retorno", "devuelto"]);

/**
 * ¿Es un primer envío para la regla? No, si alguna caja del pedido ya salió, o
 * si ya tuvo una guía de ese mismo courier aunque no saliera: alguien la anuló,
 * y volver a crearla sola sería llevarle la contraria. Pura.
 */
export function isFirstSend(courier: LimaAutoCourier, outputs: readonly FirstSendOutput[]): boolean {
  return !outputs.some(
    (o) =>
      sameCourier(o.courier, courier) ||
      Boolean(o.dispatched_at || o.custody_transferred_at || o.returned_at) ||
      o.delivery_status === "entregado" ||
      OUT_CUSTODY.has(o.custody_state ?? ""),
  );
}

/**
 * Lo que quedó de un intento anterior de crear la guía:
 *   * `libre`     — nada pendiente: o no hubo intento, o el courier dijo que no;
 *   * `en_curso`  — hay uno sin respuesta que el barrido resuelve solo;
 *   * `revisar`   — el courier pudo haber creado la guía y Kapta no la tiene.
 * Solo con `libre` se puede sacar el pedido por otro courier.
 */
export type AttemptState = "libre" | "en_curso" | "revisar";

/** Aliclik: la última fila de `aliclik_order_requests`. Solo un 4xx es un «no» seguro. Pura. */
export function aliclikAttemptState(last: { status: string | null; http_status: number | null } | null, hasGuide: boolean): AttemptState {
  if (!last) return "libre";
  if (last.status === "pending") return "en_curso";
  if (last.status === "failed") return last.http_status != null && last.http_status >= 400 && last.http_status < 500 ? "libre" : "revisar";
  return hasGuide ? "libre" : "revisar";
}

/** Swayp: las filas de `swayp_guide_emissions`. Un rechazo no frena; lo demás sin salida en Kapta, sí. Pura. */
export function swaypAttemptState(rows: readonly { state: string; child_id: string | null }[]): AttemptState {
  return rows.some((r) => r.state !== "rejected" && !(r.state === "created" && r.child_id)) ? "revisar" : "libre";
}

/**
 * El día de despacho de la guía Swayp: el próximo día que Swayp reparte. Pasado
 * el corte de la víspera (21:20) la caja de mañana ya no se arma, así que va al
 * siguiente. Pura.
 */
export function swaypDistrictDay(todayLima: string, minuteOfDay: number): string {
  const next = firstSwaypDispatchDay(todayLima);
  const isTomorrow = Date.parse(next) - Date.parse(todayLima) === 86_400_000;
  return isTomorrow && minuteOfDay >= SWAYP_NIGHT_CUTOFF_MINUTE ? firstSwaypDispatchDay(next) : next;
}

/** El motivo que queda en la guía. */
export function limaFirstCourierReason(rule: LimaFirstCourier): string {
  return `Guía ${LIMA_FIRST_COURIER_LABEL[rule.courier]} automática: ${rule.district} sale primero por ${LIMA_FIRST_COURIER_LABEL[rule.courier]}.`;
}

/** Lo que dice el panel de la guía creada por la regla. */
export function limaFirstCourierCreated(rule: LimaFirstCourier, extra?: string | null): string {
  return `Por ${LIMA_FIRST_COURIER_LABEL[rule.courier]}: es el primer courier de ${rule.district}.${extra ? ` ${extra}` : ""}`;
}

/** Lo que dice el panel cuando el courier del distrito no pudo y siguió GF Courier. */
export function limaFirstCourierSkipped(rule: LimaFirstCourier, why: string): string {
  return `${rule.district} sale primero por ${LIMA_FIRST_COURIER_LABEL[rule.courier]}, pero no pudo: ${why.trim().replace(/\.+$/, "")}. Fue por GF Courier.`;
}

/** Simulación: no se consulta al courier del distrito, solo se dice. */
export function limaFirstCourierDryNote(rule: LimaFirstCourier): string {
  return `En Activo se intentaría primero por ${LIMA_FIRST_COURIER_LABEL[rule.courier]} (primer courier de ${rule.district}).`;
}
