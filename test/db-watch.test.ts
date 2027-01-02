import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  formatDbAlerts,
  isQuietHour,
  lowMemory,
  markTold,
  newestState,
  parseDbMetrics,
  watchStep,
  type DbMemory,
  type DbReading,
  type DbWatchState,
} from "@/lib/db-watch";
import { readMemory, readPulse, runDbWatch, type WatchCache } from "@/lib/db-watch-server";

const root = (f: string) => readFileSync(resolve(process.cwd(), f), "utf8");
const GB = 1024 ** 3;

/** 30-12-2026, hora de Lima. */
const lima = (hhmm: string, day = "2026-12-30") => new Date(`${day}T${hhmm}:00-05:00`).toISOString();
const BOOT = lima("06:00");

const memory = (over: Partial<DbMemory> = {}): DbMemory => ({
  totalMb: 3800, availableMb: 1900, swapTotalMb: 1024, swapUsedMb: 200,
  committedMb: 3400, commitLimitMb: 4900, load1: 0.5, cpus: 2, ...over,
});
const reading = (at: string, over: Partial<DbReading> = {}): DbReading => ({
  at, alive: true, startedAt: BOOT, connections: 30, maxConnections: 120, memory: memory(), ...over,
});

/** Varias pasadas seguidas en las que todo aviso sale. */
function play(readings: DbReading[], start: DbWatchState | null = null) {
  let state = start;
  const told: { at: string; kinds: string[] }[] = [];
  for (const r of readings) {
    const step = watchStep(state, r);
    if (step.alerts.length) told.push({ at: r.at, kinds: step.alerts.map((a) => a.kind) });
    state = markTold(step.state, step.alerts);
  }
  return { state: state!, told };
}
const every5 = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from) + i * 300_000).toISOString());

const METRICS = `# HELP node_memory_MemTotal_bytes Memory
# TYPE node_memory_MemTotal_bytes gauge
node_memory_MemTotal_bytes{supabase_project_ref="abc",service_type="db"} ${4 * GB}
node_memory_MemAvailable_bytes{supabase_project_ref="abc",service_type="db"} 2.147483648e+09
node_memory_SwapTotal_bytes{supabase_project_ref="abc",service_type="db"} ${GB}
node_memory_SwapFree_bytes{supabase_project_ref="abc",service_type="db"} ${GB / 4}
node_memory_Committed_AS_bytes{supabase_project_ref="abc",service_type="db"} ${5 * GB}
node_memory_Committed_AS_bytes{supabase_project_ref="abc",service_type="gotrue"} 1
node_memory_CommitLimit_bytes{supabase_project_ref="abc",service_type="db"} ${5 * GB}
node_load1{supabase_project_ref="abc",service_type="db"} 1.25
node_cpu_seconds_total{supabase_project_ref="abc",service_type="db",cpu="0",mode="idle"} 10
node_cpu_seconds_total{supabase_project_ref="abc",service_type="db",cpu="0",mode="user"} 10
node_cpu_seconds_total{supabase_project_ref="abc",service_type="db",cpu="1",mode="idle"} 10
pg_database_size_bytes{x="node_memory"} 3
`;

describe("las métricas de Supabase", () => {
  it("saca memoria, carga y procesadores de la base, no de otro servicio", () => {
    expect(parseDbMetrics(METRICS)).toEqual({
      totalMb: 4096, availableMb: 2048, swapTotalMb: 1024, swapUsedMb: 768,
      committedMb: 5120, commitLimitMb: 5120, load1: 1.25, cpus: 2,
    });
  });

  it("un texto sin memoria es «no leída», no cero", () => {
    for (const text of ["", "<html>error</html>", 'node_load1{service_type="db"} 3', "node_memory_MemTotal_bytes NaN"]) {
      expect(parseDbMetrics(text)).toBeNull();
    }
  });

  it("falta memoria con menos del 15 % libre o más del 80 % de la reserva", () => {
    expect(lowMemory(memory({ availableMb: 569 }))).toBe("libre");
    expect(lowMemory(memory({ availableMb: 571 }))).toBeNull();
    expect(lowMemory(memory({ swapUsedMb: 820 }))).toBe("reserva");
    expect(lowMemory(memory({ swapUsedMb: 819 }))).toBeNull();
    expect(lowMemory(memory({ availableMb: 300, swapUsedMb: 1000 }))).toBe("libre");
  });

  it("lo prometido no cuenta: en producción pasa del 100 % hasta de madrugada", () => {
    expect(lowMemory(memory({ committedMb: 4691, commitLimitMb: 2936 }))).toBeNull();
  });

  it("sin saber cuánta queda libre no dice nada, aunque lea lo demás", () => {
    expect(lowMemory(null)).toBeNull();
    expect(lowMemory(memory({ availableMb: null, swapUsedMb: 1000 }))).toBeNull();
    expect(parseDbMetrics(METRICS.replace(/^node_memory_MemAvailable.*$/m, ""))).toBeNull();
    // Un servidor sin memoria de reserva es normal.
    expect(lowMemory(memory({ swapTotalMb: 0, swapUsedMb: 0 }))).toBeNull();
  });
});

describe("cuándo avisa", () => {
  it("la primera pasada solo toma nota", () => {
    const { state, told } = play([reading(lima("10:04"))]);
    expect(told).toEqual([]);
    expect(state.startedAt).toBe(BOOT);
  });

  it("un reinicio entre dos pasadas, una sola vez y con la hora", () => {
    const boot2 = lima("15:21");
    const { told, state } = play([
      reading(lima("15:19")),
      reading(lima("15:24"), { startedAt: boot2 }),
      reading(lima("15:29"), { startedAt: boot2 }),
    ]);
    expect(told).toEqual([{ at: lima("15:24"), kinds: ["reinicio"] }]);
    expect(state.untold).toEqual([]);
    expect(state.restarts).toEqual([boot2]);
  });

  it("la misma hora de arranque con milésimas de diferencia no es un reinicio", () => {
    const shifted = new Date(Date.parse(BOOT) + 400).toISOString();
    expect(play([reading(lima("10:04")), reading(lima("10:09"), { startedAt: shifted })]).told).toEqual([]);
  });

  it("un reinicio de madrugada se cuenta a las 7, no antes", () => {
    const boot2 = lima("03:10", "2026-12-31");
    const { told } = play([
      reading(lima("03:04", "2026-12-31")),
      reading(lima("03:14", "2026-12-31"), { startedAt: boot2 }),
      reading(lima("06:59", "2026-12-31"), { startedAt: boot2 }),
      reading(lima("07:04", "2026-12-31"), { startedAt: boot2 }),
    ]);
    expect(told).toEqual([{ at: lima("07:04", "2026-12-31"), kinds: ["reinicio"] }]);
    expect([22, 23, 0, 6, 7].map((h) => isQuietHour(new Date(lima(`${String(h).padStart(2, "0")}:30`))))).toEqual([false, true, true, true, false]);
  });

  it("no responde: enseguida, a cualquier hora, y otra vez a la hora", () => {
    const down = every5(lima("02:04"), 14).map((at) => reading(at, { alive: false, startedAt: null, connections: null, maxConnections: null, memory: null }));
    const { told } = play([reading(lima("01:59")), ...down]);
    expect(told).toEqual([
      { at: lima("02:04"), kinds: ["caida"] },
      { at: lima("03:04"), kinds: ["caida"] },
    ]);
  });

  it("al volver dice cuánto duró y cuenta el reinicio en el mismo aviso", () => {
    const boot2 = lima("15:27");
    const first = play([
      reading(lima("15:19")),
      reading(lima("15:24"), { alive: false, startedAt: null, memory: null }),
    ]).state;
    const step = watchStep(first, reading(lima("15:29"), { startedAt: boot2 }));
    expect(step.alerts).toEqual([{ kind: "vuelta", since: lima("15:24"), until: lima("15:29"), restartsToday: 1 }]);
    const after = markTold(step.state, step.alerts);
    expect([after.downSince, after.backAt, after.untold]).toEqual([null, null, []]);
    expect(watchStep(after, reading(lima("15:34"), { startedAt: boot2 })).alerts).toEqual([]);
  });

  it("si Telegram falló, lo pendiente sale en la pasada siguiente con su hora verdadera", () => {
    const down = play([reading(lima("15:19")), reading(lima("15:24"), { alive: false })]).state;
    const unsent = watchStep(down, reading(lima("15:29"))).state;
    expect(watchStep(unsent, reading(lima("15:34"))).alerts).toEqual([
      { kind: "vuelta", since: lima("15:24"), until: lima("15:29"), restartsToday: 0 },
    ]);
    // Y si se cae otra vez antes de contarlo, es otra caída.
    expect(watchStep(unsent, reading(lima("15:34"), { alive: false })).alerts).toEqual([{ kind: "caida", since: lima("15:34"), repeated: false }]);
  });

  it("memoria: tres pasadas seguidas con poca, y se repite a las seis horas", () => {
    const high = memory({ availableMb: 300 });
    const { told } = play(every5(lima("10:04"), 80).map((at) => reading(at, { memory: high })));
    expect(told).toEqual([
      { at: lima("10:14"), kinds: ["memoria"] },
      { at: lima("16:14"), kinds: ["memoria"] },
    ]);
  });

  it("la mañana del 02-01-2027, tal como se midió: un aviso a las 9:59 y ninguno más", () => {
    // Memoria libre de 9:04 a 10:54, cada cinco minutos, con lo prometido siempre por encima de su límite.
    const free = [1373, 991, 916, 800, 781, 874, 1222, 747, 621, 570, 346, 341, 1388, 986, 929, 842, 753, 769, 1545, 1417, 1152, 1066, 944];
    const real = every5(lima("09:04", "2027-01-02"), free.length).map((at, i) =>
      reading(at, { memory: memory({ totalMb: 3824, availableMb: free[i], swapUsedMb: 228, committedMb: 4239, commitLimitMb: 2936 }) }));
    expect(play(real).told).toEqual([{ at: lima("09:59", "2027-01-02"), kinds: ["memoria"] }]);
  });

  it("la reserva llena también avisa, y lo que recordaba la regla anterior no lo calla", () => {
    const full = memory({ swapUsedMb: 1000 });
    const old = { ...watchStep(null, reading(lima("09:59"))).state, memorySince: lima("07:00"), memoryToldAt: lima("09:00") } as DbWatchState;
    const { told } = play(every5(lima("10:04"), 4).map((at) => reading(at, { memory: full })), old);
    expect(told).toEqual([{ at: lima("10:14"), kinds: ["memoria"] }]);
  });

  it("un pico suelto no avisa, y una pasada normal reinicia la cuenta", () => {
    const high = memory({ availableMb: 300 });
    const { told } = play([
      reading(lima("10:04"), { memory: high }), reading(lima("10:09"), { memory: high }), reading(lima("10:14")),
      reading(lima("10:19"), { memory: high }), reading(lima("10:24"), { memory: high }),
    ]);
    expect(told).toEqual([]);
  });

  it("si el vigía estuvo parado, no suma ese hueco", () => {
    const high = memory({ availableMb: 300 });
    expect(play([reading(lima("10:04"), { memory: high }), reading(lima("11:04"), { memory: high })]).told).toEqual([]);
  });

  it("no poder leer la memoria no la da por buena ni por mala; al día avisa que está a ciegas", () => {
    const high = memory({ availableMb: 300 });
    const { told } = play([reading(lima("10:04"), { memory: high }), reading(lima("10:09"), { memory: null }), reading(lima("10:14"), { memory: high })]);
    expect(told).toEqual([{ at: lima("10:14"), kinds: ["memoria"] }]);
    const blind = play([...every5(lima("09:04"), 288 * 2)].map((at) => reading(at, { memory: null }))).told;
    expect(blind).toEqual([{ at: lima("09:04", "2026-12-31"), kinds: ["ciego"] }]);
  });

  it("conexiones: 85 % sostenido", () => {
    const { told } = play(every5(lima("10:04"), 4).map((at) => reading(at, { connections: 104 })));
    expect(told).toEqual([{ at: lima("10:14"), kinds: ["conexiones"] }]);
    expect(play(every5(lima("10:04"), 4).map((at) => reading(at, { connections: 100 }))).told).toEqual([]);
  });

  it("de las dos memorias gana la más reciente", () => {
    const a = watchStep(null, reading(lima("10:04"))).state;
    const b = watchStep(a, reading(lima("10:09"))).state;
    expect(newestState(a, b, null)).toBe(b);
    expect(newestState(null, { ...a, at: "nada" })).toBeNull();
  });
});

describe("lo que se lee en Telegram", () => {
  const at = lima("15:34");
  it("sin avisos no hay mensaje", () => expect(formatDbAlerts([], at)).toBeNull());

  it("la caída no asusta con los permisos y la repetida dice cuánto lleva", () => {
    const first = formatDbAlerts([{ kind: "caida", since: lima("15:34"), repeated: false }], at)!;
    expect(first).toContain("🔴 <b>La base de Kapta no responde</b>\nDesde las 15:34.");
    expect(first).toContain("nadie perdió su acceso");
    expect(formatDbAlerts([{ kind: "caida", since: lima("14:34"), repeated: true }], at)).toContain("sigue sin responder</b>\nDesde las 14:34, hace 60 minutos.");
  });

  it("vuelta y reinicio", () => {
    expect(formatDbAlerts([{ kind: "vuelta", since: lima("15:24"), until: lima("15:29"), restartsToday: 3 }], at)).toBe(
      "🟢 <b>La base de Kapta ya responde</b>\nEstuvo sin responder cerca de 5 minutos, desde las 15:24. Hoy se reinició 3 veces.",
    );
    const one = formatDbAlerts([{ kind: "reinicio", times: [lima("15:21")], restartsToday: 1 }], at)!;
    expect(one).toContain("A las 15:21. Mientras arranca");
    expect(one).toContain("diagnostica la base");
    expect(formatDbAlerts([{ kind: "reinicio", times: [lima("15:21"), lima("15:30")], restartsToday: 2 }], at)).toContain("Horas: 15:21, 15:30.");
  });

  it("memoria y conexiones dicen cuánto y qué hacer", () => {
    const text = formatDbAlerts(
      [
        { kind: "memoria", cause: "libre", since: lima("15:19"), memory: memory({ availableMb: 341 }) },
        { kind: "conexiones", used: 104, max: 120, since: lima("15:19") },
        { kind: "ciego", since: lima("15:19") },
      ],
      at,
    )!;
    expect(text).toContain("Le quedan 341 MB libres de 3.7 GB, y va justa desde las 15:19.");
    expect(text).toContain("Large en Supabase → Settings → Infrastructure");
    expect(text).toContain("Usa 104 de 120");
    expect(text).toContain("no puede ver la memoria");
    expect(text.split("\n\n")).toHaveLength(3);
    const reserve = formatDbAlerts([{ kind: "memoria", cause: "reserva", since: lima("15:19"), memory: memory({ swapUsedMb: 900 }) }], at)!;
    expect(reserve).toContain("Ya usa 900 MB de 1.0 GB de su memoria de reserva (swap), desde las 15:19.");
    expect(reserve).not.toContain("libres de");
  });
});

// ── La pasada completa, con una base de mentira ─────────────────────────────

type Reply = { data?: unknown; error?: { code?: string; message: string } | null; status?: number };

function fakeAdmin(opts: { pulse: Reply[]; state?: DbWatchState | null; noTable?: boolean }) {
  const inserted: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  let calls = 0;
  const chain = (reply: () => Reply) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "eq"]) q[m] = () => q;
    q.lt = (_c: string, v: string) => (deleted.push(v), q);
    q.abortSignal = () => q;
    q.then = (ok: (r: Reply) => unknown) => Promise.resolve({ data: null, error: null, status: 200, ...reply() }).then(ok);
    return q;
  };
  const missing: Reply = { error: { code: "42P01", message: "no existe" }, status: 404 };
  const admin = {
    rpc: () => chain(() => opts.pulse[Math.min(calls++, opts.pulse.length - 1)]!),
    from: (table: string) => {
      if (table === "stores") {
        return chain(() => ({
          data: [
            { telegram_bot_token_enc: "enc:A", telegram_chat_id: "-100, 7" },
            { telegram_bot_token_enc: "enc:B", telegram_chat_id: "-100" },
            { telegram_bot_token_enc: null, telegram_chat_id: "9" },
          ],
        }));
      }
      const q = chain(() => (opts.noTable ? missing : { data: opts.state ? [{ state: opts.state }] : [] })) as Record<string, unknown>;
      q.insert = (row: Record<string, unknown>) => (inserted.push(row), chain(() => ({})));
      q.delete = () => chain(() => ({}));
      return q;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { admin: admin as any, inserted, deleted, calls: () => calls };
}

function fakeCache(): WatchCache & { store: Map<string, unknown> } {
  const store = new Map<string, unknown>();
  return { store, get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, structuredClone(v)) };
}

const ok = (startedAt: string, connections = 30): Reply => ({ data: { started_at: startedAt, connections, max_connections: 120 } });
const DOWN: Reply = { error: { message: "fetch failed" }, status: 0 };

describe("la pasada completa", () => {
  const sent: { url: string; body: { chat_id: string; text: string } }[] = [];
  let telegramOk = true;
  const fetchImpl = (async (input: string, init: RequestInit) => {
    if (String(input).includes("/customer/v1/privileged/metrics")) return new Response(METRICS);
    sent.push({ url: String(input), body: JSON.parse(String(init.body)) });
    return Response.json({ ok: telegramOk }, { status: telegramOk ? 200 : 500 });
  }) as unknown as typeof fetch;
  const deps = (admin: unknown, cache: WatchCache | null, at: string) => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    admin: admin as any, cache, supabaseUrl: "https://abc.supabase.co/", serviceRoleKey: "clave", fetchImpl,
    wait: async () => {}, now: () => new Date(at), decrypt: (enc: string) => enc.replace("enc:", "bot"),
  });
  beforeEach(() => {
    sent.length = 0;
    telegramOk = true;
  });

  it("un reinicio: un mensaje por chat, la muestra guardada y la caché al día", async () => {
    const prev = watchStep(null, reading(lima("15:19"))).state;
    const db = fakeAdmin({ pulse: [ok(lima("15:21"))], state: prev });
    const cache = fakeCache();
    const r = await runDbWatch(deps(db.admin, cache, lima("15:24")));
    expect(r.alerts).toEqual(["reinicio"]);
    expect(r).toMatchObject({ sent: 2, contacts: 2, saved: { cache: true, table: true } });
    expect(sent.map((s) => [s.url, s.body.chat_id])).toEqual([
      ["https://api.telegram.org/botbotA/sendMessage", "-100"],
      ["https://api.telegram.org/botbotA/sendMessage", "7"],
    ]);
    expect(db.inserted[0]).toMatchObject({ alerts: ["reinicio"], connections: 30, committed_mb: 5120, commit_limit_mb: 5120, mem_total_mb: 4096 });
    // En la caché el token va como en la base: cifrado.
    expect(JSON.stringify([...cache.store.values()])).toContain("enc:A");
    expect(JSON.stringify([...cache.store.values()])).not.toContain("botA");
  });

  it("con la base caída avisa con lo que hay en la caché y no se repite a los cinco minutos", async () => {
    const cache = fakeCache();
    await runDbWatch(deps(fakeAdmin({ pulse: [ok(BOOT)] }).admin, cache, lima("15:19")));
    const db = fakeAdmin({ pulse: [DOWN] });
    const r = await runDbWatch(deps(db.admin, cache, lima("15:24")));
    expect(db.calls()).toBe(3);
    expect(r).toMatchObject({ alerts: ["caida"], sent: 2, saved: { cache: true, table: false } });
    expect(db.inserted).toEqual([]);
    expect((await runDbWatch(deps(db.admin, cache, lima("15:29")))).alerts).toEqual([]);
    const back = await runDbWatch(deps(fakeAdmin({ pulse: [ok(lima("15:27"))] }).admin, cache, lima("15:34")));
    expect(back.alerts).toEqual(["vuelta"]);
    expect(back.text).toContain("cerca de 10 minutos");
  });

  it("un tropiezo suelto no es una caída", async () => {
    const db = fakeAdmin({ pulse: [DOWN, ok(BOOT)] });
    expect(await readPulse(db.admin, async () => {})).toMatchObject({ alive: true, startedAt: BOOT, connections: 30 });
  });

  it("sin la 0403 la base sí contesta: no hay caída, y no intenta guardar la muestra", async () => {
    const db = fakeAdmin({ pulse: [{ error: { code: "PGRST202", message: "sin función" }, status: 404 }], noTable: true });
    const r = await runDbWatch(deps(db.admin, fakeCache(), lima("15:24")));
    expect(r.reading).toMatchObject({ alive: true, startedAt: null });
    expect(r.alerts).toEqual([]);
    expect(db.inserted).toEqual([]);
    expect(db.calls()).toBe(1);
  });

  it("si Telegram falla no lo da por avisado", async () => {
    telegramOk = false;
    const prev = watchStep(null, reading(lima("15:19"))).state;
    const cache = fakeCache();
    const db = fakeAdmin({ pulse: [ok(lima("15:21"))], state: prev });
    const r = await runDbWatch(deps(db.admin, cache, lima("15:24")));
    expect(r.sent).toBe(0);
    expect(db.inserted[0]!.alerts).toEqual([]);
    telegramOk = true;
    expect((await runDbWatch(deps(db.admin, cache, lima("15:29")))).alerts).toEqual(["reinicio"]);
  });

  it("?dry=1 no manda ni guarda", async () => {
    const prev = watchStep(null, reading(lima("15:19"))).state;
    const db = fakeAdmin({ pulse: [ok(lima("15:21"))], state: prev });
    const cache = fakeCache();
    const r = await runDbWatch(deps(db.admin, cache, lima("15:24")), { dryRun: true });
    expect(r.text).toContain("se reinició");
    expect([sent.length, db.inserted.length, cache.store.size]).toEqual([0, 0, 0]);
  });

  it("borra lo de más de 120 días una vez por hora", async () => {
    const early = fakeAdmin({ pulse: [ok(BOOT)] });
    await runDbWatch(deps(early.admin, null, lima("15:04")));
    expect(early.deleted).toEqual([new Date(Date.parse(lima("15:04")) - 120 * 86_400_000).toISOString()]);
    const later = fakeAdmin({ pulse: [ok(BOOT)] });
    await runDbWatch(deps(later.admin, null, lima("15:09")));
    expect(later.deleted).toEqual([]);
  });

  it("las métricas: la clave va en la cabecera y un fallo solo deja una nota", async () => {
    let seen: { url: string; auth: string } | null = null;
    const spy = (async (url: string, init: RequestInit) => {
      seen = { url, auth: (init.headers as Record<string, string>).Authorization! };
      return new Response("no", { status: 401 });
    }) as unknown as typeof fetch;
    expect(await readMemory("https://abc.supabase.co/", "clave", spy)).toEqual({ memory: null, note: "métricas HTTP 401" });
    expect(seen!.url).toBe("https://abc.supabase.co/customer/v1/privileged/metrics");
    expect(Buffer.from(seen!.auth.replace("Basic ", ""), "base64").toString()).toBe("service_role:clave");
    const broken = (async () => { throw new Error("se cortó"); }) as unknown as typeof fetch;
    expect((await readMemory("https://abc.supabase.co", "clave", broken)).memory).toBeNull();
  });
});

describe("lo que lo acompaña", () => {
  // El 33 y no el 34: ese minuto es de la revisión de los webhooks de WooCommerce.
  it("corre cada cinco minutos y pide el secreto del cron", () => {
    const cron = (JSON.parse(root("vercel.json")).crons as { path: string; schedule: string }[]).find((c) => c.path === "/api/cron/db-watch");
    expect(cron?.schedule).toBe("4,9,14,19,24,29,33,39,44,49,54,59 * * * *");
    expect(root("app/api/cron/db-watch/route.ts")).toContain("if (!internalAuthorized(req))");
  });

  it("la 0403 deja la tabla y la función solo para el servidor", () => {
    const sql = root("db/migrations/0403_db_watch.sql");
    expect(sql).toContain("revoke all on table public.db_watch_samples from public, anon, authenticated;");
    expect(sql).toContain("revoke all on function public.db_pulse() from public, anon, authenticated;");
    expect(sql).toContain("enable row level security");
    expect(root("db/apply.sql")).toContain("0403_db_watch.sql");
  });

  it("el MOM y DEPLOY lo cuentan", () => {
    const mom = root("docs/mom/master-pedidos-v1.md");
    for (const text of ["La base se vigila", "/api/cron/db-watch", "Menos del 15 % libre", "80 % de la de reserva", "85 %", "lib/db-watch.ts"]) expect(mom).toContain(text);
    expect(root("DEPLOY.md")).toContain("0403_db_watch.sql");
  });
});
