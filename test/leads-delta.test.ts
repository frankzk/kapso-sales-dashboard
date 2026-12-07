// Las piezas puras de la recarga parcial de «Por llamar» (28-11-2026).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  LEADS_DELTA_MODE,
  LEADS_FULL_REFRESH_MS,
  LEADS_FULL_REFRESH_SPREAD_MS,
  buildLeadsDeltaState,
  canonicalJson,
  compareLeadsShadow,
  differingFields,
  hashValue,
  leadsFullRefreshDue,
  mergeLeadsDelta,
  membershipBucket,
  queueDigest,
  queueCountsMatch,
  queueMembership,
  sideHashes,
} from "@/lib/leads-delta";
import { fetchLeadsDelta, fieldList } from "@/lib/leads-delta-client";
import * as reads from "@/lib/leads-read-client";
import { parseClientPerformanceMetric } from "@/lib/performance-metrics";
import type { LeadRow } from "@/lib/types";

const row = (id: string, updated_at: string, patch: Partial<LeadRow> = {}) =>
  ({ id, updated_at, needs_attention: false, last_interaction_at: "2026-11-28T10:00:00+00:00", name: id, ...patch }) as LeadRow;

describe("la huella de la cola", () => {
  it("no depende del orden y cambia con la versión, con un lead más o con uno menos", () => {
    const a = [row("a", "v1"), row("b", "v1")];
    expect(queueDigest(a)).toBe(queueDigest([...a].reverse()));
    expect(queueDigest(a)).not.toBe(queueDigest([row("a", "v2"), row("b", "v1")]));
    expect(queueDigest(a)).not.toBe(queueDigest([...a, row("c", "v1")]));
    expect(queueDigest(a)).not.toBe(queueDigest([row("a", "v1")]));
  });

  it("sin versiones no hay recarga parcial", () => {
    const maps = { adNames: {}, waNumbers: {}, adDeclarations: {}, agentNames: {}, priorCoverage: {}, shopifyLocations: {}, coverageRules: [] };
    expect(buildLeadsDeltaState({ since: "2026-11-28T15:00:00.000Z", rows: [{ id: "a" }], maps, listaNegra: {}, catalogs: {} })).toBeNull();
    expect(buildLeadsDeltaState({ since: "2026-11-28T15:00:00.000Z", rows: [{ id: "a", updated_at: "v" }], maps, listaNegra: {}, catalogs: {} })).not.toBeNull();
  });

  it("el mismo mapa da la misma huella con las claves en otro orden; uno distinto, otra", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [1, { f: 1, e: 0 }] } })).toBe(canonicalJson({ a: { c: [1, { e: 0, f: 1 }], d: 2 }, b: 1 }));
    expect(hashValue({ x: 1 })).toBe(hashValue({ x: 1, y: undefined }));
    expect(hashValue({ x: 1 })).not.toBe(hashValue({ x: 2 }));
    const maps = { adNames: { a: 1 }, waNumbers: {}, adDeclarations: {}, agentNames: {}, priorCoverage: {}, shopifyLocations: {}, coverageRules: [] };
    const before = sideHashes(maps, {});
    const after = sideHashes({ ...maps, agentNames: { u: "Tania" } }, null);
    expect(before.adNames).toBe(after.adNames);
    expect(before.agentNames).not.toBe(after.agentNames);
    expect(after.listaNegra).toBe("sin");
  });
});

describe("la mezcla", () => {
  it("el navegador descarta una respuesta con huella válida si cambió el contador durante la lectura", async () => {
    const rows = [row("a", "v1", { category: "open", status: "nuevo" })];
    const state = buildLeadsDeltaState({
      rows, since: "2026-12-02T12:00:00Z", catalogs: {}, listaNegra: {},
      maps: { adNames: {}, waNumbers: {}, adDeclarations: {}, agentNames: {}, priorCoverage: {}, shopifyLocations: {}, coverageRules: [] },
    })!;
    const read = vi.spyOn(reads, "loadLeadsQueueDelta").mockResolvedValue({
      ...state, ok: true, rows: [], removed: [], replacedBuckets: [], maps: {}, socialPending: 0, routingLabel: null, routed: false,
      snapshot: { counts: { por_llamar: 1, sin_llamar: 0 }, signature: "cola" },
    });
    try {
      const result = await fetchLeadsDelta(["tienda"], { rows, state, fullAt: 0 });
      expect(result).toMatchObject({ ok: false, reason: "conteos" });
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]![1]).not.toHaveProperty("membership");
      expect(rows[0]!.status).toBe("nuevo");
    } finally {
      read.mockRestore();
    }
  });
  it.each([true, false])("ante una baja sin fecha reconcilia solo una vez (reparada: %s)", async (repaired) => {
    const rows = [row("a", "v1"), row("b", "v1")];
    const state = buildLeadsDeltaState({
      rows, since: "2026-12-05T12:00:00Z", catalogs: {}, listaNegra: {},
      maps: { adNames: {}, waNumbers: {}, adDeclarations: {}, agentNames: {}, priorCoverage: {}, shopifyLocations: {}, coverageRules: [] },
    })!;
    const response = {
      ...state, ok: true as const, digest: queueDigest([rows[0]!]), rows: [], removed: [], maps: {},
      socialPending: 0, routingLabel: null, routed: true,
      snapshot: { counts: { por_llamar: 1, sin_llamar: 0 }, signature: "nueva" },
    };
    const read = vi.spyOn(reads, "loadLeadsQueueDelta").mockResolvedValueOnce({ ...response, versionRetried: true })
      .mockResolvedValueOnce({ ...response, replacedBuckets: repaired ? [membershipBucket("b")] : [] });
    try {
      const result = await fetchLeadsDelta(["tienda"], { rows, state, fullAt: 17 });
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[0]![1]).not.toHaveProperty("membership");
      expect(read.mock.calls[1]![1]).toMatchObject({ membership: queueMembership(rows), since: state.since });
      expect(result.versionRetried).toBe(true);
      if (repaired) expect(result).toMatchObject({ ok: true, base: { rows: [rows[0]], fullAt: 17 } });
      else expect(result).toMatchObject({ ok: false, reason: "huella" });
      expect(rows).toHaveLength(2);
    } finally {
      read.mockRestore();
    }
  });
  it("rechaza conteos del reparto que no cuadran con las filas, incluso si solo cambia la subcola", () => {
    const rows = [row("a", "1", { category: "open", status: "nuevo" }), row("b", "2", { category: "open", status: "no_responde" })];
    expect(queueCountsMatch(rows, { por_llamar: 2, sin_llamar: 1 })).toBe(true);
    expect(queueCountsMatch(rows, { por_llamar: 1, sin_llamar: 1 })).toBe(false);
    expect(queueCountsMatch(rows, { por_llamar: 2, sin_llamar: 2 })).toBe(false);
  });
  it("quita los que salieron, pone la versión nueva, vuelve a marcar la lista negra y ordena como siempre", () => {
    const base = [row("a", "1"), row("b", "1"), row("c", "1", { lista_negra: { source: "manual", motivo: "x", requirement: "adelanto" } })];
    const merged = mergeLeadsDelta(base, {
      rows: [row("b", "2", { needs_attention: true }), row("d", "2")],
      removed: [["a", "2"]],
      listaNegra: {},
    });
    expect(merged.map((r) => r.id)).toEqual(["b", "c", "d"]);
    expect(merged.every((r) => r.lista_negra === null)).toBe(true);
    expect(merged.find((r) => r.id === "b")!.updated_at).toBe("2");
  });
});

describe("la comparación del modo sombra", () => {
  const since = "2026-11-28T15:00:00.000Z";
  const old = "2026-11-28T14:00:00+00:00";
  const later = "2026-11-28T15:00:30+00:00";

  it("iguales: sin diferencias", () => {
    const full = [row("a", old), row("b", old)];
    expect(compareLeadsShadow(full, full.map((r) => ({ ...r })), [], since)).toMatchObject({ same: true, timing: 0, content: 0 });
  });

  it("lo que cambió después de la lectura entera es de tiempo, no un error", () => {
    const full = [row("a", old), row("b", old)];
    const merged = [row("a", later, { name: "editado" }), row("c", later)];
    const diff = compareLeadsShadow(full, merged, [["b", later]], since);
    expect(diff).toMatchObject({ same: true, timing: 3, content: 0, stale: 0, missing: 0, extra: 0 });
  });

  it("misma versión y distinto contenido, una versión más vieja, uno que falta o sobra: diferencias de verdad", () => {
    const full = [row("a", old), row("b", later), row("c", old)];
    const merged = [row("a", old, { name: "otro" }), row("b", old), row("d", old)];
    const diff = compareLeadsShadow(full, merged, [], since);
    expect(diff).toMatchObject({ same: false, content: 1, stale: 1, missing: 1, extra: 1, fields: ["name"] });
  });

  it("mismos leads en otro orden también cuenta", () => {
    const full = [row("a", old), row("b", old)];
    expect(compareLeadsShadow(full, [full[1]!, full[0]!], [], since)).toMatchObject({ same: false, orderDiffers: true });
  });

  it("los campos ausentes y los objetos con las claves en otro orden se comparan por valor", () => {
    expect(differingFields({ a: 1, b: undefined, c: { x: 1, y: 2 } }, { a: 1, c: { y: 2, x: 1 } })).toEqual([]);
    expect(differingFields({ a: null }, { a: undefined })).toEqual(["a"]);
  });
});

describe("la medición `leads:delta`", () => {
  it("acepta solo números, códigos y nombres de columnas", () => {
    const ok = parseClientPerformanceMetric({
      name: "leads:delta", durationMs: 420, deltaMode: "sombra", deltaResult: "parcial", kb: 48, changed: 280, removed: 12, rows: 13_600,
      same: true, timing: 3, content: 0, stale: 0, missing: 0, extra: 0, fields: "", maps: "agentNames", countsEqual: true, routed: false, compareMs: 31,
    });
    expect(ok).toMatchObject({ name: "leads:delta", deltaMode: "sombra", changed: 280, same: true, maps: "agentNames", compareMs: 31 });
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, deltaResult: "completa", deltaReason: "huella" })).toMatchObject({ deltaReason: "huella" });
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 0, deltaMode: "activo", deltaResult: "completa", deltaReason: "periodica" })).toMatchObject({ deltaReason: "periodica" });
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, deltaReason: "otra" })).toBeNull();
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, fields: "name,51999888777" })).toBeNull();
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, fields: "Ana Pérez" })).toBeNull();
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, maps: "adNames,telefonos" })).toBeNull();
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, same: "si" })).toBeNull();
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, sameSnapshot: true, countFields: "handoff,yape" })).toMatchObject({ sameSnapshot: true, countFields: "handoff,yape" });
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, countFields: "cliente" })).toBeNull();
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, deltaResult: "parcial", versionRetried: true }))
      .toMatchObject({ deltaResult: "parcial", versionRetried: true });
    expect(parseClientPerformanceMetric({ name: "leads:delta", durationMs: 1, versionRetried: "sí" })).toBeNull();
  });

  it("los nombres de columnas que no caben se cortan enteros", () => {
    const long = Array.from({ length: 60 }, (_, i) => `columna_${i}`);
    const kept = fieldList(long);
    expect(kept.length).toBeLessThanOrEqual(400);
    expect(kept.split(",").every((f) => long.includes(f))).toBe(true);
  });
});

describe("lo que no puede cambiar sin querer", () => {
  it("encendida (owner, 03-12-2026): las recargas automáticas de «Por llamar» son parciales", () => {
    expect(LEADS_DELTA_MODE).toBe("activo");
    expect(LEADS_FULL_REFRESH_MS).toBe(30 * 60_000);
  });

  it("solo en «activo» las recargas automáticas son parciales, y caen a la entera si algo no cuadra", () => {
    const board = readFileSync("components/leads.tsx", "utf8");
    expect(board).toContain('if (LEADS_DELTA_MODE !== "activo" || view !== "por_llamar" || !base) {');
    expect(board).toMatch(/if \(tabFullRefreshDue\(base\)\) \{[\s\S]{0,400}?reportLeadsPeriodicRefresh\(\);\s+router\.refresh\(\);/);
    // Una sola entera periódica por base mientras no llega (07-12-2026).
    expect(board).toContain("if (asked && asked.base === base && Date.now() - asked.at < LEADS_PERIODIC_RETRY_MS) return;");
    expect(board).toContain("periodicAskedRef.current = { base, at: Date.now() };");
    expect(board).toMatch(/if \(!outcome\.ok\) \{\s+router\.refresh\(\);/);
    const client = readFileSync("lib/leads-delta-client.ts", "utf8");
    expect(client).toContain('if (!deltaMatches(rows, changes.digest)) {');
  });

  it("la entera de cada 30 minutos llega con el desfase de cada pestaña (06-12-2026)", () => {
    expect(LEADS_FULL_REFRESH_SPREAD_MS).toBe(10 * 60_000);
    const min = 60_000;
    expect(leadsFullRefreshDue(0, 0, 30 * min)).toBe(true);
    expect(leadsFullRefreshDue(0, 0, 30 * min - 1)).toBe(false);
    expect(leadsFullRefreshDue(0, 1, 39 * min)).toBe(false);
    expect(leadsFullRefreshDue(0, 1, 40 * min)).toBe(true);
    expect(leadsFullRefreshDue(0, 0.5, 34 * min)).toBe(false);
    expect(leadsFullRefreshDue(0, 0.5, 35 * min)).toBe(true);
    // Un desfase fuera de rango no la adelanta ni la aplaza más de 10 minutos.
    expect(leadsFullRefreshDue(0, -3, 30 * min)).toBe(true);
    expect(leadsFullRefreshDue(0, 7, 40 * min)).toBe(true);
    expect(leadsFullRefreshDue(0, Number.NaN, 30 * min)).toBe(true);
    const client = readFileSync("lib/leads-delta-client.ts", "utf8");
    expect(client).toContain('const TAB_FULL_REFRESH_SPREAD = typeof window === "undefined" ? 0 : Math.random();');
  });

  it("después de un guardado se recarga la cola, no la página entera (06-12-2026)", () => {
    const board = readFileSync("components/leads.tsx", "utf8");
    // El sondeo (2), «Marcar ganado» y otras con refreshList, el guardado sin
    // datos (pedido, voz, Anura), la reasignación y el handoff resuelto.
    expect(board.match(/refreshQueueRef\.current\(\);/g)?.length).toBe(6);
    expect(board).toContain("if (update.refreshList) refreshQueueRef.current();");
    expect(board).toContain("refreshQueueRef.current(); // reflect status/queue changes in the list + counts");
    expect(board).toMatch(/await resolveHandoff\(lead\.id\);\s+refreshQueueRef\.current\(\);/);
    expect(board).toMatch(/setReassignDone\(message\);\s+refreshQueueRef\.current\(\);/);
    // Una recarga que sale después deja sin valor a la anterior.
    expect(board).toContain("if (deltaBaseRef.current !== base || seq !== deltaSeqRef.current) return;");
  });

  it("las acciones que la gaveta usa no traen la pantalla en la respuesta (06-12-2026)", () => {
    const actions = readFileSync("app/dashboard/leads/actions.ts", "utf8");
    const body = (name: string) => {
      const start = actions.indexOf(`export async function ${name}(`);
      const end = actions.indexOf("\nexport async function ", start + 1);
      return actions.slice(start, end === -1 ? undefined : end);
    };
    for (const name of ["resolveHandoff", "confirmLeadWon", "sendLeadMedia", "generateOrder"]) {
      expect(body(name), name).not.toContain("revalidatePath(");
    }
    // Mensajes y plantillas ya revalidaban dentro de `after()`.
    for (const name of ["sendLeadMessage", "sendLeadTemplate"]) {
      const code = body(name);
      const afterAt = code.indexOf("after(async () => {");
      expect(afterAt, name).toBeGreaterThan(-1);
      expect(code.indexOf("revalidatePath("), name).toBeGreaterThan(afterAt);
      expect(code.match(/revalidatePath\(/g)?.length, name).toBe(1);
    }
    expect(body("resolveHandoff")).toContain('revalidateAfterResponse("/dashboard/leads");');
    expect(body("confirmLeadWon")).toContain('revalidateAfterResponse("/dashboard/leads");');
    expect(body("sendLeadMedia")).toContain('revalidateAfterResponse("/dashboard/leads");');
    expect(body("generateOrder")).toContain('revalidateAfterResponse("/dashboard/leads", "/dashboard");');
    expect(actions).toMatch(/function revalidateAfterResponse\(\.\.\.paths: string\[\]\) \{\s+after\(\(\) => \{\s+for \(const path of paths\) revalidatePath\(path\);/);
  });

  it("la cola trae la versión de cada lead y la página arma la huella solo en «Por llamar»", () => {
    expect(readFileSync("lib/leads-access.ts", "utf8").replaceAll("\r\n", "\n")).toMatch(/"claimed_at",\n(?:\s*\/\/.*\n)*\s*"updated_at",\n\]\.join\(","\);/);
    const page = readFileSync("app/dashboard/leads/page.tsx", "utf8");
    expect(page).toContain('const deltaState = inQueue && LEADS_DELTA_MODE !== "apagado"');
    // La hora de la base es la de ANTES de leer la cola.
    expect(page.indexOf("const deltaSince = new Date().toISOString();")).toBeLessThan(page.indexOf('const readPromise = load.timed("lista"'));
  });

  it("la lectura parcial va por la ruta de lecturas, con sus datos validados y la vista recortada a las tiendas de la persona", () => {
    const route = readFileSync("app/api/leads/read/route.ts", "utf8");
    expect(route).toContain("loadLeadsQueueDelta: z.tuple([scope, z.object({");
    const actions = readFileSync("app/dashboard/leads/actions.ts", "utf8");
    expect(actions).toContain('if (!scope.length || scope.length !== storeIds.length) return { ok: false, reason: "alcance" };');
  });
});
