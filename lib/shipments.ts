// Canonical shipment state model + helpers. Pure + unit-tested. The model is
// centered on the CALL-GESTIÓN flow. A confirmed reprogramming first stays on
// Aliclik when its weekly/attempt rules allow it; otherwise it can spin off a
// Swayp guide. The shared state machine remains courier-agnostic:
//
//   pendiente → (confirma) → en_ruta → (entregado) → entregado
//        │                      │
//        │ no_contesta x7       └ no_contesta → back to pendiente (same intento)
//        ▼                      cancela → anulado
//     anulado
//
// A new guide is `pendiente` (sub-state = intento via reroute_attempts) unless
// the report already says ENTREGADO. The `pendiente` queue is split in the UI by
// `fenix_eligible` (only guides with Swayp stock in their city are worked).

import { SWAYP_STATES } from "@/lib/swayp-states";

export type ShipmentCategory = "pending" | "in_route" | "delivered" | "closed" | "transferred";

/**
 * Couriers que NO se trabajan desde Repro Provincia.
 *
 * POR QUÉ EXISTE. `shipments` es el libro de TODAS las salidas —el ingest de
 * los Excel y las guías creadas por API escriben ahí, cada una con su courier—,
 * pero la cola de Repro Provincia no preguntaba de cuál venían: filtraba por
 * tienda y por categoría, y listaba lo que quedara. Así, de 2255 pendientes,
 * 255 eran de Shalom. El caso que lo destapó: una guía de Shalom en Arequipa
 * a la que la pantalla le ofrecía «Swayp Ok» — proponer una ruta para un
 * paquete que ya está esperando en el mostrador de la agencia.
 *
 * QUÉ SE VA. Shalom es AGENCIA: la clienta recoge en el terminal, no hay
 * intento de entrega que reprogramar. El MOM §11 nombra la entrada elegible a
 * Reproprovincia —no contesta, intento fallido, rechazo sujeto a revisión,
 * guía cancelada por courier y devolución— y §11.1 pone a la agencia como
 * DESTINO de una recuperación, no como insumo. Tanders, Urpi y propio salen
 * por la misma razón: no se reprograman desde esta cola.
 *
 * OLVA TAMBIÉN ES AGENCIA (04-10-2026). Se quedaba porque nadie la había
 * nombrado, y con la cola abierta sin Lima eran 17 de 341 filas: guías pagadas
 * por adelantado, en tránsito o esperando en el mostrador de destino, sin
 * intento que reprogramar. Se cotejan en «Cotejar Olva», no acá.
 *
 * ES UNA LISTA DE EXCLUIDOS, NO DE ADMITIDOS, y a propósito: con una lista de
 * admitidos, un courier nuevo desaparecería de la cola sin que nadie se
 * enterara. Así aparece, y alguien pregunta qué hace ahí. Trabajo que sobra se
 * ve; trabajo que falta, no.
 */
export const COURIERS_FUERA_DE_REPRO = ["shalom", "olva", "tanders", "urpi", "propio"] as const;

/** ¿Esta guía se trabaja desde Repro Provincia? */
export function perteneceARepro(courier: string | null | undefined): boolean {
  if (!courier) return true;
  return !(COURIERS_FUERA_DE_REPRO as readonly string[]).includes(courier.trim().toLowerCase());
}

/**
 * El segundo recorte de Repro Provincia: una guía de Aliclik que TODAVÍA NO
 * SALIÓ del almacén no se reprograma.
 *
 * POR QUÉ. La cola es para lo que Aliclik intentó entregar y no pudo. Una guía
 * recién preparada no tiene nada que reprogramar: el paquete sigue en casa y el
 * intento ni se ha hecho. Aparecían 92 así entre las pendientes —89 sin un solo
 * intento, creadas ese mismo día— mezcladas con el trabajo real, y la pantalla
 * les ofrecía ruta Swayp como a cualquier otra.
 *
 * EL CRITERIO ES LA CUSTODIA, NO EL CONTADOR DE INTENTOS. `custody_state` es un
 * hecho que Aliclik acredita con su propio cotejo (§6.2): `TO_PREPARE` y
 * `PREPARED` dejan el paquete en `empresa`; desde `PICKED` pasa a `courier`.
 * `aliclik_attempts` sale del Excel y puede sencillamente no venir —la pantalla
 * ya lo dice, «Sin NRO. INTENTOS en Excel»—, así que filtrar por él confundiría
 * «no hubo intento» con «no nos lo contaron», y esconder trabajo por un dato que
 * falta es justo lo que no se hace acá. De hecho hay 2 guías en poder del
 * courier sin intentos informados: con la custodia se quedan, que es lo correcto.
 *
 * SOLO APLICA A ALICLIK. Las guías Swayp pendientes también están en custodia
 * `empresa`, pero sacarlas es otra decisión y no está tomada (§11). Las
 * `por_definir` salen de la cola por su propia regla (`COURIER_TBD`, en
 * `lib/shipments-access.ts`), no por la custodia.
 */
export function esperaSalidaDeAliclik(
  courier: string | null | undefined,
  custodyState: string | null | undefined,
): boolean {
  return (
    (courier ?? "").trim().toLowerCase() === "aliclik" &&
    (custodyState ?? "").trim().toLowerCase() === "empresa"
  );
}

/**
 * ¿Esta fila está en la cola PORQUE Aliclik la cerró sin entregar?
 *
 * Es el chip «Por recuperar». La guía está `closed` —terminó de verdad— pero el
 * PEDIDO sigue vivo y admite una salida Swayp desde el stock de provincia
 * (MOM §11). Van en la misma cola que el resto, no en una pestaña aparte: es la
 * misma pregunta, a quién hay que llamar, y el MOM las lista junto a las demás
 * entradas elegibles. El chip solo las acota.
 *
 * LA REGLA NO VIVE ACÁ. Vivía: «cerrada + etiqueta de intento fallido», y con
 * eso bastaba hasta que el Master empezó a aplicar la ventana de 30 días y el
 * descarte a mano (v1.10). Entonces había DOS reglas: Envíos listaba 976 guías
 * «por recuperar» de las que 164 el Master ya daba por vencidas, y un descarte
 * registrado en el Master no sacaba la fila de esta cola. Ahora la respuesta se
 * calcula al leer con `recoveryOutcome` (lib/reproprovincia.ts) —la misma
 * función que usan los resolvedores— y acá solo se lee el resultado.
 */
export function esPorRecuperar(row: { recovery?: string | null }): boolean {
  return row.recovery === "activa";
}

export interface DeliveryStatusDef {
  code: string;
  label: string;
  category: ShipmentCategory;
  callable: boolean; // agent can register a gestión call
  terminal: boolean;
}

export const DELIVERY_STATUSES: DeliveryStatusDef[] = [
  { code: "pendiente", label: "Pendiente", category: "pending", callable: true, terminal: false },
  { code: "en_ruta", label: "En ruta", category: "in_route", callable: true, terminal: false },
  { code: "entregado", label: "Entregado", category: "delivered", callable: false, terminal: true },
  { code: "anulado", label: "Anulado", category: "closed", callable: false, terminal: true },
  // Set on the Aliclik "parent" guide when a Swayp sub-guide is created for it — the
  // Swayp guide becomes the active shipment going forward, so the parent freezes here
  // instead of staying duplicated in the same active tabs as its child.
  { code: "transferido", label: "Transferido", category: "transferred", callable: false, terminal: true },
];

const BY_CODE = new Map(DELIVERY_STATUSES.map((s) => [s.code, s]));

export function statusDef(code: string): DeliveryStatusDef | undefined {
  return BY_CODE.get(code);
}
export function categoryOf(code: string): ShipmentCategory {
  return BY_CODE.get(code)?.category ?? "pending";
}
export function labelOf(code: string): string {
  return BY_CODE.get(code)?.label ?? code;
}
export function isCallable(code: string): boolean {
  return BY_CODE.get(code)?.callable ?? false;
}
export function isTerminal(code: string): boolean {
  return BY_CODE.get(code)?.terminal ?? false;
}
export function isValidStatus(code: string): boolean {
  return BY_CODE.has(code);
}

/** Whether a status is in the managed "Pendiente" bucket (evaluated for Swayp). */
export function isPending(code: string): boolean {
  return categoryOf(code) === "pending";
}

/**
 * ISO time the shipment ENTERED its current status, derived from its call history
 * (the most recent state transition INTO `status`). Lets the panel show "En ruta
 * desde el <día>" — the status alone doesn't say when it was dispatched. Null
 * when no such transition is recorded (e.g. the initial state). Pure.
 */
export function statusSince(
  calls: { new_status: string | null; occurred_at?: string | null }[],
  status: string,
): string | null {
  let best: string | null = null;
  for (const c of calls) {
    if (c.new_status === status && c.occurred_at && (!best || c.occurred_at > best)) {
      best = c.occurred_at;
    }
  }
  return best;
}

/** Sub-state label of a pending shipment, derived from its intento counter. */
export function attemptLabel(attempts: number | null | undefined): string {
  const n = attempts ?? 0;
  if (n <= 0) return "Sin llamar";
  // Sin tope: con el cambio a 2 (11-12-2026) quedaron guías con 3 a 7 intentos
  // de antes, y recortarlas a «Intento 2» escondería lo que ya se llamó.
  return `Intento ${n}`;
}

/** Whether the shipment already has at least one logged customer call. */
export function hasShipmentContact(contactCount: number | null | undefined): boolean {
  return (contactCount ?? 0) > 0;
}

/** Calendar date selected by the operator is stored as UTC midnight. Compare
 * calendar keys (rather than instants) so a follow-up for July 21 does not
 * become due at 7 p.m. Lima on July 20. */
function dateKeyInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: "year" | "month" | "day") =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** UTC interval for the current Lima calendar day. The upper bound is
 * exclusive, ready to use with PostgREST's gte/lt filters. Peru is UTC-5 and
 * does not observe daylight saving time. */
export function limaCalendarDayBounds(now: Date = new Date()): {
  startIso: string;
  endIso: string;
} {
  const limaDate = dateKeyInTimeZone(now, "America/Lima");
  const startMs = Date.parse(`${limaDate}T00:00:00-05:00`);
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(startMs + 86_400_000).toISOString(),
  };
}

/**
 * Intentos que Aliclik admite antes de que la reprogramación tenga que salir por
 * Swayp. Estaba cableado como `3` acá y como texto «/ 3» en la métrica del
 * cajón: dos sitios que podían discrepar sin que nada fallara.
 */
export const ALICLIK_MAX_INTENTOS = 3;

export type AliclikRescheduleReason =
  | "eligible"
  | "not_aliclik"
  | "missing_attempts"
  | "three_attempts"
  | "missing_service_date"
  | "outside_week";

export interface AliclikRescheduleDecision {
  eligible: boolean;
  reason: AliclikRescheduleReason;
  cutoffDate: string;
  today: string;
}

export type AliclikRouteFilter = "all" | "aliclik_available" | "fenix_required";

/**
 * Aliclik permits a reprogramming only for guides dated from the most recent
 * Saturday through today, and only while its own report shows fewer than three
 * delivery attempts. On Saturday the window resets, so older guides move to
 * Swayp. Missing source data fails closed; the UI still offers an audited
 * manual override for exceptional cases.
 */
export function evaluateAliclikReschedule(
  input: {
    courier?: string | null;
    attempts?: number | null;
    serviceDate?: string | null;
  },
  now: Date = new Date(),
): AliclikRescheduleDecision {
  const today = dateKeyInTimeZone(now, "America/Lima");
  const todayUtc = new Date(`${today}T12:00:00.000Z`);
  const daysSinceSaturday = (todayUtc.getUTCDay() + 1) % 7;
  const cutoffDate = new Date(todayUtc.getTime() - daysSinceSaturday * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const result = (eligible: boolean, reason: AliclikRescheduleReason): AliclikRescheduleDecision => ({
    eligible,
    reason,
    cutoffDate,
    today,
  });

  if ((input.courier ?? "aliclik").toLowerCase() !== "aliclik") {
    return result(false, "not_aliclik");
  }
  if (input.attempts == null) return result(false, "missing_attempts");
  if (input.attempts >= ALICLIK_MAX_INTENTOS) return result(false, "three_attempts");
  if (!input.serviceDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.serviceDate)) {
    return result(false, "missing_service_date");
  }
  if (input.serviceDate < cutoffDate || input.serviceDate > today) {
    return result(false, "outside_week");
  }
  return result(true, "eligible");
}

/** Matches the operational route shown in the pending-shipment queue. Non-Aliclik
 * guides are intentionally excluded from the two route-specific options: the
 * filter answers whether an original Aliclik guide can still be managed there. */
export function matchesAliclikRouteFilter(
  input: {
    courier?: string | null;
    statusCategory?: string | null;
    attempts?: number | null;
    serviceDate?: string | null;
  },
  filter: AliclikRouteFilter,
  now: Date = new Date(),
): boolean {
  if (filter === "all") return true;
  if ((input.courier ?? "").toLowerCase() !== "aliclik" || input.statusCategory !== "pending") {
    return false;
  }

  const decision = evaluateAliclikReschedule(input, now);
  return filter === "aliclik_available" ? decision.eligible : !decision.eligible;
}

/** Los dos `reroute_outcome` que marcan una reprogramación hecha con Aliclik
 *  (la misma guía sigue en curso; no se genera una guía hija Swayp). */
export const ALICLIK_REPROGRAM_OUTCOMES = ["reprogramado_aliclik", "reprogramado_aliclik_manual"];

export type ReprogramCourier = "fenix" | "aliclik";

/** Con qué courier se reprogramó una guía — insumo del filtro "En ruta":
 *  Swayp → se generó una guía hija (`courier='fenix'`); Aliclik → la misma guía
 *  quedó con un `reroute_outcome` de reprogramación Aliclik. `null` = ni una ni
 *  otra (p. ej. una guía que pasó a En ruta sin reprogramación registrada). */
export function reprogramCourierOf(input: {
  courier?: string | null;
  reroute_outcome?: string | null;
}): ReprogramCourier | null {
  if ((input.courier ?? "").toLowerCase() === "fenix") return "fenix";
  if (input.reroute_outcome && ALICLIK_REPROGRAM_OUTCOMES.includes(input.reroute_outcome)) {
    return "aliclik";
  }
  return null;
}

function selectedUtcDateKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

/** Whether a date-only follow-up is due today (Lima) or overdue. */
export function isShipmentFollowupDue(
  nextFollowupAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const selected = selectedUtcDateKey(nextFollowupAt);
  return !!selected && selected <= dateKeyInTimeZone(now, "America/Lima");
}

/** Queue rule used by “Solo sin contactar”: untouched guides are ready now;
 * contacted guides return automatically on their scheduled follow-up date. */
export function isShipmentReadyForContact(
  contactCount: number | null | undefined,
  nextFollowupAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  return !hasShipmentContact(contactCount) || isShipmentFollowupDue(nextFollowupAt, now);
}

/** Daily queue rule used by “Solo sin contactar hoy”. A guide disappears after
 * any team member calls it today and returns on the next Lima calendar day.
 * Future programmed calls remain hidden until their selected date. */
export function isShipmentReadyForContactToday(
  todayContactCount: number | null | undefined,
  nextFollowupAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (hasShipmentContact(todayContactCount)) return false;
  return !nextFollowupAt || isShipmentFollowupDue(nextFollowupAt, now);
}

/** A programmed call must be at least the next Lima calendar day. */
export function isFutureShipmentFollowup(
  nextFollowupAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const selected = selectedUtcDateKey(nextFollowupAt);
  return !!selected && selected > dateKeyInTimeZone(now, "America/Lima");
}

/**
 * Una fecha de entrega informada por el courier no puede ser de AYER.
 *
 * A diferencia de una llamada programada, HOY sí vale: el motorizado puede
 * reprogramar para más tarde el mismo día. Lo que no vale es el pasado, que es
 * lo que el formulario aceptaba sin decir nada.
 */
export function isTodayOrLaterDelivery(
  deliveryDate: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const selected = selectedUtcDateKey(deliveryDate);
  return !!selected && selected >= dateKeyInTimeZone(now, "America/Lima");
}

/** Build equivalent phone tokens for the Envíos global search. Shipment phones
 * are normally stored as 51 + 9 digits, but operators commonly paste the local
 * number or a formatted WhatsApp number. */
export function shipmentSearchTerms(query: string): {
  text: string;
  phoneTerms: string[];
} {
  const text = query.trim().replace(/[,()*%]/g, "").replace(/\s+/g, " ");
  const digits = query.replace(/\D/g, "");
  const phoneTerms = new Set<string>();

  if (digits.length >= 6 && !/[a-z]/i.test(query)) {
    phoneTerms.add(digits);
    if (digits.length === 9) phoneTerms.add(`51${digits}`);
    if (digits.startsWith("51") && digits.length === 11) phoneTerms.add(digits.slice(2));
  }

  return { text, phoneTerms: [...phoneTerms] };
}

/**
 * Los filtros del buscador de Repro Provincia (owner, 10-12-2026: «necesito que el buscador me permita buscar por
 * celular, nombre, guía, y no sé qué otra cosa más puede ser»), para `.or()` de PostgREST. Busca el texto en:
 *   · la guía (`guide_code`: AUR5X… de Aliclik, KENKU-KP… de GF), la guía Swayp (`swayp_guide`, 5000…), el número de
 *     pedido de Aliclik (`external_order_number`), el código de salida (`output_code`, KP…-S02) y el tracking de Olva;
 *   · el pedido (`order_name`, con o sin «#»);
 *   · el celular, también con o sin el 51 (`shipmentSearchTerms`);
 *   · el nombre del cliente: el texto entero y, con varias palabras, todas en cualquier orden («quispe ana»).
 * El texto ya viene sin `, ( ) * %` (`shipmentSearchTerms`), que romperían el `.or()`. Puro.
 */
/**
 * Cuándo cambió el pedido en Aliclik por última vez, para la cola de Repro Provincia (owner, 10-12-2026: «aquí me
 * falta la fecha de la última actualización de Aliclik»): «hoy 17:35», «ayer 08:20» o «lun 07/12 18:20», en hora de
 * Lima. Sale del `updatedAt` de la API (`api_updated_at`); sin él, del último reporte importado (`last_report_at`).
 * Null si la guía no es de Aliclik o no hay fecha. Puro.
 */
export function aliclikUpdatedLabel(
  shipment: { courier?: string | null; api_updated_at?: string | null },
  nowMs: number = Date.now(),
): string | null {
  if (shipment.courier !== "aliclik") return null;
  // Solo el `updatedAt` de Aliclik: `last_report_at` es cuándo miramos nosotros
  // (el Excel lo pone en la hora de la subida), no cuándo cambió el pedido (MOM §11).
  const t = Date.parse(shipment.api_updated_at ?? "");
  if (!Number.isFinite(t)) return null;
  const day = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Lima" });
  const hour = new Date(t).toLocaleTimeString("es-PE", { timeZone: "America/Lima", hour: "2-digit", minute: "2-digit", hour12: false });
  if (day(t) === day(nowMs)) return `hoy ${hour}`;
  if (day(t) === day(nowMs - 86_400_000)) return `ayer ${hour}`;
  const weekday = new Date(t).toLocaleDateString("es-PE", { timeZone: "America/Lima", weekday: "short" }).replace(".", "");
  // «07/12» armado a mano: el formato de fecha de es-PE da «7/12» en algunos entornos.
  const [, mm, dd] = day(t).split("-");
  return `${weekday} ${dd}/${mm} ${hour}`;
}

export function shipmentSearchFilters(query: string): string[] {
  const { text, phoneTerms } = shipmentSearchTerms(query);
  if (text.length < 2) return [];
  const like = `%${text}%`;
  const filters = [
    `guide_code.ilike.${like}`,
    `swayp_guide.ilike.${like}`,
    `external_order_number.ilike.${like}`,
    `output_code.ilike.${like}`,
    `olva_tracking.ilike.${like}`,
    `order_name.ilike.${like}`,
    `customer_phone.ilike.${like}`,
    `customer_name.ilike.${like}`,
    ...phoneTerms.map((phone) => `customer_phone.ilike.%${phone}%`),
  ];
  // El nombre en otro orden o con una palabra de por medio: todas las palabras, cada una en cualquier parte.
  const words = [...new Set(text.toLowerCase().split(" ").filter((w) => w.length >= 2 && !/\d/.test(w)))].slice(0, 4);
  if (words.length >= 2) filters.push(`and(${words.map((w) => `customer_name.ilike.%${w}%`).join(",")})`);
  return filters;
}

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// ---------------------------------------------------------------------------
// City normalization for Swayp coverage. Collapses "Juliaca/Puno", accents and
// casing to coverage keys. Real gating uses the fenix_stock table; FENIX_CITIES
// is just the known coverage set (extensible later).
// ---------------------------------------------------------------------------

// El orden importa dos veces: es el del desplegable de Stock Swayp y es el que
// `normalizeCity` recorre para quedarse con el PRIMER token que encuentre. Por
// eso `juliaca` va antes que `puno` —«Juliaca/Puno» tiene que resolver a
// juliaca— y por eso las ciudades nuevas se agregan al final: cualquier otro
// sitio podría cambiar a qué clave resuelve una dirección que hoy ya funciona.
export const FENIX_CITIES = [
  "huancayo",
  "juliaca",
  "puno",
  "cusco",
  "arequipa",
  "trujillo",
  "ica",
  "piura",
  "chimbote",
  "chiclayo",
  // Al final, como manda el comentario de arriba. `lima` antes que `callao`
  // por la misma razón que `juliaca` va antes que `puno`: «Lima - Callao»
  // tiene que resolver a lima.
  "lima",
  "callao",
];

/**
 * Localidades que Swayp SÍ atiende pero desde el almacén de otra ciudad.
 *
 * No son ciudades de `FENIX_CITIES` —no hay stock propio ahí— sino destinos que
 * el reparto cubre desde el almacén al que apuntan. Sin esta tabla el envío cae
 * a su propia clave (`chupaca`), que no existe en `fenix_stock`, y la guía sale
 * como «Fuera de cobertura» aunque Swayp llegue perfectamente: el almacén que la
 * atiende está en la lista, pero nada lo conectaba con el destino.
 *
 * La ciudad VISIBLE no se toca: el paquete va a Chupaca, no a Huancayo. Esto
 * solo resuelve contra qué stock se compara y si hay cobertura.
 *
 * `puno → juliaca` vivía suelto en `fenixStockCityKey` y es el mismo caso, así
 * que se muda aquí. Diferencia: `puno` además está en `FENIX_CITIES`, mientras
 * que las localidades nuevas solo existen como alias.
 *
 * Para ampliarla hace falta saber qué reparte Swayp desde cada almacén; no se
 * deduce de la distancia. Confirmado con la operación (2026-08-15): Chepén y
 * Chala NO tienen cobertura, pese a estar cerca de un almacén. Jauja tampoco la
 * tenía entonces; desde el 07-11-2026 está en la lista de Swayp de Junín y entra
 * por `SWAYP_HUANCAYO_DISTRICTS`, no como ciudad.
 */
export const FENIX_CITY_ALIASES: Record<string, string> = {
  puno: "juliaca",
  chupaca: "huancayo",
  "san roman": "juliaca",
  // Swayp tiene UNA bodega en Lima y ninguna en el Callao: el Callao se
  // despacha desde ahí, con el stock de ahí. El destino sí es propio (tabla
  // `callao` en ubigeo.ts), como pasa con Puno.
  callao: "lima",
};

/** Normalize a raw city/district label to a coverage key (lowercase, no accents). */
export function normalizeCity(raw: string | null | undefined): string {
  if (!raw) return "";
  let s = stripAccents(String(raw).trim().toLowerCase());
  s = s.replace(/\s+/g, " ");
  // "Juliaca/Puno", "Juliaca - Puno" → match the first known city token present
  for (const city of FENIX_CITIES) {
    if (s === city || new RegExp(`(^|[^a-z])${city}([^a-z]|$)`).test(s)) return city;
  }
  // Y después las localidades satélite, para que «Yanacancha, Chupaca» resuelva
  // igual que «Chupaca» a secas. Van DESPUÉS a propósito: una etiqueta que
  // nombre a las dos —«Juliaca, San Román»— tiene que quedarse con la ciudad
  // real, no con la provincia.
  for (const alias of Object.keys(FENIX_CITY_ALIASES)) {
    if (s === alias || new RegExp(`(^|[^a-z])${alias}([^a-z]|$)`).test(s)) return alias;
  }
  return s;
}

/**
 * Almacén del que tira una localidad. Es la clave con la que se compara el
 * stock y con la que se decide la cobertura; la ciudad visible sigue siendo la
 * del destino.
 */
export function fenixWarehouseKey(city: string | null | undefined): string {
  const normalized = normalizeCity(city);
  return FENIX_CITY_ALIASES[normalized] ?? normalized;
}

/** Is this (normalized) city in the Swayp coverage set? */
export function isFenixCity(city: string | null | undefined): boolean {
  return FENIX_CITIES.includes(fenixWarehouseKey(city));
}

/**
 * Los destinos de Junín que Swayp reparte desde la bodega de Huancayo: la lista
 * de su panel («Ciudad de Destino», JUNIN), confirmada por el owner el
 * 07-11-2026 con #KP202768 («es a todos estos donde tiene cobertura swayp»).
 * Distrito → su provincia.
 *
 * CHUPACA NO ESTÁ, y es a propósito (26-12-2026, #KP210314). El owner dice que
 * Swayp la tiene, pero su API contestó «No se encontraron datos para la ciudad
 * 120901». Mientras tanto sigue como satélite de Huancayo: una persona puede
 * intentar la guía (`buildSwaypGuideInput` la saca de Huancayo), y el agente de
 * voz y los automáticos no la ofrecen porque no tiene bodega propia. Cuando una
 * guía a Chupaca salga, se agrega aquí.
 *
 * Hace falta porque la dirección de Shopify trae el distrito («El Tambo») y el
 * departamento («Junín»), casi nunca la provincia: «Huancayo» no aparece en
 * ningún lado y la cobertura caía a «el tambo», que no existe, aunque Swayp ya
 * había entregado ahí. Con la provincia sí venía bien (los de Aliclik).
 *
 * Resuelven a la ciudad `huancayo` con su distrito: así salen el stock, el
 * remitente y la bodega de origen de Huancayo, y el ubigeo exacto del distrito
 * (los de otras provincias están en la tabla de Huancayo, como Sullana en la de
 * Piura). Solo con el departamento Junín o su propia provincia al lado: «Chilca»
 * también es un distrito de Cañete. Lo que no está aquí (Chupaca, Sicaya, San
 * Jerónimo de Tunán…) sigue como estaba.
 */
export const SWAYP_HUANCAYO_DISTRICTS: Readonly<Record<string, string>> = {
  ahuac: "chupaca",
  chilca: "huancayo",
  chupuro: "huancayo",
  concepcion: "concepcion",
  "el tambo": "huancayo",
  hualhuas: "huancayo",
  "huamancaca chico": "chupaca",
  huancan: "huancayo",
  huancayo: "huancayo",
  huayucachi: "huancayo",
  ingenio: "huancayo",
  jauja: "jauja",
  matahuasi: "concepcion",
  orcotuna: "concepcion",
  pilcomayo: "huancayo",
  quilcas: "huancayo",
  sapallanga: "huancayo",
  "tres de diciembre": "chupaca",
  viques: "huancayo",
};

/** ¿Es un destino de la lista de Swayp en Junín, con el departamento o su provincia al lado? */
function swaypHuancayoDistrict(district: string | null | undefined, province: string | null | undefined): boolean {
  const d = normalizeDistrict(district);
  const home = SWAYP_HUANCAYO_DISTRICTS[d];
  if (!home) return false;
  const p = normalizeDistrict(province);
  return /(^|[^a-z])junin([^a-z]|$)/.test(p) || p === home;
}

/**
 * Coverage key of a destination given its raw address parts, the same rule the
 * Aliclik import and the address editor apply: scan the combined
 * distrito + provincia/departamento label for a known Swayp city token; when
 * none is present fall back to the normalized district (an uncovered key).
 * In Shopify's Peru convention `district` = shippingAddress.city and
 * `province` = shippingAddress.province (departamento). Los destinos de Junín
 * de la lista de Swayp van antes: resuelven a Huancayo (`SWAYP_HUANCAYO_DISTRICTS`).
 * Pure.
 */
export function deriveFenixCoverageCity(
  district: string | null | undefined,
  province: string | null | undefined,
): string {
  if (swaypHuancayoDistrict(district, province)) return "huancayo";
  const combined = normalizeCity([district, province].filter(Boolean).join(" "));
  return isFenixCity(combined) ? combined : normalizeCity(district);
}

/**
 * ¿La localidad que trajo el courier contradice la dirección que puso el cliente
 * en Shopify? El Excel de Aliclik manda sobre `city`/`district` del envío, pero
 * la fuente de verdad de a dónde va el paquete es la dirección de Shopify. Si el
 * courier dice "cusco" y Shopify dice "Juliaca · Puno", el envío sale a la ciudad
 * equivocada — y la cobertura Swayp se decide con el dato malo.
 *
 * Se compara la CLAVE DE COBERTURA de cada lado, no el texto crudo, para no
 * gritar por diferencias de forma: "Wanchaq" + "Cusco" y "cusco" dan la misma
 * clave. Tampoco marca cuando una contiene a la otra ("juliaca" vs
 * "juliaca san roman"). Sin dato de un lado no hay conflicto que reportar. Pura.
 */
export function localityMismatch(
  shipmentCity: string | null | undefined,
  shopifyCity: string | null | undefined,
  shopifyProvince: string | null | undefined,
): boolean {
  const courier = normalizeCity(shipmentCity);
  const shopify = deriveFenixCoverageCity(shopifyCity, shopifyProvince);
  if (!courier || !shopify || courier === shopify) return false;
  return !courier.includes(shopify) && !shopify.includes(courier);
}

// The specific districts Swayp serves within each covered city. Used to
// pre-select the district filter by default (the "routable" districts). City
// (cercado) forms are stored bare so a district cell of just "Arequipa" matches.
export const FENIX_DISTRICTS = [
  // Arequipa
  "jose luis bustamante y rivero", "cerro colorado", "alto selva alegre", "yanahuara",
  "sachaca", "tiabaya", "jacobo hunter", "paucarpata", "arequipa", "sabandia", "socabaya",
  // Trujillo
  "florencia de mora", "el porvenir", "trujillo", "victor larco herrera", "la esperanza",
  "huanchaco", "laredo", "moche", "salaverry",
  // Cusco
  "san sebastian", "san jeronimo", "wanchaq", "santiago", "cusco",
  // Juliaca / Puno
  "juliaca", "san miguel", "puno", "ayaviri",
];

/** Normalize a district label for comparison (lowercase, no accents, collapsed). */
export function normalizeDistrict(raw: string | null | undefined): string {
  if (!raw) return "";
  return stripAccents(String(raw).trim().toLowerCase()).replace(/\s+/g, " ");
}

/** Whether a district is in the Swayp-served set (tolerant: handles "(cercado)"
 *  and longer official names like "… y Rivero"). */
export function isFenixDistrict(raw: string | null | undefined): boolean {
  const d = normalizeDistrict(raw);
  if (!d) return false;
  return FENIX_DISTRICTS.some((c) => d === c || d.startsWith(c) || c.startsWith(d));
}

export interface FenixDeliverySchedule {
  hours: string;
  note?: string;
}

const AREQUIPA_SHORT_SCHEDULE_DISTRICTS = [
  "cayma",
  "cerro colorado",
  "tiabaya",
  "socabaya",
  "characato",
  "sabandia",
  "sachaca",
  "jacobo hunter",
];

const AREQUIPA_LONG_SCHEDULE_DISTRICTS = [
  "arequipa",
  "cercado",
  "cercado de arequipa",
  "yanahuara",
  "jose luis bustamante y rivero",
  "alto selva alegre",
  "miraflores",
  "mariano melgar",
  "paucarpata",
];

function belongsToDistrictGroup(district: string, group: string[]): boolean {
  if (!district) return false;
  return group.some(
    (candidate) =>
      district === candidate ||
      district.startsWith(`${candidate} `) ||
      candidate.startsWith(`${district} `),
  );
}

/** Operational delivery hours supplied by Swayp. District takes precedence in
 * cities whose schedule changes within the same province. */
export function getFenixDeliverySchedule(
  city: string | null | undefined,
  district: string | null | undefined,
): FenixDeliverySchedule | null {
  const normalizedCity = normalizeCity(city);
  const normalizedDistrict = normalizeDistrict(district);

  if (normalizedCity === "huancayo") return { hours: "9 a. m.–6 p. m." };
  if (normalizedCity === "trujillo") return { hours: "9 a. m.–5 p. m." };
  if (normalizedCity === "juliaca") return { hours: "9 a. m.–4 p. m." };

  if (normalizedCity === "cusco") {
    if (belongsToDistrictGroup(normalizedDistrict, ["san sebastian", "san jeronimo"])) {
      return { hours: "10 a. m.–1 p. m." };
    }
    if (
      !normalizedDistrict ||
      belongsToDistrictGroup(normalizedDistrict, ["cusco", "wanchaq", "santiago"])
    ) {
      return { hours: "9 a. m.–4 p. m." };
    }
    return null;
  }

  if (normalizedCity === "arequipa") {
    if (belongsToDistrictGroup(normalizedDistrict, AREQUIPA_SHORT_SCHEDULE_DISTRICTS)) {
      return { hours: "9 a. m.–1 p. m.", note: "Sin express ni retorno" };
    }
    if (belongsToDistrictGroup(normalizedDistrict, AREQUIPA_LONG_SCHEDULE_DISTRICTS)) {
      return { hours: "9 a. m.–6 p. m.", note: "No aplica los sábados" };
    }
    return { hours: "Confirmar según distrito" };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Gestión decision flow — 2 «No contesta» en días distintos en Pendiente.
//
//   Pendiente:  no_contesta → Intento 1 ; el 2º (otro día) → Anulado y fin
//               (un 2º «No contesta» el MISMO día de Lima no suma: se anota)
//               confirma    → En ruta (sale a reparto Swayp, mismo intento)
//               cancela     → Anulado
//   En ruta:    no_contesta → vuelve a Pendiente al mismo intento
//               cancela     → Anulado
//
// UNA SOLA PUERTA A «ENTREGADO». La llamada de gestión NO cierra guías como
// entregadas: eso lo dice el courier —«Registrar resultado del courier» para
// Swayp (`courierReportTransition`), la API o el Excel para Aliclik—. Hasta
// el 12-09-2026 existía la disposición «Entregado (Swayp)» aquí, y era una
// segunda forma de cerrar una guía que el courier no había cerrado, incluso
// una que nunca salió del almacén.
// ---------------------------------------------------------------------------

/**
 * Cuántos «No contesta» cierran una incidencia de Repro Provincia.
 *
 * Owner, 11-12-2026: «basta con 2 intentos en días distintos y ahí quedó»
 * («por la cantidad tampoco podemos estar llamando muchas veces la misma
 * incidencia»). Eran 7. Cada día de Lima cuenta una vez
 * (`noAnswerCountedToday`); el que llega al tope anula la guía y descarta la
 * recuperación (`REPRO_NO_ANSWER_CLOSE_REASON`): no vuelve a la cola.
 */
export const MAX_INTENTOS = 2;

/** El motivo del descarte cuando se agotan los «No contesta» (MOM §11). */
export const REPRO_NO_ANSWER_CLOSE_REASON = `No contestó en ${MAX_INTENTOS} días distintos (Repro Provincia).`;

/**
 * ¿Ya se contó hoy un «No contesta» en esta guía? Es la fila `call` que deja
 * `nextShipmentTransition` con `new_status = pendiente` (solo «No contesta» la
 * escribe así; «programar» deja nulo y el agente de voz también). El día es el
 * de Lima.
 */
export function noAnswerCountedToday(
  calls: readonly { kind?: string | null; new_status?: string | null; occurred_at?: string | null }[],
  now: Date = new Date(),
): boolean {
  const { startIso, endIso } = limaCalendarDayBounds(now);
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  return calls.some((c) => {
    if (c.kind !== "call" || c.new_status !== "pendiente") return false;
    const t = Date.parse(c.occurred_at ?? "");
    return Number.isFinite(t) && t >= start && t < end;
  });
}

/** Con `attempts` contados, ¿el próximo «No contesta» cierra la guía? */
export function noAnswerClosesGuide(attempts: number | null | undefined): boolean {
  return (attempts ?? 0) + 1 >= MAX_INTENTOS;
}

/** The disposition an agent records at the end of a gestión call. */
export type RerouteDisposition =
  | "confirma" // customer confirmed → goes out with Swayp (en_ruta)
  | "programar" // customer asks for a later call; keep state + intento
  | "no_contesta" // no answer
  | "cancela"; // customer cancels / refuses → anulado

export interface ShipmentTransition {
  status: string; // the delivery_status to set
  attempts: number; // the intento counter after this call
  deliveredSource: "fenix" | null; // set when it becomes entregado via gestión
  closed: boolean; // terminal → drop claim + clear follow-up
}

/**
 * Decide the next shipment state from a gestión disposition. `current` is the
 * current delivery_status (pendiente | en_ruta) and `attempts` the current
 * intento counter (0 = ingestión).
 */
export function nextShipmentTransition(
  current: string,
  disposition: RerouteDisposition,
  attempts: number,
): ShipmentTransition {
  const inRoute = current === "en_ruta";
  switch (disposition) {
    case "cancela":
      return { status: "anulado", attempts, deliveredSource: null, closed: true };
    case "confirma":
      // customer accepts → out for delivery with Swayp (keep the intento reached)
      return { status: "en_ruta", attempts, deliveredSource: null, closed: false };
    case "programar":
      // A real contact that only schedules the next conversation. Do not make
      // it look like a failed attempt and do not change an in-route shipment.
      return { status: current, attempts, deliveredSource: null, closed: false };
    case "no_contesta":
    default:
      if (inRoute) {
        // Swayp couldn't reach them → back to the queue at the SAME intento
        return { status: "pendiente", attempts, deliveredSource: null, closed: false };
      }
      // pending: advance the intento; the MAX_INTENTOS-th no-answer gives up → anulado
      {
        const next = attempts + 1;
        if (next >= MAX_INTENTOS) {
          return { status: "anulado", attempts: MAX_INTENTOS, deliveredSource: null, closed: true };
        }
        return { status: "pendiente", attempts: next, deliveredSource: null, closed: false };
      }
  }
}

// ---------------------------------------------------------------------------
// Resultado del reporte Swayp — traduce lo que informa el courier a nuestros
// estados internos. La asesora nunca debe elegir directamente `transferido`:
// ese estado se reserva para la guía anterior cuando el sistema crea una hija.
// ---------------------------------------------------------------------------

export const COURIER_REPORT_RESULTS = [
  {
    code: "entregado",
    label: "Entregado",
    optionLabel: "Entregado — cerrar la guía",
    effect: "La guía quedará cerrada como Entregada por Swayp.",
    resultingStatus: "entregado",
    requiresDate: false,
    requiresNote: false,
  },
  {
    code: "no_contesta",
    label: "No contesta",
    optionLabel: "No contesta — volver a gestión",
    effect: "La guía volverá a Pendiente para contactar al cliente; no suma un intento de llamada.",
    resultingStatus: "pendiente",
    requiresDate: false,
    requiresNote: false,
  },
  {
    code: "reprogramado",
    label: "Reprogramado por Swayp",
    optionLabel: "Reprogramado — indicar nueva fecha",
    effect: "La guía continuará En ruta con una nueva fecha de entrega.",
    resultingStatus: "en_ruta",
    requiresDate: true,
    requiresNote: false,
  },
  {
    code: "en_ruta",
    label: "Sigue en ruta / enviado a provincia",
    optionLabel: "Sigue en ruta / enviado a provincia",
    effect: "La guía continuará En ruta sin cambiar la fecha registrada.",
    resultingStatus: "en_ruta",
    requiresDate: false,
    requiresNote: false,
  },
  {
    code: "cancelado",
    label: "Cancelado o rechazado",
    optionLabel: "Cancelado / rechazado — anular la guía",
    effect: "La guía quedará Anulada y saldrá de la gestión activa.",
    resultingStatus: "anulado",
    requiresDate: false,
    requiresNote: true,
  },
] as const;

export type CourierReportResult = (typeof COURIER_REPORT_RESULTS)[number]["code"];

/** An active Swayp dispatch must receive the motorizado/courier outcome before
 * the customer-management flow can create another reprogramming. */
export function shipmentRequiresCourierResult(
  courier: string | null | undefined,
  deliveryStatus: string | null | undefined,
): boolean {
  return courier === "fenix" && deliveryStatus === "en_ruta";
}

/**
 * ¿Swayp informa el resultado de esta guía por su API? (08-10-2026)
 *
 * «Registrar resultado del courier» nació en julio, cuando Fénix no le decía
 * nada a Kapta y alguien escribía lo que reportaba el motorizado. Desde el
 * 29-09-2026 el barrido lee cada guía con número de Swayp cada media hora
 * (§11.2): la entrega, la cancelación, la devolución y la novedad llegan solas.
 * Con número emitido por Swayp, pedirlo como «Obligatorio» repetía lo que
 * Swayp ya dijo —y sin ofrecer «Devolución», así que parecía que faltaba el
 * estado (#KP135202)—.
 *
 * Desde que nace, no desde la primera lectura (08-10-2026): la guía nueva de
 * #KP135202 se creó a las 10:25 y, antes de que el barrido la leyera, alguien
 * registró «No contesta» en el recuadro viejo; se perdió la fecha del reenvío.
 * El barrido lee toda guía viva con número de Swayp, así que el número basta.
 */
export function swaypInformsByApi(s: { courier?: string | null; swayp_guide?: string | null }): boolean {
  return s.courier === "fenix" && Boolean(s.swayp_guide);
}

/**
 * Resultados que no se registran a mano en una guía que Swayp informa por API.
 * «No contesta» la pasaría a Pendiente, y la siguiente lectura la devolvería a
 * En ruta mientras Swayp diga reparto o novedad: la gestión se perdía sola en
 * media hora. Ahí lo que toca es resolver la novedad en Swayp.
 */
export const SWAYP_API_MANUAL_EXCLUDED: ReadonlySet<CourierReportResult> = new Set<CourierReportResult>(["no_contesta"]);

/**
 * La segunda mitad de la chapa de una guía Swayp viva: lo que la lista no puede
 * decir con `en_ruta` solo. El paquete puede ir a entregarse, esperar una
 * instrucción o venir de vuelta, y los tres se guardan `en_ruta`.
 */
export function swaypLiveSubState(s: {
  courier?: string | null;
  delivery_status: string;
  swayp_state?: number | null;
}): string | null {
  if (s.courier !== "fenix" || s.delivery_status !== "en_ruta") return null;
  if (s.swayp_state === 8) return "en devolución";
  if (s.swayp_state === 6) return "con novedad";
  return null;
}

/** Lo que informó Swayp de una guía viva, en palabras, y qué toca hacer. */
export function swaypReadingSummary(
  state: number | null | undefined,
  opts: { canResend: boolean },
): { estado: string; detalle: string; siguiente: string } {
  const nombre = state != null ? SWAYP_STATES[state] : undefined;
  const estado = nombre ? `${nombre} (${state})` : "Sin estado reconocido";
  switch (state) {
    case 1:
    case 2:
    case 3:
      return { estado, detalle: "Todavía está en la bodega de Swayp.", siguiente: "Nada que registrar: Swayp avisa cuando salga." };
    case 4:
    case 5:
      return { estado, detalle: "El mensajero la tiene y va a entregarla.", siguiente: "Nada que registrar: la entrega o la novedad llegan solas." };
    case 6:
      return {
        estado,
        detalle: "El mensajero espera una instrucción.",
        siguiente: "Habla con la clienta y resuelve la novedad: Swayp reprograma, cambia la dirección o la devuelve.",
      };
    case 8:
      return {
        estado,
        detalle: "Swayp no entregó y el paquete vuelve a su bodega.",
        siguiente: opts.canResend
          ? "Si la clienta lo quiere, reenvíalo con «Reenviar por Swayp». Si la devolución fue un error, resuelve la novedad para que vuelva a reparto."
          : "Si la devolución fue un error, resuelve la novedad para que vuelva a reparto.",
      };
    default:
      return { estado, detalle: "Swayp informó un estado que Kapta no traduce.", siguiente: "Revísala en el panel de Swayp." };
  }
}

export interface CourierReportTransition {
  status: "pendiente" | "en_ruta" | "entregado" | "anulado";
  outcome: string;
  deliveredSource: "fenix" | null;
  closed: boolean;
  clearScheduledDate: boolean;
}

/** Pure transition used by the individual report-entry flow. It deliberately
 * allows a courier correction to reopen an incorrectly closed Swayp guide
 * (e.g. Anulado → No contesta → Pendiente), while `transferido` is blocked by
 * the server action because its active result belongs on the child guide. */
export function courierReportTransition(result: CourierReportResult): CourierReportTransition {
  switch (result) {
    case "entregado":
      return {
        status: "entregado",
        outcome: "courier_entregado",
        deliveredSource: "fenix",
        closed: true,
        clearScheduledDate: true,
      };
    case "no_contesta":
      return {
        status: "pendiente",
        outcome: "courier_no_contesta",
        deliveredSource: null,
        closed: false,
        clearScheduledDate: true,
      };
    case "reprogramado":
      return {
        status: "en_ruta",
        outcome: "courier_reprogramado",
        deliveredSource: null,
        closed: false,
        clearScheduledDate: false,
      };
    case "en_ruta":
      return {
        status: "en_ruta",
        outcome: "courier_en_ruta",
        deliveredSource: null,
        closed: false,
        clearScheduledDate: false,
      };
    case "cancelado":
      return {
        status: "anulado",
        outcome: "courier_cancelado",
        deliveredSource: null,
        closed: true,
        clearScheduledDate: true,
      };
  }
}

// ---------------------------------------------------------------------------
// Claim / lock — "Tomar envío", one at a time, auto-released after a TTL.
// Same shape as leads (CLAIM_TTL_MINUTES / isClaimActive).
// ---------------------------------------------------------------------------

export const CLAIM_TTL_MINUTES = 10;
/** Refresh an open drawer's reservation well before the 10-minute TTL. */
export const SHIPMENT_CLAIM_HEARTBEAT_MS = 4 * 60_000;

export function isClaimActive(
  claimedAt: string | Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!claimedAt) return false;
  const t = typeof claimedAt === "string" ? new Date(claimedAt) : claimedAt;
  return now.getTime() - t.getTime() < CLAIM_TTL_MINUTES * 60_000;
}

// ---------------------------------------------------------------------------
// Re-import reconciliation — a re-imported report must NOT reset progress the
// team already made (a confirmed guide En ruta, an intento advance). We keep the
// status that is "further along". El importador de Aliclik deriva el estado del
// reporte (ESTADO ENTREGA + DESPACHO), así que ahora puede traer `pendiente`,
// `en_ruta` (POR ENTREGAR ya despachado, RECHAZADO/NO CONTESTA/REPROGRAMADO),
// `anulado` (CANCELADO/ANULADO/RECHAZADO/DEVUELTO) o `entregado`. La precedencia
// sigue protegiendo el trabajo del equipo: un terminal (entregado/anulado) manda
// y nunca se reabre por un reporte posterior, y `en_ruta` no puede regresar a
// `pendiente`. La guía madre transferida a una hija Swayp queda en `transferido`
// (rango máximo), a salvo de un CANCELADO tardío de Aliclik.
// ---------------------------------------------------------------------------

const STATUS_PRECEDENCE: Record<string, number> = {
  pendiente: 1,
  en_ruta: 2,
  anulado: 3,
  entregado: 3,
  transferido: 4,
};

/** Lifecycle rank used to reconcile a re-imported status (0 = unknown). */
export function statusPrecedence(code: string | null | undefined): number {
  return (code && STATUS_PRECEDENCE[code]) || 0;
}

/**
 * Reconcile the delivery status when re-importing an existing guide: the report
 * only wins if it is strictly further along than what we already have. This
 * preserves agent progress (`en_ruta` survives a report that still says
 * `pendiente`), lets a fresh `entregado` close the guide, and never reopens a
 * terminal (entregado/anulado) state.
 */
export function reconcileDeliveryStatus(existing: string | null | undefined, incoming: string): string {
  if (!existing) return incoming;
  return statusPrecedence(incoming) > statusPrecedence(existing) ? incoming : existing;
}

// ---------------------------------------------------------------------------
// La API manda sobre el Excel.
//
// Las dos fuentes describen la misma guía, pero no valen lo mismo. La API se
// consulta sola cada 20 minutos y devuelve el estado de AHORA con su `updatedAt`.
// El Excel es una foto que alguien exporta y sube a mano: puede tener horas o
// días, puede subirse dos veces, y el archivo repite la guía por ítem con filas
// que se contradicen entre sí. Cuando difieren, la que describe el presente es
// la API.
//
// Solo con la precedencia de `reconcileDeliveryStatus` no alcanzaba: como
// `anulado` (rango 3) supera a `en_ruta` (rango 2), un Excel viejo podía CERRAR
// una guía que la API acababa de reportar viva. El estado no retrocedía —pero
// avanzaba hacia el lugar equivocado, y un terminal no se reabre.
//
// LA PROPIEDAD CADUCA, y eso es deliberado. Si la API dejara de conocer una guía
// —Aliclik la saca de su retención, o deja de responder— una propiedad perpetua
// la congelaría para siempre sin forma de corregirla. Pasada la ventana, el
// Excel vuelve a ser autoridad. Con el barrido cada 20 minutos, una guía que la
// API sigue viendo nunca se acerca a ese límite.
//
// El Excel conserva TODO lo demás: dirección, producto, intentos, importe a
// cobrar. Lo único que cede es el estado de entrega.
// ---------------------------------------------------------------------------

/** Días que la API conserva la autoridad sobre el estado tras su última lectura. */
export const API_OWNERSHIP_DAYS = 7;

/** ¿Hay una lectura de API lo bastante reciente como para que mande ella? */
export function apiOwnsDeliveryStatus(
  apiReportAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!apiReportAt) return false;
  const seenAt = Date.parse(apiReportAt);
  if (Number.isNaN(seenAt)) return false;
  const age = now.getTime() - seenAt;
  // Una lectura con fecha futura (reloj desfasado) sigue siendo una lectura:
  // lo que descalifica es la vejez, no venir del futuro.
  return age <= API_OWNERSHIP_DAYS * 86_400_000;
}

/**
 * Un intento fallido (NO CONTESTA) devuelve la guía a la cola de llamadas.
 *
 * POR QUÉ EXISTE. Una guía que reprogramamos queda "En ruta". Si el courier
 * sale ese día y no encuentra a la clienta, sin esta regla se quedaría En ruta
 * para siempre: nadie la vuelve a llamar, se agota la ventana de reprogramación
 * de Aliclik y el paquete se devuelve a Lima con el flete a cargo nuestro. Es la
 * única transición que RETROCEDE, y por eso no puede vivir en la precedencia
 * monotónica: se decide aquí, con la fecha.
 *
 * LA GUARDA DE FECHA es lo que la hace segura. Solo reabre si el intento ocurrió
 * EN O DESPUÉS del día que agendamos: así un reporte rezagado —que trae el
 * "no contesta" del intento viejo, anterior a la reprogramación— no deshace una
 * reprogramación que todavía no le toca. Sin fecha del intento no se reabre
 * (falla del lado seguro); sin fecha agendada sí, porque no hay nada que
 * proteger.
 *
 * Pure.
 */
export function reopensForFailedAttempt(input: {
  existingStatus: string | null | undefined;
  attemptFailed: boolean;
  /** Día del intento, 'YYYY-MM-DD'. */
  attemptDate: string | null | undefined;
  /** Lo que agendamos nosotros (`next_followup_at`, ISO). */
  scheduledFor: string | null | undefined;
}): boolean {
  if (!input.attemptFailed) return false;
  // Solo las que ESTÁN en reparto: una pendiente ya está en la cola, y una
  // terminal (entregada/anulada/transferida) no se reabre por un intento.
  if (input.existingStatus !== "en_ruta") return false;

  const scheduled = input.scheduledFor?.slice(0, 10) || null;
  if (!scheduled) return true;
  const attempt = input.attemptDate?.slice(0, 10) || null;
  if (!attempt) return false;
  return attempt >= scheduled;
}

/**
 * El estado que queda tras cruzar un intento fallido con lo que ya tiene la guía.
 *
 * `reopensForFailedAttempt` mete la guía en la cola (`en_ruta` → `pendiente`).
 * Esta función añade la otra mitad, sin la cual la primera REBOTA: un NO
 * CONTESTA nunca la SACA de la cola. Sin esto, el mismo snapshot leído dos
 * veces —y el barrido de la API relee TODO cada 20 minutos— hacía el viaje de
 * ida y vuelta: la primera lectura reabría (`pendiente`), la segunda veía una
 * guía `pendiente` con un estado `en_ruta` entrante y la avanzaba por la
 * precedencia monotónica, la tercera volvía a reabrir… Medido el 11-09-2026:
 * 90 guías con NOT_RESPOND cambiando de estado dos veces por ciclo, 430
 * eventos `courier_status` por hora de madrugada y un recálculo del Master en
 * cada vuelta, con el pedido saltando entre «por llamar» y «en reparto» sin que
 * nadie hubiera hecho nada. Antes no se veía: el barrido tardaba tanto que
 * rara vez llegaba a releer la misma guía dos veces seguidas.
 *
 * Una guía `pendiente` con un intento fallido está en la cola porque ESE
 * intento la puso ahí. Sale cuando alguien la reprograma (Envíos la pone
 * `en_ruta` con fecha) o cuando el courier reporta otra cosa (RESCHEDULED,
 * PICKED, entregado…): un estado que no sea un intento fallido avanza igual que
 * siempre.
 *
 * `incoming` es lo que la precedencia monotónica habría escrito. Pure.
 */
export function statusAfterFailedAttempt(input: {
  existingStatus: string | null | undefined;
  /** Lo que la vía (API o Excel) habría escrito sin esta regla. */
  incoming: string;
  attemptFailed: boolean;
  attemptDate: string | null | undefined;
  scheduledFor: string | null | undefined;
}): string {
  if (reopensForFailedAttempt(input)) return "pendiente";
  if (input.attemptFailed && input.existingStatus === "pendiente" && input.incoming === "en_ruta") {
    return "pendiente";
  }
  return input.incoming;
}

/** ¿El reporte observó la guía DESPUÉS que la última lectura de la API? */
export function reportSeenAfterApi(
  reportAt: string | null | undefined,
  apiReportAt: string | null | undefined,
): boolean {
  if (!reportAt || !apiReportAt) return false;
  const r = Date.parse(reportAt);
  const a = Date.parse(apiReportAt);
  if (Number.isNaN(r) || Number.isNaN(a)) return false;
  return r > a;
}

/**
 * Estado que un REPORTE importado puede escribir sobre una guía existente.
 *
 * Es el envoltorio de `reconcileDeliveryStatus` para la vía del Excel: si la API
 * habló hace poco, su estado se respeta tal cual; si no, se aplica la
 * precedencia monotónica de siempre.
 *
 * SALVO que el reporte sea MÁS RECIENTE que esa lectura. La ventana de 7 días
 * asumía que la API sigue mirando la guía, pero deja de leer algunas y entonces
 * congelaba el estado: la API mandaba con un dato viejo y el Excel —que sí vio
 * la entrega— no podía corregirlo hasta que caducara la ventana. Se veía como
 * una guía ENTREGADA en Aliclik atascada en "En ruta" mientras el resto de sus
 * campos (fecha, dirección, intentos) sí se actualizaban.
 *
 * La regla real no es "la API es mejor fuente", sino "manda quien vio la guía
 * más tarde".
 */
export function reconcileReportedDeliveryStatus(
  existing: string | null | undefined,
  incoming: string,
  apiReportAt: string | null | undefined,
  now: Date = new Date(),
  opts: { reportAt?: string | null } = {},
): string {
  const apiManda =
    apiOwnsDeliveryStatus(apiReportAt, now) && !reportSeenAfterApi(opts.reportAt, apiReportAt);
  if (existing && apiManda) return existing;
  return reconcileDeliveryStatus(existing, incoming);
}

/**
 * "Última fecha de entrega": al re-importar una guía, conserva la fecha de
 * entrega MÁS RECIENTE vista (nunca retrocede). Las fechas son ISO 'YYYY-MM-DD',
 * que ordenan cronológicamente como texto, así que el máximo léxico es el más
 * reciente. Protege contra subir un reporte viejo fuera de orden: la fecha
 * agendada por Aliclik solo avanza. Devuelve null solo si ninguna existe.
 */
export function maxDeliveryDate(
  a: string | null | undefined,
  b: string | null | undefined,
): string | null {
  const x = a?.trim() || null;
  const y = b?.trim() || null;
  if (!x) return y;
  if (!y) return x;
  return x >= y ? x : y;
}

/**
 * Suggest a Swayp guide code from the linked Shopify order + today's date
 * (DDMMYYYY), e.g. order "#KP118847" on 2026-07-01 → "#KP11884701072026".
 * Just a starting point the operator can edit before creating the guide —
 * `now` is injectable for tests.
 */
export function autoFenixGuideCode(orderName: string | null | undefined, now: Date = new Date()): string {
  if (!orderName?.trim()) return "";
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yyyy = now.getFullYear();
  return `${orderName.trim()}${dd}${mm}${yyyy}`;
}

/**
 * Guide code for a confirmed re-dispatch (reprogramación). Each confirmed
 * reprogramación must produce a NEW, unique Swayp guide — Swayp rejects
 * re-uploading a guide code it has already seen — so the code carries the
 * reprogramación date (DDMMYYYY) to disambiguate successive dispatches of the
 * same order.
 *
 * `reprogramIso` is the operator-picked date (from `<input type="date">`, encoded
 * by the client as UTC midnight). We read its UTC calendar day so the code
 * reflects the date the operator chose regardless of the server's timezone. When
 * no date is picked, falls back to `now`. Empty string when there's no order name
 * (the caller then keeps the manual "Generar guía Swayp" path). Pure.
 */
/**
 * El N° de pedido del envío, cayendo al del pedido enlazado cuando la copia
 * del envío está vacía.
 *
 * POR QUÉ HACE FALTA. `shipments.order_name` es una COPIA denormalizada de
 * `orders.name`, y hay 601 envíos vinculados donde la copia quedó vacía aunque
 * el enlace existe. Se ve raro en pantalla —el cajón muestra los productos del
 * pedido y a la vez dice "Pedido —"— pero lo caro es que **189 de ellos están
 * anulados y no se pueden reprogramar**, porque la guía Swayp se autogenera a
 * partir del número y el generador leía solo la copia.
 *
 * NO ES UNA SEGUNDA DEFINICIÓN: `orders.name` es la fuente de verdad y la copia
 * es la caché. Esto no inventa un número alternativo, lee la fuente cuando la
 * caché está fría. El backfill de la 0134 arregla los datos; esto evita que un
 * envío quede bloqueado si algún día se vuelve a escribir vacío.
 *
 * Pura, y compartida por el cajón y la acción de servidor A PROPÓSITO: que una
 * de las dos resuelva el nombre y la otra no es cómo se acaba con un botón
 * habilitado que el servidor rechaza.
 */
export function effectiveOrderName(
  shipmentOrderName: string | null | undefined,
  linkedOrderName: string | null | undefined,
): string | null {
  const own = (shipmentOrderName ?? "").trim();
  if (own) return own;
  const linked = (linkedOrderName ?? "").trim();
  return linked || null;
}

export function rescheduleGuideCode(
  orderName: string | null | undefined,
  reprogramIso: string | null | undefined,
  now: Date = new Date(),
): string {
  let date = now;
  if (reprogramIso) {
    const d = new Date(reprogramIso);
    if (!Number.isNaN(d.getTime())) {
      // rebuild at local midnight of the UTC calendar day so autoFenixGuideCode's
      // local getters yield the exact day the operator picked (server-TZ safe)
      date = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    }
  }
  return autoFenixGuideCode(orderName, date);
}

// ── Productividad del día por asesora (Repro Provincia) ──────────────────────
// Snapshot de fin de día: cuánto gestionó hoy cada persona en el módulo, para
// que puedan mandar una "foto" de su trabajo. Se arma desde shipment_calls del
// día (hora Lima). Los dos caminos de reprogramación (Aliclik y Swayp) registran
// kind='reroute'; las demás disposiciones (no contesta, cancela, programar)
// registran kind='call'. Gestiones = ambas; Reprogramadas = solo las reroute.
//
// El agente de voz (MOM §11.8) escribe con actor nulo: sus notas empiezan con
// «Agente de voz» y la salida Swayp que crea deja las dos filas `reroute` sin
// asesora. Esas filas cuentan en una fila propia, al final de la tabla. Son
// agentes que compiten: la nota «Agente de voz (Telnyx)» es el Agente Telnyx
// (Telnyx + Grok), «Agente de voz (ElevenLabs)» el Agente ElevenLabs (Telnyx +
// ElevenLabs) y el resto el Agente Daaph (Zadarma + Grok). Cualquier otra fila sin actor sigue fuera: no es de nadie.

export const VOICE_AGENT_KEY = "agente_daaph";
export const VOICE_AGENT_NAME = "Agente Daaph";
export const VOICE_AGENT_TELNYX_KEY = "agente_telnyx";
export const VOICE_AGENT_TELNYX_NAME = "Agente Telnyx";
export const VOICE_AGENT_ELEVENLABS_KEY = "agente_elevenlabs";
export const VOICE_AGENT_ELEVENLABS_NAME = "Agente ElevenLabs";

/** ¿Es la fila de un agente de voz (no de una asesora)? */
export function isVoiceAgentKey(agent: string): boolean {
  return agent === VOICE_AGENT_KEY || agent === VOICE_AGENT_TELNYX_KEY || agent === VOICE_AGENT_ELEVENLABS_KEY;
}

export interface ReproDayCall {
  agent: string | null;
  kind: string;
  newStatus: string | null; // resultado de la gestión (delivery_status resultante)
  shipmentId: string | null;
  /** El pedido de la guía: una reprogramación toca dos guías del mismo pedido. */
  orderId?: string | null;
  /** La guía figura entregada hoy (`delivery_status = 'entregado'`). */
  delivered?: boolean;
  note?: string | null;
}

/**
 * Quién firma la gestión: la asesora, el agente de voz o nadie.
 *
 * Una fila sin actor es del agente de voz sólo si su nota lo dice. Antes bastaba
 * con ser `reroute`, y el «Reintento automático Aliclik → Swayp» —que también
 * escribe `reroute` sin actor— se le contaba al Agente Daaph: el 03-10-2026 le
 * dio 21 gestiones y 6 reprogramadas con 10 llamadas y ningún «confirma». Las
 * salidas Swayp del agente llevan su firma en el motivo («… Motivo: Agente de
 * voz: la clienta aceptó el reenvío …»), así que siguen contando.
 */
export function reproDayActor(c: ReproDayCall): string | null {
  if (c.agent) return c.agent;
  const note = c.note ?? "";
  if (!note.includes("Agente de voz")) return null;
  if (note.includes("Agente de voz (ElevenLabs)")) return VOICE_AGENT_ELEVENLABS_KEY;
  return note.includes("Agente de voz (Telnyx)") ? VOICE_AGENT_TELNYX_KEY : VOICE_AGENT_KEY;
}

export interface ReproDayAgentCount {
  agent: string; // user id
  gestiones: number; // acciones de gestión (call + reroute)
  // Resultados del día (por new_status de la gestión):
  reprogramadas: number; // confirmadas → En ruta
  anuladas: number; // cliente canceló → Anulado
  entregadas: number; // marcadas Entregado en la gestión
  guias: number; // guías distintas tocadas hoy
  pedidos: number; // pedidos distintos (una reprogramación toca dos guías del mismo pedido)
  // Entrega real de lo reprogramado: las guías que salieron a En ruta y cuántas ya figuran entregadas.
  reprogramadasGuias: number;
  reprogramadasEntregadas: number;
}

/** Agrega las gestiones del día por asesor con el desglose de resultados.
 *  Pure (ordena por gestiones desc; el agente de voz al final). */
export function aggregateReproDay(calls: ReproDayCall[]): ReproDayAgentCount[] {
  type Acc = {
    gestiones: number;
    reprogramadas: number;
    anuladas: number;
    entregadas: number;
    guias: Set<string>;
    pedidos: Set<string>;
    enRuta: Set<string>;
    llegaron: Set<string>;
  };
  const map = new Map<string, Acc>();
  for (const c of calls) {
    if (c.kind !== "call" && c.kind !== "reroute") continue;
    const actor = reproDayActor(c);
    if (!actor) continue;
    const e =
      map.get(actor) ??
      { gestiones: 0, reprogramadas: 0, anuladas: 0, entregadas: 0, guias: new Set<string>(),
        pedidos: new Set<string>(),
        enRuta: new Set<string>(),
        llegaron: new Set<string>(),
      };
    e.gestiones += 1;
    if (c.newStatus === "en_ruta") e.reprogramadas += 1;
    else if (c.newStatus === "anulado") e.anuladas += 1;
    else if (c.newStatus === "entregado") e.entregadas += 1;
    if (c.shipmentId) e.guias.add(c.shipmentId);
    const pedido = c.orderId ?? c.shipmentId;
    if (pedido) e.pedidos.add(pedido);
    if (c.newStatus === "en_ruta" && c.shipmentId) {
      e.enRuta.add(c.shipmentId);
      if (c.delivered) e.llegaron.add(c.shipmentId);
    }
    map.set(actor, e);
  }
  return [...map.entries()]
    .map(([agent, e]) => ({
      agent,
      gestiones: e.gestiones,
      reprogramadas: e.reprogramadas,
      anuladas: e.anuladas,
      entregadas: e.entregadas,
      guias: e.guias.size,
      pedidos: e.pedidos.size,
      reprogramadasGuias: e.enRuta.size,
      reprogramadasEntregadas: e.llegaron.size,
    }))
    .sort(
      (a, b) =>
        // El agente va último: llama a toda la cola y taparía a las asesoras.
        Number(isVoiceAgentKey(a.agent)) - Number(isVoiceAgentKey(b.agent)) ||
        b.gestiones - a.gestiones ||
        b.reprogramadas - a.reprogramadas ||
        b.guias - a.guias ||
        a.agent.localeCompare(b.agent),
    );
}

// ── Métricas de reprogramación (guías Swayp hijas creadas desde el dashboard) ─
// El universo es EXACTO por construcción: cada reprogramación confirmada en el
// dashboard genera una guía Swayp nueva vinculada a la guía Aliclik original
// (fenix_shipment_id) — las entregas de primer intento de Aliclik no entran.
// "En curso" es el RESTO (todo lo que no cerró en entregado/anulado): cubre
// pendiente, en_ruta, transferido, por_preparar y cualquier estado futuro sin
// listas que se desactualicen. La tasa se calcula SOLO sobre casos cerrados
// para que un lote recién reprogramado no la hunda artificialmente.

export const REPROGRAM_STALE_DAYS = 7;

export interface ReprogramChildRow {
  storeId: string | null;
  createdAt: string | null; // cuándo se confirmó la reprogramación
  status: string; // delivery_status actual de la guía
  agent?: string | null; // user id de quien confirmó la reprogramación (null = histórico sin log)
  fenix?: boolean; // true (o ausente) = guía Swayp; false = reprogramación Aliclik
}

/** Clave del asesor no atribuible (guías previas a que se registrara el agente). */
export const REPROGRAM_UNASSIGNED = "sin_asignar";

export interface ReprogramCounts {
  total: number; // reprogramaciones confirmadas (Aliclik + Swayp)
  entregados: number; // entregados de ambos couriers
  entregadosFenix: number; // de `entregados`, los que salieron por una guía Swayp (dato aparte)
  anulados: number;
  enCurso: number; // resto: aún sin desenlace
  enCursoViejos: number; // en curso hace más de REPROGRAM_STALE_DAYS días (probables muertos)
  tasa: number | null; // entregados / (entregados + anulados); null sin cerrados
}

export interface ReprogramWeek {
  start: string; // lunes (fecha local Lima) de la semana
  total: number;
  entregados: number;
  anulados: number;
}

export interface ReprogramStats {
  last30: ReprogramCounts;
  historico: ReprogramCounts;
  porTienda: Record<string, ReprogramCounts>; // histórico, por store id ("otras" si falta)
  porAsesor: Record<string, ReprogramCounts>; // histórico, por user id (REPROGRAM_UNASSIGNED si falta)
  asesorNames: Record<string, string>; // user id → etiqueta legible (la llena el access layer)
  semanas: ReprogramWeek[]; // últimas 8 semanas, la actual al final
}

const LIMA_OFFSET_MS = 5 * 3_600_000; // UTC−5 sin DST (misma convención que limaCalendarDayBounds)

/** Lunes (fecha local Lima, YYYY-MM-DD) de la semana que contiene el instante. */
function limaWeekStart(ms: number): string {
  const shifted = new Date(ms - LIMA_OFFSET_MS);
  const sinceMonday = (shifted.getUTCDay() + 6) % 7;
  return new Date(shifted.getTime() - sinceMonday * 86_400_000).toISOString().slice(0, 10);
}

function emptyReprogramCounts(): ReprogramCounts {
  return { total: 0, entregados: 0, entregadosFenix: 0, anulados: 0, enCurso: 0, enCursoViejos: 0, tasa: null };
}

type ReprogramKind = "entregado" | "anulado" | "curso";

function bumpCounts(c: ReprogramCounts, kind: ReprogramKind, viejo: boolean, fenix: boolean): void {
  c.total += 1;
  if (kind === "entregado") {
    c.entregados += 1;
    if (fenix) c.entregadosFenix += 1;
  } else if (kind === "anulado") c.anulados += 1;
  else {
    c.enCurso += 1;
    if (viejo) c.enCursoViejos += 1;
  }
}

function finishCounts(c: ReprogramCounts): void {
  const cerrados = c.entregados + c.anulados;
  c.tasa = cerrados ? c.entregados / cerrados : null;
}

function reprogramKindOf(status: string): ReprogramKind {
  return status === "entregado" ? "entregado" : status === "anulado" ? "anulado" : "curso";
}

export interface ReprogramRangeStats {
  counts: ReprogramCounts;
  porTienda: Record<string, ReprogramCounts>;
  porAsesor: Record<string, ReprogramCounts>;
}

/** Cortes de reprogramación acotados a [startMs, endMs) por fecha de confirmación
 *  (createdAt de la guía hija) — insumo de los chips de rango del popup. Pure. */
export function reprogramRangeStats(
  rows: ReprogramChildRow[],
  startMs: number,
  endMs: number,
  nowMs: number,
): ReprogramRangeStats {
  const staleCut = nowMs - REPROGRAM_STALE_DAYS * 86_400_000;
  const counts = emptyReprogramCounts();
  const porTienda: Record<string, ReprogramCounts> = {};
  const porAsesor: Record<string, ReprogramCounts> = {};
  for (const r of rows) {
    const ms = r.createdAt ? Date.parse(r.createdAt) : NaN;
    if (!Number.isFinite(ms) || ms < startMs || ms >= endMs) continue;
    const kind = reprogramKindOf(r.status);
    const viejo = kind === "curso" && ms < staleCut;
    const fenix = r.fenix !== false;
    bumpCounts(counts, kind, viejo, fenix);
    bumpCounts((porTienda[r.storeId ?? "otras"] ??= emptyReprogramCounts()), kind, viejo, fenix);
    bumpCounts((porAsesor[r.agent ?? REPROGRAM_UNASSIGNED] ??= emptyReprogramCounts()), kind, viejo, fenix);
  }
  finishCounts(counts);
  for (const c of Object.values(porTienda)) finishCounts(c);
  for (const c of Object.values(porAsesor)) finishCounts(c);
  return { counts, porTienda, porAsesor };
}

/** [startMs, endMs) en UTC para un rango de días-calendario Lima (UTC−5, sin
 *  DST), fin exclusivo. `fromYmd`/`toYmd` son "YYYY-MM-DD". */
export function limaRangeBounds(fromYmd: string, toYmd: string): { startMs: number; endMs: number } {
  return {
    startMs: Date.parse(`${fromYmd}T00:00:00-05:00`),
    endMs: Date.parse(`${toYmd}T00:00:00-05:00`) + 86_400_000,
  };
}

/** Fecha de hoy en Lima como "YYYY-MM-DD". */
export function limaTodayKey(now: Date = new Date()): string {
  return dateKeyInTimeZone(now, "America/Lima");
}

/** Agrega las guías hijas en los cortes del strip/popup. Pure (nowMs inyectable). */
export function computeReprogramStats(rows: ReprogramChildRow[], nowMs: number): ReprogramStats {
  const last30Cut = nowMs - 30 * 86_400_000;
  const staleCut = nowMs - REPROGRAM_STALE_DAYS * 86_400_000;
  const historico = emptyReprogramCounts();
  const last30 = emptyReprogramCounts();
  const porTienda: Record<string, ReprogramCounts> = {};
  const porAsesor: Record<string, ReprogramCounts> = {};
  const semanas = new Map<string, ReprogramWeek>();
  for (let i = 7; i >= 0; i--) {
    const start = limaWeekStart(nowMs - i * 7 * 86_400_000);
    semanas.set(start, { start, total: 0, entregados: 0, anulados: 0 });
  }

  for (const r of rows) {
    const ms = r.createdAt ? Date.parse(r.createdAt) : NaN;
    const kind = reprogramKindOf(r.status);
    const viejo = kind === "curso" && Number.isFinite(ms) && ms < staleCut;
    const fenix = r.fenix !== false;
    bumpCounts(historico, kind, viejo, fenix);
    if (Number.isFinite(ms) && ms >= last30Cut) bumpCounts(last30, kind, viejo, fenix);
    bumpCounts((porTienda[r.storeId ?? "otras"] ??= emptyReprogramCounts()), kind, viejo, fenix);
    bumpCounts((porAsesor[r.agent ?? REPROGRAM_UNASSIGNED] ??= emptyReprogramCounts()), kind, viejo, fenix);
    if (Number.isFinite(ms)) {
      const wk = semanas.get(limaWeekStart(ms));
      if (wk) {
        wk.total += 1;
        if (kind === "entregado") wk.entregados += 1;
        else if (kind === "anulado") wk.anulados += 1;
      }
    }
  }

  finishCounts(historico);
  finishCounts(last30);
  for (const c of Object.values(porTienda)) finishCounts(c);
  for (const c of Object.values(porAsesor)) finishCounts(c);
  return { historico, last30, porTienda, porAsesor, asesorNames: {}, semanas: [...semanas.values()] };
}
