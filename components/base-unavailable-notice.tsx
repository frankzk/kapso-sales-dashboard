"use client";

// Lo que ve la persona cuando la base no respondió al leer su acceso (30-12-2026). Antes esa falla se tomaba como
// «sin permisos»: el menú se vaciaba y las pantallas decían «Acceso restringido». Ahora se dice qué pasa, que nadie
// le quitó nada, y se reintenta solo (lib/base-unavailable.ts).
//
// Aquí vive también el aviso de una conexión cortada (01-01-2027, lib/screen-error.ts).
import { startTransition, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { opsButtonClass } from "@/components/ops-styles";
import { IconAlert, IconRepeat } from "@/components/icons";
import { screenRetryDelayMs } from "@/lib/base-unavailable";
import { connectionRetryDelayMs, flushScreenErrors, reportScreenError, screenErrorKind, type ScreenErrorKind } from "@/lib/screen-error";

// Los intentos seguidos de esta pestaña. Vive fuera del componente: si el reintento vuelve a fallar, Next monta el
// aviso de nuevo y la cuenta no puede empezar de cero.
let tries = 0;
let lastTryAt = 0;
const FORGET_TRIES_MS = 3 * 60_000;

/** El aviso con su reintento. `onRetry` vuelve a pedir la pantalla sin recargar la pestaña. */
export function BaseUnavailableNotice({ onRetry, fullPage = false }: { onRetry: () => void; fullPage?: boolean }) {
  const retryRef = useRef(onRetry);
  useEffect(() => { retryRef.current = onRetry; }, [onRetry]);
  const [round, setRound] = useState(0);
  const [asking, setAsking] = useState(false);

  const retry = () => {
    tries += 1;
    lastTryAt = Date.now();
    setAsking(true);
    setRound((n) => n + 1);
    retryRef.current();
  };

  useEffect(() => {
    if (Date.now() - lastTryAt > FORGET_TRIES_MS) tries = 0;
    let timer = 0;
    // Con la pestaña oculta no se insiste: se pide al volver a ella.
    const arm = () => { timer = window.setTimeout(() => { if (document.visibilityState === "visible") retry(); }, screenRetryDelayMs(tries)); };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      window.clearTimeout(timer);
      arm();
    };
    arm();
    document.addEventListener("visibilitychange", onVisible);
    const quiet = window.setTimeout(() => setAsking(false), 4_000);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(quiet);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [round]);

  return (
    <ScreenNotice
      fullPage={fullPage}
      title="No pudimos leer tus permisos"
      action={
        <button type="button" onClick={retry} disabled={asking} className={opsButtonClass("secondary", "md")}>
          <IconRepeat aria-hidden />
          {asking ? "Reintentando…" : "Reintentar ahora"}
        </button>
      }
    >
      La base de datos no respondió. Tu acceso sigue igual: Kapta lo vuelve a intentar solo en unos segundos.
    </ScreenNotice>
  );
}

/** El mismo aviso, para el layout del panel: vuelve a pedir la página entera, menú incluido. */
export function BaseUnavailableScreen() {
  const router = useRouter();
  return <BaseUnavailableNotice fullPage onRetry={() => startTransition(() => router.refresh())} />;
}

// ── Se cortó la conexión ─────────────────────────────────────────────────────

// Los intentos seguidos de esta pestaña, fuera del componente por lo mismo que los de arriba.
let cuts = 0;
let lastCutRetryAt = 0;
const cutListeners = new Set<() => void>();
function setCuts(next: number) {
  if (next === cuts) return;
  cuts = next;
  cutListeners.forEach((notify) => notify());
}
function subscribeCuts(notify: () => void) {
  cutListeners.add(notify);
  return () => { cutListeners.delete(notify); };
}
function subscribeOnline(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}
/** Una pantalla pesada tarda en bajar: mientras se espera su respuesta no se pide otra vez. */
const ANSWER_WAIT_MS = 30_000;

/**
 * La pantalla se cortó a medio bajar: no falló nada en Kapta. Se pide sola otra vez, sin recargar la pestaña (recargar
 * colgaría una llamada en curso). Sin internet espera a que vuelva; tras varios intentos seguidos deja de insistir.
 */
function ConnectionCutNotice({ error, onRetry, fullPage }: { error: unknown; onRetry: () => void; fullPage: boolean }) {
  const retryRef = useRef(onRetry);
  useEffect(() => { retryRef.current = onRetry; }, [onRetry]);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const attempt = useSyncExternalStore(subscribeCuts, () => cuts, () => 0);
  // La falla por la que se está esperando respuesta: si el intento vuelve a fallar, Next entrega otra distinta.
  const [asked, setAsked] = useState<unknown>(null);
  const asking = asked === error;

  const retry = () => {
    lastCutRetryAt = Date.now();
    setCuts(cuts + 1);
    setAsked(error);
    retryRef.current();
  };
  const autoRetry = useRef(retry);
  useEffect(() => { autoRetry.current = retry; });

  // Volvió el internet: la cuenta empieza de cero.
  useEffect(() => {
    const back = () => { setCuts(0); void flushScreenErrors(); };
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, []);

  useEffect(() => {
    if (Date.now() - lastCutRetryAt > FORGET_TRIES_MS) setCuts(0);
    const delay = asking ? ANSWER_WAIT_MS : connectionRetryDelayMs(cuts);
    if (!online || delay === null) return;
    let timer = 0;
    // Con la pestaña oculta no se insiste: se pide al volver a ella.
    const arm = () => { timer = window.setTimeout(() => { if (document.visibilityState === "visible") autoRetry.current(); }, delay); };
    const onVisible = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "visible") arm();
    };
    arm();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [error, asking, online, attempt]);

  const gaveUp = !asking && connectionRetryDelayMs(attempt) === null;
  return (
    <ScreenNotice
      fullPage={fullPage}
      title="Se cortó la conexión"
      action={
        <button type="button" onClick={retry} disabled={asking && online} className={opsButtonClass("secondary", "md")}>
          <IconRepeat aria-hidden />
          {asking && online ? "Reintentando…" : "Reintentar ahora"}
        </button>
      }
    >
      {!online
        ? "Tu equipo está sin internet. Cuando vuelva, esta pantalla se pide sola."
        : gaveUp
          ? "Esta pantalla sigue sin terminar de bajar. Revisa tu internet y vuelve a intentarlo."
          : "Esta pantalla no terminó de bajar. Kapta la vuelve a pedir sola en unos segundos."}
    </ScreenNotice>
  );
}

// Una falla se registra una sola vez, aunque React monte el aviso de nuevo.
const reported = new WeakSet<object>();

/** Deja la falla en los registros. La de la base no: esa ya la avisa el servidor. Devuelve qué tipo de falla es. */
export function useScreenErrorReport(error: Error & { digest?: string }): ScreenErrorKind {
  const kind = screenErrorKind(error);
  useEffect(() => {
    if (kind === "base" || reported.has(error)) return;
    reported.add(error);
    reportScreenError(error, cuts);
  }, [error, kind]);
  // Al irse el aviso la pantalla ya cargó: hay conexión para enviar lo que quedó guardado.
  useEffect(() => () => { void flushScreenErrors(); }, []);
  return kind;
}

/**
 * `error.tsx` del panel y de /reparto. Si la base no respondió, el aviso de arriba; si se cortó la conexión, el suyo;
 * si no, «no cargó» y recargar.
 */
export function ScreenError({ error, retry, fullPage = false }: { error: Error & { digest?: string }; retry: () => void; fullPage?: boolean }) {
  const kind = useScreenErrorReport(error);
  if (kind === "base") return <BaseUnavailableNotice onRetry={retry} fullPage={fullPage} />;
  if (kind === "conexion") return <ConnectionCutNotice error={error} onRetry={retry} fullPage={fullPage} />;
  return (
    <ScreenNotice
      fullPage={fullPage}
      title="Esta pantalla no cargó"
      action={
        <button type="button" onClick={() => window.location.reload()} className={opsButtonClass("secondary", "md")}>
          <IconRepeat aria-hidden />
          Recargar
        </button>
      }
    >
      Recárgala para volver a intentarlo.
      {error.digest ? <> Si sigue igual, pasa este código a quien administra Kapta: <span className="font-mono text-ink-900">{error.digest}</span>.</> : null}
    </ScreenNotice>
  );
}

function ScreenNotice({ title, children, action, fullPage }: { title: string; children: React.ReactNode; action: React.ReactNode; fullPage: boolean }) {
  return (
    <div className={fullPage ? "grid min-h-dvh place-items-center bg-wash p-4" : "grid min-h-[50vh] place-items-center p-4"}>
      <div role="status" className="w-full max-w-md rounded-lg bg-white p-6 text-center shadow-control ring-1 ring-inset ring-line">
        <IconAlert aria-hidden className="mx-auto size-6 text-warn-fg" />
        <h1 className="mt-3 text-lg font-semibold text-ink-900">{title}</h1>
        <p className="mt-1.5 text-sm leading-5 text-ink-600">{children}</p>
        <div className="mt-4 flex justify-center">{action}</div>
      </div>
    </div>
  );
}
