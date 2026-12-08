// Cada motivo por separado (owner, 08-12-2026; MOM §9.5 y §40): «como para
// desglosar y medir cada motivo independiende para activar la automatizacion
// sobre los motivos que realmente funcionan». «Se cayó el pedido» de GF Courier
// sale de «otro» con su propio interruptor, y cada interruptor dice cuánto
// entregó su variante.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAIN_REASONS,
  chainFailureText,
  gfCourierChainReason,
  gfCourierIncidentAttempt,
  limaRetryChain,
  parseChainFailureText,
} from "@/lib/lima-retry-chain";
import {
  RETRY_BASE_REASONS,
  RETRY_EXTRA_REASON_HINT,
  RETRY_REASON_LABEL,
  RETRY_STEPS,
  RETRY_VARIANTS,
  isRetryVariant,
  retryStepHasReason,
  retryVariantLabel,
  retryVariantOf,
} from "@/lib/lima-retry-auto";
import { retryHistoryPanelText, retryHistoryTier } from "@/lib/lima-retry-history";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
const NOW = new Date("2026-11-30T03:00:00Z"); // 22:00 del 29-11 en Lima

describe("«Se cayó el pedido» es su propio motivo, solo de GF Courier", () => {
  it("ORDER_DROPPED deja de ser «otro»; OTHER y las demás incidencias siguen siendo «otro»", () => {
    expect(gfCourierChainReason("INCIDENT:ORDER_DROPPED")).toBe("pedido_caido");
    expect(gfCourierChainReason("INCIDENT:OTHER")).toBe("otro");
    expect(gfCourierChainReason("INCIDENT:SOMETHING_NEW")).toBe("otro");
    expect(CHAIN_REASONS).toContain("pedido_caido");
    expect(RETRY_REASON_LABEL.pedido_caido).toBe("Se cayó el pedido");
  });

  it("sigue la cadena como «otro»: GF Courier → AUTOECOM, con su propia variante", () => {
    const attempt = gfCourierIncidentAttempt({
      courier: "gf_courier", reported_status: "INCIDENT:ORDER_DROPPED", delivery_status: "pendiente", dispatched_at: "2026-11-29T14:52:00Z",
    })!;
    expect(attempt).toMatchObject({ carrier: "gf_courier", reason: "pedido_caido" });
    const chain = limaRetryChain([attempt], NOW);
    expect(chain).toMatchObject({ state: "siguiente", attempt: 2, of: 3, next: "autoecom" });
    expect(retryVariantOf(chain)).toBe("gfcourier_autoecom:pedido_caido");
    expect(retryVariantLabel("gfcourier_autoecom:pedido_caido")).toBe("GF Courier → AUTOECOM · se cayó el pedido");
  });

  it("solo el paso de GF Courier tiene ese interruptor: dieciséis variantes", () => {
    expect(RETRY_VARIANTS).toHaveLength(16);
    expect(isRetryVariant("gfcourier_autoecom:pedido_caido")).toBe(true);
    for (const key of ["alexis_autoecom", "urpi_autoecom", "autoecom_alidriver_3", "autoecom_gfcourier"]) {
      expect(isRetryVariant(`${key}:pedido_caido`)).toBe(false);
    }
    const gf = RETRY_STEPS.find((step) => step.key === "gfcourier_autoecom")!;
    expect(retryStepHasReason(gf, "pedido_caido")).toBe(true);
    expect(retryStepHasReason(RETRY_STEPS[0], "pedido_caido")).toBe(false);
    expect(RETRY_BASE_REASONS).toEqual(["no_contesta", "no_estaba", "otro"]);
    expect(RETRY_EXTRA_REASON_HINT.pedido_caido).toContain("Era parte de «Otro» hasta el 08-12-2026");
  });

  it("el texto del fallo lo dice y se puede leer de vuelta (historial de «Aprobar»)", () => {
    const text = chainFailureText({ carrier: "gf_courier", reason: "pedido_caido", at: "2026-11-29T14:52:00Z" });
    expect(text).toBe("Falló con GF Courier el 29/11: se cayó el pedido");
    expect(parseChainFailureText(text)).toEqual({ carrier: "gf_courier", reason: "pedido_caido" });
  });
});

describe("lo que entregó cada variante, junto a su interruptor", () => {
  const count = (delivered: number, failed: number, open = 0) => ({ delivered, failed, open });
  it("«Entregó N de M (X %)» con los que siguen en camino, o que no hay reintentos", () => {
    expect(retryHistoryPanelText(undefined)).toBe("Sin reintentos en 90 días");
    expect(retryHistoryPanelText(count(0, 0, 2))).toBe("Sin resultado todavía · 2 en camino");
    expect(retryHistoryPanelText(count(4, 9))).toBe("Entregó 4 de 13 (31 %)");
    expect(retryHistoryPanelText(count(7, 84, 3))).toBe("Entregó 7 de 91 (8 %) · 3 en camino");
    // El color sigue a la clase de la bandeja: con menos de 5 cerradas, «pocos datos».
    expect(retryHistoryTier(count(4, 9))).toBe("buena");
    expect(retryHistoryTier(count(7, 84))).toBe("baja");
    expect(retryHistoryTier(count(1, 2))).toBe("sin_datos");
  });

  it("el panel lee el historial de las tiendas de la organización y lo pone debajo de cada posición", () => {
    const access = read("lib/automations-access.ts");
    expect(access).toContain('const { data, error } = await admin.from("stores").select("id").eq("org_id", orgId);');
    expect(access).toContain("return loadRetryHistory(admin as never, ((data ?? []) as { id: string }[]).map((s) => s.id));");
    expect(access).toContain("history: await historyRead,");
    const panel = read("components/automations-panel.tsx");
    expect(panel).toContain("history={org.retry.history}");
    expect(panel).toContain("{retryHistoryPanelText(count)}");
    expect(panel).toContain("title={retryHistoryHint(count)}");
    // «Se cayó el pedido» va en su propia fila: las columnas siguen siendo tres.
    expect(panel).toContain("{RETRY_BASE_REASONS.map((reason) => (");
    expect(panel).toContain("<td colSpan={RETRY_BASE_REASONS.length}");
  });

  it("la migración 0376 admite la variante nueva y nada más", () => {
    const sql = read("db/migrations/0376_lima_retry_pedido_caido_variant.sql");
    const pattern = new RegExp(/variant ~ '([^']+)'/.exec(sql)![1]!);
    expect(pattern.test("gfcourier_autoecom:pedido_caido")).toBe(true);
    expect(pattern.test("alexis_autoecom:pedido_caido")).toBe(false);
    for (const variant of RETRY_VARIANTS) expect(pattern.test(variant)).toBe(true);
  });

  it("el MOM cita al owner, lo medido y la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**Cada motivo por separado (owner, 08-12-2026).**");
    expect(mom).toContain("«y no hay más motivos? como para desglosar y medir cada motivo independiende para activar la automatizacion sobre los motivos que realmente funcionan»");
    expect(mom).toContain("**Aliclik (AUTOECOM, ALIDRIVER): no.** Su API da «CANCEL» sin motivo");
    expect(mom).toContain("AUTOECOM «no contestó» se entregó 4 de 24 (17 %) y AUTOECOM cancelado 7 de 91 (8 %)");
    expect(mom).toContain("`gfcourier_autoecom:pedido_caido`, que nace apagada (0376)");
    expect(mom).toContain("Solo cuentan los reintentos que salieron, por Activo o por «Aprobar»: la simulación no crea guías y no suma.");
  });
});
