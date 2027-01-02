// Una pantalla no cargó en el navegador de alguien del equipo (01-01-2027, lib/screen-error.ts). Deja una línea
// `[pantalla]` en los registros: qué tipo de falla, en qué pantalla y dónde del código. Sin datos de clientas ni de
// quién la vio. Pide sesión para que nadie de afuera llene los registros.
import { createServerSupabase } from "@/lib/db";
import { parseScreenErrorReport } from "@/lib/screen-error";

const MAX_BYTES = 4_096;

export async function POST(req: Request) {
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BYTES) return new Response(null, { status: 413 });

  const sb = await createServerSupabase();
  const { data } = await sb.auth.getClaims();
  if (!data?.claims?.sub) return new Response(null, { status: 401 });

  const raw = await req.text();
  if (raw.length > MAX_BYTES) return new Response(null, { status: 413 });
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* abajo: 400 */ }
  const report = parseScreenErrorReport(body);
  if (!report) return new Response(null, { status: 400 });

  console.warn("[pantalla]", JSON.stringify({
    ...report,
    phone: /Mobi|Android|iPhone/i.test(req.headers.get("user-agent") ?? ""),
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "local",
  }));
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
