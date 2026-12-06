// «¿Se llama?» en el cajón de Repro Provincia (owner, 30-11-2026; MOM §11).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { callAdvice } from "@/lib/reproprovincia-call-advice";

const now = new Date("2026-11-30T17:00:00Z");

describe("¿se llama a una guía anulada?", () => {
  it("Anulado · Reproprovincia: sí, con hasta cuándo y lo que ya se hizo", () => {
    const a = callAdvice({ deliveryStatus: "anulado", recovery: "activa", recoveryDeadline: "2026-12-07T15:40:26Z", callCount: 0, now })!;
    expect(a.call).toBe(true);
    expect(a.title).toBe("Sí, llama: la venta se puede recuperar");
    expect(a.body).toContain("hasta el 07/12 (quedan 7 días)");
    expect(a.body).toContain("registra «Cliente no quiere»");
    expect(a.done).toBe("Nadie la ha llamado todavía desde Repro Provincia.");
  });
  it("con llamadas: cuántas, cuándo y quién", () => {
    const a = callAdvice({ deliveryStatus: "anulado", recovery: "activa", recoveryDeadline: "2026-12-01T03:00:00Z", callCount: 2, lastCall: { at: "2026-11-30T15:00:00Z", by: "Ericka" }, now })!;
    expect(a.body).toContain("(queda 1 día)");
    expect(a.done).toBe("2 llamadas registradas · la última el 30/11 por Ericka.");
  });
  it("sin stock en Swayp lo dice", () => {
    const a = callAdvice({ deliveryStatus: "anulado", recovery: "activa", recoveryDeadline: null, callCount: 0, swaypSinStock: true, now })!;
    expect(a.body).toContain("Swayp no tiene stock en este destino");
  });
  it("vencida, rechazo, descartada o sin recuperación: no se llama", () => {
    for (const recovery of ["vencida", "rechazo_no_reenviado", "descartada", null] as const) {
      const a = callAdvice({ deliveryStatus: "anulado", recovery, recoveryDeadline: "2026-11-20T00:00:00Z", callCount: 1, now })!;
      expect(a.call).toBe(false);
      expect(a.title.startsWith("No se llama")).toBe(true);
    }
  });
  it("una guía que no está anulada no lleva este aviso", () => {
    expect(callAdvice({ deliveryStatus: "pendiente", recovery: null, recoveryDeadline: null, callCount: 0, now })).toBeNull();
  });
  it("el MOM lo cuenta", () => {
    expect(readFileSync("docs/mom/master-pedidos-v1.md", "utf8")).toContain("«¿Se llama?» en el cajón (30-11-2026");
  });
});
