import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("@/lib/woocommerce-orders", () => ({ loadStoreOrderPlatform: vi.fn(async () => ({ ok: true, platform: "shopify" })), wooSaleClient: vi.fn() }));
vi.mock("@/lib/woocommerce", () => ({ wooGetPage: vi.fn() }));
vi.mock("@/lib/woocommerce-intake", () => ({ withWooAuthFallback: vi.fn() }));
import { LEAD_CATALOG_MAX_STALE_MS, LEAD_CATALOG_TTL_MS, loadLeadProductCatalog, backfillLeadProducts, saveCustomerProducts, withProductOpeners, markProductConversationAttempt, repairSevenProductNames, syncManualAdProductReferences, repairLeadProductReferences } from "@/lib/lead-products-server";
import { readFileSync } from "node:fs";

const products = [{ handle: "astaxantina", title: "Astaxantina – Antioxidante" }];
function client(data: Record<string, unknown[]>, error: string | null = null) {
  const calls: { table: string; filters: unknown[] }[] = [];
  const rpc = vi.fn(async () => ({ error: null }));
  return { rpc, calls, admin: { rpc, from(table: string) {
    const call = { table, filters: [] as unknown[] }; calls.push(call);
    const builder = { select: () => builder, in: (...args: unknown[]) => { call.filters.push(args); return builder; }, update: (patch: unknown) => { call.filters.push({ patch }); return builder; }, eq: (...args: unknown[]) => { call.filters.push(args); return builder; },
      is: (...args: unknown[]) => { call.filters.push(args); return builder; }, gt: (...args: unknown[]) => { call.filters.push(args); return builder; }, upsert: (value: unknown) => { call.filters.push({ upsert: value }); return builder; }, order: () => builder, limit: () => builder, range: () => builder,
      maybeSingle: async () => ({ data: data[table]?.[0] ?? null, error }),
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: data[table] ?? [], error }).then(resolve); } };
    return builder;
  } } as unknown as SupabaseClient };
}
describe("persistencia e historial de producto", () => {
  it("imports a real manual ad assignment with its original validity date and no invented actor", async () => {
    const c = client({ meta_ads: [{ ad_id: "ad", promoted_skus: ["SKU"], promoted_product_name: "Human choice", promoted_product_updated_at: "2026-11-01T00:00:00Z" }] });
    expect(await syncManualAdProductReferences(c.admin, "store-A", [{ handle: "product", title: "Product", skus: ["SKU"] }], ["ad"])).toBe(1);
    const write = c.calls.filter(x => x.table === "ad_product_declarations").flatMap(x => x.filters).find((x: any) => x.upsert) as any;
    expect(write.upsert[0]).toMatchObject({ store_id: "store-A", ad_id: "ad", product_handle: "product", valid_from: "2026-11-01T00:00:00Z", declared_by: null });
    expect(c.calls.some(x => x.table === "leads")).toBe(false);
  });
  it("does not turn an ad title or purchase suggestion into a declaration or overwrite an explicit period", async () => {
    const rows = [{ ad_id: "ad", promoted_skus: ["SKU"], promoted_product_name: "Human choice", promoted_product_updated_at: "2026-11-01T00:00:00Z" }];
    const c = client({ meta_ads: rows, ad_product_declarations: [{ ad_id: "ad", note: "Owner signed", valid_from: "2026-01-01" }] });
    expect(await syncManualAdProductReferences(c.admin, "store", [{ handle: "product", title: "Product", skus: ["SKU"] }], ["ad"])).toBe(0);
    const unconfirmed = client({ meta_ads: [{ ad_id: "ad", ad_name: "Product", suggested_label: "Product", promoted_skus: ["SKU"] }] });
    expect(await syncManualAdProductReferences(unconfirmed.admin, "store", products, ["ad"])).toBe(0);
    expect(c.calls.flatMap(x => x.filters).some((x: any) => x.upsert)).toBe(false);
  });
  it("repairs only the derived cart reference and guards against a changed cart", async () => {
    const c = client({ leads: [{ id: "l", draft_order_gid: "draft", cart_product_handle: null }], draft_orders: [{ draft_order_gid: "draft", platform: "woocommerce", line_items: [{ product_id: "12" }] }] });
    expect(await repairLeadProductReferences(c.admin, "store", [{ handle: "product", title: "Product", wooProductIds: ["12"] }])).toMatchObject({ checked: 1, carts: 1, complete: true });
    expect(c.calls.filter(x => x.table === "leads")[1]!.filters).toEqual([
      { patch: { cart_product_handle: "product" } }, ["store_id", "store"], ["id", "l"], ["draft_order_gid", "draft"], ["cart_product_handle", null],
    ]);
  });
  it("repara únicamente los IDs de la cohorte, sin cambiar estado ni interés posterior", async () => {
    const ids = ["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002", "00000000-0000-0000-0000-000000000003"];
    const cat = [{ handle: "restpro", title: "RestPro: Almohada de Tracción Inversa" }];
    const rows = [
      { id: ids[0], first_seen_at: "2026-01-01", first_inbound_text: "Quiero RestPro", category: "lost" },
      { id: ids[1], entry_product: { handle: "already-known" } },
      { id: ids[2], first_seen_at: "2026-01-01", first_inbound_text: "Hola" },
    ];
    const c = client({ sync_state: [{ cursor: JSON.stringify({ ids }) }], leads: rows });
    expect(await repairSevenProductNames(c.admin, "store", cat)).toMatchObject({ targeted: 3, repaired: 1, already_identified: 1, unresolved: 1, complete: false });
    expect(c.rpc).toHaveBeenCalledWith("record_lead_product_openers_v2", { p_store_id: "store", p_rows: [{ id: ids[0], entry: expect.objectContaining({ handle: "restpro" }), signals: [] }] });
    expect(c.calls.find(x => x.table === "leads")!.filters).toEqual([["store_id", "store"], ["id", ids]]);
    expect(c.calls.flatMap(x => x.filters).some(x => !!x && typeof x === "object" && "patch" in x)).toBe(false);
    c.rpc.mockClear();
    c.rpc.mockResolvedValueOnce({ error: { message: "offline" } } as never);
    await expect(repairSevenProductNames(c.admin, "store", cat)).rejects.toThrow("Repair batch failed");
  });
  it("sin cohorte de reparación no escanea ni modifica leads", async () => {
    const c = client({});
    await expect(repairSevenProductNames(c.admin, "store", products)).rejects.toThrow("Repair cohort unavailable");
    expect(c.calls.some(x => x.table === "leads")).toBe(false);
    expect(c.rpc).not.toHaveBeenCalled();
  });
  it("los intentos sin producto ceden el turno sin escribir evidencia ni tocar otras tiendas", async () => {
    const c = client({});
    await markProductConversationAttempt(c.admin, "store-A", "empty-conversation");
    expect(c.calls).toEqual([{ table: "leads", filters: [
      { patch: { product_conversation_checked_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) } },
      ["store_id", "store-A"], ["kapso_conversation_id", "empty-conversation"],
    ] }]);
    expect(c.rpc).not.toHaveBeenCalled();
    await expect(markProductConversationAttempt(client({}, "offline").admin, "store-A", "empty-conversation")).rejects.toThrow();
  });
  it("el bucle registra el intento antes de saltarse una conversación vacía o ilegible", () => {
    const source = readFileSync("lib/leads-ingest.ts", "utf8");
    const start = source.indexOf("stats.candidates += 1;", source.indexOf("async function enrichLeadsFromConversations"));
    const block = source.slice(start, source.indexOf("stats.fetched += 1;", start));
    expect(block.indexOf("markProductConversationAttempt(admin, storeId, convId)")).toBeGreaterThan(-1);
    expect(block.indexOf("markProductConversationAttempt(admin, storeId, convId)")).toBeLessThan(block.indexOf("if (!sig) continue;"));
    expect(block).not.toContain("sig.product_messages");
  });
  it("rellena solo entrada histórica; no reemplaza interés actual con un opener antiguo", async () => {
    const c = client({ leads: [{ id: "lead", first_inbound_text: "Quiero astaxantina", first_seen_at: "2026-01-01" }] });
    expect(await backfillLeadProducts(c.admin, "store", products, 500)).toEqual({ checked: 1, identified: 1 });
    expect(c.rpc).toHaveBeenCalledWith("record_lead_product_openers_v2", { p_store_id: "store", p_rows: [{ id: "lead", entry: expect.objectContaining({ handle: "astaxantina" }), signals: [] }] });
    expect(c.calls[0]!.filters).toContainEqual(["store_id", "store"]);
  });
  it("sin catálogo no marca progreso; un error de lectura no se da por terminado", async () => {
    const c = client({});
    await backfillLeadProducts(c.admin, "store", []);
    expect(c.rpc).not.toHaveBeenCalled(); expect(c.calls).toHaveLength(0);
    await expect(backfillLeadProducts(client({}, "offline").admin, "store", products)).rejects.toThrow();
  });
  it("envía evidencia cliente y conserva entrada, tienda y conversación", async () => {
    const c = client({ leads: [{ first_inbound_text: "Hola", first_seen_at: "2026-01-01" }] });
    await saveCustomerProducts(c.admin, "store", "conv", products, [
      { text: "Quiero astaxantina", at: "2026-11-10", id: "msg", direction: "inbound" },
      { text: "Te recomiendo otro", at: "2026-11-11", direction: "outbound" },
    ]);
    expect(c.rpc).toHaveBeenCalledWith("record_lead_products_v2", expect.objectContaining({ p_store_id: "store", p_conversation_id: "conv", p_entry: null, p_signals: [expect.objectContaining({ message_id: "msg", source: "customer_text" })] }));
  });
  it("proyección de lectura no escribe ni pierde campos del lead", async () => {
    const c = client({ shopify_history_products: products });
    const lead = { id: "x", store_id: "projection-test", first_seen_at: "2026-11-10", first_inbound_text: "Astaxantina", status: "nuevo" };
    const result = await withProductOpeners(c.admin, [lead]);
    expect(result[0]).toMatchObject({ ...lead, entry_product: { handle: "astaxantina" } });
    expect(c.rpc).not.toHaveBeenCalled();
    expect(lead).not.toHaveProperty("entry_product");
  });
  it("reprocesa un histórico con cursor propio y no avanza tras un lote fallido", async () => {
    const row = { id: "next", first_inbound_text: "Astaxantina", first_seen_at: "2026-01-01" };
    const c = client({ sync_state: [{ cursor: "last" }], leads: [row] });
    await backfillLeadProducts(c.admin, "store", products, 1);
    expect(c.calls.find((call) => call.table === "leads")!.filters).toContainEqual(["id", "last"]);
    expect(c.calls.some((call) => call.filters.some((filter) => JSON.stringify(filter).includes('"cursor":"next"')))).toBe(true);
    const fail = client({ sync_state: [{ cursor: "last" }], leads: [row] });
    fail.rpc.mockResolvedValueOnce({ error: { message: "offline" } } as never);
    await expect(backfillLeadProducts(fail.admin, "store", products)).rejects.toThrow();
    expect(fail.calls.some((call) => call.filters.some((filter) => JSON.stringify(filter).includes('"upsert"')))).toBe(false);
  });
});

// Owner, 25-11-2026: «es clave el tiempo de carga del sistema». Medido el 26-11: una de cada tres cargas de Leads
// tardaba ~5 s porque cada 5 minutos el catálogo se volvía a pedir a WooCommerce y esa carga lo esperaba entero.
describe("el tablero no espera el catálogo que se renueva", () => {
  /** Una base cuyo archivo de productos contesta cuando la prueba lo dice. */
  function slowArchive() {
    const pending: Array<{ resolve: (rows: unknown[]) => void; reject: (error: Error) => void }> = [];
    const admin = { from() {
      const builder = { select: () => builder, eq: () => builder, order: () => builder,
        range: () => new Promise((resolve) => {
          pending.push({ resolve: (rows) => resolve({ data: rows, error: null }), reject: () => resolve({ data: null, error: { message: "caído" } }) });
        }) };
      return builder;
    } } as unknown as SupabaseClient;
    const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    return { admin, pending, settle };
  }
  const v1 = [{ handle: "astaxantina", title: "Astaxantina" }];
  const v2 = [{ handle: "astaxantina", title: "Astaxantina" }, { handle: "colageno", title: "Colágeno" }];
  const handles = (catalogue: { handle: string }[]) => catalogue.map((p) => p.handle);

  it("la primera vez espera; dentro de los 5 minutos no vuelve a leer", async () => {
    const db = slowArchive();
    let clock = 1_000_000;
    const first = loadLeadProductCatalog(db.admin, "stale-a", { allowStale: true, now: () => clock });
    await db.settle();
    expect(db.pending).toHaveLength(1);
    db.pending[0]!.resolve(v1);
    expect(handles(await first)).toEqual(["astaxantina"]);
    clock += LEAD_CATALOG_TTL_MS - 1;
    expect(handles(await loadLeadProductCatalog(db.admin, "stale-a", { allowStale: true, now: () => clock }))).toEqual(["astaxantina"]);
    expect(db.pending).toHaveLength(1);
  });

  it("vencido, el tablero usa la copia anterior en el acto y la nueva se lee por detrás", async () => {
    const db = slowArchive();
    let clock = 2_000_000;
    const first = loadLeadProductCatalog(db.admin, "stale-b", { allowStale: true, now: () => clock });
    await db.settle();
    db.pending[0]!.resolve(v1);
    await first;
    clock += LEAD_CATALOG_TTL_MS;
    // La nueva lectura queda colgada: el tablero no la espera.
    expect(handles(await loadLeadProductCatalog(db.admin, "stale-b", { allowStale: true, now: () => clock }))).toEqual(["astaxantina"]);
    await db.settle();
    expect(db.pending).toHaveLength(2);
    // Otra carga mientras tanto tampoco espera ni lanza otra lectura.
    expect(handles(await loadLeadProductCatalog(db.admin, "stale-b", { allowStale: true, now: () => clock + 1_000 }))).toEqual(["astaxantina"]);
    expect(db.pending).toHaveLength(2);
    db.pending[1]!.resolve(v2);
    await db.settle();
    expect(handles(await loadLeadProductCatalog(db.admin, "stale-b", { allowStale: true, now: () => clock + 2_000 }))).toEqual(["astaxantina", "colageno"]);
  });

  it("lo que escribe atribución sigue esperando el catálogo vigente", async () => {
    const db = slowArchive();
    let clock = 3_000_000;
    const first = loadLeadProductCatalog(db.admin, "stale-c", { now: () => clock });
    await db.settle();
    db.pending[0]!.resolve(v1);
    await first;
    clock += LEAD_CATALOG_TTL_MS;
    let done = false;
    const fresh = loadLeadProductCatalog(db.admin, "stale-c", { now: () => clock }).then((value) => { done = true; return value; });
    await db.settle();
    expect(done).toBe(false);
    db.pending[1]!.resolve(v2);
    expect(handles(await fresh)).toEqual(["astaxantina", "colageno"]);
  });

  it("una copia de más de 30 minutos no se usa: se espera la nueva", async () => {
    const db = slowArchive();
    let clock = 4_000_000;
    const first = loadLeadProductCatalog(db.admin, "stale-d", { allowStale: true, now: () => clock });
    await db.settle();
    db.pending[0]!.resolve(v1);
    await first;
    expect(LEAD_CATALOG_MAX_STALE_MS).toBe(30 * 60_000);
    clock += LEAD_CATALOG_MAX_STALE_MS;
    let done = false;
    const fresh = loadLeadProductCatalog(db.admin, "stale-d", { allowStale: true, now: () => clock }).then((value) => { done = true; return value; });
    await db.settle();
    expect(done).toBe(false);
    db.pending[1]!.resolve(v2);
    expect(handles(await fresh)).toEqual(["astaxantina", "colageno"]);
  });

  it("si la lectura nueva falla, el tablero sigue con la anterior y la siguiente carga reintenta", async () => {
    const db = slowArchive();
    let clock = 5_000_000;
    const first = loadLeadProductCatalog(db.admin, "stale-e", { allowStale: true, now: () => clock });
    await db.settle();
    db.pending[0]!.resolve(v1);
    await first;
    clock += LEAD_CATALOG_TTL_MS;
    expect(handles(await loadLeadProductCatalog(db.admin, "stale-e", { allowStale: true, now: () => clock }))).toEqual(["astaxantina"]);
    await db.settle();
    db.pending[1]!.reject(new Error("caído"));
    await db.settle();
    // Quien sí espera el catálogo ve el error, como antes.
    const strict = loadLeadProductCatalog(db.admin, "stale-e", { now: () => clock + 10 });
    await db.settle();
    db.pending[2]!.reject(new Error("caído"));
    await expect(strict).rejects.toThrow("No se pudo leer el catálogo de atribución.");
    // El tablero sigue pintando con la copia buena y vuelve a intentar.
    expect(handles(await loadLeadProductCatalog(db.admin, "stale-e", { allowStale: true, now: () => clock + 20 }))).toEqual(["astaxantina"]);
    await db.settle();
    expect(db.pending).toHaveLength(4);
  });

  it("solo la proyección del tablero lo pide; nadie que escriba", () => {
    const src = readFileSync("lib/lead-products-server.ts", "utf8");
    expect(src.match(/allowStale: true/g)?.length).toBe(1);
    // Desde el 28-11-2026 la lectura de pantalla vive en `loadOpenerCatalogs`, que
    // usan el tablero (`withProductOpeners`) y su recarga parcial. Solo pintan.
    expect(src).toContain("out.set(id, await loadLeadProductCatalog(admin, id, { allowStale: true }));");
    expect(readFileSync("lib/leads-delta-server.ts", "utf8")).toContain("loadOpenerCatalogs(admin, scope)");
    for (const path of ["lib/leads-ingest.ts", "app/dashboard/actions.ts", "app/api/internal/leads/product-review/route.ts"]) {
      expect(readFileSync(path, "utf8"), path).not.toContain("allowStale");
    }
  });
});
