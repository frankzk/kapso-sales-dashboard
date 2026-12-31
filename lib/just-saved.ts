// «Acabo de guardar» (31-12-2026, MOM §9.5): quien guarda no puede ver la copia de antes.
//
// Repro Lima se enseña con una copia de hasta 15 segundos, común a todos (lib/repro-lima-copy.ts). Al guardar, el
// navegador de esa persona queda marcado 30 segundos con una galleta: mientras dure, su pantalla se lee de la base, y
// esa lectura es la copia nueva para los demás. Va en el navegador, y no en un servidor, porque la siguiente petición
// puede caer en otro.
//
// Dos sitios la ponen: la pantalla al refrescar después de guardar (`refreshAfterSave`) y las acciones que revalidan
// Repro Lima (lib/just-saved-server.ts), que también cubren a quien guarda en otra pantalla y luego entra. Un refresco
// que NO viene de guardar (volver a la pestaña) usa `router.refresh()` a secas: puede ver la copia.

export const JUST_SAVED_COOKIE = "kapta_guardo";
export const JUST_SAVED_PATH = "/dashboard";
/** Más que la copia de 15 s, con margen: pasado esto, cualquier copia es de después de guardar. */
export const JUST_SAVED_SECONDS = 30;

export function markJustSaved(): void {
  document.cookie = `${JUST_SAVED_COOKIE}=1; path=${JUST_SAVED_PATH}; max-age=${JUST_SAVED_SECONDS}; samesite=lax`;
}

/** El refresco de la pantalla después de guardar. */
export function refreshAfterSave(router: { refresh(): void }): void {
  markJustSaved();
  router.refresh();
}
