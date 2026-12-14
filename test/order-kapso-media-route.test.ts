// La ruta que entrega las fotos de la pestaña «Kapso» de la ficha (MOM §25,
// 14-12-2026): GET /api/pedidos/<pedido>/kapso-media?u=<archivo en Kapso>.
// Solo a quien puede leer el pedido, con la clave de la tienda de ESE pedido,
// y solo un archivo guardado en Kapso. Sin red ni base real.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const BLOB = "https://app.kapso.ai/rails/active_storage/blobs/redirect/eyJfcmFpbHMi--b0d3d43d/image_431ce8e72d0f.jpeg";

const h = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  order: { store_id: "store-1" } as { store_id: string } | null,
  creds: { kapso_api_key: "kk" } as Record<string, unknown> | null,
  credsFor: [] as unknown[],
  orderFilter: [] as unknown[],
  relay: vi.fn(async () => new Response("img", { status: 200, headers: { "content-type": "image/jpeg" } })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  createAdminSupabase: () => ({}),
  createServerSupabase: async () => ({
    auth: { getUser: async () => ({ data: { user: h.user } }) },
    from: (table: string) => {
      const b = {
        select: () => b,
        eq: (...args: unknown[]) => {
          h.orderFilter.push([table, ...args]);
          return b;
        },
        maybeSingle: async () => ({ data: table === "order_master" ? h.order : null, error: null }),
      };
      return b;
    },
  }),
}));
vi.mock("@/lib/ingest", () => ({
  getStoreCreds: async (storeId: string, _admin: unknown, opts: unknown) => {
    h.credsFor.push([storeId, opts]);
    return h.creds;
  },
}));
vi.mock("@/lib/kapso-media-relay", async (orig) => ({
  ...(await orig<typeof import("@/lib/kapso-media-relay")>()),
  relayKapsoMedia: h.relay,
}));

describe("la ruta de la foto", () => {
  const req = (u: string | null) =>
    new NextRequest(`http://localhost/api/pedidos/o-1/kapso-media${u === null ? "" : `?u=${encodeURIComponent(u)}`}`);
  const params = { params: Promise.resolve({ orderId: "o-1" }) };

  beforeEach(() => {
    h.user = { id: "u1" };
    h.order = { store_id: "store-1" };
    h.creds = { kapso_api_key: "kk" };
    h.credsFor = [];
    h.orderFilter = [];
    h.relay.mockClear();
  });

  it("a quien puede leer el pedido, con la clave de la tienda del pedido", async () => {
    const { GET } = await import("@/app/api/pedidos/[orderId]/kapso-media/route");
    const res = await GET(req(BLOB), params);
    expect(res.status).toBe(200);
    expect(h.orderFilter).toContainEqual(["order_master", "order_id", "o-1"]);
    expect(h.credsFor).toEqual([["store-1", { renewOwnApp: false }]]);
    expect(h.relay).toHaveBeenCalledTimes(1);
    const [target, key] = h.relay.mock.calls[0] as unknown as [URL, string];
    expect(target.toString()).toBe(BLOB);
    expect(key).toBe("kk");
  });

  it("otra dirección, sin sesión, sin acceso o sin Kapso: no pide nada a Kapso", async () => {
    const { GET } = await import("@/app/api/pedidos/[orderId]/kapso-media/route");
    expect((await GET(req("https://api.kapso.ai/platform/v1/whatsapp/conversations"), params)).status).toBe(400);
    expect((await GET(req(null), params)).status).toBe(400);
    h.user = null;
    expect((await GET(req(BLOB), params)).status).toBe(401);
    h.user = { id: "u1" };
    h.order = null;
    expect((await GET(req(BLOB), params)).status).toBe(404);
    h.order = { store_id: "store-1" };
    h.creds = null;
    expect((await GET(req(BLOB), params)).status).toBe(404);
    expect(h.relay).not.toHaveBeenCalled();
  });
});
