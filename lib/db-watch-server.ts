// Vigía de la base (MOM §16): lo que lee, lo que recuerda y a quién avisa. La regla, pura, está en `lib/db-watch.ts`.
//
// CON LA BASE CAÍDA no se pueden leer ni los chats de Telegram ni lo que el vigía recordaba. Las dos cosas se guardan
// además en la caché de Vercel (Runtime Cache), que vive fuera de la base: el token del bot va cifrado, igual que en
// `stores`, y solo se descifra al enviar. Si esa caché falta, el vigía sigue trabajando con la tabla.
import "server-only";

import { getCache } from "@vercel/functions";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isTemporaryReadError } from "@/lib/base-unavailable";
import { decryptOrNull } from "@/lib/crypto";
import {
  formatDbAlerts,
  markTold,
  newestState,
  parseDbMetrics,
  watchStep,
  type DbMemory,
  type DbReading,
  type DbWatchState,
} from "@/lib/db-watch";
import { parseTelegramChatIds, sendTelegramMessage } from "@/lib/telegram";

/** Un chat al que avisar, con el token como está en la base: cifrado. */
export interface WatchContact {
  tokenEnc: string;
  chatId: string;
}

export interface WatchCache {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>;
}

export interface DbWatchDeps {
  admin: SupabaseClient;
  supabaseUrl: string;
  serviceRoleKey: string;
  cache?: WatchCache | null;
  fetchImpl?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => Date;
  decrypt?: (enc: string) => string | null;
}

const PULSE_ATTEMPTS = 3;
const PULSE_TIMEOUT_MS = 8_000;
const PULSE_GAP_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;
const METRICS_TIMEOUT_MS = 10_000;
const TELEGRAM_TIMEOUT_MS = 10_000;
const KEEP_DAYS = 120;
const CACHE_TTL_S = 14 * 24 * 3600;
const STATE_KEY = "db-watch:state:v1";
const CONTACTS_KEY = "db-watch:contacts:v1";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

function defaultCache(): WatchCache | null {
  try {
    return getCache();
  } catch {
    return null;
  }
}

async function cacheGet<T>(cache: WatchCache | null, key: string): Promise<T | null> {
  try {
    return ((await cache?.get(key)) as T | null | undefined) ?? null;
  } catch {
    return null;
  }
}

async function cacheSet(cache: WatchCache | null, key: string, value: unknown): Promise<boolean> {
  if (!cache) return false;
  try {
    await cache.set(key, value, { ttl: CACHE_TTL_S });
    return true;
  } catch {
    return false;
  }
}

type Pulse = Pick<DbReading, "alive" | "startedAt" | "connections" | "maxConnections">;

/**
 * ¿Contesta la base? Entra por PostgREST, la misma puerta que las pantallas. Que falte la función (0403 sin aplicar)
 * o que niegue el permiso también es contestar: solo cuenta como caída lo pasajero, y tres veces seguidas.
 */
export async function readPulse(admin: SupabaseClient, wait: (ms: number) => Promise<void>): Promise<Pulse & { note?: string }> {
  let note: string | undefined;
  for (let attempt = 1; attempt <= PULSE_ATTEMPTS; attempt++) {
    if (attempt > 1) await wait(PULSE_GAP_MS);
    try {
      const { data, error, status } = await admin.rpc("db_pulse").abortSignal(AbortSignal.timeout(PULSE_TIMEOUT_MS));
      if (!error) {
        const p = (data ?? {}) as { started_at?: string; connections?: number; max_connections?: number };
        const started = Date.parse(p.started_at ?? "");
        return {
          alive: true,
          startedAt: Number.isFinite(started) ? new Date(started).toISOString() : null,
          connections: p.connections ?? null,
          maxConnections: p.max_connections ?? null,
        };
      }
      note = `${status} ${error.code ?? ""} ${error.message ?? ""}`.trim().slice(0, 200);
      if (!isTemporaryReadError(error, status)) return { alive: true, startedAt: null, connections: null, maxConnections: null, note };
    } catch (e) {
      note = message(e);
    }
  }
  return { alive: false, startedAt: null, connections: null, maxConnections: null, note };
}

/** La memoria del servidor de la base, del punto de métricas de Supabase. Un fallo aquí nunca es una alerta. */
export async function readMemory(
  supabaseUrl: string,
  serviceRoleKey: string,
  fetchImpl: typeof fetch,
): Promise<{ memory: DbMemory | null; note?: string }> {
  try {
    const res = await fetchImpl(`${supabaseUrl.replace(/\/+$/, "")}/customer/v1/privileged/metrics`, {
      headers: { Authorization: `Basic ${Buffer.from(`service_role:${serviceRoleKey}`).toString("base64")}` },
      cache: "no-store",
      signal: AbortSignal.timeout(METRICS_TIMEOUT_MS),
    });
    if (!res.ok) return { memory: null, note: `métricas HTTP ${res.status}` };
    const memory = parseDbMetrics(await res.text());
    return memory ? { memory } : { memory: null, note: "métricas sin datos de memoria" };
  } catch (e) {
    return { memory: null, note: `métricas: ${message(e)}` };
  }
}

async function lastRowState(admin: SupabaseClient): Promise<{ state: DbWatchState | null; table: boolean }> {
  const { data, error } = await admin
    .from("db_watch_samples")
    .select("state")
    .order("sampled_at", { ascending: false })
    .limit(1)
    .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
  if (error) return { state: null, table: false };
  const state = (data?.[0] as { state?: DbWatchState } | undefined)?.state;
  return { state: state?.at ? state : null, table: true };
}

async function readContacts(admin: SupabaseClient): Promise<WatchContact[] | null> {
  const { data, error } = await admin
    .from("stores")
    .select("telegram_bot_token_enc, telegram_chat_id")
    .eq("status", "active")
    .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
  if (error) return null;
  const contacts = new Map<string, WatchContact>();
  for (const s of (data ?? []) as { telegram_bot_token_enc: string | null; telegram_chat_id: string | null }[]) {
    if (!s.telegram_bot_token_enc) continue;
    for (const chatId of parseTelegramChatIds(s.telegram_chat_id)) {
      if (!contacts.has(chatId)) contacts.set(chatId, { tokenEnc: s.telegram_bot_token_enc, chatId });
    }
  }
  return [...contacts.values()];
}

export interface DbWatchResult {
  reading: DbReading;
  alerts: string[];
  text: string | null;
  /** Chats que recibieron el aviso, de los que había. */
  sent: number;
  contacts: number;
  /** Dónde quedó guardado lo que recuerda. */
  saved: { cache: boolean; table: boolean };
  notes: string[];
}

/** Una pasada completa. `dryRun`: lee y dice qué avisaría, sin mandar ni guardar nada. */
export async function runDbWatch(deps: DbWatchDeps, opts: { dryRun?: boolean } = {}): Promise<DbWatchResult> {
  const { admin } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const decrypt = deps.decrypt ?? ((enc: string) => decryptOrNull(enc));
  const cache = deps.cache === undefined ? defaultCache() : deps.cache;

  const [pulse, metrics] = await Promise.all([
    readPulse(admin, wait),
    readMemory(deps.supabaseUrl, deps.serviceRoleKey, fetchImpl),
  ]);
  const { note: pulseNote, ...measured } = pulse;
  const reading: DbReading = { at: (deps.now?.() ?? new Date()).toISOString(), ...measured, memory: metrics.memory };
  const notes = [pulseNote, metrics.note].filter((n): n is string => !!n);

  const [cachedState, cachedContacts, row, freshContacts] = await Promise.all([
    cacheGet<DbWatchState>(cache, STATE_KEY),
    cacheGet<WatchContact[]>(cache, CONTACTS_KEY),
    pulse.alive ? lastRowState(admin) : { state: null, table: false },
    pulse.alive ? readContacts(admin) : null,
  ]);
  const contacts = freshContacts ?? cachedContacts ?? [];

  const step = watchStep(newestState(cachedState, row.state), reading);
  const text = formatDbAlerts(step.alerts, reading.at);

  let sent = 0;
  if (text && !opts.dryRun) {
    for (const contact of contacts) {
      let token: string | null = null;
      try {
        token = decrypt(contact.tokenEnc);
      } catch {
        notes.push("un token de Telegram no se pudo descifrar");
      }
      if (!token) continue;
      const r = await sendTelegramMessage(token, contact.chatId, text, {
        fetchImpl: (input, init) => fetchImpl(input, { ...init, signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS) }),
      });
      if (r.ok) sent++;
      else notes.push(`Telegram: ${(r.error ?? "sin detalle").slice(0, 120)}`);
    }
  }
  const told = sent > 0 ? step.alerts : [];
  const state = markTold(step.state, told);

  const saved = { cache: false, table: false };
  if (!opts.dryRun) {
    saved.cache = await cacheSet(cache, STATE_KEY, state);
    if (freshContacts?.length) await cacheSet(cache, CONTACTS_KEY, freshContacts);
    if (row.table) {
      const m = reading.memory;
      const { error } = await admin
        .from("db_watch_samples")
        .insert({
          sampled_at: reading.at,
          started_at: reading.startedAt,
          connections: reading.connections,
          max_connections: reading.maxConnections,
          mem_total_mb: m?.totalMb ?? null,
          mem_available_mb: m?.availableMb ?? null,
          swap_total_mb: m?.swapTotalMb ?? null,
          swap_used_mb: m?.swapUsedMb ?? null,
          committed_mb: m?.committedMb ?? null,
          commit_limit_mb: m?.commitLimitMb ?? null,
          load1: m?.load1 ?? null,
          cpus: m?.cpus ?? null,
          alerts: told.map((a) => a.kind),
          state,
        })
        .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
      saved.table = !error;
      if (error) notes.push(`muestra: ${message(error.message)}`);
      // Limpieza una vez por hora, en la primera pasada: borra unas doce filas.
      if (!error && new Date(reading.at).getUTCMinutes() < 5) {
        const before = new Date(Date.parse(reading.at) - KEEP_DAYS * 86_400_000).toISOString();
        await admin.from("db_watch_samples").delete().lt("sampled_at", before).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
      }
    }
  }

  return { reading, alerts: step.alerts.map((a) => a.kind), text, sent, contacts: contacts.length, saved, notes };
}
