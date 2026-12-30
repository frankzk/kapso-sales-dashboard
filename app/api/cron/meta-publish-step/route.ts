// «Publicar videos» en segundo plano (owner, 30-12-2026, MOM §17.9). Cada minuto
// (`* * * * *` en vercel.json) hace avanzar las tandas abiertas, sin sesión de
// nadie: sube videos e imágenes y crea los anuncios EN PAUSA, al ritmo seguro de
// cada cuenta publicitaria. lib/meta-publish-cron.ts.
//
// Sin tandas abiertas es una sola consulta. La línea de log no lleva nombres.

import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/db";
import { runPublishStep } from "@/lib/meta-publish-job";
import { runPublishCron } from "@/lib/meta-publish-cron";
import { publishCreds, publishDeps } from "@/lib/meta-publish-server";
import { isPublishMigrationMissing, supabasePublishStore } from "@/lib/meta-publish-store";
import { internalAuthorized } from "@/lib/voice-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// El turno dura 50 s; un trozo grande de video que ya empezó termina después.
export const maxDuration = 300;

async function run(req: NextRequest) {
  if (!internalAuthorized(req)) return new NextResponse("unauthorized", { status: 401 });
  const admin = createAdminSupabase();
  try {
    const result = await runPublishCron({
      async activeJobs(nowIso) {
        const { data, error } = await admin
          .from("meta_publish_jobs")
          .select("id, store_id, account_id")
          .in("status", ["pending", "running"])
          .or(`next_retry_at.is.null,next_retry_at.lte.${nowIso}`)
          .order("created_at")
          .order("part")
          .limit(60);
        if (error) throw error;
        return (data ?? []).map((row) => ({ id: row.id as string, storeId: row.store_id as string, accountId: row.account_id as string }));
      },
      async stepper(storeId, accountId) {
        const creds = await publishCreds(storeId, admin);
        if (!creds) return null;
        const deps = publishDeps(admin, creds, accountId);
        return (jobId, budgetMs) => runPublishStep(deps, jobId, budgetMs);
      },
      park: (jobId, until, reason) => supabasePublishStore(admin).updateJob(jobId, { next_retry_at: until, wait_kind: "token", wait_reason: reason }),
    });
    if (result.active) console.log(`[meta-publish-step] ${JSON.stringify(result)}`);
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    const error = e as { code?: string; message?: string };
    const message = isPublishMigrationMissing(error) ? "Falta aplicar la migración 0394." : (error.message ?? "error");
    console.error(`[meta-publish-step] ${message}`);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export const GET = run;
export const POST = run;
