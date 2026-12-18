// «GF Courier → AUTOECOM» en la cadena de reintentos de Lima (owner,
// 08-12-2026; MOM §9.5). «Es más o menos cuando GF la reporta, pero empieza
// recién a ejecutar a partir de las 7:30 de la noche… para poder sacarlo al día
// siguiente».

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// `retryChainOf` vive con las lecturas de Repro Lima (servidor): se prueba la regla, sin base.
vi.mock("server-only", () => ({}));
import {
  GF_INCIDENT_CUTOFF_MINUTE,
  chainReadyOn,
  gfCourierChainReason,
  gfCourierIncidentAttempt,
  limaRetryChain,
} from "@/lib/lima-retry-chain";
import { RETRY_NIGHT_STEPS, RETRY_STEPS, RETRY_VARIANTS, retryAutoWait, retryNightPassOpen, retryStepOf, retryVariantOf } from "@/lib/lima-retry-auto";
import { retryChainOf } from "@/lib/repro-lima-access";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
/** Un instante de Lima (UTC−5). */
const lima = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-05:00`);

const gfGuide = (extra: Record<string, unknown> = {}) => ({
  courier: "gf_courier",
  reported_status: "INCIDENT:NO_ANSWER",
  delivery_status: "pendiente",
  dispatched_at: lima("2026-12-08", "09:52").toISOString(),
  ...extra,
});

describe("el motivo y el intento de GF Courier", () => {
  it("no contesta, no estaba y otro siguen la cadena; lo demás tiene su flujo", () => {
    expect(gfCourierChainReason("INCIDENT:NO_ANSWER")).toBe("no_contesta");
    expect(gfCourierChainReason("INCIDENT:CUSTOMER_ABSENT")).toBe("no_estaba");
    expect(gfCourierChainReason("INCIDENT:OTHER")).toBe("otro");
    // «Se cayó el pedido» es su propio motivo desde el 08-12-2026 (era «otro»).
    expect(gfCourierChainReason("INCIDENT:ORDER_DROPPED")).toBe("pedido_caido");
    expect(gfCourierChainReason("INCIDENT")).toBe("otro");
    expect(gfCourierChainReason("REFUSED")).toBe("rechazado");
    expect(gfCourierChainReason("INCIDENT:RESCHEDULE_REQUESTED")).toBe("reprogramado");
    expect(gfCourierChainReason("INCIDENT:RESCHEDULE_OTHER_COURIER")).toBe("reprogramado");
    expect(gfCourierChainReason("INCIDENT:WRONG_ADDRESS")).toBe("direccion_errada");
    expect(gfCourierChainReason("INCIDENT:NO_CASH")).toBe("sin_dinero");
    expect(gfCourierChainReason("INCIDENT:DUPLICATE")).toBeNull();
    expect(gfCourierChainReason("INCIDENT:CANCELLED_BY_STORE")).toBeNull();
    expect(gfCourierChainReason("OUT_FOR_DELIVERY")).toBeNull();
  });

  it("la incidencia cuenta como intento aunque GF tenga la guía; no si se entregó, no salió o es de otro courier", () => {
    expect(gfCourierIncidentAttempt(gfGuide())).toEqual({ carrier: "gf_courier", reason: "no_contesta", at: gfGuide().dispatched_at });
    expect(gfCourierIncidentAttempt(gfGuide({ delivery_status: "entregado" }))).toBeNull();
    expect(gfCourierIncidentAttempt(gfGuide({ dispatched_at: null }))).toBeNull();
    expect(gfCourierIncidentAttempt(gfGuide({ courier: "aliclik" }))).toBeNull();
    expect(gfCourierIncidentAttempt(gfGuide({ reported_status: "OUT_FOR_DELIVERY" }))).toBeNull();
  });

  it("abre la cadena de tres: GF Courier → AUTOECOM → ALIDRIVER", () => {
    const gf = gfCourierIncidentAttempt(gfGuide())!;
    const now = lima("2026-12-08", "20:00");
    expect(limaRetryChain([gf], now)).toMatchObject({ state: "siguiente", attempt: 2, of: 3, next: "autoecom" });
    const autoecom = { carrier: "autoecom" as const, reason: "no_contesta", at: lima("2026-12-09", "10:00").toISOString() };
    expect(limaRetryChain([gf, autoecom], lima("2026-12-10", "09:00"))).toMatchObject({ state: "siguiente", attempt: 3, of: 3, next: "alidriver" });
  });
});

describe("desde las 19:30 del día en que salió", () => {
  const failed = { carrier: "gf_courier" as const, at: lima("2026-12-08", "09:52").toISOString() };
  it("antes de las 19:30 no está listo; desde las 19:30 sí, y cualquier día después", () => {
    expect(GF_INCIDENT_CUTOFF_MINUTE).toBe(19 * 60 + 30);
    expect(chainReadyOn(failed, "2026-12-08", lima("2026-12-08", "19:29"))).toBe(false);
    expect(chainReadyOn(failed, "2026-12-08", lima("2026-12-08", "19:30"))).toBe(true);
    expect(chainReadyOn(failed, "2026-12-09", lima("2026-12-09", "08:35"))).toBe(true);
  });
  it("los demás siguen saliendo otro día que el intento que falló, a cualquier hora", () => {
    const alexis = { carrier: "alexis" as const, at: failed.at };
    expect(chainReadyOn(alexis, "2026-12-08", lima("2026-12-08", "21:00"))).toBe(false);
    expect(chainReadyOn(alexis, "2026-12-09")).toBe(true);
  });
});

describe("el paso, la pasada de la noche y cuándo espera", () => {
  it("su paso y sus variantes, en el panel después de Urpi", () => {
    const chain = limaRetryChain([gfCourierIncidentAttempt(gfGuide())!], lima("2026-12-08", "20:00"));
    expect(retryStepOf(chain)).toBe("gfcourier_autoecom");
    expect(retryVariantOf(chain)).toBe("gfcourier_autoecom:no_contesta");
    expect(RETRY_STEPS.map((step) => step.key)).toEqual(["alexis_autoecom", "urpi_autoecom", "gfcourier_autoecom", "autoecom_alidriver_3", "autoecom_gfcourier"]);
  });

  it("la pasada de la noche corre de 19:30 a 23:59 y solo hace GF Courier → AUTOECOM", () => {
    expect(retryNightPassOpen(19 * 60 + 29)).toBe(false);
    expect(retryNightPassOpen(19 * 60 + 30)).toBe(true);
    expect(retryNightPassOpen(23 * 60 + 59)).toBe(true);
    expect(RETRY_NIGHT_STEPS).toEqual(["gfcourier_autoecom"]);
  });

  it("no espera los tres días; nunca sale en sábado (ni se crea el viernes desde las 19:30)", () => {
    const at = lima("2026-12-08", "09:52").toISOString(); // martes
    expect(retryAutoWait({ failedAt: at, today: "2026-12-08", carrier: "gf_courier", limaMinute: 19 * 60 + 35 })).toBeNull();
    // Alexis sí espera al tercer día.
    expect(retryAutoWait({ failedAt: at, today: "2026-12-09" })?.why).toBe("pronto");
    const friday = lima("2026-12-11", "10:00").toISOString();
    expect(retryAutoWait({ failedAt: friday, today: "2026-12-11", carrier: "gf_courier", limaMinute: 10 * 60 })).toBeNull();
    expect(retryAutoWait({ failedAt: friday, today: "2026-12-11", carrier: "gf_courier", limaMinute: 19 * 60 + 35 })).toMatchObject({ why: "sabado", from: "2026-12-13" });
    expect(retryAutoWait({ failedAt: friday, today: "2026-12-12", carrier: "gf_courier", limaMinute: 9 * 60 })).toMatchObject({ why: "sabado", from: "2026-12-13" });
  });
});

describe("Repro Lima: el pedido sigue En curso y su guía GF es la que falló", () => {
  const chain = limaRetryChain([gfCourierIncidentAttempt(gfGuide())!], lima("2026-12-08", "20:00"));
  const facts = (extra: Record<string, unknown> = {}) => ({
    retryChain: chain,
    cancelled: false,
    inStage: false,
    enCurso: true,
    box: { kind: "con_courier" } as never,
    otherLiveCourier: "gf_courier",
    otherLiveBesidesGfIncident: null,
    failedOutput: null,
    ...extra,
  });

  it("entra estando En curso, aunque no esté en «Por reprogramar Lima», y está listo desde las 19:30", () => {
    expect(retryChainOf(facts(), null, "2026-12-08", lima("2026-12-08", "20:00"))).toMatchObject({ next: "autoecom", ready: true });
    expect(retryChainOf(facts(), null, "2026-12-08", lima("2026-12-08", "18:00"))).toMatchObject({ ready: false });
  });

  it("otra salida viva, un acuerdo o un pedido que ya no está En curso lo frenan", () => {
    expect(retryChainOf(facts({ otherLiveBesidesGfIncident: "aliclik" }), null, "2026-12-08", lima("2026-12-08", "20:00"))).toBeNull();
    expect(retryChainOf(facts(), { agreed_on: "2026-12-09" }, "2026-12-08", lima("2026-12-08", "20:00"))).toBeNull();
    expect(retryChainOf(facts({ enCurso: false }), null, "2026-12-08", lima("2026-12-08", "20:00"))).toBeNull();
  });

  it("para Alexis sigue haciendo falta «Por reprogramar Lima» y ninguna otra salida viva", () => {
    const alexis = limaRetryChain([{ carrier: "alexis", reason: "no_contesta", at: lima("2026-12-07", "12:00").toISOString() }], lima("2026-12-08", "09:00"));
    expect(retryChainOf(facts({ retryChain: alexis }), null, "2026-12-08")).toBeNull();
    expect(retryChainOf(facts({ retryChain: alexis, inStage: true, otherLiveCourier: null }), null, "2026-12-08")).toMatchObject({ next: "autoecom" });
  });
});

describe("la base acepta todas las variantes del panel (0374)", () => {
  // El 08-12-2026 el check de la 0306 rechazaba `gfcourier_autoecom:*` y el panel decía
  // «No se pudo guardar». El check que manda es el de la última migración que lo define.
  it("cada variante cumple el check vigente de `lima_retry_auto_variants.variant`", () => {
    const dir = resolve(process.cwd(), "db/migrations");
    const latest = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map((file) => read(`db/migrations/${file}`))
      .filter((sql) => sql.includes("lima_retry_auto_variants") && /variant ~ '/.test(sql))
      .at(-1)!;
    const pattern = new RegExp(/variant ~ '([^']+)'/.exec(latest)![1]!);
    expect(RETRY_VARIANTS.filter((variant) => !pattern.test(variant))).toEqual([]);
    expect(pattern.test("gfcourier_autoecom:no_contesta")).toBe(true);
    expect(pattern.test("gfcourier_autoecom:rechazado")).toBe(false);
  });
});

describe("la pasada y el MOM", () => {
  it("lee también los En curso de Lima con GF Courier, y la noche solo hace su paso", () => {
    const server = read("lib/lima-retry-auto-server.ts");
    expect(server).toContain('.eq("current_courier", "gf_courier")');
    expect(server).toContain("const night = !preview && !retryPassOpen(limaHour) && retryNightPassOpen(limaMinuteOf(now));");
    expect(server).toContain("const steps: readonly RetryStep[] | null = night ? RETRY_NIGHT_STEPS : null;");
    expect(server).toContain("retryAutoWait({ failedAt: raw.failed.at, today, carrier: raw.failed.carrier, limaMinute: limaMinuteOf(now) })");
    const facts = read("lib/repro-lima-program.ts");
    expect(facts).toContain("otherLiveBesidesGfIncident: otherLiveCourierOf(outputs.filter((output) => !gfCourierIncidentAttempt(output)), replaced),");
  });

  it("el MOM cita al owner y dice lo que cambia", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**GF Courier → AUTOECOM (owner, 08-12-2026).**");
    expect(mom).toContain("«Es más o menos cuando GF la reporta, pero empieza recién a ejecutar a partir de las 7:30 de la noche… como para dar chance a que de repente ya entregó el pedido y eso, ¿no?");
    expect(mom).toContain("**GF Courier → AUTOECOM → ALIDRIVER** (08-12-2026");
    expect(mom).toContain("dieciséis en total desde el 08-12-2026 (eran doce; quince hasta que «se cayó el pedido» se separó de «otro» ese mismo día)");
    expect(mom).toContain("a las 19:35 y 21:35 solo para «GF Courier → AUTOECOM»");
    expect(mom).toContain("**Ojo con el tercer intento.**");
  });
});
