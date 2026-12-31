// El motor de «Publicar videos» (MOM §17.9): lleva una tanda de videos e
// imágenes de una carpeta de Drive a anuncios EN PAUSA dentro de un conjunto
// nuevo de Meta.
//
// Trabaja POR PASOS. Una llamada (`runPublishStep`) avanza lo que cabe en su
// presupuesto de tiempo y deja el estado guardado; la siguiente sigue desde
// ahí. Las llaman la pantalla y el cron, a la vez si hace falta: cada archivo y
// cada creación los toma uno solo.
//
// Estados de un archivo (los únicos que existen):
//   pending → uploading → processing → done
//                                    ↘ failed (desde cualquiera; se reintenta a mano)
//                                    ↘ cancelled (desde cualquiera menos done)
//   - pending:    todavía no se abrió la subida en Meta.
//   - uploading:  la subida del video está abierta; `next_start` dice por dónde va.
//   - processing: el archivo ya está en Meta; falta que procese el video, o el
//                 turno de la cuenta, para crear el creativo y el anuncio.
//   - done:       el anuncio existe, en pausa.
//   - failed:     Meta o Drive dijeron que no; `error` guarda sus palabras.
//   - cancelled:  se pidió no publicarlo. No se vuelve a tocar; si el anuncio
//                 alcanzó a crearse a la vez, queda done (la base lo cuida, 0397).
// Una imagen se sube de una vez: pasa de pending a processing.
//
// EL RITMO (`lib/meta-pacing.ts`). Todo lo que crea en la cuenta pide turno
// antes. Si Meta frena la cuenta, el archivo se suelta sin gastar un intento y
// la tanda anota cuándo sigue (`next_retry_at`) y por qué.
//
// Este archivo no sabe de Supabase ni de fetch: recibe el almacén, el ritmo y
// las llamadas a Meta y a Drive, y por eso se prueba entero sin red.

import { adsManagerAdSetUrl } from "./meta-ads-publish";
import { IMAGE_LIMITS, applyCopyOverrides } from "./meta-ads-publish";
import type { CopyOverrides, CreativeBuild, MetaFail, MetaResult, NewImage, NewVideo, TemplateCreative, UploadWindow, VideoState } from "./meta-ads-publish";
import { PACE_REASON, metaPauseKind, type AccountPacer, type PaceWait, type PaceWaitKind } from "./meta-pacing";

export type PublishJobStatus = "pending" | "running" | "done" | "failed" | "cancelled";
export type PublishItemStatus = "pending" | "uploading" | "processing" | "done" | "failed" | "cancelled";

export type PublishMediaType = "video" | "image";

export interface PublishJob {
  id: string;
  store_id: string;
  /** El lote: une las partes de más de 50 archivos. */
  batch_group_id: string;
  part: number;
  parts: number;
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
  /** Presupuesto diario del conjunto nuevo (solo ABO). null: el del conjunto de modelo. */
  daily_budget: number | null;
  /** Textos o enlace distintos de los del modelo. null: los del modelo. */
  copy_overrides: CopyOverrides | null;
  new_adset_id: string | null;
  /** true: el conjunto nuevo ya tiene su nombre (y su tope, si Meta lo aceptó). */
  adset_ready: boolean;
  status: PublishJobStatus;
  error: string | null;
  /** Algo que salió distinto de lo pedido sin impedir la tanda (p. ej. Meta rechazó el tope). */
  warning: string | null;
  attempts: number;
  locked_until: string | null;
  /** Cuándo lo vuelve a tomar el cron. null: ya. */
  next_retry_at: string | null;
  /** Por qué se espera; null si no se espera. */
  wait_kind: PaceWaitKind | null;
  wait_reason: string | null;
  /** El agente de IA que la pidió; null si fue una persona. */
  agent_token_id: string | null;
  created_at: string;
}

export interface PublishItem {
  id: string;
  job_id: string;
  position: number;
  drive_file_id: string;
  file_name: string;
  file_size: number;
  media_type: PublishMediaType;
  mime_type: string | null;
  ad_name: string;
  status: PublishItemStatus;
  upload_session_id: string | null;
  video_id: string | null;
  /** Lo que devuelve Meta al subir una imagen. */
  image_hash: string | null;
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

export type PublishJobPatch = Partial<Omit<PublishJob, "id" | "store_id" | "batch_group_id" | "created_at">>;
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
  /** true: lo cancelaron mientras se trabajaba. */
  itemCancelled(itemId: string): Promise<boolean>;
}

/** Las llamadas a Meta que usa el motor (las de `lib/meta-ads-publish.ts`). */
export interface PublishMetaApi {
  copyAdSetPaused(token: string, adsetId: string, campaignId: string): Promise<MetaResult<{ adsetId: string }>>;
  nameAdSet(token: string, adsetId: string, input: { name: string; dailySpendCap?: number | null; dailyBudget?: number | null }): Promise<MetaResult<object>>;
  uploadImageToMeta(token: string, accountId: string, input: { bytes: Uint8Array; fileName: string; mimeType: string }): Promise<MetaResult<{ imageHash: string }>>;
  startVideoUpload(token: string, accountId: string, fileSize: number): Promise<MetaResult<{ videoId: string; sessionId: string; window: UploadWindow }>>;
  transferVideoChunk(token: string, accountId: string, sessionId: string, start: number, bytes: Uint8Array): Promise<MetaResult<{ window: UploadWindow }>>;
  finishVideoUpload(token: string, accountId: string, sessionId: string, title: string): Promise<MetaResult<object>>;
  videoStatus(token: string, videoId: string): Promise<MetaResult<{ state: VideoState; thumbnailUrl: string | null; detail: string | null }>>;
  videoThumbnail(token: string, videoId: string): Promise<MetaResult<{ url: string | null }>>;
  buildVideoCreative(template: TemplateCreative, video: NewVideo): CreativeBuild;
  buildImageCreative(template: TemplateCreative, image: NewImage): CreativeBuild;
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
  /** El turno y las pausas de la cuenta publicitaria. */
  pacer: AccountPacer;
  /** Deja la imagen en un formato que Meta acepta (un .webp pasa a .jpg). Sin él va tal cual. */
  prepareImage?(bytes: Uint8Array, mimeType: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
  /** Los bytes `[start, end)` del archivo de Drive. Lanza con `transient` si vale reintentar. */
  driveRange(fileId: string, start: number, end: number): Promise<Uint8Array>;
  /** Cuánto se lee de Drive de una vez. Por defecto 8 MB: varios trozos de Meta salen del mismo tramo. */
  readAheadBytes?: number;
  now?: () => number;
  /** Espera corta por el turno de la cuenta. */
  sleep?: (ms: number) => Promise<void>;
}

export interface PublishStepResult {
  /**
   * Qué hace quien llama:
   *   continue — queda trabajo y tiempo no: vuelve a llamar ya.
   *   wait     — todo lo abierto lo tiene otro o espera a Meta: vuelve en unos segundos.
   *   stop     — la tanda terminó (o no se puede seguir sin una persona).
   */
  next: "continue" | "wait" | "stop";
  /** Con `wait`: cuándo hay algo que hacer (ms). Sin él, en unos segundos. */
  until?: number;
}

/** Meta admite 50 anuncios por conjunto: una tanda no puede llevar más. */
export const PUBLISH_MAX_VIDEOS = 50;
/** Hasta cuántos archivos se piden de una vez: se reparten en tandas de 50. */
export const PUBLISH_MAX_FILES = 200;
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
/** Lo más que se espera por el turno sin soltar el archivo. */
const TURN_WAIT_MS = 12_000;
/** No se empieza un trozo ni un video si queda menos que esto del presupuesto. */
const MIN_SLICE_MS = 8_000;

const iso = (ms: number) => new Date(ms).toISOString();
const before = (stamp: string | null, ms: number) => !stamp || Date.parse(stamp) <= ms;
const isOpen = (i: Pick<PublishItem, "status">) => i.status !== "done" && i.status !== "failed" && i.status !== "cancelled";
const isClosedJob = (job: Pick<PublishJob, "status">) => job.status === "done" || job.status === "failed" || job.status === "cancelled";

/** El video se puede tomar ahora: abierto, sin dueño y sin espera pendiente. PURA. */
export function itemIsDue(item: PublishItem, nowMs: number): boolean {
  return isOpen(item) && before(item.locked_until, nowMs) && before(item.next_check_at, nowMs);
}

/** Primero lo que cierra anuncios, luego lo que ya está subiendo, luego lo nuevo. PURA. */
export function nextItems(items: PublishItem[], nowMs: number): PublishItem[] {
  const rank: Record<PublishItemStatus, number> = { processing: 0, uploading: 1, pending: 2, done: 9, failed: 9, cancelled: 9 };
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

/** Los archivos en grupos de `size`, sin cambiar el orden. PURA. */
export function splitIntoParts<T>(rows: readonly T[], size = PUBLISH_MAX_VIDEOS): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < rows.length; i += size) parts.push(rows.slice(i, i + size));
  return parts;
}

/** El nombre del conjunto de cada parte. Con una sola, el que se pidió. PURA. */
export function partAdSetName(name: string, part: number, parts: number): string {
  if (parts <= 1) return name;
  const suffix = ` · Parte ${part}`;
  return `${name.slice(0, 250 - suffix.length).trimEnd()}${suffix}`;
}

type Outcome = "retry" | "restart" | "fatal";
/** No se hizo: la cuenta tiene que esperar. No cuenta como un fallo. */
type Deferred = { ok: false; deferred: PaceWait; giveUp: boolean };
const isDeferred = (res: object): res is Deferred => "deferred" in res;

class Engine {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Hasta cuándo no hay turno para crear en la cuenta; subir sí se puede. */
  private noTurnUntil = 0;
  /** Meta frenó la cuenta demasiadas veces seguidas: se deja de insistir. */
  private gaveUp: PaceWait | null = null;
  constructor(private readonly deps: PublishDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async run(jobId: string, budgetMs: number): Promise<PublishStepResult> {
    const { store, pacer } = this.deps;
    const deadline = this.now() + budgetMs;
    let job = await store.getJob(jobId);
    if (!job || isClosedJob(job)) return { next: "stop" };

    if (!job.new_adset_id || !job.adset_ready) {
      const held = await pacer.held(job.account_id);
      if (held) return this.waitFor(job, held);
      if (!(await store.claimJob(jobId, iso(this.now()), iso(this.now() + JOB_LOCK_MS)))) return { next: "wait" };
      const prepared = await this.prepareAdSet(job, deadline);
      if (typeof prepared === "object") return this.waitFor(job, prepared);
      if (prepared !== "ready") return { next: prepared === "failed" ? "stop" : "wait" };
      job = await store.getJob(jobId);
      if (!job || isClosedJob(job)) return { next: "stop" };
      if (!job.new_adset_id) return { next: "wait" };
    }

    while (this.now() < deadline - MIN_SLICE_MS) {
      const held = await pacer.held(job.account_id);
      if (held) return this.waitFor(job, held);
      const items = await store.listItems(jobId);
      if (!items.some(isOpen)) {
        await store.updateJob(jobId, { status: "done", locked_until: null, next_retry_at: null, wait_kind: null, wait_reason: null });
        return { next: "stop" };
      }
      let item: PublishItem | null = null;
      for (const candidate of nextItems(items, this.now())) {
        // Lo que solo espera su turno para crear no se toca hasta que lo haya.
        if (candidate.status === "processing" && this.now() < this.noTurnUntil) continue;
        item = await store.claimItem(candidate.id, iso(this.now()), iso(this.now() + ITEM_LOCK_MS));
        if (item) break;
      }
      if (!item) return this.idle(job, items);
      job = await this.clearWait(job);
      await this.workItem(job, item, deadline);
      if (this.gaveUp) return this.stopInsisting(job, this.gaveUp);
    }
    return { next: "continue" };
  }

  /** Anota cuándo sigue la tanda y por qué espera. Solo escribe si cambió. */
  private async waitFor(job: PublishJob, wait: PaceWait): Promise<PublishStepResult> {
    if (this.gaveUp) return this.stopInsisting(job, this.gaveUp);
    if (!job.next_retry_at || Date.parse(job.next_retry_at) !== wait.until || job.wait_reason !== wait.reason) {
      await this.deps.store.updateJob(job.id, { next_retry_at: iso(wait.until), wait_kind: wait.kind, wait_reason: wait.reason });
    }
    return { next: "wait", until: wait.until };
  }

  private async clearWait(job: PublishJob): Promise<PublishJob> {
    if (!job.next_retry_at && !job.wait_kind) return job;
    const patch = { next_retry_at: null, wait_kind: null, wait_reason: null };
    await this.deps.store.updateJob(job.id, patch);
    return { ...job, ...patch };
  }

  /** Nada que tomar ahora: lo tiene otro proceso, espera a Meta o no hay turno. */
  private async idle(job: PublishJob, items: PublishItem[]): Promise<PublishStepResult> {
    const now = this.now();
    const open = items.filter(isOpen);
    if (open.some((i) => !before(i.locked_until, now))) return { next: "wait" };
    const until = Math.min(
      ...open.map((i) => Math.max(i.next_check_at ? Date.parse(i.next_check_at) : now, i.status === "processing" ? this.noTurnUntil : now)),
    );
    if (this.noTurnUntil > now && until >= this.noTurnUntil) return this.waitFor(job, { kind: "pace", until, reason: PACE_REASON.pace });
    return { next: "wait", until };
  }

  /** Meta lleva cerca de un día frenando la cuenta: la tanda queda para una persona. */
  private async stopInsisting(job: PublishJob, wait: PaceWait): Promise<PublishStepResult> {
    await this.deps.store.updateJob(job.id, {
      status: "failed",
      error: `${wait.reason} Kapta dejó de insistir: cuando esté resuelto, reintenta la tanda. Lo ya subido no se pierde.`,
      locked_until: null,
      next_retry_at: null,
      wait_kind: null,
      wait_reason: null,
    });
    return { next: "stop" };
  }

  /** Si el fallo es de la cuenta entera, escribe la pausa; si no, lo devuelve igual. */
  private async screen<T>(job: PublishJob, res: MetaResult<T>): Promise<MetaResult<T> | Deferred> {
    if (res.ok) return res;
    const kind = metaPauseKind(res);
    if (!kind) return res;
    const { giveUp, ...wait } = await this.deps.pacer.pause(job.account_id, kind, res.error);
    if (giveUp) this.gaveUp = wait;
    return { ok: false, deferred: wait, giveUp };
  }

  /**
   * Una escritura en la cuenta: pide el turno, la hace y lo suelta. `counts`:
   * crea un conjunto, un creativo o un anuncio, y entra en la ventana de 5 minutos.
   */
  private async write<T>(job: PublishJob, counts: boolean, deadline: number, call: () => Promise<MetaResult<T>>): Promise<MetaResult<T> | Deferred> {
    const { pacer } = this.deps;
    for (;;) {
      const turn = await pacer.claim(job.account_id, counts);
      if (turn.ok) {
        let created = false;
        try {
          const res = await call();
          created = res.ok && counts;
          return await this.screen(job, res);
        } finally {
          await pacer.release(job.account_id, turn.ticket, created);
        }
      }
      const ms = turn.wait.until - this.now();
      if (!turn.brief || ms > TURN_WAIT_MS || this.now() + ms > deadline - MIN_SLICE_MS / 2) {
        if (turn.wait.kind === "pace") this.noTurnUntil = Math.max(this.noTurnUntil, turn.wait.until);
        return { ok: false, deferred: turn.wait, giveUp: false };
      }
      await this.sleep(Math.max(50, ms));
    }
  }

  /** Crea el conjunto nuevo (copia en pausa del modelo) y le pone nombre, tope o presupuesto. */
  private async prepareAdSet(job: PublishJob, deadline: number): Promise<"ready" | "retry" | "failed" | PaceWait> {
    const { store, meta, token } = this.deps;
    const fail = async (res: MetaFail | Deferred, what: string): Promise<"retry" | "failed" | PaceWait> => {
      if (isDeferred(res)) {
        await store.updateJob(job.id, { locked_until: null });
        return res.deferred;
      }
      const attempts = job.attempts + 1;
      const error = `${what}: ${res.error}`;
      if (res.transient && attempts < PUBLISH_MAX_ATTEMPTS) {
        await store.updateJob(job.id, { attempts, error, locked_until: null });
        return "retry";
      }
      await store.updateJob(job.id, { status: "failed", attempts, error, locked_until: null, next_retry_at: null, wait_kind: null, wait_reason: null });
      return "failed";
    };

    let adsetId = job.new_adset_id;
    if (!adsetId) {
      const copy = await this.write(job, true, deadline, () => meta.copyAdSetPaused(token, job.model_adset_id, job.campaign_id));
      if (!copy.ok) return fail(copy, "Meta no copió el conjunto de modelo");
      adsetId = copy.adsetId;
      // Se guarda ya: si lo siguiente falla, el reintento no copia otra vez.
      await store.updateJob(job.id, { new_adset_id: adsetId, status: "running", error: null });
    }

    let warning: string | null = null;
    const id = adsetId;
    let named = await this.write(job, false, deadline, () =>
      meta.nameAdSet(token, id, { name: job.adset_name, dailySpendCap: job.daily_spend_cap, dailyBudget: job.daily_budget }),
    );
    if (!named.ok && !isDeferred(named) && !named.transient && (job.daily_spend_cap || job.daily_budget)) {
      // Puede que Meta no admita el tope o el presupuesto: el nombre va igual.
      const plain = await this.write(job, false, deadline, () => meta.nameAdSet(token, id, { name: job.adset_name }));
      if (plain.ok) {
        warning = job.daily_budget
          ? `Meta rechazó el presupuesto diario (${named.error}). El conjunto quedó con el del conjunto de modelo: cámbialo en Ads Manager antes de activarlo.`
          : `Meta rechazó el tope de gasto diario (${named.error}). El conjunto quedó sin tope: ponlo en Ads Manager antes de activarlo.`;
        named = plain;
      }
    }
    if (!named.ok) return fail(named, "El conjunto nuevo se creó en pausa, pero Meta no aceptó su nombre");
    await store.updateJob(job.id, {
      adset_ready: true,
      status: "running",
      warning,
      error: null,
      attempts: 0,
      locked_until: null,
      next_retry_at: null,
      wait_kind: null,
      wait_reason: null,
    });
    return "ready";
  }

  private async save(item: PublishItem, patch: PublishItemPatch): Promise<PublishItem> {
    await this.deps.store.updateItem(item.id, patch);
    return { ...item, ...patch };
  }

  /**
   * Meta dijo que no. Si es la cuenta la que tiene que esperar, el archivo se
   * suelta como estaba y no gasta un intento.
   */
  private async refused(item: PublishItem, res: MetaFail | Deferred, otherwise: Outcome): Promise<PublishItem> {
    if (isDeferred(res)) return this.save(item, { locked_until: null, next_check_at: null });
    return this.stumble(item, res.error, res.transient ? "retry" : otherwise);
  }

  /**
   * Un tropiezo del archivo. `retry` repite la etapa más tarde, `restart` vuelve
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
        image_hash: null,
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
      if (item.status === "pending") item = item.media_type === "image" ? await this.uploadImage(job, item, deadline) : await this.startUpload(job, item);
      if (item.status === "uploading" && item.locked_until) item = await this.uploadChunks(job, item, deadline);
      else if (item.status === "processing" && item.locked_until) item = await this.createAd(job, item, deadline);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : "Fallo inesperado.";
      await this.stumble(item, message, (e as { transient?: boolean } | null)?.transient === false ? "fatal" : "retry").catch(() => {});
    }
  }

  private async startUpload(job: PublishJob, item: PublishItem): Promise<PublishItem> {
    const { meta, token } = this.deps;
    const started = await this.screen(job, await meta.startVideoUpload(token, job.account_id, item.file_size));
    if (!started.ok) return this.refused(item, started, "fatal");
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

  /** Una imagen va entera en una llamada; con su `image_hash` ya se puede crear el anuncio. */
  private async uploadImage(job: PublishJob, item: PublishItem, deadline: number): Promise<PublishItem> {
    const { meta, token, driveRange, prepareImage } = this.deps;
    if (item.file_size > IMAGE_LIMITS.maxBytes) {
      return this.stumble(item, `Pesa ${Math.round(item.file_size / 1024 ** 2)} MB: Meta admite imágenes de hasta 30 MB.`, "fatal");
    }
    let image: { bytes: Uint8Array; mimeType: string };
    try {
      image = { bytes: await driveRange(item.drive_file_id, 0, item.file_size), mimeType: item.mime_type ?? "image/jpeg" };
      if (prepareImage) image = await prepareImage(image.bytes, image.mimeType);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : "No se pudo leer la imagen de Drive.";
      return this.stumble(item, message, (e as { transient?: boolean } | null)?.transient ? "retry" : "fatal");
    }
    const sent = await this.write(job, false, deadline, () =>
      meta.uploadImageToMeta(token, job.account_id, { bytes: image.bytes, fileName: item.file_name, mimeType: image.mimeType }),
    );
    if (!sent.ok) return this.refused(item, sent, "fatal");
    return this.save(item, {
      status: "processing",
      image_hash: sent.imageHash,
      uploaded_at: iso(this.now()),
      creative_id: null,
      attempts: 0,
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
      const sent = await this.screen(job, await meta.transferVideoChunk(token, job.account_id, item.upload_session_id!, start, bytes));
      // Un trozo rechazado sin ser «vuelve a intentar» deja la sesión inservible.
      if (!sent.ok) return this.refused(item, sent, "restart");
      item = await this.save(item, {
        next_start: sent.window.start,
        next_end: sent.window.end,
        attempts: 0,
        error: null,
        locked_until: iso(this.now() + ITEM_LOCK_MS),
      });
    }

    const finished = await this.screen(job, await meta.finishVideoUpload(token, job.account_id, item.upload_session_id!, item.ad_name));
    if (!finished.ok) return this.refused(item, finished, "restart");
    return this.save(item, {
      status: "processing",
      uploaded_at: iso(this.now()),
      attempts: 0,
      error: null,
      locked_until: null,
      next_check_at: iso(this.now() + PROCESSING_POLL_MS),
    });
  }

  /**
   * El archivo ya está en Meta: cuando termina de procesarlo, crea el creativo y
   * el anuncio en pausa. Devuelve el creativo sin crear nada si hay que esperar.
   */
  private async videoCreative(job: PublishJob, item: PublishItem, template: TemplateCreative): Promise<CreativeBuild | { item: PublishItem }> {
    const { meta, token } = this.deps;
    const keepWaiting = async (): Promise<{ item: PublishItem }> => {
      const since = item.uploaded_at ? Date.parse(item.uploaded_at) : this.now();
      if (this.now() - since > PROCESSING_LIMIT_MS) {
        return {
          item: await this.save(item, {
            status: "failed",
            error: "Meta lleva más de 30 minutos procesando el video. Reintenta más tarde: el video ya está subido.",
            locked_until: null,
            next_check_at: null,
          }),
        };
      }
      return { item: await this.save(item, { locked_until: null, next_check_at: iso(this.now() + PROCESSING_POLL_MS) }) };
    };

    const status = await this.screen(job, await meta.videoStatus(token, item.video_id!));
    if (!status.ok) return { item: await this.refused(item, status, "fatal") };
    if (status.state === "error") {
      // El video no sirve: el reintento tiene que subirlo de nuevo.
      return {
        item: await this.save(item, {
          status: "failed",
          error: `Meta no pudo procesar el video${status.detail ? `: ${status.detail}` : "."}`,
          upload_session_id: null,
          video_id: null,
          next_start: null,
          next_end: null,
          uploaded_at: null,
          locked_until: null,
          next_check_at: null,
        }),
      };
    }
    if (status.state !== "ready") return keepWaiting();

    const preferred = await meta.videoThumbnail(token, item.video_id!);
    const thumbnailUrl = (preferred.ok ? preferred.url : null) ?? status.thumbnailUrl;
    // La miniatura llega un poco después de «listo»: sin ella Meta no acepta el creativo.
    if (!thumbnailUrl) return keepWaiting();
    return meta.buildVideoCreative(template, { videoId: item.video_id!, thumbnailUrl, name: item.ad_name });
  }

  private async createAd(job: PublishJob, claimed: PublishItem, deadline: number): Promise<PublishItem> {
    const { meta, token } = this.deps;
    let item = claimed;
    const adsetId = job.new_adset_id;
    if (!adsetId || !(item.media_type === "image" ? item.image_hash : item.video_id)) {
      return this.stumble(item, "El archivo no llegó a Meta.", "restart");
    }

    let creativeId = item.creative_id;
    if (!creativeId) {
      const copy = applyCopyOverrides(job.template, job.copy_overrides);
      if (!copy.ok) return this.stumble(item, copy.error, "fatal");
      const built =
        item.media_type === "image"
          ? meta.buildImageCreative(copy.template, { imageHash: item.image_hash!, name: item.ad_name })
          : await this.videoCreative(job, item, copy.template);
      if ("item" in built) return built.item;
      if (!built.ok) return this.stumble(item, built.error, "fatal");
      if (await this.deps.store.itemCancelled(item.id)) return { ...item, status: "cancelled" };
      const creative = await this.write(job, true, deadline, () => meta.createAdCreative(token, job.account_id, built.params));
      if (!creative.ok) return this.refused(item, creative, "fatal");
      creativeId = creative.id;
      item = await this.save(item, { creative_id: creativeId, locked_until: iso(this.now() + ITEM_LOCK_MS) });
    }

    // Lo último antes de crear el anuncio: que nadie lo haya cancelado.
    if (await this.deps.store.itemCancelled(item.id)) return { ...item, status: "cancelled" };
    const ready = creativeId;
    const ad = await this.write(job, true, deadline, async () => {
      // Si un intento anterior creó el anuncio y murió antes de anotarlo, se reutiliza.
      const existing = await meta.findAdByName(token, adsetId, item.ad_name);
      if (existing.ok && existing.id) return { ok: true as const, id: existing.id };
      // Sin poder mirar no se crea a ciegas: podría quedar repetido.
      if (!existing.ok && existing.transient) return existing;
      return meta.createPausedAd(token, job.account_id, {
        name: item.ad_name,
        adsetId,
        creativeId: ready,
        conversionDomain: job.conversion_domain,
      });
    });
    if (!ad.ok) return this.refused(item, ad, "fatal");
    return this.save(item, { status: "done", ad_id: ad.id, error: null, attempts: 0, locked_until: null, next_check_at: null });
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
    const uploaded = Boolean((item.video_id || item.image_hash) && item.uploaded_at);
    await store.updateItem(item.id, {
      status: uploaded ? "processing" : "pending",
      ...(uploaded ? {} : { upload_session_id: null, video_id: null, image_hash: null, next_start: null, next_end: null, uploaded_at: null, creative_id: null }),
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
      next_retry_at: null,
      wait_kind: null,
      wait_reason: null,
    });
  }
  return failed.length;
}

// ── Lo que ve la pantalla ───────────────────────────────────────────────────

export interface PublishItemView {
  id: string;
  fileName: string;
  mediaType: PublishMediaType;
  adName: string;
  size: number;
  status: PublishItemStatus;
  /** 0–1: cuánto del archivo ya está en Meta. */
  uploaded: number;
  error: string | null;
  adId: string | null;
}

export interface PublishJobView {
  id: string;
  status: PublishJobStatus;
  error: string | null;
  warning: string | null;
  /** Se espera por la cuenta publicitaria: por qué y hasta cuándo. null si avanza. */
  wait: { kind: PaceWaitKind; reason: string; until: string } | null;
  /** El lote al que pertenece y qué parte es. */
  groupId: string;
  part: number;
  parts: number;
  /** true: la pidió el agente de IA. */
  byAgent: boolean;
  accountId: string;
  campaignName: string | null;
  modelAdsetName: string | null;
  modelAdName: string | null;
  folderName: string | null;
  adsetName: string;
  dailySpendCap: number | null;
  /** Presupuesto diario propio del conjunto (ABO); null si heredó el del modelo. */
  dailyBudget: number | null;
  newAdsetId: string | null;
  /** Dónde se revisa y se activa el conjunto nuevo; null mientras no exista. */
  adsManagerUrl: string | null;
  createdAt: string;
  counts: { total: number; done: number; failed: number; cancelled: number; open: number };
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
  const cancelled = sorted.filter((i) => i.status === "cancelled").length;
  return {
    id: job.id,
    status: job.status,
    error: job.error,
    warning: job.warning,
    wait: job.next_retry_at && job.wait_kind ? { kind: job.wait_kind, reason: job.wait_reason ?? PACE_REASON[job.wait_kind], until: job.next_retry_at } : null,
    groupId: job.batch_group_id,
    part: job.part,
    parts: job.parts,
    byAgent: Boolean(job.agent_token_id),
    accountId: job.account_id,
    campaignName: job.campaign_name,
    modelAdsetName: job.model_adset_name,
    modelAdName: job.model_ad_name,
    folderName: job.drive_folder_name,
    adsetName: job.adset_name,
    dailySpendCap: job.daily_spend_cap,
    dailyBudget: job.daily_budget,
    newAdsetId: job.new_adset_id,
    adsManagerUrl: job.new_adset_id ? adsManagerAdSetUrl(job.account_id, job.new_adset_id) : null,
    createdAt: job.created_at,
    counts: { total: sorted.length, done, failed, cancelled, open: sorted.length - done - failed - cancelled },
    items: sorted.map((i) => ({
      id: i.id,
      fileName: i.file_name,
      mediaType: i.media_type,
      adName: i.ad_name,
      size: i.file_size,
      status: i.status,
      uploaded: uploaded(i),
      error: i.error,
      adId: i.ad_id,
    })),
  };
}
