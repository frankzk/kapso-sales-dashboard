// La pantalla de Repro Lima, leída una vez para todos (31-12-2026, MOM §9.5, docs/plan/rendimiento-carga.md).
//
// El 30-12-2026, de 15:00 a 16:00, la pantalla se cargó 371 veces, con unas 74 consultas cada una: la tercera parte de
// toda la espera de la base. Muchas cargas llegaban juntas y leían lo mismo. Ahora comparten una copia de hasta 15
// segundos, común a todos los servidores (lib/shared-copy.ts).
//
// QUIÉN VE QUÉ, IGUAL QUE ANTES. La página comprueba el permiso y las tiendas (`requireReproLima`) antes de pedirla, en
// cada carga. La clave son esas tiendas: solo la comparten quienes ven exactamente las mismas. Lo que depende de la
// persona (el candado «mío» u «otro») se pone después, con la hora de su carga (`reproLimaFor`).
//
// QUIEN GUARDA VE SU CAMBIO EN EL ACTO: su carga no usa la copia, la renueva (lib/just-saved.ts). Y ninguna acción se
// fía de la lista: tomar, llamar, acordar y crear guías releen su pedido de la base.
import "server-only";

import { createAdminSupabase } from "@/lib/db";
import { env } from "@/lib/env";
import { loadGfAutoActiveStores } from "@/lib/gf-auto-guide-server";
import { loadLimaCourierAutoActiveStores } from "@/lib/lima-courier-auto-server";
import { loadReproLima, reproLimaFor, type ReproLimaData, type ReproScope } from "@/lib/repro-lima-access";
import { loadLimaPending } from "@/lib/repro-lima-pending-access";
import type { LimaPendingOrder } from "@/lib/repro-lima-pending";
import { sharedCopy } from "@/lib/shared-copy";

export const REPRO_LIMA_COPY_MS = 15_000;

export interface ReproLimaScreen {
  data: ReproLimaData;
  pending: LimaPendingOrder[];
  /** Las tiendas con la guía automática de GF Courier en Activo. */
  autoGuideStores: string[];
  /** Las tiendas con GF Courier habilitado para crear guías (`stores.gf_courier_enabled` y la llave global). */
  gfStores: string[];
  /** Las tiendas con la guía Aliclik y Swayp del día programado en Activo (0349). */
  courierAutoStores: string[];
  /** Falso si una lectura secundaria falló: se enseña, pero no se guarda para los demás. */
  complete: boolean;
}

const copy = sharedCopy<ReproLimaScreen>({ name: "repro-lima", ttlMs: REPRO_LIMA_COPY_MS, keep: (screen) => screen.complete });

async function loadGfCourierStores(storeIds: readonly string[]): Promise<string[]> {
  if (!env.gfCourierWriteEnabled() || !storeIds.length) return [];
  const { data, error } = await createAdminSupabase().from("stores").select("id").in("id", [...storeIds]).eq("gf_courier_enabled", true);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
}

/** Cuánto tarda cada lectura (owner, 21-11-2026: «anda cargando súper lento»), para medir en vez de adivinar. */
async function timed<T>(times: Record<string, number>, label: string, work: Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await work;
  } finally {
    times[label] = Date.now() - started;
  }
}

async function loadScreen(storeIds: readonly string[], times: Record<string, number>): Promise<ReproLimaScreen> {
  // Sin nadie delante: el candado de cada fila lo pone `reproLimaFor` para quien mira.
  const scope: ReproScope = { userId: "", storeIds: new Set(storeIds) };
  let complete = true;
  const optional = (work: Promise<string[]>) => work.catch((): string[] => { complete = false; return []; });
  const [data, pending, autoGuideStores, gfStores, courierAutoStores] = await Promise.all([
    // Las dos lecturas dejan además el tiempo de cada espera en fila (`c.*` y `p.*`, 25-11-2026).
    timed(times, "casos", loadReproLima(createAdminSupabase(), scope, new Date(), { attention: true, times })),
    timed(times, "pendientes", loadLimaPending(createAdminSupabase(), scope, new Date(), times)),
    // Sin la lectura, «Mañana sin guía» alarma como antes.
    optional(loadGfAutoActiveStores(createAdminSupabase(), [...storeIds])),
    // Sin la lectura, la fila no ofrece «Guía GF» (la ficha sí).
    optional(loadGfCourierStores(storeIds)),
    // Sin la lectura, «Programar» dice que la guía se crea a mano.
    optional(loadLimaCourierAutoActiveStores(createAdminSupabase(), [...storeIds])),
  ]);
  return { data, pending, autoGuideStores, gfStores, courierAutoStores, complete };
}

/**
 * La pantalla para quien mira. Se llama DESPUÉS de `requireReproLima`, con su alcance. `fresh`: acaba de guardar
 * (`justSaved`). `times` recibe el tiempo de cada lectura solo si esta carga leyó la base.
 */
export async function loadReproLimaScreen(
  scope: ReproScope,
  options: { fresh?: boolean; times?: Record<string, number> } = {},
): Promise<ReproLimaScreen & { from: "base" | "copia"; ageMs: number }> {
  const storeIds = [...scope.storeIds].sort();
  const { value, from, ageMs } = await copy.read(storeIds.join(","), () => loadScreen(storeIds, options.times ?? {}), { fresh: options.fresh });
  return { ...value, data: reproLimaFor(value.data, scope.userId, new Date()), from, ageMs };
}
