import { EmptyState } from "@/components/ui";
import { RepartosDiaBoard } from "@/components/repartos-dia";
import { getAccessibleStores, getUserRoleSummary } from "@/lib/access";
import { getMasterPermissions } from "@/lib/permissions-access";
import { getRepartosDia } from "@/lib/repartos-dia-access";
import { isRepartoDay, limaDayOf, type RepartosDia } from "@/lib/repartos-dia";

// «Repartos del día» (MOM §17.1.2): qué salió un día y en qué quedó, y lo que
// se registró ese día, en Lima, Provincia y Agencia. Entra quien ve el
// Consolidado o «Entrega Lima» (ni solo vendedora ni solo motorizado) o quien
// trabaja Repro Lima (`repro_lima.manage`), en las tiendas que ve. Solo lee.

export const dynamic = "force-dynamic";

export default async function RepartosDiaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const [role, stores, permissions] = await Promise.all([getUserRoleSummary(), getAccessibleStores(), getMasterPermissions()]);
  const seesReports = !role.isVendedoraOnly && !role.isRiderOnly;
  if (!seesReports && !permissions.can("repro_lima.manage")) {
    return <EmptyState title="Acceso restringido">Los repartos del día los ve quien ve los reportes o trabaja Repro Lima.</EmptyState>;
  }
  if (!stores.length) return <EmptyState title="No tienes tiendas asignadas">Pide que te asignen una tienda en Equipo.</EmptyState>;

  const today = limaDayOf(new Date().toISOString())!;
  const asked = typeof params.dia === "string" ? params.dia : null;
  const day = isRepartoDay(asked) && asked <= today ? asked : today;
  const view = params.vista === "movimientos" ? "movimientos" : "salieron";
  let data: RepartosDia | null = null;
  let error: string | null = null;
  try {
    data = await getRepartosDia(day, today, stores.map((store) => store.id));
  } catch (caught) {
    console.error("No se pudieron leer los repartos del día", caught);
    error = caught instanceof Error ? caught.message : "No se pudieron leer los repartos del día.";
  }
  return <RepartosDiaBoard day={day} today={today} view={view} data={data} error={error} readAt={new Date().toISOString()} />;
}
