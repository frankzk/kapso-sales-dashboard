// La recarga parcial de «Por llamar» (owner, 28-11-2026: «si no hay riesgos,
// haz todo»). Pura: la usan el servidor (lib/leads-delta-server.ts) y el
// navegador (components/leads.tsx), y las pruebas la ejercitan sin base.
//
// POR QUÉ. 9 de cada 10 lecturas de la cola eran recargas automáticas del
// tablero (medido el 27-11-2026: 619 lecturas completas en 4,5 h contra ~71
// entradas a Leads), y cada una bajaba la cola entera: ~13.600 leads, 2,9 MB
// por la red y ~14 MB en el navegador con «Todas». En 5 minutos cambian unos
// 290 (2 %). La recarga parcial trae solo esos.
//
// LO QUE GARANTIZA QUE LA LISTA SEA LA MISMA. Cada lead tiene su versión
// (`updated_at`, que el trigger `leads_touch` sube en CADA cambio de la fila).
// El servidor manda, junto con los cambios, la HUELLA de la cola que ve en ese
// momento: qué leads están y en qué versión. El navegador mezcla los cambios y
// calcula la misma huella sobre lo que le quedó. Si no coinciden —un lead que
// salió sin cambiar su fila, uno que el reparto ocultó o soltó, uno borrado,
// un guardado que terminó en el borde— se recarga la cola entera, como hoy.
//
// Lo que se le pega a cada lead desde otras tablas también se comprueba:
//   - nombres de anuncios, números, productos de anuncios, asesoras con
//     reserva, cobertura anterior, ubicaciones de Shopify y reglas de
//     cobertura: el servidor los calcula enteros y los manda solo si su huella
//     cambió;
//   - la lista negra: igual, como marca por lead, y se vuelve a aplicar a toda
//     la cola;
//   - el catálogo con el que se reconoce el producto de cada lead: si cambió,
//     se recarga la cola entera.
// Ante cualquier lectura que falle, también la cola entera.

import { sortPorLlamar } from "@/lib/lead-queue-order";
import { isInCallQueue } from "@/lib/lead-call-queue";
import type { LeadRow, ListaNegraRowMark } from "@/lib/types";

/**
 * Cómo se usa la recarga parcial.
 *   - "sombra": el tablero sigue recargando entero; después de cada recarga
 *     arma la versión parcial por detrás, la compara con la entera y lo anota
 *     (`leads:delta`). Nadie ve la parcial.
 *   - "activo": las recargas automáticas de «Por llamar» son parciales.
 *   - "apagado": como antes del 28-11-2026.
 *
 * ENCENDIDA el 03-12-2026 (owner, ante «se está saturando el sistema»: «Encenderla»).
 * Cinco días en sombra: 4.296 recargas parciales, el 99,65 % idéntica a la
 * entera, 0 leads con versión vieja, 0 de más, 0 en otro orden. Las 15
 * diferencias: 9 por el catálogo de productos (en «activo» un catálogo
 * distinto fuerza la entera), 3 leads que el reparto ocultó entre las dos
 * lecturas (en «activo» los atrapa la huella) y 3 con un campo distinto en la
 * misma versión, sin explicar, que corrige la recarga entera de cada 30 minutos.
 */
export const LEADS_DELTA_MODE: "sombra" | "activo" | "apagado" = "activo";

/**
 * Margen hacia atrás al pedir «lo que cambió desde la última vez». La versión
 * de un lead es la hora en que EMPEZÓ el guardado; uno que empezó antes de la
 * última lectura y terminó después no se pierde. Recibir un lead dos veces no
 * hace daño. Lo que pase del margen lo atrapa la huella.
 */
export const LEADS_DELTA_MARGIN_MS = 2 * 60_000;

/** Más cambios que esto (una pestaña que estuvo oculta horas): la cola entera. */
export const LEADS_DELTA_MAX_ROWS = 2_500;

/** Una base más vieja que esto no se completa con cambios: la cola entera. */
export const LEADS_DELTA_MAX_AGE_MS = 2 * 60 * 60_000;

/** Aunque todo cuadre, la cola entera cada 30 minutos. */
export const LEADS_FULL_REFRESH_MS = 30 * 60_000;

/**
 * Lo que cada pestaña suma, al azar y de una vez, a esos 30 minutos (06-12-2026).
 * El 05-12 a las 10:35, doce cargas enteras de la cola arrancaron en doce
 * segundos y tardaron de 3 a 11,5 s cada una, peleándose la base. Ninguna fue
 * una parcial que no cuadró: eran recargas enteras pedidas a la vez. Dos
 * pestañas que recargaron juntas, con 30 minutos fijos, vuelven a recargar
 * juntas; con el desfase se separan.
 */
export const LEADS_FULL_REFRESH_SPREAD_MS = 10 * 60_000;

/**
 * ¿Toca la recarga entera periódica? `spread` es el desfase de la pestaña,
 * entre 0 y 1, fijo mientras la pestaña viva.
 */
export function leadsFullRefreshDue(fullAt: number, spread: number, now: number): boolean {
  const share = Number.isFinite(spread) ? Math.min(1, Math.max(0, spread)) : 0;
  return now - fullAt >= LEADS_FULL_REFRESH_MS + share * LEADS_FULL_REFRESH_SPREAD_MS;
}

/** Tolerancia del modo sombra para decidir si una diferencia es solo de tiempo. */
export const LEADS_SHADOW_TIMING_TOLERANCE_MS = 5_000;

/** Lo que se le pega a la cola desde otras tablas, uno por uno. */
export const LEADS_SIDE_MAP_NAMES = [
  "adNames",
  "waNumbers",
  "adDeclarations",
  "agentNames",
  "priorCoverage",
  "shopifyLocations",
  "coverageRules",
] as const;
export type LeadsSideMapName = (typeof LEADS_SIDE_MAP_NAMES)[number];
export type LeadsHashName = LeadsSideMapName | "listaNegra";
export const LEADS_HASH_NAMES: readonly LeadsHashName[] = [...LEADS_SIDE_MAP_NAMES, "listaNegra"];

/** Los mapas tal como los recibe el tablero. Los tipos de cada valor dan igual aquí. */
export type LeadsSideMaps = Record<LeadsSideMapName, unknown>;

/** Lista negra por lead: solo los marcados. `null` = no se pudo leer (no se marcó a nadie). */
export type LeadsListaNegraByLead = Record<string, ListaNegraRowMark> | null;

/** Huella de «no se marcó a nadie porque la lista no se pudo leer». */
export const LISTA_NEGRA_UNREAD = "sin";

/** Lo que el navegador guarda de la última lectura, entera o parcial. */
export interface LeadsDeltaState {
  /** Hora del servidor al empezar la lectura que dio esta cola (ISO). */
  since: string;
  /** Huella de la cola: qué leads y en qué versión (`queueDigest`). */
  digest: string;
  /** Huella de cada mapa lateral y de la lista negra. */
  hashes: Record<LeadsHashName, string>;
  /** Huella del catálogo de productos con que se marcó cada tienda. */
  catalogs: Record<string, string>;
}

/** Lo que el navegador manda para pedir los cambios. */
export interface LeadsDeltaRequest {
  since: string;
  membership?: string;
  hashes: Record<LeadsHashName, string>;
  catalogs: Record<string, string>;
}

/** Por qué se pide la cola entera en vez de la parcial. Solo códigos. */
export const LEADS_DELTA_REASONS = [
  "vieja", // la base tiene más de LEADS_DELTA_MAX_AGE_MS
  "alcance", // cambiaron las tiendas que la persona puede ver
  "tope", // la cola pasó el tope de lectura
  "muchos", // más de LEADS_DELTA_MAX_ROWS cambios
  "catalogo", // cambió el catálogo de productos de una tienda
  "lectura", // falló una lectura
  "lista_negra", // no se pudo leer la lista negra
  "columnas", // la cola no trae versiones (base sin migrar)
  "huella", // la lista mezclada no es la del servidor
  "conteos", // filas y contadores corresponden a lecturas incompatibles
  "red", // no se pudo pedir la recarga parcial
  "periodica", // la entera de cada 30 minutos (más el desfase de la pestaña); la decide el navegador
] as const;
export type LeadsDeltaReason = (typeof LEADS_DELTA_REASONS)[number];

export interface LeadsDeltaChanges<Rows = LeadRow[]> {
  ok: true;
  /** La nueva base: hora del servidor al empezar esta lectura. */
  since: string;
  /** Huella de la cola del servidor en esta lectura. */
  digest: string;
  /** Leads que cambiaron y siguen en la cola visible, ya marcados (empaquetados al viajar). */
  rows: Rows;
  /** Leads que salieron de la cola visible: [id, versión si se sabe]. */
  removed: Array<[string, string | null]>;
  replacedBuckets?: number[];
  snapshot: { counts: Record<string, number>; signature: string };
  routingLabel: string | null;
  socialPending: number;
  /** ¿Reparto por bloques activo para esta persona? (para leer la sombra) */
  routed: boolean;
  /** Solo los mapas cuya huella cambió. */
  maps: Partial<LeadsSideMaps>;
  /** Presente solo si cambió: la lista negra de TODA la cola visible. */
  listaNegra?: Record<string, ListaNegraRowMark>;
  hashes: Record<LeadsHashName, string>;
  catalogs: Record<string, string>;
}

export type LeadsDeltaResult<Rows = LeadRow[]> = (LeadsDeltaChanges<Rows> | { ok: false; reason: LeadsDeltaReason }) & {
  /** El servidor repitió la lectura parcial porque cambió la versión de una ficha. */
  versionRetried?: true;
};

/**
 * El estado con que arranca el navegador después de una carga entera de la
 * página. Sin versiones en la cola (una base sin migrar), no hay recarga
 * parcial: `null`.
 */
export function buildLeadsDeltaState(input: {
  since: string;
  rows: ReadonlyArray<{ id: string; updated_at?: string | null }>;
  maps: LeadsSideMaps;
  listaNegra: LeadsListaNegraByLead;
  catalogs: Record<string, string>;
}): LeadsDeltaState | null {
  if (!rowsHaveVersions(input.rows)) return null;
  return {
    since: input.since,
    digest: queueDigest(input.rows),
    hashes: sideHashes(input.maps, input.listaNegra),
    catalogs: input.catalogs,
  };
}

/** La lista negra por lead a partir de las marcas ya puestas (`withListaNegra`). `read` = se pudo leer. */
export function listaNegraByLead(rows: ReadonlyArray<Pick<LeadRow, "id" | "lista_negra">>, read: boolean): LeadsListaNegraByLead {
  if (!read) return null;
  const out: Record<string, ListaNegraRowMark> = {};
  for (const r of rows) if (r.lista_negra) out[r.id] = r.lista_negra;
  return out;
}

// ── Huellas ────────────────────────────────────────────────────────────────

/** Huella de 64 bits por partes (dos carriles de 32, mezcla tipo cyrb53). No es criptográfica: detecta cambios. */
export function createHasher() {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  return {
    update(text: string) {
      for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
      }
    },
    digest(): string {
      let a = h1;
      let b = h2;
      a = Math.imul(a ^ (a >>> 16), 2246822507);
      a ^= Math.imul(b ^ (b >>> 13), 3266489909);
      b = Math.imul(b ^ (b >>> 16), 2246822507);
      b ^= Math.imul(a ^ (a >>> 13), 3266489909);
      return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0");
    },
  };
}

export function hashText(text: string): string {
  const h = createHasher();
  h.update(text);
  return h.digest();
}

/** JSON con las claves ordenadas: el mismo valor da siempre el mismo texto. Como JSON, `undefined` en un objeto no cuenta. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function hashValue(value: unknown): string {
  return hashText(canonicalJson(value));
}

/** Huella de la cola: cuántos leads y, por cada uno, su id y su versión. */
export function queueDigest(rows: ReadonlyArray<{ id: string; updated_at?: string | null }>): string {
  const entries = rows.map((r) => `${r.id}|${r.updated_at ?? ""}`).sort();
  const h = createHasher();
  for (const entry of entries) {
    h.update(entry);
    h.update("\n");
  }
  return `${rows.length}:${h.digest()}`;
}

/** ¿Todos los leads traen su versión? Sin ella no hay recarga parcial. */
export function rowsHaveVersions(rows: ReadonlyArray<{ updated_at?: string | null }>): boolean {
  return rows.every((r) => typeof r.updated_at === "string" && r.updated_at.length > 0);
}

export function listaNegraHash(byLead: LeadsListaNegraByLead): string {
  return byLead === null ? LISTA_NEGRA_UNREAD : hashValue(byLead);
}

/** Las huellas de todo lo que se le pega a la cola. */
export function sideHashes(maps: LeadsSideMaps, listaNegra: LeadsListaNegraByLead): Record<LeadsHashName, string> {
  const out = {} as Record<LeadsHashName, string>;
  for (const name of LEADS_SIDE_MAP_NAMES) out[name] = hashValue(maps[name] ?? null);
  out.listaNegra = listaNegraHash(listaNegra);
  return out;
}

// ── La mezcla ──────────────────────────────────────────────────────────────

/**
 * La cola de antes más los cambios: sin los que salieron, con la versión nueva
 * de los que cambiaron (y los que entraron), la lista negra de nuevo si vino, y
 * en el orden de siempre (`sortPorLlamar`).
 */
export function mergeLeadsDelta<Row extends Pick<LeadRow, "id" | "needs_attention" | "last_interaction_at" | "lista_negra">>(
  base: readonly Row[],
  changes: { rows: readonly Row[]; removed: ReadonlyArray<readonly [string, string | null]>; replacedBuckets?: readonly number[]; listaNegra?: Record<string, ListaNegraRowMark> },
): Row[] {
  const byId = new Map<string, Row>();
  const replaced = new Set(changes.replacedBuckets);
  for (const row of base) {
    if (!replaced.size || !replaced.has(membershipBucket(row.id))) byId.set(row.id, row);
  }
  for (const [id] of changes.removed) byId.delete(id);
  for (const row of changes.rows) byId.set(row.id, row);
  let merged = [...byId.values()];
  const marks = changes.listaNegra;
  // Solo se rehace el lead cuya marca cambia (o que no la tenía puesta): rehacer
  // los ~13.600 costaba ~150 ms en el navegador.
  if (marks) {
    merged = merged.map((row) => {
      const mark = marks[row.id] ?? null;
      return "lista_negra" in row && sameValue(row.lista_negra ?? null, mark) ? row : { ...row, lista_negra: mark };
    });
  }
  return sortPorLlamar(merged);
}

/** ¿La cola mezclada es la del servidor? Si no, se recarga entera. */
export function deltaMatches(merged: ReadonlyArray<{ id: string; updated_at?: string | null }>, serverDigest: string): boolean {
  return queueDigest(merged) === serverDigest;
}

// El reparto y los borrados pueden mover un id sin actualizar su ficha. La
// petición lleva 8 KiB de huellas, sin ids. Una colisión solo puede causar una
// lectura entera: la huella independiente de ids Y versiones se comprueba al final.
const MEMBERSHIP_BUCKETS = 2048;
export const MEMBERSHIP_LENGTH = MEMBERSHIP_BUCKETS * 4;

function membershipHash(id: string): number {
  let value = 2166136261;
  for (let i = 0; i < id.length; i++) value = Math.imul(value ^ id.charCodeAt(i), 16777619);
  return value >>> 0;
}

export function membershipBucket(id: string): number {
  return membershipHash(id) % MEMBERSHIP_BUCKETS;
}

export function queueMembership(rows: ReadonlyArray<{ id: string }>): string {
  const buckets = new Uint16Array(MEMBERSHIP_BUCKETS);
  for (const { id } of rows) {
    const hash = membershipHash(id);
    const bucket = hash % MEMBERSHIP_BUCKETS;
    buckets[bucket] = buckets[bucket]! ^ ((hash >>> 16) || 1);
  }
  return Array.from(buckets, (v) => v.toString(16).padStart(4, "0")).join("");
}

export function changedMembershipBuckets(previous: string, current: string): number[] {
  const changed: number[] = [];
  for (let offset = 0; offset < MEMBERSHIP_LENGTH; offset += 4) {
    if (previous.slice(offset, offset + 4) !== current.slice(offset, offset + 4)) changed.push(offset / 4);
  }
  return changed;
}

export function queueCountsMatch(rows: readonly LeadRow[], counts: Record<string, number>): boolean {
  return counts.por_llamar === rows.length && counts.sin_llamar === rows.filter(isInCallQueue).length;
}

// ── El modo sombra ─────────────────────────────────────────────────────────

/** Lo que encontró la comparación. Solo cuentas y nombres de campos: nada de leads. */
export interface LeadsShadowDiff {
  /** Ninguna diferencia que no se explique por el tiempo entre las dos lecturas. */
  same: boolean;
  /** Diferencias por un cambio posterior a la lectura entera (esperables). */
  timing: number;
  /** Misma versión del lead y distinto contenido. */
  content: number;
  /** La parcial tiene una versión MÁS VIEJA que la entera. */
  stale: number;
  /** Están en la entera y faltan en la parcial. */
  missing: number;
  /** Están en la parcial y no en la entera. */
  extra: number;
  /** Los campos que difirieron (nombres de columnas). */
  fields: string[];
  /** Mismos leads y contenido pero en otro orden. */
  orderDiffers: boolean;
}

/** Igualdad por valor, sin pasar a texto. Dentro de un objeto, un campo `undefined` es como ausente. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], other[i])) return false;
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key in left) if (!sameValue(left[key], right[key])) return false;
  for (const key in right) if (!(key in left) && right[key] !== undefined) return false;
  return true;
}

/** Los campos en que difieren dos versiones del mismo lead (`undefined` = ausente). */
export function differingFields(a: object, b: object): string[] {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const out: string[] = [];
  for (const key in left) if (!sameValue(left[key], right[key])) out.push(key);
  for (const key in right) if (!(key in left) && right[key] !== undefined) out.push(key);
  return out;
}

function versionMs(version: string | null | undefined): number {
  const ms = version ? Date.parse(version) : NaN;
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Compara la cola entera recién llegada (`full`, leída desde `fullSince`) con
 * la que habría quedado con la recarga parcial (`merged`, leída un poco
 * DESPUÉS). Entre las dos lecturas pasan unos segundos, así que una diferencia
 * por un lead que cambió en ese rato no es un error: se cuenta en `timing`.
 * Todo lo demás es una diferencia de verdad.
 */
export function compareLeadsShadow(
  full: readonly LeadRow[],
  merged: readonly LeadRow[],
  removed: ReadonlyArray<readonly [string, string | null]>,
  fullSince: string,
): LeadsShadowDiff {
  const comparer = createShadowComparer(merged, removed, fullSince);
  comparer.add(full);
  return comparer.finish(full);
}

/**
 * La misma comparación por tramos: `add` con partes de la cola entera (en
 * orden), `finish` con la cola entera. En el navegador, con 13.600 leads, la
 * comparación toma ~140 ms; por tramos de 1.000 no traba la pantalla.
 */
export function createShadowComparer(
  merged: readonly LeadRow[],
  removed: ReadonlyArray<readonly [string, string | null]>,
  fullSince: string,
) {
  const cutoff = Date.parse(fullSince) - LEADS_SHADOW_TIMING_TOLERANCE_MS;
  const afterFull = (version: string | null | undefined) => {
    const ms = versionMs(version);
    return Number.isFinite(ms) && Number.isFinite(cutoff) && ms >= cutoff;
  };
  const mergedById = new Map(merged.map((r) => [r.id, r]));
  const removedAt = new Map(removed.map(([id, version]) => [id, version]));
  const diff: LeadsShadowDiff = { same: true, timing: 0, content: 0, stale: 0, missing: 0, extra: 0, fields: [], orderDiffers: false };
  const fields = new Set<string>();
  return {
    add(fullRows: readonly LeadRow[]) {
      for (const f of fullRows) {
        const m = mergedById.get(f.id);
        if (!m) {
          if (afterFull(removedAt.get(f.id))) diff.timing += 1;
          else diff.missing += 1;
          continue;
        }
        if ((m.updated_at ?? null) !== (f.updated_at ?? null)) {
          // La parcial se leyó después: una versión más nueva es de ese rato; una
          // más vieja es un cambio que se le escapó.
          if (versionMs(m.updated_at) > versionMs(f.updated_at)) diff.timing += 1;
          else diff.stale += 1;
          continue;
        }
        const differ = differingFields(f, m);
        if (differ.length) {
          diff.content += 1;
          for (const field of differ) fields.add(field);
        }
      }
    },
    finish(full: readonly LeadRow[]): LeadsShadowDiff {
      const fullIds = new Set(full.map((r) => r.id));
      for (const [id, m] of mergedById) {
        if (fullIds.has(id)) continue;
        if (afterFull(m.updated_at)) diff.timing += 1;
        else diff.extra += 1;
      }
      diff.fields = [...fields].sort();
      diff.same = diff.content === 0 && diff.stale === 0 && diff.missing === 0 && diff.extra === 0;
      if (diff.same && diff.timing === 0 && full.length === merged.length) {
        diff.orderDiffers = full.some((row, i) => row.id !== merged[i]!.id);
        if (diff.orderDiffers) diff.same = false;
      }
      return diff;
    },
  };
}

/** Qué mapas difieren entre dos juegos de huellas (nombres). */
export function differingHashes(a: Record<LeadsHashName, string>, b: Record<LeadsHashName, string>): LeadsHashName[] {
  return LEADS_HASH_NAMES.filter((name) => a[name] !== b[name]);
}
