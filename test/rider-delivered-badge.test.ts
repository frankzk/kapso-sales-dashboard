// «Entregado · por validar» en la ficha (owner, 05-12-2026). Daysi reportó #KP139357: Yhoni lo entregó el 07/10 con Yape,
// foto y comprobante, y la ficha seguía «En proceso» porque nadie validó el cierre de la ruta. Había 2.248 pedidos de Lima
// así y los pasaba a «Entregado» a mano. Solo cambia la etiqueta: el estado y la cola de validación no se tocan.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { StatusBadge } from "@/components/order-master-shared";
import { RIDER_DELIVERED_HINT, RIDER_DELIVERED_LABEL, limaRiderDelivered } from "@/lib/lima-delivery";

const html = (props: Parameters<typeof StatusBadge>[0]) => renderToStaticMarkup(createElement(StatusBadge, props));

describe("la chapa del estado en la ficha", () => {
  it("con la entrega reportada por el motorizado dice «Entregado · por validar» y explica qué falta", () => {
    const out = html({ status: "en_proceso", riderDelivered: true });
    expect(out).toContain(`>${RIDER_DELIVERED_LABEL}<`);
    expect(out).not.toContain(">En proceso<");
    expect(out).toContain("falta validar el cierre");
    expect(RIDER_DELIVERED_LABEL).toBe("Entregado · por validar");
    expect(RIDER_DELIVERED_HINT).toContain("El estado general sigue «En proceso»");
  });

  it("sin ese reporte, el estado de siempre", () => {
    expect(html({ status: "en_proceso" })).toContain("En proceso");
    expect(html({ status: "en_proceso", riderDelivered: false })).not.toContain(RIDER_DELIVERED_LABEL);
    expect(html({ status: "entregado" })).toContain("Entregado");
    expect(html({ status: "entregado" })).not.toContain("por validar");
  });

  it("la ficha la decide con la misma regla que cuenta esas entregas en «Entrega Lima»", () => {
    const drawer = readFileSync(resolve(process.cwd(), "components/order-drawer.tsx"), "utf8");
    expect(drawer).toContain("riderDelivered={limaRiderDelivered({ generalStatus: detail.row.general_status");
    // En proceso + Por cerrar › Validación de cierre pendiente: sí. Ya entregado, anulado o devuelto, u otra subetapa: no.
    expect(limaRiderDelivered({ generalStatus: "en_proceso", stage: "por_cerrar", substage: "validacion_cierre_pendiente" })).toBe(true);
    for (const generalStatus of ["entregado", "anulado", "devuelto"]) {
      expect(limaRiderDelivered({ generalStatus, stage: "por_cerrar", substage: "validacion_cierre_pendiente" })).toBe(false);
    }
    expect(limaRiderDelivered({ generalStatus: "en_proceso", stage: "por_cerrar", substage: "pendiente_liquidacion" })).toBe(false);
    expect(limaRiderDelivered({ generalStatus: "en_proceso", stage: "en_curso", substage: "en_reparto" })).toBe(false);
  });
});
