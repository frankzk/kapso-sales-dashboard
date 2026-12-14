// Un archivo de la conversación de Kapso de la clienta (la foto del voucher, un
// audio), para la pestaña «Kapso» de la ficha (MOM §25, owner 14-12-2026: «puedes
// mostrar la vista previa de la imagen? sin tener que abrir la url en otra
// pestaña?»).
//   GET /api/pedidos/<pedido>/kapso-media?u=<dirección del archivo en Kapso>
//
// Kapso solo lo entrega con la clave de la tienda, que nunca sale al navegador,
// y la CSP solo deja cargar imágenes del mismo origen. Se entrega solo si quien
// pide puede LEER el pedido (RLS sobre `order_master`, como la ficha), con la
// clave de la tienda de ESE pedido, y solo un archivo guardado en Kapso
// (`kapsoBlobUrl`): con la clave no se piden otras páginas. No se guarda nada.

import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getStoreCreds } from "@/lib/ingest";
import { kapsoBlobUrl } from "@/lib/kapso-attachment";
import { relayKapsoMedia } from "@/lib/kapso-media-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await context.params;
  const target = kapsoBlobUrl(req.nextUrl.searchParams.get("u"));
  if (!target) return NextResponse.json({ error: "Ese archivo no es de Kapso." }, { status: 400 });

  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return NextResponse.json({ error: "No autenticado." }, { status: 401 });

  const { data: order } = await sb.from("order_master").select("store_id").eq("order_id", orderId).maybeSingle();
  const storeId = (order as { store_id?: string } | null)?.store_id;
  if (!storeId) return NextResponse.json({ error: "No encontramos ese pedido." }, { status: 404 });

  const creds = await getStoreCreds(storeId, createAdminSupabase(), { renewOwnApp: false });
  if (!creds?.kapso_api_key) return NextResponse.json({ error: "La tienda no tiene Kapso conectado." }, { status: 404 });

  return relayKapsoMedia(target, creds.kapso_api_key);
}
