// «Entrega Lima» (MOM §17.1.1, 04-12-2026): qué cuenta como entregado, el
// desglose por resultado, la «Operación completada» y las siete ventanas del
// panel. Los casos son los de noviembre de 2026, que el tablero mostraba en
// 33,3 % con 805 entregas reportadas por el motorizado sin contar.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LIMA_DELIVERY_CHIPS,
  LIMA_DELIVERY_MONTHS,
  LIMA_DELIVERY_OLDER_CHIPS,
  LIMA_DELIVERY_OUTCOMES,
  LIMA_ROUTE_SIGNAL_SINCE,
  buildLimaDeliverySummary,
  limaDayRange,
  limaDeliveredBy,
  limaDeliveryListFilter,
  limaDeliveryListHref,
  limaDeliveryListRange,
  limaDeliveryPeriods,
  limaDeliveryRates,
  limaOrderOutcome,
  limaRiderDelivered,
  limaRouteProbeWindows,
  type LimaDeliveryFactRow,
  type LimaOrderFacts,
} from "@/lib/lima-delivery";
import { buildMasterQuery, hasQueryFilters, parseMasterQuery } from "@/lib/master-query";
import { buildMomOwnerSummary, type MomOwnerOrderFact, type MomOwnerShipmentFact } from "@/lib/mom-owner-summary";
import { emptyFilters, hasActiveFilters } from "@/lib/order-master-filters";

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

function facts(over: Partial<LimaOrderFacts> = {}): LimaOrderFacts {
  return { shipmentDelivered: false, generalStatus: "en_proceso", hasDeliveredAt: false, stage: "en_curso", substage: "en_transito", ...over };
}

describe("qué cuenta como entregado", () => {
  it("la salida entregada, como siempre", () => {
    expect(limaDeliveredBy(facts({ shipmentDelivered: true, generalStatus: "entregado", hasDeliveredAt: true }))).toBe("salida");
    expect(limaOrderOutcome(facts({ shipmentDelivered: true }))).toBe("entregado");
  });

  it("el motorizado reportó la entrega y falta validar el cierre: ya es una entrega", () => {
    const reported = facts({ stage: "por_cerrar", substage: "validacion_cierre_pendiente" });
    expect(limaRiderDelivered(reported)).toBe(true);
    expect(limaDeliveredBy(reported)).toBe("motorizado");
    expect(limaOrderOutcome(reported)).toBe("entregado");
  });

  it("esa subetapa en un pedido anulado o devuelto no es un reporte del motorizado", () => {
    for (const generalStatus of ["anulado", "devuelto"]) {
      const row = facts({ generalStatus, stage: "por_cerrar", substage: "validacion_cierre_pendiente" });
      expect(limaRiderDelivered(row)).toBe(false);
      expect(limaOrderOutcome(row)).toBe(generalStatus);
    }
  });

  it("entregado en el Master con la salida sin actualizar (el cuaderno, los lotes)", () => {
    expect(limaDeliveredBy(facts({ generalStatus: "entregado", stage: "por_cerrar", substage: "pendiente_liquidacion" }))).toBe("master");
    expect(limaDeliveredBy(facts({ generalStatus: "en_proceso", hasDeliveredAt: true }))).toBe("master");
  });

  it("una entrega registrada manda sobre el estado de después", () => {
    expect(limaOrderOutcome(facts({ shipmentDelivered: true, generalStatus: "anulado" }))).toBe("entregado");
    expect(limaOrderOutcome(facts({ hasDeliveredAt: true, generalStatus: "devuelto" }))).toBe("entregado");
  });

  it("sin entrega, el estado general: devuelto, anulado o en proceso", () => {
    expect(limaOrderOutcome(facts({ generalStatus: "devuelto", stage: "por_cerrar", substage: "devolucion_pendiente_inventario" }))).toBe("devuelto");
    expect(limaOrderOutcome(facts({ generalStatus: "anulado", stage: "finalizado", substage: "anulado_cerrado" }))).toBe("anulado");
    expect(limaOrderOutcome(facts({ stage: "en_curso", substage: "por_reprogramar_lima" }))).toBe("en_proceso");
    expect(limaOrderOutcome(facts({ generalStatus: null, stage: null, substage: null }))).toBe("en_proceso");
    expect(limaOrderOutcome(facts({ generalStatus: "pendiente" }))).toBe("en_proceso");
  });
});

describe("las dos tasas", () => {
  it("noviembre de 2026: 54,0 % de entrega y 63,3 % de operación completada", () => {
    const rates = limaDeliveryRates({ entregado: 2334, anulado: 1355, devuelto: 67, en_proceso: 566 });
    expect(rates.deliveryRate).toBeCloseTo(2334 / 4322, 10);
    expect(rates.completedRate).toBeCloseTo(2334 / (2334 + 1355), 10);
    expect((rates.deliveryRate! * 100).toFixed(1)).toBe("54.0");
    expect((rates.completedRate! * 100).toFixed(1)).toBe("63.3");
  });

  it("«Operación completada» no cuenta devueltos ni lo que sigue en proceso", () => {
    const base = limaDeliveryRates({ entregado: 80, anulado: 20, devuelto: 0, en_proceso: 0 });
    const withOpen = limaDeliveryRates({ entregado: 80, anulado: 20, devuelto: 30, en_proceso: 400 });
    expect(base.completedRate).toBe(0.8);
    expect(withOpen.completedRate).toBe(0.8);
    expect(withOpen.deliveryRate).toBeCloseTo(80 / 530, 10);
  });

  it("sin pedidos no hay tasa (nunca 0 %)", () => {
    expect(limaDeliveryRates({ entregado: 0, anulado: 0, devuelto: 0, en_proceso: 0 })).toEqual({ deliveryRate: null, completedRate: null });
    expect(limaDeliveryRates({ entregado: 0, anulado: 0, devuelto: 0, en_proceso: 12 })).toEqual({ deliveryRate: 0, completedRate: null });
  });
});

describe("las ventanas del panel", () => {
  // Viernes 4 de diciembre de 2026.
  const periods = limaDeliveryPeriods("2026-12-04");
  const of = (key: string) => periods.find((p) => p.key === key)!;

  it("son siete: los cinco chips, y los dos meses de antes", () => {
    expect(periods.map((p) => p.key).sort()).toEqual([...LIMA_DELIVERY_CHIPS, ...LIMA_DELIVERY_OLDER_CHIPS].sort());
    expect([...LIMA_DELIVERY_CHIPS]).toEqual(["month", "previous_month", "last7", "last15", "last_week"]);
    expect([...LIMA_DELIVERY_MONTHS]).toEqual(["month_3", "month_2", "previous_month", "month"]);
  });

  it("este mes va del 1 a hoy y el anterior es el mes entero, en días de Lima", () => {
    expect(of("month")).toMatchObject({ label: "Este mes", range: "1 – 4 dic", startIso: "2026-12-01T05:00:00.000Z", endIso: "2026-12-05T05:00:00.000Z", open: true, month: "2026-12", monthName: "diciembre" });
    expect(of("previous_month")).toMatchObject({ label: "Mes anterior", range: "1 – 30 nov", startIso: "2026-11-01T05:00:00.000Z", endIso: "2026-12-01T05:00:00.000Z", open: false, monthName: "noviembre" });
    expect(of("month_2")).toMatchObject({ label: "Octubre", chip: "Octubre", range: "1 – 31 oct", startIso: "2026-10-01T05:00:00.000Z", endIso: "2026-11-01T05:00:00.000Z", open: false });
    expect(of("month_3")).toMatchObject({ label: "Septiembre", range: "1 – 30 sep", startIso: "2026-09-01T05:00:00.000Z", endIso: "2026-10-01T05:00:00.000Z" });
  });

  it("últimos 7 y 15 días llevan hoy dentro, como «7 días» del Consolidado", () => {
    expect(of("last7")).toMatchObject({ label: "Últimos 7 días", chip: "7 días", range: "28 nov – 4 dic", startIso: "2026-11-28T05:00:00.000Z", endIso: "2026-12-05T05:00:00.000Z", open: true });
    expect(of("last15")).toMatchObject({ chip: "15 días", range: "20 nov – 4 dic", startIso: "2026-11-20T05:00:00.000Z", endIso: "2026-12-05T05:00:00.000Z", open: true });
  });

  it("la semana pasada va de lunes a domingo", () => {
    expect(of("last_week")).toMatchObject({ label: "Semana pasada", range: "23 – 29 nov", startIso: "2026-11-23T05:00:00.000Z", endIso: "2026-11-30T05:00:00.000Z", open: false });
    // Un lunes: la semana pasada es la que terminó ayer.
    expect(limaDeliveryPeriods("2026-11-30").find((p) => p.key === "last_week")).toMatchObject({ range: "23 – 29 nov" });
    // Un domingo sigue en su semana: la pasada terminó hace siete días.
    expect(limaDeliveryPeriods("2026-11-29").find((p) => p.key === "last_week")).toMatchObject({ range: "16 – 22 nov" });
  });

  it("cruza el año", () => {
    const january = limaDeliveryPeriods("2027-01-03");
    const get = (key: string) => january.find((p) => p.key === key)!;
    expect(get("month")).toMatchObject({ range: "1 – 3 ene", month: "2027-01" });
    expect(get("previous_month")).toMatchObject({ range: "1 – 31 dic", month: "2026-12", startIso: "2026-12-01T05:00:00.000Z", endIso: "2027-01-01T05:00:00.000Z" });
    expect(get("month_2")).toMatchObject({ label: "Noviembre", month: "2026-11" });
    expect(get("month_3")).toMatchObject({ label: "Octubre", month: "2026-10" });
    expect(get("last7").range).toBe("28 dic – 3 ene");
    expect(get("last_week").range).toBe("21 – 27 dic");
  });

  it("el rango se dice sin repetir el mes", () => {
    expect(limaDayRange("2026-12-04", "2026-12-04")).toBe("4 dic");
    expect(limaDayRange("2026-02-01", "2026-02-28")).toBe("1 – 28 feb");
  });
});

describe("el resumen del panel", () => {
  const row = (window: string, orders: number, over: Partial<LimaOrderFacts> = {}): LimaDeliveryFactRow => ({ window, orders, ...facts(over) });
  const summary = buildLimaDeliverySummary({
    today: "2026-12-04",
    nowIso: "2026-12-04T15:30:00.000Z",
    substageLabel: (substage) => `«${substage}»`,
    rows: [
      row("previous_month", 1438, { shipmentDelivered: true, generalStatus: "entregado", hasDeliveredAt: true, stage: "por_cerrar", substage: "pendiente_liquidacion" }),
      row("previous_month", 805, { stage: "por_cerrar", substage: "validacion_cierre_pendiente" }),
      row("previous_month", 91, { generalStatus: "entregado", stage: "por_cerrar", substage: "salida_adicional_activa" }),
      row("previous_month", 700, { generalStatus: "anulado", stage: "por_cerrar", substage: "devolucion_fisica_pendiente" }),
      row("previous_month", 364, { generalStatus: "anulado", stage: "por_cerrar", substage: "devolucion_pendiente_inventario" }),
      row("previous_month", 291, { generalStatus: "anulado", stage: "finalizado", substage: "anulado_cerrado" }),
      row("previous_month", 67, { generalStatus: "devuelto", stage: "por_cerrar", substage: "devolucion_pendiente_inventario" }),
      row("previous_month", 363, { stage: "en_curso", substage: "por_reprogramar_lima" }),
      row("previous_month", 151, { stage: "en_curso", substage: "en_transito" }),
      // Dos filas de la misma subetapa (con y sin fecha de entrega... aquí, sin): se suman.
      row("previous_month", 40, { stage: "en_curso", substage: "en_reparto" }),
      row("previous_month", 12, { stage: "en_curso", substage: "en_reparto" }),
      row("month", 184, { shipmentDelivered: true, generalStatus: "entregado", hasDeliveredAt: true }),
      row("month", 32, { generalStatus: "anulado", stage: "por_cerrar", substage: "devolucion_fisica_pendiente" }),
      row("month", 321, {}),
      // Una ventana que el panel no conoce y una fila vacía no cuentan.
      row("otra", 999, {}),
      row("month", 0, { generalStatus: "devuelto" }),
    ],
  });
  const november = summary.periods.find((p) => p.key === "previous_month")!;

  it("cada pedido cae en un resultado y los cuatro suman lo que salió", () => {
    expect(november.outcomes).toEqual({ entregado: 2334, anulado: 1355, devuelto: 67, en_proceso: 566 });
    expect(november.dispatched).toBe(4322);
    expect(LIMA_DELIVERY_OUTCOMES.reduce((sum, key) => sum + november.outcomes[key], 0)).toBe(november.dispatched);
    expect(november.deliveryRate).toBeCloseTo(0.54, 3);
    expect(november.completedRate).toBeCloseTo(0.6327, 3);
  });

  it("los entregados, por el registro que lo dice", () => {
    expect(november.deliveredBy).toEqual({ salida: 1438, motorizado: 805, master: 91 });
  });

  it("lo no entregado, por subetapa del Master, de más a menos y con su nombre", () => {
    expect(november.stages.anulado.map((s) => [s.substage, s.orders])).toEqual([
      ["devolucion_fisica_pendiente", 700],
      ["devolucion_pendiente_inventario", 364],
      ["anulado_cerrado", 291],
    ]);
    expect(november.stages.en_proceso).toEqual([
      { stage: "en_curso", substage: "por_reprogramar_lima", label: "«por_reprogramar_lima»", orders: 363 },
      { stage: "en_curso", substage: "en_transito", label: "«en_transito»", orders: 151 },
      { stage: "en_curso", substage: "en_reparto", label: "«en_reparto»", orders: 52 },
    ]);
    expect(november.stages.devuelto).toHaveLength(1);
  });

  it("un mes en curso: poca entrega todavía, y la operación completada ya se puede leer", () => {
    const month = summary.periods.find((p) => p.key === "month")!;
    expect(month.outcomes).toEqual({ entregado: 184, anulado: 32, devuelto: 0, en_proceso: 321 });
    expect((month.deliveryRate! * 100).toFixed(1)).toBe("34.3");
    expect((month.completedRate! * 100).toFixed(1)).toBe("85.2");
  });

  it("una ventana sin pedidos queda en cero y sin tasa", () => {
    const empty = summary.periods.find((p) => p.key === "last_week")!;
    expect(empty.dispatched).toBe(0);
    expect(empty.deliveryRate).toBeNull();
    expect(empty.stages).toEqual({ anulado: [], devuelto: [], en_proceso: [] });
  });

  it("lleva el día y la hora con que se armó", () => {
    expect(summary.today).toBe("2026-12-04");
    expect(summary.generatedAt).toBe("2026-12-04T15:30:00.000Z");
    expect(summary.periods).toHaveLength(7);
  });
});

describe("«Entrega Lima total» del Consolidado usa la misma regla", () => {
  const YESTERDAY = "2026-07-31T15:00:00.000Z";
  const order = (orderId: string, over: Partial<MomOwnerOrderFact> = {}): MomOwnerOrderFact => ({
    orderId,
    createdAt: YESTERDAY,
    coverage: "lima",
    orderTotal: 100,
    stage: "en_curso",
    substage: "en_transito",
    reasons: [],
    paymentState: "sin_pago",
    deliveredAt: null,
    deliveredCourier: null,
    lastMovementAt: YESTERDAY,
    generalStatus: "en_proceso",
    ...over,
  });
  const out = (id: string, orderId: string, over: Partial<MomOwnerShipmentFact> = {}): MomOwnerShipmentFact => ({
    id,
    orderId,
    courier: "propio",
    dispatchedAt: null,
    deliveryStatus: "pendiente",
    createdAt: YESTERDAY,
    readyAt: YESTERDAY,
    custodyTransferredAt: null,
    ...over,
  });
  const summary = buildMomOwnerSummary({
    today: "2026-08-01",
    nowIso: "2026-08-01T18:00:00.000Z",
    payments: [],
    events: [],
    manifests: [],
    orders: [
      order("salida"),
      order("motorizado", { stage: "por_cerrar", substage: "validacion_cierre_pendiente" }),
      order("master", { generalStatus: "entregado", statusSince: YESTERDAY, stage: "por_cerrar", substage: "pendiente_liquidacion" }),
      order("anulado", { generalStatus: "anulado", stage: "por_cerrar", substage: "devolucion_fisica_pendiente" }),
      order("anulado-2", { generalStatus: "anulado", stage: "finalizado", substage: "anulado_cerrado" }),
      order("devuelto", { generalStatus: "devuelto", stage: "por_cerrar", substage: "devolucion_pendiente_inventario" }),
      order("abierto", { substage: "por_reprogramar_lima" }),
      order("provincia", { coverage: "provincia_cod" }),
    ],
    shipments: [
      out("s1", "salida", { deliveryStatus: "entregado" }),
      out("s2", "motorizado"),
      out("s3", "master"),
      out("s4", "anulado"),
      out("s5", "anulado-2"),
      out("s6", "devuelto"),
      out("s7", "abierto"),
      // Dos salidas del mismo pedido en la ventana: cuenta una vez.
      out("s8", "abierto"),
      out("s9", "provincia", { deliveryStatus: "entregado" }),
    ],
  });
  const yesterday = summary.periods.find((p) => p.key === "yesterday")!;

  it("cuenta la entrega que reportó el motorizado y la que solo dice el Master", () => {
    expect(yesterday.kpis.lima_delivery).toEqual({ numerator: 3, denominator: 7, rate: 3 / 7 });
  });

  it("trae el desglose y la operación completada para la celda", () => {
    expect(yesterday.limaDelivery).toEqual({
      outcomes: { entregado: 3, anulado: 2, devuelto: 1, en_proceso: 1 },
      deliveryRate: 3 / 7,
      completedRate: 3 / 5,
    });
  });

  it("sin salidas de Lima en la ventana no hay tasa", () => {
    const today = summary.periods.find((p) => p.key === "today")!;
    expect(today.kpis.lima_delivery).toEqual({ numerator: 0, denominator: 0, rate: null });
    expect(today.limaDelivery).toMatchObject({ deliveryRate: null, completedRate: null });
  });
});

describe("la lectura (0364) y sus puertas", () => {
  const sql = read("db", "migrations", "0364_lima_delivery_facts.sql");

  it("es una función de solo lectura, con las políticas de quien mira", () => {
    expect(sql).toContain("create or replace function public.lima_delivery_facts(");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("stable");
    expect(sql).toContain("revoke all on function public.lima_delivery_facts(uuid[], text[], timestamptz[], timestamptz[]) from public, anon;");
    expect(sql).toContain("grant execute on function public.lima_delivery_facts(uuid[], text[], timestamptz[], timestamptz[]) to authenticated, service_role;");
    expect(sql).not.toMatch(/\b(insert|update|delete|alter table|create table|drop)\b/i);
  });

  it("«despachada» es la misma fecha que `dispatchSignalAt`, y solo cobertura Lima de las tiendas pedidas", () => {
    expect(sql).toContain("like '%aliclik%' then s.dispatched_at");
    expect(sql).toContain("like '%olva%' then coalesce(s.dispatched_at, s.created_at)");
    expect(sql).toContain("else coalesce(s.dispatched_at, s.custody_transferred_at, s.ready_at)");
    expect(sql).toContain("sig.at >= w.from_at and sig.at < w.to_at");
    expect(sql).toContain("where om.coverage = 'lima'");
    expect(sql.match(/store_id = any\(p_store_ids\)/g)?.length).toBe(2);
    expect(sql).toContain("bool_or(sig.delivery_status = 'entregado') as shipment_delivered");
  });

  it("el acceso manda las siete ventanas y no convierte un error en ceros", () => {
    const access = read("lib", "lima-delivery-access.ts");
    expect(access).toContain('sb.rpc("lima_delivery_facts", {');
    expect(access).toContain("const windows = [...periods, ...limaRouteProbeWindows(periods)];");
    expect(access).toContain("p_keys: windows.map((window) => window.key),");
    expect(access).toContain("if (error) throw new Error(");
    expect(access).toContain("createServerSupabase()");
  });

  it("entra quien ve el Consolidado o quien trabaja Repro Lima, con sus tiendas", () => {
    const route = read("app", "api", "dashboard", "entrega-lima", "route.ts");
    expect(route).toContain("const seesReports = !role.isVendedoraOnly && !role.isRiderOnly;");
    expect(route).toContain('if ((!seesReports && !permissions.can("repro_lima.manage")) || !stores.length) {');
    expect(route).toContain("{ status: 403 }");
    expect(route).toContain("getLimaDeliverySummary(stores.map((store) => store.id))");
  });
});

describe("«Entrega en ruta»: sin los anulados que nunca salieron (owner, 04-12-2026)", () => {
  const row = (window: string, orders: number, over: Partial<LimaDeliveryFactRow> = {}): LimaDeliveryFactRow => ({ window, orders, ...facts(over) });
  const rows: LimaDeliveryFactRow[] = [
    row("previous_month", 2334, { shipmentDelivered: true, generalStatus: "entregado", hasDeliveredAt: true }),
    row("previous_month", 251, { generalStatus: "anulado", stage: "finalizado", substage: "anulado_cerrado", neverLeft: true }),
    row("previous_month", 40, { generalStatus: "anulado", stage: "finalizado", substage: "anulado_cerrado", neverLeft: false }),
    row("previous_month", 1064, { generalStatus: "anulado", stage: "por_cerrar", substage: "devolucion_fisica_pendiente" }),
    row("previous_month", 67, { generalStatus: "devuelto", stage: "por_cerrar", substage: "devolucion_pendiente_inventario" }),
    row("previous_month", 566, {}),
    // La marca solo vale en un anulado sin entrega: en otro resultado se ignora.
    row("month", 100, { shipmentDelivered: true, generalStatus: "anulado", neverLeft: true }),
    row("month", 50, { neverLeft: true }),
    // Octubre y septiembre empiezan antes de que se registrara con quién salía cada caja.
    row("month_2", 1973, { shipmentDelivered: true }),
    row("month_2", 252, { generalStatus: "anulado", neverLeft: true }),
    row("month_3", 693, { generalStatus: "anulado", neverLeft: true }),
  ];
  const build = (neverLeftKnown?: boolean) =>
    buildLimaDeliverySummary({ today: "2026-12-04", nowIso: "2026-12-04T15:30:00.000Z", rows, neverLeftKnown });
  const of = (summary: ReturnType<typeof build>, key: string) => summary.periods.find((p) => p.key === key)!;

  it("noviembre: 251 de los anulados nunca salieron, y la entrega en ruta es 57,3 %", () => {
    const november = of(build(true), "previous_month");
    expect(november.outcomes.anulado).toBe(1355);
    expect(november.cancelledNeverLeft).toBe(251);
    expect(november.routeRate).toBeCloseTo(2334 / (4322 - 251), 10);
    expect((november.routeRate! * 100).toFixed(1)).toBe("57.3");
    // La entrega total y la operación completada no cambian.
    expect((november.deliveryRate! * 100).toFixed(1)).toBe("54.0");
    expect((november.completedRate! * 100).toFixed(1)).toBe("63.3");
  });

  it("solo cuenta en los anulados sin entrega", () => {
    const month = of(build(true), "month");
    expect(month.outcomes).toEqual({ entregado: 100, anulado: 0, devuelto: 0, en_proceso: 50 });
    expect(month.cancelledNeverLeft).toBe(0);
    expect(month.routeRate).toBe(month.deliveryRate);
  });

  it("octubre de 2026 cruza ese día: solo descuenta lo comprobable y da 63,3 % (owner, 04-12-2026)", () => {
    const periods = limaDeliveryPeriods("2026-12-04");
    // Se pide además su tramo de antes del 5: del 1 al 4 de octubre.
    expect(limaRouteProbeWindows(periods)).toEqual([
      { key: "month_2:antes", startIso: "2026-10-01T05:00:00.000Z", endIso: "2026-10-05T05:00:00.000Z" },
    ]);
    const october: LimaDeliveryFactRow[] = [
      row("month_2", 1973, { shipmentDelivered: true }),
      row("month_2", 252, { generalStatus: "anulado", neverLeft: true }),
      row("month_2", 843, { generalStatus: "anulado" }),
      row("month_2", 155, { generalStatus: "devuelto" }),
      row("month_2", 112, {}),
      // El sondeo: los mismos pedidos que tuvieron un despacho del 1 al 4.
      row("month_2:antes", 36, { generalStatus: "anulado", neverLeft: true }),
      row("month_2:antes", 74, { generalStatus: "anulado" }),
      row("month_2:antes", 193, { shipmentDelivered: true }),
      row("month_2:antes", 5, { neverLeft: true }),
      row("month_3", 693, { generalStatus: "anulado", neverLeft: true }),
    ];
    const probed = buildLimaDeliverySummary({ today: "2026-12-04", nowIso: "2026-12-04T15:30:00.000Z", rows: october, neverLeftKnown: true, routeProbed: true });
    const oct = of(probed, "month_2");
    // El sondeo no suma a la cohorte: son los mismos pedidos.
    expect(oct.dispatched).toBe(3335);
    expect(oct.outcomes.anulado).toBe(1095);
    // 252 «nunca salieron» menos los 36 de los cuatro días sin registro.
    expect(oct.cancelledNeverLeft).toBe(216);
    expect(oct.routePartial).toBe(true);
    expect(oct.routeRate).toBeCloseTo(1973 / (3335 - 216), 10);
    expect((oct.routeRate! * 100).toFixed(1)).toBe("63.3");
    // Septiembre entero es anterior: sigue sin dato. Un periodo posterior no es parcial.
    expect(of(probed, "month_3")).toMatchObject({ cancelledNeverLeft: null, routeRate: null, routePartial: false });
    expect(of(build(true), "previous_month").routePartial).toBe(false);
    // Sin haber pedido el sondeo no se inventa: octubre queda sin dato.
    const unprobed = buildLimaDeliverySummary({ today: "2026-12-04", nowIso: "2026-12-04T15:30:00.000Z", rows: october, neverLeftKnown: true });
    expect(of(unprobed, "month_2")).toMatchObject({ cancelledNeverLeft: null, routeRate: null, routePartial: false });
    // En enero de 2027 octubre sigue en «Mes a mes»; en febrero ya ninguna ventana cruza el corte.
    expect(limaRouteProbeWindows(limaDeliveryPeriods("2027-01-10")).map((w) => w.key)).toEqual(["month_3:antes"]);
    expect(limaRouteProbeWindows(limaDeliveryPeriods("2027-02-10"))).toEqual([]);
  });

  it("una ventana entera anterior al 5 de octubre de 2026 no la lleva: no se registraba quién salía", () => {
    expect(LIMA_ROUTE_SIGNAL_SINCE).toBe("2026-10-05");
    const summary = build(true);
    expect(of(summary, "month_2")).toMatchObject({ cancelledNeverLeft: null, routeRate: null });
    expect(of(summary, "month_3")).toMatchObject({ cancelledNeverLeft: null, routeRate: null });
    // Sus otras cifras siguen ahí.
    expect(of(summary, "month_2").outcomes.anulado).toBe(252);
    // Con el corte ya atrás, todas las ventanas la llevan.
    const february = buildLimaDeliverySummary({ today: "2027-02-10", nowIso: "2027-02-10T15:00:00.000Z", rows: [], neverLeftKnown: true });
    expect(february.periods.every((p) => p.cancelledNeverLeft === 0)).toBe(true);
    expect(february.periods.find((p) => p.key === "month_3")!.startIso >= "2026-10-05").toBe(true);
  });

  it("sin la 0365 la lectura no trae la marca: ni tasa ni listados, y lo demás igual", () => {
    for (const summary of [build(), build(false)]) {
      expect(summary.lists).toBe(false);
      expect(of(summary, "previous_month")).toMatchObject({ cancelledNeverLeft: null, routeRate: null, dispatched: 4322 });
    }
    expect(build(true).lists).toBe(true);
    const access = read("lib", "lima-delivery-access.ts");
    expect(access).toContain('const neverLeftKnown = raw.length > 0 && raw.every((row) => typeof row.never_left === "boolean");');
    expect(access).toContain("neverLeft: row.never_left === true,");
  });
});

describe("el listado de un resultado en el Master", () => {
  const november = limaDeliveryPeriods("2026-12-04").find((p) => p.key === "previous_month")!;

  it("el enlace lleva el resultado y los días de Lima de la ventana", () => {
    expect(limaDeliveryListHref(november, "en_proceso")).toBe("/dashboard/pedidos?lima_entrega=en_proceso&lef=2026-11-01&let=2026-12-01");
    const week = limaDeliveryPeriods("2026-12-04").find((p) => p.key === "last_week")!;
    expect(limaDeliveryListHref(week, "devuelto")).toBe("/dashboard/pedidos?lima_entrega=devuelto&lef=2026-11-23&let=2026-11-30");
  });

  it("la URL solo acepta un resultado conocido y hasta 31 días bien escritos", () => {
    expect(limaDeliveryListFilter("en_proceso", "2026-11-01", "2026-12-01")).toEqual({ outcome: "en_proceso", from: "2026-11-01", to: "2026-12-01" });
    expect(limaDeliveryListFilter("devuelto", "2026-10-01", "2026-11-01")).toMatchObject({ outcome: "devuelto" });
    expect(limaDeliveryListFilter("perdido", "2026-11-01", "2026-12-01")).toBeNull();
    expect(limaDeliveryListFilter("en_proceso", "2026-11-01", null)).toBeNull();
    expect(limaDeliveryListFilter("en_proceso", "2026-12-01", "2026-11-01")).toBeNull();
    expect(limaDeliveryListFilter("en_proceso", "2026-11-01", "2026-11-01")).toBeNull();
    expect(limaDeliveryListFilter("en_proceso", "2026-10-01", "2026-12-01")).toBeNull();
    expect(limaDeliveryListFilter("en_proceso", "2026-02-31", "2026-03-05")).toBeNull();
    expect(limaDeliveryListFilter("en_proceso", "1-11-2026", "2026-12-01")).toBeNull();
  });

  it("todas las ventanas del panel caben en el listado", () => {
    for (const period of limaDeliveryPeriods("2026-12-04")) {
      const qs = new URLSearchParams(limaDeliveryListHref(period, "en_proceso").split("?")[1]);
      expect(limaDeliveryListFilter(qs.get("lima_entrega"), qs.get("lef"), qs.get("let")), period.key).not.toBeNull();
    }
  });

  it("el Master lo lee de la URL, lo conserva al navegar y lo cuenta como filtro", () => {
    const parsed = parseMasterQuery(new URLSearchParams("lima_entrega=en_proceso&lef=2026-11-01&let=2026-12-01"));
    expect(parsed.filters.limaDelivery).toEqual({ outcome: "en_proceso", from: "2026-11-01", to: "2026-12-01" });
    expect(hasQueryFilters(parsed.filters)).toBe(true);
    expect(hasActiveFilters(parsed.filters)).toBe(true);
    const qs = buildMasterQuery({ filters: parsed.filters, sortKey: "created", page: 1 });
    expect(qs.get("lima_entrega")).toBe("en_proceso");
    expect(qs.get("lef")).toBe("2026-11-01");
    expect(qs.get("let")).toBe("2026-12-01");
    // Sin el filtro, la URL queda limpia; mal escrito, se ignora.
    expect(emptyFilters().limaDelivery).toBeNull();
    expect(buildMasterQuery({ filters: emptyFilters(), sortKey: "created", page: 1 }).has("lima_entrega")).toBe(false);
    expect(parseMasterQuery(new URLSearchParams("lima_entrega=en_proceso&lef=2026-11-01")).filters.limaDelivery).toBeNull();
    expect(hasActiveFilters(emptyFilters())).toBe(false);
  });

  it("el aviso del Master dice el rango con el último día incluido", () => {
    expect(limaDeliveryListRange({ from: "2026-11-01", to: "2026-12-01" })).toBe("1 – 30 nov");
    expect(limaDeliveryListRange({ from: "2026-11-28", to: "2026-12-05" })).toBe("28 nov – 4 dic");
    const master = read("components", "orders-master.tsx");
    expect(master).toContain("{!searchActive && filters.limaDelivery && (");
    expect(master).toContain("navigate({ filters: { limaDelivery: null } })");
  });

  it("la lista, los contadores y el Excel leen la misma fuente, y un fallo se dice", () => {
    const source = read("lib", "agency-payment-cohort-access.ts");
    expect(source).toContain('return sb.rpc("order_master_lima_delivery", {');
    expect(source).toContain("p_outcome: filters.limaDelivery.outcome,");
    expect(read("lib", "orders-master-access.ts")).toContain('if (effectiveFilters.limaDelivery) throw new Error("No se pudo leer el listado de Entrega Lima. Reintenta la consulta.");');
  });
});

describe("la 0365: nunca salieron y el listado, en la base", () => {
  const sql = read("db", "migrations", "0365_lima_delivery_lists.sql");
  const body = (name: string) => {
    const start = sql.indexOf(`create or replace function public.${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    return sql.slice(start, sql.indexOf("$$;", start));
  };

  it("solo crea funciones de lectura, con las políticas de quien mira", () => {
    for (const name of ["shipment_dispatch_signal", "lima_delivery_outcome", "lima_order_never_left", "lima_delivery_facts", "order_master_lima_delivery"]) {
      expect(body(name)).toContain("security invoker");
    }
    expect(sql.match(/revoke all on function public\.\w+\([^)]*\) from public, anon;/g)?.length).toBe(5);
    expect(sql.match(/to authenticated, service_role;/g)?.length).toBe(5);
    // Sin los comentarios: ni una escritura.
    const code = sql.replace(/--.*$/gm, "");
    expect(code).not.toMatch(/\b(insert|update|delete|alter table|create table|drop|truncate)\b/i);
  });

  it("«despachada» es la misma fecha que `dispatchSignalAt`", () => {
    const signal = body("shipment_dispatch_signal");
    expect(signal).toContain("like '%aliclik%' then p_dispatched_at");
    expect(signal).toContain("like '%olva%' then coalesce(p_dispatched_at, p_created_at)");
    expect(signal).toContain("else coalesce(p_dispatched_at, p_custody_at, p_ready_at)");
  });

  it("el resultado se decide con la misma regla y en el mismo orden que `limaOrderOutcome`", () => {
    const outcome = body("lima_delivery_outcome");
    const steps = [
      "when coalesce(p_shipment_delivered, false) then 'entregado'",
      "when coalesce(p_general_status, 'en_proceso') in ('en_proceso', 'pendiente')",
      "and p_stage = 'por_cerrar' and p_substage = 'validacion_cierre_pendiente' then 'entregado'",
      "when p_general_status = 'entregado' or coalesce(p_has_delivered_at, false) then 'entregado'",
      "when p_general_status = 'devuelto' then 'devuelto'",
      "when p_general_status = 'anulado' then 'anulado'",
      "else 'en_proceso'",
    ];
    let at = -1;
    for (const step of steps) {
      const next = outcome.indexOf(step);
      expect(next, step).toBeGreaterThan(at);
      at = next;
    }
    // Y lo que esas líneas dicen es lo que hace el código, caso por caso.
    const sqlRule = (f: LimaOrderFacts) =>
      f.shipmentDelivered ? "entregado"
        : ["en_proceso", "pendiente"].includes(f.generalStatus ?? "en_proceso") && f.stage === "por_cerrar" && f.substage === "validacion_cierre_pendiente" ? "entregado"
          : f.generalStatus === "entregado" || f.hasDeliveredAt ? "entregado"
            : f.generalStatus === "devuelto" ? "devuelto"
              : f.generalStatus === "anulado" ? "anulado"
                : "en_proceso";
    for (const shipmentDelivered of [true, false]) {
      for (const generalStatus of [null, "pendiente", "en_proceso", "entregado", "anulado", "devuelto"]) {
        for (const hasDeliveredAt of [true, false]) {
          for (const [stage, substage] of [["por_cerrar", "validacion_cierre_pendiente"], ["por_cerrar", "pendiente_liquidacion"], ["en_curso", "en_transito"], [null, null]] as const) {
            const f = { shipmentDelivered, generalStatus, hasDeliveredAt, stage, substage };
            expect(sqlRule(f), JSON.stringify(f)).toBe(limaOrderOutcome(f));
          }
        }
      }
    }
  });

  it("«nunca salió»: sin «Salió con», sin despacho, custodia ni retorno, y sin reporte del motorizado", () => {
    const never = body("lima_order_never_left");
    expect(never).toContain("coalesce(array_length(p_dispatched_with, 1), 0) = 0");
    expect(never).toContain("s.dispatched_at is not null or s.custody_transferred_at is not null or s.returned_at is not null");
    expect(never).toContain("e.kind in ('pickup_checked', 'stop_reported', 'returned_to_office')");
    // Solo se pregunta por los anulados sin entrega.
    const factsBody = body("lima_delivery_facts");
    expect(factsBody).toContain("= 'anulado'\n               then public.lima_order_never_left(om.order_id, om.dispatched_with)");
    expect(factsBody).toContain("end as never_left,");
    expect(factsBody).toContain("group by 1, 2, 3, 4, 5, 6, 7");
  });

  it("el listado devuelve filas del Master: misma cohorte, días de Lima y un mes como mucho", () => {
    const list = body("order_master_lima_delivery");
    expect(list).toContain("returns setof public.order_master");
    expect(list).toContain("p_to - p_from between 1 and 31");
    expect(list).toContain(">= (p_from::timestamp at time zone 'America/Lima')");
    expect(list).toContain("< (p_to::timestamp at time zone 'America/Lima')");
    expect(list).toContain("and m.coverage = 'lima'");
    expect(list).toContain("p_outcome in ('entregado', 'anulado', 'devuelto', 'en_proceso')");
    expect(list).toContain("public.lima_delivery_outcome(c.shipment_delivered, m.general_status, m.delivered_at is not null, m.macro_stage, m.macro_substage) = p_outcome");
    expect(list.match(/store_id = any\(p_store_ids\)/g)?.length).toBe(2);
  });
});

describe("dónde se ve", () => {
  it("la celda del Consolidado dice la operación completada y abre el detalle", () => {
    const indicators = read("components", "mom-indicators.tsx");
    expect(indicators).toContain("Operación completada {pctText(period.limaDelivery.completedRate)}");
    expect(indicators).toContain("Ver detalle");
    expect(indicators).toContain('<LimaDeliveryPanelOnDemand initial={LIMA_PANEL_PERIOD[period.key] ?? "month"} onClose={closeLima} />');
  });

  it("Repro Lima lleva el marcador en la cabecera, salvo en «Reintentos Aliclik»", () => {
    expect(read("components", "repro-lima-board.tsx")).toContain("{!retriesOnly && <LimaDeliveryScore />}");
  });

  it("el marcador no rompe Repro Lima si la lectura falla, y el panel ofrece reintentar", () => {
    const panel = read("components", "lima-delivery.tsx");
    expect(panel).toContain('if (state.status === "error" && !open) return null;');
    expect(panel).toContain("Reintentar");
    expect(panel).toContain('fetch("/api/dashboard/entrega-lima"');
  });

  it("el panel dice la entrega en ruta y enlaza «En proceso» y «Devueltos» a su listado", () => {
    const panel = read("components", "lima-delivery.tsx");
    expect(panel).toContain('const LISTED_OUTCOMES: readonly LimaDeliveryOutcome[] = ["en_proceso", "devuelto"];');
    expect(panel).toContain('label="Entrega en ruta"');
    expect(panel).toContain("<ListLink href={limaDeliveryListHref(period, outcome)}");
    expect(panel).toContain("Ver listado");
    // Sin la 0365 no se ofrece lo que la base todavía no sabe responder.
    expect(panel).toContain("{data.lists && (");
    expect(panel).toContain("{lists && total > 0 && LISTED_OUTCOMES.includes(outcome) && (");
  });

  it("los cuatro resultados tienen su color, validado para que el verde no se confunda con el rojo", () => {
    const palette = read("components", "palette.ts");
    expect(palette).toContain('entregado: "#2e9d48"');
    expect(palette).toContain('anulado: "#b3063d"');
    expect(palette).toContain('devuelto: "#eda100"');
    expect(palette).toContain('en_proceso: "#a3acba"');
  });
});
