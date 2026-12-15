// Ninguna página se cuelga 5 minutos esperando a Supabase (Productividad, 30-11-2026) y `gf-reconcile` termina a
// tiempo (cortado en cada pasada desde el 03-12-2026 con 666 guías GF vivas).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SESSION_FETCH_TIMEOUT_MS, fetchWithTimeout } from "@/lib/fetch-timeout";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

/** Un `fetch` que no contesta nunca: solo termina si lo cancelan. */
const neverAnswers: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  });

describe("el tope de espera de las lecturas con la sesión", () => {
  it("una respuesta que no llega falla a los ms, no a los 5 minutos", async () => {
    const started = Date.now();
    await expect(fetchWithTimeout(50, neverAnswers)("https://example.test")).rejects.toBeTruthy();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("una respuesta a tiempo pasa igual", async () => {
    const ok: typeof fetch = async () => new Response("listo");
    const res = await fetchWithTimeout(1_000, ok)("https://example.test");
    expect(await res.text()).toBe("listo");
  });

  it("la señal de quien llama sigue valiendo (cancelar al cerrar la ficha)", async () => {
    const controller = new AbortController();
    const pending = fetchWithTimeout(60_000, neverAnswers)("https://example.test", { signal: controller.signal });
    controller.abort(new Error("cerrada"));
    await expect(pending).rejects.toThrow("cerrada");
  });

  it("30 s: holgado frente a los 8 s que la base le da a una consulta con la sesión", () => {
    expect(SESSION_FETCH_TIMEOUT_MS).toBe(30_000);
    const db = read("lib/db.ts");
    expect(db).toContain("global: { fetch: fetchWithTimeout(SESSION_FETCH_TIMEOUT_MS) },");
    // El cliente de servicio (crons, webhooks) no cambia: sus consultas largas no tienen el tope de 8 s.
    const admin = db.slice(db.indexOf("export function createAdminSupabase"));
    expect(admin).not.toContain("fetchWithTimeout");
  });
});

describe("gf-reconcile termina a tiempo", () => {
  const route = read("app/api/cron/gf-reconcile/route.ts");

  // 07-12-2026: de a 4 llenaba la base de GF en cada pasada y sus pantallas respondían 503. De a una lee lo mismo.
  it("lee las guías de a una: de a 4 llenaba la base de GF", () => {
    expect(route).toContain("const GF_CONCURRENCY = 1;");
    expect(route).not.toContain("const GF_CONCURRENCY = 4;");
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("Las relee **de a una** (07-12-2026)");
    expect(route).toContain("await mapBounded(live ?? [], GF_CONCURRENCY, async (s) => {");
    expect(route).toContain("await mapBounded(ghostList, GF_CONCURRENCY, async (c) => {");
  });

  it("deja de empezar lecturas a los 200 s, dentro de sus 5 minutos", () => {
    expect(route).toContain("export const maxDuration = 300;");
    expect(route).toContain("const STATES_BUDGET_MS = 200_000;");
    expect(route).toContain("if (Date.now() - startedAt > STATES_BUDGET_MS) { report.skipped++; return; }");
  });

  // Desde el 15-12-2026 por el reloj de lectura: releer una guía que no cambió ya no mueve `updated_at` (MOM §19.2).
  it("las que llevan más tiempo sin leerse, primero; y todas, no solo 300", () => {
    expect(route).toContain('.order("api_report_at", { ascending: true, nullsFirst: true }).limit(LIVE_GUIDES_PER_RUN);');
    expect(route).toContain("const LIVE_GUIDES_PER_RUN = 1000;");
    expect(route).not.toContain(".limit(300)");
  });

  it("el cupo de notas se reserva antes de esperar", () => {
    expect(route).toContain("notesStarted < NOTES_PER_RUN) {\n      notesStarted++;");
  });

  it("solo exporta lo que una ruta de Next admite", () => {
    const exported = [...route.matchAll(/^export (?:const|async function) (\w+)/gm)].map((m) => m[1]).sort();
    expect(exported).toEqual(["GET", "POST", "dynamic", "maxDuration", "runtime"]);
  });
});
