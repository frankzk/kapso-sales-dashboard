// Meta (Facebook) Marketing / Graph API client — minimal, server-side only.
// Used to list a store's ad accounts so its ad SPEND can later be matched to
// closed COD sales (ROAS). The store's access token is decrypted on demand and
// never reaches the browser. All calls are best-effort and never throw.

/* eslint-disable @typescript-eslint/no-explicit-any */

const GRAPH_BASE = "https://graph.facebook.com/v21.0";

export interface MetaAdAccount {
  id: string; // "act_1234567890"
  accountId: string; // "1234567890"
  name: string;
  currency: string | null;
  status: number | null; // account_status (1 = active, 2 = disabled, …)
  disableReason: number | null; // disable_reason (0 = none; motivo cuando Meta la deshabilita)
}

export type MetaAdAccountsResult =
  | { ok: true; accounts: MetaAdAccount[] }
  | { ok: false; error: string };

/** A store's saved ad account (one of possibly several). */
export interface StoreMetaAdAccount {
  id: string; // "act_1234567890"
  name: string | null;
}

export interface MetaConnectionProbeAccount {
  id: string;
  name: string;
  currency: string | null;
  accessible: boolean;
  insightsOk: boolean;
  spend: number;
  impressions: number;
  reach: number;
  frequency: number | null;
  cpm: number | null;
  error: string | null;
}

export interface MetaConnectionProbe {
  ok: boolean;
  tokenValid: boolean;
  range: { from: string; to: string };
  accounts: MetaConnectionProbeAccount[];
  spendByCurrency: { currency: string; amount: number }[];
  error: string | null;
}

/**
 * Normalize the stored `meta_ad_accounts` jsonb into a clean, deduped list.
 * Back-compat: when the array is empty but a legacy single id exists (migration
 * 0018), it becomes a one-item list. Pure.
 */
export function normalizeMetaAdAccounts(
  raw: unknown,
  legacyId?: string | null,
  legacyName?: string | null,
): StoreMetaAdAccount[] {
  const out: StoreMetaAdAccount[] = [];
  if (Array.isArray(raw)) {
    for (const a of raw) {
      const id = typeof (a as any)?.id === "string" ? (a as any).id.trim() : "";
      if (!id || out.some((x) => x.id === id)) continue;
      const name = typeof (a as any)?.name === "string" ? (a as any).name : null;
      out.push({ id, name });
    }
  }
  if (!out.length && legacyId && legacyId.trim()) {
    out.push({ id: legacyId.trim(), name: legacyName ?? null });
  }
  return out;
}

/**
 * List the ad accounts the token can access (`GET /me/adaccounts`). Returns the
 * accounts on success, or a human error (e.g. an expired/invalid token) without
 * throwing. The token travels as a query param (standard for the Graph API).
 */
export async function listMetaAdAccounts(
  token: string,
  opts?: { fetchImpl?: typeof fetch; baseUrl?: string },
): Promise<MetaAdAccountsResult> {
  if (!token || !token.trim()) return { ok: false, error: "Falta el access token de Meta." };
  const base = (opts?.baseUrl ?? GRAPH_BASE).replace(/\/$/, "");
  const url = new URL(`${base}/me/adaccounts`);
  url.searchParams.set("fields", "id,name,account_id,currency,account_status,disable_reason");
  url.searchParams.set("limit", "200");
  url.searchParams.set("access_token", token.trim());

  const doFetch = opts?.fetchImpl ?? fetch;
  const accounts: MetaAdAccount[] = [];
  // Un token con más de 200 cuentas pagina: sin seguir `paging.next`, una
  // cuenta guardada saldría «no accesible» sin serlo. Tope de 10 páginas.
  let next: string | null = url.toString();
  for (let page = 0; next && page < 10; page++) {
    let res: Response;
    try {
      res = await doFetch(next, { headers: { Accept: "application/json" } });
    } catch (e: any) {
      return { ok: false, error: e?.message ?? "error de red" };
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok || json?.error) {
      return { ok: false, error: json?.error?.message ?? json?.error?.type ?? `HTTP ${res.status}` };
    }
    for (const a of json?.data ?? []) {
      accounts.push({
        id: String(a?.id ?? (a?.account_id ? `act_${a.account_id}` : "")),
        accountId: String(a?.account_id ?? a?.id ?? "").replace(/^act_/, ""),
        name: typeof a?.name === "string" && a.name ? a.name : String(a?.id ?? "Cuenta"),
        currency: typeof a?.currency === "string" ? a.currency : null,
        status: typeof a?.account_status === "number" ? a.account_status : null,
        disableReason: typeof a?.disable_reason === "number" ? a.disable_reason : null,
      });
    }
    const following: unknown = json?.paging?.next;
    next = typeof following === "string" && following !== next ? following : null;
  }
  return { ok: true, accounts };
}

// ── Estado de cada cuenta (owner, 06-12-2026) ──────────────────────────────
// `account_status` y `disable_reason` de la Marketing API, dichos en
// castellano. Solo lectura: lo que Meta dice de la cuenta, no lo que gasta.

export type MetaAccountTone = "ok" | "warn" | "crit" | "neutral";

/** Los códigos de `account_status` de Meta (AdAccount). */
const ACCOUNT_STATUS: Record<number, { label: string; tone: MetaAccountTone; detail?: string }> = {
  1: { label: "Activa", tone: "ok" },
  2: { label: "Deshabilitada", tone: "crit", detail: "Meta la deshabilitó: no entrega anuncios." },
  3: { label: "Con saldo impago", tone: "crit", detail: "Meta frenó la entrega hasta que se pague lo que se debe." },
  7: { label: "En revisión de riesgo", tone: "warn", detail: "Meta está revisando la cuenta; puede frenar la entrega." },
  8: { label: "Pago por liquidar", tone: "warn", detail: "Hay un pago pendiente de liquidar." },
  9: { label: "En periodo de gracia", tone: "warn", detail: "Falló un pago; Meta sigue entregando por unos días." },
  100: { label: "Por cerrar", tone: "warn", detail: "La cuenta está en proceso de cierre." },
  101: { label: "Cerrada", tone: "neutral", detail: "La cuenta está cerrada: no entrega anuncios." },
  201: { label: "Activa", tone: "ok" },
  202: { label: "Cerrada", tone: "neutral", detail: "La cuenta está cerrada: no entrega anuncios." },
};

/** Los códigos de `disable_reason` de Meta (AdAccount), con su nombre en la API. */
const DISABLE_REASON: Record<number, { code: string; label: string }> = {
  1: { code: "ADS_INTEGRITY_POLICY", label: "incumplir las políticas de publicidad" },
  2: { code: "ADS_IP_REVIEW", label: "una revisión de propiedad intelectual" },
  3: { code: "RISK_PAYMENT", label: "un riesgo en el método de pago" },
  4: { code: "GRAY_ACCOUNT_SHUT_DOWN", label: "un cierre de Meta por actividad sospechosa" },
  5: { code: "ADS_AFC_REVIEW", label: "una revisión de Meta" },
  6: { code: "BUSINESS_INTEGRITY_RAR", label: "la integridad del negocio" },
  7: { code: "PERMANENT_CLOSE", label: "un cierre permanente" },
  8: { code: "UNUSED_RESELLER_ACCOUNT", label: "no usarse (cuenta de revendedor)" },
  9: { code: "UNUSED_ACCOUNT", label: "no usarse" },
  10: { code: "UMBRELLA_AD_ACCOUNT", label: "ser una cuenta paraguas" },
  11: { code: "BUSINESS_MANAGER_INTEGRITY_POLICY", label: "las políticas del Business Manager" },
  12: { code: "MISREPRESENTED_AD_ACCOUNT", label: "datos de la cuenta que no corresponden" },
  13: { code: "AOAB_DESHARE_LEGAL_ENTITY", label: "dejar de compartirse la entidad legal" },
  14: { code: "CTX_THREAD_REVIEW", label: "una revisión de Meta" },
  15: { code: "COMPROMISED_AD_ACCOUNT", label: "estar comprometida (posible acceso indebido)" },
};

export interface MetaAccountStatusView {
  label: string;
  tone: MetaAccountTone;
  /** Qué significa, y el motivo de Meta si la deshabilitó. */
  detail: string | null;
}

/** El estado de una cuenta como lo lee el owner. Pure. */
export function metaAccountStatusView(status: number | null, disableReason: number | null): MetaAccountStatusView {
  if (status == null) return { label: "Sin estado", tone: "neutral", detail: "Meta no devolvió el estado de la cuenta." };
  const known = ACCOUNT_STATUS[status];
  const reason = disableReason ? DISABLE_REASON[disableReason] : undefined;
  const why = disableReason
    ? reason
      ? `Motivo de Meta: ${reason.label} (${reason.code}).`
      : `Motivo de Meta: código ${disableReason}.`
    : null;
  if (!known) return { label: `Estado ${status}`, tone: "neutral", detail: why ?? "Meta devolvió un estado que Kapta no conoce." };
  const detail = [known.detail, why].filter(Boolean).join(" ") || null;
  return { label: known.label, tone: known.tone, detail };
}

/** Una cuenta guardada de la tienda, con lo que Meta dice de ella ahora. */
export interface StoreMetaAccountStatus {
  id: string;
  name: string;
  currency: string | null;
  /** false: el token de la tienda ya no ve la cuenta. */
  accessible: boolean;
  status: number | null;
  disableReason: number | null;
}

/**
 * Cruza las cuentas guardadas con las que el token ve (`listMetaAdAccounts`).
 * Una guardada que el token no lista sale como no accesible, nunca como activa.
 * Pure.
 */
export function storeMetaAccountStatuses(
  saved: readonly StoreMetaAdAccount[],
  listed: readonly MetaAdAccount[],
): StoreMetaAccountStatus[] {
  const byId = new Map(listed.map((account) => [account.id, account]));
  return saved.map((s) => {
    const id = s.id.startsWith("act_") ? s.id : `act_${s.id}`;
    const account = byId.get(id);
    return account
      ? { id, name: account.name, currency: account.currency, accessible: true, status: account.status, disableReason: account.disableReason }
      : { id, name: s.name || id, currency: null, accessible: false, status: null, disableReason: null };
  });
}

/**
 * Read-only end-to-end check for the Marketing API connection. It validates
 * the token and then requests real account-level Insights for every saved
 * account, keeping failures isolated and spend separated by currency.
 */
export async function probeMetaConnection(
  token: string,
  selected: StoreMetaAdAccount[],
  range: { from: string; to: string },
  opts?: { fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number },
): Promise<MetaConnectionProbe> {
  const listed = await listMetaAdAccounts(token, opts);
  if (!listed.ok) {
    return { ok: false, tokenValid: false, range, accounts: [], spendByCurrency: [], error: listed.error };
  }
  if (!selected.length) {
    return {
      ok: false,
      tokenValid: true,
      range,
      accounts: [],
      spendByCurrency: [],
      error: "No hay cuentas publicitarias seleccionadas.",
    };
  }

  const base = (opts?.baseUrl ?? GRAPH_BASE).replace(/\/$/, "");
  const doFetch = opts?.fetchImpl ?? fetch;
  const timeoutMs = opts?.timeoutMs ?? 8000;
  const available = new Map(listed.accounts.map((account) => [account.id, account]));
  const accounts = await Promise.all(
    selected.map(async (saved): Promise<MetaConnectionProbeAccount> => {
      const id = saved.id.startsWith("act_") ? saved.id : `act_${saved.id}`;
      const account = available.get(id);
      const failed = (error: string, accessible: boolean, currency: string | null = null): MetaConnectionProbeAccount => ({
        id,
        name: account?.name || saved.name || id,
        currency,
        accessible,
        insightsOk: false,
        spend: 0,
        impressions: 0,
        reach: 0,
        frequency: null,
        cpm: null,
        error,
      });
      if (!account) return failed("La cuenta guardada ya no es accesible con este token.", false);

      const url = new URL(`${base}/${id}/insights`);
      url.searchParams.set("fields", "spend,impressions,reach,frequency,cpm");
      url.searchParams.set("level", "account");
      url.searchParams.set("time_range", JSON.stringify({ since: range.from, until: range.to }));
      url.searchParams.set("access_token", token.trim());
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const response = await doFetch(url.toString(), {
          headers: { Accept: "application/json" },
          signal: ctrl.signal,
        });
        const json: any = await response.json().catch(() => null);
        if (!response.ok || json?.error) {
          return failed(json?.error?.message ?? `Meta respondió HTTP ${response.status}.`, true, account.currency);
        }
        const row = json?.data?.[0] ?? {};
        const numeric = (value: unknown): number => {
          const parsed = Number(value);
          return Number.isFinite(parsed) ? parsed : 0;
        };
        const nullableNumeric = (value: unknown): number | null => {
          if (value == null || value === "") return null;
          const parsed = Number(value);
          return Number.isFinite(parsed) ? parsed : null;
        };
        return {
          id,
          name: account.name,
          currency: account.currency,
          accessible: true,
          insightsOk: true,
          spend: numeric(row.spend),
          impressions: numeric(row.impressions),
          reach: numeric(row.reach),
          frequency: nullableNumeric(row.frequency),
          cpm: nullableNumeric(row.cpm),
          error: null,
        };
      } catch (error: any) {
        return failed(
          error?.name === "AbortError" ? "La consulta de Insights agotó el tiempo." : error?.message ?? "Error de red.",
          true,
          account.currency,
        );
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  const totals = new Map<string, number>();
  for (const account of accounts) {
    if (!account.insightsOk) continue;
    const currency = account.currency || "Sin moneda";
    totals.set(currency, (totals.get(currency) ?? 0) + account.spend);
  }
  const spendByCurrency = [...totals.entries()].map(([currency, amount]) => ({
    currency,
    amount: Math.round(amount * 100) / 100,
  }));
  const ok = accounts.every((account) => account.accessible && account.insightsOk);
  return {
    ok,
    tokenValid: true,
    range,
    accounts,
    spendByCurrency,
    error: ok ? null : "Una o más cuentas no pudieron consultar Insights.",
  };
}

/** Lo que una cuenta entregó en el historial de Kapta (`meta_ad_insights_daily`). */
export interface MetaAccountDelivery {
  /** Gasto del rango en la moneda de la cuenta; null si mezcla monedas. */
  spend: number | null;
  currency: string | null;
  /** El último día del rango con una fila de Meta (impresiones o gasto). */
  lastDate: string | null;
}

/**
 * Suma, por cuenta, las filas por anuncio de `meta_ad_performance`. Meta solo
 * devuelve filas de los días con entrega, así que una cuenta sin filas no
 * entregó nada en el rango. Las claves son el id sin «act_», como en Insights.
 * Pure.
 */
export function summarizeAccountDelivery(
  rows: readonly { account_id?: unknown; currency?: unknown; spend?: unknown; last_date?: unknown }[],
): Map<string, MetaAccountDelivery> {
  const out = new Map<string, MetaAccountDelivery & { currencies: Set<string>; total: number }>();
  for (const row of rows) {
    const id = typeof row.account_id === "string" ? row.account_id.replace(/^act_/, "") : "";
    if (!id) continue;
    const entry = out.get(id) ?? { spend: 0, currency: null, lastDate: null, currencies: new Set<string>(), total: 0 };
    const spend = Number(row.spend);
    entry.total += Number.isFinite(spend) ? spend : 0;
    if (typeof row.currency === "string" && row.currency) entry.currencies.add(row.currency.toUpperCase());
    const last = typeof row.last_date === "string" ? row.last_date.slice(0, 10) : null;
    if (last && (!entry.lastDate || last > entry.lastDate)) entry.lastDate = last;
    out.set(id, entry);
  }
  return new Map(
    [...out.entries()].map(([id, e]) => [
      id,
      {
        spend: e.currencies.size > 1 ? null : Math.round(e.total * 100) / 100,
        currency: e.currencies.size === 1 ? [...e.currencies][0]! : null,
        lastDate: e.lastDate,
      },
    ]),
  );
}

/** A resolved Meta ad → the row shape stored in `meta_ads` (real names + status). */
export interface MetaAdRow {
  ad_id: string;
  account_id: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  objective: string | null;
  adset_id: string | null;
  adset_name: string | null;
  ad_name: string | null;
  status: string | null; // effective_status snapshot (ACTIVE/PAUSED/…)
}

/**
 * Resolve Meta `ad_id`s → their real ad / adset / campaign names via the Graph
 * API (`GET /<ad_id>?fields=…`). One request per id (robust: a deleted/forbidden
 * ad just yields null instead of poisoning a whole batch), run concurrently.
 * Best-effort: unresolved ids are omitted and never throw. `access_token` travels
 * as a query param (standard for the Graph API); a short timeout per id keeps a
 * slow API from hanging the sync. Cap the id list at the call site.
 */
export async function fetchMetaAdMeta(
  token: string,
  adIds: string[],
  opts?: { fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number },
): Promise<MetaAdRow[]> {
  if (!token?.trim() || !adIds.length) return [];
  const base = (opts?.baseUrl ?? GRAPH_BASE).replace(/\/$/, "");
  const doFetch = opts?.fetchImpl ?? fetch;
  const timeMs = opts?.timeoutMs ?? 6000;
  const fields = "name,effective_status,account_id,adset{id,name},campaign{id,name,objective}";

  const rows = await Promise.all(
    adIds.map(async (id): Promise<MetaAdRow | null> => {
      const url = new URL(`${base}/${encodeURIComponent(id)}`);
      url.searchParams.set("fields", fields);
      url.searchParams.set("access_token", token.trim());
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeMs);
      try {
        const res = await doFetch(url.toString(), { headers: { Accept: "application/json" }, signal: ctrl.signal });
        const a: any = await res.json().catch(() => null);
        if (!res.ok || !a || a.error) return null; // deleted / no access / error → skip
        return {
          ad_id: id,
          account_id: a.account_id ? String(a.account_id).replace(/^act_/, "") : null,
          campaign_id: a.campaign?.id ?? null,
          campaign_name: a.campaign?.name ?? null,
          objective: a.campaign?.objective ?? null,
          adset_id: a.adset?.id ?? null,
          adset_name: a.adset?.name ?? null,
          ad_name: typeof a.name === "string" ? a.name : null,
          status: a.effective_status ?? null,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return rows.filter((r): r is MetaAdRow => r != null);
}

/**
 * Total ad SPEND across the given ad accounts for a date range (the cost half of
 * ROAS), summed at the account level via `GET /act_<id>/insights?fields=spend`.
 * Best-effort: returns null on any failure (bad token, network, timeout) so the
 * dashboard shows "—" for ROAS instead of breaking. `accountIds` accept "act_…"
 * or bare numeric ids. A short AbortController timeout keeps a slow Graph API
 * from hanging the render.
 */
export async function fetchMetaSpend(
  token: string,
  accountIds: string[],
  range: { from: string; to: string },
  opts?: { fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number },
): Promise<number | null> {
  if (!token?.trim() || !accountIds.length) return null;
  const base = (opts?.baseUrl ?? GRAPH_BASE).replace(/\/$/, "");
  const doFetch = opts?.fetchImpl ?? fetch;
  const timeMs = opts?.timeoutMs ?? 4000;

  const spends = await Promise.all(
    accountIds.map(async (raw) => {
      const act = raw.startsWith("act_") ? raw : `act_${raw}`;
      const url = new URL(`${base}/${act}/insights`);
      url.searchParams.set("fields", "spend");
      url.searchParams.set("level", "account");
      url.searchParams.set("time_range", JSON.stringify({ since: range.from, until: range.to }));
      url.searchParams.set("access_token", token.trim());
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeMs);
      try {
        const res = await doFetch(url.toString(), { headers: { Accept: "application/json" }, signal: ctrl.signal });
        const json: any = await res.json().catch(() => null);
        if (!res.ok || json?.error) return null;
        const spend = Number(json?.data?.[0]?.spend);
        return Number.isFinite(spend) ? spend : 0;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  // If every account failed, we truly have no data → null; otherwise sum the ok ones.
  if (spends.every((s) => s == null)) return null;
  return Math.round(spends.reduce((sum: number, s) => sum + (s ?? 0), 0) * 100) / 100;
}
