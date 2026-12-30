// El historial de cada variante de reintento Aliclik de Lima (MOM §9.5, «Qué
// tan seguido se entrega cada reintento», owner 06-12-2026): qué variante es
// cada «Aprobar», cómo se cuenta su guía, cómo se clasifica, la lectura con una
// base en memoria y lo que la bandeja enseña.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { CHAIN_REASONS, chainFailureText, parseChainFailureText, type ChainCarrier } from "@/lib/lima-retry-chain";
import { RETRY_VARIANTS } from "@/lib/lima-retry-auto";
import {
  RETRY_HISTORY_DAYS,
  RETRY_HISTORY_GOOD_RATE,
  RETRY_HISTORY_MIN_CLOSED,
  RETRY_HISTORY_POOR_RATE,
  RETRY_HISTORY_TIERS,
  RETRY_HISTORY_TIER_HINT,
  RETRY_HISTORY_TIER_LABEL,
  buildRetryHistory,
  retryEventVariant,
  retryGuideOutcome,
  retryHistoryClosed,
  retryHistoryFraction,
  retryHistoryHint,
  retryHistoryTier,
} from "@/lib/lima-retry-history";
import { loadRetryHistory } from "@/lib/lima-retry-history-access";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("el texto del fallo se puede leer de vuelta", () => {
  it("lo que escribe `chainFailureText` lo lee `parseChainFailureText`, con cada courier y motivo", () => {
    for (const carrier of ["alexis", "urpi", "autoecom", "alidriver"] as ChainCarrier[]) {
      for (const reason of CHAIN_REASONS) {
        const text = chainFailureText({ carrier, reason, at: "2026-11-02T17:00:00Z" });
        expect(parseChainFailureText(text)).toEqual({ carrier, reason });
      }
    }
    // Sin fecha legible el texto no lleva «el dd/mm».
    expect(parseChainFailureText(chainFailureText({ carrier: "urpi", reason: "no_estaba", at: "" }))).toEqual({ carrier: "urpi", reason: "no_estaba" });
  });

  it("un motivo fuera de la cadena, otro texto o nada: null", () => {
    expect(parseChainFailureText(chainFailureText({ carrier: "alexis", reason: "rechazado", at: "2026-11-02T17:00:00Z" }))).toBeNull();
    expect(parseChainFailureText("Falló con Alexis (Grupo GF) el 02/11: no contesta")).toBeNull();
    expect(parseChainFailureText("Se cayó la caja: no contestó")).toBeNull();
    expect(parseChainFailureText("")).toBeNull();
    expect(parseChainFailureText(null)).toBeNull();
  });
});

describe("la variante de cada «Aprobar»", () => {
  const failed = (carrier: ChainCarrier, reason: (typeof CHAIN_REASONS)[number]) => chainFailureText({ carrier, reason, at: "2026-11-02T17:00:00Z" });

  it("la que guarda el hecho manda (automático, y a mano desde el 06-12-2026)", () => {
    expect(retryEventVariant({ variant: "urpi_autoecom:no_estaba", transport: "ALIDRIVER", of: 2, failed: failed("autoecom", "otro") })).toBe("urpi_autoecom:no_estaba");
  });

  it("los hechos a mano anteriores se deducen del transporte, de cuántos es la cadena y del texto del fallo", () => {
    expect(retryEventVariant({ attempt: 2, of: 3, transport: "AUTOECOM", failed: failed("alexis", "no_contesta") })).toBe("alexis_autoecom:no_contesta");
    expect(retryEventVariant({ attempt: 2, of: 3, transport: "AUTOECOM", failed: failed("urpi", "otro") })).toBe("urpi_autoecom:otro");
    expect(retryEventVariant({ attempt: 3, of: 3, transport: "ALIDRIVER", failed: failed("autoecom", "no_estaba") })).toBe("autoecom_alidriver_3:no_estaba");
    // La cadena de dos por ALIDRIVER no es un paso del panel (08-12-2026), pero una persona la
    // puede elegir (26-12-2026): se cuenta aparte, con los hechos de antes y los de ahora.
    expect(retryEventVariant({ attempt: 2, of: 2, transport: "ALIDRIVER", failed: failed("autoecom", "otro") })).toBe("autoecom_alidriver_2:otro");
    expect(retryEventVariant({ variant: "autoecom_alidriver_2:no_contesta" })).toBe("autoecom_alidriver_2:no_contesta");
    expect(RETRY_VARIANTS.some((variant) => variant.startsWith("autoecom_alidriver_2"))).toBe(false);
    // Toda variante que salga es una de las dieciséis del panel.
    for (const variant of RETRY_VARIANTS) expect(retryEventVariant({ variant })).toBe(variant);
  });

  it("lo que no cuadra con la cadena no se cuenta", () => {
    expect(retryEventVariant(null)).toBeNull();
    expect(retryEventVariant({})).toBeNull();
    expect(retryEventVariant({ variant: "inventada:otro" })).toBeNull();
    expect(retryEventVariant({ variant: "autoecom_alidriver_2:inventado" })).toBeNull();
    // AUTOECOM después de AUTOECOM, o ALIDRIVER después de Alexis, no son pasos de la cadena.
    expect(retryEventVariant({ of: 3, transport: "AUTOECOM", failed: failed("autoecom", "otro") })).toBeNull();
    expect(retryEventVariant({ of: 3, transport: "ALIDRIVER", failed: failed("alexis", "otro") })).toBeNull();
    expect(retryEventVariant({ of: 4, transport: "ALIDRIVER", failed: failed("autoecom", "otro") })).toBeNull();
    expect(retryEventVariant({ of: 2, transport: "SWAYP", failed: failed("autoecom", "otro") })).toBeNull();
  });
});

describe("cómo terminó la guía y la clase de la variante", () => {
  it("entregada, en camino o no entregada por su `delivery_status`", () => {
    expect(retryGuideOutcome("entregado")).toBe("delivered");
    expect(retryGuideOutcome("pendiente")).toBe("open");
    expect(retryGuideOutcome("en_ruta")).toBe("open");
    expect(retryGuideOutcome(null)).toBe("open");
    for (const status of ["anulado", "no_entregado", "devuelto"]) expect(retryGuideOutcome(status)).toBe("failed");
  });

  it("cuenta por variante; sin variante no cuenta", () => {
    const history = buildRetryHistory([
      { variant: "autoecom_alidriver_3:otro", deliveryStatus: "anulado" },
      { variant: "autoecom_alidriver_3:otro", deliveryStatus: "entregado" },
      { variant: "autoecom_alidriver_3:otro", deliveryStatus: "en_ruta" },
      { variant: "alexis_autoecom:no_contesta", deliveryStatus: "entregado" },
      { variant: null, deliveryStatus: "entregado" },
    ]);
    expect(history).toEqual({
      "autoecom_alidriver_3:otro": { delivered: 1, failed: 1, open: 1 },
      "alexis_autoecom:no_contesta": { delivered: 1, failed: 0, open: 0 },
    });
    expect(retryHistoryClosed(history["autoecom_alidriver_3:otro"])).toBe(2);
  });

  it("los umbrales: 5 cerradas para decir algo, 30 % o más suele, menos de 15 % casi no", () => {
    expect([RETRY_HISTORY_DAYS, RETRY_HISTORY_MIN_CLOSED, RETRY_HISTORY_GOOD_RATE, RETRY_HISTORY_POOR_RATE]).toEqual([90, 5, 0.3, 0.15]);
    const count = (delivered: number, failed: number, open = 0) => ({ delivered, failed, open });
    expect(retryHistoryTier(undefined)).toBe("sin_datos");
    expect(retryHistoryTier(count(4, 0))).toBe("sin_datos");
    // Las que siguen en camino no completan las cinco.
    expect(retryHistoryTier(count(2, 2, 9))).toBe("sin_datos");
    expect(retryHistoryTier(count(3, 7))).toBe("buena");
    expect(retryHistoryTier(count(29, 71))).toBe("media");
    expect(retryHistoryTier(count(15, 85))).toBe("media");
    expect(retryHistoryTier(count(14, 86))).toBe("baja");
    expect(retryHistoryTier(count(0, 5))).toBe("baja");
  });

  it("las cifras de producción al 06-12-2026 caen donde se le dijo al owner", () => {
    expect(retryHistoryTier({ delivered: 3, failed: 5, open: 0 })).toBe("buena"); // AUTOECOM «no contestó» → ALIDRIVER
    expect(retryHistoryTier({ delivered: 5, failed: 8, open: 0 })).toBe("buena"); // Alexis «no contesta» → AUTOECOM
    expect(retryHistoryTier({ delivered: 3, failed: 65, open: 0 })).toBe("baja"); // AUTOECOM «otro» → ALIDRIVER
    expect(retryHistoryTier({ delivered: 0, failed: 7, open: 0 })).toBe("baja"); // tercer intento «otro»
    expect(retryHistoryTier({ delivered: 0, failed: 1, open: 0 })).toBe("sin_datos");
  });

  it("los textos de la chapa", () => {
    expect(RETRY_HISTORY_TIERS).toEqual(["buena", "media", "baja", "sin_datos"]);
    expect(RETRY_HISTORY_TIER_LABEL).toEqual({ buena: "Suele entregarse", media: "A veces se entrega", baja: "Casi no se entrega", sin_datos: "Pocos datos" });
    expect(Object.keys(RETRY_HISTORY_TIER_HINT)).toEqual([...RETRY_HISTORY_TIERS]);
    expect(retryHistoryFraction({ delivered: 3, failed: 5, open: 2 })).toBe("3 de 8");
    expect(retryHistoryFraction({ delivered: 0, failed: 0, open: 2 })).toBeNull();
    expect(retryHistoryFraction(undefined)).toBeNull();
    expect(retryHistoryHint({ delivered: 3, failed: 5, open: 2 }))
      .toBe("De 8 reintentos con este mismo paso y motivo que salieron por la bandeja en los últimos 90 días, se entregaron 3. Hay 2 más en camino.");
    expect(retryHistoryHint({ delivered: 1, failed: 0, open: 0 }))
      .toBe("De 1 reintento con este mismo paso y motivo que salieron por la bandeja en los últimos 90 días, se entregó 1. Son pocos para clasificarlo (hacen falta 5).");
    expect(retryHistoryHint(undefined)).toBe("Todavía no hay reintentos con este mismo paso y motivo que salieron por la bandeja en los últimos 90 días.");
  });
});

// Una base en memoria con lo justo: filtros en cadena y páginas.
function fakeAdmin(tables: Record<string, Record<string, unknown>[]>, fail: string | null = null) {
  const calls: { table: string; filters: [string, string, unknown][] }[] = [];
  const from = (table: string) => {
    const filters: [string, string, unknown][] = [];
    let range: [number, number] | null = null;
    const run = () => {
      calls.push({ table, filters });
      if (fail === table) return { data: null, error: { message: "sin conexión" } };
      let rows = tables[table] ?? [];
      for (const [op, column, value] of filters) {
        rows = rows.filter((row) => op === "in" ? (value as unknown[]).includes(row[column]) : op === "eq" ? row[column] === value : String(row[column]) >= String(value));
      }
      return { data: range ? rows.slice(range[0], range[1] + 1) : rows, error: null };
    };
    const query: Record<string, unknown> = {
      select: () => query,
      in: (column: string, value: unknown) => { filters.push(["in", column, value]); return query; },
      eq: (column: string, value: unknown) => { filters.push(["eq", column, value]); return query; },
      gte: (column: string, value: unknown) => { filters.push(["gte", column, value]); return query; },
      order: () => query,
      range: (a: number, b: number) => { range = [a, b]; return query; },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  };
  return { admin: { from } as never, calls };
}

describe("la lectura del historial", () => {
  const NOW = new Date("2026-12-06T15:00:00Z");
  const approved = (orderId: string, payload: Record<string, unknown>, at = "2026-11-20T15:00:00Z", storeId = "s1") =>
    ({ id: `${orderId}-${at}`, store_id: storeId, order_id: orderId, kind: "lima_retry_approved", occurred_at: at, payload });
  const guide = (orderId: string, code: string, status: string, extra: Record<string, unknown> = {}) =>
    ({ order_id: orderId, courier: "aliclik", external_order_number: code, guide_code: null, delivery_status: status, ...extra });

  it("une cada reintento a SU guía por el código del hecho, no a cualquier guía del pedido", async () => {
    const failed = chainFailureText({ carrier: "autoecom", reason: "otro", at: "2026-11-10T17:00:00Z" });
    const { admin, calls } = fakeAdmin({
      order_events: [
        approved("o1", { of: 3, transport: "ALIDRIVER", guide: "AL-2", failed }),
        approved("o2", { variant: "alexis_autoecom:no_contesta", auto: true, transport: "AUTOECOM", guide: "al-3" }),
        // Sin código de guía, de otra tienda, de otro tipo y de hace más de 90 días: fuera.
        approved("o3", { of: 3, transport: "ALIDRIVER", guide: null, failed }),
        approved("o4", { variant: "alexis_autoecom:otro", guide: "AL-4" }, "2026-11-20T15:00:00Z", "s9"),
        { ...approved("o5", { variant: "alexis_autoecom:otro", guide: "AL-5" }), kind: "lima_retry_dismissed" },
        approved("o6", { variant: "alexis_autoecom:otro", guide: "AL-6" }, "2026-08-01T15:00:00Z"),
        // Su guía ya no está en Kapta: no se cuenta.
        approved("o7", { variant: "alexis_autoecom:otro", guide: "AL-7" }),
        // AUTOECOM → GF Courier (08-12-2026): su guía es de GF.
        approved("o8", { variant: "autoecom_gfcourier:no_contesta", auto: true, transport: "GF Courier", guide: "GF-8" }),
        approved("o9", { variant: "autoecom_gfcourier:no_contesta", auto: true, transport: "GF Courier", guide: "GF-9" }),
        approved("o10", { variant: "autoecom_gfcourier:no_contesta", auto: true, transport: "GF Courier", guide: "GF-10" }),
      ],
      shipments: [
        // El primer intento del mismo pedido, entregado en otra guía: no es el reintento.
        guide("o1", "AL-1", "entregado"),
        guide("o1", "AL-2", "anulado"),
        guide("o2", "x", "pendiente", { external_order_number: null, guide_code: "AL-3" }),
        guide("o2", "GF-1", "entregado", { courier: "gf_courier" }),
        guide("o4", "AL-4", "entregado"),
        guide("o6", "AL-6", "entregado"),
        // GF deja «pendiente» la guía con incidencia: cuenta como no entregada. Reprogramada, sigue en camino.
        guide("o8", "GF-8", "pendiente", { courier: "gf_courier", reported_status: "INCIDENT:NO_ANSWER" }),
        guide("o9", "GF-9", "entregado", { courier: "gf_courier", reported_status: "DELIVERED" }),
        guide("o10", "GF-10", "pendiente", { courier: "gf_courier", reported_status: "INCIDENT:RESCHEDULE_REQUESTED" }),
      ],
    });
    expect(await loadRetryHistory(admin, ["s1"], NOW)).toEqual({
      "autoecom_alidriver_3:otro": { delivered: 0, failed: 1, open: 0 },
      "alexis_autoecom:no_contesta": { delivered: 0, failed: 0, open: 1 },
      "autoecom_gfcourier:no_contesta": { delivered: 1, failed: 1, open: 1 },
    });
    // Los hechos, por tienda, tipo y fecha; las guías, de Aliclik y de GF Courier.
    expect(calls[0]).toMatchObject({ table: "order_events" });
    expect(calls[0]!.filters).toEqual([["in", "store_id", ["s1"]], ["eq", "kind", "lima_retry_approved"], ["gte", "occurred_at", "2026-09-07T15:00:00.000Z"]]);
    expect(calls.at(-1)!.filters.find(([, column]) => column === "courier")).toEqual(["in", "courier", ["aliclik", "gf_courier"]]);
  });

  it("sin tiendas o sin reintentos no lee guías; una lectura que falla lanza", async () => {
    const none = fakeAdmin({ order_events: [], shipments: [] });
    expect(await loadRetryHistory(none.admin, [], NOW)).toEqual({});
    expect(none.calls).toEqual([]);
    expect(await loadRetryHistory(none.admin, ["s1"], NOW)).toEqual({});
    expect(none.calls.map((c) => c.table)).toEqual(["order_events"]);
    await expect(loadRetryHistory(fakeAdmin({}, "order_events").admin, ["s1"], NOW)).rejects.toThrow("sin conexión");
  });

  it("lee más de una página de hechos", async () => {
    const events = Array.from({ length: 620 }, (_, i) => approved(`o${i}`, { variant: "autoecom_alidriver_3:otro", guide: `AL-${i}` }));
    const shipments = events.map((e, i) => guide(e.order_id, `AL-${i}`, i % 10 === 0 ? "entregado" : "anulado"));
    const history = await loadRetryHistory(fakeAdmin({ order_events: events, shipments }).admin, ["s1"], NOW);
    expect(history).toEqual({ "autoecom_alidriver_3:otro": { delivered: 62, failed: 558, open: 0 } });
  });
});

describe("la bandeja y la pasada lo usan", () => {
  it("cada fila lleva su variante y la pantalla el historial, solo si hay reintentos", () => {
    const access = read("lib/repro-lima-access.ts");
    expect(access).toContain("variant: retryVariantOf(chain),");
    expect(access).toContain("loadRecentRetryHistory(admin, storeIds, now).catch(() => null)");
    expect(access).toContain("...(built.some((row) => row.retryChain) || withRetryOnly ? { retryHistory } : {}),");
  });

  it("«Aprobar» a mano guarda la variante; el automático ya la guardaba", () => {
    const approve = read("lib/lima-retry-approve.ts");
    expect(approve).toContain("const manualVariant = system ? null : retryHistoryVariantOf(input.raw);");
    expect(approve).toContain("...(manualVariant ? { variant: manualVariant } : {}),");
    expect(approve).toContain("payload: system ? { ...payload, auto: true, variant: actor.variant } : payload,");
  });

  it("la fila enseña la chapa con su tono y la cuenta completa para el lector", () => {
    const row = read("components/repro-lima-pending.tsx");
    expect(row).toContain('const HISTORY_TONE: Record<RetryHistoryTier, BadgeTone> = { buena: "ok", media: "info", baja: "warn", sin_datos: "neutral" };');
    expect(row).toContain("{history && chain.variant && <RetryHistoryBadge count={history[chain.variant]} courier={other ? transport : undefined} />}");
    expect(row).toContain("{history && other?.variant && <RetryHistoryBadge count={history[other.variant]} courier={CHAIN_NEXT_LABEL[other.next]} />}");
    expect(row).toContain('<span className="sr-only">. {hint}</span>');
  });

  it("la bandeja filtra por clase, y «Aprobar todos» aprueba solo lo filtrado", () => {
    const board = read("components/repro-lima-board.tsx");
    expect(board).toContain("{RETRY_HISTORY_TIERS.map((tier) => (");
    expect(board).toContain("() => (activeTier ? sorted.filter((row) => tierByOrder.get(row.orderId) === activeTier) : sorted),");
    // La lista de «Aprobar todos» sale de `inQueue`, ya filtrada.
    expect(board).toContain("? inQueue.filter((row) => caseById.get(row.orderId)?.retryChain?.ready)");
    // Un filtro que se quedó sin filas no deja la lista vacía.
    expect(board).toContain("const activeTier = historyTier && tierCounts[historyTier] > 0 ? historyTier : null;");
    expect(board).toContain("retryHistory={retryHistory}");
  });
});
