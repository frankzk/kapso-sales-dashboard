import "server-only";

// «Medir Grok + Google en Lima» (owner, 08-12-2026; MOM §42.12): la lectura y
// las consultas. La cuenta es pura (lib/grok-google-measure.ts).
//
// No escribe una medición nueva: la de Lima (`geocode_pilot_runs`) la lee el
// interruptor «Usar la ubicación por dirección (Google)», y esta no es esa. Lo
// que sí queda es la caché de Google de cada pedido (`order_geocodes`, la misma
// de los reintentos): cada pedido cuesta una consulta como mucho, y volver a
// medir no vuelve a consultar los que ya estaban.

import type { SupabaseClient } from "@supabase/supabase-js";
import { agentLocationSuggestion } from "@/lib/agent-location";
import { allCourierRows, courierRowsByIds } from "@/lib/courier-flow";
import { GEOCODE_SAME_PIN_METERS, haversineMeters } from "@/lib/geocode-google";
import { geocodeOrderAddress, googlePinnedOrderIds } from "@/lib/geocode-google-server";
import {
  GROK_GOOGLE_CAP,
  aggregateGrokGoogle,
  isGrokGoogleClass,
  type GrokGoogleClass,
  type GrokGoogleSample,
  type GrokGoogleSummary,
} from "@/lib/grok-google-measure";

/** Cuánto puede tardar la medición entera: la acción del panel no puede colgarse. */
const BUDGET_MS = 45_000;
const CONCURRENCY = 4;

interface NoteRow {
  order_id: string;
  body: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

interface MasterRow {
  order_id: string;
  store_id: string;
  coverage: string | null;
  address: string | null;
  district: string | null;
  province: string | null;
  region: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  geo_source: string | null;
}

interface Candidate {
  row: MasterRow & { latitude: number; longitude: number };
  clase: GrokGoogleClass;
  grok: { lat: number; lng: number };
  at: string;
}

export type GrokGoogleRun =
  | {
      ok: true;
      summary: GrokGoogleSummary;
      /** Consultas a Google de esta medición (las de la caché no cuentan). */
      apiCalls: number;
      /** Pedidos con punto de Grok y pin real que no se midieron por el tope o el tiempo. */
      pending: number;
      quotaHit: boolean;
    }
  | { ok: false; error: string };

/**
 * Los pedidos que se pueden medir, del punto de Grok más reciente al más
 * viejo: Lima, de las tiendas dadas, con el pin real del pedido (no puesto a
 * mano en Kapta ni el de Google) y un punto de Grok que se ofrece y no es el
 * mismo pin. Lanza si la base no responde.
 */
export async function loadGrokGoogleCandidates(admin: SupabaseClient, storeIds: readonly string[]): Promise<Candidate[]> {
  if (!storeIds.length) return [];
  const notes = await allCourierRows<NoteRow>((from, to) => admin
    .from("agent_actions")
    .select("order_id,body,details,created_at")
    .in("store_id", storeIds as string[])
    .eq("action", "nota")
    .eq("status", "hecha")
    .ilike("body", "ubicaci%")
    .order("created_at", { ascending: false })
    .range(from, to) as unknown as PromiseLike<{ data: NoteRow[] | null; error: { message: string } | null }>);
  const byOrder = new Map<string, NoteRow[]>();
  for (const note of notes) byOrder.set(note.order_id, [...(byOrder.get(note.order_id) ?? []), note]);
  const grok = new Map<string, { clase: GrokGoogleClass; lat: number; lng: number; at: string }>();
  for (const [orderId, rows] of byOrder) {
    const s = agentLocationSuggestion(rows);
    if (s && isGrokGoogleClass(s.clase)) grok.set(orderId, { clase: s.clase, lat: s.lat, lng: s.lng, at: s.at });
  }
  if (!grok.size) return [];

  const { data: masters } = await courierRowsByIds<MasterRow>([...grok.keys()], (chunk) => admin
    .from("order_master")
    .select("order_id,store_id,coverage,address,district,province,region,latitude,longitude,geo_source")
    .in("order_id", chunk) as unknown as PromiseLike<{ data: MasterRow[] | null; error: { message: string } | null }>);
  const stores = new Set(storeIds);
  const withPin = masters
    .filter((m) => m.coverage === "lima" && stores.has(m.store_id) && m.geo_source !== "manual")
    .map((m) => ({ ...m, latitude: Number(m.latitude), longitude: Number(m.longitude) }))
    .filter((m) => Number.isFinite(m.latitude) && Number.isFinite(m.longitude) && m.latitude !== 0 && m.longitude !== 0);
  // El pin que guardó una guía automática con el punto de Google compararía a Google consigo mismo.
  const googlePinned = await googlePinnedOrderIds(admin, withPin);

  const out: Candidate[] = [];
  for (const row of withPin) {
    if (googlePinned.has(row.order_id)) continue;
    const g = grok.get(row.order_id)!;
    // El mismo pin copiado no dice nada de Grok (el 06-12-2026 eran 135 y no se contaron).
    if (haversineMeters(g, { lat: row.latitude, lng: row.longitude }) <= GEOCODE_SAME_PIN_METERS) continue;
    out.push({ row, clase: g.clase, grok: { lat: g.lat, lng: g.lng }, at: g.at });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** La medición: hasta `GROK_GOOGLE_CAP` pedidos, cada uno con su punto de Google (de la caché o consultado). */
export async function runGrokGoogleLimaMeasure(
  admin: SupabaseClient,
  opts: { storeIds: readonly string[]; key: string; fetchImpl?: typeof fetch; clock?: () => number },
): Promise<GrokGoogleRun> {
  let candidates: Candidate[];
  try {
    candidates = await loadGrokGoogleCandidates(admin, opts.storeIds);
  } catch (e) {
    return { ok: false, error: `No se pudieron leer los pedidos: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!candidates.length) {
    return { ok: false, error: "No hay pedidos de Lima con un punto de Grok y el pin real del pedido para comparar." };
  }
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const queue = candidates.slice(0, GROK_GOOGLE_CAP);
  const samples: GrokGoogleSample[] = [];
  let next = 0;
  let apiCalls = 0;
  let quotaHit = false;
  let measured = 0;

  const worker = async () => {
    for (;;) {
      if (quotaHit || clock() - started > BUDGET_MS) return;
      const i = next++;
      if (i >= queue.length) return;
      const c = queue[i]!;
      const pin = { lat: c.row.latitude, lng: c.row.longitude };
      const result = await geocodeOrderAddress(admin, c.row, { key: opts.key, fetchImpl: opts.fetchImpl });
      if (result.kind === "unavailable") {
        if (result.reason === "sin_cupo") quotaHit = true;
        // Sin dirección o sin respuesta: no es un caso medido.
        continue;
      }
      if (!result.cached) apiCalls += 1;
      measured += 1;
      const google = result.kind === "ok" ? { lat: result.lat, lng: result.lng } : null;
      samples.push({
        clase: c.clase,
        grokToPinM: haversineMeters(c.grok, pin),
        google: google ? { toPinM: haversineMeters(google, pin), toGrokM: haversineMeters(google, c.grok) } : null,
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  const summary = aggregateGrokGoogle(samples);
  console.info(`[grok-google] ${JSON.stringify({ step: "measured", sampled: summary.sampled, agree: summary.agree.n, within: summary.agree.within, apiCalls, quotaHit })}`);
  return { ok: true, summary, apiCalls, pending: Math.max(0, candidates.length - measured), quotaHit };
}
