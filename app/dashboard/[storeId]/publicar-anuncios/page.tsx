import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getAccessibleStores, getUserRoleSummary } from "@/lib/access";
import { createAdminSupabase } from "@/lib/db";
import { driveConfigured, driveShareEmail } from "@/lib/google-drive";
import { metaTokenPermissions } from "@/lib/meta-ads-publish";
import { publishJobView, type PublishJobView } from "@/lib/meta-publish-job";
import { publishCreds } from "@/lib/meta-publish-server";
import { isPublishMigrationMissing, supabasePublishStore } from "@/lib/meta-publish-store";
import { hasOrgPermission } from "@/lib/permissions-access";
import { EmptyState } from "@/components/ui";
import { MetaPublish, type MetaPublishData, type PublishJobSummary } from "@/components/meta-publish";

export const dynamic = "force-dynamic";

/**
 * «Publicar videos en una campaña» (MOM §17.9): videos e imágenes de una carpeta de Drive
 * que pasan a ser anuncios EN PAUSA dentro de un conjunto nuevo de una campaña
 * de Meta que ya existe. Solo quien administra la tienda.
 */
export default async function PublishAdsPage({
  params,
  searchParams,
}: {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<{ job?: string }>;
}) {
  if ((await getUserRoleSummary()).isVendedoraOnly) redirect("/dashboard/leads");
  const { storeId } = await params;
  const { job: jobParam } = await searchParams;

  const stores = await getAccessibleStores();
  const store = stores.find((s) => s.id === storeId);
  if (!store) notFound();

  if (!(await hasOrgPermission(store.org_id, "stores.manage"))) {
    return (
      <EmptyState title="Tu rol no permite publicar anuncios de esta tienda">
        <Link href={`/dashboard/${storeId}`} className="text-brand-700 hover:underline">
          ← Volver al panel
        </Link>
      </EmptyState>
    );
  }

  const admin = createAdminSupabase();
  const [creds, jobs] = await Promise.all([
    publishCreds(storeId, admin),
    admin
      .from("meta_publish_jobs")
      .select("id, adset_name, campaign_name, status, created_at, part, agent_token_id")
      .eq("store_id", storeId)
      .order("created_at", { ascending: false })
      .order("part")
      // Un lote de 200 archivos son cuatro.
      .limit(12),
  ]);
  const tablesMissing = isPublishMigrationMissing(jobs.error);

  // Qué permisos tiene el token guardado: sin `ads_management` no se ofrece
  // nada; sin los de página se ofrece, con un aviso.
  const permissions = creds ? await metaTokenPermissions(creds.token) : null;

  const jobRows = (jobs.data ?? []) as { id: string; adset_name: string; campaign_name: string | null; status: PublishJobView["status"]; created_at: string; agent_token_id: string | null }[];
  const counts = new Map<string, { total: number; done: number; failed: number }>();
  if (jobRows.length) {
    const { data: items } = await admin
      .from("meta_publish_items")
      .select("job_id, status")
      .in("job_id", jobRows.map((j) => j.id));
    for (const item of (items ?? []) as { job_id: string; status: string }[]) {
      const row = counts.get(item.job_id) ?? { total: 0, done: 0, failed: 0 };
      row.total += 1;
      if (item.status === "done") row.done += 1;
      if (item.status === "failed") row.failed += 1;
      counts.set(item.job_id, row);
    }
  }
  const recent: PublishJobSummary[] = jobRows.map((j) => ({
    id: j.id,
    adsetName: j.adset_name,
    campaignName: j.campaign_name,
    status: j.status,
    byAgent: Boolean(j.agent_token_id),
    createdAt: j.created_at,
    ...(counts.get(j.id) ?? { total: 0, done: 0, failed: 0 }),
  }));

  // `?job=` reabre una tanda (al recargar a media subida, por ejemplo).
  let initialJob: PublishJobView | null = null;
  if (jobParam && /^[0-9a-f-]{36}$/i.test(jobParam) && !tablesMissing) {
    const publishStore = supabasePublishStore(admin);
    const job = await publishStore.getJob(jobParam).catch(() => null);
    if (job && job.store_id === storeId) initialJob = publishJobView(job, await publishStore.listItems(job.id));
  }

  const data: MetaPublishData = {
    storeId,
    storeName: store.name,
    hasToken: Boolean(creds),
    accounts: creds?.accounts ?? [],
    permissions: !permissions
      ? null
      : permissions.ok
        ? { canPublish: permissions.canPublish, granted: permissions.granted, missingPage: permissions.missingPage }
        : { error: permissions.error },
    drive: { configured: driveConfigured(), shareEmail: driveShareEmail() },
    tablesMissing,
    recent,
    initialJob,
  };

  return <MetaPublish data={data} />;
}
