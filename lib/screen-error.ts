// Por qué no cargó una pantalla, visto desde el navegador (01-01-2027, owner: «Prepara los cuatro arreglos»).
//
// POR QUÉ. El 31-12-2026 a las 20:25 un teléfono enseñó «Esta pantalla no cargó» en el Consolidado. En el servidor no
// había ningún error: todas las lecturas salieron bien. Cuando la conexión se corta mientras una pantalla baja, la
// falla es del navegador, llega sin código y nadie más se entera. Desde ahora:
//   - si se cortó la conexión, la pantalla lo dice y se vuelve a pedir sola;
//   - toda falla de una pantalla deja una línea `[pantalla]` en los registros, sin datos de nadie.
//
// Lo usa el navegador y la ruta `/api/screen-error`: sin `server-only`.
import { isBaseUnavailable } from "@/lib/base-unavailable";

/**
 * - `base`: la base no respondió al leer el acceso (lib/base-unavailable.ts).
 * - `conexion`: la respuesta se cortó a medio bajar o no llegó.
 * - `archivo`: no bajó un archivo de la propia página. Pedir la pantalla otra vez no lo arregla: Next recuerda que
 *   ese archivo falló hasta que se recarga la pestaña.
 * - `servidor`: la falla ocurrió en el servidor; lleva código y su detalle está en los registros.
 * - `codigo`: cualquier otra falla en el navegador.
 */
export const SCREEN_ERROR_KINDS = ["base", "conexion", "archivo", "servidor", "codigo"] as const;
export type ScreenErrorKind = (typeof SCREEN_ERROR_KINDS)[number];

const FILE_TEXT = /\bchunk\b|dynamically imported module|importing a module script/i;
/** Cómo dice cada navegador que la red se cortó: Chrome, Safari y Firefox; «Connection closed.» es de React. */
const CONNECTION_TEXT = /^(network ?error|failed to fetch|load failed|connection closed\.?|error in input stream|the network connection was lost\.?|the internet connection appears to be offline\.?|the request timed out\.?)$|^NetworkError\b/i;

export function screenErrorKind(error: unknown): ScreenErrorKind {
  if (isBaseUnavailable(error)) return "base";
  if (!error || typeof error !== "object") return "codigo";
  const { digest, name, message } = error as { digest?: unknown; name?: unknown; message?: unknown };
  // Con código, la falla es del servidor: aunque su texto hable de red, no es la de la persona.
  if (typeof digest === "string" && digest) return "servidor";
  const text = typeof message === "string" ? message.trim() : "";
  if (name === "ChunkLoadError" || FILE_TEXT.test(text)) return "archivo";
  return CONNECTION_TEXT.test(text) ? "conexion" : "codigo";
}

// ── El reintento tras un corte ───────────────────────────────────────────────

const CONNECTION_STEPS_MS = [2_000, 5_000, 12_000, 25_000, 45_000];
/** Después de estos intentos seguidos la pantalla deja de insistir y espera a la persona (o a que vuelva el internet). */
export const CONNECTION_MAX_TRIES = CONNECTION_STEPS_MS.length;

/** Cuánto espera antes de volver a pedir, o `null` si ya no insiste. Con azar, como el aviso de la base. */
export function connectionRetryDelayMs(attempt: number, random: number = Math.random()): number | null {
  const base = CONNECTION_STEPS_MS[Math.max(attempt, 0)];
  if (base === undefined) return null;
  return Math.round(base * (1 + 0.4 * Math.min(Math.max(random, 0), 1)));
}

// ── El registro ──────────────────────────────────────────────────────────────

export interface ScreenErrorReport {
  kind: ScreenErrorKind;
  /** La pantalla, sin números de pedido, ids ni filtros. */
  route: string;
  message?: string;
  /** El código del error del servidor, para buscarlo en los registros. */
  digest?: string;
  /** Dónde falló, en los archivos publicados: «archivo.js:línea:columna». */
  at?: string[];
  /** Qué intento seguido era (0 = la primera vez). */
  attempt?: number;
  online?: boolean;
  connection?: string;
  /** Segundos desde que se abrió la pestaña. */
  openForS?: number;
}

const MESSAGE_MAX = 160;
const ROUTE_MAX = 120;

/** El texto del error sin lo que podría ser de una clienta: lo que va entre comillas dobles, correos, enlaces y números largos. */
export function safeErrorMessage(message: string): string {
  return message
    .replace(/https?:\/\/\S+/gi, "<enlace>")
    .replace(/"[^"]*"?/g, '"…"')
    .replace(/[^\s@]+@[^\s@]+/g, "<correo>")
    .replace(/\+?\d[\d\s-]{4,}\d/g, "<número>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MESSAGE_MAX);
}

/** `/dashboard/pedidos/8f3c…?q=juan` → `/dashboard/pedidos/:id`. Se queda solo con los nombres de las pantallas. */
export function safeRoute(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? "";
  const clean = path.split("/").map((part) => (part === "" || /^[a-z][a-z-]{0,39}$/.test(part) ? part : ":id")).join("/");
  return (clean.startsWith("/") ? clean : `/${clean}`).slice(0, ROUTE_MAX);
}

const FRAME = /([\w.~-]+\.js)(?:\?[^:\s)]*)?:(\d+):(\d+)/g;
export function errorFrames(stack: string | null | undefined): string[] {
  return [...(stack ?? "").matchAll(FRAME)].slice(0, 3).map((m) => `${m[1]}:${m[2]}:${m[3]}`);
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
const count = (value: unknown, max: number): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), max) : undefined;

/** Lo que el servidor acepta: campos conocidos y vueltos a limpiar aquí, venga lo que venga. */
export function parseScreenErrorReport(body: unknown): ScreenErrorReport | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  const kind = SCREEN_ERROR_KINDS.find((k) => k === input.kind);
  const route = text(input.route);
  if (!kind || !route) return null;
  const message = text(input.message);
  const digest = text(input.digest);
  const connection = text(input.connection);
  const attempt = count(input.attempt, 99);
  const openForS = count(input.openForS, 30 * 86_400);
  const at = Array.isArray(input.at) ? errorFrames(input.at.filter((f) => typeof f === "string").join("\n").slice(0, 1_000)) : [];
  return {
    kind,
    route: safeRoute(route),
    ...(message ? { message: safeErrorMessage(message) } : {}),
    ...(digest && /^[\w@:;,.-]{1,80}$/.test(digest) ? { digest } : {}),
    ...(at.length ? { at } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
    ...(typeof input.online === "boolean" ? { online: input.online } : {}),
    ...(connection && /^[a-z0-9-]{1,12}$/i.test(connection) ? { connection } : {}),
    ...(openForS !== undefined ? { openForS } : {}),
  };
}

// Lo que no se pudo enviar porque no había conexión: sale cuando vuelve. En la pestaña, no en el disco.
const PENDING_MAX = 5;
let pending: ScreenErrorReport[] = [];
let sending = false;

/** Envía lo guardado. Si vuelve a fallar se queda para la próxima. */
export async function flushScreenErrors(post: typeof fetch = fetch): Promise<void> {
  if (sending || !pending.length) return;
  sending = true;
  try {
    while (pending.length) {
      const res = await post("/api/screen-error", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(pending[0]),
        credentials: "same-origin",
        keepalive: true,
      });
      // Con cualquier respuesta se da por entregado, salvo que el servidor esté caído.
      if (res.status >= 500) return;
      pending.shift();
    }
  } catch {
    // Sin conexión: queda guardado.
  } finally {
    sending = false;
  }
}

/** Anota una falla de pantalla y la envía. Nunca lanza: esto corre dentro de la pantalla de error. */
export function reportScreenError(error: unknown, attempt: number, post?: typeof fetch): void {
  try {
    const { message, digest, stack } = (error && typeof error === "object" ? error : {}) as Error & { digest?: string };
    const connection = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType;
    const at = errorFrames(stack);
    pending = [...pending, {
      kind: screenErrorKind(error),
      route: safeRoute(window.location.pathname),
      ...(message ? { message: safeErrorMessage(message) } : {}),
      ...(digest ? { digest } : {}),
      ...(at.length ? { at } : {}),
      attempt,
      online: navigator.onLine,
      ...(connection ? { connection } : {}),
      openForS: Math.round(performance.now() / 1_000),
    }].slice(-PENDING_MAX);
    void flushScreenErrors(post);
  } catch {
    // Nada: el aviso a la persona importa más que el registro.
  }
}
