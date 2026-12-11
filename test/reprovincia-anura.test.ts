// «Llamar con Anura» en la ficha de la guía de Repro Provincia (owner, 10-12-2026: «quiero hacer el módulo de Repro
// Provincia para que puedan llamar desde Anura ahí mismo»; MOM §8.7). Es el mismo botón de la ficha del pedido, con el
// pedido de la guía, y el resultado se registra en «Registrar o programar llamada» de la misma ficha.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");
const ui = read("components/shipments.tsx");

describe("Repro Provincia: Llamar con Anura", () => {
  it("usa el botón y el panel de la ficha del pedido, con el pedido de la guía", () => {
    expect(ui).toContain('import { AnuraCallButton, useAnuraOrderPanel } from "@/components/anura-call";');
    expect(ui).toContain("const anuraOrderId = shipment?.order_id ?? null;");
    expect(ui).toContain('const anura = useAnuraOrderPanel(anuraOrderId ?? "", Boolean(anuraOrderId));');
    // Sin pedido o sin poder llamar (anexo, permiso, celular peruano), no hay botón.
    expect(ui).toContain("{anuraOrderId && anura.panel?.enabled && (");
    expect(flat(ui)).toContain("<AnuraCallButton key={anuraOrderId} orderId={anuraOrderId}");
  });

  it("no importa nada del servidor de Anura: solo el componente del cliente", () => {
    expect(ui).not.toMatch(/from "@\/lib\/anura\/(server|calls|recording)"/);
  });

  it("«Registrar el resultado» lleva a «Registrar o programar llamada», de la guía viva o de recuperación", () => {
    expect(ui).toContain('const REPROVINCIA_CALL_DESK = "[data-reprovincia-call-desk]";');
    expect(ui).toContain("deskSelector={REPROVINCIA_CALL_DESK}");
    expect(ui).toContain('<section aria-labelledby="guia-llamada" className={ACTION_CARD} data-reprovincia-call-desk="">');
    expect(ui).toContain('<section aria-labelledby="guia-recuperacion" className={ACTION_CARD} data-reprovincia-call-desk="">');
    expect(ui).toContain("panelRef.current?.querySelector<HTMLElement>(REPROVINCIA_CALL_DESK)");
  });

  it("al terminar recarga la guía y el panel de Anura", () => {
    expect(flat(ui)).toContain("onEnded={() => { setReloadKey((k) => k + 1); void anura.reload(); }}");
  });

  it("el MOM y DESIGN lo documentan", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**También en Repro Provincia (owner, 10-12-2026:");
    expect(mom).toContain("La llamada es del **pedido de la guía** (`shipments.order_id`)");
    expect(read("DESIGN.md")).toContain("**Ficha de la guía en Repro Provincia** (`components/shipments.tsx`, 10-12-2026)");
  });
});

describe("Repro Provincia: buscador y hora de Aliclik (10-12-2026)", () => {
  it("la lista lee la hora de Aliclik y la muestra bajo el motivo; el buscador dice qué busca", () => {
    expect(read("lib/shipments-access.ts")).toContain('"api_updated_at";');
    expect(read("lib/shipments-access.ts")).toContain("const filters = shipmentSearchFilters(query);");
    expect(ui).toContain("const updated = aliclikUpdatedLabel(s);");
    expect(ui).toContain('placeholder="Buscar guía, pedido, celular o nombre…"');
  });

  it("el MOM y DESIGN lo documentan", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**La cola lo dice (owner, 10-12-2026: «aquí me falta la fecha de la última actualización de Aliclik»).**");
    expect(mom).toContain("**El buscador (owner, 10-12-2026:");
    expect(read("DESIGN.md")).toContain("«Aliclik · hoy 17:35» en 12 px `ink-500` tabular");
  });
});
