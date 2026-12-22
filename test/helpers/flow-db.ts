import type { SupabaseClient } from "@supabase/supabase-js";

// Lo justo de PostgREST en memoria para las pruebas de Flow: filtros, un
// insert que respeta el índice único de `operation_number`, y fallos a pedido.

export type FlowRow = Record<string, unknown>;
interface DbError {
  message: string;
  code?: string;
}

export function fakeFlowDb(initial: Record<string, FlowRow[]>) {
  const tables: Record<string, FlowRow[]> = initial;
  const failures: { table: string; op: string; error: DbError }[] = [];
  let seq = 0;

  const from = (table: string) => {
    const filters: ((r: FlowRow) => boolean)[] = [];
    let op: "select" | "insert" | "update" = "select";
    let payload: FlowRow = {};
    let sort: { col: string; asc: boolean } | null = null;
    let max = Infinity;

    const run = (): { data: FlowRow[] | null; error: DbError | null } => {
      const i = failures.findIndex((f) => f.table === table && f.op === op);
      if (i >= 0) return { data: null, error: failures.splice(i, 1)[0]!.error };
      const rows = (tables[table] ??= []);
      if (op === "insert") {
        const number = payload.operation_number;
        if (table === "order_payments" && number && rows.some((r) => r.operation_number === number && r.validation_status !== "rechazado")) {
          return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "order_payments_operation_uniq"' } };
        }
        const row = { id: `id-${++seq}`, ...payload };
        rows.push(row);
        return { data: [{ ...row }], error: null };
      }
      let hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, payload));
      if (sort) {
        const { col, asc } = sort;
        hit = [...hit].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (asc ? 1 : -1));
      }
      return { data: hit.slice(0, max).map((r) => ({ ...r })), error: null };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (row: FlowRow) => ((op = "insert"), (payload = row), b),
      update: (row: FlowRow) => ((op = "update"), (payload = row), b),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), b),
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), b),
      not: (c: string, _op: string, v: unknown) => (filters.push((r) => (r[c] ?? null) !== v), b),
      gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
      order: (col: string, o?: { ascending?: boolean }) => ((sort = { col, asc: o?.ascending !== false }), b),
      limit: (n: number) => ((max = n), b),
      maybeSingle: one,
      single: one,
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  };

  return {
    admin: { from } as unknown as SupabaseClient,
    tables,
    /** El siguiente `op` sobre `table` falla con ese error, una vez. */
    fail: (table: string, op: "select" | "insert" | "update", error: DbError) => void failures.push({ table, op, error }),
  };
}
