import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gfNextDayNote, gfRequestedDay } from "@/lib/gf-courier-order";

// #KP211416 (owner, 05-12-2026): la Mesa de ruta pidió la guía GF para hoy después del corte y GF respondió
// CUTOFF_EXCEEDED. «Igual se debería de crear para la siguiente fecha disponible; si lo quiero sacar hoy, dentro de GF lo
// jalo a hoy.» Hoy no se le pide a GF: decide su corte.
const SAB = "2026-12-05", DOM = "2026-12-06", LUN = "2026-12-07";

describe("guía GF: hoy no se le pide a GF (#KP211416)", () => {
  it("solo se pide un día que viene; hoy, un día pasado o ninguno, no", () => {
    expect(gfRequestedDay(SAB, SAB)).toBeNull();
    expect(gfRequestedDay(LUN, SAB)).toBe(LUN);
    expect(gfRequestedDay("2026-12-04", SAB)).toBeNull();
    expect(gfRequestedDay(null, SAB)).toBeNull();
    expect(gfRequestedDay(undefined, SAB)).toBeNull();
    expect(gfRequestedDay(`${LUN}T12:00:00-05:00`, SAB)).toBe(LUN);
  });

  it("el aviso dice el día que puso GF cuando hoy ya no sale", () => {
    expect(gfNextDayNote({ asked: null, estimated: LUN, today: SAB }))
      .toBe("Pasó el corte de hoy en GF: sale el lun 07/12. Si tiene que salir hoy, pásala a hoy desde GF (Cambiar fecha).");
    expect(gfNextDayNote({ asked: null, estimated: LUN, today: DOM })).toBe("GF no reparte los domingos: sale el lun 07/12.");
  });

  it("sin aviso si sale hoy, si se pidió un día que viene o si GF no devolvió una fecha", () => {
    expect(gfNextDayNote({ asked: null, estimated: SAB, today: SAB })).toBeNull();
    expect(gfNextDayNote({ asked: LUN, estimated: LUN, today: SAB })).toBeNull();
    expect(gfNextDayNote({ asked: null, estimated: null, today: SAB })).toBeNull();
    expect(gfNextDayNote({ asked: null, estimated: "", today: SAB })).toBeNull();
  });

  const guide = readFileSync("lib/gf-courier-guide.ts", "utf8");
  it("la creación pide el día que viene y sigue confirmando con el día que tocaba", () => {
    expect(guide).toContain("const asked = gfRequestedDay(day, today);");
    expect(guide).toContain("scheduledFor: asked,");
    expect(guide).not.toContain("scheduledFor: day,");
    expect(guide).toContain("confirmed: gfGuideConfirmed({ actor: ctx.userId, scheduledDate: day, closedInLeads, callAgain, agreed }),");
    expect(guide).toContain("nextDayNote: adopted ? null : gfNextDayNote({ asked, estimated: gf.estimated_delivery_date, today })");
  });

  it("la Mesa de ruta lo dice en el aviso y la simulación arma el día igual", () => {
    expect(readFileSync("app/dashboard/pedidos/gf-courier-actions.ts", "utf8")).toContain("result.nextDayNote ? ` ${result.nextDayNote}` : \"\"");
    const sim = readFileSync("lib/gf-courier-simulate-server.ts", "utf8");
    expect(sim).toMatch(/scheduledFor: gfRequestedDay\([\s\S]*?await reproAgreedGfDay\(admin, orderId\), ctx\.today\),/);
  });

  it("el MOM lo documenta", () => {
    const mom = readFileSync("docs/mom/master-pedidos-v1.md", "utf8");
    expect(mom).toContain("**Hoy no se le pide a GF: decide su corte (owner, 05-12-2026, #KP211416");
    expect(mom).toContain("`gfRequestedDay`");
    expect(mom).toContain("`SAME_DAY_ADMIN_ONLY`");
  });
});
