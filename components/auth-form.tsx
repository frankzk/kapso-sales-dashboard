"use client";

import Link from "next/link";
import { useState } from "react";
import { friendlyAuthError, planMagicLink, type AuthMode } from "@/lib/auth-login";
import { friendlyPasswordError, riderUsernameToEmail } from "@/lib/rider-auth";
import { createBrowserSupabase } from "@/lib/supabase-browser";

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"
      />
      <path
        fill="#FBBC05"
        d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.997 8.997 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"
      />
    </svg>
  );
}

const COPY = {
  login: {
    google: "Continuar con Google",
    googleHint: "Recomendado — entras al instante con tu Gmail.",
    emailOpen: "Entrar con un enlace por correo",
    emailHint: "Solo si no usas Google. Te mandamos un enlace al correo con el que te agregaron.",
    submit: "Enviarme el enlace",
    submitting: "Enviando…",
    crossPrompt: "¿Primera vez?",
    crossCta: "Crea tu cuenta",
    crossHref: "/signup",
  },
  signup: {
    google: "Crear cuenta con Google",
    googleHint: "Lo más rápido — tu cuenta queda lista al instante.",
    emailOpen: "Crear cuenta con otro correo",
    emailHint: "Solo si no usas Google. Te mandamos un enlace para confirmar tu correo.",
    submit: "Crear cuenta por correo",
    submitting: "Enviando…",
    crossPrompt: "¿Ya tienes cuenta?",
    crossCta: "Inicia sesión",
    crossHref: "/login",
  },
} as const;

const PANEL = "space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3";
const FIELD =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100";
const SUBMIT =
  "w-full rounded-lg bg-slate-800 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-slate-900 disabled:opacity-60";

function ErrorNote({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      className={`rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700 ${className}`}
      role="alert"
    >
      {children}
    </div>
  );
}

function AltDoorButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="block min-h-11 w-full text-center text-sm text-slate-600 underline underline-offset-2 hover:text-slate-800"
    >
      {children}
    </button>
  );
}

/** Las otras puertas, cerradas hasta que alguien las pide. */
type AltDoor = "correo" | "clave";

/** Ingreso compartido por «Iniciar sesión» y «Crear cuenta». Google va primero:
 *  es como entra casi todo el equipo y no depende de que llegue un correo. El
 *  enlace por correo es la segunda opción y solo «Crear cuenta» crea usuarios
 *  (`planMagicLink`). */
export function AuthForm({ mode }: { mode: AuthMode }) {
  const c = COPY[mode];
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [door, setDoor] = useState<AltDoor | null>(null);
  // Tercera puerta, discreta: usuario y contraseña. La usan los motorizados,
  // que no siempre tienen correo (docs/runbooks/motorizados-acceso.md). El
  // usuario corto «roy» se convierte en roy@motorizados.kapta.local; un correo
  // real con contraseña también vale.
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  async function signInWithGoogle() {
    setErr(null);
    const supabase = createBrowserSupabase();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${origin}/auth/callback` },
    });
    if (error) setErr(friendlyAuthError(error.message, mode));
  }

  function openDoor(next: AltDoor | null) {
    setDoor(next);
    setErr(null);
    setPwErr(null);
    setSent(false);
  }

  async function sendMagicLink(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const plan = planMagicLink(email, mode);
    if (!plan.ok) {
      setErr(plan.error);
      return;
    }
    setBusy(true);
    const supabase = createBrowserSupabase();
    const { error } = await supabase.auth.signInWithOtp({
      email: plan.email,
      options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: plan.shouldCreateUser },
    });
    setBusy(false);
    if (error) setErr(friendlyAuthError(error.message, mode));
    else setSent(true);
  }

  async function signInWithPassword(e: React.FormEvent) {
    e.preventDefault();
    setPwErr(null);
    const email = riderUsernameToEmail(username);
    if (!email) {
      setPwErr("Escribe tu usuario tal como te lo dieron (por ejemplo «roy»), sin espacios.");
      return;
    }
    setPwBusy(true);
    const supabase = createBrowserSupabase();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setPwBusy(false);
      setPwErr(friendlyPasswordError(error.message));
      return;
    }
    // Navegación completa para que el proxy vea la cookie recién puesta: a un
    // motorizado lo manda a /reparto; a cualquier otro, al panel.
    window.location.assign("/dashboard");
  }

  return (
    <>
      <button
        onClick={signInWithGoogle}
        className="mt-6 flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
      >
        <GoogleIcon />
        {c.google}
      </button>
      <p className="mt-2 text-center text-xs text-slate-400">{c.googleHint}</p>

      {err && (door !== "correo" || sent) && <ErrorNote className="mt-4">{err}</ErrorNote>}

      {door === null && (
        <div className="mt-6 border-t border-slate-200 pt-3">
          <AltDoorButton onClick={() => openDoor("correo")}>{c.emailOpen}</AltDoorButton>
          {mode === "login" && (
            <AltDoorButton onClick={() => openDoor("clave")}>Entrar con usuario y contraseña</AltDoorButton>
          )}
        </div>
      )}

      {door === "correo" && (
        <div className="mt-6">
          {sent ? (
            <div className="rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-700" role="status">
              <p>
                Te enviamos un enlace a <strong>{email.trim()}</strong>. Revisa tu correo (y la carpeta de
                spam).
              </p>
              <button
                type="button"
                onClick={() => {
                  setSent(false);
                  setErr(null);
                }}
                className="mt-2 text-xs font-medium text-brand-700 underline"
              >
                ¿No te llegó? Prueba de nuevo o usa Google
              </button>
            </div>
          ) : (
            <form onSubmit={sendMagicLink} className={PANEL} aria-label={c.emailOpen}>
              <p className="text-xs text-slate-500">{c.emailHint}</p>
              <input
                type="email"
                required
                autoFocus
                autoComplete="email"
                placeholder="tu@correo.com"
                aria-label="Correo"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={FIELD}
              />
              <button type="submit" disabled={busy} className={SUBMIT}>
                {busy ? c.submitting : c.submit}
              </button>
              {err && <ErrorNote>{err}</ErrorNote>}
              <AltDoorButton onClick={() => openDoor(null)}>Volver</AltDoorButton>
            </form>
          )}
        </div>
      )}

      {door === "clave" && (
        <form onSubmit={signInWithPassword} className={`mt-6 ${PANEL}`} aria-label="Entrar con usuario y contraseña">
          <p className="text-xs text-slate-500">
            Para motorizados: el usuario y la contraseña que te dio el coordinador.
          </p>
          <input
            type="text"
            required
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Usuario"
            aria-label="Usuario"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className={FIELD}
          />
          <input
            type="password"
            required
            autoComplete="current-password"
            placeholder="Contraseña"
            aria-label="Contraseña"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={FIELD}
          />
          <button type="submit" disabled={pwBusy} className={SUBMIT}>
            {pwBusy ? "Entrando…" : "Entrar"}
          </button>
          {pwErr && <ErrorNote>{pwErr}</ErrorNote>}
          <AltDoorButton onClick={() => openDoor(null)}>Volver</AltDoorButton>
        </form>
      )}

      <p className="mt-5 text-center text-xs text-slate-500">
        {c.crossPrompt}{" "}
        <Link href={c.crossHref} className="font-medium text-brand-700 underline">
          {c.crossCta}
        </Link>
      </p>
    </>
  );
}
