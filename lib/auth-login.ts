// Ingreso a Kapta con Google o con un enlace por correo. Puro y testeado
// (test/auth-login.test.ts); lo usa components/auth-form.tsx.
//
// POR QUÉ SE CUIDA CADA CORREO. Los enlaces los manda el servicio de correo de
// Supabase, que mide los rebotes sobre muy pocos envíos: el 29-12-2026 avisó
// que podía cortarlo. Por eso el enlace es la segunda opción, no sale hacia
// direcciones que no reciben nada, y en «Iniciar sesión» no sale hacia un
// correo sin cuenta (antes, un correo mal escrito creaba una cuenta nueva y le
// mandaba un mensaje).

import { isRiderInternalEmail } from "@/lib/rider-auth";

export type AuthMode = "login" | "signup";

export type MagicLinkPlan =
  | { ok: true; email: string; shouldCreateUser: boolean }
  | { ok: false; error: string };

/**
 * Decide si se pide el enlace y cómo. Solo «Crear cuenta» crea usuarios: en
 * «Iniciar sesión» Supabase responde con error si el correo no tiene cuenta.
 */
export function planMagicLink(raw: string, mode: AuthMode): MagicLinkPlan {
  const email = raw.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Escribe tu correo completo, por ejemplo ana@gmail.com." };
  }
  if (isRiderInternalEmail(email)) {
    return {
      ok: false,
      error: "Ese usuario no recibe correos. Entra con «Entrar con usuario y contraseña».",
    };
  }
  return { ok: true, email, shouldCreateUser: mode === "signup" };
}

/** Errores de Supabase Auth dichos en castellano y con el siguiente paso. */
export function friendlyAuthError(message: string, mode: AuthMode): string {
  const m = message.toLowerCase();
  // `shouldCreateUser: false` y el correo no existe: «Signups not allowed for otp».
  if (mode === "login" && m.includes("signups not allowed for otp")) {
    return "No encontramos una cuenta con ese correo. Revisa que esté bien escrito, entra con Google o pídele al administrador que te agregue.";
  }
  if (m.includes("signups not allowed") || m.includes("signup is disabled")) {
    return mode === "signup"
      ? "El registro está temporalmente cerrado. Escríbele al administrador para que lo habilite."
      : "Tu cuenta todavía no está habilitada. Si eres dueño de una tienda nueva, usa «Crear cuenta».";
  }
  if (m.includes("rate limit") || m.includes("for security purposes")) {
    return "Demasiados intentos por ahora. Espera unos minutos o entra con Google (no necesita correo).";
  }
  if (m.includes("error sending") || m.includes("not authorized")) {
    return "No pudimos mandar el correo. Entra con Google usando ese mismo correo o avisa al administrador.";
  }
  if (m.includes("failed to fetch") || m.includes("load failed") || m.includes("networkerror")) {
    return "No pudimos conectar. Revisa tu internet y vuelve a intentar.";
  }
  if (m.includes("redirect") && m.includes("mismatch")) {
    return "El acceso con Google todavía no está configurado del todo. Avisa al administrador.";
  }
  return message;
}
