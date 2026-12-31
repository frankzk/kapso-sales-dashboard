// Una copia corta común a todos los servidores (31-12-2026, docs/plan/rendimiento-carga.md). Lo que no puede pasar:
// enseñar lo de otras tiendas, guardar un fallo o dejar a quien acaba de guardar con la lista de antes.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { sharedCopy, type CopyStore } from "@/lib/shared-copy";

const TTL = 15_000;
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

/** La caché de Vercel, con sus fallos. */
function fakeStore() {
  const saved = new Map<string, unknown>();
  const store: CopyStore & { saved: typeof saved } = {
    saved,
    get: vi.fn(async (key: string) => saved.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => { saved.set(key, structuredClone(value)); }),
  };
  return store;
}

/** Dos servidores que comparten la misma caché y el mismo reloj. */
function twoServers(store: CopyStore | null, options: { keep?: (value: unknown) => boolean } = {}) {
  const clock = { now: 1_000_000 };
  const make = () => sharedCopy<Record<string, unknown>>({ name: "prueba", ttlMs: TTL, store: () => store, now: () => clock.now, ...options });
  return { clock, a: make(), b: make() };
}

afterEach(() => vi.unstubAllEnvs());

describe("la copia compartida", () => {
  it("quien llega a la vez espera la misma lectura, y otro servidor la aprovecha", async () => {
    const { a, b, clock } = twoServers(fakeStore());
    const load = vi.fn(async () => ({ filas: [1, 2, 3], nota: "ñandú" }));
    const [one, two] = await Promise.all([a.read("k", load), a.read("k", load)]);
    expect([one.from, two.from]).toEqual(["base", "copia"]);
    await flush();
    clock.now += 5_000;
    const other = await b.read("k", load);
    expect(other).toEqual({ value: { filas: [1, 2, 3], nota: "ñandú" }, from: "copia", ageMs: 5_000 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("dura lo prometido contado desde que EMPEZÓ la lectura, también al pasar de un servidor a otro", async () => {
    const { a, b, clock } = twoServers(fakeStore());
    const load = vi.fn(async () => ({ n: load.mock.calls.length }));
    await a.read("k", load);
    await flush();
    clock.now += 10_000;
    await b.read("k", load);
    clock.now += 4_999;
    expect((await b.read("k", load)).ageMs).toBe(14_999);
    clock.now += 1;
    expect((await b.read("k", load)).from).toBe("base");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("quien acaba de guardar lee de la base, y los demás reciben esa lectura", async () => {
    const { a, b, clock } = twoServers(fakeStore());
    let state = "antes";
    const load = async () => ({ state });
    await a.read("k", load);
    await b.read("k", load);
    await flush();
    state = "después";
    clock.now += 1_000;
    expect((await a.read("k", load, { fresh: true })).value).toEqual({ state: "después" });
    await flush();
    expect((await a.read("k", load)).value).toEqual({ state: "después" });
    b.clear(); // un servidor recién arrancado
    expect(await b.read("k", load)).toMatchObject({ value: { state: "después" }, from: "copia" });
  });

  it("guardar no espera una lectura que empezó antes, y esa lectura vieja no pisa la nueva", async () => {
    const store = fakeStore();
    const { a } = twoServers(store);
    let finishOld: (value: Record<string, unknown>) => void = () => {};
    const old = a.read("k", () => new Promise((resolve) => { finishOld = resolve; }));
    await flush();
    expect((await a.read("k", async () => ({ state: "después" }), { fresh: true })).value).toEqual({ state: "después" });
    finishOld({ state: "antes" });
    expect((await old).value).toEqual({ state: "antes" });
    await flush();
    expect((await a.read("k", async () => ({ state: "otra" }))).value).toEqual({ state: "después" });
    expect(store.set).toHaveBeenCalledTimes(1);
  });

  it("cada grupo de tiendas y cada publicación tienen la suya; dos claves que choquen en la caché no se mezclan", async () => {
    // Una caché que confunde todas las claves: es lo peor que puede hacer un resumen corto de la clave.
    let only: unknown = null;
    const clash: CopyStore = { get: async () => only, set: async (_key, value) => { only = value; } };
    const { a, b } = twoServers(clash);
    await a.read("tienda-1", async () => ({ de: "tienda-1" }));
    await flush();
    expect((await b.read("tienda-2", async () => ({ de: "tienda-2" }))).value).toEqual({ de: "tienda-2" });
    const store = fakeStore();
    const next = twoServers(store);
    await next.a.read("k", async () => ({ v: 1 }));
    await flush();
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_nueva");
    expect((await next.b.read("k", async () => ({ v: 2 }))).value).toEqual({ v: 2 });
  });

  it("un fallo no se guarda: cada uno ve el suyo y el siguiente vuelve a leer", async () => {
    const { a } = twoServers(fakeStore());
    await expect(a.read("k", async () => { throw new Error("base caída"); })).rejects.toThrow("base caída");
    expect((await a.read("k", async () => ({ ok: true }))).from).toBe("base");
  });

  it("un valor incompleto se enseña, pero no se guarda", async () => {
    const store = fakeStore();
    const { a, b } = twoServers(store, { keep: (value) => (value as { completo: boolean }).completo });
    expect((await a.read("k", async () => ({ completo: false }))).value).toEqual({ completo: false });
    await flush();
    expect(store.set).not.toHaveBeenCalled();
    expect((await a.read("k", async () => ({ completo: true }))).from).toBe("base");
    await flush();
    expect((await b.read("k", async () => ({ completo: true }))).from).toBe("copia");
  });

  it.each([
    ["no existe", null],
    ["falla", { get: async () => { throw new Error("x"); }, set: async () => { throw new Error("x"); } }],
    ["no contesta", { get: () => new Promise<never>(() => {}), set: () => new Promise<never>(() => {}) }],
    ["devuelve basura", { get: async () => ({ key: "x", gz: "%%%" }), set: async () => {} }],
  ])("si la caché %s, se lee de la base", async (_name, store) => {
    const { a } = twoServers(store as CopyStore | null);
    expect(await a.read("k", async () => ({ ok: true }))).toMatchObject({ value: { ok: true }, from: "base" });
    await flush();
  });
});
