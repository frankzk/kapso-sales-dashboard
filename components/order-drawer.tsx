"use client";

// La ficha del pedido: el drawer con Operar, Información y Actividad. Antes
// vivía dentro de orders-master.tsx y solo se abría desde el Master; ahora es
// un componente propio para que cualquier pantalla del panel lo monte
// (components/order-drawer-host.tsx, MOM §25). Carga su propio detalle con
// loadOrderDetail, así que solo necesita el id del pedido y los permisos.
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

import { WEB_FORM_PIN_LABEL, isWebFormPin } from "@/lib/web-form-pin";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { phoneSaleCustomer, type PhoneSaleCustomer } from "@/lib/master-phone-sale";
import { CustomerOrderButton } from "@/components/customer-order-button";
import { CustomerNameEditor } from "@/components/customer-name-editor";
import { customerNameFromRaw } from "@/lib/order-customer-name";
import { updateOrderCustomerName } from "@/app/dashboard/pedidos/customer-name-actions";
import { cn } from "@/components/ui";
import {
  Badge,
  Banner,
  CARD_ZONE,
  CHECKBOX,
  FIELD,
  FIELD_BOX,
  OpsButton,
  SECTION_CARD,
  SectionHead,
  Skeleton,
  opsButtonClass,
  type BadgeTone,
} from "@/components/ops-ui";
import { SWAYP_ADDRESS_LIVE_BEFORE, swaypLiveGuides } from "@/lib/swayp-address";
import {
  IconArrowUpRight,
  IconCamera,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconChevronRight,
  IconList,
  IconLock,
  IconMapPin,
  IconPhone,
  IconReceipt,
  IconWhatsApp,
  IconX,
} from "@/components/icons";
import { AliclikGuidePanel } from "@/components/aliclik-guide-panel";
import { cancelGfCourierGuide, createGfCourierGuide, sendGfCourierAnotherBox } from "@/app/dashboard/pedidos/gf-courier-actions";
import { OrderCompanionPanel } from "@/components/order-companion-panel";
import { OrderChatbyPanel } from "@/components/order-chatby-panel";
import { OrderKapsoPanel } from "@/components/order-kapso-panel";
import { ReproLimaPanel, type ReproNotice, type ReproSaved } from "@/components/repro-lima-panel";
import { loadReproRow, recordReproGuideFromOperar } from "@/app/dashboard/pedidos/repro-lima/actions";
import { operarHandoffText, type OperarSalida } from "@/lib/repro-lima-operar";
import { reproStepHint } from "@/lib/repro-lima-step-hint";
import type { ReproRow } from "@/lib/repro-lima-access";
import { isReproLimaCandidate, reproAttendMode } from "@/lib/repro-lima-pending";
import { advanceReproLima, clearReproLimaHandoff, dropReproLimaClaim, handOffReproLima, reproLimaBoardOpen, reproLimaHandoff, reproLimaNext, reproLimaQueueVersion, subscribeReproLimaQueue } from "@/lib/repro-lima-queue";
import { DRAWER_PARAM, orderDrawerHref } from "@/lib/order-drawer-href";
import { reportClientPerformanceMetric } from "@/lib/client-performance";
import { AliclikDuplicatePanel } from "@/components/aliclik-duplicate-panel";
import { CopyButton, copyLabel, useCopyToClipboard } from "@/components/copy-button";
import { GuideNumber } from "@/components/guide-number";
import { AliclikCoverageProbe } from "@/components/aliclik-coverage-probe";
import { DirectFenixGuideModal } from "@/components/direct-fenix-guide-modal";
import { ManualRouteOutputModal } from "@/components/manual-route-output-modal";
import { OrderClosureDesk } from "@/components/order-closure-desk";
import { OrderRouteDesk, type GfCourierDeskResult } from "@/components/order-route-desk";
import { PickupKeyPanel, ShalomPickupKeyPanel } from "@/components/pickup-key-panel";
import { TandersGuideModal } from "@/components/tanders-guide-modal";
import { markTandersLabelGenerated } from "@/app/dashboard/pedidos/tanders-actions";
import { ShalomGuideModal } from "@/components/shalom-guide-modal";
import { cancelShalomGuide } from "@/app/dashboard/pedidos/shalom-actions";
import { createPrepayPaymentLink, exceptPagoOnlineCustomer, loadOrderPrepayStatus, type OrderPrepayStatus } from "@/app/dashboard/pedidos/prepay-actions";
import { PrepayListBanner } from "@/components/prepay-list-banner";
import { PagoOnlineBanner } from "@/components/pago-online-banner";
import { shalomGuideIsCancelable } from "@/lib/shalom/draft";
import { fenixOutputIsCancelable, manualOutputIsCancelable, nombreDeCourier, pickFillableRouteOutput } from "@/lib/shipment-output";
import {
  addOrderComment,
  cancelFenixOutput,
  cancelManualRouteOutput,
  clearOrderGeo,
  setOlvaTracking,
  createManualRouteOutputsBulk,
  getOrderMasterChangeToken,
  loadOrderDetail,
  resolveLabelsForOrders,
  loadOrderGeo,
  applyOrderStatusBulk,
  loadConfirmationBrief,
  loadCustomerHistory,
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
import { VoiceAgentPanel } from "@/components/voice-agent-panel";
import { loadLastKnownDestinations } from "@/app/dashboard/pedidos/last-destination-actions";
import {
  destinationNote,
  needsDestinationSuggestion,
  type LastKnownDestination,
} from "@/lib/last-known-destination";
import { wooSaleWasDispatched } from "@/lib/woo-sale-return";
import { endWooSalePendingReturn } from "@/app/dashboard/pedidos/woo-sale-return-actions";
import { WooCancelZone } from "@/components/woo-cancel-zone";
import { GfOutputCancelButton } from "@/components/gf-output-cancel-button";
import { GfCourierCancelButton } from "@/components/gf-courier-cancel-button";
import { courierDisplayName } from "@/lib/dispatched-with";
import { courierKey } from "@/lib/dispatch";
import { gfCancelRequested, gfCancelledBoxPending } from "@/lib/gf-courier-status";
import { gfOutputIsCancelableBeforeDispatch } from "@/lib/gf-output-cancel";
import { cancelWooOrder } from "@/app/dashboard/pedidos/woo-cancel-actions";
import { cancelLegacyShopifySale } from "@/app/dashboard/pedidos/legacy-sale-cancel-actions";
import type { WooCancelFacts } from "@/lib/woo-cancel";
import { OrderInvoicePanel } from "@/components/order-invoice-panel";
import { BrowserCallButton } from "@/components/browser-call";
import { AnuraCallButton, AnuraCallHistoryDetail, useAnuraOrderPanel } from "@/components/anura-call";
import { GuideGpsLine } from "@/components/guide-gps-line";
import {
  addCommentPhotos,
  CommentPhotoPicker,
  CommentPhotoStrip,
  commentPastedImages,
  uploadOrderCommentPhotos,
} from "@/components/order-comment-photos";
import { imageFilesFrom, ORDER_COMMENT_TYPE_SUGGESTIONS } from "@/lib/order-comment-photos";
import { shalomTicketShipment } from "@/lib/chatby-attachments";
import { anuraCallForEntry } from "@/lib/anura/ui";
import { UrpiAttemptsSection } from "@/components/urpi-attempts-section";
import { limaTodayKey } from "@/lib/shipments";
import { CoordinateOkLine, DispatchDatePanel } from "@/components/dispatch-date-panel";
import {
  SALE_HOY_HINT,
  confirmationProgramsDispatch,
  confirmationResultsFor,
  firstProgrammableDay,
  scheduleInsteadSection,
  withSection,
} from "@/lib/confirmation-dispatch";
import {
  DISPATCH_DATE_SET,
  DISPATCH_NEEDS_COORDINATE_ERROR,
  DISPATCH_NEEDS_LOCATION_ERROR,
  dispatchDateBadge,
  dispatchDateMax,
  dispatchCoordinateMissing,
  dispatchLocationMissing,
} from "@/lib/dispatch-date";

/** La coordenada guardada del pedido, o null (MOM §6.2: la que usa Aliclik). */
function savedCoordinate(row: { latitude?: number | string | null; longitude?: number | string | null }): { latitude: number; longitude: number } | null {
  const latitude = Number(row.latitude);
  const longitude = Number(row.longitude);
  if (row.latitude == null || row.longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

const DISPATCH_BADGE_TONE: Record<"info" | "warn" | "danger", BadgeTone> = { info: "info", warn: "warn", danger: "crit" };
import { downloadPdf } from "@/lib/download-pdf";
import {
  isFailedOutput,
  reprogramLabelState,
  type OutputForDecision,
  type ReprogramLabelState,
} from "@/lib/labels/resolve-output";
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
  ORDER_COVERAGE_LABEL,
  type OrderCoverage,
} from "@/lib/order-coverage";
import {
  GENERAL_STATUSES,
  SET_STATUS_ADMIN_NOTE,
  daysInAgency,
  daysInStatus,
  generalLabel,
  isGeneralStatus,
  operationalLabel,
  operationalStatusesFor,
  shipmentIsReturning,
  shipmentStateLabel,
  type GeneralStatus,
} from "@/lib/order-status";
import { limaRiderDelivered } from "@/lib/lima-delivery";
import {
  MACRO_SUBSTAGES_BY_STAGE,
  classifyOperation,
  macroStageLabel,
  macroSubstageLabel,
  type OrderMacroStage,
  type MacroSubstage,
} from "@/lib/order-macro-stage";
import { KEY_STATE_LABEL, PAYMENT_STATE_LABEL, type KeyState, type PaymentState } from "@/lib/pickup-key";
import { codPaymentPanel, orderPaymentPanelFor } from "@/lib/order-payment-panel";
import { swaypDesdeConfirmacionOffer } from "@/lib/swayp-desde-confirmacion-offer";
import { EnviarPorSwaypDesdeConfirmacion } from "@/components/swayp-desde-confirmacion-offer";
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
import { aliclikDoorBan, ROUTES_STILL_ALLOWED_LABEL } from "@/lib/door-rejection";
import {
  aliclikRouteRisk,
  routeRiskReasonText,
  ROUTE_RISK_ROUTES_LABEL,
  ROUTE_RISK_TITLE,
} from "@/lib/aliclik-route-risk";
import { outputDisplayCode } from "@/lib/shipment-output";
import { formatOlvaTracking, OLVA_TRACKING_URL } from "@/lib/olva/tracking";
import { formatCurrency } from "@/lib/metrics";
import type { GfGuideMismatch } from "@/lib/gf-courier-order";
import { gfDeliverySentence, gfDeliverySummary, type GfDelivery } from "@/lib/gf-delivery";
import { returnManifestPath } from "@/lib/return-manifest";
import type { ReturnManifestDrawerEntry } from "@/lib/return-manifest-access";
import {
  eventNoteLabel,
  orderAdminLink,
  orderPlatformName,
  statusSourceLabel,
  type OrderAdminLink,
  type OrderPlatformName,
} from "@/lib/order-admin-url";
import { orderPuntoText, type PuntoCollect } from "@/lib/order-punto";
import { courierEventTitle, timelineOriginLabel } from "@/lib/order-timeline-fact";
import { outputRouteDay } from "@/lib/output-route-day";
import { aliclikGuideOffered, type RouteCandidate } from "@/lib/order-route-plan";
import type { OrderMasterRow, ShipmentRow, StoreSummary } from "@/lib/types";
import { OrderLink } from "@/components/order-link";

// ---------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------

import {
  AgencyDays,
  CoverageBadge,
  FenixCancelButton,
  MacroStageBadge,
  ManualOutputCancelButton,
  MODE_LABEL,
  PaymentIndicator,
  ShalomCancelButton,
  StatusBadge,
  TIMELINE_LABEL,
  TimelineMarker,
  fmtAge,
  fmtDate,
  fmtDateTime,
  fmtMoney,
} from "@/components/order-master-shared";

export type DrawerSectionId =
  | "resumen"
  | "confirmacion"
  | "ubicacion"
  | "productos"
  | "pagos"
  | "rutas"
  | "aliclik"
  | "guias"
  | "cierre"
  | "comentario"
  | "acciones"
  | "historial";

/**
 * Lo que dice el índice bajo las pestañas por cada sección. Corto a propósito:
 * el título largo ya está en la tarjeta. Una sección sin entrada aquí no sale
 * en el índice.
 */
const INDEX_LABEL: Record<string, string> = {
  resumen: "Situación",
  confirmacion: "Confirmación",
  rutas: "Mesa de ruta",
  pagos: "Cobro",
  aliclik: "Aliclik",
  guias: "Salidas y guías",
  cierre: "Cierre",
  comentario: "Comentario",
  acciones: "Gestión manual",
  cliente: "Pedido y cliente",
  ubicacion: "Ubicación",
  productos: "Productos",
  historial: "Actividad",
};

/** Las mismas de arriba, para validar la sección que llega por la URL. */
export const DRAWER_SECTION_IDS: readonly DrawerSectionId[] = [
  "resumen",
  "confirmacion",
  "ubicacion",
  "productos",
  "pagos",
  "rutas",
  "aliclik",
  "guias",
  "cierre",
  "comentario",
  "acciones",
  "historial",
];

export type DrawerWorkspaceView = "operar" | "informacion" | "actividad" | "punto" | "chatby" | "kapso" | "reprolima";

interface DrawerNextAction {
  eyebrow: string;
  title: string;
  description: string;
  cta: string;
  target?: DrawerSectionId;
  href?: string;
  tone: "indigo" | "amber" | "emerald" | "slate";
}

const DRAWER_STAGE_ORDER = MASTER_VIEWS.filter(
  (view): view is { key: OrderMacroStage; label: string } => view.key !== "todos",
);

// El paso actual del recorrido lleva el tono de su macroetapa (MOM §25), con el
// mismo par de la chapa para que el número se lea: el anillo es el tono.
const DRAWER_STAGE_STEP: Record<string, string> = {
  por_confirmar: "bg-amber-100 text-amber-800 ring-2 ring-amber-500",
  preparacion: "bg-sky-100 text-sky-800 ring-2 ring-sky-500",
  por_despachar: "bg-indigo-100 text-indigo-800 ring-2 ring-indigo-500",
  en_curso: "bg-cyan-100 text-cyan-800 ring-2 ring-cyan-500",
  por_cerrar: "bg-orange-100 text-orange-800 ring-2 ring-orange-500",
  finalizado: "bg-emerald-100 text-emerald-800 ring-2 ring-emerald-500",
};

// El tramo actual del recorrido, en el tono de su macroetapa (MOM §25).
const DRAWER_STAGE_BAR: Record<string, string> = {
  por_confirmar: "bg-amber-500",
  preparacion: "bg-sky-500",
  por_despachar: "bg-indigo-500",
  en_curso: "bg-cyan-500",
  por_cerrar: "bg-orange-500",
  finalizado: "bg-emerald-500",
};

function workspaceForSection(section: DrawerSectionId): DrawerWorkspaceView {
  if (section === "ubicacion" || section === "productos") return "informacion";
  if (section === "historial") return "actividad";
  return "operar";
}

/**
 * La tarjeta de Cobro, plegada en Lima sin pagos (owner, 13-11-2026: «para
 * Lima puede quedar como plegado»): «Cobro anticipado · Opcional», que se abre
 * para subir la constancia de quien pagó antes. Si no, tal cual.
 */
function CollapsibleCobro({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  if (!collapsed) return <>{children}</>;
  return (
    <details className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-start justify-between gap-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-ink-900">Cobro anticipado</span>
          <span className="mt-0.5 block text-[13px] leading-5 text-ink-500">
            Opcional. Si pagó antes, sube la constancia y valídala: el rótulo sale «PAGADO - NO COBRAR».
          </span>
        </span>
        <IconChevronDown aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-500 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="mt-4 space-y-4">{children}</div>
    </details>
  );
}

/**
 * La acción dominante del drawer sigue el MOM, no el orden accidental de los
 * formularios. Debe responder una sola pregunta: «¿qué hago ahora con este
 * pedido?». Las herramientas secundarias quedan más abajo como evidencia o
 * corrección.
 */
function drawerNextAction(
  row: OrderMasterRow,
  showPayments: boolean,
  gfSentence: string | null = null,
  reprogram: DrawerReprogram | null = null,
  /** La tienda del pedido (`orders.platform`, MOM §38.12): ahí se anula. */
  storePlatform: OrderPlatformName = "Shopify",
): DrawerNextAction {
  const stage = row.macro_stage as OrderMacroStage | null | undefined;
  const substage = row.macro_substage as MacroSubstage | null | undefined;

  if (stage === "por_confirmar") {
    // El abono pendiente ya no es una subetapa sino un motivo: manda sobre la
    // llamada porque sin él la confirmación no vale, pero deja al pedido
    // visible en la subetapa que de verdad describe su gestión.
    if ((row.macro_reasons ?? []).includes("pago_requerido_pendiente") && showPayments) {
      return {
        eyebrow: "Confirmación · pago requerido",
        title: "Validar el pago solicitado",
        description: "Registra y valida el comprobante antes de liberar la preparación del pedido.",
        cta: "Ir a pagos",
        target: "pagos",
        tone: "amber",
      };
    }
    if (substage === "ultimo_intento") {
      return {
        eyebrow: "Confirmación · último intento",
        title: "Se agotaron los siete días de gestión",
        description:
          `Resuelve el pedido: si no hay confirmación, la anulación se crea a mano en ${storePlatform}. Kapta nunca anula por su cuenta.`,
        cta: "Ver la gestión",
        target: "confirmacion",
        tone: "amber",
      };
    }
    return {
      eyebrow: "Confirmación",
      title:
        substage === "volver_a_contactar"
          ? "Retomar el contacto pactado"
          : "Contactar y registrar el intento",
      description: "Llama o escribe al cliente y deja el resultado en la gestión de confirmación.",
      cta: "Registrar intento",
      target: "confirmacion",
      tone: "indigo",
    };
  }

  if (stage === "preparacion") {
    // Pedido acompañante (MOM §32): su caja es la de otro pedido. No hay nada
    // que preparar aquí; mandar a «Revisar rutas» empujaba a crearle una guía.
    if (substage === "en_caja_de_otro_pedido") {
      return {
        eyebrow: "Preparación · pedido acompañante",
        title: "Viaja en la caja de otro pedido",
        description:
          "Sus productos van en la caja y la guía de su pedido principal: no necesita rótulo ni guía propia. Sigue a esa caja hasta la entrega y la liquidación.",
        cta: "Ver la caja",
        target: "guias",
        tone: "indigo",
      };
    }
    if (substage === "incidencia_preparacion") {
      return {
        eyebrow: "Preparación · incidencia",
        title: "Resolver el bloqueo de almacén",
        description: "Corrige el dato o documenta la incidencia antes de volver a imprimir y armar.",
        cta: "Registrar resolución",
        target: "acciones",
        tone: "amber",
      };
    }
    return {
      eyebrow: "Preparación",
      title: substage === "por_armar" ? "Completar el armado y escanear el rótulo" : "Elegir ruta y generar el rótulo",
      description:
        substage === "por_armar"
          ? "El paquete debe quedar completo y listo antes de incorporarlo a una ruta."
          : "La ruta define qué rótulo se genera y qué validaciones debe cumplir el pedido.",
      cta: substage === "por_armar" ? "Ir al Almacén" : "Revisar rutas",
      ...(substage === "por_armar"
        ? { href: "/dashboard/pedidos/almacen" }
        : { target: "rutas" as const }),
      tone: "indigo",
    };
  }

  if (stage === "por_despachar") {
    return {
      eyebrow: "Despacho",
      title: "Cotejar la ruta y transferir la custodia",
      description: "Oficina y motorizado deben escanear el 100 % de los paquetes antes de salir.",
      cta: "Abrir Mesa de despacho",
      href: "/dashboard/pedidos/despacho",
      tone: "indigo",
    };
  }

  if (stage === "en_curso") {
    if (substage === "pendiente_pago_diferencia" && showPayments) {
      return {
        eyebrow: "Agencia · pago pendiente",
        title: "Completar el pago antes de liberar la clave",
        description: "La clave de recojo permanece bloqueada hasta validar el monto total acumulado.",
        cta: "Revisar pagos",
        target: "pagos",
        tone: "amber",
      };
    }
    if (substage === "gestion_reproprovincia") {
      return {
        eyebrow: "Reproprovincia",
        title: "Contactar y decidir el reenvío",
        description:
          "Aliclik no entregó y el paquete ya salió. Registra el contacto y reenvía por Swayp desde el stock de su ciudad; si no hay, Shalom u Olva con adelanto. Si no hay reenvío posible, descarta con motivo.",
        cta: "Registrar contacto",
        target: "confirmacion",
        tone: "amber",
      };
    }
    if (substage === "por_reprogramar_lima") {
      // Otro courier no lo entregó y todavía no hay salida nueva: la caja que
      // volvió lleva su rótulo, y reimprimirlo es lo que dejó a #AUR177756 con
      // un QR que no cuadraba (§9.3, 09-10-2026).
      if (reprogram && !reprogram.live && reprogram.open) {
        // Una salida anterior sigue abierta: pedir el rótulo respondería
        // «todavía en la calle». Primero se cierra o se anula (#KP134960).
        return {
          eyebrow: "Seguimiento",
          title: "Cerrar la salida abierta antes de reprogramar",
          description:
            `${nombreDeCourier(reprogram.failed.courier)} no entregó ${reprogram.failed.outputCode ?? "su salida"}, pero ` +
            `${reprogram.open.outputCode ?? "otra salida"} sigue abierta. Registra su resultado o anúlala; después, la salida nueva.`,
          cta: "Ver salidas y guías",
          target: "guias",
          tone: "amber",
        };
      }
      if (reprogram && !reprogram.live) {
        const courier = nombreDeCourier(reprogram.failed.courier);
        return {
          eyebrow: "Seguimiento",
          title: "Llamar y reprogramar con una salida nueva",
          description:
            `${courier} no entregó ${reprogram.failed.outputCode ?? "su salida"} y la caja ${reprogram.failed.returned ? "ya volvió" : "vuelve"}. ` +
            `Registra la llamada; si acepta otra entrega, imprime el rótulo de la salida nueva y pégalo sobre la caja, tapando el de ${courier}.` +
            // La salida nueva no cierra la devolución de la anterior (§9.3): sin
            // registrarla, el pedido entregado quedaría en Por cerrar esperando
            // una caja que salió con el rótulo nuevo encima.
            // Lo que dice el barrido de Tanders («RETURNED») no es la recepción:
            // la registra una persona escaneando la caja.
            (!reprogram.received && RETURN_SCAN_COURIERS.has(reprogram.failed.courier)
              ? ` Antes de taparlo, escanéalo en Devoluciones para registrar que volvió.`
              : ""),
          cta: "Registrar seguimiento",
          target: "acciones",
          tone: "amber",
        };
      }
      return {
        eyebrow: "Seguimiento",
        title: "Volver a confirmar con el cliente",
        description: "Registra el contacto antes de crear una salida nueva con su propio QR.",
        cta: "Registrar seguimiento",
        target: "acciones",
        tone: "amber",
      };
    }
    // Grupo GF (MOM §29.13): la tarjeta dice quién tiene el paquete y en qué
    // quedó la parada, en vez de prometer un «último estado» que no se veía.
    // Desde v1.14 la etapa ya sigue lo que reporta el motorizado.
    return {
      eyebrow: "Seguimiento",
      title: "Revisar la salida activa",
      description: gfSentence
        ? `${gfSentence}. La etapa sigue lo que reporte el motorizado; la ruta se liquida al cerrarla.`
        : "Confirma el último estado del courier y atiende cualquier intento o retorno pendiente.",
      cta: "Ver salidas y guías",
      target: "guias",
      tone: "emerald",
    };
  }

  if (stage === "por_cerrar") {
    return {
      eyebrow: "Cierre",
      title: "Resolver las obligaciones abiertas",
      description: "Liquidación, devolución, inventario y reembolso se cierran como hechos independientes.",
      cta: "Abrir Mesa de cierre",
      target: "cierre",
      tone: "amber",
    };
  }

  return {
    eyebrow: "Expediente finalizado",
    title: "Pedido cerrado sin acciones pendientes",
    description: "Consulta la trazabilidad completa o reabre únicamente si aparece una incidencia nueva.",
    cta: "Ver historial",
    target: "historial",
    tone: "slate",
  };
}

/**
 * El recorrido en una franja (13-11-2026, owner: «ocupan demasiado espacio»):
 * seis tramos de una línea con su nombre debajo (en el teléfono, dos filas
 * de tres: «Preparación» no cabe en un sexto de 390 px). Lo hecho en tinta con su
 * marca, el paso actual en el tono de su macroetapa y en negrita, lo que falta
 * en gris. El número de paso queda para el lector de pantalla.
 */
function DrawerJourneyRail({ current }: { current: string | null | undefined }) {
  const currentIndex = DRAWER_STAGE_ORDER.findIndex((stage) => stage.key === current);
  return (
    <ol className="grid grid-cols-3 gap-x-1 gap-y-2 sm:grid-cols-6" aria-label="Avance del pedido en el MOM">
      {DRAWER_STAGE_ORDER.map((stage, index) => {
        const isCurrent = index === currentIndex;
        const isDone = currentIndex >= 0 && index < currentIndex;
        return (
          <li key={stage.key} className="min-w-0" aria-current={isCurrent ? "step" : undefined}>
            <span
              aria-hidden="true"
              className={cn(
                "block h-1 rounded-full",
                isCurrent ? (DRAWER_STAGE_BAR[stage.key] ?? "bg-ink-500") : isDone ? "bg-ink-700" : "bg-line-strong",
              )}
            />
            <span
              className={cn(
                "mt-1 flex items-start gap-0.5 text-xs leading-4",
                isCurrent ? "font-semibold text-ink-900" : isDone ? "text-ink-700" : "text-ink-600",
              )}
            >
              {isDone && <IconCheck aria-hidden className="mt-px size-3 shrink-0" strokeWidth={2.6} />}
              <span className="min-w-0">
                <span className="sr-only">Paso {index + 1} de {DRAWER_STAGE_ORDER.length}: </span>
                {stage.label}
                {isDone && <span className="sr-only"> (hecho)</span>}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * La próxima acción: un título que dice qué hacer, por qué, y un solo botón.
 * La chapa dice de qué parte del recorrido sale la acción («Confirmación ·
 * último intento»); en ámbar cuando algo la frena.
 */
function DrawerNextActionCard({
  action,
  onJump,
  children,
}: {
  action: DrawerNextAction;
  onJump: (target: DrawerSectionId) => void;
  /** Lo que acompaña a la acción (el motorizado de Grupo GF), en una zona debajo. */
  children?: ReactNode;
}) {
  const cta = action.href ? (
    <Link href={action.href} className={opsButtonClass("primary", "md", "shrink-0 pointer-coarse:h-11")}>
      {action.cta}
      <IconChevronRight aria-hidden />
    </Link>
  ) : action.target ? (
    <OpsButton variant="primary" onClick={() => onJump(action.target!)} className="shrink-0 pointer-coarse:h-11">
      {action.cta}
      <IconChevronDown aria-hidden />
    </OpsButton>
  ) : null;

  // La franja de abajo de «Situación» (13-11-2026, owner eligió «S2»): la
  // etapa y el recorrido arriba; aquí, lo que toca AHORA y un solo botón.
  //
  // CONTRASTE (13-11-2026, owner: «los colores no están haciendo bien el
  // contraste… me pierdo un poco visualmente»). Antes la franja era un azul al
  // 60 % casi igual al blanco, con un rótulo azul encima del título y el texto
  // en gris. Ahora: el lavado azul entero con su borde, la chapa sólida
  // «Ahora» en la línea del título (la misma forma que «Sugerido» en la Mesa de
  // ruta: azul sólido = lo que toca), el texto de apoyo en tinta y no en gris,
  // y lo que acompaña separado por una línea. La etapa ya la dice la chapa de
  // «Situación»; del rótulo queda solo el matiz («pago requerido»,
  // «incidencia»), como chapa junto al título.
  const amber = action.tone === "amber";
  const qualifier = action.eyebrow.split(" · ").slice(1).join(" · ") || null;
  return (
    <div
      role="region"
      aria-label="Próxima acción"
      className={cn(
        "-mx-4 -mb-4 rounded-b-lg border-t px-4 py-3.5 sm:-mx-5 sm:-mb-5 sm:px-5 sm:py-4",
        amber ? "border-warn-bg bg-warn-wash" : "border-brand-100 bg-brand-50",
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={cn(
                "inline-flex h-5 items-center rounded px-1.5 text-xs font-semibold leading-none text-white",
                amber ? "bg-warn-fg" : "bg-brand-600",
              )}
            >
              Ahora
            </span>
            <h3 className="text-base font-semibold leading-6 text-ink-900">
              <span className="sr-only">Próxima acción ({action.eyebrow}): </span>
              {action.title}
            </h3>
            {qualifier && (
              <span
                className={cn(
                  "inline-flex h-5 items-center rounded bg-white px-1.5 text-xs font-medium leading-none ring-1 ring-inset",
                  amber ? "text-warn-fg ring-warn-bg" : "text-ink-700 ring-brand-100",
                )}
              >
                {qualifier}
              </span>
            )}
          </div>
          <p className="mt-1 max-w-[62ch] text-sm leading-5 text-ink-700">{action.description}</p>
        </div>
        {cta}
      </div>
      {children && (
        <div className={cn("mt-3.5 space-y-2 border-t pt-3", amber ? "border-warn-bg" : "border-brand-100")}>{children}</div>
      )}
    </div>
  );
}


/** Cuánto se espera para comprobar que «Guardar y pasar al siguiente» se quedó en el siguiente. */
const REPRO_NEXT_CHECK_MS = 1500;

export function OrderDrawer({
  orderId,
  canEdit,
  canOverride,
  canSetStatus,
  canCancelWoo = false,
  canEditCustomerName = false,
  canCreateGuide,
  canCreateTandersGuide,
  canCreateShalomGuide,
  canCreateGfGuide = false,
  canCancelGfGuide = false,
  closurePermissions,
  storeName,
  storeDomain,
  storeWooSite,
  focusSection,
  onClose,
  onSaved,
  initialWorkspace,
  masterHref,
  onNewOrderForCustomer,
  canAttendReproLima = false,
}: {
  orderId: string;
  canEdit: boolean;
  canOverride: boolean;
  /** «Registrar estado» a mano (`master.set_status`): owner y admin, MOM §16. */
  canSetStatus: boolean;
  /**
   * «Anular pedido» de WooCommerce (`orders.cancel_woo`, MOM §38.15): owner,
   * admin y quien el dueño marque en Equipo. Independiente de `canSetStatus`.
   */
  canCancelWoo?: boolean;
  canEditCustomerName?: boolean;
  canCreateGuide: boolean;
  canCreateTandersGuide: boolean;
  canCreateShalomGuide: boolean;
  /** Crear y anular la guía de GF Courier en la Mesa de ruta (`gf_courier.create_guide` / `.cancel_guide`, MOM §29.17). */
  canCreateGfGuide?: boolean;
  canCancelGfGuide?: boolean;
  closurePermissions: {
    canReturn: boolean;
    canInventory: boolean;
    canFinance: boolean;
    canFinalize: boolean;
    canRefund: boolean;
    canReopen: boolean;
    canManageCosts: boolean;
    canManageLogistics: boolean;
  };
  storeName: (id: string) => string;
  storeDomain: (id: string) => string | null;
  /**
   * `stores.woo_site_url` de la tienda (MOM §38.12): con él se arma el enlace a
   * un pedido de WooCommerce. Sin él, ese pedido no tiene flechita.
   */
  storeWooSite?: (id: string) => string | null;
  /** Sección a la que saltar en cuanto el pedido cargue (llega por la URL). */
  focusSection?: DrawerSectionId;
  onClose: () => void;
  onSaved: () => void;
  /** Con qué pestaña abre: «Ver actividad» desde Despacho o Courier pide «actividad». */
  initialWorkspace?: DrawerWorkspaceView;
  /**
   * Cuando la ficha está montada fuera del Master (order-drawer-host.tsx), el
   * enlace para ir al Master con este mismo pedido abierto: ahí están la tabla,
   * los filtros y las acciones en lote que la ficha sola no trae.
   */
  masterHref?: string | null;
  onNewOrderForCustomer?: (customer:PhoneSaleCustomer,workspace:DrawerWorkspaceView)=>void;
  /**
   * Quien llama a los clientes de Lima (`repro_lima.manage`, MOM §9.5). Solo
   * con él la ficha pregunta si el pedido está en Repro Lima y enseña la
   * pestaña «Repro Lima»; el servidor lo vuelve a comprobar en cada acción.
   */
  canAttendReproLima?: boolean;
}) {
  const [detail, setDetail] = useState<OrderMasterDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<DrawerWorkspaceView>(initialWorkspace ?? "operar");
  /** Mensajes de la clienta en Chatby (de los últimos 20): la cifra de la pestaña, solo si respondió. */
  const [chatbyCustomerMessages, setChatbyCustomerMessages] = useState<number | null>(null);
  /** Mensajes de la clienta en la conversación de Kapso (MOM §25, 08-11-2026): la cifra de su pestaña. */
  const [kapsoCustomerMessages, setKapsoCustomerMessages] = useState<number | null>(null);
  // Cerrar la ficha (✕, fondo, Escape) pasa antes por la pestaña «Repro Lima»:
  // con texto sin guardar, avisa en vez de cerrar (§11.5). Se define abajo.
  const reproExitGuard = useRef<(() => boolean) | null>(null);
  const requestCloseRef = useRef<() => void>(onClose);
  const scrollRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const indexRef = useRef<HTMLDivElement>(null);
  const [indexItems, setIndexItems] = useState<{ id: string; label: string }[]>([]);
  const [currentSection, setCurrentSection] = useState<string | null>(null);

  // La altura de la cabecera fija, para que un salto deje la sección justo
  // debajo de ella. No es fija: crece con los avisos y con el índice.
  useEffect(() => {
    const header = headerRef.current;
    const sheet = scrollRef.current;
    if (!header || !sheet) return;
    const sync = () => sheet.style.setProperty("--ficha-head", `${header.offsetHeight}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  // El índice: las secciones de la pestaña abierta que están en pantalla, en el
  // orden en que SE VEN. El DOM no sirve de orden: el cobro sube o baja con
  // `order-*` según si el pago es requisito. Corre en cada render porque qué
  // secciones existen depende del pedido, del permiso y de la etapa; solo
  // escribe cuando la lista cambia.
  useLayoutEffect(() => {
    const panel = scrollRef.current?.querySelector<HTMLElement>(`#pedido-panel-${workspace}`);
    const seen = new Set<string>();
    const next = panel
      ? Array.from(panel.querySelectorAll<HTMLElement>("[data-drawer-section]"))
          .filter((el) => {
            const id = el.dataset.drawerSection ?? "";
            if (!INDEX_LABEL[id] || seen.has(id)) return false;
            seen.add(id);
            return true;
          })
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          .map((el) => ({ id: el.dataset.drawerSection!, label: INDEX_LABEL[el.dataset.drawerSection!]! }))
      : [];
    setIndexItems((prev) =>
      prev.length === next.length && prev.every((item, i) => item.id === next[i]!.id) ? prev : next,
    );
  });

  // Cuál se está leyendo: la última cuya tarjeta ya pasó bajo la cabecera.
  useEffect(() => {
    const sheet = scrollRef.current;
    if (!sheet || indexItems.length === 0) {
      setCurrentSection(null);
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = (headerRef.current?.getBoundingClientRect().bottom ?? 0) + 32;
      let current = indexItems[0]!.id;
      for (const item of indexItems) {
        const el = sheet.querySelector<HTMLElement>(
          `#pedido-panel-${workspace} [data-drawer-section="${item.id}"]`,
        );
        if (el && el.getBoundingClientRect().top <= line) current = item.id;
      }
      // Al fondo, la última: si es corta nunca llega a pasar bajo la cabecera.
      if (sheet.scrollTop > 0 && sheet.scrollTop + sheet.clientHeight >= sheet.scrollHeight - 2) {
        current = indexItems[indexItems.length - 1]!.id;
      }
      setCurrentSection(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    sheet.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      sheet.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [indexItems, workspace]);

  // ¿Queda índice a la derecha? Sin una señal, «Gestión manual» se escondía tras
  // el borde del teléfono y nada decía que la fila se desplaza.
  const [indexMore, setIndexMore] = useState(false);
  useEffect(() => {
    const row = indexRef.current;
    if (!row) return;
    const sync = () => setIndexMore(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    sync();
    row.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(row);
    return () => {
      row.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [indexItems]);

  // En el teléfono el índice se desplaza de lado: la sección actual no se sale.
  useEffect(() => {
    const row = indexRef.current;
    const item = currentSection ? row?.querySelector<HTMLElement>(`[data-index-item="${currentSection}"]`) : null;
    if (!row || !item) return;
    const left = item.offsetLeft - 8;
    const right = item.offsetLeft + item.offsetWidth + 8;
    if (left < row.scrollLeft) row.scrollTo({ left });
    else if (right > row.scrollLeft + row.clientWidth) row.scrollTo({ left: right - row.clientWidth });
  }, [currentSection]);

  /** Del índice a la sección: la lleva bajo la cabecera y le pasa el foco. */
  const goToSection = (id: string) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(
      `#pedido-panel-${workspace} [data-drawer-section="${id}"]`,
    );
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    // El foco va con la vista: con el teclado, el siguiente Tab sigue en la
    // sección elegida y no vuelve a la cabecera.
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.style.outline = "none";
    el.focus({ preventScroll: true });
    setCurrentSection(id);
  };

  /**
   * Cambia primero al espacio que contiene la herramienta y después la enfoca.
   * Antes todos los formularios vivían en una sola columna y los atajos solo
   * desplazaban cientos de píxeles: técnicamente funcionaba, pero el equipo no
   * sabía en qué "modo" del pedido estaba trabajando.
   */
  const jumpTo = (id: DrawerSectionId) => {
    setWorkspace(workspaceForSection(id));
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector(`[data-drawer-section="${id}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  };

  function openWorkspace(next: DrawerWorkspaceView) {
    setWorkspace(next);
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" }));
  }

  // Escape cierra, y el fondo deja de scrollear mientras el panel está abierto:
  // sin esto, rodar dentro del drawer arrastraba el listado de atrás y al cerrar
  // habías perdido tu sitio en la tabla.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);
  const [notice, setNotice] = useState<string | null>(null);
  const [tandersOpen, setTandersOpen] = useState(false);
  const [shalomOpen, setShalomOpen] = useState(false);
  const [shalomInitialMode, setShalomInitialMode] = useState<"api" | "manual">("api");
  const [swaypOpen, setSwaypOpen] = useState(false);
  /** `por_confirmar` cuando lo abre el botón de la mesa de confirmación (§11.11). */
  const [swaypOrigen, setSwaypOrigen] = useState<"por_confirmar" | undefined>(undefined);
  const [manualRoute, setManualRoute] = useState<RouteCandidate | null>(null);
  const [pending, startTransition] = useTransition();
  // GF Courier se crea y se anula en su tarjeta de la Mesa de ruta (MOM §29.17).
  const [gfPending, startGf] = useTransition();
  const [gfResult, setGfResult] = useState<GfCourierDeskResult | null>(null);

  const reload = useMemo(
    () => async () => {
      try {
        const res = await loadOrderDetail(orderId);
        if ("error" in res) setError(res.error);
        else {
          setDetail(res.detail);
          setError(null);
        }
      } catch {
        // Una acción de servidor que revienta dejaba la promesa rechazada y el
        // drawer con el esqueleto latiendo para siempre, sin decir nada.
        setError("No se pudo cargar el pedido. Reintenta en unos segundos.");
      }
    },
    [orderId],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  // -------------------------------------------------------------------------
  // «Repro Lima» (MOM §9.5): la pestaña de atender, la última, después de «Chatby» y «Kapso».
  //
  // Sale SOLO si el pedido está en Repro Lima, y eso lo dice la misma lectura
  // que usaba la hoja del tablero (`loadReproRow`: una fila, o nada si ya no
  // está). Para no sumar lecturas a cada ficha, se pregunta una vez por
  // pedido y solo a quien atiende (`canAttendReproLima`) y cuando puede estar:
  // Lima y por entregar (`isReproLimaCandidate`), o cuando «Atender» pide la
  // pestaña (`?seccion=reprolima`). Sin sondeos: la pestaña relee lo suyo al
  // abrirse y al guardar.
  // -------------------------------------------------------------------------
  const [reproLookup, setReproLookup] = useState<
    { orderId: string; status: "loading" } | { orderId: string; status: "ready"; row: ReproRow } | { orderId: string; status: "none"; message: string | null } | null
  >(null);
  const reproRequested = initialWorkspace === "reprolima";
  const reproCandidate =
    canAttendReproLima &&
    (reproRequested || Boolean(detail && detail.row.order_id === orderId && isReproLimaCandidate(detail.row)));
  useEffect(() => {
    if (!reproCandidate) {
      setReproLookup(null);
      return;
    }
    let live = true;
    setReproLookup({ orderId, status: "loading" });
    loadReproRow(orderId)
      .then((result) => {
        if (!live) return;
        if ("error" in result) setReproLookup({ orderId, status: "none", message: result.error });
        else if (result.row) setReproLookup({ orderId, status: "ready", row: result.row });
        else setReproLookup({ orderId, status: "none", message: null });
      })
      .catch(() => {
        if (live) setReproLookup({ orderId, status: "none", message: "No pudimos abrir la gestión del pedido. Vuelve a intentarlo." });
      });
    return () => {
      live = false;
    };
  }, [orderId, reproCandidate]);
  const reproRow = reproLookup?.orderId === orderId && reproLookup.status === "ready" ? reproLookup.row : null;
  const reproLoading = reproLookup?.orderId === orderId && reproLookup.status === "loading";
  /** «Atender» pidió la pestaña y el pedido ya no está: se abre Operar con el porqué. */
  const [reproUnavailable, setReproUnavailable] = useState<string | null>(null);
  // El panel se monta la primera vez que se abre la pestaña y se queda
  // montado (oculto) al ir a otra: lo escrito no se pierde, y el candado se
  // suelta al salir y se vuelve a tomar al volver (`active`).
  const [reproMountedFor, setReproMountedFor] = useState<string | null>(null);
  // Cada guardado que no pasa al siguiente estrena el panel (fila y candado
  // nuevos) en lectura, con el aviso arriba.
  const [reproSession, setReproSession] = useState<{ orderId: string; key: number; mode: "edit" | "read" | null; notice: ReproNotice | null }>(
    () => ({ orderId, key: 0, mode: null, notice: reproLimaHandoff(orderId) }),
  );
  useEffect(() => {
    // El aviso del pedido anterior ya está en este montaje: no vuelve a salir.
    const notice = reproLimaHandoff(orderId);
    clearReproLimaHandoff(orderId);
    setReproSession((current) => (current.orderId === orderId ? current : { orderId, key: 0, mode: null, notice }));
    setReproUnavailable(null);
  }, [orderId]);
  // Abrir la pestaña monta el panel; si el pedido no está (o ya no) en Repro
  // Lima, la ficha vuelve a Operar.
  const reproSettledOut = !reproCandidate || (reproLookup?.orderId === orderId && reproLookup.status === "none");
  useEffect(() => {
    if (workspace !== "reprolima") return;
    if (reproRow) {
      setReproMountedFor(orderId);
      return;
    }
    if (!reproSettledOut) return;
    setWorkspace("operar");
    if (reproRequested && canAttendReproLima) {
      setReproUnavailable(
        (reproLookup?.status === "none" ? reproLookup.message : null) ??
          "Este pedido ya no está pendiente de entrega en Lima: no tiene la pestaña «Repro Lima». Actualiza la lista.",
      );
    }
  }, [workspace, reproRow, reproSettledOut, orderId, reproRequested, canAttendReproLima, reproLookup]);

  /** Cerrar la ficha: antes, la pestaña «Repro Lima» puede pedir quedarse (texto sin guardar). */
  function requestClose() {
    if (reproExitGuard.current?.()) {
      setWorkspace("reprolima");
      return;
    }
    onClose();
  }
  useEffect(() => {
    requestCloseRef.current = requestClose;
  });
  const reproQueueVersion = useSyncExternalStore(subscribeReproLimaQueue, reproLimaQueueVersion, () => 0);
  const reproNext = useMemo(
    () => (reproRow ? reproLimaNext(orderId) : null),
    // `reproQueueVersion` cambia cuando el tablero publica su lista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orderId, reproRow, reproQueueVersion],
  );
  const reproHasNext = Boolean(reproNext);
  // El siguiente que veía quien pulsó «Guardar y pasar al siguiente»: si al
  // terminar de guardar la lista ya no da uno, se usa este (owner, 24-11-2026,
  // Akemi: «cuando marco el estado y le doy a pasar al siguiente me devuelve
  // al mismo»; el mismo «No contesta» quedaba dos y tres veces).
  const reproNextRef = useRef<string | null>(null);
  useEffect(() => {
    reproNextRef.current = reproNext;
  }, [reproNext]);

  /**
   * Abre el siguiente en la misma pestaña. Si algo devuelve la URL al pedido
   * que se acaba de guardar (un refresco que termina después), se vuelve a
   * abrir el siguiente una vez y queda en los logs (`repro:next-reverted`).
   */
  function goToNextRepro(savedId: string, next: string) {
    const href = orderDrawerHref(next, "reprolima", { pathname: window.location.pathname, search: window.location.search });
    window.history.pushState(null, "", href);
    reportClientPerformanceMetric("repro:next", 0);
    window.setTimeout(() => {
      if (new URLSearchParams(window.location.search).get(DRAWER_PARAM) !== savedId) return;
      reportClientPerformanceMetric("repro:next-reverted", 0);
      window.history.pushState(null, "", href);
    }, REPRO_NEXT_CHECK_MS);
  }

  // La guía desde «Operar» (owner, 20-12-2026: «que cuente la gestión y pase a
  // siguiente pedido si genero la guía desde operar»; lib/repro-lima-operar.ts,
  // 0388). Solo en un pedido abierto desde el tablero: su fila de Repro Lima, el
  // paso que le dio el tablero y la lista del tablero viva. Al crear la salida
  // se anota la gestión; se pasa al siguiente en el acto (GF Courier, Aliclik,
  // Grupo GF) o al cerrar el modal que enseña el código y el rótulo (Tanders,
  // Shalom, Swayp, Axel, Urpi, Olva).
  const operarAdvanceRef = useRef<{ orderId: string; text: string } | null>(null);
  const operarNoteRef = useRef<Promise<boolean> | null>(null);

  async function noteOperarSalida(salida: OperarSalida): Promise<boolean> {
    if (!reproRow || !reproStepHint(orderId) || !reproLimaBoardOpen()) return false;
    const result = await recordReproGuideFromOperar({
      orderId,
      operationId: crypto.randomUUID(),
      salida,
      fromStep: reproStepHint(orderId),
    }).catch(() => ({ recorded: false, error: "No se pudo registrar la gestión." }));
    dropReproLimaClaim(orderId);
    operarAdvanceRef.current = { orderId, text: operarHandoffText(result) };
    return true;
  }

  /** Pasa al siguiente del tablero después de una salida creada desde Operar. */
  function advanceAfterOperar(): void {
    const pending = operarAdvanceRef.current;
    operarAdvanceRef.current = null;
    if (!pending || pending.orderId !== orderId) return;
    const next = reproLimaNext(orderId) ?? reproNextRef.current;
    // El último de la lista: la gestión ya se anotó y la ficha se queda en él.
    if (!next || next === orderId) {
      setNotice(pending.text);
      return;
    }
    handOffReproLima(next, { orderName: detail?.row.order_name ?? "", text: pending.text });
    goToNextRepro(orderId, next);
    advanceReproLima(orderId, next, true);
  }

  /** Sin modal: anota y pasa al siguiente en el acto. */
  function operarSalidaCreated(salida: OperarSalida): void {
    void noteOperarSalida(salida).then((noted) => {
      if (noted) advanceAfterOperar();
    });
  }

  /** Con modal: anota al crear; pasa al siguiente al cerrarlo (`closeOperarModal`). */
  function operarSalidaCreatedInModal(salida: OperarSalida): void {
    operarNoteRef.current = noteOperarSalida(salida);
  }

  function closeOperarModal(): void {
    const noted = operarNoteRef.current;
    operarNoteRef.current = null;
    if (noted) {
      void noted.then((ok) => {
        if (ok) advanceAfterOperar();
      });
    }
  }

  function onReproSaved(saved: ReproSaved, advance: boolean) {
    const text = saved.error ?? saved.notice ?? "Guardado.";
    // Lo que pide algo (un error, como «no se pudo programar», o crear la
    // salida en la Mesa de ruta) no pasa al siguiente: el aviso queda arriba de
    // esta pestaña. Lo demás («Avisa a Almacén…») pasa al siguiente de la lista
    // del tablero, en la misma pestaña, y va arriba de la suya.
    const wantsNext = advance && !saved.error && !saved.mesa;
    const next = wantsNext ? reproLimaNext(saved.orderId) ?? reproNextRef.current : null;
    if (next && next !== orderId) {
      handOffReproLima(next, { orderName: saved.orderName, text });
      // Sin `router.refresh()` aquí: guardar ya refrescó Repro Lima
      // (`revalidatePath`). Era una carga entera más (3–5 s) por guardado, a
      // la vez que el cambio de URL. Tomar el caso del siguiente y soltar
      // este tampoco la piden desde el 25-11-2026: una lectura por guardado.
      goToNextRepro(saved.orderId, next);
      // Después del cambio de URL: la ficha se queda en el siguiente aunque la
      // URL regrese, y si el guardado no trajo la lista, se pide una vez de
      // fondo (`OrderDrawerHost`).
      advanceReproLima(saved.orderId, next, !saved.refreshed);
      return;
    }
    if (wantsNext) reportClientPerformanceMetric("repro:next-missing", 0);
    void reload();
    // La pantalla de atrás ya volvió con el guardado; solo se pide si no
    // (la venta se anuló pero la llamada no llegó a registrarse).
    if (!saved.refreshed) onSaved();
    setReproSession((current) => ({
      orderId,
      key: current.key + 1,
      mode: "read",
      notice: {
        orderName: saved.orderName,
        text,
        tone: saved.error ? "crit" : "ok",
        extra: saved.error ? saved.notice : null,
        mesa: saved.mesa,
      },
    }));
  }

  // «Llamar con Anura» (fase 1): si sale el botón y las llamadas del pedido
  // con su grabación. Se pide después de la ficha, no antes.
  const anura = useAnuraOrderPanel(orderId, detail?.row.order_id === orderId);
  // La misma condición con la que se pinta la mesa de confirmación (abajo):
  // la tarjeta de la llamada lleva hasta ella solo si existe.
  const hasConfirmationDesk = Boolean(
    detail &&
      canEdit &&
      (detail.row.macro_stage === "por_confirmar" || detail.row.macro_substage === "gestion_reproprovincia"),
  );

  // Al cambiar de pedido la ficha vuelve a la pestaña pedida (o a Operar).
  // Antes ponía «operar» a secas y pisaba `initialWorkspace` nada más montar:
  // «Ver actividad» abría la ficha… en Operar.
  useEffect(() => {
    setWorkspace(initialWorkspace ?? "operar");
    setChatbyCustomerMessages(null);
    setKapsoCustomerMessages(null);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [orderId, initialWorkspace]);

  // Cuando se llegó desde fuera pidiendo una sección —la cola de cobranza pide
  // «pagos»—, se salta a ella en cuanto el pedido carga. UNA sola vez: después
  // manda quien esté usando el drawer, no la URL con la que entró.
  const salté = useRef<string | null>(null);
  useEffect(() => {
    if (!focusSection || !detail) return;
    if (salté.current === orderId) return;
    salté.current = orderId;
    jumpTo(focusSection);
    // `jumpTo` se redefine en cada render y meterlo en las dependencias
    // relanzaría el salto contra el dedo de quien ya está mirando otra cosa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSection, detail, orderId]);

  function run(action: () => Promise<{ error?: string; notice?: string }>): Promise<boolean> {
    return new Promise((resolve) => {
      startTransition(async () => {
        try {
          const res = await action();
          setError(res.error ?? null);
          setNotice(res.notice ?? null);
          if (!res.error) {
            await reload();
            onSaved();
            resolve(true);
            return;
          }
          resolve(false);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "No se pudo completar la acción.");
          setNotice(null);
          resolve(false);
        }
      });
    });
  }

  function routeEnabled(route: RouteCandidate): boolean {
    if (route.action === "aliclik") return canCreateGuide;
    if (route.action === "shalom") return canCreateShalomGuide;
    if (route.action === "tanders") return canCreateTandersGuide;
    if (route.action === "gf_courier") return canCreateGfGuide;
    return canEdit;
  }

  /** Corre crear o anular la guía GF y deja la respuesta en su tarjeta. */
  function runGf(action: () => Promise<GfCourierDeskResult>): Promise<boolean> {
    return new Promise((resolve) => {
      startGf(async () => {
        const result: GfCourierDeskResult = await action().catch(() => ({ error: "No se pudo hablar con el servidor. Inténtalo de nuevo." }));
        setGfResult(result);
        if (!result.error || result.changed) {
          void reload();
          onSaved();
        }
        resolve(!result.error);
      });
    });
  }

  function selectRoute(route: RouteCandidate) {
    if (route.action === "gf_courier") {
      void runGf(() => createGfCourierGuide(orderId)).then((ok) => {
        if (ok) operarSalidaCreated("gf_courier");
      });
      return;
    }
    if (route.key === "propio") {
      window.location.assign(`/dashboard/courier?pedido=${encodeURIComponent(orderId)}`);
      return;
    }
    if (route.action === "aliclik") {
      jumpTo("aliclik");
      return;
    }
    if (route.action === "shalom") {
      setShalomInitialMode("api");
      setShalomOpen(true);
      return;
    }
    if (route.action === "tanders") {
      setTandersOpen(true);
      return;
    }
    if (route.action === "swayp") {
      // MOM §11.14: en un pedido nuevo con stock completo, la tarjeta de Swayp
      // es «Enviar por Swayp» desde Por confirmar (si no entrega, vuelve).
      setSwaypOrigen(detail?.routePlan.swaypFirst ? "por_confirmar" : undefined);
      setSwaypOpen(true);
      return;
    }
    setManualRoute(route);
  }

  const row = detail?.row;
  // El enlace al pedido en SU tienda: lo decide `orders.platform`, nunca la
  // forma del id (MOM §38.12). El #AUR900004 (`wc-aur-11076`) abría el pedido
  // 11076 del admin de Shopify. Un pedido de WooCommerce sin el sitio guardado
  // se queda sin enlace: ninguno antes que uno equivocado.
  const adminLink: OrderAdminLink | null =
    detail && row
      ? orderAdminLink({
          platform: detail.platform,
          shopifyOrderId: row.shopify_order_id,
          shopDomain: storeDomain(row.store_id),
          wooSiteUrl: storeWooSite?.(row.store_id) ?? null,
        })
      : null;
  // Cómo se llama la tienda de este pedido en los textos de la ficha.
  const storePlatform = orderPlatformName(detail?.platform);

  // El plan de rutas es quien sabe si Aliclik atiende a este pedido. Se lee de
  // ahí, no se vuelve a decidir: una segunda regla equivalente es una regla que
  // tarde o temprano deja de coincidir con la primera. `blocked` también cuenta:
  // si la ruta está frenada (por ejemplo, tope de salidas), crear la guía por el
  // panel sería saltarse el mismo límite por la puerta de atrás.
  // Y no a un pedido acompañante (MOM §32): ya viaja en la guía de otro, y una
  // propia sería un segundo paquete para la misma clienta.
  const aliclikOffered = Boolean(
    detail &&
      aliclikGuideOffered({
        travelsInCompanion: Boolean(detail.companion.travelsIn),
        candidates: detail.routePlan.candidates,
      }),
  );

  // La ficha del §8 se carga aparte del detalle —recorre el historial del
  // teléfono y la matriz de tarifas— así que no se pide en cada apertura: sobre
  // un pedido ya entregado no cambia ninguna decisión.
  //
  // PERO NO SOLO EN CONFIRMACIÓN. La regla de riesgo se APLICA al crear la guía,
  // que ocurre en Preparación, después de confirmar. Cargando la ficha solo en
  // confirmación, el panel de Aliclik recibía `riskRequirement: "ninguno"` y no
  // dibujaba el campo de justificación, mientras `createAliclikGuide` —que sí se
  // trae la ficha él mismo— rechazaba la creación pidiendo esa justificación por
  // escrito. La regla se aplicaba donde la salida no existía: el pedido quedaba
  // sin forma de avanzar (#KP128958, Juliaca, 17-08-2026).
  const inConfirmation = detail?.row.macro_stage === "por_confirmar";
  const wantsBrief = needsConfirmationBrief(detail?.row.macro_stage, aliclikOffered);
  const [brief, setBrief] = useState<OrderConfirmationBrief | null>(null);
  useEffect(() => {
    if (!wantsBrief) {
      setBrief(null);
      return;
    }
    let alive = true;
    void loadConfirmationBrief(orderId).then((res) => {
      if (alive && "brief" in res) setBrief(res.brief);
    });
    return () => {
      alive = false;
    };
  }, [orderId, wantsBrief, detail]);
  // La «Lista de pago adelantado» (MOM §41): en cualquier etapa, no solo en
  // confirmación. Se vuelve a leer con el detalle (un pago validado lo cambia).
  const [prepay, setPrepay] = useState<OrderPrepayStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void loadOrderPrepayStatus(orderId)
      .then((res) => {
        if (alive) setPrepay(res);
      })
      .catch(() => {
        if (alive) setPrepay(null);
      });
    return () => {
      alive = false;
    };
  }, [orderId, detail]);
  // La tarjeta de Cobro: si se dibuja y en qué modo, la nota de la pasarela y
  // «DNI y agencia Shalom» en un pedido pagado por web. Se decide en
  // `orderPaymentPanelFor`, la misma que lee el paso de después de «Generar
  // pedido» en Leads (MOM §25.2): las dos pantallas lo ofrecen en los mismos
  // pedidos.
  const paymentSetup = detail
    ? orderPaymentPanelFor({ row: detail.row, routePlan: detail.routePlan, brief, canCreateShalomGuide })
    : null;
  // Contra entrega, la tarjeta de Cobro también, opcional (owner, 13-11-2026:
  // «cómo marco pagado un pedido de Lima, para que salga con el rótulo de
  // Pagado; lo ideal sería subir las constancias y validar los pagos»). Solo en
  // la ficha: el paso de después de «Generar pedido» en Leads no cambia.
  const paymentPanel = paymentSetup?.presentation
    ? codPaymentPanel(paymentSetup.presentation, detail?.row ?? null)
    : null;
  const gatewayNote = paymentSetup?.gatewayNote ?? null;
  const showPaymentPanel = paymentPanel?.show ?? false;
  const shalomDestination = paymentSetup?.shalomDestination ?? false;
  // La salida GF activa (o la última) para la tarjeta de acción.
  const gfActive = detail?.gfDeliveries.length ? detail.gfDeliveries[detail.gfDeliveries.length - 1]! : null;
  // La salida que su courier no entregó y con qué sale ahora la caja (§28).
  // Solo en Lima (§28): fuera de Lima la Swayp en devolución la gestiona
  // Reproprovincia con «Reenviar por Swayp» (§11), y su ficha no cambia.
  const reprogramState = detail && detail.row.macro_operation === "lima"
    ? reprogramLabelState(detail.guides.map(guideForDecision))
    : null;
  const reprogram: DrawerReprogram | null = reprogramState
    ? { ...reprogramState, received: (detail?.receivedReturnIds ?? []).includes(reprogramState.failed.shipmentId) }
    : null;
  const nextAction = detail
    ? drawerNextAction(detail.row, showPaymentPanel, gfDeliverySentence(gfActive), reprogram, storePlatform)
    : null;
  // La última programación de envío (MOM §6.2): su nota y quién la puso.
  const dispatchDateEvent = useMemo(() => {
    if (!detail?.row.dispatch_scheduled_on) return null;
    const last = [...detail.timeline]
      .filter((e) => e.kind === DISPATCH_DATE_SET)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))[0];
    if (!last) return null;
    const reason = last.reason?.trim() || null;
    return { note: reason && !reason.startsWith("Envío programado para el") ? reason : null, by: last.actorName };
  }, [detail]);
  // Imprimir el rótulo de la salida nueva: «Descargar rótulos» de un solo
  // pedido. La salida nace aquí, «por definir», con el motivo escrito solo.
  const offerNewOutputLabel = Boolean(
    canEdit && reprogram && !reprogram.live && !reprogram.open && detail?.row.macro_substage === "por_reprogramar_lima",
  );
  // La «por definir» que ya tiene rótulo: Grupo GF la toma con su mismo QR, y
  // su tarjeta de la mesa de ruta la nombra con «Reimprimir rótulo».
  const readyOutput = detail ? pickFillableRouteOutput(detail.guides) : null;
  const printNewOutputLabel = () =>
    runPrintNewOutputLabel().then((ok) => {
      // La salida de Grupo GF ya existe aunque el PDF no baje.
      if (ok) operarSalidaCreated("grupo_gf");
      return ok;
    });
  const runPrintNewOutputLabel = () =>
    run(async () => {
      const resolved = await resolveLabelsForOrders([orderId]);
      if (!resolved.shipmentIds.length) {
        return { error: resolved.blocked[0]?.error ?? resolved.error ?? "No hay rótulo que imprimir." };
      }
      const pdf = await downloadPdf(`/api/pedidos/rotulos?ids=${resolved.shipmentIds.join(",")}`, "x-rotulos-missing", "rotulos.pdf");
      // La salida ya existe aunque el PDF no baje: se dice y se recarga la ficha,
      // donde su «Rótulo interno» queda a un clic.
      return {
        notice: [resolved.notice, pdf.error ? `No se pudo descargar el PDF (${pdf.error}): usa su «Rótulo interno»` : "Rótulo descargado"]
          .filter(Boolean)
          .join(" · "),
      };
    });

  // Diálogo modal: el foco entra a la hoja al abrir (sin saltar el scroll) y
  // vuelve a donde estaba al cerrar, p. ej. al pedido de la tabla del Master.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    scrollRef.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // `aria-modal` no basta: Tab se escapaba a la tabla del Master que queda
  // detrás. El foco da la vuelta dentro de la hoja. Los modales de guía viven
  // fuera de ella y llevan su propio foco.
  const trapFocus = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab" || !scrollRef.current) return;
    const items = Array.from(
      scrollRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.getClientRects().length > 0);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === scrollRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const tabs: { id: DrawerWorkspaceView; label: string; count?: number; countHint?: string }[] = [
    { id: "operar", label: "Operar" },
    { id: "informacion", label: "Información" },
    { id: "actividad", label: "Actividad", count: detail?.timeline.length },
    { id: "punto", label: "Punto" },
    {
      id: "chatby",
      label: "Chatby",
      count: chatbyCustomerMessages || undefined,
      countHint: chatbyCustomerMessages
        ? `${chatbyCustomerMessages === 1 ? "1 mensaje" : `${chatbyCustomerMessages} mensajes`} de la clienta en los últimos 20`
        : undefined,
    },
    {
      id: "kapso",
      label: "Kapso",
      count: kapsoCustomerMessages || undefined,
      countHint: kapsoCustomerMessages
        ? `${kapsoCustomerMessages === 1 ? "1 mensaje" : `${kapsoCustomerMessages} mensajes`} de la clienta con el bot de Kapso`
        : undefined,
    },
    // Solo mientras el pedido está en Repro Lima (MOM §9.5). Sale apenas la
    // ficha sabe que es de Lima y por entregar, mientras se comprueba con su
    // esqueleto (owner, 16-11-2026: «tarda en aparecer»), y se va si no está.
    ...(reproRow || reproLoading ? [{ id: "reprolima" as const, label: "Repro Lima" }] : []),
  ];
  // Pestañas con flechas, Inicio y Fin (patrón ARIA): el foco se mueve y la
  // pestaña se abre en el mismo gesto.
  const onTabKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const index = tabs.findIndex((tab) => tab.id === workspace);
    const target =
      event.key === "ArrowRight"
        ? tabs[(index + 1) % tabs.length]
        : event.key === "ArrowLeft"
          ? tabs[(index + tabs.length - 1) % tabs.length]
          : event.key === "Home"
            ? tabs[0]
            : event.key === "End"
              ? tabs[tabs.length - 1]
              : null;
    if (!target) return;
    event.preventDefault();
    openWorkspace(target.id);
    document.getElementById(`pedido-tab-${target.id}`)?.focus();
  };

  // Mismo permiso persona por persona (§38.15-16): WooCommerce se anula en la
  // tienda; un histórico Shopify elegible termina su venta solo en Kapta.
  const wooCancel: WooCancelInput | null =
    canCancelWoo && detail && (detail.platform === "woocommerce" || detail.legacySaleEligible) && !detail.shopifyCancelledAt && !detail.legacySaleCancelledAt
      ? {
          mode: detail.platform === "shopify" ? "shopify_history" : wooSaleWasDispatched({shipments:detail.guides,events:detail.wooSaleDispatchEvents}) ? "woocommerce_return" : "woocommerce",
          orderName: detail.row.order_name,
          facts: {
            platform: detail.platform,
            generalStatus: detail.row.general_status,
            financialStatus: detail.row.financial_status ?? null,
            shipments: detail.guides,
            events: detail.wooSaleDispatchEvents,
            payments: null,
            companion: {
              travelsIn: detail.companion.travelsIn?.lends
                ? (detail.companion.travelsIn.hostOrderName ?? "otro pedido")
                : null,
              carries: detail.companion.carries
                .filter((c) => c.lends)
                .map((c) => c.companionOrderName ?? "otro pedido"),
            },
          },
          onCancel: (input) => run(() => detail.platform === "shopify"
            ? cancelLegacyShopifySale(orderId, input) : wooSaleWasDispatched({shipments:detail.guides,events:detail.wooSaleDispatchEvents}) ? endWooSalePendingReturn(orderId, input) : cancelWooOrder(orderId, input)),
        }
      : null;

  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-ink-900/20" onClick={requestClose}>
      <aside
        ref={scrollRef}
        tabIndex={-1}
        // La hoja recibe el foco solo para que Tab y el lector empiecen dentro;
        // no es un control, así que sin anillo.
        style={{ outline: "none" }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapFocus}
        role="dialog"
        aria-modal="true"
        aria-label={`Pedido ${row?.order_name ?? ""}`}
        className="h-full w-full max-w-[880px] overflow-y-auto overscroll-contain bg-slate-50 shadow-pop"
      >
        {/* La cabecera lleva lo que hay que tener SIEMPRE a la vista (MOM §25):
            qué pedido es, en qué estado está, cuánto vale, de quién es y cómo
            llamarle. Antes había que subir hasta arriba para recordar el
            estado, y el monto quedaba enterrado entre los datos del cliente. */}
        <header ref={headerRef} className="sticky top-0 z-10 bg-white shadow-[inset_0_-1px_0_var(--color-line)]">
          <div className="flex items-start justify-between gap-3 px-4 pt-4 sm:px-6">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h2 className="text-lg font-semibold leading-7 tabular-nums text-ink-900">
                  {row?.order_name ?? "Pedido"}
                </h2>
                {adminLink && (
                  <a
                    href={adminLink.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={adminLink.label}
                    aria-label={`Abrir ${row?.order_name ?? "pedido"} en ${adminLink.platformName} (nueva pestaña)`}
                    className="-ml-1 grid size-7 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-wash hover:text-ink-900 pointer-coarse:size-11"
                  >
                    <IconArrowUpRight aria-hidden className="size-4" />
                  </a>
                )}
                {detail && (
                  <StatusBadge
                    status={detail.row.general_status}
                    locked={detail.row.status_locked}
                    riderDelivered={limaRiderDelivered({ generalStatus: detail.row.general_status, stage: detail.row.macro_stage ?? null, substage: detail.row.macro_substage ?? null })}
                  />
                )}
                {detail && (
                  <span className="text-sm font-semibold tabular-nums text-ink-900">
                    {fmtMoney(detail.row.order_total)}
                  </span>
                )}
                {/* La cobertura decide TODO lo que sigue —si se confirma, quién
                    lo lleva, si hay que exigir pago— así que va en la cabecera
                    fija y no dentro de una pestaña: cualquier decisión que se
                    tome en Operar la necesita a la vista. */}
                {detail && <CoverageBadge coverage={detail.row.coverage} />}
              </div>
              {row && (
                // `flex` y no un solo <p>: el botón de copiar tiene que quedar
                // FUERA del texto que se recorta. Dentro de un `truncate`, un
                // nombre de cliente largo se lo lleva por delante y el teléfono
                // deja de poder copiarse justo en los pedidos donde más se
                // necesita.
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[13px] leading-5 text-ink-500 sm:flex-nowrap">
                  <span className="shrink-0">{storeName(row.store_id)}</span>
                  {/* En el teléfono la fecha espera en Información: cada línea de
                      más en la cabecera fija es pantalla que no se usa. */}
                  <span className="hidden shrink-0 sm:inline">
                    · creado el <span className="tabular-nums">{fmtDateTime(row.order_created_at)}</span>
                  </span>
                  {/* En el teléfono el cliente va en su propia línea, arriba y
                      entero: detrás de la tienda se partía a media palabra. En
                      escritorio es lo que se recorta si no cabe, nunca el
                      teléfono. */}
                  {detail?.row.customer_name ? (
                    <span className="min-w-0 max-sm:order-first max-sm:basis-full sm:truncate">
                      <span aria-hidden="true" className="max-sm:hidden">· </span>
                      <span className="text-ink-700">{detail.row.customer_name}</span>
                    </span>
                  ) : null}
                  {/* El «·», el número y «Copiar» parten juntos: sueltos, el
                      número bajaba solo y el punto quedaba colgando. */}
                  {detail?.row.customer_phone && (
                    <span className="inline-flex shrink-0 items-center gap-x-1.5 whitespace-nowrap">
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums text-ink-700">{detail.row.customer_phone}</span>
                      <CopyButton
                        value={detail.row.customer_phone}
                        label="el teléfono"
                        className="justify-center pointer-coarse:size-11"
                      />
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {detail?.row.customer_phone && (
                <>
                  <a
                    href={`tel:${detail.row.customer_phone}`}
                    title="Llamar al cliente"
                    aria-label="Llamar al cliente"
                    className={opsButtonClass("secondary", "sm", "pointer-coarse:h-11 pointer-coarse:min-w-11")}
                  >
                    <IconPhone aria-hidden className="text-ink-500" />
                    <span className="hidden sm:inline">Llamar</span>
                  </a>
                  <a
                    href={`https://wa.me/${detail.row.customer_phone.replace(/\D/g, "")}`}
                    target="_blank"
                    rel="noreferrer"
                    title="Abrir WhatsApp"
                    aria-label="Abrir WhatsApp con el cliente"
                    className={opsButtonClass("secondary", "sm", "pointer-coarse:h-11 pointer-coarse:min-w-11")}
                  >
                    <IconWhatsApp aria-hidden className="text-ink-500" />
                    <span className="hidden sm:inline">WhatsApp</span>
                  </a>
                  {/* MOM §8.5: llamar desde la computadora por Telnyx. Solo
                      sale si la línea está configurada. */}
                  {detail.browserCallEnabled && canEdit && (
                    <BrowserCallButton
                      key={orderId}
                      orderId={orderId}
                      phone={detail.row.customer_phone}
                      onRecorded={() => void reload()}
                    />
                  )}
                  {/* «Llamar con Anura»: con el teléfono dentro de Kapta si el
                      anexo tiene clave guardada (fase 2, solo salidas); si no,
                      suena el teléfono de Anura de la asesora (fase 1). Solo
                      con el token, un anexo activo de quien mira (o «Puede
                      llamar con Anura» y una línea compartida lista) y un
                      celular peruano. El teléfono de Kapta vive en el panel
                      (AnuraPhoneProvider): cerrar esta ficha no corta. */}
                  {anura.panel?.enabled && canEdit && (
                    <AnuraCallButton
                      key={orderId}
                      orderId={orderId}
                      orderName={detail.row.order_name}
                      storeName={storeName(detail.row.store_id)}
                      extension={anura.panel.extension}
                      resume={anura.panel.activeCall}
                      kaptaPhone={anura.panel.kaptaPhone}
                      pool={anura.panel.pool}
                      onEnded={() => {
                        void reload();
                        void anura.reload();
                      }}
                      onPhoneChanged={() => void anura.reload()}
                      onGoToDesk={() => jumpTo("confirmacion")}
                    />
                  )}
                </>
              )}
              {masterHref && (
                <a
                  href={masterHref}
                  title="Abrir en Master de Pedidos"
                  aria-label={`Abrir ${row?.order_name ?? "el pedido"} en Master de Pedidos`}
                  className={opsButtonClass("secondary", "sm", "pointer-coarse:h-11 pointer-coarse:min-w-11")}
                >
                  <IconList aria-hidden className="text-ink-500" />
                  <span className="hidden sm:inline">Master de Pedidos</span>
                </a>
              )}
              <button
                type="button"
                onClick={requestClose}
                aria-label="Cerrar"
                className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-wash hover:text-ink-900 pointer-coarse:size-11"
              >
                <IconX aria-hidden className="size-4" />
              </button>
            </div>
          </div>

          {/* Los avisos van DENTRO de la cabecera fija: un error que se pierde
              al scrollear es un error que nadie lee, y estas acciones mueven
              dinero y estados. Se quitan con su «x». */}
          {(error || notice || reproUnavailable || detail?.gfGuideMismatch) && detail && (
            <div className="space-y-2 px-4 pt-3 sm:px-6">
              {detail.gfGuideMismatch && <GfGuideMismatchBanner mismatch={detail.gfGuideMismatch} />}
              {reproUnavailable && (
                <Banner tone="warn" role="alert" className="items-start">
                  <div className="flex items-start justify-between gap-3">
                    <p>{reproUnavailable}</p>
                    <DismissButton label="Quitar el aviso" onClick={() => setReproUnavailable(null)} />
                  </div>
                </Banner>
              )}
              {error && (
                <Banner tone="crit" role="alert" className="items-start">
                  <div className="flex items-start justify-between gap-3">
                    <p>{error}</p>
                    <DismissButton label="Quitar el error" onClick={() => setError(null)} />
                  </div>
                </Banner>
              )}
              {notice && (
                <Banner tone="ok" role="status">
                  <div className="flex items-start justify-between gap-3">
                    <p>{notice}</p>
                    <DismissButton label="Quitar el aviso" onClick={() => setNotice(null)} />
                  </div>
                </Banner>
              )}
            </div>
          )}

          {/* Tres espacios estables, como en Shopify: hacer el trabajo, consultar
              el pedido y auditar lo ocurrido. El equipo deja de navegar una
              lista accidental de formularios. La cuarta, Punto, es el texto
              que se le pasa al punto de entrega, y la quinta, Chatby, la
              conversación de WhatsApp de la clienta con el bot (MOM §25). */}
          {detail ? (
            <div className="mt-2 flex gap-6 px-4 sm:px-6" role="tablist" aria-label="Espacios del pedido">
              {tabs.map((tab) => {
                const active = workspace === tab.id;
                return (
                  <button
                    key={tab.id}
                    id={`pedido-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={`pedido-panel-${tab.id}`}
                    tabIndex={active ? 0 : -1}
                    onClick={() => openWorkspace(tab.id)}
                    onKeyDown={onTabKey}
                    className={cn(
                      "flex min-h-12 items-center gap-2 border-b-2 text-sm font-semibold transition-colors",
                      active
                        ? "border-brand-600 text-brand-700"
                        : "border-transparent text-ink-500 hover:text-ink-900",
                    )}
                  >
                    {tab.label}
                    {tab.count != null && (
                      <Badge tone={active ? "brand" : "neutral"} className="tabular-nums" title={tab.countHint}>
                        {tab.count.toLocaleString("es-PE")}
                        {tab.countHint && <span className="sr-only"> {tab.countHint}</span>}
                      </Badge>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="h-3" />
          )}
          {/* EL ÍNDICE DE LA PESTAÑA. Operar llega a medir 4.000 px: sin él no
              se sabe qué secciones hay debajo ni en cuál se está. Una sola
              sección no necesita índice. */}
          {detail && indexItems.length > 1 && (
            <nav aria-label="Secciones de la pestaña" className="border-t border-line">
              <div
                ref={indexRef}
                className={cn(
                  "relative flex gap-1 overflow-x-auto px-1.5 py-2 [scrollbar-width:none] sm:px-3.5 [&::-webkit-scrollbar]:hidden",
                  indexMore && "[mask-image:linear-gradient(to_right,#000_calc(100%_-_3rem),transparent)]",
                )}
              >
                {indexItems.map((item) => {
                  const current = item.id === currentSection;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-index-item={item.id}
                      aria-current={current ? "location" : undefined}
                      onClick={() => goToSection(item.id)}
                      className={cn(
                        "h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium transition-colors pointer-coarse:h-11",
                        current ? "bg-brand-50 text-brand-700" : "text-ink-600 hover:bg-wash hover:text-ink-900",
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </nav>
          )}
        </header>

        {!detail && error ? (
          // La carga falló: ya no queda nada que esperar. El esqueleto latiendo
          // bajo el error decía justo lo contrario —«sigo trayéndolo»— y dejaba
          // al equipo mirando una pantalla que no iba a llegar nunca. Aquí el
          // pedido no se pudo traer y lo único útil es volver a intentarlo.
          <div className="space-y-4 px-4 py-6 sm:px-6">
            <Banner tone="crit" role="alert" title="El detalle de este pedido no se pudo cargar">
              <p>{error}</p>
              <p className="mt-1">El pedido sigue en su sitio: esto es un fallo al leerlo, no un pedido perdido.</p>
            </Banner>
            <OpsButton onClick={() => void reload()} className="pointer-coarse:h-11">
              Reintentar
            </OpsButton>
          </div>
        ) : !detail ? (
          // Un "Cargando…" suelto no dice nada; un esqueleto con la forma del
          // contenido evita que la pantalla salte cuando llega.
          <div className="space-y-6 px-4 py-6 sm:px-6" aria-busy="true" aria-label="Cargando el pedido">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <div className="px-4 pb-10 pt-4 sm:px-6 sm:pt-6">
            <div
              id="pedido-panel-operar"
              role="tabpanel"
              aria-labelledby="pedido-tab-operar"
              hidden={workspace !== "operar"}
              className="flex flex-col gap-4 sm:gap-6"
            >
              {/* La Lista negra agregada a mano (MOM §41): arriba, antes de
                  llamar y antes de cualquier guía. Desde el 13-11-2026 va ANTES
                  de «Situación», que ahora lleva dentro la próxima acción. */}
              <PrepayListBanner
                status={prepay}
                canCreateLink={canEdit}
                onCreateLink={() => createPrepayPaymentLink(orderId)}
                className="order-1"
              />
              {/* La Lista negra automática (MOM §41.11). Solo si no tiene un
                  alta a mano (que manda). */}
              <PagoOnlineBanner
                status={prepay?.pagoOnline}
                canEdit={canEdit}
                onExcept={(reason) => exceptPagoOnlineCustomer(orderId, reason)}
                className="order-1"
              />
              <section
                data-drawer-section="resumen"
                className={cn("order-1 space-y-3", SECTION)}
              >
                {/* La macroetapa y la subetapa van EN la cabecera de la tarjeta:
                    son la respuesta a «¿dónde está?», y debajo solo queda el
                    recorrido que la ubica entre las seis. */}
                <SectionHead
                  title="Situación"
                  badge={
                    <>
                      <MacroStageBadge stage={detail.row.macro_stage} />
                      <span className="text-sm font-medium text-ink-900">
                        {macroSubstageLabel(detail.row.macro_substage)}
                      </span>
                      {/* Un motivo dice qué falta, la subetapa dice en qué punto va la
                          gestión: el pedido se ve entero sin abrir nada. En Por cerrar
                          los motivos son el trabajo mismo y los lista la mesa de cierre,
                          así que no se repiten aquí. */}
                      {detail.row.dispatch_scheduled_on && (
                        <Badge tone={DISPATCH_BADGE_TONE[dispatchDateBadge(detail.row.dispatch_scheduled_on, limaTodayKey()).tone]}>
                          {dispatchDateBadge(detail.row.dispatch_scheduled_on, limaTodayKey()).text}
                        </Badge>
                      )}
                      {detail.row.macro_stage !== "por_cerrar" &&
                        (detail.row.macro_reasons ?? []).map((reason) => (
                          <Badge key={reason} tone="warn">
                            {macroSubstageLabel(reason)}
                          </Badge>
                        ))}
                    </>
                  }
                  help={
                    <>
                      <span className="tabular-nums">{fmtAge(detail.row.macro_since ?? detail.row.status_since)}</span> en esta
                      macroetapa · fuente: {statusSourceLabel(detail.row.status_source, detail.platform)}
                    </>
                  }
                />

                <DrawerJourneyRail current={detail.row.macro_stage} />
                {/* La próxima acción, en la franja de abajo de la misma tarjeta
                    (13-11-2026, owner eligió «S2»): dónde está y qué toca, juntos. */}
                {nextAction && workspace === "operar" && (
                  <>
                  {/* Grupo GF: quién tiene el paquete y en qué quedó, arriba y en
                      cualquier etapa (también Por cerrar), sin bajar hasta
                      «Salidas y guías». Va DENTRO de la tarjeta de la acción, en
                      su zona: suelto debajo era una tarjeta sin título. */}
                  <DrawerNextActionCard action={nextAction} onJump={jumpTo}>
                    {canEdit &&
                      detail.row.macro_stage === "preparacion" &&
                      detail.row.macro_substage === "por_generar_rotulo" && (
                        <DispatchDatePanel
                          orderId={detail.row.order_id}
                          scheduledOn={detail.row.dispatch_scheduled_on ?? null}
                          note={dispatchDateEvent?.note ?? null}
                          scheduledBy={dispatchDateEvent?.by ?? null}
                          today={limaTodayKey()}
                          autoAliclik={classifyOperation(detail.row) === "provincia_cod"}
                          locationMissing={dispatchLocationMissing(detail.row)}
                          coordinateMissing={dispatchCoordinateMissing(detail.row, classifyOperation(detail.row))}
                          coordinate={savedCoordinate(detail.row)}
                          onFixLocation={() => jumpTo("ubicacion")}
                          onSaved={() => {
                            void reload();
                            onSaved();
                          }}
                        />
                      )}
                    {gfActive && (
                      <>
                        <p className="text-[13px] font-medium text-ink-700">Motorizado Grupo GF</p>
                        <GfDeliveryLine delivery={gfActive} />
                      </>
                    )}
                    {offerNewOutputLabel && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <OpsButton disabled={pending} onClick={() => void printNewOutputLabel()} className="pointer-coarse:h-11">
                          Imprimir rótulo de la salida nueva
                        </OpsButton>
                        <p className="text-[13px] text-ink-600">
                          Después de la llamada. Va encima del rótulo viejo.
                        </p>
                      </div>
                    )}
                  </DrawerNextActionCard>
                  </>
                )}
              </section>
              {/* La gestión de confirmación va arriba porque en Por confirmar ES
                  el trabajo. Se muestra antes que el panel de pago para que el
                  empate de `order-3` lo resuelva el orden del DOM: en Agencia el
                  abono se pide DURANTE la llamada, no en vez de ella. */}
              {/* Y también en Reproprovincia: la gestión de llamadas era por GUÍA, y
                  una guía anulada no admite gestión, así que estos pedidos no se
                  podían llamar (0 llamadas sobre 920 en 60 días). La mesa de
                  confirmación es por PEDIDO: se reutiliza tal cual. */}
              {(detail.row.macro_stage === "por_confirmar" ||
                detail.row.macro_substage === "gestion_reproprovincia") &&
                canEdit && (
                <div
                  data-drawer-section="confirmacion"
                  className={cn("order-3", SECTION)}
                >
                  {/* MOM §11.14: pedido nuevo con stock completo en Swayp. La
                      primera opción es enviarlo por Swayp, antes de llamar. */}
                  {detail.routePlan.swaypFirst && (
                    <EnviarPorSwaypDesdeConfirmacion
                      first
                      className="mb-4"
                      pending={pending}
                      onOpen={() => {
                        setSwaypOrigen("por_confirmar");
                        setSwaypOpen(true);
                      }}
                    />
                  )}
                  <ConfirmationDesk
                    brief={brief}
                    onDuplicateChanged={() => { void reload(); onSaved(); }}
                    row={detail.row}
                    tasks={detail.tasks}
                    adminLink={adminLink}
                    timeline={detail.timeline}
                    pending={pending}
                    onAttempt={(payload) =>
                      run(() => registerConfirmationAttempt(orderId, payload))
                    }
                    onFixLocation={() => jumpTo("ubicacion")}
                  />
                  {/* MOM §11.11: provincia COD que Swayp puede llevar hoy sale sin
                      confirmar; si Swayp no entrega, vuelve aquí. No se ofrece en
                      «Swayp no entregó»: ese pedido se llama para salir por otra vía. */}
                  {!detail.routePlan.swaypFirst && swaypDesdeConfirmacionOffer(detail.row).offered && (
                      <EnviarPorSwaypDesdeConfirmacion
                        pending={pending}
                        onOpen={() => {
                          setSwaypOrigen("por_confirmar");
                          setSwaypOpen(true);
                        }}
                      />
                    )}
                  {detail.row.macro_substage === "gestion_reproprovincia" && (
                    <>
                      {/* MOM §11.8: el agente de voz llama a estos pedidos. */}
                      <VoiceAgentPanel orderId={orderId} pending={pending} run={run} />
                      <DescartarRecuperacion
                        pending={pending}
                        onDiscard={(motivo) => run(() => descartarRecuperacion(orderId, motivo))}
                      />
                    </>
                  )}
                </div>
              )}
              <div
                data-drawer-section="rutas"
                className={cn("order-4", SECTION)}
              >
                <OrderRouteDesk
                  plan={detail.routePlan}
                  gate={detail.routeGate}
                  onJump={jumpTo}
                  actionEnabled={routeEnabled}
                  onSelect={selectRoute}
                  onRegisterShalom={() => {
                    setShalomInitialMode("manual");
                    setShalomOpen(true);
                  }}
                  aliclikOutlook={detail.aliclikOutlook}
                  storeName={storeName(detail.row.store_id)}
                  groupGf={{
                    printNew: offerNewOutputLabel ? { onPrint: () => void printNewOutputLabel(), pending } : null,
                    ready:
                      !offerNewOutputLabel && readyOutput?.qr_token
                        ? { outputCode: readyOutput.output_code ?? null, labelHref: `/api/pedidos/rotulos?ids=${readyOutput.id}` }
                        : null,
                  }}
                  gfCourier={{
                    canCancel: canCancelGfGuide,
                    pending: gfPending,
                    result: gfResult,
                    onCancel: (reason) => runGf(() => cancelGfCourierGuide(orderId, reason)),
                    anotherBox: canCancelGfGuide && canCreateGfGuide
                      ? {
                          today: limaTodayKey(),
                          onSend: (input) =>
                            runGf(() => sendGfCourierAnotherBox(orderId, input)).then((ok) => {
                              if (ok) operarSalidaCreated("gf_courier");
                              return ok;
                            }),
                        }
                      : null,
                  }}
                />
              </div>
              <section
                data-drawer-section="guias"
                className={cn("order-6 space-y-4", SECTION)}
              >
                <SectionHead
                  title="Salidas y guías"
                  badge={<Badge className="tabular-nums">{detail.guides.length}</Badge>}
                  help="Cada salida conserva su courier, rótulo, QR y resultado independiente."
                />
                {detail.guides.length === 0 ? (
                  detail.companion.travelsIn ? null : (
                    <p className="text-sm text-ink-500">
                      Sin gestión logística registrada todavía.
                    </p>
                  )
                ) : (
                  // Filas de borde a borde, con la hairline de la tarjeta: un marco
                  // dentro de la tarjeta sería una tarjeta dentro de otra.
                  <ul className="-mx-4 divide-y divide-line sm:-mx-5 [&>li:first-child]:pt-0 [&>li:last-child]:pb-0">
                    {detail.guides.map((g) => {
                      const estado = {
                        deliveryStatus: g.delivery_status,
                        custodyState: g.custody_state,
                        pickupState: g.pickup_state,
                        courier: g.courier,
                        swaypState: g.swayp_state ?? null,
                        reportedStatus: g.reported_status ?? null,
                      };
                      const gf = detail.gfDeliveries.find((d) => d.shipmentId === g.id);
                      // Su courier no la entregó: su rótulo ya no es el de la
                      // caja que sale. Reprogramar es imprimir el de la salida
                      // nueva y pegarlo encima (§9.3, 09-10-2026).
                      const notDelivered = reprogram !== null && isFailedOutput(guideForDecision(g));
                      return (
                      <li key={g.id} className="space-y-2.5 px-4 py-3 sm:px-5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                          {/* El nombre del courier, no su código: «GF Courier», no «Gf_courier». */}
                          <span className="text-sm font-semibold text-ink-900">{courierDisplayName(g.courier)}</span>
                          <span className="font-mono text-xs text-ink-600">
                            {outputDisplayCode(g.output_code, g.courier) || g.guide_code}
                          </span>
                          {/* El número con el que el COURIER conoce el envío.
                              Estaba escondido: en cuanto la salida tenía código
                              interno, `outputDisplayCode` ganaba y el `guide_code`
                              no se pintaba nunca. Es justo el dato que hay que
                              teclear en el panel del courier para buscarla, y el
                              que el rótulo de Shalom titula «N° de Orden». */}
                          {g.guide_code && outputDisplayCode(g.output_code, g.courier) && (
                            <span className="text-xs">
                              <GuideNumber value={g.guide_code} />
                            </span>
                          )}
                          {/* Shalom muestra en su panel el nº de orden Y un código
                              corto. Sin el corto hay que abrir cada envío allá para
                              saber cuál es cuál. */}
                          {g.shalom_codigo && (
                            <span className="rounded bg-wash px-1.5 py-0.5 font-mono text-xs font-medium text-ink-700 ring-1 ring-inset ring-line">
                              {g.shalom_codigo}
                            </span>
                          )}
                          <Badge tone={shipmentIsReturning(estado) ? "warn" : "neutral"}>
                            {shipmentStateLabel(estado)}
                          </Badge>
                          {(g.aliclik_attempts ?? g.reroute_attempts) > 0 && (
                            <span className="text-[13px] font-medium tabular-nums text-warn-fg">
                              {g.aliclik_attempts ?? g.reroute_attempts} intento(s)
                            </span>
                          )}
                          {g.guide_code === detail.row.guide_code && (
                            <span className="ml-auto text-[13px] text-ink-500">Guía actual</span>
                          )}
                        </div>
                        {/* La fecha de su ruta (owner, 16-11-2026): la del motorizado de
                            Grupo GF, la que reporta Aliclik o el día en que salió. */}
                        {(() => {
                          const route = outputRouteDay(g, gf);
                          return route ? <p className="text-[13px] tabular-nums text-ink-600">{route.text}</p> : null;
                        })()}
                        {/* El GPS con el que se generó la guía Aliclik, con su
                            origen (MOM §25): sirve para la próxima guía de la
                            misma clienta. */}
                        {g.courier === "aliclik" && detail.guideGps?.[g.id] && (
                          <GuideGpsLine gps={detail.guideGps[g.id]!} />
                        )}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                          {notDelivered && (
                            <>
                              <span className="text-[13px] text-ink-600">
                                {reprogram?.live
                                  ? `No entregada: la caja va como ${reprogram.live.outputCode ?? "otra salida"}.`
                                  : reprogram?.open
                                  ? `No entregada. ${reprogram.open.outputCode ?? "Otra salida"} sigue abierta: ciérrala o anúlala antes de reprogramar.`
                                  : detail.row.macro_substage === "por_reprogramar_lima"
                                  ? "No entregada: se reprograma con el rótulo de una salida nueva."
                                  : "No entregada por su courier."}
                              </span>
                              {offerNewOutputLabel && reprogram?.failed.shipmentId === g.id && (
                                <button type="button" disabled={pending} onClick={() => void printNewOutputLabel()} className={DOC_LINK}>
                                  Imprimir rótulo de la salida nueva
                                </button>
                              )}
                              {/* El viejo, discreto: para registrar la devolución
                                  si su papel se perdió. «Solo Devoluciones» solo
                                  donde Devoluciones lo recibe escaneando. */}
                              {g.qr_token && (
                                <a href={`/api/pedidos/rotulos?ids=${g.id}`} target="_blank" rel="noreferrer" className={DOC_LINK_QUIET}>
                                  {RETURN_SCAN_COURIERS.has(g.courier) ? "Rótulo viejo (solo Devoluciones)" : "Rótulo viejo"}
                                </a>
                              )}
                            </>
                          )}
                          {g.courier === "tanders" && !notDelivered && (
                            // Navegación real (no window.open tras un await): así el
                            // bloqueador de ventanas emergentes no se la come. El
                            // marcado en Tanders sale en paralelo, sin frenar la
                            // impresión — el rótulo ya está compuesto de nuestro lado.
                            <a
                              href={`/dashboard/pedidos/rotulos?ids=${g.id}`}
                              target="_blank"
                              rel="noreferrer"
                              onClick={() => void markTandersLabelGenerated([g.id])}
                              className={DOC_LINK}
                            >
                              Rótulo
                              <IconArrowUpRight aria-hidden className="size-3.5" />
                            </a>
                          )}
                          {/* Los dos rótulos del paquete en UNA hoja: el de
                              Tanders arriba y, debajo, el QR de la salida y qué va
                              dentro de la caja. Se suma a los otros dos en vez de
                              reemplazarlos mientras se valida en el almacén. Marca
                              «rótulo generado» igual que el enlace suyo: para
                              Tanders el paquete quedó rotulado, lo imprimas junto o
                              por separado. */}
                          {g.courier === "tanders" && !notDelivered && (
                            <a
                              href={`/api/pedidos/guia-combinada?ids=${g.id}`}
                              target="_blank"
                              rel="noreferrer"
                              onClick={() => void markTandersLabelGenerated([g.id])}
                              className={DOC_LINK}
                            >
                              Guía combinada
                              <IconArrowUpRight aria-hidden className="size-3.5" />
                            </a>
                          )}
                          {/* Un solo papel para la caja de agencia: la etiqueta de
                              Shalom —que la compone ELLOS y se pide a su API—
                              arriba, y debajo nuestra banda con el QR de la salida
                              y los productos. Antes eran dos impresiones, y para
                              conseguir la segunda el almacén acababa creando una
                              salida `por definir` que después bloquea la guía.

                              Solo existe para las guías creadas por API: las que
                              llegaron por el Excel no tienen `ose_id` y su rótulo se
                              baja del panel de Shalom. */}
                          {g.courier === "shalom" && g.shalom_ose_id && (
                            <>
                              <a href={`/api/shalom/rotulo/${g.id}`} target="_blank" rel="noreferrer" className={DOC_LINK}>
                                Rótulo
                                <IconArrowUpRight aria-hidden className="size-3.5" />
                              </a>
                              {/* El suelto se conserva a un clic de distancia: si la
                                  composición falla, el mostrador de Shalom sigue
                                  necesitando su papel. */}
                              <a href={`/api/shalom/label/${g.id}`} target="_blank" rel="noreferrer" className={DOC_LINK_QUIET}>
                                Solo Shalom
                              </a>
                            </>
                          )}
                          {/* A linked manual guide may still need its OSE ID.
                              The authenticated ticket route resolves only this guide. */}
                          {g.courier === "shalom" && g.guide_code && (
                            <a href={`/api/shalom/ticket/${g.id}`} target="_blank" rel="noreferrer" className={DOC_LINK_QUIET}>
                              Ticket
                            </a>
                          )}
                          {g.qr_token && !notDelivered && (
                            <a href={`/api/pedidos/rotulos?ids=${g.id}`} target="_blank" rel="noreferrer" className={DOC_LINK}>
                              Rótulo interno
                              <IconArrowUpRight aria-hidden className="size-3.5" />
                            </a>
                          )}
                          {/* GF Courier por API: la misma anulación que su tarjeta en la
                              Mesa de ruta (MOM §29.17), aquí donde se mira la guía. GF
                              decide si puede; una que ya devuelve no se ofrece. */}
                          {courierKey(g.courier) === "gf_courier" && gfCancelRequested(g.reported_status) &&
                            (g.delivery_status === "pendiente" || g.delivery_status === "en_ruta") && (
                            <span className="text-[13px] font-medium text-warn-fg">
                              Anulación pedida a GF: falta que GF saque el paquete de preparación y la confirme.
                            </span>
                          )}
                          {/* Anulada con la caja en la calle («Sacar con otra caja»,
                              26-12-2026): la primera caja todavía tiene que volver. */}
                          {courierKey(g.courier) === "gf_courier" && gfCancelledBoxPending(estado) && (
                            <span className="text-[13px] font-medium text-warn-fg">
                              Esta caja ya no se entrega: el motorizado la devuelve y GF la cierra.
                            </span>
                          )}
                          {canCancelGfGuide && courierKey(g.courier) === "gf_courier" && g.guide_code &&
                            (g.delivery_status === "pendiente" || g.delivery_status === "en_ruta") &&
                            !g.returned_at && !shipmentIsReturning(estado) && !gfCancelRequested(g.reported_status) && (
                            <GfCourierCancelButton
                              orderId={orderId}
                              guideCode={g.guide_code}
                              prepared={/^READY_FOR_PICKUP/i.test(g.reported_status ?? "")}
                              onDone={(msg) => {
                                setNotice(msg);
                                void reload();
                                onSaved();
                              }}
                            />
                          )}
                          {canCreateShalomGuide && shalomGuideIsCancelable(g) && (
                            <ShalomCancelButton
                              shipmentId={g.id}
                              guideCode={g.guide_code}
                              codigo={g.shalom_codigo ?? null}
                              onDone={(msg) => {
                                setNotice(msg);
                                void reload();
                                onSaved();
                              }}
                            />
                          )}
                          {/* El botón que faltaba para Swayp. Rellenar la salida le
                              cambia la vía, así que «Anular salida» deja de
                              ofrecerse —bien: la guía ya existe del otro lado— y sin
                              esto no quedaba ninguno. Ver `cancelFenixOutput`. */}
                          {canEdit && fenixOutputIsCancelable(g) && (
                            <FenixCancelButton
                              shipmentId={g.id}
                              guideCode={g.guide_code}
                              wasFilled={detail.filledOutputIds.includes(g.id)}
                              onDone={(msg) => {
                                setNotice(msg);
                                void reload();
                                onSaved();
                              }}
                            />
                          )}
                          {/* El número con el que Olva conoce el envío, y con el
                              que Kapta le pregunta el estado cada media hora (§12).
                              Llega por correo después de crear la salida, así que
                              se registra —o se corrige— desde aquí. */}
                          {canEdit && g.courier.trim().toLowerCase() === "olva" && (
                            <OlvaTrackingField
                              shipmentId={g.id}
                              current={
                                g.olva_tracking && g.olva_emision
                                  ? formatOlvaTracking({ tracking: g.olva_tracking, emision: g.olva_emision })
                                  : null
                              }
                              rawStatus={g.olva_status ?? null}
                              onDone={(msg) => {
                                setNotice(msg);
                                void reload();
                                onSaved();
                              }}
                            />
                          )}
                          {/* Las salidas de ruta manual no tienen API a la que
                              avisar: anularlas es corregir NUESTRO registro, así que
                              basta el permiso con el que se crearon. */}
                          {canCancelWoo && gfOutputIsCancelableBeforeDispatch(g) && !gf?.stop &&
                            !gf?.box?.pickupCheckedAt && !["in_custody", "cancelled"].includes(gf?.box?.boxState ?? "") && (
                            <GfOutputCancelButton
                              orderId={orderId}
                              shipmentId={g.id}
                              label={g.output_code ?? g.guide_code ?? "esta salida"}
                              onDone={(msg) => { setNotice(msg); void reload(); onSaved(); }}
                            />
                          )}
                          {canEdit && manualOutputIsCancelable(g) && (
                            <ManualOutputCancelButton
                              shipmentId={g.id}
                              label={g.output_code ?? g.guide_code ?? "esta salida"}
                              onDone={(msg) => {
                                setNotice(msg);
                                void reload();
                                onSaved();
                              }}
                            />
                          )}
                        </div>
                        {/* Grupo GF: quién tiene el paquete y en qué quedó la parada. */}
                        {gf ? <GfDeliveryLine delivery={gf} /> : null}
                        {/* Manifiestos de devolución (0307): por dónde pasó esta salida al volver. */}
                        <ReturnManifestHistory entries={detail.returnManifestEntries?.[g.id] ?? []} />
                      </li>
                      );
                    })}
                  </ul>
                )}
                {/* Pedido acompañante (MOM §32): en qué caja viaja este pedido, o
                    qué lleva en las suyas y cuánto debe cobrar la guía. */}
                <OrderCompanionPanel
                  orderId={orderId}
                  orderName={detail.row.order_name}
                  orderTotal={detail.row.order_total}
                  companion={detail.companion}
                  canEdit={canEdit}
                  // Solo donde el pedido todavía espera salir: un pedido ya en
                  // curso o entregado salió en su propia caja, y ofrecérselo en
                  // todos sería ruido. El servidor vuelve a comprobar la regla.
                  canBeCompanion={
                    (detail.row.macro_stage === "por_confirmar" || detail.row.macro_stage === "preparacion") &&
                    !detail.guides.some(
                      (g) => (g.delivery_status === "pendiente" || g.delivery_status === "en_ruta") && !g.returned_at,
                    )
                  }
                  pending={pending}
                  run={run}
                />
                {/* El cobro del courier lo confirma una PERSONA en Validar
                    pagos: el lector de imágenes prepara la ficha, pero valida una
                    imagen, no un depósito. Desde acá se llega de un clic en vez
                    de buscar el pedido en la otra pantalla. */}
                {detail.row.payment_check_state && (
                  <p className="text-[13px] leading-5 text-ink-500">
                    Cobro del courier:{" "}
                    <strong className="font-semibold text-ink-900">
                      {PAYMENT_CHECK_OPTIONS.find((o) => o.value === detail.row.payment_check_state)
                        ?.label ?? detail.row.payment_check_state}
                    </strong>
                    .{" "}
                    <a href="/dashboard/pagos" target="_blank" rel="noreferrer" className={DOC_LINK}>
                      Confirmarlo en Validar pagos
                      <IconArrowUpRight aria-hidden className="size-3.5" />
                    </a>
                  </p>
                )}
                {detail.guides.some((guide) => guide.courier === "shalom") && (
                  <ShalomPickupKeyPanel orderId={orderId} onChanged={onSaved} />
                )}
              </section>
              {["por_cerrar", "finalizado"].includes(detail.row.macro_stage ?? "") && (
                <div
                  data-drawer-section="cierre"
                  className={cn("order-7", SECTION)}
                >
                  <OrderClosureDesk
                    stage={detail.row.macro_stage}
                    reasons={(detail.row.macro_reasons ?? []) as MacroSubstage[]}
                    generalStatus={detail.row.general_status}
                    guides={detail.guides}
                    row={detail.row}
                    costTariffGap={detail.gfCostTariffGap}
                    gfDeliveries={detail.gfDeliveries}
                    cancelledInShopify={Boolean(detail.shopifyCancelledAt)}
                    cancelledInKapta={Boolean(detail.legacySaleCancelledAt)}
                    permissions={closurePermissions}
                    pending={pending}
                    onAction={(input) => run(() => registerClosureAction(orderId, input))}
                  />
                </div>
              )}
              {/* Agencia o una regla de riesgo ponen el pago antes que la ruta.
                  Provincia COD puede salir contra entrega, así que conserva la
                  Mesa de ruta primero y deja el pago anticipado como herramienta
                  opcional debajo. Sigue disponible antes de crear Shalom para no
                  reconstruir el antiguo callejón circular guía ↔ adelanto. */}
              {showPaymentPanel && paymentPanel && (
                <div
                  data-drawer-section="pagos"
                  className={cn(SECTION, paymentPanel.mode === "required" ? "order-3" : "order-5")}
                >
                  <CollapsibleCobro collapsed={paymentPanel.collapsed ?? false}>
                    <PickupKeyPanel
                      orderId={orderId}
                      mode={paymentPanel.mode}
                      gatewayNote={gatewayNote}
                      shalomDestination={shalomDestination}
                      onChanged={onSaved}
                    />
                    {/* MOM §35: la boleta sale del dinero que ya entró, así que
                        vive bajo el cobro. Se dibuja solo si la organización
                        tiene algún RUC o comprobante. */}
                    <OrderInvoicePanel orderId={orderId} pending={pending} run={run} />
                  </CollapsibleCobro>
                </div>
              )}
              {/* Crear guía: solo tiene sentido en un pedido que todavía no tiene
                  una. En cuanto existe, el seguimiento vive en Envíos.

                  Y solo donde Aliclik atiende. El plan de rutas ya no lo ofrece
                  en Agencia —ahí van Shalom u Olva—, pero este panel se dibujaba
                  igual con solo tener el permiso: la pantalla mostraba las dos
                  tarjetas de agencia y, debajo, un formulario para crear una guía
                  de una ruta que ese pedido no puede tomar. Se lee el plan en vez
                  de repetir la regla aquí, que es como se vuelven a separar. */}
              {canCreateGuide && aliclikOffered && (
                <div
                  data-drawer-section="aliclik"
                  className={cn("order-5", SECTION)}
                >
                  <AliclikGuidePanel
                    orderId={orderId}
                    hasCoordinate={detail.row.latitude != null && detail.row.longitude != null}
                    health={detail.aliclikHealth}
                    riskRequirement={brief?.risk.requirement ?? "ninguno"}
                    paymentState={detail.row.payment_state}
                    riskReasons={brief?.risk.reasons ?? []}
                    routeRisk={
                      brief
                        ? aliclikRouteRisk({
                            operation: detail.routePlan.operation,
                            orderCreatedAt: detail.row.order_created_at,
                            confirmationDays: detail.row.confirmation_day_count,
                            alreadyDispatched: Boolean(detail.row.dispatched_at),
                            priors: brief.priors,
                          })
                        : null
                    }
                    duplicateHold={brief?.duplicateHold}
                    outlook={detail.aliclikOutlook}
                    storeName={storeName(detail.row.store_id)}
                    onDuplicateChanged={() => { void reload(); onSaved(); }}
                    onCreated={() => {
                      void reload();
                      onSaved();
                      operarSalidaCreated("aliclik");
                    }}
                    onScheduleInstead={withSection(
                      scheduleInsteadSection(detail.row, classifyOperation(detail.row)),
                      jumpTo,
                    )}
                  />
                </div>
              )}
              {/* Esconderlo sin más dejaría buscando a quien esperaba encontrarlo.
                  La salida es corregir la dirección: la cobertura se recalcula a
                  partir de ella y, si el pedido era Provincia COD mal clasificada,
                  Aliclik vuelve solo.

                  Pero eso vale mientras la ruta se está DECIDIENDO. Con una salida
                  ya activa la pregunta está contestada: corregir la dirección no va
                  a traer Aliclik de vuelta a un paquete que ya viaja, y el bloque
                  se lee como una opción disponible cuando no lo es. */}
              {canCreateGuide &&
                !aliclikOffered &&
                detail.routePlan.operation === "agencia" &&
                detail.routePlan.activeOutputCount === 0 && (
                <div
                  data-drawer-section="aliclik"
                  className={cn("order-5", SECTION)}
                >
                  <SectionHead
                    title="Aliclik"
                    help="Aliclik no atiende pedidos de Agencia; este va con Shalom u Olva. Si la dirección está mal clasificada, corrígela y la cobertura se recalcula sola. Y si la dirección está bien pero crees que Aliclik sí llega, pregúntaselo: cotizar no crea nada."
                    aside={
                      <OpsButton size="sm" variant="ghost" onClick={() => jumpTo("ubicacion")} className="pointer-coarse:h-11">
                        Revisar ubicación y cobertura
                        <IconChevronDown aria-hidden className="text-ink-500" />
                      </OpsButton>
                    }
                  />
                  <div className="pt-4 sm:pt-5">
                    <AliclikCoverageProbe
                      orderId={detail.row.order_id}
                      district={detail.row.district}
                      canMark={canCreateGuide}
                    />
                  </div>
                </div>
              )}
              {detail.platform === "woocommerce" && detail.timeline.some((e) => e.kind === "woo_sale_ended_pending_return") &&
                !detail.timeline.some((e) => e.kind === "woo_sale_return_synced") && (
                  <div className={cn("order-8", SECTION)}>
                    <Banner tone="warn" title="Venta terminada · retorno y stock pendientes">
                      No habrá nuevos intentos de entrega. Recibe cada caja en almacén y confirma su reingreso a stock en la Mesa de cierre.
                      WooCommerce se cancelará después de esas confirmaciones. Los errores de conexión quedan en Actividad y se reintentan.
                    </Banner>
                  </div>
                )}
              {canEdit && (
                <section data-drawer-section="comentario" className={cn("order-8", SECTION)}>
                  <OrderCommentCard
                    pending={pending}
                    onComment={async (text, type, photos) => {
                      // Las fotos suben primero, directo a Storage; el comentario
                      // solo se registra si llegaron todas (lib/order-comment-photos.ts).
                      if (photos.length) {
                        const uploaded = await uploadOrderCommentPhotos(orderId, photos);
                        if ("error" in uploaded) {
                          setError(uploaded.error);
                          setNotice(null);
                          return false;
                        }
                        return run(() => addOrderComment(orderId, { text, type, photoPaths: uploaded.paths }));
                      }
                      return run(() => addOrderComment(orderId, { text, type }));
                    }}
                  />
                </section>
              )}
              {canEdit ? (
                <div data-drawer-section="acciones" className={cn("order-8", SECTION)}>
                  <OrderActions
                    row={detail.row}
                    canOverride={canOverride}
                    canSetStatus={canSetStatus}
                    pending={pending}
                    outputCount={detail.routePlan.outputCount}
                    onStatus={(general, operational, reason, agencyCourier) =>
                      run(() => setOrderStatus(orderId, { general, operational, reason, agencyCourier }))
                    }
                    onReturn={(reason, guideCode) => run(() => registerReturn(orderId, { reason, guideCode }))}
                    onRelink={(guideCode) => run(() => relinkGuide(guideCode, orderId))}
                    canCancelWoo={canCancelWoo}
                    wooCancel={wooCancel}
                  />
                </div>
              ) : (
                <div className={cn("order-8 space-y-5", SECTION)}>
                  <div className="flex items-start gap-3">
                    <IconLock aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-500" />
                    <div>
                      <p className="text-sm font-semibold text-ink-900">Solo lectura</p>
                      <p className="mt-0.5 text-[13px] leading-5 text-ink-600">
                        Tu rol permite consultar el pedido, sus comentarios y su historial, pero no modificarlo.
                      </p>
                    </div>
                  </div>
                  {/* El permiso de anular se concede aparte (MOM §38.15): quien lo
                      tiene sin «Gestionar pedidos» lo ve igual. */}
                  {wooCancel && (
                    <WooCancelZone
                      mode={wooCancel.mode}
                      orderName={wooCancel.orderName}
                      facts={wooCancel.facts}
                      pending={pending}
                      onCancel={wooCancel.onCancel}
                    />
                  )}
                </div>
              )}
            </div>
            <div
              id="pedido-panel-informacion"
              role="tabpanel"
              aria-labelledby="pedido-tab-informacion"
              hidden={workspace !== "informacion"}
              className="flex flex-col gap-4 sm:gap-6"
            >
              <section
                data-drawer-section="cliente"
                className={cn("order-1 space-y-4", SECTION)}
              >
                {/* La cobertura vive en la cabecera fija. Repetirla aquí, a dos
                    dedos y en la misma pantalla, sugería que eran dos datos
                    distintos. La de «Ubicación y cobertura» sí se queda: ahí es
                    el sujeto de la sección y lo que se corrige. */}
                <CustomerNameEditor
                  key={orderId}
                  help={`Datos comerciales sincronizados desde ${storePlatform} y contexto operativo de Kapta.`}
                  value={detail.customerName ?? customerNameFromRaw(null,detail.row.customer_name)}
                  canEdit={canEditCustomerName && detail.platform === "woocommerce"}
                  hasGuides={detail.guides.length>0}
                  onSave={(input)=>updateOrderCustomerName(orderId,input)}
                  onUpdated={async()=>{await reload();onSaved();}}
                  actions={onNewOrderForCustomer && <CustomerOrderButton customer={phoneSaleCustomer(detail.row)}
                    onCreate={(customer)=>onNewOrderForCustomer(customer,workspace)}/>}
                />
                <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
                  <Field label="Cliente" value={detail.row.customer_name} />
                  <Field label="Teléfono" value={detail.row.customer_phone} numeric />
                  <Field
                    label="Modalidad"
                    value={
                      detail.row.shipping_mode
                        ? (MODE_LABEL[detail.row.shipping_mode] ?? detail.row.shipping_mode)
                        : null
                    }
                  />
                  <Field label="Monto" value={fmtMoney(detail.row.order_total)} numeric />
                  <Field label="Tienda" value={storeName(detail.row.store_id)} />
                  <Field label="Creado" value={fmtDateTime(detail.row.order_created_at)} numeric />
                  {/* Por dónde entró, con la evidencia debajo (MOM §3, «Origen en
                      la ficha»): a la vista y no solo en un tooltip, que en el
                      teléfono no existe. Dos columnas: «Kapta Leads · Generar
                      pedido · por …» no cabe en una. */}
                  <div className="col-span-2 min-w-0">
                    <dt className={FIELD_LABEL}>Origen</dt>
                    <dd className={FIELD_VALUE} title={`De dónde se dedujo: ${detail.origin.evidence.join(" · ")}`}>
                      {detail.origin.label}
                    </dd>
                    {detail.origin.evidence.length > 0 && (
                      <dd className="mt-0.5 text-[12px] leading-4 text-ink-500">
                        {detail.origin.evidence.join(" · ")}
                      </dd>
                    )}
                    {/* De dónde llegó la clienta, por las marcas del enlace (MOM §3,
                        «Llegó por», 27-11-2026): el correo, un anuncio de Meta… */}
                    {detail.origin.arrival && (
                      <dd className="mt-1.5 text-[13px] leading-5 text-ink-700" title={detail.origin.arrival.evidence}>
                        <span className="text-ink-500">Llegó por </span>
                        <span className="font-medium text-ink-900">{detail.origin.arrival.label}</span>
                        <span className="block text-[12px] leading-4 text-ink-500">{detail.origin.arrival.evidence}</span>
                      </dd>
                    )}
                  </div>
                  <Field label="Courier actual" value={detail.row.current_courier} capitalize />
                  <Field label="Guía actual" value={detail.row.guide_code} mono />
                  {/* Estos cuatro vivían solo en la tabla. Al sacar sus columnas
                      del Master —para que quepa lo que se mira todos los días—
                      tienen que estar aquí, o el dato desaparecería del sistema. */}
                  {detail.row.pickup_state && (
                    <>
                      <Field
                        label="Agencia"
                        value={
                          [operationalLabel(detail.row.pickup_state), detail.row.agency_branch]
                            .filter(Boolean)
                            .join(" · ") || null
                        }
                      />
                      <div className="min-w-0">
                        <dt className={FIELD_LABEL}>Días en agencia</dt>
                        <dd className={FIELD_VALUE}>
                          <AgencyDays
                            arrivedAt={detail.row.agency_arrived_at}
                            expiresAt={detail.row.agency_expires_at}
                          />
                        </dd>
                      </div>
                    </>
                  )}
                  <div className="min-w-0">
                    <dt className={FIELD_LABEL}>Pago / clave</dt>
                    <dd className={FIELD_VALUE}>
                      <PaymentIndicator
                        paymentState={detail.row.payment_state}
                        keyState={detail.row.key_state}
                      />
                    </dd>
                  </div>
                  <Field label="Costo logístico" value={fmtMoney(detail.row.logistics_cost)} numeric />
                </dl>

                {/* LA NOTA DEL PEDIDO, tal como se escribió en Shopify.
                    Va FUERA de la rejilla y a ancho completo porque es texto libre
                    y de largo imprevisible: como un campo más de cuatro columnas se
                    cortaría justo donde está el dato. `whitespace-pre-wrap` respeta
                    los saltos de línea que puso quien la escribió.
                    Solo aparece si hay nota: un bloque vacío enseñaría un hueco
                    permanente en todos los pedidos que no la usan. */}
                {detail.shopifyNote && (
                  <Banner tone="warn" title="Nota del pedido">
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-ink-900">{detail.shopifyNote}</p>
                  </Banner>
                )}
              </section>
              <CustomerHistorySection
                key={`historial-${orderId}`}
                orderId={orderId}
                visible={workspace === "informacion"}
                preloaded={brief}
                className={cn("order-2", SECTION)}
              />
              <div data-drawer-section="ubicacion" className={cn("order-2", SECTION)}>
                <GeoSection
                  orderId={orderId}
                  row={detail.row}
                  storePlatform={storePlatform}
                  webPin={isWebFormPin(detail.shopifyNote, detail.row.latitude, detail.row.longitude)}
                  canEdit={canEdit}
                  onSaved={() => {
                    void reload();
                    onSaved();
                  }}
                />
              </div>
              {detail.lineItems.length > 0 && (
                <section
                  data-drawer-section="productos"
                  className={cn("order-3 space-y-4", SECTION)}
                >
                  <SectionHead
                    title="Productos"
                    badge={
                      <Badge className="tabular-nums">
                        {detail.lineItems.length} {detail.lineItems.length === 1 ? "producto" : "productos"}
                      </Badge>
                    }
                  />
                  <OrderLineItems items={detail.lineItems} totals={detail.totals} />
                </section>
              )}
            </div>
            <div
              id="pedido-panel-actividad"
              role="tabpanel"
              aria-labelledby="pedido-tab-actividad"
              hidden={workspace !== "actividad"}
              className="flex flex-col gap-4 sm:gap-6"
            >
              <UrpiAttemptsSection orderId={orderId} className={cn("order-1", SECTION)} />
              <section
                data-drawer-section="historial"
                className={cn("order-1 space-y-5", SECTION)}
              >
                <SectionHead
                  title="Actividad y auditoría"
                  badge={<Badge>Solo lectura</Badge>}
                  help={`${detail.timeline.length} movimiento${detail.timeline.length === 1 ? "" : "s"} · se conserva indefinidamente`}
                />
                {detail.timeline.length === 0 ? (
                  <p className="text-sm text-ink-500">Sin movimientos registrados.</p>
                ) : (
                  <ol className="relative space-y-5 pl-10 before:absolute before:bottom-3.5 before:left-[13.5px] before:top-3.5 before:w-px before:bg-line-strong">
                    {detail.timeline.map((t) => (
                      <li key={t.id} className="relative">
                        {/* El icono dice qué hecho es; el tono, de qué parte del
                            recorrido (los matices de macroetapa del MOM), y solo
                            en los hitos. El texto lo dice igual, así que ni el
                            icono ni el color son nunca la única señal. */}
                        <TimelineMarker entry={t} />
                        <p className="text-sm font-medium leading-5 text-ink-900">
                          {/* Los hechos de un courier lo nombran: «Estado informado por Aliclik · ALIDRIVER» (owner, 16-11-2026). */}
                          {courierEventTitle(t) ?? TIMELINE_LABEL[t.kind] ?? t.kind}
                          {/* El resultado va pegado al título, no en la línea de
                              la nota: la nota es opcional y sin esto dos
                              resultados distintos se leían idénticos. */}
                          {t.confirmation?.result && (
                            <span className="font-normal text-ink-600">
                              {" "}· {confirmationResultLabel(t.confirmation.result)}
                            </span>
                          )}
                          {(t.statusLabel ?? (t.newStatus ? generalLabel(t.newStatus) : null)) && (
                            <span className="font-normal text-ink-600">
                              {" "}→ {t.statusLabel ?? generalLabel(t.newStatus!)}
                            </span>
                          )}
                        </p>
                        {(t.note || t.reason) && (
                          <p className="mt-0.5 max-w-[68ch] text-sm leading-5 text-ink-700">
                            {eventNoteLabel(t.kind, t.note ?? t.reason, detail.platform)}
                          </p>
                        )}
                        {/* El motivo de GF que vino en el mismo aviso (19-11-2026, `mergeGfStatusReasons`). */}
                        {t.extraNote && (
                          <p className="mt-0.5 max-w-[68ch] text-sm leading-5 text-ink-700">{t.extraNote}</p>
                        )}
                        {t.commentType && (
                          <p className="mt-1">
                            <Badge>{t.commentType}</Badge>
                          </p>
                        )}
                        {t.photos && t.photos.length > 0 && (
                          <CommentPhotoStrip orderId={orderId} photos={t.photos} className="mt-2" />
                        )}
                        {/* El GPS que se mandó a Aliclik con la guía (MOM §25):
                            el punto de Kapta, no el del motorizado. */}
                        {t.gps && <GuideGpsLine gps={t.gps} className="mt-0.5 max-w-[68ch]" />}
                        {t.kind === "anura_call" && (
                          <AnuraCallHistoryDetail
                            call={anuraCallForEntry(t.occurredAt, anura.panel?.calls ?? [])}
                            onReload={() => void anura.reload()}
                            onGoToDesk={hasConfirmationDesk ? () => jumpTo("confirmacion") : undefined}
                          />
                        )}
                        <p className="mt-0.5 text-[13px] leading-5 text-ink-500">
                          <span className="tabular-nums">{fmtDateTime(t.occurredAt)}</span>
                          {t.actorName ? ` · ${t.actorName}` : ""}
                          {t.confirmation?.channel
                            ? ` · ${confirmationChannelLabel(t.confirmation.channel)}`
                            : ""}
                          {t.courier ? ` · ${t.courier}` : ""}
                          {t.guideCode ? ` · ${t.guideCode}` : ""}
                          {` · ${timelineOriginLabel(t)}`}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
            <div
              id="pedido-panel-punto"
              role="tabpanel"
              aria-labelledby="pedido-tab-punto"
              hidden={workspace !== "punto"}
              className="flex flex-col gap-4 sm:gap-6"
            >
              <PuntoSection
                text={orderPuntoText({
                  source: detail.punto,
                  collect: detail.punto.collect,
                  storeName: storeName(detail.row.store_id),
                  orderName: detail.row.order_name ?? "",
                  items: detail.lineItems,
                  fallbackPhone: detail.row.customer_phone,
                })}
                hasAddress={detail.punto.address !== null}
                total={detail.punto.total}
                collect={detail.punto.collect}
              />
            </div>
            <div
              id="pedido-panel-chatby"
              role="tabpanel"
              aria-labelledby="pedido-tab-chatby"
              hidden={workspace !== "chatby"}
              className="flex flex-col gap-4 sm:gap-6"
            >
              <OrderChatbyPanel
                orderId={orderId}
                orderName={detail.row.order_name}
                phone={detail.row.customer_phone ?? null}
                canEdit={canEdit}
                onCustomerMessages={setChatbyCustomerMessages}
                shalomTicket={(() => {
                  const g = shalomTicketShipment(detail.guides);
                  return g ? { guideCode: g.guide_code ?? null } : null;
                })()}
              />
            </div>
            <div
              id="pedido-panel-kapso"
              role="tabpanel"
              aria-labelledby="pedido-tab-kapso"
              hidden={workspace !== "kapso"}
              className="flex flex-col gap-4 sm:gap-6"
            >
              <OrderKapsoPanel
                orderId={orderId}
                orderName={detail.row.order_name}
                onCustomerMessages={setKapsoCustomerMessages}
                canEdit={canEdit}
                shalomTicket={(() => {
                  const g = shalomTicketShipment(detail.guides);
                  return g ? { guideCode: g.guide_code ?? null } : null;
                })()} />
            </div>
            {/* «Repro Lima» (MOM §9.5): montada desde que se abre; oculta, suelta el caso. */}
            {reproRow && reproMountedFor === orderId && reproSession.orderId === orderId && (
              <div
                id="pedido-panel-reprolima"
                role="tabpanel"
                aria-labelledby="pedido-tab-reprolima"
                hidden={workspace !== "reprolima"}
                className="flex flex-col gap-4 sm:gap-6"
              >
                <section aria-label="Repro Lima" className={SECTION_CARD}>
                  <ReproLimaPanel
                    key={`${orderId}:${reproSession.key}`}
                    row={reproRow}
                    saleCancellation={wooCancel ? {
                      mode: wooCancel.mode ?? "woocommerce", facts: wooCancel.facts,
                      guides: detail.guides, gfDeliveries: detail.gfDeliveries,
                      filledOutputIds: detail.filledOutputIds, canCancelGfGuide, canEdit, canCreateShalomGuide,
                      refresh: reload,
                    } : null}
                    initialMode={reproSession.mode ?? reproAttendMode(reproRow)}
                    active={workspace === "reprolima"}
                    hasNext={reproHasNext}
                    onClose={onClose}
                    onSaved={onReproSaved}
                    onChanged={() => {
                      void reload();
                      onSaved();
                    }}
                    onGoToMesa={() => jumpTo("rutas")}
                    exitGuard={reproExitGuard}
                    previous={reproSession.notice}
                  />
                </section>
              </div>
            )}
            {workspace === "reprolima" && !reproRow && reproLoading && (
              <div id="pedido-panel-reprolima" role="tabpanel" aria-labelledby="pedido-tab-reprolima" aria-busy="true" className={cn("space-y-3", SECTION_CARD)}>
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-28 w-full" />
              </div>
            )}
          </div>
        )}
      </aside>

      {tandersOpen && (
        <TandersGuideModal
          orderId={orderId}
          onClose={() => {
            setTandersOpen(false);
            closeOperarModal();
          }}
          onCreated={() => {
            void reload();
            onSaved();
            operarSalidaCreatedInModal("tanders");
          }}
        />
      )}

      {shalomOpen && (
        <ShalomGuideModal
          orderId={orderId}
          initialMode={shalomInitialMode}
          onClose={() => {
            setShalomOpen(false);
            closeOperarModal();
          }}
          onCreated={() => {
            void reload();
            onSaved();
            operarSalidaCreatedInModal("shalom");
          }}
        />
      )}
      {swaypOpen && (
        <DirectFenixGuideModal
          initialOrderId={orderId}
          origen={swaypOrigen}
          onClose={() => {
            setSwaypOpen(false);
            closeOperarModal();
          }}
          onCreated={() => {
            void reload();
            onSaved();
            operarSalidaCreatedInModal("swayp");
          }}
        />
      )}
      {manualRoute && ["axel", "urpi", "olva"].includes(manualRoute.key) && (
        <ManualRouteOutputModal
          orderId={orderId}
          route={manualRoute as RouteCandidate & { key: "axel" | "urpi" | "olva" }}
          activeOutputs={detail?.routePlan.activeOutputCount ?? 0}
          onClose={() => {
            setManualRoute(null);
            closeOperarModal();
          }}
          onCreated={() => {
            void reload();
            onSaved();
            operarSalidaCreatedInModal(manualRoute.key as "axel" | "urpi" | "olva");
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Piezas de la ficha (mundo de operación, DESIGN.md)
// ---------------------------------------------------------------------------

/**
 * Cada sección de la ficha es una tarjeta sobre el lienzo (`SECTION_CARD`). Un
 * salto a ella deja su borde de arriba justo bajo la cabecera fija, mida lo que
 * mida (crece con los avisos y con el índice): `--ficha-head` lo pone la hoja.
 */
const SECTION = cn(SECTION_CARD, "scroll-mt-[calc(var(--ficha-head,9rem)_+_1rem)]");
const FIELD_LABEL = "text-[13px] leading-5 text-ink-500";
const FIELD_VALUE = "mt-0.5 break-words text-sm leading-5 text-ink-900";
/** Etiqueta de un campo de formulario. */
const LABEL = "grid gap-1.5 text-[13px] font-medium text-ink-700";
const TEXTAREA = cn(FIELD, "h-auto py-2 leading-5");
/** Enlace a un papel o a otra pantalla (abre en otra pestaña). */
/**
 * Los couriers cuya caja devuelta se recibe escaneando en Devoluciones
 * (`RETURN_SCAN_COURIERS` de app/dashboard/pedidos/despacho/actions.ts).
 */
const RETURN_SCAN_COURIERS: ReadonlySet<string> = new Set(["tanders", "shalom"]);

/**
 * El Punto del pedido: el mismo texto que Shopify guardaba en el metacampo
 * «Pedido» (`lib/order-punto.ts`), listo para copiar y pegar. Se ve tal cual
 * se copia —saltos y espacios incluidos— para que nadie pegue una sorpresa.
 */
function PuntoSection({
  text,
  hasAddress,
  total,
  collect,
}: {
  text: string;
  hasAddress: boolean;
  total: number | null;
  collect: PuntoCollect;
}) {
  const { state, copy } = useCopyToClipboard();
  // «COBRAR» es el saldo (25-10-2026): cuando no es el total, se dice de dónde
  // sale, para que nadie lo «corrija» a mano con el total del pedido.
  const discounted = collect.amount !== null && total !== null && collect.paid > 0;
  return (
    <section aria-labelledby="pedido-punto-title" className={cn("space-y-4", SECTION)}>
      <SectionHead
        id="pedido-punto-title"
        title="Punto"
        badge={<Badge>Para copiar</Badge>}
        help="El texto del pedido para el punto de entrega, con la forma del metacampo «Pedido» de Shopify: «COBRAR» es el saldo y cada producto lleva su cantidad."
        aside={
          <OpsButton onClick={() => copy(text)} className="pointer-coarse:h-11">
            {state === "ok" ? <IconCheck aria-hidden /> : <IconCopy aria-hidden />}
            <span aria-live="polite">{copyLabel(state, "Copiar Punto")}</span>
          </OpsButton>
        }
      />
      {discounted && (
        <p className="text-[13px] leading-5 text-ink-600">
          Cobra el saldo: total <span className="tabular-nums">{fmtMoney(total)}</span> menos{" "}
          <span className="tabular-nums">{fmtMoney(collect.paid)}</span> ya pagado y validado ={" "}
          <span className="font-semibold tabular-nums text-ink-900">{fmtMoney(collect.amount)}</span>.
        </p>
      )}
      {collect.amount === null && (
        <Banner tone="warn">
          No se pudieron leer los pagos del pedido: el Punto sale sin el monto a cobrar. Vuelve a abrir la ficha.
        </Banner>
      )}
      {collect.pending > 0 && collect.amount !== null && (
        <Banner tone="warn">
          Hay <span className="tabular-nums">{fmtMoney(collect.pending)}</span> por validar que no se restan. Si se
          validan antes de la entrega, el saldo baja: vuelve a copiar el Punto.
        </Banner>
      )}
      {!hasAddress && (
        <Banner tone="warn">El pedido no trae dirección de envío: el Punto sale sin nombre ni dirección.</Banner>
      )}
      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-wash p-4 font-sans text-sm leading-6 text-ink-900">
        {text}
      </pre>
    </section>
  );
}

/** La reprogramación de la ficha, con si una persona ya recibió la caja que falló. */
type DrawerReprogram = ReprogramLabelState & { received: boolean };

/** Una salida de la ficha vista desde la regla del rótulo (lib/labels/resolve-output.ts). */
function guideForDecision(g: ShipmentRow): OutputForDecision {
  return {
    id: g.id,
    custody_state: g.custody_state ?? null,
    delivery_status: g.delivery_status ?? null,
    created_at: g.created_at ?? null,
    output_number: g.output_number ?? null,
    courier: g.courier,
    output_code: g.output_code ?? null,
    reported_status: g.reported_status ?? null,
    swayp_state: g.swayp_state ?? null,
    dispatched_at: g.dispatched_at ?? null,
    returned_at: g.returned_at ?? null,
  };
}

const DOC_LINK =
  "inline-flex items-center gap-1 text-[13px] font-medium text-brand-700 underline-offset-2 hover:underline pointer-coarse:min-h-11";
const DOC_LINK_QUIET =
  "inline-flex items-center text-[13px] text-ink-600 underline-offset-2 hover:text-ink-900 hover:underline pointer-coarse:min-h-11";

function DismissButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="-my-1 -mr-1 grid size-6 shrink-0 place-items-center rounded text-ink-500 transition-colors hover:bg-white/70 hover:text-ink-900 pointer-coarse:size-11"
    >
      <IconX aria-hidden className="size-3.5" />
    </button>
  );
}

/** Enlace al mapa: por coordenadas si las hay, si no por la dirección escrita. */
function mapUrl(row: OrderMasterRow): string | null {
  if (row.latitude != null && row.longitude != null) {
    return `https://www.google.com/maps/search/?api=1&query=${row.latitude},${row.longitude}`;
  }
  const parts = [row.address, row.district, row.province, row.region, "Perú"].filter(Boolean);
  if (parts.length <= 1) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(parts.join(", "))}`;
}

// `shopify` no está: es «la dirección del pedido en su tienda» y se dice con la
// plataforma del pedido (`geoSourceLabel`), no siempre Shopify (MOM §38.12).
const GEO_SOURCE_LABEL: Record<string, string> = {
  manual: "corregida por el equipo",
  courier: "según el reporte del courier",
  ubigeo: "provincia inferida del distrito",
  draft: "según el formulario COD",
  history: "historial confiable del cliente",
};

function geoSourceLabel(source: string, storePlatform: OrderPlatformName, webPin = false): string {
  // El pin del mapa del formulario de la web (15-11-2026, lib/web-form-pin.ts):
  // no es una dirección geocodificada, es el punto que eligió la clienta.
  if (source === "shopify" && webPin) return WEB_FORM_PIN_LABEL;
  if (source === "shopify") return `según ${storePlatform}`;
  return GEO_SOURCE_LABEL[source] ?? source;
}

/**
 * Ubicación del pedido, editable. La dirección de Shopify sale del formulario que
 * llenó el cliente —Shopify mismo la marca como problemática a menudo— y su punto
 * del mapa suele estar desplazado. Corregirla aquí no toca `orders`: la
 * corrección vive aparte y sobrevive a la siguiente sincronización.
 */
function GeoSection({
  orderId,
  row,
  storePlatform = "Shopify",
  webPin = false,
  canEdit,
  onSaved,
}: {
  orderId: string;
  row: OrderMasterRow;
  /** La ubicación es el «Punto de entrega» que la clienta marcó en la web. */
  webPin?: boolean;
  /** La tienda del pedido (`orders.platform`), para decir de dónde salió la dirección. */
  storePlatform?: OrderPlatformName;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<OrderGeoInput>({});
  const [hasOverride, setHasOverride] = useState(row.geo_source === "manual");
  // Apagado por defecto (25-10-2026): recordar cambia la provincia de TODOS los
  // pedidos siguientes de ese distrito, y los nombres se repiten (Miraflores de
  // Lima y de Arequipa). Se marca a propósito, no por inercia.
  const [remember, setRemember] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // «Último destino conocido de esta clienta» (MOM §37.8): solo para el pedido
  // abierto y solo si está «Por revisar» por falta de región, distrito o
  // dirección. Es una sugerencia: «Usar esta dirección» prellena este mismo
  // formulario y la persona decide si la guarda.
  const wantsSuggestion = needsDestinationSuggestion(row);
  const [destinations, setDestinations] = useState<LastKnownDestination[]>([]);
  useEffect(() => {
    if (!wantsSuggestion) {
      setDestinations([]);
      return;
    }
    let alive = true;
    loadLastKnownDestinations(orderId)
      .then((list) => {
        if (alive) setDestinations(list);
      })
      .catch(() => {
        if (alive) setDestinations([]);
      });
    return () => {
      alive = false;
    };
  }, [orderId, wantsSuggestion]);

  async function open(suggestion?: LastKnownDestination) {
    const current = await loadOrderGeo(orderId);
    setHasOverride(current.hasOverride);
    setForm(
      suggestion
        ? {
            region: suggestion.region ?? current.region ?? row.region ?? "",
            province: suggestion.province ?? current.province ?? row.province ?? "",
            district: suggestion.district ?? current.district ?? row.district ?? "",
            address: suggestion.address,
            reference: suggestion.reference ?? "",
            latitude: suggestion.latitude ?? "",
            longitude: suggestion.longitude ?? "",
            note: destinationNote(suggestion, (iso) => fmtDate(iso)),
          }
        : {
            region: current.region ?? row.region ?? "",
            province: current.province ?? row.province ?? "",
            district: current.district ?? row.district ?? "",
            address: current.address ?? row.address ?? "",
            reference: current.reference ?? row.reference ?? "",
            latitude: current.latitude ?? row.latitude ?? "",
            longitude: current.longitude ?? row.longitude ?? "",
            note: "",
          },
    );
    setEditing(true);
  }

  function save() {
    startTransition(async () => {
      const res = await updateOrderGeo(orderId, { ...form, rememberDistrict: remember });
      setMessage(res.error ?? res.notice ?? null);
      if (!res.error) {
        setEditing(false);
        onSaved();
      }
    });
  }

  function clear() {
    startTransition(async () => {
      const res = await clearOrderGeo(orderId);
      setMessage(res.error ?? res.notice ?? null);
      if (!res.error) {
        setEditing(false);
        setHasOverride(false);
        onSaved();
      }
    });
  }

  const url = mapUrl(row);
  const set = (patch: Partial<OrderGeoInput>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <section className="space-y-4">
      <SectionHead
        title="Ubicación y cobertura"
        badge={
          <>
            <CoverageBadge coverage={row.coverage} />
            {row.geo_source && <Badge>{geoSourceLabel(row.geo_source, storePlatform, webPin)}</Badge>}
          </>
        }
        aside={
          <>
            {url && (
              <a href={url} target="_blank" rel="noreferrer" className={DOC_LINK}>
                <IconMapPin aria-hidden className="size-3.5" />
                Ver mapa
              </a>
            )}
            {canEdit && !editing && (
              <OpsButton size="sm" onClick={() => void open()} className="pointer-coarse:h-11">
                {hasOverride ? "Editar corrección" : "Corregir ubicación"}
              </OpsButton>
            )}
          </>
        }
      />

      {message && (
        <p role="status" className="rounded-lg bg-wash px-4 py-2.5 text-sm text-ink-700">
          {message}
        </p>
      )}

      {(row.coverage ?? "por_revisar") === "por_revisar" && !editing && (
        <Banner tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>Completa la región y el distrito para asignar el flujo correcto.</p>
            {canEdit && (
              <OpsButton size="sm" onClick={() => void open()} className="pointer-coarse:h-11">
                Completar
              </OpsButton>
            )}
          </div>
        </Banner>
      )}

      {wantsSuggestion && !editing && destinations.length > 0 && (
        <LastDestinationSuggestions
          destinations={destinations}
          canEdit={canEdit}
          onUse={(d) => void open(d)}
        />
      )}

      {!editing ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
          <Field label="Región" value={row.region} />
          <Field label="Provincia" value={row.province} />
          <Field label="Distrito" value={row.district} />
          <Field label="Dirección" value={row.address} />
          <Field label="Referencia" value={row.reference} />
          <Field
            label="Coordenadas"
            numeric
            value={
              row.latitude != null && row.longitude != null
                ? `${row.latitude}, ${row.longitude}`
                : null
            }
          />
        </dl>
      ) : (
        <form
          className={cn(CARD_ZONE, "space-y-4")}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {/* Swayp recibe la dirección al crear la guía y no se le puede cambiar
              después (MOM §11.6.2, KP143594-S02). */}
          {(() => {
            const guides = swaypLiveGuides([
              { courier: row.current_courier, guide_code: row.guide_code, delivery_status: row.general_status },
            ]);
            return guides.length ? <Banner tone="warn">{SWAYP_ADDRESS_LIVE_BEFORE(guides)}</Banner> : null;
          })()}
          <p className="max-w-[68ch] text-[13px] leading-5 text-ink-500">
            Deja en blanco lo que no quieras cambiar. Esta corrección gana sobre {storePlatform}, sobre los
            reportes de los couriers y sobre el ubigeo, y no se pierde al sincronizar.
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <LabeledInput label="Región" value={form.region} onChange={(region) => set({ region })} />
            <LabeledInput
              label="Provincia"
              value={form.province}
              onChange={(province) => set({ province })}
            />
            <LabeledInput
              label="Distrito"
              value={form.district}
              onChange={(district) => set({ district })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <LabeledInput
              label="Dirección"
              value={form.address}
              onChange={(address) => set({ address })}
            />
            <LabeledInput
              label="Referencia"
              value={form.reference}
              onChange={(reference) => set({ reference })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <LabeledInput
              label="Latitud"
              value={form.latitude}
              placeholder="-12.0464"
              inputMode="decimal"
              onChange={(latitude) => set({ latitude })}
            />
            <LabeledInput
              label="Longitud"
              value={form.longitude}
              placeholder="-77.0428"
              inputMode="decimal"
              onChange={(longitude) => set({ longitude })}
            />
          </div>
          <LabeledInput
            label="Motivo / nota"
            value={form.note}
            onChange={(note) => set({ note })}
          />
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-ink-700 pointer-coarse:min-h-11">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className={CHECKBOX}
            />
            Recordar esta provincia para los próximos pedidos del mismo distrito, si Kapta aún no lo tiene guardado (de todos los pedidos, no solo este)
          </label>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <OpsButton type="submit" variant="primary" disabled={pending} className="pointer-coarse:h-11">
              {pending ? "Guardando…" : "Guardar ubicación"}
            </OpsButton>
            <OpsButton disabled={pending} onClick={() => setEditing(false)} className="pointer-coarse:h-11">
              Cancelar
            </OpsButton>
            {hasOverride && (
              <OpsButton variant="ghost" size="sm" disabled={pending} onClick={clear} className="ml-auto pointer-coarse:h-11">
                Quitar corrección y volver al origen
              </OpsButton>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

const DESTINATION_SOURCE_LABEL: Record<LastKnownDestination["source"], string> = {
  kapta: "",
  shopify_pedido: "del historial de Shopify",
  shopify_clienta: "ficha de clienta del historial de Shopify",
};

/**
 * Las direcciones que esta clienta ya usó en otro pedido de la organización
 * (MOM §37.8). Se ven, se eligen y se revisan en el formulario; nunca se
 * aplican solas: la clienta pudo mudarse.
 */
function LastDestinationSuggestions({
  destinations,
  canEdit,
  onUse,
}: {
  destinations: LastKnownDestination[];
  canEdit: boolean;
  onUse: (d: LastKnownDestination) => void;
}) {
  const many = destinations.length > 1;
  return (
    <div className={cn(CARD_ZONE, "space-y-3")}>
      <div>
        <h3 className="text-sm font-semibold text-ink-900">Último destino conocido de esta clienta</h3>
        <p className="mt-0.5 max-w-[68ch] text-[13px] leading-5 text-ink-500">
          {many
            ? "Con el mismo celular, esta clienta usó estas direcciones. Confírmala con ella antes de usarla: pudo mudarse."
            : "Con el mismo celular, esta clienta usó esta dirección. Confírmala con ella antes de usarla: pudo mudarse."}
        </p>
      </div>
      <ul className="-mx-4 divide-y divide-line border-y border-line sm:-mx-5">
        {destinations.map((d) => {
          const place = [d.district, d.province, d.region].filter(Boolean).join(" / ");
          const from = [d.orderName, d.storeName, d.date ? fmtDate(d.date) : null].filter(Boolean).join(" · ");
          const sourceLabel = DESTINATION_SOURCE_LABEL[d.source];
          return (
            <li key={d.key} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="break-words text-sm font-medium text-ink-900">{d.address}</p>
                {d.reference && <p className="break-words text-[13px] text-ink-700">Ref.: {d.reference}</p>}
                {place && <p className="text-[13px] text-ink-700">{place}</p>}
                {d.latitude != null && d.longitude != null && (
                  <p className="text-[13px] tabular-nums text-ink-500">
                    {d.latitude}, {d.longitude}
                  </p>
                )}
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-500">
                  {from && <span className="tabular-nums">De {from}</span>}
                  {sourceLabel && <span>{sourceLabel}</span>}
                  {d.delivered && <Badge>entregado ahí</Badge>}
                  {d.cancelled && <Badge>anulado</Badge>}
                </p>
              </div>
              {canEdit && (
                <OpsButton size="sm" onClick={() => onUse(d)} className="shrink-0 pointer-coarse:h-11">
                  Usar esta dirección
                </OpsButton>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function LabeledInput({
  label,
  value,
  placeholder,
  inputMode,
  onChange,
}: {
  label: string;
  value: string | number | null | undefined;
  placeholder?: string;
  inputMode?: "decimal";
  onChange: (next: string) => void;
}) {
  return (
    <label className={LABEL}>
      {label}
      <input
        value={value ?? ""}
        placeholder={placeholder}
        inputMode={inputMode}
        onChange={(e) => onChange(e.target.value)}
        className={cn(FIELD, "font-normal pointer-coarse:h-11", inputMode && "tabular-nums")}
      />
    </label>
  );
}

function Field({
  label,
  value,
  numeric,
  capitalize,
  mono,
}: {
  label: string;
  value: string | null | undefined;
  numeric?: boolean;
  capitalize?: boolean;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className={FIELD_LABEL}>{label}</dt>
      <dd
        className={cn(
          FIELD_VALUE,
          numeric && "tabular-nums",
          capitalize && "capitalize",
          mono && "font-mono text-[13px]",
          !value && "text-ink-500",
        )}
      >
        {value || "—"}
      </dd>
    </div>
  );
}

/**
 * Mesa de confirmación: donde se registra cada intento de contacto.
 *
 * Un solo gesto por intento. Antes esto no existía —el resolvedor leía eventos
 * que nadie escribía— y los 2.994 pedidos Por confirmar vivían en «Sin llamar»
 * por más llamadas que hiciera el equipo.
 *
 * El contador cuenta DÍAS DISTINTOS con gestión, no días transcurridos: llamar
 * el 20, el 22, el 25 y el 28 de julio son cuatro días de siete, no nueve. Los
 * días en que nadie llamó no gastan cupo.
 */
const REQUIREMENT_TONE: Record<PaymentRequirement, "neutral" | "warn" | "crit"> = {
  ninguno: "neutral",
  sugerir_adelanto: "warn",
  exigir_adelanto: "warn",
  pago_completo: "crit",
};

/**
 * Lo que el MOM §8 manda revisar ANTES de llamar: historial del cliente,
 * duplicados y cobertura.
 *
 * Hasta ahora esto vivía en tres columnas del Excel —«Métricas», «Duplicado?» y
 * «Cobertura Aliclick o Dropi?»— resumidas a mano. Sin ellas, la tabla de riesgo
 * del §8 no se podía aplicar desde Kapta: la regla existe desde siempre en el
 * papel, pero nadie tenía el número de antecedentes delante al marcar.
 */
/**
 * Una línea del historial del cliente.
 *
 * Cada fila responde cuatro cosas que antes no se veían: cuándo fue, si es
 * POSTERIOR al pedido que se está mirando, si llegó a costar flete y qué llevaba.
 * La última importa más de lo que parece: cuatro pedidos del mismo producto y la
 * misma cantidad no son un historial de compras, son el mismo pedido repetido.
 */
function PriorOrderRow({
  row,
  referenceCreatedAt,
  currentProducts,
}: {
  row: PriorOrderSnapshot;
  referenceCreatedAt: string | null;
  currentProducts: string | null;
}) {
  const outcome = priorOutcome(row);
  const dispatch = dispatchState(row);
  const courier = priorCourier(row);
  const later = priorTiming(row, referenceCreatedAt) === "posterior";
  const repeats = sameProducts(row.products, currentProducts);
  const attempts = row.attempt_count ?? 0;

  return (
    <li className="px-4 py-2.5 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {/* Abre la ficha de ese pedido en la misma pantalla: ahí está el porqué
            de su resultado (la parada, la guía, la devolución). */}
        <OrderLink
          orderId={row.order_id}
          className="rounded-sm font-mono text-xs font-semibold text-brand-700 underline decoration-brand-100 underline-offset-2 hover:decoration-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          title={`Abrir ${row.order_name ?? "el pedido"}`}
        >
          {row.order_name ?? row.order_id}
        </OrderLink>
        <span className="text-xs tabular-nums text-ink-500">
          {fmtDate(row.order_created_at)} · {fmtAge(row.order_created_at)}
        </span>
        {/* El pedido abierto que se mira puede ser el MÁS VIEJO del teléfono: sin
            esta marca, un re-pedido posterior se lee como antecedente previo. */}
        {later && <Badge tone="info">posterior a este</Badge>}
        {/* Dicho en una chapa y no solo en color: en el teléfono la línea de
            productos se recorta y el aviso se perdía. */}
        {repeats && <Badge tone="warn">lo mismo que este pedido</Badge>}
        <Badge
          className="ml-auto"
          tone={outcome === "entregado" ? "ok" : outcome === "anulado" || outcome === "devuelto" ? "crit" : "neutral"}
        >
          {row.operational_status ? operationalLabel(row.operational_status) : PRIOR_OUTCOME_LABEL[outcome]}
        </Badge>
      </div>

      {row.products && (
        <p
          className={cn(
            "mt-1 truncate text-[13px] leading-5",
            repeats ? "font-semibold text-warn-fg" : "text-ink-700",
          )}
          title={row.products}
        >
          {row.products}
        </p>
      )}

      {/* Nueve de cada diez anulados nunca llegaron a despacharse. Decirlo evita
          exigir pago completo por antecedentes que no costaron un solo flete. */}
      <p className="mt-0.5 text-xs leading-4 text-ink-500">
        {dispatch === "nunca_despachado" ? (
          <span className="font-medium text-ink-700">{DISPATCH_STATE_LABEL.nunca_despachado}</span>
        ) : (
          <>
            {courier ?? "courier sin registrar"}
            {row.guide_code ? ` · guía ${row.guide_code}` : ""}
            {attempts > 0 ? ` · ${attempts} intento${attempts === 1 ? "" : "s"}` : ""}
          </>
        )}
        {row.order_total != null ? ` · ${fmtMoney(row.order_total)}` : ""}
      </p>
    </li>
  );
}

type CustomerHistory = Pick<OrderConfirmationBrief, "priors" | "counts" | "orderCreatedAt" | "products"> & { hasPhone: boolean };

/** Las filas que se ven sin abrir nada; el resto, bajo «Ver los demás». */
const HISTORY_VISIBLE = 5;

/**
 * «Historial del cliente» en Información (owner, 13-11-2026). Responde de un
 * vistazo lo que la asesora iba a buscar a Shopify: si el teléfono ya compró,
 * cuántas veces y en qué terminó cada pedido. Se lee la primera vez que se abre
 * la pestaña (no en cada ficha); si «Antes de llamar» ya lo trajo, se reusa.
 */
function CustomerHistorySection({ orderId, visible, preloaded, className }: {
  orderId: string;
  visible: boolean;
  preloaded: OrderConfirmationBrief | null;
  className?: string;
}) {
  const [asked, setAsked] = useState(visible);
  useEffect(() => {
    if (visible) setAsked(true);
  }, [visible]);
  const [state, setState] = useState<{ status: "loading" } | { status: "error" } | { status: "ok"; history: CustomerHistory }>({ status: "loading" });
  const fromBrief: CustomerHistory | null = preloaded
    ? { priors: preloaded.priors, counts: preloaded.counts, orderCreatedAt: preloaded.orderCreatedAt, products: preloaded.products, hasPhone: preloaded.hasPhone !== false }
    : null;
  useEffect(() => {
    if (!asked || fromBrief) return;
    let alive = true;
    setState({ status: "loading" });
    loadCustomerHistory(orderId)
      .then((res) => {
        if (alive) setState("history" in res ? { status: "ok", history: res.history } : { status: "error" });
      })
      .catch(() => {
        if (alive) setState({ status: "error" });
      });
    return () => {
      alive = false;
    };
    // `fromBrief` solo importa como «ya está»: es un objeto nuevo en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, orderId, Boolean(fromBrief)]);

  const history = fromBrief ?? (state.status === "ok" ? state.history : null);
  const known = history?.priors.length ?? 0;
  const later = history ? countLaterOrders(history.priors, history.orderCreatedAt) : 0;
  const outcomes = history
    ? (Object.keys(PRIOR_OUTCOME_LABEL) as PriorOutcome[]).filter((key) => history.counts[key] > 0)
    : [];
  const headId = `historial-cliente-${orderId}`;

  const badge = !history
    ? null
    : !history.hasPhone
      ? <Badge>Sin teléfono</Badge>
      : known === 0
        ? <Badge tone="info">Primer pedido</Badge>
        : <Badge className="tabular-nums">{known} {known === 1 ? "pedido más" : "pedidos más"}</Badge>;

  return (
    <section aria-labelledby={headId} className={cn("space-y-4", className)}>
      <SectionHead
        id={headId}
        title="Historial del cliente"
        badge={badge}
        help="Otros pedidos con este mismo teléfono, en las tiendas que puedes ver."
      />

      {!history && state.status === "error" && (
        <p className="text-sm text-ink-600">No se pudo leer el historial. Cierra y vuelve a abrir el pedido.</p>
      )}
      {!history && state.status !== "error" && (
        <div aria-busy="true" aria-label="Cargando el historial" className="space-y-2">
          <div className="h-4 w-48 animate-pulse rounded-sm bg-wash motion-reduce:animate-none" />
          <div className="h-4 w-full animate-pulse rounded-sm bg-wash motion-reduce:animate-none" />
        </div>
      )}

      {history && !history.hasPhone && (
        <p className="text-sm text-ink-600">El pedido no tiene teléfono, así que no hay con qué buscar sus otros pedidos.</p>
      )}
      {history?.hasPhone && known === 0 && (
        <p className="text-sm text-ink-600">Es el primer pedido con este teléfono.</p>
      )}

      {history && known > 0 && (
        <>
          {/* Cuántos y en qué terminaron, antes de la lista: es lo que se mira
              primero. Los entregados van en verde y primero; devueltos y
              anulados, en rojo. La palabra lo dice igual que el color. */}
          <div className="flex flex-wrap items-center gap-1.5">
            {outcomes.map((key) => (
              <Badge
                key={key}
                className="tabular-nums"
                tone={key === "entregado" ? "ok" : key === "anulado" || key === "devuelto" ? "crit" : "neutral"}
              >
                {PRIOR_OUTCOME_LABEL[key]}: {history.counts[key]}
              </Badge>
            ))}
            {later > 0 && (
              <span className="text-[13px] text-ink-500">
                · {later} {later === 1 ? "es posterior" : "son posteriores"} a este
              </span>
            )}
          </div>

          <ul className="-mx-4 divide-y divide-line border-y border-line sm:-mx-5">
            {history.priors.slice(0, HISTORY_VISIBLE).map((row) => (
              <PriorOrderRow key={row.order_id} row={row} referenceCreatedAt={history.orderCreatedAt} currentProducts={history.products} />
            ))}
          </ul>
          {known > HISTORY_VISIBLE && (
            <details className="group">
              <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-ink-700 hover:text-ink-900 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                <IconChevronRight aria-hidden className="size-4 text-ink-500 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
                <span className="group-open:hidden">Ver los {known - HISTORY_VISIBLE} más antiguos</span>
                <span className="hidden group-open:inline">Ocultar los más antiguos</span>
              </summary>
              <ul className="-mx-4 mt-2 divide-y divide-line border-y border-line sm:-mx-5">
                {history.priors.slice(HISTORY_VISIBLE).map((row) => (
                  <PriorOrderRow key={row.order_id} row={row} referenceCreatedAt={history.orderCreatedAt} currentProducts={history.products} />
                ))}
              </ul>
              {known >= 50 && (
                <p className="mt-1.5 text-xs text-ink-500">Se muestran los 50 más recientes.</p>
              )}
            </details>
          )}
        </>
      )}
    </section>
  );
}

function ConfirmationBrief({ brief, orderId, onDuplicateChanged }: {
  brief: OrderConfirmationBrief; orderId: string; onDuplicateChanged: () => void;
}) {
  const { counts, risk, duplicates, codCouriers, priors, orderCreatedAt, products, doorRejections } =
    brief;
  const doorBan = doorRejections === null ? null : aliclikDoorBan(doorRejections);
  const known = priors.length;
  const later = countLaterOrders(priors, orderCreatedAt);
  const outcomes = (Object.keys(PRIOR_OUTCOME_LABEL) as PriorOutcome[]).filter(
    (key) => counts[key] > 0,
  );

  return (
    <div className={cn(CARD_ZONE, "space-y-3")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="text-sm font-semibold text-ink-900">Antes de llamar</h4>
        <span className="text-[13px] text-ink-500">
          {known === 0
            ? "Sin otros pedidos con este teléfono"
            : `${known} pedido${known === 1 ? "" : "s"} más con este teléfono` +
              (later > 0 ? ` · ${later} posterior${later === 1 ? "" : "es"} a este` : "")}
        </span>
      </div>

      {/* EL RECHAZO EN LA PUERTA VA PRIMERO, ARRIBA DE TODO.
          Es la única regla de esta ficha que no se puede exceptuar, así que se
          lee antes que el desglose y antes que la escalera de adelanto: quien
          llama tiene que saber que esta guía no va a salir por Aliclik ANTES de
          prometerle al cliente una fecha. Ver lib/door-rejection.ts. */}
      {doorBan?.banned && (
        <Banner
          tone="crit"
          role="alert"
          title={`Aliclik cerrado para este cliente · ${doorBan.rejections} rechazos en la puerta`}
        >
          Ya tuvo el producto en la mano y lo devolvió {doorBan.rejections} veces. No se puede
          exceptuar. Despáchalo por {ROUTES_STILL_ALLOWED_LABEL}.
        </Banner>
      )}
      {doorRejections === null && (
        <p className="rounded-lg bg-wash px-4 py-2.5 text-[13px] leading-5 text-ink-700">
          No se pudo verificar si este cliente tiene rechazos en la puerta. Vuelve a abrir el
          pedido antes de crear una guía Aliclik.
        </p>
      )}

      {/* El desglose por desenlace, que es lo que la columna «Métricas» resume a
          mano. Los entregados van primero y bien visibles: son el argumento de
          quien decida saltarse la regla del §8 con justificación. */}
      {outcomes.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {outcomes.map((key) => (
            <Badge
              key={key}
              className="tabular-nums"
              tone={key === "entregado" ? "ok" : key === "anulado" || key === "devuelto" ? "crit" : "neutral"}
            >
              {PRIOR_OUTCOME_LABEL[key]}: {counts[key]}
            </Badge>
          ))}
        </div>
      )}

      <AliclikDuplicatePanel key={orderId} orderId={orderId} initialHold={brief.duplicateHold} onChanged={onDuplicateChanged} />

      {(risk.requirement !== "ninguno" || (brief.duplicateHold?.allowed && !brief.duplicateHold.conflicts.length)) && (
        <RequirementNote tone={REQUIREMENT_TONE[risk.requirement]}>
          <p className="font-semibold text-ink-900">
            {PAYMENT_REQUIREMENT_LABEL[risk.requirement]}
            {risk.antecedents > 0 && (
              <span className="font-normal text-ink-700">
                {" "}
                · {risk.antecedents} antecedente{risk.antecedents === 1 ? "" : "s"} de rechazo o
                devolución
              </span>
            )}
          </p>
          {risk.reasons.length > 0 && <p className="mt-0.5">{risk.reasons.join(" ")}</p>}
        </RequirementNote>
      )}

      {/* Un duplicado no visto termina en dos paquetes al mismo destino, y el
          flete de uno se pierde. Se listan con nombre y fecha: la decisión es
          humana, la herramienta solo se asegura de que los vea. */}
      {duplicates.length > 0 && !brief.duplicateHold?.conflicts.length && (
        <Banner
          tone="warn"
          title={`${duplicates.length} pedido${duplicates.length === 1 ? "" : "s"} abierto${duplicates.length === 1 ? "" : "s"} del mismo teléfono`}
        >
          <ul className="mt-1 space-y-0.5">
            {duplicates.slice(0, 5).map((row) => (
              <li key={row.order_id} className="tabular-nums">
                <span className="font-mono font-semibold text-ink-900">{row.order_name ?? row.order_id}</span>
                {row.order_created_at ? ` · ${fmtDate(row.order_created_at)}` : ""}
                {row.order_total != null ? ` · ${fmtMoney(row.order_total)}` : ""}
              </li>
            ))}
          </ul>
        </Banner>
      )}

      {/* El historial pedido a pedido. El desglose de arriba dice CUÁNTOS; esto
          dice cuáles, cuándo y si alguno llegó a salir — que es de donde sale la
          decisión real, y lo que antes había que ir a buscar a Shopify y a
          Aliclik por separado. */}
      {priors.length > 0 && (
        <details className="group" open={priors.length <= 4}>
          <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-ink-700 hover:text-ink-900 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <IconChevronRight aria-hidden className="size-4 text-ink-500 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
            Historial del cliente
            <span className="font-normal text-ink-500 group-open:hidden">(ver los {priors.length})</span>
          </summary>
          <ul className="-mx-4 mt-2 divide-y divide-line border-y border-line sm:-mx-5">
            {priors.slice(0, 10).map((row) => (
              <PriorOrderRow
                key={row.order_id}
                row={row}
                referenceCreatedAt={orderCreatedAt}
                currentProducts={products}
              />
            ))}
          </ul>
          {priors.length > 10 && (
            <p className="mt-1.5 text-xs text-ink-500">
              y {priors.length - 10} más, no mostrados
            </p>
          )}
        </details>
      )}

      {/* La pregunta de la llamada es «¿sale por Aliclik o va a agencia?». Sale
          de la misma matriz de tarifas que ya clasifica la cobertura, así que no
          puede contradecir lo que dice la cabecera del pedido. */}
      <p className="text-[13px] leading-5 text-ink-500">
        Cobertura COD:{" "}
        {codCouriers.length > 0 ? (
          <span className="font-medium text-ink-900">{codCouriers.join(" · ")}</span>
        ) : (
          <span>sin courier COD con tarifa para este destino; va por agencia</span>
        )}
      </p>
    </div>
  );
}

/** La escalera de adelanto del §8: en neutro, ámbar o crítico según lo que exige. */
function RequirementNote({ tone, children }: { tone: "neutral" | "warn" | "crit"; children: ReactNode }) {
  if (tone === "neutral") {
    return <div className="rounded-lg bg-wash px-4 py-3 text-[13px] leading-5 text-ink-700">{children}</div>;
  }
  return (
    <Banner tone={tone} className="text-[13px] leading-5">
      {children}
    </Banner>
  );
}

function ConfirmationDesk({
  brief,
  onDuplicateChanged,
  row,
  tasks,
  adminLink,
  timeline,
  pending,
  onAttempt,
  onFixLocation,
}: {
  brief: OrderConfirmationBrief | null;
  onDuplicateChanged: () => void;
  row: OrderMasterRow;
  tasks: OrderMasterDetail["tasks"];
  /** El pedido en el admin de SU tienda (`orderAdminLink`, MOM §38.12), o null. */
  adminLink: OrderAdminLink | null;
  timeline: TimelineEntry[];
  pending: boolean;
  onAttempt: (input: {
    result: string;
    channel: string;
    note?: string;
    nextContactOn?: string;
    dispatchOn?: string;
    coordinate?: string;
    operationId?: string;
  }) => void;
  /** Lleva a Información → Ubicación (MOM §6.2: programar pide ubicación). */
  onFixLocation: () => void;
}) {
  const [result, setResult] = useState(CONFIRMATION_RESULTS[0]!.code);
  const [channel, setChannel] = useState<string>(CONFIRMATION_CHANNELS[0].code);
  const [nextContactOn, setNextContactOn] = useState("");
  // «Programar envío» en vivo (MOM §6.2): la fecha se acuerda en la llamada.
  const [dispatchOn, setDispatchOn] = useState("");
  // Provincia COD sin coordenada: programar la pide (MOM §6.2, 02-11-2026).
  const [coordinate, setCoordinate] = useState("");
  const [note, setNote] = useState("");

  const events = useMemo(
    () => timeline.map((entry) => ({ kind: entry.kind, occurred_at: entry.occurredAt })),
    [timeline],
  );
  const days = useMemo(() => confirmationDays(events), [events]);
  const used = days.length;
  const today = limaDayKey(new Date().toISOString());
  // Si ya se llamó hoy, este intento NO abre día nuevo: el MOM cuenta el día,
  // no la llamada, y decirle al operador que gasta un cupo que no gasta lo
  // empujaría a no registrar los intentos siguientes.
  const opensNewDay = !days.includes(today);
  // Aliclik cerrado por riesgo de no entrega (MOM §8.6). Los días son los del
  // master, los mismos que mira la creación de la guía: lo que se avisa aquí
  // es lo que el servidor va a hacer.
  const routeRisk = brief
    ? aliclikRouteRisk({
        operation: classifyOperation(row),
        orderCreatedAt: row.order_created_at,
        confirmationDays: row.confirmation_day_count ?? used,
        alreadyDispatched: Boolean(row.dispatched_at),
        priors: brief.priors,
      })
    : null;
  const projected = Math.min(used + (opensNewDay ? 1 : 0), CONFIRMATION_MAX_DAYS);
  const lastAttempt = used >= CONFIRMATION_MAX_DAYS;
  const cancellationTask = tasks.find(
    (task) => task.kind === "shopify_cancellation_review" && task.status === "pending",
  );
  const reminderTask = tasks.find(
    (task) => task.kind === "confirmation_reminder" && task.status === "pending",
  );
  const followupBucket = row.confirmation_next_contact_on
    ? confirmationDueBucket(row.confirmation_next_contact_on)
    : null;

  // En Provincia COD «Confirmó el pedido» se llama y es «Confirmado · programar
  // salida» (MOM §6.2, 17-11-2026): mismo código, otra promesa.
  const operation = classifyOperation(row);
  const results = confirmationResultsFor(CONFIRMATION_RESULTS, operation);
  const selected = results.find((option) => option.code === result) ?? confirmationResult(result);
  const needsDate = Boolean(selected?.schedulesFollowup);
  // Confirmar sin ubicación sí; programar el envío no (MOM §6.2, #KP142558).
  const locationMissing = dispatchLocationMissing(row);
  const coordinateMissing = dispatchCoordinateMissing(row, operation);
  // Provincia COD: confirmar ES programar. Día desde mañana y GPS, obligatorios.
  const programs = Boolean(selected?.confirms && confirmationProgramsDispatch(operation));
  const firstDay = programs ? firstProgrammableDay(today) : today;
  const schedules = Boolean(selected?.confirms && !locationMissing && dispatchOn);
  const programIncomplete =
    programs && (!dispatchOn || dispatchOn < firstDay || (coordinateMissing && !coordinate.trim()));
  const blocked =
    pending ||
    lastAttempt ||
    (needsDate && !nextContactOn) ||
    (schedules && coordinateMissing && !coordinate.trim()) ||
    programIncomplete;

  return (
    <section className="space-y-4">
      <SectionHead
        title="Gestión de confirmación"
        badge={
          <Badge tone={lastAttempt ? "warn" : "neutral"} className="tabular-nums">
            Día {used} de {CONFIRMATION_MAX_DAYS}
          </Badge>
        }
        help="Un registro por intento. Llamada, WhatsApp y mensaje del mismo día cuentan como un solo día de gestión."
      />

      {used > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Días con gestión">
          {days.map((day) => (
            <Badge key={day} className="tabular-nums">
              {day.slice(5).split("-").reverse().join("/")}
            </Badge>
          ))}
        </div>
      )}

      {lastAttempt && (
        <Banner tone="warn" title="Último intento completado">
          <p>
            Se agotaron los {CONFIRMATION_MAX_DAYS} días de gestión. Kapta no anula automáticamente.
          </p>
          {cancellationTask && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span>
                Tarea asignada a {cancellationTask.assignedName ?? "la última persona que gestionó"}.
              </span>
              {adminLink && (
                <a
                  href={adminLink.url}
                  target="_blank"
                  rel="noreferrer"
                  className={opsButtonClass("secondary", "sm", "pointer-coarse:h-11")}
                >
                  Revisar en {adminLink.platformName}
                  <IconArrowUpRight aria-hidden className="text-ink-500" />
                </a>
              )}
            </div>
          )}
        </Banner>
      )}

      {row.macro_substage === "historico_sin_gestion" && (
        <p className="rounded-lg bg-wash px-4 py-2.5 text-[13px] leading-5 text-ink-700">
          Pedido anterior al corte operativo del 01/06/2026. Se conserva en el historial y no
          cuenta como trabajo nuevo de Sin llamar.
        </p>
      )}

      {row.confirmation_next_contact_on && (
        <Banner
          tone={followupBucket === "vencido" ? "crit" : followupBucket === "hoy" ? "warn" : "info"}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="font-semibold text-ink-900">
              {followupBucket === "vencido"
                ? "Contacto vencido"
                : followupBucket === "hoy"
                  ? "Contactar hoy"
                  : "Próximo contacto"}
            </strong>
            <span className="tabular-nums">{fmtDate(`${row.confirmation_next_contact_on}T12:00:00.000Z`)}</span>
          </div>
        </Banner>
      )}

      {/* El ciclo automático: sin fecha pactada el pedido igual vuelve a la cola.
          Se anuncia aquí para que quien abra el pedido sepa que lo trajo el
          ciclo y no un compromiso con el cliente. */}
      {!row.confirmation_next_contact_on && row.confirmation_cycle_due_on && !lastAttempt && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-wash px-4 py-2.5 text-[13px] text-ink-700">
          <strong className="font-semibold text-ink-900">
            {row.confirmation_cycle_due_on <= today
              ? "Toca hoy por ciclo automático"
              : "Vuelve a la cola por ciclo automático"}
          </strong>
          <span className="tabular-nums">
            {row.confirmation_cycle_due_on <= today
              ? "Sin fecha pactada"
              : fmtDate(`${row.confirmation_cycle_due_on}T12:00:00.000Z`)}
          </span>
        </div>
      )}

      {reminderTask?.dueAt && !lastAttempt && (
        <p className="text-[13px] text-ink-500">
          Recordatorio de confirmación: <span className="tabular-nums">{fmtDateTime(reminderTask.dueAt)}</span>.
        </p>
      )}

      {brief && <ConfirmationBrief brief={brief} orderId={row.order_id} onDuplicateChanged={onDuplicateChanged} />}

      {/* Sin <form> a propósito: un Enter suelto en la fecha no debe gastar un
          día de gestión. El intento se registra solo con el botón. */}
      <div className={cn(CARD_ZONE, "space-y-4")}>
        <h4 className="text-sm font-semibold text-ink-900">Registrar intento</h4>
        {/* MOM §8.6: lo que se le ofrece al cliente cambia ANTES de llamar.
            Dicho aquí, donde la asesora registra el intento, y no solo en el
            panel de Aliclik: para cuando llega allá ya le prometió una ruta. */}
        {routeRisk?.closed && (
          <Banner tone="crit" role="alert" title={ROUTE_RISK_TITLE}>
            <ul className="list-disc space-y-0.5 pl-4 text-[13px] leading-5">
              {routeRisk.reasons.map((reason) => (
                <li key={reason.kind}>{routeRiskReasonText(reason)}</li>
              ))}
            </ul>
            <p className="mt-2">
              Ofrécele {ROUTE_RISK_ROUTES_LABEL}. Aliclik solo sale si quien crea la guía escribe por qué.
            </p>
          </Banner>
        )}
        {routeRisk?.nightPending && (
          <p className="rounded-lg bg-wash px-4 py-2.5 text-[13px] leading-5 text-ink-700">
            Pedido hecho de madrugada: si no queda confirmado en este día de gestión, desde el segundo
            día Aliclik se cierra para este pedido y quedan {ROUTE_RISK_ROUTES_LABEL}.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={LABEL}>
            Canal
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className={cn(FIELD, "font-normal pointer-coarse:h-11")}
            >
              {CONFIRMATION_CHANNELS.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            Resultado
            <select
              value={result}
              onChange={(e) => setResult(e.target.value)}
              className={cn(FIELD, "font-normal pointer-coarse:h-11")}
            >
              {results.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {selected && <p className="-mt-1 text-[13px] leading-5 text-ink-500">{selected.hint}</p>}

        {needsDate && (
          <label className={cn(LABEL, "sm:w-56")}>
            Próximo contacto
            <input
              type="date"
              value={nextContactOn}
              min={today}
              onChange={(e) => setNextContactOn(e.target.value)}
              className={cn(FIELD, "font-normal tabular-nums pointer-coarse:h-11")}
            />
          </label>
        )}

        {selected?.confirms && (
          <div className="space-y-1">
            <label className={cn(LABEL, "sm:w-56")}>
              {programs ? "Sale el" : "Sale el (opcional)"}
              <input
                type="date"
                value={locationMissing ? "" : dispatchOn}
                min={firstDay}
                max={dispatchDateMax(today)}
                required={programs}
                disabled={locationMissing}
                aria-describedby="sale-el-ayuda"
                onChange={(e) => setDispatchOn(e.target.value)}
                className={cn(FIELD, "font-normal tabular-nums pointer-coarse:h-11 disabled:cursor-not-allowed disabled:bg-wash disabled:text-ink-500")}
              />
            </label>
            {locationMissing ? (
              <div id="sale-el-ayuda" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <p className="text-[13px] leading-5 text-warn-fg">
                  {DISPATCH_NEEDS_LOCATION_ERROR} Puedes confirmar igual: programa el envío cuando tenga dirección.
                </p>
                <OpsButton size="sm" onClick={onFixLocation} className="pointer-coarse:h-11">
                  Corregir ubicación
                </OpsButton>
              </div>
            ) : programs ? (
              <p id="sale-el-ayuda" className="text-[13px] leading-5 text-ink-500">
                Desde mañana. Ese día Kapta crea sola la guía Aliclik (8:00 a. m. a 1:00 p. m.). {SALE_HOY_HINT}
              </p>
            ) : (
              <p id="sale-el-ayuda" className="text-[13px] leading-5 text-ink-500">
                Solo si acordaron otro día para el envío. Vacío: sale apenas se genere la guía.
              </p>
            )}
            {selected?.confirms && !locationMissing && !coordinateMissing && operation === "provincia_cod" && savedCoordinate(row) && (
              <CoordinateOkLine latitude={savedCoordinate(row)!.latitude} longitude={savedCoordinate(row)!.longitude} className="pt-1" />
            )}
            {(schedules || programs) && coordinateMissing && (
              <label className={cn(LABEL, "pt-2")}>
                Ubicación (obligatoria para programar)
                <input
                  value={coordinate}
                  placeholder="Enlace de Google Maps o coordenada"
                  aria-describedby="sale-el-ubicacion"
                  onChange={(e) => setCoordinate(e.target.value)}
                  className={cn(FIELD, "font-normal pointer-coarse:h-11")}
                />
                <span id="sale-el-ubicacion" className="text-[13px] font-normal leading-5 text-warn-fg">
                  {DISPATCH_NEEDS_COORDINATE_ERROR} Se guarda en el pedido.
                </span>
              </label>
            )}
          </div>
        )}

        <label className={LABEL}>
          Qué dijo el cliente
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="Opcional"
            className={cn(TEXTAREA, "font-normal")}
          />
        </label>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <OpsButton
            variant="primary"
            disabled={blocked}
            onClick={() => {
              onAttempt({
                result,
                channel,
                note,
                nextContactOn,
                dispatchOn: selected?.confirms && !locationMissing ? dispatchOn : "",
                coordinate: (schedules || programs) && coordinateMissing ? coordinate : "",
                operationId: crypto.randomUUID(),
              });
              setNote("");
              setNextContactOn("");
              setDispatchOn("");
              setCoordinate("");
            }}
            className="pointer-coarse:h-11"
          >
            Registrar intento
          </OpsButton>
          <span className="text-[13px] text-ink-500">
            {opensNewDay
              ? `Abre el día ${projected} de ${CONFIRMATION_MAX_DAYS}.`
              : "Ya hay gestión de hoy: no consume otro día."}
          </span>
        </div>
      </div>
    </section>
  );
}

/** Lo que la zona «Anular pedido» necesita de la ficha (MOM §38.15). */
interface WooCancelInput {
  mode?: "woocommerce" | "shopify_history" | "woocommerce_return";
  orderName: string | null;
  facts: WooCancelFacts;
  onCancel: (input: { reasonCode: string; reasonText: string; requestId: string }) => Promise<boolean>;
}

export function OrderActions({
  row,
  canOverride,
  canSetStatus,
  canCancelWoo = false,
  pending,
  outputCount,
  onStatus,
  onReturn,
  onRelink,
  wooCancel = null,
}: {
  row: OrderMasterRow;
  canOverride: boolean;
  /**
   * La tarjeta «Registrar estado» solo la ven owner y admin
   * (`master.set_status`). Decisión del dueño del 15-10-2026: «solo quienes
   * tienen acceso de Admin pueden realizar esa acción» (MOM §16). El resto de
   * «Gestión manual» —comentar, devolver, corregir vínculos— sigue con
   * «Gestionar pedidos».
   */
  canSetStatus: boolean;
  /**
   * «Anular pedidos de WooCommerce» (`orders.cancel_woo`, MOM §38.15). Va
   * aparte de `canSetStatus`: el dueño se lo da a una asesora sin darle
   * «Registrar estado» (26-10-2026).
   */
  canCancelWoo?: boolean;
  pending: boolean;
  /** Cuántas salidas tiene el pedido, activas o no. Un pedido de agencia que
   *  llega a la sucursal con CERO salidas es el que hay que preguntar. */
  outputCount: number;
  onStatus: (general: string, operational: string, reason: string, agencyCourier?: string) => void;
  onReturn: (reason: string, guideCode: string) => void;
  onRelink: (guideCode: string) => void;
  /**
   * «Anular pedido» en WooCommerce (MOM §38.15). Se pinta solo con
   * `canCancelWoo`. null: el pedido no es de WooCommerce o ya está anulado.
   */
  wooCancel?: WooCancelInput | null;
}) {
  const [general, setGeneral] = useState<GeneralStatus>(
    isGeneralStatus(row.general_status) ? row.general_status : "pendiente",
  );
  const [operational, setOperational] = useState(row.operational_status);
  const [reason, setReason] = useState("");
  const [returnReason, setReturnReason] = useState("");
  const [returnGuide, setReturnGuide] = useState(row.guide_code ?? "");
  const [relinkCode, setRelinkCode] = useState("");
  const [agencyCourier, setAgencyCourier] = useState("");

  const options = operationalStatusesFor(general);
  const closed = ["entregado", "anulado", "devuelto"].includes(row.general_status);
  const changingClosed = closed && general !== row.general_status;
  // MISMA función pura que decide en el servidor. Aquí solo adelanta la pregunta
  // para no gastar un viaje de ida y vuelta; quien manda sigue siendo el servidor,
  // que rechaza el guardado si falta. Duplicar la regla en el cliente sería
  // invitarla a divergir justo donde nadie la volvería a mirar.
  const needsAgencyCourier = needsAttestedAgencyShipment({
    coverage: row.coverage,
    operational,
    shipmentCount: outputCount,
  });

  useEffect(() => {
    // Al cambiar el estado general, el operativo elegido puede dejar de aplicar.
    if (!options.some((o) => o.code === operational)) {
      setOperational(options[0]?.code ?? "");
    }
  }, [general, options, operational]);

  return (
    <section className="space-y-5">
      <SectionHead
        title="Gestión manual"
        help={
          canSetStatus
            ? "Registra el resultado operativo o deja una nota. Las correcciones excepcionales están separadas al final."
            : "Deja una nota. Las correcciones excepcionales están separadas al final."
        }
      />
      {/* Sin el permiso, una línea donde estaba la tarjeta: sin ella, quien la
          usaba a diario la buscaría sin saber que ahora es de un admin. */}
      {!canSetStatus && (
        <p className="flex items-center gap-2 text-[13px] leading-5 text-ink-600">
          <IconLock aria-hidden className="size-4 shrink-0 text-ink-500" />
          {SET_STATUS_ADMIN_NOTE}
        </p>
      )}
      {canSetStatus && (
        <div className={cn(CARD_ZONE, "space-y-3")}>
          <h4 className="text-sm font-semibold text-ink-900">Registrar estado</h4>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={LABEL}>
              Estado
              <select
                value={general}
                onChange={(e) => setGeneral(e.target.value as GeneralStatus)}
                className={cn(FIELD, "font-normal pointer-coarse:h-11")}
              >
                {GENERAL_STATUSES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={LABEL}>
              Detalle
              <select
                value={operational}
                onChange={(e) => setOperational(e.target.value)}
                className={cn(FIELD, "font-normal pointer-coarse:h-11")}
              >
                {options.map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {changingClosed && (
            <Banner tone="warn">
              Este pedido ya está {generalLabel(row.general_status).toLowerCase()}. Cambiarlo exige un
              motivo y queda registrado en el historial
              {!canOverride && "; tu rol no lo permite"}.
            </Banner>
          )}
          {/* UN PEDIDO DE AGENCIA NO PUEDE HABER LLEGADO SIN HABER SALIDO.
              Medido el 09-09-2026: los pedidos de agencia cuyo estado viene del
              rastreo de Shalom tienen salida el 100% de las veces (107 de 107); los
              marcados a mano fallan el 18,5% (42 de 227). Son 43 pedidos y S/6.140
              desde agosto invisibles para todo indicador de envío, y ocho seguían
              en la agencia sin aviso de vencimiento, el más viejo de 62 días.
              Se pregunta AQUÍ y no en un formulario aparte porque el formulario
              aparte ya existe —la salida manual admite Olva— y no se usó ni una vez
              en 40 días contra 866 salidas de Shalom. */}
          {needsAgencyCourier && (
            <Banner tone="warn" title="¿Por qué agencia se envió?">
              <p>
                Este pedido no tiene ninguna salida registrada. Queda como salida con tu firma, y sin
                ella el pedido no aparece en los indicadores de envío ni en el aviso de vencimiento en
                agencia.
              </p>
              <select
                value={agencyCourier}
                onChange={(e) => setAgencyCourier(e.target.value)}
                aria-label="Agencia por la que se envió"
                className={cn(FIELD_BOX, "mt-2 h-9 w-auto px-3 pointer-coarse:h-11")}
              >
                <option value="">Elige la agencia…</option>
                {AGENCY_COURIER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Banner>
          )}
          <label className={LABEL}>
            {changingClosed ? "Motivo (obligatorio)" : "Motivo u observación"}
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={changingClosed ? "Por qué se corrige un pedido cerrado" : "Opcional"}
              className={cn(FIELD, "font-normal pointer-coarse:h-11")}
            />
          </label>
          <div className="pt-1">
            <OpsButton
              variant="primary"
              disabled={
                pending ||
                (changingClosed && (!canOverride || !reason.trim())) ||
                (needsAgencyCourier && !agencyCourier)
              }
              onClick={() => onStatus(general, operational, reason, agencyCourier || undefined)}
              className="pointer-coarse:h-11"
            >
              Guardar estado
            </OpsButton>
          </div>
        </div>
      )}
      {canCancelWoo && wooCancel && (
        <WooCancelZone
          mode={wooCancel.mode}
          orderName={wooCancel.orderName}
          facts={wooCancel.facts}
          pending={pending}
          onCancel={wooCancel.onCancel}
        />
      )}

      {/* La última franja de la tarjeta, de borde a borde y hasta el pie: es lo
          excepcional, así que espera plegado bajo lo de todos los días. */}
      <details className="group -mx-4 -mb-4 border-t border-line sm:-mx-5 sm:-mb-5">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-b-lg px-4 text-sm font-semibold text-ink-900 transition-colors hover:bg-wash group-open:rounded-none sm:px-5 [&::-webkit-details-marker]:hidden">
          Devoluciones y correcciones avanzadas
          <IconChevronDown aria-hidden className="size-4 text-ink-500 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="space-y-5 border-t border-line px-4 pb-4 pt-4 sm:px-5 sm:pb-5">
          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-ink-900">Registrar devolución</h4>
            <p className="text-[13px] leading-5 text-ink-500">
              Solo se marca como devuelto si consta el despacho y la guía; si no, queda como retorno en
              curso.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                value={returnGuide}
                onChange={(e) => setReturnGuide(e.target.value)}
                aria-label="Guía de la devolución"
                placeholder="Guía"
                className={cn(FIELD_BOX, "h-9 w-40 px-3 font-mono text-[13px] pointer-coarse:h-11")}
              />
              <input
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                aria-label="Motivo de la devolución"
                placeholder="Motivo de la devolución"
                className={cn(FIELD_BOX, "h-9 min-w-44 flex-1 px-3 pointer-coarse:h-11")}
              />
              <OpsButton
                variant="danger"
                disabled={pending || !returnReason.trim()}
                onClick={() => onReturn(returnReason, returnGuide)}
                className="pointer-coarse:h-11"
              >
                Registrar
              </OpsButton>
            </div>
          </div>

          <div className="space-y-2 border-t border-line pt-5">
            <h4 className="text-sm font-semibold text-ink-900">Corregir vínculo de guía</h4>
            {/* Qué hace, dicho antes de pulsar. Es la única vía para mover una
                guía que se enganchó al pedido equivocado —pasa cuando un cliente
                tiene dos pedidos y el emparejador solo tuvo el teléfono— y sin
                decirlo se lee como «vincular una guía suelta», que es lo que ya
                hace la tarjeta de Aliclik de arriba. */}
            <p className="text-[13px] leading-5 text-ink-500">
              <strong className="font-semibold text-ink-700">Mueve</strong> la guía a este pedido, aunque
              esté en otro: se la quita al anterior, renumera la salida y deja constancia en los dos
              historiales. Es la corrección para una guía enganchada al pedido equivocado.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={relinkCode}
                onChange={(e) => setRelinkCode(e.target.value)}
                aria-label="Código de guía a vincular a este pedido"
                placeholder="Código de guía a vincular a este pedido"
                className={cn(FIELD, "flex-1 font-mono text-[13px] pointer-coarse:h-11")}
              />
              <OpsButton
                disabled={pending || !relinkCode.trim()}
                onClick={() => {
                  onRelink(relinkCode);
                  setRelinkCode("");
                }}
                className="pointer-coarse:h-11"
              >
                Vincular
              </OpsButton>
            </div>
          </div>
        </div>
      </details>
    </section>
  );
}

/**
 * Descartar la recuperación de provincia. Es la única puerta que MATA la venta
 * a mano en Reproprovincia; por eso pide motivo y no se esconde detrás de un
 * icono. Las otras salidas —Swayp, reprogramar Aliclik— viven en Rutas.
 */
function DescartarRecuperacion({
  pending,
  onDiscard,
}: {
  pending: boolean;
  onDiscard: (motivo: string) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState("");
  if (!abierto) {
    return (
      <div className="mt-3 flex justify-end">
        <OpsButton variant="ghost" size="sm" onClick={() => setAbierto(true)} className="pointer-coarse:h-11">
          No hay reenvío posible · descartar la recuperación
        </OpsButton>
      </div>
    );
  }
  return (
    <div className="mt-3 space-y-3 rounded-lg bg-crit-wash p-4">
      <div>
        <p className="text-sm font-semibold text-crit-fg">Descartar la recuperación</p>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-700">
          El pedido pasa a cierre con este motivo escrito. No se toca la guía de Aliclik ni el inventario.
        </p>
      </div>
      <input
        value={motivo}
        onChange={(e) => setMotivo(e.target.value)}
        aria-label="Motivo del descarte"
        placeholder="Motivo (obligatorio): p. ej. la clienta ya no quiere el producto"
        className={cn(FIELD, "pointer-coarse:h-11")}
      />
      <div className="flex gap-2">
        <OpsButton
          variant="danger"
          size="sm"
          disabled={pending || motivo.trim().length < 8}
          onClick={() => onDiscard(motivo)}
          className="pointer-coarse:h-11"
        >
          Descartar
        </OpsButton>
        <OpsButton
          variant="ghost"
          size="sm"
          onClick={() => {
            setAbierto(false);
            setMotivo("");
          }}
          className="pointer-coarse:h-11"
        >
          Cancelar
        </OpsButton>
      </div>
    </div>
  );
}

const GF_TONE: Record<string, BadgeTone> = {
  slate: "neutral",
  sky: "info",
  emerald: "ok",
  amber: "warn",
  red: "crit",
};

/**
 * Una línea bajo la salida de Grupo GF (MOM §29.13): «Lo lleva Roy · desde
 * 22/09 10:32 · caja del 22/09 · parada pendiente», y al reportar la parada
 * «Entregado por Roy · 14:32 · Yape S/ 89» con la foto y el comprobante. Lo que
 * antes solo se leía en «Actividad», como texto, o no se leía.
 */
function GfDeliveryLine({ delivery }: { delivery: GfDelivery }) {
  const s = gfDeliverySummary(delivery);
  if (!s) return null;
  const photo = delivery.stop?.photoPath;
  const voucher = delivery.stop?.voucherPath;
  const proof = "grid size-7 place-items-center rounded-md text-ink-500 transition-colors hover:bg-wash hover:text-ink-900 pointer-coarse:size-11";
  return (
    <div className="mt-1.5 flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-5">
      <Badge tone={GF_TONE[s.tone] ?? "neutral"}>{s.label}</Badge>
      {s.detail && <span className="tabular-nums text-ink-700">{s.detail}</span>}
      {/* Cada respaldo abre en grande en otra pestaña (GET /api/reparto/foto). */}
      {photo && (
        <a href={`/api/reparto/foto?path=${encodeURIComponent(photo)}`} target="_blank" rel="noreferrer" title="Ver la foto de la entrega" aria-label="Ver la foto de la entrega" className={proof}>
          <IconCamera aria-hidden className="size-4" />
        </a>
      )}
      {voucher && (
        <a href={`/api/reparto/foto?path=${encodeURIComponent(voucher)}`} target="_blank" rel="noreferrer" title="Ver el comprobante de pago" aria-label="Ver el comprobante de pago" className={proof}>
          <IconReceipt aria-hidden className="size-4" />
        </a>
      )}
    </div>
  );
}

const RETURN_MANIFEST_LINE_TONE: Record<ReturnManifestDrawerEntry["outcome"], BadgeTone> = {
  received: "ok",
  missing: "crit",
  held: "warn",
  info: "neutral",
};

/**
 * El historial de manifiestos de devolución de una salida (0307): «Recibida en
 * Devolución · Alexis · 04/11», «Faltó en…» (y «apareció el 06/11» si llegó
 * después) o «Incidencia en…». Enlaza al manifiesto; abrirlo pide el permiso
 * de Almacén.
 */
function ReturnManifestHistory({ entries }: { entries: ReturnManifestDrawerEntry[] }) {
  if (!entries.length) return null;
  return (
    <ul className="mt-1.5 space-y-1 text-[13px] leading-5" aria-label="Manifiestos de devolución">
      {entries.map((e) => (
        <li key={e.lineId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone={RETURN_MANIFEST_LINE_TONE[e.outcome]} wrap>{e.text}</Badge>
          {e.appeared && <Badge tone="ok">{e.appeared}</Badge>}
          <span className="tabular-nums text-ink-500">{fmtDateTime(e.at)}</span>
          <Link href={returnManifestPath(e.manifestId)} className="text-xs font-medium text-brand-700 hover:underline">Ver manifiesto</Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * El tracking de Olva de una salida: se enseña con enlace al seguimiento
 * público, y se registra o corrige en línea. Sin él el cron no tiene qué
 * preguntar, y por eso el hueco se pinta como una invitación y no como un
 * silencio: «Registrar tracking».
 */
function OlvaTrackingField({
  shipmentId,
  current,
  rawStatus,
  onDone,
}: {
  shipmentId: string;
  current: string | null;
  rawStatus: string | null;
  onDone: (notice: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (busy) return <span className="text-[13px] text-ink-500">Guardando tracking…</span>;

  if (!editing) {
    return (
      <>
        {current ? (
          <a
            href={OLVA_TRACKING_URL}
            target="_blank"
            rel="noreferrer"
            title="Abre el seguimiento de Olva; pega ahí el número"
            className="inline-flex items-center gap-1 rounded bg-wash px-1.5 py-0.5 font-mono text-xs font-semibold text-ink-900 ring-1 ring-inset ring-line transition-colors hover:ring-line-strong"
          >
            Olva {current}
            <IconArrowUpRight aria-hidden className="size-3 text-ink-500" />
          </a>
        ) : null}
        {current && rawStatus && (
          <span className="text-[13px] text-ink-500" title="Último estado que dijo Olva">
            {rawStatus.toLowerCase()}
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            setError(null);
            setValue(current ?? "");
            setEditing(true);
          }}
          className="inline-flex items-center text-[13px] font-medium text-brand-700 underline-offset-2 hover:underline pointer-coarse:min-h-11"
        >
          {current ? "Corregir tracking" : "Registrar tracking Olva"}
        </button>
        {error && <span role="alert" className="w-full text-[13px] text-crit-fg">{error}</span>}
      </>
    );
  }

  return (
    <form
      className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-wash p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        const res = await setOlvaTracking(shipmentId, { tracking: value });
        setBusy(false);
        if (res.error) {
          setError(res.error);
          return;
        }
        setEditing(false);
        setError(null);
        onDone(res.notice ?? "Tracking registrado.");
      }}
    >
      <input
        type="text"
        inputMode="numeric"
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label="Tracking de Olva"
        placeholder="2552504-26"
        className={cn(FIELD_BOX, "h-8 w-40 px-3 font-mono text-[13px] tabular-nums pointer-coarse:h-11")}
      />
      <OpsButton type="submit" variant="primary" size="sm" disabled={!value.trim()} className="pointer-coarse:h-11">
        Guardar
      </OpsButton>
      <OpsButton
        variant="ghost"
        size="sm"
        onClick={() => {
          setEditing(false);
          setError(null);
        }}
        className="pointer-coarse:h-11"
      >
        Cancelar
      </OpsButton>
      <span className="w-full text-xs text-ink-500">
        Como lo trae el correo de Olva («26-2552504») o su página («2552504 - 26»).
      </span>
      {error && <span role="alert" className="w-full text-[13px] text-crit-fg">{error}</span>}
    </form>
  );
}

/**
 * «Comentario» (owner, 10-11-2026): su propia tarjeta en Operar, debajo de
 * «Salidas y guías» y encima de «Gestión manual», para que no se confunda con
 * «Registrar estado». Es la gestión del equipo con su constancia (MOM §43):
 * texto, tipo y hasta 4 fotos (pegar con Ctrl+V, arrastrar o elegir).
 */
export function OrderCommentCard({
  pending,
  onComment,
}: {
  pending: boolean;
  /** Registra el comentario con sus fotos de constancia; true si quedó. */
  onComment: (text: string, type: string, photos: File[]) => Promise<boolean>;
}) {
  const [comment, setComment] = useState("");
  const [commentType, setCommentType] = useState("");
  const [commentPhotos, setCommentPhotos] = useState<File[]>([]);
  const [commentDragOver, setCommentDragOver] = useState(false);
  const [commentSaving, setCommentSaving] = useState(false);
  // Pegar y soltar se escuchan en la tarjeta entera
  // (components/order-comment-photos.tsx).
  return (
      <div
        className={cn(
          "space-y-3 rounded-lg transition-colors",
          commentDragOver && "bg-brand-50 ring-2 ring-inset ring-brand-500",
        )}
        onPaste={(e) => {
          const images = commentPastedImages(e);
          if (!images.length) return;
          e.preventDefault();
          setCommentPhotos((current) => addCommentPhotos(current, images).files);
        }}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          setCommentDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setCommentDragOver(false);
        }}
        onDrop={(e) => {
          const images = imageFilesFrom(e.dataTransfer.files);
          setCommentDragOver(false);
          if (!images.length) return;
          e.preventDefault();
          setCommentPhotos((current) => addCommentPhotos(current, images).files);
        }}
      >
        <SectionHead
          title="Comentario"
          help="Lo que hiciste con la clienta o el pedido, con la captura como constancia. Queda en Actividad con tu nombre. No cambia el estado."
        />
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          aria-label="Comentario"
          placeholder="Lo llamé y no contestó, le dejé WhatsApp pidiendo la diferencia…"
          className={TEXTAREA}
        />
        <CommentPhotoPicker files={commentPhotos} onChange={setCommentPhotos} disabled={commentSaving} />
        <div className="flex flex-wrap gap-2">
          <input
            value={commentType}
            onChange={(e) => setCommentType(e.target.value)}
            aria-label="Tipo de comentario"
            placeholder="Tipo (opcional)"
            list="order-comment-types"
            className={cn(FIELD_BOX, "h-9 w-52 px-3 pointer-coarse:h-11")}
          />
          <datalist id="order-comment-types">
            {ORDER_COMMENT_TYPE_SUGGESTIONS.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <OpsButton
            disabled={pending || commentSaving || !comment.trim()}
            onClick={async () => {
              setCommentSaving(true);
              try {
                const saved = await onComment(comment, commentType, commentPhotos);
                if (saved) {
                  setComment("");
                  setCommentType("");
                  setCommentPhotos([]);
                }
              } finally {
                setCommentSaving(false);
              }
            }}
            className="pointer-coarse:h-11"
          >
            {commentSaving && commentPhotos.length ? "Subiendo fotos…" : "Añadir comentario"}
          </OpsButton>
        </div>
      </div>
  );
}

/**
 * La guía GF viva no coincide con el pedido de hoy (owner, 03-12-2026, #KP210502: GF cobraba S/ 149 de un pedido de
 * S/ 350). Kapta no corrige una guía ya creada: el aviso dice qué difiere y qué hacer. No se quita con «x»: se va
 * cuando la guía y el pedido coinciden.
 */
function GfGuideMismatchBanner({ mismatch }: { mismatch: GfGuideMismatch }) {
  const pen = (n: number) => formatCurrency(n);
  const amount = mismatch.sentCollect !== mismatch.nowCollect;
  return (
    <Banner tone="warn" role="alert" className="items-start">
      <div className="space-y-1">
        <p className="font-semibold">
          {amount
            ? `GF Courier cobrará ${pen(mismatch.sentCollect)}, pero hoy hay que cobrar ${pen(mismatch.nowCollect)}.`
            : "A la guía de GF Courier le faltan productos del pedido."}
        </p>
        {mismatch.missing.length > 0 && (
          <p>
            {amount ? "Además, la guía no lleva: " : "No lleva: "}
            {mismatch.missing.map((m) => `${m.title ?? m.sku} ×${m.quantity}`).join(", ")}.
          </p>
        )}
        <p>
          La guía se creó antes de que la tienda terminara de cambiar el pedido. Mientras la caja siga en el almacén de
          GF, administración de GF puede editarla (monto y productos); si ya salió, avísale al motorizado.
        </p>
      </div>
    </Banner>
  );
}