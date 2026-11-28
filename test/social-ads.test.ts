// Comentarios en publicaciones oscuras de anuncios (revisión de la integración
// con Zernio, 28-11-2026; MOM §25.4): Zernio no manda el id del anuncio y Kapta
// lo busca por la publicación.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const listAdsByPost = vi.fn();
const failing: { impl: null | (() => Promise<never>) } = { impl: null };
vi.mock("@/lib/zernio", () => ({
  zernio: { listAdsByPost: (...a: unknown[]) => (failing.impl ? failing.impl() : listAdsByPost(...a)) },
  zernioConfigured: () => true,
  ZernioError: class extends Error { status = 0; code = null; },
}));
import { adIdForPost } from "@/lib/social-ads";
import { normalizeZernioEvent } from "@/lib/social-inbox";

/** Un cliente de Supabase de mentira: toda consulta devuelve `data`. */
function fakeAdmin(data: unknown = null) {
  const chain: Record<string, unknown> = {};
  const self = new Proxy(chain, { get: (_t, k) => (k === "then" ? undefined : k === "maybeSingle" ? async () => ({ data }) : () => self) });
  return { from: () => self } as never;
}

describe("el anuncio de una publicación oscura", () => {
  beforeEach(() => listAdsByPost.mockReset());

  it("se busca por la publicación ({pageId}_{postId}) y devuelve el id de Meta", async () => {
    listAdsByPost.mockResolvedValue({ ads: [{ _id: "z1", platformAdId: "120201234567890" }] });
    expect(await adIdForPost(fakeAdmin(), "facebook", "111_222")).toBe("120201234567890");
    expect(listAdsByPost).toHaveBeenCalledWith({ effectiveObjectStoryId: "111_222" });
  });

  it("si otro comentario de la misma publicación ya lo tiene, no pregunta a Zernio", async () => {
    expect(await adIdForPost(fakeAdmin({ ad_id: "999" }), "facebook", "111_333")).toBe("999");
    expect(listAdsByPost).not.toHaveBeenCalled();
  });

  it("sin la cuenta de anuncios conectada (error) devuelve null y no reintenta en una hora", async () => {
    // Sin vi.fn: el error lo lanza una función normal (vitest 4 reporta los errores de los mocks).
    let calls = 0;
    failing.impl = async () => { calls++; throw new Error("422 ads_connection_required"); };
    expect(await adIdForPost(fakeAdmin(), "facebook", "111_444")).toBeNull();
    expect(await adIdForPost(fakeAdmin(), "facebook", "111_444")).toBeNull();
    expect(calls).toBe(1);
    failing.impl = null;
  });

  it("el aviso marca el comentario como de anuncio aunque no traiga id", () => {
    const ev = normalizeZernioEvent({
      id: "e1", event: "comment.received", account: { accountId: "a1", platform: "facebook" },
      comment: { id: "c1", platform: "facebook", platformPostId: "111_222", text: "precio", author: { id: "u", name: "Ana" }, ad: { isDarkPost: true, promotionStatus: "inactive" } },
      post: { platformPostId: "111_222", content: "Nattokinase" },
    });
    expect(ev?.kind === "comment" && ev.comment.isAd).toBe(true);
    expect(ev?.kind === "comment" && ev.comment.adId).toBeNull();
  });

  it("el webhook lo busca antes de responder y «Sincronizar redes» completa los anteriores", () => {
    expect(readFileSync("app/api/webhooks/zernio/route.ts", "utf8")).toContain("normalized.comment.isAd && !normalized.comment.adId) await enrichThreadAd");
    expect(readFileSync("app/dashboard/leads/redes/actions.ts", "utf8")).toContain("await backfillDarkPostAds(admin)");
  });
});
