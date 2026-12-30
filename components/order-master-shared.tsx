"use client";

// Piezas compartidas entre el Master de Pedidos y la ficha del pedido
// (order-drawer.tsx): formato de fechas y dinero, chapas de estado y botones
// de anular salidas. Viven aparte para que la ficha pueda montarse en
// cualquier pantalla sin arrastrar la tabla del Master.
//
// FILTRA LA BASE, NO ESTA PANTALLA. Antes se bajaban las ~10.000 filas al
// navegador y se filtraban en memoria: 13 MB por carga, otra vez enteras en cada
// cambio de pestaña, y unos diez segundos mirando el esqueleto. Ahora llega UNA
// página de 100 filas ya filtrada y ordenada (~100 KB).
//
// Los filtros viven en la URL, que es lo que permite que el servidor sepa qué
// traer. De ahí salen gratis dos cosas: una vista filtrada se puede compartir
// por enlace, y atrás/adelante del navegador funcionan.
//
// El coste, para que quede dicho: cada clic en un filtro es un viaje al
// servidor en vez de ser instantáneo. Se disimula con `useTransition`, que
// mantiene el listado anterior en pantalla mientras llega el nuevo en vez de
// parpadear a vacío.

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import {
  IconActivity,
  IconAgentBadge,
  IconAlert,
  IconBot,
  IconCalendar,
  IconCalendarRepeat,
  IconCart,
  IconChat,
  IconCheck,
  IconClipboard,
  IconHeadset,
  IconLock,
  IconMapPin,
  IconMoney,
  IconNavigate,
  IconPackage,
  IconPackageCheck,
  IconPhone,
  IconReceipt,
  IconTruck,
  IconUndo,
  IconWhatsApp,
  IconX,
} from "@/components/icons";
import { timelineFact, type TimelineFactInput, type TimelineIcon } from "@/lib/order-timeline-fact";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { Card, cn, EmptyState, STICKY_HEAD, TABLE_LAYER, TABLE_WRAP_PAGE_X } from "@/components/ui";
import {
  frozenCellStyle,
  frozenOffsets,
  frozenTextWidth,
  type FrozenKey,
} from "@/lib/master-table-columns";
import { AliclikGuidePanel } from "@/components/aliclik-guide-panel";
import { CopyButton } from "@/components/copy-button";
import { AliclikCoverageProbe } from "@/components/aliclik-coverage-probe";
import { DirectFenixGuideModal } from "@/components/direct-fenix-guide-modal";
import { ManualRouteOutputModal } from "@/components/manual-route-output-modal";
import { OrderClosureDesk } from "@/components/order-closure-desk";
import { OrderRouteDesk } from "@/components/order-route-desk";
import { ChecklistFilter } from "@/components/filters";
import { PickupKeyPanel, ShalomPickupKeyPanel } from "@/components/pickup-key-panel";
import { TandersGuideModal } from "@/components/tanders-guide-modal";
import { markTandersLabelGenerated } from "@/app/dashboard/pedidos/tanders-actions";
import { ShalomGuideModal } from "@/components/shalom-guide-modal";
import { cancelShalomGuide } from "@/app/dashboard/pedidos/shalom-actions";
import { shalomGuideIsCancelable } from "@/lib/shalom/draft";
import { fenixOutputIsCancelable, manualOutputIsCancelable } from "@/lib/shipment-output";
import {
  addOrderComment,
  cancelFenixOutput,
  cancelManualRouteOutput,
  clearOrderGeo,
  createManualRouteOutputsBulk,
  getOrderMasterChangeToken,
  loadOrderDetail,
  resolveLabelsForOrders,
  loadOrderGeo,
  applyOrderStatusBulk,
  loadConfirmationBrief,
  registerConfirmationAttempt,
  descartarRecuperacion,
  registerReturn,
  registerClosureAction,
  relinkGuide,
  setOrderStatus,
  setStoreConfirmationCycle,
  updateOrderGeo,
  type BulkRouteOutputFailure,
  type ManualRouteCourier,
  type MasterActionState,
  type OrderGeoInput,
} from "@/app/dashboard/pedidos/actions";
import { limaTodayKey } from "@/lib/shipments";
import { COURIER_TBD } from "@/lib/shipment-output";
import {
  AGENCY_COURIER_OPTIONS,
  needsAttestedAgencyShipment,
} from "@/lib/agency-attested-shipment";
import {
  agencyHasActivity,
  emptyFilters,
  hasActiveFilters,
  MANAGEMENT_DAY_STEPS,
  managementDayLabel,
  PAYMENT_CHECK_OPTIONS,
  type AgencySummary,
  type MasterFilters,
  type MasterSortKey,
} from "@/lib/order-master-filters";
import { buildMasterQuery } from "@/lib/master-query";
import { OrderLineItems } from "@/components/order-line-items";
import {
  GENERAL_STATUSES,
  daysInAgency,
  daysInStatus,
  generalLabel,
  isGeneralStatus,
  operationalLabel,
  operationalStatusesFor,
  type GeneralStatus,
} from "@/lib/order-status";
import { RIDER_DELIVERED_HINT, RIDER_DELIVERED_LABEL } from "@/lib/lima-delivery";
import {
  MACRO_SUBSTAGES_BY_STAGE,
  macroStageLabel,
  macroSubstageLabel,
  type OrderMacroStage,
  type MacroSubstage,
} from "@/lib/order-macro-stage";
import { KEY_STATE_LABEL, PAYMENT_STATE_LABEL, type KeyState, type PaymentState } from "@/lib/pickup-key";
import { orderPaymentPanelPresentation } from "@/lib/order-payment-panel";
import { PAYMENT_GATEWAY_LABEL } from "@/lib/payment-gateway";
import {
  CONFIRMATION_CHANNELS,
  CONFIRMATION_MAX_DAYS,
  CONFIRMATION_RESULTS,
  confirmationChannelLabel,
  confirmationDays,
  confirmationDueBucket,
  confirmationResult,
  confirmationResultLabel,
  limaDayKey,
} from "@/lib/order-confirmation";
import {
  MASTER_VIEWS,
  type MasterCounts,
  type MasterView,
  type ConfirmationDueCounts,
  type OrderConfirmationBrief,
  type OrderMasterDetail,
  type TimelineEntry,
} from "@/lib/orders-master-access";
import {
  DISPATCH_STATE_LABEL,
  PAYMENT_REQUIREMENT_LABEL,
  PRIOR_OUTCOME_LABEL,
  countLaterOrders,
  dispatchState,
  priorCourier,
  priorOutcome,
  needsConfirmationBrief,
  priorTiming,
  sameProducts,
  type PaymentRequirement,
  type PriorOrderSnapshot,
  type PriorOutcome,
} from "@/lib/order-confirmation-brief";
import { outputDisplayCode } from "@/lib/shipment-output";
import type { RouteCandidate } from "@/lib/order-route-plan";
import type { OrderMasterRow, StoreSummary } from "@/lib/types";

// ---------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(+d)) return "—";
  return d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(+d)) return "—";
  return d.toLocaleString("es-PE", {
    timeZone: "America/Lima",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Antigüedad legible: lo que el equipo mira para detectar lo estancado. */
export function fmtAge(since: string | null): string {
  const days = daysInStatus(since);
  if (days === null) return "—";
  if (days === 0) return "hoy";
  if (days === 1) return "1 día";
  return `${days} días`;
}

export function fmtMoney(value: number | null): string {
  if (value === null || value === undefined) return "—";
  return `S/ ${value.toFixed(2)}`;
}

export const MODE_LABEL: Record<string, string> = {
  cod: "Contraentrega",
  agency: "Agencia",
};

// El estado comercial en chapa de 4 px y par de tono (DESIGN.md): en curso es
// información, entregado es correcto, devuelto es crítico; pendiente y anulado,
// neutros.
const STATUS_TONE: Record<string, string> = {
  pendiente: "bg-line text-ink-600",
  en_proceso: "bg-info-bg text-info-fg",
  entregado: "bg-ok-bg text-ok-fg",
  anulado: "bg-line text-ink-600",
  devuelto: "bg-crit-bg text-crit-fg",
};

// La chapa de cobertura vive en su propio módulo para que Ajustes la use sin
// cargar el Master; aquí se reexporta para quien ya la importaba de este.
export { CoverageBadge } from "@/components/coverage-badge";

/**
 * Anular una guía de Shalom, en dos pasos.
 *
 * Crear emite una guía real y cobrable de un solo clic, así que deshacer no
 * puede ser otro clic a su lado: un resbalón del ratón en una lista de guías
 * anularía un despacho. El primer clic solo cambia el botón por una pregunta con
 * el número de guía delante; el segundo es el que llama.
 *
 * El botón únicamente aparece mientras Shalom todavía deja borrar (ver
 * `shalomGuideIsCancelable`), pero eso es cortesía de interfaz: el servidor
 * revalida las mismas condiciones, porque un botón que no se pinta no es una
 * autorización.
 */
export function ShalomCancelButton({
  shipmentId,
  guideCode,
  codigo,
  onDone,
}: {
  shipmentId: string;
  guideCode: string | null;
  codigo: string | null;
  onDone: (notice: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (busy) return <span className="text-[13px] text-ink-500">Anulando…</span>;

  if (!confirming) {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
          className="inline-flex items-center text-[13px] font-medium text-crit-fg underline-offset-2 hover:underline pointer-coarse:min-h-11"
        >
          Anular
        </button>
        {error && <span role="alert" className="w-full text-[13px] text-crit-fg">{error}</span>}
      </>
    );
  }

  return (
    <span className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-crit-wash px-3 py-2">
      <span className="text-[13px] leading-5 text-ink-700">
        ¿Anular la guía <strong className="font-semibold text-ink-900">{guideCode ?? "—"}</strong>
        {codigo ? ` (${codigo})` : ""} en Shalom? No se puede deshacer. Puede tardar un minuto.
      </span>
      <button
        type="button"
        onClick={async () => {
          setBusy(true);
          const res = await cancelShalomGuide(shipmentId);
          setBusy(false);
          setConfirming(false);
          if ("error" in res) setError(res.error);
          else onDone(res.notice);
        }}
        disabled={busy}
        className="inline-flex h-8 items-center rounded-md bg-white px-2.5 text-[13px] font-semibold text-crit-fg shadow-control ring-1 ring-inset ring-line-strong transition-colors hover:bg-crit-wash disabled:opacity-60 pointer-coarse:h-11"
      >
        {busy ? "Anulando…" : "Sí, anular"}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => setConfirming(false)}
        className="inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-semibold text-ink-600 transition-colors hover:bg-white/70 hover:text-ink-900 pointer-coarse:h-11"
      >
        Cancelar
      </button>
    </span>
  );
}

/**
 * Anular la guía de Swayp de una salida, también en dos pasos.
 *
 * El texto de confirmación cambia según lo que vaya a pasar, porque son dos
 * cosas distintas: si la salida era una «por definir» rellenada, la caja se
 * queda —sigue armada y rotulada— y solo deja de tener courier; si nació como
 * guía Swayp directa, la salida se anula. Prometer lo que no es haría que la
 * operadora dudara justo en el clic que no se deshace.
 */
export function FenixCancelButton({
  shipmentId,
  guideCode,
  wasFilled,
  onDone,
}: {
  shipmentId: string;
  guideCode: string | null;
  /** ¿La salida nació «por definir» y se le escribió la guía encima? */
  wasFilled: boolean;
  onDone: (notice: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (busy) return <span className="text-[13px] text-ink-500">Anulando…</span>;

  if (!confirming) {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
          className="inline-flex items-center text-[13px] font-medium text-crit-fg underline-offset-2 hover:underline pointer-coarse:min-h-11"
        >
          Anular guía Swayp
        </button>
        {error && <span role="alert" className="w-full text-[13px] text-crit-fg">{error}</span>}
      </>
    );
  }

  return (
    <span className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-crit-wash px-3 py-2">
      <span className="text-[13px] leading-5 text-ink-700">
        ¿Anular la guía <strong className="font-semibold text-ink-900">{guideCode ?? "—"}</strong>?{" "}
        {wasFilled
          ? "La caja se queda como está y la salida vuelve a quedar sin courier, lista para otra guía."
          : "La salida queda anulada."}{" "}
        Solo si el paquete sigue en almacén.
      </span>
      <button
        type="button"
        onClick={async () => {
          setBusy(true);
          const res = await cancelFenixOutput(shipmentId);
          setBusy(false);
          setConfirming(false);
          if (res.error) setError(res.error);
          else onDone(res.notice ?? "Guía Swayp anulada.");
        }}
        className="inline-flex h-8 items-center rounded-md bg-white px-2.5 text-[13px] font-semibold text-crit-fg shadow-control ring-1 ring-inset ring-line-strong transition-colors hover:bg-crit-wash pointer-coarse:h-11"
      >
        Sí, anular
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-semibold text-ink-600 transition-colors hover:bg-white/70 hover:text-ink-900 pointer-coarse:h-11"
      >
        Cancelar
      </button>
    </span>
  );
}

/**
 * Anular una salida de ruta manual, también en dos pasos.
 *
 * Es el botón que faltaba: el modal de Shalom decía "anúlala antes de crear
 * otra" y no había dónde. Una salida `por definir` creada por error dejaba el
 * pedido sin poder emitir ninguna guía ni finalizarse.
 *
 * No llama a ningún courier —estas salidas no tienen API— así que el texto de
 * confirmación habla de la caja, que es lo que la operadora tiene delante: si el
 * paquete ya salió, el camino es el retorno y no esto.
 */
export function ManualOutputCancelButton({
  shipmentId,
  label,
  onDone,
}: {
  shipmentId: string;
  label: string;
  onDone: (notice: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (busy) return <span className="text-[13px] text-ink-500">Anulando…</span>;

  if (!confirming) {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
          className="inline-flex items-center text-[13px] font-medium text-crit-fg underline-offset-2 hover:underline pointer-coarse:min-h-11"
        >
          Anular salida
        </button>
        {error && <span role="alert" className="w-full text-[13px] text-crit-fg">{error}</span>}
      </>
    );
  }

  return (
    <span className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-crit-wash px-3 py-2">
      <span className="text-[13px] leading-5 text-ink-700">
        ¿Anular <strong className="font-semibold text-ink-900">{label}</strong>? Solo si la caja sigue en almacén; si ya salió con el
        motorizado, registra su retorno.
      </span>
      <button
        type="button"
        onClick={async () => {
          setBusy(true);
          const res = await cancelManualRouteOutput(shipmentId);
          setBusy(false);
          setConfirming(false);
          if (res.error) setError(res.error);
          else onDone(res.notice ?? `${label} anulada.`);
        }}
        className="inline-flex h-8 items-center rounded-md bg-white px-2.5 text-[13px] font-semibold text-crit-fg shadow-control ring-1 ring-inset ring-line-strong transition-colors hover:bg-crit-wash pointer-coarse:h-11"
      >
        Sí, anular
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-semibold text-ink-600 transition-colors hover:bg-white/70 hover:text-ink-900 pointer-coarse:h-11"
      >
        Cancelar
      </button>
    </span>
  );
}

/**
 * La chapa del estado general. Con `riderDelivered` (`limaRiderDelivered`: el motorizado reportó la entrega y falta
 * validar el cierre) dice «Entregado · por validar» en vez de «En proceso» (owner, 05-12-2026): es solo la etiqueta,
 * el estado no cambia.
 */
export function StatusBadge({ status, locked, riderDelivered }: { status: string; locked?: boolean; riderDelivered?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-xs font-medium leading-none",
        riderDelivered ? "bg-ok-bg text-ok-fg ring-1 ring-inset ring-ok-fg/25" : STATUS_TONE[status] ?? "bg-line text-ink-600",
      )}
      title={riderDelivered ? RIDER_DELIVERED_HINT : locked ? "Estado fijado manualmente: el recálculo automático no lo pisa" : undefined}
    >
      {riderDelivered ? RIDER_DELIVERED_LABEL : generalLabel(status)}
      {locked && (
        <>
          <IconLock aria-hidden className="size-3" strokeWidth={2.2} />
          <span className="sr-only">(fijado a mano)</span>
        </>
      )}
    </span>
  );
}

// Los tonos de macroetapa son regla del MOM (§25): ámbar para confirmación,
// celeste para preparación, índigo para despacho, cian para seguimiento,
// naranja para cierre, verde para completado y gris para consulta. Son la única
// excepción a la paleta de estados del mundo de operación (DESIGN.md), y van en
// chapa de 4 px como el resto.
const MACRO_STAGE_TONE: Record<string, string> = {
  por_confirmar: "bg-amber-100 text-amber-800",
  preparacion: "bg-sky-100 text-sky-800",
  por_despachar: "bg-indigo-100 text-indigo-800",
  en_curso: "bg-cyan-100 text-cyan-800",
  por_cerrar: "bg-orange-100 text-orange-800",
  finalizado: "bg-emerald-100 text-emerald-800",
};

const MACRO_STAGE_DOT: Record<string, string> = {
  por_confirmar: "bg-amber-500",
  preparacion: "bg-sky-500",
  por_despachar: "bg-indigo-500",
  en_curso: "bg-cyan-500",
  por_cerrar: "bg-orange-500",
  finalizado: "bg-emerald-500",
};

export function MacroStageBadge({ stage }: { stage: string | null | undefined }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded px-1.5 text-xs font-medium leading-none",
        MACRO_STAGE_TONE[stage ?? ""] ?? "bg-line text-ink-600",
      )}
    >
      {macroStageLabel(stage)}
    </span>
  );
}

/** El tono de la macroetapa en un cuadro de 8 px: la leyenda de las chapas. */
export function MacroStageDot({ stage }: { stage: string }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-[2px]", MACRO_STAGE_DOT[stage] ?? "bg-ink-300")} />;
}

const TIMELINE_ICON: Record<TimelineIcon, (props: { className?: string; strokeWidth?: number }) => ReactNode> = {
  pedido: IconCart,
  confirmado: IconCheck,
  llamada: IconPhone,
  agente: IconHeadset,
  mensaje: IconWhatsApp,
  nota: IconChat,
  pago: IconMoney,
  guia: IconReceipt,
  paquete: IconPackage,
  programado: IconCalendar,
  despacho: IconTruck,
  motorizado: IconNavigate,
  entregado: IconPackageCheck,
  reprogramado: IconCalendarRepeat,
  fallo: IconAlert,
  devuelto: IconUndo,
  anulado: IconX,
  expediente: IconClipboard,
  clave: IconLock,
  automatico: IconBot,
  ubicacion: IconMapPin,
  estado: IconActivity,
  agente_ia: IconAgentBadge,
};

/**
 * El marcador de un movimiento en la Actividad de la ficha: un disco de 28 px
 * sobre el riel con el icono de 16 px del hecho (`lib/order-timeline-fact.ts`). Los
 * hitos toman el par de su macroetapa (el mismo de `MacroStageBadge`); el resto
 * va en el lavado gris de consulta. Decorativo: el título dice lo mismo.
 */
export function TimelineMarker({ entry }: { entry: TimelineFactInput }) {
  const fact = timelineFact(entry);
  // El agente de IA: su hexágono naranja con ojos es el marcador entero, con su
  // propio halo, para distinguirlo de una persona (owner, 09-11-2026).
  if (fact.icon === "agente_ia") {
    return (
      <span
        aria-hidden
        data-timeline-fact="agente_ia"
        data-timeline-stage="consulta"
        className="absolute -left-10 -top-1 grid size-7 place-items-center text-orange-500"
      >
        <IconAgentBadge className="size-7" />
      </span>
    );
  }
  const Icon = fact.icon ? TIMELINE_ICON[fact.icon] : null;
  return (
    <span
      aria-hidden
      data-timeline-fact={fact.icon ?? "otro"}
      data-timeline-stage={fact.stage ?? "consulta"}
      className={cn(
        "absolute -left-10 -top-1 grid size-7 place-items-center rounded-full ring-[3px] ring-white",
        fact.stage ? MACRO_STAGE_TONE[fact.stage] : "bg-wash text-ink-500",
      )}
    >
      {Icon ? <Icon className="size-4" /> : <span className="size-1.5 rounded-full bg-ink-300" />}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------


/**
 * Indicador de cobro y clave (§"Información visible en el Master"). La clave EN
 * SÍ nunca aparece en la tabla: solo su estado.
 */
export function PaymentIndicator({
  paymentState,
  keyState,
}: {
  paymentState: string | null;
  keyState: string | null;
}) {
  if (!paymentState && !keyState) return <>—</>;
  const pay = paymentState ? (PAYMENT_STATE_LABEL[paymentState as PaymentState] ?? paymentState) : null;
  const key = keyState ? (KEY_STATE_LABEL[keyState as KeyState] ?? keyState) : null;
  const alert = paymentState === "posible_duplicado";
  return (
    <span className={cn(alert && "font-semibold text-crit-fg")} title={key ?? undefined}>
      {pay}
      {key && key !== "Sin clave" ? ` · ${key}` : ""}
    </span>
  );
}

/** Días en agencia, resaltando el vencimiento cercano — el dato accionable. */
export function AgencyDays({
  arrivedAt,
  expiresAt,
}: {
  arrivedAt: string | null;
  expiresAt: string | null;
}) {
  const days = daysInAgency(arrivedAt);
  if (days === null && !expiresAt) return <>—</>;
  const left = expiresAt ? Date.parse(expiresAt) - Date.now() : null;
  const soon = left !== null && Number.isFinite(left) && left <= 3 * 86_400_000;
  return (
    <span
      className={cn("tabular-nums", soon && "font-semibold text-warn-fg")}
      title={expiresAt ? `Vence el ${fmtDate(expiresAt)}` : undefined}
    >
      {days === null ? "—" : days}
    </span>
  );
}

export const TIMELINE_LABEL: Record<string, string> = {
  created: "Pedido creado",
  confirmed: "Pedido confirmado",
  cancelled_shopify: "Anulado en Shopify",
  legacy_shopify_sale_cancelled: "Venta histórica anulada en Kapta",
  woo_sale_ended_pending_return: "Venta terminada · retorno pendiente",
  woo_sale_return_synced: "Retorno e inventario confirmados · cancelado en WooCommerce",
  woo_sale_return_sync_failed: "Stock pendiente en WooCommerce · revisar",
  // MOM §38.3: la tienda WooCommerce anuló o reactivó el pedido. La nota dice
  // quién («por <usuario de WordPress>» o «WooCommerce (automático)»).
  cancelled_woocommerce: "Anulado en WooCommerce",
  customer_name_update_requested: "Corrección de nombre solicitada",
  customer_name_updated: "Nombre del cliente corregido",
  reactivated_woocommerce: "Reactivado en WooCommerce",
  woo_processing_kapta: "Procesando en WooCommerce (pago validado)",
  courier_assigned: "Courier asignado",
  guide_registered: "Guía registrada",
  guide_created: "Guía creada",
  guide_cancelled: "Guía anulada",
  // Se completó o corrigió un dato de la guía (el código, por ejemplo). La
  // nota dice cuál y de dónde salió.
  guide_link_updated: "Guía actualizada",
  // Cotejar Shalom no encontró la guía en el listado de la cuenta (MOM §12).
  guide_check: "Guía revisada con Shalom",
  // MOM §12: la clave quedó guardada (a mano o del listado de Shalom Pro). No
  // es darla: eso es `key_shared`.
  key_registered: "Clave de recojo registrada",
  aliclik_duplicate_resolution: "Resolución de posible duplicado Aliclik",
  route_output_created: "Salida y rótulo creados",
  route_output_cancelled: "Salida anulada",
  olva_tracking_linked: "Tracking de Olva registrado",
  route_output_filled: "Courier decidido sobre la salida",
  urpi_observation_resolved: "Observación de Urpi cerrada",
  dispatched: "Pedido despachado",
  out_for_delivery: "Salida a reparto",
  attempt_failed: "Intento fallido",
  novelty_solved: "Novedad de Swayp resuelta",
  comment: "Comentario",
  // Tipos que salían con el código crudo (13-10-2026). La nota dice el detalle.
  whatsapp_template: "Plantilla de WhatsApp enviada",
  key_view: "Clave de recojo consultada",
  key_shared: "Clave de recojo enviada",
  // MOM §12 (22-12-2026): el pago completó el pedido y la clave no salió sola.
  key_not_sent: "Clave de recojo sin enviar",
  payment: "Pago",
  // MOM §12: Flow cobró y Kapta no pudo registrarlo sola. La nota dice por qué.
  flow_payment_held: "Pago de Flow por revisar",
  payment_recipient_exception: "Pago validado con cuenta receptora no verificada",
  aliclik_risk_exception: "Excepción al riesgo de Aliclik",
  // MOM §8.6: Aliclik cerrado por riesgo de no entrega, levantado con motivo.
  aliclik_route_risk_exception: "Aliclik pese al riesgo de no entrega",
  // La guía automática del día programado (MOM §6.2) que no se pudo crear.
  aliclik_auto_guide_failed: "Guía automática no creada",
  // La guía GF automática de la mañana (MOM §29.17, 0345) que no se pudo crear.
  gf_auto_guide_failed: "Guía GF automática no creada",
  // MOM §6.1, «Confirmó por Chatby» (01-11-2026): la clienta escribió para
  // confirmar y algo no cuadró. La nota dice qué; lo confirma una persona.
  chatby_confirmation_held: "Confirmación por Chatby para la asesora",
  // MOM §6.1, «Guía automática para clientas con entregas» (0317): la clienta
  // confirmó por Chatby y la guía salió con el GPS de una entrega anterior suya
  // en la misma dirección. El motivo dice de qué pedido.
  chatby_history_guide: "Guía con el GPS de una entrega anterior",
  // MOM §25, «Chatby» (02-11-2026): lo que una persona le escribió a la clienta
  // desde la ficha. La nota es el texto; el autor, quien lo mandó.
  chatby_message: "Mensaje por WhatsApp (Chatby)",
  kapso_message: "Mensaje por WhatsApp (Kapso)",
  // El que mandó el agente de IA por el conector (MOM §42.9).
  agent_whatsapp: "WhatsApp del agente de IA",
  additional_output_reason: "Motivo de la salida adicional",
  recovery_discarded: "Recuperación de provincia descartada",
  confirmation_cancellation_task_created: "Tarea de anulación creada",
  // Repro Provincia: el resultado que informa el courier («Resultado Swayp: No contesta»).
  courier_report: "Resultado informado por el courier",
  // La nota de la oficina de GF para el motorizado (MOM §29.17, 30-12-2026).
  courier_note: "Nota del courier",
  confirmation_contact: "Intento de confirmación",
  // MOM §8.5: la llamada que hizo una persona desde la ficha, por Telnyx.
  browser_call: "Llamada desde Kapta",
  // MOM §8.7: la llamada que Anura hizo sonar desde la ficha (Click2Dial).
  anura_call: "Llamada con Anura",
  confirmation_followup: "Próximo contacto pactado",
  reschedule: "Reprogramación",
  reroute: "Reprogramación",
  courier_change: "Cambio de courier",
  delivered: "Entrega confirmada",
  // Lo que informa el courier por su API o su barrido (Aliclik, Shalom, Swayp):
  // la nota dice el estado crudo. Salía como «courier_status» sin traducir.
  courier_status: "Estado informado por el courier",
  // MOM §11.11 y §11.13: salió por Swayp sin confirmar; si no entrega, vuelve.
  swayp_desde_por_confirmar: "Enviado por Swayp desde Por confirmar",
  return_started: "Retorno iniciado",
  return_requested: "Retorno solicitado",
  return_received: "Devolución recibida en almacén",
  returned: "Pedido devuelto",
  inventory_reconciled: "Producto reingresado a inventario",
  merma_closed: "Merma cerrada",
  liquidation_observed: "Liquidación observada",
  liquidation_closed: "Liquidación conciliada",
  indemnity_requested: "Indemnización solicitada",
  indemnity_resolved: "Indemnización resuelta",
  // Declarados al resolver un posible duplicado de Aliclik (MOM §8.3).
  delivery_declared: "Entrega declarada por el equipo",
  courier_loss_declared: "Pérdida declarada · indemnización abierta",
  refund_requested: "Reembolso solicitado",
  refund_completed: "Reembolso confirmado",
  customer_return_started: "Devolución del cliente abierta",
  customer_return_resolved: "Devolución del cliente resuelta",
  order_finalized: "Expediente finalizado",
  order_reopened: "Expediente reabierto",
  status_override: "Estado cambiado manualmente",
  // MOM §19.0.1: una corrección de ubicación o una decisión por distrito movió
  // la cobertura. La nota dice el antes, el después y la causa.
  coverage_changed: "Cobertura cambiada",
  // Pedido acompañante (MOM §32): el mismo hecho en los dos pedidos; la nota
  // dice de qué lado está cada uno.
  companion_linked: "Caja compartida con otro pedido",
  companion_unlinked: "Caja compartida deshecha",
  // Camino del pedido en Grupo GF Courier (MOM §29.13): lo que escriben la
  // bandeja, la mesa de despacho, el teléfono del motorizado y Liquidaciones 2.
  logistics_request_accepted: "Tomado por Grupo GF Courier",
  logistics_request_rescheduled: "Salida prevista movida al día de la caja",
  dispatch_programmed: "Salida programada",
  dispatch_program_cleared: "Salida programada quitada",
  dispatch_program_overridden: "Salió otro día que el programado",
  // «Programar envío» (MOM §6.2): la fecha acordada antes de tener guía.
  dispatch_date_set: "Envío programado",
  dispatch_date_cleared: "Programación de envío quitada",
  dispatch_route_assigned: "Asignado a la caja del motorizado",
  dispatch_route_reassigned: "Movido a la caja de otro motorizado",
  package_ready: "Paquete armado en almacén",
  package_added: "Paquete puesto en una caja",
  package_removed: "Paquete retirado de la caja",
  office_checked: "Cotejado en oficina",
  pickup_checked: "Lo lleva el motorizado",
  pickup_declined: "No lo llevó el motorizado",
  returned_to_office: "No entregado: recibido en oficina",
  stop_reported: "Reporte del motorizado",
  // Repro Lima (MOM §9.5): kinds propios. Nunca `call`, `confirmation_contact`
  // ni `contact_attempt`, que gastan el cupo de confirmación.
  lima_repro_call: "Repro Lima: llamada",
  lima_repro_agreed: "Repro Lima: acuerdo",
  lima_repro_closed: "Repro Lima: caso cerrado",
  lima_retry_approved: "Reintento Aliclik aprobado",
  lima_retry_dismissed: "Reintento Aliclik: pasó a Repro Lima",
  lima_retry_auto_failed: "Reintento Aliclik automático no creado",
  route_reopened: "Ruta reabierta",
  delivered_unconfirmed_pickup: "Entregado sin confirmar recojo",
  handed_to_courier: "Entregado al courier",
  custody_transferred: "Custodia entregada al motorizado",
  manifest_created: "Caja abierta",
  manifest_cancelled: "Caja cancelada",
  import: "Reporte importado",
  call: "Gestión con el cliente",
  state_change: "Cambio de estado",
  note: "Nota",
  system: "Automático",
  // Cola de Leads (lo de ANTES del pedido). Llevan prefijo porque `note`,
  // `call` y `system` ya existen arriba con otro significado, y sin él una
  // gestión de Repro Provincia y una llamada de la asesora se leerían igual.
  lead_sale: "Venta cerrada por la asesora",
  lead_call: "Llamada al cliente (Leads)",
  lead_state_change: "Cambio de estado del lead",
  lead_note: "Nota de la asesora",
  lead_message: "Mensaje de la asesora (Leads)",
  lead_system: "Automático (Leads)",
  // Lo que escribe el agente de voz de leads (MOM §33): no es una asesora.
  lead_voice_agent: "Agente de voz (leads)",
};
