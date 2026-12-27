// Una base en memoria para las acciones del agente de IA: lo justo de
// supabase-js que usan sus flujos (select, insert, update, upsert y filtros).

import type { SupabaseClient } from "@supabase/supabase-js";

export type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

export function memoryDb(seed: Record<string, Row[]> = {}, opts: { missing?: boolean; insertError?: { code: string; message: string } } = {}) {
  const tables: Record<string, Row[]> = { agent_actions: [], agent_action_settings: [], order_events: [], ...seed };
  let seq = 0;
  const missingError = { code: "PGRST205", message: "Could not find the table 'public.agent_actions' in the schema cache" };

  function builder(table: string) {
    const filters: Filter[] = [];
    let mode: "select" | "insert" | "update" | "upsert" = "select";
    let conflict: string[] = [];
    let payload: Row | null = null;
    let returning = false;
    let head = false;
    let limit: number | null = null;
    let single: "one" | "maybe" | null = null;

    function run() {
      if (opts.missing && table.startsWith("agent_action")) return { data: null, error: missingError, count: null };
      const rows = (tables[table] ??= []);
      if (mode === "upsert") {
        const existing = rows.find((r) => conflict.every((k) => r[k] === payload![k]));
        if (existing) Object.assign(existing, payload);
        else rows.push({ ...payload });
        return { data: null, error: null };
      }
      if (mode === "insert") {
        if (opts.insertError) return { data: null, error: opts.insertError };
        const row: Row = { id: `id-${++seq}`, created_at: new Date(Date.UTC(2026, 10, 8, 15, 0, seq)).toISOString(), resolved_at: null, details: {}, ...payload };
        if (row.code_hash && rows.some((r) => r.code_hash === row.code_hash)) return { data: null, error: { code: "23505", message: "duplicate" } };
        rows.push(row);
        const data = returning ? (single ? row : [row]) : null;
        return { data, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") {
        for (const r of hit) Object.assign(r, payload);
        return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (head) return { data: null, error: null, count: hit.length };
      const out = limit == null ? hit : hit.slice(0, limit);
      if (single === "maybe") return { data: out[0] ? { ...out[0] } : null, error: null };
      if (single === "one") return out[0] ? { data: { ...out[0] }, error: null } : { data: null, error: { code: "PGRST116", message: "no rows" } };
      return { data: out.map((r) => ({ ...r })), error: null, count: out.length };
    }

    const q = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) {
        if (mode !== "select") returning = true;
        if (o?.head) head = true;
        return q;
      },
      insert(row: Row) {
        mode = "insert";
        payload = row;
        return q;
      },
      upsert(row: Row, o: { onConflict?: string } = {}) {
        mode = "upsert";
        payload = row;
        conflict = (o.onConflict ?? "").split(",").filter(Boolean);
        return q;
      },
      update(patch: Row) {
        mode = "update";
        payload = patch;
        return q;
      },
      eq(col: string, v: unknown) {
        filters.push((r) => r[col] === v);
        return q;
      },
      neq(col: string, v: unknown) {
        filters.push((r) => r[col] !== v);
        return q;
      },
      in(col: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[col]));
        return q;
      },
      gte(col: string, v: string) {
        filters.push((r) => typeof r[col] === "string" && (r[col] as string) >= v);
        return q;
      },
      limit(n: number) {
        limit = n;
        return q;
      },
      maybeSingle() {
        single = "maybe";
        return Promise.resolve(run());
      },
      single() {
        single = "one";
        return Promise.resolve(run());
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return q;
  }
  return { client: { from: (t: string) => builder(t) } as unknown as SupabaseClient, tables };
}
