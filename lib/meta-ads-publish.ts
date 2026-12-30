// Publicar videos e imágenes como anuncios en una campaña de Meta (MOM §17.9).
//
// La otra mitad de `lib/meta-marketing.ts`, que solo lee: aquí están las
// escrituras de la Marketing API que usa «Publicar videos» y las lecturas que
// las preparan. Solo servidor: el token de la tienda se descifra al momento y
// nunca llega al navegador.
//
// Tres reglas que sostienen todo el archivo:
//   1. Todo lo que se crea nace EN PAUSA, y nada de aquí activa: eso es de una
//      persona, en Ads Manager, o del agente de IA con el permiso
//      `anuncios.operar` (lib/meta-ads-operate.ts, MOM §42.18).
//   2. El conjunto nuevo es una COPIA del conjunto de modelo (`/copies`): Meta
//      copia público, píxel, optimización y ubicaciones; Kapta no los rearma.
//   3. El creativo nuevo es el del anuncio de modelo con el video o la imagen
//      cambiados (`buildVideoCreative`, `buildImageCreative`): misma página,
//      Instagram, botón, textos y URL, salvo los que se pidieron distintos
//      (`applyCopyOverrides`).
//
// Ninguna función lanza: devuelven `{ ok: false, error }` con lo que dijo Meta.

/* eslint-disable @typescript-eslint/no-explicit-any */

const GRAPH_BASE = "https://graph.facebook.com/v21.0";
// Meta pide que los videos entren por este host.
const GRAPH_VIDEO_BASE = "https://graph-video.facebook.com/v21.0";

export interface MetaWriteOpts {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  videoBaseUrl?: string;
  timeoutMs?: number;
  /** El uso que Meta reporta en cada respuesta, también en las que fallan. */
  onUsage?: (usage: MetaUsage) => void;
}

/** Cuánto de su límite de llamadas lleva la cuenta, según Meta. */
export interface MetaUsage {
  /** El más alto de los que mandó, en %. */
  pct: number;
  /** Cuánto falta para que Meta la libere; 0 si no la tiene frenada. */
  regainMs: number;
}

export type MetaFail = {
  ok: false;
  error: string;
  /** Código de error de Meta, si lo dio. */
  code?: number;
  subcode?: number;
  /** El estado HTTP, si hubo respuesta. */
  status?: number;
  /** true: vale la pena reintentar tal cual (límite de llamadas, fallo temporal). */
  transient?: boolean;
};
export type MetaResult<T> = ({ ok: true } & T) | MetaFail;

/** Códigos de Meta que son «espera y vuelve a intentar». Los 80000–80014 son sus límites por producto. */
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 368, 613, ...Array.from({ length: 15 }, (_, i) => 80000 + i)]);

const percent = (v: unknown): number => (Number.isFinite(Number(v)) && v != null && v !== "" ? Math.max(0, Number(v)) : 0);

/**
 * El uso de la cuenta en las cabeceras de una respuesta: el de anuncios de
 * `x-business-use-case-usage` (los de reportes o audiencias no frenan la
 * creación) y el de `x-ad-account-usage`. null si Meta no mandó ninguno. PURA.
 */
export function metaUsageFrom(headers: { get(name: string): string | null } | null | undefined): MetaUsage | null {
  const read = (name: string): any => {
    try {
      return JSON.parse(headers?.get?.(name) ?? "null");
    } catch {
      return null;
    }
  };
  let pct = 0;
  let regainMs = 0;
  let found = false;
  const cases = read("x-business-use-case-usage");
  if (cases && typeof cases === "object") {
    for (const row of Object.values(cases).flatMap((v) => (Array.isArray(v) ? v : []))) {
      if (!row || typeof row !== "object" || (row.type != null && row.type !== "ads_management")) continue;
      found = true;
      pct = Math.max(pct, percent(row.call_count), percent(row.total_cputime), percent(row.total_time));
      regainMs = Math.max(regainMs, percent(row.estimated_time_to_regain_access) * 60_000);
    }
  }
  const account = read("x-ad-account-usage");
  if (account && typeof account === "object" && account.acc_id_util_pct != null) {
    found = true;
    pct = Math.max(pct, percent(account.acc_id_util_pct));
  }
  return found ? { pct, regainMs } : null;
}

/** Lo que Meta dijo, en una línea. Nunca incluye la URL (lleva el token). PURA. */
export function metaErrorText(json: any, status: number): string {
  const e = json?.error;
  if (!e || typeof e !== "object") return `Meta respondió HTTP ${status}`;
  const user = [e.error_user_title, e.error_user_msg].filter((s) => typeof s === "string" && s.trim()).join(": ");
  const tech = typeof e.message === "string" && e.message.trim() ? e.message.trim() : typeof e.type === "string" ? e.type : "";
  const text = user && tech && !user.includes(tech) ? `${user} — ${tech}` : user || tech || `HTTP ${status}`;
  const code = e.code != null ? ` (código ${e.code}${e.error_subcode ? `/${e.error_subcode}` : ""})` : "";
  return `${text}${code}`;
}

/** El error de una respuesta de Meta. PURA. */
export function failFrom(json: any, status: number): MetaFail {
  const code = typeof json?.error?.code === "number" ? json.error.code : undefined;
  const subcode = typeof json?.error?.error_subcode === "number" ? json.error.error_subcode : undefined;
  return {
    ok: false,
    error: metaErrorText(json, status),
    code,
    ...(subcode != null ? { subcode } : {}),
    status,
    transient: json?.error?.is_transient === true || (code != null && TRANSIENT_CODES.has(code)) || status >= 500 || status === 429,
  };
}

type Call = {
  method: "GET" | "POST";
  path: string;
  token: string;
  query?: Record<string, string>;
  /** POST con campos simples: los objetos van como JSON. */
  form?: Record<string, unknown>;
  /** POST con un archivo (el trozo del video). */
  multipart?: FormData;
  video?: boolean;
  timeoutMs?: number;
};

function reportUsage(res: Response, opts?: MetaWriteOpts): void {
  if (!opts?.onUsage) return;
  const usage = metaUsageFrom(res.headers);
  if (usage) opts.onUsage(usage);
}

export async function graph(call: Call, opts?: MetaWriteOpts): Promise<MetaResult<{ data: any }>> {
  const token = call.token?.trim();
  if (!token) return { ok: false, error: "Falta el access token de Meta." };
  const base = (call.video ? (opts?.videoBaseUrl ?? GRAPH_VIDEO_BASE) : (opts?.baseUrl ?? GRAPH_BASE)).replace(/\/$/, "");
  const url = new URL(`${base}/${call.path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(call.query ?? {})) url.searchParams.set(k, v);
  let body: BodyInit | undefined;
  if (call.method === "GET") {
    url.searchParams.set("access_token", token);
  } else if (call.multipart) {
    call.multipart.set("access_token", token);
    body = call.multipart;
  } else {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(call.form ?? {})) {
      if (v == null) continue;
      params.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
    params.set("access_token", token);
    body = params;
  }
  const doFetch = opts?.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url.toString(), {
      method: call.method,
      headers: { Accept: "application/json" },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(call.timeoutMs ?? opts?.timeoutMs ?? 30_000),
    });
  } catch (e: any) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { ok: false, error: timedOut ? "Meta tardó demasiado en responder." : "No se pudo conectar con Meta.", transient: true };
  }
  reportUsage(res, opts);
  const json: any = await res.json().catch(() => null);
  if (!res.ok || json?.error) return failFrom(json, res.status);
  return { ok: true, data: json };
}

/** Sigue `paging.next` hasta `maxPages`. La URL siguiente ya lleva el token. */
export async function graphList(call: Call, opts: MetaWriteOpts | undefined, maxPages = 5): Promise<MetaResult<{ rows: any[] }>> {
  const first = await graph(call, opts);
  if (!first.ok) return first;
  const rows: any[] = [...(first.data?.data ?? [])];
  let next: unknown = first.data?.paging?.next;
  const doFetch = opts?.fetchImpl ?? fetch;
  for (let page = 1; typeof next === "string" && next && page < maxPages; page++) {
    let res: Response;
    try {
      res = await doFetch(next, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(30_000) });
    } catch {
      return { ok: false, error: "No se pudo conectar con Meta.", transient: true };
    }
    reportUsage(res, opts);
    const json: any = await res.json().catch(() => null);
    if (!res.ok || json?.error) return failFrom(json, res.status);
    rows.push(...(json?.data ?? []));
    next = json?.paging?.next !== next ? json?.paging?.next : null;
  }
  return { ok: true, rows };
}

export const act = (accountId: string) => `act_${String(accountId).replace(/^act_/, "")}`;
export const str = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);
export const accountOf = (v: unknown): string | null => str(v)?.replace(/^act_/, "") ?? null;
const clone = <T,>(v: T): T => (v == null ? v : (JSON.parse(JSON.stringify(v)) as T));

// ── Permisos del token ─────────────────────────────────────────────────────

/** El permiso sin el que Meta rechaza cualquier escritura de anuncios. */
export const PUBLISH_PERMISSION = "ads_management";

/**
 * Los permisos de página que piden las guías de Meta para crear anuncios a
 * nombre de una página (el creativo lleva su `page_id`). Kapta no los puede
 * probar sin escribir, así que su falta AVISA y no frena: si de verdad faltan,
 * Meta rechaza el creativo y la fila lo dice. Las guías piden también
 * `pages_show_list`, que es para listar páginas: Kapta no las lista.
 */
export const PAGE_PERMISSIONS = ["pages_manage_ads", "pages_read_engagement"] as const;

export interface MetaTokenPermissions {
  granted: string[];
  /** true: el token puede crear conjuntos, creativos y anuncios. */
  canPublish: boolean;
  /** Los de `PAGE_PERMISSIONS` que el token no tiene. Vacío: nada que avisar. */
  missingPage: string[];
}

/** Qué permisos tiene el token guardado (`GET /me/permissions`). */
export async function metaTokenPermissions(token: string, opts?: MetaWriteOpts): Promise<MetaResult<MetaTokenPermissions>> {
  const res = await graphList({ method: "GET", path: "me/permissions", token, query: { limit: "200" }, timeoutMs: 12_000 }, opts, 2);
  if (!res.ok) return res;
  const granted = res.rows
    .filter((p) => p?.status === "granted" && typeof p?.permission === "string")
    .map((p) => String(p.permission))
    .sort();
  return {
    ok: true,
    granted,
    canPublish: granted.includes(PUBLISH_PERMISSION),
    missingPage: PAGE_PERMISSIONS.filter((p) => !granted.includes(p)),
  };
}

// ── Lecturas para elegir el modelo ─────────────────────────────────────────

/** ¿El presupuesto lo lleva la campaña (CBO)? Un 0 es «este nivel no lo lleva», igual que en lib/meta-ads-operate.ts. */
const carriesBudget = (c: any): boolean => Number(c?.daily_budget) > 0 || Number(c?.lifetime_budget) > 0;

export interface PublishCampaign {
  id: string;
  name: string;
  status: string | null;
  objective: string | null;
  /** Presupuesto diario de la campaña en la moneda de la cuenta. null: lo lleva cada conjunto. */
  dailyBudget: number | null;
  /** true: el presupuesto es de la campaña (CBO) y Meta lo reparte entre conjuntos. */
  campaignBudget: boolean;
}

/** Centavos de Meta («9900») a unidades de la moneda (99). PURA. */
export function minorToMajor(v: unknown): number | null {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? null : Math.round(n) / 100;
}

const activeFirst = <T extends { status: string | null; name: string }>(rows: T[]): T[] =>
  rows.sort(
    (a, b) =>
      Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE") ||
      a.name.localeCompare(b.name, "es", { numeric: true, sensitivity: "base" }),
  );

/** Las campañas activas o en pausa de una cuenta. */
export async function listPublishCampaigns(token: string, accountId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ campaigns: PublishCampaign[] }>> {
  const res = await graphList(
    {
      method: "GET",
      path: `${act(accountId)}/campaigns`,
      token,
      query: {
        fields: "id,name,effective_status,objective,daily_budget,lifetime_budget",
        effective_status: JSON.stringify(["ACTIVE", "PAUSED"]),
        limit: "200",
      },
    },
    opts,
  );
  if (!res.ok) return res;
  const campaigns = res.rows
    .filter((c) => str(c?.id))
    .map((c): PublishCampaign => ({
      id: String(c.id),
      name: str(c.name) ?? String(c.id),
      status: str(c.effective_status),
      objective: str(c.objective),
      dailyBudget: minorToMajor(c.daily_budget),
      campaignBudget: carriesBudget(c),
    }));
  return { ok: true, campaigns: activeFirst(campaigns) };
}

export interface PublishAdSet {
  id: string;
  name: string;
  status: string | null;
  optimizationGoal: string | null;
  dailyBudget: number | null;
  /** Cuenta publicitaria a la que pertenece, sin `act_`. */
  accountId: string | null;
  /** Por qué no sirve de modelo; null si sirve. */
  blocked: string | null;
}

/** Los conjuntos de una campaña, con la cuenta a la que pertenecen. */
export async function listPublishAdSets(token: string, campaignId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ adsets: PublishAdSet[] }>> {
  const res = await graphList(
    {
      method: "GET",
      path: `${campaignId}/adsets`,
      token,
      query: { fields: "id,name,account_id,effective_status,optimization_goal,daily_budget,is_dynamic_creative", limit: "200" },
    },
    opts,
  );
  if (!res.ok) return res;
  const adsets = res.rows
    .filter((s) => str(s?.id))
    .map((s): PublishAdSet => ({
      id: String(s.id),
      name: str(s.name) ?? String(s.id),
      status: str(s.effective_status),
      optimizationGoal: str(s.optimization_goal),
      dailyBudget: minorToMajor(s.daily_budget),
      accountId: accountOf(s.account_id),
      // Un conjunto de creatividad dinámica admite un solo anuncio: no cabe un
      // anuncio por video.
      blocked: s.is_dynamic_creative === true ? "Usa creatividad dinámica: Meta solo le admite un anuncio." : null,
    }));
  return { ok: true, adsets: activeFirst(adsets) };
}

/** Lo que se guarda del creativo de modelo para rearmarlo con cada video. */
export interface TemplateCreative {
  id: string;
  name: string | null;
  object_story_spec: Record<string, any> | null;
  asset_feed_spec: Record<string, any> | null;
  url_tags: string | null;
}

export interface PublishAd {
  id: string;
  name: string;
  status: string | null;
  /** Cuenta publicitaria y conjunto a los que pertenece. */
  accountId: string | null;
  adsetId: string | null;
  conversionDomain: string | null;
  thumbnailUrl: string | null;
  creative: TemplateCreative | null;
  /** Lo que se reutiliza del anuncio, para enseñarlo antes de crear nada. */
  summary: TemplateSummary | null;
  /** Por qué no sirve de modelo; null si sirve. */
  blocked: string | null;
}

const AD_FIELDS =
  "id,name,account_id,adset_id,effective_status,conversion_domain,creative{id,name,object_story_spec,asset_feed_spec,url_tags,thumbnail_url}";

function publishAd(a: any): PublishAd {
  const c = a?.creative && typeof a.creative === "object" ? a.creative : null;
  const creative: TemplateCreative | null = c && str(c.id)
    ? {
        id: String(c.id),
        name: str(c.name),
        object_story_spec: c.object_story_spec && typeof c.object_story_spec === "object" ? c.object_story_spec : null,
        asset_feed_spec: c.asset_feed_spec && typeof c.asset_feed_spec === "object" ? c.asset_feed_spec : null,
        url_tags: str(c.url_tags),
      }
    : null;
  const probe = creative
    ? buildVideoCreative(creative, { videoId: "1", thumbnailUrl: "https://example.invalid/t.jpg", name: "x" })
    : null;
  return {
    id: String(a.id),
    name: str(a.name) ?? String(a.id),
    status: str(a.effective_status),
    accountId: accountOf(a.account_id),
    adsetId: str(a.adset_id),
    conversionDomain: str(a.conversion_domain),
    thumbnailUrl: str(c?.thumbnail_url),
    creative,
    summary: creative ? templateSummary(creative) : null,
    blocked: !creative ? "Meta no devolvió su creativo." : probe && !probe.ok ? probe.error : null,
  };
}

/** Los anuncios de un conjunto con su creativo. */
export async function listPublishAds(token: string, adsetId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ ads: PublishAd[] }>> {
  const res = await graphList({ method: "GET", path: `${adsetId}/ads`, token, query: { fields: AD_FIELDS, limit: "50" } }, opts, 4);
  if (!res.ok) return res;
  return { ok: true, ads: activeFirst(res.rows.filter((a) => str(a?.id)).map(publishAd)) };
}

/** Un anuncio con su creativo, tal como está ahora en Meta. */
export async function readPublishAd(token: string, adId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ ad: PublishAd }>> {
  const res = await graph({ method: "GET", path: adId, token, query: { fields: AD_FIELDS } }, opts);
  if (!res.ok) return res;
  if (!str(res.data?.id)) return { ok: false, error: "Meta no devolvió el anuncio." };
  return { ok: true, ad: publishAd(res.data) };
}

export interface PublishAdSetDetail {
  id: string;
  name: string;
  accountId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  campaignObjective: string | null;
  /** true: el presupuesto es de la campaña (CBO). */
  campaignBudget: boolean;
  dynamicCreative: boolean;
  /** El presupuesto diario propio del conjunto (ABO). null: lo lleva la campaña, o es total. */
  dailyBudget: number | null;
  /** true: el conjunto tiene un presupuesto total, no diario. */
  lifetimeBudget: boolean;
}

/** El conjunto de modelo, con su campaña y su cuenta. */
export async function readPublishAdSet(token: string, adsetId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ adset: PublishAdSetDetail }>> {
  const res = await graph(
    {
      method: "GET",
      path: adsetId,
      token,
      query: { fields: "id,name,account_id,is_dynamic_creative,daily_budget,lifetime_budget,campaign{id,name,objective,daily_budget,lifetime_budget}" },
    },
    opts,
  );
  if (!res.ok) return res;
  const d = res.data ?? {};
  return {
    ok: true,
    adset: {
      id: String(d.id ?? adsetId),
      name: str(d.name) ?? adsetId,
      accountId: accountOf(d.account_id),
      campaignId: str(d.campaign?.id),
      campaignName: str(d.campaign?.name),
      campaignObjective: str(d.campaign?.objective),
      campaignBudget: carriesBudget(d.campaign),
      dynamicCreative: d.is_dynamic_creative === true,
      dailyBudget: minorToMajor(d.daily_budget) || null,
      lifetimeBudget: Number(d.lifetime_budget) > 0,
    },
  };
}

export interface PublishCampaignDetail extends PublishCampaign {
  /** Cuenta publicitaria a la que pertenece, sin `act_`. */
  accountId: string | null;
}

/** Una campaña, para crear en ella con un modelo de otra. `objective` solo lo tiene una campaña: con otro objeto Meta contesta un error. */
export async function readPublishCampaign(token: string, campaignId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ campaign: PublishCampaignDetail }>> {
  const res = await graph(
    { method: "GET", path: campaignId, token, query: { fields: "id,name,account_id,effective_status,objective,daily_budget,lifetime_budget" } },
    opts,
  );
  if (!res.ok) return res;
  const d = res.data ?? {};
  if (!str(d.id)) return { ok: false, error: "Meta no devolvió la campaña." };
  return {
    ok: true,
    campaign: {
      id: String(d.id),
      name: str(d.name) ?? String(d.id),
      status: str(d.effective_status),
      objective: str(d.objective),
      dailyBudget: minorToMajor(d.daily_budget),
      campaignBudget: carriesBudget(d),
      accountId: accountOf(d.account_id),
    },
  };
}

// ── El creativo: el del modelo con otro video ──────────────────────────────

export interface TemplateSummary {
  pageId: string | null;
  instagramId: string | null;
  /** Textos principales (uno, o varios si el anuncio rota textos). */
  bodies: string[];
  titles: string[];
  descriptions: string[];
  link: string | null;
  cta: string | null;
  urlTags: string | null;
}

const texts = (rows: unknown): string[] =>
  Array.isArray(rows) ? [...new Set(rows.map((r: any) => str(r?.text)?.trim()).filter((t): t is string => Boolean(t)))] : [];

/** Qué textos, página, botón y URL se van a reutilizar. PURA. */
export function templateSummary(t: TemplateCreative): TemplateSummary {
  const oss = t.object_story_spec ?? {};
  const afs = t.asset_feed_spec ?? {};
  const vd = oss.video_data ?? null;
  const ld = oss.link_data ?? null;
  const one = (v: unknown) => (str(v)?.trim() ? [str(v)!.trim()] : []);
  const pick = (feed: string[], single: string[]) => (feed.length ? feed : single);
  return {
    pageId: str(oss.page_id),
    instagramId: str(oss.instagram_user_id) ?? str(oss.instagram_actor_id),
    bodies: pick(texts(afs.bodies), one(vd?.message ?? ld?.message)),
    titles: pick(texts(afs.titles), one(vd?.title ?? ld?.name)),
    descriptions: pick(texts(afs.descriptions), one(vd?.link_description ?? ld?.description)),
    link:
      str(afs.link_urls?.[0]?.website_url) ??
      str(vd?.call_to_action?.value?.link) ??
      str(ld?.call_to_action?.value?.link) ??
      str(ld?.link),
    cta: str(afs.call_to_action_types?.[0]) ?? str(vd?.call_to_action?.type) ?? str(ld?.call_to_action?.type),
    urlTags: t.url_tags,
  };
}

export interface NewVideo {
  videoId: string;
  /** La miniatura que Meta generó del video: un creativo de video la exige. */
  thumbnailUrl: string;
  name: string;
}

export type CreativeBuild = { ok: true; params: Record<string, unknown> } | { ok: false; error: string };

const stripLabels = (rows: unknown): unknown =>
  Array.isArray(rows)
    ? rows.map((r) => {
        if (!r || typeof r !== "object") return r;
        const { adlabels: _adlabels, ...rest } = r as Record<string, unknown>;
        return rest;
      })
    : rows;

/**
 * El creativo del anuncio de modelo con el video cambiado. PURA.
 *
 * Meta guarda un anuncio de tres formas y aquí se cubren las tres:
 *   - video suelto (`object_story_spec.video_data`): se cambia el video y su
 *     miniatura;
 *   - imagen o enlace (`link_data`): se pasa a video con el mismo texto,
 *     título, descripción, botón y URL;
 *   - varios textos que Meta rota (`asset_feed_spec`): se conservan todos y se
 *     cambia el video.
 * Lo que no se puede rearmar con otro video (carrusel, catálogo, una
 * publicación ya hecha, reglas por ubicación) se rechaza diciendo por qué, en
 * vez de crear un anuncio distinto del modelo.
 *
 * No se copian las mejoras automáticas del creativo (`degrees_of_freedom_spec`):
 * Meta cambió ese formato y devuelve valores que ya no acepta al escribir.
 */
export function buildVideoCreative(template: TemplateCreative, video: NewVideo): CreativeBuild {
  if (!/^\d+$/.test(video.videoId)) return { ok: false, error: "Video inválido." };
  if (!/^https:\/\//.test(video.thumbnailUrl)) return { ok: false, error: "El video todavía no tiene miniatura." };
  const base = templateParts(template);
  if (!base.ok) return base;
  const { oss, afs, ld, feedHasMedia } = base;

  if (afs) {
    if (feedHasMedia) {
      afs.videos = [{ video_id: video.videoId, thumbnail_url: video.thumbnailUrl }];
      delete afs.images;
    }
    swapFormats(afs, "SINGLE_IMAGE", "SINGLE_VIDEO");
  }

  if (oss.video_data && typeof oss.video_data === "object") {
    oss.video_data.video_id = video.videoId;
    delete oss.video_data.image_hash;
    oss.video_data.image_url = video.thumbnailUrl;
  } else if (ld && typeof ld === "object") {
    const feedHasLink = Boolean(afs && Array.isArray(afs.link_urls) && afs.link_urls.length);
    if (feedHasMedia && feedHasLink) {
      // El video y la URL van en `asset_feed_spec`: aquí solo quedan la página y el Instagram.
      delete oss.link_data;
    } else {
      const cta = ld.call_to_action && typeof ld.call_to_action === "object" ? ld.call_to_action : { type: "LEARN_MORE" };
      const link = str(cta.value?.link) ?? str(ld.link);
      if (!link) return { ok: false, error: "No tiene URL de destino: elige otro anuncio de modelo." };
      const videoData: Record<string, unknown> = {
        video_id: video.videoId,
        image_url: video.thumbnailUrl,
        call_to_action: { ...cta, value: { ...(cta.value ?? {}), link } },
      };
      if (str(ld.message)) videoData.message = ld.message;
      if (str(ld.name)) videoData.title = ld.name;
      if (str(ld.description)) videoData.link_description = ld.description;
      // Anuncios a WhatsApp: el saludo que abre el chat va con el anuncio.
      if (ld.page_welcome_message != null) videoData.page_welcome_message = ld.page_welcome_message;
      oss.video_data = videoData;
      delete oss.link_data;
    }
  } else if (!feedHasMedia) {
    return { ok: false, error: "Meta no devolvió de qué está hecho: elige otro anuncio de modelo." };
  }

  return { ok: true, params: creativeParams(template, video.name, oss, afs) };
}

export interface NewImage {
  imageHash: string;
  name: string;
}

/**
 * El creativo del anuncio de modelo con una imagen. PURA. Las mismas tres
 * formas que con un video: una imagen o enlace cambia de imagen, un video pasa
 * a imagen con el mismo texto, título, botón y URL, y los textos que Meta rota
 * se conservan todos.
 */
export function buildImageCreative(template: TemplateCreative, image: NewImage): CreativeBuild {
  if (!/^[A-Za-z0-9_-]{8,}$/.test(image.imageHash)) return { ok: false, error: "Imagen inválida." };
  const base = templateParts(template);
  if (!base.ok) return base;
  const { oss, afs, ld, feedHasMedia } = base;
  const vd = oss.video_data && typeof oss.video_data === "object" ? oss.video_data : null;

  if (afs) {
    if (feedHasMedia) {
      afs.images = [{ hash: image.imageHash }];
      delete afs.videos;
    }
    swapFormats(afs, "SINGLE_VIDEO", "SINGLE_IMAGE");
  }

  const feedHasLink = Boolean(afs && Array.isArray(afs.link_urls) && afs.link_urls.length);
  if (feedHasMedia && feedHasLink) {
    // La imagen y la URL van en `asset_feed_spec`: aquí solo quedan la página y el Instagram.
    delete oss.video_data;
    delete oss.link_data;
  } else if (ld && typeof ld === "object") {
    ld.image_hash = image.imageHash;
    // Los recortes y la imagen por dirección son de la imagen vieja.
    delete ld.picture;
    delete ld.image_crops;
  } else if (vd) {
    const link = str(vd.call_to_action?.value?.link);
    if (!link) return { ok: false, error: "No tiene URL de destino, y un anuncio de imagen la necesita: elige otro anuncio de modelo." };
    const linkData: Record<string, unknown> = { image_hash: image.imageHash, link, call_to_action: vd.call_to_action };
    if (str(vd.message)) linkData.message = vd.message;
    if (str(vd.title)) linkData.name = vd.title;
    if (str(vd.link_description)) linkData.description = vd.link_description;
    if (vd.page_welcome_message != null) linkData.page_welcome_message = vd.page_welcome_message;
    oss.link_data = linkData;
    delete oss.video_data;
  } else if (!feedHasMedia) {
    return { ok: false, error: "Meta no devolvió de qué está hecho: elige otro anuncio de modelo." };
  }
  return { ok: true, params: creativeParams(template, image.name, oss, afs) };
}

type TemplateParts =
  | { ok: true; oss: Record<string, any>; afs: Record<string, any> | null; ld: Record<string, any> | null; feedHasMedia: boolean }
  | { ok: false; error: string };

/** El creativo de modelo copiado y limpio, o por qué no se puede rearmar con otro archivo. PURA. */
function templateParts(template: TemplateCreative): TemplateParts {
  const oss = clone(template.object_story_spec);
  if (!oss || !str(oss.page_id)) {
    return { ok: false, error: "Usa una publicación ya hecha o no tiene página: elige otro anuncio de modelo." };
  }
  if (oss.template_data) return { ok: false, error: "Es un anuncio de catálogo: elige otro anuncio de modelo." };
  if (oss.photo_data || oss.text_data) return { ok: false, error: "Es una publicación de foto o texto: elige otro anuncio de modelo." };
  const afs = clone(template.asset_feed_spec);
  if (afs && Array.isArray(afs.asset_customization_rules) && afs.asset_customization_rules.length) {
    return { ok: false, error: "Cambia de creativo según la ubicación: elige otro anuncio de modelo." };
  }
  const ld = oss.link_data ?? null;
  if (ld && Array.isArray(ld.child_attachments) && ld.child_attachments.length) {
    return { ok: false, error: "Es un carrusel: elige otro anuncio de modelo." };
  }
  if (afs) for (const key of ["bodies", "titles", "descriptions", "link_urls"]) if (key in afs) afs[key] = stripLabels(afs[key]);
  const feedHasMedia = Boolean(afs && ((Array.isArray(afs.videos) && afs.videos.length) || (Array.isArray(afs.images) && afs.images.length)));
  return { ok: true, oss, afs, ld, feedHasMedia };
}

function swapFormats(afs: Record<string, any>, from: string, to: string): void {
  if (Array.isArray(afs.ad_formats)) afs.ad_formats = [...new Set(afs.ad_formats.map((f: unknown) => (f === from ? to : f)))];
}

function creativeParams(template: TemplateCreative, name: string, oss: Record<string, any>, afs: Record<string, any> | null): Record<string, unknown> {
  const params: Record<string, unknown> = { name: name.slice(0, 250), object_story_spec: oss };
  if (afs && Object.keys(afs).length) params.asset_feed_spec = afs;
  if (template.url_tags) params.url_tags = template.url_tags;
  return params;
}

// ── Textos y enlace distintos de los del modelo ────────────────────────────

/** Lo que se pidió distinto del anuncio de modelo. Lo que no está, se hereda. */
export interface CopyOverrides {
  primary_text?: string;
  headline?: string;
  description?: string;
  link_url?: string;
}

/** Los topes de Meta para lo que se escribe; lo que recorta en pantalla es menos. */
export const COPY_LIMITS = { primary_text: 5_000, headline: 255, description: 255, link_url: 2_000 } as const;

/**
 * El creativo de modelo con los textos o el enlace pedidos. PURA. Si el modelo
 * rota varios textos, el pedido reemplaza a todos: se pidió uno. Un anuncio
 * que abre un chat no lleva a una página, así que su enlace no se cambia.
 */
export function applyCopyOverrides(
  template: TemplateCreative,
  copy: CopyOverrides | null | undefined,
): { ok: true; template: TemplateCreative } | { ok: false; error: string } {
  if (!copy || !Object.values(copy).some(Boolean)) return { ok: true, template };
  const next = clone(template);
  const oss = next.object_story_spec ?? {};
  const afs = next.asset_feed_spec;
  const vd = oss.video_data && typeof oss.video_data === "object" ? oss.video_data : null;
  const ld = oss.link_data && typeof oss.link_data === "object" ? oss.link_data : null;
  const feed = (key: string, text: string) => {
    if (afs && Array.isArray(afs[key]) && afs[key].length) afs[key] = [{ text }];
  };
  /** Sin textos sueltos ni en el feed, el pedido no tendría dónde ir. */
  const inFeed = (key: string) => Boolean(afs && Array.isArray(afs[key]) && afs[key].length);
  const put = (key: string, inVideo: string, inLink: string, text: string) => {
    feed(key, text);
    if (vd && (!inFeed(key) || vd[inVideo] != null)) vd[inVideo] = text;
    if (ld && (!inFeed(key) || ld[inLink] != null)) ld[inLink] = text;
    if (!vd && !ld && afs && !inFeed(key)) afs[key] = [{ text }];
  };
  if (copy.primary_text) put("bodies", "message", "message", copy.primary_text);
  if (copy.headline) put("titles", "title", "name", copy.headline);
  if (copy.description) put("descriptions", "link_description", "description", copy.description);

  if (copy.link_url) {
    const url = copy.link_url;
    const cta = vd?.call_to_action ?? ld?.call_to_action ?? null;
    const opensChat = cta?.value?.app_destination != null || /MESSAGE|WHATSAPP/.test(str(cta?.type) ?? str(afs?.call_to_action_types?.[0]) ?? "");
    if (opensChat) return { ok: false, error: "El anuncio de modelo abre un chat, no una página: su enlace no se puede cambiar. Elige otro anuncio de modelo o quita el enlace." };
    if (vd) vd.call_to_action = { ...(vd.call_to_action ?? { type: "LEARN_MORE" }), value: { ...(vd.call_to_action?.value ?? {}), link: url } };
    if (ld) {
      ld.link = url;
      // El enlace que se enseña debajo del anuncio era el de la página vieja.
      delete ld.caption;
      if (ld.call_to_action?.value?.link != null) ld.call_to_action = { ...ld.call_to_action, value: { ...ld.call_to_action.value, link: url } };
    }
    if (afs && Array.isArray(afs.link_urls) && afs.link_urls.length) {
      const { display_url: _display, ...first } = afs.link_urls[0] ?? {};
      afs.link_urls = [{ ...first, website_url: url }];
    } else if (!vd && !ld && afs) {
      afs.link_urls = [{ website_url: url }];
    }
  }
  return { ok: true, template: next };
}

/** El dominio de un enlace, sin `www.`; null si no es una dirección https. PURA. */
export function linkDomain(url: string | null | undefined): string | null {
  try {
    const parsed = new URL(String(url ?? ""));
    return parsed.protocol === "https:" ? parsed.hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/** El nombre del anuncio: el del archivo, sin la extensión. PURA. */
export function adNameFromFile(fileName: string): string {
  return fileName.replace(/\.[A-Za-z0-9]{2,5}$/, "").replace(/\s+/g, " ").trim().slice(0, 250) || "Video";
}

// ── Requisitos del video ───────────────────────────────────────────────────

/**
 * Los límites que publica el centro de ayuda de Meta para un video de anuncio.
 * Son los de las ubicaciones más comunes: el conjunto puede no usarlas todas,
 * por eso lo que sale de aquí son AVISOS y nunca frenan una tanda.
 */
export const VIDEO_LIMITS = {
  /** Peso máximo de un video. */
  maxBytes: 4 * 1024 ** 3,
  /** Duración mínima de cualquier ubicación. */
  minMs: 1_000,
  /** Stories de Facebook: de 1 segundo a 2 minutos. */
  storiesMaxMs: 120_000,
  /** Instagram (feed, Stories, explorar): hasta 60 minutos. */
  instagramMaxMs: 60 * 60_000,
  /** Feed de Facebook: hasta 241 minutos. */
  feedMaxMs: 241 * 60_000,
  /** De 9:16 (Stories y Reels) a 1.91:1 (el más horizontal del feed). */
  minRatio: 9 / 16,
  maxRatio: 1.91,
  /** Ancho mínimo de Instagram Stories (600 × 1067). */
  minWidth: 600,
} as const;

/** Margen de la proporción: un 1080 × 1936 sigue siendo un 9:16. */
const RATIO_SLACK = 0.02;

export interface VideoSpec {
  name: string;
  /** Bytes. */
  size: number;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
}

const clock = (ms: number): string => {
  const total = Math.round(ms / 1000);
  if (total >= 3600) return `${Math.round(total / 60)} min`;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * Qué no encaja de un video con los límites de Meta, en frases para la persona.
 * Lista vacía: nada que avisar con lo que se sabe (una medida que falta no
 * avisa: no se inventa). PURA.
 */
export function videoSpecWarnings(v: VideoSpec): string[] {
  const out: string[] = [];
  const L = VIDEO_LIMITS;

  if (Number.isFinite(v.size) && v.size > L.maxBytes) {
    out.push(`Pesa ${(v.size / 1024 ** 3).toFixed(1)} GB: Meta admite videos de hasta 4 GB.`);
  }

  const ext = /\.([A-Za-z0-9]{2,5})$/.exec(v.name ?? "")?.[1]?.toLowerCase() ?? "";
  const mime = String(v.mimeType ?? "").toLowerCase();
  const recommended = ext === "mp4" || ext === "mov" || mime === "video/mp4" || mime === "video/quicktime";
  if (!recommended) out.push(`${ext ? `Es .${ext}` : "No es MP4 ni MOV"}: Meta recomienda subir los videos en MP4 o MOV.`);

  const ms = v.durationMs;
  if (ms != null && Number.isFinite(ms) && ms > 0) {
    if (ms < L.minMs) out.push("Dura menos de 1 segundo: las ubicaciones de Meta piden al menos 1 segundo.");
    else if (ms > L.feedMaxMs) out.push(`Dura ${clock(ms)}: el feed de Facebook admite hasta 241 minutos.`);
    else if (ms > L.instagramMaxMs) out.push(`Dura ${clock(ms)}: Instagram admite hasta 60 minutos.`);
    else if (ms > L.storiesMaxMs) out.push(`Dura ${clock(ms)}: las Stories de Facebook admiten hasta 2 minutos.`);
  }

  const { width: w, height: h } = v;
  if (w != null && h != null && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    const ratio = w / h;
    const size = `${Math.round(w)} × ${Math.round(h)}`;
    if (ratio < L.minRatio * (1 - RATIO_SLACK)) out.push(`Mide ${size}: es más vertical que 9:16, el formato de Stories y Reels.`);
    else if (ratio > L.maxRatio * (1 + RATIO_SLACK)) out.push(`Mide ${size}: es más horizontal que 1.91:1, el más ancho que admite el feed.`);
    if (w < L.minWidth) out.push(`Tiene ${Math.round(w)} px de ancho: Instagram Stories pide al menos 600.`);
  }
  return out;
}

/** true: Drive no dio todas las medidas, así que el video no se pudo comparar entero. PURA. */
export function videoSpecUnknown(v: VideoSpec): boolean {
  return !(v.width && v.height && v.durationMs);
}

/** Lo que se avisa de una imagen. Comparte proporción y ancho con los videos. */
export const IMAGE_LIMITS = { maxBytes: 30 * 1024 ** 2, minRatio: VIDEO_LIMITS.minRatio, maxRatio: VIDEO_LIMITS.maxRatio, minWidth: VIDEO_LIMITS.minWidth } as const;

/** Qué no encaja de una imagen con los límites de Meta. Avisa, no frena. PURA. */
export function imageSpecWarnings(v: Omit<VideoSpec, "durationMs">): string[] {
  const out: string[] = [];
  const L = IMAGE_LIMITS;
  if (Number.isFinite(v.size) && v.size > L.maxBytes) out.push(`Pesa ${Math.round(v.size / 1024 ** 2)} MB: Meta admite imágenes de hasta 30 MB.`);
  const { width: w, height: h } = v;
  if (w != null && h != null && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    const ratio = w / h;
    const size = `${Math.round(w)} × ${Math.round(h)}`;
    if (ratio < L.minRatio * (1 - RATIO_SLACK)) out.push(`Mide ${size}: es más vertical que 9:16, el formato de Stories y Reels.`);
    else if (ratio > L.maxRatio * (1 + RATIO_SLACK)) out.push(`Mide ${size}: es más horizontal que 1.91:1, el más ancho que admite el feed.`);
    if (w < L.minWidth) out.push(`Tiene ${Math.round(w)} px de ancho: las ubicaciones de Meta piden al menos 600.`);
  }
  return out;
}

// ── Escrituras ─────────────────────────────────────────────────────────────

/**
 * Copia el conjunto de modelo dentro de su campaña, sin sus anuncios y EN
 * PAUSA. Meta copia público, píxel, optimización, ubicaciones y fechas.
 */
export async function copyAdSetPaused(
  token: string,
  adsetId: string,
  campaignId: string,
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ adsetId: string }>> {
  const res = await graph(
    {
      method: "POST",
      path: `${adsetId}/copies`,
      token,
      form: { campaign_id: campaignId, deep_copy: false, status_option: "PAUSED" },
      timeoutMs: 60_000,
    },
    opts,
  );
  if (!res.ok) return res;
  const id = str(res.data?.copied_adset_id);
  return id ? { ok: true, adsetId: id } : { ok: false, error: "Meta no devolvió el conjunto copiado." };
}

/** Pone el nombre del conjunto nuevo y, si se pidió, su tope de gasto (CBO) o su presupuesto diario (ABO). */
export async function nameAdSet(
  token: string,
  adsetId: string,
  input: { name: string; dailySpendCap?: number | null; dailyBudget?: number | null },
  opts?: MetaWriteOpts,
): Promise<MetaResult<object>> {
  const form: Record<string, unknown> = { name: input.name.slice(0, 250) };
  if (input.dailySpendCap != null && input.dailySpendCap > 0) form.daily_spend_cap = Math.round(input.dailySpendCap * 100);
  if (input.dailyBudget != null && input.dailyBudget > 0) form.daily_budget = Math.round(input.dailyBudget * 100);
  const res = await graph({ method: "POST", path: adsetId, token, form }, opts);
  return res.ok ? { ok: true } : res;
}

/**
 * Sube una imagen a la cuenta (`/adimages`) y devuelve su `image_hash`. Meta
 * exige un nombre con extensión; la misma imagen dos veces da el mismo hash.
 */
export async function uploadImageToMeta(
  token: string,
  accountId: string,
  input: { bytes: Uint8Array; fileName: string; mimeType: string },
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ imageHash: string }>> {
  const multipart = new FormData();
  multipart.set("filename", new Blob([input.bytes as BlobPart], { type: input.mimeType }), imageFileName(input.fileName, input.mimeType));
  const res = await graph({ method: "POST", path: `${act(accountId)}/adimages`, token, multipart, timeoutMs: 60_000 }, opts);
  if (!res.ok) return res;
  const images = res.data?.images;
  const hash = images && typeof images === "object" ? str((Object.values(images)[0] as any)?.hash) : null;
  return hash ? { ok: true, imageHash: hash } : { ok: false, error: "Meta no devolvió la imagen subida." };
}

/** Un nombre de archivo sin acentos ni símbolos y con su extensión. PURA. */
export function imageFileName(name: string, mimeType: string): string {
  const ext = mimeType === "image/png" ? "png" : "jpg";
  const base = name
    .replace(/\.[A-Za-z0-9]{2,5}$/, "")
    .normalize("NFD")
    .replace(/[^A-Za-z0-9 _-]/g, "")
    .trim()
    .slice(0, 100);
  return `${base || "imagen"}.${ext}`;
}

export interface UploadWindow {
  /** Primer byte que Meta espera. */
  start: number;
  /** Byte (excluido) hasta el que espera el siguiente trozo. */
  end: number;
}

const windowOf = (d: any): UploadWindow | null => {
  const start = Number(d?.start_offset);
  const end = Number(d?.end_offset);
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
};

/** Abre la subida por trozos de un video en la cuenta. */
export async function startVideoUpload(
  token: string,
  accountId: string,
  fileSize: number,
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ videoId: string; sessionId: string; window: UploadWindow }>> {
  const res = await graph(
    { method: "POST", path: `${act(accountId)}/advideos`, token, video: true, form: { upload_phase: "start", file_size: fileSize } },
    opts,
  );
  if (!res.ok) return res;
  const videoId = str(res.data?.video_id);
  const sessionId = str(res.data?.upload_session_id);
  const window = windowOf(res.data);
  if (!videoId || !sessionId || !window) return { ok: false, error: "Meta no abrió la subida del video." };
  return { ok: true, videoId, sessionId, window };
}

/** Manda un trozo. Meta responde qué trozo quiere después. */
export async function transferVideoChunk(
  token: string,
  accountId: string,
  sessionId: string,
  start: number,
  bytes: Uint8Array,
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ window: UploadWindow }>> {
  const multipart = new FormData();
  multipart.set("upload_phase", "transfer");
  multipart.set("upload_session_id", sessionId);
  multipart.set("start_offset", String(start));
  multipart.set("video_file_chunk", new Blob([bytes as BlobPart], { type: "application/octet-stream" }), "chunk");
  const res = await graph({ method: "POST", path: `${act(accountId)}/advideos`, token, video: true, multipart, timeoutMs: 90_000 }, opts);
  if (!res.ok) return res;
  const window = windowOf(res.data);
  return window ? { ok: true, window } : { ok: false, error: "Meta no confirmó el trozo del video." };
}

/** Cierra la subida: Meta empieza a procesar el video. */
export async function finishVideoUpload(
  token: string,
  accountId: string,
  sessionId: string,
  title: string,
  opts?: MetaWriteOpts,
): Promise<MetaResult<object>> {
  const res = await graph(
    {
      method: "POST",
      path: `${act(accountId)}/advideos`,
      token,
      video: true,
      form: { upload_phase: "finish", upload_session_id: sessionId, title: title.slice(0, 250) },
      timeoutMs: 60_000,
    },
    opts,
  );
  return res.ok ? { ok: true } : res;
}

export type VideoState = "ready" | "processing" | "error";

/** ¿Ya procesó Meta el video? Con su miniatura si la tiene. */
export async function videoStatus(
  token: string,
  videoId: string,
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ state: VideoState; thumbnailUrl: string | null; detail: string | null }>> {
  const res = await graph({ method: "GET", path: videoId, token, query: { fields: "status,picture" }, timeoutMs: 15_000 }, opts);
  if (!res.ok) return res;
  const raw = str(res.data?.status?.video_status)?.toLowerCase() ?? "";
  const state: VideoState = raw === "ready" ? "ready" : raw === "error" || raw === "expired" ? "error" : "processing";
  const phaseError = res.data?.status?.processing_phase?.errors?.[0]?.message ?? res.data?.status?.uploading_phase?.errors?.[0]?.message;
  return { ok: true, state, thumbnailUrl: str(res.data?.picture), detail: str(phaseError) };
}

/** La miniatura preferida del video (la que Meta enseña en la biblioteca). */
export async function videoThumbnail(token: string, videoId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ url: string | null }>> {
  const res = await graph({ method: "GET", path: `${videoId}/thumbnails`, token, query: { fields: "uri,is_preferred" }, timeoutMs: 15_000 }, opts);
  if (!res.ok) return res;
  const rows: any[] = res.data?.data ?? [];
  const best = rows.find((r) => r?.is_preferred === true && str(r?.uri)) ?? rows.find((r) => str(r?.uri));
  return { ok: true, url: str(best?.uri) };
}

/** Crea el creativo en la cuenta. */
export async function createAdCreative(
  token: string,
  accountId: string,
  params: Record<string, unknown>,
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ id: string }>> {
  const res = await graph({ method: "POST", path: `${act(accountId)}/adcreatives`, token, form: params, timeoutMs: 60_000 }, opts);
  if (!res.ok) return res;
  const id = str(res.data?.id);
  return id ? { ok: true, id } : { ok: false, error: "Meta no devolvió el creativo." };
}

/** Crea el anuncio EN PAUSA dentro del conjunto nuevo. */
export async function createPausedAd(
  token: string,
  accountId: string,
  input: { name: string; adsetId: string; creativeId: string; conversionDomain?: string | null },
  opts?: MetaWriteOpts,
): Promise<MetaResult<{ id: string }>> {
  const form: Record<string, unknown> = {
    name: input.name.slice(0, 250),
    adset_id: input.adsetId,
    creative: { creative_id: input.creativeId },
    status: "PAUSED",
  };
  if (input.conversionDomain) form.conversion_domain = input.conversionDomain;
  const res = await graph({ method: "POST", path: `${act(accountId)}/ads`, token, form, timeoutMs: 60_000 }, opts);
  if (!res.ok) return res;
  const id = str(res.data?.id);
  return id ? { ok: true, id } : { ok: false, error: "Meta no devolvió el anuncio." };
}

/** El anuncio que ya lleva ese nombre en el conjunto, si existe: evita crear dos veces el mismo. */
export async function findAdByName(token: string, adsetId: string, name: string, opts?: MetaWriteOpts): Promise<MetaResult<{ id: string | null }>> {
  const res = await graphList({ method: "GET", path: `${adsetId}/ads`, token, query: { fields: "id,name", limit: "200" } }, opts, 3);
  if (!res.ok) return res;
  const wanted = name.slice(0, 250);
  return { ok: true, id: str(res.rows.find((a) => a?.name === wanted)?.id) };
}

// ── La revisión de Meta ────────────────────────────────────────────────────

/**
 * Lo que Meta dice de un anuncio ya creado (MOM §17.9, «Comprobaciones»). No es un estado de
 * Kapta ni se guarda: se lee de Meta cada vez.
 *   rejected   — Meta lo rechazó; `reasons` trae sus motivos, con sus palabras.
 *   in_review  — está en revisión.
 *   processing — Meta todavía lo está procesando.
 *   issues     — Meta le ve un problema que impide o limita la entrega.
 *   clear      — Meta no reporta rechazo ni problema (en pausa puede no haberlo revisado aún).
 *   gone       — ya no está en el conjunto (alguien lo borró o lo archivó).
 *   unknown    — Meta no dijo su estado.
 */
export type AdReviewState = "rejected" | "in_review" | "processing" | "issues" | "clear" | "gone" | "unknown";

export interface AdReview {
  state: AdReviewState;
  /** El `effective_status` de Meta, tal cual. */
  status: string | null;
  /** Lo que dijo Meta, sin traducir ni resumir. */
  reasons: string[];
}

const CLEAR_STATUSES = new Set(["ACTIVE", "PAUSED", "ADSET_PAUSED", "CAMPAIGN_PAUSED", "AD_PAUSED", "PREAPPROVED"]);

/**
 * Aplana lo que Meta manda en `ad_review_feedback`: `{ "Política": "explicación" }`.
 * Lo de una sola ubicación viene anidado (`{ instagram: { … } }`) y sale con
 * su nombre delante.
 */
function feedbackReasons(node: unknown, depth = 0): string[] {
  if (typeof node === "string") return node.trim() ? [node.trim()] : [];
  if (!node || typeof node !== "object" || depth > 3) return [];
  if (Array.isArray(node)) return node.flatMap((n) => feedbackReasons(n, depth + 1));
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => {
    if (typeof value === "string") {
      const text = value.trim();
      return [text && text !== key ? `${key}: ${text}` : key];
    }
    return feedbackReasons(value, depth + 1).map((reason) => `${key} — ${reason}`);
  });
}

const unique = (rows: string[]): string[] => [...new Set(rows.map((r) => r.replace(/\s+/g, " ").trim()).filter(Boolean))];

/** El estado de revisión de una fila de `/{adset}/ads`. PURA. */
export function adReviewOf(row: any): AdReview {
  const status = str(row?.effective_status)?.toUpperCase() ?? null;
  const feedback = row?.ad_review_feedback;
  const global = unique(feedbackReasons(feedback?.global));
  const placements = unique(feedbackReasons(feedback?.placement_specific));
  const issues = unique(
    (Array.isArray(row?.issues_info) ? row.issues_info : []).map((i: any) => {
      const summary = str(i?.error_summary) ?? "";
      const message = str(i?.error_message) ?? "";
      return summary && message && !message.includes(summary) ? `${summary}: ${message}` : message || summary;
    }),
  );

  if (status === "DELETED" || status === "ARCHIVED") return { state: "gone", status, reasons: [] };
  if (status === "DISAPPROVED" || global.length) return { state: "rejected", status, reasons: unique([...global, ...placements, ...issues]) };
  if (status === "PENDING_REVIEW") return { state: "in_review", status, reasons: [] };
  if (status === "IN_PROCESS") return { state: "processing", status, reasons: [] };
  if (status === "WITH_ISSUES" || status === "PENDING_BILLING_INFO" || placements.length || issues.length) {
    return { state: "issues", status, reasons: unique([...placements, ...issues]) };
  }
  if (status && CLEAR_STATUSES.has(status)) return { state: "clear", status, reasons: [] };
  return { state: "unknown", status, reasons: [] };
}

/** Un anuncio que Kapta creó y que ya no sale en la lista del conjunto. */
export const AD_REVIEW_GONE: AdReview = { state: "gone", status: null, reasons: [] };

/** Cuántos anuncios hay en cada estado de revisión. PURA. */
export function countAdReviews(reviews: AdReview[]): Record<AdReviewState, number> {
  const counts: Record<AdReviewState, number> = { rejected: 0, in_review: 0, processing: 0, issues: 0, clear: 0, gone: 0, unknown: 0 };
  for (const review of reviews) counts[review.state] += 1;
  return counts;
}

export interface AdSetReview {
  /** Por id de anuncio. Un anuncio borrado o archivado no aparece: Meta no lo lista. */
  ads: Map<string, AdReview>;
  /** false: Meta no devolvió los motivos, solo el estado de cada anuncio. */
  detail: boolean;
}

/**
 * El estado de revisión de los anuncios de un conjunto. Solo lee. Si Meta no
 * acepta los campos de motivo, vuelve a pedir solo el estado: saber que algo
 * está rechazado vale más que no saber nada.
 */
export async function listAdSetReview(token: string, adsetId: string, opts?: MetaWriteOpts): Promise<MetaResult<AdSetReview>> {
  const read = (fields: string) => graphList({ method: "GET", path: `${adsetId}/ads`, token, query: { fields, limit: "200" }, timeoutMs: 20_000 }, opts, 3);
  let detail = true;
  let res = await read("id,name,effective_status,ad_review_feedback,issues_info");
  if (!res.ok && !res.transient) {
    const basic = await read("id,name,effective_status");
    if (!basic.ok) return basic;
    res = basic;
    detail = false;
  }
  if (!res.ok) return res;
  const ads = new Map<string, AdReview>();
  for (const row of res.rows) {
    const id = str(row?.id);
    if (id) ads.set(id, adReviewOf(row));
  }
  return { ok: true, ads, detail };
}

/** Dónde se revisa y se activa el conjunto nuevo. PURA. */
export function adsManagerAdSetUrl(accountId: string, adsetId: string): string {
  const account = String(accountId).replace(/^act_/, "");
  return `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${account}&selected_adset_ids=${adsetId}`;
}
