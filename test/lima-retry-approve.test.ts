// El núcleo de «Aprobar» del reintento Aliclik de Lima (MOM §9.5, entregas 2 y
// 3, 04-11-2026): el mismo camino para la persona de la bandeja y para la
// pasada automática. Lo que se prueba: que «Aprobar» sigue diciendo lo mismo
// que antes, que el sistema firma como sistema (actor null, origen
// `reintento_lima`, scope de la organización) y que la simulación no escribe.

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  events: [] as Record<string, unknown>[],
  revalidated: [] as string[],
  preview: null as null | Record<string, unknown>,
  create: null as null | Record<string, unknown>,
  gates: null as null | Record<string, unknown>,
  ctxError: null as string | null,
  calls: { preview: [] as unknown[][], create: [] as unknown[][], context: [] as unknown[][], gates: [] as unknown[][], scope: 0 },
  chain: null as null | Record<string, unknown>,
  raw: null as null | Record<string, unknown>,
  // Lo que `locateRetryOrder` le da a «Aprobar»: por defecto, el pin del pedido.
  located: { coordinate: null } as Record<string, unknown>,
  geocodeKeyStores: [] as string[],
  // «Usar esta ubicación» (06-12-2026): la sugerencia del agente y lo que se guardó.
  suggestion: null as null | Record<string, unknown>,
  suggestionError: false,
  saved: [] as Record<string, unknown>[],
  saveError: null as string | null,
  recomputed: [] as string[][],
  // «Pedir GPS» (09-12-2026): lo que se le pidió a Grok y qué contesta la cola.
  asked: [] as Record<string, unknown>[],
  askResult: "pedida" as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => h.revalidated.push(p) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/shipments", () => ({ limaTodayKey: () => "2026-11-04" }));
vi.mock("@/lib/permissions-access", () => ({ getMasterPermissions: async () => ({ can: () => true }) }));

const fakeAdmin = {
  from: (table: string) => ({
    insert: async (value: Record<string, unknown>) => {
      if (table === "order_events") h.events.push(value);
      return { error: null };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === "stores" ? { org_id: "org1" } : null }) }) }),
  }),
};
const ROW = { order_id: "o1", store_id: "s1", order_name: "#KP1" } as Record<string, unknown>;

vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => fakeAdmin,
  createServerSupabase: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "ana" } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: ROW }) }) }) }),
  }),
}));
vi.mock("@/lib/lima-retry-location", () => ({
  retryGeocodeKeyForStore: async (_admin: unknown, storeId: string) => {
    h.geocodeKeyStores.push(storeId);
    return "k";
  },
  locateRetryOrder: async () => ({ located: h.located, lookedUp: false, quotaHit: false }),
  retryKapsoReader: () => ({ key: async () => null }),
  retryAgentReadForStore: async () => null,
}));
vi.mock("@/lib/agent-location-access", () => ({
  loadAgentLocationSuggestions: async (_admin: unknown, ids: string[]) => {
    if (h.suggestionError) throw new Error("sin conexión");
    return new Map(h.suggestion ? ids.map((id) => [id, h.suggestion]) : []);
  },
}));
vi.mock("@/lib/order-coordinate-save", () => ({
  saveOrderCoordinate: async (_admin: unknown, input: Record<string, unknown>) => {
    if (h.saveError) return h.saveError;
    h.saved.push(input);
    return null;
  },
}));
vi.mock("@/lib/agent-location-requests-server", () => ({
  requestAgentLocation: async (_admin: unknown, input: Record<string, unknown>) => {
    h.asked.push(input);
    return h.askResult;
  },
}));
vi.mock("@/lib/order-master", () => ({
  recomputeOrderMasterSafe: async (_admin: unknown, ids: string[]) => { h.recomputed.push(ids); },
}));
vi.mock("@/lib/repro-lima-access", () => ({
  loadReproFacts: async () => new Map([["o1", { open: null, episode: { key: "e" }, retryChain: h.raw }]]),
  retryChainOf: () => h.chain,
}));
vi.mock("@/lib/aliclik-guide", () => ({
  aliclikReadScopeFor: async () => {
    h.calls.scope += 1;
    return { scope: { client: fakeAdmin, storeIds: ["s1"] } };
  },
  aliclikContextFor: async (...args: unknown[]) => {
    h.calls.context.push(args);
    return h.ctxError ? { error: h.ctxError } : { ctx: { userId: args[1], row: args[0] } };
  },
  previewAliclikGuideFor: async (...args: unknown[]) => {
    h.calls.preview.push(args);
    return h.preview;
  },
  createAliclikGuideFor: async (...args: unknown[]) => {
    h.calls.create.push(args);
    return h.create;
  },
  aliclikCreateGates: async (...args: unknown[]) => {
    h.calls.gates.push(args);
    return h.gates;
  },
  aliclikRecipientBlock: (row: { customer_phone?: string | null; address?: string | null }) =>
    row.customer_phone === "" ? "El pedido no tiene un teléfono válido, y Aliclik lo exige." : null,
}));

import { approveLimaRetry } from "@/lib/lima-retry-approve";
import { applyAgentLocation, approveAliclikRetry, findRetryLocation } from "@/app/dashboard/pedidos/repro-lima/retry-actions";
import { RETRY_OUTCOMES_COUNTED, autoRetryMotive } from "@/lib/lima-retry-auto";

const RAW = {
  state: "siguiente",
  attempt: 2,
  of: 3,
  next: "autoecom",
  failed: { carrier: "alexis", reason: "no_contesta", at: "2026-11-02T17:00:00Z" },
  startedAt: "2026-11-02T17:00:00Z",
} as const;
const CHAIN = { attempt: 2, of: 3, next: "autoecom" as const, failedText: "Falló con Alexis (Grupo GF) el 02/11: no contesta", variant: "alexis_autoecom:no_contesta" as const, inOffice: false, ready: true, aliclikOpen: false };
const AUTOECOM = { transportId: 7, transportName: "AUTOECOM", deliveryCost: 9, selectable: true };

beforeEach(() => {
  h.events = [];
  h.revalidated = [];
  h.calls = { preview: [], create: [], context: [], gates: [], scope: 0 };
  h.gates = { ok: true, riskExceptionReason: null, risk: { requirement: "ninguno" } };
  h.ctxError = null;
  h.preview = { ok: true, collectTotal: 120, couriers: [AUTOECOM] };
  h.create = { orderNumber: "AL-1" };
  h.chain = { ...CHAIN };
  h.raw = { ...RAW };
  h.located = { coordinate: null };
  h.geocodeKeyStores = [];
  h.suggestion = null;
  h.suggestionError = false;
  h.saved = [];
  h.saveError = null;
  h.recomputed = [];
  delete ROW.latitude;
  delete ROW.longitude;
});

const system = (extra: Record<string, unknown> = {}) => approveLimaRetry({
  admin: fakeAdmin as never, row: ROW as never, chain: CHAIN, raw: RAW as never,
  actor: { system: true, variant: "alexis_autoecom:no_contesta" }, today: "2026-11-04", ...extra,
});

describe("«Usar esta ubicación»: la que propuso el agente de IA (owner, 06-12-2026)", () => {
  const SUGGESTION = { clase: "domicilio_localizado", lat: -12.0464, lng: -77.0428, at: "2026-11-03T15:00:00Z" };

  it("guarda el punto que se vuelve a leer en el servidor, lo deja en la Actividad y recalcula; no crea la guía", async () => {
    h.suggestion = SUGGESTION;
    expect(await applyAgentLocation("o1")).toEqual({ notice: "Ubicación guardada. Ya se puede aprobar el reintento.", done: true });
    expect(h.saved).toEqual([{ orderId: "o1", storeId: "s1", userId: "ana", lat: -12.0464, lng: -77.0428 }]);
    expect(h.events).toEqual([expect.objectContaining({
      order_id: "o1", store_id: "s1", kind: "comment", comment_type: "ubicacion", actor: "ana", source: "manual",
      note: "Ubicación tomada de la que propuso el agente de IA (domicilio localizado), aceptada en Reintentos Aliclik. coordenadas: -12.0464, -77.0428",
      payload: { agent_location: { clase: "domicilio_localizado", at: "2026-11-03T15:00:00Z" } },
    })]);
    expect(h.recomputed).toEqual([["o1"]]);
    expect(h.revalidated).toEqual(["/dashboard/pedidos/repro-lima", "/dashboard/pedidos"]);
    // No cotiza ni crea nada en Aliclik.
    expect(h.calls.preview).toEqual([]);
    expect(h.calls.create).toEqual([]);
  });

  it("sin sugerencia, con el pedido ya ubicado o sin poder leer, no guarda nada", async () => {
    expect(await applyAgentLocation("o1")).toMatchObject({ error: expect.stringContaining("ya no propone una ubicación utilizable"), done: true });
    h.suggestion = SUGGESTION;
    ROW.latitude = -12.1;
    ROW.longitude = -77.0;
    expect(await applyAgentLocation("o1")).toMatchObject({ error: "Este pedido ya tiene ubicación. Recarga la lista.", done: true });
    delete ROW.latitude;
    delete ROW.longitude;
    h.suggestionError = true;
    expect(await applyAgentLocation("o1")).toEqual({ error: "No se pudo leer la ubicación que propuso el agente. Intenta de nuevo." });
    h.suggestionError = false;
    h.saveError = "No se pudo guardar la ubicación: sin conexión";
    expect(await applyAgentLocation("o1")).toEqual({ error: "No se pudo guardar la ubicación: sin conexión" });
    expect(h.saved).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.recomputed).toEqual([]);
  });
});

describe("«Aprobar» dice lo mismo que antes de la entrega 3", () => {
  it("crea con el motivo de la bandeja, sin scope ni origen, y firma con la persona", async () => {
    expect(await approveAliclikRetry("o1")).toEqual({ notice: "Guía con AUTOECOM creada: AL-1.", done: true });
    expect(h.calls.context[0]?.[1]).toBe("ana");
    expect(h.calls.preview[0]).toHaveLength(2);
    expect(h.calls.create[0]).toHaveLength(2);
    expect((h.calls.create[0]![1] as { motivoSalidaAdicional: string }).motivoSalidaAdicional)
      .toBe(`Reintento Aliclik 2 de 3 aprobado en Repro Lima. ${CHAIN.failedText}.`);
    expect(h.calls.scope).toBe(0);
    // Las compuertas de la simulación no se corren aparte al crear: las corre la creación.
    expect(h.calls.gates).toEqual([]);
    expect(h.events).toEqual([expect.objectContaining({
      kind: "lima_retry_approved", actor: "ana", source: "manual",
      reason: "Reintento Aliclik 2 de 3 aprobado: guía con AUTOECOM (AL-1).",
      // Desde el 06-12-2026 «Aprobar» a mano también guarda la variante: con ella se cuenta su historial.
      payload: { attempt: 2, of: 3, transport: "AUTOECOM", guide: "AL-1", failed: CHAIN.failedText, variant: "alexis_autoecom:no_contesta" },
    })]);
    expect(h.revalidated).toEqual(["/dashboard/pedidos/repro-lima", "/dashboard/pedidos"]);
  });

  it("con la guía que falló todavía abierta en Aliclik no cotiza ni crea: dice que espera", async () => {
    h.chain = { ...CHAIN, ready: false, aliclikOpen: true };
    const result = await approveAliclikRetry("o1");
    expect(result.error).toContain("Aliclik todavía no cierra la guía que falló");
    expect(result.done).toBeUndefined();
    expect(h.events).toEqual([]);
  });

  it("fuera de la cadena, o el mismo día del fallo", async () => {
    h.chain = null;
    expect(await approveAliclikRetry("o1")).toEqual({
      error: "Este pedido ya no está en la cadena (se entregó, se acordó otra cosa en Repro Lima o venció). Recarga la lista.", done: true,
    });
    h.chain = { ...CHAIN, ready: false };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "El intento falló hoy: el reintento sale otro día. Apruébalo desde mañana." });
  });

  it("sin el transporte pasa a Repro Lima con el hecho de siempre", async () => {
    h.preview = { ok: true, collectTotal: 120, couriers: [{ ...AUTOECOM, transportName: "ALIDRIVER" }] };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "Aliclik no ofrece AUTOECOM para esta dirección. El pedido pasa a Repro Lima.", done: true });
    expect(h.events).toEqual([expect.objectContaining({
      kind: "lima_retry_dismissed", actor: "ana", source: "manual",
      reason: "Aliclik no ofrece AUTOECOM para esta dirección: pasa a Repro Lima.",
      payload: { attempt: 2, of: 3, transport: "AUTOECOM", why: "sin_transporte" },
    })]);
    expect(h.revalidated).toHaveLength(2);
  });

  it("no seleccionable, contexto, cotización y errores de creación", async () => {
    h.preview = { ok: true, couriers: [{ ...AUTOECOM, selectable: false, reason: "Cerrado hoy." }] };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "Cerrado hoy." });
    h.preview = { ok: true, couriers: [{ ...AUTOECOM, selectable: false }] };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "AUTOECOM no se puede agendar ahora. Vuelve a aprobar más tarde." });
    h.preview = { ok: false };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "No se pudo cotizar el envío." });
    h.ctxError = "Agencia no va por Aliclik.";
    expect(await approveAliclikRetry("o1")).toEqual({ error: "Agencia no va por Aliclik." });
    h.ctxError = null;
    h.preview = { ok: true, collectTotal: 120, couriers: [AUTOECOM] };
    h.create = { error: "Monto distinto." };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "Monto distinto. Si hace falta un motivo o una excepción, créala desde la ficha del pedido." });
    h.create = { error: "Otra creación en curso.", locked: true };
    expect(await approveAliclikRetry("o1")).toEqual({ error: "Otra creación en curso." });
    expect(h.events).toEqual([]);
    expect(h.revalidated).toEqual([]);
  });
});

describe("dos opciones: GF Courier o ALIDRIVER (owner, 26-12-2026)", () => {
  const ALIDRIVER = { transportId: 9, transportName: "ALIDRIVER", deliveryCost: 11, selectable: true };
  const FAILED = "Falló con Aliclik AUTOECOM el 02/11: no contestó";
  const two = (alternative: Record<string, unknown> = {}) => {
    h.raw = { ...RAW, of: 2, next: "gf_courier", failed: { carrier: "autoecom", reason: "no_contesta", at: "2026-11-02T17:00:00Z" } };
    h.chain = {
      ...CHAIN, of: 2, next: "gf_courier", failedText: FAILED, variant: "autoecom_gfcourier:no_contesta",
      alternative: { next: "alidriver", variant: "autoecom_alidriver_2:no_contesta", ready: true, aliclikOpen: false, ...alternative },
    };
    h.preview = { ok: true, collectTotal: 120, couriers: [AUTOECOM, ALIDRIVER] };
  };

  it("con ALIDRIVER crea la guía de Aliclik y el hecho lleva su propia variante", async () => {
    two();
    expect(await approveAliclikRetry("o1", "alidriver")).toEqual({ notice: "Guía con ALIDRIVER creada: AL-1.", done: true });
    expect((h.calls.create[0]![1] as { transportId: number }).transportId).toBe(9);
    expect(h.events).toEqual([expect.objectContaining({
      kind: "lima_retry_approved", actor: "ana",
      reason: "Reintento Aliclik 2 de 2 aprobado: guía con ALIDRIVER (AL-1).",
      payload: { attempt: 2, of: 2, transport: "ALIDRIVER", guide: "AL-1", failed: FAILED, variant: "autoecom_alidriver_2:no_contesta" },
    })]);
  });

  it("si Aliclik no ofrece ALIDRIVER, el pedido se queda en la bandeja: le queda GF Courier", async () => {
    two();
    h.preview = { ok: true, collectTotal: 120, couriers: [AUTOECOM] };
    expect(await approveAliclikRetry("o1", "alidriver")).toEqual({ error: "Aliclik no ofrece ALIDRIVER para esta dirección. Puedes aprobarlo con GF Courier." });
    expect(h.events).toEqual([]);
    expect(h.revalidated).toEqual([]);
  });

  it("con la guía que falló abierta en Aliclik, ALIDRIVER espera", async () => {
    two({ ready: false, aliclikOpen: true });
    expect((await approveAliclikRetry("o1", "alidriver")).error).toContain("Aliclik todavía no cierra la guía que falló");
    expect(h.calls.preview).toEqual([]);
  });

  it("sin GPS, ALIDRIVER dice por qué y no cotiza", async () => {
    two();
    h.located = { miss: "sin_edificio" };
    expect((await approveAliclikRetry("o1", "alidriver")).error).toContain("Google no dio el edificio");
    expect(h.calls.preview).toEqual([]);
  });

  it("un courier que la fila ya no ofrece no crea nada con otro", async () => {
    const gone = { error: "Este pedido ya no ofrece ese courier: su reintento cambió. Recarga la lista.", done: true };
    expect(await approveAliclikRetry("o1", "alidriver")).toEqual(gone);
    expect(await approveAliclikRetry("o1", "gf_courier")).toEqual(gone);
    expect(h.calls.preview).toEqual([]);
    // El de la regla, dicho o sin decir, es el de siempre.
    expect(await approveAliclikRetry("o1", "autoecom")).toMatchObject({ notice: "Guía con AUTOECOM creada: AL-1." });
  });

  it("«Pedir GPS» también busca en esa fila", async () => {
    two();
    expect((await findRetryLocation("o1")).notice).toBe("El pedido ya tiene su GPS: se puede aprobar.");
  });
});

describe("la pasada automática por el mismo núcleo", () => {
  it("lee con el scope de la organización, sin persona, con el origen reintento_lima", async () => {
    expect(await system()).toEqual({ outcome: "creada", transport: "AUTOECOM", guide: "AL-1" });
    expect(h.calls.scope).toBe(1);
    expect(h.calls.context[0]?.[1]).toBeNull();
    expect(h.calls.preview[0]?.[2]).toEqual({ client: fakeAdmin, storeIds: ["s1"] });
    const [, input, scope, origin] = h.calls.create[0]!;
    const motive = autoRetryMotive(RAW as never, CHAIN.failedText);
    expect((input as { motivoSalidaAdicional: string }).motivoSalidaAdicional).toBe(motive);
    expect(motive).toContain("automático (regla encendida en Automatizaciones)");
    expect(scope).toEqual({ client: fakeAdmin, storeIds: ["s1"] });
    expect(origin).toEqual({ kind: "reintento_lima", scheduledOn: "2026-11-04", reason: motive });
    expect(h.events).toEqual([expect.objectContaining({
      kind: "lima_retry_approved", actor: null, source: "system",
      reason: "Reintento Aliclik 2 de 3 automático: guía con AUTOECOM (AL-1).",
      payload: expect.objectContaining({ auto: true, variant: "alexis_autoecom:no_contesta", guide: "AL-1" }),
    })]);
  });

  it("un scope ya resuelto no se vuelve a leer", async () => {
    await system({ scope: { client: fakeAdmin, storeIds: ["s1", "s2"] } });
    expect(h.calls.scope).toBe(0);
  });

  it("candado → en curso, timeout → incierto, rechazo → fallo", async () => {
    h.create = { error: "x", locked: true };
    expect(await system()).toMatchObject({ outcome: "en_curso", locked: true });
    h.create = { error: "x", timedOut: true };
    expect(await system()).toMatchObject({ outcome: "incierto", error: "x", kaptaBlock: false });
    h.create = { error: "x" };
    expect(await system()).toMatchObject({ outcome: "fallo", stage: "creacion", kaptaBlock: false });
    expect(h.events).toEqual([]);
  });

  it("una regla de Kapta en la creación se distingue de un rechazo de Aliclik", async () => {
    h.create = { error: "Aliclik exige un adelanto validado…", kaptaBlock: true };
    expect(await system()).toMatchObject({ outcome: "fallo", stage: "creacion", kaptaBlock: true });
    h.create = { error: "Aliclik rechazó el pedido: sin stock" };
    expect(await system()).toMatchObject({ outcome: "fallo", kaptaBlock: false });
  });

  it("creada en Aliclik pero sin guardar en Kapta → incierto con su código (cuenta para el tope)", async () => {
    h.create = { orderNumber: "AL-7", error: "El pedido se creó en Aliclik (AL-7) pero no se pudo guardar la guía: x" };
    expect(await system()).toEqual({
      outcome: "incierto", stage: "creacion", transport: "AUTOECOM", locked: false, kaptaBlock: false, guide: "AL-7",
      error: "El pedido se creó en Aliclik (AL-7) pero no se pudo guardar la guía: x",
    });
    expect(RETRY_OUTCOMES_COUNTED).toContain("incierto");
    // No es una guía creada: no deja el hecho de aprobado.
    expect(h.events).toEqual([]);
  });

  it("«Aprobar» sigue diciendo lo mismo cuando la guía quedó en Aliclik sin guardar", async () => {
    h.create = { orderNumber: "AL-7", error: "El pedido se creó en Aliclik (AL-7) pero no se pudo guardar la guía: x" };
    expect(await approveAliclikRetry("o1")).toEqual({
      error: "El pedido se creó en Aliclik (AL-7) pero no se pudo guardar la guía: x Si hace falta un motivo o una excepción, créala desde la ficha del pedido.",
    });
  });

  it("sin transporte deja el hecho como sistema", async () => {
    h.preview = { ok: true, couriers: [] };
    expect(await system()).toEqual({ outcome: "sin_transporte", transport: "AUTOECOM" });
    expect(h.events).toEqual([expect.objectContaining({ kind: "lima_retry_dismissed", actor: null, source: "system" })]);
  });

  it("la simulación pasa por las compuertas de Kapta de la creación, con lo mismo que usará Activo", async () => {
    h.gates = { ok: false, error: "Este cliente rechazó en la puerta 2 pedidos.", kaptaBlock: true };
    expect(await system({ dry: true })).toEqual({
      outcome: "fallo", stage: "compuertas", transport: "AUTOECOM", kaptaBlock: true,
      error: "Activo no la crearía: Este cliente rechazó en la puerta 2 pedidos, y lo pasaría a Repro Lima.",
    });
    const [, input, scope, origin] = h.calls.gates[0]!;
    const motive = autoRetryMotive(RAW as never, CHAIN.failedText);
    expect(input).toMatchObject({ transportId: 7, motivoSalidaAdicional: motive, expectedCollectTotal: 120 });
    expect(scope).toEqual({ client: fakeAdmin, storeIds: ["s1"] });
    expect(origin).toEqual({ kind: "reintento_lima", scheduledOn: "2026-11-04", reason: motive });
    // Las compuertas pasan pero falta el teléfono: tampoco la crearía.
    h.gates = { ok: true, riskExceptionReason: null, risk: { requirement: "ninguno" } };
    const sinTelefono = await approveLimaRetry({
      admin: fakeAdmin as never, row: { ...ROW, customer_phone: "" } as never, chain: CHAIN, raw: RAW as never,
      actor: { system: true, variant: "alexis_autoecom:no_contesta" }, today: "2026-11-04", dry: true,
    });
    expect(sinTelefono).toMatchObject({
      outcome: "fallo", stage: "compuertas", kaptaBlock: true,
      error: "Activo no la crearía: El pedido no tiene un teléfono válido, y Aliclik lo exige, y lo pasaría a Repro Lima.",
    });
    // Un «no se pudo leer» no es una regla: Activo lo reintentaría, y la simulación lo dice.
    h.gates = { ok: false, error: "No se pudieron leer las salidas del pedido: sin conexión", kaptaBlock: false };
    expect(await system({ dry: true })).toEqual({
      outcome: "fallo", stage: "compuertas", transport: "AUTOECOM", kaptaBlock: false,
      error: "No se pudo comprobar: No se pudieron leer las salidas del pedido: sin conexión (Activo lo reintentaría).",
    });
    expect(h.calls.create).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("la simulación cotiza y elige, pero no crea ni escribe", async () => {
    expect(await system({ dry: true })).toEqual({ outcome: "simulada", transport: "AUTOECOM", detail: "AUTOECOM S/ 9 · cobrar S/ 120.00" });
    h.preview = { ok: true, couriers: [] };
    expect(await system({ dry: true })).toEqual({ outcome: "sin_transporte", transport: "AUTOECOM" });
    h.preview = { ok: true, couriers: [{ ...AUTOECOM, selectable: false }] };
    expect(await system({ dry: true })).toMatchObject({ outcome: "no_seleccionable" });
    expect(h.calls.create).toEqual([]);
    expect(h.events).toEqual([]);
  });
});

describe("la ubicación (05-11-2026): «Sin ubicación» y la coordenada de Google, solo del sistema", () => {
  const GOOGLE = { value: "-12.1211, -77.0297", source: "google" as const };
  const NO_COORD = {
    ok: false, needsCoordinate: true,
    error: "Este pedido no tiene coordenada, y Aliclik la exige para cotizar y crear. Pega el enlace de Google Maps que mandó la clienta.",
  };

  it("sin coordenada, el sistema dice «Sin ubicación» (no un fallo)", async () => {
    h.preview = NO_COORD;
    expect(await system()).toMatchObject({ outcome: "sin_ubicacion", stage: "ubicacion", transport: "AUTOECOM", error: expect.stringContaining("no tiene coordenada") });
    expect(await system({ dry: true })).toMatchObject({ outcome: "sin_ubicacion" });
    expect(h.calls.create).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("«Aprobar» sin coordenada ni Google dice por qué y no cotiza (owner, 08-11-2026: «mismo candado»)", async () => {
    h.located = { miss: "apagado" };
    expect(await approveAliclikRetry("o1")).toEqual({
      error: "Sin coordenada: la ubicación por dirección (Google) está apagada o Lima no está medida (Automatizaciones). Para crearla, pega el enlace de Google Maps de la clienta en la ficha del pedido («Corregir ubicación»).",
    });
    expect(h.geocodeKeyStores).toEqual(["s1"]);
    expect(h.calls.preview).toEqual([]);
  });

  it("«Aprobar» con el edificio de Google cotiza y crea con él, y lo dice", async () => {
    h.located = { coordinate: GOOGLE };
    expect(await approveAliclikRetry("o1")).toEqual({
      notice: "Guía con AUTOECOM creada: AL-1. Con la ubicación por dirección (Google, edificio).", done: true,
    });
    expect(h.calls.preview[0]![1]).toEqual({ modality: "cod", coordinate: GOOGLE.value });
    expect(h.calls.create[0]![1]).toMatchObject({ coordinate: GOOGLE.value });
    expect(h.events).toEqual([expect.objectContaining({ kind: "lima_retry_approved", payload: expect.objectContaining({ coordinate_source: "google" }) })]);
  });

  it("la coordenada de Google va a la cotización Y a la creación, y queda escrito de dónde salió", async () => {
    expect(await system({ coordinate: GOOGLE })).toEqual({
      outcome: "creada", transport: "AUTOECOM", guide: "AL-1", coordinateNote: "Con la ubicación por dirección (Google, edificio).",
    });
    expect(h.calls.preview[0]![1]).toEqual({ modality: "cod", coordinate: GOOGLE.value });
    expect(h.calls.create[0]![1]).toMatchObject({ coordinate: GOOGLE.value, transportId: 7 });
    expect(h.events).toEqual([expect.objectContaining({
      kind: "lima_retry_approved", payload: expect.objectContaining({ coordinate_source: "google", auto: true }),
    })]);
    // En la simulación, el detalle lo dice.
    expect(await system({ coordinate: GOOGLE, dry: true })).toEqual({
      outcome: "simulada", transport: "AUTOECOM", detail: "AUTOECOM S/ 9 · cobrar S/ 120.00 · ubicación por dirección (Google, edificio)",
    });
    expect((h.calls.gates[0]![1] as { coordinate?: string }).coordinate).toBe(GOOGLE.value);
  });

  it("el pin de Google que el pedido no respalda: «Sin ubicación» para una persona (no saca el pedido de la cadena ni avisa)", async () => {
    h.preview = { ok: false, pinSinCorroborar: "El pin cae en Cusco y el pedido dice Lima.", error: "El pin cae en Cusco y el pedido dice Lima." };
    expect(await system({ coordinate: GOOGLE })).toMatchObject({
      outcome: "sin_ubicacion", error: expect.stringContaining("La ubicación por dirección (Google) no la respalda el pedido"),
    });
    // Con el pin del propio pedido sigue siendo el fallo de cotización de siempre.
    expect(await system()).toMatchObject({ outcome: "fallo", stage: "cotizacion" });
    expect(h.calls.create).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("«Aprobar» cotiza y crea con el punto de Google que le pasa la acción, ya con el candado (owner, 08-11-2026)", async () => {
    const result = await approveLimaRetry({
      admin: fakeAdmin as never, row: ROW as never, chain: CHAIN, raw: RAW as never, actor: { userId: "ana" }, coordinate: GOOGLE,
    });
    expect(result).toMatchObject({ outcome: "creada", coordinateNote: "Con la ubicación por dirección (Google, edificio)." });
    expect(h.calls.preview[0]![1]).toEqual({ modality: "cod", coordinate: GOOGLE.value });
    expect(h.calls.create[0]![1]).toMatchObject({ coordinate: GOOGLE.value });
  });
  it("con la ubicación que la clienta mandó por WhatsApp cotiza y crea con ella, y lo dice (08-11-2026)", async () => {
    const WHATSAPP = { value: "-12.08, -77.04", source: "chatby" as const };
    h.located = { coordinate: WHATSAPP };
    expect(await approveAliclikRetry("o1")).toEqual({
      notice: "Guía con AUTOECOM creada: AL-1. Con la ubicación que mandó la clienta por WhatsApp.", done: true,
    });
    expect(h.calls.preview[0]![1]).toEqual({ modality: "cod", coordinate: WHATSAPP.value });
    expect(h.calls.create[0]![1]).toMatchObject({ coordinate: WHATSAPP.value });
    expect(h.events).toEqual([expect.objectContaining({ kind: "lima_retry_approved", payload: expect.objectContaining({ coordinate_source: "chatby" }) })]);
    h.events = [];
    expect(await system({ coordinate: WHATSAPP, dry: true })).toMatchObject({ outcome: "simulada", detail: expect.stringContaining("· ubicación que mandó la clienta por WhatsApp") });
    // Si el pedido no la respalda, «Sin ubicación» con la razón.
    h.preview = { ok: false, pinSinCorroborar: "El pin cae en Cusco y el pedido dice Lima.", error: "El pin cae en Cusco y el pedido dice Lima." };
    expect(await system({ coordinate: WHATSAPP })).toMatchObject({
      outcome: "sin_ubicacion", error: expect.stringContaining("La ubicación que mandó por WhatsApp no la respalda el pedido"),
    });
  });
  it("«Aprobar» sin coordenada de Google cotiza con la del pedido, como siempre", async () => {
    await approveLimaRetry({ admin: fakeAdmin as never, row: ROW as never, chain: CHAIN, raw: RAW as never, actor: { userId: "ana" } });
    expect(h.calls.preview[0]![1]).toEqual({ modality: "cod" });
    expect(h.calls.create[0]![1]).not.toHaveProperty("coordinate");
  });
});

describe("«Pedir GPS» (owner, 09-12-2026)", () => {
  beforeEach(() => {
    h.asked = [];
    h.askResult = "pedida";
    h.suggestion = null;
    h.suggestionError = false;
    h.located = { coordinate: null };
  });

  it("con el GPS del pedido, lo dice y no le pide nada a Grok", async () => {
    expect(await findRetryLocation("o1")).toEqual({ notice: "El pedido ya tiene su GPS: se puede aprobar.", status: { kind: "pedido" } });
    expect(h.asked).toEqual([]);
  });

  it("con el pin de WhatsApp (o Google, o el agente) dice de dónde salió y deja verlo en Maps, sin guardarlo ni cotizar", async () => {
    h.located = { coordinate: { value: "-12.0012, -76.9988", source: "kapso" } };
    expect(await findRetryLocation("o1")).toEqual({
      notice: "Tiene GPS: la ubicación que mandó la clienta por WhatsApp (Kapso). «Aprobar» cotiza con él.",
      status: { kind: "encontrado", source: "kapso" },
      mapsUrl: "https://www.google.com/maps/search/?api=1&query=-12.0012,-76.9988",
    });
    h.located = { coordinate: { value: "-12.2, -77.2", source: "google" } };
    expect((await findRetryLocation("o1")).status).toEqual({ kind: "encontrado", source: "google" });
    expect(h.saved).toEqual([]);
    expect(h.calls.preview).toEqual([]);
    expect(h.calls.create).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  it("sin GPS en ningún lado, se lo pide a Grok (una vez cada 3 días)", async () => {
    h.located = { miss: "sin_edificio" };
    const first = await findRetryLocation("o1");
    expect(first).toMatchObject({
      notice: "No está en el pedido, en los chats de WhatsApp ni en Google. Se le pidió a Grok: su propuesta aparece aquí cuando la deje.",
      status: { kind: "pedida" },
    });
    expect(h.asked).toEqual([{ orgId: "org1", storeId: "s1", orderId: "o1", orderName: "#KP1", today: "2026-11-04" }]);
    h.askResult = "ya_pedida";
    expect((await findRetryLocation("o1")).notice).toContain("Ya se le pidió a Grok en estos días");
    h.askResult = { error: "sin conexión" };
    expect(await findRetryLocation("o1")).toEqual({ error: "No está en el pedido, en los chats de WhatsApp ni en Google. Y no se pudo pedir a Grok: sin conexión" });
  });

  it("si el agente ya propone una ubicación, la mira una persona: no se la pide otra vez", async () => {
    h.located = { miss: "apagado" };
    h.suggestion = { clase: "calle_sector", lat: -12.01, lng: -77.01, at: "2026-11-03T12:00:00Z" };
    expect(await findRetryLocation("o1")).toMatchObject({ status: { kind: "sugerencia" }, notice: expect.stringContaining("«Usar esta ubicación»") });
    expect(h.asked).toEqual([]);
  });

  it("GF Courier no pide el GPS; fuera de la cadena, recarga", async () => {
    h.chain = { ...CHAIN, next: "gf_courier" };
    expect(await findRetryLocation("o1")).toEqual({ notice: "GF Courier no pide el GPS: se aprueba sin él." });
    h.chain = null;
    expect(await findRetryLocation("o1")).toMatchObject({ done: true });
  });
});
