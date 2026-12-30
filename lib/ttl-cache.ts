// Memoria con caducidad para lo que se lee mil veces y cambia una.
//
// POR QUÉ. Cada recálculo del Master descargaba las 745 tarifas de la
// organización: 45.000 recálculos al día, 33 millones de filas de `cost_tariffs`
// servidas en 24 horas, la partida más grande del egress de Supabase. Las
// tarifas cambian cuando alguien las edita —semanas—; leerlas cada vez era
// pagar por no recordar. Una instancia de Vercel vive minutos u horas entre
// invocaciones, así que recordar dentro de ella ya evita casi todas las
// lecturas; entre instancias no se comparte, y no hace falta.
//
// LO QUE CUESTA. Una tarifa editada tarda hasta `ttlMs` en verse en los
// recálculos de una instancia caliente. Es un costo por pedido, no un estado:
// el siguiente recálculo la corrige sola.

export interface TtlCache<T> {
  get(key: string, now: number, load: () => Promise<T>): Promise<T>;
  /** Para pruebas y para quien edite la fuente en la misma instancia. */
  clear(): void;
}

export function ttlCache<T>(ttlMs: number): TtlCache<T> {
  let entry: { key: string; at: number; value: T } | null = null;
  return {
    async get(key, now, load) {
      if (entry && entry.key === key && now - entry.at < ttlMs) return entry.value;
      const value = await load();
      entry = { key, at: now, value };
      return value;
    },
    clear() {
      entry = null;
    },
  };
}

// ── Memoria compartida entre personas (30-12-2026) ───────────────────────────
//
// `ttlCache` recuerda UNA clave y no junta a los que preguntan a la vez: si diez pestañas piden lo mismo en el mismo
// segundo, son diez lecturas. El 30-12-2026 eso ayudó a dejar a la base sin memoria. `sharedCache` recuerda varias
// claves y, mientras una lectura está en camino, los demás esperan esa misma.
//
// SOLO para lo que puede verse `ttlMs` atrasado, y solo después de comprobar el permiso de quien pregunta: la clave
// lleva todo lo que cambia la respuesta (la persona, si depende de ella).

/** Una lectura en camino más vieja que esto se da por perdida y se pide otra. */
const SHARED_IN_FLIGHT_MS = 30_000;

export interface SharedCache<T> {
  get(key: string, load: () => Promise<T>, now?: number): Promise<T>;
  /** Olvida una clave: quien pregunte después lee de nuevo. */
  drop(key: string): void;
  clear(): void;
}

export function sharedCache<T>(options: {
  ttlMs: number;
  /** Tope de claves: al pasarlo salen primero las más viejas. */
  maxEntries?: number;
  /** ¿Se recuerda este valor? Por defecto, sí. Un fallo nunca se recuerda. */
  keep?: (value: T) => boolean;
}): SharedCache<T> {
  const maxEntries = options.maxEntries ?? 200;
  const entries = new Map<string, { at: number; done: boolean; value: Promise<T> }>();
  return {
    get(key, load, now = Date.now()) {
      const seen = entries.get(key);
      // La edad se cuenta desde que EMPEZÓ la lectura: es la hora del dato.
      if (seen && now - seen.at < (seen.done ? options.ttlMs : SHARED_IN_FLIGHT_MS)) return seen.value;
      const entry = { at: now, done: false, value: undefined as unknown as Promise<T> };
      const forget = () => { if (entries.get(key) === entry) entries.delete(key); };
      entry.value = load().then(
        (value) => {
          entry.done = true;
          if (options.keep && !options.keep(value)) forget();
          return value;
        },
        (error: unknown) => {
          forget();
          throw error;
        },
      );
      entries.delete(key);
      entries.set(key, entry);
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string);
      return entry.value;
    },
    drop(key) { entries.delete(key); },
    clear() { entries.clear(); },
  };
}
