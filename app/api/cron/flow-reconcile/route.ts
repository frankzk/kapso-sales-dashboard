// El repaso de los links de cobro de Flow (MOM §12, 22-12-2026): diez veces por
// hora, sin el minuto 23 ni el 48, de otros procesos (`vercel.json`), le pregunta a Flow por los links
// sin comprobante, registra los pagados y manda la clave de recojo si el pago
// completa el pedido (lib/flow/reconcile.ts). Así un aviso de Flow que no llega
// no deja un pago perdido.
//
//   ?dry=1   le pregunta a Flow y cuenta los pagados, sin escribir ni enviar nada.
//
// La línea de log lleva conteos e ids de link, nunca el token (abre el link de
// pago) ni datos de quien pagó.

import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/db";
import { reconcileFlowLinks } from "@/lib/flow/reconcile";
import { internalAuthorized } from "@/lib/voice-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });
  const dryRun = req.nextUrl.searchParams.get("dry") === "1";
  // Holgura para que termine el último link: consulta a Flow (20 s) y WhatsApp.
  const result = await reconcileFlowLinks(createAdminSupabase(), { budgetMs: 60_000, dryRun });
  console.log("[flow-reconcile]", JSON.stringify({ dryRun, ...result, errores: result.errores.slice(0, 5) }));
  return NextResponse.json({ ok: result.errores.length === 0, dryRun, ...result }, { status: result.errores.length ? 502 : 200 });
}
