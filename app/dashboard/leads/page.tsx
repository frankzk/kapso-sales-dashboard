import { Suspense } from "react";
import { withProductOpeners } from "@/lib/lead-products-server";
import { leadListRow } from "@/lib/lead-products";
import { getAccessibleStores, getAdNames, getCurrentUser, getUserRoleSummary, getWaNumbers } from "@/lib/access";
import {
  ALL_STORES,
  LEAD_VIEWS,
  getDistrictCoverageRules,
  getLeadPriorCoverage,
  getLeadShopifyLocations,
  getLeadQueueSnapshot,
  leadsViewLimit,
  type LeadView,
  type StoreScope,
  getStoreLeadsRead,
} from "@/lib/leads-access";
import {
  activeClaimHolders,
  isLeadGestion,
  isQueueBucket,
  isQueueState,
  leadInteractionDateFilterFromParams,
  type LeadGestion,
  type QueueBucket,
  type QueueState,
} from "@/lib/leads";
import type { DistrictCoverageRule } from "@/lib/district-coverage";
import { EmptyState } from "@/components/ui";
import { getAdProductMap } from "@/lib/ad-products-access";
import { resolveAgentNames } from "@/lib/agent-names";
import { callbackHolders } from "@/lib/lead-callback";
import { LeadsBoard } from "@/components/leads";
import { DashboardRouteSkeleton } from "@/components/dashboard-route-skeleton";
import { getLeadRoutingScope } from "@/lib/lead-routing-access";
import { routingLabel } from "@/lib/lead-routing";
import { createAdminSupabase } from "@/lib/db";
import { listaNegraMarksAmong } from "@/lib/lista-negra-server";
import { withListaNegra } from "@/lib/lista-negra";
import { pageLoadTimer } from "@/lib/page-load-log";
import { packRows } from "@/lib/packed-rows";
import { LEADS_DELTA_MODE, buildLeadsDeltaState, listaNegraByLead } from "@/lib/leads-delta";

export const dynamic = "force-dynamic";

/**
 * Las server actions de esta ruta (leads/actions.ts) corren en su función, y
 * «Generar pedido» habla con la tienda en varias llamadas seguidas: en
 * WooCommerce, hasta 45 s con su propio reloj (`WOO_SALE_BUDGET_MS`, MOM
 * §38.12). Con el límite por defecto podría cortarse a mitad; con 300 s, como
 * Pedidos y Ajustes, la venta siempre termina y contesta.
 */
export const maxDuration = 300;

function isLeadView(v: string | undefined): v is LeadView {
  return !!v && LEAD_VIEWS.some((view) => view.key === v);
}

type LeadsSearchParams = {
  store?: string;
  view?: string;
  state?: string;
  tab?: string; // back-compat con el PR #76 (fila plana)
  seg?: string;
  gest?: string;
  last_date?: string;
  last_before?: string;
  open?: string;
  // Sello de la orden `?open=`: distingue "el usuario acaba de pedir abrir este
  // lead" de "este parámetro reapareció solo". Ver el consumo en LeadsBoard.
  oid?: string;
};

export default function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<LeadsSearchParams>;
}) {
  return (
    <Suspense fallback={<DashboardRouteSkeleton />}>
      <LeadsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function LeadsContent({
  searchParams,
}: {
  searchParams: Promise<LeadsSearchParams>;
}) {
  // Una línea por carga en los logs (lib/page-load-log.ts): solo tiempos y conteos.
  const load = pageLoadTimer("leads");
  const sp = await searchParams;
  const stores = await getAccessibleStores();

  if (!stores.length) {
    return <EmptyState title="No tienes tiendas asignadas" />;
  }

  const fallback = stores[0]!;
  // `?store=all` = todas las tiendas que ESTE usuario puede ver. Nunca "todas
  // las de la base": el universo sale de getAccessibleStores, y la RLS lo
  // respalda por debajo.
  //
  // "Todas" solo se ofrece si las tiendas comparten moneda y zona horaria. No es
  // una limitación técnica sino de significado: la cola muestra montos de
  // carrito y ventanas de 24 h, y mezclar dos monedas sumaría soles con otra
  // cosa sin decirlo. Hoy las dos son PEN/Lima, así que se ofrece; el día que
  // entre una tienda de otro país, el selector deja de mostrarlo solo.
  const uniform =
    stores.length > 1 &&
    stores.every((s) => s.currency === fallback.currency && s.timezone === fallback.timezone);
  // Sin `?store=` la vista arranca COMBINADA cuando se puede: quien abre Leads
  // sin pedir una tienda quiere ver todo lo que tiene pendiente, no la mitad. Un
  // `?store=<id>` explícito siempre manda — los enlaces guardados y los que
  // manda el pop-up de Yapes siguen abriendo su tienda.
  const explicit =
    sp.store && (sp.store === ALL_STORES || stores.some((s) => s.id === sp.store)) ? sp.store : null;
  const allSelected = uniform && (explicit === null || explicit === ALL_STORES);
  const storeId = explicit && explicit !== ALL_STORES ? explicit : fallback.id;
  // Alcance efectivo de TODA la vista: lista, conteos, gráficos y firma.
  const scope: StoreScope = allSelected ? stores.map((s) => s.id) : [storeId];
  const view: LeadView = isLeadView(sp.view) ? sp.view : "por_llamar";
  // Pestaña inicial de la cola al llegar por link; dentro de la cola se maneja
  // client-side en el board (cambio instantáneo, sin refetch). Back-compat: un
  // ?seg= (drill-down) abre ese segmento; un ?gest= de seguimiento abre la pestaña
  // "En seguimiento" para que el filtro de gestión tenga sentido.
  // Eje 1 (estado): ?state=. Back-compat: ?tab=sin_llamar|seguimiento del PR #76, o
  // un ?gest= de seguimiento abre "En seguimiento" para que el filtro tenga sentido.
  const initialState: QueueState | null = isQueueState(sp.state)
    ? sp.state
    : isQueueState(sp.tab)
      ? sp.tab
      : isLeadGestion(sp.gest) && sp.gest !== "sin_llamar"
        ? "seguimiento"
        : null;
  // Eje 2 (segmento): ?seg=, o un ?tab=<segmento> viejo del PR #76. Un
  // ?seg=interes guardado de antes de partirlo en Distrito/Producto abre «Todos».
  const initialSeg: QueueBucket | null = isQueueBucket(sp.seg)
    ? sp.seg
    : isQueueBucket(sp.tab)
      ? sp.tab
      : null;
  const initialGest: LeadGestion | null = isLeadGestion(sp.gest) ? sp.gest : null;
  const initialInteractionDate = leadInteractionDateFilterFromParams(sp.last_date, sp.last_before);

  const store = allSelected ? fallback : stores.find((s) => s.id === storeId);
  const currency = store?.currency ?? "PEN";
  const timezone = store?.timezone ?? "America/Lima";

  const snapshotPromise = load.timed("cola", getLeadQueueSnapshot(scope));
  const routingPromise = load.timed("reparto", getLeadRoutingScope(scope));
  // "Por llamar" se filtra/cuenta en cliente (jerarquía de facetas), así que la
  // cola se pagina completa (`null`) para que los conteos y drill-downs usen el
  // mismo universo que el gráfico; las demás vistas mantienen el tope estándar.
  // Dos tiempos (25-11-2026): `lista` es leer la cola y `productos` reconocer el
  // producto de cada lead. Iban sumados y no se sabía cuál pesaba.
  // `capped`: la lectura llegó al tope de filas (27-11-2026; 30.000 desde el 07-12-2026); la pantalla lo avisa.
  // La recarga parcial (28-11-2026, lib/leads-delta.ts) parte de la hora de
  // ANTES de leer y del catálogo con que se reconoció el producto de cada tienda.
  const deltaSince = new Date().toISOString();
  const catalogVersions: Record<string, string> = {};
  const readPromise = load.timed("lista", getStoreLeadsRead(scope, view, leadsViewLimit(view)));
  const leadsPromise = readPromise
    .then(({ rows }) => load.timed("productos", withProductOpeners(createAdminSupabase(), rows, { versions: catalogVersions })));
  const userPromise = getCurrentUser();
  // El siguiente lead (MOM §11) se reserva solo a quien vende: quien solo
  // supervisa la cola no retiene leads por mirarla.
  const rolesPromise = getUserRoleSummary().then(({ roles }) => roles);
  // These lookups depend only on the list, so pipeline them as soon as that
  // promise settles instead of waiting for counts and user first.
  const adNamesPromise = leadsPromise.then((rows) => getAdNames(rows.map((l) => l.ad_id)));
  const waNumbersPromise = leadsPromise.then((rows) => getWaNumbers(rows.map((l) => l.wa_phone_number_id)));
  // Qué vendía cada anuncio y DESDE CUÁNDO, para que un lead que llegó por
  // anuncio caiga en el mismo balde que uno que llegó por la ficha —y con el
  // producto que el anuncio vendía el día que ESE lead entró, no el de ahora.
  // Solo lo declarado: las sugerencias del histórico no etiquetan a nadie.
  const adProductsPromise = leadsPromise.then((rows) =>
    getAdProductMap(scope, rows.map((l) => l.ad_id)),
  );
  // Quién tiene tomado qué. La fila trae `claimed_by` (un id) y la etiqueta
  // «Tomado» sola obligaba a abrir el lead para descubrir a quién preguntarle.
  // Solo se resuelven las reservas vivas: una decena de asesoras, no la cola.
  // Y a quién devolvió la llamada cada lead (08-12-2026, lib/lead-callback.ts): «Devolvió la llamada a Grace».
  const agentNamesPromise = leadsPromise.then((rows) => resolveAgentNames([...activeClaimHolders(rows), ...callbackHolders(rows)]));
  // La «Lista negra» (MOM §25.3): UNA lectura para los celulares de la página,
  // de las dos listas, con el cliente de servicio (los celulares de la
  // automática no se leen desde el navegador): solo dice sí o no —con su
  // motivo— de los celulares que la lista ya muestra. Sin lectura, nada.
  const listaNegraPromise = leadsPromise.then(async (rows) => {
    try {
      return await listaNegraMarksAmong(
        createAdminSupabase(),
        [...new Set(stores.map((s) => s.org_id))],
        rows.map((l) => l.phone),
      );
    } catch {
      return null;
    }
  });
  // El filtro de cobertura (Lima / Provincia) solo existe en «Por llamar». Sus
  // lecturas son independientes de la lista y no la esperan.
  const inQueue = view === "por_llamar";
  const priorCoveragePromise = inQueue ? load.timed("coberturaAnterior", getLeadPriorCoverage(scope)) : Promise.resolve<Record<string, string>>({});
  const coverageRulesPromise = inQueue ? getDistrictCoverageRules(scope) : Promise.resolve<DistrictCoverageRule[]>([]);
  const shopifyLocationsPromise = inQueue
    ? getLeadShopifyLocations(scope)
    : Promise.resolve<Record<string, { province: string | null; city: string | null }>>({});
  const [
    snapshot,
    leads,
    user,
    adNames,
    waNumbers,
    adProductMap,
    agentNames,
    priorCoverage,
    coverageRules,
    shopifyLocations,
    roles,
    routing,
  ] = await Promise.all([
    snapshotPromise,
    leadsPromise,
    userPromise,
    adNamesPromise,
    waNumbersPromise,
    adProductsPromise,
    agentNamesPromise,
    priorCoveragePromise,
    coverageRulesPromise,
    shopifyLocationsPromise,
    rolesPromise,
    routingPromise,
  ]);
  const listaNegra = await listaNegraPromise;
  // Leads → Redes (MOM §25.4): cuántos comentarios y mensajes de redes esperan respuesta.
  // Sin la 0354 todavía, la cuenta queda en 0 y no se muestra.
  const { count: socialPending } = await createAdminSupabase().from("social_threads")
    .select("id", { count: "exact", head: true }).in("store_id", scope).eq("status", "abierto").eq("last_direction", "in");
  const { capped: queueCapped } = await readPromise;
  load.done({ filas: leads.length, ...(queueCapped ? { tope: 1 } : {}) });
  const storeOrg = new Map(stores.map((s) => [s.id, s.org_id]));
  // Cada señal de producto como viaja en la lista (08-12-2026, `leadListRow`):
  // sin el id del mensaje y con el texto corto. La recarga parcial manda lo mismo.
  const markedLeads = withListaNegra(leads, listaNegra, storeOrg, (l) => l.phone).map(leadListRow);
  const adDeclarations = Object.fromEntries(adProductMap);
  // Con qué arranca la recarga parcial: la huella de la cola y de cada mapa que
  // la acompaña. Solo «Por llamar», que es la que se manda entera.
  const deltaState = inQueue && LEADS_DELTA_MODE !== "apagado" && !queueCapped
    ? buildLeadsDeltaState({
      since: deltaSince,
      rows: markedLeads,
      maps: { adNames, waNumbers, adDeclarations, agentNames, priorCoverage, shopifyLocations, coverageRules },
      listaNegra: listaNegraByLead(markedLeads, listaNegra !== null),
      catalogs: catalogVersions,
    })
    : null;

  return (
    <LeadsBoard
      key={`${scope.join(",")}:${view}`}
      stores={stores}
      storeId={allSelected ? ALL_STORES : storeId}
      scope={scope}
      allStoresAvailable={uniform}
      view={view}
      counts={snapshot.counts}
      queueSignature={snapshot.signature}
      routingLabel={routing.enabled ? routingLabel(routing.blocks) : undefined}
      // Los nombres de los campos una sola vez: 38 % menos que viaja (27-11-2026).
      leads={packRows(markedLeads)}
      adNames={adNames}
      waNumbers={waNumbers}
      agentNames={agentNames}
      priorCoverage={priorCoverage}
      shopifyLocations={shopifyLocations}
      coverageRules={coverageRules}
      adDeclarations={adDeclarations}
      currency={currency}
      timezone={timezone}
      insights={null}
      initialState={initialState}
      initialSeg={initialSeg}
      initialGest={initialGest}
      initialInteractionDate={initialInteractionDate}
      initialOpenId={typeof sp.open === "string" ? sp.open : null}
      initialOpenNonce={typeof sp.oid === "string" ? sp.oid : null}
      currentUserId={user?.id ?? ""}
      canHoldNext={roles.includes("vendedora")}
      socialPending={socialPending ?? 0}
      leadsComplete={leadsViewLimit(view) === null}
      queueCapped={queueCapped}
      deltaState={deltaState}
    />
  );
}
