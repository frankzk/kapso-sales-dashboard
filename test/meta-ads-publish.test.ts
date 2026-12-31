import { describe, expect, it } from "vitest";
import {
  AD_REVIEW_GONE,
  adNameFromFile,
  adReviewOf,
  adsManagerAdSetUrl,
  applyCopyOverrides,
  buildImageCreative,
  buildVideoCreative,
  copyAdSetPaused,
  countAdReviews,
  createAdCreative,
  createPausedAd,
  findAdByName,
  finishVideoUpload,
  imageFileName,
  imageSpecWarnings,
  listAdSetReview,
  listPublishAdSets,
  listPublishAds,
  listPublishCampaigns,
  metaErrorText,
  metaTokenPermissions,
  metaUsageFrom,
  minorToMajor,
  nameAdSet,
  PAGE_PERMISSIONS,
  readPublishAdSet,
  readPublishCampaign,
  startVideoUpload,
  templateSummary,
  transferVideoChunk,
  uploadImageToMeta,
  videoSpecUnknown,
  videoSpecWarnings,
  videoStatus,
  videoThumbnail,
  VIDEO_LIMITS,
  type TemplateCreative,
} from "@/lib/meta-ads-publish";

interface Seen {
  url: string;
  method: string;
  body: URLSearchParams | FormData | null;
}

/** Un fetch de mentira que responde en orden y recuerda qué le pidieron. */
function fakeFetch(responses: { status?: number; json: unknown }[]) {
  const seen: Seen[] = [];
  let index = 0;
  const impl = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? "GET", body: (init?.body as URLSearchParams | FormData | undefined) ?? null });
    const response = responses[Math.min(index++, responses.length - 1)]!;
    const status = response.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => response.json };
  }) as unknown as typeof fetch;
  return { impl, seen };
}

const opts = (fetchImpl: typeof fetch) => ({ fetchImpl, baseUrl: "https://graph.test/v21.0", videoBaseUrl: "https://video.test/v21.0" });
const form = (seen: Seen) => seen.body as URLSearchParams;

const VIDEO = { videoId: "999", thumbnailUrl: "https://cdn.test/999.jpg", name: "SBD_13" };

const videoTemplate = (): TemplateCreative => ({
  id: "1",
  name: "modelo",
  object_story_spec: {
    page_id: "PAGE",
    instagram_user_id: "IG",
    video_data: {
      video_id: "111",
      image_hash: "HASH",
      message: "Texto principal",
      title: "Título",
      link_description: "Descripción",
      call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/r-alpha" } },
    },
  },
  asset_feed_spec: null,
  url_tags: "utm_source=meta",
});

describe("metaErrorText", () => {
  it("junta lo que Meta le dice a la persona con el detalle técnico y el código", () => {
    expect(
      metaErrorText(
        {
          error: {
            message: "Invalid parameter",
            error_user_title: "No se puede usar la página",
            error_user_msg: "La página no está conectada",
            code: 100,
            error_subcode: 1885183,
          },
        },
        400,
      ),
    ).toBe("No se puede usar la página: La página no está conectada — Invalid parameter (código 100/1885183)");
  });

  it("sin cuerpo de error dice solo el estado HTTP", () => {
    expect(metaErrorText(null, 502)).toBe("Meta respondió HTTP 502");
    expect(metaErrorText({ error: { message: "(#200) Permissions error", code: 200 } }, 403)).toBe("(#200) Permissions error (código 200)");
  });
});

describe("el token nunca viaja donde se pueda ver", () => {
  it("en una escritura va en el cuerpo, no en la URL", async () => {
    const { impl, seen } = fakeFetch([{ json: { copied_adset_id: "NEW" } }]);
    await copyAdSetPaused("SECRETO", "SET", "CAMP", opts(impl));
    expect(seen[0]!.url).not.toContain("SECRETO");
    expect(form(seen[0]!).get("access_token")).toBe("SECRETO");
  });

  it("un error de Meta o de red no lo repite", async () => {
    const rejected = fakeFetch([{ status: 400, json: { error: { message: "Bad", code: 100 } } }]);
    const a = await listPublishCampaigns("SECRETO", "123", opts(rejected.impl));
    expect(a).toMatchObject({ ok: false, error: "Bad (código 100)" });
    const down = (async () => {
      throw new Error("connect ECONNREFUSED https://graph.test/?access_token=SECRETO");
    }) as unknown as typeof fetch;
    const b = await listPublishCampaigns("SECRETO", "123", opts(down));
    expect(b).toMatchObject({ ok: false, transient: true });
    expect(JSON.stringify([a, b])).not.toContain("SECRETO");
  });

  it("sin token no llama a Meta", async () => {
    const { impl, seen } = fakeFetch([{ json: {} }]);
    expect(await copyAdSetPaused("  ", "SET", "CAMP", opts(impl))).toMatchObject({ ok: false });
    expect(seen).toHaveLength(0);
  });
});

describe("qué errores valen un reintento", () => {
  it("límite de llamadas y fallos del servidor sí; un parámetro inválido no", async () => {
    const limit = await copyAdSetPaused("T", "S", "C", opts(fakeFetch([{ status: 400, json: { error: { message: "limit", code: 17 } } }]).impl));
    const server = await copyAdSetPaused("T", "S", "C", opts(fakeFetch([{ status: 503, json: null }]).impl));
    const flagged = await copyAdSetPaused("T", "S", "C", opts(fakeFetch([{ status: 400, json: { error: { message: "x", code: 999, is_transient: true } } }]).impl));
    const invalid = await copyAdSetPaused("T", "S", "C", opts(fakeFetch([{ status: 400, json: { error: { message: "bad", code: 100 } } }]).impl));
    expect([limit, server, flagged, invalid].map((r) => (r.ok ? null : Boolean(r.transient)))).toEqual([true, true, true, false]);
  });
});

describe("metaTokenPermissions", () => {
  it("puede publicar solo con ads_management concedido", async () => {
    const yes = await metaTokenPermissions(
      "T",
      opts(
        fakeFetch([
          {
            json: {
              data: [
                { permission: "ads_read", status: "granted" },
                { permission: "ads_management", status: "granted" },
                { permission: "pages_show_list", status: "declined" },
              ],
            },
          },
        ]).impl,
      ),
    );
    expect(yes).toEqual({
      ok: true,
      granted: ["ads_management", "ads_read"],
      canPublish: true,
      // Puede publicar, pero se avisa: le faltan los dos permisos de página.
      missingPage: ["pages_manage_ads", "pages_read_engagement"],
    });

    const no = await metaTokenPermissions(
      "T",
      opts(
        fakeFetch([
          {
            json: {
              data: [
                { permission: "ads_read", status: "granted" },
                { permission: "ads_management", status: "declined" },
              ],
            },
          },
        ]).impl,
      ),
    );
    expect(no).toMatchObject({ ok: true, canPublish: false });
  });

  it("los permisos de página que faltan se avisan, uno por uno", async () => {
    const read = (granted: string[]) =>
      metaTokenPermissions("T", opts(fakeFetch([{ json: { data: granted.map((permission) => ({ permission, status: "granted" })) } }]).impl));

    expect(PAGE_PERMISSIONS).toEqual(["pages_manage_ads", "pages_read_engagement"]);
    expect(await read(["ads_management", "pages_manage_ads", "pages_read_engagement", "pages_show_list"])).toMatchObject({ canPublish: true, missingPage: [] });
    expect(await read(["ads_management", "pages_read_engagement"])).toMatchObject({ canPublish: true, missingPage: ["pages_manage_ads"] });
    // Un permiso rechazado cuenta como que falta.
    const declined = await metaTokenPermissions(
      "T",
      opts(
        fakeFetch([
          {
            json: {
              data: [
                { permission: "ads_management", status: "granted" },
                { permission: "pages_manage_ads", status: "granted" },
                { permission: "pages_read_engagement", status: "declined" },
              ],
            },
          },
        ]).impl,
      ),
    );
    expect(declined).toMatchObject({ missingPage: ["pages_read_engagement"] });
  });
});

describe("buildVideoCreative — el creativo del modelo con otro video", () => {
  it("anuncio de video: cambia el video y la miniatura, conserva todo lo demás", () => {
    const template = videoTemplate();
    const built = buildVideoCreative(template, VIDEO);
    expect(built).toEqual({
      ok: true,
      params: {
        name: "SBD_13",
        object_story_spec: {
          page_id: "PAGE",
          instagram_user_id: "IG",
          video_data: {
            video_id: "999",
            image_url: "https://cdn.test/999.jpg",
            message: "Texto principal",
            title: "Título",
            link_description: "Descripción",
            call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/r-alpha" } },
          },
        },
        url_tags: "utm_source=meta",
      },
    });
    // No toca el modelo guardado: los 24 videos parten del mismo.
    expect(template.object_story_spec!.video_data.video_id).toBe("111");
    expect(template.object_story_spec!.video_data.image_hash).toBe("HASH");
  });

  it("anuncio de imagen: pasa a video con el mismo texto, título, botón y URL", () => {
    const built = buildVideoCreative(
      {
        id: "1",
        name: null,
        object_story_spec: {
          page_id: "PAGE",
          link_data: {
            link: "https://kenku.pe/r-alpha",
            message: "Texto",
            name: "Título",
            description: "Desc",
            image_hash: "HASH",
            call_to_action: { type: "ORDER_NOW" },
          },
        },
        asset_feed_spec: null,
        url_tags: null,
      },
      VIDEO,
    );
    expect(built.ok && built.params.object_story_spec).toEqual({
      page_id: "PAGE",
      video_data: {
        video_id: "999",
        image_url: "https://cdn.test/999.jpg",
        message: "Texto",
        title: "Título",
        link_description: "Desc",
        call_to_action: { type: "ORDER_NOW", value: { link: "https://kenku.pe/r-alpha" } },
      },
    });
    expect(built.ok && "url_tags" in built.params).toBe(false);
  });

  it("anuncio de imagen a WhatsApp: conserva el destino y el saludo que abre el chat", () => {
    const welcome = JSON.stringify({ type: "VISUAL_EDITOR", version: 2, text_format: { message: { text: "Hola" } } });
    const built = buildVideoCreative(
      {
        id: "1",
        name: null,
        object_story_spec: {
          page_id: "PAGE",
          instagram_user_id: "IG",
          link_data: {
            link: "https://api.whatsapp.com/send",
            message: "Texto",
            image_hash: "HASH",
            call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } },
            page_welcome_message: welcome,
          },
        },
        asset_feed_spec: null,
        url_tags: null,
      },
      VIDEO,
    );
    expect(built.ok && built.params.object_story_spec).toEqual({
      page_id: "PAGE",
      instagram_user_id: "IG",
      video_data: {
        video_id: "999",
        image_url: "https://cdn.test/999.jpg",
        message: "Texto",
        call_to_action: {
          type: "WHATSAPP_MESSAGE",
          value: { app_destination: "WHATSAPP", link: "https://api.whatsapp.com/send" },
        },
        page_welcome_message: welcome,
      },
    });
  });

  it("anuncio con varios textos: los conserva todos y cambia solo el video", () => {
    const built = buildVideoCreative(
      {
        id: "1",
        name: null,
        object_story_spec: { page_id: "PAGE", instagram_user_id: "IG" },
        asset_feed_spec: {
          videos: [{ video_id: "111", thumbnail_hash: "H", adlabels: [{ name: "v" }] }],
          bodies: [{ text: "Texto A", adlabels: [{ name: "a", id: "1" }] }, { text: "Texto B" }],
          titles: [{ text: "Título A" }],
          descriptions: [{ text: "Desc" }],
          link_urls: [{ website_url: "https://kenku.pe/r-alpha", display_url: "kenku.pe" }],
          call_to_action_types: ["SHOP_NOW"],
          ad_formats: ["SINGLE_VIDEO"],
          optimization_type: "DEGREES_OF_FREEDOM",
        },
        url_tags: "utm_id={{campaign.id}}",
      },
      VIDEO,
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.params.object_story_spec).toEqual({ page_id: "PAGE", instagram_user_id: "IG" });
    expect(built.params.asset_feed_spec).toEqual({
      videos: [{ video_id: "999", thumbnail_url: "https://cdn.test/999.jpg" }],
      bodies: [{ text: "Texto A" }, { text: "Texto B" }],
      titles: [{ text: "Título A" }],
      descriptions: [{ text: "Desc" }],
      link_urls: [{ website_url: "https://kenku.pe/r-alpha", display_url: "kenku.pe" }],
      call_to_action_types: ["SHOP_NOW"],
      ad_formats: ["SINGLE_VIDEO"],
      optimization_type: "DEGREES_OF_FREEDOM",
    });
  });

  it("varios textos sobre una imagen: la imagen sale y el formato pasa a video", () => {
    const built = buildVideoCreative(
      {
        id: "1",
        name: null,
        object_story_spec: { page_id: "PAGE", link_data: { link: "https://kenku.pe/x", image_hash: "H" } },
        asset_feed_spec: {
          images: [{ hash: "H" }],
          bodies: [{ text: "A" }],
          link_urls: [{ website_url: "https://kenku.pe/x" }],
          ad_formats: ["SINGLE_IMAGE"],
        },
        url_tags: null,
      },
      VIDEO,
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const feed = built.params.asset_feed_spec as Record<string, unknown>;
    expect(feed.images).toBeUndefined();
    expect(feed.videos).toEqual([{ video_id: "999", thumbnail_url: "https://cdn.test/999.jpg" }]);
    expect(feed.ad_formats).toEqual(["SINGLE_VIDEO"]);
    expect(built.params.object_story_spec).toEqual({ page_id: "PAGE" });
  });

  it("no copia las mejoras automáticas del creativo", () => {
    const template = { ...videoTemplate(), degrees_of_freedom_spec: { creative_features_spec: { standard_enhancements: { enroll_status: "OPT_IN" } } } };
    const built = buildVideoCreative(template as TemplateCreative, VIDEO);
    expect(JSON.stringify(built)).not.toContain("degrees_of_freedom_spec");
  });

  it.each([
    ["una publicación ya hecha", { object_story_spec: null }, "publicación ya hecha"],
    ["un anuncio de catálogo", { object_story_spec: { page_id: "P", template_data: { link: "x" } } }, "catálogo"],
    ["una publicación de foto", { object_story_spec: { page_id: "P", photo_data: { image_hash: "h" } } }, "foto o texto"],
    [
      "un carrusel",
      { object_story_spec: { page_id: "P", link_data: { link: "https://x.pe", child_attachments: [{ link: "https://x.pe/1" }] } } },
      "carrusel",
    ],
    [
      "un anuncio que cambia por ubicación",
      { object_story_spec: { page_id: "P" }, asset_feed_spec: { videos: [{ video_id: "1" }], asset_customization_rules: [{ priority: 1 }] } },
      "ubicación",
    ],
    ["un anuncio sin URL de destino", { object_story_spec: { page_id: "P", link_data: { message: "hola" } } }, "URL de destino"],
    ["un anuncio del que Meta no dice nada", { object_story_spec: { page_id: "P" } }, "no devolvió"],
  ])("rechaza %s diciendo por qué", (_label, patch, reason) => {
    const built = buildVideoCreative({ id: "1", name: null, asset_feed_spec: null, url_tags: null, ...patch } as TemplateCreative, VIDEO);
    expect(built.ok).toBe(false);
    expect(!built.ok && built.error).toContain(reason);
  });

  it("no arma nada sin un video de Meta y su miniatura", () => {
    expect(buildVideoCreative(videoTemplate(), { ...VIDEO, videoId: "" }).ok).toBe(false);
    expect(buildVideoCreative(videoTemplate(), { ...VIDEO, thumbnailUrl: "" })).toEqual({ ok: false, error: "El video todavía no tiene miniatura." });
  });
});

describe("templateSummary", () => {
  it("dice qué se va a reutilizar, venga de donde venga", () => {
    expect(templateSummary(videoTemplate())).toEqual({
      pageId: "PAGE",
      instagramId: "IG",
      bodies: ["Texto principal"],
      titles: ["Título"],
      descriptions: ["Descripción"],
      link: "https://kenku.pe/r-alpha",
      cta: "SHOP_NOW",
      urlTags: "utm_source=meta",
    });
    const feed = templateSummary({
      id: "1",
      name: null,
      object_story_spec: { page_id: "PAGE" },
      asset_feed_spec: {
        bodies: [{ text: "A" }, { text: "B" }, { text: "A" }],
        titles: [{ text: "T" }],
        link_urls: [{ website_url: "https://kenku.pe/x" }],
        call_to_action_types: ["ORDER_NOW"],
      },
      url_tags: null,
    });
    expect(feed.bodies).toEqual(["A", "B"]);
    expect(feed.link).toBe("https://kenku.pe/x");
    expect(feed.cta).toBe("ORDER_NOW");
  });
});

describe("nombres y montos", () => {
  it("el anuncio se llama como el archivo, sin la extensión", () => {
    expect(adNameFromFile("SBD_ÁCIDO_ALPHA_LIPÓTICO_13_12_07.mp4")).toBe("SBD_ÁCIDO_ALPHA_LIPÓTICO_13_12_07");
    expect(adNameFromFile("r-alpha 2911 fk (8).MOV")).toBe("r-alpha 2911 fk (8)");
    expect(adNameFromFile("sin extension")).toBe("sin extension");
    expect(adNameFromFile(".mp4")).toBe("Video");
  });

  it("Meta habla en centavos", () => {
    expect(minorToMajor("9900")).toBe(99);
    expect(minorToMajor(null)).toBeNull();
    expect(minorToMajor("")).toBeNull();
  });

  it("el enlace abre el conjunto nuevo en Ads Manager", () => {
    expect(adsManagerAdSetUrl("act_123", "456")).toBe("https://adsmanager.facebook.com/adsmanager/manage/ads?act=123&selected_adset_ids=456");
  });
});

describe("lecturas para elegir el modelo", () => {
  it("campañas: activas primero, con su presupuesto en la moneda de la cuenta", async () => {
    const { impl, seen } = fakeFetch([
      {
        json: {
          data: [
            { id: "2", name: "ABO vieja", effective_status: "PAUSED" },
            { id: "1", name: "CBO R-alpha", effective_status: "ACTIVE", daily_budget: "9900", objective: "OUTCOME_SALES" },
          ],
        },
      },
    ]);
    const res = await listPublishCampaigns("T", "act_123", opts(impl));
    expect(seen[0]!.url).toContain("/act_123/campaigns");
    expect(res.ok && res.campaigns).toEqual([
      { id: "1", name: "CBO R-alpha", status: "ACTIVE", objective: "OUTCOME_SALES", dailyBudget: 99, campaignBudget: true },
      { id: "2", name: "ABO vieja", status: "PAUSED", objective: null, dailyBudget: null, campaignBudget: false },
    ]);
  });

  it("un conjunto de creatividad dinámica no sirve de modelo", async () => {
    const res = await listPublishAdSets(
      "T",
      "CAMP",
      opts(
        fakeFetch([
          {
            json: {
              data: [
                { id: "1", name: "normal", effective_status: "ACTIVE" },
                { id: "2", name: "dinámico", effective_status: "ACTIVE", is_dynamic_creative: true },
              ],
            },
          },
        ]).impl,
      ),
    );
    expect(res.ok && res.adsets.map((s) => [s.name, s.blocked])).toEqual([
      ["dinámico", "Usa creatividad dinámica: Meta solo le admite un anuncio."],
      ["normal", null],
    ]);
  });

  it("un anuncio que no se puede rearmar con otro video sale marcado, con el motivo", async () => {
    const res = await listPublishAds(
      "T",
      "SET",
      opts(
        fakeFetch([
          {
            json: {
              data: [
                { id: "1", name: "sirve", effective_status: "ACTIVE", account_id: "123", adset_id: "SET", creative: { ...videoTemplate(), id: "c1" } },
                { id: "2", name: "post", effective_status: "ACTIVE", creative: { id: "c2", object_story_id: "PAGE_123" } },
                { id: "3", name: "sin creativo", effective_status: "PAUSED" },
              ],
            },
          },
        ]).impl,
      ),
    );
    expect(res.ok && res.ads.map((a) => [a.name, a.blocked])).toEqual([
      ["post", "Usa una publicación ya hecha o no tiene página: elige otro anuncio de modelo."],
      ["sirve", null],
      ["sin creativo", "Meta no devolvió su creativo."],
    ]);
    expect(res.ok && res.ads[1]!.summary?.link).toBe("https://kenku.pe/r-alpha");
    expect(res.ok && [res.ads[1]!.accountId, res.ads[1]!.adsetId]).toEqual(["123", "SET"]);
  });

  it("el conjunto de modelo dice de qué campaña y cuenta es", async () => {
    const res = await readPublishAdSet(
      "T",
      "SET",
      opts(fakeFetch([{ json: { id: "SET", name: "r-alpha | winners", account_id: "123", campaign: { id: "CAMP", name: "CBO R-alpha", objective: "OUTCOME_SALES", daily_budget: "9900" } } }]).impl),
    );
    expect(res.ok && res.adset).toEqual({
      id: "SET",
      name: "r-alpha | winners",
      accountId: "123",
      campaignId: "CAMP",
      campaignName: "CBO R-alpha",
      campaignObjective: "OUTCOME_SALES",
      campaignBudget: true,
      dynamicCreative: false,
      dailyBudget: null,
      lifetimeBudget: false,
    });
    const abo = await readPublishAdSet(
      "T",
      "SET",
      opts(fakeFetch([{ json: { id: "SET", account_id: "123", daily_budget: "3500", lifetime_budget: "0", campaign: { id: "CAMP" } } }]).impl),
    );
    expect(abo.ok && abo.adset).toMatchObject({ campaignBudget: false, dailyBudget: 35, lifetimeBudget: false });
  });

  it("la campaña de destino dice su cuenta, su objetivo y si lleva el presupuesto", async () => {
    const read = async (json: object) => {
      const res = await readPublishCampaign("T", "CAMP", opts(fakeFetch([{ json }]).impl));
      return res.ok ? res.campaign : null;
    };
    const base = { id: "CAMP", name: "Enero", account_id: "123", effective_status: "PAUSED", objective: "OUTCOME_SALES" };
    expect(await read({ ...base, daily_budget: "20000" })).toMatchObject({ accountId: "123", status: "PAUSED", objective: "OUTCOME_SALES", campaignBudget: true });
    // Un 0 es «no lo lleva la campaña»: es una ABO.
    expect(await read({ ...base, daily_budget: "0", lifetime_budget: "0" })).toMatchObject({ campaignBudget: false });
    expect(await read(base)).toMatchObject({ campaignBudget: false });
  });
});

// ── Imágenes, textos propios y uso de la cuenta (30-12-2026) ───────────────

const IMAGE = { imageHash: "a1b2c3d4e5f6", name: "IMG_1" };

describe("subir una imagen", () => {
  it("va a /adimages de la cuenta con un nombre con extensión y devuelve su hash", async () => {
    const { impl, seen } = fakeFetch([{ json: { images: { "Promo_verano.png": { hash: "abc123def456", url: "https://x" } } } }]);
    const res = await uploadImageToMeta("SECRETO", "act_123", { bytes: new Uint8Array([1, 2, 3]), fileName: "Promoción verano.png", mimeType: "image/png" }, opts(impl));
    expect(res).toEqual({ ok: true, imageHash: "abc123def456" });
    expect(seen[0]!.url).toBe("https://graph.test/v21.0/act_123/adimages");
    expect(seen[0]!.method).toBe("POST");
    const body = seen[0]!.body as FormData;
    const file = body.get("filename") as File;
    expect([file.name, file.type, file.size]).toEqual(["Promocion verano.png", "image/png", 3]);
    expect(body.get("access_token")).toBe("SECRETO");
    expect(seen[0]!.url).not.toContain("SECRETO");
  });

  it("sin hash en la respuesta no se da por subida", async () => {
    expect(await uploadImageToMeta("T", "123", { bytes: new Uint8Array(1), fileName: "a.jpg", mimeType: "image/jpeg" }, opts(fakeFetch([{ json: { images: {} } }]).impl))).toMatchObject({ ok: false });
  });

  it("el nombre queda sin acentos ni símbolos, y nunca vacío", () => {
    expect(imageFileName("Ácido «alfa» 50%.webp", "image/jpeg")).toBe("Acido alfa 50.jpg");
    expect(imageFileName("💊.png", "image/png")).toBe("imagen.png");
  });
});

describe("buildImageCreative", () => {
  it("un modelo de video pasa a imagen con el mismo texto, título, botón, página y URL", () => {
    const built = buildImageCreative(videoTemplate(), IMAGE);
    expect(built.ok && built.params).toEqual({
      name: "IMG_1",
      url_tags: "utm_source=meta",
      object_story_spec: {
        page_id: "PAGE",
        instagram_user_id: "IG",
        link_data: {
          image_hash: "a1b2c3d4e5f6",
          link: "https://kenku.pe/r-alpha",
          message: "Texto principal",
          name: "Título",
          description: "Descripción",
          call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/r-alpha" } },
        },
      },
    });
  });

  it("un modelo de imagen cambia solo la imagen: sin la foto ni los recortes viejos", () => {
    const template: TemplateCreative = {
      id: "1", name: "m", url_tags: null, asset_feed_spec: null,
      object_story_spec: { page_id: "P", link_data: { image_hash: "VIEJA", picture: "https://x/v.jpg", image_crops: { "100x100": [] }, link: "https://kenku.pe/a", message: "Hola" } },
    };
    const built = buildImageCreative(template, IMAGE);
    expect(built.ok && (built.params.object_story_spec as any).link_data).toEqual({ image_hash: "a1b2c3d4e5f6", link: "https://kenku.pe/a", message: "Hola" });
    // El modelo no se toca: se usa para los demás archivos.
    expect((template.object_story_spec as any).link_data.image_hash).toBe("VIEJA");
  });

  it("los textos que Meta rota se conservan todos y el formato pasa a imagen", () => {
    const template: TemplateCreative = {
      id: "1", name: "m", url_tags: null,
      object_story_spec: { page_id: "P" },
      asset_feed_spec: { videos: [{ video_id: "1" }], bodies: [{ text: "A" }, { text: "B" }], link_urls: [{ website_url: "https://kenku.pe/a" }], ad_formats: ["SINGLE_VIDEO"] },
    };
    const built = buildImageCreative(template, IMAGE);
    const feed = built.ok ? (built.params.asset_feed_spec as any) : null;
    expect(feed.images).toEqual([{ hash: "a1b2c3d4e5f6" }]);
    expect(feed.videos).toBeUndefined();
    expect(feed.bodies).toHaveLength(2);
    expect(feed.ad_formats).toEqual(["SINGLE_IMAGE"]);
  });

  it("un video sin URL de destino no sirve de modelo para una imagen", () => {
    const template = videoTemplate();
    delete (template.object_story_spec as any).video_data.call_to_action;
    expect(buildImageCreative(template, IMAGE)).toMatchObject({ ok: false, error: expect.stringContaining("URL de destino") });
  });
});

describe("applyCopyOverrides", () => {
  it("sin nada pedido devuelve el mismo modelo", () => {
    const template = videoTemplate();
    expect(applyCopyOverrides(template, null)).toEqual({ ok: true, template });
    expect(applyCopyOverrides(template, {})).toEqual({ ok: true, template });
  });

  it("cambia solo lo pedido, y el modelo original queda igual", () => {
    const template = videoTemplate();
    const res = applyCopyOverrides(template, { primary_text: "Nuevo", headline: "T2", description: "D2", link_url: "https://kenku.pe/promo" });
    const video = res.ok ? (res.template.object_story_spec as any).video_data : null;
    expect(video).toMatchObject({ message: "Nuevo", title: "T2", link_description: "D2", call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/promo" } } });
    expect((template.object_story_spec as any).video_data.message).toBe("Texto principal");
    expect(res.ok && res.template.url_tags).toBe("utm_source=meta");
  });

  it("si el modelo rota textos, el pedido reemplaza a todos", () => {
    const template: TemplateCreative = {
      id: "1", name: "m", url_tags: null,
      object_story_spec: { page_id: "P" },
      asset_feed_spec: { bodies: [{ text: "A" }, { text: "B" }], titles: [{ text: "T" }], link_urls: [{ website_url: "https://kenku.pe/a", display_url: "kenku.pe" }] },
    };
    const res = applyCopyOverrides(template, { primary_text: "Único", link_url: "https://kenku.pe/b" });
    expect(res.ok && res.template.asset_feed_spec).toEqual({ bodies: [{ text: "Único" }], titles: [{ text: "T" }], link_urls: [{ website_url: "https://kenku.pe/b" }] });
  });

  it("un anuncio que abre WhatsApp no cambia de enlace, pero sí de texto", () => {
    const template = videoTemplate();
    (template.object_story_spec as any).video_data.call_to_action = { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } };
    expect(applyCopyOverrides(template, { link_url: "https://kenku.pe/b" })).toMatchObject({ ok: false, error: expect.stringContaining("abre un chat") });
    expect(applyCopyOverrides(template, { primary_text: "Hola" }).ok).toBe(true);
  });
});

describe("el uso de la cuenta en las cabeceras", () => {
  const headers = (map: Record<string, unknown>) => new Headers(Object.entries(map).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)] as [string, string]));

  it("toma el más alto de los de anuncios y cuánto falta para que Meta la libere", () => {
    expect(
      metaUsageFrom(
        headers({
          "x-business-use-case-usage": {
            "123": [
              { type: "ads_management", call_count: 28, total_cputime: 81, total_time: 40, estimated_time_to_regain_access: 3 },
              { type: "ads_insights", call_count: 99, total_cputime: 1, total_time: 1, estimated_time_to_regain_access: 60 },
            ],
          },
          "x-ad-account-usage": { acc_id_util_pct: 9.67 },
        }),
      ),
    ).toEqual({ pct: 81, regainMs: 180_000 });
    expect(metaUsageFrom(headers({ "x-ad-account-usage": { acc_id_util_pct: 92.5 } }))).toEqual({ pct: 92.5, regainMs: 0 });
  });

  it("sin cabeceras, o con algo que no es JSON, no inventa un uso", () => {
    expect(metaUsageFrom(headers({}))).toBeNull();
    expect(metaUsageFrom(headers({ "x-ad-account-usage": "no json" }))).toBeNull();
    expect(metaUsageFrom(undefined)).toBeNull();
  });

  it("se avisa en cada respuesta, también en las que fallan", async () => {
    const seen: unknown[] = [];
    const impl = (async () => ({ ok: false, status: 400, headers: headers({ "x-ad-account-usage": { acc_id_util_pct: 100 } }), json: async () => ({ error: { message: "limit", code: 17 } }) })) as unknown as typeof fetch;
    const res = await copyAdSetPaused("T", "S", "C", { ...opts(impl), onUsage: (u) => seen.push(u) });
    expect(seen).toEqual([{ pct: 100, regainMs: 0 }]);
    expect(res).toMatchObject({ ok: false, code: 17, status: 400, transient: true });
  });

  it("un error trae su subcódigo aparte: es lo que distingue la retención de Meta", async () => {
    const { impl } = fakeFetch([{ status: 400, json: { error: { message: "x", code: 31, error_subcode: 3858385 } } }]);
    expect(await copyAdSetPaused("T", "S", "C", opts(impl))).toMatchObject({ code: 31, subcode: 3858385 });
  });
});

describe("imageSpecWarnings", () => {
  it("avisa del peso, la proporción y el ancho", () => {
    expect(imageSpecWarnings({ name: "a.jpg", size: 1_000_000, width: 1080, height: 1350 })).toEqual([]);
    expect(imageSpecWarnings({ name: "a.jpg", size: 31 * 1024 ** 2, width: 400, height: 400 }).join(" ")).toMatch(/30 MB.*600/);
    expect(imageSpecWarnings({ name: "a.jpg", size: 1, width: null, height: null })).toEqual([]);
  });
});

describe("escrituras: todo nace en pausa", () => {
  it("el conjunto nuevo es una copia en pausa, sin los anuncios del modelo, en la misma campaña", async () => {
    const { impl, seen } = fakeFetch([{ json: { copied_adset_id: "NEW" } }]);
    expect(await copyAdSetPaused("T", "SET", "CAMP", opts(impl))).toEqual({ ok: true, adsetId: "NEW" });
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url).toBe("https://graph.test/v21.0/SET/copies");
    expect(form(seen[0]!).get("status_option")).toBe("PAUSED");
    expect(form(seen[0]!).get("deep_copy")).toBe("false");
    expect(form(seen[0]!).get("campaign_id")).toBe("CAMP");
  });

  it("el tope de gasto diario va en centavos, y sin tope no se manda", async () => {
    const capped = fakeFetch([{ json: { success: true } }]);
    await nameAdSet("T", "NEW", { name: "r-alpha | dic", dailySpendCap: 20.5 }, opts(capped.impl));
    expect(form(capped.seen[0]!).get("name")).toBe("r-alpha | dic");
    expect(form(capped.seen[0]!).get("daily_spend_cap")).toBe("2050");
    // Renombrar no cambia el estado del conjunto.
    expect(form(capped.seen[0]!).has("status")).toBe(false);

    const free = fakeFetch([{ json: { success: true } }]);
    await nameAdSet("T", "NEW", { name: "x", dailySpendCap: null }, opts(free.impl));
    expect(form(free.seen[0]!).has("daily_spend_cap")).toBe(false);
  });

  it("el anuncio se crea con status PAUSED y el creativo recién hecho", async () => {
    const { impl, seen } = fakeFetch([{ json: { id: "AD1" } }]);
    const res = await createPausedAd("T", "123", { name: "SBD_13", adsetId: "NEW", creativeId: "CR1", conversionDomain: "kenku.pe" }, opts(impl));
    expect(res).toEqual({ ok: true, id: "AD1" });
    expect(seen[0]!.url).toBe("https://graph.test/v21.0/act_123/ads");
    const body = form(seen[0]!);
    expect(body.get("status")).toBe("PAUSED");
    expect(body.get("adset_id")).toBe("NEW");
    expect(JSON.parse(body.get("creative")!)).toEqual({ creative_id: "CR1" });
    expect(body.get("conversion_domain")).toBe("kenku.pe");
  });

  it("el creativo viaja con sus objetos como JSON", async () => {
    const { impl, seen } = fakeFetch([{ json: { id: "CR1" } }]);
    const built = buildVideoCreative(videoTemplate(), VIDEO);
    if (!built.ok) throw new Error("no armó");
    expect(await createAdCreative("T", "act_123", built.params, opts(impl))).toEqual({ ok: true, id: "CR1" });
    expect(seen[0]!.url).toBe("https://graph.test/v21.0/act_123/adcreatives");
    expect(JSON.parse(form(seen[0]!).get("object_story_spec")!).video_data.video_id).toBe("999");
    expect(form(seen[0]!).get("url_tags")).toBe("utm_source=meta");
  });

  it("busca el anuncio por su nombre exacto antes de crear otro", async () => {
    const { impl } = fakeFetch([{ json: { data: [{ id: "1", name: "SBD_1" }, { id: "2", name: "SBD_13" }] } }]);
    expect(await findAdByName("T", "NEW", "SBD_13", opts(impl))).toEqual({ ok: true, id: "2" });
    expect(await findAdByName("T", "NEW", "SBD_99", opts(impl))).toEqual({ ok: true, id: null });
  });
});

describe("subida del video por trozos", () => {
  it("abre la subida en el host de video y recibe qué trozo quiere Meta", async () => {
    const { impl, seen } = fakeFetch([{ json: { video_id: "999", upload_session_id: "S1", start_offset: "0", end_offset: "1048576" } }]);
    const res = await startVideoUpload("T", "123", 35_000_000, opts(impl));
    expect(res).toEqual({ ok: true, videoId: "999", sessionId: "S1", window: { start: 0, end: 1048576 } });
    expect(seen[0]!.url).toBe("https://video.test/v21.0/act_123/advideos");
    expect(form(seen[0]!).get("upload_phase")).toBe("start");
    expect(form(seen[0]!).get("file_size")).toBe("35000000");
  });

  it("manda cada trozo con su posición y devuelve el tramo siguiente", async () => {
    const { impl, seen } = fakeFetch([{ json: { start_offset: "4", end_offset: "8" } }]);
    const res = await transferVideoChunk("T", "123", "S1", 0, new Uint8Array([1, 2, 3, 4]), opts(impl));
    expect(res).toEqual({ ok: true, window: { start: 4, end: 8 } });
    const body = seen[0]!.body as FormData;
    expect(body.get("upload_phase")).toBe("transfer");
    expect(body.get("upload_session_id")).toBe("S1");
    expect(body.get("start_offset")).toBe("0");
    expect((body.get("video_file_chunk") as Blob).size).toBe(4);
    expect(body.get("access_token")).toBe("T");
    expect(seen[0]!.url).not.toContain("access_token");
  });

  it("cierra la subida con el título del video", async () => {
    const { impl, seen } = fakeFetch([{ json: { success: true } }]);
    expect(await finishVideoUpload("T", "123", "S1", "SBD_13", opts(impl))).toEqual({ ok: true });
    expect(form(seen[0]!).get("upload_phase")).toBe("finish");
    expect(form(seen[0]!).get("title")).toBe("SBD_13");
  });

  it("sin los datos de la sesión no da la subida por abierta", async () => {
    const res = await startVideoUpload("T", "123", 10, opts(fakeFetch([{ json: { video_id: "999" } }]).impl));
    expect(res).toEqual({ ok: false, error: "Meta no abrió la subida del video." });
  });

  it("lee el estado del video: listo, procesando o con error", async () => {
    const ready = await videoStatus("T", "999", opts(fakeFetch([{ json: { status: { video_status: "ready" }, picture: "https://cdn.test/p.jpg" } }]).impl));
    const busy = await videoStatus("T", "999", opts(fakeFetch([{ json: { status: { video_status: "processing" } } }]).impl));
    const broken = await videoStatus(
      "T",
      "999",
      opts(fakeFetch([{ json: { status: { video_status: "error", processing_phase: { errors: [{ message: "Formato no admitido" }] } } } }]).impl),
    );
    expect(ready).toEqual({ ok: true, state: "ready", thumbnailUrl: "https://cdn.test/p.jpg", detail: null });
    expect(busy).toMatchObject({ state: "processing", thumbnailUrl: null });
    expect(broken).toMatchObject({ state: "error", detail: "Formato no admitido" });
  });

  it("prefiere la miniatura que Meta marca como elegida", async () => {
    const res = await videoThumbnail(
      "T",
      "999",
      opts(fakeFetch([{ json: { data: [{ uri: "https://cdn.test/a.jpg", is_preferred: false }, { uri: "https://cdn.test/b.jpg", is_preferred: true }] } }]).impl),
    );
    expect(res).toEqual({ ok: true, url: "https://cdn.test/b.jpg" });
    expect(await videoThumbnail("T", "999", opts(fakeFetch([{ json: { data: [] } }]).impl))).toEqual({ ok: true, url: null });
  });
});

describe("requisitos del video: avisan, no frenan", () => {
  const ok = { name: "SBD_13.mp4", size: 31 * 1024 * 1024, mimeType: "video/mp4", width: 1080, height: 1920, durationMs: 42_000 };

  it("un vertical 9:16 de 42 segundos en MP4 no tiene nada que avisar", () => {
    expect(videoSpecWarnings(ok)).toEqual([]);
    // Los formatos del feed también caben: cuadrado, 4:5 y horizontal 16:9.
    expect(videoSpecWarnings({ ...ok, width: 1080, height: 1080 })).toEqual([]);
    expect(videoSpecWarnings({ ...ok, width: 1080, height: 1350 })).toEqual([]);
    expect(videoSpecWarnings({ ...ok, width: 1920, height: 1080 })).toEqual([]);
    // Un 9:16 con unos píxeles de más sigue siendo un 9:16.
    expect(videoSpecWarnings({ ...ok, width: 1080, height: 1936 })).toEqual([]);
  });

  it("pasa de 4 GB: lo dice con el peso", () => {
    expect(videoSpecWarnings({ ...ok, size: VIDEO_LIMITS.maxBytes + 1024 ** 3 })).toEqual(["Pesa 5.0 GB: Meta admite videos de hasta 4 GB."]);
    expect(videoSpecWarnings({ ...ok, size: VIDEO_LIMITS.maxBytes })).toEqual([]);
  });

  it("la duración avisa con el límite más amplio que rebasa, una sola vez", () => {
    expect(videoSpecWarnings({ ...ok, durationMs: 400 })).toEqual(["Dura menos de 1 segundo: las ubicaciones de Meta piden al menos 1 segundo."]);
    expect(videoSpecWarnings({ ...ok, durationMs: 120_000 })).toEqual([]);
    expect(videoSpecWarnings({ ...ok, durationMs: 155_000 })).toEqual(["Dura 2:35: las Stories de Facebook admiten hasta 2 minutos."]);
    expect(videoSpecWarnings({ ...ok, durationMs: 61 * 60_000 })).toEqual(["Dura 61 min: Instagram admite hasta 60 minutos."]);
    expect(videoSpecWarnings({ ...ok, durationMs: 242 * 60_000 })).toEqual(["Dura 242 min: el feed de Facebook admite hasta 241 minutos."]);
  });

  it("más vertical que 9:16 o más horizontal que 1.91:1: lo dice con las medidas", () => {
    expect(videoSpecWarnings({ ...ok, width: 1080, height: 2340 })).toEqual(["Mide 1080 × 2340: es más vertical que 9:16, el formato de Stories y Reels."]);
    expect(videoSpecWarnings({ ...ok, width: 2560, height: 1080 })).toEqual(["Mide 2560 × 1080: es más horizontal que 1.91:1, el más ancho que admite el feed."]);
  });

  it("poca resolución: avisa por el ancho", () => {
    expect(videoSpecWarnings({ ...ok, width: 480, height: 854 })).toEqual(["Tiene 480 px de ancho: Instagram Stories pide al menos 600."]);
    expect(videoSpecWarnings({ ...ok, width: 600, height: 1067 })).toEqual([]);
  });

  it("otro formato: recomienda MP4 o MOV; el MOV de un iPhone pasa aunque Drive no sepa su tipo", () => {
    expect(videoSpecWarnings({ ...ok, name: "clip.avi", mimeType: "video/x-msvideo" })).toEqual(["Es .avi: Meta recomienda subir los videos en MP4 o MOV."]);
    expect(videoSpecWarnings({ ...ok, name: "clip.MOV", mimeType: "application/octet-stream" })).toEqual([]);
    expect(videoSpecWarnings({ ...ok, name: "clip", mimeType: "video/quicktime" })).toEqual([]);
    expect(videoSpecWarnings({ ...ok, name: "clip", mimeType: "video/webm" })).toEqual(["No es MP4 ni MOV: Meta recomienda subir los videos en MP4 o MOV."]);
  });

  it("varios problemas salen todos, cada uno en su frase", () => {
    const all = videoSpecWarnings({ name: "largo.webm", size: 5 * 1024 ** 3, mimeType: "video/webm", width: 480, height: 1200, durationMs: 180_000 });
    expect(all).toHaveLength(5);
    expect(all.join(" ")).toContain("4 GB");
    expect(all.join(" ")).toContain("MP4 o MOV");
    expect(all.join(" ")).toContain("Dura 3:00");
    expect(all.join(" ")).toContain("más vertical que 9:16");
    expect(all.join(" ")).toContain("480 px de ancho");
  });

  it("lo que Drive no dio no se inventa: no avisa, y el video cuenta como sin comparar", () => {
    const blind = { name: "SBD_13.mp4", size: 31 * 1024 * 1024, mimeType: "video/mp4", width: null, height: null, durationMs: null };
    expect(videoSpecWarnings(blind)).toEqual([]);
    expect(videoSpecUnknown(blind)).toBe(true);
    expect(videoSpecUnknown({ ...ok, durationMs: null })).toBe(true);
    expect(videoSpecUnknown(ok)).toBe(false);
  });
});

describe("la revisión de Meta de cada anuncio", () => {
  it("rechazado: trae los motivos con las palabras de Meta", () => {
    const review = adReviewOf({
      id: "1",
      effective_status: "DISAPPROVED",
      ad_review_feedback: { global: { "Atributos personales": "El anuncio no puede insinuar que conoces una condición de salud de la persona." } },
    });
    expect(review).toEqual({
      state: "rejected",
      status: "DISAPPROVED",
      reasons: ["Atributos personales: El anuncio no puede insinuar que conoces una condición de salud de la persona."],
    });
  });

  it("un motivo global cuenta como rechazo aunque el estado diga en pausa", () => {
    const review = adReviewOf({ effective_status: "PAUSED", ad_review_feedback: { global: { "Salud y bienestar": "Promesa exagerada" } } });
    expect(review.state).toBe("rejected");
    expect(review.reasons).toEqual(["Salud y bienestar: Promesa exagerada"]);
  });

  it("en revisión, procesando y con problemas se distinguen", () => {
    expect(adReviewOf({ effective_status: "PENDING_REVIEW" })).toEqual({ state: "in_review", status: "PENDING_REVIEW", reasons: [] });
    expect(adReviewOf({ effective_status: "IN_PROCESS" }).state).toBe("processing");
    expect(
      adReviewOf({
        effective_status: "WITH_ISSUES",
        issues_info: [{ error_summary: "Video demasiado corto", error_message: "El video no cumple la duración mínima de la ubicación." }],
      }),
    ).toEqual({ state: "issues", status: "WITH_ISSUES", reasons: ["Video demasiado corto: El video no cumple la duración mínima de la ubicación."] });
    expect(adReviewOf({ effective_status: "PENDING_BILLING_INFO" }).state).toBe("issues");
  });

  it("lo que falla en una sola ubicación es un problema, no un rechazo, y dice dónde", () => {
    const review = adReviewOf({
      effective_status: "PAUSED",
      ad_review_feedback: { placement_specific: { instagram: { "Relación de aspecto": "No admitida en Stories" } } },
    });
    expect(review).toEqual({ state: "issues", status: "PAUSED", reasons: ["instagram — Relación de aspecto: No admitida en Stories"] });
  });

  it("en pausa o activo sin motivos: Meta no reporta rechazo", () => {
    for (const status of ["PAUSED", "ADSET_PAUSED", "CAMPAIGN_PAUSED", "AD_PAUSED", "PREAPPROVED", "ACTIVE"]) {
      expect(adReviewOf({ effective_status: status })).toEqual({ state: "clear", status, reasons: [] });
    }
    // Campos vacíos no son motivos.
    expect(adReviewOf({ effective_status: "PAUSED", ad_review_feedback: { global: {} }, issues_info: [] }).state).toBe("clear");
  });

  it("borrado, archivado o sin estado: no se inventa un veredicto", () => {
    expect(adReviewOf({ effective_status: "DELETED" }).state).toBe("gone");
    expect(adReviewOf({ effective_status: "ARCHIVED" }).state).toBe("gone");
    expect(adReviewOf({})).toEqual({ state: "unknown", status: null, reasons: [] });
    expect(adReviewOf({ effective_status: "ALGO_NUEVO" })).toEqual({ state: "unknown", status: "ALGO_NUEVO", reasons: [] });
  });

  it("cuenta cuántos hay en cada estado", () => {
    const counts = countAdReviews([
      adReviewOf({ effective_status: "DISAPPROVED" }),
      adReviewOf({ effective_status: "PENDING_REVIEW" }),
      adReviewOf({ effective_status: "PAUSED" }),
      adReviewOf({ effective_status: "PAUSED" }),
      AD_REVIEW_GONE,
    ]);
    expect(counts).toEqual({ rejected: 1, in_review: 1, processing: 0, issues: 0, clear: 2, gone: 1, unknown: 0 });
  });

  it("lee el conjunto con los motivos, por id de anuncio, sin escribir nada", async () => {
    const { impl, seen } = fakeFetch([
      {
        json: {
          data: [
            { id: "11", name: "SBD_1", effective_status: "PAUSED" },
            { id: "12", name: "SBD_2", effective_status: "DISAPPROVED", ad_review_feedback: { global: { Salud: "Promesa de cura" } } },
          ],
        },
      },
    ]);
    const res = await listAdSetReview("T", "777", opts(impl));
    expect(res.ok && res.detail).toBe(true);
    expect(res.ok && [...res.ads.keys()]).toEqual(["11", "12"]);
    expect(res.ok && res.ads.get("12")).toEqual({ state: "rejected", status: "DISAPPROVED", reasons: ["Salud: Promesa de cura"] });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("GET");
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toBe("/v21.0/777/ads");
    expect(url.searchParams.get("fields")).toBe("id,name,effective_status,ad_review_feedback,issues_info");
  });

  it("si Meta no acepta los campos de motivo, se queda con el estado y lo dice", async () => {
    const { impl, seen } = fakeFetch([
      { status: 400, json: { error: { message: "(#100) Tried accessing nonexisting field (issues_info)", code: 100 } } },
      { json: { data: [{ id: "12", name: "SBD_2", effective_status: "DISAPPROVED" }] } },
    ]);
    const res = await listAdSetReview("T", "777", opts(impl));
    expect(res.ok && res.detail).toBe(false);
    expect(res.ok && res.ads.get("12")).toEqual({ state: "rejected", status: "DISAPPROVED", reasons: [] });
    expect(new URL(seen[1]!.url).searchParams.get("fields")).toBe("id,name,effective_status");
  });

  it("un fallo temporal no se disfraza: se devuelve para volver a intentar", async () => {
    const { impl, seen } = fakeFetch([{ status: 400, json: { error: { message: "User request limit reached", code: 17 } } }]);
    const res = await listAdSetReview("T", "777", opts(impl));
    expect(res).toMatchObject({ ok: false, transient: true });
    expect(seen).toHaveLength(1);
  });

  it("si Meta rechaza también la lectura simple, devuelve ese error", async () => {
    const { impl } = fakeFetch([{ status: 400, json: { error: { message: "Error validating access token", code: 190 } } }]);
    const res = await listAdSetReview("T", "777", opts(impl));
    expect(res).toMatchObject({ ok: false });
    expect(!res.ok && res.error).toContain("Error validating access token");
  });
});
