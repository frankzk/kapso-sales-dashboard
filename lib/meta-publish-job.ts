// El motor de «Publicar videos» (MOM §17.9): lleva una tanda de videos de una
// carpeta de Drive a anuncios EN PAUSA dentro de un conjunto nuevo de Meta.
//
// Trabaja POR PASOS. Una llamada (`runPublishStep`) avanza lo que cabe en su
// presupuesto de tiempo y deja el estado guardado; la siguiente sigue desde
// ahí. Así una tanda de 24 videos no depende de una sola petición larga, y si
// la pestaña se cierra a la mitad se retoma sin subir nada dos veces.
//
// Estados de un video (los únicos que existen):
//   pending → uploading → processing → done
//                                    ↘ failed (desde cualquiera; se reintenta a mano)
//   - pending:    todavía no se abrió la subida en Meta.
//   - uploading:  la subida está abierta; `next_start` dice por dónde va.
//   - processing: el video ya está en Meta; se espera a que lo procese para
//                 crear el creativo y el anuncio.
//   - done:       el anuncio existe, en pausa.
//   - failed:     Meta o Drive dijeron que no; `error` guarda sus palabras.
//
// Este archivo no sabe de Supabase ni de fetch: recibe el almacén y las
// llamadas a Meta y a Drive, y por eso se prueba entero sin red.

import { adsManagerAdSetUrl } from "./meta-ads-publish";
import type { CreativeBuild, MetaResult, NewVideo, TemplateCreative, UploadWindow, VideoState } from "./meta-ads-publish";

export type PublishJobStatus = "pending" | "running" | "done" | "failed";
export type PublishItemStatus = "pending" | "uploading" | "processing" | "done" | "failed";

export interface PublishJob {
  id: string;
  store_id: string;
  /** Cuenta publicitaria, sin `act_`. */
  account_id: string;
  campaign_id: string;
  campaign_name: string | null;
  model_adset_id: string;
  model_adset_name: string | null;
  model_ad_id: string;
  model_ad_name: string | null;
  /** El creativo del anuncio de modelo, como estaba al crear la tanda. */
  template: TemplateCreative;
  conversion_domain: string | null;
  drive_folder_id: string;
  drive_folder_name: string | null;
  adset_name: string;
  /** Tope de gasto diario del conjunto nuevo, en la moneda de la cuenta. null: sin tope. */
  daily_spend_cap: number | null;
  new_adset_id: string | null;
  /** true: el conjunto nuevo ya tiene su nombre (y su tope, si Meta lo aceptó). */
  adset_ready: boolean;
  status: PublishJobStatus;
  error: string | null;
  /** Algo que salió distinto de lo pedido sin impedir la tanda (p. ej. Meta rechazó el tope). */
  warning: string | null;
  attempts: number;
  locked_until: string | null;
  created_at: string;
}

export interface PublishItem {
  id: string;
  job_id: string;
  position: number;
  drive_file_id: string;
  file_name: string;
  file_size: number;
  ad_name: string;
  status: PublishItemStatus;
  upload_session_id: string | null;
  video_id: string | null;
  /** Primer byte que Meta espera en el siguiente trozo. */
  next_start: number | null;
  next_end: number | null;
  /** Cuándo se cerró la subida: desde ahí el video ya está entero en Meta. */
  uploaded_at: string | null;
  creative_id: string | null;
  ad_id: string | null;
  /** Fallos seguidos en la etapa actual. */
  attempts: number;
  /** Cuántas veces se abrió la subida de este video. */
  upload_starts: number;
  error: string | null;
  locked_until: string | null;
  next_check_at: string | null;
}

export type PublishJobPatch = Partial<Omit<PublishJob, "id" | "store_id" | "created_at">>;
export type PublishItemPatch = Partial<Omit<PublishItem, "id" | "job_id" | "position">>;

/** Donde vive el estado. La implementación real es Supabase; las pruebas usan memoria. */
export interface PublishStore {
  getJob(jobId: string): Promise<PublishJob | null>;
  /** Toma la preparación del conjunto si nadie la tiene. false: otro la tiene. */
  claimJob(jobId: string, nowIso: string, untilIso: string): Promise<boolean>;
  updateJob(jobId: string, patch: PublishJobPatch): Promise<void>;
  listItems(jobId: string): Promise<PublishItem[]>;
  /** Toma el video si sigue abierto y nadie lo tiene. null: otro lo tomó. */
  claimItem(itemId: string, nowIso: string, untilIso: string): Promise<PublishItem | null>;
  updateItem(itemId: string, patch: PublishItemPatch): Promise<void>;
}

/** Las llamadas a Meta que usa el motor (las de `lib/meta-ads-publish.ts`). */
export interface PublishMetaApi {
  copyAdSetPaused(token: string, adsetId: string, campaignId: string): Promise<MetaResult<{ adsetId: string }>>;
  nameAdSet(token: string, adsetId: string, input: { name: string; dailySpendCap?: number | null }): Promise<MetaResult<object>>;
  startVideoUpload(token: string, accountId: string, fileSize: number): Promise<MetaResult<{ videoId: string; sessionId: string; window: UploadWindow }>>;
  transferVideoChunk(token: string, accountId: string, sessionId: string, start: number, bytes: Uint8Array): Promise<MetaResult<{ window: UploadWindow }>>;
  finishVideoUpload(token: string, accountId: string, sessionId: string, title: string): Promise<MetaResult<object>>;
  videoStatus(token: string, videoId: string): Promise<MetaResult<{ state: VideoState; thumbnailUrl: string | null; detail: string | null }>>;
  videoThumbnail(token: string, videoId: string): Promise<MetaResult<{ url: string | null }>>;
  buildVideoCreative(template: TemplateCreative, video: NewVideo): CreativeBuild;
  createAdCreative(token: string, accountId: string, params: Record<string, unknown>): Promise<MetaResult<{ id: string }>>;
  createPausedAd(
    token: string,
    accountId: string,
    input: { name: string; adsetId: string; creativeId: string; conversionDomain?: string | null },
  ): Promise<MetaResult<{ id: string }>>;
  findAdByName(token: string, adsetId: string, name: string): Promise<MetaResult<{ id: string | null }>>;
}

export interface PublishDeps {
  store: PublishStore;
  /** Token de Meta de la tienda. */
  token: string;
  meta: PublishMetaApi;
  /** Los bytes `[start, end)` del archivo de Drive. Lanza con `transient` si vale reintentar. */
  driveRange(fileId: string, start: number, end: number): Promise<Uint8Array>;
  /** Cuánto se lee de Drive de una vez. Por defecto 8 MB: varios trozos de Meta salen del mismo tramo. */
  readAheadBytes?: number;
  now?: () => number;
}

export interface PublishStepResult {
  /**
   * Qué hace quien llama:
   *   continue — queda trabajo y tiempo no: vuelve a llamar ya.
   *   wait     — todo lo abierto lo tiene otro o espera a Meta: vuelve en unos segundos.
   *   stop     — la tanda terminó (o no se puede seguir sin una persona).
   */
  next: "continue" | "wait" | "stop";
}

/** Meta admite 50 anuncios por conjunto: una tanda no puede llevar más. */
export const PUBLISH_MAX_VIDEOS = 50;
/** Fallos seguidos que se toleran en una etapa antes de dar el video por fallido. */
export const PUBLISH_MAX_ATTEMPTS = 3;
/** Veces que se abre la subida de un mismo video antes de rendirse. */
export const PUBLISH_MAX_UPLOAD_STARTS = 3;

const READ_AHEAD_BYTES = 8 * 1024 * 1024;
/** Un video tomado se suelta solo a los 4 min si quien lo tenía murió a la mitad. */
const ITEM_LOCK_MS = 4 * 60_000;
const JOB_LOCK_MS = 3 * 60_000;
/** Cada cuánto se vuelve a preguntar a Meta si ya procesó el video. */
const PROCESSING_POLL_MS = 5_000;
/** Meta procesa un video corto en segundos; pasado esto algo anda mal. */
const PROCESSING_LIMIT_MS = 30 * 60_000;
const RETRY_WAIT_MS = 6_000;
/** No se empieza un trozo ni un video si queda menos que esto del presupuesto. */
const MIN_SLICE_MS = 8_000;

const iso = (ms: number) => new Date(ms).toISOString();
const before = (stamp: string | null, ms: number) => !stamp || Date.parse(stamp) <= ms;
const isOpen = (i: PublishItem) => i.status !== "done" && i.status !== "failed";

/** El video se puede tomar ahora: abierto, sin dueño y sin espera pendiente. PURA. */
export function itemIsDue(item: PublishItem, nowMs: number): boolean {
  return isOpen(item) && before(item.locked_until, nowMs) && before(item.next_check_at, nowMs);
}

/** Primero lo que cierra anuncios, luego lo que ya está subiendo, luego lo nuevo. PURA. */
export function nextItems(items: PublishItem[], nowMs: number): PublishItem[] {
  const rank: Record<PublishItemStatus, number> = { processing: 0, uploading: 1, pending: 2, done: 9, failed: 9 };
  return items.filter((i) => itemIsDue(i, nowMs)).sort((a, b) => rank[a.status] - rank[b.status] || a.position - b.position);
}

/** Nombres de anuncio sin repetidos: el segundo «video» pasa a «video (2)». PURA. */
export function uniqueAdNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  const taken = new Set(names.map((n) => n.toLowerCase()));
  return names.map((name) => {
    const key = name.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count === 1) return name;
    let n = count;
    let candidate = `${name} (${n})`;
    while (taken.has(candidate.toLowerCase())) candidate = `${name} (${++n})`;
    taken.add(candidate.toLowerCase());
    return candidate;
  });
}

type Outcome = "retry" | "restart" | "fatal";

class Engine {
  private readonly now: () => number;
  constructor(private readonly deps: PublishDeps) {
    this.now = deps.now ?? Date.now;
  }

  async run(jobId: string, budgetMs: number): Promise<PublishStepResult> {
    const { store } = this.deps;
    const deadline = this.now() + budgetMs;
    let job = await store.getJob(jobId);
    if (!job || job.status === "done" || job.status === "failed") return { next: "stop" };

    if (!job.new_adset_id || !job.adset_ready) {
      if (!(await store.claimJob(jobId, iso(this.now()), iso(this.now() + JOB_LOCK_MS)))) return { next: "wait" };
      const prepared = await this.prepareAdSet(job);
      if (prepared !== "ready") return { next: prepared === "failed" ? "stop" : "wait" };
      job = await store.getJob(jobId);
      if (!job?.new_adset_id) return { next: "wait" };
    }

    while (this.now() < deadline - MIN_SLICE_MS) {
      const items = await store.listItems(jobId);
      if (!items.some(isOpen)) {
        await store.updateJob(jobId, { status: "done", locked_until: null });
        return { next: "stop" };
      }
      let item: PublishItem | null = null;
      for (const candidate of nextItems(items, this.now())) {
        item = await store.claimItem(candidate.id, iso(this.now()), iso(this.now() + ITEM_LOCK_MS));
        if (item) break;
      }
      if (!item) return { next: "wait" };
      await this.workItem(job, item, deadline);
    }
    return { next: "continue" };
  }

  /** Crea el conjunto nuevo (copia en pausa del modelo) y le pone nombre y tope. */
  private async prepareAdSet(job: PublishJob): Promise<"ready" | "retry" | "failed"> {
    const { store, meta, token } = this.deps;
    const fail = async (res: { error: string; transient?: boolean }, what: string): Promise<"retry" | "failed"> => {
      const attempts = job.attempts + 1;
      const error = `${what}: ${res.error}`;
      if (res.transient && attempts < PUBLISH_MAX_ATTEMPTS) {
        await store.updateJob(job.id, { attempts, error, locked_until: null });
        return "retry";
      }
      await store.updateJob(job.id, { status: "failed", attempts, error, locked_until: null });
      return "failed";
    };

    let adsetId = job.new_adset_id;
    if (!adsetId) {
      const copy = await meta.copyAdSetPaused(token, job.model_adset_id, job.campaign_id);
      if (!copy.ok) return fail(copy, "Meta no copió el conjunto de modelo");
      adsetId = copy.adsetId;
      // Se guarda ya: si lo siguiente falla, el reintento no copia otra vez.
      await store.updateJob(job.id, { new_adset_id: adsetId, status: "running", error: null });
    }

    let warning: string | null = null;
    let named = await meta.nameAdSet(token, adsetId, { name: job.adset_name, dailySpendCap: job.daily_spend_cap });
    if (!named.ok && !named.transient && job.daily_spend_cap) {
      // Puede que Meta no admita el tope en esta campaña: el nombre va igual.
      const plain = await meta.nameAdSet(token, adsetId, { name: job.adset_name });
      if (plain.ok) {
        warning = `Meta rechazó el tope de gasto diario (${named.error}). El conjunto quedó sin tope: ponlo en Ads Manager antes de activarlo.`;
        named = plain;
      }
    }
    if (!named.ok) return fail(named, "El conjunto nuevo se creó en pausa, pero Meta no aceptó su nombre");
    await store.updateJob(job.id, { adset_ready: true, status: "running", warning, error: null, attempts: 0, locked_until: null });
    return "ready";
  }

  private async save(item: PublishItem, patch: PublishItemPatch): Promise<PublishItem> {
    await this.deps.store.updateItem(item.id, patch);
    return { ...item, ...patch };
  }

  /**
   * Un tropiezo del video. `retry` repite la etapa más tarde, `restart` vuelve
   * a subir el video desde cero, `fatal` lo da por fallido. Los dos primeros
   * se convierten en `fatal` cuando se acaban los intentos.
   */
  private async stumble(item: PublishItem, error: string, outcome: Outcome): Promise<PublishItem> {
    const attempts = item.attempts + 1;
    const canRetry = outcome === "retry" && attempts < PUBLISH_MAX_ATTEMPTS;
    const canRestart = outcome === "restart" && item.upload_starts < PUBLISH_MAX_UPLOAD_STARTS;
    if (canRetry) {
      return this.save(item, { attempts, error, locked_until: null, next_check_at: iso(this.now() + RETRY_WAIT_MS * attempts) });
    }
    if (canRestart) {
      return this.save(item, {
        status: "pending",
        upload_session_id: null,
        video_id: null,
        next_start: null,
        next_end: null,
        uploaded_at: null,
        attempts: 0,
        error,
        locked_until: null,
        next_check_at: iso(this.now() + RETRY_WAIT_MS),
      });
    }
    return this.save(item, { status: "failed", attempts, error, locked_until: null, next_check_at: null });
  }

  private async workItem(job: PublishJob, claimed: PublishItem, deadline: number): Promise<void> {
    let item = claimed;
    try {
      if (item.status === "pending") item = await this.startUpload(job, item);
      if (item.status === "uploading" && item.locked_until) item = await this.uploadChunks(job, item, deadline);
      else if (item.status === "processing" && item.locked_until) item = await this.createAd(job, item);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : "Fallo inesperado.";
      await this.stumble(item, message, (e as { transient?: boolean } | null)?.transient === false ? "fatal" : "retry").catch(() => {});
    }
  }

  private async startUpload(job: PublishJob, item: PublishItem): Promise<PublishItem> {
    const { meta, token } = this.deps;
    const started = await meta.startVideoUpload(token, job.account_id, item.file_size);
    if (!started.ok) return this.stumble(item, started.error, started.transient ? "retry" : "fatal");
    return this.save(item, {
      status: "uploading",
      upload_session_id: started.sessionId,
      video_id: started.videoId,
      next_start: started.window.start,
      next_end: started.window.end,
      uploaded_at: null,
      creative_id: null,
      upload_starts: item.upload_starts + 1,
      error: null,
      locked_until: iso(this.now() + ITEM_LOCK_MS),
    });
  }

  private async uploadChunks(job: PublishJob, claimed: PublishItem, deadline: number): Promise<PublishItem> {
    const { meta, token, driveRange } = this.deps;
    let item = claimed;
    if (!item.upload_session_id || item.next_start == null || item.next_end == null) {
      return this.stumble(item, "La subida quedó a medias.", "restart");
    }
    const readAhead = this.deps.readAheadBytes ?? READ_AHEAD_BYTES;
    let buffer: { start: number; bytes: Uint8Array } | null = null;
    const bytesFor = async (start: number, end: number): Promise<Uint8Array> => {
      if (!buffer || start < buffer.start || end > buffer.start + buffer.bytes.length) {
        const to = Math.min(item.file_size, Math.max(end, start + readAhead));
        buffer = { start, bytes: await driveRange(item.drive_file_id, start, to) };
      }
      return buffer.bytes.subarray(start - buffer.start, end - buffer.start);
    };

    for (;;) {
      const start = item.next_start!;
      const end = Math.min(item.next_end!, item.file_size);
      // Meta avisa que ya tiene todo devolviendo un tramo vacío.
      if (start >= end) break;
      if (this.now() > deadline - MIN_SLICE_MS) return this.save(item, { locked_until: null });
      let bytes: Uint8Array;
      try {
        bytes = await bytesFor(start, end);
      } catch (e) {
        const message = e instanceof Error && e.message ? e.message : "No se pudo leer el video de Drive.";
        return this.stumble(item, message, (e as { transient?: boolean } | null)?.transient ? "retry" : "fatal");
      }
      const sent = await meta.transferVideoChunk(token, job.account_id, item.upload_session_id!, start, bytes);
      // Un trozo rechazado sin ser «vuelve a intentar» deja la sesión inservible.
      if (!sent.ok) return this.stumble(item, sent.error, sent.transient ? "retry" : "restart");
      item = await this.save(item, {
        next_start: sent.window.start,
        next_end: sent.window.end,
        attempts: 0,
        error: null,
        locked_until: iso(this.now() + ITEM_LOCK_MS),
      });
    }

    const finished = await meta.finishVideoUpload(token, job.account_id, item.upload_session_id!, item.ad_name);
    if (!finished.ok) return this.stumble(item, finished.error, finished.transient ? "retry" : "restart");
    return this.save(item, {
      status: "processing",
      uploaded_at: iso(this.now()),
      attempts: 0,
      error: null,
      locked_until: null,
      next_check_at: iso(this.now() + PROCESSING_POLL_MS),
    });
  }

  /** El video ya está en Meta: cuando termina de procesarlo, crea el creativo y el anuncio en pausa. */
  private async createAd(job: PublishJob, claimed: PublishItem): Promise<PublishItem> {
    const { meta, token } = this.deps;
    let item = claimed;
    if (!item.video_id || !job.new_adset_id) return this.stumble(item, "El video no llegó a Meta.", "restart");

    const keepWaiting = async (): Promise<PublishItem> => {
      const since = item.uploaded_at ? Date.parse(item.uploaded_at) : this.now();
      if (this.now() - since > PROCESSING_LIMIT_MS) {
        return this.save(item, {
          status: "failed",
          error: "Meta lleva más de 30 minutos procesando el video. Reintenta más tarde: el video ya está subido.",
          locked_until: null,
          next_check_at: null,
        });
      }
      return this.save(item, { locked_until: null, next_check_at: iso(this.now() + PROCESSING_POLL_MS) });
    };

    const status = await meta.videoStatus(token, item.video_id);
    if (!status.ok) return this.stumble(item, status.error, status.transient ? "retry" : "fatal");
    if (status.state === "error") {
      // El video no sirve: el reintento tiene que subirlo de nuevo.
      return this.save(item, {
        status: "failed",
        error: `Meta no pudo procesar el video${status.detail ? `: ${status.detail}` : "."}`,
        upload_session_id: null,
        video_id: null,
        next_start: null,
        next_end: null,
        uploaded_at: null,
        locked_until: null,
        next_check_at: null,
      });
    }
    if (status.state !== "ready") return keepWaiting();

    const preferred = await meta.videoThumbnail(token, item.video_id);
    const thumbnailUrl = (preferred.ok ? preferred.url : null) ?? status.thumbnailUrl;
    // La miniatura llega un poco después de «listo»: sin ella Meta no acepta el creativo.
    if (!thumbnailUrl) return keepWaiting();

    let creativeId = item.creative_id;
    if (!creativeId) {
      const built = meta.buildVideoCreative(job.template, { videoId: item.video_id, thumbnailUrl, name: item.ad_name });
      if (!built.ok) return this.stumble(item, built.error, "fatal");
      const creative = await meta.createAdCreative(token, job.account_id, built.params);
      if (!creative.ok) return this.stumble(item, creative.error, creative.transient ? "retry" : "fatal");
      creativeId = creative.id;
      item = await this.save(item, { creative_id: creativeId });
    }

    // Si un intento anterior creó el anuncio y murió antes de anotarlo, se reutiliza.
    const existing = await meta.findAdByName(token, job.new_adset_id, item.ad_name);
    let adId = existing.ok ? existing.id : null;
    if (!adId) {
      const ad = await meta.createPausedAd(token, job.account_id, {
        name: item.ad_name,
        adsetId: job.new_adset_id,
        creativeId,
        conversionDomain: job.conversion_domain,
      });
      if (!ad.ok) return this.stumble(item, ad.error, ad.transient ? "retry" : "fatal");
      adId = ad.id;
    }
    return this.save(item, { status: "done", ad_id: adId, error: null, attempts: 0, locked_until: null, next_check_at: null });
  }
}

/** Avanza la tanda lo que quepa en `budgetMs`. No lanza por fallos de Meta o Drive: los anota. */
export function runPublishStep(deps: PublishDeps, jobId: string, budgetMs: number): Promise<PublishStepResult> {
  return new Engine(deps).run(jobId, budgetMs);
}

/**
 * Vuelve a poner en marcha lo que falló, por orden de una persona. Un video ya
 * subido retoma desde «procesando»; el resto se sube de nuevo. Devuelve cuántos
 * videos reabrió.
 */
export async function retryPublishJob(store: PublishStore, jobId: string): Promise<number> {
  const job = await store.getJob(jobId);
  if (!job) return 0;
  const failed = (await store.listItems(jobId)).filter((i) => i.status === "failed");
  for (const item of failed) {
    const uploaded = Boolean(item.video_id && item.uploaded_at);
    await store.updateItem(item.id, {
      status: uploaded ? "processing" : "pending",
      ...(uploaded ? {} : { upload_session_id: null, video_id: null, next_start: null, next_end: null, uploaded_at: null, creative_id: null }),
      attempts: 0,
      upload_starts: 0,
      error: null,
      locked_until: null,
      next_check_at: null,
    });
  }
  const jobFailed = job.status === "failed";
  if (failed.length || jobFailed) {
    await store.updateJob(jobId, {
      status: job.new_adset_id && job.adset_ready ? "running" : "pending",
      error: null,
      attempts: 0,
      locked_until: null,
    });
  }
  return failed.length;
}

// ── Lo que ve la pantalla ───────────────────────────────────────────────────

export interface PublishItemView {
  id: string;
  fileName: string;
  adName: string;
  size: number;
  status: PublishItemStatus;
  /** 0–1: cuánto del video ya está en Meta. */
  uploaded: number;
  error: string | null;
  adId: string | null;
}

export interface PublishJobView {
  id: string;
  status: PublishJobStatus;
  error: string | null;
  warning: string | null;
  accountId: string;
  campaignName: string | null;
  modelAdsetName: string | null;
  modelAdName: string | null;
  folderName: string | null;
  adsetName: string;
  dailySpendCap: number | null;
  newAdsetId: string | null;
  /** Dónde se revisa y se activa el conjunto nuevo; null mientras no exista. */
  adsManagerUrl: string | null;
  createdAt: string;
  counts: { total: number; done: number; failed: number; open: number };
  items: PublishItemView[];
}

/** La tanda como la enseña la pantalla: sin el creativo ni nada interno. PURA. */
export function publishJobView(job: PublishJob, items: PublishItem[]): PublishJobView {
  const sorted = [...items].sort((a, b) => a.position - b.position);
  const uploaded = (i: PublishItem): number => {
    if (i.status === "processing" || i.status === "done" || i.uploaded_at) return 1;
    if (i.status === "uploading" && i.next_start != null && i.file_size > 0) return Math.max(0, Math.min(1, i.next_start / i.file_size));
    return 0;
  };
  const done = sorted.filter((i) => i.status === "done").length;
  const failed = sorted.filter((i) => i.status === "failed").length;
  return {
    id: job.id,
    status: job.status,
    error: job.error,
    warning: job.warning,
    accountId: job.account_id,
    campaignName: job.campaign_name,
    modelAdsetName: job.model_adset_name,
    modelAdName: job.model_ad_name,
    folderName: job.drive_folder_name,
    adsetName: job.adset_name,
    dailySpendCap: job.daily_spend_cap,
    newAdsetId: job.new_adset_id,
    adsManagerUrl: job.new_adset_id ? adsManagerAdSetUrl(job.account_id, job.new_adset_id) : null,
    createdAt: job.created_at,
    counts: { total: sorted.length, done, failed, open: sorted.length - done - failed },
    items: sorted.map((i) => ({
      id: i.id,
      fileName: i.file_name,
      adName: i.ad_name,
      size: i.file_size,
      status: i.status,
      uploaded: uploaded(i),
      error: i.error,
      adId: i.ad_id,
    })),
  };
}
