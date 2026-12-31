// Los lotes de «Publicar videos» (MOM §17.9, owner 30-12-2026; 0394): qué se
// acepta (ABO, CBO, textos, archivos), cómo se parte en tandas de 50, y el
// avance en segundo plano.

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ createAdminSupabase: vi.fn(), createServerSupabase: vi.fn() }));
vi.mock("@/lib/ingest", () => ({ getStoreCreds: vi.fn() }));
vi.mock("@/lib/permissions-access", () => ({ hasOrgPermission: vi.fn() }));
const world = vi.hoisted(() => ({ adset: {} as any, campaign: {} as any, ad: {} as any, folder: {} as any, currency: "PEN" as string | null, canPublish: true, driveArgs: null as any }));
vi.mock("@/lib/meta-ads-publish", async (original) => ({
  ...(await original<typeof import("@/lib/meta-ads-publish")>()),
  metaTokenPermissions: async () => ({ ok: true, granted: [], canPublish: world.canPublish, missingPage: [] }),
  readPublishAdSet: async () => ({ ok: true, adset: world.adset }),
  readPublishAd: async () => ({ ok: true, ad: world.ad }),
  readPublishCampaign: async () => ({ ok: true, campaign: world.campaign }),
}));
vi.mock("@/lib/meta-ads-budget", async (original) => ({
  ...(await original<typeof import("@/lib/meta-ads-budget")>()),
  readAccountCurrency: async () => ({ ok: true, currency: world.currency }),
}));
vi.mock("@/lib/google-drive", async (original) => ({
  ...(await original<typeof import("@/lib/google-drive")>()),
  driveAccessToken: async () => "GTOKEN",
  readDriveFolder: async (id: string, _token: string, opts: { fileIds?: string[] }) => {
    world.driveArgs = opts;
    const wanted = opts.fileIds?.length ? new Set(opts.fileIds) : null;
    const files = world.folder.files.filter((f: any) => !wanted || wanted.has(f.id));
    return { ...world.folder, id, files, videos: files.filter((f: any) => f.mediaType === "video"), missing: wanted ? [...wanted].filter((x) => !files.some((f: any) => f.id === x)) : [] };
  },
}));

import { createPublishBatch, findPublishBatch, publishRequestKey, resolvePublishPlan, type PublishInput } from "@/lib/meta-publish-server";
import { listPublishGroup, retryErrorText } from "@/lib/meta-publish-store";
import { PUBLISH_CRON_ACCOUNTS, runPublishCron, type PublishCronDeps, type PublishCronJob } from "@/lib/meta-publish-cron";
import { EVERY_MINUTE_CRON } from "./helpers/crons";
import { publishDb } from "./helpers/publish-db";

const STORE = "00000000-0000-4000-8000-000000000001";
const CREDS = { token: "T", accounts: [{ id: "123456", name: "Kenku 9" }] };
const FOLDER = "1AbCdEfGhIjKlMnOpQrStUv";

const file = (n: number, mediaType: "video" | "image" = "video") => ({
  id: `file-${String(n).padStart(4, "0")}`, name: `${mediaType === "video" ? "VID" : "IMG"}_${n}.${mediaType === "video" ? "mp4" : "jpg"}`,
  mediaType, size: 1000 + n, mimeType: mediaType === "video" ? "video/mp4" : "image/jpeg", width: null, height: null, durationMs: null,
});
const input = (over: Partial<PublishInput> = {}): PublishInput => ({
  accountId: "act_123456", campaignId: "9000001", adsetId: "9000002", adId: "9000003", folderLink: FOLDER, adsetName: "Videos dic", dailySpendCap: null, ...over,
});

beforeEach(() => {
  world.adset = { id: "9000002", name: "modelo", accountId: "123456", campaignId: "9000001", campaignName: "Testeo", campaignObjective: "OUTCOME_SALES", campaignBudget: false, dynamicCreative: false, dailyBudget: 20, lifetimeBudget: false };
  world.campaign = { id: "7770001", name: "Enero", status: "PAUSED", objective: "OUTCOME_SALES", dailyBudget: null, campaignBudget: false, accountId: "123456" };
  world.ad = {
    id: "9000003", name: "ganador", accountId: "123456", adsetId: "9000002", conversionDomain: "kenku.pe", blocked: null, summary: null,
    creative: { id: "1", name: "m", asset_feed_spec: null, url_tags: null, object_story_spec: { page_id: "P", video_data: { video_id: "1", message: "Hola", call_to_action: { type: "SHOP_NOW", value: { link: "https://kenku.pe/a" } } } } },
  };
  world.folder = { name: "Dic", skipped: 0, truncated: false, files: Array.from({ length: 200 }, (_, i) => file(i + 1, i % 4 ? "video" : "image")) };
  world.currency = "PEN";
  world.canPublish = true;
});

const planOf = async (over: Partial<PublishInput> = {}) => {
  const res = await resolvePublishPlan(CREDS, input(over));
  if ("error" in res) throw new Error(res.error);
  return res.plan;
};
const errorOf = async (over: Partial<PublishInput> = {}) => {
  const res = await resolvePublishPlan(CREDS, input(over));
  return "error" in res ? res.error : null;
};

describe("presupuesto propio del conjunto", () => {
  it("en una ABO se aplica; sin él, se hereda el del modelo", async () => {
    expect(await planOf({ dailyBudget: 35 })).toMatchObject({ dailyBudget: 35, dailySpendCap: null, currency: "PEN" });
    expect(await planOf()).toMatchObject({ dailyBudget: null, dailySpendCap: null });
  });

  it("en una CBO se rechaza, y dice qué usar en su lugar", async () => {
    world.adset.campaignBudget = true;
    expect(await errorOf({ dailyBudget: 35 })).toMatch(/CBO.*tope de gasto diario/);
    expect(await planOf({ dailySpendCap: 15 })).toMatchObject({ dailySpendCap: 15, dailyBudget: null, capIgnored: false });
  });

  it("en una ABO el tope de gasto se ignora y se avisa, como hasta ahora", async () => {
    expect(await planOf({ dailySpendCap: 15 })).toMatchObject({ dailySpendCap: null, capIgnored: true });
  });

  it("no acepta montos que no son montos, un modelo con presupuesto total ni una moneda sin centavos", async () => {
    for (const bad of [0, -5, Number.NaN]) expect(await errorOf({ dailyBudget: bad })).toContain("mayor que cero");
    world.adset.lifetimeBudget = true;
    expect(await errorOf({ dailyBudget: 35 })).toContain("presupuesto total");
    world.adset.lifetimeBudget = false;
    world.currency = "CLP";
    expect(await errorOf({ dailyBudget: 35000 })).toContain("CLP");
  });
});

describe("el modelo de otra campaña (una recién duplicada todavía no tiene conjuntos)", () => {
  const TO = { campaignId: "7770001" };

  it("se crea en la de destino y la tanda lo guarda así", async () => {
    const plan = await planOf(TO);
    expect(plan.campaign).toEqual({ id: "7770001", name: "Enero" });
    // El mismo pedido en otra campaña es otro pedido.
    expect(publishRequestKey(plan)).not.toBe(publishRequestKey(await planOf()));
    const db = publishDb();
    await createPublishBatch(db.client, { storeId: STORE, userId: "u" }, plan);
    expect(db.tables.meta_publish_jobs![0]).toMatchObject({ campaign_id: "7770001", campaign_name: "Enero", model_adset_id: "9000002" });
  });

  it("misma cuenta, mismo objetivo y mismo tipo de presupuesto; si no, no", async () => {
    world.campaign.accountId = "555555";
    expect(await errorOf(TO)).toContain("no es de esa cuenta");
    world.campaign = { ...world.campaign, accountId: "123456", objective: "OUTCOME_LEADS" };
    expect(await errorOf(TO)).toContain("otro objetivo");
    world.campaign = { ...world.campaign, objective: "OUTCOME_SALES", campaignBudget: true };
    expect(await errorOf(TO)).toMatch(/ABO.*«Enero» es CBO/);
    world.campaign = { ...world.campaign, campaignBudget: false, status: "ARCHIVED" };
    expect(await errorOf(TO)).toContain("archivada");
    world.adset.accountId = "555555";
    expect(await errorOf()).toContain("no pertenece");
  });
});

describe("textos y enlace propios", () => {
  it("se limpian y se guardan solo los pedidos; el dominio cambia con el enlace", async () => {
    const plan = await planOf({ copy: { primary_text: "  Nuevo ", headline: "", link_url: "https://aurela.pe/oferta" } });
    expect(plan.copy).toEqual({ primary_text: "Nuevo", link_url: "https://aurela.pe/oferta" });
    expect(plan.conversionDomain).toBe("aurela.pe");
    // Un subdominio de la misma tienda conserva el dominio del modelo.
    expect((await planOf({ copy: { link_url: "https://www.kenku.pe/b" } })).conversionDomain).toBe("kenku.pe");
    expect((await planOf()).copy).toBeNull();
  });

  it("rechaza un enlace que no es https o un texto demasiado largo", async () => {
    expect(await errorOf({ copy: { link_url: "http://kenku.pe" } })).toContain("https://");
    expect(await errorOf({ copy: { link_url: "javascript:alert(1)" } })).toContain("https://");
    expect(await errorOf({ copy: { headline: "x".repeat(256) } })).toContain("255");
  });
});

describe("qué archivos entran", () => {
  it("una lista de archivos publica solo esos; si alguno no está, no se crea nada", async () => {
    const plan = await planOf({ fileIds: ["file-0003", "file-0001", "file-0003"] });
    expect(plan.folder.files.map((f) => f.id)).toEqual(["file-0001", "file-0003"]);
    expect(world.driveArgs.fileIds).toEqual(["file-0003", "file-0001"]);
    expect(await errorOf({ fileIds: ["file-0001", "file-9999"] })).toMatch(/1 archivo pedido no está.*file-9999/);
  });

  it("hasta 200 de una vez; una carpeta con más se rechaza entera, sin recortarla", async () => {
    expect((await planOf()).folder.files).toHaveLength(200);
    world.folder.files.push(file(201));
    expect(await errorOf()).toContain("tiene 201 archivos y se publican hasta 200");
    // Con la lista, la misma carpeta sirve.
    expect((await planOf({ fileIds: ["file-0201"] })).folder.files).toHaveLength(1);
  });

  it("el modelo tiene que servir para lo que trae la carpeta", async () => {
    delete world.ad.creative.object_story_spec.video_data.call_to_action;
    expect(await errorOf()).toContain("un anuncio de imagen la necesita");
    world.folder.files = [file(1)];
    expect(await errorOf()).toBeNull();
  });
});

describe("partir y guardar el lote", () => {
  const who = { storeId: STORE, userId: "user-1", agentTokenId: "tok-1" };

  it("200 archivos: 4 tandas de 50 con su número, un mismo lote y ningún archivo perdido", async () => {
    const db = publishDb();
    const res = await createPublishBatch(db.client, who, await planOf({ dailyBudget: 35, copy: { headline: "T" } }));
    if ("error" in res) throw new Error(res.error);
    expect(res.batch).toMatchObject({ queued: 200, existing: false });
    expect(res.batch.jobIds).toHaveLength(4);

    const jobs = db.tables.meta_publish_jobs!;
    expect(jobs.map((j) => [j.part, j.parts, j.adset_name])).toEqual([1, 2, 3, 4].map((n) => [n, 4, `Videos dic · Parte ${n}`]));
    expect(new Set(jobs.map((j) => j.batch_group_id))).toEqual(new Set([res.batch.groupId]));
    expect(jobs.every((j) => j.daily_budget === 35 && j.copy_overrides.headline === "T" && j.agent_token_id === "tok-1" && j.created_by === "user-1")).toBe(true);
    // Listas para el cron en cuanto están completas.
    expect(jobs.every((j) => j.locked_until === null && j.next_retry_at === null)).toBe(true);

    const items = db.tables.meta_publish_items!;
    expect(jobs.map((j) => items.filter((i) => i.job_id === j.id).length)).toEqual([50, 50, 50, 50]);
    expect(new Set(items.map((i) => i.drive_file_id)).size).toBe(200);
    expect(new Set(items.map((i) => i.ad_name)).size).toBe(200);
    expect(items.filter((i) => i.media_type === "image")).toHaveLength(50);
  });

  it("50 archivos o menos: una sola tanda con el nombre pedido, como antes", async () => {
    world.folder.files = world.folder.files.slice(0, 50);
    const db = publishDb();
    await createPublishBatch(db.client, { storeId: STORE, userId: "user-1" }, await planOf());
    expect(db.tables.meta_publish_jobs!.map((j) => [j.adset_name, j.part, j.parts, j.agent_token_id])).toEqual([["Videos dic", 1, 1, null]]);
  });

  it("el mismo pedido dos veces, o dos a la vez, devuelve el lote abierto", async () => {
    const db = publishDb();
    const plan = await planOf();
    const [a, b] = await Promise.all([createPublishBatch(db.client, who, plan), createPublishBatch(db.client, who, plan)]);
    const c = await createPublishBatch(db.client, who, plan);
    const groups = [a, b, c].map((r) => ("batch" in r ? r.batch.groupId : null));
    expect(new Set(groups).size).toBe(1);
    expect(db.tables.meta_publish_jobs).toHaveLength(4);
    expect("batch" in c && c.batch.existing).toBe(true);
    // Otros archivos de la misma carpeta son otro lote.
    const other = await createPublishBatch(db.client, who, await planOf({ fileIds: ["file-0001"] }));
    expect("batch" in other && other.batch.existing).toBe(false);
  });

  it("si no se pueden guardar los archivos, no queda una tanda vacía", async () => {
    const db = publishDb({ failItems: true });
    expect(await createPublishBatch(db.client, who, await planOf())).toMatchObject({ error: expect.stringContaining("se cayó la base") });
    expect(db.tables.meta_publish_jobs).toHaveLength(0);
  });

  it("un lote terminado hoy se encuentra solo si se pregunta desde cuándo", async () => {
    const db = publishDb();
    const plan = await planOf();
    await createPublishBatch(db.client, who, plan);
    for (const j of db.tables.meta_publish_jobs!) j.status = "done";
    const key = publishRequestKey(plan);
    expect(await findPublishBatch(db.client, STORE, key)).toEqual({ batch: null });
    expect(await findPublishBatch(db.client, STORE, key, "2026-12-29T15:00:00.000Z")).toMatchObject({ batch: { open: false, jobIds: expect.any(Array) } });
    expect(await findPublishBatch(db.client, STORE, key, "2026-12-30T16:00:00.000Z")).toEqual({ batch: null });
    expect(await findPublishBatch(db.client, "otra-tienda", key, "2026-12-29T15:00:00.000Z")).toEqual({ batch: null });
  });

  it("el lote se consulta entero o por tanda, y solo desde sus tiendas", async () => {
    const db = publishDb();
    const res = await createPublishBatch(db.client, who, await planOf());
    if ("error" in res) throw new Error(res.error);
    const all = await listPublishGroup(db.client, res.batch.groupId, [STORE]);
    expect(all.map((e) => [e.view.part, e.view.counts.total])).toEqual([[1, 50], [2, 50], [3, 50], [4, 50]]);
    expect(await listPublishGroup(db.client, "", [STORE], res.batch.jobIds[2])).toHaveLength(1);
    expect(await listPublishGroup(db.client, res.batch.groupId, ["otra-tienda"])).toEqual([]);
  });

  it("reabrir una tanda igual a otra en marcha se explica", () => {
    expect(retryErrorText(new Error('… violates unique constraint "meta_publish_jobs_live_key"'))).toContain("Ya hay otra tanda en marcha");
  });
});

// ── El cron ────────────────────────────────────────────────────────────────

function cron(jobs: PublishCronJob[], step: (jobId: string, at: number) => { next: "continue" | "wait" | "stop"; until?: number; ms?: number } | Error, opts: { noToken?: string[] } = {}) {
  const clock = { t: Date.parse("2026-12-30T15:00:00Z") };
  const start = clock.t;
  const calls: { jobId: string; at: number }[] = [];
  const parked: string[] = [];
  const deps: PublishCronDeps = {
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    activeJobs: async () => jobs,
    stepper: async (storeId) =>
      opts.noToken?.includes(storeId)
        ? null
        : async (jobId) => {
            calls.push({ jobId, at: clock.t - start });
            const res = step(jobId, clock.t - start);
            if (res instanceof Error) throw res;
            clock.t += res.ms ?? 1_000;
            return res;
          },
    park: async (jobId) => {
      parked.push(jobId);
    },
  };
  return { deps, calls, parked, clock, start };
}
const cronJob = (id: string, accountId = "1", storeId = "s1"): PublishCronJob => ({ id, accountId, storeId });

describe("runPublishCron", () => {
  it("sin tandas abiertas no busca ni el token", async () => {
    const c = cron([], () => ({ next: "stop" }));
    c.deps.stepper = vi.fn();
    expect(await runPublishCron(c.deps)).toEqual({ active: 0, accounts: 0, steps: 0, parked: 0, failed: 0 });
    expect(c.deps.stepper).not.toHaveBeenCalled();
  });

  it("sigue con una tanda hasta que termina, y luego con la siguiente de la cuenta", async () => {
    let left = 6;
    const c = cron([cronJob("a"), cronJob("b")], (id) => (id === "a" && left-- > 0 ? { next: "continue" } : { next: "stop" }));
    await runPublishCron(c.deps);
    expect(c.calls.map((x) => x.jobId).slice(0, 6)).toEqual(Array(6).fill("a"));
    expect(c.calls.some((x) => x.jobId === "b")).toBe(true);
  });

  it("si hay que esperar más de lo que dura el turno, termina ya; si es poco, espera y sigue", async () => {
    const long = cron([cronJob("a")], () => ({ next: "wait", until: Date.parse("2026-12-30T15:30:00Z") }));
    await runPublishCron(long.deps);
    // Uno por cada paso en paralelo, y nadie insiste.
    expect(long.calls.length).toBeLessThanOrEqual(3);
    expect(long.clock.t - long.start).toBeLessThan(5_000);

    const short = cron([cronJob("a")], (_id, at) => (at < 10_000 ? { next: "wait" } : { next: "stop" }));
    await runPublishCron(short.deps);
    expect(short.calls.at(-1)!.at).toBeGreaterThanOrEqual(10_000);
  });

  it("lo que espera un paso no tapa lo que otro todavía puede avanzar", async () => {
    let n = 0;
    const c = cron([cronJob("a")], () => (++n === 1 ? { next: "wait", until: Date.parse("2026-12-30T16:00:00Z") } : n < 8 ? { next: "continue" } : { next: "stop" }));
    await runPublishCron(c.deps);
    expect(n).toBeGreaterThanOrEqual(8);
  });

  it("no pasa de su minuto", async () => {
    const c = cron([cronJob("a")], () => ({ next: "continue", ms: 4_000 }));
    await runPublishCron(c.deps, 50_000);
    expect(c.clock.t - c.start).toBeLessThan(60_000);
  });

  it("una tienda sin token deja su tanda anotada y las demás siguen", async () => {
    const c = cron([cronJob("a", "1", "sin"), cronJob("b", "2", "con")], () => ({ next: "stop" }), { noToken: ["sin"] });
    expect(await runPublishCron(c.deps)).toMatchObject({ active: 2, accounts: 2, parked: 1 });
    expect(c.parked).toEqual(["a"]);
    expect(c.calls.some((x) => x.jobId === "b")).toBe(true);
  });

  it("un paso que se cae no tumba el turno ni se repite en él", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = cron([cronJob("a"), cronJob("b")], (id) => (id === "a" ? new Error("base caída") : { next: "stop" }));
    const res = await runPublishCron(c.deps);
    expect(res.failed).toBeGreaterThanOrEqual(1);
    expect(c.calls.filter((x) => x.jobId === "a").length).toBeLessThanOrEqual(3);
    expect(c.calls.some((x) => x.jobId === "b")).toBe(true);
  });

  it("varias cuentas van a la vez, con tope", () => {
    expect(PUBLISH_CRON_ACCOUNTS).toBe(4);
  });
});

describe("la ruta del cron", () => {
  const route = readFileSync("app/api/cron/meta-publish-step/route.ts", "utf8");
  it("pide la clave de los crons antes de nada y mira solo lo que ya toca", () => {
    expect(route.indexOf("internalAuthorized(req)")).toBeLessThan(route.indexOf("createAdminSupabase()"));
    expect(route).toContain('.in("status", ["pending", "running"])');
    expect(route).toContain("next_retry_at.is.null,next_retry_at.lte.");
    const crons = JSON.parse(readFileSync("vercel.json", "utf8")).crons as { path: string; schedule: string }[];
    // Es el único de cada minuto: los demás barridos tienen el suyo.
    expect(crons.filter((c) => c.schedule === "* * * * *").map((c) => c.path)).toEqual([EVERY_MINUTE_CRON]);
  });

  it("nadie en el publicador escribe un estado ACTIVE", () => {
    for (const path of ["lib/meta-ads-publish.ts", "lib/meta-publish-job.ts", "lib/meta-publish-server.ts", "lib/agent-publish.ts", "lib/agent-publish-server.ts", "lib/meta-publish-cron.ts"]) {
      expect(readFileSync(path, "utf8")).not.toMatch(/status(_option)?:\s*["']ACTIVE["']/);
    }
    const client = readFileSync("lib/meta-ads-publish.ts", "utf8");
    expect(client).toContain('status_option: "PAUSED"');
    expect(client).toContain('status: "PAUSED"');
  });
});
