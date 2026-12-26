// «AUTOECOM → GF Courier (cadena de dos)» (owner, 08-12-2026; MOM §9.5). «Tampoco
// veo automatizacion autoecom - grupo gf. O chocaria con la de alidriver?» y
// «Si» a la propuesta: si AUTOECOM abrió la cadena, el segundo y último intento
// sale por GF Courier y no por ALIDRIVER.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const h = vi.hoisted(() => ({
  preview: null as null | Row,
  create: null as null | Row,
  previewCalls: [] as Row[],
  createCalls: [] as Row[],
  aliclikCalls: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/shipments", () => ({ limaTodayKey: () => "2026-11-04" }));
// GF Courier no pasa por Aliclik: cualquier llamada a Aliclik es un error de la prueba.
vi.mock("@/lib/aliclik-guide", () => {
  const boom = () => {
    h.aliclikCalls += 1;
    throw new Error("Aliclik no debía llamarse");
  };
  return {
    aliclikContextFor: boom, aliclikCreateGates: boom, aliclikReadScopeFor: boom, aliclikRecipientBlock: boom,
    createAliclikGuideFor: boom, previewAliclikGuideFor: boom,
  };
});
vi.mock("@/lib/gf-courier-guide", () => ({
  previewGfGuideFor: async (orderId: string, _admin: unknown, ctx: Row) => {
    h.previewCalls.push({ orderId, ...ctx });
    return h.preview;
  },
  createGfGuideFor: async (orderId: string, ctx: Row) => {
    h.createCalls.push({ orderId, ...ctx });
    return h.create;
  },
}));

import { CHAIN_NEXT_LABEL, chainChipText, limaRetryChain, type ChainCarrier } from "@/lib/lima-retry-chain";
import {
  RETRY_STEPS,
  autoRetryMotive,
  retryActivateConfirmText,
  retryStepOf,
  retryVariantCourier,
  retryVariantIsGf,
  retryVariantOf,
} from "@/lib/lima-retry-auto";
import { GF_NOT_COVERED_CODE, approveLimaRetry } from "@/lib/lima-retry-approve";
import { retryGuideStatus } from "@/lib/lima-retry-history-access";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
const NOW = new Date("2026-11-04T15:00:00Z");
const a = (carrier: ChainCarrier, reason: string, at: string) => ({ carrier, reason, at });

describe("la cadena: AUTOECOM que abrió la cadena sigue por GF Courier", () => {
  it("AUTOECOM primero → 2 de 2 por GF Courier, con su paso y su variante", () => {
    const chain = limaRetryChain([a("autoecom", "no_contesta", "2026-10-30T17:00:00Z")], NOW);
    expect(chain).toMatchObject({ state: "siguiente", attempt: 2, of: 2, next: "gf_courier" });
    expect(retryStepOf(chain)).toBe("autoecom_gfcourier");
    expect(retryVariantOf(chain)).toBe("autoecom_gfcourier:no_contesta");
    expect(chain.state === "siguiente" && chainChipText(chain)).toBe("Reintento 2 de 2 · GF Courier");
  });

  it("las cadenas de tres no cambian: Alexis, Urpi o GF Courier → AUTOECOM → ALIDRIVER", () => {
    for (const opener of ["alexis", "urpi", "gf_courier"] as const) {
      const chain = limaRetryChain([a(opener, "no_contesta", "2026-10-29T17:00:00Z"), a("autoecom", "otro", "2026-11-01T14:00:00Z")], NOW);
      expect(chain).toMatchObject({ attempt: 3, of: 3, next: "alidriver" });
      expect(retryStepOf(chain)).toBe("autoecom_alidriver_3");
      expect(chain.state === "siguiente" && chainChipText(chain)).toBe("Reintento Aliclik 3 de 3 · ALIDRIVER");
    }
  });

  it("si la guía de GF Courier también falla, la cadena se agota", () => {
    const chain = limaRetryChain([a("autoecom", "no_contesta", "2026-10-25T17:00:00Z"), a("gf_courier", "no_estaba", "2026-10-29T14:00:00Z")], NOW);
    expect(chain).toMatchObject({ state: "fuera", why: "agotada" });
    expect(retryStepOf(chain)).toBeNull();
  });

  it("un GF Courier que falla después de un AUTOECOM viejo (más de 10 días) o sin motivo de la cadena abre la suya", () => {
    const old = limaRetryChain([a("autoecom", "no_contesta", "2026-10-10T17:00:00Z"), a("gf_courier", "no_contesta", "2026-11-02T14:00:00Z")], NOW);
    expect(old).toMatchObject({ state: "siguiente", attempt: 2, of: 3, next: "autoecom" });
    const refused = limaRetryChain([a("autoecom", "rechazado", "2026-10-30T17:00:00Z"), a("gf_courier", "no_contesta", "2026-11-02T14:00:00Z")], NOW);
    expect(refused).toMatchObject({ state: "siguiente", next: "autoecom" });
  });

  it("el paso en el panel reemplaza a «AUTOECOM → ALIDRIVER (cadena de dos)»; hay dieciséis variantes", () => {
    expect(RETRY_STEPS.map((step) => step.key)).toEqual(["alexis_autoecom", "urpi_autoecom", "gfcourier_autoecom", "autoecom_alidriver_3", "autoecom_gfcourier"]);
    expect(RETRY_STEPS.at(-1)!.label).toBe("AUTOECOM → GF Courier (cadena de dos)");
    expect(retryVariantIsGf("autoecom_gfcourier:otro")).toBe(true);
    expect(retryVariantIsGf("gfcourier_autoecom:otro")).toBe(false);
    expect(retryVariantCourier("autoecom_gfcourier:no_estaba")).toBe("GF Courier");
    expect(retryVariantCourier("autoecom_alidriver_3:no_estaba")).toBe("Aliclik");
    expect(CHAIN_NEXT_LABEL.gf_courier).toBe("GF Courier");
  });

  it("el motivo automático de Aliclik no cambia; el de GF dice GF Courier", () => {
    const gf = limaRetryChain([a("autoecom", "no_contesta", "2026-10-30T17:00:00Z")], NOW);
    const alexis = limaRetryChain([a("alexis", "no_contesta", "2026-10-30T17:00:00Z")], NOW);
    if (gf.state !== "siguiente" || alexis.state !== "siguiente") throw new Error("cadena");
    expect(autoRetryMotive(gf, "Falló con Aliclik AUTOECOM el 30/10: no contestó"))
      .toBe("Reintento 2 de 2 por GF Courier automático (regla encendida en Automatizaciones). Falló con Aliclik AUTOECOM el 30/10: no contestó.");
    expect(autoRetryMotive(alexis, "x")).toBe("Reintento Aliclik 2 de 3 automático (regla encendida en Automatizaciones). x.");
  });

  it("la pregunta antes de Activo dice qué courier crea y a qué hora", () => {
    expect(retryActivateConfirmText("autoecom_gfcourier:no_contesta")).toContain("Kapta creará guías de GF Courier de verdad");
    expect(retryActivateConfirmText("alexis_autoecom:no_contesta")).toContain("guías de Aliclik de verdad, sin que nadie las apruebe, entre 8:00 a. m. y 2:00 p. m.");
    expect(retryActivateConfirmText("gfcourier_autoecom:no_contesta")).toContain("y desde las 7:30 p. m.");
  });
});

describe("«Aprobar» y la pasada crean por GF Courier, sin Aliclik", () => {
  const events: Row[] = [];
  const admin = { from: (table: string) => ({ insert: async (value: Row) => { events.push({ table, ...value }); return { error: null }; } }) } as never;
  const raw = limaRetryChain([a("autoecom", "no_contesta", "2026-10-30T17:00:00Z")], NOW);
  const chain = {
    attempt: 2, of: 2, next: "gf_courier" as const, failedText: "Falló con Aliclik AUTOECOM el 30/10: no contestó",
    variant: "autoecom_gfcourier:no_contesta" as const, inOffice: false, ready: true, aliclikOpen: false,
  };
  const row = { order_id: "o1", store_id: "s1", order_name: "#KP1", district: "Miraflores" } as never;
  const run = (actor: Row, dry = false) =>
    approveLimaRetry({ admin, row, chain, raw: raw as never, actor: actor as never, dry });
  const system = { system: true, variant: "autoecom_gfcourier:no_contesta" };

  beforeEach(() => {
    events.length = 0;
    h.previewCalls = [];
    h.createCalls = [];
    h.aliclikCalls = 0;
    h.preview = { ok: true, amountToCollect: 99, district: "Miraflores", skuToUpload: null };
    h.create = { ok: true, trackingId: "GF-77", shippingCost: 8, estimatedDeliveryDate: "2026-11-05", adopted: false, nextDayNote: null };
  });

  it("la simulación pregunta a GF sin crear y dice el monto y el distrito", async () => {
    expect(await run(system, true)).toEqual({ outcome: "simulada", transport: "GF Courier", detail: "GF Courier · cobrar S/ 99.00 · Miraflores" });
    expect(h.previewCalls).toEqual([{ orderId: "o1", userId: null, failedVisitAt: "2026-10-30T17:00:00Z" }]);
    expect(h.createCalls).toEqual([]);
    expect(events).toEqual([]);
    h.preview = { ok: true, amountToCollect: 0, district: null, skuToUpload: "SKU-9" };
    expect(await run(system, true)).toMatchObject({ outcome: "simulada", detail: "GF Courier · cobrar S/ 0.00 · Kapta subirá el SKU SKU-9 al catálogo de GF" });
  });

  it("la simulación: sin cobertura, una regla de Kapta o un rechazo de GF", async () => {
    h.preview = { ok: false, error: "Distrito no cubierto.", code: GF_NOT_COVERED_CODE };
    expect(await run(system, true)).toEqual({ outcome: "sin_transporte", transport: "GF Courier" });
    h.preview = { ok: false, error: "Aliclik ya tiene una salida activa en este pedido.", kaptaBlock: true };
    expect(await run(system, true)).toMatchObject({ outcome: "fallo", stage: "compuertas", kaptaBlock: true, error: "Activo no la crearía: Aliclik ya tiene una salida activa en este pedido, y lo pasaría a Repro Lima." });
    h.preview = { ok: false, error: "Teléfono inválido.", code: "VALIDATION_ERROR" };
    expect(await run(system, true)).toMatchObject({ outcome: "fallo", kaptaBlock: false, error: "GF Courier la rechazaría: Teléfono inválido." });
    expect(events).toEqual([]);
  });

  it("Activo crea la guía de GF con el motivo automático y deja el hecho con la variante", async () => {
    expect(await run(system)).toEqual({ outcome: "creada", transport: "GF Courier", guide: "GF-77" });
    expect(h.createCalls).toEqual([{ orderId: "o1", userId: null, reason: expect.stringContaining("Reintento 2 de 2 por GF Courier automático"), failedVisitAt: "2026-10-30T17:00:00Z" }]);
    expect(events).toEqual([expect.objectContaining({
      table: "order_events", kind: "lima_retry_approved", actor: null, source: "system",
      reason: "Reintento 2 de 2 · GF Courier automático: guía con GF Courier (GF-77).",
      payload: expect.objectContaining({ transport: "GF Courier", guide: "GF-77", auto: true, variant: "autoecom_gfcourier:no_contesta" }),
    })]);
    expect(h.aliclikCalls).toBe(0);
  });

  it("a mano: la persona firma, el hecho lleva la variante y el aviso de otro día pasa al mensaje", async () => {
    h.create = { ...h.create, nextDayNote: "GF la sacará el lunes." };
    expect(await run({ userId: "ana" })).toEqual({ outcome: "creada", transport: "GF Courier", guide: "GF-77", note: "GF la sacará el lunes." });
    // Con el fallo, GF la llama antes de salir aunque la apruebe una persona (owner, 22-12-2026; lib/gf-failed-visit.ts).
    expect(h.createCalls[0]).toMatchObject({ userId: "ana", failedVisitAt: "2026-10-30T17:00:00Z", reason: expect.stringContaining("aprobado en Repro Lima") });
    expect(events[0]).toMatchObject({ actor: "ana", source: "manual", payload: expect.objectContaining({ variant: "autoecom_gfcourier:no_contesta" }) });
  });

  it("GF no cubre la dirección: pasa a Repro Lima, como Aliclik sin el transporte", async () => {
    h.create = { ok: false, error: "Distrito no cubierto.", code: GF_NOT_COVERED_CODE };
    expect(await run(system)).toEqual({ outcome: "sin_transporte", transport: "GF Courier" });
    expect(events).toEqual([expect.objectContaining({ kind: "lima_retry_dismissed", reason: "GF Courier no cubre esta dirección: pasa a Repro Lima." })]);
  });

  it("sin respuesta es incierto; otra creación en curso, en curso; una regla de Kapta la saca de la cadena", async () => {
    h.create = { ok: false, pending: true, error: "GF no respondió." };
    expect(await run(system)).toMatchObject({ outcome: "incierto", stage: "creacion", locked: false });
    h.create = { ok: false, error: "Ya hay una creación de guía GF en curso para este pedido." };
    expect(await run(system)).toMatchObject({ outcome: "en_curso", locked: true, kaptaBlock: false });
    h.create = { ok: false, error: "La tienda no tiene GF Courier habilitado o falta su token.", kaptaBlock: true };
    expect(await run(system)).toMatchObject({ outcome: "fallo", stage: "creacion", kaptaBlock: true });
    h.create = { ok: false, error: "Error de GF.", code: "INTERNAL" };
    expect(await run(system)).toMatchObject({ outcome: "fallo", kaptaBlock: false });
    expect(events).toEqual([]);
  });
});

describe("el historial cuenta las guías de GF Courier", () => {
  it("una guía GF con incidencia cuenta como no entregada; reprogramada sigue en camino; Aliclik como siempre", () => {
    expect(retryGuideStatus({ courier: "gf_courier", delivery_status: "pendiente", reported_status: "INCIDENT:NO_ANSWER" })).toBe("no_entregado");
    expect(retryGuideStatus({ courier: "gf_courier", delivery_status: "pendiente", reported_status: "REFUSED" })).toBe("no_entregado");
    expect(retryGuideStatus({ courier: "gf_courier", delivery_status: "pendiente", reported_status: "INCIDENT:RESCHEDULE_REQUESTED" })).toBe("pendiente");
    expect(retryGuideStatus({ courier: "gf_courier", delivery_status: "en_ruta", reported_status: "OUT_FOR_DELIVERY" })).toBe("en_ruta");
    expect(retryGuideStatus({ courier: "gf_courier", delivery_status: "entregado", reported_status: "INCIDENT:NO_ANSWER" })).toBe("entregado");
    expect(retryGuideStatus({ courier: "aliclik", delivery_status: "pendiente", reported_status: "NOT_RESPOND" })).toBe("pendiente");
  });
});

describe("la bandeja, «Aprobar», la pasada y el MOM", () => {
  it("«Aprobar» pide el permiso de GF y no busca la coordenada; la bandeja dice GF Courier", () => {
    const actions = read("app/dashboard/pedidos/repro-lima/retry-actions.ts");
    expect(actions).toContain('if (createGuide === "gf_courier" && !perms.can("gf_courier.create_guide"))');
    expect(actions).toContain("const who = await gate(chain.next);");
    expect(actions).toContain("if (chainNextIsAliclik(chain.next)) {");
    const tray = read("components/repro-lima-pending.tsx");
    expect(tray).toContain("<Badge tone=\"brand\" wrap>{chainOptionsText(chain)}</Badge>");
    expect(tray).toContain("const transport = CHAIN_NEXT_LABEL[chain.next];");
    expect(read("lib/repro-lima-access.ts")).toContain("const aliclikOpen = chainNextIsAliclik(chain.next) && aliclikAttemptStillOpen(chain.failed, f.failedOutput);");
  });

  it("la pasada: GF sin coordenada, sin la salud de Aliclik y con su propia llave", () => {
    const pass = read("lib/lima-retry-auto-server.ts");
    expect(pass).toContain("if (!chainNextIsAliclik(c.chain.next)) return { coordinate: null };");
    expect(pass).toContain("if (mode !== \"activo\" || !(chainNextIsAliclik(chain.next) ? writeOk : gfWriteOk)) continue;");
    expect(pass).toContain("if (aliclikNext && waiting.get(row.store_id)) {");
  });

  it("la creación de GF y su vista previa comparten las lecturas y las compuertas", () => {
    const guide = read("lib/gf-courier-guide.ts");
    const create = guide.slice(guide.indexOf("export async function createGfGuideFor"), guide.indexOf("type GfPrepared"));
    expect(create).toContain("const prep = await prepareGfGuide(orderId, ctx, admin);");
    expect(create.indexOf("prepareGfGuide(")).toBeLessThan(create.indexOf('from("gf_order_requests")'));
    const preview = guide.slice(guide.indexOf("export async function previewGfGuideFor"));
    expect(preview).toContain("const prep = await prepareGfGuide(orderId, ctx, admin);");
    expect(preview.slice(0, preview.indexOf("\n}\n"))).not.toContain("createOrder(");
    expect(preview.slice(0, preview.indexOf("\n}\n"))).not.toContain("gf_order_requests");
  });

  it("la migración 0375 admite el paso nuevo", () => {
    const sql = read("db/migrations/0375_lima_retry_autoecom_gf_variant.sql");
    expect(sql).toContain("autoecom_gfcourier");
    expect(sql).toContain("drop constraint if exists lima_retry_auto_variants_variant_check");
  });

  it("el MOM cita al owner y dice lo que cambia", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**AUTOECOM → GF Courier (owner, 08-12-2026).**");
    expect(mom).toContain("«Tampoco veo automatizacion autoecom - grupo gf. O chocaria con la de alidriver?»");
    expect(mom).toContain("respondió «Si».");
    expect(mom).toContain("ALIDRIVER entregó **8 de 102 guías** desde noviembre");
    expect(mom).toContain("**AUTOECOM → GF Courier** cuando AUTOECOM fue el primer intento");
    expect(mom).toContain("«AUTOECOM → GF Courier (cadena de dos)», que el 08-12-2026 reemplazó a «AUTOECOM → ALIDRIVER (cadena de dos)»");
    expect(mom).toContain("**No pide la coordenada**");
  });
});
