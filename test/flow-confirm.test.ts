import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeFlowDb, type FlowRow } from "./helpers/flow-db";

const h = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock("@/lib/payment-validation", () => ({ applyPaymentValidation: h.apply }));

import {
  confirmFlowPayment,
  describeFlowPayment,
  paidAmountOf,
} from "@/lib/flow/confirm";
import type { FlowClient } from "@/lib/flow/client";
import type { FlowPaymentStatus } from "@/lib/flow/types";

/**
 * La confirmación de un pago de Flow.
 *
 * LO QUE SE PROTEGE ACÁ es que el dinero no se invente ni se pierda:
 *  · no se cree el aviso (que llega sin firma y sin monto),
 *  · el aviso y el repaso a la vez no crean dos comprobantes,
 *  · se valida por el mismo camino que cualquier pago,
 *  · y si no se puede registrar, el cobro queda MARCADO en el link y en el
 *    pedido en vez de devolver «ok» y desaparecer.
 */

/** Un link vivo, sin pagar todavía. */
function link(over: FlowRow = {}): FlowRow {
  return {
    id: "link-1",
    store_id: "store-1",
    order_id: "order-1",
    commerce_order: "ADEL-1042",
    kind: "adelanto",
    amount: 20,
    currency: "PEN",
    status: "creado",
    payment_id: null,
    flow_token: "TOK",
    flow_order: 181182854,
    register_error: null,
    ...over,
  };
}

/** Lo que devuelve payment/getStatus para un cobro pagado por Yape. */
function statusPagado(over: Partial<FlowPaymentStatus> = {}): FlowPaymentStatus {
  return {
    flowOrder: 181182854,
    commerceOrder: "ADEL-1042",
    requestDate: "2026-09-12 15:01:00",
    status: 2,
    subject: "Adelanto pedido",
    currency: "PEN",
    amount: 20,
    payer: "cliente@correo.pe",
    paymentData: { date: "2026-09-12 15:03:11", media: "Yape", amount: 20, fee: 0.83, balance: 19.17 },
    ...over,
  };
}

function setup(opts: { link?: FlowRow | null; payments?: FlowRow[]; total?: number | null; status?: FlowPaymentStatus } = {}) {
  const db = fakeFlowDb({
    flowcl_payment_links: opts.link === null ? [] : [opts.link ?? link()],
    order_payments: opts.payments ?? [],
    order_master: [{ order_id: "order-1", order_total: opts.total === undefined ? 120 : opts.total }],
  });
  const getStatus = vi.fn(async () => opts.status ?? statusPagado());
  const client = { getStatus } as unknown as FlowClient;
  const confirm = (token = "TOK") => confirmFlowPayment(token, { admin: db.admin, client });
  return { db, getStatus, confirm, payments: db.tables.order_payments!, theLink: () => db.tables.flowcl_payment_links![0]!, events: () => db.tables.order_events ?? [] };
}

beforeEach(() => {
  h.apply.mockReset();
  // El efecto que importa acá: la fila pasa a «validado» si sigue como estaba.
  h.apply.mockImplementation(async (admin: SupabaseClient, input: { payment: { id: string }; onlyIfStatus?: string }) => {
    const { data } = await admin
      .from("order_payments")
      .update({ validation_status: "validado" })
      .eq("id", input.payment.id)
      .eq("validation_status", input.onlyIfStatus!)
      .select("id");
    return data?.length ? { ok: true, confirmado: false } : { ok: false, error: "cambió", stale: true };
  });
});

describe("no se cree el aviso", () => {
  it("consulta a Flow antes de escribir nada", async () => {
    const t = setup();
    await t.confirm();
    expect(t.getStatus).toHaveBeenCalledWith("TOK");
    expect(t.payments[0]?.amount).toBe(20);
  });

  it("un aviso sin token no llega a Flow", async () => {
    const t = setup();
    expect((await t.confirm("")).outcome).toBe("desconocido");
    expect(t.getStatus).not.toHaveBeenCalled();
  });

  it("un token que no es nuestro no es un error: no hay nada que hacer", async () => {
    // Devolver 5xx haría que Flow reintentara para siempre un token ajeno.
    const t = setup({ link: null });
    expect((await t.confirm("TOK-AJENO")).outcome).toBe("desconocido");
    expect(t.getStatus).not.toHaveBeenCalled();
  });

  it("si la base no responde LANZA: no es «ese token no es nuestro»", async () => {
    const t = setup();
    t.db.fail("flowcl_payment_links", "select", { message: "timeout" });
    await expect(t.confirm()).rejects.toThrow(/No se pudo leer el link/);
  });
});

describe("idempotencia", () => {
  it("la misma entrega dos veces no crea dos comprobantes", async () => {
    const t = setup();
    expect((await t.confirm()).outcome).toBe("registrado");
    const segunda = await t.confirm();
    expect(segunda).toMatchObject({ outcome: "duplicado", paymentId: "id-1" });
    expect(t.payments).toHaveLength(1);
    // Ni siquiera se molesta en preguntar: ya está resuelto.
    expect(t.getStatus).toHaveBeenCalledTimes(1);
  });

  it("el aviso y el repaso a la vez: un comprobante, un solo «registrado»", async () => {
    // Los dos leyeron el link sin pago; solo uno puede mandar la clave.
    const t = setup();
    const [a, b] = await Promise.all([t.confirm(), t.confirm()]);
    expect(t.payments).toHaveLength(1);
    expect([a.outcome, b.outcome].sort()).toEqual(["duplicado", "registrado"]);
    expect(t.theLink()).toMatchObject({ status: "pagado", payment_id: "id-1", register_error: null });
    expect(t.events().filter((e) => e.kind === "flow_payment_held")).toEqual([]);
  });

  it("si se cortó entre registrar y validar, la siguiente vuelta lo termina", async () => {
    const t = setup();
    h.apply.mockResolvedValueOnce({ ok: false, error: "conexión perdida" });
    await expect(t.confirm()).rejects.toThrow(/No se pudo validar el pago de Flow/);
    expect(t.payments[0]).toMatchObject({ validation_status: "pendiente_revision" });
    expect(await t.confirm()).toMatchObject({ outcome: "registrado", paymentId: "id-1" });
    expect(t.payments).toHaveLength(1);
    expect(t.payments[0]).toMatchObject({ validation_status: "validado" });
  });
});

describe("cuando Flow dice que NO está pagada", () => {
  it("pendiente: no crea comprobante y guarda lo que dijo", async () => {
    const t = setup({ status: statusPagado({ status: 1, paymentData: null }) });
    expect((await t.confirm()).outcome).toBe("sin_pagar");
    expect(t.payments).toEqual([]);
    expect(t.theLink()).toMatchObject({ status: "creado", flow_status: 1 });
  });

  it("rechazada y anulada quedan con ese estado en el link", async () => {
    for (const [flowStatus, esperado] of [
      [3, "rechazado"],
      [4, "anulado"],
    ] as const) {
      const t = setup({ status: statusPagado({ status: flowStatus, paymentData: null }) });
      expect((await t.confirm()).outcome).toBe("sin_pagar");
      expect(t.theLink().status).toBe(esperado);
    }
  });

  it("un link que Kapta dejó de ofrecer no vuelve a ofrecerse por preguntarle a Flow", async () => {
    // `ensureFlowPaymentLink` reutiliza los «creado»: volverlo a «creado»
    // pondría dos cobros vivos por el mismo pedido.
    const t = setup({ link: link({ status: "anulado" }), status: statusPagado({ status: 1, paymentData: null }) });
    await t.confirm();
    expect(t.theLink().status).toBe("anulado");
  });
});

describe("cuando Flow confirma el pago", () => {
  it("lo registra, lo valida por el camino de siempre y lo ata al link", async () => {
    const t = setup();
    const res = await t.confirm();
    // Quien llama manda la clave con esto.
    expect(res).toMatchObject({ outcome: "registrado", paymentId: "id-1", orderId: "order-1", storeId: "store-1", linkId: "link-1" });

    expect(t.payments[0]).toMatchObject({
      store_id: "store-1",
      order_id: "order-1",
      kind: "adelanto",
      amount: 20,
      operation_number: "181182854",
      // Flow da la hora de Lima sin zona: guardada tal cual quedaba 5 h corrida.
      paid_at: "2026-09-12T20:03:11.000Z",
      validation_status: "validado",
    });
    // Sin imagen que mirar, el drawer necesita leer de dónde salió.
    expect(String(t.payments[0]!.notes)).toMatch(/Flow.*181182854/);

    // La validación compartida: cierra alertas, confirma la agencia, recalcula.
    expect(h.apply).toHaveBeenCalledTimes(1);
    const input = h.apply.mock.calls[0]![1];
    expect(input).toMatchObject({
      who: { storeId: "store-1", actor: null, source: "flow" },
      onlyIfStatus: "pendiente_revision",
      payload: { flow_order: "181182854", link_id: "link-1" },
    });
    expect(input.note).toMatch(/Validado por la pasarela/);

    expect(t.theLink()).toMatchObject({ status: "pagado", payment_id: "id-1", register_error: null, paid_at: "2026-09-12T20:03:11.000Z" });
  });

  it("con los montos como TEXTO, que es como los manda Flow de verdad", async () => {
    // La forma exacta de una respuesta de producción (#KP214336). Las pruebas
    // la tenían con números, como dice el manual, y por eso no lo cazaron.
    const t = setup({
      link: link({ kind: "diferencia", amount: "348.00", flow_order: 193119532 }),
      total: 378,
      payments: [{ id: "ade", order_id: "order-1", kind: "adelanto", amount: "30.00", validation_status: "validado", operation_number: "1" }],
      status: statusPagado({
        flowOrder: 193119532,
        amount: "348",
        paymentData: { date: "2026-12-22 10:58:12", media: "TC", amount: "348.00", currency: "PEN", fee: "12.99", balance: 335.01 },
      }),
    });
    expect(await t.confirm()).toMatchObject({ outcome: "registrado" });
    expect(t.payments[1]).toMatchObject({ kind: "diferencia", amount: 348, operation_number: "193119532", paid_at: "2026-12-22T15:58:12.000Z" });
  });

  it("registra lo que se PAGÓ, no lo que pedimos", async () => {
    // Si entró otra cifra, lo que consta tiene que ser la que entró. Dar por
    // cobrado el importe pedido es no enterarse nunca de una diferencia.
    const t = setup({ status: statusPagado({ amount: 20, paymentData: { date: null, media: "Yape", amount: 18.5 } }) });
    await t.confirm();
    expect(t.payments[0]).toMatchObject({ amount: 18.5, paid_at: null });
  });

  it("uno que Kapta dejó de ofrecer y se pagó igual, también entra", async () => {
    const t = setup({ link: link({ status: "anulado" }) });
    expect((await t.confirm()).outcome).toBe("registrado");
    expect(t.theLink().status).toBe("pagado");
  });
});

describe("cuando alguien ya subió la constancia de Flow a mano", () => {
  const cargado = (over: FlowRow = {}): FlowRow => ({
    id: "pago-mano",
    order_id: "order-1",
    kind: "diferencia",
    amount: 20,
    operation_number: "181182854",
    validation_status: "validado",
    vision: {},
    ...over,
  });

  it("validada: el link queda atado a ese pago y no se anuncia como nuevo", async () => {
    // #KP202367 y tres más: pagadas por Flow y cargadas a mano. «registrado»
    // mandaría otra vez la clave.
    const t = setup({ payments: [cargado()] });
    expect(await t.confirm()).toMatchObject({ outcome: "duplicado", paymentId: "pago-mano" });
    expect(t.payments).toHaveLength(1);
    expect(h.apply).not.toHaveBeenCalled();
    expect(t.theLink()).toMatchObject({ status: "pagado", payment_id: "pago-mano", register_error: null });
  });

  it("sin validar: la valida la pasarela", async () => {
    const t = setup({ payments: [cargado({ validation_status: "pendiente_revision" })] });
    expect(await t.confirm()).toMatchObject({ outcome: "registrado", paymentId: "pago-mano" });
    expect(t.payments).toHaveLength(1);
    expect(t.payments[0]!.validation_status).toBe("validado");
  });

  it("con un monto mayor que lo que entró: no se valida", async () => {
    const t = setup({ payments: [cargado({ validation_status: "pendiente_revision", amount: 200 })] });
    expect((await t.confirm()).outcome).toBe("sin_registrar");
    expect(h.apply).not.toHaveBeenCalled();
    expect(t.theLink()).toMatchObject({ payment_id: "pago-mano" });
    expect(String(t.theLink().register_error)).toMatch(/S\/ 200\.00/);
  });

  it("observada: decide la persona", async () => {
    const t = setup({ payments: [cargado({ validation_status: "revision_admin" })] });
    expect((await t.confirm()).outcome).toBe("sin_registrar");
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("en OTRO pedido: no se mueve ni se duplica", async () => {
    const t = setup({ payments: [cargado({ order_id: "order-9" })] });
    expect((await t.confirm()).outcome).toBe("sin_registrar");
    expect(t.payments).toHaveLength(1);
    expect(t.theLink().payment_id).toBeNull();
    expect(String(t.theLink().register_error)).toMatch(/otro pedido/);
  });
});

describe("cuando el pago no se puede registrar", () => {
  it("el dinero queda MARCADO en el link y en el pedido, una sola vez", async () => {
    // Un solo adelanto vivo por pedido: si alguien subió un Yape mientras
    // tanto, el insert falla. El pago existe.
    const t = setup();
    t.db.fail("order_payments", "insert", {
      code: "23505",
      message: 'duplicate key value violates unique constraint "order_payments_initial_payment_uniq"',
    });
    const res = await t.confirm();
    expect(res.outcome).toBe("sin_registrar");
    expect(res.paymentId).toBeUndefined();
    // Pagado, sí: Flow lo confirmó. Pero con el motivo escrito al lado.
    expect(t.theLink()).toMatchObject({ status: "pagado", payment_id: null });
    expect(String(t.theLink().register_error)).toMatch(/order_payments_initial_payment_uniq/);
    expect(t.events()).toEqual([expect.objectContaining({ order_id: "order-1", kind: "flow_payment_held", source: "flow" })]);

    await t.confirm();
    expect(t.events()).toHaveLength(1);
    expect(t.getStatus).toHaveBeenCalledTimes(1);
  });

  it("un fallo pasajero de la base LANZA y se reintenta: no se da por imposible", async () => {
    const t = setup();
    t.db.fail("order_payments", "insert", { message: "connection reset" });
    await expect(t.confirm()).rejects.toThrow(/No se pudo registrar el pago de Flow/);
    expect(t.theLink()).toMatchObject({ register_error: null, payment_id: null });
    expect((await t.confirm()).outcome).toBe("registrado");
  });

  it("el pedido ya estaba pagado completo: no se suma dos veces", async () => {
    // La misma compra cargada con el nº de la tarjeta, o un pago doble.
    const t = setup({
      total: 120,
      payments: [
        { id: "a", order_id: "order-1", kind: "adelanto", amount: 30, validation_status: "validado", operation_number: "111" },
        { id: "b", order_id: "order-1", kind: "diferencia", amount: 90, validation_status: "validado", operation_number: "222" },
      ],
    });
    expect((await t.confirm()).outcome).toBe("sin_registrar");
    expect(t.payments).toHaveLength(2);
    expect(String(t.theLink().register_error)).toMatch(/ya estaba pagado completo/);
  });

  it("sin nº de orden no hay candado contra el doble registro: no se escribe", async () => {
    const t = setup({ link: link({ flow_order: null }), status: statusPagado({ flowOrder: 0 }) });
    expect((await t.confirm()).outcome).toBe("sin_registrar");
    expect(t.payments).toEqual([]);
  });
});

describe("paidAmountOf", () => {
  it("prefiere el monto pagado sobre el de la orden", () => {
    expect(paidAmountOf(statusPagado({ amount: 20, paymentData: { amount: 18.5 } }))).toBe(18.5);
  });

  it("cae al de la orden si Flow no detalla el pago", () => {
    expect(paidAmountOf(statusPagado({ amount: 20, paymentData: null }))).toBe(20);
  });

  it("lee el texto de Flow, y nada que no sea un monto claro", () => {
    expect(paidAmountOf(statusPagado({ amount: "268", paymentData: { amount: "248.20" } }))).toBe(248.2);
    for (const raro of ["", "1,234.50", "S/ 20", "NaN", "-5"]) {
      expect(paidAmountOf(statusPagado({ amount: raro, paymentData: { amount: raro } })), raro).toBeNull();
    }
  });

  it("devuelve null antes que un número inventado", () => {
    expect(
      paidAmountOf(statusPagado({ amount: undefined as never, paymentData: null })),
    ).toBeNull();
  });
});

describe("describeFlowPayment", () => {
  it("dice de dónde salió el cobro, el medio y el pagador", () => {
    const texto = describeFlowPayment(statusPagado());
    expect(texto).toContain("181182854");
    expect(texto).toContain("Yape");
    expect(texto).toContain("cliente@correo.pe");
  });

  it("no inventa campos que Flow no mandó", () => {
    const texto = describeFlowPayment(
      statusPagado({ payer: "", paymentData: { media: null } }),
    );
    expect(texto).toBe("Cobrado por Flow (orden 181182854)");
  });
});
