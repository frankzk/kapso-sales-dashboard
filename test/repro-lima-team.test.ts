// «Gestión del equipo» y lo que falta hoy en Repro Lima (owner, 08-12-2026; MOM §9.5).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TEAM_MAX_DAYS, dateKind, hourLabel, hourWindow, summarizeReproTeam, teamRange, teamRangeBounds, teamRangeDays, teamRangeKey, validTeamRange,
  type TeamCall, type TeamCancel,
} from "@/lib/repro-lima-team";
import { NO_ANSWER_RETRY_MS, dayWorkLabels, limaCallAgain, limaDayCounts, limaDayWork } from "@/lib/repro-lima-today";
import type { LimaRowClass } from "@/lib/repro-lima-blocks";

const read = (p: string) => readFileSync(p, "utf8");
const TODAY = "2026-12-08"; // martes

describe("los periodos", () => {
  it("hoy, ayer, 7 días, la semana desde el lunes y el mes desde el 1", () => {
    expect(teamRange("hoy", TODAY)).toEqual({ from: TODAY, to: TODAY });
    expect(teamRange("ayer", TODAY)).toEqual({ from: "2026-12-07", to: "2026-12-07" });
    expect(teamRange("7d", TODAY)).toEqual({ from: "2026-12-02", to: TODAY });
    expect(teamRange("semana", TODAY)).toEqual({ from: "2026-12-07", to: TODAY });
    expect(teamRange("semana", "2026-12-13")).toEqual({ from: "2026-12-07", to: "2026-12-13" }); // domingo
    expect(teamRange("semana", "2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-07" }); // lunes
    expect(teamRange("mes", TODAY)).toEqual({ from: "2026-12-01", to: TODAY });
  });
  it("un rango a mano: días reales, en orden, sin futuro y de 3 meses como mucho", () => {
    expect(validTeamRange({ from: "2026-11-20", to: "2026-11-30" }, TODAY)).toBe(true);
    expect(validTeamRange({ from: "2026-11-30", to: "2026-11-20" }, TODAY)).toBe(false);
    expect(validTeamRange({ from: TODAY, to: "2026-12-09" }, TODAY)).toBe(false);
    expect(validTeamRange({ from: "2026-01-01", to: TODAY }, TODAY)).toBe(false);
    expect(validTeamRange({ from: "2026-12-1", to: TODAY }, TODAY)).toBe(false);
    expect(TEAM_MAX_DAYS).toBe(92);
    expect(teamRangeKey({ from: "2026-12-07", to: TODAY }, TODAY)).toBe("semana");
    expect(teamRangeKey({ from: "2026-11-20", to: "2026-11-30" }, TODAY)).toBe("rango");
    expect(teamRangeDays({ from: "2026-11-29", to: "2026-12-01" })).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
  });
  it("los bordes en hora de Lima, el final exclusivo", () => {
    expect(teamRangeBounds({ from: TODAY, to: TODAY })).toEqual({ start: "2026-12-08T00:00:00-05:00", end: "2026-12-09T00:00:00-05:00" });
  });
});

const call = (over: Partial<TeamCall>): TeamCall => ({
  actor: "ana", orderId: "o1", storeId: "s1", outcome: "no_contesta", at: "2026-12-08T10:15:00-05:00",
  fromStep: null, failedEpisode: false, hadPriorDate: false, ...over,
});

describe("programado o reprogramado", () => {
  it("con el paso: la primera fecha viene de Nuevos o Sacar a reparto", () => {
    expect(dateKind({ fromStep: "nuevos", failedEpisode: true, hadPriorDate: true })).toBe("programado");
    expect(dateKind({ fromStep: "por_sacar", failedEpisode: false, hadPriorDate: false })).toBe("programado");
    for (const step of ["novedad", "no_entregados", "llamar_despues", "programados"] as const) {
      expect(dateKind({ fromStep: step, failedEpisode: false, hadPriorDate: false })).toBe("reprogramado");
    }
  });
  it("sin el paso (antes del 08-12): un fallo de entrega o una fecha anterior", () => {
    expect(dateKind({ fromStep: null, failedEpisode: true, hadPriorDate: false })).toBe("reprogramado");
    expect(dateKind({ fromStep: null, failedEpisode: false, hadPriorDate: true })).toBe("reprogramado");
    expect(dateKind({ fromStep: null, failedEpisode: false, hadPriorDate: false })).toBe("programado");
  });
});

describe("la gestión de cada persona", () => {
  const range = { from: TODAY, to: TODAY };
  const calls: TeamCall[] = [
    // Ana: o1 no contesta y luego reprograma (cuenta como reprogramado), o2 no contesta, o3 programa.
    call({ orderId: "o1", outcome: "no_contesta", at: "2026-12-08T09:05:00-05:00" }),
    call({ orderId: "o1", outcome: "confirma", fromStep: "no_entregados", at: "2026-12-08T11:40:00-05:00" }),
    call({ orderId: "o2", outcome: "no_contesta", at: "2026-12-08T11:50:00-05:00" }),
    call({ orderId: "o3", outcome: "confirma", fromStep: "nuevos", at: "2026-12-08T16:10:00-05:00" }),
    // Luis: o4 llamar después; o5 «Ya no lo quiere» con anulación de venta (una sola gestión).
    call({ actor: "luis", orderId: "o4", outcome: "llamar_despues", at: "2026-12-08T10:00:00-05:00" }),
    call({ actor: "luis", orderId: "o5", outcome: "no_quiere", at: "2026-12-08T12:00:00-05:00" }),
    // Ana también llamó a o4: el equipo lo cuenta una vez.
    call({ orderId: "o4", outcome: "no_contesta", at: "2026-12-08T09:30:00-05:00" }),
  ];
  const cancels: TeamCancel[] = [
    { actor: "luis", orderId: "o5", storeId: "s1", at: "2026-12-08T12:00:05-05:00" },
    // Una anulación sin llamada: cuenta como gestión y como anulado.
    { actor: "rosa", orderId: "o6", storeId: "s1", at: "2026-12-08T17:20:00-05:00" },
  ];
  const s = summarizeReproTeam({ range, calls, cancels, names: { ana: "Ana", luis: "Luis", rosa: "Rosa" } });

  it("cada pedido una vez, por lo mejor que logró: las columnas suman los atendidos", () => {
    const ana = s.people.find((p) => p.userId === "ana")!;
    expect(ana).toMatchObject({ atendidos: 4, reprogramado: 1, programado: 1, no_contesta: 2, anulado: 0, llamar_despues: 0, gestiones: 5, resueltos: 2 });
    const luis = s.people.find((p) => p.userId === "luis")!;
    expect(luis).toMatchObject({ atendidos: 2, anulado: 1, llamar_despues: 1, gestiones: 2 });
    const rosa = s.people.find((p) => p.userId === "rosa")!;
    expect(rosa).toMatchObject({ atendidos: 1, anulado: 1, gestiones: 1 });
    for (const p of s.people) expect(p.anulado + p.reprogramado + p.programado + p.llamar_despues + p.no_contesta).toBe(p.atendidos);
  });
  it("el equipo cuenta un pedido una vez aunque lo hayan atendido dos", () => {
    expect(s.team.atendidos).toBe(6);
    expect(s.team.llamar_despues).toBe(1); // o4: Luis logró «llamar después», mejor que el «no contesta» de Ana
    expect(s.team.gestiones).toBe(8);
  });
  it("el ritmo por hora de Lima, la primera y la última", () => {
    const ana = s.people.find((p) => p.userId === "ana")!;
    expect(s.single).toBe(true);
    expect(ana.buckets[9]).toBe(2);
    expect(ana.buckets[11]).toBe(2);
    expect(ana.buckets[16]).toBe(1);
    expect(ana.firstAt).toBe("2026-12-08T09:05:00-05:00");
    expect(ana.lastAt).toBe("2026-12-08T16:10:00-05:00");
  });
  it("la que más atendió primero", () => {
    expect(s.people.map((p) => p.name)).toEqual(["Ana", "Luis", "Rosa"]);
  });
  it("en un periodo, el ritmo es por día", () => {
    const week = summarizeReproTeam({
      range: { from: "2026-12-07", to: TODAY },
      calls: [call({ at: "2026-12-07T20:30:00-05:00" }), call({ orderId: "o2", at: "2026-12-08T08:00:00-05:00" })],
      cancels: [],
      names: {},
    });
    expect(week.single).toBe(false);
    expect(week.people[0]!.buckets).toEqual([1, 1]);
    expect(week.people[0]!.activeDays).toBe(2);
  });
  it("las horas que se dibujan y cómo se dicen", () => {
    expect(hourWindow(new Array(24).fill(0))).toEqual({ from: 8, to: 21 });
    const late = new Array(24).fill(0);
    late[22] = 1;
    late[7] = 2;
    expect(hourWindow(late)).toEqual({ from: 7, to: 22 });
    expect(hourLabel(10)).toBe("10–11 am");
    expect(hourLabel(11)).toBe("11 am–12 pm");
    expect(hourLabel(15)).toBe("3–4 pm");
  });
});

const cls = (over: Partial<LimaRowClass>): LimaRowClass => ({ step: "novedad", agenda: null, guide: false, autoGuide: false, ...over } as LimaRowClass);
const NOW = new Date("2026-12-08T15:00:00-05:00");

describe("faltan hoy y atendidos hoy en cada paso", () => {
  it("sin gestión hoy, falta; con gestión hoy, atendido", () => {
    expect(limaDayWork(cls({}), undefined, NOW)).toBe("faltan");
    expect(limaDayWork(cls({}), { lastCall: { at: "2026-12-07T18:00:00-05:00", outcome: "confirma" }, nextCallAt: null }, NOW)).toBe("faltan");
    expect(limaDayWork(cls({ step: "no_entregados" }), { lastCall: { at: "2026-12-08T14:00:00-05:00", outcome: "llamar_despues" }, nextCallAt: null }, NOW)).toBe("atendidos");
  });
  it("lo atendido hoy queda atendido; el «No contesta» de hace más de 2 horas es «por rellamar» (owner, 10-12-2026)", () => {
    expect(NO_ANSWER_RETRY_MS).toBe(2 * 60 * 60_000);
    const reciente = { lastCall: { at: "2026-12-08T14:00:00-05:00", outcome: "no_contesta" }, nextCallAt: null };
    const viejo = { lastCall: { at: "2026-12-08T12:30:00-05:00", outcome: "no_contesta" }, nextCallAt: null };
    const conHora = { lastCall: { at: "2026-12-08T12:30:00-05:00", outcome: "no_contesta" }, nextCallAt: "2026-12-08T17:00:00-05:00" };
    expect(limaDayWork(cls({}), reciente, NOW)).toBe("atendidos");
    expect(limaDayWork(cls({}), viejo, NOW)).toBe("atendidos");
    expect(limaDayWork(cls({}), conHora, NOW)).toBe("atendidos");
    expect(limaCallAgain(cls({}), reciente, NOW)).toBe(false);
    expect(limaCallAgain(cls({}), viejo, NOW)).toBe(true);
    expect(limaCallAgain(cls({}), conHora, NOW)).toBe(false);
    expect(limaCallAgain(cls({}), { lastCall: { at: "2026-12-08T10:00:00-05:00", outcome: "confirma" }, nextCallAt: null }, NOW)).toBe(false);
    // Ayer no cuenta: hoy vuelve a faltar.
    expect(limaDayWork(cls({}), { lastCall: { at: "2026-12-07T12:30:00-05:00", outcome: "no_contesta" }, nextCallAt: null }, NOW)).toBe("faltan");
  });
  it("«Llamar después» falta cuando llega su hora, si hoy nadie la llamó", () => {
    const step = cls({ step: "llamar_despues" });
    const hoyConHoraCumplida = { lastCall: { at: "2026-12-08T10:00:00-05:00", outcome: "llamar_despues" }, nextCallAt: "2026-12-08T14:00:00-05:00" };
    expect(limaDayWork(step, hoyConHoraCumplida, NOW)).toBe("atendidos");
    expect(limaCallAgain(step, hoyConHoraCumplida, NOW)).toBe(true);
    expect(limaDayWork(step, { lastCall: { at: "2026-12-05T10:00:00-05:00", outcome: "llamar_despues" }, nextCallAt: "2026-12-08T14:00:00-05:00" }, NOW)).toBe("faltan");
    expect(limaDayWork(step, { lastCall: { at: "2026-12-08T10:00:00-05:00", outcome: "llamar_despues" }, nextCallAt: "2026-12-08T18:00:00-05:00" }, NOW)).toBe("atendidos");
    expect(limaDayWork(step, { lastCall: { at: "2026-12-05T10:00:00-05:00", outcome: "llamar_despues" }, nextCallAt: "2026-12-10T10:00:00-05:00" }, NOW)).toBe("despues");
    expect(limaDayWork(step, { lastCall: null, nextCallAt: null }, NOW)).toBe("faltan");
  });
  it("«Nuevos» con día y guía no tiene tarea hoy; sin día o sin guía para hoy o mañana, sí", () => {
    expect(limaDayWork(cls({ step: "nuevos", agenda: "manana" as never, guide: true }), undefined, NOW)).toBe("despues");
    expect(limaDayWork(cls({ step: "nuevos", agenda: "hoy" as never, guide: false }), undefined, NOW)).toBe("faltan");
    expect(limaDayWork(cls({ step: "nuevos", agenda: null }), undefined, NOW)).toBe("faltan");
    expect(limaDayWork(cls({ step: "nuevos", agenda: "sin_fecha" as never }), undefined, NOW)).toBe("faltan");
  });
  it("«Programados»: faltan los que salen hoy sin guía; con guía, atendidos", () => {
    expect(limaDayWork(cls({ step: "programados", agenda: "hoy" as never, guide: false }), undefined, NOW)).toBe("faltan");
    expect(limaDayWork(cls({ step: "programados", agenda: "hoy" as never, guide: true }), undefined, NOW)).toBe("atendidos");
    expect(limaDayWork(cls({ step: "programados", agenda: "manana" as never, guide: false }), undefined, NOW)).toBe("despues");
    expect(dayWorkLabels("programados").faltan.label).toBe("Sin guía hoy");
    expect(dayWorkLabels("novedad").faltan.label).toBe("Faltan hoy");
  });
  it("los pasos que solo se miran no tienen mini bloques", () => {
    expect(limaDayWork(cls({ step: "con_courier" }), undefined, NOW)).toBeNull();
    expect(limaDayWork(cls({ step: "por_cerrar" }), undefined, NOW)).toBeNull();
  });
  it("cuenta cada paso y los resueltos: atendidos hoy desde ahí y ya en otro paso", () => {
    const classes = new Map<string, LimaRowClass>([
      ["a", cls({})], // falta
      ["b", cls({})], // atendido (no contesta hace 1 h)
      ["c", cls({ step: "programados", agenda: "manana" as never })], // salió de No entregados hoy
    ]);
    const cases = new Map([["b", { lastCall: { at: "2026-12-08T14:00:00-05:00", outcome: "no_contesta" }, nextCallAt: null }]]);
    const counts = limaDayCounts({
      rows: [{ orderId: "a", storeId: "s1" }, { orderId: "b", storeId: "s1" }, { orderId: "c", storeId: "s1" }],
      classes, cases, now: NOW,
      moves: [
        { orderId: "c", storeId: "s1", fromStep: "no_entregados" },
        { orderId: "c", storeId: "s1", fromStep: "no_entregados" }, // dos gestiones del mismo: uno
        { orderId: "b", storeId: "s1", fromStep: "novedad" }, // sigue en Novedad: no es resuelto
        { orderId: "z", storeId: "s2", fromStep: "novedad" }, // otra tienda
        { orderId: "y", storeId: "s1", fromStep: "novedad" }, // ya no está en la lista (entregado): resuelto
      ],
      storeId: "s1",
    });
    expect(counts.novedad).toEqual({ faltan: 1, atendidos: 1, volver: 0, despues: 0, resueltos: 1 });
    expect(counts.no_entregados).toEqual({ faltan: 0, atendidos: 0, volver: 0, despues: 0, resueltos: 1 });
    // «c» sale mañana: hoy no le toca nada. Los tres suman la cifra del paso.
    expect(counts.programados).toEqual({ faltan: 0, atendidos: 0, volver: 0, despues: 1, resueltos: 0 });
  });
});

describe("los tres suman la cifra del paso (owner, 08-12-2026: «no da 118»)", () => {
  it("lo que hoy no tiene tarea se cuenta y se nombra", () => {
    const classes = new Map<string, LimaRowClass>([
      ["n1", cls({ step: "nuevos", agenda: null })], // falta
      ["n2", cls({ step: "nuevos", agenda: "manana" as never, guide: true })], // para otro día
      ["n3", cls({ step: "nuevos", agenda: "despues" as never, guide: false })], // para otro día
      ["n4", cls({ step: "nuevos", agenda: "hoy" as never, guide: false })], // falta (sale hoy sin guía)
    ]);
    const rows = [...classes.keys()].map((orderId) => ({ orderId, storeId: "s1" }));
    const c = limaDayCounts({ rows, classes, cases: new Map(), moves: [], now: NOW });
    expect(c.nuevos).toEqual({ faltan: 2, atendidos: 0, volver: 0, despues: 2, resueltos: 0 });
    expect(c.nuevos.faltan + c.nuevos.atendidos + c.nuevos.despues).toBe(4);
    expect(dayWorkLabels("nuevos").despues.label).toBe("para otro día");
    expect(dayWorkLabels("llamar_despues").despues.label).toBe("para más tarde");
    expect(dayWorkLabels("programados").despues.label).toBe("salen otro día");
  });
  it("«por rellamar» se cuenta dentro de los atendidos, sin sacarlos", () => {
    const classes = new Map<string, LimaRowClass>([["a", cls({})], ["b", cls({})]]);
    const cases = new Map([
      ["a", { lastCall: { at: "2026-12-08T09:00:00-05:00", outcome: "no_contesta" }, nextCallAt: null }],
      ["b", { lastCall: { at: "2026-12-08T14:30:00-05:00", outcome: "no_contesta" }, nextCallAt: null }],
    ]);
    const c = limaDayCounts({ rows: [{ orderId: "a", storeId: "s1" }, { orderId: "b", storeId: "s1" }], classes, cases, moves: [], now: NOW });
    expect(c.novedad).toEqual({ faltan: 0, atendidos: 2, volver: 1, despues: 0, resueltos: 0 });
    expect(read("components/repro-lima-blocks.tsx")).toContain("por rellamar");
  });
  it("también filtra la lista", () => {
    expect(read("components/repro-lima-blocks.tsx")).toContain('onClick={() => onPick("despues")}');
    expect(read("lib/repro-lima-today.ts")).toContain('return v === "faltan" || v === "atendidos" || v === "despues";');
  });
});

describe("dónde vive", () => {
  it("cada gestión guarda el paso de donde salió (0373)", () => {
    const actions = read("app/dashboard/pedidos/repro-lima/actions.ts");
    // La tabla es append-only: el paso entra en el mismo INSERT, por la RPC (0380), no con un UPDATE después.
    expect(actions).toContain("p_from_step: isLimaStep(input.fromStep) ? input.fromStep : null,");
    expect(actions).not.toContain('update({ from_step');
    const rpc = read("db/migrations/0380_lima_repro_record_from_step.sql");
    expect(rpc).toContain("p_from_step text default null");
    expect(rpc).toContain("note, actor, from_step");
    expect(rpc).toContain("drop function if exists public.lima_repro_record(uuid, uuid, uuid, text, text, text, timestamptz, date, text, jsonb, text, text, text, text, integer);");
    expect(read("components/repro-lima-panel.tsx").match(/fromStep: reproStepHint\(current\.orderId\)/g)?.length).toBe(3);
    expect(read("components/repro-lima-agendar.tsx")).toContain("fromStep: reproStepHint(row.orderId)");
    expect(read("app/dashboard/pedidos/repro-lima/agenda-actions.ts").match(/fromStep: input\.fromStep/g)?.length).toBe(2);
    const sql = read("db/migrations/0373_lima_repro_team.sql");
    expect(sql).toContain("add column if not exists from_step");
    expect(sql).toContain("lima_repro_calls_store_time_idx");
  });
  it("el tablero: «Gestión del equipo» arriba, los mini bloques y el filtro `hoy`", () => {
    const board = read("components/repro-lima-board.tsx");
    expect(board).toContain("<ReproLimaTeam refreshKey={data.nowIso} onTodayMoves={setTodayMoves} />");
    expect(board).toContain('params.set("hoy", which)');
    expect(board).toContain("setReproStepHints(classes)");
    expect(board.indexOf("<ReproLimaTeam")).toBeLessThan(board.indexOf("<ReproLimaBlocks"));
    expect(read("components/repro-lima-blocks.tsx")).toContain("function DayWork(");
  });
  it("las anulaciones cuentan solo en pedidos que pasaron por Repro Lima", () => {
    const access = read("lib/repro-lima-team-access.ts");
    expect(access).toContain('"cancelled_woocommerce", "woo_sale_ended_pending_return", "legacy_shopify_sale_cancelled"');
    expect(access).toContain('from("lima_repro_cases").select("order_id").in("order_id", ids)');
  });
});
