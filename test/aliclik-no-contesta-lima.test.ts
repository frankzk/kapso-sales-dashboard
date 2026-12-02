// En Lima, la no entrega de Aliclik que vuelve libera el pedido (owner, 02-12-2026: «Aplícalo solo a Lima»).
//
// #KP143496: Aliclik reportó `NOT_RESPOND · STORE_CENTRAL` el 01-12 y la guía seguía `pendiente`; el pedido seguía
// «En tránsito» y Repro Lima respondía «La guía de Aliclik sigue viva: la trabaja ese courier». En Provincia sigue
// esperando a que Aliclik anule la guía.
//
// #KP208679: GF Courier reportó la visita fallida (`INCIDENT:ORDER_DROPPED`) y «Vincular una guía ya creada en
// Aliclik» respondía «Este pedido ya tiene una guía activa». Vincular usa ahora la salida activa del 23-11-2026.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aliclikNoEntregaVuelveLima,
  guideFailedAfterDispatch,
  guideFailedAfterDispatchLima,
  guideFailedAt,
  recoveryActive,
  recoveryOutcome,
  recoveryWindow,
} from "@/lib/reproprovincia";
import { resolveOrderState, type GuideSnapshot, type OrderSnapshot } from "@/lib/order-status";
import { resolveMacroStage, type MacroGuideSnapshot, type MacroOrderSnapshot } from "@/lib/order-macro-stage";
import { isRetryAdmission, lastFailedOutput, outputsBlockingRetry, reprogramBlockReason } from "@/lib/gf-retry";
import { otherLiveCourierOf } from "@/lib/repro-box-action";
import { reproEpisode } from "@/lib/repro-lima";
import { salidaQueFrenaVincular } from "@/lib/aliclik-output-policy";

const NOW = "2026-12-02T01:00:00.000Z";
const hace = (dias: number) => new Date(Date.parse(NOW) - dias * 86_400_000).toISOString();
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

/** La guía de #KP143496 como la deja el barrido de Aliclik: AUTOECOM, salió el 01-11. */
function aliclik(over: Partial<GuideSnapshot> = {}): GuideSnapshot {
  return {
    id: "a1",
    courier: "aliclik",
    guide_code: "AUR5X930306986725",
    delivery_status: "pendiente",
    attempts: 0,
    assigned_at: hace(40),
    dispatched_at: hace(31),
    out_for_delivery_at: null,
    rescheduled_at: null,
    closed_at: null,
    returned_at: null,
    pickup_state: null,
    agency_branch: null,
    agency_arrived_at: null,
    agency_expires_at: null,
    reported_status: "NOT_RESPOND · STORE_CENTRAL · CONFIRMED",
    created_at: hace(40),
    updated_at: hace(0),
    ...over,
  };
}

function pedido(): OrderSnapshot {
  return { created_at: hace(40), cancelled_at: null, financial_status: "pending", shipping_mode: "cod" };
}

function macroGuia(g: GuideSnapshot): MacroGuideSnapshot {
  return {
    id: g.id,
    courier: g.courier,
    delivery_status: g.delivery_status,
    attempts: g.attempts,
    assigned_at: g.assigned_at,
    dispatched_at: g.dispatched_at,
    out_for_delivery_at: g.out_for_delivery_at,
    rescheduled_at: g.rescheduled_at,
    returned_at: g.returned_at,
    pickup_state: g.pickup_state,
    preparation_state: "listo_despacho",
    custody_state: g.returned_at ? "devuelto" : "courier",
    reported_status: g.reported_status,
    closed_at: g.closed_at,
    updated_at: g.updated_at,
  };
}

const ordenLima = (): MacroOrderSnapshot => ({
  created_at: hace(40),
  confirmation_activation_date: "2026-06-01",
  cancelled_at: null,
  financial_status: "pending",
  shipping_mode: "cod",
  coverage: "lima",
  region: "Lima (provincia)",
  province: "Lima",
  district: "Ate",
});

/** De punta a punta, como el Master: la misma operación para el estado y la macroetapa. */
function resolver(guides: GuideSnapshot[], recoveryOperation: string, order: MacroOrderSnapshot = ordenLima()) {
  const legacy = resolveOrderState({ order: pedido(), guides, events: [], override: null, now: NOW, recoveryWindowDays: 21, recoveryOperation });
  const macro = resolveMacroStage({
    order,
    guides: guides.map(macroGuia),
    events: [],
    legacy: { general: legacy.general, operational: legacy.operational, since: legacy.since },
    paymentState: "sin_pago",
    recoveryWindowDays: 21,
    recoveryOperation,
    now: NOW,
  });
  return { legacy, macro };
}

describe("la regla: no entrega de Aliclik que vuelve, solo en Lima", () => {
  it("no contestó, cancelado o anulado, con el paquete de vuelta o en su almacén central", () => {
    for (const status of ["NOT_RESPOND", "CANCEL", "ANNULLED"]) {
      for (const dispatch of ["TO_RETURN", "STORE_CENTRAL"]) {
        expect(aliclikNoEntregaVuelveLima(aliclik({ reported_status: `${status} · ${dispatch} · CONFIRMED` }), "lima"), `${status} · ${dispatch}`).toBe(true);
      }
    }
    expect(aliclikNoEntregaVuelveLima(aliclik({ delivery_status: "en_ruta" }), "lima")).toBe(true);
  });

  it("no fuera de Lima, ni sin operación: Provincia sigue esperando la anulación", () => {
    for (const operation of ["provincia_cod", "agencia", "desconocida", "", null, undefined]) {
      expect(aliclikNoEntregaVuelveLima(aliclik(), operation), String(operation)).toBe(false);
    }
    expect(guideFailedAfterDispatch(aliclik())).toBe(false);
    expect(guideFailedAfterDispatch(aliclik(), "provincia_cod")).toBe(false);
    expect(guideFailedAfterDispatch(aliclik(), "lima")).toBe(true);
    expect(guideFailedAfterDispatchLima(aliclik())).toBe(true);
  });

  it("no lo que todavía puede entregarse, ni otra cosa que una guía viva de Aliclik", () => {
    // Con el motorizado: puede volver a intentarlo.
    expect(aliclikNoEntregaVuelveLima(aliclik({ reported_status: "NOT_RESPOND · PICKED · CONFIRMED" }), "lima")).toBe(false);
    expect(aliclikNoEntregaVuelveLima(aliclik({ reported_status: "RESCHEDULED · STORE_CENTRAL · CONFIRMED" }), "lima")).toBe(false);
    expect(aliclikNoEntregaVuelveLima(aliclik({ reported_status: "PENDING_DELIVERY · TO_RETURN · CONFIRMED" }), "lima")).toBe(false);
    // Anulada ya la cubre la regla de siempre; entregada no es un fallo.
    expect(aliclikNoEntregaVuelveLima(aliclik({ delivery_status: "anulado" }), "lima")).toBe(false);
    expect(aliclikNoEntregaVuelveLima(aliclik({ delivery_status: "entregado" }), "lima")).toBe(false);
    expect(aliclikNoEntregaVuelveLima(aliclik({ courier: "tanders" }), "lima")).toBe(false);
  });
});

describe("#KP143496: el pedido pasa a «Por reprogramar Lima»", () => {
  it("en Lima, En curso · Por reprogramar Lima y Grupo GF lo puede tomar", () => {
    const guide = aliclik();
    const { legacy, macro } = resolver([guide], "lima");
    expect(legacy.general).toBe("en_proceso");
    expect(legacy.operational).toBe("pendiente_nuevo_courier");
    expect(macro.stage).toBe("en_curso");
    expect(macro.substage).toBe("por_reprogramar_lima");
    expect(isRetryAdmission(macro.stage, macro.substage, legacy.operational)).toBe(true);
  });

  it("con la misma guía, un pedido de Provincia sigue esperando a que Aliclik anule", () => {
    const { legacy, macro } = resolver([aliclik()], "provincia_cod", { ...ordenLima(), coverage: "provincia_cod", region: "Arequipa", province: "Arequipa", district: "Cayma" });
    expect(legacy.operational).not.toBe("pendiente_nuevo_courier");
    expect(macro.substage).not.toBe("gestion_reproprovincia");
  });

  it("la ventana de 21 días no vence mientras Aliclik no cierre la guía (salió hace 31 días)", () => {
    const w = recoveryWindow([aliclik()], [], NOW, 21, "lima");
    expect(w?.expired).toBe(false);
    expect(w?.closedAt).toBe(hace(31));
    expect(guideFailedAt(aliclik(), "lima")).toBe(hace(31));
    expect(recoveryActive([aliclik()], [], NOW, 21, "lima")).not.toBeNull();
    expect(recoveryOutcome([aliclik()], [], NOW, 21, "lima")).toBe("activa");
    // Sin operación (el agente de voz), como antes.
    expect(recoveryActive([aliclik()], [], NOW, 21)).toBeNull();
    // Cuando Aliclik la anula, la ventana corre desde su cierre, como siempre.
    const anulada = aliclik({ delivery_status: "anulado", closed_at: hace(1) });
    expect(recoveryWindow([anulada], [], NOW, 21, "lima")?.closedAt).toBe(hace(1));
  });

  it("no es un rechazo en la puerta: el reenvío sigue el camino del «no contesta»", () => {
    expect(recoveryWindow([aliclik()], [], NOW, 21, "lima")?.doorRejection).toBe(false);
  });

  it("otra salida viva apaga la recuperación, y una entrega la termina", () => {
    const gf = aliclik({ id: "g2", courier: "propio", reported_status: null, dispatched_at: null });
    expect(recoveryActive([aliclik(), gf], [], NOW, 21, "lima")).toBeNull();
    expect(recoveryActive([aliclik({ delivery_status: "entregado", reported_status: "DELIVERED · PICKED · CONFIRMED" })], [], NOW, 21, "lima")).toBeNull();
  });
});

describe("Repro Lima ya no la tiene por viva", () => {
  const output = { ...aliclik(), custody_state: "courier", output_number: 1 };

  it("deja acordar otro courier: no es «otra salida viva»", () => {
    expect(outputsBlockingRetry([output])).toEqual([]);
    expect(otherLiveCourierOf([output])).toBeNull();
    expect(reprogramBlockReason([output])).not.toBe("otra_salida_viva");
  });

  it("es la salida que falló: la caja vuelve con Aliclik", () => {
    expect(lastFailedOutput([output])).toEqual({ courier: "aliclik", returned: false });
    expect(reproEpisode({ orderId: "o1", outputs: [output], failedStops: [] }).key).toBe("s:-|o:a1");
  });

  it("con el paquete todavía en el motorizado sigue siendo la salida que trabaja Aliclik", () => {
    const picked = { ...output, reported_status: "NOT_RESPOND · PICKED · CONFIRMED" };
    expect(otherLiveCourierOf([picked])).toBe("aliclik");
  });
});

describe("#KP208679: vincular una guía de Aliclik ya creada usa la salida activa", () => {
  const TODAY = "2026-12-01";
  const gf = {
    courier: "gf_courier",
    guide_code: "KENKU-KP208679",
    output_code: "KP208679-S01",
    delivery_status: "pendiente",
    custody_state: "courier",
    reported_status: "INCIDENT:ORDER_DROPPED",
    dispatched_at: "2026-11-24T17:42:19.765Z",
    next_followup_at: null,
    returned_at: null,
    swayp_state: null,
    last_courier_change_at: "2026-11-24T21:16:53.724Z",
  };

  it("la guía GF con la visita fallida no frena el vínculo", () => {
    expect(salidaQueFrenaVincular([gf], TODAY)).toBeNull();
  });

  it("frena una salida todavía activa: reprogramada por GF o por preparar", () => {
    expect(salidaQueFrenaVincular([{ ...gf, reported_status: "INCIDENT:RESCHEDULE_REQUESTED" }], TODAY)).not.toBeNull();
    const porPreparar = { ...gf, custody_state: "empresa", reported_status: null, dispatched_at: null, last_courier_change_at: null };
    expect(salidaQueFrenaVincular([porPreparar], TODAY)?.guide_code).toBe("KENKU-KP208679");
  });

  it("frena una entrega; no frena la anulada ni la Swayp que vuelve", () => {
    expect(salidaQueFrenaVincular([{ ...gf, delivery_status: "entregado" }], TODAY)).not.toBeNull();
    expect(salidaQueFrenaVincular([{ ...gf, delivery_status: "anulado" }], TODAY)).toBeNull();
    expect(salidaQueFrenaVincular([{ ...gf, courier: "fenix", reported_status: null, swayp_state: 8 }], TODAY)).toBeNull();
  });

  it("la acción lee las columnas de la salida activa y el último reporte del courier", () => {
    const action = read("app/dashboard/pedidos/aliclik-actions.ts");
    expect(action).toContain("salidaQueFrenaVincular(await withLastCourierChange(admin, orderId, others))");
    expect(action).toContain("${SALIDA_ACTIVA_COLUMNS}");
  });
});

describe("el Master, Envíos y el MOM", () => {
  it("el Master pasa la misma operación al estado y a la macroetapa", () => {
    const master = read("lib/order-master.ts").replace(/\s+/g, " ");
    expect(master).toContain("const recoveryOperation = classifyOperation(");
    // El estado (`resolveOrderState`) y la macroetapa (`resolveMacroStage`).
    expect(master).toContain("recoveryWindowDays: recoveryDays, recoveryOperation, });");
    expect(master).toContain("recoveryWindowDays: recoveryDays, recoveryOperation, now, };");
  });

  it("Envíos usa la operación de la fila del Master", () => {
    const access = read("lib/shipments-access.ts");
    expect(access).toContain("recoveryOutcome(guides, events, nowIso, windowDays, operation)");
    expect(access).toContain("recoveryWindow(guides, events, nowIso, windowDays, operation)");
  });

  it("el MOM documenta las dos reglas", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    expect(mom).toContain("En Lima, «no contestó» y «cancelado» que vuelven también entran sin esperar la anulación");
    expect(mom).toContain("`aliclikNoEntregaVuelveLima`");
    expect(mom).toContain("Vincular una guía ya creada en Aliclik usa la misma regla");
    expect(mom).toContain("`salidaQueFrenaVincular`");
  });
});
