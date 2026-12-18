import { notFound, redirect } from "next/navigation";
import {
  getAccessibleStores,
  getAdNames,
  getCampaignDeliveryOutcomes,
  getCampaignLeadsForDashboard,
  getAttributionInputs,
  getCampaignProducts,
  getEmailArrivalOrders,
  getClosingChannels,
  getConversationSummary,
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
  getPeriodCpaInputs,
  parseRange,
  previousRange,
  getAdFatigue,
  getOrderChannels,
  getOrderLeadAds,
} from "@/lib/access";
import { periodCpaResult } from "@/lib/periodo-cpa";
import { attributedOrders, ordersWithoutPeriodLead, productCpaResult } from "@/lib/producto-cpa";
import { getMasterPermissions } from "@/lib/permissions-access";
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
  // Todas las ventas por día y origen (MOM §17.4) y el gasto de Meta del
  // periodo: con los dos, el CPA del periodo (MOM §17.7). Se piden ya.
  const originPromise = getOriginSales([storeId], range);
  const metaAdPerformancePromise = getMetaAdPerformance(storeId, range);
  const cpaInputsPromise = getPeriodCpaInputs([store], range, metaAdPerformancePromise, originPromise);
  // Las conversaciones del periodo, en resumen (0384), cruzadas con los pedidos del bot.
  const ordersPromise = getOrders([storeId], range, timeZones);
  const conversationsPromise = ordersPromise.then((orders) =>
    getConversationSummary([storeId], range, timeZones, orders.map((order) => order.kapso_conversation_id)),
  );
  // Las campañas, los pedidos web y la fatiga de los anuncios se leían uno
  // detrás de otro, después de todo esto (16-12-2026): ahora, a la vez.
  const [rollups, prevRollups, orders, conversations, leads, ops, closing, origin, sourceConversion, productOrders, cpaInputs, campaignLeads, webAdOrders, fatigue] = await Promise.all([
    getRollups([storeId], range),
    getRollups([storeId], prev),
    ordersPromise,
    conversationsPromise,
    getLeadsForDashboard([storeId], range, timeZones),
    getLatestOps([storeId]),
    // Quién cerró TODAS las ventas de la tienda, no solo las del bot (MOM §17.3).
    getClosingChannels([storeId], range),
    // Todas las ventas por día y origen, y la conversión de cada fuente (MOM §17.4).
    originPromise,
    getSourceConversion([storeId], range),
    // «Productos» y «Patrón de horas»: todas las ventas de la tienda, no solo las del bot (MOM §17.4.1).
    getSalesProductOrders([storeId], range),
    cpaInputsPromise,
    getCampaignLeadsForDashboard(storeId, range, store.timezone),
    // Los pedidos del carrito COD de la web, que no llegan por ningún lead y por
    // eso el panel de anuncios no los veía (lib/cod-cart-attribution.ts).
    getWebAdOrders([storeId], range),
    // Los anuncios con fatiga (MOM §17.8, owner 14-12-2026): avisa «rota el creativo» en el desglose.
    getAdFatigue([store]),
  ]);
  const campaignOrdersPromise = getOrdersByIds([storeId], campaignLeads.map((lead) => lead.order_id));

  // Resolve Meta ad names + WhatsApp-number labels for the breakdowns, the
  // per-phone attribution signals (source / advisor touches / winback sends,
  // keyed off the period's orders), and Meta ad spend for ROAS. All best-effort.
  const [metaAdPerformance, waNumbers, attributionInputs, metaSpend, campaignDeliveries, metaAdCatalog, emailArrivalRows, campaignProducts, orderChannels, orderLeadAds, perms] = await Promise.all([
    metaAdPerformancePromise,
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
    // El producto confirmado de cada campaña: el CPA por producto (MOM §17.8).
    getCampaignProducts([storeId]),
    // El canal de cierre de cada pedido: de dónde salen los demás pedidos de cada producto (MOM §17.8).
    getOrderChannels([storeId], range),
    // El anuncio del lead de las ventas que no trae un lead del periodo, aunque escribiera antes (owner, 17-12-2026).
    productOrders ? getOrderLeadAds([storeId], ordersWithoutPeriodLead(productOrders, campaignLeads)) : null,
    getMasterPermissions(),
  ]);
  const campaignOrders = await campaignOrdersPromise;
  const adNames = await getAdNames([
    ...campaignLeads.map((l) => l.ad_id),
    ...metaAdPerformance.map((row) => row.adId),
  ]);
  // Compute attribution server-side so only plain, serializable objects cross to
  // the client (the inputs are Maps keyed by phone).
  const attribution = salesAttribution(orders, attributionInputs);
  // CPA por producto (MOM §17.8): el gasto de cada anuncio va al producto de su
  // anuncio o de su campaña confirmada. Se calcula aquí y solo cruza el resultado.
  const productCpa = productCpaResult({
    cpa: cpaInputs,
    origin,
    orders: productOrders,
    confirmations: campaignProducts,
    stores: [store],
    ads: adNames,
    // El anuncio de un pedido web por su nombre dentro de su campaña, como el panel de campañas (owner, 18-12-2026).
    attributed: attributedOrders(campaignLeads, campaignOrders, webAdOrders, adNames, metaAdCatalog),
    fatigue,
    // De dónde salen los pedidos que no trajeron sus campañas (owner, 15-12-2026): su `utm` y su canal de cierre.
    webOrders: webAdOrders,
    channels: orderChannels,
    // Y el anuncio de su lead aunque escribiera antes del periodo (owner, 17-12-2026).
    leadAds: orderLeadAds,
  });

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
      periodCpa={periodCpaResult(cpaInputs, origin)}
      productCpa={productCpa}
      canAssignProducts={perms.can("leads.map_ads")}
    />
  );
}
