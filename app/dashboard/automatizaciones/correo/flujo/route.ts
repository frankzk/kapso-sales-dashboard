import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { hasOrgPermission } from "@/lib/permissions-access";
import { isEmailFlow } from "@/lib/email-flows";
import { sampleFlowEmail } from "@/lib/email-flows-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// «Ver» un correo de los flujos (MOM §46.8): el mismo HTML que se manda, con productos reales y una persona inventada.
//   /dashboard/automatizaciones/correo/flujo?store=<id>&flow=sin_pedido|con_pedido&step=1..4
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const flow = sp.get("flow");
  const step = Number(sp.get("step"));
  if (!isEmailFlow(flow) || !Number.isInteger(step)) return text("Elige un correo.", 400);
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return text("Inicia sesión.", 401);
  const { data: store } = await sb.from("stores").select("id, org_id").eq("id", sp.get("store") ?? "").maybeSingle();
  if (!store) return text("No encontramos esa tienda.", 404);
  if (!(await hasOrgPermission((store as { org_id: string }).org_id, "automations.manage"))) return text("Tu usuario no tiene permiso para ver estos correos.", 403);
  try {
    const sample = await sampleFlowEmail(createAdminSupabase(), (store as { id: string }).id, flow, step);
    if (!sample) return text("Ese correo no existe.", 404);
    return new NextResponse(sample.email.html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src https:; style-src 'unsafe-inline'",
      },
    });
  } catch (e) {
    return text(`No pudimos armar el correo: ${e instanceof Error ? e.message : "error desconocido"}.`, 502);
  }
}

function text(message: string, status: number): NextResponse {
  return new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
