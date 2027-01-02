// 0400 — El reparto de Leads lee las llamadas una sola vez (01-01-2027, owner: «Prepara los cuatro arreglos»). Solo
// rendimiento: la igualdad de respuestas la prueba scripts/sql/lead_routing_scope_once_smoke.sql; aquí se vigila que lo
// que ahorra no se pierda y que 0401 y 0402 queden como son.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const flat = (s: string) => s.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ");
const read = (p: string) => readFileSync(p, "utf8");
const scope = flat(read("db/migrations/0400_lead_routing_scope_once.sql"));

describe("0400", () => {
  it("la cola entera lee llamadas y borradores de una pasada; un lead suelto busca solo los suyos", () => {
    expect(scope).toContain("from lead_calls c where p_lead is null and (select bool_or(enabled and advisor) from scope) and c.kind='call' and c.vendedora is not null and c.occurred_at<=now() union all");
    expect(scope).toContain("from lead_calls c where c.lead_id=p_lead and c.kind='call' and c.vendedora is not null and c.occurred_at<=now() offset 0 ) c join base b");
    expect(scope).toContain("from draft_orders where p_lead is null and (select bool_or(enabled and advisor) from scope) and draft_order_gid is not null and created_at<=now() offset 0) d");
  });

  it("«¿sigue en Por llamar?» se pregunta una vez por lead", () => {
    expect(scope.match(/and alive\)/g)).toHaveLength(2);
    expect(scope).toContain("case when not d.allowed then false when p_lead is not null then public.lead_queue_alive(d.first_seen_at,d.last_inbound_at,d.next_followup_at,d.store_id,d.draft_order_gid,now())");
  });

  it("el plan se guarda y los permisos son los de siempre", () => {
    expect(scope).toContain("returns jsonb language plpgsql stable security invoker set search_path=public,pg_temp as");
    expect(scope).toContain("set plan_cache_mode = 'force_generic_plan';");
    expect(scope).toContain("revoke all on function public.lead_routing_scope(uuid,uuid[],uuid) from public,anon,authenticated;");
    expect(scope).toContain("grant execute on function public.lead_routing_scope(uuid,uuid[],uuid) to service_role;");
  });

  it("no cambia datos", () => {
    expect(scope).not.toMatch(/\b(insert into|update |delete from|truncate|drop )/i);
  });
});

describe("0401 y 0402", () => {
  const cuenta = "regexp_replace(customer_phone,'[^0-9]','','g'),9)";
  it("el índice lleva la misma cuenta que la búsqueda de Swayp", () => {
    expect(flat(read("db/migrations/0401_orders_phone_tail_idx.sql"))).toContain(`create index if not exists orders_phone_tail_idx on public.orders (right(${cuenta});`);
    expect(read("db/migrations/0210_swayp_auto_no_history_pilot.sql")).toContain(`right(${cuenta.replace("customer_phone", "h.customer_phone")}=right(${cuenta.replace("customer_phone", "o.customer_phone")}`);
  });

  it("las tres funciones quedan solo para el servidor, y la web no llama a ninguna", () => {
    const close = flat(read("db/migrations/0402_close_open_functions.sql"));
    for (const fn of ["read_lead_experiment(text, integer)", "read_lead_coverage(text, integer)", "backfill_order_sales()"]) {
      expect(close).toContain(`revoke all on function public.${fn} from public, anon, authenticated;`);
      expect(close).toContain(`grant execute on function public.${fn} to service_role;`);
    }
  });

  it("las pruebas de la base corren en el CI", () => {
    const verify = read("scripts/verify-db.sh");
    expect(verify).toContain("scripts/sql/lead_routing_scope_once_smoke.sql");
    expect(verify).toContain("scripts/sql/open_functions_smoke.sql");
  });
});
