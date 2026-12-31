// Operar anuncios que ya existen en Meta (MOM §42.18): encender y pausar,
// cambiar un presupuesto y duplicar una campaña. Es la ÚNICA pieza de Kapta que
// escribe `ACTIVE` en Meta, y solo la usa el agente de IA con el permiso
// `anuncios.operar` (lib/agent-operate.ts). Solo servidor.
//
// VARIOS A LA VEZ. Leer o cambiar una lista va en una sola petición con
// sub-peticiones (`POST /` con `batch`, hasta 50, como el SDK oficial de Meta):
// un id malo contesta su propio error y no tumba a los demás.
//
// UN ID SOLO ES DE UN TIPO. Meta contesta igual a cualquier id, así que cada
// tipo pide un campo que solo existe en él: `objective` (campaña),
// `optimization_goal` (conjunto), `adset_id` (anuncio). Con el tipo equivocado,
// Meta contesta un error en vez de otro objeto.
//
// Los montos van en centavos de la moneda de la cuenta. Ninguna función lanza.

/* eslint-disable @typescript-eslint/no-explicit-any */

import { accountOf, act, failFrom, graph, graphList, metaUsageFrom, str, type MetaFail, type MetaResult, type MetaWriteOpts } from "@/lib/meta-ads-publish";

export type OperateLevel = "campaign" | "adset" | "ad";
/** Los dos únicos estados que se escriben. Archivar y eliminar no existen aquí. */
export type OperateStatus = "ACTIVE" | "PAUSED";

/** Lo que admite Meta en una petición con sub-peticiones. */
export const META_BATCH_MAX = 50;

export interface OperateCampaign {
  id: string;
  name: string;
  /** El encendido propio (`status`): ACTIVE, PAUSED, ARCHIVED o DELETED. */
  status: string | null;
  /** El presupuesto diario de la campaña en centavos (CBO); null si lo lleva cada conjunto. */
  dailyMinor: number | null;
  /** true: tiene un presupuesto total, no diario. */
  lifetime: boolean;
}

export interface OperateTarget {
  id: string;
  level: OperateLevel;
  name: string;
  /** Cuenta publicitaria, sin `act_`. */
  accountId: string | null;
  /** El encendido propio. */
  status: string | null;
  /** Lo que de verdad pasa: depende también del conjunto, la campaña y la revisión de Meta. */
  effectiveStatus: string | null;
  dailyMinor: number | null;
  lifetime: boolean;
  /** La campaña de un conjunto; null en una campaña y en un anuncio. */
  campaign: OperateCampaign | null;
  /** El conjunto de un anuncio. */
  adsetId: string | null;
}

/** Centavos de Meta («9900»). 0 es la forma en que Meta dice «no lo lleva este nivel». */
function minor(v: unknown): number | null {
  const n = Number(v);
  return v == null || v === "" || !Number.isInteger(n) || n <= 0 ? null : n;
}

const CAMPAIGN = "id,name,status,effective_status,daily_budget,lifetime_budget";
const FIELDS: Record<OperateLevel, string> = {
  campaign: `account_id,objective,${CAMPAIGN}`,
  adset: `account_id,optimization_goal,${CAMPAIGN},campaign{${CAMPAIGN}}`,
  ad: "account_id,id,name,status,effective_status,adset_id",
};

const campaignOf = (raw: any): OperateCampaign => ({
  id: String(raw.id),
  name: str(raw.name) ?? String(raw.id),
  status: str(raw.status),
  dailyMinor: minor(raw.daily_budget),
  lifetime: minor(raw.lifetime_budget) != null,
});

function targetOf(raw: any, level: OperateLevel): OperateTarget {
  const own = campaignOf(raw);
  return {
    ...own,
    level,
    accountId: accountOf(raw.account_id),
    effectiveStatus: str(raw.effective_status),
    campaign: level === "adset" && str(raw.campaign?.id) ? campaignOf(raw.campaign) : null,
    adsetId: level === "ad" ? str(raw.adset_id) : null,
  };
}

interface SubCall {
  method: "GET" | "POST";
  relative_url: string;
  body?: string;
}

const UNKNOWN_SUB: MetaFail = { ok: false, error: "Meta no contestó por este elemento.", transient: true };

/** Hasta 50 llamadas en una petición, con el resultado de cada una en el mismo orden. */
async function graphBatch(token: string, calls: SubCall[], timeoutMs: number, opts?: MetaWriteOpts): Promise<MetaResult<{ results: MetaResult<{ data: any }>[] }>> {
  const res = await graph({ method: "POST", path: "", token, form: { batch: calls, include_headers: true }, timeoutMs }, opts);
  if (!res.ok) return res;
  const rows: any[] = Array.isArray(res.data) ? res.data : [];
  return {
    ok: true,
    results: calls.map((_, i) => {
      const row = rows[i];
      if (!row || typeof row !== "object") return UNKNOWN_SUB;
      const headers = new Map<string, string>((Array.isArray(row.headers) ? row.headers : []).map((h: any) => [String(h?.name ?? "").toLowerCase(), String(h?.value ?? "")]));
      const usage = metaUsageFrom({ get: (name) => headers.get(name.toLowerCase()) ?? null });
      if (usage) opts?.onUsage?.(usage);
      let body: any = null;
      try {
        body = JSON.parse(String(row.body ?? "null"));
      } catch {
        return UNKNOWN_SUB;
      }
      const code = Number(row.code) || 0;
      return code >= 200 && code < 300 && !body?.error ? { ok: true, data: body } : failFrom(body, code);
    }),
  };
}

function chunks<T>(rows: readonly T[], size = META_BATCH_MAX): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/** Campañas, conjuntos o anuncios tal como están AHORA, uno por id. */
export async function readTargets(
  token: string,
  level: OperateLevel,
  ids: readonly string[],
  opts?: MetaWriteOpts,
): Promise<Map<string, MetaResult<{ target: OperateTarget }>>> {
  const out = new Map<string, MetaResult<{ target: OperateTarget }>>();
  await Promise.all(
    chunks(ids).map(async (part) => {
      const res = await graphBatch(token, part.map((id) => ({ method: "GET", relative_url: `${id}?fields=${encodeURIComponent(FIELDS[level])}` })), 10_000, opts);
      part.forEach((id, i) => {
        const one = res.ok ? res.results[i]! : res;
        if (!one.ok) out.set(id, one);
        else if (!str(one.data?.id) || (level === "ad" && !str(one.data.adset_id))) out.set(id, { ok: false, error: "Meta no devolvió ese elemento." });
        else out.set(id, { ok: true, target: targetOf(one.data, level) });
      });
    }),
  );
  return out;
}

/**
 * Un conjunto con sus anuncios, en UNA llamada: Meta cuenta cada sub-petición
 * contra el límite de la cuenta, y una tanda son 50 anuncios. Los archivados y
 * eliminados no salen en la lista.
 */
export async function readAdSetWithAds(token: string, adsetId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ adset: OperateTarget; ads: Map<string, OperateTarget> }>> {
  const res = await graph({ method: "GET", path: adsetId, token, query: { fields: `${FIELDS.adset},ads.limit(100){${FIELDS.ad}}` }, timeoutMs: 12_000 }, opts);
  if (!res.ok) return res;
  if (!str(res.data?.id)) return { ok: false, error: "Meta no devolvió el conjunto." };
  const ads = new Map<string, OperateTarget>();
  for (const row of Array.isArray(res.data.ads?.data) ? res.data.ads.data : []) if (str(row?.id)) ads.set(String(row.id), targetOf(row, "ad"));
  return { ok: true, adset: targetOf(res.data, "adset"), ads };
}

/** Enciende o pausa varios (hasta 50) en una petición. */
export async function writeStatus(token: string, ids: readonly string[], status: OperateStatus, opts?: MetaWriteOpts): Promise<Map<string, MetaResult<object>>> {
  if (status !== "ACTIVE" && status !== "PAUSED") throw new Error("Estado no permitido.");
  const res = await graphBatch(token, ids.map((id) => ({ method: "POST", relative_url: id, body: `status=${status}` })), 15_000, opts);
  return new Map(
    ids.map((id, i): [string, MetaResult<object>] => {
      const one = res.ok ? res.results[i]! : res;
      if (!one.ok) return [id, one];
      return [id, one.data?.success === false ? { ok: false, error: "Meta no aceptó el cambio." } : { ok: true }];
    }),
  );
}

export interface OperateAccount {
  currency: string | null;
  /** El presupuesto diario mínimo de la cuenta en centavos; null si Meta no lo dio. */
  minDailyMinor: number | null;
}

/** La moneda y el presupuesto diario mínimo de la cuenta. */
export async function readOperateAccount(token: string, accountId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ account: OperateAccount }>> {
  const read = (fields: string) => graph({ method: "GET", path: act(accountId), token, query: { fields }, timeoutMs: 10_000 }, opts);
  let res = await read("currency,min_daily_budget");
  // Sin el mínimo se sigue: si el monto no llega, Meta lo rechaza con sus palabras.
  if (!res.ok && !res.transient) res = await read("currency");
  if (!res.ok) return res;
  return { ok: true, account: { currency: str(res.data?.currency), minDailyMinor: minor(res.data?.min_daily_budget) } };
}

/**
 * Copia una campaña EN PAUSA y sin anuncios (`deep_copy=false`). Meta le pone el
 * nombre de la base con «- Copy»: se cambia después con `renameCampaign`.
 */
export async function copyCampaignPaused(token: string, campaignId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ campaignId: string }>> {
  const res = await graph(
    { method: "POST", path: `${campaignId}/copies`, token, form: { deep_copy: false, status_option: "PAUSED" }, timeoutMs: 20_000 },
    opts,
  );
  if (!res.ok) return res;
  const id = str(res.data?.copied_campaign_id);
  return id ? { ok: true, campaignId: id } : { ok: false, error: "Meta no devolvió la campaña copiada.", transient: true };
}

/** Pone el nombre y, en una CBO, el presupuesto diario (en centavos) de una campaña recién copiada. */
export async function renameCampaign(token: string, campaignId: string, input: { name: string; dailyMinor?: number | null }, opts?: MetaWriteOpts): Promise<MetaResult<object>> {
  const res = await graph(
    { method: "POST", path: campaignId, token, form: { name: input.name, ...(input.dailyMinor ? { daily_budget: input.dailyMinor } : {}) }, timeoutMs: 12_000 },
    opts,
  );
  return res.ok ? { ok: true } : res;
}

export interface AccountCampaign {
  id: string;
  name: string;
  /** La campaña de la que se copió; null si no es una copia. */
  sourceId: string | null;
  /** Cuándo se creó (ms). */
  createdAt: number | null;
}

/** Las campañas activas o en pausa de la cuenta, con la base de la que salió cada copia. */
export async function listAccountCampaigns(token: string, accountId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ campaigns: AccountCampaign[] }>> {
  const res = await graphList(
    {
      method: "GET",
      path: `${act(accountId)}/campaigns`,
      token,
      query: { fields: "id,name,source_campaign_id,created_time", effective_status: JSON.stringify(["ACTIVE", "PAUSED"]), limit: "200" },
      timeoutMs: 12_000,
    },
    opts,
    5,
  );
  if (!res.ok) return res;
  return {
    ok: true,
    campaigns: res.rows
      .filter((c) => str(c?.id))
      .map((c): AccountCampaign => {
        const created = Date.parse(String(c.created_time ?? ""));
        const source = str(c.source_campaign_id);
        return { id: String(c.id), name: str(c.name) ?? String(c.id), sourceId: source && source !== "0" ? source : null, createdAt: Number.isFinite(created) ? created : null };
      }),
  };
}

/** Cuántos conjuntos tiene una campaña (hasta 100). */
export async function countCampaignAdSets(token: string, campaignId: string, opts?: MetaWriteOpts): Promise<MetaResult<{ count: number }>> {
  const res = await graph({ method: "GET", path: `${campaignId}/adsets`, token, query: { fields: "id", limit: "100" }, timeoutMs: 10_000 }, opts);
  return res.ok ? { ok: true, count: Array.isArray(res.data?.data) ? res.data.data.length : 0 } : res;
}
