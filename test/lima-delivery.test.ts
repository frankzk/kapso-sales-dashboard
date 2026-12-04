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
  buildLimaDeliverySummary,
  limaDayRange,
  limaDeliveredBy,
  limaDeliveryPeriods,
  limaDeliveryRates,
  limaOrderOutcome,
  limaRiderDelivered,
  type LimaDeliveryFactRow,
  type LimaOrderFacts,
} from "@/lib/lima-delivery";
import { buildMomOwnerSummary, type MomOwnerOrderFact, type MomOwnerShipmentFact } from "@/lib/mom-owner-summary";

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
    expect(access).toContain("p_keys: periods.map((period) => period.key),");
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

  it("los cuatro resultados tienen su color, validado para que el verde no se confunda con el rojo", () => {
    const palette = read("components", "palette.ts");
    expect(palette).toContain('entregado: "#2e9d48"');
    expect(palette).toContain('anulado: "#b3063d"');
    expect(palette).toContain('devuelto: "#eda100"');
    expect(palette).toContain('en_proceso: "#a3acba"');
  });
});
