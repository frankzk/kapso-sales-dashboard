import { describe, expect, it } from "vitest";
import { friendlyAuthError, planMagicLink } from "@/lib/auth-login";
import { RIDER_EMAIL_DOMAIN } from "@/lib/rider-auth";

describe("planMagicLink", () => {
  it("al iniciar sesión nunca crea una cuenta", () => {
    expect(planMagicLink("ana@gmail.com", "login")).toEqual({
      ok: true,
      email: "ana@gmail.com",
      shouldCreateUser: false,
    });
  });

  it("al crear cuenta sí la crea", () => {
    expect(planMagicLink("ana@gmail.com", "signup")).toMatchObject({ ok: true, shouldCreateUser: true });
  });

  it("limpia espacios y mayúsculas", () => {
    expect(planMagicLink("  Ana@Gmail.com ", "login")).toMatchObject({ ok: true, email: "ana@gmail.com" });
  });

  it.each(["", "ana", "ana@", "ana@gmail", "ana @gmail.com", "@gmail.com"])("no manda nada a «%s»", (raw) => {
    expect(planMagicLink(raw, "login").ok).toBe(false);
  });

  it("no manda nada al correo interno de un motorizado y dice por dónde entra", () => {
    for (const mode of ["login", "signup"] as const) {
      const plan = planMagicLink(`Roy@${RIDER_EMAIL_DOMAIN}`, mode);
      expect(plan.ok).toBe(false);
      if (!plan.ok) expect(plan.error).toContain("usuario y contraseña");
    }
  });
});

describe("friendlyAuthError", () => {
  it("un correo sin cuenta se explica sin mandar a crear otra", () => {
    const msg = friendlyAuthError("Signups not allowed for otp", "login");
    expect(msg).toContain("No encontramos una cuenta con ese correo");
    expect(msg).not.toContain("Crear cuenta");
  });

  it("el registro cerrado conserva sus mensajes", () => {
    expect(friendlyAuthError("Signups not allowed for this instance", "login")).toContain("todavía no está habilitada");
    expect(friendlyAuthError("Signups not allowed for this instance", "signup")).toContain("temporalmente cerrado");
  });

  it("si Supabase no puede mandar el correo, ofrece Google", () => {
    expect(friendlyAuthError("Error sending magic link email", "login")).toContain("Entra con Google");
    expect(friendlyAuthError('Email address "ana@x.com" not authorized', "login")).toContain("Entra con Google");
  });

  it("muchos intentos", () => {
    expect(friendlyAuthError("email rate limit exceeded", "login")).toContain("Demasiados intentos");
    expect(
      friendlyAuthError("For security purposes, you can only request this after 42 seconds.", "login"),
    ).toContain("Demasiados intentos");
  });

  it("sin conexión, en los tres textos que usan los navegadores", () => {
    for (const raw of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
      expect(friendlyAuthError(raw, "login")).toContain("Revisa tu internet");
    }
  });

  it("lo desconocido pasa tal cual", () => {
    expect(friendlyAuthError("algo raro", "login")).toBe("algo raro");
  });
});
