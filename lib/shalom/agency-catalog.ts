// El listado de agencias Shalom que Kapta comparte con GF Courier (owner, 28-11-2026: «para darle las agencias de Shalom
// en un desplegable a los clientes de las tiendas externas cuando suban sus pedidos… en Kapta tenemos el listado de las
// agencias Shalom a través del API de Shalom»; «solo lectura, sin clave»).
//
// Son datos públicos de Shalom —nombre, dirección y ubicación de cada agencia—, sin nada de clientes. Puro: lo que se lee
// de la API y cómo se ordena. Quien lo pide y lo guarda está en `agency-catalog-server.ts`.
import type { ShalomAgency } from "./types";

/** Una agencia como la ve GF: lo justo para elegirla y para que su rótulo diga a dónde va. */
export interface PublicShalomAgency {
  /** El id de la agencia en Shalom, como texto (GF lo guarda en `destination_agency_id`). */
  id: string;
  name: string;
  department: string | null;
  province: string | null;
  district: string | null;
  address: string | null;
}

/** Los 24 departamentos y el Callao, para pedir el listado por partes si la API no lo da entero. */
export const SHALOM_DEPARTMENTS = [
  "Amazonas", "Áncash", "Apurímac", "Arequipa", "Ayacucho", "Cajamarca", "Callao", "Cusco", "Huancavelica", "Huánuco",
  "Ica", "Junín", "La Libertad", "Lambayeque", "Lima", "Loreto", "Madre de Dios", "Moquegua", "Pasco", "Piura", "Puno",
  "San Martín", "Tacna", "Tumbes", "Ucayali",
] as const;

const text = (value: unknown): string | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const t = String(value).trim().replace(/\s+/g, " ");
  return t || null;
};

/** Lo que sirve de una agencia de la API; sin id o sin nombre, nada. */
export function publicAgency(a: ShalomAgency | null | undefined): PublicShalomAgency | null {
  const id = text(a?.id), name = text(a?.nombre);
  if (!a || !id || !name) return null;
  return { id, name, department: text(a.departamento), province: text(a.provincia), district: text(a.distrito), address: text(a.direccion) };
}

const sortKey = (a: PublicShalomAgency) =>
  [a.department ?? "~", a.province ?? "~", a.district ?? "~", a.name].map((x) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()).join("|");

/** Une las listas (de páginas o de departamentos), sin repetir una agencia, por departamento, provincia, distrito y nombre. */
export function mergeAgencies(lists: readonly (readonly ShalomAgency[])[]): PublicShalomAgency[] {
  const byId = new Map<string, PublicShalomAgency>();
  for (const list of lists) for (const raw of list) { const a = publicAgency(raw); if (a && !byId.has(a.id)) byId.set(a.id, a); }
  return [...byId.values()].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
}

/** Las agencias de una respuesta de la API: un arreglo, o `items` / `data`. */
export function agencyItems(body: unknown): ShalomAgency[] {
  if (Array.isArray(body)) return body as ShalomAgency[];
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const list = b?.items ?? b?.data ?? b?.agencies;
  return Array.isArray(list) ? (list as ShalomAgency[]) : [];
}

/**
 * ¿Hay otra página? Lo que diga la respuesta (`next_page_url`, `last_page`, `total`, `has_more`); si no dice nada, una
 * página llena puede tener otra detrás.
 */
export function agencyCatalogHasMore(body: unknown, page: number, perPage: number, collected: number): boolean {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const meta = b.meta && typeof b.meta === "object" ? (b.meta as Record<string, unknown>) : {};
  const pick = (k: string) => b[k] ?? meta[k];
  const items = agencyItems(body).length;
  if (!items) return false;
  if (typeof pick("has_more") === "boolean") return pick("has_more") as boolean;
  if ("next_page_url" in b || "next_page_url" in meta) return Boolean(pick("next_page_url"));
  const last = Number(pick("last_page") ?? pick("total_pages"));
  if (Number.isFinite(last) && last > 0) return page < last;
  const total = Number(pick("total"));
  if (Number.isFinite(total) && total > 0) return collected < total;
  return items >= perPage;
}
