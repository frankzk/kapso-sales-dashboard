// Reintentos Aliclik con dos opciones (owner, 26-12-2026: «¿puedes poner ambas
// opciones?»; MOM §9.5): donde la regla propone GF Courier, una persona también
// puede aprobar con ALIDRIVER, en la fila y al aprobar varios.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  bulkRetryConfirmText,
  bulkRetryNext,
  chainAlternative,
  chainOptionsText,
  isChainAlternative,
  limaRetryChain,
  pickRetryOption,
  type ChainCarrier,
} from "@/lib/lima-retry-chain";
import { RETRY_STEPS, retryHistoryVariantOf, retryVariantOf } from "@/lib/lima-retry-auto";
import { retryChainOf } from "@/lib/repro-lima-access";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const NOW = new Date("2026-11-04T15:00:00Z");
const a = (carrier: ChainCarrier, reason: string, at: string) => ({ carrier, reason, at });
const two = limaRetryChain([a("autoecom", "no_contesta", "2026-10-30T17:00:00Z")], NOW);
const facts = (retryChain: typeof two, failedOutput: Record<string, unknown> | null = null) =>
  ({ retryChain, cancelled: false, inStage: true, box: { kind: "en_oficina", since: null }, otherLiveCourier: null, failedOutput }) as unknown as Parameters<typeof retryChainOf>[0];

describe("qué filas tienen dos opciones", () => {
  it("solo la cadena que abrió AUTOECOM: la regla no cambia y ALIDRIVER es la otra", () => {
    if (two.state !== "siguiente") throw new Error("cadena");
    expect(two.next).toBe("gf_courier");
    expect(chainAlternative(two)).toBe("alidriver");
    expect(retryVariantOf(two)).toBe("autoecom_gfcourier:no_contesta");
    const chosen = { ...two, next: "alidriver" as const };
    expect(isChainAlternative(chosen)).toBe(true);
    // Con historial, pero no es una variante del panel: ningún automático la corre.
    expect(retryVariantOf(chosen)).toBeNull();
    expect(retryHistoryVariantOf(chosen)).toBe("autoecom_alidriver_2:no_contesta");
    expect(RETRY_STEPS.map((step) => step.key)).not.toContain("autoecom_alidriver_2");
  });

  it("las cadenas de tres siguen con una sola", () => {
    const second = limaRetryChain([a("alexis", "no_contesta", "2026-11-01T17:00:00Z")], NOW);
    const third = limaRetryChain([a("alexis", "no_contesta", "2026-10-29T17:00:00Z"), a("autoecom", "otro", "2026-11-01T14:00:00Z")], NOW);
    for (const chain of [second, third]) {
      if (chain.state !== "siguiente") throw new Error("cadena");
      expect(chainAlternative(chain)).toBeNull();
      expect(isChainAlternative(chain)).toBe(false);
      expect(retryHistoryVariantOf(chain)).toBe(retryVariantOf(chain));
      expect(retryChainOf(facts(chain), null, "2026-11-04", NOW)).not.toHaveProperty("alternative");
    }
  });

  it("si ALIDRIVER también falla, la cadena se agota", () => {
    expect(limaRetryChain([a("autoecom", "no_contesta", "2026-10-28T17:00:00Z"), a("alidriver", "no_contesta", "2026-11-01T14:00:00Z")], NOW))
      .toMatchObject({ state: "fuera", why: "agotada" });
  });

  it("la fila lleva la otra opción con su propia espera", () => {
    expect(retryChainOf(facts(two), null, "2026-11-04", NOW)).toMatchObject({
      next: "gf_courier", ready: true, aliclikOpen: false,
      alternative: { next: "alidriver", variant: "autoecom_alidriver_2:no_contesta", ready: true, aliclikOpen: false },
    });
    // El mismo día del fallo, ninguna de las dos.
    expect(retryChainOf(facts(two), null, "2026-10-30", NOW)).toMatchObject({ ready: false, alternative: { ready: false } });
  });
});

describe("elegir el courier", () => {
  const chain = { next: "gf_courier" as const, ready: true, aliclikOpen: false, attempt: 2, of: 2, alternative: { next: "alidriver" as const, ready: false, aliclikOpen: true } };
  const single = { next: "autoecom" as const, ready: true, aliclikOpen: false };

  it("el de la regla, la otra opción con su espera, o nada si la fila no lo ofrece", () => {
    expect(pickRetryOption(chain)).toBe(chain);
    expect(pickRetryOption(chain, "gf_courier")).toBe(chain);
    expect(pickRetryOption(chain, "alidriver")).toMatchObject({ next: "alidriver", ready: false, aliclikOpen: true, alternative: null });
    expect(pickRetryOption(chain, "autoecom")).toBeNull();
    expect(pickRetryOption(single, "alidriver")).toBeNull();
  });

  it("al aprobar varios cambia solo los que tienen dos opciones, y la pregunta cuenta cada courier", () => {
    expect([chain, single].map((c) => bulkRetryNext(c, "alidriver"))).toEqual(["alidriver", "autoecom"]);
    expect([chain, single].map((c) => bulkRetryNext(c, null))).toEqual(["gf_courier", "autoecom"]);
    expect(bulkRetryConfirmText(["gf_courier"], false)).toBe("Se creará 1 guía con GF Courier. ¿Seguir?");
    expect(bulkRetryConfirmText(["alidriver", "alidriver"], true)).toBe("Se crearán 2 guías con ALIDRIVER (las elegidas). ¿Seguir?");
    expect(bulkRetryConfirmText(["autoecom", "gf_courier", "gf_courier"], false)).toBe("Se crearán 3 guías: 2 con GF Courier y 1 con AUTOECOM. ¿Seguir?");
    expect(bulkRetryConfirmText(["autoecom", "gf_courier", "gf_courier", "alidriver"], true)).toBe("Se crearán 4 guías: 2 con GF Courier, 1 con AUTOECOM y 1 con ALIDRIVER (las elegidas). ¿Seguir?");
  });

  it("la chapa dice las dos", () => {
    expect(chainOptionsText(chain)).toBe("Reintento 2 de 2 · GF Courier o ALIDRIVER");
    expect(chainOptionsText({ attempt: 2, of: 3, next: "autoecom" })).toBe("Reintento Aliclik 2 de 3 · AUTOECOM");
  });
});

describe("la pantalla y el MOM", () => {
  it("cada botón manda su courier; al aprobar varios, también", () => {
    const row = read("components/repro-lima-pending.tsx");
    expect(row).toContain("approveAliclikRetry(orderId, chain.next)");
    expect(row).toContain("approveAliclikRetry(orderId, other.next)");
    expect(row).toContain("disabled={pending || !other.ready}");
    const board = read("components/repro-lima-board.tsx");
    expect(board).toContain("await approveAliclikRetry(row.orderId, next);");
    expect(board).toContain("const [bulkCourier, setBulkCourier] = useState<ChainNext | null>(null);");
  });

  it("la pasada automática no elige: sigue la regla", () => {
    const pass = read("lib/lima-retry-auto-server.ts");
    expect(pass).not.toContain("chainAlternative");
    expect(pass).not.toContain("pickRetryOption");
  });

  it("el MOM lo dice", () => {
    expect(read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ")).toContain("Dos opciones: GF Courier o ALIDRIVER (owner, 26-12-2026)");
  });
});
