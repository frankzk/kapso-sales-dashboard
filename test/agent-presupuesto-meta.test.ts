// El agente de IA sube y baja el presupuesto de Meta (MOM §42.15, owner
// 27-12-2026; 0391): las reglas, el cliente de Meta, los dos pasos con sus
// frenos, las herramientas y lo que dicen el MOM y la base.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AGENT_SCOPES, type AgentContext, type AgentScope } from "@/lib/agent-auth";
import { AGENT_ACTION_LABEL, DEFAULT_AGENT_SETTINGS, parseAgentSettings, type AgentMode } from "@/lib/agent-actions";
import {
  AGENT_BUDGET_CAP_DEFAULT,
  AGENT_BUDGET_CAP_MAX,
  AGENT_BUDGET_DAYS,
  AGENT_BUDGET_GAP_MS,
  AGENT_BUDGET_MAX_PCT,
  budgetBounds,
  budgetChange,
  budgetText,
  campaignVerdict,
  chatWarning,
  routineBlock,
  routineDirection,
} from "@/lib/agent-budget";
import { createAgentBudget, type AgentBudgetExternal } from "@/lib/agent-budget-flow";
import { AGENT_TOOLS, agentToolDescriptor, type AgentToolDeps } from "@/lib/agent-tools";
import { OAUTH_DEFAULT_SCOPES } from "@/lib/agent-oauth";
import { automationEventLabel, automationValueLabel } from "@/lib/automations-catalog";
import { listAccountBudgets, readBudgetTarget, writeDailyBudget, type BudgetTarget } from "@/lib/meta-ads-budget";
import type { Permission } from "@/lib/permissions";
import type { ProductCpaRow, ProductSignal, StoreProductCpa } from "@/lib/producto-cpa";
import { memoryDb, type Row } from "./helpers/agent-actions-db";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

const ORG = "00000000-0000-4000-8000-0000000000aa";
const KENKU = { id: "00000000-0000-4000-8000-000000000001", name: "Kenku Peru" };
const AURELA = { id: "00000000-0000-4000-8000-000000000002", name: "Aurela" };
const CREATOR = "00000000-0000-4000-8000-0000000000c1";
const NOW = new Date("2026-12-28T15:00:00Z");
const CAMPAIGN = "120200000000000001";
const ADSET = "120200000000000009";

const ctx: AgentContext = {
  tokenId: "tok-1",
  orgId: ORG,
  userId: CREATOR,
  label: "Grok",
  scopes: new Set<AgentScope>(["anuncios.leer", "anuncios.presupuesto"]),
  stores: [KENKU],
};

function product(signal: ProductSignal | null, over: { title?: string; campaignId?: string; raise?: string; ratio?: number } = {}): ProductCpaRow {
  const campaignId = over.campaignId ?? CAMPAIGN;
  return {
    title: over.title ?? "Nails Repairing",
    ratio: over.ratio ?? (signal === "escalar" ? 0.12 : signal === "reducir" ? 0.27 : 0.17),
    signal,
    byCampaign: [{ id: campaignId, name: "CBO Nails", campaignName: null, spend: 320.5, attributedOrders: 12, attributedCpa: 26.71, fatigue: null }],
    byAd: [],
    action:
      signal === "escalar"
        ? { kind: "subir", level: "campaña", id: over.raise ?? campaignId, name: "CBO Nails", text: "Sube el presupuesto de «CBO Nails»." }
        : signal === "reducir"
          ? { kind: "bajar", level: "anuncio", id: "ad-1", name: "Video 3", text: "Baja primero el anuncio «Video 3»." }
          : null,
  } as unknown as ProductCpaRow;
}
const cpaOf = (...rows: ProductCpaRow[]): StoreProductCpa =>
  ({ storeId: KENKU.id, currency: "PEN", window: { from: "2026-12-25", to: "2026-12-27" }, rows }) as unknown as StoreProductCpa;

function target(over: Partial<BudgetTarget> = {}): BudgetTarget {
  return { id: CAMPAIGN, level: "campana", name: "CBO Nails", status: "ACTIVE", accountId: "111", campaignId: CAMPAIGN, campaignName: "CBO Nails", dailyMinor: 10_000, lifetime: false, ...over };
}

function setup(over: {
  mode?: AgentMode;
  cap?: number;
  perms?: Permission[];
  target?: Partial<BudgetTarget>;
  cpa?: StoreProductCpa | null | "falla";
  currency?: string;
  canPublish?: boolean;
  write?: AgentBudgetExternal["meta"]["write"];
  actions?: Row[];
  insertError?: { code: string; message: string };
} = {}) {
  const db = memoryDb(
    { agent_action_settings: [{ org_id: ORG, budget_mode: over.mode ?? "activo", budget_daily_cap: over.cap ?? 10 }], agent_actions: over.actions ?? [] },
    { insertError: over.insertError },
  );
  // Meta: el presupuesto de verdad, que solo cambia si alguien lo escribe.
  const live = target(over.target);
  const clock = { now: NOW };
  const write = vi.fn(
    over.write ??
      (async (_token: string, _id: string, dailyMinor: number) => {
        live.dailyMinor = dailyMinor;
        return { ok: true as const };
      }),
  );
  const cpa = vi.fn(async () => {
    if (over.cpa === "falla") throw new Error("sin base");
    return over.cpa === undefined ? cpaOf(product("escalar")) : over.cpa;
  });
  const ext: AgentBudgetExternal = {
    admin: db.client,
    now: () => clock.now,
    permissions: async () => new Set(over.perms ?? (["stores.manage"] as Permission[])),
    creds: async (storeId) => (storeId === KENKU.id ? { token: "t", accounts: [{ id: "111", name: "Kenku Per 9" }] } : null),
    meta: {
      permissions: async () => ({ ok: true, granted: [], canPublish: over.canPublish ?? true, missingPage: [] }),
      list: async () => ({ ok: true, budgets: [{ ...live }] }),
      read: async () => ({ ok: true, target: { ...live } }),
      currency: async () => ({ ok: true, currency: over.currency ?? "PEN" }),
      write,
    },
    cpa,
  };
  return { budget: createAgentBudget(ext), db, live, write, cpa, clock };
}
type Out = { ok: boolean; code?: string; data?: unknown };
const codeOf = (out: Out) => (out as { data: { codigo_confirmacion: string } }).data.codigo_confirmacion;
const raise = (daily = 120, origin: "chat" | "rutina" = "chat") => ({ id: CAMPAIGN, level: "campana" as const, daily, origin });
const done = (over: Row = {}): Row => ({
  id: "prev", org_id: ORG, action: "presupuesto", status: "hecha", target_id: CAMPAIGN, created_at: "2026-12-28T10:00:00.000Z",
  details: { antes_minor: 8_000, despues_minor: 10_000, antes: 80, despues: 100 }, ...over,
});

describe("las reglas", () => {
  it("hasta 20 % para arriba o para abajo", () => {
    expect(AGENT_BUDGET_MAX_PCT).toBe(20);
    expect(budgetBounds(10_000)).toEqual({ min: 8_000, max: 12_000 });
    expect(budgetChange(10_000, 120, "PEN")).toEqual({ ok: true, nextMinor: 12_000, pct: 20, direction: "subir" });
    expect(budgetChange(10_000, 80, "PEN")).toEqual({ ok: true, nextMinor: 8_000, pct: -20, direction: "bajar" });
    expect(budgetChange(10_000, 120.01, "PEN")).toMatchObject({ ok: false, code: "pasa_del_tope", message: expect.stringContaining("entre S/ 80.00 y S/ 120.00") });
    expect(budgetChange(10_000, 79.99, "PEN")).toMatchObject({ ok: false, code: "pasa_del_tope" });
  });

  it("el mismo monto, cero o más de dos decimales no son un cambio", () => {
    expect(budgetChange(10_000, 100, "PEN")).toMatchObject({ ok: false, code: "mismo_presupuesto" });
    expect(budgetChange(10_000, 0, "PEN")).toMatchObject({ ok: false, code: "monto_invalido" });
    expect(budgetChange(10_000, 110.005, "PEN")).toMatchObject({ ok: false, code: "monto_invalido" });
    expect(budgetChange(10_000, 110.1, "PEN")).toMatchObject({ ok: true, nextMinor: 11_010 });
  });

  it("deshacer vuelve al monto de antes aunque pase del 20 %, y solo a ese", () => {
    expect(budgetChange(8_000, 100, "PEN", 10_000)).toMatchObject({ ok: true, nextMinor: 10_000, pct: 25 });
    expect(budgetChange(8_000, 101, "PEN", 10_000)).toMatchObject({ ok: false, code: "pasa_del_tope" });
  });

  it("por su cuenta: sube la que el panel dice en «Escalar» y baja en «Reducir»; nada más", () => {
    const v = (...rows: ProductCpaRow[]) => campaignVerdict(cpaOf(...rows), CAMPAIGN);
    expect(routineDirection(v(product("escalar")))).toBe("subir");
    expect(routineDirection(v(product("reducir")))).toBe("bajar");
    expect(routineDirection(v(product("mantener")))).toBeNull();
    expect(routineDirection(v(product(null)))).toBeNull();
    // El producto está en «Escalar», pero el panel dice que suba otra campaña.
    expect(routineBlock("subir", v(product("escalar", { raise: "otra" })))).toContain("otra campaña");
    // Dos productos que no coinciden: ninguna decisión.
    expect(routineBlock("subir", v(product("escalar"), product("reducir", { title: "Thyroid" })))).toContain("no dan una sola decisión");
    // Una campaña sin producto confirmado.
    expect(routineBlock("bajar", campaignVerdict(cpaOf(product("reducir", { campaignId: "otra" })), CAMPAIGN))).toContain("no tiene un producto confirmado");
    expect(routineBlock("bajar", v(product("escalar")))).toContain("«Escalar»");
    expect(routineBlock("subir", v(product("escalar")))).toBeNull();
  });

  it("en el chat manda la persona, con el aviso si va en contra", () => {
    const v = (signal: ProductSignal) => campaignVerdict(cpaOf(product(signal)), CAMPAIGN);
    expect(chatWarning("subir", v("escalar"))).toBeNull();
    expect(chatWarning("bajar", v("reducir"))).toBeNull();
    expect(chatWarning("bajar", v("mantener"))).toBeNull();
    expect(chatWarning("subir", v("reducir"))).toContain("«Reducir»");
    expect(chatWarning("bajar", v("escalar"))).toContain("en contra");
    expect(chatWarning("subir", campaignVerdict(null, CAMPAIGN))).toContain("no tiene una decisión");
  });

  it("los valores de fábrica, también sin la 0391", () => {
    expect(DEFAULT_AGENT_SETTINGS).toMatchObject({ budgetMode: "simulacion", budgetDailyCap: 10 });
    expect(parseAgentSettings({ whatsapp_mode: "activo" })).toMatchObject({ whatsappMode: "activo", budgetMode: "simulacion", budgetDailyCap: 10 });
    expect(parseAgentSettings({ budget_mode: "activo", budget_daily_cap: 999 })).toMatchObject({ budgetMode: "activo", budgetDailyCap: 10 });
    // El mismo periodo que el resumen diario del gasto.
    expect(read("lib/ads-digest-server.ts")).toContain(`export const ADS_DIGEST_DAYS = ${AGENT_BUDGET_DAYS};`);
  });
});

describe("Meta", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("lista el presupuesto de la campaña o, si lo llevan los conjuntos, el de cada uno activo", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request) =>
      json({
        data: [
          { id: "1", name: "CBO", effective_status: "ACTIVE", daily_budget: "9900", adsets: { data: [{ id: "11", name: "x", effective_status: "ACTIVE" }] } },
          {
            id: "2", name: "ABO", effective_status: "ACTIVE",
            adsets: { data: [{ id: "21", name: "A", effective_status: "ACTIVE", daily_budget: "5000" }, { id: "22", name: "B", effective_status: "PAUSED", daily_budget: "5000" }] },
          },
          { id: "3", name: "Total", effective_status: "ACTIVE", daily_budget: "0", lifetime_budget: "50000" },
        ],
      }),
    );
    const out = await listAccountBudgets("tok", "act_111", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toMatchObject({
      ok: true,
      budgets: [
        { id: "1", level: "campana", dailyMinor: 9900, accountId: "111", campaignId: "1" },
        { id: "21", level: "conjunto", dailyMinor: 5000, campaignId: "2", campaignName: "ABO" },
      ],
    });
    expect(out.ok && out.budgets).toHaveLength(2);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain("/act_111/campaigns");
  });

  it("lee un conjunto con su campaña y su cuenta, y escribe solo el presupuesto diario en centavos", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return init?.method === "POST"
        ? json({ success: true })
        : json({ id: ADSET, name: "Set", account_id: "111", effective_status: "ACTIVE", daily_budget: "5000", campaign: { id: CAMPAIGN, name: "ABO" } });
    }) as unknown as typeof fetch;
    expect(await readBudgetTarget("tok", ADSET, "conjunto", { fetchImpl })).toMatchObject({
      ok: true, target: { id: ADSET, accountId: "111", campaignId: CAMPAIGN, dailyMinor: 5000, lifetime: false },
    });
    expect(await writeDailyBudget("tok", ADSET, 6000, { fetchImpl })).toEqual({ ok: true });
    expect(calls[1]!.url).toMatch(new RegExp(`/${ADSET}$`));
    expect(Object.fromEntries(calls[1]!.init!.body as URLSearchParams)).toEqual({ daily_budget: "6000", access_token: "tok" });
  });
});

describe("los dos pasos", () => {
  it("la vista previa no cambia nada; con el código, lo cambia en Meta y lo vuelve a leer", async () => {
    const { budget, db, live, write } = setup();
    const preview = await budget.preview(ctx, KENKU, raise());
    expect(preview).toMatchObject({
      ok: true,
      storeId: KENKU.id,
      orderId: null,
      data: { accion: "presupuesto", paso: "vista_previa", cuenta: "Kenku Per 9", cambio: "subir de S/ 100.00 a S/ 120.00 al día (+20 %)", decision: "Escalar" },
    });
    expect((preview as { data: Row }).data.aviso).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    expect(db.tables.agent_actions![0]).toMatchObject({ action: "presupuesto", order_id: null, target_id: CAMPAIGN, status: "prevista", acting_user: CREATOR });

    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: true, data: { estado: "hecha", nota: expect.stringContaining("vuelto a leer") } });
    expect(write).toHaveBeenCalledExactlyOnceWith("t", CAMPAIGN, 12_000);
    expect(live.dailyMinor).toBe(12_000);
    expect(db.tables.agent_actions![0]).toMatchObject({ status: "hecha", mode: "activo", details: { antes: 100, despues: 120, pct: 20, decision: "escalar", verificado: true } });
    // El código sirve una sola vez.
    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: false, code: "codigo_usado" });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("Simulación: lo de rutina se registra sin tocar Meta; lo aprobado en el chat sí se hace", async () => {
    const auto = setup({ mode: "simulacion" });
    const preview = await auto.budget.preview(ctx, KENKU, raise(115, "rutina"));
    expect(await auto.budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: true, data: { estado: "simulada" } });
    expect(auto.write).not.toHaveBeenCalled();
    expect(auto.db.tables.agent_actions![0]).toMatchObject({ status: "simulada", mode: "simulacion" });

    const chat = setup({ mode: "simulacion" });
    const approved = await chat.budget.preview(ctx, KENKU, raise(115));
    expect(await chat.budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(approved))).toMatchObject({ ok: true, data: { estado: "hecha" } });
    expect(chat.write).toHaveBeenCalledTimes(1);
  });

  it("Apagado: ni la vista previa; y si se apaga en medio, no se cambia", async () => {
    const off = setup({ mode: "apagado" });
    expect(await off.budget.preview(ctx, KENKU, raise())).toMatchObject({ ok: false, code: "apagado" });
    const { budget, db, write } = setup();
    const preview = await budget.preview(ctx, KENKU, raise());
    db.tables.agent_action_settings![0]!.budget_mode = "apagado";
    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: false, code: "apagado" });
    expect(write).not.toHaveBeenCalled();
  });

  it("por su cuenta solo lo que recomienda el panel, también al confirmar", async () => {
    const keep = setup({ cpa: cpaOf(product("mantener")) });
    expect(await keep.budget.preview(ctx, KENKU, raise(110, "rutina"))).toMatchObject({ ok: false, code: "no_recomendado" });
    // Lo mismo, pedido en el chat, va con su aviso.
    expect(await keep.budget.preview(ctx, KENKU, raise(110))).toMatchObject({ ok: true, data: { aviso: expect.stringContaining("«Mantener»") } });

    const down = setup({ cpa: cpaOf(product("reducir")) });
    expect(await down.budget.preview(ctx, KENKU, raise(110, "rutina"))).toMatchObject({ ok: false, code: "no_recomendado" });
    expect(await down.budget.preview(ctx, KENKU, raise(85, "rutina"))).toMatchObject({ ok: true, data: { decision: "Reducir" } });

    const flips = setup();
    const preview = await flips.budget.preview(ctx, KENKU, raise(110, "rutina"));
    flips.cpa.mockResolvedValueOnce(cpaOf(product("reducir")));
    expect(await flips.budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: false, code: "no_recomendado" });
    expect(flips.write).not.toHaveBeenCalled();
  });

  it("sin el CPA: por su cuenta no; en el chat, avisando", async () => {
    const { budget } = setup({ cpa: "falla" });
    expect(await budget.preview(ctx, KENKU, raise(110, "rutina"))).toMatchObject({ ok: false, code: "sin_cpa" });
    expect(await budget.preview(ctx, KENKU, raise(110))).toMatchObject({ ok: true, data: { decision: null, aviso: expect.stringContaining("No se pudo leer") } });
  });

  it("si alguien lo cambió en Meta después de la vista previa, no se toca", async () => {
    const { budget, live, write, db } = setup();
    const preview = await budget.preview(ctx, KENKU, raise());
    live.dailyMinor = 30_000;
    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: false, code: "cambio_en_meta" });
    expect(write).not.toHaveBeenCalled();
    expect(db.tables.agent_actions![0]).toMatchObject({ status: "rechazada", error_code: "cambio_en_meta" });
  });
});

describe("los frenos", () => {
  it("un cambio por día en cada presupuesto; pasado el plazo, otra vez", async () => {
    const { budget, clock } = setup({ actions: [done()] });
    expect(await budget.preview(ctx, KENKU, raise(110))).toMatchObject({ ok: false, code: "una_vez_al_dia" });
    clock.now = new Date(Date.parse("2026-12-28T10:00:00Z") + AGENT_BUDGET_GAP_MS);
    expect(await budget.preview(ctx, KENKU, raise(110))).toMatchObject({ ok: true });
    // Lo simulado y lo rechazado no cuentan.
    const free = setup({ actions: [done({ status: "simulada" }), done({ id: "p2", status: "error" })] });
    expect(await free.budget.preview(ctx, KENKU, raise(110))).toMatchObject({ ok: true });
  });

  it("deshacer su último cambio, pedido en el chat, no espera ni topa en 20 %", async () => {
    // Lo bajó de 125 a 100: volver es +25 %.
    const { budget, write } = setup({ actions: [done({ details: { antes_minor: 12_500, despues_minor: 10_000 } })] });
    expect(await budget.preview(ctx, KENKU, raise(125, "rutina"))).toMatchObject({ ok: false });
    const preview = await budget.preview(ctx, KENKU, raise(125));
    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(preview))).toMatchObject({ ok: true, data: { estado: "hecha" } });
    expect(write).toHaveBeenCalledExactlyOnceWith("t", CAMPAIGN, 12_500);
    // Si una persona lo movió después, ya no es deshacer.
    const moved = setup({ target: { dailyMinor: 10_100 }, actions: [done({ details: { antes_minor: 12_500, despues_minor: 10_000 } })] });
    expect(await moved.budget.preview(ctx, KENKU, raise(125))).toMatchObject({ ok: false, code: "pasa_del_tope" });
  });

  it("dos códigos del mismo presupuesto no hacen dos cambios", async () => {
    const { budget, write } = setup();
    const a = await budget.preview(ctx, KENKU, raise(110));
    const b = await budget.preview(ctx, KENKU, raise(120));
    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(a))).toMatchObject({ ok: true });
    expect(await budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(b))).toMatchObject({ ok: false, code: "cambio_en_meta" });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("el tope del día de la organización", async () => {
    const { budget } = setup({ cap: 2, actions: [done({ target_id: "555555" }), done({ id: "p2", target_id: "666666" })] });
    expect(await budget.preview(ctx, KENKU, raise(110))).toMatchObject({ ok: false, code: "tope_diario" });
  });

  it("sin «Administrar tiendas» de quien lo conectó, ni ver ni cambiar", async () => {
    const { budget } = setup({ perms: ["master.edit"] });
    expect(await budget.list(ctx, KENKU)).toMatchObject({ ok: false, code: "sin_permiso" });
    expect(await budget.preview(ctx, KENKU, raise())).toMatchObject({ ok: false, code: "sin_permiso" });
  });

  it("lo que no se puede cambiar se dice", async () => {
    const codeFor = async (over: Parameters<typeof setup>[0]) => ((await setup(over).budget.preview(ctx, KENKU, raise())) as { code?: string }).code;
    expect(await codeFor({ canPublish: false })).toBe("token_sin_permiso");
    expect(await codeFor({ target: { accountId: "999" } })).toBe("no_encontrado");
    expect(await codeFor({ target: { lifetime: true, dailyMinor: null } })).toBe("presupuesto_total");
    expect(await codeFor({ target: { dailyMinor: null } })).toBe("sin_presupuesto_propio");
    expect(await codeFor({ target: { status: "PAUSED" } })).toBe("no_activo");
    expect(await codeFor({ currency: "CLP" })).toBe("moneda_no_soportada");
    expect(await setup().budget.preview(ctx, AURELA, raise())).toMatchObject({ ok: false, code: "sin_meta" });
  });

  it("sin la 0391 lo dice, y no toca Meta", async () => {
    const { budget, write } = setup({ insertError: { code: "PGRST204", message: "Could not find the 'target_id' column of 'agent_actions' in the schema cache" } });
    expect(await budget.preview(ctx, KENKU, raise())).toMatchObject({ ok: false, code: "migracion_pendiente", message: expect.stringContaining("0391") });
    expect(write).not.toHaveBeenCalled();
  });

  it("el código de otra campaña o de otra tienda no sirve", async () => {
    const { budget } = setup();
    const code = codeOf(await budget.preview(ctx, KENKU, raise()));
    expect(await budget.confirm(ctx, KENKU, ADSET, code)).toMatchObject({ ok: false, code: "codigo_invalido" });
    expect(await budget.confirm(ctx, AURELA, CAMPAIGN, code)).toMatchObject({ ok: false, code: "codigo_invalido" });
  });
});

describe("lo que contesta Meta", () => {
  const attempt = async (write: AgentBudgetExternal["meta"]["write"], after?: (live: BudgetTarget) => void) => {
    const s = setup({ write: write && (async (...args) => { after?.(s.live); return write(...args); }) });
    const out = await s.budget.confirm(ctx, KENKU, CAMPAIGN, codeOf(await s.budget.preview(ctx, KENKU, raise())));
    return { out, row: s.db.tables.agent_actions![0]!, write: s.write };
  };

  it("un rechazo: el presupuesto sigue igual y se dice por qué", async () => {
    const { out, row } = await attempt(async () => ({ ok: false, error: "El presupuesto es muy bajo (código 100)", code: 100, transient: false }));
    expect(out).toMatchObject({ ok: false, code: "meta_rechazo", message: expect.stringContaining("muy bajo") });
    expect(row).toMatchObject({ status: "error", error_code: "meta_rechazo" });
    const busy = await attempt(async () => ({ ok: false, error: "Demasiadas llamadas", code: 17, transient: true }));
    expect(busy.row).toMatchObject({ status: "error" });
  });

  it("sin respuesta: si al releer quedó cambiado, hecha; si no se sabe, incierta y no se repite", async () => {
    const timeout = async () => ({ ok: false as const, error: "Meta tardó demasiado en responder.", transient: true });
    const applied = await attempt(timeout, (live) => (live.dailyMinor = 12_000));
    expect(applied.out).toMatchObject({ ok: true, data: { estado: "hecha" } });
    const unknown = await attempt(timeout);
    expect(unknown.out).toMatchObject({ ok: false, code: "incierto", message: expect.stringContaining("NO lo reintentes") });
    expect(unknown.row).toMatchObject({ status: "incierta", error_code: "sin_confirmacion" });
    expect(unknown.write).toHaveBeenCalledTimes(1);
  });
});

describe("ver_presupuestos", () => {
  it("cada presupuesto con su decisión, hasta dónde puede quedar y qué puede hacer por su cuenta", async () => {
    const { budget } = setup({ actions: [done()] });
    expect(await budget.list(ctx, KENKU)).toMatchObject({
      ok: true,
      data: {
        tienda: "Kenku Peru",
        interruptor: "activo",
        cpa_por_producto: { del: "2026-12-25", al: "2026-12-27" },
        presupuestos: [
          {
            id: CAMPAIGN, nivel: "campana", cuenta: "Kenku Per 9", moneda: "PEN", presupuesto_diario: 100, puede_quedar_entre: [80, 120], decision: "Escalar", por_tu_cuenta_puedes: "subir",
            productos: [{ producto: "Nails Repairing", cpa_entre_ticket_pct: 12, decision: "Escalar", pedidos_atribuidos: 12, cpa_atribuido: 26.71 }],
            ultimo_cambio_del_agente: { estado: "hecha", de: 80, a: 100 },
          },
        ],
      },
    });
  });

  it("sin el CPA lista igual y lo avisa", async () => {
    const { budget } = setup({ cpa: "falla" });
    expect(await budget.list(ctx, KENKU)).toMatchObject({ ok: true, data: { cpa_por_producto: null, aviso: expect.any(String), presupuestos: [{ decision: null, por_tu_cuenta_puedes: "nada" }] } });
  });
});

describe("las herramientas", () => {
  const see = AGENT_TOOLS.find((t) => t.name === "ver_presupuestos")!;
  const change = AGENT_TOOLS.find((t) => t.name === "cambiar_presupuesto")!;
  const fake = () => ({
    list: vi.fn(async () => ({ ok: true as const, data: {} })),
    preview: vi.fn(async () => ({ ok: true as const, data: {} })),
    confirm: vi.fn(async () => ({ ok: true as const, data: {} })),
  });
  const deps = (budget?: AgentToolDeps["budget"]): AgentToolDeps => ({
    admin: memoryDb().client, now: NOW, kapsoKey: async () => null, transcript: async () => [], conversationByPhone: async () => null, budget,
  });

  it("cada una con su permiso; ver es de lectura y no viene marcada por OAuth", () => {
    expect([see.scope, change.scope]).toEqual(["anuncios.leer", "anuncios.presupuesto"]);
    expect([AGENT_SCOPES["anuncios.leer"].write, AGENT_SCOPES["anuncios.presupuesto"].write]).toEqual([false, true]);
    expect(agentToolDescriptor(change).annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });
    expect(OAUTH_DEFAULT_SCOPES).not.toContain("anuncios.leer");
  });

  it("sin código pide la vista previa; con él, confirma", async () => {
    const f = fake();
    await change.run(ctx, { id: CAMPAIGN, nivel: "campana", presupuesto_diario: 120, origen: "chat" }, deps(f));
    expect(f.preview).toHaveBeenCalledWith(ctx, KENKU, raise());
    await change.run(ctx, { id: CAMPAIGN, codigo: "abcdefghij" }, deps(f));
    expect(f.confirm).toHaveBeenCalledWith(ctx, KENKU, CAMPAIGN, "abcdefghij");
    expect(await change.run(ctx, { id: CAMPAIGN, presupuesto_diario: 120 }, deps(f))).toMatchObject({ ok: false, code: "faltan_datos" });
    await see.run(ctx, {}, deps(f));
    expect(f.list).toHaveBeenCalledWith(ctx, KENKU);
    expect(await see.run(ctx, { tienda: "Aurela" }, deps(f))).toMatchObject({ ok: false, code: "tienda_desconocida" });
    expect(await see.run(ctx, {}, deps())).toMatchObject({ ok: false, code: "no_disponible" });
  });

  it("el id son solo dígitos: va en la dirección de la API de Meta", () => {
    for (const id of ["me/permissions", "act_111", "120200000000000001/ads", ""]) expect(change.input.safeParse({ id, codigo: "abcdefghij" }).success).toBe(false);
    expect(change.input.safeParse({ id: CAMPAIGN, codigo: "abcdefghij" }).success).toBe(true);
    expect(change.input.safeParse({ id: CAMPAIGN, nivel: "anuncio" }).success).toBe(false);
  });
});

describe("la pantalla, la base y el MOM", () => {
  it("el historial de Automatizaciones lo dice en palabras", () => {
    expect(AGENT_ACTION_LABEL.presupuesto).toBe("Presupuesto de Meta");
    expect(automationEventLabel("agent_budget_mode")).toBe("Agente de IA · presupuesto de Meta");
    expect(automationValueLabel("agent_budget_cap", "10")).toBe("10 cambios al día");
    expect(budgetText(125_000, "PEN")).toBe("S/ 1,250.00");
  });

  it("la 0391 guarda los mismos números y está en la lista", () => {
    const sql = read("db/migrations/0391_agent_presupuesto_meta.sql");
    expect(sql).toContain("budget_mode text not null default 'simulacion'");
    expect(sql).toContain(`budget_daily_cap integer not null default ${AGENT_BUDGET_CAP_DEFAULT}`);
    expect(sql).toContain(`budget_daily_cap between 1 and ${AGENT_BUDGET_CAP_MAX}`);
    expect(sql.match(/'anuncios\.leer', 'anuncios\.presupuesto'\]::text\[\]/g)).toHaveLength(2);
    expect(read("db/apply.sql")).toContain("0391_agent_presupuesto_meta.sql");
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/agent_presupuesto_smoke.sql");
  });

  it("el MOM cita al owner y dice la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("### 42.15 El agente sube y baja el presupuesto de Meta (27-12-2026; 0391)");
    expect(mom).toContain("«lo que vamos a hacer es construirle la posibilidad de que un agente de Grok pueda subirlo y bajarlo»");
    expect(mom).toContain(`**Hasta ${AGENT_BUDGET_MAX_PCT} % por vez**`);
    expect(AGENT_BUDGET_GAP_MS).toBe(20 * 3600_000);
    expect(mom).toContain("**Un cambio por día en cada presupuesto** (20 horas");
    expect(mom).toContain(`**${AGENT_BUDGET_CAP_DEFAULT} cambios al día** de fábrica (hasta ${AGENT_BUDGET_CAP_MAX})`);
    expect(mom).toContain("**Por su cuenta solo hace lo que recomienda «CPA por producto»**");
  });
});
