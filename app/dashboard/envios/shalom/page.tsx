import { Suspense } from "react";
import { getAccessibleStores } from "@/lib/access";
import { getMasterPermissions } from "@/lib/permissions-access";
import { EmptyState } from "@/components/ui";
import { DashboardRouteSkeleton } from "@/components/dashboard-route-skeleton";
import { ShalomGuides } from "@/components/shalom-guides";
import { getShalomGuides, lookupShalomGuide } from "@/lib/shalom/unregistered-access";

export const dynamic = "force-dynamic";
// «Leer Shalom ahora» baja el listado entero de la cuenta: hasta ~150 s.
export const maxDuration = 300;

// «Guías de Shalom» (MOM §12, 31-12-2026, pedido del owner): de qué pedido es una
// guía por su número, esté o no en Kapta, y las guías de la cuenta que Kapta no
// tiene, con las que son un envío repetido arriba.
//
// Va aparte de «Repro Provincia» y no como una tarjeta encima: aquella pantalla
// es la cola de llamadas, y lo primero que se ve ahí tiene que ser la cola.

export default function GuiasShalomPage({ searchParams }: { searchParams: Promise<{ guia?: string }> }) {
  return (
    <Suspense fallback={<DashboardRouteSkeleton />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: Promise<{ guia?: string }> }) {
  const [sp, stores, perms] = await Promise.all([searchParams, getAccessibleStores(), getMasterPermissions()]);
  if (!stores.length) return <EmptyState title="No tienes tiendas asignadas" />;
  const own = stores.map((s) => ({ id: s.id, name: s.name }));
  const query = (sp.guia ?? "").slice(0, 80);
  const data = await getShalomGuides(own);
  // El buscador funciona aunque la lista no se pueda leer: lo registrado no depende de ella.
  const result = query.trim() ? await lookupShalomGuide(query, own, data?.guides ?? []).catch(() => null) : undefined;
  return (
    <ShalomGuides
      // Otra búsqueda es otra respuesta: la caja de texto arranca con lo buscado.
      key={query}
      query={query}
      result={result}
      data={data}
      canManage={perms.can("master.edit")}
    />
  );
}
