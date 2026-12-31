import { Suspense } from "react";
import { EmptyState } from "@/components/ui";
import { ReproLimaBoard } from "@/components/repro-lima-board";
import { justSaved } from "@/lib/just-saved-server";
import { requireReproLima } from "@/lib/repro-lima-access";
import { loadReproLimaScreen } from "@/lib/repro-lima-copy";
import { getMasterPermissions } from "@/lib/permissions-access";
import ReproLimaLoading from "./loading";

// «Repro Lima» (fase 1, entrega 1a; MOM §9.5): los clientes de Lima con
// entrega fallida. Entra quien llama a los clientes o despacha
// (`repro_lima.manage`) en las tiendas que tiene en Equipo (E36). La lista se lee con
// el cliente de servicio DESPUÉS de comprobar el permiso y las tiendas
// (`requireReproLima`); cada acción lo vuelve a comprobar. En paralelo se
// lee la lista amplia de pendientes de entrega (28-10-2026), sin crear casos
// para quienes no tuvieron un fallo. Una única tabla presenta la atención de
// todos los pendientes; no carga otro resumen ni una segunda vista. Desde el
// 15-11-2026 la pantalla la ordena en el «Flujo del día» (cinco pasos que
// suman el total) y la «Agenda», y «Agendar» pone el día por la acción de cada pedido:
// «Programar envío» pide `master.edit`, que solo se lee para no ofrecerlo a
// quien no lo tiene (la acción lo vuelve a pedir).
// Un error de lectura impide presentar un total parcial como completo.
// Desde el 31-12-2026 quienes ven las mismas tiendas comparten la lectura hasta
// 15 segundos (lib/repro-lima-copy.ts); quien acaba de guardar lee la suya.

export const dynamic = "force-dynamic";

export default function ReproLimaPage() {
  return (
    <Suspense fallback={<ReproLimaLoading />}>
      <ReproLimaContent />
    </Suspense>
  );
}

async function ReproLimaContent() {
  // Despacho entra solo a «Reintentos Aliclik» (`repro_lima.retries`).
  const scope = await requireReproLima({ retries: true });
  if ("error" in scope) {
    return scope.reason === "permiso"
      ? <EmptyState title="Acceso restringido">{scope.error}</EmptyState>
      : <EmptyState title="No tienes tiendas asignadas">{scope.error}</EmptyState>;
  }
  let screen: Awaited<ReturnType<typeof loadReproLimaScreen>>;
  let permissions: Awaited<ReturnType<typeof getMasterPermissions>>;
  // Una línea en los logs de Vercel por carga, para medir en vez de adivinar: de dónde salió y cuánto tardó.
  const times: Record<string, number> = {};
  const started = Date.now();
  let source: { de: string; edadMs?: number } = { de: "error" };
  try {
    const fresh = await justSaved();
    [screen, permissions] = await Promise.all([loadReproLimaScreen(scope, { fresh, times }), getMasterPermissions()]);
    source = { de: screen.from, edadMs: screen.ageMs };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return <EmptyState title="No pudimos cargar Repro Lima">{`${message} Recarga la página.`}</EmptyState>;
  } finally {
    console.info(`[repro-lima] carga ${JSON.stringify({ totalMs: Date.now() - started, ...source, ...times })}`);
  }
  const full = !scope.retriesOnly;
  // «Guía Aliclik» y «Guía GF» bajo «Atender» (owner, 16-11-2026): el permiso de
  // cada courier y las tiendas con GF Courier habilitado (las acciones lo vuelven a pedir).
  const quickGuide = full
    ? { aliclik: permissions.can("aliclik.create_guide"), gfStores: permissions.can("gf_courier.create_guide") ? screen.gfStores : [] }
    : undefined;
  return (
    <ReproLimaBoard
      data={screen.data}
      pending={screen.pending}
      retriesOnly={scope.retriesOnly}
      canScheduleDispatch={full && permissions.can("master.edit")}
      // «No se entregó» escribe por el motorizado: pide lo mismo que Coordinación.
      canReportForRider={full && permissions.can("routes.report_others")}
      autoGuideStores={screen.autoGuideStores}
      quickGuide={quickGuide}
      // Las tiendas con GF Courier por API: «Programar» ofrece GF Courier en vez de Grupo GF (16-11-2026).
      gfApiStores={screen.gfStores}
      courierAutoStores={screen.courierAutoStores}
    />
  );
}
