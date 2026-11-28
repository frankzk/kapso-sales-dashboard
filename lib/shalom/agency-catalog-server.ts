// Arma el listado completo de agencias Shalom y lo guarda un día (owner, 28-11-2026; ver `agency-catalog.ts`).
//
// Primero pide el listado entero (`GET /v1/agencies`, página por página). Si no responde o viene vacío, lo pide por
// departamento (`/v1/agencies/search?departamento=…`). Con la caché de un día, las visitas de GF no gastan consultas
// de la API de Shalom. Un fallo no se guarda: si no hay listado, se lanza el error y se vuelve a intentar en la
// siguiente visita.
import { unstable_cache } from "next/cache";
import type { ShalomClient } from "./client";
import { agencyCatalogHasMore, agencyItems, mergeAgencies, SHALOM_DEPARTMENTS, type PublicShalomAgency } from "./agency-catalog";
import type { ShalomAgency } from "./types";

export interface ShalomAgencyCatalog {
  agencies: PublicShalomAgency[];
  /** Cómo se armó: el listado entero o por departamento. */
  source: "list" | "departments";
  fetched_at: string;
}

const PER_PAGE = 500;
const MAX_PAGES = 40;
/** Un día: las agencias de Shalom cambian poco. */
export const SHALOM_AGENCY_CATALOG_TTL_SECONDS = 86_400;

/** El listado entero, sin caché. Se prueba con un cliente falso. */
export async function buildShalomAgencyCatalog(client: Pick<ShalomClient, "listAgenciesPage" | "searchAgencies">, now: () => Date = () => new Date()): Promise<ShalomAgencyCatalog> {
  const pages: ShalomAgency[][] = [];
  try {
    for (let page = 1, collected = 0; page <= MAX_PAGES; page++) {
      const body = await client.listAgenciesPage(page, PER_PAGE);
      const items = agencyItems(body);
      pages.push(items);
      collected += items.length;
      if (!agencyCatalogHasMore(body, page, PER_PAGE, collected)) break;
    }
  } catch {
    // Sigue por departamento.
  }
  const listed = mergeAgencies(pages);
  if (listed.length) return { agencies: listed, source: "list", fetched_at: now().toISOString() };
  const parts = await Promise.all(SHALOM_DEPARTMENTS.map((departamento) => client.searchAgencies({ departamento }).catch(() => [] as ShalomAgency[])));
  const byDepartment = mergeAgencies(parts);
  if (!byDepartment.length) throw new Error("Shalom no devolvió agencias.");
  return { agencies: byDepartment, source: "departments", fetched_at: now().toISOString() };
}

/** El listado guardado un día en la caché de datos de Vercel (un error no se guarda). */
export function cachedShalomAgencyCatalog(client: () => Pick<ShalomClient, "listAgenciesPage" | "searchAgencies">) {
  return unstable_cache(() => buildShalomAgencyCatalog(client()), ["shalom-agency-catalog-v1"], { revalidate: SHALOM_AGENCY_CATALOG_TTL_SECONDS })();
}
