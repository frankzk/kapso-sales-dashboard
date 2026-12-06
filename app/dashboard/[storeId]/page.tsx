import { notFound, redirect } from "next/navigation";
import {
  getAccessibleStores,
  getAdNames,
  getCampaignDeliveryOutcomes,
  getCampaignLeadsForDashboard,
  getAttributionInputs,
  getEmailArrivalOrders,
  getClosingChannels,
  getConversations,
  getOriginSales,
  getSourceConversion,
  getLatestOps,
  getLeadsForDashboard,
  getMetaAdCatalog,
  getMetaAdPerformance,
  getMetaSpend,
  getOrders,
  getOrdersByIds,
  getRollups,
  getSalesProductOrders,
  getUserRoleSummary,
  getWaNumbers,
  getWebAdOrders,
  parseRange,
  previousRange,
} from "@/lib/access";
import { salesAttribution } from "@/lib/metrics";
import { emailArrivalSummary } from "@/lib/email-arrival";
import { ExecutiveDashboard } from "@/components/executive-dashboard";

export const dynamic = "force-dynamic";

export default async function StorePage({
  params,
  searchParams,
}: {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  if ((await getUserRoleSummary()).isVendedoraOnly) redirect("/dashboard/leads");
  const { storeId } = await params;
  const sp = await searchParams;
  const range = parseRange(sp);

  const stores = await getAccessibleStores();
  const store = stores.find((s) => s.id === storeId);
  if (!store) notFound(); // not accessible (RLS) or non-existent

  const prev = previousRange(range);
  // Los módulos del chatbot, en el día local de la tienda (MOM §17.4.2).
  const timeZones = { [storeId]: store.timezone };
  const [rollups, prevRollups, orders, conversations, leads, ops, closing, origin, sourceConversion, productOrders] = await Promise.all([
    getRollups([storeId], range),
    getRollups([storeId], prev),
    getOrders([storeId], range, timeZones),
    getConversations([storeId], range, timeZones),
    getLeadsForDashboard([storeId], range, timeZones),
    getLatestOps([storeId]),
    // Quién cerró TODAS las ventas de la tienda, no solo las del bot (MOM §17.3).
    getClosingChannels([storeId], range),
    // Todas las ventas por día y origen, y la conversión de cada fuente (MOM §17.4).
    getOriginSales([storeId], range),
    getSourceConversion([storeId], range),
    // «Productos» y «Patrón de horas»: todas las ventas de la tienda, no solo las del bot (MOM §17.4.1).
    getSalesProductOrders([storeId], range),
  ]);
  const campaignLeads = await getCampaignLeadsForDashboard(storeId, range, store.timezone);
  const campaignOrdersPromise = getOrdersByIds([storeId], campaignLeads.map((lead) => lead.order_id));
  // Los pedidos del carrito COD de la web, que no llegan por ningún lead y por
  // eso el panel de anuncios no los veía (lib/cod-cart-attribution.ts).
  const webAdOrders = await getWebAdOrders([storeId], range);

  // Resolve Meta ad names + WhatsApp-number labels for the breakdowns, the
  // per-phone attribution signals (source / advisor touches / winback sends,
  // keyed off the period's orders), and Meta ad spend for ROAS. All best-effort.
  const [metaAdPerformance, waNumbers, attributionInputs, metaSpend, campaignDeliveries, metaAdCatalog, emailArrivalRows] = await Promise.all([
    getMetaAdPerformance(storeId, range),
    getWaNumbers(leads.map((l) => l.wa_phone_number_id)),
    getAttributionInputs([storeId], orders),
    getMetaSpend(storeId, range),
    // La entrega de los pedidos web también, o su ROAS entregado saldría en
    // cero y el panel diría que un anuncio que vende no entrega nada.
    getCampaignDeliveryOutcomes([
      ...campaignLeads.map((l) => l.order_id),
      ...webAdOrders.map((w) => w.order.id),
    ]),
    getMetaAdCatalog(webAdOrders),
    // Las ventas web que llegaron por un correo: la línea aparte del panel de fuentes (owner, 05-12-2026).
    getEmailArrivalOrders([storeId], range, timeZones),
  ]);
  const campaignOrders = await campaignOrdersPromise;
  const adNames = await getAdNames([
    ...campaignLeads.map((l) => l.ad_id),
    ...metaAdPerformance.map((row) => row.adId),
  ]);
  // Compute attribution server-side so only plain, serializable objects cross to
  // the client (the inputs are Maps keyed by phone).
  const attribution = salesAttribution(orders, attributionInputs);

  return (
    <ExecutiveDashboard
      stores={stores}
      scope={storeId}
      range={range}
      rollups={rollups}
      prevRollups={prevRollups}
      orders={orders}
      productOrders={productOrders}
      conversations={conversations}
      leads={leads}
      ops={ops}
      currency={store.currency}
      timezone={store.timezone}
      singleStore={store}
      adNames={adNames}
      waNumbers={waNumbers}
      attribution={attribution}
      emailArrivals={emailArrivalRows ? emailArrivalSummary(emailArrivalRows) : null}
      closing={closing}
      origin={origin}
      sourceConversion={sourceConversion}
      metaSpend={metaSpend}
      campaignDeliveries={campaignDeliveries}
      campaignLeads={campaignLeads}
      campaignOrders={campaignOrders}
      metaAdPerformance={metaAdPerformance}
      webAdOrders={webAdOrders}
      metaAdCatalog={metaAdCatalog}
    />
  );
}
