// Los leads que ya no vuelven salen de «Por llamar» (owner, 07-12-2026; 0369).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  LEAD_QUEUE_SILENCE_DAYS,
  QUEUE_ALIVE_COLUMN,
  noteQueueAliveError,
  queueAliveAvailable,
  resetQueueAliveForTests,
  withQueueAlive,
} from "@/lib/lead-queue-silence";

afterEach(() => resetQueueAliveForTests());

describe("el corte en la lectura de la lista", () => {
  const query = () => {
    const calls: Array<[string, boolean]> = [];
    const q = { is: (column: string, value: boolean) => { calls.push([column, value]); return q; } };
    return { q, calls };
  };

  it("son 96 días y la lista pide `queue_alive = true`", () => {
    expect(LEAD_QUEUE_SILENCE_DAYS).toBe(96);
    const { q, calls } = query();
    withQueueAlive(q);
    expect(calls).toEqual([[QUEUE_ALIVE_COLUMN, true]]);
    expect(QUEUE_ALIVE_COLUMN).toBe("queue_alive");
  });

  it("sin la 0369 lee como antes, y vuelve a probar a los 10 minutos", () => {
    const t0 = Date.parse("2026-12-07T15:30:00.000Z");
    expect(noteQueueAliveError({ message: "otra cosa" }, t0)).toBe(false);
    expect(queueAliveAvailable(t0)).toBe(true);
    expect(noteQueueAliveError({ message: "column leads.queue_alive does not exist" }, t0)).toBe(true);
    expect(queueAliveAvailable(t0 + 1_000)).toBe(false);
    const { q, calls } = query();
    // `withQueueAlive` mira la hora real: con la marca recién puesta, no filtra.
    noteQueueAliveError({ message: "column leads.queue_alive does not exist" });
    withQueueAlive(q);
    expect(calls).toEqual([]);
    expect(queueAliveAvailable(Date.now() + 10 * 60_000)).toBe(true);
  });
});

describe("la misma regla en la lista, los conteos y el reparto", () => {
  const sql = readFileSync("db/migrations/0369_lead_queue_silence.sql", "utf8");
  const flat = (s: string) => s.replace(/--.*$/gm, "").replace(/\s+/g, " ");

  it("la base corta a los 96 días desde la medianoche de Lima, con la cita y el carrito como excepciones", () => {
    const f = flat(sql);
    const today = "(date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima')";
    expect(f).toContain(`when p_followup >= ${today} then true`);
    expect(f).toContain(`when coalesce(greatest(p_first_seen, p_last_inbound) >= ${today} - interval '96 days', true) then true`);
    expect(f).toContain("when p_draft_gid is null then false");
    expect(f).toContain(`d.store_id = p_store_id and d.draft_order_gid = p_draft_gid and d.created_at <= p_now and d.created_at >= ${today} - interval '96 days'`);
    // Sin cláusula SET: se incrusta en la consulta (como `lead_in_call_queue`, 0362).
    for (const fn of ["function public.lead_queue_alive(", "function public.queue_alive("]) {
      const head = f.slice(f.indexOf(fn), f.indexOf("$$", f.indexOf(fn)));
      expect(head, fn).not.toMatch(/\bset\b/i);
    }
    expect(f).toContain("select public.lead_queue_alive(l.first_seen_at, l.last_inbound_at, l.next_followup_at, l.store_id, l.draft_order_gid, now())");
  });

  it("solo «Por llamar» y «Sin llamar» llevan el corte; los demás conteos, iguales", () => {
    const f = flat(sql);
    expect(f.match(/public\.lead_queue_alive\(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,p_now\)/g)).toHaveLength(2);
    expect(f.match(/public\.lead_queue_alive\(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,now\(\)\)/g)).toHaveLength(3);
    expect(f).toContain("count(*) filter (where status = 'yape_por_verificar'),");
    expect(f).toContain("'seguimientos',count(*) filter(where allowed and next_followup_at<=now()),");
  });

  it("el reparto es el de la 0359 salvo esos dos conteos, y repite el work_mem de la 0362", () => {
    const old = readFileSync("db/migrations/0359_lead_appointment_reassign.sql", "utf8");
    const body = (s: string) => s.slice(s.indexOf("create or replace function public.lead_routing_scope("), s.indexOf("$$;", s.indexOf("create or replace function public.lead_routing_scope(")));
    const before = body(old);
    const after = body(sql)
      .replace(/\n\s*-- 0369:[^\n]*/, "")
      .replace(/ and public\.lead_queue_alive\(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,now\(\)\)/g, "");
    expect(after).toBe(before);
    expect(sql).toContain("alter function public.lead_routing_scope(uuid, uuid[], uuid) set work_mem = '32MB';");
  });

  it("la lista, las versiones y las fichas leen con el mismo corte, y el tope sube a 30.000", () => {
    const access = readFileSync("lib/leads-access.ts", "utf8");
    expect(access).toContain("export const LEADS_PAGE_CAP = 30_000;");
    expect(access).toContain('return withQueueAlive(q.in("category", ["open", "hot"]).neq("status", "yape_por_verificar"));');
    expect(access).toContain("q = withQueueAlive(q");
    // Sin la 0369: otra vez, sin el corte, en la lista, en las versiones y en las fichas.
    expect(access.match(/if \(drained\.queueAliveMissing\) drained = await drainLeadSlices/g)).toHaveLength(2);
    expect(access).toContain("if (res.error && noteQueueAliveError(res.error)) res = await read();");
    expect(access).toContain("if (noteQueueAliveError(res.error)) queueAliveMissing = true;");
  });

  it("el MOM lo dice", () => {
    const mom = readFileSync("docs/mom/master-pedidos-v1.md", "utf8").replace(/\s+/g, " ");
    expect(mom).toContain("**Los leads que ya no vuelven salen de «Por llamar» (07-12-2026, decisión del owner; 0369).**");
    expect(mom).toContain("más de 96 días");
  });
});
