import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTOECOM_MISSING_WARNING,
  AUTOECOM_OR_ALIDRIVER_REASON,
  isAlidriver,
  isAutoecom,
  limaTransportPolicy,
  suggestedTransport,
} from "@/lib/aliclik-lima";
import { autoTransport } from "@/lib/aliclik-scheduled";
import { defaultAliclikTransport } from "@/lib/repro-lima-blocks";
import { transportPickup } from "@/lib/aliclik-dispatch-date";
import { TANDERS_NEW_GUIDES_ENABLED, TANDERS_NEW_GUIDES_OFF_MESSAGE } from "@/lib/tanders/new-guides";
import { REPRO_COURIER_CHOICES, REPRO_COURIER_LABEL, isReproCourier } from "@/lib/repro-lima";

/**
 * Aliclik en Lima —AUTOECOM propuesto, ALIDRIVER a mano— y Tanders sin guías
 * nuevas (MOM §9, «Aliclik en Lima», 26-10-2026 y 23-12-2026, decisiones del
 * owner).
 */

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

type Quote = { transportName?: string | null; selectable: boolean; reason?: string; transportId: number; deliveryCost: number; preferred?: boolean };

describe("isAutoecom: el nombre que dé Aliclik", () => {
  it("sin espacios, guiones ni mayúsculas", () => {
    // «AutoEcom Logistic»: el nombre que Aliclik le da (confirmado el 26-10-2026).
    for (const name of ["AutoEcom Logistic", "AUTOECOM", "Auto Ecom", "AUTO-ECOM", "autoecom express"]) expect(isAutoecom(name), name).toBe(true);
    for (const name of ["ALIDRIVER", "ECOM", "", null, undefined]) expect(isAutoecom(name), String(name)).toBe(false);
  });
});

describe("limaTransportPolicy: qué transporte se puede elegir en Lima", () => {
  // ALIDRIVER más barato a propósito: el precio no decide cuál se propone.
  const alidriver: Quote = { transportId: 1, transportName: "ALIDRIVER", selectable: true, deliveryCost: 9 };
  const autoecom: Quote = { transportId: 30, transportName: "AutoEcom Logistic", selectable: true, deliveryCost: 13.5 };
  const otro: Quote = { transportId: 9, transportName: "Otro Courier", selectable: true, deliveryCost: 5 };

  it("AUTOECOM y ALIDRIVER siempre, sin pedir un envío anterior; los demás no (owner, 23-12-2026)", () => {
    const { couriers, warning } = limaTransportPolicy([alidriver, autoecom, otro]);
    expect(couriers.find((c) => c.transportId === 30)).toMatchObject({ selectable: true, preferred: true });
    expect(couriers.find((c) => c.transportId === 1)).toEqual(alidriver);
    expect(couriers.find((c) => c.transportId === 9)).toMatchObject({ selectable: false, reason: AUTOECOM_OR_ALIDRIVER_REASON });
    expect(warning).toBeNull();
  });

  it("AUTOECOM viene elegido aunque ALIDRIVER cueste menos, en los dos paneles y en los automáticos", () => {
    for (const quote of [[alidriver, autoecom, otro], [autoecom, alidriver]]) {
      const { couriers } = limaTransportPolicy(quote);
      expect(suggestedTransport(couriers)?.transportId).toBe(30);
      expect(autoTransport(couriers)?.transportId).toBe(30);
      expect(defaultAliclikTransport(couriers)).toBe(30);
    }
  });

  it("sin AUTOECOM, el que Aliclik ofrezca, con el aviso (decisión del owner)", () => {
    const { couriers, warning } = limaTransportPolicy([alidriver]);
    expect(couriers).toEqual([alidriver]);
    expect(suggestedTransport(couriers)?.transportId).toBe(1);
    expect(warning).toBe(AUTOECOM_MISSING_WARNING);
  });

  it("un AUTOECOM que no se puede agendar sigue cerrado, y se propone ALIDRIVER", () => {
    const fueraDeHora: Quote = { ...autoecom, selectable: false, reason: "Express disponible solo entre 05:01 y 14:00" };
    const { couriers } = limaTransportPolicy([fueraDeHora, alidriver]);
    expect(couriers.find((c) => c.transportId === 30)).toMatchObject({ selectable: false, reason: fueraDeHora.reason });
    expect(suggestedTransport(couriers)?.transportId).toBe(1);
  });

  it("fuera de Lima no hay preferido: el más barato, aunque Aliclik ofrezca AUTOECOM", () => {
    expect(suggestedTransport([autoecom, alidriver])?.transportId).toBe(1);
    expect(suggestedTransport([])).toBeNull();
    expect(suggestedTransport(undefined)).toBeNull();
  });

  it("distingue los dos nombres", () => {
    expect(isAlidriver("ALIDRIVER")).toBe(true);
    expect(isAlidriver("AutoEcom Logistic")).toBe(false);
  });

  it("la cotización la aplica solo en Lima, crear exige `selectable` y a Aliclik no viaja lo que añade Kapta", () => {
    const src = read("lib/aliclik-guide.ts");
    expect(src).toContain('const isLima = classifyOperation(ctx.row) === "lima";');
    expect(src).toContain("const lima = isLima ? limaTransportPolicy(quoted) : null;");
    expect(src).toContain("if (!courier.selectable)");
    expect(src).toContain("const { selectable: _s, reason: _r, preferred: _p, ...courierBlock } = courier;");
  });
});

describe("el recojo es el del transporte elegido", () => {
  it("cada uno con su corte: a las 15:00 de un miércoles, el de las 14:00 pasa a mañana y el de las 16:30 no", () => {
    const now = new Date("2026-12-23T20:00:00Z");
    expect(transportPickup("14:00", now)).toEqual({ date: "2026-12-24", fallsOnSunday: false });
    expect(transportPickup("16:30", now)).toEqual({ date: "2026-12-23", fallsOnSunday: false });
  });

  it("los dos paneles lo recalculan al cambiar de transporte", () => {
    for (const file of ["components/aliclik-guide-panel.tsx", "components/repro-lima-quick-guide.tsx"]) {
      const src = read(file).replace(/\s+/g, " ");
      expect(src, file).toContain("transportPickup(chosen.schedule)");
      expect(src, file).not.toMatch(/(preview|ok)\.dispatch\.date/);
    }
  });
});

describe("Tanders ya no crea guías nuevas", () => {
  it("la acción responde con el motivo antes de llamar a Tanders", () => {
    expect(TANDERS_NEW_GUIDES_ENABLED).toBe(false);
    expect(TANDERS_NEW_GUIDES_OFF_MESSAGE).toContain("Tanders ya no crea guías nuevas");
    const src = read("app/dashboard/pedidos/tanders-actions.ts");
    const gate = src.indexOf("if (!TANDERS_NEW_GUIDES_ENABLED) return { error: TANDERS_NEW_GUIDES_OFF_MESSAGE };");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(src.indexOf("client.createOrder(built.payload)"));
  });
});

describe("Repro Lima acuerda con Aliclik en lugar de Tanders", () => {
  it("la hoja ofrece Aliclik y ya no Tanders; los acuerdos viejos con Tanders se siguen leyendo", () => {
    expect(REPRO_COURIER_CHOICES).toContain("aliclik");
    expect(REPRO_COURIER_CHOICES).not.toContain("tanders");
    expect(REPRO_COURIER_LABEL.aliclik).toBe("Aliclik");
    expect(isReproCourier("tanders")).toBe(true);
  });

  it("la 0283 admite Aliclik en los dos CHECK", () => {
    const sql = read("db/migrations/0283_lima_repro_aliclik.sql");
    expect(sql).toContain("check (agreed_courier in ('propio', 'aliclik', 'tanders', 'fenix', 'urpi', 'axel'))");
    expect(sql).toContain("check (courier in ('propio', 'aliclik', 'tanders', 'fenix', 'urpi', 'axel'))");
  });
});

describe("el MOM", () => {
  it("lo cuenta", () => {
    const mom = read("docs/mom/master-pedidos-v1.md");
    expect(mom).toContain("#### Aliclik en Lima, solo con AUTOECOM, y Tanders sin guías nuevas (26-10-2026)");
    expect(mom).toContain("`limaTransportPolicy`");
    expect(mom).toContain("**ALIDRIVER, a mano y siempre (owner, 23-12-2026).**");
    expect(mom).toContain("**Los automáticos no eligen ALIDRIVER.**");
  });
});
