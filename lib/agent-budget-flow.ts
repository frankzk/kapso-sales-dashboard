// El agente de IA sube o baja el presupuesto diario de Meta (MOM §42.16): lo que
// ve antes de decidir, la vista previa y la confirmación. Las reglas están en
// lib/agent-budget.ts; Meta y el CPA entran por `AgentBudgetExternal`, que
// conecta lib/agent-budget-server.ts.
//
// Al confirmar se vuelve a leer TODO de Meta y a pasar cada freno. Si Meta no
// contesta, se le pregunta cómo quedó; si ni así se sabe, la acción es
// «incierta» y no se repite sola.

import type { AgentContext, AgentStore } from "@/lib/agent-auth";
import type { AgentToolOutcome } from "@/lib/agent-tools";
import type { StoreProductCpa } from "@/lib/producto-cpa";
import type { BudgetLevel, BudgetTarget } from "@/lib/meta-ads-budget";
import type { MetaResult, MetaTokenPermissions } from "@/lib/meta-ads-publish";
import {
  AGENT_CODE_TTL_MS,
  AGENT_COUNTED_STATUSES,
  agentExecution,
  agentExecutionNote,
  dailyCapBlock,
  type AgentActionSettings,
  type AgentActionStatus,
  type AgentOrigin,
} from "@/lib/agent-actions";
import { generateConfirmationCode, hashConfirmationCode } from "@/lib/agent-action-codes";
import { ACTION_COLUMNS, CANT_READ, createActionCore, no, yes, type ActionCoreExternal, type ActionRow } from "@/lib/agent-actions-core";
import {
  AGENT_BUDGET_CURRENCIES,
  AGENT_BUDGET_GAP_MS,
  AGENT_BUDGET_LIST_MAX,
  AGENT_BUDGET_MIGRATION_MISSING,
  SIGNAL_LABEL,
  budgetBounds,
  budgetChange,
  budgetPct,
  budgetText,
  campaignVerdict,
  chatWarning,
  isBudgetMigrationMissing,
  routineBlock,
  routineDirection,
  type BudgetDirection,
  type CampaignVerdict,
} from "@/lib/agent-budget";

export interface AgentBudgetExternal extends ActionCoreExternal {
  /** El token de Meta de la tienda y sus cuentas; null si no tiene. */
  creds: (storeId: string) => Promise<{ token: string; accounts: { id: string; name: string }[] } | null>;
  meta: {
    permissions: (token: string) => Promise<MetaResult<MetaTokenPermissions>>;
    list: (token: string, accountId: string) => Promise<MetaResult<{ budgets: BudgetTarget[] }>>;
    read: (token: string, id: string, level: BudgetLevel) => Promise<MetaResult<{ target: BudgetTarget }>>;
    currency: (token: string, accountId: string) => Promise<MetaResult<{ currency: string | null }>>;
    write: (token: string, id: string, dailyMinor: number) => Promise<MetaResult<object>>;
  };
  /** «CPA por producto» de la tienda en los últimos días; null sin ventas ni gasto. Lanza si no se pudo leer. */
  cpa: (storeId: string) => Promise<StoreProductCpa | null>;
}

export interface BudgetChangeInput {
  id: string;
  level: BudgetLevel;
  /** El presupuesto diario nuevo, en la moneda de la cuenta. */
  daily: number;
  origin: AgentOrigin;
}

export interface AgentBudget {
  list: (ctx: AgentContext, store: AgentStore) => Promise<AgentToolOutcome>;
  preview: (ctx: AgentContext, store: AgentStore, input: BudgetChangeInput) => Promise<AgentToolOutcome>;
  confirm: (ctx: AgentContext, store: AgentStore, id: string, code: string) => Promise<AgentToolOutcome>;
}

type Problem = { code: string; message: string };

/** Meta contestó que no por exceso de llamadas: seguro que no cambió nada. */
const RATE_CODES = new Set([4, 17, 32, 341, 368, 613, 80000, 80004]);
/** Cuánto se mira atrás para deshacer el último cambio del agente. */
const UNDO_WINDOW_MS = 7 * 24 * 3600_000;

const NO_WRITE_TOKEN =
  "El token de Meta de esta tienda no tiene el permiso ads_management: con él Kapta solo puede leer. El dueño lo cambia en Ajustes › Meta Ads.";
const LEVEL_LABEL: Record<BudgetLevel, string> = { campana: "la campaña", conjunto: "el conjunto" };

const major = (minorAmount: number) => minorAmount / 100;
const pctText = (pct: number) => `${pct > 0 ? "+" : ""}${pct} %`;

function productsForAgent(v: CampaignVerdict) {
  return v.products.map((p) => ({
    producto: p.title,
    cpa_entre_ticket_pct: p.ratio == null ? null : Math.round(p.ratio * 1000) / 10,
    decision: p.signal ? SIGNAL_LABEL[p.signal] : null,
    gasto_de_la_campana: Math.round(p.spend * 100) / 100,
    pedidos_atribuidos: p.attributedOrders,
    cpa_atribuido: p.attributedCpa == null ? null : Math.round(p.attributedCpa * 100) / 100,
    que_sugiere_el_panel: p.action,
  }));
}

interface PriorChange {
  id: string;
  status: AgentActionStatus;
  created_at: string;
  target_id: string;
  details: Record<string, unknown> | null;
}

export function createAgentBudget(ext: AgentBudgetExternal): AgentBudget {
  const { admin } = ext;
  const { permissionBlock, loadSettings, countedToday, finish, insertAction, claim } = createActionCore(ext);
  const at = (store: AgentStore) => ({ storeId: store.id, orderId: null });

  /** Los cambios del agente que cuentan, del más nuevo al más viejo. */
  async function priorChanges(orgId: string, exceptId: string | null, targetId: string | null): Promise<PriorChange[] | Problem> {
    let query = admin
      .from("agent_actions")
      .select("id,status,created_at,target_id,details")
      .eq("org_id", orgId)
      .eq("action", "presupuesto")
      .in("status", [...AGENT_COUNTED_STATUSES])
      .gte("created_at", new Date(ext.now().getTime() - UNDO_WINDOW_MS).toISOString());
    if (targetId) query = query.eq("target_id", targetId);
    if (exceptId) query = query.neq("id", exceptId);
    const { data, error } = await query.limit(500);
    if (error) {
      return isBudgetMigrationMissing(error)
        ? { code: "migracion_pendiente", message: AGENT_BUDGET_MIGRATION_MISSING }
        : { code: "base_no_disponible", message: CANT_READ };
    }
    return ((data ?? []) as PriorChange[]).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  /** A cuánto volvería deshacer el último cambio del agente, si Meta sigue como él lo dejó. */
  function undoAmount(prior: PriorChange[], currentMinor: number): number | null {
    const last = prior[0];
    if (!last || last.status !== "hecha" || last.details?.despues_minor !== currentMinor) return null;
    return typeof last.details.antes_minor === "number" ? last.details.antes_minor : null;
  }

  function gapBlock(prior: PriorChange[]): Problem | null {
    const last = prior[0];
    if (!last || ext.now().getTime() - Date.parse(last.created_at) >= AGENT_BUDGET_GAP_MS) return null;
    const next = new Date(Date.parse(last.created_at) + AGENT_BUDGET_GAP_MS).toISOString();
    return {
      code: "una_vez_al_dia",
      message:
        last.status === "hecha"
          ? `El agente ya cambió este presupuesto hoy: un cambio por día para no reiniciar el aprendizaje de Meta. El próximo, desde ${next}.`
          : "El último cambio del agente en este presupuesto quedó sin confirmar. Que una persona lo revise en Meta antes de otro.",
    };
  }

  /** El presupuesto tal como está ahora en Meta, si es de esta tienda y se puede cambiar. */
  async function liveTarget(store: AgentStore, id: string, level: BudgetLevel): Promise<{ token: string; target: BudgetTarget; daily: number; currency: string; account: string } | Problem> {
    const creds = await ext.creds(store.id).catch(() => null);
    if (!creds) return { code: "sin_meta", message: `${store.name} no tiene Meta Ads conectado en Kapta.` };
    const [permissions, read] = await Promise.all([ext.meta.permissions(creds.token), ext.meta.read(creds.token, id, level)]);
    if (permissions.ok && !permissions.canPublish) return { code: "token_sin_permiso", message: NO_WRITE_TOKEN };
    if (!read.ok) return { code: "meta_no_lee", message: `Meta no devolvió ${LEVEL_LABEL[level]} ${id}: ${read.error}` };
    const { target } = read;
    const account = creds.accounts.find((a) => a.id === target.accountId);
    // El token puede ver cuentas de otra tienda: solo valen las guardadas en esta.
    if (!account) return { code: "no_encontrado", message: `${id} no es de ninguna cuenta de Meta de ${store.name}.` };
    if (target.lifetime) return { code: "presupuesto_total", message: "Tiene un presupuesto total, no diario: el agente solo cambia presupuestos diarios." };
    if (target.dailyMinor == null) {
      return {
        code: "sin_presupuesto_propio",
        message:
          level === "campana"
            ? "El presupuesto de esta campaña lo lleva cada conjunto: usa ver_presupuestos y cambia el del conjunto."
            : "El presupuesto de este conjunto lo lleva su campaña: usa ver_presupuestos y cambia el de la campaña.",
      };
    }
    if (target.status !== "ACTIVE") return { code: "no_activo", message: `En Meta está como ${target.status ?? "sin estado"}, no activo: el agente solo cambia lo que está gastando.` };
    const currency = await ext.meta.currency(creds.token, account.id);
    if (!currency.ok) return { code: "meta_no_lee", message: `Meta no devolvió la moneda de la cuenta: ${currency.error}` };
    if (!(AGENT_BUDGET_CURRENCIES as readonly string[]).includes(currency.currency ?? "")) {
      return { code: "moneda_no_soportada", message: `La cuenta está en ${currency.currency ?? "una moneda desconocida"}: el agente solo cambia presupuestos en ${AGENT_BUDGET_CURRENCIES.join(" o ")}.` };
    }
    return { token: creds.token, target, daily: target.dailyMinor, currency: currency.currency!, account: account.name };
  }

  async function verdictOf(store: AgentStore, campaignId: string): Promise<CampaignVerdict | null> {
    try {
      return campaignVerdict(await ext.cpa(store.id), campaignId);
    } catch {
      return null;
    }
  }

  /** El tope del día y «un cambio por día», sin la fila `exceptId`. */
  async function brakes(ctx: AgentContext, settings: AgentActionSettings, prior: PriorChange[], undo: boolean, exceptId: string | null): Promise<Problem | null> {
    const gap = undo ? null : gapBlock(prior);
    if (gap) return gap;
    const today = await countedToday(ctx.orgId, "presupuesto", exceptId);
    if (today === null) return { code: "base_no_disponible", message: CANT_READ };
    const cap = dailyCapBlock(today, settings.budgetDailyCap, "cambios de presupuesto");
    return cap ? { code: "tope_diario", message: cap } : null;
  }

  // -------------------------------------------------------------------------
  // Ver
  // -------------------------------------------------------------------------

  async function list(ctx: AgentContext, store: AgentStore): Promise<AgentToolOutcome> {
    const where = at(store);
    const denied = await permissionBlock(ctx, where, "stores.manage");
    if (denied) return denied;
    const creds = await ext.creds(store.id).catch(() => null);
    if (!creds?.accounts.length) return no(where, "sin_meta", `${store.name} no tiene cuentas de Meta Ads conectadas en Kapta.`);
    const [accounts, cpa, loaded, prior] = await Promise.all([
      Promise.all(
        creds.accounts.map(async (account) => {
          const res = await ext.meta.list(creds.token, account.id);
          if (!res.ok) return { account, error: res.error, budgets: [] as BudgetTarget[], currency: null };
          const currency = res.budgets.length ? await ext.meta.currency(creds.token, account.id) : null;
          return { account, error: null, budgets: res.budgets, currency: currency?.ok ? currency.currency : null };
        }),
      ),
      ext.cpa(store.id).then(
        (data) => ({ data, failed: false }),
        () => ({ data: null, failed: true }),
      ),
      loadSettings(ctx.orgId),
      priorChanges(ctx.orgId, null, null),
    ]);
    const lastChange = new Map<string, PriorChange>();
    if (Array.isArray(prior)) for (const p of prior) if (!lastChange.has(p.target_id)) lastChange.set(p.target_id, p);

    const all = accounts.flatMap(({ account, budgets, currency }) =>
      budgets.map((b) => {
        const v = campaignVerdict(cpa.data, b.campaignId);
        const usable = (AGENT_BUDGET_CURRENCIES as readonly string[]).includes(currency ?? "");
        const bounds = budgetBounds(b.dailyMinor!);
        const last = lastChange.get(b.id);
        return {
          suggestion: routineDirection(v),
          daily: b.dailyMinor!,
          item: {
            id: b.id,
            nivel: b.level,
            nombre: b.name,
            ...(b.level === "conjunto" ? { campana: b.campaignName } : {}),
            cuenta: account.name,
            moneda: currency,
            presupuesto_diario: major(b.dailyMinor!),
            puede_quedar_entre: usable ? [major(bounds.min), major(bounds.max)] : null,
            decision: v.signal ? SIGNAL_LABEL[v.signal] : null,
            por_tu_cuenta_puedes: routineDirection(v) ?? "nada",
            productos: productsForAgent(v),
            ultimo_cambio_del_agente: last ? { cuando: last.created_at, estado: last.status, de: last.details?.antes ?? null, a: last.details?.despues ?? null } : null,
          },
        };
      }),
    );
    all.sort((a, b) => Number(b.suggestion != null) - Number(a.suggestion != null) || b.daily - a.daily);
    const failed = accounts.filter((a) => a.error);
    return yes(where, {
      tienda: store.name,
      interruptor: loaded.settings?.budgetMode ?? null,
      cpa_por_producto: cpa.data ? { del: cpa.data.window.from, al: cpa.data.window.to, moneda: cpa.data.currency } : null,
      presupuestos: all.slice(0, AGENT_BUDGET_LIST_MAX).map((x) => x.item),
      hay_mas: all.length > AGENT_BUDGET_LIST_MAX ? all.length - AGENT_BUDGET_LIST_MAX : 0,
      ...(failed.length ? { cuentas_que_no_se_leyeron: failed.map((f) => ({ cuenta: f.account.name, error: f.error })) } : {}),
      ...(cpa.failed ? { aviso: "No se pudo leer «CPA por producto»: sin él no hay decisión, y por tu cuenta no puedes cambiar nada." } : {}),
      ...(Array.isArray(prior) ? {} : { aviso_del_registro: prior.message }),
      nota:
        "La decisión es la de «CPA por producto»: menos de 16 % del ticket, Escalar; más de 19 %, Reducir; en medio, Mantener. " +
        "Para mover uno usa cambiar_presupuesto. Los montos van en la moneda de la cuenta.",
    });
  }

  // -------------------------------------------------------------------------
  // Vista previa
  // -------------------------------------------------------------------------

  async function preview(ctx: AgentContext, store: AgentStore, input: BudgetChangeInput): Promise<AgentToolOutcome> {
    const where = at(store);
    const denied = await permissionBlock(ctx, where, "stores.manage");
    if (denied) return denied;
    const loaded = await loadSettings(ctx.orgId);
    if (!loaded.settings) return no(where, loaded.error!.code, loaded.error!.message);
    const mode = loaded.settings.budgetMode;
    if (agentExecution(mode, input.origin) === "rechazar") {
      return no(where, "apagado", "El cambio de presupuesto del agente está Apagado en Kapta. Lo enciende el dueño en Automatizaciones › Conector de IA.");
    }
    const [live, prior] = await Promise.all([liveTarget(store, input.id, input.level), priorChanges(ctx.orgId, null, input.id)]);
    if (!Array.isArray(prior)) return no(where, prior.code, prior.message);
    if ("code" in live) return no(where, live.code, live.message);

    // Deshacer su propio cambio lo pide una persona: ni el 20 % ni «uno por día» lo frenan.
    const undoMinor = input.origin === "chat" ? undoAmount(prior, live.daily) : null;
    const change = budgetChange(live.daily, input.daily, live.currency, undoMinor);
    if (!change.ok) return no(where, change.code, change.message);
    const undo = change.nextMinor === undoMinor;
    const brake = await brakes(ctx, loaded.settings, prior, undo, null);
    if (brake) return no(where, brake.code, brake.message);

    const v = await verdictOf(store, live.target.campaignId);
    if (input.origin === "rutina") {
      if (!v) return no(where, "sin_cpa", "No se pudo leer «CPA por producto» ahora, y sin él no puedes cambiar un presupuesto por tu cuenta. Reintenta más tarde.");
      const blocked = routineBlock(change.direction, v);
      if (blocked) return no(where, "no_recomendado", blocked);
    }
    const warning = undo || input.origin === "rutina" ? null : v ? chatWarning(change.direction, v) : "No se pudo leer «CPA por producto»: no hay con qué respaldar el cambio.";

    const code = generateConfirmationCode();
    const expiresAt = new Date(ext.now().getTime() + AGENT_CODE_TTL_MS).toISOString();
    const products = v ? productsForAgent(v) : [];
    const inserted = await insertAction(
      {
        token_id: ctx.tokenId,
        org_id: ctx.orgId,
        store_id: store.id,
        order_id: null,
        target_id: input.id,
        acting_user: ctx.userId,
        action: "presupuesto",
        origin: input.origin,
        status: "prevista",
        mode,
        details: {
          nivel: input.level,
          nombre: live.target.name,
          campana: live.target.campaignName,
          campana_id: live.target.campaignId,
          cuenta: live.account,
          moneda: live.currency,
          antes_minor: live.daily,
          despues_minor: change.nextMinor,
          antes: major(live.daily),
          despues: major(change.nextMinor),
          pct: change.pct,
          deshacer: undo,
          decision: v?.signal ?? null,
          productos: products,
        },
        code_hash: hashConfirmationCode(code),
        code_expires_at: expiresAt,
      },
      (error) => (isBudgetMigrationMissing(error) ? AGENT_BUDGET_MIGRATION_MISSING : null),
    );
    if (!inserted.id) return no(where, inserted.error!.code, inserted.error!.message);
    return yes(where, {
      accion: "presupuesto",
      paso: "vista_previa",
      tienda: store.name,
      cuenta: live.account,
      nivel: input.level,
      nombre: live.target.name,
      ...(input.level === "conjunto" ? { campana: live.target.campaignName } : {}),
      cambio: `${change.direction} de ${budgetText(live.daily, live.currency)} a ${budgetText(change.nextMinor, live.currency)} al día (${pctText(change.pct)})`,
      decision: v?.signal ? SIGNAL_LABEL[v.signal] : null,
      productos: products,
      ...(warning ? { aviso: warning } : {}),
      codigo_confirmacion: code,
      vence: expiresAt,
      que_pasa_al_confirmar: agentExecutionNote(mode, input.origin),
    });
  }

  // -------------------------------------------------------------------------
  // Confirmar
  // -------------------------------------------------------------------------

  async function run(ctx: AgentContext, store: AgentStore, row: ActionRow): Promise<AgentToolOutcome> {
    const where = at(store);
    const details = row.details ?? {};
    const reject = async (status: "rechazada" | "error", problem: Problem, mode?: string | null, extra?: Record<string, unknown>) => {
      await finish(row.id, status, { mode, errorCode: problem.code, ...(extra ? { details: { ...details, ...extra } } : {}) });
      return no(where, problem.code, problem.message);
    };
    const denied = await permissionBlock(ctx, where, "stores.manage");
    if (denied) {
      await finish(row.id, "rechazada", { errorCode: denied.ok ? null : denied.code });
      return denied;
    }
    const loaded = await loadSettings(ctx.orgId);
    if (!loaded.settings) return reject("error", loaded.error!);
    const mode = loaded.settings.budgetMode;
    const what = agentExecution(mode, row.origin);
    if (what === "rechazar") return reject("rechazada", { code: "apagado", message: "El cambio de presupuesto del agente se apagó después de la vista previa: no se cambió." }, mode);

    const id = row.target_id!;
    const level: BudgetLevel = details.nivel === "conjunto" ? "conjunto" : "campana";
    const before = Number(details.antes_minor);
    const next = Number(details.despues_minor);
    if (!Number.isInteger(before) || !Number.isInteger(next) || next <= 0) {
      return reject("error", { code: "vista_previa_incompleta", message: "La vista previa no guardó los montos. Pide otra." }, mode);
    }
    const [live, prior] = await Promise.all([liveTarget(store, id, level), priorChanges(ctx.orgId, row.id, id)]);
    if (!Array.isArray(prior)) return reject("error", prior, mode);
    if ("code" in live) return reject("error", live, mode);
    if (live.daily !== before) {
      return reject(
        "rechazada",
        {
          code: "cambio_en_meta",
          message: `El presupuesto cambió después de la vista previa: era ${budgetText(before, live.currency)} y ahora es ${budgetText(live.daily, live.currency)}. No se tocó. Pide una vista previa nueva.`,
        },
        mode,
      );
    }
    const brake = await brakes(ctx, loaded.settings, prior, row.origin === "chat" && undoAmount(prior, before) === next, row.id);
    if (brake) return reject("rechazada", brake, mode);
    const direction: BudgetDirection = next > before ? "subir" : "bajar";
    if (row.origin === "rutina") {
      const v = await verdictOf(store, live.target.campaignId);
      if (!v) return reject("error", { code: "sin_cpa", message: "No se pudo volver a leer «CPA por producto»: no se cambió." }, mode);
      const blocked = routineBlock(direction, v);
      if (blocked) return reject("rechazada", { code: "no_recomendado", message: blocked }, mode);
    }
    const result = {
      accion: "presupuesto",
      tienda: store.name,
      nivel: level,
      nombre: live.target.name,
      cambio: `${direction} de ${budgetText(before, live.currency)} a ${budgetText(next, live.currency)} al día (${pctText(budgetPct(before, next))})`,
    };
    if (what === "simular") {
      await finish(row.id, "simulada", { mode });
      return yes(where, { ...result, estado: "simulada", nota: "Simulación: NO se cambió nada en Meta. Queda registrado lo que habría hecho, para que el dueño lo revise en Kapta." });
    }

    const written = await ext.meta.write(live.token, id, next).catch(() => ({ ok: false as const, error: "Meta no contestó.", transient: true, code: undefined }));
    // Se le pregunta a Meta cómo quedó, haya dicho que sí o no haya contestado.
    const after = await ext.meta.read(live.token, id, level).catch(() => null);
    const now = after?.ok ? after.target.dailyMinor : null;
    if (now === next || (written.ok && !after?.ok)) {
      await finish(row.id, "hecha", { mode, details: { ...details, verificado: now === next } });
      return yes(where, { ...result, estado: "hecha", nota: now === next ? "Cambiado en Meta y vuelto a leer: quedó así." : "Meta aceptó el cambio, pero no se pudo volver a leer para comprobarlo." });
    }
    if (!written.ok && (!written.transient || (written.code != null && RATE_CODES.has(written.code)))) {
      return reject("error", { code: "meta_rechazo", message: `Meta no aceptó el cambio y el presupuesto sigue igual. ${written.error}` }, mode, { meta_error: written.error.slice(0, 300) });
    }
    await finish(row.id, "incierta", { mode, errorCode: "sin_confirmacion", details: { ...details, meta_dice: now } });
    return no(where, "incierto", "No se pudo confirmar si Meta cambió el presupuesto. NO lo reintentes: que una persona lo revise en Meta.");
  }

  async function confirm(ctx: AgentContext, store: AgentStore, id: string, rawCode: string): Promise<AgentToolOutcome> {
    const claimed = await claim(
      at(store),
      rawCode,
      ctx.tokenId,
      (row) => row.action === "presupuesto" && row.target_id === id && row.store_id === store.id,
      { columns: `${ACTION_COLUMNS},target_id`, mismatch: "Ese código no es de este presupuesto. Pide una vista previa nueva." },
    );
    if ("out" in claimed) return claimed.out;
    try {
      return await run(ctx, store, claimed.row);
    } catch {
      await finish(claimed.row.id, "incierta", { errorCode: "error_interno" });
      return no(at(store), "incierto", "Algo falló en Kapta a mitad del cambio y pudo haberse hecho. NO lo vuelvas a pedir: que una persona lo revise en Meta.");
    }
  }

  return { list, preview, confirm };
}
