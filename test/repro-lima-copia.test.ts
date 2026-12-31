// Repro Lima se lee una vez para todos y quien guarda ve su cambio en el acto (31-12-2026, MOM §9.5).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const request = vi.hoisted(() => ({ headers: new Map<string, string>(), jar: new Map<string, string>(), sets: [] as unknown[][], paths: [] as string[] }));
vi.mock("next/headers", () => ({
  headers: async () => ({ has: (name: string) => request.headers.has(name) }),
  cookies: async () => ({
    has: (name: string) => request.jar.has(name),
    set: (...args: unknown[]) => { request.sets.push(args); },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => { request.paths.push(path); } }));

import { JUST_SAVED_COOKIE, JUST_SAVED_SECONDS } from "@/lib/just-saved";
import { justSaved, revalidateReproLima } from "@/lib/just-saved-server";
import { reproLimaFor, type ReproLimaData } from "@/lib/repro-lima-access";
import { REPRO_LIMA_COPY_MS } from "@/lib/repro-lima-copy";

const ROOT = process.cwd();
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

beforeEach(() => {
  request.headers.clear();
  request.jar.clear();
  request.sets = [];
  request.paths = [];
});

describe("lo que ve cada persona", () => {
  const NOW = new Date("2026-12-31T15:00:00Z");
  const claim = (by: string | null, until: string | null) => ({ claim: { view: "otro" as const, by, byName: by, until } });
  const data = {
    me: "",
    rows: [claim("ana", "2026-12-31T15:05:00Z"), claim("ana", "2026-12-31T14:59:59Z"), claim(null, null)],
  } as unknown as ReproLimaData;

  it("el candado es «mío» solo para quien lo tomó, y uno que venció sale libre", () => {
    expect(reproLimaFor(data, "ana", NOW).rows.map((row) => row.claim.view)).toEqual(["mio", "libre", "libre"]);
    expect(reproLimaFor(data, "luis", NOW).rows.map((row) => row.claim.view)).toEqual(["otro", "libre", "libre"]);
    expect(reproLimaFor(data, "luis", NOW).me).toBe("luis");
  });

  it("no toca la copia que ven los demás", () => {
    const before = JSON.stringify(data);
    reproLimaFor(data, "ana", NOW);
    expect(JSON.stringify(data)).toBe(before);
  });

  it("la copia se pide después del permiso, y su clave son las tiendas de quien mira", () => {
    const page = read("app/dashboard/pedidos/repro-lima/page.tsx");
    expect(page.indexOf("await requireReproLima({ retries: true })")).toBeLessThan(page.indexOf("loadReproLimaScreen(scope"));
    const copy = read("lib/repro-lima-copy.ts");
    expect(copy).toContain("const storeIds = [...scope.storeIds].sort();");
    expect(copy).toContain('copy.read(storeIds.join(","), () => loadScreen(storeIds, ');
    // Quién mira no entra a la lectura compartida: si entrara, su candado lo verían los demás.
    expect(copy).toContain('const scope: ReproScope = { userId: "", storeIds: new Set(storeIds) };');
    expect(copy.slice(copy.indexOf("async function loadScreen"), copy.indexOf("export async function loadReproLimaScreen"))).not.toMatch(/getMasterPermissions|getCurrentUser|cookies\(/);
  });
});

describe("quien guarda lee de la base", () => {
  it("la pantalla que trae la propia acción, y las cargas de los segundos siguientes", async () => {
    expect(await justSaved()).toBe(false);
    request.headers.set("next-action", "x");
    expect(await justSaved()).toBe(true);
    request.headers.clear();
    request.jar.set(JUST_SAVED_COOKIE, "1");
    expect(await justSaved()).toBe(true);
  });

  it("la marca dura más que la copia: al vencer ya no queda ninguna de antes de guardar", () => {
    expect(JUST_SAVED_SECONDS * 1_000).toBeGreaterThanOrEqual(REPRO_LIMA_COPY_MS * 2);
  });

  it("revalidar Repro Lima marca el navegador de quien guardó", async () => {
    await revalidateReproLima();
    expect(request.paths).toEqual(["/dashboard/pedidos/repro-lima"]);
    expect(request.sets).toEqual([[JUST_SAVED_COOKIE, "1", { path: "/dashboard", maxAge: JUST_SAVED_SECONDS, sameSite: "lax" }]]);
  });

  it("ninguna acción revalida Repro Lima por su cuenta: todas pasan por la ayuda que marca", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        const path = `${dir}/${name}`;
        if (statSync(join(ROOT, path)).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk("app");
    walk("lib");
    const direct = files.filter((path) => path !== "lib/just-saved-server.ts" && /revalidatePath\((REPRO_LIMA_PATH|["'`]\/dashboard\/pedidos\/repro-lima)/.test(read(path)));
    expect(direct).toEqual([]);
  });

  /**
   * Todo lo que puede estar montado en la pantalla: si un componente nuevo guarda y refresca con `router.refresh()` a
   * secas, esa persona vería hasta 15 segundos la lista de antes. Lo que refresca SIN haber guardado va en la lista.
   */
  it("en la pantalla, todo refresco después de guardar usa `refreshAfterSave`", () => {
    const ALLOWED: Record<string, number> = {
      // Volver a la pestaña: puede ver la copia.
      "components/repro-lima-board.tsx": 1,
      // La base no respondió: vuelve a pedir la pantalla.
      "components/base-unavailable-notice.tsx": 1,
    };
    const seen = new Set<string>();
    const resolveImport = (from: string, spec: string): string | null => {
      const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
      if (!base) return null;
      return [".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((path) => existsSync(path)) ?? null;
    };
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      if (/^\s*["']use server["']/.test(source)) return;
      for (const match of source.matchAll(/(?:from\s+|import\(\s*)["']([^"']+)["']/g)) {
        const next = resolveImport(file, match[1]!);
        if (next) visit(next);
      }
    };
    for (const entry of ["app/dashboard/layout.tsx", "app/dashboard/pedidos/repro-lima/page.tsx"]) visit(join(ROOT, entry));
    expect(seen.size).toBeGreaterThan(200);
    const bare: Record<string, number> = {};
    for (const file of seen) {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      const count = code.match(/router\.refresh\(\)/g)?.length ?? 0;
      if (count && !file.endsWith("lib/just-saved.ts")) bare[relative(ROOT, file)] = count;
    }
    expect(bare).toEqual(ALLOWED);
  });
});
