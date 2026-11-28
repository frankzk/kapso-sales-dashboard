import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { publicClient } from "@/lib/shalom/session";
import { cachedShalomAgencyCatalog } from "@/lib/shalom/agency-catalog-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Listado público de agencias Shalom para GF Courier (owner, 28-11-2026: «solo lectura, sin clave»). Son datos públicos
// de Shalom (nombre, dirección y ubicación de cada agencia), sin nada de clientes. Kapta los pide a la API de Shalom una
// vez al día (`cachedShalomAgencyCatalog`) y la respuesta se guarda en la CDN 6 h: una visita no gasta consultas de la
// API. Sin SHALOM_API_KEY responde 503; si Shalom no responde, 502, y GF deja escribir la agencia a mano.
export async function GET() {
  if (!env.shalomConfigured()) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  try {
    const catalog = await cachedShalomAgencyCatalog(publicClient);
    return NextResponse.json({ count: catalog.agencies.length, source: catalog.source, fetched_at: catalog.fetched_at, agencies: catalog.agencies }, {
      headers: { "Cache-Control": "public, s-maxage=21600, stale-while-revalidate=86400" },
    });
  } catch (error) {
    console.warn(`[shalom-agencias] ${error instanceof Error ? error.message : String(error)}`);
    return NextResponse.json({ error: "unavailable" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
