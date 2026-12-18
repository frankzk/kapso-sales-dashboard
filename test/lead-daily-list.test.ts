import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DAILY_NEW_SHARE, dailyLeadList, dailyListSummary, dailyNewReserve, dailyQuotas } from "@/lib/lead-daily-list";
import { parseLeadRouting, validDailyCapacity } from "@/lib/lead-routing";

const aurela = "00000000-0000-0000-0000-00000000000a", kenku = "00000000-0000-0000-0000-00000000000b";
const ranked = (pattern: string) => [...pattern].map((c, i) => ({ id: `${c}${i}`, store_id: c === "A" ? aurela : kenku }));
const read = (p: string) => readFileSync(p, "utf8");

describe("la lista del día (Leads por día)", () => {
  it("reparte 250 con 90/10 en 225 Aurela y 25 Kenku", () => {
    expect(dailyQuotas(250, { [aurela]: 90, [kenku]: 10 })).toEqual({ [aurela]: 225, [kenku]: 25 });
    expect(dailyQuotas(7, { [aurela]: 50, [kenku]: 50 })).toEqual({ [aurela]: 4, [kenku]: 3 });
  });

  it("toma los primeros de cada tienda en orden de prioridad", () => {
    const rows = ranked("KKKAAAAAAAAAAK"); // 10 Aurela, 4 Kenku
    const ids = dailyLeadList(rows, { capacity: 10, weights: { [aurela]: 90, [kenku]: 10 } });
    expect(ids.size).toBe(10);
    expect(rows.filter((r) => ids.has(r.id) && r.store_id === kenku).map((r) => r.id)).toEqual(["K0"]);
    expect(rows.filter((r) => ids.has(r.id) && r.store_id === aurela)).toHaveLength(9);
  });

  it("si Aurela no alcanza, completa con Kenku (los siguientes más prioritarios)", () => {
    const rows = ranked("KAKKAKKKKK"); // 2 Aurela, 8 Kenku
    const ids = dailyLeadList(rows, { capacity: 5, weights: { [aurela]: 90, [kenku]: 10 } });
    expect([...ids].sort()).toEqual(["A1", "A4", "K0", "K2", "K3"].sort());
  });

  it("sin porcentajes, los N más prioritarios; con menos leads que la capacidad, todos", () => {
    const rows = ranked("KAKA");
    expect([...dailyLeadList(rows, { capacity: 2, weights: null })]).toEqual(["K0", "A1"]);
    expect(dailyLeadList(rows, { capacity: 250, weights: { [aurela]: 90, [kenku]: 10 } }).size).toBe(4);
    expect(dailyLeadList(rows, { capacity: 0, weights: null }).size).toBe(0);
  });

  it("resume la lista por tienda", () => {
    const names = new Map([[aurela, "Aurela"], [kenku, "Kenku Peru"]]);
    expect(dailyListSummary(ranked("AAK"), names)).toBe("Tu lista del día: 3 · 2 Aurela · 1 Kenku Peru");
  });

  it("valida «Leads por día» entre 1 y 1000 (o vacío)", () => {
    expect(validDailyCapacity(null)).toBe(true);
    expect(validDailyCapacity(250)).toBe(true);
    expect(validDailyCapacity(0)).toBe(false);
    expect(validDailyCapacity(1001)).toBe(false);
    expect(validDailyCapacity(2.5)).toBe(false);
    const base = { enabled: true, freshHours: 24 };
    const ok = parseLeadRouting({ ...base, assignments: [{ userId: aurela, blocks: [], backup: false, dailyCapacity: 250 }] });
    expect(ok?.assignments[0]?.dailyCapacity).toBe(250);
    expect(parseLeadRouting({ ...base, assignments: [{ userId: aurela, blocks: [], backup: false, dailyCapacity: 0 }] })).toBeNull();
    const absent = parseLeadRouting({ ...base, assignments: [{ userId: aurela, blocks: [], backup: false }] });
    expect(absent?.assignments[0]).not.toHaveProperty("dailyCapacity");
  });

  it("la base guarda y devuelve la capacidad; Equipo la edita; Leads filtra Por llamar", () => {
    const sql = read("db/migrations/0338_lead_daily_list.sql");
    expect(sql).toMatch(/daily_capacity integer\s+check \(daily_capacity is null or daily_capacity between 1 and 1000\)/);
    expect(sql).toContain("when v_assignment ? 'dailyCapacity'");
    expect(sql).toContain("'capacity',v_capacity");
    expect(read("db/apply.sql")).toContain("0338_lead_daily_list");
    expect(read("lib/lead-routing-access.ts")).toContain("daily_capacity");
    const team = read("components/team-lead-routing.tsx");
    expect(team).toContain("Leads por día");
    expect(team.match(/<DailyCapacityInput /g)).toHaveLength(2);
    const leads = read("components/leads.tsx");
    expect(leads).toContain("dailyLeadList(ranked, dailyPlan, { isNew, seenAt:");
    expect(leads).toContain("!isInCallQueue(l) || dailyList.ids.has(l.id)");
  });
});

// «Reservar para nuevos» (owner, 18-12-2026): las asesoras con lista del día
// veían «solo chats de días anteriores». El 20 % del cupo de cada tienda se
// guarda para los leads que entraron hoy, los más recientes primero.
describe("la lista del día guarda sitio para los leads de hoy", () => {
  type Row = { id: string; store_id: string; nuevo: boolean; at: number };
  const row = (id: string, store: string, nuevo = false, at = 0): Row => ({ id, store_id: store, nuevo, at });
  const fresh = { isNew: (r: Row) => r.nuevo, seenAt: (r: Row) => r.at };

  it("guarda el 20 % del cupo de cada tienda", () => {
    expect(DAILY_NEW_SHARE).toBe(0.2);
    expect(dailyNewReserve(25)).toBe(5);
    expect(dailyNewReserve(100)).toBe(20);
    expect(dailyNewReserve(175)).toBe(35);
    expect(dailyNewReserve(2)).toBe(0);
  });

  it("los de días anteriores ya no llenan todo el cupo de Kenku: entran sus 5 de hoy más recientes", () => {
    // Kenku: 30 leads viejos más prioritarios y 8 de hoy, que puntúan abajo.
    const viejos = Array.from({ length: 30 }, (_, i) => row(`K-viejo-${i}`, kenku));
    const hoy = Array.from({ length: 8 }, (_, i) => row(`K-hoy-${i}`, kenku, true, 1_000 + i));
    const aurelaRows = Array.from({ length: 300 }, (_, i) => row(`A-${i}`, aurela));
    const ranked = [...viejos, ...aurelaRows, ...hoy];
    const ids = dailyLeadList(ranked, { capacity: 250, weights: { [aurela]: 90, [kenku]: 10 } }, fresh);
    expect(ids.size).toBe(250);
    const kenkuIds = ranked.filter((r) => r.store_id === kenku && ids.has(r.id)).map((r) => r.id);
    expect(kenkuIds).toHaveLength(25);
    expect(kenkuIds.filter((id) => id.startsWith("K-viejo"))).toEqual(viejos.slice(0, 20).map((r) => r.id));
    // Los más recientes primero: entraron a los 1.007, 1.006, 1.005, 1.004 y 1.003.
    expect(kenkuIds.filter((id) => id.startsWith("K-hoy")).sort()).toEqual(["K-hoy-3", "K-hoy-4", "K-hoy-5", "K-hoy-6", "K-hoy-7"]);
    // Sin la reserva (como antes), ninguno de hoy.
    const antes = dailyLeadList(ranked, { capacity: 250, weights: { [aurela]: 90, [kenku]: 10 } });
    expect([...antes].filter((id) => id.startsWith("K-hoy"))).toHaveLength(0);
  });

  it("un lead de hoy muy prioritario entra por prioridad y no gasta la reserva", () => {
    const ranked = [row("K-hoy-carrito", kenku, true, 5), ...Array.from({ length: 12 }, (_, i) => row(`K-viejo-${i}`, kenku)), row("K-hoy-saludo", kenku, true, 9)];
    const ids = dailyLeadList(ranked, { capacity: 10, weights: null }, fresh);
    expect(ids.size).toBe(10);
    expect(ids.has("K-hoy-carrito")).toBe(true);
    expect(ids.has("K-hoy-saludo")).toBe(true);
    expect([...ids].filter((id) => id.startsWith("K-viejo"))).toHaveLength(8);
  });

  it("si no hay leads de hoy suficientes, su sitio vuelve a la prioridad", () => {
    const ranked = [...Array.from({ length: 30 }, (_, i) => row(`K-viejo-${i}`, kenku)), row("K-hoy-0", kenku, true, 1)];
    const ids = dailyLeadList(ranked, { capacity: 10, weights: null }, fresh);
    expect(ids.size).toBe(10);
    expect(ids.has("K-hoy-0")).toBe(true);
    expect([...ids].filter((id) => id.startsWith("K-viejo"))).toEqual(ranked.slice(0, 9).map((r) => r.id));
  });

  it("la cabecera dice cuántos de la lista son de hoy", () => {
    const names = new Map([[aurela, "Aurela"], [kenku, "Kenku Peru"]]);
    expect(dailyListSummary(ranked("AAK"), names, 1)).toBe("Tu lista del día: 3 · 2 Aurela · 1 Kenku Peru · 1 de hoy");
    expect(dailyListSummary(ranked("AAK"), names, 0)).toBe("Tu lista del día: 3 · 2 Aurela · 1 Kenku Peru");
  });
});
