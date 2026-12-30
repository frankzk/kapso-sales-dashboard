// El agente de IA sube videos e imágenes a Meta, en pausa (MOM §42.17, owner
// 30-12-2026; 0395 y 0397): el permiso, las cinco herramientas y lo que no existe.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AGENT_SCOPES, type AgentContext, type AgentScope } from "@/lib/agent-auth";
import { createAgentPublish, publishMinutes, type AgentPublishExternal } from "@/lib/agent-publish";
import { OAUTH_DEFAULT_SCOPES, OAUTH_SCOPES } from "@/lib/agent-oauth";
import { AGENT_TOOLS, agentToolDescriptor, agentToolsFor, type AgentToolDeps } from "@/lib/agent-tools";
import { DriveError, type DriveFolder, type DriveMedia } from "@/lib/google-drive";
import { handleMcpMessage, type McpDeps } from "@/lib/mcp-server";
import { publishJobView, type PublishItem, type PublishJob } from "@/lib/meta-publish-job";
import type { PublishInput, PublishPlan } from "@/lib/meta-publish-server";
import type { PublishGroupEntry } from "@/lib/meta-publish-store";
import type { Permission } from "@/lib/permissions";
import { memoryDb } from "./helpers/agent-actions-db";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const KENKU = { id: "00000000-0000-4000-8000-000000000001", name: "Kenku Peru" };
const AURELA = { id: "00000000-0000-4000-8000-000000000002", name: "Aurela" };
const GROUP = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-30T15:00:00Z");
const TOOLS = ["listar_recursos_publicador", "crear_tanda_anuncios", "estado_tanda_anuncios", "reintentar_tanda_fallidos", "cancelar_tanda_anuncios"];

const SUMMARY = { bodies: ["Texto uno", "Texto dos"], titles: ["Título"], descriptions: [], link: "https://kenku.pe/a", cta: "SHOP_NOW", pageId: "P", instagramId: null, urlTags: null };

const ctxWith = (scopes: AgentScope[], stores = [KENKU]): AgentContext => ({ tokenId: "tok-1", orgId: "org-1", userId: "user-1", label: "Grok Bot", scopes: new Set(scopes), stores });
const ctx = ctxWith(["anuncios.publicar"]);

const media = (n: number, mediaType: "video" | "image" = "video"): DriveMedia => ({
  id: `drive-file-${n}`, name: `f${n}`, mediaType, size: 5 * 1024 ** 2, mimeType: "x", width: null, height: null, durationMs: null,
});
const folder = (files: DriveMedia[]): DriveFolder => ({ id: "carpeta-de-drive", name: "Dic", files, videos: files.filter((f) => f.mediaType === "video"), skipped: 2, missing: [], truncated: false, subfolders: [{ id: "sub-1", name: "Lote 1", modifiedTime: "2026-12-29T10:00:00.000Z" }] });

function planFor(over: Partial<PublishPlan> = {}): PublishPlan {
  const files = [media(1), media(2, "image")];
  return {
    accountId: "123456",
    campaign: { id: "9000001", name: "Testeo" },
    adset: { id: "9000002", name: "modelo", accountId: "123456", campaignId: "9000001", campaignName: "Testeo", campaignObjective: "OUTCOME_SALES", campaignBudget: false, dynamicCreative: false, dailyBudget: 20, lifetimeBudget: false },
    ad: { id: "9000003", name: "ganador", conversionDomain: "kenku.pe", summary: null } as PublishPlan["ad"],
    folder: folder(files), adNames: files.map((f) => f.name), adsetName: "Videos dic", partNames: ["Videos dic"],
    dailyBudget: null, copy: null, conversionDomain: "kenku.pe", currency: null, dailySpendCap: null, capIgnored: false, missingPagePermissions: [],
    ...over,
  };
}

function entry(over: Partial<PublishJob> = {}, items: Partial<PublishItem>[] = []): PublishGroupEntry {
  const job = {
    id: JOB, store_id: KENKU.id, batch_group_id: GROUP, part: 1, parts: 1, account_id: "123456", campaign_name: "Testeo", drive_folder_name: "Dic", adset_name: "Videos dic",
    daily_spend_cap: null, daily_budget: 35, new_adset_id: "NEWSET", status: "done", error: null, warning: null, next_retry_at: null, wait_kind: null, wait_reason: null,
    agent_token_id: "tok-1", created_at: NOW.toISOString(), ...over,
  } as PublishJob;
  const rows = items.map((i, n) => ({ id: `i${n}`, position: n + 1, file_name: `f${n + 1}.mp4`, file_size: 10, media_type: "video", ad_name: `f${n + 1}`, status: "done", ad_id: null, error: null, next_check_at: null, uploaded_at: null, next_start: null, ...i }) as PublishItem);
  return { job, items: rows, view: publishJobView(job, rows) };
}

function setup(over: Partial<{ perms: Permission[]; token: boolean; canPublish: boolean; plan: PublishPlan | { error: string }; batch: { groupId: string; jobIds: string[]; open: boolean } | null; entries: PublishGroupEntry[] }> = {}) {
  const planned: PublishInput[] = [];
  const ext = {
    admin: memoryDb().client,
    now: () => NOW,
    permissions: async () => new Set(over.perms ?? (["stores.manage"] as Permission[])),
    creds: vi.fn(async () => (over.token === false ? null : { token: "SECRETO", accounts: [{ id: "123456", name: "Kenku 9" }] })),
    meta: {
      permissions: async () => ({ ok: true as const, granted: [], canPublish: over.canPublish ?? true, missingPage: [] }),
      campaigns: async () => ({
        ok: true as const,
        campaigns: [
          { id: "9000001", name: "Testeo ABO", status: "ACTIVE", objective: "OUTCOME_SALES", dailyBudget: null, campaignBudget: false },
          { id: "9000009", name: "Escala CBO", status: "ACTIVE", objective: "OUTCOME_SALES", dailyBudget: 300, campaignBudget: true },
        ],
      }),
      adsets: vi.fn(async () => ({ ok: true as const, adsets: [{ id: "9000002", name: "modelo", status: "ACTIVE", optimizationGoal: "OFFSITE_CONVERSIONS", dailyBudget: 20, accountId: "123456", blocked: null }] })),
      ads: vi.fn(async () => ({ ok: true as const, ads: [{ id: "9000003", name: "ganador", status: "ACTIVE", accountId: "123456", adsetId: "9000002", conversionDomain: null, thumbnailUrl: null, creative: null, summary: SUMMARY, blocked: "Es un carrusel" }] })),
      live: vi.fn(async () => ({ ok: true as const, states: new Map([["NEWSET", { status: "ACTIVE", effectiveStatus: "ACTIVE" }], ["AD1", { status: "PAUSED", effectiveStatus: "PAUSED" }]]) })),
    },
    drive: { shareEmail: () => "kapta@x.iam.gserviceaccount.com", folder: vi.fn(async () => folder([media(1), media(2, "image")])) },
    plan: vi.fn(async (_creds, input: PublishInput) => {
      planned.push(input);
      const plan = over.plan ?? planFor();
      return "error" in plan ? plan : { plan };
    }),
    findBatch: vi.fn(async () => ({ batch: over.batch ?? null })),
    createBatch: vi.fn(async (_who, plan: PublishPlan) => ({ batch: { groupId: GROUP, jobIds: [JOB], queued: plan.folder.files.length, existing: false } })),
    group: vi.fn(async (_ref, storeIds: string[]) => (over.entries ?? []).filter((e) => storeIds.includes(e.job.store_id))),
    retry: vi.fn(async () => 2),
    cancel: vi.fn(async (entries: PublishGroupEntry[], includeFailed: boolean) =>
      entries.flatMap((e) => e.items.filter((i) => ["pending", "uploading", "processing", ...(includeFailed ? ["failed"] : [])].includes(i.status)).map((i) => ({ jobId: e.job.id, itemId: i.id })))),
  } satisfies AgentPublishExternal;
  return { ext, planned, publish: createAgentPublish(ext) };
}

type Out = { ok: boolean; code?: string; message?: string; data?: any };
const run = (name: string, args: Record<string, unknown>, publish: ReturnType<typeof setup>["publish"] | undefined, who = ctx): Promise<Out> => {
  const tool = AGENT_TOOLS.find((t) => t.name === name)!;
  return tool.run(who, tool.input.parse(args), { publish } as unknown as AgentToolDeps) as Promise<Out>;
};
const ORDER = {
  store_id: KENKU.id, ad_account_id: "act_123456", campaign_id: "9000001", template_adset_id: "9000002", template_ad_id: "9000003",
  new_adset_name: "Videos dic", drive_folder_id: "1AbCdEfGhIjKlMnOp",
};

describe("el permiso anuncios.publicar", () => {
  it("es de escritura, va aparte y nunca viene marcado", () => {
    expect(AGENT_SCOPES["anuncios.publicar"].write).toBe(true);
    expect(OAUTH_SCOPES).toContain("anuncios.publicar");
    expect(OAUTH_DEFAULT_SCOPES).not.toContain("anuncios.publicar");
    expect(agentToolsFor(new Set<AgentScope>(["anuncios.publicar"])).map((t) => t.name)).toEqual(TOOLS);
    // Con cualquier otro permiso, ninguna de las cinco existe para ese token.
    const others = (Object.keys(AGENT_SCOPES) as AgentScope[]).filter((s) => s !== "anuncios.publicar");
    expect(agentToolsFor(new Set(others)).some((t) => TOOLS.includes(t.name))).toBe(false);
  });

  it("por MCP: sin el permiso la herramienta no existe; con él, responde", async () => {
    const { publish, ext } = setup();
    const deps = {
      admin: memoryDb().client, now: NOW, clock: () => 0, publish, rateLimited: async () => false, record: vi.fn(async () => {}),
      kapsoKey: async () => null, transcript: async () => [], conversationByPhone: async () => null,
    } as unknown as McpDeps;
    const call = (who: AgentContext) => handleMcpMessage(who, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "crear_tanda_anuncios", arguments: ORDER } }, deps);

    const denied = await call(ctxWith(["anuncios.leer", "anuncios.presupuesto"]));
    expect(denied?.error?.message).toContain("no permitida para este token");
    expect(ext.createBatch).not.toHaveBeenCalled();

    const allowed = await call(ctx);
    expect(JSON.stringify(allowed?.result)).toContain(GROUP);
    expect(ext.createBatch).toHaveBeenCalledTimes(1);
  });

  it("quien conectó el agente tiene que administrar la tienda", async () => {
    const { publish, ext } = setup({ perms: [], entries: [entry()] });
    expect(await run("crear_tanda_anuncios", ORDER, publish)).toMatchObject({ ok: false, code: "sin_permiso" });
    expect(await run("listar_recursos_publicador", { store_id: KENKU.id }, publish)).toMatchObject({ ok: false, code: "sin_permiso" });
    expect(await run("estado_tanda_anuncios", { batch_group_id: GROUP }, publish)).toMatchObject({ ok: false, code: "sin_permiso" });
    expect(await run("reintentar_tanda_fallidos", { batch_group_id: GROUP }, publish)).toMatchObject({ ok: false, code: "sin_permiso" });
    expect(ext.creds).not.toHaveBeenCalled();
    expect(await run("cancelar_tanda_anuncios", { batch_group_id: GROUP }, publish)).toMatchObject({ ok: false, code: "sin_permiso" });
    expect(ext.retry).not.toHaveBeenCalled();
    expect(ext.cancel).not.toHaveBeenCalled();
  });

  it("otra tienda no se ve: ni para crear ni para consultar", async () => {
    const { publish, ext } = setup({ entries: [entry({ store_id: AURELA.id })] });
    expect(await run("crear_tanda_anuncios", { ...ORDER, store_id: AURELA.id }, publish)).toMatchObject({ ok: false, code: "tienda_desconocida" });
    expect(await run("estado_tanda_anuncios", { batch_group_id: GROUP }, publish)).toMatchObject({ ok: false, code: "lote_desconocido" });
    expect(await run("reintentar_tanda_fallidos", { job_id: JOB }, publish)).toMatchObject({ ok: false, code: "lote_desconocido" });
    expect(await run("cancelar_tanda_anuncios", { job_id: JOB }, publish)).toMatchObject({ ok: false, code: "lote_desconocido" });
    expect(ext.createBatch).not.toHaveBeenCalled();
  });
});

describe("con este permiso no hay forma de activar", () => {
  it("ninguna de sus herramientas lo ofrece ni acepta un estado", () => {
    for (const tool of AGENT_TOOLS.filter((t) => t.scope === "anuncios.publicar")) {
      const schema = JSON.stringify(agentToolDescriptor(tool).inputSchema);
      expect(schema).not.toMatch(/"(status|estado|activar|active|encender)"/i);
      expect(tool.name).not.toMatch(/activ|encend|prend/);
    }
    expect(AGENT_TOOLS.find((t) => t.name === "crear_tanda_anuncios")!.input.safeParse({ ...ORDER, status: "ACTIVE" }).success).toBe(false);
  });
});

describe("listar_recursos_publicador", () => {
  it("baja por niveles: cuentas, campañas con CBO o ABO, conjuntos, anuncios y archivos", async () => {
    const { publish } = setup();
    const first = await run("listar_recursos_publicador", {}, publish);
    expect(first.data).toMatchObject({ puede_publicar: true, cuentas: [{ ad_account_id: "123456", nombre: "Kenku 9" }] });
    expect(first.data.campanas).toBeUndefined();

    const all = await run("listar_recursos_publicador", { ad_account_id: "act_123456", campaign_id: "9000001", template_adset_id: "9000002", drive_folder_id: "1AbCdEfGhIjKlMnOp" }, publish);
    expect(all.data.campanas.map((c: any) => [c.campaign_id, c.presupuesto, c.presupuesto_diario])).toEqual([["9000001", "ABO", null], ["9000009", "CBO", 300]]);
    expect(all.data.conjuntos[0]).toMatchObject({ template_adset_id: "9000002", presupuesto_diario: 20 });
    expect(all.data.anuncios_modelo[0]).toMatchObject({ template_ad_id: "9000003", no_sirve_de_modelo_porque: "Es un carrusel" });
    // Lo que heredaría cada anuncio nuevo, para mirarlo antes de lanzar.
    expect(all.data.anuncios_modelo[0]).toMatchObject({ primary_text: "Texto uno", headline: "Título", description: null, call_to_action: "SHOP_NOW", link_url: "https://kenku.pe/a", textos: ["Texto uno", "Texto dos"] });
    expect(all.data.carpeta).toMatchObject({ videos: 1, imagenes: 1, otros_archivos_que_no_se_publican: 1, subfolders: [{ id: "sub-1", name: "Lote 1", modified_time: "2026-12-29T10:00:00.000Z" }] });
    expect(all.data.carpeta.archivos.map((f: any) => f.tipo)).toEqual(["video", "imagen"]);
    // El token de Meta no sale en ninguna respuesta.
    expect(JSON.stringify([first, all])).not.toContain("SECRETO");
  });

  it("no lee campañas de una cuenta que no es de la tienda, ni conjuntos de otra campaña", async () => {
    const { publish, ext } = setup();
    expect(await run("listar_recursos_publicador", { ad_account_id: "999999" }, publish)).toMatchObject({ ok: false, code: "cuenta_desconocida" });
    expect(await run("listar_recursos_publicador", { ad_account_id: "123456", campaign_id: "7777777" }, publish)).toMatchObject({ ok: false, code: "campana_desconocida" });
    expect(ext.meta.adsets).not.toHaveBeenCalled();
    expect(await run("listar_recursos_publicador", { ad_account_id: "123456", campaign_id: "9000001", template_adset_id: "8888888" }, publish)).toMatchObject({ ok: false, code: "conjunto_desconocido" });
    expect(ext.meta.ads).not.toHaveBeenCalled();
    expect(await run("listar_recursos_publicador", { campaign_id: "9000001" }, publish)).toMatchObject({ ok: false, code: "faltan_datos" });
  });

  it("dice qué falta: el token, su permiso o la carpeta sin compartir", async () => {
    expect(await run("listar_recursos_publicador", {}, setup({ token: false }).publish)).toMatchObject({ ok: false, code: "sin_token_meta" });
    const readOnly = await run("listar_recursos_publicador", {}, setup({ canPublish: false }).publish);
    expect(readOnly.data).toMatchObject({ puede_publicar: false, por_que_no: expect.stringContaining("ads_management") });
    const drive = setup();
    drive.ext.drive.folder.mockRejectedValueOnce(new DriveError("Comparte la carpeta con kapta@x"));
    expect(await run("listar_recursos_publicador", { drive_folder_id: "1AbCdEfGhIjKlMnOp" }, drive.publish)).toMatchObject({ ok: false, code: "drive_no_disponible", message: "Comparte la carpeta con kapta@x" });
  });
});

describe("crear_tanda_anuncios", () => {
  it("pasa lo pedido tal cual y devuelve el lote, sus tandas y cuántos archivos", async () => {
    const { publish, planned, ext } = setup();
    const out = await run("crear_tanda_anuncios", { ...ORDER, drive_file_ids: ["drive-file-1", "drive-file-2"], daily_budget: 35, primary_text: "Texto", link_url: "https://kenku.pe/x" }, publish);
    expect(planned[0]).toMatchObject({
      accountId: "act_123456", campaignId: "9000001", adsetId: "9000002", adId: "9000003", adsetName: "Videos dic",
      fileIds: ["drive-file-1", "drive-file-2"], dailyBudget: 35, dailySpendCap: null, copy: { primary_text: "Texto", link_url: "https://kenku.pe/x" },
    });
    expect(ext.createBatch.mock.calls[0]![0]).toEqual({ storeId: KENKU.id, userId: "user-1", agentTokenId: "tok-1" });
    expect(out.data).toMatchObject({ batch_group_id: GROUP, job_ids: [JOB], archivos_en_cola: 2, videos: 1, imagenes: 1, estado_en_meta: "PAUSED", avisos: [] });
  });

  it("el presupuesto pasa por el tope del token; el modelo de otra campaña se avisa", async () => {
    const over = setup({ plan: planFor({ dailyBudget: 1500, currency: "PEN" }) });
    expect(await run("crear_tanda_anuncios", { ...ORDER, daily_budget: 1500 }, over.publish)).toMatchObject({ ok: false, code: "supera_tope", message: expect.stringContaining("S/ 1,000.00") });
    expect(over.ext.createBatch).not.toHaveBeenCalled();
    const raised = { ...ctx, budgetCaps: { PEN: 2000 } };
    expect((await run("crear_tanda_anuncios", { ...ORDER, daily_budget: 1500 }, over.publish, raised)).ok).toBe(true);
    const other = await run("crear_tanda_anuncios", ORDER, setup({ plan: planFor({ campaign: { id: "777001", name: "CBO enero" } }) }).publish);
    expect(other.data.avisos).toEqual(["El modelo es de otra campaña («Testeo»): los anuncios se crean en «CBO enero»."]);
  });

  it("dice quién lo enciende según los permisos del agente", async () => {
    const { publish } = setup();
    expect((await run("crear_tanda_anuncios", ORDER, publish)).data.siguiente).toContain("lo activa una persona en Ads Manager");
    expect((await run("crear_tanda_anuncios", ORDER, publish, ctxWith(["anuncios.publicar", "anuncios.operar"]))).data.siguiente).toContain("activar_tanda_anuncios");
  });

  it("zod no deja pasar lo que no es: ids, montos, enlaces, de más o más de 200 archivos", () => {
    const input = AGENT_TOOLS.find((t) => t.name === "crear_tanda_anuncios")!.input;
    expect(input.safeParse(ORDER).success).toBe(true);
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `drive-file-${i}`);
    expect(input.safeParse({ ...ORDER, drive_file_ids: ids(200) }).success).toBe(true);
    for (const bad of [
      { campaign_id: "120/../x" }, { ad_account_id: "me" }, { daily_budget: 0 }, { daily_budget: -1 }, { daily_budget: "35" }, { link_url: "http://kenku.pe" }, { link_url: "javascript:alert(1)" },
      { drive_file_ids: [] }, { drive_file_ids: ids(201) }, { drive_file_ids: ["../../x"] }, { new_adset_name: " " }, { headline: "x".repeat(256) }, { activar: true },
    ]) {
      expect(input.safeParse({ ...ORDER, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    const { template_ad_id: _missing, ...incomplete } = ORDER;
    expect(input.safeParse(incomplete).success).toBe(false);
  });

  it("lo que rechaza la validación llega con sus palabras y no crea nada", async () => {
    const { publish, ext } = setup({ plan: { error: "Esta campaña lleva el presupuesto ella misma (CBO)" } });
    expect(await run("crear_tanda_anuncios", { ...ORDER, daily_budget: 35 }, publish)).toMatchObject({ ok: false, code: "no_se_puede_crear", message: expect.stringContaining("CBO") });
    expect(ext.createBatch).not.toHaveBeenCalled();
  });

  it("los mismos archivos ya publicados hoy piden una orden expresa", async () => {
    const done = { groupId: GROUP, jobIds: [JOB], open: false };
    const { publish, ext } = setup({ batch: done });
    expect(await run("crear_tanda_anuncios", ORDER, publish)).toMatchObject({ ok: false, code: "ya_publicado", message: expect.stringContaining(GROUP) });
    expect(ext.createBatch).not.toHaveBeenCalled();
    expect((await run("crear_tanda_anuncios", { ...ORDER, permitir_repetidos: true }, publish)).ok).toBe(true);
    // Se miran las últimas 24 horas.
    expect(ext.findBatch.mock.calls[0]).toEqual([KENKU.id, expect.anything(), "2026-12-29T15:00:00.000Z"]);
  });

  it("avisa de un enlace a otra página y de un tope que no aplica", async () => {
    const { publish } = setup({ plan: planFor({ copy: { link_url: "https://aurela.pe/x" }, capIgnored: true }) });
    const out = await run("crear_tanda_anuncios", ORDER, publish);
    expect(out.data.avisos.join(" ")).toMatch(/daily_spend_cap.*aurela\.pe.*kenku\.pe/);
  });

  it("en una ABO por partes dice cuánto suman los presupuestos", async () => {
    const partNames = [1, 2, 3, 4].map((n) => `Videos dic · Parte ${n}`);
    const abo = await run("crear_tanda_anuncios", { ...ORDER, daily_budget: 35 }, setup({ plan: planFor({ partNames, dailyBudget: 35 }) }).publish);
    expect(abo.data.avisos).toEqual(["Son 4 conjuntos con 35 al día cada uno: 140 al día en total si se activan todos."]);
    const base = planFor({ partNames });
    const cbo = await run("crear_tanda_anuncios", ORDER, setup({ plan: { ...base, adset: { ...base.adset, campaignBudget: true } } }).publish);
    expect(cbo.data.avisos).toEqual([]);
  });

  it("dice cuánto va a tardar al ritmo seguro", () => {
    expect(publishMinutes(1)).toBe(1);
    expect(publishMinutes(200)).toBe(73);
  });
});

describe("estado y reintento", () => {
  const until = "2026-12-30T15:30:00.000Z";
  it("cuenta por estado y trae los ids creados, los errores y cuándo sigue", async () => {
    const entries = [
      entry({ status: "running", next_retry_at: until, wait_kind: "hold", wait_reason: "Meta frenó la creación" }, [
        { status: "done", ad_id: "AD1" }, { status: "processing", media_type: "image" }, { status: "uploading" }, { status: "pending" }, { status: "failed", error: "Texto rechazado" },
      ]),
    ];
    const { publish } = setup({ entries });
    const out = await run("estado_tanda_anuncios", { batch_group_id: GROUP }, publish);
    expect(out.data).toMatchObject({
      batch_group_id: GROUP, en_marcha: true, se_puede_reintentar: false,
      archivos: { total: 5, pendientes: 1, subiendo: 1, en_meta_sin_anuncio: 1, creados_en_pausa: 1, fallidos: 1 },
    });
    const [tanda] = out.data.tandas;
    expect(tanda).toMatchObject({ job_id: JOB, estado: "en_marcha", conjunto: { adset_id: "NEWSET", estado_en_meta: null }, espera: { motivo: "Meta frenó la creación", next_retry_at: until } });
    expect(tanda.archivos.map((a: any) => [a.estado, a.ad_id, a.error, a.next_retry_at])).toEqual([
      ["creado_en_pausa", "AD1", null, null], ["en_meta_sin_anuncio", null, null, until], ["subiendo", null, null, until], ["pendiente", null, null, until], ["fallido", null, "Texto rechazado", null],
    ]);
  });

  it("dice cómo está ahora en Meta, por si alguien ya lo encendió; con la cuenta frenada no pregunta", async () => {
    const { publish } = setup({ entries: [entry({}, [{ status: "done", ad_id: "AD1" }, { status: "cancelled" }])] });
    const out = await run("estado_tanda_anuncios", { job_id: JOB, store_id: KENKU.name }, publish);
    expect(out.data.archivos).toMatchObject({ creados_en_pausa: 1, cancelados: 1, pendientes: 0 });
    expect(out.data.tandas[0].conjunto.estado_en_meta).toBe("ACTIVE");
    expect(out.data.tandas[0].archivos[0]).toMatchObject({ estado: "creado_en_pausa", estado_en_meta: "PAUSED" });
    const held = setup({ entries: [entry({ status: "running", next_retry_at: until, wait_kind: "hold", wait_reason: "x" }, [{ status: "done", ad_id: "AD1" }, { status: "pending" }])] });
    await run("estado_tanda_anuncios", { batch_group_id: GROUP }, held.publish);
    expect(held.ext.meta.live).not.toHaveBeenCalled();
  });

  it("cancela lo pendiente; los fallidos solo si se pide; lo creado se queda", async () => {
    const items = [{ status: "done", ad_id: "AD1" }, { status: "processing", locked_until: "2026-12-30T15:01:00.000Z" }, { status: "pending" }, { status: "failed", error: "x" }] as Partial<PublishItem>[];
    const { publish, ext } = setup({ entries: [entry({ status: "running" }, items)] });
    const out = await run("cancelar_tanda_anuncios", { batch_group_id: GROUP }, publish);
    expect(ext.cancel.mock.calls[0]![1]).toBe(false);
    expect(out.data).toMatchObject({ cancelados: 2, ya_creados_que_no_se_tocan: 1, fallidos_que_quedan: 1 });
    expect(out.data.avisos.join(" ")).toMatch(/1 archivo se estaba creando.*solo_pendientes/);
    expect((await run("cancelar_tanda_anuncios", { batch_group_id: GROUP, solo_pendientes: false }, publish)).data).toMatchObject({ cancelados: 3, fallidos_que_quedan: 0 });
    const none = setup({ entries: [entry({ status: "cancelled" }, [{ status: "cancelled" }])] });
    expect((await run("cancelar_tanda_anuncios", { job_id: JOB }, none.publish)).data).toMatchObject({ cancelados: 0, ya_estaban_cancelados: 1, avisos: ["No había nada pendiente: no cambió nada."] });
  });

  it("reintenta solo las tandas con fallidos y no toca lo creado", async () => {
    const other = "33333333-3333-4333-8333-333333333333";
    const { publish, ext } = setup({ entries: [entry({}, [{ status: "done", ad_id: "AD1" }]), entry({ id: other, part: 2 }, [{ status: "done", ad_id: "AD2" }, { status: "failed", error: "x" }])] });
    const out = await run("reintentar_tanda_fallidos", { batch_group_id: GROUP }, publish);
    expect(ext.retry.mock.calls).toEqual([[other]]);
    expect(out.data).toMatchObject({ job_ids: [other], archivos_reabiertos: 2, ya_creados_que_no_se_tocan: 2 });
  });

  it("sin fallidos, o sin decir qué lote, lo dice", async () => {
    const { publish, ext } = setup({ entries: [entry({}, [{ status: "done" }])] });
    expect(await run("reintentar_tanda_fallidos", { job_id: JOB }, publish)).toMatchObject({ ok: false, code: "nada_que_reintentar" });
    expect(await run("estado_tanda_anuncios", {}, publish)).toMatchObject({ ok: false, code: "faltan_datos" });
    expect(ext.retry).not.toHaveBeenCalled();
  });
});

describe("la base y el MOM dicen lo mismo", () => {
  const mom = read("docs/mom/master-pedidos-v1.md");
  it("la 0395 suma el permiso a los tokens y a los códigos de OAuth", () => {
    const sql = read("db/migrations/0395_agent_anuncios_publicar.sql");
    expect(sql.match(/'anuncios\.publicar'/g)).toHaveLength(2);
    expect(read("db/apply.sql")).toContain("0395_agent_anuncios_publicar.sql");
    expect(read("db/apply.sql")).toContain("0394_meta_publish_lotes.sql");
  });

  it("§42.17 nombra las cinco herramientas, el permiso y que nada se activa con él", () => {
    const start = mom.indexOf("### 42.17");
    const section = mom.slice(start, mom.indexOf("\n### 42.18"));
    expect(start).toBeGreaterThan(0);
    for (const word of [...TOOLS, "anuncios.publicar", "stores.manage", "en pausa", "Ads Manager", "batch_group_id", "0395"]) expect(section).toContain(word);
  });
});
