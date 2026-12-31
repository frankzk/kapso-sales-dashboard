// 30-12-2026: la base se reinició once veces en el día y, en cada corte, a la gente «se le quitaban los permisos»:
// una lectura que fallaba se tomaba como una lista vacía. Ahora se repite, y si sigue sin respuesta, se dice.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { data: unknown; error: { code?: string; message: string } | null; status?: number };
const db = vi.hoisted(() => ({
  answers: {} as Record<string, () => Answer>,
  reads: [] as string[],
  claims: (() => ({ data: { claims: { sub: "u1", email: "a@b.pe" } }, error: null })) as () => unknown,
  rendering: true,
}));

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    // Dentro de un render del servidor `cache` recuerda; fuera, no.
    cache: (fn: (...args: unknown[]) => unknown) => {
      let memo: { value: unknown } | null = null;
      return (...args: unknown[]) => {
        if (args.length || !db.rendering) return fn(...args);
        memo ??= { value: fn() };
        return memo.value;
      };
    },
  };
});
vi.mock("@/lib/db", () => {
  const from = (table: string) => {
    const query: Record<string, unknown> = {};
    for (const step of ["select", "eq", "order", "in", "limit", "maybeSingle"]) query[step] = () => query;
    query.then = (ok: (value: unknown) => unknown, ko: (error: unknown) => unknown) => {
      db.reads.push(table);
      const answer = db.answers[table]?.() ?? { data: [], error: null, status: 200 };
      return Promise.resolve(answer).then(ok, ko);
    };
    return query;
  };
  const client = { from, auth: { getClaims: async () => db.claims() } };
  return { createServerSupabase: async () => client, createAdminSupabase: () => client };
});

import {
  ACCESS_RETRY_BUDGET_MS,
  BASE_UNAVAILABLE_DIGEST,
  BaseUnavailableError,
  isBaseUnavailable,
  isTemporaryAuthError,
  isTemporaryReadError,
  readAccess,
  screenRetryDelayMs,
} from "@/lib/base-unavailable";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const DOWN: Answer = { data: null, error: { message: "<html>521: Web server is down</html>" }, status: 521 };
const NO_TABLE: Answer = { data: null, error: { code: "PGRST205", message: "Could not find the table" }, status: 404 };
const rows = (...data: unknown[]): Answer => ({ data, error: null, status: 200 });
const quick = { wait: async () => {}, rendering: () => true };

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db.answers = {};
  db.reads = [];
  db.rendering = true;
  db.claims = () => ({ data: { claims: { sub: "u1", email: "a@b.pe" } }, error: null });
});

describe("qué falla se arregla sola", () => {
  it.each([
    [{ message: "x" }, 521, true],
    [{ message: "x" }, 503, true],
    [{ message: "x" }, 520, true],
    [{ message: "x" }, 429, true],
    [{ message: "TypeError: fetch failed", code: "" }, 0, true],
    [{ message: "fetch failed" }, undefined, true],
    [{ code: "57014", message: "canceling statement due to statement timeout" }, 500, true],
    [{ code: "57P03", message: "the database system is starting up" }, undefined, true],
    [{ code: "53300", message: "too many connections" }, 500, true],
    [{ code: "PGRST002", message: "Could not query the database for the schema cache" }, 503, true],
    // Lo que falta o se niega no es pasajero: sigue como siempre.
    [{ code: "PGRST205", message: "Could not find the table" }, 404, false],
    [{ code: "42P01", message: "relation does not exist" }, 404, false],
    [{ code: "42703", message: "column stores.woo_site_url does not exist" }, 400, false],
    [{ code: "42501", message: "permission denied" }, 403, false],
    [{ code: "PGRST301", message: "JWT expired" }, 401, false],
    [null, 200, false],
  ] as const)("%o con estado %s → %s", (error, status, expected) => {
    expect(isTemporaryReadError(error, status)).toBe(expected);
  });

  it("Auth que no responde no es «sin sesión»", () => {
    expect(isTemporaryAuthError({ name: "AuthRetryableFetchError", status: 0 })).toBe(true);
    expect(isTemporaryAuthError({ name: "AuthApiError", status: 500 })).toBe(true);
    expect(isTemporaryAuthError({ name: "AuthApiError", status: 400 })).toBe(false);
    expect(isTemporaryAuthError({ name: "AuthSessionMissingError", status: 400 })).toBe(false);
    expect(isTemporaryAuthError(null)).toBe(false);
  });

  it("la marca viaja como `digest`: en producción el mensaje no llega al navegador", () => {
    expect(new BaseUnavailableError("tu rol").digest).toBe(BASE_UNAVAILABLE_DIGEST);
    expect(isBaseUnavailable({ digest: BASE_UNAVAILABLE_DIGEST })).toBe(true);
    expect(isBaseUnavailable(new Error("otra cosa"))).toBe(false);
  });
});

describe("readAccess", () => {
  it("un corte corto no se nota: repite una vez y sigue", async () => {
    const answers = [DOWN, rows({ role: "owner" })];
    const ask = vi.fn(async () => answers.shift()!);
    await expect(readAccess("tu rol", ask, quick)).resolves.toEqual([{ role: "owner" }]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("si sigue sin responder, la pantalla lo dice; una acción se queda sin permiso, nunca con más", async () => {
    await expect(readAccess("tu rol", async () => DOWN, quick)).rejects.toMatchObject({ digest: BASE_UNAVAILABLE_DIGEST });
    await expect(readAccess("tu rol", async () => DOWN, { ...quick, rendering: () => false })).resolves.toBeNull();
  });

  it("una tabla que todavía no existe no se repite ni avisa", async () => {
    const ask = vi.fn(async () => NO_TABLE);
    await expect(readAccess("tus roles", ask, quick)).resolves.toBeNull();
    expect(ask).toHaveBeenCalledOnce();
  });

  it("si la primera lectura ya tardó, no hace esperar otra igual", async () => {
    let clock = 0;
    const ask = vi.fn(async () => { clock += ACCESS_RETRY_BUDGET_MS + 1; return DOWN; });
    await expect(readAccess("tu rol", ask, { ...quick, now: () => clock })).rejects.toBeInstanceOf(BaseUnavailableError);
    expect(ask).toHaveBeenCalledOnce();
  });
});

describe("los permisos con la base caída", () => {
  const TABLES = ["memberships", "membership_roles", "user_permissions", "stores"] as const;
  const healthy = () => {
    db.answers = {
      memberships: () => rows({ org_id: "o1", role: "vendedora" }),
      membership_roles: () => rows({ org_id: "o1", role: "liquidaciones" }),
      user_permissions: () => rows(),
      stores: () => rows({ id: "s1", org_id: "o1" }),
    };
  };
  const loadAll = async () => {
    const access = await import("@/lib/access");
    const { getMasterPermissions } = await import("@/lib/permissions-access");
    return Promise.all([access.getUserRoleSummary(), getMasterPermissions(), access.getAccessibleStores()]);
  };

  it("con la base bien: su rol, sus roles acumulables leídos UNA vez y sus tiendas", async () => {
    healthy();
    const [summary, permissions, stores] = await loadAll();
    expect(summary).toMatchObject({ roles: ["vendedora"], isVendedoraOnly: true });
    expect(permissions.can("settlements.close")).toBe(true);
    expect(stores).toHaveLength(1);
    expect(db.reads.filter((table) => table === "membership_roles")).toHaveLength(1);
  });

  it.each(TABLES)("si %s no responde, la pantalla no se pinta vacía: avisa", async (table) => {
    healthy();
    db.answers[table] = () => DOWN;
    await expect(loadAll()).rejects.toMatchObject({ digest: BASE_UNAVAILABLE_DIGEST });
  }, 10_000);

  it("fuera de una pantalla (acción o API) no lanza y no concede nada", async () => {
    db.rendering = false;
    db.answers = Object.fromEntries(TABLES.map((table) => [table, () => DOWN]));
    const [summary, permissions, stores] = await loadAll();
    expect(summary.roles).toEqual([]);
    expect(permissions.permissions.size).toBe(0);
    expect(stores).toEqual([]);
  }, 15_000);

  it("en una acción, donde `cache` no recuerda, comprobar un permiso lee los roles acumulables una sola vez", async () => {
    healthy();
    db.rendering = false;
    const { getMasterPermissions } = await import("@/lib/permissions-access");
    expect((await getMasterPermissions()).can("settlements.close")).toBe(true);
    expect(db.reads.sort()).toEqual(["membership_roles", "memberships", "user_permissions"]);
  });

  it("si Auth no responde, no es «no hay sesión»", async () => {
    db.claims = () => ({ data: null, error: { name: "AuthRetryableFetchError", status: 521 } });
    const { getCurrentUser } = await import("@/lib/access");
    await expect(getCurrentUser()).rejects.toMatchObject({ digest: BASE_UNAVAILABLE_DIGEST });
    db.claims = () => ({ data: null, error: null });
    vi.resetModules();
    await expect((await import("@/lib/access")).getCurrentUser()).resolves.toBeNull();
  });
});

describe("la pantalla", () => {
  it("el reintento espera cada vez más y no vuelven todos en el mismo segundo", () => {
    const steps = [0, 1, 2, 3, 9].map((attempt) => screenRetryDelayMs(attempt, 0));
    expect(steps).toEqual([6_000, 12_000, 25_000, 45_000, 45_000]);
    expect(screenRetryDelayMs(0, 1)).toBe(8_400);
    expect(screenRetryDelayMs(-1, 5)).toBe(8_400);
  });

  it("el layout enseña el aviso en vez de un menú vacío, y solo por esa falla", () => {
    const layout = read("app/dashboard/layout.tsx");
    expect(layout).toContain("if (isBaseUnavailable(error)) return null;\n    throw error;");
    expect(layout).toContain("if (!access) return <BaseUnavailableScreen />;");
    expect(layout.indexOf("if (!access) return")).toBeLessThan(layout.indexOf('if (isRiderOnly) redirect("/reparto");'));
  });

  it("una pantalla que falla dentro del panel o en /reparto usa el mismo aviso", () => {
    for (const path of ["app/dashboard/error.tsx", "app/reparto/error.tsx"]) {
      const page = read(path);
      expect(page.startsWith('"use client";'), path).toBe(true);
      expect(page, path).toContain("retry={unstable_retry}");
    }
    const notice = read("components/base-unavailable-notice.tsx");
    expect(notice).toContain("No pudimos leer tus permisos");
    expect(notice).toContain("Tu acceso sigue igual");
    // Con la pestaña oculta no insiste.
    expect(notice).toContain('if (document.visibilityState === "visible") retry();');
  });
});
