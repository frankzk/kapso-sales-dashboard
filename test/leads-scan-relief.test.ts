// 0362 — Leads deja de recorrer la tabla entera en cada refresco (owner, 02-12-2026: «se está saturando el
// sistema»). Solo rendimiento: estas pruebas vigilan que nadie deshaga sin querer lo que la migración arregló.

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isInCallQueue } from "@/lib/lead-call-queue";

const DIR = resolve(process.cwd(), "db", "migrations");
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const read = (file: string) => readFileSync(resolve(DIR, file), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");
const sinComentarios = (sql: string) => sql.replace(/^\s*--.*$/gm, "");
const FILE = "0362_leads_scan_relief.sql";
const sql = flat(sinComentarios(read(FILE)));

/** El trozo de una migración que crea esa función: desde su `create` hasta el cierre del cuerpo. */
function definiciones(source: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`create or replace function public\\.${name}\\s*\\(`, "gi");
  for (let m = re.exec(source); m; m = re.exec(source)) {
    const rest = source.slice(m.index);
    const open = rest.search(/\$[a-z_]*\$/i);
    const tag = rest.slice(open).match(/\$[a-z_]*\$/i)![0];
    const close = rest.indexOf(tag, open + tag.length);
    out.push(rest.slice(0, close + tag.length));
  }
  return out;
}

describe("0362: lo que hace", () => {
  it("el índice de las reservas es parcial y se puede volver a correr", () => {
    expect(sql).toContain("create index if not exists leads_claimed_by_idx on public.leads (claimed_by, claimed_at) where claimed_by is not null;");
  });

  it("`lead_in_call_queue` ya no lleva cláusula SET: así el planificador la incrusta", () => {
    const [def] = definiciones(sinComentarios(read(FILE)), "lead_in_call_queue");
    expect(def).toBeDefined();
    const cabecera = flat(def!.slice(0, def!.search(/\$[a-z_]*\$/i)));
    expect(cabecera).toContain("returns boolean language sql immutable security invoker as");
    expect(cabecera).not.toMatch(/\bset\b/i);
    expect(sql).toContain("alter function public.lead_in_call_queue(text,text,boolean,timestamptz,boolean,uuid,timestamptz) reset all;");
  });

  it("el cuerpo de `lead_in_call_queue` es el de la 0289, letra a letra", () => {
    const cuerpo = (file: string) => {
      const [def] = definiciones(sinComentarios(read(file)), "lead_in_call_queue");
      const start = def!.search(/\$[a-z_]*\$/i);
      return flat(def!.slice(start)).replace(/\$[a-z_]*\$/gi, "").trim();
    };
    expect(cuerpo(FILE)).toBe(cuerpo("0289_lead_call_queue_retries.sql"));
  });

  it("conserva los permisos de la 0289", () => {
    expect(sql).toContain("revoke all on function public.lead_in_call_queue(text,text,boolean,timestamptz,boolean,uuid,timestamptz) from public, anon;");
    expect(sql).toContain("grant execute on function public.lead_in_call_queue(text,text,boolean,timestamptz,boolean,uuid,timestamptz) to authenticated, service_role;");
  });

  it("la cola entera del reparto trabaja en memoria", () => {
    expect(sql).toContain("alter function public.lead_routing_scope(uuid, uuid[], uuid) set work_mem = '32MB';");
  });

  it("no borra ni cambia datos", () => {
    expect(sql).not.toMatch(/\b(delete from|truncate|drop table|drop column|update public\.)/i);
  });
});

describe("0362: que no se deshaga después", () => {
  const posteriores = files.filter((f) => f > FILE);

  it("quien vuelva a crear `lead_routing_scope` repite el `work_mem`", () => {
    for (const file of posteriores) {
      const source = sinComentarios(read(file));
      if (!definiciones(source, "lead_routing_scope").length) continue;
      expect(flat(source), file).toMatch(/alter function public\.lead_routing_scope\(uuid, ?uuid\[\], ?uuid\) set work_mem = '\d+MB';/);
    }
  });

  it("quien vuelva a crear `lead_in_call_queue` no le pone cláusula SET", () => {
    for (const file of posteriores) {
      for (const def of definiciones(sinComentarios(read(file)), "lead_in_call_queue")) {
        expect(flat(def.slice(0, def.search(/\$[a-z_]*\$/i))), file).not.toMatch(/\bset\b/i);
      }
    }
  });
});

describe("la regla sigue siendo la misma en la base y en la pantalla", () => {
  // Las mismas preguntas que responde la función de la base (lib/lead-call-queue.ts es su espejo).
  const lead = (over: Record<string, unknown>) => ({
    status: "nuevo", category: "open", call_queue_ready: false, contact_opt_out_at: null,
    has_order: false, order_id: null, next_followup_at: null, ...over,
  });

  it("un lead nuevo sin cita está en la cola; con cita, ganado o dado de baja, no", () => {
    expect(isInCallQueue(lead({}) as never)).toBe(true);
    expect(isInCallQueue(lead({ next_followup_at: "2026-12-03T15:00:00.000Z" }) as never)).toBe(false);
    expect(isInCallQueue(lead({ category: "won" }) as never)).toBe(false);
    expect(isInCallQueue(lead({ contact_opt_out_at: "2026-12-01T15:00:00.000Z" }) as never)).toBe(false);
  });

  it("un reintento listo vuelve a la cola solo sin pedido", () => {
    expect(isInCallQueue(lead({ status: "no_responde", call_queue_ready: true }) as never)).toBe(true);
    expect(isInCallQueue(lead({ status: "no_responde", call_queue_ready: true, has_order: true }) as never)).toBe(false);
    expect(isInCallQueue(lead({ status: "no_responde" }) as never)).toBe(false);
  });
});

describe("0363: el Consolidado suma el gasto de Meta desde un índice", () => {
  const meta = flat(sinComentarios(read("0363_consolidado_meta_spend.sql")));

  it("el índice lleva el gasto y la moneda: la suma no toca la tabla", () => {
    expect(meta).toContain("create index if not exists meta_ad_insights_store_date_spend_idx on public.meta_ad_insights_daily (store_id, date) include (spend, currency);");
  });

  it("la tabla de anuncios ordena en memoria", () => {
    expect(meta).toContain("alter function public.meta_ad_performance(uuid, date, date) set work_mem = '16MB';");
  });

  it("no borra ni cambia datos", () => {
    expect(meta).not.toMatch(/\b(delete from|truncate|drop table|drop column|update public\.)/i);
  });

  it("quien vuelva a crear `meta_ad_performance` repite el `work_mem`", () => {
    for (const file of files.filter((f) => f > "0363_consolidado_meta_spend.sql")) {
      const source = sinComentarios(read(file));
      if (!definiciones(source, "meta_ad_performance").length) continue;
      expect(flat(source), file).toMatch(/alter function public\.meta_ad_performance\(uuid, ?date, ?date\) set work_mem = '\d+MB';/);
    }
  });
});
