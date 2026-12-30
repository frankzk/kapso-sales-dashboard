// La memoria compartida (30-12-2026, lib/ttl-cache.ts): lo mismo pedido a la vez es UNA lectura, y nada se recuerda de más.
import { describe, expect, it, vi } from "vitest";
import { sharedCache } from "@/lib/ttl-cache";

describe("sharedCache", () => {
  it("los que piden a la vez esperan la misma lectura", async () => {
    const cache = sharedCache<number>({ ttlMs: 1_000 });
    let finish!: (n: number) => void;
    const load = vi.fn(() => new Promise<number>((resolve) => { finish = resolve; }));
    const both = Promise.all([cache.get("a", load, 0), cache.get("a", load, 5_000)]);
    finish(7);
    expect(await both).toEqual([7, 7]);
    expect(load).toHaveBeenCalledOnce();
  });

  it("vence contando desde que empezó a leer, y cada clave va aparte", async () => {
    const cache = sharedCache<string>({ ttlMs: 1_000 });
    const load = vi.fn(async () => `v${load.mock.calls.length}`);
    expect(await cache.get("a", load, 0)).toBe("v1");
    expect(await cache.get("a", load, 999)).toBe("v1");
    expect(await cache.get("b", load, 999)).toBe("v2");
    expect(await cache.get("a", load, 1_000)).toBe("v3");
  });

  it("un fallo no se recuerda, y lo que `keep` rechaza tampoco", async () => {
    const cache = sharedCache<string | null>({ ttlMs: 1_000, keep: (value) => value !== null });
    await expect(cache.get("a", async () => { throw new Error("caída"); }, 0)).rejects.toThrow("caída");
    expect(await cache.get("a", async () => null, 1)).toBeNull();
    expect(await cache.get("a", async () => "sí", 2)).toBe("sí");
    expect(await cache.get("a", async () => "otra", 3)).toBe("sí");
    cache.drop("a");
    expect(await cache.get("a", async () => "otra", 4)).toBe("otra");
  });

  it("una lectura que nunca vuelve no bloquea a los demás para siempre", async () => {
    const cache = sharedCache<string>({ ttlMs: 1_000 });
    void cache.get("a", () => new Promise<string>(() => {}), 0);
    expect(await cache.get("a", async () => "nueva", 30_000)).toBe("nueva");
  });

  it("no crece sin límite: salen primero las más viejas", async () => {
    const cache = sharedCache<string>({ ttlMs: 60_000, maxEntries: 2 });
    for (const key of ["a", "b", "c"]) await cache.get(key, async () => key, 0);
    const again = vi.fn(async () => "releída");
    expect(await cache.get("c", again, 1)).toBe("c");
    expect(await cache.get("a", again, 1)).toBe("releída");
    expect(again).toHaveBeenCalledOnce();
  });
});
