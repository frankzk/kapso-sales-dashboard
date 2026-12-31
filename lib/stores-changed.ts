// Quien acaba de crear o editar una tienda la ve en el acto (31-12-2026, MOM §16).
//
// `getAccessibleStores` recuerda las tiendas de cada persona un minuto en cada servidor. Sin esto, crear una tienda y
// entrar a ella diría «sin acceso» hasta que ese minuto pase. La marca va en el navegador de quien la cambió, porque la
// siguiente petición puede caer en otro servidor, y dura más que la memoria.

// `next/headers` se importa al usarlo, como en lib/db.ts: `lib/access.ts` llega a módulos que también ve el navegador.

const STORES_CHANGED_COOKIE = "kapta_tiendas";
const STORES_CHANGED_SECONDS = 90;

/** Lo llama toda acción que crea una tienda o cambia lo que enseña la lista (nombre, zona, sitio, estado). */
export async function markStoresChanged(): Promise<void> {
  try {
    const { cookies } = await import("next/headers");
    (await cookies()).set(STORES_CHANGED_COOKIE, "1", { path: "/", maxAge: STORES_CHANGED_SECONDS, sameSite: "lax", httpOnly: true });
  } catch {
    // Fuera de una petición no hay navegador que marcar.
  }
}

export async function storesJustChanged(): Promise<boolean> {
  try {
    const { cookies } = await import("next/headers");
    return (await cookies()).has(STORES_CHANGED_COOKIE);
  } catch {
    return false;
  }
}
