// La guía GF que quedó de más (owner, 24-11-2026, #KP206950 y #KP207043: «sí, ok»).
//
// QUÉ PASA. Una persona saca el pedido con otro courier (Aliclik, Swayp…) mientras la guía GF tiene «no contesta».
// Kapta intenta anularla en GF (`cancelInactiveGfGuides`), pero si la caja todavía está con el motorizado, GF no la
// anula y la guía GF queda abierta: días después la caja vuelve al almacén de GF y se queda ahí, retenida, con el
// pedido ya entregado o en ruta por el otro courier.
//
// LA REGLA. Cuando GF dice que la caja ya volvió a su almacén (estado INCIDENT, etapa BACK_IN_WAREHOUSE) y el pedido
// ya salió con otro courier por decisión de una persona —una guía de otro courier, creada por una persona DESPUÉS de
// la guía GF, en preparación, en ruta o entregada—, Kapta anula sola la guía GF: GF desarma la caja y el producto
// vuelve al estante. Es una excepción a «el automático no anula guías de nadie» (owner, 15-11-2026): la decisión
// ya la tomó una persona al crear la otra guía. Si la guía GF es la más nueva, la decisión vigente es GF y no se toca.
//
// YA LO ENTREGÓ OTRO COURIER (owner, 26-12-2026, #KP215780, #AUR903653, #KP214812 y #KP214235: «claro, sería lo ideal»).
// Los reintentos automáticos de Lima crean la guía de Aliclik sin una persona, así que la regla de arriba no los tomaba:
// Aliclik entregaba, la guía GF seguía abierta y GF la volvía a sacar a la casa de una clienta que ya tenía su pedido. Si
// la guía del otro courier está ENTREGADA ya no hay ninguna decisión que cuidar: la guía GF se anula sin importar quién
// creó la otra ni cuál es más nueva. Solo se respeta la guía GF creada DESPUÉS de que Kapta supo de la entrega: esa la
// pidió alguien sabiendo que el pedido ya estaba entregado. Con la caja en la calle no se anula: espera a que vuelva.
// Pura: la usan el webhook de GF y la pasada de gf-reconcile (`closeGhostGfGuide`).
import type { GfOrder } from "@/lib/gf-courier";
import { GF_STAGE_BACK_IN_WAREHOUSE, gfCancelBlockedByRider } from "@/lib/gf-courier-status";
import { otherCourierLabel } from "@/lib/gf-other-courier";

export interface GhostOtherOutput {
  courier: string | null;
  guide_code: string | null;
  delivery_status: string;
  returned_at?: string | null;
  created_at: string;
  /** Su `guide_registered` tiene una persona (actor). */
  by_person: boolean;
  /** Cuándo supo Kapta que se entregó; null si no está entregada o no se sabe. */
  delivered_at?: string | null;
}

/** ¿GF dice que la caja de esta guía ya está en su almacén y en ninguna carga? */
export function gfBoxBackInWarehouse(gf: Pick<GfOrder, "status" | "stage">): boolean {
  return gf.status?.code === "INCIDENT" && gf.stage?.code === GF_STAGE_BACK_IN_WAREHOUSE;
}

/** La guía del otro courier que hace sobrar la guía GF, o null si la guía GF no se anula sola. */
export function gfGhostReplacedBy(input: {
  gf: Pick<GfOrder, "status" | "stage">;
  gfCreatedAt: string;
  others: readonly GhostOtherOutput[];
}): GhostOtherOutput | null {
  if (!gfBoxBackInWarehouse(input.gf)) return null;
  const after = Date.parse(input.gfCreatedAt);
  if (!Number.isFinite(after)) return null;
  return input.others.find((o) =>
    otherCourierLabel(o.courier) !== null && o.by_person && Boolean(o.guide_code) && !o.returned_at &&
    ["pendiente", "en_ruta", "entregado"].includes(o.delivery_status) &&
    Date.parse(o.created_at) > after,
  ) ?? null;
}

/** Estados de GF en los que la guía todavía puede volver a salir. Los demás son finales, de devolución o de la calle. */
const GF_CAN_STILL_GO_OUT = ["CREATED", "READY_FOR_PICKUP", "INCIDENT"];

/** ¿GF la puede anular ahora? Sigue abierta y la caja no está en la calle (`gfCancelBlockedByRider`). */
export function gfGhostCancelable(gf: Pick<GfOrder, "status" | "stage">): boolean {
  return GF_CAN_STILL_GO_OUT.includes(gf.status?.code ?? "") && gfCancelBlockedByRider(gf) === null;
}

/** La guía ENTREGADA de otro courier que hace sobrar la guía GF, o null. No importa quién la creó. */
export function gfDeliveredByOther(input: {
  gf: Pick<GfOrder, "status" | "stage">;
  gfCreatedAt: string;
  others: readonly GhostOtherOutput[];
}): GhostOtherOutput | null {
  if (!gfGhostCancelable(input.gf)) return null;
  const created = Date.parse(input.gfCreatedAt);
  if (!Number.isFinite(created)) return null;
  return input.others.find((o) =>
    otherCourierLabel(o.courier) !== null && Boolean(o.guide_code) && !o.returned_at &&
    o.delivery_status === "entregado" && Date.parse(o.delivered_at ?? "") > created,
  ) ?? null;
}

export interface GhostCandidate { orderId: string; store_id: string; guide_code: string; delivered: boolean }

/**
 * Las guías GF abiertas que la pasada de gf-reconcile pregunta a GF: las de un pedido que otro courier ya entregó y las que
 * tienen una guía de otro courier creada después. Las entregadas van primero: son las que GF puede volver a sacar a la casa
 * de una clienta que ya tiene su pedido, y el tope por pasada no debe dejarlas esperando detrás de las demás.
 */
export function gfGhostCandidates(
  open: readonly { order_id: string | null; store_id: string; guide_code: string; created_at: string }[],
  others: readonly { order_id: string | null; delivery_status: string; created_at: string }[],
): GhostCandidate[] {
  const byOrder = new Map<string, (typeof others)[number][]>();
  for (const o of others) if (o.order_id) byOrder.set(o.order_id, [...(byOrder.get(o.order_id) ?? []), o]);
  const out: GhostCandidate[] = [];
  for (const g of open) {
    const rows = g.order_id ? byOrder.get(g.order_id) ?? [] : [];
    const delivered = rows.some((o) => o.delivery_status === "entregado");
    if (delivered || rows.some((o) => Date.parse(o.created_at) > Date.parse(g.created_at)))
      out.push({ orderId: g.order_id as string, store_id: g.store_id, guide_code: g.guide_code, delivered });
  }
  return [...out.filter((c) => c.delivered), ...out.filter((c) => !c.delivered)];
}

/** El motivo que queda en la Actividad cuando el otro courier ya entregó. */
export function gfDeliveredCancelNote(other: Pick<GhostOtherOutput, "courier" | "guide_code">): string {
  return `Guía de GF Courier anulada sola por Kapta: ${otherCourierLabel(other.courier) ?? "otro courier"} ya entregó el ` +
    `pedido (guía ${other.guide_code}). GF desarma la caja y el producto vuelve a su estante.`;
}

/** El motivo que queda en GF y en la Actividad. */
export function gfGhostCancelNote(other: Pick<GhostOtherOutput, "courier" | "guide_code">): string {
  return `Guía de GF Courier anulada sola por Kapta: la caja volvió al almacén de GF y el pedido ya salió con ` +
    `${otherCourierLabel(other.courier) ?? "otro courier"} (guía ${other.guide_code}), creada por una persona.`;
}
