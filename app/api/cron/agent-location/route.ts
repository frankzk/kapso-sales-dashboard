import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/db";
import { internalAuthorized } from "@/lib/voice-recovery-server";
import { runGrokLocationRequests } from "@/lib/grok-location-request-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Kapta le pide la ubicación al agente de IA (Grok) (MOM §42.13, 08-12-2026).
// Diez y veinte minutos después de cada pasada de los reintentos de Lima: da
// por respondidas las pedidas que el agente ya contestó y, con «Pedirle la
// ubicación a Grok» encendido, le manda las que faltan por la API de xAI. Solo
// en producción: un preview no gasta la API ni deja notas en pedidos reales.
export async function GET(req: NextRequest) {
  if (!internalAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (process.env.VERCEL_ENV !== "production") return NextResponse.json({ skipped: "not_production" });
  const report = await runGrokLocationRequests(createAdminSupabase());
  return NextResponse.json(report, { status: report.errors.length && !report.sent && !report.answered ? 502 : 200 });
}
