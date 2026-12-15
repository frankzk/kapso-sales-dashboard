// El enriquecimiento de leads desde Kapso escribe solo lo que cambia (owner,
// 15-12-2026, con la factura de Vercel: «sí, optimiza los dos procesos
// automáticos»).
//
// EL COSTE (medido el 14-12-2026 en los registros de la base). Cada 5 minutos,
// unas 175 conversaciones y hasta cinco updates por cada una con los mismos
// valores de la pasada anterior: 172.000 updates al día sobre `leads`, 42.000
// de ellos de madrugada.
//
// LO QUE SE FIJA AQUÍ:
//   - los leads quedan IGUAL escribiendo a ciegas (como antes) y comparando
//     primero (ahora);
//   - una segunda pasada sin novedades no manda ningún update de contenido;
//   - un update cuyo filtro ya no puede coincidir (primer mensaje ya guardado,
//     anuncio ya atribuido, lead con borrador) no se manda;
//   - el reloj de la rotación se sigue escribiendo en cada conversación;
//   - ante la duda (no se pudo leer, columna desconocida, sin fila), se escribe.
// Sin red ni base real.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEAD_WRITE_STATE_CHUNK,
  LEAD_WRITE_STATE_COLUMNS,
  leadWriteNeeded,
  noteLeadWrite,
  type LeadWriteState,
} from "@/lib/lead-enrich-writes";

const h = vi.hoisted(() => ({
  blind: false,
  signals: new Map<string, Record<string, unknown> | null>(),
  catalogue: [] as unknown[],
  clock: vi.fn(async () => undefined),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/kapso", async (orig) => ({
  ...(await orig<typeof import("@/lib/kapso")>()),
  fetchAllConversationsRich: async () => [],
  fetchConversationSignals: async (_k: unknown, convId: string) => h.signals.get(convId) ?? null,
}));
vi.mock("@/lib/lead-products-server", () => ({
  loadLeadProductCatalog: async () => h.catalogue,
  saveCustomerProducts: async () => undefined,
  backfillLeadProducts: async () => undefined,
  markProductConversationAttempt: h.clock,
}));
vi.mock("@/lib/lead-enrich-writes", async (orig) => {
  const real = await orig<typeof import("@/lib/lead-enrich-writes")>();
  return {
    ...real,
    // «A ciegas» = sin lo que ya dice la base: el código escribe todo, como antes.
    loadLeadWriteState: (...args: Parameters<typeof real.loadLeadWriteState>) =>
      h.blind ? Promise.resolve(null) : real.loadLeadWriteState(...args),
  };
});

const STORE = "00000000-0000-4000-8000-000000000001";

type Lead = Record<string, unknown> & { id: string };

function lead(id: string, conv: string, over: Record<string, unknown> = {}): Lead {
  return {
    id,
    store_id: STORE,
    kapso_conversation_id: conv,
    category: "open",
    status: "no_responde",
    needs_attention: false,
    draft_order_gid: null,
    inbound_count: 5,
    district: "Surco",
    cart_value: 89,
    cart_item_count: 1,
    cart_summary: "1× Shilajit",
    region: null,
    province: null,
    first_inbound_text: "Hola, info del shilajit",
    last_product_handle: "shilajit",
    source: "meta_ad",
    ad_id: "ad-1",
    ad_headline: "Shilajit",
    ctwa_clid: "clid-1",
    ...over,
  };
}

const signal = (over: Record<string, unknown> = {}) => ({
  inbound_count: 5,
  district: "Surco",
  cart_value: 89,
  cart_item_count: 1,
  cart_summary: "1× Shilajit",
  web_location: null,
  first_inbound_text: "Hola, info del shilajit",
  product_messages: [],
  last_product_handle: "shilajit",
  referral: null,
  yape: false,
  voucherCandidates: [],
  ...over,
});

interface Call {
  table: string;
  op: "select" | "update" | "insert" | "upsert";
  filters: [string, string, unknown][];
  patch?: Record<string, unknown>;
}

function fakeDb(initial: Lead[]) {
  const rows = initial.map((r) => ({ ...r }));
  const calls: Call[] = [];
  const matches = (row: Lead, filters: Call["filters"]) =>
    filters.every(([kind, col, val]) => {
      if (kind === "eq") return row[col] === val;
      if (kind === "in") return (val as unknown[]).includes(row[col]);
      if (kind === "is") return (row[col] ?? null) === val;
      if (kind === "not_null") return row[col] != null;
      return true;
    });
  const run = (q: Call) => {
    calls.push({ ...q, filters: [...q.filters] });
    if (q.table !== "leads") return { data: [], error: null };
    const hit = rows.filter((r) => matches(r, q.filters));
    if (q.op === "update") {
      for (const r of hit) Object.assign(r, q.patch);
      return { data: hit.map((r) => ({ ...r })), error: null };
    }
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const admin = {
    rpc: async () => ({ data: null, error: null }),
    from(table: string) {
      const q: Call = { table, op: "select", filters: [] };
      const b: Record<string, unknown> = {};
      const same = () => b;
      b.select = same;
      b.order = same;
      b.limit = same;
      b.match = same;
      b.lte = same;
      b.lt = same;
      b.gte = same;
      b.not = (col: string, _op: string, val: unknown) => {
        if (val === null) q.filters.push(["not_null", col, null]);
        return b;
      };
      b.update = (patch: Record<string, unknown>) => {
        q.op = "update";
        q.patch = patch;
        return b;
      };
      b.insert = (payload: Record<string, unknown>) => {
        q.op = "insert";
        q.patch = payload;
        return b;
      };
      b.upsert = (payload: Record<string, unknown>) => {
        q.op = "upsert";
        q.patch = payload;
        return b;
      };
      for (const kind of ["eq", "in", "is"]) {
        b[kind] = (col: string, val: unknown) => {
          q.filters.push([kind, col, val]);
          return b;
        };
      }
      b.maybeSingle = async () => {
        const out = run(q);
        return { data: (out.data as unknown[])[0] ?? null, error: null };
      };
      b.single = b.maybeSingle;
      b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run(q)).then(ok, ko);
      return b;
    },
  };
  const updates = () => calls.filter((c) => c.table === "leads" && c.op === "update");
  return { admin: admin as never, rows, calls, updates };
}

/** La cola abierta de una tienda, con un caso de cada tipo. */
const escenario = (): Lead[] => [
  lead("L1", "c1"), // todo igual a lo que dice el chat
  lead("L2", "c2"), // escribió dos mensajes más
  lead("L3", "c3", { draft_order_gid: "gid://shopify/DraftOrder/1", first_inbound_text: null, district: "Breña" }), // con borrador, sin primer mensaje
  lead("L4", "c4", { district: "Santa Anita", region: "Lima (provincia)", province: "Lima" }), // eligió su ubicación en la web
  lead("L5a", "c5", { source: null, ad_id: null, ad_headline: null, ctwa_clid: null }), // dos leads en una conversación,
  lead("L5b", "c5"), // uno ya atribuido y el otro no
  lead("L6", "c6", { last_product_handle: "aceite-semilla-negra" }), // volvió por otro producto
  lead("L7", "c7", { status: "nuevo", cart_value: "89.00" }), // mandó su Yape; el monto llega como texto
];

const señales = () =>
  new Map<string, Record<string, unknown> | null>([
    ["c1", signal()],
    ["c2", signal({ inbound_count: 7 })],
    ["c3", signal({ district: "Surco" })],
    ["c4", signal({ district: "Ate", web_location: { department: "Lima", province: "Lima", district: "Santa Anita" } })],
    ["c5", signal({ referral: { source: "meta_ad", ad_id: "ad-9", ad_headline: "Beewax", ctwa_clid: "clid-9" } })],
    ["c6", signal({ last_product_handle: "beewax" })],
    ["c7", signal({ yape: true })],
  ]);

/** Las filas como las guarda la base: el monto es `numeric`, se escriba 89 o «89.00». */
const comoEnBase = (rows: Lead[]) => rows.map((r) => ({ ...r, cart_value: r.cart_value == null ? null : Number(r.cart_value) }));

async function pasada(db: ReturnType<typeof fakeDb>, blind: boolean) {
  h.blind = blind;
  const { syncStoreLeads } = await import("@/lib/leads-ingest");
  const antes = db.updates().length;
  await syncStoreLeads(db.admin, STORE, { kapso_api_key: "kk", whatsapp_phone_number_id: null });
  return db.updates().slice(antes);
}

beforeEach(() => {
  h.blind = false;
  h.signals = señales();
  h.catalogue = [];
  h.clock.mockClear();
});

describe("leadWriteNeeded", () => {
  const fila = (over: Partial<LeadWriteState> = {}): LeadWriteState => ({
    kapso_conversation_id: "c1",
    draft_order_gid: null,
    inbound_count: 5,
    district: "Surco",
    cart_value: 89,
    cart_item_count: 1,
    cart_summary: "1× Shilajit",
    region: null,
    province: null,
    first_inbound_text: "Hola",
    last_product_handle: "shilajit",
    source: "meta_ad",
    ...over,
  });

  it("no se manda lo que ya está igual, y sí lo que cambia", () => {
    expect(leadWriteNeeded([fila()], { inbound_count: 5, district: "Surco", cart_value: 89 })).toBe(false);
    expect(leadWriteNeeded([fila()], { inbound_count: 6 })).toBe(true);
    expect(leadWriteNeeded([fila()], { district: "surco" })).toBe(true);
    // El monto es `numeric`: «89.00» y 89 son lo mismo; «89.50» no.
    expect(leadWriteNeeded([fila({ cart_value: "89.00" })], { cart_value: 89 })).toBe(false);
    expect(leadWriteNeeded([fila({ cart_value: "89.50" })], { cart_value: 89 })).toBe(true);
    expect(leadWriteNeeded([fila()], {})).toBe(false);
  });

  it("repite el filtro del update: si no puede coincidir con ninguna fila, no se manda", () => {
    const sinBorrador = (r: LeadWriteState) => r.draft_order_gid == null;
    expect(leadWriteNeeded([fila({ draft_order_gid: "gid://1" })], { district: "Ate" }, sinBorrador)).toBe(false);
    expect(leadWriteNeeded([fila()], { first_inbound_text: "Hola" }, (r) => r.first_inbound_text == null)).toBe(false);
    expect(leadWriteNeeded([fila({ first_inbound_text: null })], { first_inbound_text: "Hola" }, (r) => r.first_inbound_text == null)).toBe(true);
    // Con dos leads en la conversación basta que uno lo necesite.
    expect(leadWriteNeeded([fila(), fila({ source: null })], { source: "meta_ad", ad_id: "x" }, (r) => r.source == null)).toBe(true);
    expect(leadWriteNeeded([fila(), fila()], { source: "meta_ad", ad_id: "x" }, (r) => r.source == null)).toBe(false);
  });

  it("ante la duda, se escribe", () => {
    expect(leadWriteNeeded(null, { inbound_count: 5 })).toBe(true);
    expect(leadWriteNeeded([], { inbound_count: 5 })).toBe(true);
    // Una columna que no se leyó: no se puede comparar.
    expect(leadWriteNeeded([fila()], { columna_nueva: 1 })).toBe(true);
  });

  it("lo recién escrito cuenta para el siguiente update de la misma conversación", () => {
    const filas = [fila({ district: "Santa Anita" }), fila({ draft_order_gid: "gid://1", district: "Breña" })];
    const sinBorrador = (r: LeadWriteState) => r.draft_order_gid == null;
    noteLeadWrite(filas, { district: "Ate" }, sinBorrador);
    expect(filas.map((f) => f.district)).toEqual(["Ate", "Breña"]);
    // La ubicación de la web tiene que volver a escribirse sobre «Ate».
    expect(leadWriteNeeded(filas, { district: "Santa Anita" }, sinBorrador)).toBe(true);
    noteLeadWrite(null, { district: "x" });
  });

  it("se leen las columnas que los updates tocan, de a 20", () => {
    for (const col of ["draft_order_gid", "inbound_count", "district", "cart_value", "cart_item_count", "cart_summary", "region", "province", "first_inbound_text", "last_product_handle", "source"]) {
      expect(LEAD_WRITE_STATE_COLUMNS.split(","), col).toContain(col);
    }
    expect(LEAD_WRITE_STATE_CHUNK).toBe(20);
  });
});

describe("el enriquecimiento, a ciegas y comparando", () => {
  it("deja los leads IGUAL, con la mitad de updates en la primera pasada y ninguno después", async () => {
    const ciegas = fakeDb(escenario());
    const viendo = fakeDb(escenario());

    const u1Ciegas = await pasada(ciegas, true);
    const u1Viendo = await pasada(viendo, false);
    expect(comoEnBase(viendo.rows)).toEqual(comoEnBase(ciegas.rows));
    expect(u1Viendo.length).toBeLessThan(u1Ciegas.length);

    // Lo que tenía que cambiar, cambió.
    const por = (id: string) => viendo.rows.find((r) => r.id === id)!;
    expect(por("L2").inbound_count).toBe(7);
    expect(por("L3")).toMatchObject({ district: "Breña", first_inbound_text: "Hola, info del shilajit" });
    expect(por("L4")).toMatchObject({ district: "Santa Anita", region: "Lima (provincia)", province: "Lima" });
    expect(por("L5a")).toMatchObject({ source: "meta_ad", ad_id: "ad-9" });
    expect(por("L5b")).toMatchObject({ source: "meta_ad", ad_id: "ad-1" });
    expect(por("L6").last_product_handle).toBe("beewax");
    expect(por("L7")).toMatchObject({ status: "yape_por_verificar", category: "hot", needs_attention: true });

    // Segunda pasada, mismas conversaciones: a ciegas vuelve a escribir todo.
    const u2Ciegas = await pasada(ciegas, true);
    const u2Viendo = await pasada(viendo, false);
    expect(comoEnBase(viendo.rows)).toEqual(comoEnBase(ciegas.rows));
    expect(u2Ciegas.length).toBeGreaterThanOrEqual(20);
    // Comparando quedan tres, los mismos de antes:
    //   - L4: el chat dice «Ate» y la web «Santa Anita», y esos dos updates se
    //     pisan en cada pasada (uno escribe, el otro repone);
    //   - L7: el aviso de Yape no se tocó (se manda siempre, con su filtro
    //     `status = nuevo`): es dinero, y ahí no se ahorra una escritura.
    expect(u2Viendo.map((c) => [c.filters.find(([, col]) => col === "kapso_conversation_id")![2], Object.keys(c.patch!).sort().join(",")])).toEqual([
      ["c4", "cart_item_count,cart_summary,cart_value,district,inbound_count"],
      ["c4", "district,province,region"],
      ["c7", "category,needs_attention,status"],
    ]);
  });

  it("lo que ya está al día no manda ni un update", async () => {
    h.signals = new Map([["c1", signal()]]);
    const db = fakeDb([lead("L1", "c1")]);
    expect(await pasada(db, false)).toEqual([]);
    // Una lectura para saberlo, no cinco escrituras.
    const lecturas = db.calls.filter((c) => c.table === "leads" && c.op === "select" && c.filters.some(([k, col]) => k === "in" && col === "kapso_conversation_id"));
    expect(lecturas).toHaveLength(1);
    // A ciegas eran tres: el contenido, el primer mensaje (contra un filtro que
    // ya no coincide) y el último producto.
    expect(await pasada(fakeDb([lead("L1", "c1")]), true)).toHaveLength(3);
  });

  it("el reloj de la rotación se escribe en cada conversación, cambie o no", async () => {
    h.catalogue = [{ id: "p1" }];
    const db = fakeDb(escenario());
    await pasada(db, false);
    expect(h.clock.mock.calls.map((c) => (c as unknown[])[2]).sort()).toEqual(["c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
  });

  it("si no se puede leer el estado, escribe como siempre", () => {
    const src = readFileSync(resolve(process.cwd(), "lib/lead-enrich-writes.ts"), "utf8");
    expect(src).toContain("if (error || !Array.isArray(data)) return null;");
    expect(src).toContain("if (!rows || !rows.length) return true;");
    const ingest = readFileSync(resolve(process.cwd(), "lib/leads-ingest.ts"), "utf8");
    expect(ingest).toContain("const rows = known?.get(convId) ?? null;");
    expect(ingest).toContain("known = await loadLeadWriteState(admin, storeId, turn.slice(index, index + LEAD_WRITE_STATE_CHUNK));");
    expect(ingest).toContain("noteLeadWrite(rows, patch, sinBorrador);");
  });
});
