// El buscador de Leads usa sus índices (0399, 31-12-2026). No puede cambiar lo que encuentra ni a quién se lo enseña.
vi.mock("@/lib/lead-routing-access", async (original) => ({
  ...(await original<typeof import("@/lib/lead-routing-access")>()),
  ...(await import("./helpers/lead-routing-disabled")),
}));
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn(), columns: [] as Array<[string, string]>, rows: {} as Record<string, unknown[]> }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/access", () => ({
  getAccessibleStores: async () => [{ id: "s1", org_id: "o1" }],
  getCurrentUser: async () => ({ id: "ana" }),
  getWaNumbers: async () => ({}),
}));
vi.mock("@/lib/db", () => ({
  createServerSupabase: async () => ({
    rpc: h.rpc,
    from: () => {
      let column = "";
      const q: any = { select: () => q, in: () => q, order: () => q, limit: () => q, ilike: (col: string, value: string) => { column = col; h.columns.push([col, value]); return q; } };
      q.then = (ok: (value: unknown) => unknown) => Promise.resolve({ data: h.rows[column] ?? [], error: null }).then(ok);
      return q;
    },
  }),
  createAdminSupabase: () => {
    const q: any = {};
    for (const step of ["from", "select", "in", "eq", "is", "order", "limit"]) q[step] = () => q;
    q.then = (ok: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
    return q;
  },
}));

import { searchLeads } from "@/app/dashboard/leads/actions";

const lead = (id: string, at: string) => ({ id, store_id: "s1", name: id, last_interaction_at: at });

beforeEach(() => {
  h.rpc.mockReset();
  h.columns = [];
  h.rows = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("buscar un lead", () => {
  it("pregunta una sola vez, con lo que decide `leadSearchPasses` y solo en las tiendas de quien busca", async () => {
    h.rpc.mockResolvedValue({ data: [lead("a", "2026-12-30"), lead("b", "2026-12-31"), lead("a", "2026-12-30")], error: null });
    // El mismo lead por nombre y por usuario sale una vez, y el más reciente primero.
    expect((await searchLeads(["s1", "ajena"], "@ana_99")).map((row) => row.id)).toEqual(["b", "a"]);
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc).toHaveBeenCalledWith("lead_search", { p_store_ids: ["s1"], p_name: "@ana_99", p_phone: "99", p_username: "ana_99", p_bsuid: null });
    expect(h.columns).toEqual([]);
  });

  it("sin la función todavía, busca como siempre y encuentra lo mismo", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    h.rows = { name: [lead("a", "2026-12-30")], username: [lead("b", "2026-12-31")] };
    expect((await searchLeads(["s1"], "ana_x")).map((row) => row.id)).toEqual(["b", "a"]);
    expect(h.columns).toEqual([["name", "%ana\\_x%"], ["username", "%ana\\_x%"]]);
  });

  it("con una letra o sin tiendas propias no pregunta nada", async () => {
    expect(await searchLeads(["s1"], "a")).toEqual([]);
    expect(await searchLeads(["ajena"], "ana")).toEqual([]);
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe("la función (0399)", () => {
  const sql = readFileSync(resolve(process.cwd(), "db/migrations/0399_lead_search.sql"), "utf8");
  it("corre con permiso propio, así que el alcance lo impone ella: las tiendas de quien llama, y nadie sin sesión", () => {
    expect(sql).toContain("security definer\nset search_path = ''");
    expect(sql).toContain("array(select s from public.auth_store_ids() as s where s = any(p_store_ids))");
    expect(sql).toContain("where l.store_id = any($1)");
    expect(sql).toContain("revoke all on function public.lead_search(uuid[], text, text, text, text) from public, anon;");
    expect(sql).toContain("grant execute on function public.lead_search(uuid[], text, text, text, text) to authenticated;");
  });
  it("las columnas son las de `leadSearchPasses`, el texto va como parámetro y los 40 más recientes de cada una", () => {
    expect(sql).toContain("array['name', 'phone', 'username', 'bsuid']");
    expect(sql).toContain("ilike $2 order by l.last_interaction_at desc limit 40");
    expect(sql).toContain("using v_stores, '%' || replace(");
  });
});
