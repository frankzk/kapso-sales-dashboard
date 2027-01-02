// @vitest-environment happy-dom
//
// «Esta pantalla no cargó» cuando se corta la conexión (01-01-2027): se dice, se reintenta sola y queda registrado
// (lib/screen-error.ts y components/base-unavailable-notice.tsx).
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const claims = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ createServerSupabase: async () => ({ auth: { getClaims: claims } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import { POST } from "@/app/api/screen-error/route";
import { ScreenError } from "@/components/base-unavailable-notice";
import { BaseUnavailableError } from "@/lib/base-unavailable";
import { CONNECTION_MAX_TRIES, connectionRetryDelayMs, errorFrames, parseScreenErrorReport, safeErrorMessage, safeRoute, screenErrorKind } from "@/lib/screen-error";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const withDigest = (message: string, digest: string) => Object.assign(new Error(message), { digest });

describe("qué falló", () => {
  it.each(["network error", "Failed to fetch", "Load failed", "Connection closed.", "Error in input stream", "The network connection was lost.",
    "NetworkError when attempting to fetch resource."])("«%s» es un corte de conexión", (message) => {
    expect(screenErrorKind(new TypeError(message))).toBe("conexion");
  });

  it("un archivo de la página que no bajó no es un corte: pedirla otra vez no lo arregla", () => {
    expect(screenErrorKind(Object.assign(new Error("Loading chunk 12 failed."), { name: "ChunkLoadError" }))).toBe("archivo");
    expect(screenErrorKind(new Error("Failed to load chunk /_next/static/chunks/a1.js from module 7"))).toBe("archivo");
    expect(screenErrorKind(new TypeError("Failed to fetch dynamically imported module: https://x/y.js"))).toBe("archivo");
  });

  it("con código es del servidor, aunque hable de red; la base sigue con su aviso; lo demás es del código", () => {
    expect(screenErrorKind(withDigest("Failed to fetch", "1234"))).toBe("servidor");
    expect(screenErrorKind(new BaseUnavailableError("roles"))).toBe("base");
    expect(screenErrorKind(new TypeError("Cannot read properties of undefined (reading 'total')"))).toBe("codigo");
    expect(screenErrorKind(new Error("El pedido tiene un network error en la nota"))).toBe("codigo");
    expect(screenErrorKind(null)).toBe("codigo");
  });

  it("espera cada vez más y deja de insistir", () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => connectionRetryDelayMs(n, 0))).toEqual([2_000, 5_000, 12_000, 25_000, 45_000, null]);
    expect(connectionRetryDelayMs(0, 1)).toBe(2_800);
    expect(CONNECTION_MAX_TRIES).toBe(5);
  });
});

describe("el registro no lleva datos de nadie", () => {
  it("limpia el texto y la dirección", () => {
    expect(safeErrorMessage(`Unexpected token 'R', "Rosa Pérez 987654321" is not valid JSON`)).toBe(`Unexpected token 'R', "…" is not valid JSON`);
    expect(safeErrorMessage("falló rosa@correo.pe con +51 987 654 321 en https://kapta.test/x?tel=987654321")).toBe("falló <correo> con <número> en <enlace>");
    expect(safeErrorMessage(`quedó abierta "Rosa Pérez`)).toBe(`quedó abierta "…"`);
    expect(safeErrorMessage("x".repeat(500))).toHaveLength(160);
    expect(safeRoute("/dashboard/pedidos/8f3c2a10-aaaa-bbbb-cccc-1234567890ab?q=rosa#nota")).toBe("/dashboard/pedidos/:id");
    expect(safeRoute("/dashboard/repro-lima")).toBe("/dashboard/repro-lima");
    expect(safeRoute("/dashboard/Rosa%20P%C3%A9rez/987654321")).toBe("/dashboard/:id/:id");
    expect(errorFrames("TypeError: x\n at a (https://k.test/_next/static/chunks/0a-b.js?dpl=1:2:345)\n at b (https://k.test/_next/static/chunks/c.js:1:9)")).toEqual(["0a-b.js:2:345", "c.js:1:9"]);
  });

  it("el servidor vuelve a limpiar y descarta lo que no conoce", () => {
    expect(parseScreenErrorReport({ kind: "codigo", route: "/dashboard/x/123", message: 'llama a "Rosa" 987654321', at: ["a.js:1:2", "Rosa Pérez"], attempt: 1e9, online: true, connection: "4g", cliente: "Rosa", digest: "no válido «»" }))
      .toEqual({ kind: "codigo", route: "/dashboard/x/:id", message: 'llama a "…" <número>', at: ["a.js:1:2"], attempt: 99, online: true, connection: "4g" });
    for (const bad of [null, [], "x", { kind: "otro", route: "/" }, { kind: "codigo" }]) expect(parseScreenErrorReport(bad)).toBeNull();
  });

  const post = (body: string) => POST(new Request("https://kapso.test/api/screen-error", { method: "POST", body, headers: { "user-agent": "Mozilla/5.0 (iPhone)" } }));
  it("la ruta pide sesión y deja una línea", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    claims.mockResolvedValue({ data: { claims: null } });
    expect((await post(JSON.stringify({ kind: "conexion", route: "/dashboard" }))).status).toBe(401);
    expect(log).not.toHaveBeenCalled();
    claims.mockResolvedValue({ data: { claims: { sub: "persona-1" } } });
    expect((await post("{")).status).toBe(400);
    expect((await post("x".repeat(4_097))).status).toBe(413);
    expect((await post(JSON.stringify({ kind: "conexion", route: "/dashboard", message: "network error" }))).status).toBe(204);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]![1]);
    expect(log.mock.calls[0]![0]).toBe("[pantalla]");
    expect(JSON.parse(line)).toMatchObject({ kind: "conexion", route: "/dashboard", message: "network error", phone: true });
    expect(line).not.toContain("persona-1");
    log.mockRestore();
  });
});

describe("la pantalla", () => {
  let host: HTMLDivElement;
  let root: Root;
  const sent = vi.fn();
  let online = true;
  let clock = Date.now();

  beforeEach(() => {
    vi.useFakeTimers();
    // Cada prueba empieza pasado el rato en que se olvidan los intentos de la anterior.
    clock += 60 * 60_000;
    vi.setSystemTime(clock);
    vi.spyOn(Math, "random").mockReturnValue(0);
    online = true;
    vi.spyOn(window.navigator, "onLine", "get").mockImplementation(() => online);
    sent.mockReset().mockImplementation(async () => ({ status: 204 }));
    vi.stubGlobal("fetch", sent);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const show = (error: Error & { digest?: string }, retry: () => void) => act(async () => { root.render(createElement(ScreenError, { error, retry })); });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("dice que se cortó la conexión y la vuelve a pedir sola, sin encimar pedidos", async () => {
    const retry = vi.fn();
    await show(new TypeError("network error"), retry);
    expect(host.textContent).toContain("Se cortó la conexión");
    expect(host.textContent).toContain("Kapta la vuelve a pedir sola en unos segundos");
    await wait(1_900);
    expect(retry).not.toHaveBeenCalled();
    await wait(200);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Reintentando…");
    // Mientras espera la respuesta de una pantalla pesada no la pide otra vez.
    await wait(25_000);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("tras varios cortes seguidos deja de insistir y lo dice", async () => {
    const retry = vi.fn();
    for (let n = 0; n < CONNECTION_MAX_TRIES; n++) {
      await show(new TypeError("network error"), retry);
      await wait(connectionRetryDelayMs(n, 0)! + 10);
      expect(retry).toHaveBeenCalledTimes(n + 1);
    }
    await show(new TypeError("network error"), retry);
    expect(host.textContent).toContain("sigue sin terminar de bajar");
    await wait(120_000);
    expect(retry).toHaveBeenCalledTimes(CONNECTION_MAX_TRIES);
    await act(async () => { host.querySelector("button")!.click(); });
    expect(retry).toHaveBeenCalledTimes(CONNECTION_MAX_TRIES + 1);
  });

  it("sin internet no pide nada; al volver, sí, y envía lo que no pudo registrar", async () => {
    const retry = vi.fn();
    online = false;
    sent.mockRejectedValue(new TypeError("Failed to fetch"));
    await show(new TypeError("network error"), retry);
    expect(host.textContent).toContain("Tu equipo está sin internet");
    await wait(60_000);
    expect(retry).not.toHaveBeenCalled();
    sent.mockReset().mockImplementation(async () => ({ status: 204 }));
    online = true;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await wait(2_100);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]![0]).toBe("/api/screen-error");
    expect(JSON.parse(sent.mock.calls[0]![1].body)).toMatchObject({ kind: "conexion", message: "network error", attempt: 0, online: false });
  });

  it("lo que no es un corte sigue pidiendo recargar, no se pide solo y se registra una vez", async () => {
    const retry = vi.fn();
    const error = withDigest("An error occurred in the Server Components render.", "98765");
    await show(error, retry);
    await show(error, retry);
    expect(host.textContent).toContain("Esta pantalla no cargó");
    expect(host.textContent).toContain("98765");
    await wait(120_000);
    expect(retry).not.toHaveBeenCalled();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sent.mock.calls[0]![1].body)).toMatchObject({ kind: "servidor", digest: "98765" });
  });

  it("si fue la base, su aviso de siempre y sin registrarlo dos veces", async () => {
    await show(new BaseUnavailableError("roles"), () => undefined);
    expect(host.textContent).toContain("No pudimos leer tus permisos");
    expect(sent).not.toHaveBeenCalled();
  });

  it("Pagos usa el mismo aviso cuando la falla se arregla sola", () => {
    const page = readFileSync("app/dashboard/pagos/error.tsx", "utf8");
    expect(page).toContain('if (kind === "base" || kind === "conexion") return <ScreenError error={error} retry={unstable_retry} />;');
    expect(page).toContain("Ningún comprobante fue modificado");
  });
});
