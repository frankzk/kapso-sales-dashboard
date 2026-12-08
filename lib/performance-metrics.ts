import { LEADS_DELTA_REASONS, LEADS_HASH_NAMES, type LeadsDeltaReason } from "@/lib/leads-delta";
export const CLIENT_PERFORMANCE_METRIC_NAMES = [
  "dashboard:navigation",
  "kapso:lead-drawer-open",
  "kapso:call-save",
  "kapso:whatsapp-chat-first-paint",
  "kapso:whatsapp-send",
  // «Guardar y pasar al siguiente» de Repro Lima (owner, 24-11-2026): pasó, no
  // había siguiente, o la URL volvió al pedido guardado y se reabrió el siguiente.
  "repro:next",
  "repro:next-missing",
  "repro:next-reverted",
  // La cola de Leads llegó y se ve (27-11-2026): cuánto se esperó desde que se
  // pidió, cuánto tardó en bajar y cuánto pesa. Solo números.
  "leads:board-data",
  // La recarga parcial de «Por llamar» (28-11-2026): si salió parcial o entera
  // y por qué, cuánto pesó y, en el modo sombra, si coincidió con la entera.
  "leads:delta",
] as const;

export type ClientPerformanceMetricName = (typeof CLIENT_PERFORMANCE_METRIC_NAMES)[number];

export type ClientPerformanceMetric = {
  name: ClientPerformanceMetricName;
  durationMs: number;
  from?: string;
  to?: string;
  prefetched?: boolean;
  prefetchLeadMs?: number;
  connection?: string;
  /** `leads:board-data`: filas que llegaron. */
  rows?: number;
  /** `leads:board-data`: desde que se pidió hasta que terminó de bajar. */
  downloadMs?: number;
  /** `leads:board-data`: lo que pesa la respuesta, en KB (sin comprimir). */
  kb?: number;
  /** `leads:board-data`: lo que viajó por la red, en KB. */
  transferKb?: number;
  /** `leads:delta`: «sombra» (nadie la ve) o «activo». */
  deltaMode?: "sombra" | "activo";
  /** `leads:delta`: «parcial» o «completa» (se recargó o se habría recargado entera). */
  deltaResult?: "parcial" | "completa";
  /** `leads:delta`: por qué fue completa (código de LEADS_DELTA_REASONS). */
  deltaReason?: LeadsDeltaReason;
  /** `leads:delta`: leads que cambiaron y leads que salieron. */
  changed?: number;
  removed?: number;
  /** `leads:delta`, sombra: ¿coincidió con la cola entera? */
  same?: boolean;
  /** `leads:delta`, sombra: diferencias por el rato entre las dos lecturas, y las de verdad. */
  timing?: number;
  content?: number;
  stale?: number;
  missing?: number;
  extra?: number;
  /** `leads:delta`, sombra: nombres de los campos que difirieron (columnas, nunca valores). */
  fields?: string;
  /** `leads:delta`, sombra: nombres de los mapas cuya huella difirió. */
  maps?: string;
  /** `leads:delta`, sombra: ¿mismos conteos? */
  countsEqual?: boolean;
  countFields?: string;
  /** Misma firma del reparto y mismas versiones visibles en ambas lecturas. */
  sameSnapshot?: boolean;
  /** El servidor hizo un segundo intento tras detectar versiones distintas. */
  versionRetried?: boolean;
  /** `leads:delta`: ¿reparto por bloques activo para esta persona? */
  routed?: boolean;
  /** `leads:delta`, sombra: cuánto tardó la comparación en el navegador. */
  compareMs?: number;
};

const DELTA_REASONS = new Set<string>(LEADS_DELTA_REASONS);
const DELTA_MAP_NAMES = new Set<string>(LEADS_HASH_NAMES);
const DELTA_COUNT_NAMES = new Set(["por_llamar", "sin_llamar", "handoff", "yape", "seguimientos", "devolvieron", "ganados", "perdidos"]);

/** Un booleano, `undefined` si no vino; `null` si vino mal. */
function optionalBoolean(value: unknown): boolean | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : null;
}

/** Una lista de nombres separados por comas: columnas (`a_z`) o los mapas conocidos. */
function nameList(value: unknown, allowed: ((name: string) => boolean)): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 400) return null;
  if (value === "") return "";
  const names = value.split(",");
  return names.every((name) => allowed(name)) ? names.join(",") : null;
}

/** Un número entero entre 0 y `max`, o `undefined` si no vino; `null` si vino mal. */
function boundedCount(value: unknown, max: number): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) return null;
  return Math.round(value);
}

/**
 * Secciones del panel que la telemetría puede nombrar.
 *
 * ESTA ES LA ÚNICA LISTA. `sanitizeDashboardPath` (lib/client-performance.ts)
 * reduce cualquier ruta a una de estas antes de que la métrica salga del
 * navegador, y `dashboardRoute` de aquí abajo las valida al llegar. Cuando
 * estaban duplicadas se separaron sin que nada fallara: el cliente mandaba
 * `/dashboard/pedidos` y el servidor lo rechazaba con 400, así que la página
 * más pesada del panel era justamente la única sin medir.
 *
 * Añadir una sección nueva del panel es añadirla aquí, y nada más.
 *
 * Lo que NO va: nada con id dentro (`/dashboard/[storeId]`). Todo lo que no
 * esté en la lista se reduce a `/dashboard/other`, que es lo que mantiene la
 * telemetría libre de identificadores.
 */
export const DASHBOARD_SECTIONS = [
  "leads",
  "pedidos",
  "pagos",
  "envios",
  "productividad",
  "costos",
  "liquidaciones",
  "rutas",
  "stores",
  "team",
  // Despacho del día y Grupo GF (25-11-2026): caía en `/dashboard/other`.
  "courier",
] as const;

/**
 * Pantallas que se miden aparte de su sección (25-11-2026).
 *
 * Repro Lima vive en `/dashboard/pedidos/repro-lima` y se contaba como
 * «pedidos»: la pantalla que el equipo reportaba lenta era la única que no se
 * podía ver por separado. Rutas fijas, sin ids: la misma regla de arriba.
 */
export const DASHBOARD_SUBSECTIONS = ["pedidos/repro-lima"] as const;

/** Rutas exactas que `parseClientPerformanceMetric` acepta en `from` y `to`. */
export const DASHBOARD_ROUTES: readonly string[] = [
  "/dashboard",
  ...DASHBOARD_SECTIONS.map((s) => `/dashboard/${s}`),
  ...DASHBOARD_SUBSECTIONS.map((s) => `/dashboard/${s}`),
  "/dashboard/other",
];

const METRIC_NAMES = new Set<string>(CLIENT_PERFORMANCE_METRIC_NAMES);
const CONNECTIONS = new Set(["slow-2g", "2g", "3g", "4g"]);
const DASHBOARD_ROUTE_SET = new Set<string>(DASHBOARD_ROUTES);

function dashboardRoute(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !DASHBOARD_ROUTE_SET.has(value)) return undefined;
  return value;
}

/** Strict, privacy-safe parser for telemetry received from the browser. */
export function parseClientPerformanceMetric(value: unknown): ClientPerformanceMetric | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (typeof input.name !== "string" || !METRIC_NAMES.has(input.name)) return null;
  if (typeof input.durationMs !== "number" || !Number.isFinite(input.durationMs)) return null;
  if (input.durationMs < 0 || input.durationMs > 120_000) return null;

  const from = dashboardRoute(input.from);
  const to = dashboardRoute(input.to);
  if (input.from !== undefined && from === undefined) return null;
  if (input.to !== undefined && to === undefined) return null;

  const prefetched = input.prefetched === undefined ? undefined : input.prefetched;
  if (prefetched !== undefined && typeof prefetched !== "boolean") return null;

  const prefetchLeadMs = input.prefetchLeadMs === undefined ? undefined : input.prefetchLeadMs;
  if (
    prefetchLeadMs !== undefined &&
    (typeof prefetchLeadMs !== "number" || !Number.isFinite(prefetchLeadMs) || prefetchLeadMs < 0 || prefetchLeadMs > 3_600_000)
  ) {
    return null;
  }

  const connection = input.connection === undefined ? undefined : input.connection;
  if (connection !== undefined && (typeof connection !== "string" || !CONNECTIONS.has(connection))) return null;

  const rows = boundedCount(input.rows, 1_000_000);
  const downloadMs = boundedCount(input.downloadMs, 120_000);
  const kb = boundedCount(input.kb, 1_000_000);
  const transferKb = boundedCount(input.transferKb, 1_000_000);
  if (rows === null || downloadMs === null || kb === null || transferKb === null) return null;

  const deltaMode = input.deltaMode;
  if (deltaMode !== undefined && deltaMode !== "sombra" && deltaMode !== "activo") return null;
  const deltaResult = input.deltaResult;
  if (deltaResult !== undefined && deltaResult !== "parcial" && deltaResult !== "completa") return null;
  const deltaReason = input.deltaReason;
  if (deltaReason !== undefined && (typeof deltaReason !== "string" || !DELTA_REASONS.has(deltaReason))) return null;
  const counts = {
    changed: boundedCount(input.changed, 1_000_000),
    removed: boundedCount(input.removed, 1_000_000),
    timing: boundedCount(input.timing, 1_000_000),
    content: boundedCount(input.content, 1_000_000),
    stale: boundedCount(input.stale, 1_000_000),
    missing: boundedCount(input.missing, 1_000_000),
    extra: boundedCount(input.extra, 1_000_000),
    compareMs: boundedCount(input.compareMs, 120_000),
  };
  if (Object.values(counts).some((v) => v === null)) return null;
  const flags = {
    same: optionalBoolean(input.same), countsEqual: optionalBoolean(input.countsEqual),
    sameSnapshot: optionalBoolean(input.sameSnapshot), routed: optionalBoolean(input.routed),
    versionRetried: optionalBoolean(input.versionRetried),
  };
  if (Object.values(flags).some((v) => v === null)) return null;
  const fields = nameList(input.fields, (name) => /^[a-z][a-z0-9_]{0,40}$/.test(name));
  const maps = nameList(input.maps, (name) => DELTA_MAP_NAMES.has(name));
  const countFields = nameList(input.countFields, (name) => DELTA_COUNT_NAMES.has(name));
  if (fields === null || maps === null || countFields === null) return null;

  return {
    name: input.name as ClientPerformanceMetricName,
    durationMs: Math.round(input.durationMs),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(prefetched !== undefined ? { prefetched } : {}),
    ...(prefetchLeadMs !== undefined ? { prefetchLeadMs: Math.round(prefetchLeadMs) } : {}),
    ...(connection ? { connection } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(downloadMs !== undefined ? { downloadMs } : {}),
    ...(kb !== undefined ? { kb } : {}),
    ...(transferKb !== undefined ? { transferKb } : {}),
    ...(deltaMode !== undefined ? { deltaMode } : {}),
    ...(deltaResult !== undefined ? { deltaResult } : {}),
    ...(deltaReason !== undefined ? { deltaReason: deltaReason as LeadsDeltaReason } : {}),
    ...Object.fromEntries(Object.entries(counts).filter(([, v]) => v !== undefined)),
    ...Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined)),
    ...(fields !== undefined ? { fields } : {}),
    ...(maps !== undefined ? { maps } : {}),
    ...(countFields !== undefined ? { countFields } : {}),
  };
}
