// La guía de GF Courier que sale otra vez (owner, 10-12-2026, #KP209850): «esta salió hoy, pero da a entender en la
// línea como si la novedad fuese la del 5 de diciembre y no la de hoy». GF volvió a sacar la misma guía (S2) el 10/12,
// la clienta no contestó (visita 2) y la fila seguía con «sáb 05/12 · En ruta», «Trabado · 5 días» y «0 intentos».
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { LimaPendingOps, LimaPendingOrder } from "@/lib/repro-lima-pending";
import { agendaWindow, classifyLimaRow, courierRouteText, limaRouteDay } from "@/lib/repro-lima-blocks";
import { limaStuck } from "@/lib/lima-stuck";
import { courierVisitAttempts } from "@/lib/order-status";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
const TODAY = "2026-12-10";

const ops = (over: Partial<LimaPendingOps> = {}): LimaPendingOps => ({ liveCouriers: [], reportedStatus: null, courierDelivered: null, lastGfBox: null, ...over });
// #KP209850 en producción: En curso · En tránsito desde el 05/12 (la primera salida de S2), con la novedad de hoy.
const kp209850 = (over: Partial<LimaPendingOrder> = {}): LimaPendingOrder => ({
  orderId: "d7f2", storeId: "k", storeName: "Kenku", orderName: "#KP209850", customerName: "Olga", customerPhone: "51920028061",
  district: "Jesús María", orderTotal: 189, createdAt: "2026-11-29T18:12:00Z", macroSince: "2026-12-05T16:23:05Z",
  stage: "en_curso", substage: "en_transito", courier: "gf_courier", dispatchedAt: "2026-11-30T15:52:23Z", attempts: 3,
  management: { hasCall: true, lastCallAt: "2026-12-03T02:29:00Z", lastCallResult: "acuerdo", movedToLimaAt: null },
  hasPriorDispatch: true, lastDepartureAt: "2026-12-10T15:25:20Z", lastRouteAt: "2026-12-10T15:25:20Z",
  programmedFor: null, salesChannel: null, address: "Av. Cuba 926", reference: null, courierPickup: null, gf: null, scheduledOn: null,
  ops: ops({ liveCouriers: ["gf_courier"], reportedStatus: "INCIDENT:NO_ANSWER", gfGuide: "KENKU-KP209850-S2", custody: "courier" }),
  ...over,
});
// Lo que dejó la API de GF en `order_events` (sin `shipment_id`: la guía la identifica).
const status = (guide: string, previous: string, next: string, operational: string) =>
  ({ kind: "courier_status", guide_code: guide, previous_status: previous, new_status: next, new_operational: operational });
const EVENTS = [
  status("KENKU-KP209850", "pendiente", "en_ruta", "en_ruta"), // 30/11
  status("KENKU-KP209850", "en_ruta", "pendiente", "intento_de_entrega"), // 30/11 No contesta (visita 1)
  status("KENKU-KP209850", "pendiente", "anulado", "anulado"), // 02/12 nuevo acuerdo
  status("KENKU-KP209850-S2", "pendiente", "pendiente", "preparado_sin_despachar"),
  status("KENKU-KP209850-S2", "pendiente", "en_ruta", "en_ruta"), // 05/12
  status("KENKU-KP209850-S2", "en_ruta", "pendiente", "intento_de_entrega"), // 05/12 No contesta · Buzón (visita 1)
  status("KENKU-KP209850-S2", "pendiente", "en_ruta", "en_ruta"), // 10/12, la misma guía otra vez
  status("KENKU-KP209850-S2", "en_ruta", "pendiente", "intento_de_entrega"), // 10/12 No contesta (visita 2)
];
const guide = (guide_code: string, delivery_status: string) => ({ id: guide_code, courier: "gf_courier", delivery_status, guide_code });

describe("GF Courier vuelve a sacar la misma guía (owner, 10-12-2026, #KP209850)", () => {
  it("cada vuelta de «en ruta» a un intento de entrega es una visita: 1 de la primera guía y 2 de S2", () => {
    expect(courierVisitAttempts(guide("KENKU-KP209850", "anulado"), EVENTS)).toBe(1);
    expect(courierVisitAttempts(guide("KENKU-KP209850-S2", "pendiente"), EVENTS)).toBe(2);
    // La entrega es otra visita; una incidencia que GF cambia sin salir a ruta no suma.
    expect(courierVisitAttempts(guide("G1", "entregado"), [status("G1", "pendiente", "en_ruta", "en_ruta"), status("G1", "en_ruta", "entregado", "entregado")])).toBe(1);
    expect(courierVisitAttempts(guide("G1", "pendiente"), [status("G1", "pendiente", "pendiente", "intento_de_entrega")])).toBe(0);
    // Sin guía o de otra guía, nada.
    expect(courierVisitAttempts({ id: "x", courier: "gf_courier", delivery_status: "pendiente" }, EVENTS)).toBe(0);
    expect(courierVisitAttempts(guide("OTRA", "pendiente"), EVENTS)).toBe(0);
  });

  it("el día de la ruta es el de la última salida que reportó el courier: «Hoy», con la novedad de esa ruta", () => {
    const row = kp209850();
    expect(limaRouteDay(row)).toBe("2026-12-10");
    // Sin esa salida, quedaba en la primera salida de S2: lo que veía el owner.
    expect(limaRouteDay(kp209850({ lastRouteAt: null }))).toBe("2026-12-05");
    const c = classifyLimaRow(row, undefined, TODAY, agendaWindow(TODAY));
    expect(c).toMatchObject({ step: "novedad", routeDay: "2026-12-10" });
    expect(courierRouteText(row, c, TODAY)).toEqual({ day: "Hoy", detail: "Novedad en la ruta", overdue: false });
    // Sin novedad, sigue «En ruta».
    const plain = kp209850({ ops: ops({ liveCouriers: ["gf_courier"], reportedStatus: "OUT_FOR_DELIVERY", gfGuide: "KENKU-KP209850-S2" }) });
    expect(courierRouteText(plain, { courier: "en_ruta", agendaDay: null, routeDay: null }, TODAY)?.detail).toBe("En ruta");
  });

  it("el reloj del trabado corre desde la última salida: la novedad de hoy no está trabada 5 días", () => {
    expect(limaStuck(kp209850(), TODAY)).toBeNull();
    expect(limaStuck(kp209850({ lastRouteAt: null }), TODAY)).toMatchObject({ reason: "novedad_con_clienta", daysStuck: 5, since: "2026-12-05" });
    // Con un día de reparto entero sin gestión (el vie 11/12), el sáb 12/12 sí: desde el 10/12.
    expect(limaStuck(kp209850(), "2026-12-11")).toBeNull();
    expect(limaStuck(kp209850(), "2026-12-12")).toMatchObject({ reason: "novedad_con_clienta", daysStuck: 2, since: "2026-12-10" });
    // Antes de salir no cambia nada: el reloj de preparación sigue con su subetapa.
    expect(limaStuck(kp209850({ stage: "preparacion", substage: "por_armar", lastRouteAt: "2026-12-10T15:25:20Z" }), TODAY)?.since).toBe("2026-12-05");
  });

  it("la lectura: 0381 da la última salida «en ruta» del courier y Repro Lima la usa", () => {
    const sql = read("db/migrations/0381_order_departures_courier_route.sql");
    expect(sql).toContain("returns table(order_id uuid, last_departure_at timestamptz, last_route_at timestamptz)");
    expect(sql).toMatch(/e\.kind = 'courier_status'\s+and e\.new_status = 'en_ruta'/);
    expect(sql).toContain("max(x.at) filter (where x.route) as last_route_at");
    expect(sql).toContain("grant execute on function public.gf_order_departures(uuid[]) to authenticated, service_role;");
    const access = read("lib/repro-lima-pending-access.ts");
    expect(access).toContain("if (orderStore.has(d.order_id) && d.last_route_at) routes.set(d.order_id, d.last_route_at);");
    expect(access).toContain("lastRouteAt: routes.get(row.order_id) ?? null,");
    // El Master lee la guía y el estado anterior de cada hecho para contar las visitas de GF Courier.
    expect(read("lib/order-master.ts")).toContain("courier,guide_code,previous_status,new_status,new_operational");
  });
});
