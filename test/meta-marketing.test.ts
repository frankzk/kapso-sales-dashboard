import { describe, it, expect } from "vitest";
import {
  fetchMetaAdMeta,
  fetchMetaSpend,
  listMetaAdAccounts,
  metaAccountStatusView,
  normalizeMetaAdAccounts,
  probeMetaConnection,
  storeMetaAccountStatuses,
  summarizeAccountDelivery,
  type MetaAdAccount,
} from "@/lib/meta-marketing";

function fakeFetch(status: number, json: unknown, capture?: (url: string) => void) {
  return (async (url: string) => {
    capture?.(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => json,
    };
  }) as unknown as typeof fetch;
}

describe("listMetaAdAccounts", () => {
  it("requests /me/adaccounts with the token and parses the accounts", async () => {
    let seen = "";
    const res = await listMetaAdAccounts("TOK123", {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: fakeFetch(
        200,
        {
          data: [
            { id: "act_111", account_id: "111", name: "Aurela Ads", currency: "PEN", account_status: 1 },
            { id: "act_222", account_id: "222", name: "Kenku Ads", currency: "PEN", account_status: 1 },
          ],
        },
        (u) => (seen = u),
      ),
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.accounts).toHaveLength(2);
      expect(res.accounts[0]).toMatchObject({ id: "act_111", accountId: "111", name: "Aurela Ads", currency: "PEN" });
    }
    expect(seen).toContain("/me/adaccounts");
    expect(new URL(seen).searchParams.get("access_token")).toBe("TOK123");
    expect(new URL(seen).searchParams.get("fields")).toContain("account_status");
  });

  it("surfaces a Meta API error (invalid token) without throwing", async () => {
    const res = await listMetaAdAccounts("bad", {
      fetchImpl: fakeFetch(400, { error: { message: "Invalid OAuth access token." } }),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("Invalid OAuth");
  });

  it("returns not-ok for an empty token (no request)", async () => {
    let called = false;
    const res = await listMetaAdAccounts("", { fetchImpl: fakeFetch(200, {}, () => (called = true)) });
    expect(res.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("normalizeMetaAdAccounts (multi-account, with back-compat)", () => {
  it("parses + dedupes the jsonb array of {id,name}", () => {
    const out = normalizeMetaAdAccounts([
      { id: "act_1", name: "Aurela" },
      { id: "act_2", name: "Kenku" },
      { id: "act_1", name: "dup" }, // dropped
      { id: "  ", name: "blank" }, // dropped
    ]);
    expect(out).toEqual([
      { id: "act_1", name: "Aurela" },
      { id: "act_2", name: "Kenku" },
    ]);
  });

  it("falls back to the legacy single id/name when the array is empty", () => {
    expect(normalizeMetaAdAccounts([], "act_9", "Legacy")).toEqual([{ id: "act_9", name: "Legacy" }]);
    expect(normalizeMetaAdAccounts(null, "act_9", null)).toEqual([{ id: "act_9", name: null }]);
  });

  it("returns [] for garbage / nothing set", () => {
    expect(normalizeMetaAdAccounts(undefined)).toEqual([]);
    expect(normalizeMetaAdAccounts("nope")).toEqual([]);
    expect(normalizeMetaAdAccounts([{ name: "no id" }])).toEqual([]);
  });
});

describe("probeMetaConnection", () => {
  function probeFetch(options?: { failAccount?: string }) {
    return (async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/me/adaccounts")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: "act_1", account_id: "1", name: "Kenku Col 1", currency: "COP", account_status: 1 },
              { id: "act_2", account_id: "2", name: "Kenku Perú", currency: "USD", account_status: 1 },
            ],
          }),
        };
      }
      const id = /act_([^/]+)\/insights/.exec(parsed.pathname)?.[1];
      if (id === options?.failAccount) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ error: { message: "Missing ads_read permission." } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ spend: id === "1" ? "100" : "25.50", impressions: "1200", reach: "800", frequency: "1.5", cpm: "10" }],
        }),
      };
    }) as unknown as typeof fetch;
  }

  it("validates selected accounts and keeps spend separated by currency", async () => {
    const result = await probeMetaConnection(
      "TOK",
      [{ id: "act_1", name: "Kenku Col 1" }, { id: "act_2", name: "Kenku Perú" }],
      { from: "2026-07-22", to: "2026-07-28" },
      { baseUrl: "https://graph.test/v21.0", fetchImpl: probeFetch() },
    );
    expect(result.ok).toBe(true);
    expect(result.accounts).toHaveLength(2);
    expect(result.spendByCurrency).toEqual([
      { currency: "COP", amount: 100 },
      { currency: "USD", amount: 25.5 },
    ]);
  });

  it("reports an Insights permission failure only on the affected account", async () => {
    const result = await probeMetaConnection(
      "TOK",
      [{ id: "act_1", name: "Kenku Col 1" }, { id: "act_2", name: "Kenku Perú" }],
      { from: "2026-07-22", to: "2026-07-28" },
      { baseUrl: "https://graph.test/v21.0", fetchImpl: probeFetch({ failAccount: "2" }) },
    );
    expect(result.ok).toBe(false);
    expect(result.tokenValid).toBe(true);
    expect(result.accounts[0]?.insightsOk).toBe(true);
    expect(result.accounts[1]?.error).toContain("ads_read");
  });

  it("requires at least one saved account after validating the token", async () => {
    const result = await probeMetaConnection(
      "TOK",
      [],
      { from: "2026-07-22", to: "2026-07-28" },
      { baseUrl: "https://graph.test/v21.0", fetchImpl: probeFetch() },
    );
    expect(result.tokenValid).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No hay cuentas");
  });
});

describe("fetchMetaSpend", () => {
  function spendFetch(byAccount: Record<string, number>, capture?: (url: string) => void) {
    return (async (url: string) => {
      capture?.(url);
      const act = /act_([^/]+)\/insights/.exec(url)?.[1] ?? "";
      const spend = byAccount[act];
      return {
        ok: spend !== undefined,
        status: spend !== undefined ? 200 : 400,
        json: async () => (spend !== undefined ? { data: [{ spend: String(spend) }] } : { error: { message: "bad" } }),
      };
    }) as unknown as typeof fetch;
  }

  it("sums spend across accounts for the range", async () => {
    const seen: string[] = [];
    const total = await fetchMetaSpend("TOK", ["act_111", "222"], { from: "2026-07-01", to: "2026-07-06" }, {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: spendFetch({ "111": 120.5, "222": 80 }, (u) => seen.push(u)),
    });
    expect(total).toBe(200.5);
    expect(seen[0]).toContain("act_111/insights");
    expect(seen[0]).toContain("time_range=");
    expect(seen[1]).toContain("act_222/insights"); // bare id gets act_ prefix
  });

  it("returns null when no accounts or no token", async () => {
    expect(await fetchMetaSpend("", ["act_1"], { from: "a", to: "b" })).toBeNull();
    expect(await fetchMetaSpend("T", [], { from: "a", to: "b" })).toBeNull();
  });

  it("returns null when every account errors, but sums the ok ones otherwise", async () => {
    const allBad = await fetchMetaSpend("T", ["act_9"], { from: "a", to: "b" }, {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: spendFetch({}),
    });
    expect(allBad).toBeNull();
    const partial = await fetchMetaSpend("T", ["act_1", "act_2"], { from: "a", to: "b" }, {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: spendFetch({ "1": 50 }), // act_2 errors → counts as 0, not null
    });
    expect(partial).toBe(50);
  });
});

describe("fetchMetaAdMeta", () => {
  function adFetch(byId: Record<string, any>, capture?: (url: string) => void) {
    return (async (url: string) => {
      capture?.(url);
      const id = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
      const a = byId[id];
      const ok = a !== undefined && !a?.error;
      return { ok, status: ok ? 200 : 400, json: async () => a ?? { error: { message: "not found" } } };
    }) as unknown as typeof fetch;
  }

  it("resolves ad_ids to real ad / adset / campaign names", async () => {
    const seen: string[] = [];
    const rows = await fetchMetaAdMeta("TOK", ["111", "222"], {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: adFetch(
        {
          "111": {
            name: "mochila viral 81 9:16",
            effective_status: "ACTIVE",
            account_id: "act_999",
            adset: { id: "as1", name: "Conjunto A" },
            campaign: { id: "c1", name: "CBO Nail", objective: "OUTCOME_ENGAGEMENT" },
          },
          "222": { name: "Madera 3", effective_status: "PAUSED", account_id: "999", campaign: { id: "c1", name: "CBO Nail" } },
        },
        (u) => seen.push(u),
      ),
    });
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.ad_id === "111")).toMatchObject({
      ad_name: "mochila viral 81 9:16",
      status: "ACTIVE",
      account_id: "999", // act_ prefix stripped
      adset_id: "as1",
      adset_name: "Conjunto A",
      campaign_name: "CBO Nail",
      objective: "OUTCOME_ENGAGEMENT",
    });
    expect(rows.find((r) => r.ad_id === "222")!.adset_id).toBeNull(); // no adset in the response
    expect(seen[0]).toContain("/v21.0/111?");
    expect(seen[0]).toContain("access_token=TOK");
  });

  it("omits ids that error (deleted / no access) without throwing", async () => {
    const rows = await fetchMetaAdMeta("TOK", ["ok", "bad"], {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: adFetch({ ok: { name: "Anuncio", account_id: "1" } }), // "bad" absent → 400
    });
    expect(rows.map((r) => r.ad_id)).toEqual(["ok"]);
  });

  it("returns [] for empty inputs", async () => {
    expect(await fetchMetaAdMeta("", ["1"])).toEqual([]);
    expect(await fetchMetaAdMeta("T", [])).toEqual([]);
  });
});

// ── Estado de cada cuenta en Ajustes (owner, 06-12-2026) ────────────────────

describe("listMetaAdAccounts › estado y páginas", () => {
  it("pide disable_reason y lo devuelve con el estado", async () => {
    let seen = "";
    const res = await listMetaAdAccounts("TOK", {
      baseUrl: "https://graph.test/v21.0",
      fetchImpl: fakeFetch(
        200,
        { data: [{ id: "act_9", account_id: "9", name: "Per 3", currency: "USD", account_status: 2, disable_reason: 1 }] },
        (u) => (seen = u),
      ),
    });
    expect(new URL(seen).searchParams.get("fields")).toContain("disable_reason");
    expect(res.ok && res.accounts[0]).toMatchObject({ id: "act_9", status: 2, disableReason: 1, currency: "USD" });
  });

  it("sigue paging.next: una cuenta de la página 2 no sale «sin acceso»", async () => {
    const pages: Record<string, unknown> = {
      first: { data: [{ id: "act_1", account_id: "1", name: "Uno", account_status: 1 }], paging: { next: "https://graph.test/v21.0/next-page" } },
      "https://graph.test/v21.0/next-page": { data: [{ id: "act_2", account_id: "2", name: "Dos", account_status: 1 }] },
    };
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => pages[url] ?? pages.first };
    }) as unknown as typeof fetch;
    const res = await listMetaAdAccounts("TOK", { baseUrl: "https://graph.test/v21.0", fetchImpl });
    expect(res.ok && res.accounts.map((a) => a.id)).toEqual(["act_1", "act_2"]);
    expect(urls).toHaveLength(2);
  });

  it("no se queda en un bucle si Meta repite la misma página", async () => {
    let calls = 0;
    const fetchImpl = (async (url: string) => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ data: [], paging: { next: url } }) };
    }) as unknown as typeof fetch;
    const res = await listMetaAdAccounts("TOK", { baseUrl: "https://graph.test/v21.0", fetchImpl });
    expect(res.ok).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("metaAccountStatusView", () => {
  it("activa: ok y sin detalle", () => {
    expect(metaAccountStatusView(1, 0)).toEqual({ label: "Activa", tone: "ok", detail: null });
  });

  it("deshabilitada: crit, con el motivo de Meta en castellano y su código", () => {
    const v = metaAccountStatusView(2, 1);
    expect(v.label).toBe("Deshabilitada");
    expect(v.tone).toBe("crit");
    expect(v.detail).toContain("Motivo de Meta:");
    expect(v.detail).toMatch(/\(ADS_INTEGRITY_POLICY\)/);
  });

  it("periodo de gracia y saldo impago no se confunden", () => {
    expect(metaAccountStatusView(9, null).tone).toBe("warn");
    expect(metaAccountStatusView(3, null).tone).toBe("crit");
  });

  it("un estado o motivo desconocido se dice tal cual, sin inventar", () => {
    expect(metaAccountStatusView(55, null)).toMatchObject({ label: "Estado 55", tone: "neutral" });
    expect(metaAccountStatusView(2, 99).detail).toContain("código 99");
    expect(metaAccountStatusView(null, null).label).toBe("Sin estado");
  });
});

describe("storeMetaAccountStatuses", () => {
  const listed: MetaAdAccount[] = [
    { id: "act_1", accountId: "1", name: "Per 1", currency: "USD", status: 1, disableReason: 0 },
    { id: "act_2", accountId: "2", name: "Per 2", currency: "PEN", status: 2, disableReason: 1 },
  ];

  it("cruza las cuentas guardadas con lo que Meta lista, en el orden guardado", () => {
    const out = storeMetaAccountStatuses([{ id: "act_2", name: "x" }, { id: "1", name: null }], listed);
    expect(out.map((a) => [a.id, a.accessible, a.status])).toEqual([
      ["act_2", true, 2],
      ["act_1", true, 1],
    ]);
    expect(out[0]!.name).toBe("Per 2");
  });

  it("una cuenta guardada que el token ya no ve sale sin acceso, con su nombre guardado", () => {
    const [a] = storeMetaAccountStatuses([{ id: "act_3", name: "Per 3" }], listed);
    expect(a).toEqual({ id: "act_3", name: "Per 3", currency: null, accessible: false, status: null, disableReason: null });
  });
});

describe("summarizeAccountDelivery", () => {
  it("suma el gasto por cuenta (sin act_) y guarda el último día con entrega", () => {
    const out = summarizeAccountDelivery([
      { account_id: "111", currency: "USD", spend: 10.5, last_date: "2026-12-03" },
      { account_id: "act_111", currency: "usd", spend: "4.5", last_date: "2026-12-05" },
      { account_id: "222", currency: "PEN", spend: 20, last_date: null },
    ]);
    expect(out.get("111")).toEqual({ spend: 15, currency: "USD", lastDate: "2026-12-05" });
    expect(out.get("222")).toEqual({ spend: 20, currency: "PEN", lastDate: null });
  });

  it("no suma dos monedas en una misma cuenta: spend null", () => {
    const out = summarizeAccountDelivery([
      { account_id: "1", currency: "USD", spend: 1, last_date: "2026-12-01" },
      { account_id: "1", currency: "PEN", spend: 1, last_date: "2026-12-01" },
    ]);
    expect(out.get("1")).toMatchObject({ spend: null, currency: null });
  });

  it("ignora filas sin cuenta", () => {
    expect(summarizeAccountDelivery([{ spend: 5 }]).size).toBe(0);
  });
});
