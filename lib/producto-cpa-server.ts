import "server-only";

// El CPA por producto de UNA tienda, con las mismas lecturas que el tablero de la tienda
// (app/dashboard/[storeId]/page.tsx). Lo usa el resumen diario del gasto (lib/ads-digest-server.ts) dentro de
// `asService`. Si cambia el cableado del tablero, cambia aquí también: la prueba test/ads-digest.test.ts compara las
// dos listas de lecturas.

import {
  getAdFatigue,
  getAdNames,
  getCampaignLeadsForDashboard,
  getCampaignProducts,
  getMetaAdCatalog,
  getMetaAdPerformance,
  getOrdersByIds,
  getOrderChannels,
  getOrderLeadAds,
  getOriginSales,
  getPeriodCpaInputs,
  getSalesProductOrders,
  getWebAdOrders,
} from "@/lib/access";
import { attributedOrders, ordersWithoutPeriodLead, productCpaResult, type ProductCpaResult } from "@/lib/producto-cpa";
import type { DateRange } from "@/lib/access";

export async function loadStoreProductCpa(
  store: { id: string; currency: string; timezone: string },
  range: DateRange,
  nowIso: string = new Date().toISOString(),
): Promise<ProductCpaResult | null> {
  const originPromise = getOriginSales([store.id], range);
  const performancePromise = getMetaAdPerformance(store.id, range);
  const cpaInputsPromise = getPeriodCpaInputs([store], range, performancePromise, originPromise);
  const [origin, productOrders, cpaInputs, campaignLeads, webAdOrders, campaignProducts, performance, fatigue, orderChannels] = await Promise.all([
    originPromise,
    getSalesProductOrders([store.id], range),
    cpaInputsPromise,
    getCampaignLeadsForDashboard(store.id, range, store.timezone),
    getWebAdOrders([store.id], range),
    getCampaignProducts([store.id]),
    performancePromise,
    getAdFatigue([store], nowIso),
    getOrderChannels([store.id], range),
  ]);
  const [campaignOrders, adNames, orderLeadAds, metaAdCatalog] = await Promise.all([
    getOrdersByIds([store.id], campaignLeads.map((lead) => lead.order_id)),
    getAdNames([...campaignLeads.map((l) => l.ad_id), ...performance.map((row) => row.adId)]),
    productOrders ? getOrderLeadAds([store.id], ordersWithoutPeriodLead(productOrders, campaignLeads)) : null,
    getMetaAdCatalog(webAdOrders),
  ]);
  return productCpaResult({
    cpa: cpaInputs,
    origin,
    orders: productOrders,
    confirmations: campaignProducts,
    stores: [store],
    ads: adNames,
    attributed: attributedOrders(campaignLeads, campaignOrders, webAdOrders, adNames, metaAdCatalog),
    fatigue,
    webOrders: webAdOrders,
    channels: orderChannels,
    leadAds: orderLeadAds,
  });
}
