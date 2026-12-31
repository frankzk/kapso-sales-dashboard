// Una copia corta y COMÚN a todos los servidores de Vercel (31-12-2026, docs/plan/rendimiento-carga.md).
//
// POR QUÉ NO BASTA `sharedCache`. Recuerda dentro de un servidor, y Kapta corre en unos 30 a la vez: el 30-12-2026
// Repro Lima la atendían entre 4 y 8 en los mismos tres minutos, y cada uno habría leído lo suyo. Esta copia se guarda
// además en la caché de Vercel (Runtime Cache), que todos comparten.
//
// REGLAS PARA QUIEN LA USE:
// - Solo DESPUÉS de comprobar el permiso y las tiendas de quien pregunta. La clave lleva todo lo que cambia la
//   respuesta; lo que depende de la persona se pone después, fuera de la copia.
// - `fresh: true` para quien acaba de guardar: no usa la copia ni espera una lectura que empezó antes, y la suya la
//   reemplaza.
// - Un fallo nunca se guarda, y un valor incompleto tampoco (`keep`).
// - El valor es el mismo objeto para varias personas: no se modifica. Y tiene que sobrevivir a JSON (sin Map, Set ni
//   Date), porque así viaja.
//
// Si la caché de Vercel falta, tarda o falla, se lee de la base: nunca es peor que no tenerla.
import "server-only";

import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { getCache, waitUntil } from "@vercel/functions";

const pack = promisify(gzip);
const unpack = promisify(gunzip);

/** La caché no puede hacer esperar más que esto: la lectura de la base ya sería mejor. */
const STORE_WAIT_MS = 400;
/** Por debajo del máximo por entrada de la caché de Vercel (2 MB). */
const STORE_MAX_CHARS = 1_900_000;

export interface CopyStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: { ttl?: number; name?: string }): Promise<void>;
}

export interface CopyRead<T> {
  value: T;
  /** `base`: esta petición la leyó. `copia`: ya estaba leída, o la estaba leyendo otra. */
  from: "base" | "copia";
  /** Hace cuánto empezó la lectura: es la hora del dato. */
  ageMs: number;
}

export interface SharedCopy<T> {
  read(key: string, load: () => Promise<T>, options?: { fresh?: boolean }): Promise<CopyRead<T>>;
  /** Para pruebas: olvida lo de este servidor. */
  clear(): void;
}

function vercelStore(): CopyStore | null {
  try {
    return getCache();
  } catch {
    return null;
  }
}

/** La caché sobrevive a una publicación: con la versión en la clave, el código nuevo no lee lo que guardó el viejo. */
const deployment = () => process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "local";

export function sharedCopy<T>(options: {
  name: string;
  ttlMs: number;
  keep?: (value: T) => boolean;
  maxEntries?: number;
  store?: () => CopyStore | null;
  now?: () => number;
}): SharedCopy<T> {
  const { name, ttlMs } = options;
  const now = options.now ?? Date.now;
  const store = options.store ?? vercelStore;
  const maxEntries = options.maxEntries ?? 50;
  const entries = new Map<string, { at: number; work: Promise<{ value: T; from: "base" | "copia" }> }>();
  const storeKey = (key: string) => `${name}:${deployment()}:${key}`;

  async function fromStore(key: string, asked: number): Promise<{ at: number; value: T } | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const target = store();
      if (!target) return null;
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), STORE_WAIT_MS); });
      const saved = (await Promise.race([target.get(storeKey(key)), late])) as { key?: string; at?: number; gz?: string } | null;
      // La caché reduce la clave a un número corto: dos claves podrían coincidir. Se comprueba la entera, para no
      // enseñar nunca lo de otras tiendas.
      if (!saved || saved.key !== storeKey(key) || typeof saved.at !== "number" || typeof saved.gz !== "string") return null;
      if (asked - saved.at >= ttlMs) return null;
      return { at: Math.min(saved.at, asked), value: JSON.parse((await unpack(Buffer.from(saved.gz, "base64"))).toString("utf8")) as T };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function toStore(key: string, at: number, value: T): Promise<void> {
    try {
      const target = store();
      if (!target) return;
      const gz = (await pack(JSON.stringify(value), { level: 3 })).toString("base64");
      if (gz.length > STORE_MAX_CHARS) {
        console.warn(`[copia] ${name}: no cabe en la caché (${gz.length})`);
        return;
      }
      await target.set(storeKey(key), { key: storeKey(key), at, gz }, { ttl: Math.max(1, Math.ceil(ttlMs / 1000)), name });
    } catch {
      // Sin la copia común, cada servidor lee lo suyo.
    }
  }

  return {
    async read(key, load, { fresh = false } = {}) {
      const asked = now();
      let entry = fresh ? undefined : entries.get(key);
      let mine = false;
      if (!entry || asked - entry.at >= ttlMs) {
        mine = true;
        const own = { at: asked, work: undefined as unknown as Promise<{ value: T; from: "base" | "copia" }> };
        own.work = (async () => {
          const saved = fresh ? null : await fromStore(key, asked);
          if (saved) {
            own.at = saved.at;
            return { value: saved.value, from: "copia" as const };
          }
          const value = await load();
          if (options.keep && !options.keep(value)) {
            if (entries.get(key) === own) entries.delete(key);
          } else if (entries.get(key) === own) {
            // Si otra lectura más nueva ocupó su sitio, esta ya no se comparte.
            waitUntil(toStore(key, own.at, value));
          }
          return { value, from: "base" as const };
        })().catch((error: unknown) => {
          if (entries.get(key) === own) entries.delete(key);
          throw error;
        });
        entry = own;
        entries.delete(key);
        entries.set(key, own);
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string);
      }
      const used = entry;
      const { value, from } = await used.work;
      return { value, from: mine ? from : "copia", ageMs: Math.max(0, now() - used.at) };
    },
    clear() {
      entries.clear();
    },
  };
}
