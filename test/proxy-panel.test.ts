// El guardia del panel (proxy.ts, 30-12-2026): no repite la lectura del rol en cada enlace y, si Auth no responde, no
// manda al ingreso a quien tiene su sesión abierta.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  claims: null as unknown,
  roles: [] as { role: string }[] | null,
  reads: 0,
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getClaims: async () => st.claims },
    from: () => ({ select: async () => { st.reads += 1; return { data: st.roles, error: st.roles ? null : { message: "x" } }; } }),
  }),
}));

import { proxy } from "@/proxy";
import { PANEL_ROLE_TTL_MS, forgetPanelUsers, isKnownPanelUser, sendToReparto } from "@/lib/panel-role-memory";

const go = (path: string) => proxy(new NextRequest(`https://kapta.test${path}`));
const session = (sub: string) => ({ data: { claims: { sub } }, error: null });

beforeEach(() => {
  forgetPanelUsers();
  st.reads = 0;
  st.roles = [{ role: "vendedora" }];
  st.claims = session("ana");
});

describe("el rol no se vuelve a leer en cada enlace", () => {
  it("a quien usa el panel se le lee una vez", async () => {
    for (const path of ["/dashboard", "/dashboard/leads", "/dashboard/pedidos"]) {
      expect((await go(path)).headers.get("location")).toBeNull();
    }
    expect(st.reads).toBe(1);
  });

  it("lo de una persona no vale para otra", async () => {
    await go("/dashboard");
    st.claims = session("beto");
    st.roles = [{ role: "motorizado" }];
    expect((await go("/dashboard")).headers.get("location")).toBe("https://kapta.test/reparto");
  });

  it("al motorizado se le pregunta siempre, y va a su ruta", async () => {
    st.roles = [{ role: "motorizado" }, { role: "motorizado" }];
    await go("/dashboard");
    await go("/dashboard/leads");
    expect(st.reads).toBe(2);
  });

  it("una lectura que falló no se recuerda ni saca a nadie", async () => {
    st.roles = null;
    expect((await go("/dashboard")).headers.get("location")).toBeNull();
    await go("/dashboard");
    expect(st.reads).toBe(2);
  });

  it("dura 10 minutos", () => {
    expect(sendToReparto("ana", ["admin", "motorizado"], 1_000)).toBe(false);
    expect(isKnownPanelUser("ana", 1_000 + PANEL_ROLE_TTL_MS - 1)).toBe(true);
    expect(isKnownPanelUser("ana", 1_000 + PANEL_ROLE_TTL_MS)).toBe(false);
    expect(sendToReparto("ana", ["motorizado"], 2_000)).toBe(true);
    expect(isKnownPanelUser("ana", 2_001)).toBe(false);
  });
});

describe("Auth no responde", () => {
  beforeEach(() => { st.claims = { data: null, error: { name: "AuthRetryableFetchError", status: 521 } }; });

  it("no manda al ingreso y tampoco deja pasar: avisa y se reintenta solo", async () => {
    const response = await go("/dashboard/leads");
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain('http-equiv="refresh"');
    expect(html).toContain("No pudimos comprobar tu sesión");
    expect(st.reads).toBe(0);
  });

  it("el ingreso sigue abriendo", async () => {
    expect((await go("/login")).status).toBe(200);
  });

  it("sin sesión de verdad, al ingreso como siempre", async () => {
    st.claims = { data: null, error: null };
    expect((await go("/dashboard/leads")).headers.get("location")).toBe("https://kapta.test/login?redirectedFrom=%2Fdashboard%2Fleads");
  });
});
