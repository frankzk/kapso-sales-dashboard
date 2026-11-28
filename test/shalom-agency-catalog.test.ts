// El listado de agencias Shalom que Kapta comparte con GF Courier (owner, 28-11-2026: «solo lectura, sin clave»).
// Datos FICTICIOS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { agencyCatalogHasMore, agencyItems, mergeAgencies, publicAgency, SHALOM_DEPARTMENTS } from "@/lib/shalom/agency-catalog";
import { buildShalomAgencyCatalog } from "@/lib/shalom/agency-catalog-server";
import type { ShalomAgency } from "@/lib/shalom/types";

const ag = (id: number, nombre: string, departamento: string, provincia = departamento, distrito = provincia): ShalomAgency =>
  ({ id, nombre, departamento, provincia, distrito, direccion: `Av. FICTICIA ${id}`, latitud: -12, longitud: -77 });
const NOW = () => new Date("2026-11-28T15:00:00Z");

describe("publicAgency y mergeAgencies", () => {
  it("solo lo público de cada agencia, con el id como texto; sin id o sin nombre, nada", () => {
    expect(publicAgency(ag(12, " Shalom  Av. Cusco ", "Ayacucho", "Huamanga", "Ayacucho"))).toEqual({
      id: "12", name: "Shalom Av. Cusco", department: "Ayacucho", province: "Huamanga", district: "Ayacucho", address: "Av. FICTICIA 12" });
    expect(publicAgency({ id: 0, nombre: "" } as ShalomAgency)).toBeNull();
    expect(publicAgency(null)).toBeNull();
  });
  it("une sin repetir y ordena por departamento, provincia, distrito y nombre (sin tildes)", () => {
    const list = mergeAgencies([[ag(3, "Shalom Ica", "Ica"), ag(1, "Shalom Arequipa Centro", "Arequipa")], [ag(1, "Shalom Arequipa Centro", "Arequipa"), ag(2, "Shalom Áncash Huaraz", "Áncash", "Huaraz")]]);
    expect(list.map((a) => a.id)).toEqual(["2", "1", "3"]);
  });
});

describe("agencyItems y agencyCatalogHasMore: lo que devuelva la API", () => {
  it("un arreglo, `items`, `data` o `agencies`", () => {
    expect(agencyItems([ag(1, "A", "Lima")])).toHaveLength(1);
    expect(agencyItems({ items: [ag(1, "A", "Lima")] })).toHaveLength(1);
    expect(agencyItems({ data: [ag(1, "A", "Lima")], meta: { last_page: 1 } })).toHaveLength(1);
    expect(agencyItems({ agencies: [] })).toEqual([]);
    expect(agencyItems("raro")).toEqual([]);
  });
  it("sigue según la paginación que traiga; sin ella, una página llena puede tener otra", () => {
    const items = [ag(1, "A", "Lima")];
    expect(agencyCatalogHasMore({ items, meta: { last_page: 3 } }, 1, 500, 1)).toBe(true);
    expect(agencyCatalogHasMore({ items, last_page: 3 }, 3, 500, 1)).toBe(false);
    expect(agencyCatalogHasMore({ items, next_page_url: null }, 1, 1, 1)).toBe(false);
    expect(agencyCatalogHasMore({ items, total: 2 }, 1, 500, 1)).toBe(true);
    expect(agencyCatalogHasMore({ items, has_more: false }, 1, 1, 1)).toBe(false);
    expect(agencyCatalogHasMore(items, 1, 1, 1)).toBe(true);
    expect(agencyCatalogHasMore(items, 1, 500, 1)).toBe(false);
    expect(agencyCatalogHasMore({ items: [] }, 1, 500, 0)).toBe(false);
  });
});

describe("buildShalomAgencyCatalog: el listado entero o, si no, por departamento", () => {
  it("con el listado entero, página por página", async () => {
    const pages: Record<number, unknown> = { 1: { items: [ag(1, "Shalom Lima Centro", "Lima")], meta: { last_page: 2 } }, 2: { items: [ag(2, "Shalom Piura", "Piura")], meta: { last_page: 2 } } };
    const asked: number[] = [];
    const catalog = await buildShalomAgencyCatalog({
      listAgenciesPage: async (page) => { asked.push(page); return pages[page]; },
      searchAgencies: async () => { throw new Error("no debería pedir por departamento"); },
    }, NOW);
    expect(asked).toEqual([1, 2]);
    expect(catalog).toMatchObject({ source: "list", fetched_at: "2026-11-28T15:00:00.000Z" });
    expect(catalog.agencies.map((a) => a.name)).toEqual(["Shalom Lima Centro", "Shalom Piura"]);
  });
  it("si el listado entero falla o viene vacío, por departamento (los 25)", async () => {
    const asked: string[] = [];
    const catalog = await buildShalomAgencyCatalog({
      listAgenciesPage: async () => { throw new Error("404"); },
      searchAgencies: async ({ departamento }) => { asked.push(departamento!); return departamento === "Cusco" ? [ag(7, "Shalom Cusco", "Cusco")] : departamento === "Puno" ? [ag(8, "Shalom Juliaca", "Puno", "San Román")] : []; },
    }, NOW);
    expect(asked).toHaveLength(SHALOM_DEPARTMENTS.length);
    expect(catalog.source).toBe("departments");
    expect(catalog.agencies.map((a) => a.id)).toEqual(["7", "8"]);
  });
  it("sin ninguna agencia, error (no se guarda un listado vacío)", async () => {
    await expect(buildShalomAgencyCatalog({ listAgenciesPage: async () => ({ items: [] }), searchAgencies: async () => [] }, NOW)).rejects.toThrow("Shalom no devolvió agencias.");
  });
});

describe("la ruta pública /api/shalom/agencias", () => {
  const route = readFileSync(resolve(__dirname, "../app/api/shalom/agencias/route.ts"), "utf8");
  it("solo lectura, sin clave, con caché, y sin datos de clientes", () => {
    expect(route).toContain("export async function GET()");
    expect(route).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)/);
    expect(route).toContain("cachedShalomAgencyCatalog(publicClient)");
    expect(route).toContain("public, s-maxage=21600, stale-while-revalidate=86400");
    // Las rutas /api no pasan por el inicio de sesión del panel (proxy.ts): es pública a propósito.
    expect(readFileSync(resolve(__dirname, "../proxy.ts"), "utf8")).toContain("(?!api|");
  });
});
