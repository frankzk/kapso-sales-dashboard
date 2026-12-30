import { NextResponse, type NextRequest } from "next/server";
import { publishJobView, runPublishStep } from "@/lib/meta-publish-job";
import { publishContext, publishCreds, publishDeps } from "@/lib/meta-publish-server";
import { supabasePublishStore } from "@/lib/meta-publish-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Un paso trabaja ~50 s y devuelve. El margen es para el trozo que ya estaba
// en vuelo cuando se acabó el tiempo: leerlo de Drive y entregarlo a Meta.
export const maxDuration = 300;

const STEP_BUDGET_MS = 50_000;
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Avanza una tanda de «Publicar videos» (MOM §17.9).
 *   POST /api/meta-publish/step   { storeId, jobId }
 *   → { next: "continue" | "wait" | "stop", job }
 *
 * La pantalla llama esto en bucle (varias veces a la vez: cada llamada toma un
 * video distinto) hasta que `next` es "stop". Es una ruta y no una acción del
 * servidor porque las acciones de una misma pestaña van en fila, y aquí hacen
 * falta varias subidas en paralelo. Si nadie la tiene abierta, la tanda avanza
 * igual con `/api/cron/meta-publish-step`.
 *
 * Solo quien administra la tienda. Todo lo que crea en Meta nace en pausa.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { storeId?: unknown; jobId?: unknown } | null;
  const storeId = String(body?.storeId ?? "");
  const jobId = String(body?.jobId ?? "");
  if (!UUID.test(storeId) || !UUID.test(jobId)) return NextResponse.json({ error: "Faltan la tienda o la tanda." }, { status: 400 });

  const ctx = await publishContext(storeId);
  if (!ctx) return NextResponse.json({ error: "Solo quien administra la tienda puede publicar anuncios." }, { status: 403 });

  const store = supabasePublishStore(ctx.admin);
  try {
    const job = await store.getJob(jobId);
    if (!job || job.store_id !== storeId) return NextResponse.json({ error: "No se encontró la tanda." }, { status: 404 });

    const creds = await publishCreds(storeId, ctx.admin);
    if (!creds) return NextResponse.json({ error: "Esta tienda no tiene access token de Meta." }, { status: 409 });

    const { next } = await runPublishStep(publishDeps(ctx.admin, creds, job.account_id), jobId, STEP_BUDGET_MS);
    const fresh = (await store.getJob(jobId)) ?? job;
    return NextResponse.json({ next, job: publishJobView(fresh, await store.listItems(jobId)) });
  } catch (e) {
    // Solo llega aquí un fallo de la base: los de Meta y Drive quedan anotados en la tanda.
    const message = e instanceof Error && e.message ? e.message : "No se pudo avanzar la tanda.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
