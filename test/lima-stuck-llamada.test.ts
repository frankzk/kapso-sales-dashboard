// «Pedido trabajado pero está en la sección de trabado» (owner, 17-12-2026, #KP210566): la novedad con la clienta
// llevaba siete llamadas de la asesora, la última hoy, y la fila decía «Trabado · 12 días». El reloj corría desde la
// salida a ruta y no veía las llamadas. Trabado es quieto: la llamada reinicia el reloj, conteste o no la clienta.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { LimaPendingOps, LimaPendingOrder } from "@/lib/repro-lima-pending";
import { limaStuck, limaStuckRule } from "@/lib/lima-stuck";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
const ops = (over: Partial<LimaPendingOps> = {}): LimaPendingOps => ({ liveCouriers: [], reportedStatus: null, courierDelivered: null, lastGfBox: null, ...over });
// Ficticio: en curso con GF Courier desde el sáb 05/12, y el courier reporta que la clienta no contesta.
const novelty = (lastCallAt: string | null, over: Partial<LimaPendingOrder> = {}): LimaPendingOrder => ({
  orderId: "o1", storeId: "k", storeName: "Kenku", orderName: "#KP000001", customerName: "Ana", customerPhone: "51987654321",
  district: "Lurigancho", orderTotal: 189, createdAt: "2026-12-02T23:56:00Z", macroSince: "2026-12-05T16:00:00Z",
  stage: "en_curso", substage: "en_transito", courier: "gf_courier", dispatchedAt: "2026-12-05T15:00:00Z", attempts: 1,
  management: lastCallAt ? { hasCall: true, lastCallAt, lastCallResult: "no_contesta", movedToLimaAt: null } : undefined,
  hasPriorDispatch: true, lastDepartureAt: "2026-12-05T15:00:00Z", lastRouteAt: "2026-12-05T15:00:00Z",
  programmedFor: null, salesChannel: null, address: "Calle 1", reference: null, courierPickup: null, gf: null, scheduledOn: null,
  ops: ops({ liveCouriers: ["gf_courier"], reportedStatus: "INCIDENT:OTHER", gfGuide: "KENKU-KP000001", custody: "courier" }),
  ...over,
});
const TODAY = "2026-12-17";

describe("la novedad con la clienta que la asesora sigue llamando no está trabada (owner, 17-12-2026)", () => {
  it("sin llamadas, el reloj sigue corriendo desde la ruta: 12 días", () => {
    expect(limaStuck(novelty(null), TODAY)).toMatchObject({ reason: "novedad_con_clienta", since: "2026-12-05", daysStuck: 12 });
  });

  it("llamada hoy o ayer (sin un día de reparto entero de por medio): no está trabado", () => {
    // Hoy 15:45 de Lima = 20:45 UTC.
    expect(limaStuck(novelty("2026-12-17T20:45:00Z"), TODAY)).toBeNull();
    expect(limaStuck(novelty("2026-12-16T19:21:00Z"), TODAY)).toBeNull();
  });

  it("si la última llamada ya tiene un día de reparto entero, vuelve a estar trabado, desde esa llamada", () => {
    const item = limaStuck(novelty("2026-12-15T20:28:00Z"), TODAY);
    expect(item).toMatchObject({ reason: "novedad_con_clienta", owner: "asesora", since: "2026-12-15", daysStuck: 2, deliveryDays: 1 });
    expect(item?.detail).toBe("Última llamada: mar 15/12. Último estado del courier: INCIDENT:OTHER");
  });

  it("una llamada de antes de la novedad no la reinicia", () => {
    expect(limaStuck(novelty("2026-12-03T15:00:00Z"), TODAY)).toMatchObject({ since: "2026-12-05", daysStuck: 12 });
  });

  it("solo la novedad: lo que es del courier o de operaciones sigue con su reloj", () => {
    const silent = novelty("2026-12-17T20:45:00Z", { ops: ops({ liveCouriers: ["aliclik"], reportedStatus: "PENDING_DELIVERY" }), courier: "aliclik" });
    expect(limaStuck(silent, TODAY)).toMatchObject({ reason: "courier_sin_resultado", since: "2026-12-05" });
  });

  it("la regla lo dice y el MOM §9.6 también", () => {
    expect(limaStuckRule("novedad_con_clienta").hint).toContain("La llamada de la asesora reinicia el reloj, conteste o no.");
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("la última llamada de la asesora reinicia el reloj de «El courier reporta una novedad con la clienta»");
  });
});
