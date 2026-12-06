import { NextResponse } from "next/server";
import { getAccessibleStores, getUserRoleSummary } from "@/lib/access";
import { getLimaDeliverySummary } from "@/lib/lima-delivery-access";
import { getMasterPermissions } from "@/lib/permissions-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// «Entrega Lima» (MOM §17.1.1): qué pasó con los pedidos de Lima que salieron,
// en las siete ventanas del panel, de las tiendas que ve quien pregunta. Lo
// piden el Consolidado al abrir el detalle y Repro Lima al cargar su franja.
// Entra quien ve el Consolidado (ni solo vendedora ni solo motorizado) o quien
// trabaja Repro Lima (`repro_lima.manage`). Solo lee.
export async function GET() {
  const [role, stores, permissions] = await Promise.all([
    getUserRoleSummary(),
    getAccessibleStores(),
    getMasterPermissions(),
  ]);
  const seesReports = !role.isVendedoraOnly && !role.isRiderOnly;
  if ((!seesReports && !permissions.can("repro_lima.manage")) || !stores.length) {
    return NextResponse.json({ error: "Sin acceso a la entrega de Lima." }, { status: 403 });
  }
  try {
    const data = await getLimaDeliverySummary(stores.map((store) => store.id));
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("No se pudo leer la entrega de Lima", error);
    return NextResponse.json({ error: "No se pudo leer la entrega de Lima." }, { status: 500 });
  }
}
