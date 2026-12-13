// «Pago por WhatsApp» con el pago validado → «Procesando» en WooCommerce (owner, 13-12-2026, MOM §38.20).
//
// Cada 10 minutos (`2,12,22,32,42,52 * * * *` en vercel.json): los pedidos de la web con `kapta_pago_whatsapp = si`
// cuyo primer pago ya está validado en Kapta (adelanto o total) y que siguen en «Por confirmar» en WooCommerce pasan a
// «Procesando»; la tienda manda ahí el Purchase a Meta. Las reglas están en lib/woo-pago-whatsapp.ts y la llamada en
// lib/woo-pago-whatsapp-server.ts.
//
//   ?dry=1          dice cuáles pasaría, sin llamar a WooCommerce ni escribir nada.
//   ?storeId=<uuid> solo esa tienda.
//
// Si un pedido no se pudo pasar, 502 (el cron se ve rojo) y la siguiente pasada lo reintenta. La línea de log lleva
// ids y estados: nunca datos de la clienta ni claves.

import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/db";
import { runPagoWhatsappProcessing } from "@/lib/woo-pago-whatsapp-server";
import { internalAuthorized } from "@/lib/voice-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Hasta 25 pedidos por pasada, con una relectura (5 s) y un PUT (10 s) cada uno, en serie.
export const maxDuration = 300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function run(req: NextRequest) {
  if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });
  const dry = req.nextUrl.searchParams.get("dry") === "1";
  const storeId = req.nextUrl.searchParams.get("storeId");
  if (storeId !== null && !UUID_RE.test(storeId)) {
    return NextResponse.json({ ok: false, error: "storeId inválido" }, { status: 400 });
  }
  const report = await runPagoWhatsappProcessing(createAdminSupabase(), { dry, ...(storeId !== null ? { storeId } : {}) });
  // Vercel no guarda la respuesta del cron.
  console.log(`[woo-pago-whatsapp] ${JSON.stringify({ ...report, wouldProcess: report.wouldProcess?.length })}`);
  if (report.error) return NextResponse.json(report, { status: 500 });
  return NextResponse.json(report, { status: report.ok ? 200 : 502 });
}

export const GET = run;
export const POST = run;
