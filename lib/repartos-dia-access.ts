import "server-only";
import { createServerSupabase } from "@/lib/db";
import {
  REPARTO_ATTEMPT_KINDS,
  buildRepartosDia,
  limaDayOf,
  repartoDayBounds,
  shiftRepartoDay,
  type RepartoAttempt,
  type RepartoAttemptKind,
  type RepartoOrder,
  type RepartoShipment,
  type RepartosDia,
} from "@/lib/repartos-dia";

// «Repartos del día» (MOM §17.1.2): las salidas de un día de Lima y lo que se
// registró ese día, con la sesión de quien mira —las políticas de `shipments`
// y `order_master` deciden qué tiendas ve—. Solo lee. Un error se dice, no se
// convierte en ceros: un tablero con datos que faltan engaña.

const SHIPMENT_COLUMNS =
  "id,order_id,courier,delivery_status,reported_status,aliclik_sub_status,swayp_state,pickup_state,custody_state," +
  "output_code,guide_code,dispatched_at,custody_transferred_at,ready_at,created_at,closed_at,returned_at,last_report_at";

const PAGE = 1000;
/** Tope de filas por lectura: un día real son cientos; más que esto es una carga masiva. */
const MAX_ROWS = 20_000;

type Row = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function shipmentOf(row: Row): RepartoShipment {
  return {
    id: String(row.id),
    orderId: text(row.order_id),
    courier: text(row.courier),
    deliveryStatus: text(row.delivery_status),
    reportedStatus: text(row.reported_status),
    aliclikSubStatus: text(row.aliclik_sub_status),
    swaypState: num(row.swayp_state),
    pickupState: text(row.pickup_state),
    custodyState: text(row.custody_state),
    outputCode: text(row.output_code),
    guideCode: text(row.guide_code),
    dispatchedAt: text(row.dispatched_at),
    custodyTransferredAt: text(row.custody_transferred_at),
    readyAt: text(row.ready_at),
    createdAt: text(row.created_at),
    closedAt: text(row.closed_at),
    returnedAt: text(row.returned_at),
    lastReportAt: text(row.last_report_at),
  };
}

type Sb = Awaited<ReturnType<typeof createServerSupabase>>;

/** Todas las páginas de una lectura de `shipments` con un filtro `or`. */
async function readShipments(sb: Sb, orFilter: string, what: string): Promise<RepartoShipment[]> {
  const out: RepartoShipment[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await sb
      .from("shipments")
      .select(SHIPMENT_COLUMNS)
      .or(orFilter)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`No se pudieron leer ${what}: ${error.message}`);
    const rows = (data ?? []) as unknown as Row[];
    out.push(...rows.map(shipmentOf));
    if (rows.length < PAGE) break;
  }
  return out;
}

async function readOrders(sb: Sb, orderIds: string[]): Promise<Map<string, RepartoOrder>> {
  const out = new Map<string, RepartoOrder>();
  const ids = [...new Set(orderIds)];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb
      .from("order_master")
      .select("order_id,order_name,customer_name,coverage,district,province,delivered_at,delivered_courier")
      .in("order_id", ids.slice(i, i + 200));
    if (error) throw new Error(`No se pudieron leer los pedidos: ${error.message}`);
    for (const row of (data ?? []) as Row[]) {
      const orderId = text(row.order_id);
      if (!orderId) continue;
      out.set(orderId, {
        orderId,
        orderName: text(row.order_name),
        customerName: text(row.customer_name),
        coverage: text(row.coverage),
        district: text(row.district),
        province: text(row.province),
        deliveredAt: text(row.delivered_at),
        deliveredCourier: text(row.delivered_courier),
      });
    }
  }
  return out;
}

/** Los pedidos que quedaron entregados ese día. */
async function readDeliveredOrderIds(sb: Sb, startIso: string, endIso: string): Promise<string[]> {
  const out: string[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await sb
      .from("order_master")
      .select("order_id")
      .gte("delivered_at", startIso)
      .lt("delivered_at", endIso)
      .order("order_id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`No se pudieron leer las entregas del día: ${error.message}`);
    const rows = (data ?? []) as Row[];
    for (const row of rows) if (text(row.order_id)) out.push(String(row.order_id));
    if (rows.length < PAGE) break;
  }
  return out;
}

/** Sus salidas entregadas sin cierre escrito (Tanders, Shalom). */
async function readDeliveredWithoutClose(sb: Sb, orderIds: string[]): Promise<RepartoShipment[]> {
  const out: RepartoShipment[] = [];
  for (let i = 0; i < orderIds.length; i += 200) {
    const { data, error } = await sb
      .from("shipments")
      .select(SHIPMENT_COLUMNS)
      .in("order_id", orderIds.slice(i, i + 200))
      .eq("delivery_status", "entregado")
      .is("closed_at", null);
    if (error) throw new Error(`No se pudieron leer las entregas del día: ${error.message}`);
    out.push(...((data ?? []) as unknown as Row[]).map(shipmentOf));
  }
  return out;
}

const between = (column: string, startIso: string, endIso: string) => `and(${column}.gte.${startIso},${column}.lt.${endIso})`;

/** Lo que el courier dijo ese día de un intento de entrega: qué guías tocan. */
async function readAttemptGuidesOfDay(sb: Sb, storeIds: string[], startIso: string, endIso: string): Promise<string[]> {
  const out = new Set<string>();
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await sb
      .from("order_events")
      .select("guide_code")
      .in("store_id", storeIds)
      .eq("kind", "courier_status")
      .in("new_operational", [...REPARTO_ATTEMPT_KINDS])
      .gte("occurred_at", startIso)
      .lt("occurred_at", endIso)
      .order("occurred_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`No se pudieron leer los intentos del día: ${error.message}`);
    const rows = (data ?? []) as Row[];
    for (const row of rows) if (text(row.guide_code)) out.add(String(row.guide_code));
    if (rows.length < PAGE) break;
  }
  return [...out];
}

/**
 * Las guías de Aliclik que Aliclik tiene para entregar ese día
 * (`shipping.scheduleDate` de sus avisos, `aliclik_webhook_events`, desde el
 * 10-12-2026). Que sigan en ese día lo decide su último aviso.
 */
async function readAliclikScheduledGuides(sb: Sb, storeIds: string[], startIso: string, endIso: string): Promise<string[]> {
  const out = new Set<string>();
  const since = repartoDayBounds(shiftRepartoDay(limaDayOf(startIso)!, -60)).startIso;
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await sb
      .from("aliclik_webhook_events")
      .select("order_number")
      .in("store_id", storeIds)
      .gte("received_at", since)
      .gte("payload->shipping->>scheduleDate", startIso)
      .lt("payload->shipping->>scheduleDate", endIso)
      .order("received_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`No se pudieron leer las entregas programadas de Aliclik: ${error.message}`);
    const rows = (data ?? []) as Row[];
    for (const row of rows) if (text(row.order_number)) out.add(String(row.order_number));
    if (rows.length < PAGE) break;
  }
  return [...out];
}

/** Las salidas de esas guías. */
async function readShipmentsByGuide(sb: Sb, guideCodes: string[]): Promise<RepartoShipment[]> {
  const out: RepartoShipment[] = [];
  for (let i = 0; i < guideCodes.length; i += 200) {
    const { data, error } = await sb.from("shipments").select(SHIPMENT_COLUMNS).in("guide_code", guideCodes.slice(i, i + 200));
    if (error) throw new Error(`No se pudieron leer las guías del día: ${error.message}`);
    out.push(...((data ?? []) as unknown as Row[]).map(shipmentOf));
  }
  return out;
}

/** El historial de intentos de cada guía de esos pedidos, por `guide_code`. */
async function readAttempts(sb: Sb, orderIds: string[]): Promise<Map<string, RepartoAttempt[]>> {
  const out = new Map<string, RepartoAttempt[]>();
  const ids = [...new Set(orderIds)];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await sb
      .from("order_events")
      .select("guide_code,occurred_at,new_operational,note")
      .in("order_id", ids.slice(i, i + 150))
      .eq("kind", "courier_status")
      .in("new_operational", [...REPARTO_ATTEMPT_KINDS])
      .limit(5000);
    if (error) throw new Error(`No se pudo leer el historial de intentos: ${error.message}`);
    for (const row of (data ?? []) as Row[]) {
      const guide = text(row.guide_code);
      const at = text(row.occurred_at);
      const kind = text(row.new_operational) as RepartoAttemptKind | null;
      if (!guide || !at || !kind) continue;
      const list = out.get(guide) ?? [];
      list.push({ at, kind, note: text(row.note) });
      out.set(guide, list);
    }
  }
  return out;
}

/** El último día de entrega que avisó Aliclik por guía (`shipping.scheduleDate`). */
async function readAliclikScheduledOn(sb: Sb, guideCodes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < guideCodes.length; i += 200) {
    const { data, error } = await sb
      .from("aliclik_webhook_events")
      .select("order_number,received_at,schedule:payload->shipping->>scheduleDate")
      .in("order_number", guideCodes.slice(i, i + 200))
      .order("received_at", { ascending: false })
      .limit(5000);
    if (error) throw new Error(`No se pudieron leer las entregas programadas de Aliclik: ${error.message}`);
    for (const row of (data ?? []) as Row[]) {
      const guide = text(row.order_number);
      const day = limaDayOf(text(row.schedule));
      // Lo más nuevo primero: el primer aviso con fecha es el vigente.
      if (guide && day && !out.has(guide)) out.set(guide, day);
    }
  }
  return out;
}

export async function getRepartosDia(day: string, today: string, storeIds: string[]): Promise<RepartosDia> {
  const sb = await createServerSupabase();
  const { startIso, endIso } = repartoDayBounds(day);
  // «Salieron»: cualquier señal de despacho en el día; `buildRepartosDia` se
  // queda con las que la señal canónica pone ese día.
  // La creación de la guía solo es la señal de Shalom y Olva.
  const cohortFilter = [
    between("dispatched_at", startIso, endIso),
    between("custody_transferred_at", startIso, endIso),
    between("ready_at", startIso, endIso),
    `and(created_at.gte.${startIso},created_at.lt.${endIso},courier.in.(shalom,olva))`,
  ].join(",");
  // «Movimientos»: lo cerrado o devuelto ese día, y la guía viva que el
  // courier reportó ese día (la novedad se decide después, con su estado).
  const eventFilter = [
    between("closed_at", startIso, endIso),
    between("returned_at", startIso, endIso),
    `and(last_report_at.gte.${startIso},last_report_at.lt.${endIso},delivery_status.in.(pendiente,en_ruta))`,
  ].join(",");
  const [cohort, events, deliveredOrders, attemptGuides, scheduledGuides] = await Promise.all([
    readShipments(sb, cohortFilter, "las salidas del día"),
    readShipments(sb, eventFilter, "los movimientos del día"),
    readDeliveredOrderIds(sb, startIso, endIso),
    readAttemptGuidesOfDay(sb, storeIds, startIso, endIso),
    readAliclikScheduledGuides(sb, storeIds, startIso, endIso),
  ]);
  // Tanders y Shalom no escriben `closed_at`: sus entregas del día se buscan por
  // el pedido entregado ese día (`order_master.delivered_at`).
  const lateClosers = await readDeliveredWithoutClose(sb, deliveredOrders);
  events.push(...lateClosers);
  // Las guías con un intento ese día (entregado, visita fallida, reprogramado)
  // y las que Aliclik tiene para entregar ese día: entran a las dos vistas; el
  // día de cada una lo decide `repartoDays` y lo registrado, `repartoDayEvent`.
  const known = new Set([...cohort, ...events].map((s) => s.guideCode).filter(Boolean));
  const extra = await readShipmentsByGuide(sb, [...new Set([...attemptGuides, ...scheduledGuides])].filter((g) => !known.has(g)));
  cohort.push(...extra);
  events.push(...extra);
  const all = [...cohort, ...events];
  const orderIds = all.map((s) => s.orderId).filter((id): id is string => !!id);
  const aliclikGuides = [...new Set(all.filter((s) => s.courier === "aliclik" && s.guideCode).map((s) => s.guideCode!))];
  const [orders, attempts, scheduledOn] = await Promise.all([
    readOrders(sb, orderIds),
    readAttempts(sb, orderIds),
    readAliclikScheduledOn(sb, aliclikGuides),
  ]);
  const enrich = (s: RepartoShipment): RepartoShipment =>
    s.guideCode ? { ...s, attempts: attempts.get(s.guideCode) ?? [], scheduledOn: s.courier === "aliclik" ? (scheduledOn.get(s.guideCode) ?? null) : null } : s;
  return buildRepartosDia({ day, today, cohort: cohort.map(enrich), events: events.map(enrich), orders });
}
