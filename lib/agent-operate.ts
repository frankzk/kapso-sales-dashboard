// El agente de IA opera anuncios que gastan (MOM §42.18, owner 30-12-2026):
// encender una tanda, encender o pausar por id, ajustar un presupuesto diario y
// duplicar una campaña. Solo con el permiso `anuncios.operar`, aparte del de
// subir anuncios en pausa. Meta, el ritmo y el registro entran por
// `AgentOperateExternal` (lib/agent-operate-server.ts): se prueba sin red.
//
// LO QUE VALE PARA LAS CUATRO.
//   1. La tienda sale de las del token, la cuenta tiene que estar guardada en
//      esa tienda y cada elemento tiene que ser de esa cuenta: se lee en Meta
//      ANTES de cambiarlo.
//   2. Un turno por cuenta (lib/meta-pacing.ts), el mismo que usa la subida de
//      anuncios. Si Meta frenó la cuenta, no se insiste. Pausar no espera:
//      apagar un gasto nunca empeora nada.
//   3. Sin registro no hay cambio: la fila de `meta_agent_audit_log` se escribe
//      antes de tocar Meta y se cierra con el resultado.
//   4. Lo que se contesta es lo que Meta dice DESPUÉS del cambio, no lo que se
//      pidió. Si no se sabe si quedó, se dice.
//   5. Llamarla dos veces no hace dos cosas: lo que ya está así se omite.

import type { AgentContext, AgentStore } from "@/lib/agent-auth";
import { createActionCore, no, yes, type ActionCoreExternal } from "@/lib/agent-actions-core";
import { budgetText } from "@/lib/agent-budget";
import { CAP_CURRENCIES, dailyBudgetCap, isCapCurrency, overCap, toMinor } from "@/lib/agent-budget-cap";
import { openPublishGroup, type AgentBatchRef } from "@/lib/agent-publish";
import type { AgentToolOutcome } from "@/lib/agent-tools";
import type { AccountCampaign, OperateAccount, OperateLevel, OperateStatus, OperateTarget } from "@/lib/meta-ads-operate";
import type { MetaFail, MetaResult, MetaTokenPermissions } from "@/lib/meta-ads-publish";
import { metaPauseKind, type AccountPacer, type PaceWait } from "@/lib/meta-pacing";
import type { PublishCreds } from "@/lib/meta-publish-server";
import type { PublishGroupEntry } from "@/lib/meta-publish-store";

/** Una fila del registro. `ok` vacío: se pidió a Meta y no se sabe si quedó. */
export interface MetaAuditRow {
  id: string;
  token_id: string;
  actor: string;
  store_id: string;
  tool_name: string;
  ad_account_id: string;
  resource_type: OperateLevel;
  resource_id: string;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  ok: boolean | null;
  error_text: string | null;
}

export interface AgentOperateExternal extends ActionCoreExternal {
  creds(storeId: string): Promise<PublishCreds | null>;
  /** Las tandas de un lote (o una sola), solo de esas tiendas. */
  group(ref: AgentBatchRef, storeIds: string[]): Promise<PublishGroupEntry[]>;
  meta: {
    permissions(token: string): Promise<MetaResult<MetaTokenPermissions>>;
    account(token: string, accountId: string): Promise<MetaResult<{ account: OperateAccount }>>;
    targets(token: string, accountId: string, level: OperateLevel, ids: string[]): Promise<Map<string, MetaResult<{ target: OperateTarget }>>>;
    adset(token: string, accountId: string, adsetId: string): Promise<MetaResult<{ adset: OperateTarget; ads: Map<string, OperateTarget> }>>;
    setStatus(token: string, accountId: string, ids: string[], status: OperateStatus): Promise<Map<string, MetaResult<object>>>;
    setBudget(token: string, accountId: string, id: string, dailyMinor: number): Promise<MetaResult<object>>;
    campaigns(token: string, accountId: string): Promise<MetaResult<{ campaigns: AccountCampaign[] }>>;
    copyCampaign(token: string, accountId: string, campaignId: string): Promise<MetaResult<{ campaignId: string }>>;
    renameCampaign(token: string, accountId: string, campaignId: string, input: { name: string; dailyMinor?: number | null }): Promise<MetaResult<object>>;
    adsetCount(token: string, accountId: string, campaignId: string): Promise<MetaResult<{ count: number }>>;
  };
  pacer: AccountPacer;
  audit: {
    /** Escribe las filas. Lanza si no se pudo: entonces no se cambia nada. */
    open(rows: MetaAuditRow[]): Promise<void>;
    /** Las cierra con su resultado. No lanza: el cambio ya pasó. */
    close(rows: MetaAuditRow[]): Promise<void>;
  };
  newId(): string;
  sleep(ms: number): Promise<void>;
}

export interface StatusInput {
  accountId: string;
  level: OperateLevel;
  ids: string[];
  status: OperateStatus;
}
export interface SetBudgetInput {
  accountId: string;
  level: "campaign" | "adset";
  id: string;
  /** En la moneda de la cuenta: 35 es S/ 35.00. */
  daily: number;
}
export interface DuplicateInput {
  accountId: string;
  templateId: string;
  name: string;
  daily: number | null;
}

export interface AgentOperate {
  activate(ctx: AgentContext, ref: AgentBatchRef, withAdSets: boolean): Promise<AgentToolOutcome>;
  setStatus(ctx: AgentContext, store: AgentStore, input: StatusInput): Promise<AgentToolOutcome>;
  setBudget(ctx: AgentContext, store: AgentStore, input: SetBudgetInput): Promise<AgentToolOutcome>;
  duplicate(ctx: AgentContext, store: AgentStore, input: DuplicateInput): Promise<AgentToolOutcome>;
}

/** Cuántos se encienden o pausan por petición: menos que el máximo de Meta (50), para que conteste a tiempo. */
export const STATUS_CHUNK = 20;
/** Lo más que se espera el turno de la cuenta: lo tiene otro proceso de Kapta. */
const TURN_WAIT_MS = 12_000;
/** Pasado esto no se empieza otra escritura: `/api/mcp` contesta en 60 s. Lo que falte, en la siguiente llamada. */
const WRITES_UNTIL_MS = 28_000;
/** Meta deja cambiar el presupuesto de un conjunto 4 veces por hora. Es de ese conjunto, no de la cuenta. */
const BUDGET_TOO_OFTEN = 1487632;

const LEVEL_NAME: Record<OperateLevel, string> = { campaign: "campaña", adset: "conjunto", ad: "anuncio" };
const GONE = new Set(["ARCHIVED", "DELETED"]);
const bare = (id: string) => id.replace(/^act_/, "");
const major = (minorAmount: number | null) => (minorAmount == null ? null : minorAmount / 100);
const clip = (text: string | null | undefined): string | null => (text ? text.replace(/\s+/g, " ").trim().slice(0, 500) : null);
/** Un «no» de Meta que no dice si lo hizo: se cayó la respuesta o fue un fallo suyo. */
const uncertain = (fail: MetaFail) => fail.transient === true && metaPauseKind(fail) === null;

const NO_WRITE_TOKEN = "El token de Meta de esta tienda no tiene el permiso ads_management: con él Kapta solo puede leer. El dueño lo cambia en Ajustes › Meta Ads.";
const NO_AUDIT = "No se pudo abrir el registro de cambios, así que no se tocó nada en Meta. Reintenta en unos segundos.";
const UNSURE = "Meta no confirmó si lo hizo.";

/**
 * Por qué no se puede poner ese presupuesto; null si se puede. El mínimo es el
 * de la cuenta en Meta y el máximo el tope del token. PURA.
 */
export function budgetProblem(minorAmount: number, account: OperateAccount, ctx: Pick<AgentContext, "budgetCaps">): { code: string; message: string } | null {
  const { currency } = account;
  if (!isCapCurrency(currency)) {
    return { code: "moneda_no_soportada", message: `La cuenta está en ${currency ?? "una moneda desconocida"}: el agente solo pone presupuestos en ${CAP_CURRENCIES.join(" o ")}.` };
  }
  if (account.minDailyMinor != null && minorAmount < account.minDailyMinor) {
    return { code: "menor_al_minimo", message: `${budgetText(minorAmount, currency)} es menos que el mínimo diario de esta cuenta en Meta (${budgetText(account.minDailyMinor, currency)}).` };
  }
  return overCap(minorAmount, currency, ctx.budgetCaps);
}

type Stop = { code: string; message: string };
type Written = { ok: boolean | null; now: OperateTarget | null; error: string | null };

export function createAgentOperate(ext: AgentOperateExternal): AgentOperate {
  const { permissionBlock } = createActionCore(ext);
  const at = (storeId: string) => ({ storeId, orderId: null });
  const clock = () => ext.now().getTime();

  /** El token de Meta de la tienda, con permiso para escribir, y la cuenta guardada en ella. */
  async function openAccount(storeId: string, accountId: string): Promise<{ token: string } | Stop> {
    const creds = await ext.creds(storeId);
    if (!creds) return { code: "sin_token_meta", message: "Esta tienda no tiene access token de Meta. El dueño lo pega en Ajustes › Meta Ads." };
    if (!creds.accounts.some((a) => a.id === accountId)) {
      return { code: "cuenta_desconocida", message: "Esa cuenta publicitaria no está guardada en esta tienda. Las suyas salen en listar_recursos_publicador." };
    }
    const permissions = await ext.meta.permissions(creds.token);
    if (!permissions.ok) return { code: "meta_rechazo", message: `Meta rechazó el token: ${permissions.error}` };
    return permissions.canPublish ? { token: creds.token } : { code: "sin_permiso_meta", message: NO_WRITE_TOKEN };
  }

  const waiting = (wait: PaceWait): Stop => ({
    code: "cuenta_en_espera",
    message: `No se cambió nada: ${wait.reason} Se puede volver a intentar desde ${new Date(wait.until).toISOString()}.`,
  });

  /**
   * Una escritura con el turno de la cuenta. `relief`: solo reduce el gasto, así
   * que no se detiene porque la cuenta esté frenada ni por esperar el turno.
   * `call` devuelve también los fallos de Meta, para anotar si frenó la cuenta.
   */
  async function inTurn<T>(
    accountId: string,
    opts: { creates?: boolean; relief?: boolean; until: number },
    call: () => Promise<{ value: T; fails: MetaFail[] }>,
  ): Promise<{ value: T } | { wait: PaceWait }> {
    const patience = Math.min(clock() + TURN_WAIT_MS, opts.until);
    let ticket: string | null = null;
    for (;;) {
      const turn = await ext.pacer.claim(accountId, opts.creates ?? false);
      if (turn.ok) {
        ticket = turn.ticket;
        break;
      }
      const ms = Math.max(50, turn.wait.until - clock());
      if (turn.brief && clock() + ms <= patience) {
        await ext.sleep(ms);
        continue;
      }
      if (opts.relief) break;
      return { wait: turn.wait };
    }
    let created = false;
    try {
      const { value, fails } = await call();
      created = Boolean(opts.creates) && !fails.length;
      const stop = fails.find((f) => f.subcode !== BUDGET_TOO_OFTEN && metaPauseKind(f));
      if (stop) await ext.pacer.pause(accountId, metaPauseKind(stop)!, stop.error).catch(() => {});
      return { value };
    } finally {
      if (ticket) await ext.pacer.release(accountId, ticket, created).catch(() => {});
    }
  }

  interface Run {
    ctx: AgentContext;
    storeId: string;
    accountId: string;
    token: string;
    tool: string;
    until: number;
  }

  const auditRow = (run: Run, level: OperateLevel, id: string, before: Record<string, unknown>): MetaAuditRow => ({
    id: ext.newId(),
    token_id: run.ctx.tokenId,
    actor: run.ctx.userId,
    store_id: run.storeId,
    tool_name: run.tool,
    ad_account_id: run.accountId,
    resource_type: level,
    resource_id: id,
    before_json: before,
    after_json: null,
    ok: null,
    error_text: null,
  });
  const openAudit = (rows: MetaAuditRow[]) => ext.audit.open(rows).then(() => true, () => false);

  /** Cómo quedó: manda lo que Meta dice al volver a leerlo. PURA. */
  function outcomeOf(wrote: MetaResult<object>, now: OperateTarget | null, done: (t: OperateTarget) => boolean, wanted: string): Written {
    if (now && done(now)) return { ok: true, now, error: null };
    if (wrote.ok) return now ? { ok: null, now, error: `Meta aceptó el cambio, pero al volver a leer todavía no queda ${wanted}. Míralo otra vez en un minuto.` } : { ok: true, now: null, error: null };
    if (now || !uncertain(wrote)) return { ok: false, now, error: wrote.error };
    return { ok: null, now: null, error: `${UNSURE} ${wrote.error}` };
  }

  const stateOf = (t: OperateTarget) => ({ estado: t.status, entrega: t.effectiveStatus });

  /**
   * Enciende o pausa hasta `STATUS_CHUNK` elementos del mismo tipo, con su
   * registro. `reread` vuelve a leerlos después.
   */
  async function writeStatuses(
    run: Run,
    targets: OperateTarget[],
    status: OperateStatus,
    reread: () => Promise<Map<string, OperateTarget>>,
  ): Promise<Map<string, Written> | Stop> {
    const rows = targets.map((t) => auditRow(run, t.level, t.id, stateOf(t)));
    const turn = await inTurn(run.accountId, { relief: status === "PAUSED", until: run.until }, async () => {
      if (!(await openAudit(rows))) return { value: null, fails: [] };
      const wrote = await ext.meta.setStatus(run.token, run.accountId, targets.map((t) => t.id), status);
      return { value: wrote, fails: [...wrote.values()].filter((r): r is MetaFail => !r.ok) };
    });
    if ("wait" in turn) return waiting(turn.wait);
    const wrote = turn.value;
    if (!wrote) return { code: "registro_no_disponible", message: NO_AUDIT };
    const now = await reread().catch(() => new Map<string, OperateTarget>());
    const out = new Map(
      targets.map((t): [string, Written] => [
        t.id,
        outcomeOf(wrote.get(t.id) ?? { ok: false, error: "Meta no contestó por este elemento.", transient: true }, now.get(t.id) ?? null, (n) => n.status === status, status),
      ]),
    );
    await ext.audit.close(
      rows.map((row) => {
        const w = out.get(row.resource_id)!;
        return { ...row, ok: w.ok, after_json: w.now ? stateOf(w.now) : w.ok ? { estado: status } : null, error_text: clip(w.error) };
      }),
    );
    return out;
  }

  const readBack = async (run: Run, level: OperateLevel, ids: string[]) => {
    const read = await ext.meta.targets(run.token, run.accountId, level, ids);
    return new Map([...read].flatMap(([id, r]) => (r.ok ? [[id, r.target] as const] : [])));
  };

  /** Lo que conviene saber al encender una campaña o un conjunto. PURA. */
  function spendWarnings(ctx: AgentContext, on: OperateTarget[], currency: string | null): string[] {
    const out: string[] = [];
    const paused = new Map(on.flatMap((t) => (t.campaign && t.campaign.status !== "ACTIVE" ? [[t.campaign.id, t.campaign.name] as const] : [])));
    for (const [id, name] of paused) out.push(`La campaña «${name}» (${id}) no está activa: sus conjuntos no gastan hasta encenderla con cambiar_estado_meta (tipo «campaign»).`);
    if (!isCapCurrency(currency)) return out;
    const cap = dailyBudgetCap(ctx.budgetCaps, currency) * 100;
    const budgets = on.filter((t) => t.level !== "ad" && t.dailyMinor != null);
    for (const t of budgets.filter((b) => b.dailyMinor! > cap)) {
      out.push(`«${t.name}» tiene ${budgetText(t.dailyMinor!, currency)} al día, más que el tope de este agente (${budgetText(cap, currency)}). Ese presupuesto no lo puso él: avísale a quien te lo pidió.`);
    }
    if (budgets.length) out.push(`Presupuesto diario de lo encendido: ${budgetText(budgets.reduce((sum, t) => sum + t.dailyMinor!, 0), currency)} en total.`);
    return out;
  }

  return {
    // -----------------------------------------------------------------------
    // Encender una tanda
    // -----------------------------------------------------------------------
    async activate(ctx, ref, withAdSets) {
      const until = clock() + WRITES_UNTIL_MS;
      const opened = await openPublishGroup(ext.group, permissionBlock, ctx, ref);
      if ("out" in opened) return opened.out;
      const { entries, storeId } = opened;
      const where = at(storeId);
      const accountId = bare(entries[0]!.job.account_id);
      const sets = entries.flatMap((e) => {
        const ads = e.items.filter((i) => i.status === "done" && i.ad_id).map((i) => ({ id: i.ad_id!, name: i.ad_name }));
        return e.job.new_adset_id && ads.length ? [{ id: e.job.new_adset_id, name: e.job.adset_name, ads }] : [];
      });
      const queued = entries.reduce((sum, e) => sum + e.view.counts.open, 0);
      if (!sets.length) {
        return no(where, "nada_que_activar", queued ? "Todavía no hay anuncios creados en esa tanda: siguen subiendo. Mira estado_tanda_anuncios." : "Esa tanda no tiene anuncios creados en Meta.");
      }
      const meta = await openAccount(storeId, accountId);
      if ("code" in meta) return no(where, meta.code, meta.message);
      const run: Run = { ctx, storeId, accountId, token: meta.token, tool: "activar_tanda_anuncios", until };
      const [reads, account] = await Promise.all([
        Promise.all(sets.map((s) => ext.meta.adset(meta.token, accountId, s.id))),
        ext.meta.account(meta.token, accountId),
      ]);

      type Line = { tipo: string; id: string; nombre: string };
      const activados: (Line & { entrega: string | null })[] = [];
      const omitidos: (Line & { motivo: string })[] = [];
      const errores: (Line & { error: string })[] = [];
      let stop: Stop | null = null;
      let left = 0;
      const on: OperateTarget[] = [];

      for (const [i, set] of sets.entries()) {
        const read = reads[i]!;
        const setLine: Line = { tipo: "conjunto", id: set.id, nombre: set.name };
        if (!read.ok) {
          errores.push({ ...setLine, error: `Meta no devolvió el conjunto: ${read.error}` });
          continue;
        }
        if (read.adset.accountId !== accountId) {
          errores.push({ ...setLine, error: "El conjunto no es de esa cuenta publicitaria." });
          continue;
        }
        let active = 0;
        let pending = 0;
        const todo: OperateTarget[] = [];
        for (const ad of set.ads) {
          const line: Line = { tipo: "anuncio", id: ad.id, nombre: ad.name };
          const target = read.ads.get(ad.id);
          if (!target || GONE.has(target.status ?? "")) omitidos.push({ ...line, motivo: "Ya no está en Meta: lo archivaron o eliminaron." });
          else if (target.effectiveStatus === "DISAPPROVED") omitidos.push({ ...line, motivo: "Meta lo rechazó. Corrígelo en Ads Manager." });
          else if (target.status === "ACTIVE") {
            active++;
            omitidos.push({ ...line, motivo: "Ya estaba activo." });
          } else todo.push(target);
        }
        const reread = async () => {
          const again = await ext.meta.adset(meta.token, accountId, set.id);
          return again.ok ? new Map([[again.adset.id, again.adset], ...again.ads]) : new Map<string, OperateTarget>();
        };
        for (let from = 0; from < todo.length; from += STATUS_CHUNK) {
          const part = todo.slice(from, from + STATUS_CHUNK);
          if (!stop && clock() >= until) stop = { code: "falta_tiempo", message: "No alcanzó el tiempo de una sola llamada." };
          const wrote: Map<string, Written> | Stop = stop ?? (await writeStatuses(run, part, "ACTIVE", reread));
          if (!(wrote instanceof Map)) {
            stop = wrote;
            pending += part.length;
            continue;
          }
          for (const target of part) {
            const w = wrote.get(target.id)!;
            const line: Line = { tipo: "anuncio", id: target.id, nombre: target.name };
            if (w.ok) {
              active++;
              activados.push({ ...line, entrega: w.now?.effectiveStatus ?? null });
            } else errores.push({ ...line, error: w.error ?? UNSURE });
          }
        }
        left += pending;

        if (!withAdSets) continue;
        if (GONE.has(read.adset.status ?? "")) omitidos.push({ ...setLine, motivo: "Ya no está en Meta: lo archivaron o eliminaron." });
        else if (read.adset.status === "ACTIVE") {
          on.push(read.adset);
          omitidos.push({ ...setLine, motivo: "Ya estaba activo." });
        } else if (pending || stop) {
          left++;
          omitidos.push({ ...setLine, motivo: "Se enciende cuando estén encendidos todos sus anuncios." });
        } else if (!active) omitidos.push({ ...setLine, motivo: "Ninguno de sus anuncios quedó activo." });
        else if (clock() >= until) {
          stop = { code: "falta_tiempo", message: "No alcanzó el tiempo de una sola llamada." };
          left++;
          omitidos.push({ ...setLine, motivo: "Falta encenderlo: vuelve a llamar." });
        } else {
          const wrote = await writeStatuses(run, [read.adset], "ACTIVE", () => readBack(run, "adset", [set.id]));
          if (!(wrote instanceof Map)) {
            stop = wrote;
            left++;
            omitidos.push({ ...setLine, motivo: "Falta encenderlo: vuelve a llamar." });
          } else {
            const w = wrote.get(set.id)!;
            if (w.ok) {
              on.push({ ...read.adset, status: "ACTIVE" });
              activados.push({ ...setLine, entrega: w.now?.effectiveStatus ?? null });
            } else errores.push({ ...setLine, error: w.error ?? UNSURE });
          }
        }
      }

      if (stop && stop.code !== "falta_tiempo" && !activados.length) return no(where, stop.code, stop.message);
      const warnings = [
        queued ? `Quedan ${queued} archivos subiendo en esta tanda: cuando terminen, vuelve a llamar para encenderlos.` : null,
        !withAdSets ? "Los conjuntos no se tocaron: si están en pausa, sus anuncios no gastan." : null,
        stop && stop.code !== "falta_tiempo" ? stop.message : null,
        ...spendWarnings(ctx, on, account.ok ? account.account.currency : null),
      ].filter((w): w is string => Boolean(w));
      return yes(where, {
        batch_group_id: entries[0]!.view.groupId,
        ad_account_id: accountId,
        campaign_id: entries[0]!.job.campaign_id,
        resumen: { activados: activados.length, omitidos: omitidos.length, errores: errores.length, faltan: left },
        completo: left === 0 && errores.length === 0,
        activados,
        omitidos,
        errores,
        avisos: warnings,
        ...(left ? { siguiente: "Vuelve a llamar con los mismos datos: sigue con lo que falta y no repite lo encendido." } : {}),
      });
    },

    // -----------------------------------------------------------------------
    // Encender o pausar por id
    // -----------------------------------------------------------------------
    async setStatus(ctx, store, input) {
      const until = clock() + WRITES_UNTIL_MS;
      const where = at(store.id);
      const accountId = bare(input.accountId);
      const denied = await permissionBlock(ctx, where, "stores.manage");
      if (denied) return denied;
      const meta = await openAccount(store.id, accountId);
      if ("code" in meta) return no(where, meta.code, meta.message);
      const ids = [...new Set(input.ids)];
      const run: Run = { ctx, storeId: store.id, accountId, token: meta.token, tool: "cambiar_estado_meta", until };
      const turningOn = input.status === "ACTIVE" && input.level !== "ad";
      const [read, account] = await Promise.all([ext.meta.targets(meta.token, accountId, input.level, ids), turningOn ? ext.meta.account(meta.token, accountId) : null]);

      interface Row {
        id: string;
        nombre: string | null;
        antes: string | null;
        despues: string | null;
        entrega: string | null;
        cambiado: boolean;
        error: string | null;
      }
      const rows = new Map<string, Row>();
      const todo: OperateTarget[] = [];
      for (const id of ids) {
        const one = read.get(id);
        const blank: Row = { id, nombre: null, antes: null, despues: null, entrega: null, cambiado: false, error: null };
        if (!one?.ok) {
          rows.set(id, { ...blank, error: `Meta no devolvió ese ${LEVEL_NAME[input.level]}: ${one?.error ?? "sin respuesta."}` });
          continue;
        }
        const { target } = one;
        // El token puede ver cuentas de otra tienda: solo vale lo de la cuenta pedida, que es de esta.
        if (target.accountId !== accountId) {
          rows.set(id, { ...blank, error: "No es de esa cuenta publicitaria." });
          continue;
        }
        const row: Row = { ...blank, nombre: target.name, antes: target.status, despues: target.status, entrega: target.effectiveStatus };
        rows.set(id, row);
        if (GONE.has(target.status ?? "")) row.error = "Está archivado o eliminado: no se cambia desde aquí.";
        else if (target.status !== input.status) todo.push(target);
      }

      let stop: Stop | null = null;
      for (let from = 0; from < todo.length; from += STATUS_CHUNK) {
        const part = todo.slice(from, from + STATUS_CHUNK);
        if (!stop && from && clock() >= until) stop = { code: "falta_tiempo", message: "No se cambió: no alcanzó el tiempo de una sola llamada. Vuelve a llamar." };
        const wrote: Map<string, Written> | Stop = stop ?? (await writeStatuses(run, part, input.status, () => readBack(run, input.level, part.map((t) => t.id))));
        if (!(wrote instanceof Map)) {
          stop = wrote;
          for (const t of part) rows.get(t.id)!.error = stop.message;
          continue;
        }
        for (const t of part) {
          const w = wrote.get(t.id)!;
          const row = rows.get(t.id)!;
          row.despues = w.now?.status ?? (w.ok ? input.status : null);
          row.entrega = w.now?.effectiveStatus ?? null;
          row.cambiado = w.ok === true;
          row.error = w.error;
        }
      }
      const list = [...rows.values()];
      const changed = list.filter((r) => r.cambiado);
      if (stop && !changed.length && stop.code !== "falta_tiempo") return no(where, stop.code, stop.message);
      const on = turningOn ? todo.filter((t) => rows.get(t.id)!.cambiado) : [];
      return yes(where, {
        ad_account_id: accountId,
        tipo: input.level,
        estado_pedido: input.status,
        resumen: { cambiados: changed.length, ya_estaban_asi: list.filter((r) => !r.cambiado && !r.error).length, errores: list.filter((r) => r.error).length },
        resultados: list,
        avisos: [
          ...(on.length && input.level === "campaign" ? ["Al encender una campaña gastan todos sus conjuntos y anuncios que ya estaban activos."] : []),
          ...spendWarnings(ctx, on, account?.ok ? account.account.currency : null),
        ],
      });
    },

    // -----------------------------------------------------------------------
    // El presupuesto diario
    // -----------------------------------------------------------------------
    async setBudget(ctx, store, input) {
      const until = clock() + WRITES_UNTIL_MS;
      const where = at(store.id);
      const accountId = bare(input.accountId);
      const next = toMinor(input.daily);
      if (next === null) return no(where, "monto_invalido", "El presupuesto lleva dos decimales como mucho: 35 es 35.00 en la moneda de la cuenta.");
      const denied = await permissionBlock(ctx, where, "stores.manage");
      if (denied) return denied;
      const meta = await openAccount(store.id, accountId);
      if ("code" in meta) return no(where, meta.code, meta.message);
      const [read, account] = await Promise.all([ext.meta.targets(meta.token, accountId, input.level, [input.id]), ext.meta.account(meta.token, accountId)]);
      const what = LEVEL_NAME[input.level];
      const one = read.get(input.id);
      if (!one?.ok) return no(where, "no_encontrado", `Meta no devolvió ese ${what}: ${one?.error ?? "sin respuesta."}`);
      const { target } = one;
      if (target.accountId !== accountId) return no(where, "no_encontrado", "No es de esa cuenta publicitaria.");
      if (GONE.has(target.status ?? "")) return no(where, "archivado", "Está archivado o eliminado: no se cambia desde aquí.");
      if (input.level === "adset" && target.campaign && (target.campaign.dailyMinor != null || target.campaign.lifetime)) {
        return no(where, "campana_cbo", `El presupuesto lo lleva la campaña «${target.campaign.name}» (CBO), no el conjunto. Cámbialo con tipo «campaign» e id ${target.campaign.id}.`);
      }
      if (target.lifetime) return no(where, "presupuesto_total", "Tiene un presupuesto total, no diario: el agente solo cambia presupuestos diarios.");
      if (target.dailyMinor == null) {
        return input.level === "campaign"
          ? no(where, "campana_abo", "Esta campaña es ABO: el presupuesto lo lleva cada conjunto. Cámbialo con tipo «adset» y el id del conjunto.")
          : no(where, "sin_presupuesto_propio", "Este conjunto no lleva un presupuesto diario propio.");
      }
      if (!account.ok) return no(where, "meta_no_lee", `Meta no devolvió la moneda de la cuenta: ${account.error}`);
      const problem = budgetProblem(next, account.account, ctx);
      if (problem) return no(where, problem.code, problem.message);
      const currency = account.account.currency!;
      const before = target.dailyMinor;
      const answer = (after: number | null, extra: Record<string, unknown>) =>
        yes(where, {
          ad_account_id: accountId,
          tipo: input.level,
          id: target.id,
          nombre: target.name,
          moneda: currency,
          antes: major(before),
          despues: major(after),
          estado: target.status,
          ...extra,
        });
      if (next === before) return answer(before, { cambiado: false, aviso: `Ya tiene ${budgetText(before, currency)} al día: no se cambió nada.` });

      const run: Run = { ctx, storeId: store.id, accountId, token: meta.token, tool: "actualizar_presupuesto_meta", until };
      const row = auditRow(run, input.level, target.id, { presupuesto_diario: major(before), moneda: currency });
      const turn = await inTurn(accountId, { relief: next < before, until }, async () => {
        if (!(await openAudit([row]))) return { value: null, fails: [] };
        const wrote = await ext.meta.setBudget(meta.token, accountId, target.id, next);
        return { value: wrote, fails: wrote.ok ? [] : [wrote] };
      });
      if ("wait" in turn) {
        const stop = waiting(turn.wait);
        return no(where, stop.code, stop.message);
      }
      if (!turn.value) return no(where, "registro_no_disponible", NO_AUDIT);
      const wrote = turn.value;
      const now = (await readBack(run, input.level, [target.id]).catch(() => new Map<string, OperateTarget>())).get(target.id) ?? null;
      const w = outcomeOf(wrote, now, (t) => t.dailyMinor === next, `en ${budgetText(next, currency)}`);
      const after = now ? now.dailyMinor : w.ok ? next : null;
      await ext.audit.close([{ ...row, ok: w.ok, after_json: after == null ? null : { presupuesto_diario: major(after), moneda: currency }, error_text: clip(w.error) }]);
      if (w.ok === false) {
        const often = !wrote.ok && wrote.subcode === BUDGET_TOO_OFTEN;
        return no(where, often ? "muy_seguido" : "meta_rechazo", often ? "Meta solo deja cambiar el presupuesto de un conjunto 4 veces por hora. Espera una hora." : `Meta no lo cambió: ${w.error}`);
      }
      return answer(after, { cambiado: w.ok === true, ...(w.error ? { aviso: w.error } : {}) });
    },

    // -----------------------------------------------------------------------
    // Duplicar una campaña
    // -----------------------------------------------------------------------
    async duplicate(ctx, store, input) {
      // La copia es la escritura más lenta y le siguen otras dos: se empieza antes.
      const until = clock() + WRITES_UNTIL_MS / 2;
      const where = at(store.id);
      const accountId = bare(input.accountId);
      const name = input.name.replace(/\s+/g, " ").trim();
      const daily = input.daily == null ? null : toMinor(input.daily);
      if (input.daily != null && daily === null) return no(where, "monto_invalido", "El presupuesto lleva dos decimales como mucho: 35 es 35.00 en la moneda de la cuenta.");
      const denied = await permissionBlock(ctx, where, "stores.manage");
      if (denied) return denied;
      const meta = await openAccount(store.id, accountId);
      if ("code" in meta) return no(where, meta.code, meta.message);
      const { token } = meta;
      const run: Run = { ctx, storeId: store.id, accountId, token, tool: "duplicar_campana_meta", until };
      const [read, account, list] = await Promise.all([
        ext.meta.targets(token, accountId, "campaign", [input.templateId]),
        ext.meta.account(token, accountId),
        ext.meta.campaigns(token, accountId),
      ]);
      const one = read.get(input.templateId);
      if (!one?.ok) return no(where, "no_encontrado", `Meta no devolvió esa campaña: ${one?.error ?? "sin respuesta."}`);
      const base = one.target;
      if (base.accountId !== accountId) return no(where, "no_encontrado", "La campaña base no es de esa cuenta publicitaria.");
      if (GONE.has(base.status ?? "")) return no(where, "archivado", "La campaña base está archivada o eliminada.");
      if (base.lifetime) return no(where, "presupuesto_total", "La campaña base tiene un presupuesto total, no diario: elige otra.");
      const cbo = base.dailyMinor != null;
      if (cbo && daily === null) return no(where, "falta_presupuesto", "La campaña base es CBO (lleva el presupuesto ella misma): indica `daily_budget`.");
      if (!cbo && daily !== null) return no(where, "campana_abo", "La campaña base es ABO: el presupuesto va en cada conjunto. Quita `daily_budget` y ponlo en crear_tanda_anuncios.");
      if (!account.ok) return no(where, "meta_no_lee", `Meta no devolvió la moneda de la cuenta: ${account.error}`);
      const problem = daily === null ? null : budgetProblem(daily, account.account, ctx);
      if (problem) return no(where, problem.code, problem.message);
      if (!list.ok) return no(where, "meta_no_lee", `Meta no devolvió las campañas de la cuenta, y sin verlas se podría repetir: ${list.error}`);

      const currency = account.account.currency;
      const money = (minorAmount: number) => budgetText(minorAmount, currency ?? "");
      const answer = async (campaign: OperateTarget | { id: string; name: string; status: string | null; dailyMinor: number | null }, extra: { ya_existia: boolean; avisos: string[] }) => {
        const count = await ext.meta.adsetCount(token, accountId, campaign.id).catch(() => null);
        const adsets = count?.ok ? count.count : null;
        return yes(where, {
          campaign_id: campaign.id,
          nombre: campaign.name,
          estado: campaign.status,
          ad_account_id: accountId,
          base: { campaign_id: base.id, nombre: base.name },
          presupuesto: cbo ? "CBO" : "ABO",
          presupuesto_diario: major(campaign.dailyMinor),
          moneda: currency,
          conjuntos: adsets,
          ya_existia: extra.ya_existia,
          avisos: [...extra.avisos, ...(adsets && !extra.ya_existia ? [`Meta copió también ${adsets} conjuntos de la base, sin anuncios. Los que no uses, déjalos en pausa.`] : [])],
          siguiente: "Usa este campaign_id en crear_tanda_anuncios, con el template_adset_id y el template_ad_id de la campaña base. Todo sigue en pausa hasta encenderlo.",
        });
      };

      // El mismo pedido otra vez: la copia ya está.
      const same = list.campaigns.find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
      if (same) {
        if (same.sourceId !== base.id) return no(where, "nombre_repetido", `Ya hay una campaña con ese nombre en la cuenta (${same.id}) y no es una copia de esta base. Usa otro nombre.`);
        const found = (await readBack(run, "campaign", [same.id])).get(same.id);
        return answer(found ?? { id: same.id, name: same.name, status: null, dailyMinor: null }, { ya_existia: true, avisos: ["Ya existía una copia de esta base con ese nombre: no se creó otra."] });
      }

      const row = auditRow(run, "campaign", base.id, { nombre: base.name, presupuesto_diario: major(base.dailyMinor), moneda: currency });
      const close = (ok: boolean | null, after: Record<string, unknown> | null, error: string | null) => ext.audit.close([{ ...row, ok, after_json: after, error_text: clip(error) }]);
      const turn = await inTurn(accountId, { creates: true, until }, async () => {
        if (!(await openAudit([row]))) return { value: null, fails: [] };
        const copied = await ext.meta.copyCampaign(token, accountId, base.id);
        return { value: copied, fails: copied.ok ? [] : [copied] };
      });
      if ("wait" in turn) {
        const stop = waiting(turn.wait);
        return no(where, stop.code, stop.message);
      }
      if (!turn.value) return no(where, "registro_no_disponible", NO_AUDIT);
      let copyId: string;
      if (turn.value.ok) copyId = turn.value.campaignId;
      else {
        const fail = turn.value;
        if (!uncertain(fail)) {
          await close(false, null, fail.error);
          return no(where, "meta_rechazo", `Meta no copió la campaña: ${fail.error}`);
        }
        // Se cayó la respuesta, no necesariamente la copia: se busca la que antes no estaba.
        const known = new Set(list.campaigns.map((c) => c.id));
        const again = await ext.meta.campaigns(token, accountId);
        const fresh = again.ok ? again.campaigns.filter((c) => !known.has(c.id) && c.sourceId === base.id) : [];
        if (fresh.length !== 1) {
          await close(null, null, `${UNSURE} ${fail.error}`);
          return no(where, "incierto", `Meta tardó demasiado y no confirmó la copia. No la pidas otra vez todavía: mira en unos minutos en listar_recursos_publicador si apareció una copia de «${base.name}».`);
        }
        copyId = fresh[0]!.id;
      }

      // La copia ya existe, en pausa. Lo que falle de aquí en adelante se dice, no se esconde.
      const warnings: string[] = [];
      const rename = async (value: { name: string; dailyMinor?: number | null }): Promise<MetaResult<object>> => {
        const res = await inTurn(accountId, { until: until + TURN_WAIT_MS }, async () => {
          const wrote = await ext.meta.renameCampaign(token, accountId, copyId, value);
          return { value: wrote, fails: wrote.ok ? [] : [wrote] };
        });
        return "wait" in res ? { ok: false, error: res.wait.reason } : res.value;
      };
      const named = await rename({ name, dailyMinor: daily });
      if (!named.ok) {
        const plain = daily === null ? named : await rename({ name });
        if (daily !== null) warnings.push(`Meta no aceptó el presupuesto de ${money(daily)} (${named.error}). Quedó con el de la base: cámbialo con actualizar_presupuesto_meta antes de encenderla.`);
        if (!plain.ok) warnings.push(`Meta no aceptó el nombre (${plain.error}): quedó con el que Meta le puso a la copia.`);
      }
      let now = (await readBack(run, "campaign", [copyId]).catch(() => new Map<string, OperateTarget>())).get(copyId) ?? null;
      if (now && now.status !== "PAUSED" && !GONE.has(now.status ?? "")) {
        // No debería pasar: se pidió en pausa. Una copia nunca se deja encendida.
        await ext.meta.setStatus(token, accountId, [copyId], "PAUSED");
        now = (await readBack(run, "campaign", [copyId]).catch(() => new Map<string, OperateTarget>())).get(copyId) ?? now;
        warnings.push(now.status === "PAUSED" ? "Meta la dejó encendida al copiarla y Kapta la pausó." : "Meta la dejó ENCENDIDA y Kapta no la pudo pausar: páusala ya en Ads Manager.");
      }
      if (!now) warnings.push("La campaña se copió, pero Meta no la devolvió al volver a leerla.");
      const result = now ?? { id: copyId, name, status: null, dailyMinor: daily };
      await close(true, { campaign_id: copyId, nombre: result.name, estado: result.status, presupuesto_diario: major(result.dailyMinor), moneda: currency }, warnings.join(" ") || null);
      return answer(result, { ya_existia: false, avisos: warnings });
    },
  };
}
