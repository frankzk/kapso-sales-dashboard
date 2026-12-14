// El resumen diario del gasto en Meta por correo (owner, 14-12-2026, MOM §17.8). Cada mañana a las 8:37 de Lima
// (`37 13 * * *` en vercel.json): las decisiones del CPA por producto con el rango «3 días», los anuncios con fatiga y
// el gasto sin producto, a los dueños de la organización. lib/ads-digest-server.ts.
//
//   ?dry=1   lo arma y lo devuelve (asunto, HTML y texto), sin mandarlo.
//
// Si una organización no se pudo mandar, 502 (el cron se ve rojo). La línea de log no lleva correos.

import { NextResponse, type NextRequest } from "next/server";
import { runAdsDigest } from "@/lib/ads-digest-server";
import { internalAuthorized } from "@/lib/voice-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Las lecturas del tablero de cada tienda, en paralelo.
export const maxDuration = 120;

async function run(req: NextRequest) {
  if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });
  const dry = req.nextUrl.searchParams.get("dry") === "1";
  const result = await runAdsDigest({ dry });
  console.log(`[ads-digest] ${JSON.stringify({ dry, ok: result.ok, error: result.error, orgs: result.orgs.map(({ preview: _p, ...o }) => o) })}`);
  if (result.error) return NextResponse.json(result, { status: 500 });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}

export const GET = run;
export const POST = run;
