import { describe, expect, it } from "vitest";
import { gfCoverageGap, gfCoverageRows, gfCoveredUbigeos, limaCallaoUbigeo, type GfCoverageRate } from "@/lib/gf-coverage";

// Las listas que GF devolvió el 09-12-2026 (DISTRICT_NOT_COVERED): Kenku cubre 43 distritos, Aurela 40.
const AURELA = ["Callao", "Bellavista", "Carmen de la Legua Reynoso", "La Perla", "La Punta", "Ventanilla", "Mi Perú", "Cercado de Lima",
  "Ate", "Barranco", "Breña", "Carabayllo", "Chaclacayo", "Chorrillos", "Cieneguilla", "Comas", "El Agustino", "Independencia",
  "Jesús María", "La Molina", "La Victoria", "Lince", "Los Olivos", "Lurigancho-Chosica", "Magdalena del Mar", "Pueblo Libre",
  "Miraflores", "Puente Piedra", "San Borja", "San Isidro", "San Juan de Lurigancho", "San Juan de Miraflores", "San Luis",
  "San Martín de Porres", "San Miguel", "Santa Anita", "Santiago de Surco", "Surquillo", "Villa El Salvador", "Villa María del Triunfo"];
const KENKU = [...AURELA, "Lurín", "Pachacámac", "Rímac"];
const covered = (names: string[]) => new Set(names.map((n) => limaCallaoUbigeo(n)!));

describe("la cobertura de GF por tienda en la Mesa de ruta (owner, 09-12-2026, #KP211317)", () => {
  it("cada distrito de las listas de GF tiene su ubigeo en Kapta", () => {
    for (const name of KENKU) expect(limaCallaoUbigeo(name), name).toMatch(/^(15|07)\d{4}$/);
    expect(covered(KENKU).size).toBe(43);
  });

  it("Ancón fuera del contrato: GF no se ofrece y dice por qué", () => {
    expect(gfCoverageGap("Ancón", covered(KENKU))).toBe(
      "GF Courier no cubre Ancón en el contrato de esta tienda. Usa otra salida o pide a GF que agregue el distrito.");
    // El Rímac: Kenku lo tiene, Aurela no.
    expect(gfCoverageGap("Rímac", covered(KENKU))).toBeNull();
    expect(gfCoverageGap("Rimac", covered(AURELA))).toMatch(/no cubre Rimac/);
  });

  it("una grafía que Kapta reconoce se mira por su distrito", () => {
    expect(gfCoverageGap("Villa María", covered(AURELA))).toBeNull();
    expect(gfCoverageGap("Huachipa", covered(AURELA))).toBeNull();
    expect(gfCoverageGap("Santa Beatriz", covered(AURELA))).toBeNull();
  });

  it("no bloquea lo que Kapta no sabe ni cuando GF no respondió", () => {
    expect(gfCoverageGap("Lima", covered(AURELA))).toBeNull();
    expect(gfCoverageGap("Ventanilla - Pachacútec", covered(AURELA))).toBeNull();
    expect(gfCoverageGap(null, covered(AURELA))).toBeNull();
    expect(gfCoverageGap("Ancón", null)).toBeNull();
  });

  it("cuenta la tarifa encendida y vigente hoy o en los dos días siguientes", () => {
    const rate = (ubigeo: string, extra: Partial<GfCoverageRate> = {}): GfCoverageRate =>
      ({ ubigeo, enabled: true, valid_from: "2026-11-01", valid_until: null, ...extra });
    const set = gfCoveredUbigeos([
      rate("150101"),
      rate("150102", { enabled: false }),
      rate("150103", { valid_until: "2026-12-08" }), // terminó ayer
      rate("150104", { valid_from: "2026-12-11" }), // empieza en dos días
      rate("150105", { valid_from: "2026-12-20" }), // todavía no
      rate("150106", { valid_until: "2026-12-09" }), // hoy es su último día
    ], "2026-12-09");
    expect([...set].sort()).toEqual(["150101", "150104", "150106"]);
  });

  it("lee la respuesta de GF como arreglo o como { data } y descarta lo que no es una tarifa", () => {
    const row = { ubigeo: "150128", district: "Rímac", enabled: true, valid_from: "2026-11-16", valid_until: null };
    expect(gfCoverageRows([row, { ubigeo: "x" }, null])).toEqual([row]);
    expect(gfCoverageRows({ data: [row] })).toEqual([row]);
    expect(gfCoverageRows({ error: "x" })).toEqual([]);
  });
});
