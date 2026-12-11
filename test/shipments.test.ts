import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import {
  DELIVERY_STATUSES,
  COURIER_REPORT_RESULTS,
  computeReprogramStats,
  reprogramRangeStats,
  limaRangeBounds,
  evaluateAliclikReschedule,
  getFenixDeliverySchedule,
  matchesAliclikRouteFilter,
  reprogramCourierOf,
  aggregateReproDay,
  reproDayActor,
  VOICE_AGENT_KEY,
  VOICE_AGENT_TELNYX_KEY,
  type ReprogramChildRow,
  categoryOf,
  isCallable,
  isTerminal,
  isValidStatus,
  isPending,
  attemptLabel,
  hasShipmentContact,
  isFutureShipmentFollowup,
  isShipmentFollowupDue,
  isShipmentReadyForContact,
  isShipmentReadyForContactToday,
  limaCalendarDayBounds,
  normalizeCity,
  fenixWarehouseKey,
  isFenixCity,
  isFenixDistrict,
  deriveFenixCoverageCity,
  localityMismatch,
  nextShipmentTransition,
  courierReportTransition,
  MAX_INTENTOS,
  noAnswerClosesGuide,
  noAnswerCountedToday,
  REPRO_NO_ANSWER_CLOSE_REASON,
  FENIX_CITIES,
  reconcileDeliveryStatus,
  maxDeliveryDate,
  autoFenixGuideCode,
  effectiveOrderName,
  rescheduleGuideCode,
  shipmentRequiresCourierResult,
  aliclikUpdatedLabel,
  shipmentSearchFilters,
  shipmentSearchTerms,
  CLAIM_TTL_MINUTES,
  SHIPMENT_CLAIM_HEARTBEAT_MS,
  statusSince,
} from "@/lib/shipments";

describe("shipment drawer reservation", () => {
  it("renews before the claim can expire", () => {
    expect(SHIPMENT_CLAIM_HEARTBEAT_MS).toBeGreaterThan(0);
    expect(SHIPMENT_CLAIM_HEARTBEAT_MS).toBeLessThan(CLAIM_TTL_MINUTES * 60_000);
  });
});

describe("shipmentSearchTerms", () => {
  it("finds the same phone with local and Peru country-code formats", () => {
    expect(shipmentSearchTerms("980 123 456").phoneTerms).toEqual([
      "980123456",
      "51980123456",
    ]);
    expect(shipmentSearchTerms("+51 980-123-456").phoneTerms).toEqual([
      "51980123456",
      "980123456",
    ]);
  });

  it("keeps guide and order searches unchanged", () => {
    expect(shipmentSearchTerms("  #KP122570  ")).toEqual({
      text: "#KP122570",
      phoneTerms: [],
    });
  });
});

// Owner, 10-12-2026: «necesito que el buscador me permita buscar por celular, nombre, guía, y no sé qué otra cosa más».
describe("shipmentSearchFilters", () => {
  it("busca el texto en cada número de guía, el pedido, el celular y el nombre", () => {
    const f = shipmentSearchFilters("aur5x2282104");
    for (const col of ["guide_code", "swayp_guide", "external_order_number", "output_code", "olva_tracking", "order_name", "customer_phone", "customer_name"]) {
      expect(f).toContain(`${col}.ilike.%aur5x2282104%`);
    }
  });

  it("el celular también con o sin 51", () => {
    const f = shipmentSearchFilters("987 654 321");
    expect(f).toContain("customer_phone.ilike.%987654321%");
    expect(f).toContain("customer_phone.ilike.%51987654321%");
  });

  it("el nombre con varias palabras, en cualquier orden", () => {
    const f = shipmentSearchFilters("Quispe  Ana");
    expect(f).toContain("customer_name.ilike.%Quispe Ana%");
    expect(f).toContain("and(customer_name.ilike.%quispe%,customer_name.ilike.%ana%)");
    // Una sola palabra no necesita el «todas»; los números no cuentan como palabras del nombre.
    expect(shipmentSearchFilters("quispe").some((x) => x.startsWith("and("))).toBe(false);
    expect(shipmentSearchFilters("#KP 211626").some((x) => x.startsWith("and("))).toBe(false);
  });

  it("nada que rompa el .or(): sin comas ni paréntesis, y menos de 2 letras no busca", () => {
    expect(shipmentSearchFilters("ana, (quispe)").join("|")).not.toMatch(/,\s*\(|\(quispe\)/);
    expect(shipmentSearchFilters("a")).toEqual([]);
  });
});

// Owner, 10-12-2026: «aquí me falta la fecha de la última actualización de Aliclik» (bajo «Motivo anterior»).
describe("aliclikUpdatedLabel", () => {
  const now = Date.parse("2026-12-10T22:30:00Z"); // jue 10/12, 17:30 en Lima
  it("hoy, ayer o el día, en hora de Lima", () => {
    expect(aliclikUpdatedLabel({ courier: "aliclik", api_updated_at: "2026-12-10T22:35:00Z" }, now)).toBe("hoy 17:35");
    expect(aliclikUpdatedLabel({ courier: "aliclik", api_updated_at: "2026-12-09T13:20:00Z" }, now)).toBe("ayer 08:20");
    expect(aliclikUpdatedLabel({ courier: "aliclik", api_updated_at: "2026-12-07T23:20:00Z" }, now)).toMatch(/^lun 07\/12 18:20$/);
  });
  it("sin la fecha de la API o sin Aliclik, nada (la hora del Excel no es la de Aliclik)", () => {
    expect(aliclikUpdatedLabel({ courier: "aliclik", api_updated_at: null, last_report_at: "2026-12-10T15:00:00Z" } as never, now)).toBeNull();
    expect(aliclikUpdatedLabel({ courier: "aliclik" }, now)).toBeNull();
    expect(aliclikUpdatedLabel({ courier: "fenix", api_updated_at: "2026-12-10T22:35:00Z" }, now)).toBeNull();
  });
});

describe("delivery status model", () => {
  it("has the five global states with consistent categories", () => {
    const codes = DELIVERY_STATUSES.map((s) => s.code);
    expect(new Set(codes)).toEqual(
      new Set(["pendiente", "en_ruta", "entregado", "anulado", "transferido"]),
    );
    expect(categoryOf("pendiente")).toBe("pending");
    expect(categoryOf("en_ruta")).toBe("in_route");
    expect(categoryOf("entregado")).toBe("delivered");
    expect(categoryOf("anulado")).toBe("closed");
    expect(categoryOf("transferido")).toBe("transferred");
  });

  it("flags callable/terminal/pending states", () => {
    expect(isCallable("pendiente")).toBe(true);
    expect(isCallable("en_ruta")).toBe(true);
    expect(isCallable("entregado")).toBe(false);
    expect(isCallable("transferido")).toBe(false);
    expect(isTerminal("entregado")).toBe(true);
    expect(isTerminal("anulado")).toBe(true);
    expect(isTerminal("transferido")).toBe(true);
    expect(isTerminal("pendiente")).toBe(false);
    expect(isPending("pendiente")).toBe(true);
    expect(isPending("en_ruta")).toBe(false);
    expect(isValidStatus("nope")).toBe(false);
  });

  it("labels the pending sub-state from the intento counter", () => {
    // «Ingestión» era jerga de importación; lo que la asesora necesita saber es
    // que a esa guía todavía nadie la llamó.
    expect(attemptLabel(0)).toBe("Sin llamar");
    expect(attemptLabel(null)).toBe("Sin llamar");
    expect(attemptLabel(3)).toBe("Intento 3");
    expect(attemptLabel(1)).toBe("Intento 1");
    expect(attemptLabel(7)).toBe("Intento 7"); // guías de antes del tope de 2: no se recortan
  });

  it("distinguishes guides with a logged call", () => {
    expect(hasShipmentContact(null)).toBe(false);
    expect(hasShipmentContact(0)).toBe(false);
    expect(hasShipmentContact(1)).toBe(true);
    expect(hasShipmentContact(7)).toBe(true);
  });

  it("returns contacted guides to the queue when their programmed date is due", () => {
    const now = new Date("2026-07-21T15:00:00.000Z"); // July 21 in Lima
    expect(isShipmentReadyForContact(0, null, now)).toBe(true);
    expect(isShipmentReadyForContact(1, "2026-07-22T00:00:00.000Z", now)).toBe(false);
    expect(isShipmentReadyForContact(1, "2026-07-21T00:00:00.000Z", now)).toBe(true);
    expect(isShipmentReadyForContact(1, "2026-07-20T00:00:00.000Z", now)).toBe(true);
  });

  it("hides guides contacted today and respects future programmed calls", () => {
    const now = new Date("2026-07-21T15:00:00.000Z"); // July 21 in Lima
    expect(isShipmentReadyForContactToday(0, null, now)).toBe(true);
    expect(isShipmentReadyForContactToday(1, null, now)).toBe(false);
    expect(isShipmentReadyForContactToday(0, "2026-07-22T00:00:00.000Z", now)).toBe(false);
    expect(isShipmentReadyForContactToday(0, "2026-07-21T00:00:00.000Z", now)).toBe(true);
    expect(isShipmentReadyForContactToday(1, "2026-07-21T00:00:00.000Z", now)).toBe(false);
  });

  it("uses midnight in Lima for the daily contact interval", () => {
    const evening = new Date("2026-07-22T01:00:00.000Z"); // July 21, 8 p.m. Lima
    expect(limaCalendarDayBounds(evening)).toEqual({
      startIso: "2026-07-21T05:00:00.000Z",
      endIso: "2026-07-22T05:00:00.000Z",
    });
  });

  it("compares programmed dates as Lima calendar days", () => {
    // At 8 p.m. Lima it is already July 21 in UTC, but a July 21 follow-up is
    // still due today and July 22 is still future.
    const evening = new Date("2026-07-22T01:00:00.000Z");
    expect(isShipmentFollowupDue("2026-07-21T00:00:00.000Z", evening)).toBe(true);
    expect(isFutureShipmentFollowup("2026-07-22T00:00:00.000Z", evening)).toBe(true);
    expect(isFutureShipmentFollowup("2026-07-21T00:00:00.000Z", evening)).toBe(false);
    expect(isFutureShipmentFollowup("not-a-date", evening)).toBe(false);
  });
});

describe("evaluateAliclikReschedule", () => {
  const friday = new Date("2026-07-17T15:00:00.000Z");

  it("allows Saturday through the current Friday while attempts stay below 3", () => {
    expect(
      evaluateAliclikReschedule(
        { courier: "aliclik", attempts: 2, serviceDate: "2026-07-11" },
        friday,
      ),
    ).toMatchObject({ eligible: true, cutoffDate: "2026-07-11", today: "2026-07-17" });
  });

  it("blocks 3 or more Aliclik attempts", () => {
    expect(
      evaluateAliclikReschedule(
        { courier: "aliclik", attempts: 3, serviceDate: "2026-07-17" },
        friday,
      ),
    ).toMatchObject({ eligible: false, reason: "three_attempts" });
  });

  it("resets the window on Saturday so the previous Friday moves to Fenix", () => {
    const saturday = new Date("2026-07-18T15:00:00.000Z");
    expect(
      evaluateAliclikReschedule(
        { courier: "aliclik", attempts: 1, serviceDate: "2026-07-17" },
        saturday,
      ),
    ).toMatchObject({ eligible: false, reason: "outside_week", cutoffDate: "2026-07-18" });
    expect(
      evaluateAliclikReschedule(
        { courier: "aliclik", attempts: 1, serviceDate: "2026-07-18" },
        saturday,
      ).eligible,
    ).toBe(true);
  });

  it("fails closed when the Excel omitted attempts or service date", () => {
    expect(
      evaluateAliclikReschedule({ courier: "aliclik", attempts: null, serviceDate: "2026-07-17" }, friday)
        .reason,
    ).toBe("missing_attempts");
    expect(
      evaluateAliclikReschedule({ courier: "aliclik", attempts: 1, serviceDate: null }, friday).reason,
    ).toBe("missing_service_date");
  });
});

describe("matchesAliclikRouteFilter", () => {
  const friday = new Date("2026-07-17T15:00:00.000Z");
  const pendingAliclik = {
    courier: "aliclik",
    statusCategory: "pending",
    attempts: 2,
    serviceDate: "2026-07-11",
  };

  it("separates Aliclik-available guides from guides that require Fenix", () => {
    expect(matchesAliclikRouteFilter(pendingAliclik, "aliclik_available", friday)).toBe(true);
    expect(matchesAliclikRouteFilter(pendingAliclik, "fenix_required", friday)).toBe(false);
    expect(
      matchesAliclikRouteFilter({ ...pendingAliclik, attempts: 3 }, "fenix_required", friday),
    ).toBe(true);
    expect(
      matchesAliclikRouteFilter(
        { ...pendingAliclik, serviceDate: "2026-07-10" },
        "fenix_required",
        friday,
      ),
    ).toBe(true);
  });

  it("does not mix Fenix or non-pending guides into the Aliclik route filters", () => {
    expect(
      matchesAliclikRouteFilter({ ...pendingAliclik, courier: "fenix" }, "fenix_required", friday),
    ).toBe(false);
    expect(
      matchesAliclikRouteFilter(
        { ...pendingAliclik, statusCategory: "in_route" },
        "aliclik_available",
        friday,
      ),
    ).toBe(false);
    expect(matchesAliclikRouteFilter(pendingAliclik, "all", friday)).toBe(true);
  });
});

describe("reprogramCourierOf (filtro Aliclik vs Fénix en 'En ruta')", () => {
  it("marca como Fénix las guías hijas (courier=fenix)", () => {
    expect(reprogramCourierOf({ courier: "fenix", reroute_outcome: null })).toBe("fenix");
    // courier fenix manda aunque tuviera un outcome heredado
    expect(reprogramCourierOf({ courier: "fenix", reroute_outcome: "reprogramado_aliclik" })).toBe(
      "fenix",
    );
  });

  it("marca como Aliclik las guías con reroute_outcome de reprogramación Aliclik", () => {
    expect(reprogramCourierOf({ courier: "aliclik", reroute_outcome: "reprogramado_aliclik" })).toBe(
      "aliclik",
    );
    expect(
      reprogramCourierOf({ courier: "aliclik", reroute_outcome: "reprogramado_aliclik_manual" }),
    ).toBe("aliclik");
  });

  it("devuelve null cuando no hubo reprogramación registrada", () => {
    expect(reprogramCourierOf({ courier: "aliclik", reroute_outcome: null })).toBeNull();
    expect(reprogramCourierOf({ courier: "aliclik", reroute_outcome: "sin_cobertura" })).toBeNull();
    expect(reprogramCourierOf({})).toBeNull();
  });
});

describe("aggregateReproDay (productividad de hoy por asesora)", () => {
  it("cuenta gestiones (call+reroute) y desglosa resultados por new_status", () => {
    const out = aggregateReproDay([
      { agent: "u1", kind: "reroute", newStatus: "en_ruta", shipmentId: "g1" }, // confirmada
      { agent: "u1", kind: "call", newStatus: "pendiente", shipmentId: "g1" }, // no contesta, misma guía
      { agent: "u1", kind: "call", newStatus: "anulado", shipmentId: "g2" }, // cancela
      { agent: "u1", kind: "call", newStatus: "entregado", shipmentId: "g3" }, // entregado
      { agent: "u2", kind: "call", newStatus: null, shipmentId: "g4" }, // programar (sin cierre)
      { agent: null, kind: "call", newStatus: "en_ruta", shipmentId: "g9" }, // sin agente → ignorado
      { agent: "u1", kind: "system", newStatus: null, shipmentId: "g5" }, // kind no-gestión → ignorado
    ]);
    expect(out).toEqual([
      { agent: "u1", gestiones: 4, reprogramadas: 1, anuladas: 1, entregadas: 1, guias: 3, pedidos: 3, reprogramadasGuias: 1, reprogramadasEntregadas: 0 },
      { agent: "u2", gestiones: 1, reprogramadas: 0, anuladas: 0, entregadas: 0, guias: 1, pedidos: 1, reprogramadasGuias: 0, reprogramadasEntregadas: 0 },
    ]);
  });

  it("pedidos cuenta el pedido, no la guía: una reprogramación toca dos guías del mismo pedido", () => {
    const out = aggregateReproDay([
      { agent: "u1", kind: "reroute", newStatus: "transferido", shipmentId: "g1", orderId: "p1" },
      { agent: "u1", kind: "reroute", newStatus: "en_ruta", shipmentId: "h1", orderId: "p1" },
      { agent: "u1", kind: "call", newStatus: null, shipmentId: "g2", orderId: "p2" },
    ]);
    expect(out[0]).toMatchObject({ guias: 3, pedidos: 2 });
  });

  it("entrega real: de las guías que salieron a En ruta, cuántas figuran entregadas", () => {
    const out = aggregateReproDay([
      { agent: "u1", kind: "reroute", newStatus: "en_ruta", shipmentId: "h1", delivered: true },
      { agent: "u1", kind: "reroute", newStatus: "en_ruta", shipmentId: "h2", delivered: false },
      { agent: "u1", kind: "reroute", newStatus: "transferido", shipmentId: "g1", delivered: false },
    ]);
    expect(out[0]).toMatchObject({ reprogramadasGuias: 2, reprogramadasEntregadas: 1 });
  });

  it("ordena por gestiones desc y devuelve [] sin datos", () => {
    expect(aggregateReproDay([])).toEqual([]);
    const out = aggregateReproDay([
      { agent: "a", kind: "call", newStatus: "pendiente", shipmentId: "x" },
      { agent: "b", kind: "call", newStatus: "pendiente", shipmentId: "y" },
      { agent: "b", kind: "reroute", newStatus: "en_ruta", shipmentId: "z" },
    ]);
    expect(out.map((r) => r.agent)).toEqual(["b", "a"]);
  });

  it("el agente de voz (actor nulo) cuenta como «Agente Daaph», al final de la tabla", () => {
    const out = aggregateReproDay([
      { agent: null, kind: "call", newStatus: null, shipmentId: "g1", note: "Agente de voz · No contestó" },
      { agent: null, kind: "call", newStatus: null, shipmentId: "g2", note: "Agente de voz · acepta reenvío" },
      // La salida Swayp que crea el agente: madre transferida + hija en ruta.
      {
        agent: null,
        kind: "reroute",
        newStatus: "transferido",
        shipmentId: "g2",
        note: "Excepción sobre guía anulada AUR5X1. Motivo: Agente de voz: la clienta aceptó el reenvío por teléfono.",
      },
      {
        agent: null,
        kind: "reroute",
        newStatus: "en_ruta",
        shipmentId: "h2",
        note: "Excepción sobre guía anulada AUR5X1. Motivo: Agente de voz: la clienta aceptó el reenvío por teléfono. Esta es la nueva guía activa.",
      },
      { agent: "u1", kind: "call", newStatus: null, shipmentId: "g3" },
    ]);
    expect(out).toEqual([
      { agent: "u1", gestiones: 1, reprogramadas: 0, anuladas: 0, entregadas: 0, guias: 1, pedidos: 1, reprogramadasGuias: 0, reprogramadasEntregadas: 0 },
      { agent: VOICE_AGENT_KEY, gestiones: 4, reprogramadas: 1, anuladas: 0, entregadas: 0, guias: 3, pedidos: 3, reprogramadasGuias: 1, reprogramadasEntregadas: 0 },
    ]);
  });

  it("el reintento automático Aliclik → Swayp no es del agente de voz (03-10-2026)", () => {
    // Le daba al Agente Daaph 6 «reprogramadas» con 10 llamadas y ningún confirma.
    const auto = "Reintento automático Aliclik → Swayp: entrega previa en el mismo domicilio, producto distinto y stock completo.";
    expect(reproDayActor({ agent: null, kind: "reroute", newStatus: "en_ruta", shipmentId: "g", note: auto })).toBeNull();
    expect(
      aggregateReproDay([
        { agent: null, kind: "reroute", newStatus: "transferido", shipmentId: "g", note: auto },
        { agent: null, kind: "reroute", newStatus: "en_ruta", shipmentId: "h", note: auto },
      ]),
    ).toEqual([]);
    // La firma de los otros agentes sigue resolviendo a su fila.
    expect(
      reproDayActor({ agent: null, kind: "reroute", newStatus: "en_ruta", shipmentId: "g", note: "… Motivo: Agente de voz (Telnyx): aceptó" }),
    ).toBe(VOICE_AGENT_TELNYX_KEY);
  });

  it("una fila sin actor que no es del agente no se atribuye a nadie", () => {
    expect(reproDayActor({ agent: null, kind: "call", newStatus: null, shipmentId: "g", note: "Importado" })).toBeNull();
    expect(reproDayActor({ agent: null, kind: "call", newStatus: null, shipmentId: "g" })).toBeNull();
    expect(reproDayActor({ agent: "u1", kind: "call", newStatus: null, shipmentId: "g", note: "Agente de voz" })).toBe("u1");
  });
});

describe("normalizeCity", () => {
  it("collapses Juliaca/Puno and strips accents/casing", () => {
    expect(normalizeCity("Cusco")).toBe("cusco");
    expect(normalizeCity("CUSCO ")).toBe("cusco");
    expect(normalizeCity("Juliaca/Puno")).toBe("juliaca");
    expect(normalizeCity("Juliaca - Puno")).toBe("juliaca");
    expect(normalizeCity("Puno")).toBe("puno");
  });
  it("knows the Fenix coverage set", () => {
    for (const c of FENIX_CITIES) expect(isFenixCity(c)).toBe(true);
    expect(isFenixCity("Tacna")).toBe(false);
    expect(isFenixCity(null)).toBe(false);
  });
  it("Lima y Callao entraron el 14-09-2026; el Callao se sirve desde Lima", () => {
    expect(isFenixCity("Lima")).toBe(true);
    expect(isFenixCity("Callao")).toBe(true);
    expect(normalizeCity("Callao")).toBe("callao");
    expect(fenixWarehouseKey("Callao")).toBe("lima");
    // «Lima - Callao» resuelve a lima, como «Juliaca/Puno» a juliaca.
    expect(normalizeCity("Lima - Callao")).toBe("lima");
  });
  it("reconoce las ciudades del norte y del sur chico", () => {
    expect(normalizeCity("Ica")).toBe("ica");
    expect(normalizeCity("PIURA")).toBe("piura");
    expect(normalizeCity("Chimbote")).toBe("chimbote");
    expect(normalizeCity("Chiclayo")).toBe("chiclayo");
  });
  it("«ica» no se come una palabra que solo la contiene", () => {
    // Es la clave más corta del catálogo y viaja dentro de cadenas combinadas
    // (distrito + ciudad + departamento). Si machara por subcadena, cualquier
    // dirección con «república», «bourbonica» o «Vilcabamba» caería en Ica y el
    // paquete se clasificaría con cobertura de otra ciudad.
    expect(normalizeCity("Republica")).toBe("republica");
    expect(normalizeCity("Vilcabamba")).toBe("vilcabamba");
    expect(isFenixCity("Republica")).toBe(false);
  });
  it("las satélite resuelven a su almacén sin cambiar la ciudad visible", () => {
    // `normalizeCity` sigue devolviendo el destino —el paquete va a Chupaca, no
    // a Huancayo—; quien traduce al almacén es `fenixWarehouseKey`.
    expect(normalizeCity("Chupaca")).toBe("chupaca");
    expect(fenixWarehouseKey("Chupaca")).toBe("huancayo");
    expect(isFenixCity("Chupaca")).toBe(true);
    expect(normalizeCity("San Román")).toBe("san roman");
    expect(fenixWarehouseKey("San Román")).toBe("juliaca");
    expect(isFenixCity("San Román")).toBe(true);
  });
  it("el catálogo de ciudades gana a los alias en una etiqueta que nombre a las dos", () => {
    // «Juliaca, San Román» es la ciudad y su provincia: tiene que quedarse con
    // Juliaca. Por eso los alias se recorren DESPUÉS de FENIX_CITIES.
    expect(normalizeCity("Juliaca, San Román")).toBe("juliaca");
    expect(normalizeCity("Huancayo - Chupaca")).toBe("huancayo");
  });
  it("un distrito dentro de una satélite también encuentra su almacén", () => {
    expect(deriveFenixCoverageCity("Yanacancha", "Chupaca")).toBe("chupaca");
    expect(isFenixCity(deriveFenixCoverageCity("Yanacancha", "Chupaca"))).toBe(true);
  });
  it("lo que la operación descartó no entra por parecido ni por cercanía", () => {
    for (const c of ["Jauja", "Chepén", "Chala", "Tacna", "Iquitos"]) {
      expect(isFenixCity(c)).toBe(false);
    }
  });
  it("puno sigue exactamente como estaba al mudarse a la tabla de alias", () => {
    expect(normalizeCity("Puno")).toBe("puno");
    expect(fenixWarehouseKey("Puno")).toBe("juliaca");
    expect(isFenixCity("Puno")).toBe(true);
  });
  it("las nuevas no le quitan la ciudad a las que ya funcionaban", () => {
    // Van al final del catálogo a propósito: `normalizeCity` se queda con el
    // PRIMER token que encuentra, así que insertarlas antes podría cambiar a
    // qué clave resuelve una dirección que hoy ya resuelve bien.
    expect(normalizeCity("Juliaca/Puno")).toBe("juliaca");
    expect(deriveFenixCoverageCity("Cerro Colorado", "Arequipa")).toBe("arequipa");
    expect(deriveFenixCoverageCity("Wanchaq", "Cusco")).toBe("cusco");
  });
  it("un distrito del departamento de Ica resuelve a la ciudad de cobertura", () => {
    // Misma regla que ya aplicaba a Cusco o Arequipa: el combinado
    // distrito + departamento decide la clave.
    expect(deriveFenixCoverageCity("Chincha Alta", "Ica")).toBe("ica");
    expect(deriveFenixCoverageCity("Chimbote", "Ancash")).toBe("chimbote");
  });
  it("matches Fenix-served districts tolerantly (accents, (cercado), longer names)", () => {
    expect(isFenixDistrict("Cerro Colorado")).toBe(true);
    expect(isFenixDistrict("San Sebastián")).toBe(true); // accents
    expect(isFenixDistrict("Arequipa (Cercado)")).toBe(true); // (cercado) → bare form
    expect(isFenixDistrict("Jose Luis Bustamante")).toBe(true); // shorter than "… y Rivero"
    expect(isFenixDistrict("Miraflores")).toBe(false); // Lima district, not served
    expect(isFenixDistrict(null)).toBe(false);
  });
});

describe("deriveFenixCoverageCity (destino de un pedido Shopify)", () => {
  it("encuentra la ciudad de cobertura en distrito + departamento", () => {
    // Shopify Perú: city = distrito, province = departamento
    expect(deriveFenixCoverageCity("Cerro Colorado", "Arequipa")).toBe("arequipa");
    expect(deriveFenixCoverageCity("Wanchaq", "Cusco")).toBe("cusco");
    expect(deriveFenixCoverageCity("Juliaca", "Puno")).toBe("juliaca");
  });
  it("cae al distrito normalizado cuando no hay ciudad Fenix en el combinado", () => {
    expect(deriveFenixCoverageCity("Pocollay", "Tacna")).toBe("pocollay");
  });
  it("un distrito de Lima con departamento Lima resuelve a lima desde el 14-09-2026", () => {
    // Antes de esa fecha este mismo par caía a «miraflores» porque Lima no
    // era ciudad Fenix. Ahora el departamento manda, como en las demás.
    expect(deriveFenixCoverageCity("Miraflores", "Lima")).toBe("lima");
    expect(deriveFenixCoverageCity("Ventanilla", "Callao")).toBe("callao");
  });
  it("vacío cuando el pedido no tiene distrito ni departamento", () => {
    expect(deriveFenixCoverageCity(null, null)).toBe("");
    expect(deriveFenixCoverageCity("", "")).toBe("");
  });
});

// El Excel del courier manda sobre city/district, pero a dónde va el paquete lo
// decide la dirección de Shopify. Caso real: la guía decía "cusco" y el cliente
// vivía en Juliaca (Puno) — el envío iba a salir a otra ciudad.
describe("localityMismatch (courier vs dirección de Shopify)", () => {
  it("marca el caso real: courier cusco, Shopify Juliaca · Puno", () => {
    expect(localityMismatch("cusco", "Juliaca", "Puno")).toBe(true);
  });

  it("no marca cuando ambos lados resuelven a la misma ciudad de cobertura", () => {
    // El courier ya guarda la clave; Shopify manda distrito + departamento.
    expect(localityMismatch("cusco", "Wanchaq", "Cusco")).toBe(false);
    expect(localityMismatch("arequipa", "Cerro Colorado", "Arequipa")).toBe(false);
  });

  it("tolera que una contenga a la otra, sin gritar por la forma", () => {
    expect(localityMismatch("juliaca", "Juliaca San Roman", "Puno")).toBe(false);
  });

  it("no marca cuando falta el dato de algún lado", () => {
    expect(localityMismatch(null, "Juliaca", "Puno")).toBe(false);
    expect(localityMismatch("cusco", null, null)).toBe(false);
    expect(localityMismatch("", "", "")).toBe(false);
  });

  it("también marca fuera de las ciudades Fenix", () => {
    expect(localityMismatch("miraflores", "Tarma", "Junin")).toBe(true);
  });
});

describe("getFenixDeliverySchedule", () => {
  it("uses the city-wide Fenix hours", () => {
    expect(getFenixDeliverySchedule("Huancayo", null)).toEqual({ hours: "9 a. m.–6 p. m." });
    expect(getFenixDeliverySchedule("Trujillo", "Laredo")).toEqual({ hours: "9 a. m.–5 p. m." });
    expect(getFenixDeliverySchedule("Juliaca/Puno", "Juliaca")).toEqual({ hours: "9 a. m.–4 p. m." });
  });

  it("distinguishes the two Cusco schedules by district", () => {
    expect(getFenixDeliverySchedule("Cusco", "Wanchaq")).toEqual({ hours: "9 a. m.–4 p. m." });
    expect(getFenixDeliverySchedule("Cusco", "San Sebastián")).toEqual({ hours: "10 a. m.–1 p. m." });
    expect(getFenixDeliverySchedule("Cusco", "San Jerónimo")).toEqual({ hours: "10 a. m.–1 p. m." });
  });

  it("shows the matching Arequipa warning without guessing an unknown district", () => {
    expect(getFenixDeliverySchedule("Arequipa", "Cerro Colorado")).toEqual({
      hours: "9 a. m.–1 p. m.",
      note: "Sin express ni retorno",
    });
    expect(getFenixDeliverySchedule("Arequipa", "José Luis Bustamante y Rivero")).toEqual({
      hours: "9 a. m.–6 p. m.",
      note: "No aplica los sábados",
    });
    expect(getFenixDeliverySchedule("Arequipa", "Distrito no informado")).toEqual({
      hours: "Confirmar según distrito",
    });
    expect(getFenixDeliverySchedule("Puno", "Puno")).toBeNull();
  });
});

describe("nextShipmentTransition (gestión flow)", () => {
  it("pending: el primer no_contesta suma un intento", () => {
    const r = nextShipmentTransition("pendiente", "no_contesta", 0);
    expect(r.status).toBe("pendiente");
    expect(r.attempts).toBe(1);
    expect(r.closed).toBe(false);
  });
  // Owner, 11-12-2026: «basta con 2 intentos en días distintos y ahí quedó».
  it("pending: el segundo no_contesta (MAX_INTENTOS = 2) anula", () => {
    expect(MAX_INTENTOS).toBe(2);
    const r = nextShipmentTransition("pendiente", "no_contesta", MAX_INTENTOS - 1);
    expect(r.status).toBe("anulado");
    expect(r.attempts).toBe(MAX_INTENTOS);
    expect(r.closed).toBe(true);
    expect(noAnswerClosesGuide(1)).toBe(true);
    expect(noAnswerClosesGuide(0)).toBe(false);
  });
  it("pending: una guía de antes con más intentos también se cierra con el próximo", () => {
    const r = nextShipmentTransition("pendiente", "no_contesta", 5);
    expect(r.status).toBe("anulado");
    expect(noAnswerClosesGuide(5)).toBe(true);
  });
  it("pending: confirma → en_ruta keeping the intento", () => {
    const r = nextShipmentTransition("pendiente", "confirma", 4);
    expect(r.status).toBe("en_ruta");
    expect(r.attempts).toBe(4);
    expect(r.closed).toBe(false);
  });
  it("programar keeps the current state and intento", () => {
    expect(nextShipmentTransition("pendiente", "programar", 2)).toEqual({
      status: "pendiente",
      attempts: 2,
      deliveredSource: null,
      closed: false,
    });
    expect(nextShipmentTransition("en_ruta", "programar", 4)).toEqual({
      status: "en_ruta",
      attempts: 4,
      deliveredSource: null,
      closed: false,
    });
  });
  it("pending: cancela → anulado", () => {
    expect(nextShipmentTransition("pendiente", "cancela", 1).status).toBe("anulado");
  });
  it("«entregado» ya no es una disposición de llamada: la puerta es el resultado del courier", () => {
    // @ts-expect-error — la disposición no existe; ver lib/shipments.ts y test/envios-una-puerta-a-entregado.test.ts
    const r = nextShipmentTransition("en_ruta", "entregado", 3);
    expect(r.status).not.toBe("entregado");
    expect(r.deliveredSource).toBeNull();
  });
  it("en_ruta: no_contesta returns to pending at the SAME intento", () => {
    const r = nextShipmentTransition("en_ruta", "no_contesta", 2);
    expect(r.status).toBe("pendiente");
    expect(r.attempts).toBe(2); // does not increment
    expect(r.closed).toBe(false);
  });
  it("en_ruta: cancela → anulado", () => {
    expect(nextShipmentTransition("en_ruta", "cancela", 5).status).toBe("anulado");
  });
});

describe("courierReportTransition (reporte Fenix)", () => {
  it("requires a courier result only while the active Fenix guide is En ruta", () => {
    expect(shipmentRequiresCourierResult("fenix", "en_ruta")).toBe(true);
    expect(shipmentRequiresCourierResult("fenix", "pendiente")).toBe(false);
    expect(shipmentRequiresCourierResult("aliclik", "en_ruta")).toBe(false);
  });

  it("maps courier outcomes to operational states without exposing transferido", () => {
    expect(COURIER_REPORT_RESULTS.map((result) => result.code)).toEqual([
      "entregado",
      "no_contesta",
      "reprogramado",
      "en_ruta",
      "cancelado",
    ]);
    const resultingStatuses: string[] = COURIER_REPORT_RESULTS.map((result) => result.resultingStatus);
    expect(resultingStatuses).not.toContain("transferido");
  });

  it("No contesta reopens the guide in Pendiente and clears its delivery date", () => {
    expect(courierReportTransition("no_contesta")).toEqual({
      status: "pendiente",
      outcome: "courier_no_contesta",
      deliveredSource: null,
      closed: false,
      clearScheduledDate: true,
    });
  });

  it("Reprogramado remains En ruta and preserves the new scheduled date", () => {
    expect(courierReportTransition("reprogramado")).toMatchObject({
      status: "en_ruta",
      outcome: "courier_reprogramado",
      clearScheduledDate: false,
    });
    expect(COURIER_REPORT_RESULTS.find((result) => result.code === "reprogramado")?.requiresDate).toBe(true);
  });

  it("Entregado closes by Fenix; Cancelado closes as Anulado", () => {
    expect(courierReportTransition("entregado")).toMatchObject({
      status: "entregado",
      deliveredSource: "fenix",
      closed: true,
    });
    expect(courierReportTransition("cancelado")).toMatchObject({
      status: "anulado",
      deliveredSource: null,
      closed: true,
    });
  });
});

describe("reconcileDeliveryStatus (re-import merge)", () => {
  it("keeps En ruta when the report still says pendiente", () => {
    expect(reconcileDeliveryStatus("en_ruta", "pendiente")).toBe("en_ruta");
  });
  it("adopts a fresh ENTREGADO to close the guide", () => {
    expect(reconcileDeliveryStatus("pendiente", "entregado")).toBe("entregado");
    expect(reconcileDeliveryStatus("en_ruta", "entregado")).toBe("entregado");
  });
  it("never reopens a terminal state", () => {
    expect(reconcileDeliveryStatus("entregado", "pendiente")).toBe("entregado");
    expect(reconcileDeliveryStatus("anulado", "pendiente")).toBe("anulado");
    expect(reconcileDeliveryStatus("entregado", "entregado")).toBe("entregado");
  });
  it("never reverts a transferido guide (highest precedence)", () => {
    expect(reconcileDeliveryStatus("transferido", "entregado")).toBe("transferido");
    expect(reconcileDeliveryStatus("transferido", "pendiente")).toBe("transferido");
  });
  it("keeps pendiente idempotent on re-import (attempts preserved elsewhere)", () => {
    expect(reconcileDeliveryStatus("pendiente", "pendiente")).toBe("pendiente");
  });
  it("takes the incoming status for a brand-new guide (no existing)", () => {
    expect(reconcileDeliveryStatus(null, "pendiente")).toBe("pendiente");
    expect(reconcileDeliveryStatus(undefined, "entregado")).toBe("entregado");
  });
});

describe("maxDeliveryDate (última fecha de entrega, no retrocede)", () => {
  it("se queda con la fecha más reciente sin importar el orden de los args", () => {
    expect(maxDeliveryDate("2026-07-05", "2026-07-21")).toBe("2026-07-21");
    expect(maxDeliveryDate("2026-07-21", "2026-07-05")).toBe("2026-07-21");
  });
  it("un reporte viejo NO retrocede la fecha ya guardada", () => {
    // existente 21/07, entra un reporte con 05/07 → conserva 21/07
    expect(maxDeliveryDate("2026-07-05", "2026-07-21")).toBe("2026-07-21");
  });
  it("usa la que exista cuando la otra es null/undefined/vacía", () => {
    expect(maxDeliveryDate("2026-07-10", null)).toBe("2026-07-10");
    expect(maxDeliveryDate(null, "2026-07-10")).toBe("2026-07-10");
    expect(maxDeliveryDate("  ", "2026-07-10")).toBe("2026-07-10");
    expect(maxDeliveryDate(null, undefined)).toBeNull();
  });
});

describe("autoFenixGuideCode", () => {
  it("appends today's DDMMYYYY to the order name", () => {
    expect(autoFenixGuideCode("#KP118847", new Date(2026, 6, 1))).toBe("#KP11884701072026");
  });
  it("pads single-digit day/month", () => {
    expect(autoFenixGuideCode("#AUR173123", new Date(2026, 0, 5))).toBe("#AUR17312305012026");
  });
  it("returns empty string when there's no order name", () => {
    expect(autoFenixGuideCode(null)).toBe("");
    expect(autoFenixGuideCode(undefined)).toBe("");
    expect(autoFenixGuideCode("  ")).toBe("");
  });
});

describe("rescheduleGuideCode (unique Fenix guide per confirmed reprogramación)", () => {
  it("stamps the operator-picked reprogramación date (UTC calendar day) onto the code", () => {
    // <input type=date> "2026-07-10" → client encodes it as UTC midnight
    const iso = "2026-07-10T00:00:00.000Z";
    expect(rescheduleGuideCode("#KP118847", iso)).toBe("#KP11884710072026");
  });

  it("reads the UTC day even when the ISO carries a time component", () => {
    expect(rescheduleGuideCode("#AUR173123", "2026-01-05T09:30:00.000Z")).toBe("#AUR17312305012026");
  });

  it("produces a DIFFERENT code for a different reprogramación date (so Fenix accepts it)", () => {
    const a = rescheduleGuideCode("#KP118847", "2026-07-10T00:00:00.000Z");
    const b = rescheduleGuideCode("#KP118847", "2026-07-15T00:00:00.000Z");
    expect(a).not.toBe(b);
    expect(b).toBe("#KP11884715072026");
  });

  it("falls back to `now` when no reprogramación date was picked", () => {
    expect(rescheduleGuideCode("#KP118847", null, new Date(2026, 6, 1))).toBe("#KP11884701072026");
    expect(rescheduleGuideCode("#KP118847", "", new Date(2026, 0, 5))).toBe("#KP11884705012026");
  });

  it("falls back to `now` when the reprogramación date is unparseable", () => {
    expect(rescheduleGuideCode("#KP118847", "not-a-date", new Date(2026, 6, 1))).toBe("#KP11884701072026");
  });

  it("returns empty string when there's no order name (caller keeps the manual path)", () => {
    expect(rescheduleGuideCode(null, "2026-07-10T00:00:00.000Z")).toBe("");
    expect(rescheduleGuideCode("  ", "2026-07-10T00:00:00.000Z")).toBe("");
  });
});

describe("statusSince (when the shipment entered its current status)", () => {
  it("returns the occurred_at of the most recent transition INTO the status", () => {
    const calls = [
      { new_status: "pendiente", occurred_at: "2026-07-01T10:00:00Z" },
      { new_status: "en_ruta", occurred_at: "2026-07-03T15:20:00Z" }, // dispatched
      { new_status: null, occurred_at: "2026-07-04T09:00:00Z", note: "nota" } as any,
    ];
    expect(statusSince(calls, "en_ruta")).toBe("2026-07-03T15:20:00Z");
    expect(statusSince(calls, "pendiente")).toBe("2026-07-01T10:00:00Z");
  });

  it("picks the LATEST when a status was entered more than once (re-route back to en_ruta)", () => {
    const calls = [
      { new_status: "en_ruta", occurred_at: "2026-07-02T10:00:00Z" },
      { new_status: "pendiente", occurred_at: "2026-07-03T10:00:00Z" },
      { new_status: "en_ruta", occurred_at: "2026-07-05T12:00:00Z" }, // most recent → wins
    ];
    expect(statusSince(calls, "en_ruta")).toBe("2026-07-05T12:00:00Z");
  });

  it("returns null when the status was never recorded, or calls lack a timestamp", () => {
    expect(statusSince([], "en_ruta")).toBeNull();
    expect(statusSince([{ new_status: "pendiente", occurred_at: "2026-07-01T10:00:00Z" }], "en_ruta")).toBeNull();
    expect(statusSince([{ new_status: "en_ruta" }], "en_ruta")).toBeNull(); // no occurred_at
  });
});

describe("computeReprogramStats · métricas de reprogramación Kapso→Fénix", () => {
  const NOW = Date.parse("2026-07-18T15:00:00Z");
  const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
  const row = (over: Partial<ReprogramChildRow> = {}): ReprogramChildRow => ({
    storeId: "kenku",
    createdAt: daysAgo(2),
    status: "en_ruta",
    ...over,
  });

  it("en curso es el RESTO: transferido/por_preparar no se escapan", () => {
    const s = computeReprogramStats(
      [
        row({ status: "entregado" }),
        row({ status: "anulado" }),
        row({ status: "en_ruta" }),
        row({ status: "pendiente" }),
        row({ status: "transferido" }),
        row({ status: "por_preparar" }),
      ],
      NOW,
    );
    expect(s.historico).toMatchObject({ total: 6, entregados: 1, anulados: 1, enCurso: 4 });
    expect(s.historico.tasa).toBe(0.5); // 1 de 2 cerrados — lo en curso no la toca
  });

  it("sin casos cerrados la tasa es null (no 0)", () => {
    const s = computeReprogramStats([row(), row()], NOW);
    expect(s.historico.tasa).toBeNull();
  });

  it("cuenta Aliclik + Fénix; entregadosFenix es solo los de guía Fénix", () => {
    const s = computeReprogramStats(
      [
        row({ status: "entregado", fenix: true, agent: "u1" }), // entregado por Fénix
        row({ status: "entregado", fenix: false, agent: "u1" }), // entregado por Aliclik
        row({ status: "anulado", fenix: false, agent: "u2" }),
      ],
      NOW,
    );
    expect(s.historico).toMatchObject({ total: 3, entregados: 2, entregadosFenix: 1, anulados: 1 });
    expect(s.historico.tasa).toBe(2 / 3); // 2 entregados de 3 cerrados
    // el asesor u1 hizo 2 reprogramaciones (1 Fénix, 1 Aliclik); ambas cuentan
    expect(s.porAsesor.u1).toMatchObject({ total: 2, entregados: 2, entregadosFenix: 1 });
    expect(s.porAsesor.u2).toMatchObject({ total: 1, anulados: 1, entregadosFenix: 0 });
  });

  it("marca como varados los en-curso con más de 7 días", () => {
    const s = computeReprogramStats([row({ createdAt: daysAgo(10) }), row({ createdAt: daysAgo(2) })], NOW);
    expect(s.historico.enCursoViejos).toBe(1);
  });

  it("last30 filtra por fecha de reprogramación; el histórico lo tiene todo", () => {
    const s = computeReprogramStats(
      [row({ createdAt: daysAgo(40), status: "entregado" }), row({ createdAt: daysAgo(5), status: "anulado" })],
      NOW,
    );
    expect(s.historico.total).toBe(2);
    expect(s.last30).toMatchObject({ total: 1, anulados: 1, entregados: 0 });
  });

  it("split por tienda y 8 semanas con la actual al final", () => {
    const s = computeReprogramStats(
      [row({ storeId: "aurela", status: "entregado" }), row({ storeId: "kenku" })],
      NOW,
    );
    expect(s.porTienda.aurela).toMatchObject({ total: 1, entregados: 1 });
    expect(s.porTienda.kenku).toMatchObject({ total: 1, enCurso: 1 });
    expect(s.semanas).toHaveLength(8);
    // 18/07/2026 es sábado; su lunes local (Lima) es el 13/07 — la última semana.
    expect(s.semanas[7]!.start).toBe("2026-07-13");
    expect(s.semanas[7]!.total).toBe(2);
  });

  it("split por asesor; sin agente cae a 'sin_asignar'", () => {
    const s = computeReprogramStats(
      [
        row({ agent: "u1", status: "entregado" }),
        row({ agent: "u1", status: "anulado" }),
        row({ agent: "u2", status: "en_ruta" }),
        row({ agent: null }),
      ],
      NOW,
    );
    expect(s.porAsesor.u1).toMatchObject({ total: 2, entregados: 1, anulados: 1 });
    expect(s.porAsesor.u1!.tasa).toBe(0.5);
    expect(s.porAsesor.u2).toMatchObject({ total: 1, enCurso: 1 });
    expect(s.porAsesor.sin_asignar).toMatchObject({ total: 1 });
    expect(s.asesorNames).toEqual({}); // los nombres los llena el access layer
  });
});

describe("reprogramRangeStats + limaRangeBounds · cortes por rango del popup", () => {
  // Sábado 18/07/2026, mediodía Lima.
  const NOW = Date.parse("2026-07-18T17:00:00Z");
  const child = (over: Partial<ReprogramChildRow>): ReprogramChildRow => ({
    storeId: "kenku",
    createdAt: "2026-07-18T15:00:00Z", // 10am Lima del 18
    status: "en_ruta",
    agent: "u1",
    ...over,
  });

  it("limaRangeBounds: [00:00 Lima del from, 00:00 Lima del to+1) en UTC", () => {
    const { startMs, endMs } = limaRangeBounds("2026-07-18", "2026-07-18");
    expect(new Date(startMs).toISOString()).toBe("2026-07-18T05:00:00.000Z");
    expect(new Date(endMs).toISOString()).toBe("2026-07-19T05:00:00.000Z");
  });

  it("solo cuenta las guías confirmadas dentro del rango", () => {
    const rows = [
      child({ createdAt: "2026-07-18T15:00:00Z", status: "entregado", agent: "u1" }), // hoy
      child({ createdAt: "2026-07-17T15:00:00Z", status: "anulado", agent: "u2" }), // ayer
      child({ createdAt: "2026-07-10T15:00:00Z", status: "entregado", agent: "u1" }), // fuera
    ];
    const hoy = limaRangeBounds("2026-07-18", "2026-07-18");
    const r = reprogramRangeStats(rows, hoy.startMs, hoy.endMs, NOW);
    expect(r.counts).toMatchObject({ total: 1, entregados: 1 });
    expect(r.porAsesor.u1).toMatchObject({ total: 1, entregados: 1 });
    expect(r.porAsesor.u2).toBeUndefined();
    expect(r.porTienda.kenku).toMatchObject({ total: 1 });

    const semana = limaRangeBounds("2026-07-12", "2026-07-18");
    const r7 = reprogramRangeStats(rows, semana.startMs, semana.endMs, NOW);
    expect(r7.counts.total).toBe(2); // hoy + ayer, no el del 10
  });
});

describe("effectiveOrderName (la copia vacía no debe bloquear un envío vinculado)", () => {
  // 601 envíos vinculados tienen `shipments.order_name` vacío aunque el enlace
  // existe. 189 de ellos están anulados y no se podían reprogramar: la guía
  // Fenix se autogenera desde el número, y el generador leía solo la copia.
  it("usa la copia del envío cuando está", () => {
    expect(effectiveOrderName("#KP118847", "#OTRO")).toBe("#KP118847");
  });

  it("cae al pedido enlazado cuando la copia está vacía", () => {
    expect(effectiveOrderName(null, "#KP131418")).toBe("#KP131418");
    expect(effectiveOrderName("", "#KP131418")).toBe("#KP131418");
    expect(effectiveOrderName("   ", "#KP131418")).toBe("#KP131418");
  });

  it("sin ninguno de los dos, null — no inventa un número", () => {
    expect(effectiveOrderName(null, null)).toBeNull();
    expect(effectiveOrderName("", "  ")).toBeNull();
    expect(effectiveOrderName(undefined, undefined)).toBeNull();
  });

  it("la copia MANDA sobre el enlace: no es una segunda definición", () => {
    // Si difieren, eso es otro problema (un enlace movido sin actualizar la
    // copia) y taparlo acá lo escondería. Esto solo cubre el hueco.
    expect(effectiveOrderName("#VIEJO", "#NUEVO")).toBe("#VIEJO");
  });

  it("y con ella la guía se genera igual que si la copia estuviera llena", () => {
    const iso = "2026-07-10T00:00:00.000Z";
    expect(rescheduleGuideCode(effectiveOrderName(null, "#KP118847"), iso)).toBe(
      rescheduleGuideCode("#KP118847", iso),
    );
  });
});

describe("los DOS botones de guía Fenix resuelven el nombre igual", () => {
  // El cajón tenía dos sitios leyendo `shipment.order_name` por su cuenta:
  // reprogramar un anulado y "Autogenerar" el N° de guía. Arreglar uno solo
  // habría dejado el otro deshabilitado sobre el mismo envío.
  const source = readFileSync(resolve(process.cwd(), "components/shipments.tsx"), "utf8");

  it("el cajón resuelve el nombre una sola vez", () => {
    expect(source).toContain("const drawerOrderName = effectiveOrderName(");
  });

  it("y ningún botón de guía vuelve a leer la copia cruda", () => {
    expect(source).not.toMatch(/rescheduleGuideCode\(\s*(detail\.)?shipment\.order_name/);
    expect(source).not.toContain("disabled={!detail.shipment.order_name}");
  });

  it("el servidor hace la MISMA resolución, no solo el botón", () => {
    // Un botón habilitado que el servidor rechaza es peor que un botón apagado.
    //
    // La comprobación era «acuñar el código local y ver si sale vacío». Al
    // retirar el código local (16-09-2026) pasó a ser directa sobre el nombre,
    // pero la resolución sigue siendo la compartida y eso es lo que se fija.
    // El reenvío vive en lib/swayp-reenvio.ts desde que lo comparte el agente
    // de voz (MOM §11.8).
    const server = readFileSync(resolve(process.cwd(), "lib/swayp-reenvio.ts"), "utf8");
    expect(server).toContain(
      'if (!effectiveOrderName(current.order_name, linkedOrderName)?.trim()) {',
    );
  });
});

// Owner, 11-12-2026: un «No contesta» por día de Lima; el segundo del mismo día no suma.
describe("noAnswerCountedToday", () => {
  const now = new Date("2026-12-11T20:00:00Z"); // 15:00 en Lima
  it("cuenta solo la fila de «No contesta» (call → pendiente) del día de Lima", () => {
    expect(noAnswerCountedToday([{ kind: "call", new_status: "pendiente", occurred_at: "2026-12-11T14:00:00Z" }], now)).toBe(true);
    // 23:30 del día anterior en Lima (04:30Z de hoy) no es hoy.
    expect(noAnswerCountedToday([{ kind: "call", new_status: "pendiente", occurred_at: "2026-12-11T04:30:00Z" }], now)).toBe(false);
    // «Programar», el agente de voz y lo anotado sin sumar dejan nulo: no cuentan.
    expect(noAnswerCountedToday([{ kind: "call", new_status: null, occurred_at: "2026-12-11T14:00:00Z" }], now)).toBe(false);
    expect(noAnswerCountedToday([{ kind: "state_change", new_status: "pendiente", occurred_at: "2026-12-11T14:00:00Z" }], now)).toBe(false);
  });
  it("el motivo del cierre pasa el mínimo del descarte", () => {
    expect(REPRO_NO_ANSWER_CLOSE_REASON).toBe("No contestó en 2 días distintos (Repro Provincia).");
    expect(REPRO_NO_ANSWER_CLOSE_REASON.length).toBeGreaterThanOrEqual(8);
  });
});
