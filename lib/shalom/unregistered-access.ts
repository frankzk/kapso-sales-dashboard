// La lectura de «Guías de Shalom» (MOM §12, 0398): las guías de la cuenta que
// Kapta no tiene, con su veredicto, y el buscador por número.
//
// El veredicto se calcula AQUÍ, con los pedidos de este momento: una guía que
// alguien registró hace un minuto ya no sale, sin esperar al cron. Los pedidos y
// sus guías se leen con la sesión (RLS): cada persona ve los de sus tiendas. Solo
// «¿ya está registrada?» se pregunta con el cliente admin, porque la respuesta
// es un sí o un no y depender de la tienda daría por suelta una guía que sí está.

import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { courierLabel } from "@/lib/couriers/registry";
import { generalLabel, operationalLabel } from "@/lib/order-status";
import { isConfirmedDeadShalomGuide, type DeadGuideCandidate } from "@/lib/shalom/dead-guide";
import {
  cameBack,
  classifyGuide,
  competingSiblings,
  coversOrder,
  EXPIRED_STATE,
  guideGroup,
  guideQueries,
  readMatches,
  siblingsOf,
  wasSent,
  type GuideGroup,
  type MatchVia,
  type OrderGuide,
  type Verdict,
} from "@/lib/shalom/unregistered";

export interface ShalomGuideOrder {
  orderId: string;
  orderName: string;
  storeName: string | null;
  via: MatchVia;
  statusLabel: string;
  products: string | null;
  createdAt: string | null;
  guides: {
    courier: string;
    /** Null en la salida atestiguada («MOM-…»): no es un número del courier. */
    number: string | null;
    stateLabel: string;
    createdAt: string | null;
    /** Por qué esa guía no cuenta: volvió, se anuló o Shalom no la conoce. */
    discarded: "volvio" | "anulada" | "no_existe" | null;
  }[];
}

export interface ShalomGuideView {
  guideNumber: string;
  codigo: string | null;
  createdAt: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  /** Kapta la tuvo y la anuló. */
  cancelledInKapta: boolean;
  /** El estado en Shalom; null si el rastreo no contestó. */
  stateLabel: string | null;
  stateAt: string | null;
  sent: boolean | null;
  /** Shalom ya no la encuentra: venció sin que nadie dejara la caja. */
  expired: boolean;
  /** Sus pedidos posibles sin terminar que no tienen ninguna guía que valga. */
  waitingOrders: string[];
  verdict: Verdict;
  group: GuideGroup;
  orders: ShalomGuideOrder[];
  /** Pedidos posibles de tiendas que esta persona no ve. */
  hiddenOrders: number;
  /** Otras guías sin registrar de la misma persona. */
  siblings: string[];
  dismissed: { at: string; note: string | null } | null;
  gone: boolean;
}

export interface ShalomGuidesData {
  guides: ShalomGuideView[];
  /** La lectura más antigua de las cuentas: desde cuándo es cierto lo que se ve. */
  read: { at: string; from: string | null; guides: number } | null;
}

interface Row {
  guide_number: string;
  codigo: string | null;
  shalom_created_at: string | null;
  recipient_name: string | null;
  recipient_phone: string | null;
  recipient_document: string | null;
  kapta_status: "sin_registrar" | "anulada";
  order_matches: unknown;
  shalom_state: string | null;
  shalom_state_at: string | null;
  registered_at: string | null;
  gone_at: string | null;
  dismissed_at: string | null;
  dismiss_note: string | null;
}

const ROW_COLUMNS =
  "guide_number,codigo,shalom_created_at,recipient_name,recipient_phone,recipient_document,kapta_status,order_matches," +
  "shalom_state,shalom_state_at,registered_at,gone_at,dismissed_at,dismiss_note";

interface MasterRow {
  order_id: string;
  store_id: string;
  order_name: string | null;
  order_created_at: string | null;
  general_status: string | null;
  product_titles: string | string[] | null;
}

interface GuideShipment extends DeadGuideCandidate {
  order_id: string;
  pickup_state: string | null;
  created_at: string | null;
}

const GUIDE_COLUMNS =
  "id,order_id,courier,guide_code,delivery_status,pickup_state,created_via,custody_state,custody_transferred_at," +
  "created_at,shalom_not_found_since,shalom_not_found_count";

/** Estos ya no esperan una guía. */
const FINISHED = new Set(["entregado", "anulado", "devuelto"]);

/** Las más recientes; 200 sin revisar ya es otro problema. */
const LIMIT = 200;
const CHUNK = 150;

type Store = { id: string; name: string };
type Session = Awaited<ReturnType<typeof createServerSupabase>>;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

function guideStateLabel(deliveryStatus: string, pickupState: string | null): string {
  if (pickupState) return operationalLabel(pickupState);
  if (deliveryStatus === "pendiente") return "Pendiente de envío";
  return operationalLabel(deliveryStatus);
}

function toOrderGuide(s: GuideShipment): OrderGuide {
  return {
    courier: s.courier,
    guideCode: s.guide_code ?? "",
    deliveryStatus: s.delivery_status,
    pickupState: s.pickup_state,
    createdAt: s.created_at,
    dead: isConfirmedDeadShalomGuide(s),
  };
}

function discardedReason(g: OrderGuide): ShalomGuideOrder["guides"][number]["discarded"] {
  if (coversOrder(g)) return null;
  if (cameBack(g)) return "volvio";
  return g.dead ? "no_existe" : "anulada";
}

/** Los pedidos posibles de estas guías, con las demás guías de cada uno. */
async function loadOrders(sb: Session, orderIds: readonly string[]) {
  const orders = new Map<string, MasterRow>();
  const guides = new Map<string, GuideShipment[]>();
  await Promise.all(
    chunks([...new Set(orderIds)]).map(async (part) => {
      const [master, shipments] = await Promise.all([
        sb
          .from("order_master")
          .select("order_id,store_id,order_name,order_created_at,general_status,product_titles")
          .in("order_id", part),
        sb.from("shipments").select(GUIDE_COLUMNS).in("order_id", part).not("guide_code", "is", null).neq("courier", "por_definir"),
      ]);
      if (master.error) throw new Error(master.error.message);
      if (shipments.error) throw new Error(shipments.error.message);
      for (const o of (master.data ?? []) as MasterRow[]) orders.set(o.order_id, o);
      for (const s of (shipments.data ?? []) as unknown as GuideShipment[]) guides.set(s.order_id, [...(guides.get(s.order_id) ?? []), s]);
    }),
  );
  return { orders, guides };
}

function productText(raw: MasterRow["product_titles"]): string | null {
  const text = Array.isArray(raw) ? raw.filter(Boolean).join(" · ") : (raw ?? "");
  return text.trim().slice(0, 160) || null;
}

async function toViews(sb: Session, stores: readonly Store[], rows: readonly Row[], open: readonly Row[]): Promise<ShalomGuideView[]> {
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const matches = new Map(rows.map((r) => [r.guide_number, readMatches(r.order_matches)]));
  const { orders, guides } = await loadOrders(sb, [...matches.values()].flat().map((m) => m.order_id));
  const people = open
    .filter((r) => r.kapta_status === "sin_registrar")
    .map((r) => ({
      guideNumber: r.guide_number,
      document: r.recipient_document,
      phone: r.recipient_phone,
      name: r.recipient_name,
      sent: wasSent(r.shalom_state),
      expired: r.shalom_state === EXPIRED_STATE,
    }));

  return rows.map((r): ShalomGuideView => {
    const possible = matches.get(r.guide_number) ?? [];
    const visible = possible.flatMap((m) => {
      const o = orders.get(m.order_id);
      if (!o) return [];
      // Ella misma no cuenta: la que Kapta anuló sigue en `shipments`.
      const own = (guides.get(m.order_id) ?? []).filter((s) => s.guide_code !== r.guide_number).map(toOrderGuide);
      return [{ match: m, order: o, guides: own }];
    });
    const sent = wasSent(r.shalom_state);
    const expired = r.shalom_state === EXPIRED_STATE;
    const samePerson = siblingsOf(
      { guideNumber: r.guide_number, document: r.recipient_document, phone: r.recipient_phone, name: r.recipient_name, sent, expired },
      people,
    );
    const verdict = classifyGuide(
      visible.map((v) => ({
        orderId: v.order.order_id,
        via: v.match.via,
        closed: v.order.general_status === "anulado" || v.order.general_status === "devuelto",
        guides: v.guides,
      })),
      competingSiblings(sent, samePerson).map((g) => g.guideNumber),
      sent,
    );
    return {
      guideNumber: r.guide_number,
      codigo: r.codigo,
      createdAt: r.shalom_created_at,
      recipientName: r.recipient_name,
      recipientPhone: r.recipient_phone,
      cancelledInKapta: r.kapta_status === "anulada",
      stateLabel: expired ? "Shalom ya no la encuentra" : r.shalom_state ? operationalLabel(r.shalom_state) : null,
      stateAt: r.shalom_state_at,
      sent,
      expired,
      waitingOrders: visible
        .filter((v) => !FINISHED.has(v.order.general_status ?? "") && !v.guides.some(coversOrder))
        .map((v) => v.order.order_name ?? "Pedido sin número"),
      verdict,
      group: guideGroup(verdict, sent, expired),
      orders: visible.map((v) => ({
        orderId: v.order.order_id,
        orderName: v.order.order_name ?? "Pedido sin número",
        storeName: storeName.get(v.order.store_id) ?? null,
        via: v.match.via,
        statusLabel: generalLabel(v.order.general_status ?? ""),
        products: productText(v.order.product_titles),
        createdAt: v.order.order_created_at,
        guides: v.guides
          .sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? ""))
          .map((g) => ({
            courier: courierLabel(g.courier),
            number: g.guideCode.startsWith("MOM-") ? null : g.guideCode,
            stateLabel: guideStateLabel(g.deliveryStatus, g.pickupState),
            createdAt: g.createdAt,
            discarded: discardedReason(g),
          })),
      })),
      hiddenOrders: possible.length - visible.length,
      siblings: samePerson.map((g) => g.guideNumber),
      dismissed: r.dismissed_at ? { at: r.dismissed_at, note: r.dismiss_note } : null,
      gone: Boolean(r.gone_at),
    };
  });
}

/** ¿Cuáles de estas ya están en una salida viva o cerrada de Kapta? */
async function registeredNumbers(numbers: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const admin = createAdminSupabase();
  for (const part of chunks(numbers)) {
    const { data, error } = await admin
      .from("shipments")
      .select("guide_code")
      .eq("courier", "shalom")
      .neq("delivery_status", "anulado")
      .in("guide_code", part);
    if (error) throw new Error(error.message);
    for (const s of (data ?? []) as { guide_code: string }[]) out.add(s.guide_code);
  }
  return out;
}

/**
 * Las guías sin revisar. Null si no se pudo leer (sin la 0398, por ejemplo). La
 * que Kapta anuló solo sale si Shalom recibió la caja: si no, está bien anulada.
 */
export async function getShalomGuides(stores: readonly Store[]): Promise<ShalomGuidesData | null> {
  const sb = await createServerSupabase();
  const [list, reads] = await Promise.all([
    sb
      .from("shalom_unregistered_guides")
      .select(ROW_COLUMNS)
      .is("registered_at", null)
      .is("gone_at", null)
      .is("dismissed_at", null)
      .order("shalom_created_at", { ascending: false, nullsFirst: false })
      .limit(LIMIT),
    sb.from("shalom_listing_reads").select("read_at,listed_from,guides").order("read_at", { ascending: true }),
  ]);
  if (list.error || reads.error) return null;
  const oldest = ((reads.data ?? []) as { read_at: string; listed_from: string | null; guides: number }[])[0];
  const read = oldest ? { at: oldest.read_at, from: oldest.listed_from, guides: oldest.guides } : null;
  const rows = ((list.data ?? []) as unknown as Row[]).filter(
    (r) => r.kapta_status === "sin_registrar" || wasSent(r.shalom_state) === true,
  );
  if (!rows.length) return { guides: [], read };
  const registered = await registeredNumbers(rows.map((r) => r.guide_number));
  const open = rows.filter((r) => !registered.has(r.guide_number));
  return { guides: await toViews(sb, stores, open, open), read };
}

export type ShalomGuideLookup =
  | {
      kind: "registrada";
      guideNumber: string;
      courier: string;
      stateLabel: string;
      cancelled: boolean;
      createdAt: string | null;
      orderId: string | null;
      orderName: string | null;
      storeName: string | null;
      customerName: string | null;
    }
  | { kind: "sin_registrar"; guide: ShalomGuideView }
  /** Está en Kapta, en un pedido de una tienda que esta persona no ve. */
  | { kind: "otra_tienda"; guideNumber: string }
  | { kind: "no_esta"; query: string }
  | { kind: "sin_numero" };

/** El buscador: de qué pedido es esta guía, esté o no registrada. */
export async function lookupShalomGuide(
  raw: string,
  stores: readonly Store[],
  listed: readonly ShalomGuideView[],
): Promise<ShalomGuideLookup> {
  const queries = guideQueries(raw);
  if (!queries.length) return { kind: "sin_numero" };
  const sb = await createServerSupabase();
  const { data: own, error } = await sb
    .from("shipments")
    .select("guide_code,courier,delivery_status,pickup_state,created_at,order_id,order_name,customer_name,store_id")
    .in("guide_code", queries)
    .limit(5);
  if (error) throw new Error(error.message);
  const found = (
    (own ?? []) as {
      guide_code: string;
      courier: string;
      delivery_status: string;
      pickup_state: string | null;
      created_at: string | null;
      order_id: string | null;
      order_name: string | null;
      customer_name: string | null;
      store_id: string;
    }[]
  ).sort((a, b) => Number(a.delivery_status === "anulado") - Number(b.delivery_status === "anulado"))[0];
  if (found) {
    const cancelled = found.delivery_status === "anulado";
    return {
      kind: "registrada",
      guideNumber: found.guide_code,
      courier: courierLabel(found.courier),
      stateLabel: guideStateLabel(found.delivery_status, found.pickup_state),
      cancelled: cancelled && !cameBack({ deliveryStatus: found.delivery_status, pickupState: found.pickup_state }),
      createdAt: found.created_at,
      orderId: found.order_id,
      orderName: found.order_name,
      storeName: stores.find((s) => s.id === found.store_id)?.name ?? null,
      customerName: found.customer_name,
    };
  }

  const inList = listed.find((g) => queries.includes(g.guideNumber));
  if (inList) return { kind: "sin_registrar", guide: inList };

  const admin = createAdminSupabase();
  const { data: elsewhere } = await admin.from("shipments").select("guide_code").in("guide_code", queries).limit(1);
  const other = ((elsewhere ?? []) as { guide_code: string }[])[0];
  if (other) return { kind: "otra_tienda", guideNumber: other.guide_code };

  // Las que ya no salen en la lista: revisadas, o borradas en Shalom.
  const { data: kept } = await sb.from("shalom_unregistered_guides").select(ROW_COLUMNS).in("guide_number", queries).limit(1);
  const rows = (kept ?? []) as unknown as Row[];
  if (rows.length) {
    const [guide] = await toViews(sb, stores, rows, rows);
    return { kind: "sin_registrar", guide: guide! };
  }
  return { kind: "no_esta", query: queries[0]! };
}
