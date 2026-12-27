// La baja con un clic del propio Gmail u Outlook (cabecera `List-Unsubscribe-Post`, RFC 8058). PÚBLICA A PROPÓSITO:
// la llama el servidor de correo, sin sesión; el enlace lleva un código al azar por persona. Solo POST: abrir el enlace
// con GET (un antivirus que revisa enlaces) lleva a la página, que pide confirmar. MOM §46.8.

import { NextResponse, type NextRequest } from "next/server";
import { emailOptOut } from "@/lib/email-flows-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const found = await emailOptOut(token);
    return new NextResponse(null, { status: found ? 200 : 404 });
  } catch (e) {
    console.error("[email-flows] baja", e instanceof Error ? e.message : e);
    return new NextResponse(null, { status: 500 });
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return NextResponse.redirect(new URL(`/correo/baja/${encodeURIComponent(token)}`, req.nextUrl.origin));
}
