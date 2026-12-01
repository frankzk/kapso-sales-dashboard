// Renovar registros Shalom vencidos (MOM §12). `maxDuration` alto porque cada
// renovación es una creación en Shalom que tarda hasta 2 minutos.

import { redirect } from "next/navigation";
import { getMasterPermissions } from "@/lib/permissions-access";
import { ShalomRenew } from "@/components/shalom-renew";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function ShalomRenewPage() {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.create_guide")) redirect("/dashboard/pedidos");
  return <ShalomRenew />;
}
