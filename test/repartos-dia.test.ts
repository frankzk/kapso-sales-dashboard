// «Repartos del día» (MOM §17.1.2, 10-12-2026): qué salió un día y en qué
// quedó, y lo que se registró ese día, por cobertura y courier.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildRepartosDia,
  isRepartoDay,
  limaDayOf,
  repartoDayBounds,
  repartoAttemptReason,
  repartoDayEvent,
  repartoDays,
  repartoLeft,
  repartoNovelty,
  repartoOutcome,
  repartoRate,
  shiftRepartoDay,
  type RepartoOrder,
  type RepartoShipment,
} from "@/lib/repartos-dia";
import { stopChainReason } from "@/lib/lima-retry-chain";
import { REPARTO_OUTCOME_SHADE } from "@/components/palette";

const DAY = "2026-12-09";

function ship(over: Partial<RepartoShipment> & { id: string }): RepartoShipment {
  return {
    orderId: `o-${over.id}`,
    courier: "gf_courier",
    deliveryStatus: "en_ruta",
    reportedStatus: null,
    aliclikSubStatus: null,
    swaypState: null,
    pickupState: null,
    custodyState: "courier",
    outputCode: `KP${over.id}-S01`,
    guideCode: null,
    dispatchedAt: "2026-12-09T14:00:00Z",
    custodyTransferredAt: null,
    readyAt: "2026-12-09T13:00:00Z",
    createdAt: "2026-12-09T12:00:00Z",
    closedAt: null,
    returnedAt: null,
    lastReportAt: null,
    ...over,
  };
}

function order(id: string, coverage: string, over: Partial<RepartoOrder> = {}): [string, RepartoOrder] {
  return [`o-${id}`, { orderId: `o-${id}`, orderName: `#KP${id}`, customerName: "Clienta de prueba", coverage, district: "La Victoria", province: "Lima", ...over }];
}

describe("días de Lima", () => {
  it("el día de un instante es el de Lima (UTC−5)", () => {
    expect(limaDayOf("2026-12-10T04:59:59Z")).toBe("2026-12-09");
    expect(limaDayOf("2026-12-10T05:00:00Z")).toBe("2026-12-10");
    expect(limaDayOf(null)).toBeNull();
  });

  it("los límites del día van en UTC y el siguiente cruza el mes", () => {
    expect(repartoDayBounds(DAY)).toEqual({ startIso: "2026-12-09T05:00:00.000Z", endIso: "2026-12-10T05:00:00.000Z" });
    expect(shiftRepartoDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(isRepartoDay("2026-02-30")).toBe(false);
    expect(isRepartoDay("2026-12-09")).toBe(true);
  });
});

describe("¿salió de verdad? (repartoLeft)", () => {
  it("09-12-2026: la guía de GF Courier armada que sigue en la empresa no salió", () => {
    expect(repartoLeft(ship({ id: "1", dispatchedAt: null, custodyState: "empresa", deliveryStatus: "pendiente" }))).toBe(false);
    // …ni la anulada sin salir (328 en el mes).
    expect(repartoLeft(ship({ id: "2", dispatchedAt: null, custodyState: "empresa", deliveryStatus: "anulado" }))).toBe(false);
  });

  it("salió: con su despacho, con la caja fuera de la empresa, entregada o devuelta", () => {
    expect(repartoLeft(ship({ id: "1" }))).toBe(true);
    expect(repartoLeft(ship({ id: "2", dispatchedAt: null, custodyState: "courier" }))).toBe(true);
    expect(repartoLeft(ship({ id: "3", dispatchedAt: null, custodyState: "empresa", deliveryStatus: "entregado" }))).toBe(true);
    expect(repartoLeft(ship({ id: "4", dispatchedAt: null, custodyState: "empresa", returnedAt: "2026-12-09T20:00:00Z" }))).toBe(true);
  });

  it("Aliclik exige su despacho; Shalom y Olva salen al crear la guía (MOM §17.1.1)", () => {
    expect(repartoLeft(ship({ id: "1", courier: "aliclik", dispatchedAt: null, custodyState: "courier" }))).toBe(false);
    expect(repartoLeft(ship({ id: "2", courier: "shalom", dispatchedAt: null, custodyState: "empresa" }))).toBe(true);
  });
});

describe("en qué quedó cada salida (repartoOutcome)", () => {
  it("entregada, devuelta y cerrada sin entrega, en ese orden", () => {
    expect(repartoOutcome(ship({ id: "1", deliveryStatus: "entregado" })).outcome).toBe("entregado");
    expect(repartoOutcome(ship({ id: "2", deliveryStatus: "anulado", returnedAt: "2026-12-09T20:00:00Z" })).outcome).toBe("devuelto");
    expect(repartoOutcome(ship({ id: "3", deliveryStatus: "anulado", custodyState: "retorno" })).outcome).toBe("devuelto");
    expect(repartoOutcome(ship({ id: "4", deliveryStatus: "anulado" })).outcome).toBe("anulado");
  });

  it("la novedad de GF Courier en palabras (`gfCourierChainReason`)", () => {
    expect(repartoOutcome(ship({ id: "1", deliveryStatus: "pendiente", reportedStatus: "INCIDENT:NO_ANSWER" }))).toEqual({ outcome: "novedad", reason: "No contesta" });
    expect(repartoNovelty(ship({ id: "2", reportedStatus: "INCIDENT:ORDER_DROPPED" }))).toBe("Se cayó el pedido");
    expect(repartoNovelty(ship({ id: "3", reportedStatus: "REFUSED" }))).toBe("Rechazó el pedido");
    // Duplicado o anulado por la tienda no es una visita a la puerta.
    expect(repartoNovelty(ship({ id: "4", reportedStatus: "INCIDENT:DUPLICATE" }))).toBeNull();
  });

  it("Aliclik por su estado o su sub estado; Swayp por su estado 6", () => {
    expect(repartoNovelty(ship({ id: "1", courier: "aliclik", reportedStatus: "NOT_RESPOND · x · y" }))).toBe("No contesta");
    expect(repartoNovelty(ship({ id: "2", courier: "aliclik", reportedStatus: "PICKED · x" }))).toBeNull();
    expect(repartoNovelty(ship({ id: "3", courier: "aliclik", reportedStatus: "CANCEL", aliclikSubStatus: "FUERA DE COBERTURA" }))).toBe("Dirección errada");
    expect(repartoNovelty(ship({ id: "4", courier: "fenix", swaypState: 6, reportedStatus: "Swayp · Cliente no contesta (12)" }))).toBe("Cliente no contesta");
    expect(repartoOutcome(ship({ id: "5", courier: "fenix", swaypState: 8 })).outcome).toBe("devuelto");
  });

  it("Agencia: la que espera a la clienta está «En agencia»; lo demás, en camino", () => {
    expect(repartoOutcome(ship({ id: "1", courier: "shalom", deliveryStatus: "pendiente", pickupState: "disponible_para_recojo" })).outcome).toBe("en_agencia");
    expect(repartoOutcome(ship({ id: "2", courier: "shalom", deliveryStatus: "pendiente", pickupState: "en_transito" })).outcome).toBe("en_ruta");
  });
});

describe("Aliclik: el día de entrega y los reprogramados (owner, 11-12-2026)", () => {
  // #KP209625 · AUR5X257317623633: Aliclik la recogió el 09/12; ese día a las
  // 19:15 «no contesta», el 10/12 «reprogramado» al 17/12, y el 11/12 su estado
  // volvió a PENDING_DELIVERY. El tablero la tenía «en camino».
  const kp209625 = ship({
    id: "1",
    courier: "aliclik",
    deliveryStatus: "en_ruta",
    reportedStatus: "PENDING_DELIVERY · IN_AGENCY · CONFIRMED",
    dispatchedAt: "2026-12-10T02:00:01Z",
    attempts: [
      { at: "2026-12-10T00:15:27Z", kind: "intento_de_entrega", note: "Aliclik: pendiente · NOT_RESPOND · PICKED · CONFIRMED." },
      { at: "2026-12-10T18:27:57Z", kind: "reprogramado", note: "Aliclik: en_ruta · RESCHEDULED · PICKED · CONFIRMED." },
    ],
    scheduledOn: "2026-12-17",
  });

  it("un reprogramado que volvió a PENDING_DELIVERY no está «en camino»: con novedad y a qué día", () => {
    expect(repartoOutcome(kp209625)).toEqual({ outcome: "novedad", reason: "Reprogramado al 17/12" });
  });

  it("sus días de reparto son los de sus intentos y el de entrega que le tiene Aliclik, no el de recojo", () => {
    expect(repartoDays(kp209625)).toEqual(["2026-12-09", "2026-12-10", "2026-12-17"]);
    // Provincia: recogida el 08/12, Aliclik la entrega el 11/12 y no hay intento todavía.
    const provincia = ship({ id: "2", courier: "aliclik", dispatchedAt: "2026-12-08T15:00:00Z", scheduledOn: "2026-12-11" });
    expect(repartoDays(provincia)).toEqual(["2026-12-11"]);
    // Sin intentos ni fecha de Aliclik: su salida.
    expect(repartoDays(ship({ id: "3", courier: "aliclik", dispatchedAt: "2026-12-08T15:00:00Z" }))).toEqual(["2026-12-08"]);
    // Entregada: el día de su entrega, aunque la fecha programada fuera otra.
    const delivered = ship({
      id: "4",
      courier: "aliclik",
      deliveryStatus: "entregado",
      dispatchedAt: "2026-12-07T15:00:00Z",
      closedAt: "2026-12-11T10:00:00Z",
      attempts: [{ at: "2026-12-09T20:00:00Z", kind: "entregado", note: "Aliclik: entregado · DELIVERED · PICKED · CONFIRMED." }],
      scheduledOn: "2026-12-09",
    });
    expect(repartoDays(delivered)).toEqual(["2026-12-09"]);
    // …y en «Movimientos» cuenta el día en que el courier dijo «entregado», no el `closed_at` que se corre.
    expect(repartoDayEvent(delivered, "2026-12-09")?.outcome).toBe("entregado");
    expect(repartoDayEvent(delivered, "2026-12-11")).toBeNull();
  });

  it("GF Courier y los demás: el día de su salida", () => {
    expect(repartoDays(ship({ id: "1", attempts: [{ at: "2026-12-10T20:00:00Z", kind: "intento_de_entrega", note: null }] }))).toEqual(["2026-12-09"]);
  });

  it("la novedad del día sale del historial: el «no contesta» del 09/12 aunque hoy diga otra cosa", () => {
    expect(repartoDayEvent(kp209625, "2026-12-09")).toEqual({ outcome: "novedad", at: "2026-12-10T00:15:27Z", reason: "No contesta" });
    expect(repartoDayEvent(kp209625, "2026-12-10")?.reason).toBe("Reprogramado al 17/12");
  });

  it("el motivo de un intento, en palabras", () => {
    expect(repartoAttemptReason({ at: "2026-12-09T20:00:00Z", kind: "intento_de_entrega", note: "Aliclik: pendiente · REFUSED · PICKED · CONFIRMED." }, {})).toBe("Rechazó el pedido");
    expect(repartoAttemptReason({ at: "2026-12-09T20:00:00Z", kind: "intento_de_entrega", note: "GF Courier: anulado · Novedad." }, {})).toBe("Visita fallida");
    expect(repartoAttemptReason({ at: "2026-12-09T20:00:00Z", kind: "reprogramado", note: null }, {})).toBe("Reprogramado");
  });

  it("en el tablero, el día 09/12 la incluye aunque su salida diga 10/12", () => {
    const board = buildRepartosDia({ day: "2026-12-09", today: "2026-12-11", cohort: [kp209625], events: [kp209625], orders: new Map() });
    expect(board.salieron.rows).toHaveLength(1);
    expect(board.salieron.rows[0]).toMatchObject({ outcome: "novedad", reason: "Reprogramado al 17/12", at: "2026-12-10T00:15:27Z" });
    expect(board.movimientos.rows[0]).toMatchObject({ outcome: "novedad", reason: "No contesta" });
  });
});

describe("lo registrado ese día (repartoDayEvent)", () => {
  it("una entrega cerrada ese día, aunque saliera en septiembre", () => {
    const tanders = ship({ id: "1", courier: "tanders", deliveryStatus: "entregado", dispatchedAt: "2026-09-08T15:00:00Z", closedAt: "2026-12-09T06:00:00Z" });
    expect(repartoDayEvent(tanders, DAY)).toEqual({ outcome: "entregado", at: "2026-12-09T06:00:00Z", reason: null });
  });

  it("Tanders y Shalom no escriben `closed_at`: cuenta la entrega del pedido con ese courier", () => {
    const tanders = ship({ id: "1", courier: "tanders", deliveryStatus: "entregado", dispatchedAt: "2026-09-08T15:00:00Z", closedAt: null });
    expect(repartoDayEvent(tanders, DAY, { deliveredAt: "2026-12-09T06:00:00Z", deliveredCourier: "tanders" })).toEqual({
      outcome: "entregado",
      at: "2026-12-09T06:00:00Z",
      reason: null,
    });
    // La entrega del pedido fue con otro courier: no es de esta salida.
    expect(repartoDayEvent(tanders, DAY, { deliveredAt: "2026-12-09T06:00:00Z", deliveredCourier: "aliclik" })).toBeNull();
  });

  it("una guía anulada ese día sin haber salido no es un movimiento", () => {
    const armed = ship({ id: "1", deliveryStatus: "anulado", dispatchedAt: null, custodyState: "empresa", closedAt: "2026-12-09T18:00:00Z" });
    expect(repartoDayEvent(armed, DAY)).toBeNull();
    const left = ship({ id: "2", deliveryStatus: "anulado", closedAt: "2026-12-09T18:00:00Z" });
    expect(repartoDayEvent(left, DAY)?.outcome).toBe("anulado");
  });

  it("la novedad cuenta el día de su último reporte; la devolución, el de su sello", () => {
    expect(repartoDayEvent(ship({ id: "1", deliveryStatus: "pendiente", reportedStatus: "INCIDENT:CUSTOMER_ABSENT", lastReportAt: "2026-12-09T22:00:00Z" }), DAY)?.reason).toBe("No estaba");
    expect(repartoDayEvent(ship({ id: "2", deliveryStatus: "pendiente", reportedStatus: "INCIDENT:CUSTOMER_ABSENT", lastReportAt: "2026-12-08T22:00:00Z" }), DAY)).toBeNull();
    expect(repartoDayEvent(ship({ id: "3", deliveryStatus: "anulado", returnedAt: "2026-12-09T16:00:00Z", closedAt: "2026-12-07T16:00:00Z" }), DAY)?.outcome).toBe("devuelto");
  });
});

describe("el tablero (buildRepartosDia)", () => {
  const orders = new Map<string, RepartoOrder>([
    order("1", "lima"),
    order("2", "lima"),
    order("3", "provincia_cod", { district: null, province: "Arequipa" }),
    order("4", "agencia"),
    order("5", "lima"),
    order("6", "lima"),
    order("7", "lima"),
    order("8", "lima"),
  ]);
  const cohort = [
    ship({ id: "1", deliveryStatus: "entregado", closedAt: "2026-12-09T20:00:00Z" }),
    ship({ id: "2", deliveryStatus: "pendiente", reportedStatus: "INCIDENT:NO_ANSWER", lastReportAt: "2026-12-09T22:00:00Z" }),
    ship({ id: "3", courier: "aliclik" }),
    ship({ id: "4", courier: "shalom", deliveryStatus: "pendiente", dispatchedAt: null, pickupState: "disponible_para_recojo" }),
    // Armada ese día y todavía en la empresa: no salió.
    ship({ id: "5", deliveryStatus: "pendiente", dispatchedAt: null, custodyState: "empresa" }),
    // Por definir: no salió con nadie.
    ship({ id: "6", courier: "por_definir", dispatchedAt: null }),
    // Salió el día anterior: no es de este día.
    ship({ id: "7", dispatchedAt: "2026-12-08T14:00:00Z" }),
  ];
  const events = [
    cohort[0]!,
    cohort[1]!,
    ship({ id: "8", courier: "tanders", deliveryStatus: "entregado", dispatchedAt: "2026-09-08T15:00:00Z", closedAt: null }),
  ];
  orders.set("o-8", { ...orders.get("o-8")!, deliveredAt: "2026-12-09T06:00:00Z", deliveredCourier: "tanders" });
  const board = buildRepartosDia({ day: DAY, today: "2026-12-10", cohort, events, orders });

  it("«Salieron» cuenta lo que salió ese día con courier, y dice lo que se armó y no salió", () => {
    expect(board.salieron.rows.map((r) => r.id).sort()).toEqual(["1", "2", "3", "4"]);
    expect(board.salieron.notLeft).toBe(1);
    const total = board.salieron.bands[0]!;
    expect(total).toMatchObject({ coverage: "total", label: "Todo el Perú", total: 4 });
    expect(total.counts).toMatchObject({ entregado: 1, novedad: 1, en_ruta: 1, en_agencia: 1 });
  });

  it("Lima, Provincia y Agencia siempre están; cada courier dentro de su cobertura", () => {
    expect(board.salieron.bands.map((b) => b.coverage)).toEqual(["total", "lima", "provincia_cod", "agencia"]);
    expect(board.salieron.couriers.map((c) => `${c.coverage}:${c.label}:${c.total}`)).toEqual([
      "lima:GF Courier:2",
      "provincia_cod:Aliclik:1",
      "agencia:Shalom:1",
    ]);
    const provincia = board.salieron.rows.find((r) => r.id === "3")!;
    expect(provincia.place).toBe("Arequipa");
  });

  it("«Movimientos» suma la carga atrasada de Tanders y la dice", () => {
    expect(board.movimientos.bands[0]!.total).toBe(3);
    expect(board.movimientos.lateDeliveries).toBe(1);
    expect(board.movimientos.lateCouriers).toEqual(["Tanders"]);
    expect(board.movimientos.rows.find((r) => r.id === "8")).toMatchObject({ late: true, outcome: "entregado" });
    expect(board.movimientos.rows.find((r) => r.id === "1")).toMatchObject({ late: false });
  });
});

describe("la tasa (repartoRate)", () => {
  it("redondea al entero y nunca dice «0 %» de algo que hay", () => {
    expect(repartoRate(49, 348)).toBe("14 %");
    expect(repartoRate(1, 348)).toBe("<1 %");
    expect(repartoRate(0, 348)).toBe("0 %");
    expect(repartoRate(3, 0)).toBeNull();
  });
});

describe("piezas que no se tocan", () => {
  it("la nota de un reporte por el motorizado sigue fuera de la cadena (no es de este tablero)", () => {
    expect(stopChainReason("otro", "Llegó a oficina sin reporte · x")).toBe("llego_sin_reporte");
  });

  it("la paleta tiene un color por resultado, en el orden de la barra", () => {
    expect(Object.keys(REPARTO_OUTCOME_SHADE)).toEqual(["entregado", "en_agencia", "en_ruta", "novedad", "devuelto", "anulado"]);
  });

  it("lee con la sesión de quien mira (RLS) y la página pide el mismo acceso que «Entrega Lima»", () => {
    const access = readFileSync("lib/repartos-dia-access.ts", "utf8");
    expect(access).toContain('.is("closed_at", null)');
    // Los intentos del historial y la fecha de entrega de Aliclik (sus avisos).
    expect(access).toContain('from("aliclik_webhook_events")');
    expect(access).toContain('.eq("kind", "courier_status")');
    expect(access).toContain('import "server-only"');
    expect(access).toContain("createServerSupabase");
    expect(access).not.toContain("createAdminSupabase");
    const page = readFileSync("app/dashboard/pedidos/repartos/page.tsx", "utf8");
    expect(page).toContain("!role.isVendedoraOnly && !role.isRiderOnly");
    expect(page).toContain('permissions.can("repro_lima.manage")');
    const sidebar = readFileSync("components/sidebar.tsx", "utf8");
    expect(sidebar).toContain('href: "/dashboard/pedidos/repartos", label: "Repartos del día"');
  });
});
