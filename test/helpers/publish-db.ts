// Las tablas de «Publicar videos» en memoria: lo justo de supabase-js que usan
// lib/meta-publish-server.ts y lib/meta-publish-store.ts, con el índice único
// que no deja abrir dos veces el mismo pedido.

import type { SupabaseClient } from "@supabase/supabase-js";

export type Row = Record<string, any>;

const JOB_DEFAULTS = {
  status: "pending", error: null, warning: null, attempts: 0, locked_until: null, new_adset_id: null, adset_ready: false,
  next_retry_at: null, wait_kind: null, wait_reason: null,
};
const ITEM_DEFAULTS = {
  status: "pending", upload_session_id: null, video_id: null, image_hash: null, next_start: null, next_end: null, uploaded_at: null,
  creative_id: null, ad_id: null, attempts: 0, upload_starts: 0, error: null, locked_until: null, next_check_at: null,
};

export function publishDb(opts: { now?: () => Date; failItems?: boolean } = {}) {
  const tables: Record<string, Row[]> = { meta_publish_jobs: [], meta_publish_items: [], memberships: [] };
  const now = opts.now ?? (() => new Date("2026-12-30T15:00:00Z"));
  let seq = 0;
  const live = (r: Row) => r.status === "pending" || r.status === "running";
  const clash = (rows: Row[]) =>
    rows.some((a, i) => a.request_key && live(a) && rows.some((b, j) => j > i && live(b) && a.store_id === b.store_id && a.request_key === b.request_key && a.part === b.part));

  function builder(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    const orders: { col: string; asc: boolean }[] = [];
    let mode: "select" | "insert" | "update" | "delete" = "select";
    let payload: any = null;
    let limit = Infinity;

    function run() {
      const rows = (tables[table] ??= []);
      if (mode === "insert") {
        if (opts.failItems && table === "meta_publish_items") return { data: null, error: { code: "XX000", message: "se cayó la base" } };
        const add = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({
          id: `row-${++seq}`, created_at: now().toISOString(), ...(table === "meta_publish_jobs" ? JOB_DEFAULTS : ITEM_DEFAULTS), ...r,
        }));
        if (table === "meta_publish_jobs" && clash([...rows, ...add])) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"meta_publish_jobs_live_key\"" } };
        rows.push(...add);
        return { data: null, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === "delete") {
        tables[table] = rows.filter((r) => !hit.includes(r));
        return { data: null, error: null };
      }
      if (mode === "update") {
        const next = rows.map((r) => (hit.includes(r) ? { ...r, ...payload } : r));
        if (table === "meta_publish_jobs" && clash(next)) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"meta_publish_jobs_live_key\"" } };
        for (const r of hit) Object.assign(r, payload);
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      const sorted = [...hit].sort((a, b) => {
        for (const { col, asc } of orders) if (a[col] !== b[col]) return (a[col] < b[col] ? -1 : 1) * (asc ? 1 : -1);
        return 0;
      });
      return { data: sorted.slice(0, limit).map((r) => ({ ...r })), error: null };
    }

    const q: any = {
      select: () => q,
      insert: (rows: Row | Row[]) => ((mode = "insert"), (payload = rows), q),
      update: (patch: Row) => ((mode = "update"), (payload = patch), q),
      delete: () => ((mode = "delete"), q),
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
      in: (col: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), q),
      order: (col: string, o: { ascending?: boolean } = {}) => (orders.push({ col, asc: o.ascending !== false }), q),
      limit: (n: number) => ((limit = n), q),
      maybeSingle: async () => {
        const res = run();
        return res.error ? res : { data: (res.data as Row[])[0] ?? null, error: null };
      },
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, ko),
    };
    return q;
  }
  return { client: { from: (t: string) => builder(t) } as unknown as SupabaseClient, tables };
}
