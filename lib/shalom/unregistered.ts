// «Guías de Shalom»: de quién es cada guía de la cuenta que Kapta no tiene y si
// es un envío duplicado (MOM §12). PURO Y TESTEADO: ni red ni base. La lectura y
// la escritura están en unregistered-server.ts; la página, en
// unregistered-access.ts.
//
// EL CASO (31-12-2026). Preguntaron de qué pedido era la guía 108068239: estaba
// en Shalom y no en Kapta. Cotejar Shalom no la iba a encontrar nunca, porque
// solo busca la guía de los pedidos que esperan una; si el pedido ya tenía la
// suya, la segunda era invisible.
//
// Aquí nada se vincula ni se anula: se dice lo que se sabe y por qué se cree, y
// decide una persona.

import { phoneKey } from "@/lib/olva/email-label";
import { normalizeText } from "@/lib/olva/portal-match";
import {
  documentKey,
  guideCodeKey,
  guideInOrderWindow,
  shareAName,
  type ShalomListingGuide,
} from "@/lib/shalom/account-match";

/** Por qué se cree que la guía es de ese pedido, de lo más a lo menos seguro. */
export const MATCH_VIAS = ["anulada", "dni", "telefono_nombre", "telefono", "nombre"] as const;
export type MatchVia = (typeof MATCH_VIAS)[number];

export const MATCH_VIA_LABEL: Record<MatchVia, string> = {
  anulada: "Kapta la anuló en este pedido",
  dni: "mismo DNI",
  telefono_nombre: "mismo celular y nombre",
  telefono: "mismo celular, otro nombre",
  nombre: "mismo nombre",
};

export interface OrderMatch {
  order_id: string;
  via: MatchVia;
}

/** Un pedido de Kapta que podría ser el dueño de una guía. */
export interface MatchableOrder {
  orderId: string;
  createdAt: string | null;
  customerName: string | null;
  customerPhone: string | null;
  /** Los documentos apuntados para su envío (`shalom_order_drafts`). */
  document: string | null;
}

/** Más pedidos que estos no ayudan a decidir: ya es «revísalo a mano». */
export const MAX_MATCHES = 5;
/** Dos nombres en común, sin DNI ni celular que lo confirme. */
const MIN_SHARED_NAMES = 2;
/** Palabras de un nombre que no identifican a nadie. */
const NAME_STOPWORDS = new Set(["de", "del", "la", "las", "los", "san", "santa"]);

/** Los nombres que sirven para buscar: sin tildes, de 3 letras o más. */
export function searchableNames(name: string | null | undefined): string[] {
  return [
    ...new Set(
      normalizeText(name)
        .split(" ")
        .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !NAME_STOPWORDS.has(t)),
    ),
  ];
}

export function sharedNames(a: string | null | undefined, b: string | null | undefined): number {
  const other = new Set(searchableNames(b));
  return searchableNames(a).filter((t) => other.has(t)).length;
}

/**
 * La fecha que da Shalom, como instante. Sin zona horaria es la hora de Lima:
 * leerla como UTC la corre cinco horas y cambia el día de lo de la madrugada.
 */
export function shalomInstant(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  const iso = v.replace(" ", "T");
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso.length === 10 ? `${iso}T12:00:00` : iso}-05:00`;
  const t = Date.parse(zoned);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Por qué este pedido podría ser el dueño de la guía, o null. */
export function matchVia(
  guide: Pick<ShalomListingGuide, "document" | "phone" | "name">,
  order: MatchableOrder,
): MatchVia | null {
  const doc = documentKey(order.document);
  if (doc && guide.document && doc === guide.document) return "dni";
  const phone = phoneKey(order.customerPhone);
  if (phone && guide.phone && phone === guide.phone) {
    return shareAName(order.customerName, guide.name) ? "telefono_nombre" : "telefono";
  }
  // Los dos lados tienen DNI y no es el mismo: un nombre repetido no basta.
  if (doc && guide.document) return null;
  return sharedNames(order.customerName, guide.name) >= MIN_SHARED_NAMES ? "nombre" : null;
}

/**
 * Los pedidos que pueden ser los dueños de la guía, dentro de la ventana de
 * Cotejar Shalom (de un día antes a 45 días después del pedido). El nombre solo
 * cuenta cuando no hay ni DNI ni celular que lo diga.
 */
export function matchOrders(
  guide: Pick<ShalomListingGuide, "document" | "phone" | "name" | "createdAt">,
  orders: readonly MatchableOrder[],
): OrderMatch[] {
  const at = Date.parse(guide.createdAt ?? "");
  const distance = (o: MatchableOrder) => {
    const t = Date.parse(o.createdAt ?? "");
    return Number.isFinite(t) && Number.isFinite(at) ? Math.abs(at - t) : Number.MAX_SAFE_INTEGER;
  };
  const found = orders.flatMap((order) => {
    if (!guideInOrderWindow(order, guide)) return [];
    const via = matchVia(guide, order);
    return via ? [{ order, via }] : [];
  });
  const firm = found.filter((f) => f.via !== "nombre");
  return (firm.length ? firm : found)
    .sort((a, b) => MATCH_VIAS.indexOf(a.via) - MATCH_VIAS.indexOf(b.via) || distance(a.order) - distance(b.order))
    .slice(0, MAX_MATCHES)
    .map((f) => ({ order_id: f.order.orderId, via: f.via }));
}

/** Lo guardado en `order_matches`, leído con cuidado. */
export function readMatches(raw: unknown): OrderMatch[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((m) => {
    const id = (m as { order_id?: unknown })?.order_id;
    const via = (m as { via?: unknown })?.via;
    return typeof id === "string" && id && MATCH_VIAS.includes(via as MatchVia) ? [{ order_id: id, via: via as MatchVia }] : [];
  });
}

// ── ¿Salió la caja? ──────────────────────────────────────────────────────────

/**
 * «Shalom ya no la encuentra» (`not_found`), guardado como estado de una guía
 * que el rastreo nunca vio moverse. Es un registro vencido: la cuenta la lista,
 * pero nadie dejó la caja. Medido el 01-01-2027: de las 54 guías que Shalom dejó
 * de encontrar desde noviembre, ninguna había pasado por una agencia; una que sí
 * se movió sigue encontrándose más de 70 días, y el listado solo cubre 45.
 */
export const EXPIRED_STATE = "no_encontrada";

/** `pendiente_de_envio`: la guía existe y Shalom no ha recibido la caja. */
const NOT_SENT = new Set(["pendiente_de_envio", EXPIRED_STATE]);

/** true: Shalom tuvo la caja. false: solo se creó la guía. null: no se sabe. */
export function wasSent(state: string | null | undefined): boolean | null {
  if (!state) return null;
  return !NOT_SENT.has(state);
}

// ── El veredicto ─────────────────────────────────────────────────────────────

/** Otra guía del mismo pedido, tal como está en Kapta. */
export interface OrderGuide {
  courier: string;
  guideCode: string;
  deliveryStatus: string;
  pickupState: string | null;
  createdAt: string | null;
  /** Shalom confirmó que no la conoce (lib/shalom/dead-guide.ts). */
  dead: boolean;
}

export interface CandidateOrder {
  orderId: string;
  via: MatchVia;
  /** Anulado o devuelto: sin otra guía, ese pedido ya no espera ninguna. */
  closed: boolean;
  guides: OrderGuide[];
}

export type Verdict =
  /** Su pedido ya tiene otra guía que vale, o la misma persona tiene dos sueltas. */
  | "duplicada"
  /** La caja viajó con esta guía y la que Kapta tiene no se ha movido. */
  | "cambiar_guia"
  /** Un solo pedido posible y sin guía que valga: es la suya y falta registrarla. */
  | "falta_registrar"
  /** Hay más de un pedido posible y no todos tienen guía. */
  | "varios"
  /** Ningún pedido de Kapta tiene ese DNI, celular o nombre en la ventana. */
  | "sin_pedido";

const RETURNED_PICKUP = new Set(["retorno_iniciado", "devuelto", "devuelto_al_origen"]);

/** La guía volvió: la que se crea después es un reenvío, no un duplicado. */
export function cameBack(g: Pick<OrderGuide, "deliveryStatus" | "pickupState">): boolean {
  return g.deliveryStatus === "devuelto" || RETURNED_PICKUP.has(g.pickupState ?? "");
}

/** ¿Esa guía cubre el pedido? Ni anulada, ni de vuelta, ni desconocida por Shalom. */
export function coversOrder(g: OrderGuide): boolean {
  return g.deliveryStatus !== "anulado" && g.deliveryStatus !== "transferido" && !cameBack(g) && !g.dead;
}

/** ¿La caja de esa guía ya salió? Por el estado del courier, no por el papel. */
export function hasMoved(g: Pick<OrderGuide, "deliveryStatus" | "pickupState">): boolean {
  return g.deliveryStatus === "entregado" || g.deliveryStatus === "en_ruta" || wasSent(g.pickupState) === true;
}

/**
 * Qué es la guía que Kapta no tiene.
 *
 * @param orders    sus pedidos posibles, con sus demás guías (sin contarla a ella).
 * @param siblings  otras guías sin registrar de la misma persona.
 * @param sent      si Shalom recibió la caja de ESTA guía (`wasSent`).
 */
export function classifyGuide(
  orders: readonly CandidateOrder[],
  siblings: readonly string[],
  sent: boolean | null,
): Verdict {
  const covered = (o: CandidateOrder) => o.guides.some(coversOrder);
  // Un pedido anulado y sin guía no espera ninguna: no discute si hay otro.
  const open = orders.filter((o) => !o.closed || covered(o));
  const inPlay = open.length ? open : orders;
  if (!inPlay.length) return siblings.length ? "duplicada" : "sin_pedido";
  if (inPlay.every(covered)) {
    // Dos guías y una sola caja: la que viajó es esta. No se envió de más; la
    // de Kapta es la que sobra.
    const only = inPlay.length === 1 && sent === true && !siblings.length ? inPlay[0]! : null;
    if (only && !only.guides.filter(coversOrder).some(hasMoved)) return "cambiar_guia";
    return "duplicada";
  }
  // Si solo un pedido espera guía, es la suya: los otros de la misma persona ya
  // tienen la propia. Con un parecido flojo (otro nombre) decide una persona.
  const waiting = inPlay.filter((o) => !covered(o));
  const loose = waiting[0]!.via === "telefono" || waiting[0]!.via === "nombre";
  if (waiting.length > 1 || (inPlay.length > 1 && loose)) return "varios";
  return siblings.length ? "duplicada" : "falta_registrar";
}

/** Los cuatro montones de la página, en el orden en que importan. */
export const GUIDE_GROUPS = ["duplicadas", "sin_enviar", "registrar", "revisar"] as const;
export type GuideGroup = (typeof GUIDE_GROUPS)[number];

/**
 * En qué montón va. Una duplicada que Shalom nunca recibió no costó un envío:
 * va aparte, para anularla en Shalom Pro. La vencida va siempre ahí, sea de
 * quien sea: ninguna caja salió con ella y no hay nada que registrar. Si no se
 * sabe si salió, se cuenta con las enviadas: es la que hay que mirar.
 */
export function guideGroup(verdict: Verdict, sent: boolean | null, expired = false): GuideGroup {
  if (expired) return "sin_enviar";
  if (verdict === "duplicada") return sent === false ? "sin_enviar" : "duplicadas";
  return verdict === "falta_registrar" || verdict === "cambiar_guia" ? "registrar" : "revisar";
}

/**
 * Las otras guías sin registrar de la misma persona: mismo DNI, o mismo celular
 * con un nombre en común.
 */
export function siblingsOf<T extends { guideNumber: string; document: string | null; phone: string | null; name: string | null }>(
  guide: T,
  all: readonly T[],
): T[] {
  return all.filter((g) => {
    if (g.guideNumber === guide.guideNumber) return false;
    if (g.document && guide.document) return g.document === guide.document;
    return Boolean(g.phone && g.phone === guide.phone && shareAName(g.name, guide.name));
  });
}

/**
 * Cuáles de esas guías sueltas pesan contra esta. Una vencida no llevó ninguna
 * caja; y si esta salió, la que se quedó en papel no la hace un envío de más.
 */
export function competingSiblings<T extends { sent: boolean | null; expired: boolean }>(sent: boolean | null, siblings: readonly T[]): T[] {
  return siblings.filter((s) => !s.expired && !(sent === true && s.sent === false));
}

// ── El buscador ──────────────────────────────────────────────────────────────

/**
 * Lo que escribió la persona, como números de guía posibles. Se pega de todo:
 * «108068239», «guía 108 068 239», «108068239 - D7MN», «0-26-02649804». El de
 * Shalom es la corrida de dígitos más larga; las de otros couriers llevan letras
 * o guiones y se buscan tal cual.
 */
export function guideQueries(raw: string | null | undefined): string[] {
  const text = (raw ?? "").trim().slice(0, 80);
  if (!text) return [];
  const digits = (text.replace(/(\d)[\s.](?=\d)/g, "$1").match(/\d{6,}/g) ?? []).sort((a, b) => b.length - a.length)[0];
  const key = guideCodeKey(text);
  const whole = /\d/.test(key) && /^[0-9A-Z-]{4,40}$/.test(key) ? key : null;
  return [...new Set([digits?.slice(0, 20), whole].filter((v): v is string => Boolean(v)))];
}
