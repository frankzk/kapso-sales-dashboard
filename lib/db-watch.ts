// Vigía de la base (owner, 31-12-2026: «Prepara los dos»; MOM §16).
//
// EL HUECO. El 30-12-2026 la base se quedó sin memoria y se reinició once veces en ocho horas. Nadie avisó: se supo
// porque el equipo se quejó de lentitud y de que «se le quitaban los permisos».
//
// LA REGLA. Cada cinco minutos (`/api/cron/db-watch`) se mira la base y se avisa por el Telegram de las tiendas:
//   - no responde: tres intentos seguidos sin respuesta. A cualquier hora, y otra vez cada hora mientras siga así;
//   - volvió: cuánto estuvo sin responder. A cualquier hora;
//   - se reinició entre dos pasadas: se nota porque cambió su hora de arranque;
//   - poca memoria: queda menos del 15 % libre, o la de reserva pasa del 80 %, durante 10 minutos;
//   - conexiones al límite: 85 % o más durante 10 minutos;
//   - el vigía no puede ver la memoria desde hace un día.
// Los cuatro últimos no suenan de 11 p. m. a 7 a. m.: un reinicio de madrugada se cuenta a las 7. Memoria y conexiones
// se repiten como mucho cada seis horas.
//
// POCA MEMORIA (owner, 02-01-2027) es lo que queda libre de verdad (`MemAvailable`), no lo prometido (`Committed_AS`).
// La primera regla avisaba con 90 % de lo prometido, y en este servidor eso no dice nada: en sus primeras 129 mediciones
// nunca bajó del 100 %, tampoco de madrugada con la mitad de la memoria libre. Sonaba cada seis horas sin peligro. Lo
// prometido se sigue guardando en `db_watch_samples`, pero no avisa.
// La de reserva (swap) cuenta porque el 30-12-2026, el día de los once reinicios, se llenó: cerca de 1 GB de 1 GB.
//
// PURA: recibe lo medido y lo que recordaba; no lee ni manda nada (eso es `lib/db-watch-server.ts`).

import { limaShort } from "@/lib/inbox-watch";

/** Con menos de esto libre, falta memoria. */
export const FREE_MEMORY_MIN = 0.15;
/** Con más de esto usado de la memoria de reserva, también. */
export const SWAP_LIMIT = 0.8;
export const CONNECTIONS_LIMIT = 0.85;
/** Cuánto tiene que durar para avisar. */
export const SUSTAINED_MS = 10 * 60_000;
/** El cron no cae al segundo exacto: tres pasadas seguidas pueden medir 9 min 50 s. */
const CRON_SLACK_MS = 60_000;
/** Con un hueco así entre pasadas no se sabe qué pasó en medio: la cuenta empieza de nuevo. */
const GAP_MS = 20 * 60_000;
export const REPEAT_PRESSURE_MS = 6 * 3_600_000;
export const REPEAT_DOWN_MS = 3_600_000;
export const BLIND_AFTER_MS = 24 * 3_600_000;
export const REPEAT_BLIND_MS = 7 * 24 * 3_600_000;

export interface DbMemory {
  totalMb: number | null;
  availableMb: number | null;
  swapTotalMb: number | null;
  swapUsedMb: number | null;
  committedMb: number | null;
  commitLimitMb: number | null;
  load1: number | null;
  cpus: number | null;
}

/** Lo medido en una pasada. `alive: false` = la base no contestó tras los reintentos. */
export interface DbReading {
  at: string;
  alive: boolean;
  startedAt: string | null;
  connections: number | null;
  maxConnections: number | null;
  memory: DbMemory | null;
}

/** Lo que el vigía recuerda de una pasada a otra. `…ToldAt` = cuándo salió el último aviso. */
export interface DbWatchState {
  at: string;
  startedAt: string | null;
  /** Arranques de las últimas 24 horas, para decir cuántos van hoy. */
  restarts: string[];
  /** Los que todavía no se avisaron. */
  untold: string[];
  downSince: string | null;
  downToldAt: string | null;
  /** Cuándo volvió, mientras el «volvió» no se haya mandado. */
  backAt: string | null;
  /** Con otro nombre que en la primera regla (`memorySince`): lo que aquella recordaba no debe callar a esta. */
  lowMemorySince: string | null;
  lowMemoryToldAt: string | null;
  connectionsSince: string | null;
  connectionsToldAt: string | null;
  blindSince: string | null;
  blindToldAt: string | null;
}

/** Qué falta: memoria libre o memoria de reserva (swap). */
export type MemoryCause = "libre" | "reserva";

export type DbAlert =
  | { kind: "caida"; since: string; repeated: boolean }
  | { kind: "vuelta"; since: string; until: string; restartsToday: number }
  | { kind: "reinicio"; times: string[]; restartsToday: number }
  | { kind: "memoria"; cause: MemoryCause; since: string; memory: DbMemory }
  | { kind: "conexiones"; used: number; max: number; since: string }
  | { kind: "ciego"; since: string };

// ── Lectura de las métricas ─────────────────────────────────────────────────

const METRIC_LINE = /^([A-Za-z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)/;
const MB = 1024 * 1024;

/** El texto de Prometheus que publica Supabase → memoria y carga. `null` si no trae nada de lo que se busca. */
export function parseDbMetrics(text: string): DbMemory | null {
  const values = new Map<string, number>();
  const cpus = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.startsWith("node_")) continue;
    const m = METRIC_LINE.exec(line);
    if (!m) continue;
    const [, name, labels = "", raw] = m;
    // El mismo nombre puede venir de otro servicio (Auth, el pooler): aquí solo cuenta la base.
    const service = /service_type="([^"]*)"/.exec(labels)?.[1];
    if (service && service !== "db") continue;
    if (name === "node_cpu_seconds_total") {
      const cpu = /(?:^|,)cpu="([^"]*)"/.exec(labels)?.[1];
      if (cpu) cpus.add(cpu);
      continue;
    }
    const value = Number(raw);
    if (Number.isFinite(value) && !values.has(name!)) values.set(name!, value);
  }
  const mb = (name: string) => {
    const v = values.get(name);
    return v == null ? null : Math.round(v / MB);
  };
  const swapTotalMb = mb("node_memory_SwapTotal_bytes");
  const swapFreeMb = mb("node_memory_SwapFree_bytes");
  const memory: DbMemory = {
    totalMb: mb("node_memory_MemTotal_bytes"),
    availableMb: mb("node_memory_MemAvailable_bytes"),
    swapTotalMb,
    swapUsedMb: swapTotalMb == null || swapFreeMb == null ? null : swapTotalMb - swapFreeMb,
    committedMb: mb("node_memory_Committed_AS_bytes"),
    commitLimitMb: mb("node_memory_CommitLimit_bytes"),
    load1: values.get("node_load1") ?? null,
    cpus: cpus.size || null,
  };
  return canSeeMemory(memory) ? memory : null;
}

const ratio = (part: number | null, whole: number | null) => (part == null || !whole || whole <= 0 ? null : part / whole);

/** Sin saber cuánta queda libre no se puede decir ni que falta ni que sobra. */
export const canSeeMemory = (m: DbMemory | null): m is DbMemory => m != null && ratio(m.availableMb, m.totalMb) != null;

/** Qué memoria falta, o `null` si no falta ninguna (o no se pudo ver). */
export function lowMemory(m: DbMemory | null): MemoryCause | null {
  if (!canSeeMemory(m)) return null;
  if (ratio(m.availableMb, m.totalMb)! < FREE_MEMORY_MIN) return "libre";
  return (ratio(m.swapUsedMb, m.swapTotalMb) ?? 0) > SWAP_LIMIT ? "reserva" : null;
}

// ── La regla ────────────────────────────────────────────────────────────────

const limaHour = (at: Date) => (at.getUTCHours() + 24 - 5) % 24;
const limaDay = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(0, 10);

/** De 11 p. m. a 7 a. m. de Lima solo suenan «no responde» y «volvió». */
export function isQuietHour(at: Date): boolean {
  const h = limaHour(at);
  return h >= 23 || h < 7;
}

const older = (iso: string | null, now: number, ms: number) => !iso || now - Date.parse(iso) >= ms;

/**
 * Una pasada: con lo que se recordaba y lo medido ahora, qué recordar y qué avisar. La primera pasada no avisa de un
 * reinicio: no hay con qué comparar. Los avisos NO se dan por mandados aquí: eso lo hace `markTold` cuando salieron.
 */
export function watchStep(prev: DbWatchState | null, reading: DbReading): { state: DbWatchState; alerts: DbAlert[] } {
  const at = reading.at;
  const now = Date.parse(at);
  const quiet = isQuietHour(new Date(now));
  const alerts: DbAlert[] = [];

  const state: DbWatchState = {
    at,
    startedAt: reading.startedAt ?? prev?.startedAt ?? null,
    restarts: (prev?.restarts ?? []).filter((t) => now - Date.parse(t) < 24 * 3_600_000),
    untold: [...(prev?.untold ?? [])],
    downSince: prev?.downSince ?? null,
    downToldAt: prev?.downToldAt ?? null,
    backAt: prev?.backAt ?? null,
    lowMemorySince: prev?.lowMemorySince ?? null,
    lowMemoryToldAt: prev?.lowMemoryToldAt ?? null,
    connectionsSince: prev?.connectionsSince ?? null,
    connectionsToldAt: prev?.connectionsToldAt ?? null,
    blindSince: prev?.blindSince ?? null,
    blindToldAt: prev?.blindToldAt ?? null,
  };

  if (!reading.alive) {
    // Volvió, no se alcanzó a avisar y se cayó otra vez: es otra caída.
    if (state.backAt) {
      state.downSince = null;
      state.downToldAt = null;
      state.backAt = null;
    }
    state.downSince ??= at;
    // Sin base no se sabe de la memoria ni de las conexiones: esas cuentas empiezan de nuevo cuando vuelva.
    state.lowMemorySince = null;
    state.connectionsSince = null;
    if (older(state.downToldAt, now, REPEAT_DOWN_MS)) {
      alerts.push({ kind: "caida", since: state.downSince, repeated: state.downToldAt != null });
    }
    return { state, alerts };
  }

  if (prev?.startedAt && reading.startedAt && Math.abs(Date.parse(reading.startedAt) - Date.parse(prev.startedAt)) > 1000) {
    state.restarts.push(reading.startedAt);
    state.untold.push(reading.startedAt);
  }
  const restartsToday = state.restarts.filter((t) => limaDay(t) === limaDay(at)).length;

  if (state.downSince) {
    state.backAt ??= at;
    alerts.push({ kind: "vuelta", since: state.downSince, until: state.backAt, restartsToday });
  } else if (state.untold.length && !quiet) {
    alerts.push({ kind: "reinicio", times: [...state.untold], restartsToday });
  }

  const gap = !prev || now - Date.parse(prev.at) > GAP_MS;
  const sustained = (since: string | null) => since != null && now - Date.parse(since) >= SUSTAINED_MS - CRON_SLACK_MS;

  if (canSeeMemory(reading.memory)) {
    const cause = lowMemory(reading.memory);
    state.lowMemorySince = !cause ? null : gap ? at : (state.lowMemorySince ?? at);
    if (cause && !quiet && sustained(state.lowMemorySince) && older(state.lowMemoryToldAt, now, REPEAT_PRESSURE_MS)) {
      alerts.push({ kind: "memoria", cause, since: state.lowMemorySince!, memory: reading.memory });
    }
    state.blindSince = null;
  } else {
    state.blindSince ??= at;
    if (!quiet && now - Date.parse(state.blindSince) >= BLIND_AFTER_MS && older(state.blindToldAt, now, REPEAT_BLIND_MS)) {
      alerts.push({ kind: "ciego", since: state.blindSince });
    }
  }

  const used = ratio(reading.connections, reading.maxConnections);
  if (used != null) {
    state.connectionsSince = used < CONNECTIONS_LIMIT ? null : gap ? at : (state.connectionsSince ?? at);
    if (!quiet && sustained(state.connectionsSince) && older(state.connectionsToldAt, now, REPEAT_PRESSURE_MS)) {
      alerts.push({ kind: "conexiones", used: reading.connections!, max: reading.maxConnections!, since: state.connectionsSince! });
    }
  }

  return { state, alerts };
}

/** Los avisos que sí salieron. Lo que no salió se queda pendiente y se intenta en la pasada siguiente. */
export function markTold(state: DbWatchState, told: readonly DbAlert[]): DbWatchState {
  const next = { ...state };
  for (const alert of told) {
    if (alert.kind === "caida") next.downToldAt = state.at;
    if (alert.kind === "vuelta") {
      next.downSince = null;
      next.downToldAt = null;
      next.backAt = null;
      next.untold = [];
    }
    if (alert.kind === "reinicio") next.untold = [];
    if (alert.kind === "memoria") next.lowMemoryToldAt = state.at;
    if (alert.kind === "conexiones") next.connectionsToldAt = state.at;
    if (alert.kind === "ciego") next.blindToldAt = state.at;
  }
  return next;
}

/** De las dos memorias (la caché y la última fila), la más reciente. */
export function newestState(...states: (DbWatchState | null | undefined)[]): DbWatchState | null {
  let best: DbWatchState | null = null;
  for (const s of states) {
    if (!s || !Number.isFinite(Date.parse(s.at))) continue;
    if (!best || Date.parse(s.at) > Date.parse(best.at)) best = s;
  }
  return best;
}

// ── Lo que se lee en Telegram ───────────────────────────────────────────────

const time = (iso: string) => limaShort(iso).split(", ")[1]!;
/** Solo la hora si es de hoy; si no, con el día. */
const when = (iso: string, today: string) => (limaDay(iso) === limaDay(today) ? time(iso) : limaShort(iso));
const gb = (mb: number) => (mb / 1024).toFixed(1);
const size = (mb: number) => (mb < 1000 ? `${Math.round(mb)} MB` : `${gb(mb)} GB`);

function span(fromIso: string, toIso: string): string {
  const min = Math.max(1, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  if (min < 90) return min === 1 ? "1 minuto" : `${min} minutos`;
  const h = Math.floor(min / 60);
  return `${h} h ${min % 60} min`;
}

const restartCount = (n: number) => (n > 1 ? ` Hoy se reinició ${n} veces.` : n === 1 ? " Se reinició." : "");
const BIGGER = "subir el servidor a Large en Supabase → Settings → Infrastructure (corta unos 2 minutos: mejor de noche)";
const ASK = "Pídele a Claude: «diagnostica la base».";

/** El mensaje de una pasada (HTML de Telegram), o `null` si no hay nada que avisar. */
export function formatDbAlerts(alerts: readonly DbAlert[], at: string): string | null {
  const blocks = alerts.map((a) => {
    switch (a.kind) {
      case "caida":
        return [
          `🔴 <b>La base de Kapta ${a.repeated ? "sigue sin responder" : "no responde"}</b>`,
          `Desde las ${when(a.since, at)}${a.repeated ? `, hace ${span(a.since, at)}` : ""}. Las pantallas fallan o dicen «No pudimos leer tus permisos»; nadie perdió su acceso.`,
          a.repeated
            ? `Mira en Supabase si el proyecto muestra un aviso. ${ASK}`
            : "Suele volver sola en unos minutos. Te aviso cuando vuelva.",
        ].join("\n");
      case "vuelta":
        return [
          "🟢 <b>La base de Kapta ya responde</b>",
          `Estuvo sin responder cerca de ${span(a.since, a.until)}, desde las ${when(a.since, at)}.${restartCount(a.restartsToday)}`,
        ].join("\n");
      case "reinicio":
        return [
          "🟠 <b>La base de Kapta se reinició</b>",
          `${a.times.length === 1 ? "A las" : "Horas:"} ${a.times.map((t) => when(t, at)).join(", ")}.${a.times.length < a.restartsToday ? restartCount(a.restartsToday) : ""} Mientras arranca, uno o dos minutos, las pantallas fallan.`,
          `Si nadie cambió el plan ni reinició el proyecto, lo más probable es que faltó memoria. ${ASK}`,
        ].join("\n");
      case "memoria":
        return [
          "🟠 <b>La base de Kapta está quedándose sin memoria</b>",
          a.cause === "libre"
            ? `Le quedan ${size(a.memory.availableMb!)} libres de ${size(a.memory.totalMb!)}, y va justa desde las ${when(a.since, at)}. Si se acaba, la base se reinicia y las pantallas fallan uno o dos minutos.`
            : `Ya usa ${size(a.memory.swapUsedMb!)} de ${size(a.memory.swapTotalMb!)} de su memoria de reserva (swap), desde las ${when(a.since, at)}. Así estaba el 30 de diciembre, el día de los reinicios.`,
          `Lo que lo arregla: ${BIGGER}. Para ver qué la carga, pídele a Claude: «diagnostica la base».`,
        ].join("\n");
      case "conexiones":
        return [
          "🟠 <b>La base de Kapta casi no tiene conexiones libres</b>",
          `Usa ${a.used} de ${a.max} desde las ${when(a.since, at)}. Si se acaban, las pantallas empiezan a fallar.`,
          ASK,
        ].join("\n");
      case "ciego":
        return [
          "⚪ <b>El vigía no puede ver la memoria de la base</b>",
          `Desde ${limaShort(a.since)}. Sí avisa si la base se cae, pero no antes de que pase.`,
          "Pídele a Claude: «revisa el vigía de la base».",
        ].join("\n");
    }
  });
  return blocks.length ? blocks.join("\n\n") : null;
}
