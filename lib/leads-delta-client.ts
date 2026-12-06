"use client";

// La recarga parcial de «Por llamar» en el navegador (28-11-2026). Las reglas
// están en lib/leads-delta.ts; aquí, pedir los cambios, mezclarlos, comprobar
// la huella y anotar lo que pasó (`leads:delta`, solo números y códigos).

import { reportClientPerformanceMetric } from "@/lib/client-performance";
import {
  createShadowComparer,
  LEADS_DELTA_MAX_ROWS,
  deltaMatches,
  differingHashes,
  leadsFullRefreshDue,
  mergeLeadsDelta,
  membershipBucket,
  queueCountsMatch,
  queueMembership,
  type LeadsDeltaChanges,
  type LeadsDeltaReason,
  type LeadsDeltaState,
} from "@/lib/leads-delta";
import { loadLeadsQueueDelta } from "@/lib/leads-read-client";
import { unpackRows } from "@/lib/packed-rows";
import type { LeadRow } from "@/lib/types";

/** La cola que el navegador da por buena: la del servidor, sin escrituras locales. */
export interface LeadsDeltaBase {
  rows: LeadRow[];
  state: LeadsDeltaState;
  /** Cuándo llegó la última cola ENTERA (para la recarga entera cada 30 min). */
  fullAt: number;
}

export type LeadsDeltaOutcome = { ms: number; kb: number; versionRetried?: true } & (
  | { ok: true; base: LeadsDeltaBase; changes: LeadsDeltaChanges }
  | { ok: false; reason: LeadsDeltaReason; changed?: number; removed?: number }
);

function sizeKb(value: unknown): number {
  try {
    return Math.round(JSON.stringify(value).length / 1024);
  } catch {
    return 0;
  }
}

/**
 * Pide los cambios desde `base` y los mezcla. Solo vale si la cola mezclada
 * tiene la misma huella que la del servidor; si no, `{ ok: false }` y quien
 * llama recarga la cola entera.
 */
export async function fetchLeadsDelta(scope: string[], base: LeadsDeltaBase, membership?: string): Promise<LeadsDeltaOutcome> {
  const startedAt = performance.now();
  let response: Awaited<ReturnType<typeof loadLeadsQueueDelta>>;
  try {
    response = await loadLeadsQueueDelta(scope, {
      since: base.state.since,
      ...(membership ? { membership } : {}),
      hashes: base.state.hashes,
      catalogs: base.state.catalogs,
    });
  } catch {
    return { ok: false, reason: "red", ms: performance.now() - startedAt, kb: 0 };
  }
  const ms = performance.now() - startedAt;
  const kb = sizeKb(response);
  if (!response || typeof response !== "object" || !("ok" in response)) return { ok: false, reason: "lectura", ms, kb };
  const metrics = { ms, kb, ...(response.versionRetried ? { versionRetried: true as const } : {}) };
  if (!response.ok) return { ok: false, reason: response.reason, ...metrics };
  const changes: LeadsDeltaChanges = { ...response, rows: unpackRows<LeadRow>(response.rows) };
  // Solo el navegador conoce los ids que tenía antes. Cuenta también las bajas
  // por reparto o borrado sin que el servidor revele ids de otras colas.
  if (changes.replacedBuckets?.length) {
    const replaced = new Set(changes.replacedBuckets);
    const present = new Set(changes.rows.map((row) => row.id));
    for (const row of base.rows) {
      if (replaced.has(membershipBucket(row.id)) && !present.has(row.id)) changes.removed.push([row.id, null]);
    }
  }
  const rows = mergeLeadsDelta(base.rows, changes);
  if (changes.removed.length > LEADS_DELTA_MAX_ROWS) {
    return { ok: false, reason: "muchos", ...metrics, changed: changes.rows.length, removed: changes.removed.length };
  }
  if (!deltaMatches(rows, changes.digest)) {
    // La petición habitual solo trae los cambios por fecha. Un reparto sin
    // fecha nueva o un borrado merece un único intento desde la misma base.
    if (!membership) {
      const repair = await fetchLeadsDelta(scope, base, queueMembership(base.rows));
      return { ...metrics, ...repair, ms: performance.now() - startedAt, kb: kb + repair.kb };
    }
    return { ok: false, reason: "huella", ...metrics, changed: changes.rows.length, removed: changes.removed.length };
  }
  if (!queueCountsMatch(rows, changes.snapshot.counts)) {
    return { ok: false, reason: "conteos", ...metrics, changed: changes.rows.length, removed: changes.removed.length };
  }
  return {
    ok: true,
    base: {
      rows,
      state: { since: changes.since, digest: changes.digest, hashes: changes.hashes, catalogs: changes.catalogs },
      fullAt: base.fullAt,
    },
    changes,
    ...metrics,
  };
}

/**
 * El desfase de esta pestaña para la recarga entera periódica (0 a 1, al azar,
 * fijo mientras la pestaña viva). Ver `LEADS_FULL_REFRESH_SPREAD_MS`.
 */
const TAB_FULL_REFRESH_SPREAD = typeof window === "undefined" ? 0 : Math.random();

/** ¿Le toca a esta pestaña la recarga entera periódica? */
export function tabFullRefreshDue(base: LeadsDeltaBase, now = Date.now()): boolean {
  return leadsFullRefreshDue(base.fullAt, TAB_FULL_REFRESH_SPREAD, now);
}

/** Anota la recarga entera periódica: sin esto no se distinguía de una navegación. */
export function reportLeadsPeriodicRefresh() {
  reportClientPerformanceMetric("leads:delta", 0, { deltaMode: "activo", deltaResult: "completa", deltaReason: "periodica" });
}

/** Los nombres de columnas que caben en la medición (hasta 400 caracteres, enteros). */
export function fieldList(fields: readonly string[]): string {
  const kept: string[] = [];
  let length = 0;
  for (const field of fields) {
    const next = length + (kept.length ? 1 : 0) + field.length;
    if (next > 400) break;
    kept.push(field);
    length = next;
  }
  return kept.join(",");
}

export function reportLeadsDelta(mode: "sombra" | "activo", outcome: LeadsDeltaOutcome, extra: Record<string, number | boolean | string> = {}) {
  reportClientPerformanceMetric("leads:delta", outcome.ms, {
    deltaMode: mode,
    deltaResult: outcome.ok ? "parcial" : "completa",
    ...(outcome.versionRetried ? { versionRetried: true } : {}),
    ...(outcome.ok ? {} : { deltaReason: outcome.reason }),
    kb: outcome.kb,
    ...(outcome.ok
      ? { changed: outcome.changes.rows.length, removed: outcome.changes.removed.length, rows: outcome.base.rows.length, routed: outcome.changes.routed }
      : {
        ...(outcome.changed !== undefined ? { changed: outcome.changed } : {}),
        ...(outcome.removed !== undefined ? { removed: outcome.removed } : {}),
      }),
    ...extra,
  });
}

/** Leads por tramo de la comparación del modo sombra (~10 ms cada uno). */
const SHADOW_COMPARE_STEP = 1_000;

/**
 * El modo sombra: la cola entera ya llegó (`fresh`) y la pantalla la muestra.
 * Por detrás se arma la parcial desde la anterior (`prev`) y se compara con la
 * entera. Nadie ve la parcial; queda la medición.
 */
export async function runLeadsShadow(
  scope: string[],
  prev: LeadsDeltaBase,
  fresh: LeadsDeltaBase,
  freshCounts: Record<string, number>,
  freshSignature: string | undefined,
): Promise<void> {
  const outcome = await fetchLeadsDelta(scope, prev);
  if (!outcome.ok) {
    reportLeadsDelta("sombra", outcome);
    return;
  }
  // Fuera del camino de pintar y por tramos: la comparación recorre la cola entera.
  const comparer = createShadowComparer(outcome.base.rows, outcome.changes.removed, fresh.state.since);
  let compareMs = 0;
  for (let at = 0; at < fresh.rows.length; at += SHADOW_COMPARE_STEP) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const stepStartedAt = performance.now();
    comparer.add(fresh.rows.slice(at, at + SHADOW_COMPARE_STEP));
    compareMs += performance.now() - stepStartedAt;
  }
  const finishStartedAt = performance.now();
  const diff = comparer.finish(fresh.rows);
  compareMs += performance.now() - finishStartedAt;
  const maps = differingHashes(fresh.state.hashes, outcome.changes.hashes);
  const counts = outcome.changes.snapshot.counts;
  const countFields = Object.keys(freshCounts).filter((key) => freshCounts[key] !== counts[key]);
  reportLeadsDelta("sombra", outcome, {
    same: diff.same,
    timing: diff.timing,
    content: diff.content,
    stale: diff.stale,
    missing: diff.missing,
    extra: diff.extra,
    fields: fieldList(diff.fields),
    maps: maps.join(","),
    countsEqual: countFields.length === 0,
    countFields: countFields.join(","),
    sameSnapshot: fresh.state.digest === outcome.changes.digest && freshSignature === outcome.changes.snapshot.signature,
    compareMs: Math.round(compareMs),
  });
}
