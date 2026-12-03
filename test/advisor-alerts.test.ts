// Los dos avisos flotantes en una sola vuelta (owner, 02-12-2026: «se está saturando el sistema»). El aviso
// de Yapes y el de «Tu cliente respondió» leían cada uno por su lado cada 15 s: el 55 % de las lecturas de
// Leads. Ahora una vuelta por pestaña trae los dos.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAdvisorAlertsFeed, type AdvisorAlertsFeedDeps } from "@/lib/advisor-alerts-feed";
import { ADVISOR_ALERTS_POLL_MS, type AdvisorAlerts } from "@/lib/advisor-alerts";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

const ALERTS: AdvisorAlerts = {
  yape: [{ id: "y1", storeId: "s1", name: null, phone: "51999999999", cartSummary: null, handoffContext: null, lastInboundAt: null }],
  callbacks: [],
};

function harness(over: Partial<AdvisorAlertsFeedDeps> = {}) {
  const state = { hidden: false, tick: null as null | (() => void), visible: null as null | (() => void), timers: 0, watchers: 0, everyMs: 0 };
  const readFn = vi.fn(async () => ALERTS);
  const feed = createAdvisorAlertsFeed({
    read: readFn,
    isHidden: () => state.hidden,
    every: (ms, fn) => {
      state.everyMs = ms;
      state.tick = fn;
      state.timers += 1;
      return () => {
        state.tick = null;
        state.timers -= 1;
      };
    },
    onVisible: (fn) => {
      state.visible = fn;
      state.watchers += 1;
      return () => {
        state.visible = null;
        state.watchers -= 1;
      };
    },
    ...over,
  });
  return { feed, state, readFn };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("la vuelta compartida", () => {
  it("los dos avisos reciben la misma lectura: una sola petición", async () => {
    const { feed, readFn, state } = harness();
    const yape = vi.fn();
    const callbacks = vi.fn();
    feed.subscribe(yape);
    feed.subscribe(callbacks);
    await settle();
    expect(readFn).toHaveBeenCalledTimes(1);
    expect(yape).toHaveBeenCalledWith(ALERTS);
    expect(callbacks).toHaveBeenCalledWith(ALERTS);
    expect(state.timers).toBe(1);
    expect(state.everyMs).toBe(ADVISOR_ALERTS_POLL_MS);
    expect(ADVISOR_ALERTS_POLL_MS).toBe(15_000);
  });

  it("cada vuelta del reloj pide una vez para los dos", async () => {
    const { feed, readFn, state } = harness();
    const a = vi.fn();
    const b = vi.fn();
    feed.subscribe(a);
    feed.subscribe(b);
    await settle();
    state.tick!();
    await settle();
    state.tick!();
    await settle();
    expect(readFn).toHaveBeenCalledTimes(3);
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
  });

  it("una pregunta en curso no se repite: quien pide mientras tanto recibe la misma", async () => {
    let release!: (value: AdvisorAlerts) => void;
    const readFn = vi.fn(() => new Promise<AdvisorAlerts>((r) => { release = r; }));
    const { feed } = harness({ read: readFn });
    feed.subscribe(() => {});
    const first = feed.refresh();
    const second = feed.refresh();
    expect(first).toBe(second);
    await settle();
    release(ALERTS);
    await expect(first).resolves.toEqual(ALERTS);
    expect(readFn).toHaveBeenCalledTimes(1);
  });

  it("con la pestaña oculta no se pide nada; al volver a ella, en el acto", async () => {
    const { feed, readFn, state } = harness();
    state.hidden = true;
    feed.subscribe(() => {});
    state.tick!();
    await settle();
    expect(readFn).not.toHaveBeenCalled();
    state.hidden = false;
    state.visible!();
    await settle();
    expect(readFn).toHaveBeenCalledTimes(1);
  });

  it("un fallo no llega a los avisos: se quedan con lo que tenían", async () => {
    const listener = vi.fn();
    const { feed } = harness({ read: vi.fn(async () => { throw new Error("red"); }) });
    feed.subscribe(listener);
    await settle();
    expect(listener).not.toHaveBeenCalled();
    await expect(feed.refresh()).resolves.toBeNull();
  });

  it("un fallo síncrono al pedir tampoco rompe la vuelta", async () => {
    const listener = vi.fn();
    const { feed } = harness({ read: (() => { throw new Error("sin función"); }) as never });
    expect(() => feed.subscribe(listener)).not.toThrow();
    await settle();
    expect(listener).not.toHaveBeenCalled();
  });

  it("cuando se va el último aviso, el reloj se para", async () => {
    const { feed, state, readFn } = harness();
    const offA = feed.subscribe(() => {});
    const offB = feed.subscribe(() => {});
    await settle();
    offA();
    expect(state.timers).toBe(1);
    offB();
    expect(state.timers).toBe(0);
    expect(state.watchers).toBe(0);
    await expect(feed.refresh()).resolves.toBeNull();
    expect(readFn).toHaveBeenCalledTimes(1);
  });
});

describe("el servidor y los avisos", () => {
  const actions = flat(read("app/dashboard/leads/actions.ts"));

  it("una sola lectura trae los dos, con una sola sesión y una sola lectura de tiendas", () => {
    expect(actions).toContain("export async function listAdvisorAlerts(): Promise<AdvisorAlerts> {");
    expect(actions).toContain("yapeAlertsFor(ctx.userId, ctx.stores.map((s) => s.id), nowMs).catch(() => null)");
    expect(actions).toContain("callbackReturnsForUser(ctx.userId, ctx.stores, nowMs).catch(() => null)");
    // La sesión se valida con la firma del token, sin otra vuelta al servidor de Auth.
    const ctx = actions.slice(actions.indexOf("async function advisorAlertContext"), actions.indexOf("async function yapeAlertsFor"));
    expect(ctx).toContain("await getCurrentUser()");
    expect(ctx).not.toContain("auth.getUser()");
  });

  it("las lecturas sueltas siguen para las pestañas abiertas con el código anterior", () => {
    const route = read("app/api/leads/read/route.ts");
    expect(route).toContain("listYapeAlerts: z.tuple([]),");
    expect(route).toContain("listCallbackReturns: z.tuple([]),");
    expect(route).toContain("listAdvisorAlerts: z.tuple([]),");
    expect(actions).toContain("export async function listYapeAlerts(): Promise<YapeAlert[]> {");
    expect(actions).toContain("export async function listCallbackReturns(): Promise<CallbackReturn[]> {");
  });

  it("los dos avisos se suscriben a la vuelta y ya no llevan reloj propio", () => {
    for (const file of ["components/yape-alerts.tsx", "components/callback-return-alerts.tsx"]) {
      const src = read(file);
      expect(src, file).toContain("advisorAlertsFeed(listAdvisorAlerts).subscribe(");
      expect(src, file).not.toMatch(/setInterval\(\(\) => void refresh\(\)/);
      expect(src, file).not.toMatch(/\blistYapeAlerts\(\)|\blistCallbackReturns\(\)/);
    }
  });
});
