import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createServerSupabaseMock } = vi.hoisted(() => ({
  createServerSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  createServerSupabase: createServerSupabaseMock,
  createAdminSupabase: vi.fn(),
}));

import { getConversationSummary } from "@/lib/access";
import { conversationalFunnel, funnelFineLink, summarizeConversations } from "@/lib/metrics";
import type { ConversationRow, OrderRow } from "@/lib/types";

// El Consolidado ya no baja las conversaciones del periodo (owner, 16-12-2026:
// «mucho en cargarlo de consolidado, demasiado»): pide su resumen a la base
// (`dashboard_conversation_summary`, 0384). Estas pruebas fijan que el tablero
// dice lo mismo con el resumen que con las filas.

const conv = (id: string, messages: number): ConversationRow =>
  ({ id: `row-${id}`, store_id: "s1", kapso_conversation_id: id, started_at: "2026-12-10T15:00:00Z", message_count: messages }) as unknown as ConversationRow;
const order = (id: string, convId: string | null): OrderRow =>
  ({ id, store_id: "s1", kapso_conversation_id: convId, created_at: "2026-12-10T16:00:00Z", cancelled_at: null, total_amount: 100 }) as unknown as OrderRow;

describe("resumen de conversaciones = filas", () => {
  const rows = [conv("c1", 4), conv("c2", 7), conv("c3", 1)];
  const orders = [order("o1", "c1"), order("o2", "c1"), order("o3", "cx"), order("o4", null)];

  it("«Pedidos del bot emparejados» da lo mismo con el resumen", () => {
    const summary = summarizeConversations(rows, orders.map((o) => o.kapso_conversation_id));
    expect(summary).toEqual({ count: 3, messages: 12, matchedIds: ["c1"] });
    expect(funnelFineLink(orders, summary)).toEqual(funnelFineLink(orders, rows));
  });

  it("el embudo usa el total y los mensajes del resumen", () => {
    const summary = summarizeConversations(rows, []);
    const fromRows = conversationalFunnel({ conversations: rows, leads: [], orders });
    const fromSummary = conversationalFunnel({ conversations: summary, leads: [], orders });
    expect(fromSummary).toEqual(fromRows);
    expect(fromSummary.find((s) => s.key === "conversaciones")?.value).toBe(3);
    expect(fromSummary.find((s) => s.key === "mensajes")?.value).toBe(12);
  });
});

describe("getConversationSummary", () => {
  beforeEach(() => createServerSupabaseMock.mockReset());

  it("una llamada por tienda, en su día local, y suma los resultados", async () => {
    const calls: Record<string, unknown>[] = [];
    createServerSupabaseMock.mockResolvedValue({
      rpc: async (name: string, args: Record<string, unknown>) => {
        expect(name).toBe("dashboard_conversation_summary");
        calls.push(args);
        return args.p_store === "s1"
          ? { data: { count: 10, messages: 40, matched: ["c1", "c2"] }, error: null }
          : { data: { count: 5, messages: 9, matched: ["c2", "c9"] }, error: null };
      },
      from: () => {
        throw new Error("no debería leer las filas");
      },
    });

    const summary = await getConversationSummary(["s1", "s2", "s1"], { from: "2026-12-15", to: "2026-12-15" }, { s1: "America/Lima", s2: "America/Lima" }, ["c1", null, "c2", "c9", "c1"]);

    expect(summary.count).toBe(15);
    expect(summary.messages).toBe(49);
    expect([...summary.matchedIds].sort()).toEqual(["c1", "c2", "c9"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      p_start: "2026-12-15T05:00:00.000Z",
      p_end: "2026-12-16T04:59:59.999999Z",
      p_conv_ids: ["c1", "c2", "c9"],
    });
  });

  it("sin la 0384 vuelve a las filas, como antes", async () => {
    createServerSupabaseMock.mockResolvedValue({
      rpc: async () => ({ data: null, error: { message: "Could not find the function public.dashboard_conversation_summary" } }),
      from: () => {
        const q = {
          select: () => q,
          eq: () => q,
          gte: () => q,
          lte: () => q,
          or: () => q,
          order: () => q,
          limit: async () => ({
            data: [
              { id: "r1", store_id: "s1", kapso_conversation_id: "c1", started_at: "2026-12-15T15:00:00+00:00", message_count: 3 },
              { id: "r2", store_id: "s1", kapso_conversation_id: "c2", started_at: "2026-12-15T14:00:00+00:00", message_count: 2 },
            ],
            error: null,
          }),
        };
        return q;
      },
    });

    const summary = await getConversationSummary(["s1"], { from: "2026-12-15", to: "2026-12-15" }, { s1: "America/Lima" }, ["c2", "c7"]);

    expect(summary).toEqual({ count: 2, messages: 5, matchedIds: ["c2"] });
  });

  it("sin tiendas no consulta nada", async () => {
    expect(await getConversationSummary([], { from: "2026-12-15", to: "2026-12-15" }, {}, ["c1"])).toEqual({ count: 0, messages: 0, matchedIds: [] });
    expect(createServerSupabaseMock).not.toHaveBeenCalled();
  });

  it("el cruce con los pedidos va por el índice único, no comparando cada conversación (0385)", () => {
    const sql = readFileSync(resolve(process.cwd(), "db/migrations/0385_dashboard_conversation_summary_join.sql"), "utf8");
    expect(sql).toContain("from unnest(coalesce(p_conv_ids, '{}')) as ids(id)");
    expect(sql).toContain("join conversations c on c.store_id = p_store and c.kapso_conversation_id = ids.id");
    expect(sql).not.toMatch(/security\s+definer/i);
    expect(sql).toContain("to authenticated, service_role;");
  });

  it("la función corre con la RLS de quien mira y solo para usuarios con sesión", () => {
    const sql = readFileSync(resolve(process.cwd(), "db/migrations/0384_dashboard_conversation_summary.sql"), "utf8");
    expect(sql).not.toMatch(/security\s+definer/i);
    expect(sql).toContain("from public, anon;");
    expect(sql).toContain("to authenticated, service_role;");
  });
});

describe("leads del tablero: solo las columnas que usa (16-12-2026)", () => {
  it("pérdidas, carritos, ventas por número y embudo dan lo mismo con las 12 columnas que con la ficha entera", async () => {
    const { DASHBOARD_LEAD_COLUMNS } = await import("@/lib/access");
    const { cartRecovery, leadsByWaNumber, lossReasons } = await import("@/lib/metrics");
    const cols = DASHBOARD_LEAD_COLUMNS.split(",");
    const statuses = ["nuevo", "contactado", "datos", "yape_por_verificar", "no_contesta", "descartado"];
    const full = Array.from({ length: 60 }, (_, i) => ({
      id: `l${i}`,
      store_id: "s1",
      phone: `5190000${String(i % 20).padStart(4, "0")}`,
      wa_id: `wa${i}`,
      name: `Clienta ${i}`,
      email: null,
      first_seen_at: "2026-12-01T10:00:00Z",
      last_interaction_at: `2026-12-${String(1 + (i % 28)).padStart(2, "0")}T12:00:00Z`,
      kapso_conversation_id: `c${i}`,
      handoff_reason: i % 3 ? "precio" : null,
      handoff_at: null,
      category: ["open", "hot", "won", "lost"][i % 4],
      status: statuses[i % statuses.length],
      needs_attention: i % 2 === 0,
      order_id: i % 5 === 0 ? `o${i}` : null,
      has_order: i % 5 === 0,
      source: ["meta_ad", "cod_cart", null, "web"][i % 4],
      ad_id: `ad${i % 3}`,
      ad_headline: "Anuncio",
      wa_phone_number_id: `n${i % 2}`,
      cart_value: i % 4 === 1 ? 120 : null,
      draft_order_gid: i % 7 === 0 ? `gid://shopify/DraftOrder/${i}` : null,
      draft_order_status: i % 14 === 0 ? "completed" : i % 7 === 0 ? "open" : null,
    })) as unknown as import("@/lib/types").LeadRow[];
    const slim = full.map((l) => Object.fromEntries(cols.map((c) => [c, (l as unknown as Record<string, unknown>)[c]]))) as unknown as typeof full;
    const orders = [order("o0", null), { ...order("o5", null), customer_phone: "51900000005" } as OrderRow];
    expect(lossReasons(slim)).toEqual(lossReasons(full));
    expect(cartRecovery(slim, orders)).toEqual(cartRecovery(full, orders));
    expect(leadsByWaNumber(slim, orders)).toEqual(leadsByWaNumber(full, orders));
    const summary = { count: 10, messages: 30, matchedIds: [] };
    expect(conversationalFunnel({ conversations: summary, leads: slim, orders })).toEqual(
      conversationalFunnel({ conversations: summary, leads: full, orders }),
    );
  });
});
