import { createServerSupabase } from "@/lib/db";
import {
  buildMomOwnerSummary,
  momOwnerPeriodsWith,
  type MomOwnerEventFact,
  type MomOwnerManifestFact,
  type MomOwnerOrderFact,
  type MomOwnerPaymentFact,
  type MomOwnerShipmentFact,
  type MomOwnerSummary,
} from "@/lib/mom-owner-summary";
import { CONFIRMATION_SIGNAL_KINDS } from "@/lib/order-confirmation";
import { mapLimit } from "@/lib/map-limit";

const PAGE_SIZE = 1_000;
/** Páginas o lotes que se piden a la vez por lectura (16-12-2026). */
const CONCURRENCY = 4;

type PageResult<T> = {
  data: T[] | null;
  error: { message: string } | null;
};

/**
 * Lee todas las páginas de una consulta. La primera va sola; si llega llena,
 * las siguientes se piden de a CONCURRENCY a la vez (16-12-2026: «por cerrar»
 * son ~29.000 pedidos, 30 páginas que iban una detrás de otra y hacían tardar
 * «Operación» 6 a 8 s). Cada consulta ordena por una columna única al final, así
 * que las páginas no se pisan ni dejan huecos aunque se pidan a la vez.
 */
export async function readPages<T>(
  table: string,
  load: (from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<T[]> {
  const take = (page: PageResult<T>): T[] => {
    if (page.error) throw new Error(`${table}: ${page.error.message}`);
    return page.data ?? [];
  };
  const first = take(await load(0, PAGE_SIZE - 1));
  const rows: T[] = [...first];
  if (first.length < PAGE_SIZE) return rows;
  for (let base = PAGE_SIZE; ; base += PAGE_SIZE * CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, k) => load(base + k * PAGE_SIZE, base + (k + 1) * PAGE_SIZE - 1)),
    );
    for (const page of batch) {
      const data = take(page);
      rows.push(...data);
      if (data.length < PAGE_SIZE) return rows;
    }
  }
}

function asNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function limaTodayKey(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

interface RawOrder {
  order_id: string;
  order_created_at: string | null;
  coverage: string | null;
  order_total: number | string | null;
  macro_stage: string | null;
  macro_substage: string | null;
  macro_reasons: string[] | null;
  payment_state: string | null;
  delivered_at: string | null;
  delivered_courier: string | null;
  last_movement_at: string | null;
  general_status: string | null;
  status_since: string | null;
  current_courier: string | null;
  last_courier: string | null;
  dispatched_with: string[] | null;
}

// Las cinco últimas sirven a «Liquidación vencida» cuando la entrega se
// registró a mano y no dejó `delivered_at` ni `delivered_courier`
// (`settlementDeliveredAt` y `settlementCourier`, lib/mom-owner-summary.ts).
const ORDER_COLUMNS =
  "order_id,order_created_at,coverage,order_total,macro_stage,macro_substage," +
  "macro_reasons,payment_state,delivered_at,delivered_courier,last_movement_at," +
  "general_status,status_since,current_courier,last_courier,dispatched_with";

interface RawShipment {
  id: string;
  order_id: string | null;
  courier: string | null;
  dispatched_at: string | null;
  delivery_status: string | null;
  created_at: string | null;
  ready_at: string | null;
  custody_transferred_at: string | null;
}

const SHIPMENT_COLUMNS =
  "id,order_id,courier,dispatched_at,delivery_status,created_at,ready_at,custody_transferred_at";

/**
 * Las salidas cuya creación, despacho o «listo despacho» cae en la ventana: las
 * tres fechas que pueden ser «el despacho» según el courier (ver
 * dispatchSignalAt). Antes eran tres lecturas y una salida que caía en dos
 * llegaba dos veces; ahora es una sola con `or` (16-12-2026: un tercio de los
 * datos; las salidas de Kenku y Aurela son ~37.000 en total).
 */
function readShipments(
  sb: Awaited<ReturnType<typeof createServerSupabase>>,
  storeIds: string[],
  fromIso: string,
  toIso: string,
): Promise<RawShipment[]> {
  // Las fechas van entre comillas, como en el cursor de lib/access.ts: el `or`
  // viaja como texto que PostgREST parsea.
  const window = (column: string) => `and(${column}.gte."${fromIso}",${column}.lt."${toIso}")`;
  return readPages<RawShipment>("shipments", (from, to) =>
    sb
      .from("shipments")
      .select(SHIPMENT_COLUMNS)
      .in("store_id", storeIds)
      .or([window("created_at"), window("dispatched_at"), window("ready_at")].join(","))
      .order("id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<PageResult<RawShipment>>,
  );
}

function orderFact(row: RawOrder): MomOwnerOrderFact {
  return {
    orderId: row.order_id,
    createdAt: row.order_created_at,
    coverage: row.coverage,
    orderTotal: asNumber(row.order_total),
    stage: row.macro_stage,
    substage: row.macro_substage,
    reasons: row.macro_reasons ?? [],
    paymentState: row.payment_state,
    deliveredAt: row.delivered_at,
    deliveredCourier: row.delivered_courier,
    lastMovementAt: row.last_movement_at,
    generalStatus: row.general_status,
    statusSince: row.status_since,
    currentCourier: row.current_courier,
    lastCourier: row.last_courier,
    dispatchedWith: row.dispatched_with,
  };
}

async function readOrdersByIds(orderIds: string[]): Promise<RawOrder[]> {
  const sb = await createServerSupabase();
  const batches: string[][] = [];
  for (let start = 0; start < orderIds.length; start += 200) batches.push(orderIds.slice(start, start + 200));
  // Los lotes de a CONCURRENCY a la vez (16-12-2026); antes, uno detrás de otro.
  const pages = await mapLimit(batches, CONCURRENCY, async (batch) => {
    const { data, error } = await sb.from("order_master").select(ORDER_COLUMNS).in("order_id", batch);
    if (error) throw new Error(`order_master: ${error.message}`);
    return (data ?? []) as unknown as RawOrder[];
  });
  return pages.flat();
}

export async function getMomOwnerSummary(
  storeIds: string[],
  orgIds: string[],
  options: { now?: Date; month?: string | null } = {},
): Promise<MomOwnerSummary> {
  const now = options.now ?? new Date();
  const today = limaTodayKey(now);
  const periods = momOwnerPeriodsWith(today, options.month);
  const earliest = periods.find((period) => period.key === "previous_month")!.startIso;
  const currentEnd = periods.find((period) => period.key === "month")!.endIso;
  // El mes de «Otro mes…» se lee aparte: entre él y el mes anterior puede haber
  // un año de pedidos que ningún indicador mira.
  const chosen = periods.find((period) => period.key === "chosen_month");
  // Los pedidos, solo los creados en él; sus salidas y confirmaciones, hasta un
  // mes después: el pedido del 31 que salió el 2 sigue siendo de ese mes.
  const windows: Array<[string, string]> = [[earliest, currentEnd]];
  const factWindows: Array<[string, string]> = [[earliest, currentEnd]];
  if (chosen) {
    windows.push([chosen.startIso, chosen.endIso]);
    const tail = new Date(Date.parse(chosen.endIso) + 31 * 86_400_000).toISOString();
    factWindows.push([chosen.startIso, tail < earliest ? tail : earliest]);
  }
  const staleCutoff = new Date(`${today}T05:00:00.000Z`);
  staleCutoff.setUTCDate(staleCutoff.getUTCDate() - 60);
  const staleIso = staleCutoff.toISOString();
  const sb = await createServerSupabase();
  const perWindow = <T,>(
    read: (fromIso: string, toIso: string) => Promise<T[]>,
    list: Array<[string, string]> = windows,
  ): Promise<T[]> => Promise.all(list.map(([fromIso, toIso]) => read(fromIso, toIso))).then((parts) => parts.flat());

  // «Por cerrar» se lee entero y aparte (closingRows). Las demás lecturas de
  // pedidos lo dejan fuera: de los ~14.000 quietos, 13.999 eran «por cerrar», y
  // del mes, 8.183 (16-12-2026). Todas se juntan por pedido más abajo, así que el
  // conjunto es el mismo con un tercio menos de datos.
  const notClosingNorDone = "(por_cerrar,finalizado)";
  const [
    cohortRows,
    closingRows,
    staleMovedRows,
    staleUnmovedRows,
    shipmentWindowRows,
    eventRows,
    paymentRows,
    manifestRows,
  ] =
    await Promise.all([
      perWindow((fromIso, toIso) =>
        readPages<RawOrder>("order_master", (from, to) =>
          sb
            .from("order_master")
            .select(ORDER_COLUMNS)
            .in("store_id", storeIds)
            .neq("macro_stage", "por_cerrar")
            .gte("order_created_at", fromIso)
            .lt("order_created_at", toIso)
            .order("order_created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to) as unknown as PromiseLike<PageResult<RawOrder>>,
        ),
      ),
      readPages<RawOrder>("order_master", (from, to) =>
        sb
          .from("order_master")
          .select(ORDER_COLUMNS)
          .in("store_id", storeIds)
          .eq("macro_stage", "por_cerrar")
          .order("last_movement_at", { ascending: true, nullsFirst: true })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<PageResult<RawOrder>>,
      ),
      readPages<RawOrder>("order_master", (from, to) =>
        sb
          .from("order_master")
          .select(ORDER_COLUMNS)
          .in("store_id", storeIds)
          .not("macro_stage", "in", notClosingNorDone)
          .lt("last_movement_at", staleIso)
          .order("last_movement_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<PageResult<RawOrder>>,
      ),
      readPages<RawOrder>("order_master", (from, to) =>
        sb
          .from("order_master")
          .select(ORDER_COLUMNS)
          .in("store_id", storeIds)
          .not("macro_stage", "in", notClosingNorDone)
          .is("last_movement_at", null)
          .lt("order_created_at", staleIso)
          .order("order_created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<PageResult<RawOrder>>,
      ),
      // Las salidas de la ventana por cualquiera de las tres fechas que pueden
      // ser «el despacho» (creación de la guía en Shalom/Olva, `dispatched_at`
      // en Aliclik y «listo despacho» en Lima). Se deduplican por id más abajo.
      perWindow((fromIso, toIso) => readShipments(sb, storeIds, fromIso, toIso), factWindows),
      perWindow((fromIso, toIso) =>
        readPages<{ order_id: string; kind: string; occurred_at: string }>("order_events", (from, to) =>
          sb
            .from("order_events")
            .select("order_id,kind,occurred_at")
            .in("store_id", storeIds)
            .in("kind", [...CONFIRMATION_SIGNAL_KINDS])
            .gte("occurred_at", fromIso)
            .lt("occurred_at", toIso)
            .order("occurred_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to) as unknown as PromiseLike<
            PageResult<{ order_id: string; kind: string; occurred_at: string }>
          >,
        ),
        factWindows,
      ),
      readPages<{
        order_id: string;
        amount: number | string | null;
        paid_at: string | null;
      }>("order_payments", (from, to) =>
        sb
          .from("order_payments")
          .select("order_id,amount,paid_at")
          .in("store_id", storeIds)
          .eq("validation_status", "validado")
          .order("registered_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<
          PageResult<{ order_id: string; amount: number | string | null; paid_at: string | null }>
        >,
      ),
      orgIds.length
        ? readPages<{ id: string; state: string }>("dispatch_manifests", (from, to) =>
            sb
              .from("dispatch_manifests")
              .select("id,state")
              .in("org_id", orgIds)
              .in("state", ["office_check", "pickup_check"])
              .order("created_at", { ascending: true })
              .order("id", { ascending: true })
              .range(from, to) as unknown as PromiseLike<PageResult<{ id: string; state: string }>>,
          )
        : Promise.resolve([]),
    ]);

  const shipmentMap = new Map(
    shipmentWindowRows.map((shipment) => [
      shipment.id,
      shipment,
    ]),
  );
  const shipmentRows = [...shipmentMap.values()];
  const rawOrders = new Map<string, RawOrder>();
  for (const row of [...cohortRows, ...closingRows, ...staleMovedRows, ...staleUnmovedRows]) {
    rawOrders.set(row.order_id, row);
  }

  const missingOrderIds = unique(
    shipmentRows
      .map((shipment) => shipment.order_id)
      .filter((orderId): orderId is string => Boolean(orderId && !rawOrders.has(orderId))),
  );
  for (const row of await readOrdersByIds(missingOrderIds)) rawOrders.set(row.order_id, row);

  const shipments: MomOwnerShipmentFact[] = shipmentRows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    courier: row.courier,
    dispatchedAt: row.dispatched_at,
    deliveryStatus: row.delivery_status,
    createdAt: row.created_at,
    readyAt: row.ready_at,
    custodyTransferredAt: row.custody_transferred_at,
  }));
  const events: MomOwnerEventFact[] = eventRows.map((row) => ({
    orderId: row.order_id,
    kind: row.kind,
    occurredAt: row.occurred_at,
  }));
  const payments: MomOwnerPaymentFact[] = paymentRows
    .map((row) => ({
      orderId: row.order_id,
      amount: asNumber(row.amount) ?? 0,
      paidAt: row.paid_at,
    }))
    .filter((row) => row.amount > 0);
  const manifests: MomOwnerManifestFact[] = manifestRows.map((row) => ({
    id: row.id,
    state: row.state,
  }));

  // Source-paid Shopify history stays separate; payment_state is authoritative.
  const paymentMetadata = new Map<string, { platform: string; financialStatus: string | null; totalRefunded: number | null }>();
  const agencyIds = unique(shipmentRows.filter((row) => /shalom|olva/i.test(row.courier ?? ""))
    .map((row) => row.order_id).filter((id): id is string => Boolean(id)));
  const agencyBatches: string[][] = [];
  for (let start = 0; start < agencyIds.length; start += 200) agencyBatches.push(agencyIds.slice(start, start + 200));
  const agencyPages = await mapLimit(agencyBatches, CONCURRENCY, async (batch) => {
    const { data, error } = await sb.from("orders").select("id,platform,financial_status,total_refunded")
      .in("store_id", storeIds).in("id", batch);
    if (error || !data) throw new Error("No se pudo comprobar la conciliación histórica de Agencia.");
    return data;
  });
  for (const order of agencyPages.flat()) {
    paymentMetadata.set(order.id, { platform: order.platform, financialStatus: order.financial_status, totalRefunded: asNumber(order.total_refunded) });
  }

  return buildMomOwnerSummary({
    today,
    month: chosen ? options.month : null,
    nowIso: now.toISOString(),
    orders: [...rawOrders.values()].map((row) => ({ ...orderFact(row), ...paymentMetadata.get(row.order_id) })),
    shipments,
    payments,
    events,
    manifests,
  });
}
