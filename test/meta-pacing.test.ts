// El ritmo con el que Kapta crea en una cuenta publicitaria de Meta (MOM §17.9,
// owner 30-12-2026; 0394): un turno a la vez, 28 creaciones por ventana de 5
// minutos, la pausa por uso y las frenadas de Meta.

import { describe, expect, it } from "vitest";
import {
  EMPTY_PACE_ROW,
  META_PACE,
  PACE_GIVE_UP,
  createAccountPacer,
  metaPauseKind,
  paceDecision,
  pauseMs,
  usagePauseMs,
} from "@/lib/meta-pacing";
import { memoryPacing } from "./helpers/meta-pacing-store";

const ACCOUNT = "251738230603809";
const T0 = Date.parse("2026-12-30T15:00:00Z");
const MIN = 60_000;

function setup() {
  const clock = { t: T0 };
  const store = memoryPacing();
  let n = 0;
  const pacer = createAccountPacer(store, { now: () => clock.t, newTicket: () => `t${++n}` });
  /** Una creación entera: turno, llamada y suelta. */
  const create = async () => {
    const turn = await pacer.claim(ACCOUNT, true);
    if (turn.ok) await pacer.release(ACCOUNT, turn.ticket, true);
    return turn;
  };
  return { clock, store, pacer, create };
}

describe("qué errores son de la cuenta entera", () => {
  it("31 o 3858385 es la retención; los de límite y el 429, límite; 190, el token", () => {
    expect(metaPauseKind({ code: 31, subcode: 3858385 })).toBe("hold");
    expect(metaPauseKind({ code: 31 })).toBe("hold");
    expect(metaPauseKind({ code: 100, subcode: 3858385 })).toBe("hold");
    for (const code of [4, 17, 32, 613, 80000, 80003, 80004, 80014]) expect(metaPauseKind({ code })).toBe("limit");
    expect(metaPauseKind({ status: 429 })).toBe("limit");
    expect(metaPauseKind({ code: 190, status: 401 })).toBe("token");
    for (const code of [1, 2, 100, 200, 368, 80015, 79999]) expect(metaPauseKind({ code, status: 400 })).toBeNull();
    expect(metaPauseKind({ status: 503 })).toBeNull();
  });

  it("la retención espera media hora, una, dos, cuatro y hasta seis", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => pauseMs("hold", n) / MIN)).toEqual([30, 60, 120, 240, 360, 360]);
  });

  it("el límite espera lo que diga Meta, o se dobla hasta una hora", () => {
    expect(pauseMs("limit", 1, 12 * MIN)).toBe(12 * MIN + 30_000);
    expect([1, 2, 3, 4, 5, 6].map((n) => pauseMs("limit", n) / MIN)).toEqual([5, 10, 20, 40, 60, 60]);
  });
});

describe("30 creaciones en 5 minutos", () => {
  it("pasa 28 y a la siguiente dice cuándo hay lugar", async () => {
    const { clock, create } = setup();
    for (let i = 0; i < META_PACE.maxCreations; i++) {
      expect((await create()).ok).toBe(true);
      clock.t += META_PACE.gapMs;
    }
    const blocked = await create();
    expect(blocked).toMatchObject({ ok: false, brief: false, wait: { kind: "pace", until: T0 + META_PACE.windowMs } });
    // La ventana es móvil: al salir la primera entra una, no veintiocho.
    clock.t = T0 + META_PACE.windowMs;
    expect((await create()).ok).toBe(true);
    clock.t += META_PACE.gapMs - 1;
    expect((await create()).ok).toBe(false);
  });

  it("entre dos creaciones hay al menos 5 segundos; una edición no cuenta ni espera", async () => {
    const { clock, pacer, create, store } = setup();
    await create();
    clock.t += 1_000;
    expect(await create()).toMatchObject({ ok: false, brief: true, wait: { until: T0 + META_PACE.gapMs } });
    const edit = await pacer.claim(ACCOUNT, false);
    expect(edit.ok).toBe(true);
    expect(store.rows.get(ACCOUNT)!.recent).toHaveLength(1);
  });

  it("cada cuenta lleva su propia cuenta", async () => {
    const { pacer, store } = setup();
    store.seed(ACCOUNT, { recent: Array.from({ length: 28 }, (_, i) => T0 - i) });
    expect((await pacer.claim(ACCOUNT, true)).ok).toBe(false);
    expect((await pacer.claim("999", true)).ok).toBe(true);
  });
});

describe("un turno a la vez", () => {
  it("mientras uno crea, otro no; al soltarlo, sí", async () => {
    const { clock, pacer } = setup();
    const a = await pacer.claim(ACCOUNT, true);
    clock.t += META_PACE.gapMs;
    expect(await pacer.claim(ACCOUNT, false)).toMatchObject({ ok: false, brief: true });
    await pacer.release(ACCOUNT, (a as { ticket: string }).ticket, true);
    expect((await pacer.claim(ACCOUNT, true)).ok).toBe(true);
  });

  it("diez a la vez: entra uno solo", async () => {
    const { store } = setup();
    // Cada uno con su propio ritmo, como en procesos distintos sobre la misma base.
    const all = await Promise.all(Array.from({ length: 10 }, () => createAccountPacer(store, { now: () => T0 }).claim(ACCOUNT, true)));
    expect(all.filter((c) => c.ok)).toHaveLength(1);
    expect(store.rows.get(ACCOUNT)!.recent).toHaveLength(1);
  });

  it("si quien tenía el turno murió, se suelta solo; y uno viejo no suelta el del nuevo", async () => {
    const { clock, pacer, store } = setup();
    await pacer.claim(ACCOUNT, true);
    clock.t += META_PACE.lockMs + 1;
    expect((await pacer.claim(ACCOUNT, true)).ok).toBe(true);
    await pacer.release(ACCOUNT, "t1", true);
    expect(store.rows.get(ACCOUNT)!.lockHolder).toBe("t2");
  });
});

describe("la pausa por uso", () => {
  it("nada hasta el 75 %; de ahí, de 30 segundos a 5 minutos, o lo que diga Meta", () => {
    expect(usagePauseMs({ pct: 74.9, regainMs: 0 })).toBe(0);
    expect(usagePauseMs({ pct: 75, regainMs: 0 })).toBe(30_000);
    expect(usagePauseMs({ pct: 87.5, regainMs: 0 })).toBe(165_000);
    expect(usagePauseMs({ pct: 100, regainMs: 0 })).toBe(5 * MIN);
    expect(usagePauseMs({ pct: 100, regainMs: 20 * MIN })).toBe(20 * MIN);
  });

  it("después de una creación con la cuenta cerca del límite, todos esperan", async () => {
    const { clock, pacer } = setup();
    const turn = await pacer.claim(ACCOUNT, true);
    pacer.observe(ACCOUNT, { pct: 80, regainMs: 0 });
    await pacer.release(ACCOUNT, (turn as { ticket: string }).ticket, true);
    const held = await pacer.held(ACCOUNT);
    expect(held).toMatchObject({ kind: "usage", until: T0 + 84_000 });
    clock.t = held!.until;
    expect(await pacer.held(ACCOUNT)).toBeNull();
  });
});

describe("cuando Meta frena la cuenta", () => {
  it("la retención frena todo, se alarga si insiste y se olvida cuando algo sale bien", async () => {
    const { clock, pacer, create, store } = setup();
    const first = await pacer.pause(ACCOUNT, "hold", "Autentica tu cuenta");
    expect(first).toMatchObject({ until: T0 + 30 * MIN, giveUp: false });
    expect(first.reason).toContain("Ads Manager");
    expect(await create()).toMatchObject({ ok: false, wait: { kind: "hold" } });
    // Otra llamada que ya estaba en vuelo y falla igual no cuenta dos veces.
    expect((await pacer.pause(ACCOUNT, "hold", "x")).until).toBe(T0 + 30 * MIN);
    clock.t = first.until;
    expect((await pacer.pause(ACCOUNT, "hold", "x")).until).toBe(clock.t + 60 * MIN);
    clock.t += 60 * MIN;
    expect((await create()).ok).toBe(true);
    expect(store.rows.get(ACCOUNT)!.strikes).toBe(0);
  });

  it("deja de insistir tras cerca de un día", async () => {
    const { clock, pacer } = setup();
    let last = await pacer.pause(ACCOUNT, "hold", "x");
    for (let i = 1; !last.giveUp; i++) {
      expect(i).toBeLessThan(20);
      clock.t = last.until;
      last = await pacer.pause(ACCOUNT, "hold", "x");
    }
    expect((clock.t - T0) / (60 * MIN)).toBeCloseTo(25.5, 1);
    expect(PACE_GIVE_UP.hold).toBe(8);
  });

  it("una persona puede reanudar la retención y el token, no un límite de llamadas", async () => {
    const { pacer } = setup();
    await pacer.pause(ACCOUNT, "limit", "x");
    await pacer.resume(ACCOUNT);
    expect(await pacer.held(ACCOUNT)).toMatchObject({ kind: "limit" });
    await pacer.pause("999", "token", "x");
    await pacer.resume("999");
    expect(await pacer.held("999")).toBeNull();
  });

  it("la decisión no cambia la fila", () => {
    const row = { ...EMPTY_PACE_ROW, recent: [T0 - 1] };
    paceDecision(row, T0, true);
    expect(row).toEqual({ ...EMPTY_PACE_ROW, recent: [T0 - 1] });
  });
});
