// Modelo de estado del Master de Pedidos. Puro + testeado — el equivalente de
// lib/shipments.ts, pero un nivel más arriba: shipments razona sobre UNA guía,
// esto razona sobre EL PEDIDO, que puede tener varias.
//
// Dos niveles, como pide la especificación (§2):
//   * estado GENERAL   — uno solo y vigente: pendiente | en_proceso | entregado
//                        | anulado | devuelto.
//   * estado OPERATIVO — el detalle de qué está ocurriendo dentro de ese estado
//                        general (en ruta, disponible para recojo, pendiente de
//                        reprogramación, …).
//
// Jerarquía de prioridad (§4), de mayor a menor:
//   0. Override manual auditado  — un humano decidió; nada automático lo pisa.
//   1. Entregado                 — pegajoso: ningún reporte posterior lo retrocede.
//   2. Devuelto confirmado       — exige evidencia física (despacho + guía + retorno).
//   3. Anulado                   — principalmente desde Shopify.
//   4. En proceso                — hay gestión logística iniciada sin resultado.
//   5. Pendiente                 — todavía no arrancó bien el proceso logístico.

import { PERMISSION_LABEL } from "@/lib/permissions";
import { legacySaleCancelledAt } from "@/lib/legacy-sale-cancel";
import { NO_REPLACED_OUTPUTS, replacedOutputIds } from "@/lib/gf-replaced-output";
import { hasConfirmationSignal } from "@/lib/order-confirmation";
import { COMPANION_LINKED } from "@/lib/order-companion";
import { recoveryActive } from "@/lib/reproprovincia";
import { cancelledAsRecordCorrection, correctedShipmentIds } from "@/lib/shipment-output";

export type GeneralStatus =
  | "pendiente"
  | "en_proceso"
  | "entregado"
  | "anulado"
  | "devuelto";

export interface GeneralStatusDef {
  code: GeneralStatus;
  label: string;
  /** Un pedido en estado terminal ya no cambia solo; solo por acción manual. */
  terminal: boolean;
}

export const GENERAL_STATUSES: GeneralStatusDef[] = [
  { code: "pendiente", label: "Pendiente", terminal: false },
  { code: "en_proceso", label: "En proceso", terminal: false },
  { code: "entregado", label: "Entregado", terminal: true },
  { code: "anulado", label: "Anulado", terminal: true },
  { code: "devuelto", label: "Devuelto", terminal: true },
];

/** Orden de prioridad para resolver conflictos entre fuentes (§4). Mayor gana. */
const GENERAL_PRIORITY: Record<GeneralStatus, number> = {
  entregado: 5,
  devuelto: 4,
  anulado: 3,
  en_proceso: 2,
  pendiente: 1,
};

export interface OperationalStatusDef {
  code: string;
  label: string;
  /** A qué estado general pertenece este estado operativo. */
  general: GeneralStatus;
}

/**
 * Catálogo de estados operativos. Cubre los tres bloques de la especificación:
 * los sub-estados de Pendiente (§3.1), los de En proceso (§3.2) y los del flujo
 * de agencia Shalom/Olva (§10), más los terminales.
 */
export const OPERATIONAL_STATUSES: OperationalStatusDef[] = [
  // ── Pendiente (§3.1)
  { code: "sin_confirmar", label: "Sin confirmar", general: "pendiente" },
  { code: "confirmado_sin_preparar", label: "Confirmado, sin preparar", general: "pendiente" },
  { code: "preparado_sin_despachar", label: "Preparado, sin despachar", general: "pendiente" },
  { code: "sin_asignar_courier", label: "Pendiente de asignación", general: "pendiente" },
  { code: "nunca_salio_a_reparto", label: "Nunca salió a reparto", general: "pendiente" },
  { code: "detenido_sin_informacion", label: "Detenido por falta de información", general: "pendiente" },
  // ── En proceso (§3.2)
  { code: "asignado_a_courier", label: "Asignado a courier", general: "en_proceso" },
  { code: "despachado", label: "Despachado", general: "en_proceso" },
  { code: "en_ruta", label: "En ruta", general: "en_proceso" },
  { code: "en_reparto", label: "En reparto", general: "en_proceso" },
  { code: "intento_de_entrega", label: "Con intento de entrega", general: "en_proceso" },
  { code: "pendiente_de_reprogramacion", label: "Pendiente de reprogramación", general: "en_proceso" },
  { code: "reprogramado", label: "Reprogramado", general: "en_proceso" },
  { code: "pendiente_nuevo_courier", label: "Pendiente de nuevo courier", general: "en_proceso" },
  { code: "espera_respuesta_cliente", label: "En espera de respuesta del cliente", general: "en_proceso" },
  { code: "en_seguimiento", label: "En seguimiento", general: "en_proceso" },
  { code: "en_traslado", label: "En traslado", general: "en_proceso" },
  { code: "en_proceso_de_retorno", label: "En proceso de retorno", general: "en_proceso" },
  // ── Agencia: Shalom / Olva (§10)
  { code: "pendiente_de_envio", label: "Pendiente de envío", general: "pendiente" },
  { code: "enviado_a_agencia", label: "Enviado a agencia", general: "en_proceso" },
  { code: "registrado_en_agencia", label: "Registrado en agencia", general: "en_proceso" },
  { code: "en_transito", label: "En tránsito", general: "en_proceso" },
  { code: "disponible_para_recojo", label: "Disponible para recojo", general: "en_proceso" },
  { code: "cliente_notificado", label: "Cliente notificado", general: "en_proceso" },
  { code: "pendiente_de_recojo", label: "Pendiente de recojo", general: "en_proceso" },
  { code: "proximo_a_vencer", label: "Próximo a vencer", general: "en_proceso" },
  { code: "retorno_iniciado", label: "Retorno iniciado", general: "en_proceso" },
  // ── Terminales
  { code: "entregado", label: "Entregado", general: "entregado" },
  { code: "recogido", label: "Recogido por el cliente", general: "entregado" },
  { code: "anulado", label: "Anulado", general: "anulado" },
  { code: "devuelto_al_origen", label: "Devuelto al origen", general: "devuelto" },
];

const GENERAL_BY_CODE = new Map(GENERAL_STATUSES.map((s) => [s.code, s]));
const OPERATIONAL_BY_CODE = new Map(OPERATIONAL_STATUSES.map((s) => [s.code, s]));

export function generalLabel(code: string): string {
  return GENERAL_BY_CODE.get(code as GeneralStatus)?.label ?? code;
}
export function operationalLabel(code: string): string {
  return OPERATIONAL_BY_CODE.get(code)?.label ?? code;
}
/**
 * El estado de UNA salida para mostrarlo, contando dónde está el paquete.
 *
 * `delivery_status` sola miente cuando el paquete vuelve: el barrido de Swayp
 * (y el de Tanders) guarda una Devolución como `en_ruta` + custodia `retorno`
 * —el paquete sigue en manos del courier, ahora de regreso—, y la pantalla
 * decía «En ruta» con la guía en DEVOLUCIÓN en el panel del courier (#KP132318,
 * 02-10-2026). La custodia manda sobre el estado de entrega mientras la salida
 * no esté cerrada.
 */
export interface ShipmentStateInput {
  deliveryStatus: string;
  custodyState?: string | null;
  pickupState?: string | null;
  courier?: string | null;
  /** Estado crudo de Swayp (`shipments.swayp_state`). */
  swaypState?: number | null;
  /** Lo último que reportó el courier (`shipments.reported_status`), p. ej. el de Tanders. */
  reportedStatus?: string | null;
}

/**
 * Estados de Swayp en los que el paquete vuelve: Devolución (8), Devolución
 * confirmada (9) y con cobro (12). Es `SWAYP_RETURN_STATES` de lib/swayp.ts,
 * copiado aquí porque esto lo usa el navegador; una prueba fija que coincidan.
 */
export const SWAYP_RETURN_STATE_IDS: ReadonlySet<number> = new Set([8, 9, 12]);

/**
 * ¿El paquete de esta salida está volviendo o ya volvió?
 *
 * Manda lo que el courier dice HOY, y la custodia sólo cuando no se sabe. La
 * custodia es un escalafón que no retrocede: una guía de Tanders que pasó por
 * `RETURNING` y volvió a `PICKED`/`DELIVERED` (reintento) se queda en `retorno`
 * aunque el paquete ya no esté volviendo. Leerla sola decía «en devolución» en
 * 8 guías de Tanders vivas (02-10-2026); el Master ya las trataba como vivas.
 */
export function shipmentIsReturning(input: ShipmentStateInput): boolean {
  if (input.deliveryStatus === "entregado" || input.deliveryStatus === "anulado") return false;
  const courier = (input.courier ?? "").toLowerCase();
  if ((courier === "fenix" || courier === "swayp") && input.swaypState != null) {
    return SWAYP_RETURN_STATE_IDS.has(input.swaypState);
  }
  if (courier === "tanders" && input.reportedStatus) {
    const code = input.reportedStatus.trim().toUpperCase();
    if (code === "RETURNING" || code === "RETURNED") return true;
    if (code === "PENDING" || code === "PICKED" || code === "DELIVERED") return false;
  }
  return input.custodyState === "retorno" || input.custodyState === "devuelto";
}

export function shipmentStateLabel(input: ShipmentStateInput): string {
  if (shipmentIsReturning(input)) {
    return input.custodyState === "devuelto" ? "Devuelto al origen" : "En devolución · vuelve al origen";
  }
  return operationalLabel(input.pickupState ?? input.deliveryStatus);
}

export function isGeneralStatus(code: string | null | undefined): code is GeneralStatus {
  return !!code && GENERAL_BY_CODE.has(code as GeneralStatus);
}
export function isOperationalStatus(code: string | null | undefined): boolean {
  return !!code && OPERATIONAL_BY_CODE.has(code);
}
export function isTerminalGeneral(code: string): boolean {
  return GENERAL_BY_CODE.get(code as GeneralStatus)?.terminal ?? false;
}

/**
 * Pasar un pedido YA cerrado (entregado, anulado o devuelto) a otro estado es
 * corregir el cierre: pide `master.override_status` y un motivo (MOM §16).
 * Devuelve el error a mostrar, o `null` si se puede. Lo preguntan igual
 * «Cambiar estado» y «Registrar devolución»: dos puertas al mismo hecho.
 */
export function closedStatusChangeError(
  current: string,
  target: GeneralStatus,
  canOverride: boolean,
  reason: string,
): string | null {
  if (!isTerminalGeneral(current) || current === target) return null;
  if (!canOverride) {
    return `Este pedido ya está ${current.replace("_", " ")}; solo quien puede «${PERMISSION_LABEL["master.override_status"]}» lo cambia.`;
  }
  if (!reason.trim()) return "Describe el motivo del cambio: quedará en el historial.";
  return null;
}
/**
 * Cambiar a mano el estado de un pedido es de owner y admin
 * (`master.set_status`). Decisión del dueño del 15-10-2026, con sus palabras:
 * «solo quienes tienen acceso de Admin pueden realizar esa acción» (MOM §16).
 * Lo dice el servidor al rechazarlo y, en la ficha, la línea que queda donde
 * estaba la tarjeta «Registrar estado». Viven aquí y no en las acciones porque
 * un archivo "use server" solo exporta funciones.
 */
export const SET_STATUS_DENIED = "Solo un admin puede registrar el estado a mano.";
export const SET_STATUS_ADMIN_NOTE = "Registrar el estado a mano lo hace un admin.";

/** Estados operativos válidos para un estado general dado (para los selectores). */
export function operationalStatusesFor(general: GeneralStatus): OperationalStatusDef[] {
  return OPERATIONAL_STATUSES.filter((s) => s.general === general);
}

/**
 * DÓNDE se reabre un pedido cerrado, dicho con el nombre que tiene en pantalla.
 *
 * Está aquí, en una constante compartida, porque cada modal escribía su propia
 * versión de la misma frase y la de Tanders mandaba a «Estado del pedido» — un
 * panel que no existe con ese nombre. El que sí existe es «Gestión manual →
 * Registrar estado», al final de la pestaña Operar del pedido. Mandar a alguien a
 * un sitio inexistente es peor que no decirle nada: se pasa el rato buscándolo.
 *
 * Desde el 15-10-2026 esa tarjeta solo la ve un admin (`master.set_status`,
 * MOM §16), y esta frase la leen sobre todo vendedoras y asesoras en los
 * modales de guía: decirles «vuelve a abrirlo» las mandaba a buscar algo que
 * ya no tienen. Dice quién lo hace y dónde, y sirve igual al admin que la lee.
 */
export const REOPEN_HINT =
  "Lo vuelve a abrir un admin en «Gestión manual → Registrar estado», al final de la pestaña Operar del pedido.";

/**
 * Por qué un pedido cerrado no admite una salida nueva, y qué hacer.
 *
 * Devuelve null si el pedido no está cerrado. La comparte la mesa de ruta —que
 * apaga los botones— con los modales de Tanders y Shalom, que antes cada uno
 * decía una cosa distinta sobre el mismo hecho.
 */
export function terminalOrderBlocker(general: string): string | null {
  if (!isTerminalGeneral(general)) return null;
  if (general === "anulado") {
    // El caso más probable es que quien lee esto ACABE de anular la salida para
    // cambiar de courier. Decirle solo «está anulado» lo manda a corregir a mano
    // un estado que se arregla solo en cuanto exista otra salida viva.
    return (
      "El pedido está anulado. Si acabas de anular su salida para cambiar de courier, el estado se " +
      `recalcula solo y vuelve a Preparación; si lo anuló la tienda o el courier, ${lowerFirst(REOPEN_HINT)}`
    );
  }
  return `El pedido está ${generalLabel(general).toLowerCase()}. ${REOPEN_HINT}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

// ---------------------------------------------------------------------------
// Entradas
// ---------------------------------------------------------------------------

/** Lo que el Master necesita del pedido de Shopify. */
export interface OrderSnapshot {
  created_at: string | null;
  cancelled_at: string | null;
  financial_status: string | null;
  shipping_mode: string | null; // cod | agency
}

/**
 * Una gestión logística: en la práctica, una guía de courier. Se proyecta desde
 * `shipments` — el Master NO duplica esa tabla, la lee (ver 0045).
 */
export interface GuideSnapshot {
  id: string;
  courier: string;
  guide_code: string | null;
  /** shipments.delivery_status: pendiente | en_ruta | entregado | anulado | transferido */
  delivery_status: string;
  /** Intentos reportados por el courier (aliclik_attempts) o reprogramaciones. */
  attempts: number;
  assigned_at: string | null;
  dispatched_at: string | null;
  out_for_delivery_at: string | null;
  rescheduled_at: string | null;
  closed_at: string | null;
  returned_at: string | null;
  /** Flujo de agencia (Shalom/Olva): ver OPERATIONAL_STATUSES. */
  pickup_state: string | null;
  agency_branch: string | null;
  agency_arrived_at: string | null;
  agency_expires_at: string | null;
  /** Verificación de la constancia de cobro del courier para ESTA guía (0084). */
  payment_check_state?: string | null;
  /** Cuándo la caja pasó al motorizado. Nulo = nunca salió de la empresa. */
  custody_transferred_at?: string | null;
  /** empresa | courier | retorno | devuelto: la que vuelve no es la vigente. */
  custody_state?: string | null;
  /** La etiqueta cruda de Aliclik (`status · dispatch · call`). Es lo único que
   *  distingue «el courier no pudo entregar» de «nos cancelaron la venta». */
  reported_status?: string | null;
  /** El estado crudo de Swayp (1..12): su Devolución también abre la recuperación. */
  swayp_state?: number | null;
  created_at: string | null;
  updated_at: string | null;
}

/** Un evento de la línea de tiempo (order_events). */
export interface OrderEventSnapshot {
  kind: string;
  source?: string | null;
  /** La salida que nombra el evento, cuando la nombra. Es lo que permite saber
   *  QUÉ salida se anuló por el botón de corregir. */
  shipment_id?: string | null;
  occurred_at: string;
  courier: string | null;
  new_status: string | null;
  new_operational: string | null;
}

/** Cambio manual auditado. Congela el estado frente al recálculo automático. */
export interface StatusOverride {
  general_status: GeneralStatus;
  operational_status: string | null;
  occurred_at: string;
}

export interface ResolveInputs {
  order: OrderSnapshot;
  guides: GuideSnapshot[];
  events: OrderEventSnapshot[];
  override: StatusOverride | null;
  /** Ahora, inyectable para tests. */
  now?: string;
  /** Días de la ventana de Reproprovincia (`return_recovery_max_days`). */
  recoveryWindowDays?: number;
  /**
   * La operación del pedido (`classifyOperation`). Con `"lima"`, la no entrega de Aliclik que vuelve abre la
   * recuperación sin esperar la anulación (owner, 02-12-2026, `aliclikNoEntregaVuelveLima`). La macroetapa recibe la misma.
   */
  recoveryOperation?: string | null;
}

export interface ResolvedOrderState {
  general: GeneralStatus;
  operational: string;
  /** Desde cuándo el pedido está en este estado general. */
  since: string | null;
  /** Quién decidió el estado: shopify | manual | <courier> | system. */
  source: string;
  /**
   * ¿El cambio manual es el que manda? Es lo que congela el estado y dibuja el
   * candado.
   *
   * No es lo mismo que «existe un override»: uno anterior a la anulación en
   * Shopify deja de aplicarse, y entonces el candado sería una etiqueta sobre un
   * estado que ya no decidió nadie a mano.
   */
  overrideApplied: boolean;
  // Rollup logístico que alimenta las columnas del listado (§14).
  currentCourier: string | null;
  lastCourier: string | null;
  courierCount: number;
  attemptCount: number;
  guideCode: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  deliveredCourier: string | null;
  returnedAt: string | null;
  lastMovementAt: string | null;
  // Seguimiento de agencia (§10): lo que permite actuar antes de que el paquete
  // se devuelva por no recogerlo a tiempo.
  pickupState: string | null;
  agencyBranch: string | null;
  agencyArrivedAt: string | null;
  agencyExpiresAt: string | null;
}

// ---------------------------------------------------------------------------
// Utilidades internas
// ---------------------------------------------------------------------------

/** El mayor de varios ISO (null-safe). Comparar ISO-8601 como texto es correcto. */
function maxIso(...values: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const v of values) {
    if (v && (!best || v > best)) best = v;
  }
  return best;
}

function minIso(...values: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const v of values) {
    if (v && (!best || v < best)) best = v;
  }
  return best;
}

/** Último instante en que esta guía se movió, sea por reporte o por gestión. */
function guideMovedAt(g: GuideSnapshot): string | null {
  return maxIso(
    g.closed_at,
    g.returned_at,
    g.rescheduled_at,
    g.out_for_delivery_at,
    g.dispatched_at,
    g.assigned_at,
    g.updated_at,
    g.created_at,
  );
}

/** ¿Esta guía llegó a salir físicamente? Requisito para poder hablar de devolución. */
function wasDispatched(g: GuideSnapshot): boolean {
  return Boolean(g.dispatched_at || g.out_for_delivery_at || g.pickup_state);
}

/**
 * ¿El paquete salió con el courier? Para PROBAR una devolución basta con que el
 * courier lo haya recogido en el almacén (`custody_transferred_at`, el PICKED
 * de Aliclik), aunque la guía no traiga fecha de despacho (owner, 01-11-2026).
 * Las guías de Aliclik que llegaron por el Excel no la traen: #KP117015 tenía
 * la devolución sellada y seguía «En curso · En tránsito», como ~50 pedidos más.
 */
function leftWithCourier(g: GuideSnapshot): boolean {
  return wasDispatched(g) || Boolean(g.custody_transferred_at);
}

const AGENCY_COURIERS = new Set(["shalom", "olva"]);

/** Eventos de salida que SIEMPRE los escribe una persona, y por eso pueden
 *  vencer a un override anterior. Medido sobre 30 días: los 2.589
 *  `guide_registered` y los 1.083 `guide_created` llevan actor; los 15.969
 *  `courier_status` —el camino automático— no lo llevan nunca.
 *
 *  `companion_linked` (MOM §32) por el mismo argumento: vincular un pedido a la
 *  caja de otro es una persona decidiendo sobre la salida, y lo exige motivo.
 *  Los cuatro casos que lo motivaron tenían justo un candado puesto como nota
 *  —«comparte guía con…»— que congelaba a los dos pedidos.
 *
 *  Única excepción sin actor: el `guide_created` de Cotejar Shalom (MOM §12),
 *  que registra una guía que una persona YA creó en Shalom Pro y solo cuando
 *  no admite duda. Es el mismo hecho que el «Ya la creé en Shalom Pro» del
 *  drawer, y por eso cuenta igual. */
const HUMAN_GUIDE_EVENTS = new Set(["guide_registered", "guide_created", COMPANION_LINKED]);

/**
 * Los cambios manuales que una entrega POSTERIOR del courier deja sin efecto
 * (owner, 07-12-2026): los que decían «todavía no se entregó». Un cambio a
 * «anulado» o «devuelto» es otra decisión —la venta, el retorno— y sigue
 * mandando aunque el courier entregue después.
 */
export const OVERRIDE_YIELDS_TO_DELIVERY: ReadonlySet<string> = new Set(["pendiente", "en_proceso"]);

function isoMs(value: string | null | undefined): number | null {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/**
 * ¿Hay una entrega reportada DESPUÉS de `at` y ninguna en `at` o antes?
 *
 *   * Una guía entregada con cierre (`closed_at`): ese es el momento.
 *   * Sin cierre, la entrega no puede ser anterior a cuando la guía se creó ni
 *     a cuando salió: si una de las dos es posterior a `at`, la entrega también.
 *     Si las dos son anteriores, no se sabe y no cuenta.
 *   * Los hechos `delivered` y `courier_status` con «entregado»: su hora.
 *
 * Una entrega fechada en `at` o antes corta: quien cambió el estado ya la
 * conocía, así que su cambio la corrige a propósito. Pura.
 */
export function deliveryReportedAfter(
  guides: readonly Pick<GuideSnapshot, "delivery_status" | "closed_at" | "created_at" | "dispatched_at">[],
  events: readonly Pick<OrderEventSnapshot, "kind" | "new_status" | "occurred_at">[],
  at: string,
): boolean {
  const limit = isoMs(at);
  if (limit === null) return false;
  let after = false;
  for (const guide of guides) {
    if (guide.delivery_status !== "entregado") continue;
    const closed = isoMs(guide.closed_at);
    if (closed !== null) {
      if (closed <= limit) return false;
      after = true;
      continue;
    }
    const earliest = Math.max(isoMs(guide.created_at) ?? Number.NEGATIVE_INFINITY, isoMs(guide.dispatched_at) ?? Number.NEGATIVE_INFINITY);
    if (earliest > limit) after = true;
  }
  for (const event of events) {
    const delivery = event.kind === "delivered" || (event.kind === "courier_status" && event.new_status === "entregado");
    if (!delivery) continue;
    const when = isoMs(event.occurred_at);
    if (when === null) continue;
    if (when <= limit) return false;
    after = true;
  }
  return after;
}

/**
 * Intentos de entrega de nuestros motorizados (Grupo GF, courier `propio`).
 * Cada parada que el motorizado reportó es un intento, entregada o no: dos «No
 * contesta» y una entrega son tres. Una parada que se corrige (de «no
 * entregado» a «entregado») sigue siendo una visita, así que cuenta una vez.
 *
 * Hasta el 15-10-2026 el Master solo sumaba lo que reportan los couriers
 * externos (`aliclik_attempts`, `reroute_attempts`) y los 487 pedidos con un
 * «No entregado» de motorizado propio decían «0 intentos» (#KP140941: dos
 * salidas con Roy, «No contesta» las dos). Pura.
 */
export function ownRiderAttempts(
  events: readonly { kind: string; payload?: unknown }[],
  // Las paradas de las rutas (delivery_stops), con el histórico del cuaderno
  // que se cargó sin evento (`reported_by` null): 4.745 de las 5.652 paradas
  // reportadas al 15-10-2026 no tenían `stop_reported`.
  routeStops: readonly { id: string; status: string | null }[] = [],
): number {
  const stops = new Set<string>();
  for (const event of events) {
    if (event.kind !== "stop_reported") continue;
    const payload = event.payload as { stop_id?: unknown } | null | undefined;
    if (typeof payload?.stop_id === "string" && payload.stop_id) stops.add(payload.stop_id);
  }
  for (const stop of routeStops) {
    if (stop.status === "entregado" || stop.status === "no_entregado") stops.add(stop.id);
  }
  return stops.size;
}

/**
 * Resultados del reporte de Urpi que son una visita: entregó, canceló o
 * reprogramó en la puerta. «Programado», «En coordinación» y «Sin resultado»
 * todavía no son un intento, y un estado que Kapta no reconoce no se cuenta.
 */
export const URPI_ATTEMPT_RESULTS: ReadonlySet<string> = new Set(["entregado", "cancelado", "reprogramado"]);

/**
 * Intentos de entrega que Urpi reportó en su export (MOM §30.11): una fila por
 * intento, vinculada al pedido. Hasta el 15-10-2026 la columna no los sumaba
 * (#KP131545: Urpi lo canceló el 01/09 y la fila decía «0 intentos»). Pura.
 */
export function urpiAttempts(rows: readonly { result_code: string | null }[]): number {
  return rows.filter((row) => row.result_code != null && URPI_ATTEMPT_RESULTS.has(row.result_code)).length;
}

/** Estados de Swayp que dicen que el motorizado llegó a la puerta (lib/swayp-states.ts). */
const SWAYP_NOVEDAD = 6;
const SWAYP_ENTREGADA = 7;
const SWAYP_DEVOLUCION = new Set([8, 9, 12]);
/** Estados de Tanders que solo se alcanzan después de ir a la puerta (lib/tanders/status.ts). */
const TANDERS_VISITED = new Set(["DELIVERED", "RETURNING", "RETURNED"]);

/**
 * Visitas que se deducen de lo que informa el courier de una guía cuando el
 * courier no manda un número de intentos (MOM §9.3, 15-10-2026):
 *
 *  - Swayp (`fenix`): cada «Novedad» (6) que llegó como estado es una visita
 *    fallida y «Entregada» (7) es otra. Si la guía terminó en Devolución (8, 9
 *    o 12) sin que se viera ninguna, hubo al menos una: el barrido no siempre
 *    alcanza a ver la Novedad antes de la Devolución.
 *  - Tanders: solo da el estado actual. Llegar a «Delivered», «Returning» o
 *    «Returned» exige haber ido a la puerta: es una visita.
 *  - GF Courier (`gf_courier`, 10-12-2026, #KP209850): cada vuelta de la guía
 *    de «en ruta» a un intento de entrega es una visita fallida, y la entrega
 *    es otra. La misma guía puede salir varias veces (GF la reprograma): cada
 *    salida con su visita suma. Su `courier_status` no lleva `shipment_id`: se
 *    reconoce por la guía.
 *
 * Los demás couriers no informan visitas: 0. Pura.
 */
export function courierVisitAttempts(
  guide: { id: string; courier: string | null; delivery_status: string | null; reported_status?: string | null; swayp_state?: number | null; guide_code?: string | null },
  events: readonly { kind: string; shipment_id?: string | null; payload?: unknown; guide_code?: string | null; previous_status?: string | null; new_operational?: string | null }[],
): number {
  const courier = (guide.courier ?? "").toLowerCase();
  if (courier === "gf_courier") {
    const code = guide.guide_code?.trim();
    const failed = code
      ? events.filter((e) => e.kind === "courier_status" && e.guide_code === code && e.previous_status === "en_ruta" && e.new_operational === "intento_de_entrega").length
      : 0;
    return failed + (guide.delivery_status === "entregado" ? 1 : 0);
  }
  if (courier === "fenix") {
    const states = events
      .filter((e) => e.kind === "courier_status" && e.shipment_id === guide.id)
      .map((e) => Number((e.payload as { swayp_state?: unknown } | null | undefined)?.swayp_state))
      .filter((state) => Number.isFinite(state));
    const delivered = guide.delivery_status === "entregado" || guide.swayp_state === SWAYP_ENTREGADA || states.includes(SWAYP_ENTREGADA);
    const visits = states.filter((state) => state === SWAYP_NOVEDAD).length + (delivered ? 1 : 0);
    if (visits) return visits;
    const returned = SWAYP_DEVOLUCION.has(guide.swayp_state ?? -1) || guide.swayp_state === SWAYP_NOVEDAD || states.some((state) => SWAYP_DEVOLUCION.has(state));
    return returned ? 1 : 0;
  }
  if (courier === "tanders") {
    const code = (guide.reported_status ?? "").trim().toUpperCase();
    return guide.delivery_status === "entregado" || TANDERS_VISITED.has(code) ? 1 : 0;
  }
  return 0;
}

export function isAgencyCourier(courier: string | null | undefined): boolean {
  return AGENCY_COURIERS.has((courier ?? "").toLowerCase());
}

/**
 * La guía "vigente": la que el equipo está trabajando ahora. Se descartan las
 * congeladas (transferido/anulado) mientras haya alguna activa; si no queda
 * ninguna activa, gana la que se movió más recientemente.
 *
 * Entre las activas, la que se trabaja gana a la reemplazada (12-10-2026,
 * «Sacar con salida nueva»; `replaced` son las salidas con `output_replaced`,
 * de `replacedOutputIds`): con el motorizado o ya recibida sigue `pendiente`, y
 * su recepción la haría parecer la más reciente aunque el pedido ya salga con
 * otra. Una en `retorno` por «Solicitar devolución» compite como siempre.
 */
export function currentGuide(guides: GuideSnapshot[], replaced: ReadonlySet<string> = NO_REPLACED_OUTPUTS): GuideSnapshot | null {
  if (!guides.length) return null;
  const active = guides.filter(
    (g) => g.delivery_status === "pendiente" || g.delivery_status === "en_ruta",
  );
  const working = active.filter((g) => !replaced.has(g.id));
  const pool = working.length ? working : active.length ? active : guides;
  let best = pool[0]!;
  for (const g of pool) {
    const a = guideMovedAt(g);
    const b = guideMovedAt(best);
    if (a && (!b || a > b)) best = g;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Estado operativo
// ---------------------------------------------------------------------------

/**
 * Sub-estado de un pedido que todavía no arrancó su proceso logístico (§3.1).
 * La confirmación se pregunta a `hasConfirmationSignal`, la única definición:
 * antes se resolvía aquí mirando solo el evento `confirmed` y el pago de
 * Shopify, y eso decía «sin confirmar» sobre pedidos que el MOM ya daba por
 * confirmados. En contraentrega no hay pago previo, así que la mayoría de los
 * COD se quedan en "sin confirmar" hasta que alguien lo registre.
 */
function pendingOperational(
  order: OrderSnapshot,
  guides: GuideSnapshot[],
  events: OrderEventSnapshot[],
): string {
  const confirmed = hasConfirmationSignal({
    hasGuide: guides.length > 0,
    events,
    financialStatus: order.financial_status,
  });

  if (guides.length) {
    // Hay guía pero nunca se despachó: el pedido está preparado y detenido.
    return guides.some(wasDispatched) ? "preparado_sin_despachar" : "nunca_salio_a_reparto";
  }
  if (!confirmed) return "sin_confirmar";
  if (order.shipping_mode === "agency") return "pendiente_de_envio";
  return "sin_asignar_courier";
}

/** Sub-estado de una guía de agencia (Shalom/Olva) — §10. */
function agencyOperational(g: GuideSnapshot, now: string): string {
  if (g.pickup_state && isOperationalStatus(g.pickup_state)) {
    // "Próximo a vencer" gana sobre "disponible para recojo": es lo que el
    // equipo necesita ver para actuar antes de que se dispare la devolución.
    if (
      g.pickup_state === "disponible_para_recojo" &&
      g.agency_expires_at &&
      g.agency_expires_at <= now
    ) {
      return "proximo_a_vencer";
    }
    return g.pickup_state;
  }
  if (g.dispatched_at) return "en_transito";
  return "enviado_a_agencia";
}

/** Sub-estado de un pedido con gestión logística en curso (§3.2). */
function inProgressOperational(
  guides: GuideSnapshot[],
  current: GuideSnapshot,
  now: string,
): string {
  if (isAgencyCourier(current.courier)) return agencyOperational(current, now);

  switch (current.delivery_status) {
    case "en_ruta":
      return current.out_for_delivery_at ? "en_reparto" : "en_ruta";
    case "transferido":
      // La guía madre se congeló porque nació una hija: es un cambio de courier
      // salvo que la hija todavía no exista, en cuyo caso falta asignarla.
      return guides.length > 1 ? "en_traslado" : "pendiente_nuevo_courier";
    case "pendiente":
    default:
      if (current.rescheduled_at) return "reprogramado";
      if (current.attempts > 0) return "pendiente_de_reprogramacion";
      if (current.dispatched_at) return "despachado";
      return "asignado_a_courier";
  }
}

// ---------------------------------------------------------------------------
// Resolución
// ---------------------------------------------------------------------------

/**
 * Resuelve el estado vigente de un pedido y su rollup logístico.
 *
 * Reglas duras, que son las que la especificación llama por su nombre:
 *
 *  - **Entregado es pegajoso.** Basta con que UNA fuente válida reporte la
 *    entrega para cerrar el pedido, y ningún reporte posterior lo retrocede. La
 *    entrega se atribuye al courier que la reportó primero (si dos couriers la
 *    reportan, el primero es el que realmente entregó).
 *  - **Devuelto exige evidencia.** Sin despacho previo Y guía Y retorno, un
 *    reporte que dice "devuelto" NO cierra el pedido: lo deja en proceso con
 *    estado operativo "en proceso de retorno". Así no se contabiliza como
 *    devolución algo que nunca salió físicamente.
 *  - **Un override manual gana a lo automático**, y queda auditado en
 *    order_events. Cede ante otra decisión humana posterior (la anulación en
 *    Shopify, registrar una guía) y, si decía «pendiente» o «en proceso», ante
 *    una entrega que el courier reportó después (owner, 07-12-2026).
 *
 * Pura: no lee la base de datos ni el reloj (salvo `now`, inyectable).
 */
export function resolveOrderState(inputs: ResolveInputs): ResolvedOrderState {
  const { order, guides, events, override } = inputs;
  const now = inputs.now ?? new Date().toISOString();

  // Las salidas anuladas como CORRECCIÓN DE REGISTRO no deciden el estado: el
  // MOM las define como corregir el courier equivocado, no como un hecho
  // logístico. Siguen en `guides` —el rollup y «Salidas y guías» tienen que
  // seguir enseñando la fila con su consecutivo— pero no cuentan ni para dar el
  // pedido por perdido ni para decir que hay gestión en curso.
  const corregidas = correctedShipmentIds(events);
  const real = guides.filter((g) => !cancelledAsRecordCorrection(g, corregidas));
  const replaced = replacedOutputIds(events);
  const currentReal = currentGuide(real, replaced);

  // ── Rollup logístico (independiente del estado: se calcula siempre)
  const couriers = [...new Set(guides.map((g) => g.courier).filter(Boolean))];
  const current = currentGuide(guides, replaced);
  const byRecency = [...guides].sort((a, b) => {
    const av = guideMovedAt(a) ?? "";
    const bv = guideMovedAt(b) ?? "";
    return av < bv ? 1 : av > bv ? -1 : 0;
  });
  const attemptCount = guides.reduce((sum, g) => sum + Math.max(0, g.attempts), 0);
  const dispatchedAt = minIso(...guides.map((g) => g.dispatched_at));
  const lastMovementAt = maxIso(
    ...guides.map(guideMovedAt),
    ...events.map((e) => e.occurred_at),
    order.cancelled_at,
    order.created_at,
  );

  // Entrega: la primera guía que la reportó es la que entregó de verdad.
  const deliveredGuides = guides
    .filter((g) => g.delivery_status === "entregado")
    .sort((a, b) => {
      const av = a.closed_at ?? guideMovedAt(a) ?? "";
      const bv = b.closed_at ?? guideMovedAt(b) ?? "";
      return av < bv ? -1 : av > bv ? 1 : 0;
    });
  const deliveredEvent = events
    .filter((e) => e.kind === "delivered")
    .sort((a, b) => (a.occurred_at < b.occurred_at ? -1 : 1))[0];
  const deliveredGuide = deliveredGuides[0];
  const deliveredAt =
    deliveredGuide?.closed_at ??
    (deliveredGuide ? guideMovedAt(deliveredGuide) : null) ??
    deliveredEvent?.occurred_at ??
    null;
  const deliveredCourier = deliveredGuide?.courier ?? deliveredEvent?.courier ?? null;

  // Devolución. Se distinguen dos cosas a propósito:
  //   * RECLAMADA — alguien dice que el paquete vuelve (un reporte, un evento).
  //   * PROBADA   — además hay despacho previo Y guía: el paquete salió de
  //                 verdad y por tanto puede volver de verdad (§3.5).
  // Solo la probada cierra el pedido como Devuelto; la reclamada se ve como
  // "en proceso de retorno" para que el equipo la trabaje sin contabilizarla
  // todavía como devolución (que además lleva costo asociado).
  const returnedGuide = guides.find((g) => g.returned_at && leftWithCourier(g) && g.guide_code);
  const returnClaimed =
    guides.some((g) => g.returned_at || g.pickup_state === "retorno_iniciado") ||
    events.some((e) => e.kind === "returned" || e.kind === "return_started");
  const returnProven = Boolean(returnedGuide);
  const returnedAt = returnedGuide?.returned_at ?? null;

  // El dato de agencia sale de la guía vigente si es de agencia; si ya no lo es
  // (el pedido salió de la agencia y se reasignó), de la última que lo fue.
  const agencyGuide = isAgencyCourier(current?.courier)
    ? current
    : byRecency.find((g) => isAgencyCourier(g.courier)) ?? null;

  const rollup = {
    currentCourier: current?.courier ?? null,
    lastCourier: byRecency[0]?.courier ?? null,
    courierCount: couriers.length,
    attemptCount,
    guideCode: current?.guide_code ?? null,
    dispatchedAt,
    deliveredAt,
    deliveredCourier,
    returnedAt,
    lastMovementAt,
    pickupState: agencyGuide?.pickup_state ?? null,
    agencyBranch: agencyGuide?.agency_branch ?? null,
    agencyArrivedAt: agencyGuide?.agency_arrived_at ?? null,
    agencyExpiresAt: agencyGuide?.agency_expires_at ?? null,
    // Falso por defecto: solo la regla 0 lo pone en cierto, y solo cuando el
    // override es de verdad el que manda. Es lo que dibuja el candado.
    overrideApplied: false,
  };

  // La venta histórica terminó en Kapta. Conserva el rollup de cada salida;
  // ni una guía posterior ni un reporte del courier reactivan la venta.
  const commercialCancelledAt = legacySaleCancelledAt(events);
  if (commercialCancelledAt) return {
    ...rollup, general: "anulado", operational: "anulado",
    since: commercialCancelledAt, source: "kapta", overrideApplied: false,
  };

  // ── 0. Override manual: un humano decidió, nada AUTOMÁTICO lo pisa.
  //
  // Con UNA excepción, y no es un automatismo: anular el pedido en Shopify
  // también lo hace una persona. Si lo hizo DESPUÉS del cambio manual, la suya
  // es la decisión vigente — el candado existe para que un courier o un cron no
  // pisen el criterio de alguien, no para que un criterio del martes gane a otro
  // del jueves.
  //
  // Pasó en #KP126722: el 12/08 se marcó «Pendiente · no responde», luego se
  // anuló en Shopify —productos eliminados, total 0— y el Master lo siguió
  // enseñando como Pendiente · Provincia COD. O sea dentro de la cola operativa,
  // llamable y despachable, por S/ 99 que ya no existían.
  //
  // La anulación NO gana un privilegio nuevo: deja de estar tapada. Al ceder, el
  // pedido baja por la cadena normal, así que «entregado es pegajoso» y «devuelto
  // exige evidencia» siguen por delante, igual que para cualquier otro pedido
  // anulado. Se resuelve como si el override no se hubiera escrito.
  const cancelledAfterOverride = Boolean(
    override && order.cancelled_at && order.cancelled_at > override.occurred_at,
  );
  // Y REGISTRAR UNA SALIDA, por el mismo argumento (2026-09-14).
  //
  // El candado cedía ante la anulación en Shopify y ante nada más. Registrar la
  // guía también lo hace una PERSONA: los `guide_registered` y `guide_created`
  // de los últimos 30 días llevan actor los 3.672, y los 15.969 `courier_status`
  // —el camino automático, que es del que protege el candado— no lo llevan ni
  // uno. El `kind` ya distingue lo que hay que distinguir.
  //
  // QUÉ PASABA SIN ESTO. Ocho pedidos de Agencia se marcaron a mano
  // «disponible para recojo» y días después se les registró la guía Shalom. El
  // candado congelaba el estado legado en `en_proceso`, y como
  // `recogido_sin_pago_completo` exige `legacy.general === "entregado"`
  // (order-macro-stage.ts), figuraban como «En curso · recibido por courier»
  // estando recogidos. Medido: 11 pedidos, S/2.054, de los que S/1.062 estaban
  // recogidos y SIN COBRAR, escondidos detrás del candado. El más viejo llevaba
  // así desde el 4 de agosto.
  //
  // ALCANCE MEDIDO antes de tocarlo: de 1.418 pedidos con override, 472 tienen
  // registro de guía y solo 31 lo tienen POSTERIOR. De esos 31, el único cuyo
  // estado manual se pierde de verdad es #AUR174133 —marcado «devuelto» a las
  // 16:56 y con la guía de Aliclik registrada a las 20:15 del mismo día, que
  // acabó entregada y sin retorno—: el manual era prematuro y ceder es lo
  // correcto. Los demás o no cambian o pasan a lo que dice su guía.
  //
  // No gana un privilegio nuevo: el override deja de tapar, y el pedido baja por
  // la cadena normal — «entregado es pegajoso» y «devuelto exige evidencia»
  // siguen por delante, igual que en el caso de la anulación.
  const guideRegisteredAfterOverride = Boolean(
    override &&
      events.some(
        (event) => HUMAN_GUIDE_EVENTS.has(event.kind) && event.occurred_at > override.occurred_at,
      ),
  );
  // Y UNA ENTREGA QUE EL COURIER REPORTÓ DESPUÉS (owner, 07-12-2026).
  //
  // Un reporte del courier sigue sin soltar el candado —es de lo que protege—,
  // con una sola excepción: la entrega, cuando el cambio manual decía
  // «pendiente» o «en proceso», o sea «todavía no se entregó». «Entregado es
  // pegajoso» perdía contra un estado puesto a mano ANTES de que el paquete
  // llegara a la puerta: #KP200373, marcado «en proceso» el 27-10 y entregado
  // por Aliclik el 28-10, seguía «En tránsito» en Repro Lima el 07-12.
  //
  // ALCANCE MEDIDO ese día: 15 pedidos (1 de Lima, 13 de provincia COD, 1 de
  // agencia), ninguno con una entrega reportada antes del cambio manual. Los
  // cambios a «anulado» no se tocan (`OVERRIDE_YIELDS_TO_DELIVERY`): 3 pedidos
  // de Lima anulados a mano y entregados después quedan para una persona.
  //
  // Si la entrega ya estaba reportada cuando la persona cambió el estado, el
  // cambio la corrige a propósito y sigue mandando (`deliveryReportedAfter`).
  const deliveredAfterOverride = Boolean(
    override &&
      OVERRIDE_YIELDS_TO_DELIVERY.has(override.general_status) &&
      deliveryReportedAfter(guides, events, override.occurred_at),
  );
  if (override && !cancelledAfterOverride && !guideRegisteredAfterOverride && !deliveredAfterOverride) {
    return {
      ...rollup,
      general: override.general_status,
      operational:
        override.operational_status && isOperationalStatus(override.operational_status)
          ? override.operational_status
          : defaultOperationalFor(override.general_status),
      since: override.occurred_at,
      source: "manual",
      overrideApplied: true,
    };
  }

  // ── 1. Entregado (prevalece sobre todo lo demás)
  if (deliveredGuide || deliveredEvent) {
    return {
      ...rollup,
      general: "entregado",
      operational:
        deliveredGuide && isAgencyCourier(deliveredGuide.courier) ? "recogido" : "entregado",
      since: deliveredAt,
      source: deliveredCourier ?? "system",
    };
  }

  // ── 1.5 Reproprovincia: Aliclik no entregó, pero el PEDIDO sigue vivo.
  //
  // Hasta aquí llegaba un pedido con su única guía anulada por el courier y
  // caía dos ramas más abajo en «todas anuladas ⇒ anulado», o en «devuelto» si
  // el paquete ya había vuelto. Las dos borran la diferencia que el MOM §11
  // nombra como la única que importa: «nos cancelaron la venta» contra «el
  // courier no pudo». La regla vive en `lib/reproprovincia.ts`; aquí solo se
  // aplica.
  //
  // VA DESPUÉS de Entregado —eso es pegajoso— y CEDE ante la anulación en
  // Shopify: esa la decide una persona y gana, como en el override. Va ANTES de
  // Devuelto a propósito: un paquete que ya volvió al almacén sigue siendo
  // reenviable desde el stock de provincia mientras dure la ventana; el retorno
  // físico es inventario por conciliar, no el fin de la venta.
  //
  // `real` y no `guides`: una salida corregida como registro no es un intento
  // fallido, es un error de dedo.
  const recovery = order.cancelled_at
    ? null
    : recoveryActive(real, events, now, inputs.recoveryWindowDays, inputs.recoveryOperation);
  if (recovery) {
    return {
      ...rollup,
      general: "en_proceso",
      operational: "pendiente_nuevo_courier",
      since: recovery.closedAt,
      source: recovery.guide.courier,
    };
  }

  // ── 2. Devuelto confirmado (exige despacho + guía + retorno)
  //
  // ...Y QUE NO QUEDE OTRA SALIDA VIVA (29-09-2026). Con una salida nueva en
  // marcha el pedido no está devuelto: lo está esa caja. Es el principio 7 del
  // MOM —varias salidas a la vez— y su ejemplo del §7: «Aliclik retornando y
  // Swayp repartiendo» es En curso. Sin esto, el paquete que volvía mandaba el
  // pedido a «Devuelto · Por cerrar» aunque el reenvío ya estuviera en la calle:
  // 86 reenvíos Swayp de provincia estaban así, y una salida nueva de Grupo GF
  // tras un retorno de Tanders habría salido de su lista nada más tomarla.
  const liveOutput = real.some(
    (g) => (g.delivery_status === "pendiente" || g.delivery_status === "en_ruta") && !g.returned_at,
  );
  if (returnProven && !liveOutput) {
    return {
      ...rollup,
      general: "devuelto",
      operational: "devuelto_al_origen",
      since: returnedAt,
      source: returnedGuide?.courier ?? "system",
    };
  }

  // ── 3. Anulado — principalmente desde Shopify (§3.4)
  if (order.cancelled_at) {
    return {
      ...rollup,
      general: "anulado",
      operational: "anulado",
      since: order.cancelled_at,
      source: "shopify",
    };
  }
  // Todas las guías cerradas como anuladas y ninguna activa: la operación ya lo
  // dio por perdido aunque todavía no se haya anulado en Shopify (caso Lima,
  // §9). Es reversible con un override.
  //
  // Las CORRECCIONES DE REGISTRO quedan fuera del reparto (`real`): una salida
  // anulada por el botón «Anular salida», sin haber salido de la empresa, no es
  // prueba de que nadie se rindiera — el MOM la define como corregir el courier
  // equivocado. Con una sola salida, contarla cerraba la venta al corregirla y
  // encima bloqueaba la guía nueva que motivaba la corrección (#KP127639).
  if (real.length && real.every((g) => g.delivery_status === "anulado")) {
    return {
      ...rollup,
      general: "anulado",
      operational: "anulado",
      since: maxIso(...real.map((g) => g.closed_at ?? guideMovedAt(g))),
      source: currentReal?.courier ?? "system",
    };
  }

  // ── 4. En proceso — hay gestión logística iniciada
  // `currentReal` y no `current`: con la salida corregida como única guía, la
  // versión anterior daba el pedido «en proceso» por una gestión que se acababa
  // de deshacer. Sin gestión viva, el pedido vuelve a Preparación (§4).
  if (currentReal) {
    // Un retorno reclamado sin evidencia NO cierra el pedido, pero sí se ve. Uno
    // PROBADO de otra salida ya está dicho en su guía: aquí manda la que sigue viva.
    const operational = returnClaimed && !returnProven
      ? "en_proceso_de_retorno"
      : inProgressOperational(real, currentReal, now);
    return {
      ...rollup,
      general: "en_proceso",
      operational,
      since: maxIso(currentReal.assigned_at, currentReal.created_at) ?? lastMovementAt,
      source: currentReal.courier,
    };
  }

  // ── 5. Pendiente
  return {
    ...rollup,
    general: "pendiente",
    operational: pendingOperational(order, guides, events),
    since: order.created_at,
    source: "shopify",
  };
}

/** Estado operativo por defecto de un estado general (para overrides sin detalle). */
export function defaultOperationalFor(general: GeneralStatus): string {
  switch (general) {
    case "entregado":
      return "entregado";
    case "anulado":
      return "anulado";
    case "devuelto":
      return "devuelto_al_origen";
    case "en_proceso":
      return "en_seguimiento";
    case "pendiente":
    default:
      return "sin_confirmar";
  }
}

/**
 * ¿El estado `next` puede reemplazar automáticamente a `prev`? Solo se avanza en
 * la jerarquía; nunca se retrocede sin intervención manual. Mismo espíritu que
 * reconcileDeliveryStatus() en lib/shipments.ts, un nivel más arriba.
 */
export function canAdvanceGeneral(prev: string | null | undefined, next: GeneralStatus): boolean {
  if (!prev || !isGeneralStatus(prev)) return true;
  return GENERAL_PRIORITY[next] >= GENERAL_PRIORITY[prev];
}

/** Antigüedad en días del estado actual (§14 "antigüedad en el estado actual"). */
export function daysInStatus(since: string | null, now: string = new Date().toISOString()): number | null {
  if (!since) return null;
  const ms = Date.parse(now) - Date.parse(since);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor(ms / 86_400_000));
}

/**
 * Días que el paquete lleva disponible en la agencia (§10). Null cuando no
 * aplica o no consta la fecha de llegada.
 */
export function daysInAgency(
  arrivedAt: string | null,
  now: string = new Date().toISOString(),
): number | null {
  return daysInStatus(arrivedAt, now);
}

/** ¿Está por vencer el plazo de recojo? `withinDays` de margen. */
export function isExpiringSoon(
  expiresAt: string | null,
  now: string = new Date().toISOString(),
  withinDays = 3,
): boolean {
  if (!expiresAt) return false;
  const left = Date.parse(expiresAt) - Date.parse(now);
  if (!Number.isFinite(left)) return false;
  return left <= withinDays * 86_400_000;
}
