import { emailArrivalSummary } from "@/lib/email-arrival";
import Link from "next/link";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  getAccessibleStores,
  getAdNames,
  getAttributionInputs,
  getCampaignProducts,
  getEmailArrivalOrders,
  getCampaignDeliveryOutcomes,
  getClosingChannels,
  getCampaignLeadsForDashboard,
  getOriginSales,
  getSourceConversion,
  getConversations,
  getLatestOps,
  getLeadsForDashboard,
  getMetaAdCatalog,
  getMetaAdPerformance,
  getOrdersByIds,
  getOrders,
  getSalesProductOrders,
  getWebAdOrders,
  getPeriodCpaInputs,
  getRollups,
  getUserRoleSummary,
  getWaNumbers,
  parseRange,
  previousRange,
  getAdFatigue,
  getOrderChannels,
  getOrderLeadAds,
} from "@/lib/access";
import { periodCpaResult } from "@/lib/periodo-cpa";
import { attributedOrders, ordersWithoutPeriodLead, productCpaResult } from "@/lib/producto-cpa";
import { getMasterPermissions } from "@/lib/permissions-access";
import { ExecutiveDashboard } from "@/components/executive-dashboard";
import { salesAttribution } from "@/lib/metrics";
import { EmptyState } from "@/components/ui";
import { consolidadoTimer, measureConsolidadoBlock } from "@/lib/consolidado-timing";
import { DashboardRouteSkeleton } from "@/components/dashboard-route-skeleton";
import {
  MomOwnerSummaryPanel,
  MomOwnerSummarySkeleton,
} from "@/components/mom-owner-summary";
import { getMomOwnerSummary } from "@/lib/mom-owner-summary-access";
import { Banner } from "@/components/ops-ui";
import { LtvCpaPanel, LtvCpaSkeleton } from "@/components/ltv-cpa";
import { getLtvInputs } from "@/lib/ltv-access";
import { buildCohorts } from "@/lib/ltv";
import { PENDING_INSTALL_COOKIE } from "@/lib/shopify-client-app";
import { SalesPulseCard, SalesPulseSkeleton } from "@/components/sales-pulse";
import { getSalesPulse } from "@/lib/sales-pulse-access";
import type { SalesPulse } from "@/lib/sales-pulse";

export const dynamic = "force-dynamic";

export default function ConsolidatedPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; mm?: string }>;
}) {
  return (
    <Suspense fallback={<DashboardRouteSkeleton />}>
      <ConsolidatedContent searchParams={searchParams} />
    </Suspense>
  );
}

async function ConsolidatedContent({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; mm?: string }>;
}) {
  // Quien instaló la app de Shopify para tiendas cliente sin sesión abierta
  // entra al login, y el login siempre aterriza aquí: se retoma el reclamo de
  // la instalación (MOM §29.15.9). La cookie vence con la instalación.
  if ((await cookies()).get(PENDING_INSTALL_COOKIE)) redirect("/dashboard/conectar-shopify");
  const timer = consolidadoTimer();
  const t = timer.time;
  const [role, sp, stores] = await Promise.all([
    t("rol", getUserRoleSummary()),
    searchParams,
    t("tiendas", getAccessibleStores()),
  ]);
  if (role.isVendedoraOnly) redirect("/dashboard/leads");
  const range = parseRange(sp);

  if (!stores.length) {
    return (
      <EmptyState title="Aún no tienes tiendas conectadas">
        <Link
          href="/dashboard/stores/new"
          className="mt-2 inline-block rounded-lg bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700"
        >
          Conectar tu primera tienda
        </Link>
      </EmptyState>
    );
  }

  const storeIds = stores.map((s) => s.id);
  // «Cómo van las ventas» no sigue al periodo: entra en «Hoy», se pide ya, en
  // paralelo con todo lo demás, y un fallo queda en su bloque (MOM §17.5). La
  // semana y el mes los pide el bloque al elegir su pestaña.
  const pulsePromise: Promise<SalesPulse | null> = measureConsolidadoBlock("pulso", () => getSalesPulse(stores, "hoy")).catch((error) => {
    console.error("No se pudieron leer las ventas de hoy", error);
    return null;
  });
  const prev = previousRange(range);
  // Los módulos del chatbot, en el día local de cada tienda (MOM §17.4.2).
  const timeZones = Object.fromEntries(stores.map((s) => [s.id, s.timezone]));
  const ordersPromise = t("pedidos", getOrders(storeIds, range, timeZones));
  // La atribución usa los pedidos del periodo. Puede avanzar mientras se leen las campañas.
  const attributionPromise = ordersPromise.then((orders) =>
    t("atribucion", getAttributionInputs(storeIds, orders).then((inputs) => salesAttribution(orders, inputs))),
  );
  const leadsPromise = getLeadsForDashboard(storeIds, range, timeZones);
  const campaignLeadsPromise = Promise.all(
    stores.map((store) => getCampaignLeadsForDashboard(store.id, range, store.timezone)),
  ).then((rows) => rows.flat());
  // The consolidated dashboard used to omit Meta Insights entirely, so the
  // campaign table fell back to conversion (for example 4.0%) where CPA should
  // appear even though every store already had synchronized spend history.
  const metaAdPerformancePromise = Promise.all(
    storeIds.map((storeId) => getMetaAdPerformance(storeId, range)),
  ).then((rows) => rows.flat());
  const adNamesPromise = Promise.all([campaignLeadsPromise, metaAdPerformancePromise]).then(
    ([leads, performance]) =>
      getAdNames([
        ...leads.map((lead) => lead.ad_id),
        ...performance.map((row) => row.adId),
      ]),
  );
  const waNumbersPromise = leadsPromise.then((leads) =>
    getWaNumbers(leads.map((l) => l.wa_phone_number_id)),
  );
  const campaignOrdersPromise = campaignLeadsPromise.then((campaignLeads) =>
    getOrdersByIds(storeIds, campaignLeads.map((lead) => lead.order_id)),
  );
  // Los pedidos del carrito COD de la web, que no llegan por ningún lead y por
  // eso el panel de anuncios no los veía (lib/cod-cart-attribution.ts).
  const webAdOrdersPromise = getWebAdOrders(storeIds, range);
  // Todas las ventas por día y origen (MOM §17.4): la cabecera y, con el gasto
  // de Meta de los días completos, el CPA del periodo (MOM §17.7).
  const originPromise = getOriginSales(storeIds, range);
  const cpaInputsPromise = getPeriodCpaInputs(stores, range, metaAdPerformancePromise, originPromise);
  const metaAdCatalogPromise = webAdOrdersPromise.then((web) => getMetaAdCatalog(web));
  // La entrega de ESTOS pedidos también, o su ROAS entregado saldría en cero y
  // el panel diría que un anuncio que vende no entrega nada.
  // «Productos»: las líneas de todas las ventas, no solo las del bot (26-10-2026).
  const productOrdersPromise = getSalesProductOrders(storeIds, range);
  // El anuncio del lead de cada venta que no trae un lead del periodo: de dónde salen los demás pedidos de cada
  // producto aunque el lead escribiera antes (MOM §17.8, owner 17-12-2026).
  const orderLeadAdsPromise = Promise.all([productOrdersPromise, campaignLeadsPromise]).then(([sales, leads]) =>
    sales ? getOrderLeadAds(storeIds, ordersWithoutPeriodLead(sales, leads)) : null,
  );
  const campaignDeliveriesPromise = Promise.all([campaignLeadsPromise, webAdOrdersPromise]).then(
    ([leads, web]) =>
      getCampaignDeliveryOutcomes([
        ...leads.map((l) => l.order_id),
        ...web.map((w) => w.order.id),
      ]),
  );
  const [
    rollups,
    prevRollups,
    orders,
    conversations,
    leads,
    ops,
    adNames,
    waNumbers,
    campaignDeliveries,
    campaignLeads,
    campaignOrders,
    metaAdPerformance,
    webAdOrders,
    metaAdCatalog,
    closing,
    origin,
    sourceConversion,
    productOrders,
    cpaInputs,
    attribution,
    emailArrivalRows,
    campaignProducts,
    orderChannels,
    orderLeadAds,
    perms,
  ] =
    await Promise.all([
      t("rollups", getRollups(storeIds, range)),
      t("rollupsPrevios", getRollups(storeIds, prev)),
      ordersPromise,
      t("conversaciones", getConversations(storeIds, range, timeZones)),
      t("leads", leadsPromise),
      t("ops", getLatestOps(storeIds)),
      t("nombresAnuncios", adNamesPromise),
      t("numerosWa", waNumbersPromise),
      t("entregasCampanas", campaignDeliveriesPromise),
      t("leadsCampanas", campaignLeadsPromise),
      t("pedidosCampanas", campaignOrdersPromise),
      t("metaAnuncios", metaAdPerformancePromise),
      t("pedidosWebAnuncios", webAdOrdersPromise),
      t("catalogoMeta", metaAdCatalogPromise),
      // Quién cerró TODAS las ventas de las tiendas, no solo las del bot (MOM §17.3).
      t("canalesCierre", getClosingChannels(storeIds, range)),
      // Todas las ventas por día y origen, y la conversión de cada fuente (MOM §17.4).
      t("origen", originPromise),
      t("conversionFuente", getSourceConversion(storeIds, range)),
      t("productos", productOrdersPromise),
      t("cpaPeriodo", cpaInputsPromise),
      attributionPromise,
      // Las ventas web que llegaron por un correo: la línea aparte del panel de fuentes (owner, 05-12-2026).
      t("correo", getEmailArrivalOrders(storeIds, range, timeZones)),
      // El producto confirmado de cada campaña: el CPA por producto (MOM §17.8).
      t("productoCampanas", getCampaignProducts(storeIds)),
      // El canal de cierre de cada pedido: de dónde salen los demás pedidos de cada producto (MOM §17.8).
      t("canalPorPedido", getOrderChannels(storeIds, range)),
      t("anuncioDelLead", orderLeadAdsPromise),
      getMasterPermissions(),
    ]);
  timer.done({ tiendas: storeIds.length, dias: Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) || null });

  // CPA por producto (MOM §17.8): el gasto de cada anuncio va al producto de su
  // anuncio o de su campaña confirmada. Se calcula aquí y solo cruza el resultado.
  const productCpa = productCpaResult({
    cpa: cpaInputs,
    origin,
    orders: productOrders,
    confirmations: campaignProducts,
    stores,
    ads: adNames,
    attributed: attributedOrders(campaignLeads, campaignOrders, webAdOrders, adNames),
    // Los anuncios con fatiga (MOM §17.8, owner 14-12-2026): avisa «rota el creativo» en el desglose.
    fatigue: await getAdFatigue(stores),
    // De dónde salen los pedidos que no trajeron sus campañas (owner, 15-12-2026): su `utm` y su canal de cierre.
    webOrders: webAdOrders,
    channels: orderChannels,
    // Y el anuncio de su lead aunque escribiera antes del periodo (owner, 17-12-2026).
    leadAds: orderLeadAds,
  });

  const first = stores[0]!;
  const currency = stores.every((s) => s.currency === first.currency) ? first.currency : "PEN";

  return (
    <ExecutiveDashboard
      today={
        <Suspense fallback={<SalesPulseSkeleton />}>
          <SalesPulseLoader promise={pulsePromise} currency={currency} />
        </Suspense>
      }
      operations={
        // La operación del MOM y LTV : CPA (MOM §17.2, «debajo del resumen
        // operativo») no siguen al periodo: llegan cada una por su lado y no
        // frenan el tablero comercial.
        <>
          <Suspense fallback={<MomOwnerSummarySkeleton />}>
            <MomOwnerSummaryLoader
              storeIds={storeIds}
              orgIds={[...new Set(stores.map((store) => store.org_id))]}
              month={sp.mm ?? null}
            />
          </Suspense>
          <Suspense fallback={<LtvCpaSkeleton />}>
            <LtvCpaLoader stores={stores.map((store) => ({ id: store.id, name: store.name, currency: store.currency }))} />
          </Suspense>
        </>
      }
      stores={stores}
      scope="all"
      range={range}
      rollups={rollups}
      prevRollups={prevRollups}
      orders={orders}
      productOrders={productOrders}
      conversations={conversations}
      leads={leads}
      ops={ops}
      currency={currency}
      timezone={first.timezone}
      adNames={adNames}
      waNumbers={waNumbers}
      attribution={attribution}
      emailArrivals={emailArrivalRows ? emailArrivalSummary(emailArrivalRows) : null}
      closing={closing}
      origin={origin}
      sourceConversion={sourceConversion}
      campaignDeliveries={campaignDeliveries}
      campaignLeads={campaignLeads}
      campaignOrders={campaignOrders}
      metaAdPerformance={metaAdPerformance}
      webAdOrders={webAdOrders}
      metaAdCatalog={metaAdCatalog}
      periodCpa={periodCpaResult(cpaInputs, origin)}
      productCpa={productCpa}
      canAssignProducts={perms.can("leads.map_ads")}
    />
  );
}

/** «Cómo van las ventas» (MOM §17.5): hoy, la semana o el mes contra el anterior. Un fallo no tumba el resto. */
async function SalesPulseLoader({ promise, currency }: { promise: Promise<SalesPulse | null>; currency: string }) {
  const data = await promise;
  if (!data) {
    return (
      <Banner tone="warn" role="status" title="Las ventas de hoy no pudieron leerse">
        El resto del Consolidado sigue disponible. Recarga la página en un momento.
      </Banner>
    );
  }
  return <SalesPulseCard initial={data} currency={currency} />;
}

async function MomOwnerSummaryLoader({
  storeIds,
  orgIds,
  month,
}: {
  storeIds: string[];
  orgIds: string[];
  /** «Otro mes…» de «Cierre y entregas» (`?mm=2026-08`). */
  month: string | null;
}) {
  try {
    const summary = await measureConsolidadoBlock("operacion", () => getMomOwnerSummary(storeIds, orgIds, { month }));
    return <MomOwnerSummaryPanel summary={summary} />;
  } catch (error) {
    console.error("No se pudo cargar el resumen operativo MOM", error);
    return (
      <Banner tone="warn" role="status" title="La operación no pudo actualizarse">
        Las ventas del periodo y el Master de Pedidos siguen disponibles.
      </Banner>
    );
  }
}

/** LTV : CPA por mes de primera compra (MOM §17). Un fallo no tumba el resto. */
async function LtvCpaLoader({ stores }: { stores: { id: string; name: string; currency: string }[] }) {
  try {
    const { cohorts, spend } = await measureConsolidadoBlock("ltv", () => getLtvInputs(stores.map((store) => store.id)));
    const currencyByStore = Object.fromEntries(stores.map((store) => [store.id, store.currency]));
    const views = buildCohorts(cohorts, spend, currencyByStore, new Date());
    return <LtvCpaPanel stores={stores} views={views} />;
  } catch (error) {
    console.error("No se pudo cargar LTV : CPA", error);
    return (
      <Banner tone="warn" role="status">
        LTV : CPA no pudo calcularse ahora. El resto del Consolidado sigue disponible.
      </Banner>
    );
  }
}
