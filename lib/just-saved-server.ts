// SERVER-ONLY module — do not import from client components (la parte del navegador es lib/just-saved.ts).

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { JUST_SAVED_COOKIE, JUST_SAVED_PATH, JUST_SAVED_SECONDS } from "@/lib/just-saved";
import { REPRO_LIMA_PATH } from "@/lib/repro-lima-program";

/**
 * ¿Esta carga viene de guardar? O la pinta la misma respuesta de una acción (`revalidatePath` trae la pantalla, y la
 * petición sigue llevando la cabecera de la acción), o la persona guardó hace menos de 30 segundos (lib/just-saved.ts).
 */
export async function justSaved(): Promise<boolean> {
  const [head, jar] = await Promise.all([headers(), cookies()]);
  return head.has("next-action") || jar.has(JUST_SAVED_COOKIE);
}

/**
 * Repro Lima cambió por algo que guardó esta persona: se revalida y su navegador queda marcado, para que al entrar lea
 * de la base y no la copia. Toda acción que revalide Repro Lima lo hace por aquí. Pone una galleta, y eso ya hace que
 * la respuesta traiga la pantalla: con `deferRefresh` no se llama, la marca la pone la ficha.
 */
export async function revalidateReproLima(): Promise<void> {
  revalidatePath(REPRO_LIMA_PATH);
  try {
    (await cookies()).set(JUST_SAVED_COOKIE, "1", { path: JUST_SAVED_PATH, maxAge: JUST_SAVED_SECONDS, sameSite: "lax" });
  } catch {
    // Fuera de una petición no hay navegador que marcar.
  }
}
