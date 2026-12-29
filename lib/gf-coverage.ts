// La cobertura de GF Courier por tienda, para la Mesa de ruta (owner, 09-12-2026, #KP211317: «en este Ancón GF
// Courier no nos da cobertura. No debería de salir como opción»). Kapta sugería GF para cualquier pedido de Lima de
// una tienda con GF encendido, sin mirar qué distritos cubre el contrato de ESA tienda (Kenku cubre 43 distritos,
// Aurela 40: sin Rímac, Lurín ni Pachacámac). La lista sale de GF (`GET /v1/coverage`); aquí, puro, se decide si el
// distrito del pedido está en ella.
//
// Solo se bloquea lo que Kapta SABE que no está: un distrito que no reconoce, o «Lima» a secas (GF busca el real en
// la dirección), no bloquea, y GF decide al crear la guía, como hasta ahora.
import { normalizeCoverageLabel, resolveLimaDistrict } from "@/lib/order-coverage";
import { UBIGEO_BY_CITY } from "@/lib/ubigeo";

/** Una tarifa de cobertura del contrato del comercio en GF (`GET /v1/coverage`). */
export interface GfCoverageRate {
  ubigeo: string;
  district?: string | null;
  enabled: boolean;
  valid_from: string;
  valid_until?: string | null;
}

/** Los días en que GF puede entregar una guía creada hoy: hoy y los dos siguientes (por si cae domingo). */
export const GF_COVERAGE_WINDOW_DAYS = 3;

function plusDays(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** La respuesta de GF: el arreglo, o `{ data: [...] }`. Lo que no es una tarifa se descarta. */
export function gfCoverageRows(body: unknown): GfCoverageRate[] {
  const list = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data : [];
  return list.filter((r): r is GfCoverageRate => {
    const row = r as Partial<GfCoverageRate> | null;
    return typeof row?.ubigeo === "string" && /^\d{6}$/.test(row.ubigeo) && typeof row.valid_from === "string" && typeof row.enabled === "boolean";
  });
}

/**
 * Los ubigeos con una tarifa encendida y vigente algún día entre `today` y los siguientes (`GF_COVERAGE_WINDOW_DAYS`).
 * GF mira la tarifa del día de entrega, que es hoy o el siguiente día hábil: con la ventana, un distrito que empieza
 * mañana no se bloquea hoy, y uno que dejó de cubrirse ayer sí.
 */
export function gfCoveredUbigeos(rates: readonly GfCoverageRate[], today: string): Set<string> {
  const days = Array.from({ length: GF_COVERAGE_WINDOW_DAYS }, (_, i) => plusDays(today, i));
  const covered = new Set<string>();
  for (const r of rates) {
    if (!r.enabled) continue;
    const from = r.valid_from.slice(0, 10);
    const until = r.valid_until ? r.valid_until.slice(0, 10) : null;
    if (days.some((day) => from <= day && (until === null || until >= day))) covered.add(r.ubigeo);
  }
  return covered;
}

/** La fuente de `sync_state` donde queda la última cobertura que GF devolvió a cada tienda (lib/gf-coverage-server.ts). */
export const GF_COVERAGE_SYNC_SOURCE = "gf_coverage";

/** Lo que se guarda de cada lectura: solo lo que decide si un distrito está cubierto; la tarifa no va. */
export function gfCoverageCopy(rates: readonly GfCoverageRate[]): string {
  return JSON.stringify(rates.map((r) => ({ ubigeo: r.ubigeo, enabled: r.enabled, valid_from: r.valid_from, valid_until: r.valid_until ?? null })));
}

/** La copia guardada (`sync_state.cursor`), o null si no se entiende. */
export function readGfCoverageCopy(cursor: string | null | undefined): GfCoverageRate[] | null {
  if (!cursor) return null;
  try {
    const body: unknown = JSON.parse(cursor);
    return Array.isArray(body) ? gfCoverageRows(body) : null;
  } catch {
    return null;
  }
}

/** Lo que muestra Configuración → Sincronización en vez de la copia: «42 distritos con cobertura». */
export function describeGfCoverageCopy(cursor: string | null | undefined, today: string): string | null {
  const rates = readGfCoverageCopy(cursor);
  if (!rates) return null;
  const count = gfCoveredUbigeos(rates, today).size;
  return `${count} ${count === 1 ? "distrito" : "distritos"} con cobertura`;
}

/**
 * El ubigeo de un distrito de Lima Metropolitana o del Callao, si Kapta lo reconoce (nombre oficial o una grafía
 * suya: «Villa María», «SJL», «Huachipa»). «Lima» a secas no es un distrito para GF: null.
 */
export function limaCallaoUbigeo(district: string | null | undefined): string | null {
  if (normalizeCoverageLabel(district) === "lima") return null;
  const name = resolveLimaDistrict(district);
  if (!name) return null;
  const key = name === "lurigancho chosica" ? "lurigancho" : name;
  return UBIGEO_BY_CITY.lima?.[key] ?? UBIGEO_BY_CITY.callao?.[key] ?? null;
}

/**
 * El motivo para no ofrecer GF, o null si GF puede llevarlo o Kapta no sabe el distrito. `covered` null = no se pudo
 * leer la cobertura de GF: no se bloquea (GF decide al crear la guía).
 */
export function gfCoverageGap(district: string | null | undefined, covered: ReadonlySet<string> | null): string | null {
  if (!covered) return null;
  const ubigeo = limaCallaoUbigeo(district);
  if (!ubigeo || covered.has(ubigeo)) return null;
  const name = (district ?? "").replace(/\s+/g, " ").trim();
  return `GF Courier no cubre ${name} en el contrato de esta tienda. Usa otra salida o pide a GF que agregue el distrito.`;
}
