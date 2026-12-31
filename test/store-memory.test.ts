// Los datos de la tienda se recuerdan un minuto (31-12-2026, MOM §16): menos preguntas a la base sin que nadie vea
// tiendas ajenas, sin rechazar un secreto recién cambiado y sin recordar un fallo.
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: "ana" as string | null,
  stores: {} as Record<string, Array<Record<string, unknown>>>,
  fail: null as { message: string; status: number } | null,
  reads: [] as string[],
  jar: new Map<string, string>(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: (name: string) => db.jar.has(name), set: (name: string, value: string) => { db.jar.set(name, value); } }),
}));
vi.mock("@/lib/db", () => {
  const client = {
    auth: { getClaims: async () => ({ data: db.user ? { claims: { sub: db.user } } : null, error: null }) },
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      for (const step of ["select", "eq", "order"]) query[step] = () => query;
      query.then = (ok: (value: unknown) => unknown, ko: (error: unknown) => unknown) => {
        db.reads.push(`${table}:${db.user}`);
        return Promise.resolve(
          db.fail ? { data: null, error: { message: db.fail.message }, status: db.fail.status } : { data: db.stores[db.user ?? ""] ?? [], error: null, status: 200 },
        ).then(ok, ko);
      };
      return query;
    },
  };
  return { createServerSupabase: async () => client, createAdminSupabase: () => client };
});

import { forgetAccessibleStores, getAccessibleStores } from "@/lib/access";
import { encrypt, generateEncryptionKey } from "@/lib/crypto";
import { authorizeKapsoRequest, forgetRecentStoreCreds, getRecentStoreCreds } from "@/lib/ingest";
import { forgetStoreOrgs, orgStoreIds, storeOrgId } from "@/lib/store-org";
import { markStoresChanged } from "@/lib/stores-changed";

process.env.ENCRYPTION_KEY = generateEncryptionKey();

beforeEach(() => {
  vi.useRealTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  forgetAccessibleStores();
  forgetRecentStoreCreds();
  forgetStoreOrgs();
  db.user = "ana";
  db.stores = { ana: [{ id: "s1", name: "Uno" }, { id: "s2", name: "Dos" }], luis: [{ id: "s9", name: "Nueve" }] };
  db.fail = null;
  db.reads = [];
  db.jar.clear();
});

describe("las tiendas de cada persona", () => {
  it("se leen una vez por minuto, y nunca las de otra persona", async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
    expect((await getAccessibleStores()).map((store) => store.id)).toEqual(["s1", "s2"]);
    await getAccessibleStores();
    db.user = "luis";
    expect((await getAccessibleStores()).map((store) => store.id)).toEqual(["s9"]);
    expect(db.reads).toEqual(["stores:ana", "stores:luis"]);
    // A quien le quitan una tienda deja de verla en un minuto como mucho.
    db.user = "ana";
    db.stores.ana = [{ id: "s2", name: "Dos" }];
    vi.setSystemTime(1_059_999);
    expect(await getAccessibleStores()).toHaveLength(2);
    vi.setSystemTime(1_060_000);
    expect((await getAccessibleStores()).map((store) => store.id)).toEqual(["s2"]);
  });

  it("cada uno recibe su copia: ordenarla o cambiarla no toca la de los demás", async () => {
    const mine = await getAccessibleStores();
    mine[0]!.name = "cambiada";
    mine.reverse();
    expect((await getAccessibleStores()).map((store) => store.name)).toEqual(["Uno", "Dos"]);
  });

  it("sin tiendas, sin sesión o con un fallo no se recuerda nada", async () => {
    db.stores.ana = [];
    expect(await getAccessibleStores()).toEqual([]);
    db.stores.ana = [{ id: "s1", name: "Uno" }];
    expect(await getAccessibleStores()).toHaveLength(1);
    forgetAccessibleStores();
    db.fail = { message: "la columna no existe", status: 400 };
    expect(await getAccessibleStores()).toEqual([]);
    db.fail = null;
    expect(await getAccessibleStores()).toHaveLength(1);
    db.user = null;
    expect(await getAccessibleStores()).toEqual([]);
  });

  it("quien acaba de crear o editar una tienda pregunta a la base", async () => {
    await getAccessibleStores();
    db.stores.ana = [...db.stores.ana!, { id: "s3", name: "Tres" }];
    expect(await getAccessibleStores()).toHaveLength(2);
    await markStoresChanged();
    expect(await getAccessibleStores()).toHaveLength(3);
  });
});

/** Una tienda en la base, con sus lecturas contadas. */
function storeDb(row: Record<string, unknown>) {
  const state = { row, reads: 0 };
  const query: Record<string, unknown> = {};
  for (const step of ["from", "select", "eq", "single", "maybeSingle"]) query[step] = () => query;
  query.then = (ok: (value: unknown) => unknown) => {
    state.reads++;
    return Promise.resolve({ data: state.row, error: null }).then(ok);
  };
  return { state, admin: query as never };
}

describe("las credenciales de la tienda", () => {
  const row = (secret: string, extra: Record<string, unknown> = {}) => ({ id: "s1", kapso_webhook_secret_enc: encrypt(secret), ...extra });

  it("mil avisos en un minuto leen la tienda una vez", async () => {
    const { state, admin } = storeDb(row("uno"));
    for (let i = 0; i < 5; i++) expect(await authorizeKapsoRequest("s1", "uno", admin)).not.toBeNull();
    expect(state.reads).toBe(1);
  });

  it("un secreto recién cambiado entra a la primera, y desde ahí se recuerda el nuevo", async () => {
    const { state, admin } = storeDb(row("viejo"));
    await authorizeKapsoRequest("s1", "viejo", admin);
    state.row = row("nuevo");
    expect(await authorizeKapsoRequest("s1", "nuevo", admin)).not.toBeNull();
    const after = state.reads;
    expect(await authorizeKapsoRequest("s1", "nuevo", admin)).not.toBeNull();
    expect(await authorizeKapsoRequest("s1", "nuevo", admin)).not.toBeNull();
    expect(state.reads).toBe(after + 1);
  });

  it("un secreto falso se rechaza siempre", async () => {
    const { admin } = storeDb(row("uno"));
    expect(await authorizeKapsoRequest("s1", "otro", admin)).toBeNull();
    expect(await authorizeKapsoRequest("s1", null, admin)).toBeNull();
  });

  it("una tienda con app propia no se recuerda: su token se renueva por otro camino", async () => {
    const { state, admin } = storeDb(row("uno", { shopify_app: "propia" }));
    await getRecentStoreCreds("s1", admin);
    await getRecentStoreCreds("s1", admin);
    expect(state.reads).toBe(2);
  });
});

describe("la organización de una tienda", () => {
  it("se pregunta una vez; una tienda que no existe o un fallo no se recuerdan", async () => {
    const { state, admin } = storeDb({ org_id: "o1" });
    expect([await storeOrgId(admin, "s1"), await storeOrgId(admin, "s1")]).toEqual(["o1", "o1"]);
    expect(state.reads).toBe(1);
    state.row = null as never;
    expect(await storeOrgId(admin, "s2")).toBeNull();
    state.row = { org_id: "o2" };
    expect(await storeOrgId(admin, "s2")).toBe("o2");
  });

  it("las tiendas hermanas se entregan en una copia", async () => {
    const { state, admin } = storeDb([{ id: "s1" }, { id: "s2" }] as never);
    (await orgStoreIds(admin, "o1")).push("s3");
    expect(await orgStoreIds(admin, "o1")).toEqual(["s1", "s2"]);
    expect(state.reads).toBe(1);
  });
});
