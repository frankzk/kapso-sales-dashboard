// El ritmo con el que Kapta crea cosas en una cuenta publicitaria de Meta (MOM
// §17.9, «Ritmo seguro»; db/migrations/0394_meta_publish_lotes.sql).
//
// POR QUÉ. Crear 200 anuncios seguidos hace que Meta frene la cuenta: primero
// con sus límites de llamadas y, si insiste, con una retención de seguridad
// (código 31, subcódigo 3858385) que solo se levanta desde Ads Manager. Es
// mejor ir despacio que perder la cuenta un día.
//
// LAS REGLAS, por cuenta publicitaria:
//   1. Un turno a la vez: dos procesos no crean al mismo tiempo en la cuenta.
//   2. Hasta 28 creaciones (conjuntos, creativos y anuncios) en cualquier
//      ventana de 5 minutos, y al menos 5 segundos entre una y otra.
//   3. Desde el 75 % del uso que reporta Meta, una pausa después de cada
//      creación, más larga cuanto más cerca del 100 %.
//   4. Si Meta dice «demasiadas llamadas», se espera lo que Meta diga (o un
//      rato que se dobla).
//   5. Si Meta frena la creación (31 / 3858385), se espera mucho más y se
//      avisa: suele hacer falta que una persona verifique la cuenta.
//
// El estado vive en la base, una fila por cuenta. Cada cambio se escribe sobre
// la versión que se leyó: si otro proceso escribió antes, no se escribe nada y
// se vuelve a leer. Aquí no hay red ni Supabase: el almacén se inyecta.

import type { MetaFail, MetaUsage } from "./meta-ads-publish";

export const META_PACE = {
  /** Creaciones por ventana. El owner pidió un tope de 25 a 30. */
  maxCreations: 28,
  windowMs: 5 * 60_000,
  /** Separación mínima entre dos creaciones: sin ráfagas dentro de la ventana. */
  gapMs: 5_000,
  /** Un turno se suelta solo si quien lo tenía murió (la llamada más larga espera 60 s). */
  lockMs: 90_000,
  /** Desde qué uso de Meta se empieza a frenar. */
  usageFromPct: 75,
  /** Desde qué uso no se hace nada más, ni leer. */
  usageStopPct: 95,
} as const;

/** Por qué se espera. `pace` es el ritmo propio; las demás las pide Meta. */
export type PaceWaitKind = "pace" | "usage" | "limit" | "hold" | "token";
/** Las que quedan escritas en la cuenta y frenan todo, no solo la creación. */
export type PausePaceKind = Exclude<PaceWaitKind, "pace">;

export interface PaceWait {
  kind: PaceWaitKind;
  /** Cuándo se puede volver a intentar (ms). */
  until: number;
  /** Para la persona, sin la hora. */
  reason: string;
}

/** La fila de una cuenta, con las fechas en milisegundos. */
export interface PaceRow {
  recent: number[];
  lockHolder: string | null;
  lockUntil: number | null;
  pausedUntil: number | null;
  pauseKind: PausePaceKind | null;
  pauseReason: string | null;
  strikes: number;
  usagePct: number | null;
  version: number;
}

export type PacePatch = Partial<Omit<PaceRow, "version">>;

export interface PacingStore {
  /** La fila de la cuenta; la crea si no existe. */
  read(accountId: string): Promise<PaceRow>;
  /** Escribe solo si la fila sigue en `version`. false: otro escribió antes. */
  save(accountId: string, version: number, patch: PacePatch): Promise<boolean>;
}

export const EMPTY_PACE_ROW: PaceRow = {
  recent: [],
  lockHolder: null,
  lockUntil: null,
  pausedUntil: null,
  pauseKind: null,
  pauseReason: null,
  strikes: 0,
  usagePct: null,
  version: 0,
};

// ── Lo que dice Meta ───────────────────────────────────────────────────────

/** Los códigos de «demasiadas llamadas» (y 80000–80014, los de cada producto). */
const LIMIT_CODES = new Set([4, 17, 32, 613]);

export const META_HOLD_CODE = 31;
export const META_HOLD_SUBCODE = 3858385;

/** Si un fallo de Meta es para toda la cuenta y no para ese archivo. PURA. */
export function metaPauseKind(fail: Pick<MetaFail, "code" | "subcode" | "status">): PausePaceKind | null {
  if (fail.code === META_HOLD_CODE || fail.subcode === META_HOLD_SUBCODE) return "hold";
  if (fail.code === 190) return "token";
  if (fail.code != null && (LIMIT_CODES.has(fail.code) || (fail.code >= 80000 && fail.code <= 80014))) return "limit";
  return fail.status === 429 ? "limit" : null;
}

const MINUTE = 60_000;

/** Cuánto se espera tras una frenada de Meta. `strikes` son las seguidas, con esta. PURA. */
export function pauseMs(kind: PausePaceKind, strikes: number, regainMs = 0): number {
  const doubled = (base: number, max: number) => Math.min(max, base * 2 ** Math.max(0, strikes - 1));
  if (kind === "hold") return Math.max(regainMs, doubled(30 * MINUTE, 6 * 60 * MINUTE));
  if (kind === "token") return 15 * MINUTE;
  // Meta dice en minutos cuándo se libera: se le cree, con medio minuto de margen.
  return regainMs > 0 ? regainMs + 30_000 : doubled(5 * MINUTE, 60 * MINUTE);
}

/** La pausa progresiva: 30 s al 75 % y 5 min al 100 %. 0: no hace falta. PURA. */
export function usagePauseMs(usage: MetaUsage): number {
  if (usage.pct < META_PACE.usageFromPct) return 0;
  const over = Math.min(1, (usage.pct - META_PACE.usageFromPct) / (100 - META_PACE.usageFromPct));
  return Math.max(usage.regainMs, Math.round(30_000 + over * (5 * MINUTE - 30_000)));
}

/** Frenadas seguidas tras las que Kapta deja de insistir solo (cerca de un día). */
export const PACE_GIVE_UP: Record<PausePaceKind, number> = { hold: 8, limit: 24, token: 96, usage: Number.POSITIVE_INFINITY };

export const PACE_REASON: Record<PaceWaitKind, string> = {
  pace: `Ritmo seguro: hasta ${META_PACE.maxCreations} creaciones cada 5 minutos en esta cuenta, para que Meta no la frene.`,
  usage: "La cuenta está cerca del límite de llamadas de Meta: Kapta baja el ritmo.",
  limit: "Meta pidió esperar por exceso de llamadas en esta cuenta.",
  hold:
    "Meta frenó la creación de anuncios en esta cuenta. Abre Ads Manager con esa cuenta: si pide verificar tu identidad o autenticarla, hazlo. " +
    "Kapta vuelve a probar solo, cada vez más espaciado, sin gastar los intentos.",
  token: "Meta rechazó el token de la tienda. Cámbialo en Ajustes › Meta Ads.",
};

// ── La decisión ────────────────────────────────────────────────────────────

/** Las creaciones que siguen dentro de la ventana, de la más vieja a la más nueva. PURA. */
export function recentCreations(row: Pick<PaceRow, "recent">, now: number): number[] {
  return row.recent.filter((t) => t > now - META_PACE.windowMs).sort((a, b) => a - b);
}

export type PaceDecision = { ok: true } | { ok: false; wait: PaceWait; /** true: se libera en segundos. */ brief: boolean };

/** ¿Se puede escribir ahora en la cuenta? `counts`: crea un conjunto, un creativo o un anuncio. PURA. */
export function paceDecision(row: PaceRow, now: number, counts: boolean): PaceDecision {
  if (row.pausedUntil != null && row.pausedUntil > now) {
    const kind = row.pauseKind ?? "limit";
    return { ok: false, brief: false, wait: { kind, until: row.pausedUntil, reason: row.pauseReason ?? PACE_REASON[kind] } };
  }
  if (row.lockHolder && row.lockUntil != null && row.lockUntil > now) {
    return { ok: false, brief: true, wait: { kind: "pace", until: Math.min(row.lockUntil, now + 1_500), reason: PACE_REASON.pace } };
  }
  if (!counts) return { ok: true };
  const recent = recentCreations(row, now);
  if (recent.length >= META_PACE.maxCreations) {
    // Se libera cuando sale de la ventana la que hace sobrar una.
    const until = recent[recent.length - META_PACE.maxCreations]! + META_PACE.windowMs;
    return { ok: false, brief: false, wait: { kind: "pace", until, reason: PACE_REASON.pace } };
  }
  const last = recent[recent.length - 1];
  if (last != null && last + META_PACE.gapMs > now) {
    return { ok: false, brief: true, wait: { kind: "pace", until: last + META_PACE.gapMs, reason: PACE_REASON.pace } };
  }
  return { ok: true };
}

// ── El turno ───────────────────────────────────────────────────────────────

export type PaceClaim = { ok: true; ticket: string } | { ok: false; wait: PaceWait; brief: boolean };

export interface AccountPacer {
  /** La pausa que frena toda la cuenta ahora; null si no hay. */
  held(accountId: string): Promise<PaceWait | null>;
  /** Pide el turno. `counts`: la llamada crea un conjunto, un creativo o un anuncio. */
  claim(accountId: string, counts: boolean): Promise<PaceClaim>;
  /** Suelta el turno. `created`: Meta aceptó la creación. */
  release(accountId: string, ticket: string, created: boolean): Promise<void>;
  /** Anota el uso que Meta mandó en las cabeceras de una respuesta. */
  observe(accountId: string, usage: MetaUsage): void;
  /** Meta frenó la cuenta: escribe la pausa y devuelve hasta cuándo, y si ya van demasiadas. */
  pause(accountId: string, kind: PausePaceKind, detail: string): Promise<PaceWait & { giveUp: boolean }>;
  /** Una persona dice que ya lo resolvió: se vuelve a probar sin esperar. */
  resume(accountId: string): Promise<void>;
}

const MAX_TRIES = 8;

export function createAccountPacer(store: PacingStore, opts: { now?: () => number; newTicket?: () => string } = {}): AccountPacer {
  const now = opts.now ?? Date.now;
  const newTicket = opts.newTicket ?? (() => crypto.randomUUID());
  const seen = new Map<string, MetaUsage>();

  /** Lee, decide y escribe hasta que nadie se cruce. `null`: no hay nada que escribir. */
  async function change<T>(accountId: string, step: (row: PaceRow) => { patch: PacePatch | null; result: T }): Promise<T | null> {
    for (let i = 0; i < MAX_TRIES; i++) {
      const row = await store.read(accountId);
      const { patch, result } = step(row);
      if (!patch || (await store.save(accountId, row.version, patch))) return result;
    }
    return null;
  }

  const longer = (row: PaceRow, until: number, kind: PausePaceKind, reason: string): PacePatch =>
    row.pausedUntil != null && row.pausedUntil >= until ? {} : { pausedUntil: until, pauseKind: kind, pauseReason: reason };

  return {
    async held(accountId) {
      const usage = seen.get(accountId);
      // Casi en el tope: ni siquiera se sigue leyendo.
      if (usage && usage.pct >= META_PACE.usageStopPct) {
        seen.delete(accountId);
        await change(accountId, (row) => ({
          patch: { usagePct: usage.pct, ...longer(row, now() + usagePauseMs(usage), "usage", PACE_REASON.usage) },
          result: true,
        }));
      }
      const decision = paceDecision({ ...(await store.read(accountId)), lockHolder: null }, now(), false);
      return decision.ok ? null : decision.wait;
    },

    async claim(accountId, counts) {
      const ticket = newTicket();
      const result = await change<PaceClaim>(accountId, (row) => {
        const at = now();
        const decision = paceDecision(row, at, counts);
        if (!decision.ok) return { patch: null, result: { ok: false, wait: decision.wait, brief: decision.brief } };
        return {
          // Se anota al pedir el turno, no al terminar: un intento también cuenta para Meta.
          patch: { lockHolder: ticket, lockUntil: at + META_PACE.lockMs, ...(counts ? { recent: [...recentCreations(row, at), at] } : {}) },
          result: { ok: true, ticket },
        };
      });
      return result ?? { ok: false, brief: true, wait: { kind: "pace", until: now() + 1_500, reason: PACE_REASON.pace } };
    },

    async release(accountId, ticket, created) {
      const usage = seen.get(accountId);
      seen.delete(accountId);
      await change(accountId, (row) => {
        const patch: PacePatch = {};
        if (row.lockHolder === ticket) Object.assign(patch, { lockHolder: null, lockUntil: null });
        if (created && row.strikes) patch.strikes = 0;
        if (usage) {
          patch.usagePct = usage.pct;
          const ms = usagePauseMs(usage);
          if (ms) Object.assign(patch, longer(row, now() + ms, "usage", PACE_REASON.usage));
        }
        return { patch: Object.keys(patch).length ? patch : null, result: true };
      });
    },

    observe(accountId, usage) {
      seen.set(accountId, usage);
    },

    async pause(accountId, kind, detail) {
      const regainMs = seen.get(accountId)?.regainMs ?? 0;
      const reason = detail ? `${PACE_REASON[kind]} Meta dijo: ${detail.slice(0, 400)}` : PACE_REASON[kind];
      const at = now();
      const done = await change(accountId, (row) => {
        // Varias llamadas que fallan juntas son una sola frenada, no varias.
        const same = row.pauseKind === kind && row.pausedUntil != null && row.pausedUntil > at;
        if (same) return { patch: null, result: { until: row.pausedUntil!, strikes: row.strikes } };
        const strikes = row.strikes + 1;
        const until = at + pauseMs(kind, strikes, regainMs);
        return { patch: { strikes, pausedUntil: until, pauseKind: kind, pauseReason: reason }, result: { until, strikes } };
      });
      const until = done?.until ?? at + pauseMs(kind, 1, regainMs);
      return { kind, until, reason, giveUp: (done?.strikes ?? 0) >= PACE_GIVE_UP[kind] };
    },

    async resume(accountId) {
      seen.delete(accountId);
      await change(accountId, (row) =>
        // Los límites de llamadas no los levanta nadie: solo la retención y el token.
        row.pauseKind === "hold" || row.pauseKind === "token"
          ? { patch: { pausedUntil: null, pauseKind: null, pauseReason: null, strikes: 0 }, result: true }
          : { patch: null, result: false },
      );
    },
  };
}
