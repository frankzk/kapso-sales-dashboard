// Vigía de la base (lib/db-watch.ts, MOM §16): cada cinco minutos mira si contesta, si se reinició y cuánta memoria y
// conexiones le quedan, y avisa por el Telegram de las tiendas antes de que el equipo lo note.
//
//   ?dry=1   contesta lo leído y lo que avisaría, sin mandar ni guardar nada.

import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/db";
import { runDbWatch } from "@/lib/db-watch-server";
import { env } from "@/lib/env";
import { internalAuthorized } from "@/lib/voice-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });
  const dryRun = req.nextUrl.searchParams.get("dry") === "1";
  try {
    const result = await runDbWatch(
      { admin: createAdminSupabase(), supabaseUrl: env.supabaseUrl(), serviceRoleKey: env.serviceRoleKey() },
      { dryRun },
    );
    const { text, ...log } = result;
    console.log("[db-watch]", JSON.stringify({ dryRun, ...log }));
    // Con la base caída, 503: así el monitor de crons de Vercel también lo marca.
    return NextResponse.json({ ok: result.reading.alive, dryRun, ...result, text }, { status: result.reading.alive ? 200 : 503 });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[db-watch] la pasada falló:", error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
