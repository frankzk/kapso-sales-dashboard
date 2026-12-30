"use client";

// Lo que ve la persona cuando la base no respondió al leer su acceso (30-12-2026). Antes esa falla se tomaba como
// «sin permisos»: el menú se vaciaba y las pantallas decían «Acceso restringido». Ahora se dice qué pasa, que nadie
// le quitó nada, y se reintenta solo (lib/base-unavailable.ts).
import { startTransition, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { opsButtonClass } from "@/components/ops-styles";
import { IconAlert, IconRepeat } from "@/components/icons";
import { isBaseUnavailable, screenRetryDelayMs } from "@/lib/base-unavailable";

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

/** `error.tsx` del panel y de /reparto: el aviso de arriba si la base no respondió; si no, «no cargó» y recargar. */
export function ScreenError({ error, retry, fullPage = false }: { error: Error & { digest?: string }; retry: () => void; fullPage?: boolean }) {
  if (isBaseUnavailable(error)) return <BaseUnavailableNotice onRetry={retry} fullPage={fullPage} />;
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
