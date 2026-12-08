// «Medir Grok + Google en Lima» (owner, 08-12-2026; MOM §42.12). La cuenta, el
// veredicto y lo que el botón promete: no cambia nada y no gasta dos veces.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GROK_GOOGLE_AGREE_METERS,
  GROK_GOOGLE_CAP,
  aggregateGrokGoogle,
  grokGoogleCountText,
  grokGoogleVerdictText,
  isGrokGoogleClass,
  type GrokGoogleSample,
} from "@/lib/grok-google-measure";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

const sample = (grokToPinM: number, google: { toPinM: number; toGrokM: number } | null, clase: GrokGoogleSample["clase"] = "domicilio_localizado"): GrokGoogleSample => ({
  clase,
  grokToPinM,
  google,
});

describe("la cuenta", () => {
  it("Grok solo por clase, Google donde da el edificio, y los que coinciden", () => {
    const s = aggregateGrokGoogle([
      sample(20, { toPinM: 40, toGrokM: 30 }), // coinciden y aciertan
      sample(900, { toPinM: 950, toGrokM: 100 }), // coinciden y fallan
      sample(50, { toPinM: 2000, toGrokM: 1990 }), // no coinciden
      sample(1500, null), // Google no da el edificio
      sample(10, null, "gps_cliente"),
    ]);
    expect(s.sampled).toBe(5);
    expect(s.grok.domicilio_localizado).toEqual({ n: 4, within: 2, far: 1 });
    expect(s.grok.gps_cliente).toEqual({ n: 1, within: 1, far: 0 });
    expect(s.googleFound).toBe(3);
    expect(s.google).toEqual({ n: 3, within: 1, far: 1 });
    expect(s.agree).toEqual({ n: 2, within: 1, far: 0 });
    expect(s.agreeRate).toBe(0.5);
    expect(s.verdict).toBe("pocos");
  });

  it("coinciden a 300 m o menos entre sí, el mismo umbral del criterio B", () => {
    expect(GROK_GOOGLE_AGREE_METERS).toBe(300);
    expect(aggregateGrokGoogle([sample(10, { toPinM: 10, toGrokM: 300 })]).agree.n).toBe(1);
    expect(aggregateGrokGoogle([sample(10, { toPinM: 10, toGrokM: 301 })]).agree.n).toBe(0);
  });

  it("el veredicto: 90 % con al menos 30 que coinciden", () => {
    const hits = (n: number, misses: number) => [
      ...Array.from({ length: n }, () => sample(50, { toPinM: 60, toGrokM: 20 })),
      ...Array.from({ length: misses }, () => sample(800, { toPinM: 820, toGrokM: 30 })),
    ];
    expect(aggregateGrokGoogle(hits(27, 3)).verdict).toBe("alcanza"); // 27/30 = 90 %
    expect(aggregateGrokGoogle(hits(26, 4)).verdict).toBe("no_alcanza");
    expect(aggregateGrokGoogle(hits(29, 0)).verdict).toBe("pocos");
    expect(grokGoogleVerdictText(aggregateGrokGoogle(hits(27, 3)))).toContain("llega al 90 % del criterio B");
    expect(grokGoogleVerdictText(aggregateGrokGoogle(hits(26, 4)))).toContain("El punto de Grok sigue siendo una sugerencia.");
    expect(grokGoogleVerdictText(aggregateGrokGoogle(hits(5, 0)))).toContain("hacen falta al menos 30");
  });

  it("el texto de una cuenta, como el del 06-12-2026", () => {
    expect(grokGoogleCountText({ n: 90, within: 77, far: 7 })).toBe("77 de 90 a 300 m o menos (86 %) · 7 a más de 1 km");
    expect(grokGoogleCountText({ n: 0, within: 0, far: 0 })).toBe("sin casos");
  });

  it("entran las dos clases que se ofrecen como sugerencia", () => {
    expect(isGrokGoogleClass("domicilio_localizado")).toBe(true);
    expect(isGrokGoogleClass("gps_cliente")).toBe(true);
    expect(isGrokGoogleClass("referencia_publica")).toBe(false);
    expect(isGrokGoogleClass("no_localizado")).toBe(false);
  });
});

describe("lo que hace el botón", () => {
  const server = read("lib/grok-google-measure-server.ts");
  it("usa la caché de Google de cada pedido y no escribe una medición de Lima", () => {
    expect(server).toContain("geocodeOrderAddress(admin, c.row, { key: opts.key, fetchImpl: opts.fetchImpl })");
    expect(server).not.toContain('from("geocode_pilot_runs")');
    expect(server).not.toContain(".insert(");
    expect(GROK_GOOGLE_CAP).toBe(150);
  });
  it("el pin real: ni puesto a mano en Kapta, ni el de Google, ni el mismo punto de Grok", () => {
    expect(server).toContain('m.geo_source !== "manual"');
    expect(server).toContain("googlePinnedOrderIds(admin, withPin)");
    expect(server).toContain("<= GEOCODE_SAME_PIN_METERS) continue;");
  });
  it("el panel lo ofrece junto a la medición de Google, con confirmación", () => {
    const panel = read("components/automations-panel.tsx");
    expect(panel).toContain("{grokMeasuring ? \"Midiendo…\" : \"Medir Grok + Google en Lima\"}");
    expect(panel).toContain("setGrokMeasure(await measureGrokGoogleLimaNow(orgId));");
    expect(read("app/dashboard/automatizaciones/actions.ts")).toContain("export async function measureGrokGoogleLimaNow(orgId: string)");
  });
});

describe("el MOM (§42.12)", () => {
  const mom = flat(read("docs/mom/master-pedidos-v1.md"));
  it("el caso, las palabras del owner y la regla", () => {
    expect(mom).toContain("### 42.12 Medir Grok + Google en Lima (08-12-2026)");
    expect(mom).toContain("«Lo de pedir ubicación por WhatsApp no valdría mucho, hay que buscar la ubicación con el Grok Bot dentro de google maps o geo dir maps»");
    expect(mom).toContain("«si, haz las dos»");
    expect(mom).toContain("de unas 2.340 guías de Aliclik, en 1.962 la coordenada la puso una persona y en 27 la mandó la clienta por WhatsApp");
    expect(mom).toContain("«Llega al 90 %» con al menos 30 casos que coinciden");
    expect(mom).toContain("**No cambia nada.**");
  });
});
