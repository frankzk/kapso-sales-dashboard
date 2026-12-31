// Server-side, RLS-scoped data access for the dashboards. Every query runs
// through the cookie-bound server client, so a user only ever sees rows for
// stores they may access.

import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { permissionsFor } from "@/lib/permissions";
import { env } from "@/lib/env";
import { cache } from "react";
import { BaseUnavailableError, insideServerRender, isTemporaryAuthError, readAccess } from "@/lib/base-unavailable";
import { decryptOrNull } from "@/lib/crypto";
import { fetchMetaSpend, normalizeMetaAdAccounts } from "@/lib/meta-marketing";
import { summarizeConversations, tzParts, type ConversationSummary } from "@/lib/metrics";
import type {
  ConversationRow,
  DailyRollupRow,
  LeadRow,
  OrderRow,
  StoreSummary,
} from "@/lib/types";
import type { AdMeta } from "@/lib/meta-ads";
import type { OrderLeadAd } from "@/lib/producto-cpa";
import { idsEnUtm, type AnuncioMeta, type WebAdOrder } from "@/lib/cod-cart-attribution";
import type { AttributionInputs, AttributionSource } from "@/lib/metrics";
import type { EmailArrivalRow } from "@/lib/email-arrival";
import {
  isChannel,
  isMissingFunctionError,
  parseClosingChannels,
  summarizeClosingChannels,
  type ClosingChannelKey,
  type ClosingChannelResult,
} from "@/lib/closing-channel";
import { comparablePrev, planWindows, type WindowPlan } from "@/lib/sales-coverage";
import {
  parseOriginRows,
  parseSourceConversion,
  summarizeSourceConversion,
  type OriginDayRow,
  type OriginSalesResult,
  type SourceConversionResult,
} from "@/lib/consolidado-origen";
import type { WaNumber } from "@/lib/wa-numbers";
import { addDays, localMidnightUtc } from "@/lib/local-day";
import { readAllPages } from "@/lib/postgrest-pages";
import { mapLimit } from "@/lib/map-limit";
import { sharedCache } from "@/lib/ttl-cache";
import { storesJustChanged } from "@/lib/stores-changed";

export { mapLimit };
import { adFatigue, fatigueFrom, type AdFatigue, type AdDailyInsight } from "@/lib/ad-fatigue";
import {
  cpaWindow,
  lastCompleteSpendDay,
  type CpaStoreInput,
  type MetaSyncState,
  type PeriodCpaInputs,
} from "@/lib/periodo-cpa";

export interface DateRange {
  from: string; // YYYY-MM-DD inclusive
  to: string; // YYYY-MM-DD inclusive
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Default range = last `days` calendar days ending "today" in the STORE-LOCAL
 * timezone (Lima for every current store). The old UTC version flipped `to` to
 * tomorrow at 19:00 Lima, so every dashboard that landed without ?from/?to ran
 * one day ahead at night (and no preset chip matched). `nowIso` is injectable
 * for tests.
 */
export function defaultRange(days = 30, tz = "America/Lima", nowIso = new Date().toISOString()): DateRange {
  const nowMs = Date.parse(nowIso);
  return {
    from: tzParts(new Date(nowMs - (days - 1) * 86_400_000).toISOString(), tz).date,
    to: tzParts(new Date(nowMs).toISOString(), tz).date,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseRange(sp: { from?: string; to?: string }): DateRange {
  const d = defaultRange();
  const from = sp.from && DATE_RE.test(sp.from) ? sp.from : d.from;
  const to = sp.to && DATE_RE.test(sp.to) ? sp.to : d.to;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** The equally-sized period immediately preceding `r` (for deltas). */
export function previousRange(r: DateRange): DateRange {
  const from = new Date(r.from + "T00:00:00Z");
  const to = new Date(r.to + "T00:00:00Z");
  const days = Math.round((+to - +from) / 86_400_000) + 1;
  const prevTo = new Date(from);
  prevTo.setUTCDate(prevTo.getUTCDate() - 1);
  const prevFrom = new Date(prevTo);
  prevFrom.setUTCDate(prevFrom.getUTCDate() - (days - 1));
  return { from: isoDate(prevFrom), to: isoDate(prevTo) };
}

async function getCurrentUserUncached(): Promise<{ id: string; email: string | null } | null> {
  const sb = await createServerSupabase();
  const { data, error } = await sb.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) {
    // Auth no respondió: no es que no haya sesión (lib/base-unavailable.ts).
    if (isTemporaryAuthError(error) && insideServerRender()) throw new BaseUnavailableError("tu sesión");
    return null;
  }
  return {
    id: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
  };
}

/** Request-scoped memoization prevents the shared layout and destination page
 * from repeating the same auth/store reads during one RSC navigation. */
export const getCurrentUser = cache(getCurrentUserUncached);

const STORE_SUMMARY_COLUMNS = "id,org_id,name,shopify_domain,currency,timezone,status";

/** Las tiendas que la base le deja ver a quien pregunta (RLS), leídas ahora. Null si no se pudieron leer. */
async function readAccessibleStores(): Promise<StoreSummary[] | null> {
  const sb = await createServerSupabase();
  const read = (columns: string) => sb.from("stores").select(columns).order("name");
  // `woo_site_url` (0274) para el enlace a un pedido de WooCommerce (MOM §38.12).
  // Antes de la 0274 la columna no existe y la lectura falla: se repite sin
  // ella, porque sin tiendas el panel entero se queda vacío. Si la base no
  // responde no se vacía: `readAccess` avisa.
  const rows = (await readAccess("tus tiendas", () => read(`${STORE_SUMMARY_COLUMNS},woo_site_url`)))
    ?? (await readAccess("tus tiendas", () => read(STORE_SUMMARY_COLUMNS)));
  return rows as unknown as StoreSummary[] | null;
}

/**
 * LAS TIENDAS DE CADA PERSONA SE RECUERDAN UN MINUTO en cada servidor (31-12-2026, MOM §16): se leían 5.382 veces en
 * una hora, casi siempre por los avisos que preguntan solos. La clave es la persona, con su sesión comprobada en cada
 * petición: nunca se comparten entre personas. A quien le quitan una tienda la deja de ver en un minuto como mucho; lo
 * que lee con su sesión lo corta la base en el acto. No se recuerda una lista vacía ni un fallo.
 */
const recentAccessibleStores = sharedCache<StoreSummary[]>({ ttlMs: 60_000, maxEntries: 500, keep: (stores) => stores.length > 0 });

class StoresNotRead extends Error {}

async function getAccessibleStoresUncached(): Promise<StoreSummary[]> {
  const user = await getCurrentUser();
  if (!user || (await storesJustChanged())) return (await readAccessibleStores()) ?? [];
  let own = false;
  try {
    const stores = await recentAccessibleStores.get(user.id, async () => {
      own = true;
      const rows = await readAccessibleStores();
      if (!rows) throw new StoresNotRead();
      return rows;
    });
    // Una copia: quien la recibe puede ordenarla o cambiarla sin tocar la de los demás.
    return stores.map((store) => ({ ...store }));
  } catch (error) {
    // Falló la lectura que esperábamos de otra petición: esta pregunta por su cuenta, con su propia regla para una base
    // que no responde (al pintar se avisa; en una acción, sin permiso: lib/base-unavailable.ts).
    if (!own) return (await readAccessibleStores()) ?? [];
    if (error instanceof StoresNotRead) return [];
    throw error;
  }
}

export const getAccessibleStores = cache(getAccessibleStoresUncached);

/** Para pruebas. */
export function forgetAccessibleStores(): void {
  recentAccessibleStores.clear();
}

/** Whether the user is owner/admin of at least one organization. */
export async function getAdminOrgs(): Promise<{ org_id: string; role: string }[]> {
  const sb = await createServerSupabase();
  const data = await readAccess("tus organizaciones", () => sb.from("memberships").select("org_id,role"));
  return (data as { org_id: string; role: string }[] | null) ?? [];
}

/**
 * Los roles acumulables de la persona (0244, MOM §16), con su organización. UNA lectura por petición: la usan el
 * resumen de roles de aquí y los permisos (lib/permissions-access.ts), que antes leían la misma tabla cada uno.
 * Solo los PROPIOS: RLS deja a un admin leer las filas de su equipo y esas nunca se suman a las de quien pide.
 * Antes de la 0244 la tabla no existe: ningún rol.
 */
export const getOwnFunctionRoles = cache(async (): Promise<{ org_id: string; role: string }[]> => {
  const sb = await createServerSupabase();
  const user = await getCurrentUser();
  if (!user) return [];
  const rows = await readAccess("tus roles", () => sb.from("membership_roles").select("org_id,role").eq("user_id", user.id));
  return (rows as { org_id: string; role: string }[] | null) ?? [];
});

/**
 * The caller's membership roles (across orgs) plus whether they are *only* a
 * vendedora. Used to gate the financial pages and tailor the nav: a
 * vendedora-only user sees just the Leads board.
 */
async function getUserRoleSummaryUncached(): Promise<{
  roles: string[];
  isVendedoraOnly: boolean;
  isRiderOnly: boolean;
  /** Los roles acumulables ya leídos: en una acción `cache` no recuerda, y los permisos los volvían a pedir. */
  functionRows: { org_id: string; role: string }[];
}> {
  const sb = await createServerSupabase();
  // `memberships` sin filtrar, como siempre: RLS le deja a un admin leer las
  // filas de su equipo y hoy de eso dependen cosas (las alertas de Yape). Los
  // roles acumulables, en cambio, solo los PROPIOS.
  const [data, functionRows] = await Promise.all([
    readAccess("tu rol", () => sb.from("memberships").select("role")),
    getOwnFunctionRoles(),
  ]);
  const roles = ((data as { role: string }[] | null) ?? []).map((m) => m.role);
  // Roles acumulables (0250, MOM §16): una vendedora con un rol que ve los
  // reportes del negocio (Supervisión, Administración) deja de ser «solo
  // vendedora» y entra al panel completo; lo que cada pantalla deja hacer lo
  // sigue decidiendo su permiso. Sin la tabla todavía, ningún rol.
  const functions = functionRows.map((r) => r.role);
  const isVendedoraOnly =
    roles.length > 0 &&
    roles.every((r) => r === "vendedora") &&
    !permissionsFor(roles, [], functions).has("reports.view");
  // Un motorizado no es un usuario del panel: su sitio es /reparto. El layout
  // del dashboard lo redirige, y RLS ya le impide leer nada de allí de todos
  // modos — la redirección es para que no vea una pantalla vacía y confusa.
  const isRiderOnly = roles.length > 0 && roles.every((r) => r === "motorizado");
  return { roles, isVendedoraOnly, isRiderOnly, functionRows };
}

export const getUserRoleSummary = cache(getUserRoleSummaryUncached);

/**
 * Los cierres diarios: SOLO los pedidos del bot (`tag:kapso`), sus
 * conversaciones y la primera respuesta. Desde la 0268 no son la cabecera
 * (MOM §17.4): dan el denominador de «Conversión del bot» y la vista anterior
 * cuando las ventas por origen no responden.
 */
export async function getRollups(
  storeIds: string[],
  range: DateRange,
): Promise<DailyRollupRow[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  const { data } = await sb
    .from("daily_rollups")
    .select("*")
    .in("store_id", storeIds)
    .gte("date", range.from)
    .lte("date", range.to)
    .order("date");
  return (data as DailyRollupRow[]) ?? [];
}

function rangeBounds(range: DateRange): { startIso: string; endIso: string } {
  return { startIso: `${range.from}T00:00:00Z`, endIso: `${range.to}T23:59:59Z` };
}

/** Exact local-calendar bounds for acquisition cohorts. Unlike the legacy
 * operational widgets, campaign acquisition must not move a lead between days
 * merely because UTC is five hours ahead of Lima. */
export function acquisitionRangeBounds(
  range: DateRange,
  timeZone: string,
): { startIso: string; endExclusiveIso: string } {
  return {
    startIso: localMidnightUtc(range.from, timeZone),
    endExclusiveIso: localMidnightUtc(addDays(range.to, 1), timeZone),
  };
}

/** La zona de cada tienda (`stores.timezone`), por id. */
export type StoreTimeZones = Readonly<Record<string, string | null | undefined>>;

/**
 * El periodo en el día LOCAL de una tienda, como lo cortan `daily_rollups` y
 * `ventas_por_origen`: desde su medianoche de `from` hasta el último
 * microsegundo de `to` (`endIso`, para el `lte` del drenado por cursor) o hasta
 * la medianoche siguiente (`endExclusiveIso`). Sin zona, UTC, como en la base.
 *
 * Los módulos del chatbot de Kapso cortaban sus pedidos, conversaciones y leads
 * en el día UTC (`T00:00:00Z`–`T23:59:59Z`): «Ayer» en Lima traía los pedidos
 * del bot de las 7 p. m. de anteayer y perdía los de las 7 p. m. a medianoche
 * de ayer, y el Embudo no cuadraba con «Conversión del bot» (MOM §17.4.2,
 * 31-10-2026).
 */
export function storeDayBounds(
  range: DateRange,
  timeZone: string | null | undefined,
): { startIso: string; endIso: string; endExclusiveIso: string } {
  const { startIso, endExclusiveIso } = acquisitionRangeBounds(range, timeZone || "UTC");
  // Un microsegundo antes de la medianoche siguiente: la base guarda
  // microsegundos, así que `T23:59:59Z` dejaba fuera el último segundo del día.
  const endIso = new Date(Date.parse(endExclusiveIso) - 1).toISOString().replace(/Z$/, "999Z");
  return { startIso, endIso, endExclusiveIso };
}

const PAGE_SIZE = 1000;
const MAX_ROWS = 50_000;

/**
 * Los pedidos del bot (`tag:kapso`) del periodo, en el día local de cada tienda
 * (`storeDayBounds`). Una consulta por zona horaria: las tiendas de la misma
 * zona comparten límites.
 */
export async function getOrders(
  storeIds: string[],
  range: DateRange,
  timeZones: StoreTimeZones = {},
): Promise<OrderRow[]> {
  if (!storeIds.length) return [];
  const byZone = new Map<string, string[]>();
  for (const id of new Set(storeIds)) {
    const tz = timeZones[id] || "UTC";
    byZone.set(tz, [...(byZone.get(tz) ?? []), id]);
  }
  const perZone = await Promise.all(
    [...byZone.entries()].map(([tz, ids]) => getOrdersInZone(ids, range, tz)),
  );
  if (perZone.length === 1) return perZone[0]!;
  // El orden de la base: el más reciente primero (instantes ISO de PostgREST, comparables como texto).
  return perZone.flat().sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
}

async function getOrdersInZone(
  storeIds: string[],
  range: DateRange,
  timeZone: string,
): Promise<OrderRow[]> {
  const sb = await createServerSupabase();
  const { startIso, endExclusiveIso } = storeDayBounds(range, timeZone);
  const BASE =
    "id,store_id,shopify_order_id,name,created_at,processed_at,total_amount,currency,financial_status,cancelled_at,total_refunded,customer_phone,tags,promo_applied,stock_por_validar,shipping_mode,kapso_conversation_id,line_items";
  // `discount_codes` is added by 0030; step down to the base set if the column
  // isn't there yet so the dashboard never breaks during the migration window.
  const COL_SETS = [`${BASE},discount_codes`, BASE];
  let colIdx = 0;
  const out: OrderRow[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const page = () =>
      sb
        .from("orders")
        .select(COL_SETS[colIdx]!)
        .in("store_id", storeIds)
        // Kapso orders only (tag:kapso). The webhook path can transiently write a
        // non-Kapso order before it's tagged; keep the funnel/integrity/export
        // reads in parity with the bot rollups regardless. Desde la 0268 la
        // cabecera ya no sale de aquí: cuenta todas las ventas con
        // `getOriginSales` (MOM §17.4); esto alimenta los módulos del bot.
        .contains("tags", ["kapso"])
        .gte("created_at", startIso)
        .lt("created_at", endExclusiveIso)
        .order("created_at", { ascending: false })
        .range(from, from + PAGE_SIZE - 1);
    let { data, error } = await page();
    while (error && colIdx < COL_SETS.length - 1) {
      colIdx++;
      ({ data, error } = await page());
    }
    if (error || !data?.length) break;
    // Default discount_codes to [] when the column wasn't selected (pre-0030).
    out.push(...(data as unknown as OrderRow[]).map((o) => ({ ...o, discount_codes: o.discount_codes ?? [] })));
    if (data.length < PAGE_SIZE) break;
  }
  return out;
}

/**
 * Las ventas web que llegaron por un correo (owner, 05-12-2026; MOM §17.4): la línea aparte de «Fuente de las ventas
 * del bot». Lee `pedidos_llegados_por_correo` (0367, con RLS y su índice parcial), en el día LOCAL de cada tienda como
 * `getOrders`. Null si la lectura falla o la función todavía no existe: la línea no se muestra, el resto del panel sí.
 */
export async function getEmailArrivalOrders(
  storeIds: string[],
  range: DateRange,
  timeZones: Record<string, string | null | undefined>,
): Promise<EmailArrivalRow[] | null> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  const byZone = new Map<string, string[]>();
  for (const id of new Set(storeIds)) {
    const tz = timeZones[id] || "UTC";
    byZone.set(tz, [...(byZone.get(tz) ?? []), id]);
  }
  try {
    const parts = await Promise.all(
      [...byZone.entries()].map(async ([tz, ids]) => {
        const { startIso, endExclusiveIso } = storeDayBounds(range, tz);
        const { data, error } = await sb.rpc("pedidos_llegados_por_correo", { p_tiendas: ids, p_desde: startIso, p_hasta: endExclusiveIso });
        if (error) throw new Error(error.message);
        return (data ?? []) as EmailArrivalRow[];
      }),
    );
    return parts.flat();
  } catch (error) {
    console.error("[consolidado] No se pudieron leer las ventas que llegaron por un correo:", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Las líneas de TODOS los pedidos del periodo, de cualquier canal (no solo los
 * del bot), para el panel «Productos» del Consolidado (owner, 26-10-2026: con
 * solo los del bot se subreportaban las unidades). Solo las columnas que usa
 * `topProducts`; las anuladas se descartan allí.
 *
 * TODAS O NINGUNA (31-10-2026, MOM §17.4.2). Null si alguna página falla o una
 * tienda llega al tope MAX_ROWS: el tablero vuelve entonces a los pedidos del
 * bot y lo dice. Antes una lectura fallida terminaba el bucle en silencio:
 * «Productos» decía «Sin líneas de producto en el periodo» o contaba solo las
 * páginas leídas, con la etiqueta «Todas las ventas». Y paginaba con OFFSET sin
 * desempate: los pedidos que comparten instante (24 en Kenku desde septiembre)
 * podían salir dos veces o ninguna al cruzar el borde de una página, y un pedido
 * nuevo entre dos páginas corría el resto una fila. Ahora drena por cursor,
 * `created_at DESC, id DESC`, como los leads y las conversaciones.
 */
export async function getSalesProductOrders(storeIds: string[], range: DateRange): Promise<OrderRow[] | null> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  // En el día LOCAL de cada tienda, como la cabecera (`ventas_por_origen`). Con
  // los límites en UTC, «Hoy» a las 00:45 de Lima traía las ventas de las 7 p. m.
  // a medianoche de ayer y «Productos» no cuadraba con los ingresos (31-10-2026).
  const { data: tzRows, error: tzError } = await sb.from("stores").select("id,timezone").in("id", storeIds);
  if (tzError) return null;
  const tzOf = new Map(((tzRows ?? []) as { id: string; timezone: string | null }[]).map((r) => [r.id, r.timezone]));
  // `complete` es falso si un tramo falló o se cortó antes de terminar (el tope
  // o un cursor que no se pudo armar), o si el total llegó a MAX_ROWS.
  const { rows, complete } = await drainStoresByRecency<OrderRow & { id: string }>(storeIds, "created_at", (row) => row.created_at, (storeId) => {
    const { startIso, endExclusiveIso } = acquisitionRangeBounds(range, tzOf.get(storeId) || "America/Lima");
    return {
      // Hasta un microsegundo antes de la medianoche siguiente: lo mismo que `< endExclusiveIso`.
      bounds: { startIso, endIso: microBefore(Date.parse(endExclusiveIso)) },
      page: (floor, upper, after) => {
        let q = sb
          .from("orders")
          // Los montos también: el CPA por producto reparte el neto de cada pedido (MOM §17.8).
          .select("id,store_id,created_at,cancelled_at,total_amount,total_refunded,line_items")
          .eq("store_id", storeId)
          .gte("created_at", floor)
          .lte("created_at", upper);
        if (after) q = q.or(after);
        return q.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE);
      },
    };
  });
  return complete ? rows : null;
}

/**
 * El canal de cierre de CADA pedido del periodo (MOM §17.3), por id: lo usa el
 * CPA por producto para decir por dónde llegaron los pedidos que no trajeron
 * sus campañas (MOM §17.8, owner 15-12-2026). Lee la vista `pedidos_canal`
 * (0268), la única copia de la regla; solo `id`, `canal` y el instante del
 * cursor, nunca el teléfono.
 *
 * Mismo drenado y mismos límites que `getSalesProductOrders` (el día local de
 * cada tienda), y TODAS O NINGUNA: null si una página falla o una tienda llega
 * al tope. Medido en Kenku a 30 días: 13 ms por página de 1.000, por el índice
 * `(store_id, created_at)`.
 */
export async function getOrderChannels(storeIds: string[], range: DateRange): Promise<Map<string, ClosingChannelKey> | null> {
  if (!storeIds.length) return new Map();
  const sb = await createServerSupabase();
  const { data: tzRows, error: tzError } = await sb.from("stores").select("id,timezone").in("id", storeIds);
  if (tzError) return null;
  const tzOf = new Map(((tzRows ?? []) as { id: string; timezone: string | null }[]).map((r) => [r.id, r.timezone]));
  type Row = { id: string; created_at: string | null; canal: unknown };
  const { rows, complete } = await drainStoresByRecency<Row>(storeIds, "created_at", (row) => row.created_at, (storeId) => {
    const { startIso, endExclusiveIso } = acquisitionRangeBounds(range, tzOf.get(storeId) || "America/Lima");
    return {
      bounds: { startIso, endIso: microBefore(Date.parse(endExclusiveIso)) },
      page: async (floor, upper, after) => {
        let q = sb.from("pedidos_canal").select("id,created_at,canal").eq("store_id", storeId).gte("created_at", floor).lte("created_at", upper);
        if (after) q = q.or(after);
        const res = await q.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE);
        if (res.error) console.error("[producto-cpa] pedidos_canal", res.error.code, res.error.message);
        return res;
      },
    };
  });
  if (!complete) return null;
  // Un canal que esta versión no conoce cuenta como «otros», como en `parseClosingChannels`.
  return new Map(rows.map((r) => [r.id, isChannel(r.canal) ? r.canal : "otros"]));
}

/**
 * El anuncio del lead de cada pedido, por id de pedido, SIN mirar cuándo llegó el
 * lead (MOM §17.8, owner 17-12-2026). El CPA atribuido solo cuenta los leads que
 * escribieron en el periodo (`getCampaignLeadsForDashboard`); este dato dice de
 * qué anuncio venían los demás, para que el desglose no los muestre como «lo
 * cerró una asesora» cuando los trajo un anuncio de antes. Si un pedido tiene
 * varios leads con anuncio, gana el que escribió más tarde.
 *
 * Lee `leads` por `order_id` (índice `leads_order_id_idx`), de 200 en 200, solo
 * `order_id`, `ad_id` y `first_seen_at`: nunca el teléfono. TODAS O NINGUNA:
 * null si una página falla.
 */
export async function getOrderLeadAds(
  storeIds: string[],
  orderIds: (string | null | undefined)[],
): Promise<Map<string, OrderLeadAd> | null> {
  const ids = [...new Set(orderIds.filter((id): id is string => !!id))];
  if (!storeIds.length || !ids.length) return new Map();
  const sb = await createServerSupabase();
  type Row = { order_id: string; ad_id: string; first_seen_at: string | null };
  // Como mucho 6 a la vez, como las demás lecturas por lotes del Consolidado (`mapLimit`).
  const pages = await mapLimit(chunk(ids, 200), 6, async (batch) =>
    await sb.from("leads").select("order_id,ad_id,first_seen_at").in("store_id", storeIds).in("order_id", batch).not("ad_id", "is", null),
  );
  const failed = pages.find((p) => p.error);
  if (failed?.error) {
    console.error("[producto-cpa] anuncio del lead", failed.error.code, failed.error.message);
    return null;
  }
  const best = new Map<string, Row>();
  for (const row of pages.flatMap((p) => (p.data ?? []) as Row[])) {
    if (!row.order_id || !row.ad_id) continue;
    const prev = best.get(row.order_id);
    if (!prev || (row.first_seen_at ?? "") > (prev.first_seen_at ?? "")) best.set(row.order_id, row);
  }
  // Las etiquetas de esos anuncios: el mismo `meta_ads` que el resto del panel.
  const meta = await getAdNames([...best.values()].map((r) => r.ad_id));
  return new Map([...best.entries()].map(([orderId, r]) => [orderId, { adId: r.ad_id, firstSeenAt: r.first_seen_at, ad: meta[r.ad_id] ?? null }]));
}

/**
 * Conversations started in the range, RLS-scoped. Mismo drenado que
 * getLeadsForDashboard —una consulta por tienda y cada página desde la última
 * fila de la anterior—, y por las mismas razones.
 *
 * Medido en producción (02-10-2026) con Kenku a 30 días (21.779 conversaciones):
 * con `store_id = ANY` y `OFFSET`, la página 19 tardaba 38 ms, leía 23.000
 * bloques y reordenaba el rango entero (3,6 MB) en cada una de las 22 páginas;
 * en la base Micro se iba a disco (50 bloques temporales por página). Con el
 * cursor, cualquier página: 2,9 ms y 800 bloques, leyendo el índice
 * `(store_id, started_at)` hacia atrás. Y sin repetidas ni perdidas: 1.477
 * instantes los comparten dos o más conversaciones de la misma tienda.
 */
export async function getConversations(
  storeIds: string[],
  range: DateRange,
  timeZones: StoreTimeZones = {},
): Promise<ConversationRow[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  const { rows } = await drainStoresByRecency<ConversationRow & { id: string }>(
    storeIds,
    "started_at",
    (row) => row.started_at,
    (storeId) => ({
      // El día local de la tienda, como `daily_rollups` (MOM §17.4.2).
      bounds: storeDayBounds(range, timeZones[storeId]),
      page: (floor, upper, after) => {
        let q = sb
          .from("conversations")
          .select("id,store_id,kapso_conversation_id,phone_number_id,started_at,status,message_count,last_message_at")
          .eq("store_id", storeId)
          .gte("started_at", floor)
          .lte("started_at", upper);
        if (after) q = q.or(after);
        return q.order("started_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE);
      },
    }),
  );
  return rows;
}

/**
 * El resumen de las conversaciones del periodo para el tablero (16-12-2026):
 * cuántas empezaron, cuántos mensajes suman y cuáles de `orderConversationIds`
 * (los ids de Kapso de los pedidos del bot del periodo) son conversaciones del
 * rango. Una llamada por tienda a `dashboard_conversation_summary` (0384), en
 * el día local de cada tienda como `daily_rollups`, con la RLS de quien mira.
 *
 * Antes el tablero bajaba todas las filas (~67.000 a 30 días, 21 MB) para usar
 * solo esto, y el tope de 50.000 dejaba «Conversaciones iniciadas» corto. Si la
 * función no está (sin la 0384) o falla en alguna tienda, se calcula como antes
 * con las filas.
 */
export async function getConversationSummary(
  storeIds: string[],
  range: DateRange,
  timeZones: StoreTimeZones,
  orderConversationIds: (string | null | undefined)[],
): Promise<ConversationSummary> {
  const stores = [...new Set(storeIds)];
  if (!stores.length) return { count: 0, messages: 0, matchedIds: [] };
  const ids = [...new Set(orderConversationIds.filter((id): id is string => !!id))];
  const sb = await createServerSupabase();
  const parts = await Promise.all(
    stores.map(async (storeId) => {
      const { startIso, endIso } = storeDayBounds(range, timeZones[storeId]);
      const { data, error } = await sb.rpc("dashboard_conversation_summary", {
        p_store: storeId,
        p_start: startIso,
        p_end: endIso,
        p_conv_ids: ids,
      });
      if (error || !data || typeof data !== "object") return null;
      const d = data as { count?: unknown; messages?: unknown; matched?: unknown };
      const count = Number(d.count);
      const messages = Number(d.messages);
      if (!Number.isFinite(count) || !Number.isFinite(messages) || !Array.isArray(d.matched)) return null;
      return { count, messages, matched: d.matched.filter((x): x is string => typeof x === "string") };
    }),
  );
  if (parts.some((part) => part === null)) {
    return summarizeConversations(await getConversations(stores, range, timeZones), ids);
  }
  const ok = parts as { count: number; messages: number; matched: string[] }[];
  return {
    count: ok.reduce((sum, part) => sum + part.count, 0),
    messages: ok.reduce((sum, part) => sum + part.messages, 0),
    matchedIds: [...new Set(ok.flatMap((part) => part.matched))],
  };
}

/**
 * Dónde se quedó la página anterior en el orden `instante DESC, id DESC`: la
 * última fila leída. `at` va tal como lo devolvió PostgREST (con sus
 * microsegundos) e `id` desempata las filas que comparten instante.
 */
export interface RecencyCursor {
  at: string;
  id: string;
}

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * El filtro `or` que deja solo lo que viene DESPUÉS del cursor en el orden
 * `column DESC, id DESC`: un instante anterior, o el mismo con un id menor.
 *
 * Los dos valores salen de la propia base (la última fila de la página), pero
 * `or` viaja como texto que PostgREST parsea —una coma o un paréntesis en el
 * valor cambiaría la consulta, ver lib/aliclik-track.ts—, así que se validan
 * antes de interpolarlos. Null si no tienen la forma esperada: quien pagina
 * corta ahí en lugar de mandar un filtro que no controla.
 */
export function recencyCursorFilter(column: string, cursor: RecencyCursor): string | null {
  if (!ISO_INSTANT_RE.test(cursor.at) || !UUID_RE.test(cursor.id)) return null;
  return `${column}.lt."${cursor.at}",and(${column}.eq."${cursor.at}",id.lt.${cursor.id})`;
}

/**
 * Microsegundos desde epoch. `Date` se queda en milisegundos y la base guarda
 * microsegundos: sin los tres dígitos que faltan, dos leads del mismo
 * milisegundo saldrían en otro orden que el de la base.
 */
function instantMicros(iso: string | null): number {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return Number.NEGATIVE_INFINITY;
  const fraction = /\.(\d+)/.exec(iso!)?.[1] ?? "";
  return ms * 1000 + Number(`${fraction}000000`.slice(3, 6));
}

/** Cuántos tramos de una misma tienda se piden a la vez (16-12-2026). */
const SLICE_CONCURRENCY = 4;
const DAY_MS = 86_400_000;

/** Un microsegundo antes de `ms`, con la precisión de la base. */
function microBefore(ms: number): string {
  return new Date(ms - 1).toISOString().replace(/Z$/, "999Z");
}

/**
 * Corta [startIso, endIso] en hasta `maxSlices` tramos iguales (al menos un día
 * cada uno), del más reciente al más antiguo y sin solaparse: cada tramo va
 * desde su inicio hasta un microsegundo antes del siguiente, y el más reciente
 * llega hasta `endIso`. Un rango de un día es un solo tramo con los mismos
 * límites de siempre. Pura.
 *
 * Tantos tramos como se piden a la vez (16-12-2026): con un tramo por día, 30
 * días eran 30 tramos y casi la mitad de las consultas traían una página a
 * medio llenar; el límite es cuánto mueve Supabase, no cuántas a la vez.
 */
export function recencySlices(
  startIso: string,
  endIso: string,
  maxSlices: number = SLICE_CONCURRENCY,
): { floor: string; ceil: string }[] {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [{ floor: startIso, ceil: endIso }];
  const n = Math.max(1, Math.min(Math.floor(maxSlices), Math.ceil((end - start) / DAY_MS)));
  const floorAt = (i: number) => start + Math.round((i * (end - start)) / n);
  const out: { floor: string; ceil: string }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push({
      floor: i === 0 ? startIso : new Date(floorAt(i)).toISOString(),
      ceil: i === n - 1 ? endIso : microBefore(floorAt(i + 1)),
    });
  }
  return out;
}

/**
 * Drena las tiendas en el orden de la base, `column DESC, id DESC`, siempre
 * por cursor y nunca con OFFSET (el porqué y lo medido, en
 * getLeadsForDashboard). Las tiendas se intercalan con ese mismo orden y el tope
 * MAX_ROWS se aplica a todas juntas.
 *
 * POR TRAMOS, VARIOS A LA VEZ (16-12-2026). Cada página de 1.000 filas
 * cuesta 6 ms en la base pero ~200 ms de ida y vuelta con PostgREST, y antes
 * iban una detrás de otra: a 30 días eran ~30 páginas seguidas por tienda solo
 * de leads y otras ~40 de conversaciones, 6 a 10 segundos del Consolidado
 * (medido con `[consolidado-timing]` del 03 al 09-12-2026). Ahora el rango se
 * corta en SLICE_CONCURRENCY tramos (ver recencySlices) que cada tienda pide a
 * la vez, cada uno con su propio cursor. Los tramos no se solapan y se juntan del más reciente
 * al más antiguo: salen las mismas filas, una vez y en el mismo orden. Los
 * tramos se empiezan del más reciente al más antiguo y se deja de empezar
 * nuevos cuando lo ya leído llega al tope, así que lo leído es siempre lo más
 * reciente de la tienda, como antes.
 *
 * `pageFor(storeId)` devuelve los límites del rango de esa tienda y cómo pedir
 * una página: del piso `floor` al techo `upper` (el fin del tramo, o el instante
 * del cursor) y, si hay cursor, el filtro `or` del desempate. Cada tienda tiene
 * su propia función, así que puede guardar estado propio (el juego de columnas
 * de los leads). Un error corta el tramo donde ocurrió, salvo con `strictError`,
 * que lo convierte en el error de toda la lectura.
 *
 * `complete` dice si se leyó TODO el rango: falso si algún tramo falló, si uno
 * se cortó con la página llena (el tope o un cursor que no se pudo armar), si
 * quedaron tramos sin empezar por el tope o si el total llegó a MAX_ROWS. Lo usan
 * las lecturas «todas o ninguna» (getSalesProductOrders, getOrderChannels).
 */
async function drainStoresByRecency<T extends { id: string }>(
  storeIds: string[],
  column: string,
  at: (row: T) => string | null,
  pageFor: (storeId: string) => {
    bounds: { startIso: string; endIso: string };
    page: (floor: string, upper: string, after: string | null) => PromiseLike<{ data: unknown; error: unknown }>;
  },
  opts: { strictError?: (error: unknown) => Error } = {},
): Promise<{ rows: T[]; complete: boolean }> {
  let complete = true;
  const drain = async (storeId: string): Promise<T[]> => {
    const { bounds, page } = pageFor(storeId);
    const slices = recencySlices(bounds.startIso, bounds.endIso);
    const drainSlice = async ({ floor, ceil }: { floor: string; ceil: string }): Promise<T[]> => {
      const out: T[] = [];
      let upper = ceil;
      let after: string | null = null;
      for (;;) {
        if (out.length >= MAX_ROWS) {
          complete = false;
          break;
        }
        const { data, error } = await page(floor, upper, after);
        if (error) {
          if (opts.strictError) throw opts.strictError(error);
          complete = false;
          break;
        }
        if (!Array.isArray(data)) {
          complete = false;
          break;
        }
        const rows = data as T[];
        out.push(...rows);
        if (rows.length < PAGE_SIZE) break;
        const last = rows[rows.length - 1]!;
        const lastAt = at(last);
        after = lastAt ? recencyCursorFilter(column, { at: lastAt, id: last.id }) : null;
        if (!lastAt || !after) {
          complete = false;
          break;
        }
        upper = lastAt;
      }
      return out;
    };

    const perSlice: T[][] = [];
    let next = 0;
    let read = 0;
    const worker = async () => {
      while (next < slices.length && read < MAX_ROWS) {
        const i = next++;
        const rows = await drainSlice(slices[i]!);
        perSlice[i] = rows;
        read += rows.length;
      }
    };
    await Promise.all(Array.from({ length: Math.min(SLICE_CONCURRENCY, slices.length) }, worker));
    if (next < slices.length) complete = false;

    // Del tramo más reciente al más antiguo. Una fila cuyo instante cambiara
    // mientras se leía podría salir en dos tramos; contarla dos veces inflaría
    // las métricas.
    const out: T[] = [];
    const seen = new Set<string>();
    for (const rows of perSlice) {
      for (const row of rows ?? []) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row);
      }
    }
    return out;
  };

  const perStore = await Promise.all([...new Set(storeIds)].map(drain));
  // Una tienda ya llega en el orden de la base; varias se intercalan con ese
  // mismo orden para que el tope se quede con las más recientes de todas.
  const all =
    perStore.length === 1
      ? perStore[0]!
      : perStore
          .flat()
          .sort((a, b) => instantMicros(at(b)) - instantMicros(at(a)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  if (all.length >= MAX_ROWS) complete = false;
  return { rows: all.slice(0, MAX_ROWS), complete };
}

/** Las columnas de los leads del periodo que lee el tablero (16-12-2026; ver getLeadsForDashboard). */
export const DASHBOARD_LEAD_BASE_COLUMNS = "id,store_id,phone,last_interaction_at,category,status,has_order";
export const DASHBOARD_LEAD_COLUMNS = `${DASHBOARD_LEAD_BASE_COLUMNS},source,wa_phone_number_id,cart_value,draft_order_gid,draft_order_status`;

/**
 * Leads active in the range (last_interaction within bounds), RLS-scoped and
 * paginated. Feeds the leads-derived dashboard modules (loss reasons,
 * bot-vs-advisor, conversational funnel). Only the columns the metrics need.
 *
 * UNA CONSULTA POR TIENDA Y PAGINADA POR CURSOR (02-10-2026). Antes era una sola
 * con `store_id = ANY(...)` y `OFFSET`, y las dos cosas obligaban a la base a
 * ordenar el rango ENTERO en cada página:
 *
 * - Con `= ANY`, aunque llegue una sola tienda, el planificador no da por
 *   ordenado lo que sale del índice `(store_id, last_interaction_at DESC)`: lo
 *   lee en orden y lo vuelve a ordenar. Con `eq` lo usa tal cual.
 * - Con `OFFSET`, la página 19 lee y ordena las 18.000 filas anteriores para
 *   tirarlas. Con el cursor cada página empieza donde terminó la otra.
 *
 * Medido en producción con Kenku a 30 días (18.454 leads): con `OFFSET`, la
 * página 16 tardaba 52 ms, leía 20.700 bloques y ordenaba 6 MB en memoria, a un
 * paso de los 7 MB de `work_mem` (en la base Micro se iba a disco: 178 bloques
 * temporales por página en promedio). Con el cursor, cualquier página: 4 ms y
 * 1.033 bloques, sin más orden que el desempate de las filas del mismo instante.
 *
 * El resultado es el de antes: los mismos leads, del más reciente al más
 * antiguo, con el tope MAX_ROWS aplicado a todas las tiendas juntas. Y ahora sin
 * repetidos ni perdidos: con `OFFSET` y sin desempate, los leads que comparten
 * instante —en Kenku, 9.438 de los últimos 90 días— podían salir dos veces o
 * ninguna al cruzar el borde de una página.
 */
export async function getLeadsForDashboard(
  storeIds: string[],
  range: DateRange,
  timeZones: StoreTimeZones = {},
): Promise<LeadRow[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  // SOLO LO QUE USA EL TABLERO (16-12-2026). Pedía 23 columnas (~680 bytes por
  // lead, 38 MB a 30 días) y el tablero lee 12: categoría, estado y pedido
  // (pérdidas y embudo), teléfono y número de WhatsApp (ventas por número),
  // fuente y carrito (carritos abandonados). Las campañas usan su propia cohorte
  // (getCampaignLeadsForDashboard), y `id` y `last_interaction_at` son el cursor.
  const BASE_COLS = DASHBOARD_LEAD_BASE_COLUMNS;
  // Si falta una columna (una migración sin aplicar) se baja un nivel: así una
  // migración pendiente solo quita SUS columnas.
  //
  // «Carritos abandonados» necesita el borrador y el valor del carrito
  // (`cartRecovery`): sin `draft_order_gid` solo contaba los carritos COD, sin
  // `draft_order_status` no veía el borrador completado y sin `cart_value` el
  // «Valor en riesgo» salía siempre S/ 0 (MOM §17.4.2, 31-10-2026).
  const COL_SETS = [
    DASHBOARD_LEAD_COLUMNS,
    `${BASE_COLS},source,wa_phone_number_id`,
    `${BASE_COLS},source`,
    BASE_COLS,
  ];

  const { rows } = await drainStoresByRecency<LeadRow>(storeIds, "last_interaction_at", (row) => row.last_interaction_at, (storeId) => {
    const pageQuery = (select: string, floor: string, upper: string, after: string | null) => {
      let q = sb
        .from("leads")
        .select(select)
        .eq("store_id", storeId)
        .gte("last_interaction_at", floor)
        // El cursor también acota el índice por arriba; el `or` solo resuelve
        // el desempate de las filas que comparten ese mismo instante.
        .lte("last_interaction_at", upper);
      if (after) q = q.or(after);
      return q
        .order("last_interaction_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(PAGE_SIZE);
    };
    return {
      // El día local de la tienda, como `daily_rollups` (MOM §17.4.2).
      bounds: storeDayBounds(range, timeZones[storeId]),
      page: stepDownColumns(COL_SETS, pageQuery),
    };
  });
  return rows;
}

/**
 * Pide una página con el juego de columnas más rico que exista y, si la base
 * dice que falta una columna (una migración sin aplicar), baja un nivel y
 * reintenta. Los tramos van en paralelo: cada uno recuerda el nivel con el que
 * pidió, así que un error que llega tarde nunca baja más allá del primer nivel
 * que sí funcionó.
 */
function stepDownColumns<R extends { error: unknown }>(
  colSets: readonly string[],
  pageQuery: (select: string, floor: string, upper: string, after: string | null) => PromiseLike<R>,
): (floor: string, upper: string, after: string | null) => Promise<R> {
  let colIdx = 0;
  return async (floor, upper, after) => {
    let used = colIdx;
    let res = await pageQuery(colSets[used]!, floor, upper, after);
    while (res.error && used < colSets.length - 1) {
      used = Math.max(used + 1, colIdx);
      colIdx = used;
      res = await pageQuery(colSets[used]!, floor, upper, after);
    }
    return res;
  };
}

/** Leads acquired for the first time in the selected local-calendar range.
 * This is intentionally separate from `getLeadsForDashboard`, whose
 * last-interaction cohort is correct for operational workload but incorrect for
 * advertising acquisition and conversion. */
export async function getCampaignLeadsForDashboard(
  storeId: string,
  range: DateRange,
  timeZone: string,
): Promise<LeadRow[]> {
  const sb = await createServerSupabase();
  const { startIso, endExclusiveIso } = acquisitionRangeBounds(range, timeZone);
  const BASE_COLS =
    "id,store_id,phone,wa_id,name,email,first_seen_at,last_interaction_at,kapso_conversation_id,handoff_reason,handoff_at,category,status,needs_attention,order_id,has_order";
  const COL_SETS = [
    `${BASE_COLS},source,ad_id,ad_headline,wa_phone_number_id`,
    `${BASE_COLS},source,ad_id,ad_headline`,
    BASE_COLS,
  ];
  // Por cursor y por tramos de un día, como los demás leads del tablero
  // (16-12-2026): antes eran ~20 páginas con OFFSET, una detrás de otra.
  const pageQuery = (select: string, floor: string, upper: string, after: string | null) => {
    let q = sb
      .from("leads")
      .select(select)
      .eq("store_id", storeId)
      .eq("source", "meta_ad")
      .gte("first_seen_at", floor)
      .lte("first_seen_at", upper);
    if (after) q = q.or(after);
    return q.order("first_seen_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE);
  };
  const { rows } = await drainStoresByRecency<LeadRow>(
    [storeId],
    "first_seen_at",
    (row) => row.first_seen_at,
    () => ({
      // Hasta un microsegundo antes de la medianoche siguiente: lo mismo que `< endExclusiveIso`.
      bounds: { startIso, endIso: microBefore(Date.parse(endExclusiveIso)) },
      page: stepDownColumns(COL_SETS, pageQuery),
    }),
    {
      strictError: (error) =>
        new Error(`No se pudo cargar la cohorte de adquisición Meta: ${(error as { message?: string })?.message ?? String(error)}`),
    },
  );
  return rows;
}

/** Exact orders linked from the acquisition cohort, regardless of the order's
 * creation day. This prevents a lead acquired at the end of a range from losing
 * its later, exact Shopify conversion. */
export async function getOrdersByIds(
  storeIds: string[],
  orderIds: (string | null | undefined)[],
): Promise<OrderRow[]> {
  const ids = [...new Set(orderIds.filter((id): id is string => !!id))];
  if (!storeIds.length || !ids.length) return [];
  const sb = await createServerSupabase();
  const BASE =
    "id,store_id,shopify_order_id,name,created_at,processed_at,total_amount,currency,financial_status,cancelled_at,total_refunded,customer_phone,tags,promo_applied,stock_por_validar,shipping_mode,kapso_conversation_id,line_items";
  // Los lotes van de a cuatro a la vez (16-12-2026); antes, uno detrás de otro.
  const pages = await mapLimit(chunk(ids, 250), 4, async (batch) => {
    const { data, error } = await sb
      .from("orders")
      .select(`${BASE},discount_codes`)
      .in("store_id", storeIds)
      .in("id", batch);
    if (error) {
      throw new Error(`No se pudieron cargar los pedidos atribuidos a Meta: ${error.message}`);
    }
    return ((data ?? []) as unknown as OrderRow[]).map((order) => ({
      ...order,
      discount_codes: order.discount_codes ?? [],
    }));
  });
  return pages.flat();
}

/** Normalize a lead's `source` column into an attribution bucket. Campaign/cart/
 *  browse pass through; everything else (incl. null) is organic WhatsApp. Winback
 *  is never a lead source — it's derived from coupon + template send. */
function normAttributionSource(s: string | null | undefined): AttributionSource {
  return s === "meta_ad" || s === "fb_web" || s === "web" || s === "email" || s === "cod_cart" || s === "abandoned_browse" ? s : "organic";
}

/** Split `arr` into consecutive slices of ≤`size` — the standard cure for
 *  PostgREST `.in()` lookups whose id list would otherwise blow the GET URL. */
export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Per-phone signals for order-source attribution (lib/metrics `salesAttribution`),
 * keyed off the ORDERS in the period — NOT range-bound, because an order may
 * reference a lead created, an advisor touch logged, or a winback message sent
 * before the period. RLS-scoped. Resilient: a missing `source` column (pre-0008)
 * or `winback_sends` table (pre-0030) simply yields fewer signals, never throws.
 */
export async function getAttributionInputs(
  storeIds: string[],
  orders: OrderRow[],
): Promise<AttributionInputs> {
  const sourceByPhone = new Map<string, AttributionSource>();
  const advisorTouchesByPhone = new Map<string, string[]>();
  const winbackByPhone = new Map<string, string[]>();
  const phones = [...new Set(orders.map((o) => o.customer_phone).filter((p): p is string => !!p))];
  if (!storeIds.length || !phones.length) {
    return { sourceByPhone, advisorTouchesByPhone, winbackByPhone };
  }
  const sb = await createServerSupabase();

  // 1) Leads for these phones → source bucket + id→phone (for the touch join).
  const leadIdToPhone = new Map<string, string>();
  for (const part of chunk(phones, 300)) {
    let res = await sb.from("leads").select("id,phone,source").in("store_id", storeIds).in("phone", part);
    if (res.error) {
      res = (await sb.from("leads").select("id,phone").in("store_id", storeIds).in("phone", part)) as typeof res;
    }
    for (const r of (res.data as { id: string; phone: string; source?: string | null }[]) ?? []) {
      leadIdToPhone.set(r.id, r.phone);
      sourceByPhone.set(r.phone, normAttributionSource(r.source));
    }
  }

  // 2) Advisor touches (lead_calls with a vendedora) on those leads → by phone.
  const leadIds = [...leadIdToPhone.keys()];
  for (const part of chunk(leadIds, 300)) {
    const { data } = await sb
      .from("lead_calls")
      .select("lead_id,occurred_at")
      .in("store_id", storeIds)
      .in("lead_id", part)
      .not("vendedora", "is", null);
    for (const r of (data as { lead_id: string; occurred_at: string | null }[]) ?? []) {
      const phone = leadIdToPhone.get(r.lead_id);
      if (!phone || !r.occurred_at) continue;
      (advisorTouchesByPhone.get(phone) ?? advisorTouchesByPhone.set(phone, []).get(phone)!).push(r.occurred_at);
    }
  }
  for (const arr of advisorTouchesByPhone.values()) arr.sort();

  // 3) Winback sends (successful) for these phones → by phone. Table may be absent
  //    before migration 0030; a query error just leaves this map empty.
  for (const part of chunk(phones, 300)) {
    const { data, error } = await sb
      .from("winback_sends")
      .select("phone,sent_at")
      .in("store_id", storeIds)
      .in("phone", part)
      .eq("ok", true);
    if (error) break;
    for (const r of (data as { phone: string; sent_at: string | null }[]) ?? []) {
      if (!r.sent_at) continue;
      (winbackByPhone.get(r.phone) ?? winbackByPhone.set(r.phone, []).get(r.phone)!).push(r.sent_at);
    }
  }
  for (const arr of winbackByPhone.values()) arr.sort();

  return { sourceByPhone, advisorTouchesByPhone, winbackByPhone };
}

// ── Todas las ventas, por origen (MOM §17.3 y §17.4) ─────────────────────────
//
// Tres lecturas comparten UN plan de cobertura por carga de página: desde cuándo
// cada tienda tiene todas sus ventas (lib/sales-coverage.ts). Cada tienda se
// pide en su propia ventana; Postgres clasifica con la sesión de quien mira, así
// que cada persona ve solo sus tiendas. Si la migración todavía no se aplicó,
// `sin_migracion`: la pantalla vuelve a la vista anterior con un aviso.
// Cualquier otro error se dice tal cual, nunca se convierte en ceros: un «0 %
// lo cerró una asesora» falso es lo que este cambio vino a corregir.

type ServerClient = Awaited<ReturnType<typeof createServerSupabase>>;

/** El inicio en Kapta de cada tienda, leído una sola vez por render. */
const kaptaStartsByKey = cache(async (key: string): Promise<{ starts: Map<string, string | null> } | { error: string }> => {
  const ids = key ? key.split(",") : [];
  const sb = await createServerSupabase();
  const res = await kaptaStartDays(sb, ids);
  if ("error" in res) return res;
  return { starts: new Map(ids.map((id, i) => [id, res.days[i] ?? null])) };
});

/** El plan de ventanas de estas tiendas para un periodo, o el error de leer sus inicios. */
async function windowPlanFor(storeIds: string[], range: DateRange): Promise<{ plan: WindowPlan } | { error: string }> {
  const starts = await kaptaStartsByKey([...storeIds].sort().join(","));
  if ("error" in starts) return starts;
  return { plan: planWindows(env.ordersSyncFrom(), storeIds.map((id) => ({ id, start: starts.starts.get(id) ?? null })), range) };
}

/** Llama a una función de lectura por cada ventana de tienda, en paralelo. */
async function rpcPerWindow(
  sb: ServerClient,
  fn: "canal_de_cierre" | "ventas_por_origen" | "conversion_por_fuente",
  windows: { storeId: string; from: string; to: string }[],
): Promise<{ data: unknown[] } | { missing: true } | { error: string }> {
  const results = await Promise.all(
    windows.map((w) => sb.rpc(fn, { p_store_ids: [w.storeId], p_from: w.from, p_to: w.to })),
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) {
    if (isMissingFunctionError(failed.error)) return { missing: true };
    console.error(`[consolidado] ${fn}`, failed.error.code, failed.error.message);
    return { error: failed.error.message };
  }
  return { data: results.map((r) => r.data) };
}

const emptyPlan = (): WindowPlan => ({ windows: [], later: [], excluded: [], multiStore: false });

/**
 * Canal de cierre de TODAS las ventas de las tiendas en el rango (MOM §17.3),
 * en el día local de cada tienda y desde que cada una usa Kapta.
 */
export async function getClosingChannels(storeIds: string[], range: DateRange): Promise<ClosingChannelResult> {
  if (!storeIds.length) return { status: "ok", summary: summarizeClosingChannels([]), plan: emptyPlan() };
  const planned = await windowPlanFor(storeIds, range);
  if ("error" in planned) return { status: "error", message: planned.error };
  const { plan } = planned;
  if (!plan.windows.length) return { status: "sin_cobertura", plan };
  const res = await rpcPerWindow(await createServerSupabase(), "canal_de_cierre", plan.windows);
  if ("missing" in res) return { status: "sin_migracion" };
  if ("error" in res) return { status: "error", message: res.error };
  return { status: "ok", summary: summarizeClosingChannels(res.data.flatMap(parseClosingChannels)), plan };
}

/**
 * Todas las ventas por tienda, día local y canal (MOM §17.4), y las del periodo
 * anterior SOLO si cada tienda que cuenta ahora lo contaba entero: si no, el
 * cambio contra el anterior sería falso y no se muestra. Una sola llamada por
 * tienda cubre los dos periodos cuando se puede comparar.
 */
export async function getOriginSales(storeIds: string[], range: DateRange): Promise<OriginSalesResult> {
  if (!storeIds.length) return { status: "ok", rows: [], prevRows: null, plan: emptyPlan() };
  const prevR = previousRange(range);
  const [planned, prevPlanned] = await Promise.all([windowPlanFor(storeIds, range), windowPlanFor(storeIds, prevR)]);
  if ("error" in planned) return { status: "error", message: planned.error };
  if ("error" in prevPlanned) return { status: "error", message: prevPlanned.error };
  const { plan } = planned;
  if (!plan.windows.length) return { status: "sin_cobertura", plan };
  const compare = comparablePrev(plan, prevPlanned.plan);
  const res = await rpcPerWindow(
    await createServerSupabase(),
    "ventas_por_origen",
    plan.windows.map((w) => ({ storeId: w.storeId, from: compare ? prevR.from : w.from, to: w.to })),
  );
  if ("missing" in res) return { status: "sin_migracion" };
  if ("error" in res) return { status: "error", message: res.error };
  const all = res.data.flatMap(parseOriginRows);
  return {
    status: "ok",
    rows: all.filter((r) => r.date >= range.from),
    prevRows: compare ? all.filter((r) => r.date < range.from) : null,
    plan,
  };
}

/**
 * Todas las ventas por tienda, día local y canal en un tramo, sin el periodo
 * anterior: el panel «Ticket promedio» del Consolidado lee de una vez sus
 * periodos (de ayer al tercer mes atrás) y los suma en lib/ticket-history.ts.
 */
export async function getOriginRows(
  storeIds: string[],
  range: DateRange,
): Promise<{ status: "ok"; rows: OriginDayRow[]; plan: WindowPlan } | Exclude<OriginSalesResult, { status: "ok" }>> {
  if (!storeIds.length) return { status: "ok", rows: [], plan: emptyPlan() };
  const planned = await windowPlanFor(storeIds, range);
  if ("error" in planned) return { status: "error", message: planned.error };
  const { plan } = planned;
  if (!plan.windows.length) return { status: "sin_cobertura", plan };
  const res = await rpcPerWindow(await createServerSupabase(), "ventas_por_origen", plan.windows);
  if ("missing" in res) return { status: "sin_migracion" };
  if ("error" in res) return { status: "error", message: res.error };
  return { status: "ok", rows: res.data.flatMap(parseOriginRows), plan };
}

/**
 * Conversión de cada fuente de leads (MOM §17.4): cohorte de los leads nacidos
 * en el periodo, con 7 días de vida, que compraron en sus primeros 7 días por
 * cualquier canal; y el % de cierre de las asesoras como en Productividad. Es
 * una cohorte: no se compara contra el periodo anterior (MOM §17.1).
 */
export async function getSourceConversion(storeIds: string[], range: DateRange): Promise<SourceConversionResult> {
  if (!storeIds.length) {
    return { status: "ok", summary: summarizeSourceConversion({ sources: [], closes: [], advisors: [] }), plan: emptyPlan() };
  }
  const planned = await windowPlanFor(storeIds, range);
  if ("error" in planned) return { status: "error", message: planned.error };
  const { plan } = planned;
  if (!plan.windows.length) return { status: "sin_cobertura", plan };
  const res = await rpcPerWindow(await createServerSupabase(), "conversion_por_fuente", plan.windows);
  if ("missing" in res) return { status: "sin_migracion" };
  if ("error" in res) return { status: "error", message: res.error };
  const parsed = res.data.map(parseSourceConversion);
  return {
    status: "ok",
    summary: summarizeSourceConversion({
      sources: parsed.flatMap((p) => p.sources),
      closes: parsed.flatMap((p) => p.closes),
      advisors: parsed.flatMap((p) => p.advisors),
    }),
    plan,
  };
}

/**
 * El día local en que cada tienda empezó a usar Kapta: su primera fila de
 * `order_sales` o, si todavía no tiene ninguna, su primer lead; null si no tiene
 * ninguno de los dos. La de `order_sales` va por su índice (store_id,
 * occurred_at) con `limit 1`; la de leads no tiene índice por `created_at`
 * (los de la 0268 son por `first_seen_at` y por `created_at` solo sin él) y
 * recorre los leads de la tienda, pero solo corre mientras la tienda no
 * registró ninguna venta.
 * Cualquier lectura que falle es un error, no un «no tiene».
 */
async function kaptaStartDays(
  sb: ServerClient,
  storeIds: string[],
): Promise<{ days: (string | null)[] } | { error: string }> {
  const first = async (table: "order_sales" | "leads", column: "occurred_at" | "created_at", storeId: string) => {
    const { data, error } = await sb.from(table).select(column).eq("store_id", storeId).order(column, { ascending: true }).limit(1).maybeSingle();
    if (error) throw new Error(`${table}: ${error.message}`);
    return ((data as Record<string, string> | null)?.[column] ?? null) as string | null;
  };
  try {
    const [stores, firsts] = await Promise.all([
      sb.from("stores").select("id, timezone").in("id", storeIds),
      Promise.all(storeIds.map(async (id) => (await first("order_sales", "occurred_at", id)) ?? (await first("leads", "created_at", id)))),
    ]);
    if (stores.error) throw new Error(`stores: ${stores.error.message}`);
    const tz = new Map(((stores.data ?? []) as { id: string; timezone: string | null }[]).map((s) => [s.id, s.timezone || "UTC"]));
    return {
      days: storeIds.map((id, i) => {
        const iso = firsts[i];
        return iso ? tzParts(iso, tz.get(id) ?? "UTC").date : null;
      }),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[consolidado] inicio de la tienda en Kapta", message);
    return { error: `no se pudo leer desde cuándo usa Kapta cada tienda (${message})` };
  }
}

/**
 * Total Meta ad spend for a store over the range (the cost side of ROAS on the
 * "Meta Ads" attribution row). Loads the store's decrypted token + ad accounts
 * and calls the Graph API best-effort. Returns null when the store hasn't
 * connected Meta or the API can't be reached — the UI then shows "—". Uses the
 * admin client to decrypt the token (the caller has already verified the user
 * may access this store), and never throws.
 */
export async function getMetaSpend(storeId: string, range: DateRange): Promise<number | null> {
  try {
    const admin = createAdminSupabase();
    const { data } = await admin
      .from("stores")
      .select("meta_access_token_enc, meta_ad_accounts, meta_ad_account_id, meta_ad_account_name")
      .eq("id", storeId)
      .maybeSingle();
    if (!data) return null;
    const token = decryptOrNull((data as { meta_access_token_enc: string | null }).meta_access_token_enc);
    if (!token) return null;
    const accounts = normalizeMetaAdAccounts(
      (data as { meta_ad_accounts: unknown }).meta_ad_accounts,
      (data as { meta_ad_account_id?: string | null }).meta_ad_account_id,
      (data as { meta_ad_account_name?: string | null }).meta_ad_account_name,
    );
    if (!accounts.length) return null;
    return await fetchMetaSpend(token, accounts.map((a) => a.id), range);
  } catch {
    return null;
  }
}

/** Historical Meta totals by ad. The database aggregates the daily rows and
 * preserves their RLS. Query failures are explicit: a marketing report must
 * never turn a technical error into a misleading zero-spend result. */
/**
 * Los anuncios con fatiga de estas tiendas (MOM §17.8, owner 14-12-2026): los últimos 3 días completos contra los 7
 * anteriores, en el día local de cada tienda. Best-effort: si no se puede leer, mapa vacío (la fatiga es un aviso).
 */
export async function getAdFatigue(stores: readonly { id: string; timezone: string }[], nowIso = new Date().toISOString()): Promise<Map<string, AdFatigue>> {
  const out = new Map<string, AdFatigue>();
  if (!stores.length) return out;
  const sb = await createServerSupabase();
  // Cada tienda por su lado y a la vez: Kenku sola son ~8 páginas (16-12-2026).
  await Promise.all(stores.map(async (store) => {
    const today = tzParts(nowIso, store.timezone || "America/Lima").date;
    const { rows, error } = await readAllPages<{ ad_id: string | null; date: string; impressions: number | null; reach: number | null; inline_link_clicks: number | null }>(
      (from, to) =>
        sb
          .from("meta_ad_insights_daily")
          .select("ad_id,date,impressions,reach,inline_link_clicks")
          .eq("store_id", store.id)
          .gte("date", fatigueFrom(today))
          .lt("date", today)
          .order("date")
          .order("ad_id")
          .range(from, to),
    );
    if (error) return;
    const insights: AdDailyInsight[] = rows
      .filter((r) => r.ad_id)
      .map((r) => ({ adId: r.ad_id!, date: String(r.date).slice(0, 10), impressions: Number(r.impressions) || 0, reach: Number(r.reach) || 0, linkClicks: Number(r.inline_link_clicks) || 0 }));
    for (const [adId, f] of adFatigue(insights, today)) out.set(adId, f);
  }));
  return out;
}

export async function getMetaAdPerformance(
  storeId: string,
  range: DateRange,
): Promise<import("@/lib/types").MetaAdPerformance[]> {
  const sb = await createServerSupabase();
  const { data, error } = await sb.rpc("meta_ad_performance", {
    p_store_id: storeId,
    p_from: range.from,
    p_to: range.to,
  });
  if (error) {
    throw new Error(`No se pudo cargar el histórico de Meta: ${error.message}`);
  }
  if (!Array.isArray(data)) {
    throw new Error("El histórico de Meta devolvió una respuesta inválida.");
  }
  const finite = (value: unknown) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return (data as Array<Record<string, unknown>>)
    .filter((row) => typeof row.ad_id === "string" && row.ad_id)
    .map((row) => ({
      storeId,
      adId: String(row.ad_id),
      accountId: typeof row.account_id === "string" ? row.account_id : null,
      currency: typeof row.currency === "string" ? row.currency.toUpperCase() : null,
      metaConversations: Math.trunc(finite(row.meta_conversations)),
      spend: finite(row.spend),
      impressions: Math.trunc(finite(row.impressions)),
      reach: Math.trunc(finite(row.reach)),
      clicks: Math.trunc(finite(row.clicks)),
      inlineLinkClicks: Math.trunc(finite(row.inline_link_clicks)),
      activeDays: Math.trunc(finite(row.active_days)),
      firstDate: typeof row.first_date === "string" ? row.first_date : null,
      lastDate: typeof row.last_date === "string" ? row.last_date : null,
      syncedAt: typeof row.synced_at === "string" ? row.synced_at : null,
    }));
}

/**
 * Lo que necesita el CPA del periodo (MOM §17.7): la última sincronización de
 * Meta de cada tienda y su gasto en los días que ya están completos, dentro de
 * la ventana de ventas de la tienda (§17.4).
 *
 * El caso común —un periodo que termina hoy— corta el gasto en el día anterior
 * a la última sincronización, así que pide el histórico de esos días aparte y
 * en paralelo con el resto del tablero. Si el periodo ya terminó, reusa lo que
 * el tablero cargó (`periodPerformance`, el mismo rango). Solo una tienda que
 * cuenta desde un día posterior al inicio del periodo hace una lectura más,
 * después de saber su ventana. Bajo RLS: cada quien ve solo sus tiendas.
 */
export async function getPeriodCpaInputs(
  stores: readonly { id: string; currency: string; timezone: string }[],
  range: DateRange,
  periodPerformance: Promise<import("@/lib/types").MetaAdPerformance[]>,
  origin: Promise<OriginSalesResult>,
): Promise<PeriodCpaInputs> {
  // Quien llama la espera después; si falla antes, que no quede un rechazo suelto.
  periodPerformance.catch(() => undefined);
  if (!stores.length) return { status: "ok", inputs: [] };
  const sb = await createServerSupabase();
  const { data, error } = await sb
    .from("sync_state")
    .select("store_id, status, last_run_at, error")
    .in("store_id", stores.map((s) => s.id))
    .eq("source", "meta_insights");
  if (error) return { status: "error", message: `no se pudo leer la sincronización de Meta (${error.message})` };
  const sync = new Map<string, MetaSyncState>(
    ((data ?? []) as { store_id: string; status: string | null; last_run_at: string | null; error: string | null }[]).map((r) => [
      r.store_id,
      { storeId: r.store_id, lastRunAt: r.last_run_at, status: r.status, error: r.error },
    ]),
  );
  const tzOf = new Map(stores.map((s) => [s.id, s.timezone || "America/Lima"]));
  const through = (storeId: string): string | null => {
    const s = sync.get(storeId);
    return s?.lastRunAt && s.status !== "error" ? lastCompleteSpendDay(s.lastRunAt, tzOf.get(storeId)!) : null;
  };
  const spendFor = (storeId: string, w: { from: string; to: string }) =>
    w.from === range.from && w.to === range.to
      ? periodPerformance.then((rows) => rows.filter((r) => r.storeId === storeId))
      : getMetaAdPerformance(storeId, w);

  // La ventana usual empieza con el periodo: se pide ya, sin esperar a las ventas.
  const early = new Map<string, { window: { from: string; to: string }; rows: Promise<import("@/lib/types").MetaAdPerformance[]> }>();
  for (const store of stores) {
    const w = cpaWindow(range, through(store.id));
    if (!w) continue;
    const rows = spendFor(store.id, w);
    rows.catch(() => undefined); // se espera abajo; si las ventas fallan antes, que no quede un rechazo suelto
    early.set(store.id, { window: w, rows });
  }

  const sales = await origin;
  if (sales.status !== "ok") return { status: "sin_ventas" };
  try {
    const currencyOf = new Map(stores.map((s) => [s.id, s.currency]));
    const inputs = await Promise.all(
      sales.plan.windows
        .filter((w) => currencyOf.has(w.storeId))
        .map(async (w): Promise<CpaStoreInput> => {
          const s = sync.get(w.storeId) ?? null;
          const window = s ? cpaWindow({ from: w.from, to: w.to }, through(w.storeId)) : null;
          const pre = early.get(w.storeId);
          const rows = window
            ? pre && pre.window.from === window.from && pre.window.to === window.to
              ? await pre.rows
              : await spendFor(w.storeId, window)
            : [];
          return {
            storeId: w.storeId,
            currency: currencyOf.get(w.storeId)!,
            sync: s,
            sales: { from: w.from, to: w.to },
            window,
            spend: rows.map((r) => ({ adId: r.adId, currency: r.currency, spend: r.spend })),
          };
        }),
    );
    return { status: "ok", inputs };
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * El producto que una persona confirmó para cada campaña de Meta (0370, MOM
 * §17.8), bajo RLS. Sin la migración no rompe el tablero: el CPA por producto
 * cuenta solo el producto puesto en cada anuncio y lo dice.
 */
export async function getCampaignProducts(storeIds: string[]): Promise<import("@/lib/producto-cpa").CampaignProductsRead> {
  if (!storeIds.length) return { status: "ok", rows: [] };
  const sb = await createServerSupabase();
  const { data, error } = await sb
    .from("meta_campaign_products")
    .select("store_id,campaign_id,product_name,skus,confirmed_at")
    .in("store_id", storeIds)
    .limit(5000);
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205" || /meta_campaign_products/.test(error.message ?? "")) {
      return { status: "sin_migracion" };
    }
    return { status: "error", message: `no se pudo leer el producto de las campañas (${error.message})` };
  }
  return {
    status: "ok",
    rows: ((data ?? []) as { store_id: string; campaign_id: string; product_name: string; skus: string[] | null; confirmed_at: string | null }[]).map(
      (r) => ({
        storeId: r.store_id,
        campaignId: r.campaign_id,
        productName: r.product_name,
        skus: r.skus ?? [],
        confirmedAt: r.confirmed_at,
      }),
    ),
  };
}

/**
 * Resolve Meta `ad_id`s → attribution (real ad / adset / campaign names,
 * objective, status, owning account) from the `meta_ads` lookup. Large sets are
 * chunked because the historical report can include thousands of active ads.
 */
export async function getAdNames(
  adIds: (string | null | undefined)[],
): Promise<Record<string, AdMeta>> {
  const ids = [...new Set(adIds.filter((x): x is string => !!x))];
  if (!ids.length) return {};
  // The `meta_ads` label table is not readable under RLS (migration 0034). The
  // ad_ids passed in already come from the caller's own RLS-scoped leads, so
  // resolving their labels via the service-role client leaks nothing: you can
  // only look up ads your own leads reference.
  const admin = createAdminSupabase();
  const batches = await Promise.all(chunk(ids, 300).map(async (idBatch) => {
    const richResult = await admin
      .from("meta_ads")
      .select(
        "ad_id,account_id,campaign_id,campaign_name,objective,adset_id,adset_name,ad_name,status,fetched_at,promoted_product_name,promoted_skus,promoted_product_updated_at",
      )
      .in("ad_id", idBatch);
    let data = richResult.data as Array<Record<string, unknown>> | null;
    let error = richResult.error;
    if (error) {
      const fallback = await admin
        .from("meta_ads")
        .select("ad_id,account_id,campaign_id,campaign_name,objective,adset_id,adset_name,ad_name,status,fetched_at")
        .in("ad_id", idBatch);
      data = fallback.data as Array<Record<string, unknown>> | null;
      error = fallback.error;
    }
    return error || !data ? [] : data;
  }));
  const rows = batches.flat();
  const out: Record<string, AdMeta> = {};
  for (const r of rows) {
    const adId = typeof r.ad_id === "string" ? r.ad_id : null;
    if (!adId) continue;
    out[adId] = {
      accountId: typeof r.account_id === "string" ? r.account_id : null,
      campaignId: typeof r.campaign_id === "string" ? r.campaign_id : null,
      campaignName: typeof r.campaign_name === "string" ? r.campaign_name : null,
      objective: typeof r.objective === "string" ? r.objective : null,
      adsetId: typeof r.adset_id === "string" ? r.adset_id : null,
      adsetName: typeof r.adset_name === "string" ? r.adset_name : null,
      adName: typeof r.ad_name === "string" ? r.ad_name : null,
      status: typeof r.status === "string" ? r.status : null,
      fetchedAt: typeof r.fetched_at === "string" ? r.fetched_at : null,
      promotedProductName: typeof r.promoted_product_name === "string" ? r.promoted_product_name : null,
      promotedSkus: Array.isArray(r.promoted_skus) ? (r.promoted_skus as unknown as string[]) : [],
      promotedProductUpdatedAt: typeof r.promoted_product_updated_at === "string" ? r.promoted_product_updated_at : null,
    };
  }
  return out;
}

/**
 * Los pedidos del carrito COD de la web, con los UTM que dicen qué anuncio los
 * trajo.
 *
 * Son los que «Rendimiento por anuncio» no veía: nacen en Shopify sin
 * conversación de WhatsApp, así que no tienen lead y el panel —que se construye
 * recorriendo leads— no llegaba a ellos. 591 pedidos y S/93.588 en 30 días. El
 * porqué y las reglas de emparejamiento están en `lib/cod-cart-attribution.ts`.
 *
 * Lee `utm_meta`, la columna generada de la 0156, y NO `raw`: la consulta
 * equivalente sobre `raw` tardaba 2,9 s por carga descomprimiendo el jsonb de
 * los 7.554 pedidos del rango para devolver 591.
 *
 * `utm_meta` no existe hasta que se aplica la 0156, y desplegar no aplica
 * migraciones (DEPLOY.md). Mientras tanto devuelve vacío: el panel vuelve a
 * enseñar solo lo de WhatsApp, que es lo que enseñaba antes, en vez de romperse.
 */
export async function getWebAdOrders(
  storeIds: string[],
  range: DateRange,
): Promise<WebAdOrder[]> {
  if (!storeIds.length) return [];
  const sb = await createServerSupabase();
  // En el día LOCAL de cada tienda, como la cohorte de leads de anuncios
  // (`getCampaignLeadsForDashboard`) y la cabecera (`ventas_por_origen`). Con
  // los límites en UTC, «Ayer» (30-10) en Lima traía los pedidos web de las
  // 7 p. m. a medianoche del 29 y perdía los del 30 a esa hora: Aurela, 14
  // pedidos web en vez de 19 (MOM §17.4.3, 31-10-2026).
  const { data: tzRows } = await sb.from("stores").select("id,timezone").in("id", storeIds);
  const tzOf = new Map(((tzRows ?? []) as { id: string; timezone: string | null }[]).map((r) => [r.id, r.timezone]));
  type Atributo = { name?: string | null; value?: string | null };
  const perStore = await Promise.all(
    storeIds.map(async (storeId) => {
      const { startIso, endExclusiveIso } = acquisitionRangeBounds(range, tzOf.get(storeId) || "America/Lima");
      const rows: WebAdOrder[] = [];
      for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
        const { data, error } = await sb
          .from("orders")
          .select(
            "id,store_id,shopify_order_id,name,created_at,total_amount,total_refunded,cancelled_at,currency,line_items,utm_meta",
          )
          .eq("store_id", storeId)
          // Sin filtro por etiqueta `kapso`. En Shopify ninguno la llevaba
          // (medido: 0 de 591); en WooCommerce el pedido del bot que nace de un
          // clic en un anuncio de WhatsApp sí trae `utm_id` (MOM §17.4.3).
          .not("utm_meta", "is", null)
          .gte("created_at", startIso)
          .lt("created_at", endExclusiveIso)
          .order("created_at", { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (error || !data?.length) break;
        for (const row of data as unknown as Array<OrderRow & { utm_meta: Atributo[] | null }>) {
          // Por NOMBRE y no por posición: Shopify guarda los atributos en el orden
          // que le da la gana y cambia de un pedido a otro.
          const utm = new Map((row.utm_meta ?? []).map((a) => [a.name ?? "", a.value ?? null]));
          rows.push({
            order: { ...row, tags: [], discount_codes: [] } as OrderRow,
            utm: {
              utmId: utm.get("utm_id") ?? null,
              utmSource: utm.get("utm_source") ?? null,
              utmMedium: utm.get("utm_medium") ?? null,
              utmCampaign: utm.get("utm_campaign") ?? null,
              utmContent: utm.get("utm_content") ?? null,
              utmTerm: utm.get("utm_term") ?? null,
            },
          });
        }
        if (data.length < PAGE_SIZE) break;
      }
      return rows;
    }),
  );
  return perStore.flat();
}

/**
 * Los anuncios de Meta de las campañas que citan esos pedidos, para emparejar.
 *
 * Trae la CAMPAÑA ENTERA y no solo los ids sueltos porque la mayoría de las
 * plantillas de URL mandan el NOMBRE del anuncio en vez de su id (medido: solo
 * 162 de 592 pedidos traen un `ad_id`), y el nombre solo se puede resolver
 * comparándolo contra los anuncios de su campaña.
 *
 * `meta_ads` no es legible bajo RLS (migración 0034), así que va por el cliente
 * de servicio. Los ids de campaña salen de los pedidos del propio llamante, ya
 * filtrados por RLS: solo se pueden mirar las campañas que citan tus pedidos.
 */
export async function getMetaAdCatalog(webOrders: WebAdOrder[]): Promise<AnuncioMeta[]> {
  const campaignIds = [...new Set(webOrders.map((w) => w.utm.utmId).filter((id): id is string => !!id))];
  // Y los ids sueltos que citan los UTM, para el anuncio cuya campaña no esté
  // sincronizada: sin esto se perdería la única señal que no se puede confundir.
  const adIds = [...new Set(webOrders.flatMap((w) => idsEnUtm(w.utm)))];
  if (!campaignIds.length && !adIds.length) return [];
  const admin = createAdminSupabase();
  const porColumna = async (columna: "campaign_id" | "ad_id", ids: string[]) => {
    const batches = await Promise.all(
      chunk(ids, 200).map(async (batch) => {
        const { data, error } = await admin
          .from("meta_ads")
          .select("ad_id,adset_id,campaign_id,ad_name")
          .in(columna, batch);
        return error || !data ? [] : (data as Array<Record<string, string | null>>);
      }),
    );
    return batches.flat();
  };
  const [porCampana, porAnuncio] = await Promise.all([
    porColumna("campaign_id", campaignIds),
    porColumna("ad_id", adIds),
  ]);
  const unicos = new Map<string, AnuncioMeta>();
  for (const row of [...porCampana, ...porAnuncio]) {
    if (!row.ad_id || unicos.has(row.ad_id)) continue;
    unicos.set(row.ad_id, {
      adId: row.ad_id,
      adsetId: row.adset_id ?? null,
      campaignId: row.campaign_id ?? null,
      adName: row.ad_name ?? null,
    });
  }
  return [...unicos.values()];
}

/** Latest courier state for the exact orders attributed to Meta leads. */
export async function getCampaignDeliveryOutcomes(
  orderIds: (string | null | undefined)[],
): Promise<import("@/lib/types").CampaignDeliveryOutcome[]> {
  const ids = [...new Set(orderIds.filter((id): id is string => !!id))];
  if (!ids.length) return [];
  const sb = await createServerSupabase();
  const latest = new Map<string, import("@/lib/types").CampaignDeliveryOutcome>();
  // Los lotes van de a cuatro a la vez (16-12-2026). Cada pedido cae en un solo
  // lote, así que juntarlos en su orden da lo mismo que leerlos uno tras otro.
  const pages = await mapLimit(chunk(ids, 500), 4, async (batch) => {
    const { data, error } = await sb
      .from("shipments")
      .select("order_id,delivery_status,status_category,created_at")
      .in("order_id", batch)
      .order("created_at", { ascending: false });
    return error ? [] : ((data ?? []) as Array<Record<string, string | null>>);
  });
  for (const page of pages) {
    for (const row of page) {
      if (!row.order_id || latest.has(row.order_id)) continue;
      latest.set(row.order_id, {
        orderId: row.order_id,
        deliveryStatus: row.delivery_status ?? null,
        statusCategory: row.status_category ?? null,
        createdAt: row.created_at ?? null,
      });
    }
  }
  return [...latest.values()];
}

/** Friendly labels for WhatsApp business phone numbers referenced by visible leads. */
export async function getWaNumbers(
  phoneNumberIds: (string | null | undefined)[],
): Promise<Record<string, WaNumber>> {
  const ids = [...new Set(phoneNumberIds.filter((x): x is string => !!x))];
  if (!ids.length) return {};
  // `whatsapp_numbers` is not readable under RLS (migration 0034); resolve the
  // labels via the service-role client. The ids come from the caller's own
  // RLS-scoped leads/conversations, so this exposes nothing cross-tenant.
  const admin = createAdminSupabase();
  const { data, error } = await admin
    .from("whatsapp_numbers")
    .select("phone_number_id,name,display_phone,kind")
    .in("phone_number_id", ids);
  if (error || !data) return {};
  const out: Record<string, WaNumber> = {};
  for (const r of data as Record<string, string | null>[]) {
    if (!r.phone_number_id) continue;
    out[r.phone_number_id] = {
      phoneNumberId: r.phone_number_id,
      name: r.name ?? null,
      displayPhone: r.display_phone ?? null,
      kind: r.kind ?? null,
    };
  }
  return out;
}

/** Most recent ops snapshot per store (best-effort operational family). */
export async function getLatestOps(
  storeIds: string[],
): Promise<Record<string, unknown>> {
  if (!storeIds.length) return {};
  const sb = await createServerSupabase();
  const out: Record<string, unknown> = {};
  // One small query per store keeps it simple and RLS-safe.
  await Promise.all(
    storeIds.map(async (id) => {
      const { data } = await sb
        .from("ops_snapshots")
        .select("payload,captured_at")
        .eq("store_id", id)
        .order("captured_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) out[id] = data.payload;
    }),
  );
  return out;
}
