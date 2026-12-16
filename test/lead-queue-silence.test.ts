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

describe("la 0376: el mismo corte, incrustado en cada consulta (08-12-2026)", () => {
  const sql = readFileSync("db/migrations/0386_lead_queue_alive_inline.sql", "utf8");
  const body = (name: string) => {
    const start = sql.indexOf(`function public.${name}(`);
    return sql.slice(start, sql.indexOf("$$;", start));
  };

  it("lead_queue_alive no lleva subconsulta: así Postgres la incrusta", () => {
    const f = body("lead_queue_alive");
    expect(f).not.toMatch(/\bexists\b|\bfrom\b/i);
    expect(f).not.toMatch(/\bset\s+\w+\s*=/i);
    expect(f).not.toMatch(/security definer/i);
    // Las mismas preguntas de la 0369, en el mismo orden; el carrito, al final.
    const old = readFileSync("db/migrations/0369_lead_queue_silence.sql", "utf8");
    const oldBody = old.slice(old.indexOf("function public.lead_queue_alive("), old.indexOf("$$;", old.indexOf("function public.lead_queue_alive(")));
    const flat = (s: string) => s.replace(/\s+/g, " ");
    const datesOf = (s: string) => flat(s).slice(flat(s).indexOf("select case"), flat(s).indexOf("when p_draft_gid is null then false"));
    expect(datesOf(f)).toBe(datesOf(oldBody));
    expect(flat(f)).toContain("when p_draft_gid is null then false else public.lead_queue_cart_alive(p_store_id, p_draft_gid, p_now) end");
  });

  it("el carrito se busca con la misma subconsulta y las mismas fechas de la 0369", () => {
    const flat = (s: string) => s.replace(/\s+/g, " ");
    const old = flat(readFileSync("db/migrations/0369_lead_queue_silence.sql", "utf8"));
    const oldExists = old.slice(old.indexOf("else exists ("), old.indexOf("end $$;", old.indexOf("else exists (")));
    const cart = flat(body("lead_queue_cart_alive"));
    expect(cart).toContain(oldExists.replace("else exists (", "select exists (").trim());
    expect(cart).toMatch(/language sql stable security invoker/);
  });

  it("permisos como la 0369: el servidor y la lista sí, anon no", () => {
    expect(sql).toContain("revoke all on function public.lead_queue_cart_alive(uuid,text,timestamptz) from public, anon;");
    expect(sql).toContain("grant execute on function public.lead_queue_cart_alive(uuid,text,timestamptz) to authenticated, service_role;");
    expect(sql).toContain("grant execute on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) to authenticated, service_role;");
    // No toca los conteos ni el reparto: la llaman por su nombre.
    expect(sql).not.toMatch(/function public\.(lead_queue_counts|lead_routing_scope|lead_insights_rollup|queue_alive)\(/);
  });

  it("la prueba de la base corre después de la de la 0369 y vuelve a aplicar la 0376", () => {
    const verify = readFileSync("scripts/verify-db.sh", "utf8");
    expect(verify.indexOf("lead_queue_alive_inline_smoke.sql")).toBeGreaterThan(verify.indexOf("lead_queue_silence_smoke.sql"));
    const smoke = readFileSync("scripts/sql/lead_queue_alive_inline_smoke.sql", "utf8");
    expect(smoke.split("\\ir ../../db/migrations/0386_lead_queue_alive_inline.sql")).toHaveLength(3);
    expect(smoke).toContain("explain (verbose, costs off)");
  });

  it("el MOM lo dice", () => {
    const mom = readFileSync("docs/mom/master-pedidos-v1.md", "utf8").replace(/\s+/g, " ");
    expect(mom).toContain("**El corte sin una función aparte por lead (08-12-2026, 0376; la regla no cambia).**");
  });
});

describe("la 0387: el carrito sin recalcular la RLS por lead (16-12-2026)", () => {
  const sql = readFileSync("db/migrations/0387_lead_queue_cart_alive_private.sql", "utf8");
  const flat = (s: string) => s.replace(/\s+/g, " ");
  const body = (qualified: string) => {
    const start = sql.indexOf(`function ${qualified}(`);
    return flat(sql.slice(start, sql.indexOf("$$;", start)));
  };

  it("el carrito va en private, con SECURITY DEFINER y search_path fijo, y con la misma pregunta de la 0376", () => {
    const cart = body("private.lead_queue_cart_alive");
    expect(cart).toContain("language sql stable security definer set search_path = public");
    const inline = flat(readFileSync("db/migrations/0386_lead_queue_alive_inline.sql", "utf8"));
    const start = inline.indexOf("select exists (");
    const question = inline.slice(start, inline.indexOf("$$;", start)).trim();
    expect(cart).toContain(question);
  });

  it("lead_queue_alive sigue igual salvo el carrito: sin SET ni security definer, para incrustarse", () => {
    const alive = body("public.lead_queue_alive");
    expect(alive).toMatch(/language sql stable security invoker as/);
    expect(alive).not.toMatch(/security definer|\bset\s+\w+\s*=/i);
    const inline = readFileSync("db/migrations/0386_lead_queue_alive_inline.sql", "utf8");
    const s = inline.indexOf("function public.lead_queue_alive(");
    const before = flat(inline.slice(s, inline.indexOf("$$;", s)));
    expect(alive).toBe(before.replace("else public.lead_queue_cart_alive(", "else private.lead_queue_cart_alive("));
  });

  it("anon no llega a private; la lista y el servidor sí", () => {
    expect(sql).toContain("revoke all on schema private from public, anon;");
    expect(sql).toContain("grant usage on schema private to authenticated, service_role;");
    expect(sql).toContain("revoke all on function private.lead_queue_cart_alive(uuid,text,timestamptz) from public, anon;");
    expect(sql).toContain("grant execute on function private.lead_queue_cart_alive(uuid,text,timestamptz) to authenticated, service_role;");
    expect(sql).not.toMatch(/function public\.(lead_queue_counts|lead_routing_scope|lead_insights_rollup|queue_alive)\(/);
  });

  it("la prueba de la base corre después de la de la 0376 y la vuelve a aplicar", () => {
    const verify = readFileSync("scripts/verify-db.sh", "utf8");
    expect(verify.indexOf("lead_queue_cart_alive_private_smoke.sql")).toBeGreaterThan(verify.indexOf("lead_queue_alive_inline_smoke.sql"));
    const smoke = readFileSync("scripts/sql/lead_queue_cart_alive_private_smoke.sql", "utf8");
    expect(smoke.split("\\ir ../../db/migrations/0387_lead_queue_cart_alive_private.sql")).toHaveLength(3);
    expect(smoke).toContain("set request.test_uid = '00000000-0000-0000-0000-00000000000b';");
  });

  it("el MOM lo cuenta", () => {
    const mom = readFileSync("docs/mom/master-pedidos-v1.md", "utf8").replace(/\s+/g, " ");
    expect(mom).toContain("**El carrito del corte sin recalcular la RLS por lead (16-12-2026, 0387; la regla no cambia).**");
  });
});
