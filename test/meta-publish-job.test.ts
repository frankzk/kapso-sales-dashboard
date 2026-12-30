import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAccountPacer, META_PACE } from "@/lib/meta-pacing";
import { memoryPacing } from "./helpers/meta-pacing-store";
import { buildImageCreative, buildVideoCreative, PAGE_PERMISSIONS, VIDEO_LIMITS, type MetaFail, type TemplateCreative } from "@/lib/meta-ads-publish";
import {
  PUBLISH_MAX_FILES,
  PUBLISH_MAX_UPLOAD_STARTS,
  PUBLISH_MAX_VIDEOS,
  itemIsDue,
  nextItems,
  partAdSetName,
  publishJobView,
  retryPublishJob,
  runPublishStep,
  splitIntoParts,
  uniqueAdNames,
  type PublishDeps,
  type PublishItem,
  type PublishJob,
  type PublishMetaApi,
  type PublishStore,
} from "@/lib/meta-publish-job";

// ── Un Meta, un Drive y una base de mentira ────────────────────────────────

const TEMPLATE: TemplateCreative = {
  id: "777",
  name: "modelo",
  object_story_spec: {
    page_id: "PAGE",
    instagram_user_id: "IG",
    video_data: {
      video_id: "111",
      image_hash: "abc",
      message: "Texto que ya vende",
      title: "Ácido alfa lipoico",
      call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/r-alpha" } },
    },
  },
  asset_feed_spec: null,
  url_tags: "utm_source=meta&utm_id={{campaign.id}}",
};

function job(patch: Partial<PublishJob> = {}): PublishJob {
  return {
    id: "job1",
    store_id: "store1",
    batch_group_id: "group1",
    part: 1,
    parts: 1,
    account_id: "251738230603809",
    campaign_id: "CAMP",
    campaign_name: "CBO R-alpha",
    model_adset_id: "MODELSET",
    model_adset_name: "r-alpha | winners",
    model_ad_id: "MODELAD",
    model_ad_name: "ganador",
    template: TEMPLATE,
    conversion_domain: "kenku.pe",
    drive_folder_id: "FOLDER",
    drive_folder_name: "Videos Sebastian",
    adset_name: "r-alpha | Sebastian dic",
    daily_spend_cap: 20,
    daily_budget: null,
    copy_overrides: null,
    new_adset_id: null,
    adset_ready: false,
    status: "pending",
    error: null,
    warning: null,
    attempts: 0,
    locked_until: null,
    next_retry_at: null,
    wait_kind: null,
    wait_reason: null,
    agent_token_id: null,
    created_at: "2026-12-15T15:00:00.000Z",
    ...patch,
  };
}

function item(position: number, size: number, patch: Partial<PublishItem> = {}): PublishItem {
  return {
    id: `item${position}`,
    job_id: "job1",
    position,
    drive_file_id: `file${position}`,
    file_name: `SBD_${position}.mp4`,
    file_size: size,
    media_type: "video",
    mime_type: "video/mp4",
    ad_name: `SBD_${position}`,
    status: "pending",
    upload_session_id: null,
    video_id: null,
    image_hash: null,
    next_start: null,
    next_end: null,
    uploaded_at: null,
    creative_id: null,
    ad_id: null,
    attempts: 0,
    upload_starts: 0,
    error: null,
    locked_until: null,
    next_check_at: null,
    ...patch,
  };
}

function memory(initialJob: PublishJob, initialItems: PublishItem[]) {
  const state = { job: { ...initialJob }, items: initialItems.map((i) => ({ ...i })) };
  const free = (lock: string | null, nowIso: string) => !lock || lock < nowIso;
  const store: PublishStore = {
    async getJob(id) {
      return id === state.job.id ? { ...state.job } : null;
    },
    async claimJob(_id, nowIso, untilIso) {
      if (!["pending", "running"].includes(state.job.status) || !free(state.job.locked_until, nowIso)) return false;
      state.job.locked_until = untilIso;
      return true;
    },
    async updateJob(_id, patch) {
      // Lo que cuida la base (0397): una tanda cancelada no revive sin archivos abiertos.
      const { status, ...rest } = patch;
      const open = state.items.some((i) => ["pending", "uploading", "processing"].includes(i.status));
      Object.assign(state.job, rest, status && (state.job.status !== "cancelled" || open) ? { status } : {});
    },
    async listItems() {
      return state.items.map((i) => ({ ...i }));
    },
    async claimItem(id, nowIso, untilIso) {
      const found = state.items.find((i) => i.id === id)!;
      if (!["pending", "uploading", "processing"].includes(found.status) || !free(found.locked_until, nowIso)) return null;
      found.locked_until = untilIso;
      return { ...found };
    },
    async updateItem(id, patch) {
      const row = state.items.find((i) => i.id === id)!;
      // Lo que cuida la base (0397): un cancelado solo pasa a `done` con su anuncio.
      const { status, ...rest } = patch;
      Object.assign(row, rest, status && (row.status !== "cancelled" || (status === "done" && patch.ad_id)) ? { status } : {});
    },
    async itemCancelled(id) {
      return state.items.find((i) => i.id === id)!.status === "cancelled";
    },
  };
  return { state, store };
}

/** El contenido de un archivo de Drive: bytes que se pueden comprobar al llegar a Meta. */
const driveByte = (fileId: string, index: number) => (index * 7 + fileId.length * 13 + fileId.charCodeAt(fileId.length - 1)) % 251;

interface World {
  deps: PublishDeps;
  pacing: ReturnType<typeof memoryPacing>;
  calls: string[];
  /** Lo que Meta recibió, por video. */
  received: Map<string, number[]>;
  driveReads: string[];
  ads: { name: string; adsetId: string; creativeId: string; status: string; conversionDomain: unknown }[];
  creatives: Record<string, unknown>[];
  clock: { t: number };
  fail: {
    copy?: MetaFail;
    name?: (cap: number | null | undefined) => MetaFail | null;
    transfer?: (start: number, session: string) => MetaFail | null;
    creative?: (params: Record<string, unknown>) => MetaFail | null;
    ad?: MetaFail;
    image?: MetaFail;
  };
  /** Las imágenes que recibió Meta, por nombre de archivo. */
  images: { name: string; mimeType: string; bytes: number[] }[];
  /** Cuándo aceptó Meta cada conjunto, creativo o anuncio. */
  created: number[];
  /** Cuántas veces responde «procesando» antes de «listo», por video. */
  pollsBeforeReady: number;
  videoError: Set<string>;
  existingAds: Map<string, string>;
  cost: { transfer: number; other: number };
}

function world(store: PublishStore, opts: { window?: number } = {}): World {
  const windowSize = opts.window ?? 4;
  const clock = { t: Date.parse("2026-12-15T15:00:00.000Z") };
  const sessions = new Map<string, { size: number; videoId: string }>();
  const polls = new Map<string, number>();
  let seq = 0;
  const pacing = memoryPacing();
  const w: World = {
    deps: null as unknown as PublishDeps,
    pacing,
    images: [],
    created: [],
    calls: [],
    received: new Map(),
    driveReads: [],
    ads: [],
    creatives: [],
    clock,
    fail: {},
    pollsBeforeReady: 0,
    videoError: new Set(),
    existingAds: new Map(),
    cost: { transfer: 100, other: 100 },
  };
  const tick = (ms: number) => {
    clock.t += ms;
  };
  const meta: PublishMetaApi = {
    async copyAdSetPaused(_token, adsetId, campaignId) {
      tick(w.cost.other);
      w.calls.push(`copy:${adsetId}:${campaignId}`);
      if (w.fail.copy) return w.fail.copy;
      w.created.push(clock.t);
      return { ok: true, adsetId: "NEWSET" };
    },
    async nameAdSet(_token, adsetId, input) {
      tick(w.cost.other);
      w.calls.push(`name:${adsetId}:${input.name}:${input.dailySpendCap ?? "-"}${input.dailyBudget ? `:presupuesto ${input.dailyBudget}` : ""}`);
      return w.fail.name?.(input.dailySpendCap ?? input.dailyBudget) ?? { ok: true };
    },
    async uploadImageToMeta(_token, accountId, input) {
      tick(w.cost.other);
      w.calls.push(`image:${accountId}:${input.fileName}`);
      if (w.fail.image) return w.fail.image;
      w.images.push({ name: input.fileName, mimeType: input.mimeType, bytes: [...input.bytes] });
      return { ok: true, imageHash: `hash000${w.images.length}` };
    },
    async startVideoUpload(_token, accountId, fileSize) {
      tick(w.cost.other);
      seq++;
      const sessionId = `S${seq}`;
      const videoId = String(9000 + seq);
      sessions.set(sessionId, { size: fileSize, videoId });
      w.received.set(videoId, []);
      w.calls.push(`start:${accountId}:${fileSize}`);
      return { ok: true, videoId, sessionId, window: { start: 0, end: Math.min(windowSize, fileSize) } };
    },
    async transferVideoChunk(_token, _accountId, sessionId, start, bytes) {
      tick(w.cost.transfer);
      const failure = w.fail.transfer?.(start, sessionId);
      if (failure) return failure;
      const session = sessions.get(sessionId)!;
      const got = w.received.get(session.videoId)!;
      if (start !== got.length) return { ok: false, error: `Meta esperaba el byte ${got.length}` };
      got.push(...bytes);
      w.calls.push(`chunk:${sessionId}:${start}-${start + bytes.length}`);
      return { ok: true, window: { start: got.length, end: Math.min(session.size, got.length + windowSize) } };
    },
    async finishVideoUpload(_token, _accountId, sessionId, title) {
      tick(w.cost.other);
      w.calls.push(`finish:${sessionId}:${title}`);
      return { ok: true };
    },
    async videoStatus(_token, videoId) {
      tick(w.cost.other);
      if (w.videoError.has(videoId)) return { ok: true, state: "error", thumbnailUrl: null, detail: "códec no admitido" };
      const seen = (polls.get(videoId) ?? 0) + 1;
      polls.set(videoId, seen);
      if (seen <= w.pollsBeforeReady) return { ok: true, state: "processing", thumbnailUrl: null, detail: null };
      return { ok: true, state: "ready", thumbnailUrl: `https://cdn.test/${videoId}-small.jpg`, detail: null };
    },
    async videoThumbnail(_token, videoId) {
      tick(w.cost.other);
      return { ok: true, url: `https://cdn.test/${videoId}.jpg` };
    },
    buildVideoCreative,
    buildImageCreative,
    async createAdCreative(_token, _accountId, params) {
      tick(w.cost.other);
      const failure = w.fail.creative?.(params);
      if (failure) return failure;
      w.creatives.push(params);
      w.created.push(clock.t);
      return { ok: true, id: `CR${w.creatives.length}` };
    },
    async createPausedAd(_token, _accountId, input) {
      tick(w.cost.other);
      if (w.fail.ad) return w.fail.ad;
      w.created.push(clock.t);
      w.ads.push({ name: input.name, adsetId: input.adsetId, creativeId: input.creativeId, status: "PAUSED", conversionDomain: input.conversionDomain });
      return { ok: true, id: `AD${w.ads.length}` };
    },
    async findAdByName(_token, _adsetId, name) {
      tick(w.cost.other);
      return { ok: true, id: w.existingAds.get(name) ?? null };
    },
  };
  w.deps = {
    store,
    token: "TOKEN",
    meta,
    async driveRange(fileId, start, end) {
      tick(w.cost.other);
      w.driveReads.push(`${fileId}:${start}-${end}`);
      return Uint8Array.from({ length: end - start }, (_, i) => driveByte(fileId, start + i));
    },
    pacer: createAccountPacer(pacing, { now: () => clock.t }),
    now: () => clock.t,
    async sleep(ms) {
      tick(ms);
    },
  };
  return w;
}

/** Llama pasos hasta que la tanda para, esperando como lo haría la pantalla. */
async function drain(w: World, budgetMs = 50_000): Promise<number> {
  for (let steps = 1; steps <= 400; steps++) {
    const { next, until } = await runPublishStep(w.deps, "job1", budgetMs);
    if (next === "stop") return steps;
    if (next === "wait") w.clock.t = Math.max(w.clock.t + 6_000, until ?? 0);
  }
  throw new Error("la tanda no terminó");
}

const expectIntact = (w: World, videoId: string, fileId: string, size: number) =>
  expect(w.received.get(videoId)).toEqual(Array.from({ length: size }, (_, i) => driveByte(fileId, i)));

// ── La tanda entera ────────────────────────────────────────────────────────

describe("runPublishStep — de la carpeta a los anuncios en pausa", () => {
  it("copia el conjunto una vez, sube cada video entero y crea un anuncio EN PAUSA por video", async () => {
    const { state, store } = memory(job(), [item(1, 10), item(2, 7)]);
    const w = world(store);
    await drain(w);

    expect(w.calls.filter((c) => c.startsWith("copy:"))).toEqual(["copy:MODELSET:CAMP"]);
    expect(w.calls).toContain("name:NEWSET:r-alpha | Sebastian dic:20");
    expectIntact(w, "9001", "file1", 10);
    expectIntact(w, "9002", "file2", 7);

    expect(w.ads).toEqual([
      { name: "SBD_1", adsetId: "NEWSET", creativeId: "CR1", status: "PAUSED", conversionDomain: "kenku.pe" },
      { name: "SBD_2", adsetId: "NEWSET", creativeId: "CR2", status: "PAUSED", conversionDomain: "kenku.pe" },
    ]);
    // El creativo es el del modelo con el video cambiado: mismo texto, página y URL.
    const spec = w.creatives[0]!.object_story_spec as Record<string, any>;
    expect(spec.page_id).toBe("PAGE");
    expect(spec.video_data.video_id).toBe("9001");
    expect(spec.video_data.image_url).toBe("https://cdn.test/9001.jpg");
    expect(spec.video_data.message).toBe("Texto que ya vende");
    expect(w.creatives[0]!.url_tags).toBe(TEMPLATE.url_tags);

    expect(state.job.status).toBe("done");
    expect(state.job.new_adset_id).toBe("NEWSET");
    expect(state.items.map((i) => [i.status, i.ad_id])).toEqual([
      ["done", "AD1"],
      ["done", "AD2"],
    ]);
  });

  it("no sube ningún video mientras el conjunto nuevo no exista", async () => {
    const { state, store } = memory(job(), [item(1, 10)]);
    const w = world(store);
    w.fail.copy = { ok: false, error: "No tienes permiso (código 200)", code: 200 };
    const { next } = await runPublishStep(w.deps, "job1", 50_000);

    expect(next).toBe("stop");
    expect(state.job.status).toBe("failed");
    expect(state.job.error).toContain("No tienes permiso (código 200)");
    expect(w.calls.some((c) => c.startsWith("start:"))).toBe(false);
    expect(state.items[0]!.status).toBe("pending");
  });

  it("dos pasos a la vez no copian el conjunto dos veces", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    const [a, b] = await Promise.all([runPublishStep(w.deps, "job1", 50_000), runPublishStep(w.deps, "job1", 50_000)]);

    expect(w.calls.filter((c) => c.startsWith("copy:"))).toHaveLength(1);
    expect([a.next, b.next]).toContain("wait");
    expect(state.job.new_adset_id).toBe("NEWSET");
  });

  it("si Meta rechaza el tope de gasto, el conjunto queda con su nombre y un aviso", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.fail.name = (cap) => (cap ? { ok: false, error: "daily_spend_cap no aplica (código 100)", code: 100 } : null);
    await drain(w);

    expect(w.calls.filter((c) => c.startsWith("name:"))).toEqual(["name:NEWSET:r-alpha | Sebastian dic:20", "name:NEWSET:r-alpha | Sebastian dic:-"]);
    expect(state.job.warning).toContain("daily_spend_cap no aplica");
    expect(state.job.warning).toContain("sin tope");
    expect(state.job.status).toBe("done");
    expect(state.items[0]!.status).toBe("done");
  });

  it("un fallo temporal al copiar se reintenta sin dar la tanda por perdida", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.fail.copy = { ok: false, error: "Servicio no disponible (código 2)", code: 2, transient: true };
    expect((await runPublishStep(w.deps, "job1", 50_000)).next).toBe("wait");
    expect(state.job.status).toBe("pending");
    expect(state.job.locked_until).toBeNull();

    w.fail.copy = undefined;
    await drain(w);
    expect(state.job.status).toBe("done");
  });
});

describe("runPublishStep — la subida por trozos", () => {
  it("se queda sin tiempo a media subida y el paso siguiente sigue desde el mismo byte", async () => {
    const { state, store } = memory(job(), [item(1, 12)]);
    const w = world(store);
    w.cost.transfer = 25_000;

    expect((await runPublishStep(w.deps, "job1", 50_000)).next).toBe("continue");
    expect(state.items[0]).toMatchObject({ status: "uploading", next_start: 8, locked_until: null });

    await drain(w);
    expect(w.calls.filter((c) => c.startsWith("start:"))).toHaveLength(1);
    expect(w.driveReads).toEqual(["file1:0-12", "file1:8-12"]);
    expectIntact(w, "9001", "file1", 12);
    expect(state.items[0]!.status).toBe("done");
  });

  it("lee Drive por tramos grandes y reparte cada tramo en los trozos que pide Meta", async () => {
    const { state, store } = memory(job(), [item(1, 20)]);
    const w = world(store, { window: 3 });
    w.deps.readAheadBytes = 8;
    await drain(w);

    // 7 trozos de Meta salen de 3 lecturas de Drive.
    expect(w.calls.filter((c) => c.startsWith("chunk:"))).toEqual([
      "chunk:S1:0-3",
      "chunk:S1:3-6",
      "chunk:S1:6-9",
      "chunk:S1:9-12",
      "chunk:S1:12-15",
      "chunk:S1:15-18",
      "chunk:S1:18-20",
    ]);
    expect(w.driveReads).toEqual(["file1:0-8", "file1:6-14", "file1:12-20"]);
    expectIntact(w, "9001", "file1", 20);
    expect(state.items[0]!.status).toBe("done");
  });

  it("un trozo que falla por un rato se reenvía desde el mismo byte", async () => {
    const { state, store } = memory(job(), [item(1, 8)]);
    const w = world(store);
    let failed = false;
    w.fail.transfer = (start) => {
      if (start !== 4 || failed) return null;
      failed = true;
      return { ok: false, error: "Servicio no disponible (código 2)", code: 2, transient: true };
    };
    await drain(w);

    expect(w.calls.filter((c) => c.startsWith("start:"))).toHaveLength(1);
    expectIntact(w, "9001", "file1", 8);
    expect(state.items[0]).toMatchObject({ status: "done", error: null });
  });

  it("si Meta da por rota la sesión, el video se sube de nuevo desde cero", async () => {
    const { state, store } = memory(job(), [item(1, 8)]);
    const w = world(store);
    w.fail.transfer = (start, session) => (session === "S1" && start === 4 ? { ok: false, error: "Sesión de subida inválida (código 6000)", code: 6000 } : null);
    await drain(w);

    expect(w.calls.filter((c) => c.startsWith("start:"))).toHaveLength(2);
    expectIntact(w, "9002", "file1", 8);
    expect(state.items[0]).toMatchObject({ status: "done", video_id: "9002", upload_starts: 2 });
  });

  it("no reintenta la subida sin fin: a la tercera se rinde y guarda lo que dijo Meta", async () => {
    const { state, store } = memory(job(), [item(1, 8), item(2, 4)]);
    const w = world(store);
    w.fail.transfer = (start, session) => (start === 4 && session !== "S9" ? { ok: false, error: "Archivo dañado (código 6001)", code: 6001 } : null);
    await drain(w);

    expect(state.items[0]!.status).toBe("failed");
    expect(state.items[0]!.error).toBe("Archivo dañado (código 6001)");
    expect(state.items[0]!.upload_starts).toBe(PUBLISH_MAX_UPLOAD_STARTS);
    // El otro video no se queda atrás por culpa de este.
    expect(state.items[1]!.status).toBe("done");
    expect(state.job.status).toBe("done");
  });

  it("si Drive no deja leer el video, lo dice y no insiste", async () => {
    const { state, store } = memory(job(), [item(1, 8)]);
    const w = world(store);
    w.deps.driveRange = async () => {
      throw Object.assign(new Error("La conexión de Google de Kapta no ve esto en Drive."), { transient: false });
    };
    await drain(w);

    expect(state.items[0]).toMatchObject({ status: "failed", error: "La conexión de Google de Kapta no ve esto en Drive." });
    expect(w.ads).toHaveLength(0);
  });
});

describe("runPublishStep — del video al anuncio", () => {
  it("espera a que Meta procese el video antes de crear nada", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.pollsBeforeReady = 2;

    expect((await runPublishStep(w.deps, "job1", 50_000)).next).toBe("wait");
    expect(state.items[0]!.status).toBe("processing");
    expect(w.creatives).toHaveLength(0);

    await drain(w);
    expect(w.ads).toHaveLength(1);
    expect(state.items[0]!.status).toBe("done");
  });

  it("un creativo que Meta rechaza deja ese video fallido con sus palabras, y los demás siguen", async () => {
    const { state, store } = memory(job(), [item(1, 4), item(2, 4)]);
    const w = world(store);
    w.fail.creative = (params) =>
      (params.object_story_spec as any).video_data.video_id === "9001"
        ? { ok: false, error: "La página no está conectada a la cuenta (código 100/1885183)", code: 100 }
        : null;
    await drain(w);

    expect(state.items[0]).toMatchObject({ status: "failed", error: "La página no está conectada a la cuenta (código 100/1885183)", ad_id: null });
    expect(state.items[1]!.status).toBe("done");
    expect(w.ads.map((a) => a.name)).toEqual(["SBD_2"]);
    expect(state.job.status).toBe("done");
  });

  it("reintentar un video ya subido no lo sube otra vez", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.fail.ad = { ok: false, error: "Método de pago rechazado (código 1359188)", code: 1359188 };
    await drain(w);
    expect(state.items[0]).toMatchObject({ status: "failed", creative_id: "CR1" });

    w.fail.ad = undefined;
    expect(await retryPublishJob(store, "job1")).toBe(1);
    expect(state.job.status).toBe("running");
    expect(state.items[0]).toMatchObject({ status: "processing", error: null });
    await drain(w);

    expect(w.calls.filter((c) => c.startsWith("start:"))).toHaveLength(1);
    // Tampoco se crea un segundo creativo: se usa el que ya existía.
    expect(w.creatives).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ status: "done", ad_id: "AD1" });
  });

  it("si el anuncio ya existe con ese nombre en el conjunto nuevo, no crea otro", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.existingAds.set("SBD_1", "AD_PREVIO");
    await drain(w);

    expect(w.ads).toHaveLength(0);
    expect(state.items[0]).toMatchObject({ status: "done", ad_id: "AD_PREVIO" });
  });

  it("un video que Meta no pudo procesar falla, y el reintento lo vuelve a subir", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.videoError.add("9001");
    await drain(w);
    expect(state.items[0]).toMatchObject({ status: "failed", video_id: null, uploaded_at: null });
    expect(state.items[0]!.error).toContain("códec no admitido");

    await retryPublishJob(store, "job1");
    expect(state.items[0]!.status).toBe("pending");
    await drain(w);
    expect(state.items[0]).toMatchObject({ status: "done", video_id: "9002" });
  });

  it("deja de esperar a Meta a los 30 minutos, sin perder el video subido", async () => {
    const { state, store } = memory(job({ new_adset_id: "NEWSET", adset_ready: true, status: "running" }), [
      item(1, 4, { status: "processing", video_id: "9001", upload_session_id: "S1", uploaded_at: "2026-12-15T14:00:00.000Z" }),
    ]);
    const w = world(store);
    w.pollsBeforeReady = 99;
    await drain(w);

    expect(state.items[0]!.status).toBe("failed");
    expect(state.items[0]!.error).toContain("30 minutos");
    expect(state.items[0]!.video_id).toBe("9001");
  });

  it("una tanda terminada no vuelve a tocar Meta", async () => {
    const { store } = memory(job({ status: "done", new_adset_id: "NEWSET", adset_ready: true }), [item(1, 4, { status: "done", ad_id: "AD1" })]);
    const w = world(store);
    expect((await runPublishStep(w.deps, "job1", 50_000)).next).toBe("stop");
    expect(w.calls).toEqual([]);
  });
});

describe("cancelar", () => {
  const cancelAll = (state: ReturnType<typeof memory>["state"]) => {
    for (const i of state.items) if (["pending", "uploading", "processing"].includes(i.status)) i.status = "cancelled";
    state.job.status = "cancelled";
  };

  it("una tanda cancelada no vuelve a tocar Meta", async () => {
    const { state, store } = memory(job(), [item(1, 10)]);
    cancelAll(state);
    const w = world(store);
    expect(await runPublishStep(w.deps, "job1", 50_000)).toEqual({ next: "stop" });
    expect(w.calls).toEqual([]);
  });

  it("cancelada a media subida: no crea el anuncio y la tanda no queda como terminada", async () => {
    const { state, store } = memory(job(), [item(1, 10), item(2, 10)]);
    const w = world(store);
    const finish = w.deps.meta.finishVideoUpload;
    w.deps.meta.finishVideoUpload = async (...a) => {
      cancelAll(state);
      return finish(...a);
    };
    await drain(w);
    expect(w.ads).toEqual([]);
    expect(w.creatives).toEqual([]);
    expect(state.items.map((i) => i.status)).toEqual(["cancelled", "cancelled"]);
    expect(state.job.status).toBe("cancelled");
  });

  it("si el anuncio ya se estaba creando, queda anotado con su id", async () => {
    const { state, store } = memory(job(), [item(1, 10)]);
    const w = world(store);
    const create = w.deps.meta.createPausedAd;
    w.deps.meta.createPausedAd = async (...a) => {
      cancelAll(state);
      return create(...a);
    };
    await drain(w);
    expect(state.items[0]).toMatchObject({ status: "done", ad_id: "AD1" });
    expect(state.job.status).toBe("cancelled");
  });

  it("reintentar reabre los fallidos y deja lo cancelado", async () => {
    const { state, store } = memory(job({ status: "cancelled", new_adset_id: "NEWSET", adset_ready: true }), [item(1, 10, { status: "failed" }), item(2, 10, { status: "cancelled" })]);
    expect(await retryPublishJob(store, "job1")).toBe(1);
    expect([state.job.status, ...state.items.map((i) => i.status)]).toEqual(["running", "pending", "cancelled"]);
    const w = world(store);
    await drain(w);
    expect(w.ads.map((a) => a.name)).toEqual(["SBD_1"]);
  });
});

describe("retryPublishJob", () => {
  it("una tanda cuyo conjunto no se pudo crear vuelve a intentarlo desde el principio", async () => {
    const { state, store } = memory(job({ status: "failed", error: "Meta no copió el conjunto", attempts: 3 }), [item(1, 4)]);
    expect(await retryPublishJob(store, "job1")).toBe(0);
    expect(state.job).toMatchObject({ status: "pending", error: null, attempts: 0 });
  });

  it("no toca los videos que ya son anuncios", async () => {
    const { state, store } = memory(job({ status: "done", new_adset_id: "NEWSET", adset_ready: true }), [
      item(1, 4, { status: "done", ad_id: "AD1" }),
      item(2, 4, { status: "failed", error: "x", attempts: 3 }),
    ]);
    await retryPublishJob(store, "job1");
    expect(state.items.map((i) => i.status)).toEqual(["done", "pending"]);
    expect(state.job.status).toBe("running");
  });
});

// ── Imágenes ───────────────────────────────────────────────────────────────

const image = (position: number, size: number, patch: Partial<PublishItem> = {}) =>
  item(position, size, { media_type: "image", mime_type: "image/png", file_name: `IMG_${position}.png`, ad_name: `IMG_${position}`, ...patch });

describe("imágenes estáticas", () => {
  it("una carpeta con videos e imágenes crea un anuncio en pausa por cada uno", async () => {
    const { state, store } = memory(job(), [item(1, 10), image(2, 6)]);
    const w = world(store);
    await drain(w);

    expect(state.job.status).toBe("done");
    expect(state.items.map((i) => [i.status, i.media_type, i.video_id, i.image_hash])).toEqual([
      ["done", "video", "9001", null],
      ["done", "image", null, "hash0001"],
    ]);
    expect(w.ads.map((a) => [a.name, a.status]).sort()).toEqual([["IMG_2", "PAUSED"], ["SBD_1", "PAUSED"]]);
    // La imagen llega entera a Meta y su creativo es el del modelo, ahora con la imagen.
    expect(w.images).toEqual([{ name: "IMG_2.png", mimeType: "image/png", bytes: Array.from({ length: 6 }, (_, i) => driveByte("file2", i)) }]);
    const spec = w.creatives.map((c) => c.object_story_spec as Record<string, any>).find((s) => s.link_data)!;
    expect(spec.video_data).toBeUndefined();
    expect(spec.link_data).toMatchObject({ image_hash: "hash0001", message: "Texto que ya vende", name: "Ácido alfa lipoico", link: "https://kenku.pe/r-alpha" });
  });

  it("reintentar una imagen ya subida no la sube otra vez", async () => {
    const { state, store } = memory(job(), [image(1, 6)]);
    const w = world(store);
    w.fail.ad = { ok: false, error: "Método de pago rechazado (código 1359188)", code: 1359188 };
    await drain(w);
    expect(state.items[0]).toMatchObject({ status: "failed", image_hash: "hash0001", creative_id: "CR1" });
    w.fail.ad = undefined;
    await retryPublishJob(store, "job1");
    expect(state.items[0]!.status).toBe("processing");
    await drain(w);
    expect(w.calls.filter((c) => c.startsWith("image:"))).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ status: "done", ad_id: "AD1" });
  });

  it("una imagen de más de 30 MB falla sin bajarla de Drive", async () => {
    const { state, store } = memory(job(), [image(1, 31 * 1024 ** 2)]);
    const w = world(store);
    await drain(w);
    expect(state.items[0]!.error).toContain("hasta 30 MB");
    expect(w.driveReads).toEqual([]);
  });
});

// ── Presupuesto y textos propios ───────────────────────────────────────────

describe("presupuesto ABO y textos propios", () => {
  it("el presupuesto pedido va al conjunto nuevo junto con su nombre", async () => {
    const { store } = memory(job({ daily_spend_cap: null, daily_budget: 35 }), [item(1, 4)]);
    const w = world(store);
    await drain(w);
    expect(w.calls).toContain("name:NEWSET:r-alpha | Sebastian dic:-:presupuesto 35");
  });

  it("si Meta rechaza el presupuesto, avisa que quedó el del modelo", async () => {
    const { state, store } = memory(job({ daily_spend_cap: null, daily_budget: 1 }), [item(1, 4)]);
    const w = world(store);
    w.fail.name = (amount) => (amount ? { ok: false, error: "Presupuesto muy bajo (código 100/1885272)", code: 100 } : null);
    await drain(w);
    expect(state.job.status).toBe("done");
    expect(state.job.warning).toContain("Presupuesto muy bajo");
    expect(state.job.warning).toContain("cámbialo en Ads Manager antes de activarlo");
  });

  it("los textos pedidos reemplazan los del modelo y lo demás se hereda", async () => {
    const { store } = memory(job({ copy_overrides: { primary_text: "Texto nuevo", link_url: "https://kenku.pe/oferta" } }), [item(1, 4)]);
    const w = world(store);
    await drain(w);
    const video = (w.creatives[0]!.object_story_spec as Record<string, any>).video_data;
    expect(video).toMatchObject({ message: "Texto nuevo", title: "Ácido alfa lipoico", call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/oferta" } } });
  });
});

// ── El ritmo de la cuenta ──────────────────────────────────────────────────

const HOLD: MetaFail = { ok: false, error: "Autentica tu cuenta (código 31/3858385)", code: 31, subcode: 3858385, status: 400 };

/** La mayor cantidad de creaciones en cualquier ventana de 5 minutos. */
function busiest(times: number[]): number {
  return Math.max(...times.map((t) => times.filter((u) => u >= t && u < t + META_PACE.windowMs).length));
}

describe("el ritmo seguro", () => {
  it("50 archivos con tres pasos a la vez: nunca más de 28 creaciones en 5 minutos ni dos juntas", async () => {
    const { state, store } = memory(job(), Array.from({ length: 50 }, (_, i) => (i % 2 ? image(i + 1, 4) : item(i + 1, 4))));
    const w = world(store);
    for (let round = 0; state.job.status !== "done"; round++) {
      expect(round).toBeLessThan(400);
      const steps = await Promise.all([1, 2, 3].map(() => runPublishStep(w.deps, "job1", 50_000)));
      if (steps.every((s) => s.next === "wait")) w.clock.t = Math.max(w.clock.t + 3_000, Math.min(...steps.map((s) => s.until ?? 0)));
    }
    expect(w.ads).toHaveLength(50);
    expect(new Set(w.ads.map((a) => a.name)).size).toBe(50);
    expect(w.created).toHaveLength(101);
    const times = [...w.created].sort((a, b) => a - b);
    // El owner pidió 25 a 30: se cuentan 28 al pedir turno, y lo que tarda cada llamada cabe en el margen.
    // (Los tres pasos mueven el mismo reloj de mentira: de ahí la holgura en la separación.)
    expect(META_PACE.maxCreations).toBe(28);
    expect(busiest(times)).toBeLessThanOrEqual(30);
    expect(Math.min(...times.slice(1).map((t, i) => t - times[i]!))).toBeGreaterThan(META_PACE.gapMs / 2);
    // Sin ritmo se crearían en segundos: aquí tardan lo que tarda la ventana.
    expect(times[100]! - times[0]!).toBeGreaterThan(3 * META_PACE.windowMs * 0.9);
  });

  it("la tanda dice por qué espera y cuándo sigue, y lo borra cuando avanza", async () => {
    const { state, store } = memory(job({ new_adset_id: "NEWSET", adset_ready: true, status: "running" }), [image(1, 4)]);
    const w = world(store);
    const now = w.clock.t;
    w.pacing.seed("251738230603809", { recent: Array.from({ length: META_PACE.maxCreations }, (_, i) => now - 60_000 + i) });
    const step = await runPublishStep(w.deps, "job1", 50_000);

    // Subir no crea nada: la imagen ya está en Meta aunque no haya turno para su anuncio.
    expect(state.items[0]).toMatchObject({ status: "processing", image_hash: "hash0001", attempts: 0, locked_until: null });
    expect(step).toEqual({ next: "wait", until: now - 60_000 + META_PACE.windowMs });
    expect(state.job).toMatchObject({ wait_kind: "pace", next_retry_at: new Date(step.until!).toISOString() });
    expect(publishJobView(state.job, state.items).wait).toMatchObject({ kind: "pace", until: state.job.next_retry_at });

    await drain(w);
    expect(state.job).toMatchObject({ status: "done", next_retry_at: null, wait_kind: null, wait_reason: null });
  });

  it("31/3858385: no gasta los 3 intentos, espera cada vez más y lo dice en la tanda", async () => {
    const { state, store } = memory(job({ new_adset_id: "NEWSET", adset_ready: true, status: "running" }), [image(1, 4), image(2, 4)]);
    const w = world(store);
    w.fail.creative = () => HOLD;
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      const at = w.clock.t;
      const step = await runPublishStep(w.deps, "job1", 50_000);
      expect(step.next).toBe("wait");
      waits.push(Math.round((step.until! - at) / 60_000));
      expect(state.job).toMatchObject({ status: "running", wait_kind: "hold" });
      expect(state.job.wait_reason).toContain("Ads Manager");
      expect(state.job.wait_reason).toContain("código 31/3858385");
      expect(state.items.every((x) => x.status !== "failed" && x.attempts === 0)).toBe(true);
      // Mientras dura la pausa no se le pide nada a Meta.
      const calls = w.calls.length;
      expect((await runPublishStep(w.deps, "job1", 50_000)).next).toBe("wait");
      expect(w.calls.length).toBe(calls);
      w.clock.t = step.until! + 1;
    }
    expect(waits).toEqual([30, 60, 120, 240]);

    w.fail.creative = undefined;
    await drain(w);
    expect(state.job.status).toBe("done");
    expect(w.ads).toHaveLength(2);
    // Ninguna imagen se subió dos veces.
    expect(w.calls.filter((c) => c.startsWith("image:"))).toHaveLength(2);
  });

  it("si Meta no levanta la retención en un día, la tanda se detiene y explica qué hacer", async () => {
    const { state, store } = memory(job({ new_adset_id: "NEWSET", adset_ready: true, status: "running" }), [image(1, 4)]);
    const w = world(store);
    w.fail.creative = () => HOLD;
    await drain(w);
    expect(state.job.status).toBe("failed");
    expect(state.job.error).toContain("Kapta dejó de insistir");
    expect(state.items[0]).toMatchObject({ status: "processing", image_hash: "hash0001" });
    // Una persona lo resuelve y reintenta: sigue donde quedó.
    w.fail.creative = undefined;
    await w.deps.pacer.resume("251738230603809");
    await retryPublishJob(store, "job1");
    await drain(w);
    expect(state.job.status).toBe("done");
    expect(w.calls.filter((c) => c.startsWith("image:"))).toHaveLength(1);
  });

  it("el límite de llamadas tampoco gasta intentos, ni al copiar el conjunto", async () => {
    const { state, store } = memory(job(), [item(1, 4)]);
    const w = world(store);
    w.fail.copy = { ok: false, error: "Demasiadas llamadas (código 80004)", code: 80004, transient: true };
    for (let i = 0; i < 5; i++) {
      const step = await runPublishStep(w.deps, "job1", 50_000);
      expect(step.next).toBe("wait");
      expect(state.job).toMatchObject({ status: "pending", attempts: 0, wait_kind: "limit", locked_until: null });
      w.clock.t = step.until! + 1;
    }
    w.fail.copy = undefined;
    await drain(w);
    expect(state.job.status).toBe("done");
  });
});

// ── Piezas puras ───────────────────────────────────────────────────────────

describe("partir un lote", () => {
  it("200 archivos son 4 tandas de 50, sin perder ni repetir ninguno", () => {
    const files = Array.from({ length: 200 }, (_, i) => i);
    const parts = splitIntoParts(files);
    expect(parts.map((p) => p.length)).toEqual([50, 50, 50, 50]);
    expect(parts.flat()).toEqual(files);
    expect(splitIntoParts(files.slice(0, 51)).map((p) => p.length)).toEqual([50, 1]);
    expect(splitIntoParts(files.slice(0, 50))).toHaveLength(1);
    expect([PUBLISH_MAX_VIDEOS, PUBLISH_MAX_FILES]).toEqual([50, 200]);
  });

  it("cada parte lleva su número; una sola conserva el nombre pedido", () => {
    expect(partAdSetName("Videos dic", 1, 1)).toBe("Videos dic");
    expect(partAdSetName("Videos dic", 3, 4)).toBe("Videos dic · Parte 3");
    expect(partAdSetName("x".repeat(250), 2, 4)).toHaveLength(250);
  });
});

describe("orden y nombres", () => {
  const now = Date.parse("2026-12-15T15:00:00.000Z");

  it("un video tomado o en espera no se toma hasta que venza", () => {
    expect(itemIsDue(item(1, 4), now)).toBe(true);
    expect(itemIsDue(item(1, 4, { locked_until: "2026-12-15T15:01:00.000Z" }), now)).toBe(false);
    expect(itemIsDue(item(1, 4, { locked_until: "2026-12-15T14:59:00.000Z" }), now)).toBe(true);
    expect(itemIsDue(item(1, 4, { next_check_at: "2026-12-15T15:00:05.000Z" }), now)).toBe(false);
    expect(itemIsDue(item(1, 4, { status: "done" }), now)).toBe(false);
    expect(itemIsDue(item(1, 4, { status: "failed" }), now)).toBe(false);
  });

  it("primero cierra anuncios, luego sigue subidas, luego abre nuevas", () => {
    const order = nextItems(
      [item(1, 4), item(2, 4, { status: "uploading" }), item(3, 4, { status: "processing" }), item(4, 4, { status: "done" })],
      now,
    ).map((i) => i.position);
    expect(order).toEqual([3, 2, 1]);
  });

  it("dos archivos con el mismo nombre no acaban en el mismo anuncio", () => {
    expect(uniqueAdNames(["a", "b", "a", "A"])).toEqual(["a", "b", "a (2)", "A (3)"]);
    // Aunque ya exista un «v (2)» de verdad en la carpeta.
    expect(new Set(uniqueAdNames(["v", "v", "v (2)", "V"]).map((n) => n.toLowerCase())).size).toBe(4);
  });

  it("la pantalla recibe el avance, no el creativo", () => {
    const view = publishJobView(job({ new_adset_id: "NEWSET" }), [
      item(2, 100, { status: "uploading", next_start: 25 }),
      item(1, 100, { status: "done", ad_id: "AD1", uploaded_at: "2026-12-15T15:00:00.000Z" }),
      item(3, 100, { status: "failed", error: "no" }),
    ]);
    expect(view.items.map((i) => [i.adName, i.uploaded])).toEqual([
      ["SBD_1", 1],
      ["SBD_2", 0.25],
      ["SBD_3", 0],
    ]);
    expect(view.counts).toEqual({ total: 3, done: 1, failed: 1, cancelled: 0, open: 1 });
    expect(JSON.stringify(view)).not.toContain("Texto que ya vende");
  });
});

// ── La base y la especificación dicen lo mismo que el código ───────────────

describe("0382 y MOM §17.9", () => {
  const sql = readFileSync("db/migrations/0382_meta_publish_jobs.sql", "utf8");
  const mom = readFileSync("docs/mom/master-pedidos-v1.md", "utf8");

  it("la base solo admite los estados que el motor usa", () => {
    expect(sql).toContain("check (status in ('pending', 'running', 'done', 'failed'))");
    expect(sql).toContain("check (status in ('pending', 'uploading', 'processing', 'done', 'failed'))");
  });

  it("las tablas tienen RLS y ninguna política deja escribir desde el navegador", () => {
    expect(sql).toContain("alter table meta_publish_jobs enable row level security");
    expect(sql).toContain("alter table meta_publish_items enable row level security");
    expect(sql).not.toMatch(/for (all|insert|update|delete)/i);
    expect(sql.match(/auth_admin_org_ids\(\)/g)).toHaveLength(2);
  });

  it("no guarda el token de Meta", () => {
    expect(sql).not.toMatch(/token\s+(text|bytea)/i);
  });

  it("el MOM documenta la función, sus estados y que todo nace en pausa", () => {
    const section = mom.slice(mom.indexOf("### 17.9"), mom.indexOf("\n## 18"));
    expect(section.length).toBeGreaterThan(500);
    for (const word of ["en pausa", "ads_management", "pending", "uploading", "processing", "done", "failed", "0382"]) {
      expect(section).toContain(word);
    }
  });

  it("el MOM documenta las tres comprobaciones con los mismos límites y permisos que el código", () => {
    const section = mom.slice(mom.indexOf("### 17.9"), mom.indexOf("\n## 18"));
    expect(section).toContain("ninguna frena una tanda");
    // Requisitos del video: los números del MOM son los de VIDEO_LIMITS.
    expect(VIDEO_LIMITS.maxBytes).toBe(4 * 1024 ** 3);
    expect(section).toContain("Más de 4 GB");
    expect([VIDEO_LIMITS.storiesMaxMs, VIDEO_LIMITS.instagramMaxMs, VIDEO_LIMITS.feedMaxMs].map((ms) => ms / 60_000)).toEqual([2, 60, 241]);
    expect(section).toContain("más de 2 minutos (Stories de Facebook), de 60 minutos (Instagram) o de 241 minutos (feed de Facebook)");
    expect(VIDEO_LIMITS.maxRatio).toBe(1.91);
    expect(section).toContain("Más vertical que 9:16 o más horizontal que 1.91:1");
    expect(VIDEO_LIMITS.minWidth).toBe(600);
    expect(section).toContain("Menos de 600 px de ancho");
    // Permisos de página: los que se avisan son los que el MOM nombra.
    for (const permission of PAGE_PERMISSIONS) expect(section).toContain(`\`${permission}\``);
    // Revisión de Meta: cada estado que lee el código está en la tabla.
    for (const status of ["DISAPPROVED", "PENDING_REVIEW", "IN_PROCESS", "WITH_ISSUES", "PENDING_BILLING_INFO", "PREAPPROVED", "DELETED", "ARCHIVED"]) {
      expect(section).toContain(`\`${status}\``);
    }
    // Las etiquetas de la fila son las mismas en la pantalla y en el MOM.
    const screen = readFileSync("components/meta-publish.tsx", "utf8");
    for (const label of ["Rechazado por Meta", "En revisión", "Meta lo procesa", "Con problemas", "Ya no está en Meta"]) {
      expect(screen).toContain(`label: "${label}"`);
      expect(section).toContain(`«${label}»`);
    }
    for (const phrase of ["No es un estado de Kapta ni se guarda", "no es «aprobado»", "no se vuelve a subir solo"]) {
      expect(section).toContain(phrase);
    }
    expect(section).toContain("effective_status,ad_review_feedback,issues_info");
  });
});
