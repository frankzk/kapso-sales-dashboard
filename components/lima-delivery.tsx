"use client";

// «Entrega Lima» (MOM §17.1.1, DESIGN.md › Consolidado › Entrega Lima): qué
// pasó con los pedidos de Lima despachados. Un panel lateral con el periodo en
// chips, las dos tasas, el desglose por resultado y el mes a mes; lo abren la
// celda «Entrega Lima total» del Consolidado y el marcador de la cabecera de
// Repro Lima. Solo lee (`/api/dashboard/entrega-lima`).

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/components/ui";
import { Banner, ChoiceChip, OpsButton, SidePanel, Skeleton } from "@/components/ops-ui";
import { Figure, FIGURE_FRAME, pctText } from "@/components/figures";
import { IconChevronRight } from "@/components/icons";
import { LIMA_OUTCOME_SHADE } from "@/components/palette";
import {
  LIMA_DELIVERED_BY,
  LIMA_DELIVERED_BY_LABEL,
  LIMA_DELIVERY_CHIPS,
  LIMA_DELIVERY_MONTHS,
  LIMA_DELIVERY_OLDER_CHIPS,
  LIMA_DELIVERY_OUTCOMES,
  LIMA_DELIVERY_OUTCOME_LABEL,
  limaDeliveryListHref,
  type LimaDeliveryOutcome,
  type LimaDeliveryPeriodKey,
  type LimaDeliveryPeriodSummary,
  type LimaDeliverySummary,
} from "@/lib/lima-delivery";

/** La cola del Master con las entregas que reportó el motorizado y esperan su cierre. */
const VALIDATION_QUEUE_HREF = "/dashboard/pedidos?view=por_cerrar&substage=validacion_cierre_pendiente";

/** Cuántas subetapas se nombran por resultado; el resto va en «Otras subetapas». */
const STAGE_ROWS = 5;

/** Los resultados con trabajo por hacer: su cifra abre el listado en el Master (owner, 04-12-2026). */
const LISTED_OUTCOMES: readonly LimaDeliveryOutcome[] = ["en_proceso", "devuelto"];

/** Por qué una ventana no lleva «Entrega en ruta» (`LIMA_ROUTE_SIGNAL_SINCE`). */
const ROUTE_UNKNOWN = "Antes del 5 de octubre de 2026 Kapta no registraba con quién salía cada caja.";

/** Una ventana que cruza ese día (octubre de 2026): la tasa es un piso (`routePartial`). */
const ROUTE_PARTIAL = "Solo descuenta los anulados despachados desde el 5 de octubre de 2026: de antes no hay registro de salidas.";

const count = (value: number) => value.toLocaleString("es-PE");
const rate = (value: number | null) => (value == null ? "Sin datos" : pctText(value));
const share = (part: number, whole: number) => (whole > 0 ? pctText(part / whole) : "—");
const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function generatedLabel(iso: string): string {
  return new Intl.DateTimeFormat("es-PE", {
    timeZone: "America/Lima",
    day: "numeric",
    month: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

// ---------------------------------------------------------------------------
// La lectura
// ---------------------------------------------------------------------------

export type LimaDeliveryState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: LimaDeliverySummary };

/** Pide el resumen una vez; `reload` lo vuelve a pedir tras un fallo. */
export function useLimaDelivery(): { state: LimaDeliveryState; reload: () => void } {
  const [state, setState] = useState<LimaDeliveryState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/dashboard/entrega-lima", { signal: abort.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as LimaDeliverySummary;
        if (!Array.isArray(data?.periods)) throw new Error("respuesta");
        setState({ status: "ready", data });
      })
      .catch(() => {
        if (!abort.signal.aborted) setState({ status: "error" });
      });
    return () => abort.abort();
  }, [attempt]);
  const reload = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  return { state, reload };
}

// ---------------------------------------------------------------------------
// La barra de reparto
// ---------------------------------------------------------------------------

/**
 * Un total partido en sus cuatro resultados: barra fina sin texto (las cifras
 * van al lado, en la lista o en la fila de la tabla), 2 px de blanco entre
 * tramos y un tramo en cero no se dibuja. Su nombre accesible dice cada parte.
 */
function OutcomeBar({ period, dense = false, className }: { period: LimaDeliveryPeriodSummary; /** 4 px, para la fila de una tabla. */ dense?: boolean; className?: string }) {
  const parts = LIMA_DELIVERY_OUTCOMES.filter((key) => period.outcomes[key] > 0);
  const label = period.dispatched
    ? LIMA_DELIVERY_OUTCOMES.map(
        (key) => `${LIMA_DELIVERY_OUTCOME_LABEL[key]} ${share(period.outcomes[key], period.dispatched)}`,
      ).join(", ")
    : "Sin pedidos que salieran";
  return (
    <span role="img" aria-label={label} className={cn("flex gap-0.5 overflow-hidden rounded-full", dense ? "h-1" : "h-2", parts.length === 0 && "bg-line", className)}>
      {parts.map((key) => (
        <span
          key={key}
          title={`${LIMA_DELIVERY_OUTCOME_LABEL[key]}: ${count(period.outcomes[key])} · ${share(period.outcomes[key], period.dispatched)}`}
          className="min-w-[3px]"
          style={{ flex: `${period.outcomes[key]} 1 0%`, backgroundColor: LIMA_OUTCOME_SHADE[key] }}
        />
      ))}
    </span>
  );
}

function Swatch({ outcome }: { outcome: LimaDeliveryOutcome }) {
  // `inline-block`: un `span` suelto no toma ancho ni alto fuera de una caja flexible.
  return <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: LIMA_OUTCOME_SHADE[outcome] }} />;
}

/** Un enlace que lleva a un listado del Master: el texto y un chevrón, en el azul de los enlaces. */
function ListLink({ href, title, className, children }: { href: string; title?: string; className?: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      prefetch={false}
      title={title}
      className={cn(
        "inline-flex items-center gap-0.5 whitespace-nowrap rounded-sm font-medium text-brand-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 pointer-coarse:min-h-11",
        className,
      )}
    >
      {children}
      <IconChevronRight aria-hidden className="size-3.5" />
    </Link>
  );
}

// ---------------------------------------------------------------------------
// El panel
// ---------------------------------------------------------------------------

const TH = "whitespace-nowrap px-3 py-2 text-xs font-semibold text-ink-600";
const TD = "px-3 text-right tabular-nums";
const SECTION_TITLE = "text-sm font-semibold leading-5 text-ink-900";
const SECTION_HELP = "mt-0.5 text-pretty text-[13px] leading-5 text-ink-500";

/** Las filas de detalle de un resultado: quién dice que se entregó, o dónde está en el Master. */
function detailRows(period: LimaDeliveryPeriodSummary, outcome: LimaDeliveryOutcome): Array<{ id: string; label: string; orders: number; href?: string }> {
  if (outcome === "entregado") {
    return LIMA_DELIVERED_BY.filter((by) => period.deliveredBy[by] > 0).map((by) => ({
      id: by,
      label: LIMA_DELIVERED_BY_LABEL[by],
      orders: period.deliveredBy[by],
      href: by === "motorizado" ? VALIDATION_QUEUE_HREF : undefined,
    }));
  }
  const stages = period.stages[outcome];
  const named = stages.slice(0, STAGE_ROWS).map((stage) => ({
    id: `${stage.stage}|${stage.substage}`,
    label: stage.label,
    orders: stage.orders,
  }));
  const rest = stages.slice(STAGE_ROWS).reduce((sum, stage) => sum + stage.orders, 0);
  return rest > 0 ? [...named, { id: "otras", label: "Otras subetapas", orders: rest }] : named;
}

function Breakdown({ period, lists }: { period: LimaDeliveryPeriodSummary; lists: boolean }) {
  const neverLeft = period.cancelledNeverLeft;
  return (
    <section aria-labelledby="lima-desglose">
      <h3 id="lima-desglose" className={SECTION_TITLE}>
        Qué pasó con lo despachado
      </h3>
      <p className={SECTION_HELP}>
        Cada pedido cuenta una vez, con su resultado de hoy. Debajo de cada resultado, quién dice que se entregó o en qué subetapa
        del Master está.
      </p>
      <OutcomeBar period={period} className="mt-3" />
      <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-line">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="shadow-[inset_0_-1px_0_var(--color-line)]">
            <tr>
              <th scope="col" className={TH}>Resultado</th>
              <th scope="col" className={cn(TH, "text-right")}>Pedidos</th>
              <th scope="col" className={cn(TH, "w-28 text-right")}>De lo despachado</th>
            </tr>
          </thead>
          {LIMA_DELIVERY_OUTCOMES.map((outcome) => {
            const total = period.outcomes[outcome];
            return (
              <tbody key={outcome} className="border-t border-line first-of-type:border-0">
                <tr>
                  <th scope="row" className="px-3 pb-1 pt-3 font-medium text-ink-900">
                    {/* El nombre y su enlace van en un mismo renglón de texto: si no caben, baja el enlace, no el cuadro. */}
                    <span className="flex items-start gap-2">
                      {/* El cuadro, centrado en el primer renglón (20 px). */}
                      <span className="flex h-5 shrink-0 items-center">
                        <Swatch outcome={outcome} />
                      </span>
                      <span className="min-w-0">
                        {LIMA_DELIVERY_OUTCOME_LABEL[outcome]}
                        {lists && total > 0 && LISTED_OUTCOMES.includes(outcome) && (
                          <ListLink href={limaDeliveryListHref(period, outcome)} className="ml-2.5 text-[13px]">
                            Ver listado
                          </ListLink>
                        )}
                      </span>
                    </span>
                  </th>
                  <td className={cn(TD, "pb-1 pt-3 font-semibold text-ink-900")}>{count(total)}</td>
                  <td className={cn(TD, "pb-1 pt-3 text-ink-700")}>{share(total, period.dispatched)}</td>
                </tr>
                {/* De los anulados, cuántos ni llegaron a salir: lo que «Entrega en ruta» saca del denominador. */}
                {outcome === "anulado" && neverLeft != null && total > 0 && (
                  <tr className="text-[13px] leading-5">
                    <td colSpan={3} className="pb-1 pl-[30px] pr-3 text-ink-900">
                      <span className="font-medium tabular-nums">{count(neverLeft)}</span>{" "}
                      {neverLeft === 1 ? "nunca salió del almacén" : "nunca salieron del almacén"}
                      {period.routePartial ? (
                        // Octubre de 2026: de los despachados antes del 5 no se sabe, y no se dice que salieron.
                        ", contando desde el 5 de octubre: de antes no hay registro de salidas"
                      ) : (
                        <>
                          {" "}·{" "}
                          <span className="font-medium tabular-nums">{count(total - neverLeft)}</span>{" "}
                          {total - neverLeft === 1 ? "salió a ruta y no se entregó" : "salieron a ruta y no se entregaron"}
                        </>
                      )}
                    </td>
                  </tr>
                )}
                {detailRows(period, outcome).map((row) => (
                  <tr key={row.id} className="text-[13px] leading-5">
                    <th scope="row" className="py-[3px] pl-[30px] pr-3 font-normal text-ink-600">
                      {row.label}
                      {row.href && (
                        <ListLink href={row.href} className="ml-2">
                          Abrir la cola
                        </ListLink>
                      )}
                    </th>
                    <td className={cn(TD, "py-[3px] align-top text-ink-700")}>{count(row.orders)}</td>
                    <td className={cn(TD, "py-[3px] align-top text-ink-500")}>{share(row.orders, period.dispatched)}</td>
                  </tr>
                ))}
                {/* El aire de abajo va en una fila: un `tbody` no lleva relleno. */}
                <tr aria-hidden>
                  <td colSpan={3} className="h-2.5 p-0" />
                </tr>
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}

function Months({ periods, lists }: { periods: LimaDeliveryPeriodSummary[]; lists: boolean }) {
  const months = LIMA_DELIVERY_MONTHS.map((key) => periods.find((p) => p.key === key)).filter(
    (p): p is LimaDeliveryPeriodSummary => Boolean(p),
  );
  return (
    <section aria-labelledby="lima-meses">
      <h3 id="lima-meses" className={SECTION_TITLE}>
        Mes a mes
      </h3>
      <p className={SECTION_HELP}>
        Los tres últimos meses cerrados y el mes en curso. «Completada» no cuenta lo que sigue en proceso: por eso sirve para leer
        un mes a medias contra uno cerrado.{lists && " Las cifras en azul abren ese listado en el Master."}
      </p>
      <div className="mt-3 overflow-x-auto rounded-lg ring-1 ring-line">
        {/* Las dos tasas van primero: en el teléfono quedan a la vista sin desplazar la tabla. */}
        <table className={cn("w-full border-collapse text-left text-sm", lists ? "min-w-[860px]" : "min-w-[760px]")}>
          <thead className="shadow-[inset_0_-1px_0_var(--color-line)]">
            <tr>
              <th scope="col" className={cn(TH, "w-[168px]")}>Mes</th>
              <th scope="col" className={cn(TH, "text-right")}>Entrega</th>
              {lists && (
                <th scope="col" className={cn(TH, "text-right")} title="Entregados sobre lo despachado sin los anulados que nunca salieron del almacén.">
                  En ruta
                </th>
              )}
              <th scope="col" className={cn(TH, "text-right")}>Completada</th>
              <th scope="col" className={cn(TH, "text-right")}>Despachados</th>
              {LIMA_DELIVERY_OUTCOMES.map((outcome) => (
                <th key={outcome} scope="col" className={cn(TH, "text-right")}>
                  <span className="inline-flex items-center gap-1.5">
                    <Swatch outcome={outcome} />
                    {outcome === "anulado" ? "Anulados" : LIMA_DELIVERY_OUTCOME_LABEL[outcome]}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((period) => (
              <tr key={period.key} className="border-t border-line first:border-0">
                <th scope="row" className="px-3 py-2.5 font-medium text-ink-900">
                  <span className="block whitespace-nowrap">
                    {capitalized(period.monthName ?? period.label)}
                    {period.open && <span className="ml-1.5 text-xs font-normal text-ink-500">en curso</span>}
                  </span>
                  <OutcomeBar period={period} dense className="mt-1.5" />
                </th>
                <td className={cn(TD, "py-2.5 font-semibold text-ink-900")}>{rate(period.deliveryRate)}</td>
                {lists && (
                  <td
                    className={cn(TD, "py-2.5 font-semibold", period.routeRate == null ? "text-ink-300" : "text-ink-900")}
                    title={period.cancelledNeverLeft == null ? ROUTE_UNKNOWN : period.routePartial ? ROUTE_PARTIAL : undefined}
                  >
                    {period.routeRate == null ? "—" : rate(period.routeRate)}
                    {period.cancelledNeverLeft == null && <span className="sr-only"> Sin datos. {ROUTE_UNKNOWN}</span>}
                    {period.routePartial && <span className="sr-only"> {ROUTE_PARTIAL}</span>}
                  </td>
                )}
                <td className={cn(TD, "py-2.5 font-semibold text-ink-900")}>{rate(period.completedRate)}</td>
                <td className={cn(TD, "py-2.5 text-ink-700")}>{count(period.dispatched)}</td>
                {LIMA_DELIVERY_OUTCOMES.map((outcome) => {
                  const n = period.outcomes[outcome];
                  const listed = lists && LISTED_OUTCOMES.includes(outcome);
                  return (
                    // En una columna con enlaces, la cifra sin enlace deja el hueco del chevrón: los dígitos siguen alineados.
                    <td key={outcome} className={cn(TD, "py-2.5 text-ink-700", listed && n === 0 && "pr-6")}>
                      {listed && n > 0 ? (
                        <ListLink
                          href={limaDeliveryListHref(period, outcome)}
                          title={`Abrir en el Master: ${LIMA_DELIVERY_OUTCOME_LABEL[outcome].toLocaleLowerCase("es-PE")} de ${period.monthName ?? period.label}`}
                          className="-mr-1 justify-end"
                        >
                          {count(n)}
                        </ListLink>
                      ) : (
                        count(n)
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PanelBody({ data, initial }: { data: LimaDeliverySummary; initial: LimaDeliveryPeriodKey }) {
  const [key, setKey] = useState<LimaDeliveryPeriodKey>(initial);
  const byKey = (k: LimaDeliveryPeriodKey) => data.periods.find((p) => p.key === k);
  const period = byKey(key) ?? data.periods[0];
  if (!period) return null;
  const closed = period.outcomes.entregado + period.outcomes.anulado;
  const chip = (k: LimaDeliveryPeriodKey) => {
    const p = byKey(k);
    return p ? <ChoiceChip key={k} label={p.chip} active={k === period.key} onClick={() => setKey(k)} title={p.range} /> : null;
  };
  return (
    <div className="flex flex-col gap-6">
      <div>
        <div role="group" aria-label="Periodo" className="flex flex-wrap items-center gap-1.5">
          {LIMA_DELIVERY_CHIPS.map(chip)}
          <span aria-hidden className="mx-1 hidden h-5 w-px bg-line-strong sm:block" />
          {LIMA_DELIVERY_OLDER_CHIPS.map(chip)}
        </div>
        <p className="mt-2 text-[13px] leading-5 text-ink-500" aria-live="polite">
          <span className="font-medium text-ink-700">{period.label}</span>
          {" · "}
          {period.range}
          {period.open && " · con hoy dentro: parte de lo despachado sigue en reparto"}
        </p>
        <dl className={cn(FIGURE_FRAME, "mt-3 shadow-none", data.lists ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-1 sm:grid-cols-3")}>
          <Figure
            label="Entrega"
            value={<span className={period.deliveryRate == null ? "text-ink-500" : undefined}>{rate(period.deliveryRate)}</span>}
            sub={`${count(period.outcomes.entregado)} entregados de ${count(period.dispatched)} despachados`}
          />
          {/* La métrica adicional (owner, 04-12-2026): la misma entrega, sin los anulados que nunca salieron. */}
          {data.lists && (
            <Figure
              label="Entrega en ruta"
              value={<span className={period.routeRate == null ? "text-ink-500" : undefined}>{rate(period.routeRate)}</span>}
              sub={
                period.cancelledNeverLeft == null
                  ? ROUTE_UNKNOWN
                  : period.cancelledNeverLeft > 0
                    ? `${count(period.outcomes.entregado)} de ${count(period.dispatched - period.cancelledNeverLeft)} que salieron a ruta: sin ${count(period.cancelledNeverLeft)} ${period.cancelledNeverLeft === 1 ? "anulado que nunca salió" : "anulados que nunca salieron"}${period.routePartial ? ", contados desde el 5 de octubre" : ""}`
                    : "Igual que la entrega: ningún anulado se quedó sin salir"
              }
            />
          )}
          <Figure
            label="Operación completada"
            value={<span className={period.completedRate == null ? "text-ink-500" : undefined}>{rate(period.completedRate)}</span>}
            sub={`${count(period.outcomes.entregado)} entregados de ${count(closed)} cerrados (entregados más anulados)`}
          />
          <Figure
            label="En proceso"
            value={count(period.outcomes.en_proceso)}
            sub={
              period.outcomes.en_proceso > 0
                ? `${share(period.outcomes.en_proceso, period.dispatched)} de lo despachado, todavía sin resultado`
                : "Todo lo despachado ya tiene resultado"
            }
          />
        </dl>
      </div>
      <Breakdown period={period} lists={data.lists} />
      <Months periods={data.periods} lists={data.lists} />
      <section aria-labelledby="lima-calculo" className="flex flex-col gap-1.5 border-t border-line pt-4 text-xs leading-5 text-ink-500">
        <h3 id="lima-calculo" className="text-[13px] font-semibold text-ink-900">
          Cómo se cuenta
        </h3>
        <p>
          Despachados: pedidos de Lima con al menos una salida despachada en el periodo (el escaneo «listo despacho», o el despacho
          que informa el courier). Un pedido que volvió a salir cuenta una vez por periodo.
        </p>
        <p>
          Entregado: lo dice la salida, el reporte del motorizado (aunque falte validar el cierre) o el Master. Entrega es entregados
          entre todo lo despachado. Operación completada es entregados entre entregados más anulados sin entrega; no cuenta devueltos
          ni lo que sigue en proceso.
        </p>
        {data.lists && (
          <p>
            Entrega en ruta saca del denominador los anulados que nunca salieron del almacén: sin «Salió con», sin despacho, custodia
            ni retorno en ninguna salida, y sin reporte de un motorizado. {ROUTE_UNKNOWN} Por eso un periodo entero anterior no la
            lleva, y octubre de 2026 solo descuenta los anulados despachados desde el 5: los de sus cuatro primeros días se quedan en
            la cuenta, como en la entrega a secas.
          </p>
        )}
      </section>
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div aria-label="Cargando la entrega de Lima" className="flex flex-col gap-6">
      <div>
        <Skeleton className="h-8 w-full max-w-[520px]" />
        <Skeleton className="mt-3 h-[84px]" />
      </div>
      <Skeleton className="h-64" />
      <Skeleton className="h-44" />
    </div>
  );
}

/**
 * El panel. `state` viene de `useLimaDelivery`: quien lo abre decide cuándo se
 * pide (Repro Lima al cargar su marcador; el Consolidado al abrirlo).
 */
export function LimaDeliveryPanel({
  state,
  initial = "month",
  onRetry,
  onClose,
}: {
  state: LimaDeliveryState;
  initial?: LimaDeliveryPeriodKey;
  onRetry: () => void;
  onClose: () => void;
}) {
  // Escape cierra, como los demás paneles del Consolidado.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <SidePanel
      label="Entrega Lima"
      title="Entrega Lima"
      meta={
        state.status === "ready"
          ? `Pedidos de Lima despachados en el periodo · actualizado ${generatedLabel(state.data.generatedAt)}`
          : "Pedidos de Lima despachados en el periodo"
      }
      width="max-w-[960px]"
      onClose={onClose}
    >
      {state.status === "ready" ? (
        <PanelBody data={state.data} initial={initial} />
      ) : state.status === "loading" ? (
        <PanelSkeleton />
      ) : (
        <Banner tone="warn" role="alert" title="El detalle de la entrega de Lima no pudo leerse">
          <p>Nada cambió en los pedidos. Vuelve a intentarlo en un momento.</p>
          <OpsButton size="sm" className="mt-2 pointer-coarse:h-11" onClick={onRetry}>
            Reintentar
          </OpsButton>
        </Banner>
      )}
    </SidePanel>
  );
}

/** El panel que pide su resumen al abrirse (Consolidado). */
export function LimaDeliveryPanelOnDemand({ initial, onClose }: { initial?: LimaDeliveryPeriodKey; onClose: () => void }) {
  const { state, reload } = useLimaDelivery();
  return <LimaDeliveryPanel state={state} initial={initial} onRetry={reload} onClose={onClose} />;
}

// ---------------------------------------------------------------------------
// El marcador de Repro Lima
// ---------------------------------------------------------------------------

function ScoreCell({ label, value, reference }: { label: string; value: string; reference: string | null }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col px-3.5 py-2">
      <span className="text-xs font-medium leading-4 text-ink-600">{label}</span>
      <span className="text-lg font-semibold leading-7 tabular-nums text-ink-900">{value}</span>
      {reference && <span className="whitespace-nowrap text-xs leading-4 tabular-nums text-ink-500">{reference}</span>}
    </span>
  );
}

/** El marcador ya con sus cifras: las dos tasas del mes y, al lado, las del mes anterior. */
export function LimaDeliveryScoreButton({ data, onOpen, className }: { data: LimaDeliverySummary; onOpen: () => void; className?: string }) {
  const month = data.periods.find((p) => p.key === "month");
  const previous = data.periods.find((p) => p.key === "previous_month");
  if (!month) return null;
  const reference = (value: number | null | undefined) =>
    previous?.monthName && value != null ? `${previous.monthName} ${pctText(value)}` : null;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={onOpen}
      title="Qué pasó con los pedidos de Lima despachados. Abre el detalle por periodo."
      className={cn(
        "group flex w-full cursor-pointer items-stretch divide-x divide-line rounded-lg bg-white text-left shadow-control ring-1 ring-inset ring-line-strong/70 transition-colors hover:bg-wash sm:w-auto sm:min-w-[360px]",
        className,
      )}
    >
      <ScoreCell label="Entrega · este mes" value={rate(month.deliveryRate)} reference={reference(previous?.deliveryRate)} />
      <ScoreCell label="Operación completada" value={rate(month.completedRate)} reference={reference(previous?.completedRate)} />
      <span className="flex items-center px-2 text-ink-300 transition-colors group-hover:text-ink-600">
        <span className="sr-only">Ver el detalle de la entrega de Lima</span>
        <IconChevronRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
      </span>
    </button>
  );
}

/**
 * Cómo va la entrega de Lima, a la vista del equipo que la trabaja (owner,
 * 04-12-2026): las dos tasas del mes con las del mes anterior al lado, y todo
 * el marcador abre el detalle. Se pide después de cargar la página, para no
 * frenarla; si la lectura falla no se muestra nada: Repro Lima sigue igual.
 */
export function LimaDeliveryScore({ className }: { className?: string }) {
  const { state, reload } = useLimaDelivery();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (state.status === "error" && !open) return null;
  return (
    <>
      {state.status === "ready" ? (
        <LimaDeliveryScoreButton data={state.data} onOpen={() => setOpen(true)} className={className} />
      ) : state.status === "loading" ? (
        <Skeleton className={cn("h-[76px] w-full sm:w-[360px]", className)} />
      ) : null}
      {open && <LimaDeliveryPanel state={state} onRetry={reload} onClose={close} />}
    </>
  );
}
