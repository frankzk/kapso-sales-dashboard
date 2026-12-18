import { emailArrivalSummary } from "@/lib/email-arrival";
import Link from "next/link";
import { Suspense, type ComponentProps } from "react";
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
  getConversationSummary,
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
import {
  ExecutiveDashboard,
  ExecutiveFrame,
  ModuleBoardSkeleton,
  PeriodFigures,
  PeriodFiguresSkeleton,
  PeriodHeading,
  periodHeadline,
  periodLinks,
  type PeriodHeadline,
} from "@/components/executive-dashboard";
import { PendingDim } from "@/components/consolidado-filters";
import type { DateRange } from "@/lib/access";
import type { StoreSummary } from "@/lib/types";
import type { MomOwnerSummary } from "@/lib/mom-owner-summary";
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
  const first = stores[0]!;
  const currency = stores.every((s) => s.currency === first.currency) ? first.currency : "PEN";
  // «Cómo van las ventas» no sigue al periodo: entra en «Hoy», se pide ya, en
  // paralelo con todo lo demás, y un fallo queda en su bloque (MOM §17.5). La
  // semana y el mes los pide el bloque al elegir su pestaña.
  const pulsePromise: Promise<SalesPulse | null> = measureConsolidadoBlock("pulso", () => getSalesPulse(stores, "hoy")).catch((error) => {
    console.error("No se pudieron leer las ventas de hoy", error);
    return null;
  });
  // La operación del MOM y LTV : CPA (MOM §17.2) tampoco siguen al periodo.
  // Empezaban a leerse cuando el periodo ya había llegado, y la operación salía
  // 5 a 7 s después de todo lo demás (16-12-2026): ahora se piden ya.
  const operationPromise: Promise<MomOwnerSummary | null> = measureConsolidadoBlock("operacion", () =>
    getMomOwnerSummary(storeIds, [...new Set(stores.map((store) => store.org_id))], { month: sp.mm ?? null }),
  ).catch((error) => {
    console.error("No se pudo cargar el resumen operativo MOM", error);
    return null;
  });
  const ltvPromise: Promise<LtvInputs | null> = measureConsolidadoBlock("ltv", () => getLtvInputs(storeIds)).catch((error) => {
    console.error("No se pudo cargar LTV : CPA", error);
    return null;
  });
  const prev = previousRange(range);
  // Los módulos del chatbot, en el día local de cada tienda (MOM §17.4.2).
  const timeZones = Object.fromEntries(stores.map((s) => [s.id, s.timezone]));
  const ordersPromise = t("pedidos", getOrders(storeIds, range, timeZones));
  // Las conversaciones del periodo, en resumen (0384): cuántas, sus mensajes y
  // cuáles están en un pedido del bot. Antes se bajaban todas (~67.000 a 30 días).
  const conversationsPromise = ordersPromise.then((orders) =>
    getConversationSummary(storeIds, range, timeZones, orders.map((order) => order.kapso_conversation_id)),
  );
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
  const originPromise = t("origen", getOriginSales(storeIds, range));
  const cpaInputsPromise = t("cpaPeriodo", getPeriodCpaInputs(stores, range, metaAdPerformancePromise, originPromise));
  const metaAdCatalogPromise = webAdOrdersPromise.then((web) => getMetaAdCatalog(web));
  // La entrega de ESTOS pedidos también, o su ROAS entregado saldría en cero y
  // el panel diría que un anuncio que vende no entrega nada.
  const campaignDeliveriesPromise = Promise.all([campaignLeadsPromise, webAdOrdersPromise]).then(
    ([leads, web]) =>
      getCampaignDeliveryOutcomes([
        ...leads.map((l) => l.order_id),
        ...web.map((w) => w.order.id),
      ]),
  );
  // «Productos»: las líneas de todas las ventas, no solo las del bot (26-10-2026).
  const productOrdersPromise = getSalesProductOrders(storeIds, range);
  // El anuncio del lead de cada venta que no trae un lead del periodo: de dónde salen los demás pedidos de cada
  // producto aunque el lead escribiera antes (MOM §17.8, owner 17-12-2026).
  const orderLeadAdsPromise = Promise.all([productOrdersPromise, campaignLeadsPromise]).then(([sales, leads]) =>
    sales ? getOrderLeadAds(storeIds, ordersWithoutPeriodLead(sales, leads)) : null,
  );
  const rollupsPromise = t("rollups", getRollups(storeIds, range));
  const prevRollupsPromise = t("rollupsPrevios", getRollups(storeIds, prev));
  // Los anuncios con fatiga (MOM §17.8): ~9.500 filas que se leían DESPUÉS de
  // todo lo demás, 3,5 a 5,5 s más antes de enseñar nada (16-12-2026).
  const fatiguePromise = t("fatiga", getAdFatigue(stores));

  // El Consolidado llega por partes (owner, 16-12-2026: «mucho en cargarlo de
  // consolidado, demasiado»). El marco, «Hoy», la operación y los filtros salen
  // ya; las cifras del periodo, con los cierres, el origen y el gasto de Meta;
  // los módulos, al final, con los leads y las conversaciones.
  const headlinePromise = later(
    measureConsolidadoBlock("cabecera", () =>
      Promise.all([rollupsPromise, prevRollupsPromise, originPromise, cpaInputsPromise]).then(([rollups, prevRollups, origin, cpaInputs]) =>
        periodHeadline({ stores, range, currency, rollups, prevRollups, origin, periodCpa: periodCpaResult(cpaInputs, origin) }),
      ),
    ),
  );
  const boardPromise: Promise<BoardData> = later(
    (async (): Promise<BoardData> => {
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
        fatigue,
        perms,
      ] = await Promise.all([
        rollupsPromise,
        prevRollupsPromise,
        ordersPromise,
        t("conversaciones", conversationsPromise),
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
        originPromise,
        t("conversionFuente", getSourceConversion(storeIds, range)),
        t("productos", productOrdersPromise),
        cpaInputsPromise,
        attributionPromise,
        // Las ventas web que llegaron por un correo: la línea aparte del panel de fuentes (owner, 05-12-2026).
        t("correo", getEmailArrivalOrders(storeIds, range, timeZones)),
        // El producto confirmado de cada campaña: el CPA por producto (MOM §17.8).
        t("productoCampanas", getCampaignProducts(storeIds)),
        // El canal de cierre de cada pedido: de dónde salen los demás pedidos de cada producto (MOM §17.8).
        t("canalPorPedido", getOrderChannels(storeIds, range)),
        t("anuncioDelLead", orderLeadAdsPromise),
        fatiguePromise,
        getMasterPermissions(),
      ]);
      // CPA por producto (MOM §17.8): el gasto de cada anuncio va al producto de su
      // anuncio o de su campaña confirmada. Se calcula aquí y solo cruza el resultado.
      const cpaStart = performance.now();
      const productCpa = productCpaResult({
        cpa: cpaInputs,
        origin,
        orders: productOrders,
        confirmations: campaignProducts,
        stores,
        ads: adNames,
        // El anuncio de un pedido web por su nombre dentro de su campaña, como el panel de campañas (owner, 18-12-2026).
        attributed: attributedOrders(campaignLeads, campaignOrders, webAdOrders, adNames, metaAdCatalog),
        // Los anuncios con fatiga (MOM §17.8, owner 14-12-2026): avisa «rota el creativo» en el desglose.
        fatigue,
        // De dónde salen los pedidos que no trajeron sus campañas (owner, 15-12-2026): su `utm` y su canal de cierre.
        webOrders: webAdOrders,
        channels: orderChannels,
        // Y el anuncio de su lead aunque escribiera antes del periodo (owner, 17-12-2026).
        leadAds: orderLeadAds,
      });
      timer.done({
        tiendas: storeIds.length,
        dias: Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) || null,
        cpaProductoMs: Math.round(performance.now() - cpaStart),
      });
      return {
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
        productCpa,
        canAssignProducts: perms.can("leads.map_ads"),
      };
    })(),
  );

  const links = periodLinks({ stores, scope: "all", range, timezone: first.timezone, now: new Date().toISOString() });
  return (
    <ExecutiveFrame
      stores={stores}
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
            <MomOwnerSummaryLoader promise={operationPromise} />
          </Suspense>
          <Suspense fallback={<LtvCpaSkeleton />}>
            <LtvCpaLoader
              promise={ltvPromise}
              stores={stores.map((store) => ({ id: store.id, name: store.name, currency: store.currency }))}
            />
          </Suspense>
        </>
      }
    >
      <section aria-labelledby="ventas-periodo" className="flex flex-col gap-4">
        <PeriodHeading
          links={links}
          range={range}
          compare={
            <Suspense fallback={null}>
              <PeriodCompare promise={headlinePromise} />
            </Suspense>
          }
        />
        <div className="flex flex-col gap-6">
          <Suspense fallback={<PeriodFiguresSkeleton />}>
            <PeriodFiguresLoader promise={headlinePromise} currency={currency} ticket={{ tienda: null, range, meta: links.periodMeta }} />
          </Suspense>
          <Suspense fallback={<ModuleBoardSkeleton />}>
            <PeriodBoardLoader promise={boardPromise} stores={stores} range={range} currency={currency} timezone={first.timezone} />
          </Suspense>
        </div>
      </section>
    </ExecutiveFrame>
  );
}

/** Una promesa que se espera más tarde, en su Suspense: sin esto, si falla antes, Node la daría por no atendida. */
function later<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  return promise;
}

type LtvInputs = Awaited<ReturnType<typeof getLtvInputs>>;
/** Lo que necesitan los módulos del periodo: llega al final, con los leads y las conversaciones. */
type BoardData = Pick<
  ComponentProps<typeof ExecutiveDashboard>,
  | "rollups"
  | "prevRollups"
  | "orders"
  | "conversations"
  | "leads"
  | "ops"
  | "adNames"
  | "waNumbers"
  | "campaignDeliveries"
  | "campaignLeads"
  | "campaignOrders"
  | "metaAdPerformance"
  | "webAdOrders"
  | "metaAdCatalog"
  | "closing"
  | "origin"
  | "sourceConversion"
  | "productOrders"
  | "attribution"
  | "productCpa"
  | "canAssignProducts"
> & {
  cpaInputs: Awaited<ReturnType<typeof getPeriodCpaInputs>>;
  emailArrivalRows: Awaited<ReturnType<typeof getEmailArrivalOrders>>;
};

/** «comparado con …» bajo «Ventas del periodo»: llega con las cifras. */
async function PeriodCompare({ promise }: { promise: Promise<PeriodHeadline> }) {
  const h = await promise.catch(() => null);
  return h?.compare ?? null;
}

/** Ingresos, pedidos, ticket y CPA del periodo: lo primero del periodo que se ve. Un fallo no tumba el resto. */
async function PeriodFiguresLoader({
  promise,
  currency,
  ticket,
}: {
  promise: Promise<PeriodHeadline>;
  currency: string;
  ticket: ComponentProps<typeof PeriodFigures>["ticket"];
}) {
  let h: PeriodHeadline;
  try {
    h = await promise;
  } catch (error) {
    console.error("No se pudieron leer las cifras del periodo", error);
    return (
      <Banner tone="warn" role="status" title="Las cifras del periodo no pudieron leerse">
        El resto del Consolidado sigue disponible. Recarga la página en un momento.
      </Banner>
    );
  }
  return (
    <PendingDim className="flex flex-col gap-6">
      <PeriodFigures h={h} currency={currency} ticket={ticket} />
    </PendingDim>
  );
}

/** La rejilla de módulos: llega al final. Un fallo deja las cifras y la operación en su sitio. */
async function PeriodBoardLoader({
  promise,
  stores,
  range,
  currency,
  timezone,
}: {
  promise: Promise<BoardData>;
  stores: StoreSummary[];
  range: DateRange;
  currency: string;
  timezone: string;
}) {
  let data: BoardData;
  try {
    data = await promise;
  } catch (error) {
    console.error("No se pudieron cargar los módulos del Consolidado", error);
    return (
      <Banner tone="warn" role="status" title="Los módulos del periodo no pudieron cargarse">
        Las cifras de arriba y la operación siguen disponibles. Recarga la página en un momento.
      </Banner>
    );
  }
  const {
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
    productCpa,
    canAssignProducts,
  } = data;
  return (
    <ExecutiveDashboard
      part="board"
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
      timezone={timezone}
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
      canAssignProducts={canAssignProducts}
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

async function MomOwnerSummaryLoader({ promise }: { promise: Promise<MomOwnerSummary | null> }) {
  const summary = await promise;
  if (!summary) {
    return (
      <Banner tone="warn" role="status" title="La operación no pudo actualizarse">
        Las ventas del periodo y el Master de Pedidos siguen disponibles.
      </Banner>
    );
  }
  return <MomOwnerSummaryPanel summary={summary} />;
}

/** LTV : CPA por mes de primera compra (MOM §17). Un fallo no tumba el resto. */
async function LtvCpaLoader({
  promise,
  stores,
}: {
  promise: Promise<LtvInputs | null>;
  stores: { id: string; name: string; currency: string }[];
}) {
  const inputs = await promise;
  if (!inputs) {
    return (
      <Banner tone="warn" role="status">
        LTV : CPA no pudo calcularse ahora. El resto del Consolidado sigue disponible.
      </Banner>
    );
  }
  const currencyByStore = Object.fromEntries(stores.map((store) => [store.id, store.currency]));
  const views = buildCohorts(inputs.cohorts, inputs.spend, currencyByStore, new Date());
  return <LtvCpaPanel stores={stores} views={views} />;
}
