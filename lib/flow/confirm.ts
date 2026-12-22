// Qué hacer cuando Flow avisa de un pago.
//
// EL AVISO NO SE CREE. Flow manda a `urlConfirmation` un POST con un único
// parámetro, `token`, y nada más: ni monto, ni estado, ni firma. Lo único que
// ese aviso significa es «mira otra vez». La verdad se pide con
// `payment/getStatus` y es lo único que se escribe. Es el mismo criterio que
// ya aplica el webhook de Aliclik, y acá pesa más: al otro lado hay dinero, y
// creerle a un cuerpo sin firmar sería dar por cobrado lo que diga cualquiera.
//
// DÓNDE APARECE EL DINERO. El link vive en `flowcl_payment_links` desde que se
// genera; el comprobante en `order_payments` solo cuando Flow confirma que
// está pagado. Un link es una intención, un `order_payment` es plata.
//
// POR QUÉ ENTRA YA VALIDADO, A DIFERENCIA DE UN YAPE. Un Yape es la foto de
// una pantalla: puede estar editada, ser de otro pedido o de otro día, y por
// eso alguien tiene que mirarla. Un cobro de Flow no es una foto — es la
// pasarela diciendo, con la respuesta firmada de `payment/getStatus`, que el
// dinero entró en la cuenta del comercio. No hay nada que revisar, y dejarlo
// pendiente tiene un costo real: el saldo se calcula solo con pagos validados,
// así que la clienta seguiría viendo una deuda que ya pagó y la clave de
// recojo no se liberaría hasta que una persona hiciera clic. `validated_by`
// queda en NULL a propósito: no lo validó nadie, lo validó la pasarela.
//
// EL MISMO CAMINO QUE TODA VALIDACIÓN (22-12-2026). El comprobante entra como
// pendiente y se valida acto seguido con `applyPaymentValidation`, igual que una
// constancia de Flow subida a mano: así también cierra alertas, confirma la
// agencia y recalcula el Master. Antes se escribía «validado» directo y todo eso
// se saltaba.
//
// QUIÉN LLAMA. El aviso de Flow (`app/api/webhooks/flowcl`) y el repaso, diez
// veces por hora (`lib/flow/reconcile.ts`), que le pregunta a Flow por los links sin
// confirmar. Los dos pueden llegar a la vez: la orden de Flow es el nº de
// operación, único entre los comprobantes vivos, y el segundo encuentra el pago
// del primero.
//
// QUÉ PASA SI EL PAGO NO SE PUEDE REGISTRAR. Un índice único permite un solo
// adelanto vivo por pedido; o el pedido ya está pagado entero por otro lado y
// sumarle este cobro lo contaría dos veces. El dinero NO se pierde ni se
// inventa: el link queda en `pagado` con `register_error` relleno y el pedido
// recibe un `flow_payment_held` en su línea de tiempo, que alguien tiene que
// mirar. Lo que no se hace es tragarse el error y devolver «ok», que es como se
// pierde un cobro sin que nadie se entere.
//
// SERVER-ONLY: escribe con la clave de servicio.

import type { SupabaseClient } from "@supabase/supabase-js";
import { applyPaymentValidation } from "@/lib/payment-validation";
import { paymentProgress, type PaymentSnapshot } from "@/lib/pickup-key";
import { FLOW_STATUS, isFlowPaid, type FlowPaymentStatus } from "./types";
import type { FlowClient } from "./client";

/** Columnas que el webhook necesita del link. */
const LINK_COLS =
  "id, store_id, order_id, commerce_order, kind, amount, currency, status, payment_id, flow_order, register_error";

interface LinkRow {
  id: string;
  store_id: string;
  order_id: string;
  commerce_order: string;
  kind: string;
  amount: number | string;
  currency: string | null;
  status: string;
  payment_id: string | null;
  flow_order: number | string | null;
  register_error: string | null;
}

export type ConfirmOutcome =
  /** Comprobante creado y link marcado como pagado. */
  | "registrado"
  /** Ya estaba registrado: una re-entrega del mismo aviso. */
  | "duplicado"
  /** El token no corresponde a ningún link nuestro. */
  | "desconocido"
  /** Flow dice que todavía no está pagada (o fue rechazada/anulada). */
  | "sin_pagar"
  /** Flow confirmó el pago pero el comprobante no se pudo crear. */
  | "sin_registrar";

export interface ConfirmResult {
  outcome: ConfirmOutcome;
  message: string;
  paymentId?: string;
  linkId?: string;
  /** El pedido y la tienda del cobro: con ellos se manda la clave de recojo
   *  (`lib/flow/key.ts`). */
  orderId?: string;
  storeId?: string;
}

/** El evento del pedido cuando Flow cobró y el pago no se pudo registrar solo. */
export const FLOW_PAYMENT_HELD = "flow_payment_held";

/**
 * El `status` de Flow traducido al nuestro. Un link que Kapta dejó de ofrecer
 * (`anulado`) sigue así mientras Flow lo tenga pendiente: preguntarle no lo
 * vuelve a ofrecer.
 */
function linkStatusFor(flowStatus: number | undefined, actual: string): string {
  if (actual === "anulado" && flowStatus !== FLOW_STATUS.pagada) return actual;
  switch (flowStatus) {
    case FLOW_STATUS.pagada:
      return "pagado";
    case FLOW_STATUS.rechazada:
      return "rechazado";
    case FLOW_STATUS.anulada:
      return "anulado";
    default:
      return "creado";
  }
}

/** Un monto de Flow, venga como número o como texto («348.00»). Pura. */
function flowAmount(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  // Solo dígitos con punto decimal: ante otro formato, mejor sin dato que mal leído.
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
}

/**
 * Lo que de verdad se pagó, no lo que pedimos.
 *
 * Flow devuelve el monto de la ORDEN en `amount` y el efectivamente pagado en
 * `paymentData.amount`. Se prefiere el segundo: si por conversión de moneda o
 * por lo que sea entró otra cifra, lo que consta en el pedido tiene que ser la
 * que entró. Dar por cobrado lo que pedimos es la forma elegante de no
 * enterarse de una diferencia.
 *
 * Flow manda los dos montos como TEXTO. Leídos solo como número, todo pago
 * parecía sin monto: #KP214336 (22-12-2026) quedó «por revisar» con sus S/ 348
 * en la respuesta, y ninguna constancia subida a mano se validaba sola.
 */
export function paidAmountOf(status: FlowPaymentStatus): number | null {
  return flowAmount(status.paymentData?.amount) ?? flowAmount(status.amount);
}

/**
 * Flow devuelve las fechas como «2026-10-14 14:18:43», sin zona. La cuenta es
 * peruana y la constancia muestra esa misma hora como local, así que se lee en
 * hora de Lima (UTC−5, sin horario de verano). Pura.
 */
export function flowDateToIso(date: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(date ?? "").trim());
  if (!m) return null;
  const stamp = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}-05:00`);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

/** Texto para el drawer: de dónde salió este comprobante y qué dijo Flow. */
export function describeFlowPayment(status: FlowPaymentStatus): string {
  const medio = status.paymentData?.media?.trim();
  const partes = [
    `Cobrado por Flow (orden ${status.flowOrder})`,
    medio ? `medio: ${medio}` : null,
    status.payer ? `pagador: ${status.payer}` : null,
  ].filter(Boolean);
  return partes.join(" · ");
}

export interface ConfirmDeps {
  admin: SupabaseClient;
  client: Pick<FlowClient, "getStatus">;
}

interface ExistingPayment {
  id: string;
  order_id: string;
  kind: string;
  amount: number | string | null;
  validation_status: string;
  vision: unknown;
}

const soles = (n: number | string | null | undefined): string => `S/ ${Number(n ?? 0).toFixed(2)}`;

/**
 * Confirma un link con Flow: lo llaman el aviso y el repaso. Idempotente: la
 * misma orden dos veces no crea dos comprobantes.
 *
 * LANZA ante un fallo pasajero (Flow o la base caídos): quien llama lo vuelve a
 * intentar. Lo que no se arregla repitiendo devuelve `sin_registrar`.
 */
export async function confirmFlowPayment(
  token: string,
  { admin, client }: ConfirmDeps,
): Promise<ConfirmResult> {
  if (!token) return { outcome: "desconocido", message: "El aviso llegó sin token." };

  const { data: link, error: linkErr } = await admin
    .from("flowcl_payment_links")
    .select(LINK_COLS)
    .eq("flow_token", token)
    .maybeSingle();
  // La base caída no es «ese token no es nuestro»: decir eso perdería el cobro.
  if (linkErr) throw new Error(`No se pudo leer el link de cobro: ${linkErr.message}`);

  if (!link) {
    // No es un 500: Flow reintentaría para siempre un aviso que nunca vamos a
    // poder procesar. Un token que no es nuestro es una respuesta, no un fallo.
    return { outcome: "desconocido", message: "El token no corresponde a ningún cobro nuestro." };
  }
  const row = link as LinkRow;
  const ids = { linkId: row.id, orderId: row.order_id, storeId: row.store_id };

  if (row.payment_id) {
    return {
      ...ids,
      outcome: "duplicado",
      message: "Este cobro ya tenía comprobante registrado.",
      paymentId: row.payment_id,
    };
  }
  if (row.status === "pagado" && row.register_error) {
    // Ya quedó marcado para que lo mire una persona: repetirlo solo llenaría la
    // línea de tiempo del pedido con el mismo aviso.
    return { ...ids, outcome: "sin_registrar", message: row.register_error };
  }

  // LA VERDAD. Todo lo que se escriba de aquí en adelante sale de esto.
  const status = await client.getStatus(token);

  const patchBase = {
    flow_status: status.status ?? null,
    last_status: status as unknown as Record<string, unknown>,
    updated_at: new Date().toISOString(),
  };
  const patchLink = async (patch: Record<string, unknown>) => {
    const { error } = await admin
      .from("flowcl_payment_links")
      .update({ ...patchBase, ...patch })
      .eq("id", row.id);
    if (error) throw new Error(`No se pudo actualizar el link de cobro: ${error.message}`);
  };

  if (!isFlowPaid(status.status)) {
    await patchLink({ status: linkStatusFor(status.status, row.status) });
    return {
      ...ids,
      outcome: "sin_pagar",
      message: `Flow reporta la orden en estado ${status.status}.`,
    };
  }

  const amount = paidAmountOf(status);
  const paidAt = flowDateToIso(status.paymentData?.date ?? null);
  const flowOrder = status.flowOrder || row.flow_order;
  const operation = flowOrder ? String(flowOrder) : null;

  /** El link queda cerrado con su comprobante. */
  const close = (paymentId: string) =>
    patchLink({ status: "pagado", paid_at: paidAt, payment_id: paymentId, register_error: null });

  /** El dinero ENTRÓ y no se registró solo: marcado en el link y en el pedido. */
  const hold = async (motivo: string, paymentId?: string): Promise<ConfirmResult> => {
    await patchLink({
      status: "pagado",
      paid_at: paidAt,
      register_error: motivo,
      ...(paymentId ? { payment_id: paymentId } : {}),
    });
    await admin.from("order_events").insert({
      store_id: row.store_id,
      order_id: row.order_id,
      kind: FLOW_PAYMENT_HELD,
      source: "flow",
      note: `Flow cobró ${amount === null ? "este pedido" : soles(amount)} (orden ${operation ?? "sin número"}) y no se registró solo: ${motivo}`,
      payload: { flow_order: operation, amount, link_id: row.id },
    });
    return {
      ...ids,
      outcome: "sin_registrar",
      message: `Flow confirmó el pago pero no se registró: ${motivo}`,
      ...(paymentId ? { paymentId } : {}),
    };
  };

  const validate = async (payment: ExistingPayment): Promise<"ok" | "ya"> => {
    const applied = await applyPaymentValidation(admin, {
      payment,
      who: { storeId: row.store_id, actor: null, source: "flow" },
      note: `${describeFlowPayment(status)}. Validado por la pasarela: el dinero está confirmado en la cuenta.`,
      payload: { flow_order: operation, link_id: row.id },
      liquidationNote: "Cobro confirmado por Flow: el dinero de este pedido está confirmado.",
      onlyIfStatus: payment.validation_status,
    });
    if (applied.ok) return "ok";
    // `stale`: el aviso y el repaso llegaron a la vez y el otro ya lo validó, o
    // una persona lo tocó entre medio. Su decisión manda.
    if (applied.stale) return "ya";
    throw new Error(`No se pudo validar el pago de Flow: ${applied.error}`);
  };

  /** El comprobante que ya lleva esta orden de Flow como nº de operación. */
  const findExisting = async (): Promise<ExistingPayment | null> => {
    if (!operation) return null;
    const { data, error } = await admin
      .from("order_payments")
      .select("id, order_id, kind, amount, validation_status, vision")
      .eq("operation_number", operation)
      .neq("validation_status", "rechazado")
      .maybeSingle();
    if (error) throw new Error(`No se pudo buscar el comprobante de Flow: ${error.message}`);
    return (data as ExistingPayment | null) ?? null;
  };

  /** Alguien subió esta constancia a mano, o el otro camino llegó primero. */
  const adopt = async (existing: ExistingPayment): Promise<ConfirmResult> => {
    if (existing.order_id !== row.order_id) {
      return hold("esa orden de Flow ya está registrada como pago de otro pedido.");
    }
    if (existing.validation_status === "validado") {
      await close(existing.id);
      return {
        ...ids,
        outcome: "duplicado",
        message: "Este cobro ya estaba registrado y validado.",
        paymentId: existing.id,
      };
    }
    if (existing.validation_status !== "pendiente_revision" && existing.validation_status !== "info_incompleta") {
      return hold("su comprobante está observado: lo decide una persona en Validar pagos.", existing.id);
    }
    const cents = (n: number | string | null) => Math.round(Number(n ?? 0) * 100);
    if (amount === null || cents(existing.amount) <= 0 || cents(existing.amount) > cents(amount)) {
      return hold(
        `el comprobante cargado dice ${soles(existing.amount)}: corrige el monto y valídalo.`,
        existing.id,
      );
    }
    const result = await validate(existing);
    await close(existing.id);
    return {
      ...ids,
      outcome: result === "ok" ? "registrado" : "duplicado",
      message: "El comprobante ya cargado quedó validado por la pasarela.",
      paymentId: existing.id,
    };
  };

  const previous = await findExisting();
  if (previous) return adopt(previous);

  if (amount === null || !(amount > 0)) return hold("Flow no informó cuánto entró.");
  // El nº de orden es el candado contra el doble registro: sin él, no se escribe.
  if (!operation) return hold("Flow no informó el número de orden.");

  // ¿YA ESTABA PAGADO ENTERO? Entonces este cobro es un pago doble, o el mismo
  // pago que alguien cargó con otro número (el de la tarjeta, por ejemplo).
  // Sumarlo lo contaría dos veces, así que lo decide una persona.
  const [{ data: master, error: masterErr }, { data: paid, error: paidErr }] = await Promise.all([
    admin.from("order_master").select("order_total").eq("order_id", row.order_id).maybeSingle(),
    admin.from("order_payments").select("id, kind, validation_status, order_id, amount").eq("order_id", row.order_id),
  ]);
  if (masterErr || paidErr) {
    throw new Error(`No se pudo leer el saldo del pedido: ${(masterErr ?? paidErr)!.message}`);
  }
  const total = (master as { order_total: number | string | null } | null)?.order_total;
  if (paymentProgress((paid ?? []) as PaymentSnapshot[], total == null ? null : Number(total)).completeValidated) {
    return hold("el pedido ya estaba pagado completo. Revisa si pagó dos veces o si es el mismo pago cargado con otro número.");
  }

  const { data: pago, error: insErr } = await admin
    .from("order_payments")
    .insert({
      store_id: row.store_id,
      order_id: row.order_id,
      kind: row.kind,
      amount,
      // La orden de Flow ES el nº de operación de este cobro: con él, la misma
      // constancia subida a mano choca con el índice único y no paga dos veces
      // (lib/flow/verify.ts, MOM §12).
      operation_number: operation,
      paid_at: paidAt,
      // Se valida acto seguido, por el camino de toda validación (ver cabecera).
      validation_status: "pendiente_revision",
      // No hay imagen que mirar, así que el drawer enseña estos datos.
      notes: describeFlowPayment(status),
    })
    .select("id")
    .single();

  if (insErr || !pago) {
    const code = (insErr as { code?: string } | null)?.code ?? "";
    if (code === "23505") {
      // El aviso y el repaso a la vez: el otro lo insertó primero.
      const winner = await findExisting();
      if (winner) return adopt(winner);
    }
    const detalle = insErr?.message ?? "el insert no devolvió fila";
    // Una regla de la base (clase 23) no se arregla repitiendo; lo demás, sí.
    if (code.startsWith("23")) return hold(`la base no lo aceptó (${detalle}).`);
    throw new Error(`No se pudo registrar el pago de Flow: ${detalle}`);
  }

  const paymentId = (pago as { id: string }).id;
  const result = await validate({
    id: paymentId,
    order_id: row.order_id,
    kind: row.kind,
    amount,
    validation_status: "pendiente_revision",
    vision: {},
  });
  await close(paymentId);

  return {
    ...ids,
    outcome: result === "ok" ? "registrado" : "duplicado",
    message: "Comprobante registrado y validado por la pasarela.",
    paymentId,
  };
}
