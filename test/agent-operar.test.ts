// El agente de IA opera anuncios que gastan (MOM §42.18, owner 30-12-2026; 0396)
// y cancela lo que falta de una tanda (§17.9; 0397): quién puede, el tope, el
// registro, y que nada se haga dos veces ni fuera de la cuenta de la tienda.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AGENT_SCOPES, OPERATE_SCOPE, type AgentContext, type AgentScope } from "@/lib/agent-auth";
import { DEFAULT_DAILY_BUDGET_CAP, capsFromRow, dailyBudgetCap, overCap, parseCapInput, toMinor } from "@/lib/agent-budget-cap";
import { OAUTH_DEFAULT_SCOPES } from "@/lib/agent-oauth";
import { STATUS_CHUNK, createAgentOperate, type AgentOperateExternal, type MetaAuditRow } from "@/lib/agent-operate";
import { AGENT_TOOLS, agentToolDescriptor, agentToolsFor, type AgentToolDeps } from "@/lib/agent-tools";
import { handleMcpMessage, type McpDeps } from "@/lib/mcp-server";
import { copyCampaignPaused, readAdSetWithAds, readOperateAccount, readTargets, writeStatus, type OperateLevel, type OperateTarget } from "@/lib/meta-ads-operate";
import type { MetaFail } from "@/lib/meta-ads-publish";
import { createAccountPacer } from "@/lib/meta-pacing";
import { publishJobView, type PublishItem, type PublishJob } from "@/lib/meta-publish-job";
import { cancelPublishItems, listPublishGroup, type PublishGroupEntry } from "@/lib/meta-publish-store";
import type { Permission } from "@/lib/permissions";
import { memoryDb } from "./helpers/agent-actions-db";
import { memoryPacing } from "./helpers/meta-pacing-store";
import { publishDb } from "./helpers/publish-db";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const KENKU = { id: "00000000-0000-4000-8000-000000000001", name: "Kenku Peru" };
const AURELA = { id: "00000000-0000-4000-8000-000000000002", name: "Aurela" };
const GROUP = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "123456";
const START = Date.parse("2026-12-30T15:00:00Z");
const PUBLISH_TOOLS = ["listar_recursos_publicador", "crear_tanda_anuncios", "estado_tanda_anuncios", "reintentar_tanda_fallidos", "cancelar_tanda_anuncios"];
const OPERATE_TOOLS = ["activar_tanda_anuncios", "cambiar_estado_meta", "actualizar_presupuesto_meta", "duplicar_campana_meta"];

const ctxWith = (scopes: AgentScope[], over: Partial<AgentContext> = {}): AgentContext => ({
  tokenId: "tok-1", orgId: "org-1", userId: "user-1", label: "Grok Bot", scopes: new Set(scopes), stores: [KENKU], ...over,
});
const ctx = ctxWith(["anuncios.operar"]);

type Obj = OperateTarget;
const obj = (level: OperateLevel, id: string, over: Partial<Obj> = {}): Obj => ({
  id, level, name: `${level} ${id}`, accountId: ACCOUNT, status: "PAUSED", effectiveStatus: "PAUSED", dailyMinor: null, lifetime: false, campaign: null, adsetId: null, ...over,
});

/** Meta en memoria: campañas, conjuntos y anuncios que se encienden, se copian y cuestan. */
function fakeMeta(objects: Obj[]) {
  const all = new Map(objects.map((o) => [o.id, o]));
  const state = {
    all,
    writes: [] as string[],
    /** El siguiente fallo por id al cambiar el estado. */
    statusFail: new Map<string, MetaFail>(),
    /** Meta lo hizo, pero la respuesta se cayó. */
    lostReply: false,
    budgetFail: null as MetaFail | null,
    copyFail: null as MetaFail | null,
    renameFail: null as MetaFail | null,
    copyStatus: "PAUSED",
    sources: new Map<string, string>(),
    account: { currency: "PEN" as string | null, minDailyMinor: 500 as number | null },
  };
  const get = (level: OperateLevel, id: string) => {
    const o = all.get(id);
    return o && o.level === level ? { ok: true as const, target: { ...o } } : { ok: false as const, error: "Unsupported get request.", code: 100 };
  };
  let seq = 0;
  const lost: MetaFail = { ok: false, error: "Meta tardó demasiado en responder.", transient: true };
  const meta: AgentOperateExternal["meta"] = {
    permissions: async () => ({ ok: true, granted: [], canPublish: true, missingPage: [] }),
    account: async () => ({ ok: true, account: { ...state.account } }),
    targets: async (_t, _a, level, ids) => new Map(ids.map((id) => [id, get(level, id)] as const)),
    adset: async (_t, _a, id) => {
      const set = get("adset", id);
      if (!set.ok) return set;
      return { ok: true, adset: set.target, ads: new Map([...all.values()].filter((o) => o.adsetId === id && o.status !== "ARCHIVED" && o.status !== "DELETED").map((o) => [o.id, { ...o }])) };
    },
    setStatus: async (_t, _a, ids, status) => {
      state.writes.push(`${status}:${ids.join(",")}`);
      return new Map(
        ids.map((id) => {
          const fail = state.statusFail.get(id);
          if (fail) return [id, fail] as const;
          Object.assign(all.get(id)!, { status, effectiveStatus: status });
          return [id, state.lostReply ? lost : { ok: true as const }] as const;
        }),
      );
    },
    setBudget: async (_t, _a, id, dailyMinor) => {
      state.writes.push(`presupuesto:${id}:${dailyMinor}`);
      if (state.budgetFail) return state.budgetFail;
      all.get(id)!.dailyMinor = dailyMinor;
      return state.lostReply ? lost : { ok: true };
    },
    campaigns: async () => ({ ok: true, campaigns: [...all.values()].filter((o) => o.level === "campaign").map((o) => ({ id: o.id, name: o.name, sourceId: state.sources.get(o.id) ?? null, createdAt: null })) }),
    copyCampaign: async (_t, _a, id) => {
      state.writes.push(`copia:${id}`);
      if (state.copyFail) return state.copyFail;
      const base = all.get(id)!;
      const copy = obj("campaign", `77700${++seq}`, { name: `${base.name} - Copy`, status: state.copyStatus, dailyMinor: base.dailyMinor });
      all.set(copy.id, copy);
      state.sources.set(copy.id, id);
      return state.lostReply ? lost : { ok: true, campaignId: copy.id };
    },
    renameCampaign: async (_t, _a, id, input) => {
      state.writes.push(`nombre:${id}:${input.name}:${input.dailyMinor ?? "-"}`);
      if (state.renameFail && input.dailyMinor) return state.renameFail;
      Object.assign(all.get(id)!, { name: input.name, ...(input.dailyMinor ? { dailyMinor: input.dailyMinor } : {}) });
      return { ok: true };
    },
    adsetCount: async () => ({ ok: true, count: 0 }),
  };
  return { meta, state };
}

function entry(jobOver: Partial<PublishJob>, items: Partial<PublishItem>[]): PublishGroupEntry {
  const job = {
    id: JOB, store_id: KENKU.id, batch_group_id: GROUP, part: 1, parts: 1, account_id: ACCOUNT, campaign_id: "9000001", campaign_name: "Testeo", drive_folder_name: "Dic", adset_name: "Videos dic",
    daily_spend_cap: null, daily_budget: 35, new_adset_id: "8000001", status: "done", error: null, warning: null, next_retry_at: null, wait_kind: null, wait_reason: null,
    agent_token_id: "tok-1", created_at: new Date(START).toISOString(), ...jobOver,
  } as PublishJob;
  const rows = items.map((i, n) => ({ id: `${job.id}-i${n}`, position: n + 1, file_name: `f${n + 1}.mp4`, file_size: 10, media_type: "video", ad_name: `f${n + 1}`, status: "done", ad_id: null, error: null, next_check_at: null, locked_until: null, uploaded_at: null, next_start: null, ...i }) as PublishItem);
  return { job, items: rows, view: publishJobView(job, rows) };
}

function setup(objects: Obj[] = [], over: { perms?: Permission[]; entries?: PublishGroupEntry[]; auditDown?: boolean; token?: boolean } = {}) {
  const { meta, state } = fakeMeta(objects);
  const clock = { t: START };
  const pacing = memoryPacing();
  const audit: MetaAuditRow[] = [];
  /** Cuántas filas del registro había al empezar cada escritura en Meta. */
  const ext: AgentOperateExternal = {
    admin: memoryDb().client,
    now: () => new Date(clock.t),
    permissions: async () => new Set(over.perms ?? (["stores.manage"] as Permission[])),
    creds: vi.fn(async () => (over.token === false ? null : { token: "SECRETO", accounts: [{ id: ACCOUNT, name: "Kenku 9" }] })),
    group: async (_ref, storeIds) => (over.entries ?? []).filter((e) => storeIds.includes(e.job.store_id)),
    meta,
    pacer: createAccountPacer(pacing, { now: () => clock.t }),
    audit: {
      open: vi.fn(async (rows) => {
        if (over.auditDown) throw new Error("sin base");
        audit.push(...rows.map((r: MetaAuditRow) => ({ ...r })));
      }),
      close: vi.fn(async (rows) => {
        for (const r of rows) Object.assign(audit.find((a) => a.id === r.id)!, r);
      }),
    },
    newId: (() => {
      let n = 0;
      return () => `audit-${++n}`;
    })(),
    sleep: async (ms) => {
      clock.t += ms;
    },
  };
  return { ext, meta, state, clock, pacing, audit, operate: createAgentOperate(ext) };
}

type Out = { ok: boolean; code?: string; message?: string; data?: any };
type World = ReturnType<typeof setup>;
const run = (name: string, args: Record<string, unknown>, w: World, who = ctx): Promise<Out> => {
  const tool = AGENT_TOOLS.find((t) => t.name === name)!;
  return tool.run(who, tool.input.parse(args), { operate: w.operate } as unknown as AgentToolDeps) as Promise<Out>;
};
const inputOf = (name: string) => AGENT_TOOLS.find((t) => t.name === name)!.input;

const STATUS = { ad_account_id: `act_${ACCOUNT}`, tipo: "ad", ids: ["7000001"], estado: "ACTIVE" };
const BUDGET = { ad_account_id: ACCOUNT, tipo: "adset", id: "8000001", daily_budget: 35 };
const DUPLICATE = { ad_account_id: ACCOUNT, template_campaign_id: "9000001", new_campaign_name: "CBO enero" };

describe("quién ve y quién puede", () => {
  const names = (...scopes: AgentScope[]) => agentToolsFor(new Set(scopes)).map((t) => t.name);

  it("el permiso va aparte: publicar no opera y operar no publica", () => {
    expect(names("anuncios.publicar")).toEqual(PUBLISH_TOOLS);
    expect(names("anuncios.operar")).toEqual(OPERATE_TOOLS);
    const rest = (Object.keys(AGENT_SCOPES) as AgentScope[]).filter((s) => s !== "anuncios.publicar" && s !== "anuncios.operar");
    expect(names(...rest).filter((n) => [...PUBLISH_TOOLS, ...OPERATE_TOOLS].includes(n))).toEqual([]);
    expect(AGENT_SCOPES[OPERATE_SCOPE]).toEqual({ label: "Activar, pausar, duplicar campañas y ajustar presupuestos en Meta Ads", write: true });
    expect(OAUTH_DEFAULT_SCOPES).not.toContain(OPERATE_SCOPE);
  });

  it("por MCP, sin el permiso la herramienta no sale en la lista ni se puede llamar", async () => {
    const w = setup([obj("ad", "7000001")]);
    const deps = {
      admin: memoryDb().client, now: new Date(START), clock: () => 0, operate: w.operate, rateLimited: async () => false, record: vi.fn(async () => {}),
      kapsoKey: async () => null, transcript: async () => [], conversationByPhone: async () => null,
    } as unknown as McpDeps;
    const ask = (who: AgentContext, method: string, params: object) => handleMcpMessage(who, { jsonrpc: "2.0", id: 1, method, params }, deps);
    const calls: [string, object][] = [
      ["activar_tanda_anuncios", { batch_group_id: GROUP }], ["cambiar_estado_meta", STATUS], ["actualizar_presupuesto_meta", BUDGET], ["duplicar_campana_meta", DUPLICATE],
    ];
    for (const who of [ctxWith(["pedidos.leer", "anuncios.leer", "anuncios.presupuesto"]), ctxWith(["anuncios.publicar"])]) {
      const listed = JSON.stringify((await ask(who, "tools/list", {}))?.result);
      for (const [name, args] of calls) {
        expect(listed).not.toContain(`"name":"${name}"`);
        expect((await ask(who, "tools/call", { name, arguments: args }))?.error?.message, name).toContain("no permitida para este token");
      }
    }
    expect(w.state.writes).toEqual([]);
    const ok = await ask(ctx, "tools/call", { name: "cambiar_estado_meta", arguments: STATUS });
    expect(JSON.stringify(ok?.result)).toContain("ACTIVE");
    expect(w.state.writes).toEqual(["ACTIVE:7000001"]);
  });

  it("quien conectó el agente tiene que administrar tiendas, y la cuenta y la tienda tienen que ser suyas", async () => {
    const noPerm = setup([obj("ad", "7000001")], { perms: [], entries: [entry({}, [{ ad_id: "7000001" }])] });
    for (const [name, args] of [["activar_tanda_anuncios", { batch_group_id: GROUP }], ["cambiar_estado_meta", STATUS], ["actualizar_presupuesto_meta", BUDGET], ["duplicar_campana_meta", DUPLICATE]] as const) {
      expect(await run(name, args, noPerm), name).toMatchObject({ ok: false, code: "sin_permiso" });
    }
    expect(noPerm.ext.creds).not.toHaveBeenCalled();

    const w = setup([obj("ad", "7000001")], { entries: [entry({ store_id: AURELA.id }, [{ ad_id: "7000001" }])] });
    expect(await run("cambiar_estado_meta", { ...STATUS, store_id: AURELA.id }, w)).toMatchObject({ ok: false, code: "tienda_desconocida" });
    expect(await run("cambiar_estado_meta", { ...STATUS, ad_account_id: "999999" }, w)).toMatchObject({ ok: false, code: "cuenta_desconocida" });
    expect(await run("activar_tanda_anuncios", { batch_group_id: GROUP }, w)).toMatchObject({ ok: false, code: "lote_desconocido" });
    // La tanda es de Kenku y se pidió como de Aurela: tampoco.
    const two = setup([obj("ad", "7000001")], { entries: [entry({}, [{ ad_id: "7000001" }])] });
    expect(await run("activar_tanda_anuncios", { batch_group_id: GROUP, store_id: AURELA.id }, two, ctxWith(["anuncios.operar"], { stores: [KENKU, AURELA] }))).toMatchObject({ ok: false, code: "lote_desconocido" });
    expect([...w.state.writes, ...two.state.writes]).toEqual([]);
  });

  it("los esquemas no dejan pasar otra cosa", () => {
    const status = inputOf("cambiar_estado_meta");
    expect(status.safeParse(STATUS).success).toBe(true);
    const many = (n: number) => Array.from({ length: n }, (_, i) => String(7000000 + i));
    expect(status.safeParse({ ...STATUS, ids: many(50) }).success).toBe(true);
    for (const bad of [
      { estado: "DELETED" }, { estado: "ARCHIVED" }, { estado: "active" }, { ids: [] }, { ids: many(51) }, { ids: ["7000001/../me"] }, { ids: ["act_7000001"] }, { ids: [7000001] }, { tipo: "account" }, { presupuesto: 1 },
    ]) expect(status.safeParse({ ...STATUS, ...bad }).success, JSON.stringify(bad)).toBe(false);
    for (const bad of [{ daily_budget: 0 }, { daily_budget: -5 }, { daily_budget: "35" }, { daily_budget: 100_001 }, { tipo: "ad" }, { lifetime_budget: 5 }]) {
      expect(inputOf("actualizar_presupuesto_meta").safeParse({ ...BUDGET, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [{ status: "ACTIVE" }, { deep_copy: true }, { new_campaign_name: " " }]) expect(inputOf("duplicar_campana_meta").safeParse({ ...DUPLICATE, ...bad }).success, JSON.stringify(bad)).toBe(false);
    // La unidad del presupuesto está escrita, igual en todas.
    for (const name of ["crear_tanda_anuncios", "actualizar_presupuesto_meta", "duplicar_campana_meta"]) {
      const schema = agentToolDescriptor(AGENT_TOOLS.find((t) => t.name === name)!).inputSchema as any;
      expect(schema.properties.daily_budget.description, name).toContain("no en centavos: 35 es S/ 35.00");
    }
    // Lo que tiene un valor de fábrica no es obligatorio para el agente.
    expect((agentToolDescriptor(AGENT_TOOLS.find((t) => t.name === "activar_tanda_anuncios")!).inputSchema as any).required ?? []).toEqual([]);
  });
});

describe("cambiar_estado_meta", () => {
  it("por cada id dice cómo estaba, cómo quedó y su error; uno malo no detiene a los demás", async () => {
    const w = setup([
      obj("ad", "7000001"), obj("ad", "7000002", { status: "ACTIVE", effectiveStatus: "ACTIVE" }), obj("ad", "7000003", { accountId: "555555" }), obj("ad", "7000004", { status: "ARCHIVED" }), obj("ad", "7000005"),
      obj("campaign", "9000001"),
    ]);
    w.state.statusFail.set("7000005", { ok: false, error: "El anuncio tiene un error de política", code: 100 });
    const out = await run("cambiar_estado_meta", { ...STATUS, ids: ["7000001", "7000002", "7000003", "7000004", "7000005", "9000001", "7000001"] }, w);
    expect(out.data.resumen).toEqual({ cambiados: 1, ya_estaban_asi: 1, errores: 4 });
    expect(out.data.resultados.map((r: any) => [r.id, r.antes, r.despues, r.cambiado, r.error && r.error.slice(0, 24)])).toEqual([
      ["7000001", "PAUSED", "ACTIVE", true, null],
      ["7000002", "ACTIVE", "ACTIVE", false, null],
      ["7000003", null, null, false, "No es de esa cuenta publi"],
      ["7000004", "ARCHIVED", "ARCHIVED", false, "Está archivado o elimina"],
      ["7000005", "PAUSED", "PAUSED", false, "El anuncio tiene un erro"],
      ["9000001", null, null, false, "Meta no devolvió ese anu"],
    ].map((r) => [...r.slice(0, 4), r[4] && String(r[4]).slice(0, 24)]));
    // A Meta solo llegó lo que había que cambiar, una vez.
    expect(w.state.writes).toEqual(["ACTIVE:7000001,7000005"]);
    expect(w.audit.map((a) => [a.resource_id, a.ok, a.before_json, a.after_json, a.error_text])).toEqual([
      ["7000001", true, { estado: "PAUSED", entrega: "PAUSED" }, { estado: "ACTIVE", entrega: "ACTIVE" }, null],
      ["7000005", false, { estado: "PAUSED", entrega: "PAUSED" }, { estado: "PAUSED", entrega: "PAUSED" }, "El anuncio tiene un error de política"],
    ]);
    expect(w.audit[0]).toMatchObject({ token_id: "tok-1", actor: "user-1", store_id: KENKU.id, tool_name: "cambiar_estado_meta", ad_account_id: ACCOUNT, resource_type: "ad" });
    expect(JSON.stringify([out, w.audit])).not.toContain("SECRETO");
  });

  it("sin registro no se toca Meta", async () => {
    const w = setup([obj("ad", "7000001"), obj("adset", "8000001", { dailyMinor: 2000, campaign: { id: "9000001", name: "c", status: "ACTIVE", dailyMinor: null, lifetime: false } }), obj("campaign", "9000001")], { auditDown: true });
    for (const [name, args] of [["cambiar_estado_meta", STATUS], ["actualizar_presupuesto_meta", BUDGET], ["duplicar_campana_meta", DUPLICATE]] as const) {
      expect(await run(name, args, w), name).toMatchObject({ ok: false, code: "registro_no_disponible" });
    }
    expect(w.state.writes).toEqual([]);
  });

  it("si la respuesta de Meta se cae, vale lo que dice al volver a leer; si no se puede leer, no lo da por hecho", async () => {
    const w = setup([obj("ad", "7000001")]);
    w.state.lostReply = true;
    expect((await run("cambiar_estado_meta", STATUS, w)).data.resultados[0]).toMatchObject({ despues: "ACTIVE", cambiado: true, error: null });

    const blind = setup([obj("ad", "7000001")]);
    blind.state.lostReply = true;
    const targets = blind.meta.targets;
    let reads = 0;
    blind.meta.targets = async (...a) => (++reads > 1 ? new Map([["7000001", { ok: false as const, error: "caído", transient: true }]]) : targets(...a));
    expect((await run("cambiar_estado_meta", STATUS, blind)).data.resultados[0]).toMatchObject({ despues: null, cambiado: false, error: expect.stringContaining("no confirmó") });
    expect(blind.audit[0]!.ok).toBeNull();
  });

  it("si Meta frenó la cuenta no enciende nada, pero pausar sí se intenta", async () => {
    const w = setup([obj("ad", "7000001"), obj("ad", "7000002", { status: "ACTIVE", effectiveStatus: "ACTIVE" })]);
    w.pacing.seed(ACCOUNT, { pausedUntil: START + 3600_000, pauseKind: "hold", pauseReason: "Meta frenó la cuenta." });
    expect(await run("cambiar_estado_meta", STATUS, w)).toMatchObject({ ok: false, code: "cuenta_en_espera", message: expect.stringContaining("2026-12-30T16:00:00.000Z") });
    expect(w.state.writes).toEqual([]);
    const pause = await run("cambiar_estado_meta", { ...STATUS, ids: ["7000002"], estado: "PAUSED" }, w);
    expect(pause.data.resumen).toMatchObject({ cambiados: 1 });
  });

  it("espera el turno si otro proceso está escribiendo en la cuenta, y lo suelta al terminar", async () => {
    const w = setup([obj("ad", "7000001")]);
    w.pacing.seed(ACCOUNT, { lockHolder: "otro", lockUntil: START + 4_000 });
    expect((await run("cambiar_estado_meta", STATUS, w)).ok).toBe(true);
    expect(w.clock.t).toBeGreaterThanOrEqual(START + 4_000);
    expect(w.pacing.rows.get(ACCOUNT)!.lockHolder).toBeNull();
    // Encender no es crear: no gasta la ventana de creaciones.
    expect(w.pacing.rows.get(ACCOUNT)!.recent).toEqual([]);
  });

  it("si Meta frena al escribir, la cuenta queda en espera para todos", async () => {
    const w = setup([obj("ad", "7000001")]);
    w.state.statusFail.set("7000001", { ok: false, error: "Límite de llamadas", code: 17, transient: true });
    await run("cambiar_estado_meta", STATUS, w);
    expect(w.pacing.rows.get(ACCOUNT)!.pausedUntil).toBeGreaterThan(START);
  });

  it("al encender una campaña cara lo dice", async () => {
    const w = setup([obj("campaign", "9000001", { dailyMinor: 250_000 })]);
    const out = await run("cambiar_estado_meta", { ...STATUS, tipo: "campaign", ids: ["9000001"] }, w);
    expect(out.data.avisos.join(" ")).toMatch(/gastan todos sus conjuntos.*S\/ 2,500\.00 al día, más que el tope de este agente \(S\/ 1,000\.00\)/);
  });
});

describe("actualizar_presupuesto_meta", () => {
  const abo = (over: Partial<Obj> = {}) => obj("adset", "8000001", { dailyMinor: 2000, campaign: { id: "9000001", name: "Testeo", status: "ACTIVE", dailyMinor: null, lifetime: false }, ...over });

  it("35 son S/ 35.00: a Meta van 3500 centavos, y quedan el antes y el después en el registro", async () => {
    const w = setup([abo()]);
    const out = await run("actualizar_presupuesto_meta", BUDGET, w);
    expect(out.data).toMatchObject({ antes: 20, despues: 35, moneda: "PEN", cambiado: true });
    expect(w.state.writes).toEqual(["presupuesto:8000001:3500"]);
    expect(w.audit).toMatchObject([{ tool_name: "actualizar_presupuesto_meta", resource_type: "adset", resource_id: "8000001", ok: true, before_json: { presupuesto_diario: 20, moneda: "PEN" }, after_json: { presupuesto_diario: 35, moneda: "PEN" } }]);
    // Otra vez lo mismo: ni escribe ni registra.
    expect((await run("actualizar_presupuesto_meta", BUDGET, w)).data).toMatchObject({ cambiado: false, antes: 35, despues: 35 });
    expect(w.state.writes).toHaveLength(1);
    expect(w.audit).toHaveLength(1);
  });

  it("no cruza CBO con ABO", async () => {
    const cbo = setup([abo({ dailyMinor: null, campaign: { id: "9000001", name: "Escala", status: "ACTIVE", dailyMinor: 30_000, lifetime: false } }), obj("campaign", "9000001", { dailyMinor: 30_000 }), obj("campaign", "9000002")]);
    expect(await run("actualizar_presupuesto_meta", BUDGET, cbo)).toMatchObject({ ok: false, code: "campana_cbo", message: expect.stringContaining("9000001") });
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, tipo: "campaign", id: "9000002" }, cbo)).toMatchObject({ ok: false, code: "campana_abo" });
    expect((await run("actualizar_presupuesto_meta", { ...BUDGET, tipo: "campaign", id: "9000001", daily_budget: 350 }, cbo)).data).toMatchObject({ antes: 300, despues: 350 });
    expect(cbo.state.writes).toEqual(["presupuesto:9000001:35000"]);
  });

  it("ni menos que el mínimo de la cuenta ni más que el tope del token", async () => {
    const w = setup([abo()]);
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, daily_budget: 4.99 }, w)).toMatchObject({ ok: false, code: "menor_al_minimo", message: expect.stringContaining("S/ 5.00") });
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, daily_budget: 1000.01 }, w)).toMatchObject({ ok: false, code: "supera_tope", message: expect.stringContaining("S/ 1,000.00") });
    expect((await run("actualizar_presupuesto_meta", { ...BUDGET, daily_budget: 1000 }, w)).ok).toBe(true);
    const low = ctxWith(["anuncios.operar"], { budgetCaps: { PEN: 50, USD: null } });
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, daily_budget: 51 }, w, low)).toMatchObject({ ok: false, code: "supera_tope", message: expect.stringContaining("S/ 50.00") });
    w.state.account.currency = "USD";
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, daily_budget: 301 }, w)).toMatchObject({ ok: false, code: "supera_tope", message: expect.stringContaining("US$ 300.00") });
    w.state.account.currency = "CLP";
    expect(await run("actualizar_presupuesto_meta", BUDGET, w)).toMatchObject({ ok: false, code: "moneda_no_soportada" });
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, daily_budget: 35.005 }, w)).toMatchObject({ ok: false, code: "monto_invalido" });
    expect(w.state.writes).toEqual(["presupuesto:8000001:100000"]);
  });

  it("un presupuesto total, otro elemento de otra cuenta o uno archivado no se tocan", async () => {
    const w = setup([abo({ lifetime: true, dailyMinor: null }), abo({ id: "8000002", accountId: "555555" }), abo({ id: "8000003", status: "DELETED" })]);
    expect(await run("actualizar_presupuesto_meta", BUDGET, w)).toMatchObject({ ok: false, code: "presupuesto_total" });
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, id: "8000002" }, w)).toMatchObject({ ok: false, code: "no_encontrado" });
    expect(await run("actualizar_presupuesto_meta", { ...BUDGET, id: "8000003" }, w)).toMatchObject({ ok: false, code: "archivado" });
    expect(w.state.writes).toEqual([]);
  });

  it("el «4 veces por hora» de Meta es de ese conjunto: no frena la cuenta", async () => {
    const w = setup([abo()]);
    w.state.budgetFail = { ok: false, error: "too many times", code: 613, subcode: 1487632, transient: true };
    expect(await run("actualizar_presupuesto_meta", BUDGET, w)).toMatchObject({ ok: false, code: "muy_seguido" });
    expect(w.pacing.rows.get(ACCOUNT)!.pausedUntil ?? 0).toBeLessThanOrEqual(START);
    expect(w.audit[0]).toMatchObject({ ok: false, after_json: { presupuesto_diario: 20 } });
  });
});

describe("activar_tanda_anuncios", () => {
  const ads = (n: number, set: string, from = 0) => Array.from({ length: n }, (_, i) => obj("ad", String(7000001 + from + i), { adsetId: set }));
  const set = (id: string, over: Partial<Obj> = {}) => obj("adset", id, { dailyMinor: 3500, campaign: { id: "9000001", name: "Testeo", status: "ACTIVE", dailyMinor: null, lifetime: false }, ...over });

  it("enciende los anuncios y después el conjunto; repetirlo no hace nada", async () => {
    const w = setup([set("8000001"), ...ads(3, "8000001")], { entries: [entry({}, [{ ad_id: "7000001" }, { ad_id: "7000002" }, { ad_id: "7000003" }, { status: "failed", error: "x" }])] });
    const out = await run("activar_tanda_anuncios", { batch_group_id: GROUP }, w);
    expect(w.state.writes).toEqual(["ACTIVE:7000001,7000002,7000003", "ACTIVE:8000001"]);
    expect(out.data).toMatchObject({ resumen: { activados: 4, omitidos: 0, errores: 0, faltan: 0 }, completo: true, campaign_id: "9000001" });
    expect(out.data.avisos).toEqual(["Presupuesto diario de lo encendido: S/ 35.00 en total."]);
    expect(w.audit.map((a) => [a.resource_type, a.ok])).toEqual([["ad", true], ["ad", true], ["ad", true], ["adset", true]]);

    const again = await run("activar_tanda_anuncios", { job_id: JOB }, w);
    expect(again.data.resumen).toEqual({ activados: 0, omitidos: 4, errores: 0, faltan: 0 });
    expect(w.state.writes).toHaveLength(2);
  });

  it("solo los anuncios si se pide; avisa de una campaña en pausa y de lo que aún sube", async () => {
    const paused = set("8000001", { campaign: { id: "9000001", name: "Testeo", status: "PAUSED", dailyMinor: null, lifetime: false } });
    const w = setup([paused, ...ads(1, "8000001")], { entries: [entry({ status: "running" }, [{ ad_id: "7000001" }, { status: "pending" }])] });
    const only = await run("activar_tanda_anuncios", { batch_group_id: GROUP, activar_conjuntos: false }, w);
    expect(w.state.writes).toEqual(["ACTIVE:7000001"]);
    expect(only.data.avisos.join(" ")).toMatch(/Quedan 1 archivos subiendo.*conjuntos no se tocaron/);
    const all = await run("activar_tanda_anuncios", { batch_group_id: GROUP }, w);
    expect(all.data.avisos.join(" ")).toContain("La campaña «Testeo» (9000001) no está activa");
  });

  it("omite lo rechazado y lo borrado; sin ningún anuncio activo el conjunto no se enciende", async () => {
    const w = setup([set("8000001"), obj("ad", "7000001", { adsetId: "8000001", effectiveStatus: "DISAPPROVED" }), obj("ad", "7000002", { adsetId: "8000001", status: "DELETED" })], {
      entries: [entry({}, [{ ad_id: "7000001" }, { ad_id: "7000002" }])],
    });
    const out = await run("activar_tanda_anuncios", { batch_group_id: GROUP }, w);
    expect(out.data.omitidos.map((o: any) => o.motivo)).toEqual([expect.stringContaining("rechazó"), expect.stringContaining("Ya no está"), expect.stringContaining("Ninguno de sus anuncios")]);
    expect(w.state.writes).toEqual([]);
  });

  it("un lote grande que no cabe en una llamada dice cuánto falta y sigue en la siguiente", async () => {
    const jobs = ["8000001", "8000002", "8000003", "8000004"];
    const world = jobs.flatMap((id, n) => [set(id), ...ads(50, id, n * 50)]);
    const entries = jobs.map((id, n) => entry({ id: `${JOB.slice(0, -1)}${n}`, part: n + 1, parts: 4, new_adset_id: id }, Array.from({ length: 50 }, (_, i) => ({ ad_id: String(7000001 + n * 50 + i) }))));
    const w = setup(world, { entries });
    const write = w.meta.setStatus;
    w.meta.setStatus = async (...a) => {
      w.clock.t += 4_000;
      expect(a[2].length).toBeLessThanOrEqual(STATUS_CHUNK);
      return write(...a);
    };
    const first = await run("activar_tanda_anuncios", { batch_group_id: GROUP }, w);
    expect(first.data.resumen.faltan).toBeGreaterThan(0);
    expect(first.data).toMatchObject({ completo: false, siguiente: expect.stringContaining("Vuelve a llamar") });
    expect(w.clock.t - START).toBeLessThan(45_000);
    let calls = 1;
    for (; calls < 6; calls++) if ((await run("activar_tanda_anuncios", { batch_group_id: GROUP }, w)).data.completo) break;
    expect([...w.state.all.values()].every((o) => o.status === "ACTIVE")).toBe(true);
    // Cada elemento se encendió una sola vez.
    const touched = w.state.writes.flatMap((x) => x.split(":")[1]!.split(","));
    expect(new Set(touched).size).toBe(touched.length);
    expect(touched).toHaveLength(204);
  });

  it("sin nada creado todavía, lo dice", async () => {
    expect(await run("activar_tanda_anuncios", { batch_group_id: GROUP }, setup([], { entries: [entry({ new_adset_id: null, status: "pending" }, [{ status: "pending" }])] }))).toMatchObject({ ok: false, code: "nada_que_activar" });
  });
});

describe("duplicar_campana_meta", () => {
  const cbo = obj("campaign", "9000001", { name: "CBO base", status: "ACTIVE", effectiveStatus: "ACTIVE", dailyMinor: 30_000 });

  it("copia en pausa, le pone nombre y presupuesto, y devuelve el id para crear_tanda_anuncios", async () => {
    const w = setup([cbo]);
    const out = await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 200 }, w);
    expect(out.data).toMatchObject({ campaign_id: "777001", nombre: "CBO enero", estado: "PAUSED", presupuesto: "CBO", presupuesto_diario: 200, ya_existia: false, avisos: [] });
    expect(w.state.writes).toEqual(["copia:9000001", "nombre:777001:CBO enero:20000"]);
    expect(w.audit).toMatchObject([{ resource_id: "9000001", ok: true, after_json: { campaign_id: "777001", estado: "PAUSED", presupuesto_diario: 200 } }]);
    // La copia cuenta como creación para el ritmo de la cuenta.
    expect(w.pacing.rows.get(ACCOUNT)!.recent).toHaveLength(1);
    // Pedirla otra vez no crea otra.
    expect((await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 200 }, w)).data).toMatchObject({ campaign_id: "777001", ya_existia: true });
    expect(w.state.writes).toHaveLength(2);
  });

  it("el presupuesto es obligatorio en una CBO, prohibido en una ABO y pasa por el mínimo y el tope", async () => {
    const w = setup([cbo, obj("campaign", "9000002", { name: "ABO base" })]);
    expect(await run("duplicar_campana_meta", DUPLICATE, w)).toMatchObject({ ok: false, code: "falta_presupuesto" });
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 1500 }, w)).toMatchObject({ ok: false, code: "supera_tope" });
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 1 }, w)).toMatchObject({ ok: false, code: "menor_al_minimo" });
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, template_campaign_id: "9000002", daily_budget: 50 }, w)).toMatchObject({ ok: false, code: "campana_abo" });
    expect(w.state.writes).toEqual([]);
    expect((await run("duplicar_campana_meta", { ...DUPLICATE, template_campaign_id: "9000002" }, w)).data).toMatchObject({ presupuesto: "ABO", presupuesto_diario: null });
  });

  it("un nombre que ya usa otra campaña, una base de otra cuenta o con presupuesto total se rechazan", async () => {
    const w = setup([cbo, obj("campaign", "9000003", { name: "cbo  enero".replace("  ", " ") }), obj("campaign", "9000004", { accountId: "555555" }), obj("campaign", "9000005", { lifetime: true })]);
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 50 }, w)).toMatchObject({ ok: false, code: "nombre_repetido" });
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, template_campaign_id: "9000004" }, w)).toMatchObject({ ok: false, code: "no_encontrado" });
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, template_campaign_id: "9000005" }, w)).toMatchObject({ ok: false, code: "presupuesto_total" });
    expect(w.state.writes).toEqual([]);
  });

  it("si la respuesta se cae, busca la copia; si no aparece, lo dice y no crea otra", async () => {
    const w = setup([cbo]);
    w.state.lostReply = true;
    expect((await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 50 }, w)).data).toMatchObject({ campaign_id: "777001", nombre: "CBO enero" });
    expect(w.state.writes.filter((x) => x.startsWith("copia"))).toHaveLength(1);

    const none = setup([cbo]);
    none.state.copyFail = { ok: false, error: "Meta tardó demasiado en responder.", transient: true };
    expect(await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 50 }, none)).toMatchObject({ ok: false, code: "incierto" });
    expect(none.audit[0]!.ok).toBeNull();
  });

  it("si Meta la dejara encendida, Kapta la pausa; si rechaza el presupuesto, lo avisa", async () => {
    const w = setup([cbo]);
    w.state.copyStatus = "ACTIVE";
    w.state.renameFail = { ok: false, error: "Presupuesto muy bajo", code: 100 };
    const out = await run("duplicar_campana_meta", { ...DUPLICATE, daily_budget: 50 }, w);
    expect(out.data).toMatchObject({ estado: "PAUSED", nombre: "CBO enero", presupuesto_diario: 300 });
    expect(out.data.avisos.join(" ")).toMatch(/no aceptó el presupuesto de S\/ 50\.00.*Kapta la pausó/);
  });
});

describe("el tope de presupuesto", () => {
  it("de fábrica S/ 1,000 y US$ 300; el del token manda; un valor raro vuelve al de fábrica", () => {
    expect(DEFAULT_DAILY_BUDGET_CAP).toEqual({ PEN: 1000, USD: 300 });
    expect(dailyBudgetCap(undefined, "PEN")).toBe(1000);
    expect(dailyBudgetCap(capsFromRow({ max_daily_budget_pen: "250.50", max_daily_budget_usd: null }), "PEN")).toBe(250.5);
    for (const bad of [0, -1, Number.NaN, 100_001, "x"]) expect(dailyBudgetCap(capsFromRow({ max_daily_budget_usd: bad }), "USD")).toBe(300);
    expect(overCap(100_000, "PEN", {})).toBeNull();
    expect(overCap(100_001, "PEN", {})).toMatchObject({ code: "supera_tope" });
    expect([toMinor(35), toMinor(35.1), toMinor(0.29), toMinor(35.005), toMinor(0)]).toEqual([3500, 3510, 29, null, null]);
  });

  it("en la pantalla: vacío es el de fábrica, y no acepta basura", () => {
    expect(parseCapInput("")).toEqual({ ok: true, value: null });
    expect(parseCapInput(" 1,500 ")).toEqual({ ok: true, value: 1500 });
    for (const bad of ["0", "-5", "1e3", "100001", "10.005", "S/ 10", "NaN"]) expect(parseCapInput(bad).ok, bad).toBe(false);
  });
});

describe("el cliente de Meta", () => {
  const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body }) as unknown as Response;
  const sub = (code: number, body: unknown, usage?: string) => ({ code, headers: usage ? [{ name: "X-Business-Use-Case-Usage", value: usage }] : [], body: JSON.stringify(body) });

  it("lee y cambia en una sola petición; el token no va en la URL y cada id tiene su resultado", async () => {
    const seen: { url: string; form: URLSearchParams }[] = [];
    const answers = [
      reply([sub(200, { id: "7000001", account_id: "123456", name: "A", status: "PAUSED", effective_status: "PAUSED", adset_id: "8000001" }), sub(400, { error: { message: "Unsupported get request", code: 100 } }), null]),
      reply([sub(200, { success: true }), sub(400, { error: { message: "No se puede", code: 200 } })]),
    ];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), form: init.body as URLSearchParams });
      return answers[seen.length - 1]!;
    }) as unknown as typeof fetch;
    const got = await readTargets("SECRETO", "ad", ["7000001", "7000002", "7000003"], { fetchImpl });
    expect(got.get("7000001")).toMatchObject({ ok: true, target: { accountId: "123456", status: "PAUSED", adsetId: "8000001" } });
    expect(got.get("7000002")).toMatchObject({ ok: false, code: 100 });
    expect(got.get("7000003")).toMatchObject({ ok: false, transient: true });
    const wrote = await writeStatus("SECRETO", ["7000001", "7000002"], "PAUSED", { fetchImpl });
    expect([...wrote.values()].map((r) => r.ok)).toEqual([true, false]);
    const batch = JSON.parse(seen[1]!.form.get("batch")!);
    expect(batch).toEqual([{ method: "POST", relative_url: "7000001", body: "status=PAUSED" }, { method: "POST", relative_url: "7000002", body: "status=PAUSED" }]);
    expect(seen).toHaveLength(2);
    expect(seen.map((s) => s.url).join(" ")).not.toContain("SECRETO");
  });

  it("no escribe otro estado aunque se lo pidan por código", async () => {
    const fetchImpl = vi.fn();
    await expect(writeStatus("T", ["1"], "DELETED" as never, { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("anota el uso que Meta reporta en cada parte de la petición", async () => {
    const usage = JSON.stringify({ "123456": [{ type: "ads_management", call_count: 81, total_cputime: 1, total_time: 1, estimated_time_to_regain_access: 0 }] });
    const onUsage = vi.fn();
    await writeStatus("T", ["7000001"], "ACTIVE", { fetchImpl: (async () => reply([sub(200, { success: true }, usage)])) as unknown as typeof fetch, onUsage });
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ pct: 81 }));
  });

  it("copia sin anuncios y en pausa", async () => {
    let form = new URLSearchParams();
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      form = init.body as URLSearchParams;
      return reply({ copied_campaign_id: "777" });
    }) as unknown as typeof fetch;
    expect(await copyCampaignPaused("T", "9000001", { fetchImpl })).toEqual({ ok: true, campaignId: "777" });
    expect([form.get("deep_copy"), form.get("status_option")]).toEqual(["false", "PAUSED"]);
  });

  it("un presupuesto en 0 es «no lo lleva este nivel»; sin el mínimo de la cuenta, sigue con la moneda", async () => {
    const asSet = { id: "8000001", account_id: "123456", name: "S", status: "PAUSED", daily_budget: "0", campaign: { id: "9", name: "C", status: "ACTIVE", daily_budget: "30000" }, ads: { data: [{ id: "7", name: "a", status: "PAUSED", adset_id: "8000001" }] } };
    const res = await readAdSetWithAds("T", "8000001", { fetchImpl: (async () => reply(asSet)) as unknown as typeof fetch });
    expect(res).toMatchObject({ ok: true, adset: { dailyMinor: null, campaign: { dailyMinor: 30_000 } } });
    expect(res.ok && res.ads.get("7")?.status).toBe("PAUSED");
    let n = 0;
    const fallback = (async () => (++n === 1 ? reply({ error: { message: "campo", code: 100 } }, 400) : reply({ currency: "PEN" }))) as unknown as typeof fetch;
    expect(await readOperateAccount("T", "123456", { fetchImpl: fallback })).toEqual({ ok: true, account: { currency: "PEN", minDailyMinor: null } });
  });
});

describe("cancelar lo que falta de una tanda", () => {
  const seed = (status: string, items: Record<string, unknown>[], job: Record<string, unknown> = {}) => {
    const db = publishDb();
    db.tables.meta_publish_jobs!.push({ id: JOB, store_id: KENKU.id, batch_group_id: GROUP, part: 1, parts: 1, status, next_retry_at: null, ...job });
    db.tables.meta_publish_items!.push(...items.map((i, n) => ({ id: `i${n}`, job_id: JOB, position: n + 1, next_check_at: null, file_size: 1, ...i })));
    return db;
  };
  const mixed = [{ status: "done", ad_id: "7000001" }, { status: "pending" }, { status: "uploading" }, { status: "processing" }, { status: "failed", error: "x" }];
  const cancel = async (db: ReturnType<typeof publishDb>, includeFailed = false) => cancelPublishItems(db.client, await listPublishGroup(db.client, GROUP, [KENKU.id]), includeFailed);

  it("cancela lo pendiente, deja lo creado y lo fallido; la segunda vez no hace nada", async () => {
    const db = seed("running", mixed);
    expect((await cancel(db)).map((r) => r.itemId)).toEqual(["i1", "i2", "i3"]);
    expect(db.tables.meta_publish_items!.map((i) => i.status)).toEqual(["done", "cancelled", "cancelled", "cancelled", "failed"]);
    expect(db.tables.meta_publish_jobs![0]!.status).toBe("cancelled");
    expect(await cancel(db)).toEqual([]);
    expect(await cancel(db, true)).toHaveLength(1);
    expect(db.tables.meta_publish_items![0]).toMatchObject({ status: "done", ad_id: "7000001" });
  });

  it("descartar los fallidos de una tanda terminada no la reescribe como cancelada", async () => {
    const db = seed("done", [{ status: "done", ad_id: "7000001" }, { status: "failed" }]);
    await cancel(db, true);
    expect(db.tables.meta_publish_jobs![0]!.status).toBe("done");
  });

  it("una cancelación que se cortó a medias se completa al repetirla", async () => {
    const db = seed("running", [{ status: "cancelled" }]);
    expect(await cancel(db)).toEqual([]);
    expect(db.tables.meta_publish_jobs![0]!.status).toBe("cancelled");
  });

  it("el cron solo toma tandas pendientes o en marcha: una cancelada no vuelve a salir", () => {
    expect(read("app/api/cron/meta-publish-step/route.ts")).toMatch(/\.in\("status", \["pending", "running"\]\)/);
  });
});

describe("quién da el permiso y qué dice la base", () => {
  it("solo quien administra tiendas lo otorga, por la pantalla y por OAuth, y nunca viene marcado", () => {
    const screen = read("app/dashboard/automatizaciones/conector/actions.ts");
    expect(screen.match(/hasOrgPermission\(orgId, "stores\.manage"\)/g)).toHaveLength(2);
    expect(read("app/oauth/authorize/actions.ts")).toContain('if (scopes.includes(OPERATE_SCOPE) && !(await hasOrgPermission(orgId, "stores.manage"))) return { error: OPERATE_GRANT_DENIED };');
    expect(read("app/oauth/authorize/page.tsx")).toContain("checked: key !== OPERATE_SCOPE && request.requestedScopes.includes(key)");
  });

  it("la 0396 no se lo da a nadie, y su registro no guarda el token ni se puede borrar", () => {
    const sql = read("db/migrations/0396_agent_anuncios_operar.sql");
    expect(sql.match(/'anuncios\.operar'/g)).toHaveLength(2);
    expect(sql).not.toMatch(/update public\.agent_(tokens|oauth)/i);
    expect(sql).toContain("grant select, insert, update on public.meta_agent_audit_log to service_role");
    expect(sql).toContain(`Null = el tope de fabrica (${DEFAULT_DAILY_BUDGET_CAP.PEN})`);
    for (const file of ["0396_agent_anuncios_operar.sql", "0397_meta_publish_cancelar.sql"]) expect(read("db/apply.sql")).toContain(file);
  });

  it("nada fuera de este módulo enciende: solo él escribe el estado en Meta", () => {
    for (const path of ["lib/meta-ads-publish.ts", "lib/meta-publish-job.ts", "lib/meta-publish-server.ts", "lib/agent-publish.ts", "lib/agent-publish-server.ts"]) {
      expect(read(path), path).not.toMatch(/writeStatus|setStatus/);
    }
    expect(read("lib/meta-ads-operate.ts")).not.toMatch(/status=(DELETED|ARCHIVED)|deep_copy: true/);
  });

  it("el MOM §42.18 nombra las herramientas, el permiso, el tope y el registro", () => {
    const mom = read("docs/mom/master-pedidos-v1.md");
    const start = mom.indexOf("### 42.18");
    const section = mom.slice(start, mom.indexOf("\n## 43"));
    expect(start).toBeGreaterThan(0);
    for (const word of [...OPERATE_TOOLS, "anuncios.operar", "Administrar tiendas", "S/ 1,000", "US$ 300", "meta_agent_audit_log", "DELETED", "0396"]) expect(section).toContain(word);
    const deploy = read("DEPLOY.md");
    for (const word of ["0396", "0397", "meta_agent_audit_log", "cancelar_tanda_anuncios"]) expect(deploy).toContain(word);
  });
});
