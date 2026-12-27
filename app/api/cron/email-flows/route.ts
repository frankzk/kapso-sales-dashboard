// Los flujos de correo «sin pedido» y «con pedido» (owner, 27-12-2026, MOM §46.8). Cada 10 minutos de 8 a. m. a 10 p. m.
// de Lima: inscribe a los nuevos, saca a quien ya pidió y manda lo que toca. Con todos los flujos apagados sale en la
// primera lectura. lib/email-flows-server.ts.
//
//   ?dry=1   dice cuántos mandaría, sin inscribir ni mandar nada.
//
// Si una tienda falló, 502 (el cron se ve rojo). La línea de log no lleva correos ni celulares.

import { NextResponse, type NextRequest } from "next/server";
import { runEmailFlows } from "@/lib/email-flows-server";
import { internalAuthorized } from "@/lib/voice-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

async function run(req: NextRequest) {
  if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });
  const dry = req.nextUrl.searchParams.get("dry") === "1";
  try {
    const result = await runEmailFlows({ dry });
    if (!result.off) console.log(`[email-flows] ${JSON.stringify({ dry, ...result })}`);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[email-flows] ${error}`);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}

export const GET = run;
export const POST = run;
