// La ubicación que propone el agente de IA (MOM §42.11 y §9.5, owner
// 06-12-2026): qué clases se ofrecen, cómo se lee de las notas de la rutina y
// del dato de `proponer_ubicacion`, la herramienta del conector, la lectura y
// lo que enseña la bandeja de reintentos.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  AGENT_LOCATION_CLASSES,
  AGENT_LOCATION_CLASS_INLINE,
  AGENT_LOCATION_CLASS_LABEL,
  AGENT_LOCATION_USABLE,
  agentCoordinateOk,
  agentLocationDetails,
  agentLocationMapsUrl,
  agentLocationNoteBody,
  agentLocationOf,
  agentLocationSuggestion,
  parseAgentLocationNote,
} from "@/lib/agent-location";
import { loadAgentLocationSuggestions } from "@/lib/agent-location-access";
import { AGENT_TOOLS } from "@/lib/agent-tools";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("las clases y el punto", () => {
  it("solo «domicilio localizado» y «GPS compartido por la clienta» se ofrecen", () => {
    expect(AGENT_LOCATION_CLASSES).toEqual(["domicilio_localizado", "gps_cliente", "manzana", "calle_sector", "referencia_publica", "no_localizado"]);
    expect(AGENT_LOCATION_USABLE).toEqual(["domicilio_localizado", "gps_cliente"]);
    expect(Object.keys(AGENT_LOCATION_CLASS_LABEL)).toEqual([...AGENT_LOCATION_CLASSES]);
    // Dentro de una frase va en minúscula, salvo la sigla.
    expect(AGENT_LOCATION_CLASS_INLINE.gps_cliente).toBe("GPS compartido por la clienta");
    expect(AGENT_LOCATION_CLASS_INLINE.domicilio_localizado).toBe("domicilio localizado");
  });

  it("el punto tiene que estar en el Perú", () => {
    expect(agentCoordinateOk(-12.0464, -77.0428)).toBe(true);
    expect(agentCoordinateOk(-18.3, -70.3)).toBe(true);
    // Sin signo, invertido o en otro país: un error de tipeo.
    expect(agentCoordinateOk(12.0464, -77.0428)).toBe(false);
    expect(agentCoordinateOk(-77.0428, -12.0464)).toBe(false);
    expect(agentCoordinateOk(-33.45, -70.66)).toBe(false);
    expect(agentCoordinateOk(null, -77)).toBe(false);
    expect(agentCoordinateOk(Number.NaN, -77)).toBe(false);
  });
});

describe("las notas que ya escribía la rutina", () => {
  it("lee la clase por cómo empieza y el punto que sigue a «Coordenadas:»", () => {
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): domicilio localizado con evidencia. Coordenadas: -12.046400, -77.042800 — lote con número a la vista. Fuente: OpenStreetMap. No es confirmación del cliente."))
      .toEqual({ clase: "domicilio_localizado", lat: -12.0464, lng: -77.0428 });
    expect(parseAgentLocationNote("Ubicación (revisión 01-12-2026): GPS compartido por cliente. Coordenadas: -12.1, -76.95000."))
      .toEqual({ clase: "gps_cliente", lat: null, lng: null }); // «-12.1» no tiene tres decimales: no es un punto
    expect(parseAgentLocationNote("Ubicación (revisión 01-12-2026): GPS compartido por el cliente. Coordenadas: -12.1234, -76.9500."))
      .toEqual({ clase: "gps_cliente", lat: -12.1234, lng: -76.95 });
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): referencia pública. Coordenadas: -13.7103, -76.2032 — un colegio."))
      .toMatchObject({ clase: "referencia_publica" });
    expect(parseAgentLocationNote("Ubicación: calle/sector aproximado. Coordenadas: -12.2000, -76.9900.")).toMatchObject({ clase: "calle_sector" });
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): manzana candidata, -12.2000, -76.9900.")).toMatchObject({ clase: "manzana", lat: -12.2 });
    for (const text of ["no localizado", "sin punto sustentado", "sin datos geocodificables", "No localizado / recojo en agencia"]) {
      expect(parseAgentLocationNote(`Ubicación (revisión 05-12-2026): ${text}. Falta GPS del cliente.`)).toEqual({ clase: "no_localizado", lat: null, lng: null });
    }
  });

  it("con dos puntos en el texto manda el de «Coordenadas:»; sin esa palabra, el primero", () => {
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): domicilio localizado con evidencia, a 470 m del parque (-12.3000, -76.8000). Coordenadas: -12.2052, -76.9911."))
      .toEqual({ clase: "domicilio_localizado", lat: -12.2052, lng: -76.9911 });
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): domicilio localizado, -12.2052, -76.9911; referencia en -12.3000, -76.8000."))
      .toEqual({ clase: "domicilio_localizado", lat: -12.2052, lng: -76.9911 });
  });

  it("un punto fuera del Perú no es un punto; lo que no es una nota de ubicación, null", () => {
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): domicilio localizado. Coordenadas: -33.4500, -70.6600."))
      .toEqual({ clase: "domicilio_localizado", lat: null, lng: null });
    expect(parseAgentLocationNote("La clienta pide que la llamen a las 5.")).toBeNull();
    expect(parseAgentLocationNote("Ubicación (revisión 05-12-2026): coordenadas registradas en el pedido.")).toBeNull();
    expect(parseAgentLocationNote("")).toBeNull();
    expect(parseAgentLocationNote(null)).toBeNull();
  });
});

describe("el dato de `proponer_ubicacion` y la sugerencia", () => {
  it("el dato manda sobre el texto; un dato roto cae al texto", () => {
    const body = "Ubicación (revisión 05-12-2026): referencia pública. Coordenadas: -13.7103, -76.2032.";
    expect(agentLocationOf({ body, details: { ubicacion: { clase: "domicilio_localizado", lat: -12.05, lng: -77.04 } } }))
      .toEqual({ clase: "domicilio_localizado", lat: -12.05, lng: -77.04 });
    expect(agentLocationOf({ body, details: { ubicacion: { clase: "inventada", lat: -12.05, lng: -77.04 } } })).toMatchObject({ clase: "referencia_publica" });
    expect(agentLocationOf({ body, details: null })).toMatchObject({ clase: "referencia_publica" });
    // Con clase y sin punto válido: la clase queda, el punto no.
    expect(agentLocationOf({ body, details: { ubicacion: { clase: "gps_cliente", lat: 12, lng: -77 } } })).toEqual({ clase: "gps_cliente", lat: null, lng: null });
  });

  it("manda la ÚLTIMA nota de ubicación: una revisión posterior que no la sustenta quita la sugerencia", () => {
    const domicilio = { body: "Ubicación (revisión 01-12-2026): domicilio localizado con evidencia. Coordenadas: -12.0464, -77.0428.", created_at: "2026-12-01T15:00:00Z" };
    const referencia = { body: "Ubicación (revisión 05-12-2026): referencia pública. Coordenadas: -12.0500, -77.0500.", created_at: "2026-12-05T15:00:00Z" };
    const otra = { body: "La clienta pide que la llamen a las 5.", created_at: "2026-12-06T15:00:00Z" };
    expect(agentLocationSuggestion([domicilio])).toEqual({ clase: "domicilio_localizado", lat: -12.0464, lng: -77.0428, at: "2026-12-01T15:00:00Z" });
    // Una nota que no es de ubicación no cuenta, aunque sea la más nueva.
    expect(agentLocationSuggestion([otra, domicilio])).toMatchObject({ clase: "domicilio_localizado" });
    expect(agentLocationSuggestion([domicilio, referencia])).toBeNull();
    expect(agentLocationSuggestion([referencia, { ...domicilio, created_at: "2026-12-06T10:00:00Z" }])).toMatchObject({ clase: "domicilio_localizado", at: "2026-12-06T10:00:00Z" });
    // Una clase que se ofrece pero sin punto: nada.
    expect(agentLocationSuggestion([{ body: "Ubicación: GPS compartido por cliente.", created_at: "2026-12-06T15:00:00Z" }])).toBeNull();
    expect(agentLocationSuggestion([])).toBeNull();
  });

  it("la nota que escribe Kapta se lee de vuelta igual, para cada clase", () => {
    for (const clase of AGENT_LOCATION_CLASSES) {
      const located = clase !== "no_localizado";
      const body = agentLocationNoteBody({ clase, ...(located ? { lat: -12.04641234, lng: -77.04281234 } : {}), fuente: "OpenStreetMap, lote 12.", pendiente: " falta el piso ", today: "2026-12-06" });
      expect(body.startsWith("Ubicación (revisión 06-12-2026): ")).toBe(true);
      expect(parseAgentLocationNote(body)).toEqual(located ? { clase, lat: -12.046412, lng: -77.042812 } : { clase, lat: null, lng: null });
    }
    expect(agentLocationNoteBody({ clase: "domicilio_localizado", lat: -12.0464, lng: -77.0428, fuente: "OpenStreetMap, lote 12", today: "2026-12-06" }))
      .toBe("Ubicación (revisión 06-12-2026): domicilio localizado. Coordenadas: -12.0464, -77.0428. Fuente: OpenStreetMap, lote 12. No es confirmación del cliente.");
    expect(agentLocationNoteBody({ clase: "gps_cliente", lat: -12.0464, lng: -77.0428, fuente: "ubicación enviada por la clienta", today: "2026-12-06" }))
      .toBe("Ubicación (revisión 06-12-2026): GPS compartido por la clienta. Coordenadas: -12.0464, -77.0428. Fuente: ubicación enviada por la clienta. Lo mandó la clienta; falta que una persona lo confirme.");
    expect(agentLocationDetails({ clase: "domicilio_localizado", lat: -12.04641234, lng: -77.04281234, fuente: " OSM " }))
      .toEqual({ ubicacion: { clase: "domicilio_localizado", lat: -12.046412, lng: -77.042812, fuente: "OSM" } });
    expect(agentLocationDetails({ clase: "no_localizado", fuente: "OSM" })).toEqual({ ubicacion: { clase: "no_localizado", fuente: "OSM" } });
    expect(agentLocationMapsUrl(-12.0464, -77.0428)).toBe("https://www.google.com/maps/search/?api=1&query=-12.0464,-77.0428");
  });
});

describe("`proponer_ubicacion` en el conector", () => {
  const tool = AGENT_TOOLS.find((t) => t.name === "proponer_ubicacion")!;
  const ctx = { tokenId: "t", orgId: "org", userId: "u", label: "Grok", scopes: new Set(["pedidos.nota"]), stores: [{ id: "s1", name: "Kenku" }] } as never;
  const order = { order_id: "o1", store_id: "s1", order_name: "#KP204280", customer_phone: "51900000000" };
  const admin = {
    from: () => {
      const q: Record<string, unknown> = {
        select: () => q, in: () => q, eq: () => q, or: () => q, ilike: () => q, order: () => q, limit: () => q,
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [order], error: null }).then(ok),
        maybeSingle: async () => ({ data: order, error: null }),
      };
      return q;
    },
  };
  const deps = (note = vi.fn(async (..._args: unknown[]) => ({ ok: true as const, data: { estado: "hecha" } }))) => ({
    note,
    deps: { admin: admin as never, now: new Date("2026-12-06T15:00:00Z"), kapsoKey: async () => null, transcript: async () => [], conversationByPhone: async () => null,
      actions: { note, previewWhatsapp: vi.fn(), previewGuide: vi.fn(), confirm: vi.fn() } as never },
  });

  it("es una nota con dato: mismo permiso que `agregar_nota`, y lo dice", () => {
    expect(tool.scope).toBe("pedidos.nota");
    expect(tool.description).toContain("Úsala en vez de `agregar_nota`");
    expect(tool.description).toContain("No cambia la ubicación del pedido ni crea guías");
  });

  it("valida la clase, el punto en el Perú y que no lleguen campos de más", () => {
    const ok = { pedido: "KP204280", clase: "domicilio_localizado", latitud: -12.0464, longitud: -77.0428, fuente: "OpenStreetMap", origen: "rutina" };
    expect(tool.input.safeParse(ok).success).toBe(true);
    expect(tool.input.safeParse({ ...ok, clase: "exacta" }).success).toBe(false);
    expect(tool.input.safeParse({ ...ok, latitud: 12.0464 }).success).toBe(false);
    expect(tool.input.safeParse({ ...ok, longitud: -12.0 }).success).toBe(false);
    expect(tool.input.safeParse({ ...ok, origen: undefined }).success).toBe(false);
    expect(tool.input.safeParse({ ...ok, otro: 1 }).success).toBe(false);
    expect(tool.input.safeParse({ pedido: "KP204280", clase: "no_localizado", fuente: "OpenStreetMap", origen: "rutina" }).success).toBe(true);
  });

  it("deja la nota con el formato de siempre y el dato en `details`", async () => {
    const { note, deps: d } = deps();
    await tool.run(ctx, { pedido: "KP204280", clase: "domicilio_localizado", latitud: -12.0464, longitud: -77.0428, fuente: "OpenStreetMap, lote 12", origen: "rutina" } as never, d);
    expect(note).toHaveBeenCalledTimes(1);
    expect(note.mock.calls[0]![2]).toEqual({
      text: "Ubicación (revisión 06-12-2026): domicilio localizado. Coordenadas: -12.0464, -77.0428. Fuente: OpenStreetMap, lote 12. No es confirmación del cliente.",
      origin: "rutina",
      details: { ubicacion: { clase: "domicilio_localizado", lat: -12.0464, lng: -77.0428, fuente: "OpenStreetMap, lote 12" } },
    });
  });

  it("una clase con punto sin punto se rechaza; «no localizado» va sin él", async () => {
    const { note, deps: d } = deps();
    expect(await tool.run(ctx, { pedido: "KP204280", clase: "gps_cliente", fuente: "WhatsApp", origen: "rutina" } as never, d)).toMatchObject({ ok: false, code: "faltan_datos" });
    expect(note).not.toHaveBeenCalled();
    await tool.run(ctx, { pedido: "KP204280", clase: "no_localizado", fuente: "OpenStreetMap", pendiente: "falta el GPS de la clienta", origen: "rutina" } as never, d);
    expect(note.mock.calls[0]![2]).toMatchObject({
      text: "Ubicación (revisión 06-12-2026): no localizado. Fuente: OpenStreetMap. Pendiente: falta el GPS de la clienta. No es confirmación del cliente.",
      details: { ubicacion: { clase: "no_localizado", fuente: "OpenStreetMap" } },
    });
  });

  it("la nota guarda el dato junto a la acción", () => {
    const flow = read("lib/agent-actions-flow.ts");
    expect(flow).toContain("...(input.details ? { details: input.details } : {}),");
  });
});

describe("la lectura y la bandeja", () => {
  function fakeAdmin(rows: Record<string, unknown>[], fail = false) {
    const calls: [string, string, unknown][][] = [];
    return {
      calls,
      admin: {
        from: (table: string) => {
          const filters: [string, string, unknown][] = [["from", table, null]];
          const q: Record<string, unknown> = {
            select: () => q,
            in: (c: string, v: unknown) => { filters.push(["in", c, v]); return q; },
            eq: (c: string, v: unknown) => { filters.push(["eq", c, v]); return q; },
            ilike: (c: string, v: unknown) => { filters.push(["ilike", c, v]); return q; },
            then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => {
              calls.push(filters);
              const ids = filters.find(([op, c]) => op === "in" && c === "order_id")![2] as string[];
              return Promise.resolve(fail ? { data: null, error: { message: "sin conexión" } } : { data: rows.filter((r) => ids.includes(r.order_id as string)), error: null }).then(ok, ko);
            },
          };
          return q;
        },
      } as never,
    };
  }
  const note = (orderId: string, body: string, at: string, details: Record<string, unknown> | null = null) => ({ order_id: orderId, body, details, created_at: at });

  it("una sugerencia por pedido, solo de notas de ubicación hechas", async () => {
    const { admin, calls } = fakeAdmin([
      note("o1", "Ubicación (revisión 01-12-2026): domicilio localizado con evidencia. Coordenadas: -12.0464, -77.0428.", "2026-12-01T15:00:00Z"),
      note("o2", "Ubicación (revisión 01-12-2026): referencia pública. Coordenadas: -12.0500, -77.0500.", "2026-12-01T15:00:00Z"),
      note("o3", "Ubicación (revisión 01-12-2026): no localizado.", "2026-12-01T15:00:00Z", { ubicacion: { clase: "gps_cliente", lat: -12.2, lng: -76.9 } }),
    ]);
    const out = await loadAgentLocationSuggestions(admin, ["o1", "o2", "o3", "o4", "o1", ""]);
    expect([...out.keys()]).toEqual(["o1", "o3"]);
    expect(out.get("o3")).toEqual({ clase: "gps_cliente", lat: -12.2, lng: -76.9, at: "2026-12-01T15:00:00Z" });
    expect(calls[0]).toEqual([["from", "agent_actions", null], ["in", "order_id", ["o1", "o2", "o3", "o4"]], ["eq", "action", "nota"], ["eq", "status", "hecha"], ["ilike", "body", "ubicaci%"]]);
  });

  it("sin pedidos no lee; una lectura que falla lanza", async () => {
    const none = fakeAdmin([]);
    expect((await loadAgentLocationSuggestions(none.admin, [])).size).toBe(0);
    expect(none.calls).toEqual([]);
    await expect(loadAgentLocationSuggestions(fakeAdmin([], true).admin, ["o1"])).rejects.toThrow("sin conexión");
  });

  it("la bandeja la pide solo para los reintentos sin coordenada, y sin ella sigue igual", () => {
    const access = read("lib/repro-lima-access.ts");
    expect(access).toContain("const unlocated = built.filter((row) => row.retryChain && !row.hasCoordinate);");
    // También las novedades de GF Courier sin coordenada (`retryOnly`, 09-12-2026).
    expect(access).toContain("const unlocatedIds = [...unlocated.map((row) => row.orderId), ...unlocatedOnly];");
    expect(access).toContain("loadAgentLocationSuggestions(admin, unlocatedIds).catch(() => null),");
  });

  it("la fila enseña la clase, el enlace a Maps y «Usar esta ubicación»; el punto no viaja al servidor", () => {
    const row = read("components/repro-lima-pending.tsx");
    expect(row).toContain("? { chain: repro.retryChain, suggestion: repro.hasCoordinate ? null : repro.locationSuggestion ?? null, location: repro.locationStatus }");
    expect(row).toContain("Sin ubicación. El agente propone:");
    expect(row).toContain("href={agentLocationMapsUrl(suggestion.lat, suggestion.lng)}");
    expect(row).toContain('run(() => applyAgentLocation(orderId), "ubicacion")');
    expect(row).toContain('"Usar esta ubicación"');
    // La acción solo recibe el pedido.
    expect(read("app/dashboard/pedidos/repro-lima/retry-actions.ts")).toContain("export async function applyAgentLocation(orderId: string): Promise<RetryActionState> {");
  });
});
