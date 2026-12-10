"use client";

// «Repartos del día» (MOM §17.1.2, DESIGN.md › Repartos del día): el embudo del
// día. Cada cobertura se abre en lo que fueron sus salidas; cada rama es una
// barra medida que abre su lista debajo, y la ficha del pedido se abre encima
// (`OrderLink`). Dos pestañas: «Salieron» (la cohorte del día) y
// «Movimientos» (lo registrado ese día). Solo lee.

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/components/ui";
import { Badge, Banner, FIELD_BOX, OpsButton, choiceChipClass } from "@/components/ops-ui";
import { IconChevronRight, IconX } from "@/components/icons";
import { OrderLink } from "@/components/order-link";
import { REPARTO_OUTCOME_SHADE } from "@/components/palette";
import {
  REPARTO_COVERAGE_LABEL,
  REPARTO_OUTCOMES,
  REPARTO_OUTCOME_HELP,
  REPARTO_OUTCOME_LABEL,
  LATE_LOAD_DAYS,
  limaClock,
  repartoDayLabel,
  repartoRate,
  shiftRepartoDay,
  type RepartoBand,
  type RepartoCourierLine,
  type RepartoCoverage,
  type RepartoOutcome,
  type RepartoRow,
  type RepartoView,
  type RepartosDia,
} from "@/lib/repartos-dia";

export const REPARTOS_PATH = "/dashboard/pedidos/repartos";

/** Lo que muestra cada pestaña, en el orden de la barra. */
const VIEW_OUTCOMES: Record<RepartoView, readonly RepartoOutcome[]> = {
  salieron: REPARTO_OUTCOMES,
  movimientos: ["entregado", "novedad", "devuelto", "anulado"],
};

/** Cuántas filas se pintan de una vez; el resto, con «Mostrar más». */
const LIST_PAGE = 100;

interface Selection {
  coverage: RepartoCoverage | "total";
  courier?: string;
  courierLabel?: string;
  outcome: RepartoOutcome | null;
}

function repartosHref(day: string, today: string, view: RepartoView): string {
  const params = new URLSearchParams();
  if (day !== today) params.set("dia", day);
  if (view === "movimientos") params.set("vista", "movimientos");
  const query = params.toString();
  return query ? `${REPARTOS_PATH}?${query}` : REPARTOS_PATH;
}

const fmt = (n: number) => n.toLocaleString("es-PE");

function sameSelection(a: Selection | null, b: Selection): boolean {
  return !!a && a.coverage === b.coverage && a.courier === b.courier && a.outcome === b.outcome;
}

function matches(row: RepartoRow, selection: Selection): boolean {
  if (selection.coverage !== "total" && row.coverage !== selection.coverage) return false;
  if (selection.courier && row.courier !== selection.courier) return false;
  return !selection.outcome || row.outcome === selection.outcome;
}

function Dot({ outcome, className }: { outcome: RepartoOutcome; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-[2px]", className)} style={{ backgroundColor: REPARTO_OUTCOME_SHADE[outcome] }} />;
}

// ---------------------------------------------------------------------------
// La barra apilada, con su capa de lectura al pasar

function StackedBar({
  counts,
  total,
  outcomes,
  view,
  height = "h-4",
  onPick,
  label,
  late = 0,
}: {
  /** Cuántas Entregas son cargas atrasadas: su parte va rayada. */
  late?: number;
  counts: Record<RepartoOutcome, number>;
  total: number;
  outcomes: readonly RepartoOutcome[];
  view: RepartoView;
  height?: string;
  onPick?: (outcome: RepartoOutcome) => void;
  label: string;
}) {
  const [hover, setHover] = useState<{ outcome: RepartoOutcome; left: number } | null>(null);
  const parts = outcomes.filter((o) => counts[o] > 0);
  let offset = 0;
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <div role="img" aria-label={`${label}: ${parts.map((o) => `${REPARTO_OUTCOME_LABEL[view][o]} ${counts[o]}`).join(", ") || "sin salidas"}`} className={cn("flex w-full gap-0.5 overflow-hidden rounded-sm bg-wash", height)}>
        {parts.map((o) => {
          const pct = (counts[o] / total) * 100;
          const center = offset + pct / 2;
          offset += pct;
          const Seg = onPick ? "button" : "span";
          return (
            <Seg
              key={o}
              {...(onPick ? { type: "button" as const, onClick: () => onPick(o), tabIndex: -1 } : {})}
              aria-hidden
              onMouseEnter={() => setHover({ outcome: o, left: center })}
              className="flex h-full min-w-[3px] overflow-hidden transition-[flex-basis] duration-200 ease-out first:rounded-l-sm last:rounded-r-sm motion-reduce:transition-none"
              style={{ flexBasis: `${pct}%`, backgroundColor: REPARTO_OUTCOME_SHADE[o] }}
            >
              {o === "entregado" && late > 0 && (
                <span className="ml-auto h-full" style={{ flexBasis: `${(late / counts[o]) * 100}%`, backgroundImage: lateStripes(REPARTO_OUTCOME_SHADE[o]) }} />
              )}
            </Seg>
          );
        })}
      </div>
      {hover && counts[hover.outcome] > 0 && (
        <div
          role="presentation"
          className="pointer-events-none absolute bottom-full z-10 mb-2 -translate-x-1/2 whitespace-nowrap rounded-md bg-white px-2.5 py-1.5 text-[13px] text-ink-700 shadow-popover"
          style={{ left: `clamp(4.5rem, ${hover.left}%, calc(100% - 4.5rem))` }}
        >
          <span className="flex items-center gap-1.5">
            <Dot outcome={hover.outcome} />
            <span className="font-semibold text-ink-900">{REPARTO_OUTCOME_LABEL[view][hover.outcome]}</span>
            <span className="tabular-nums">{fmt(counts[hover.outcome])}</span>
            <span className="tabular-nums text-ink-500">· {repartoRate(counts[hover.outcome], total)}</span>
          </span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// El embudo

/** Las rayas de la parte atrasada de una barra: el mismo color, con hueco blanco. */
function lateStripes(color: string): string {
  return `repeating-linear-gradient(135deg, ${color} 0 3px, rgb(255 255 255 / 0.85) 3px 5px)`;
}

function BranchRow({
  outcome,
  count,
  total,
  scale,
  late,
  view,
  selected,
  onSelect,
}: {
  outcome: RepartoOutcome;
  count: number;
  total: number;
  /** El ancho de la pista: la cobertura contra la más grande (el embudo se angosta). */
  scale: number;
  /** Cuántas de estas son cargas atrasadas (solo Entregas, en «Movimientos»). */
  late: number;
  view: RepartoView;
  selected: boolean;
  onSelect: () => void;
}) {
  const pct = total ? (count / total) * 100 : 0;
  const latePct = count ? (late / count) * 100 : 0;
  return (
    <li className="relative before:absolute before:-left-5 before:top-1/2 before:h-px before:w-4 before:bg-line-strong">
      <button
        type="button"
        aria-pressed={selected}
        title={REPARTO_OUTCOME_HELP[view][outcome]}
        onClick={onSelect}
        className={cn(
          "group grid w-full grid-cols-[minmax(0,1fr)_auto_3rem] items-center gap-x-3 gap-y-1.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 pointer-coarse:min-h-11 sm:grid-cols-[12.5rem_minmax(0,1fr)_3.5rem_3rem]",
          selected ? "bg-brand-50 ring-2 ring-inset ring-brand-600" : "hover:bg-wash",
        )}
      >
        <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-ink-700">
          <Dot outcome={outcome} />
          <span className={cn("truncate", selected && "text-brand-700")}>{REPARTO_OUTCOME_LABEL[view][outcome]}</span>
          {late > 0 && <span className="shrink-0 font-normal tabular-nums text-warn-fg">· {fmt(late)} atrasadas</span>}
        </span>
        <span aria-hidden className="col-span-3 row-start-2 block h-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          <span className="block h-full overflow-hidden rounded-sm bg-wash transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: `max(6px, ${scale * 100}%)` }}>
            <span
              className="flex h-full overflow-hidden rounded-sm transition-[width] duration-200 ease-out motion-reduce:transition-none"
              style={{ width: count ? `max(4px, ${pct}%)` : 0 }}
            >
              <span className="h-full" style={{ flexBasis: `${100 - latePct}%`, backgroundColor: REPARTO_OUTCOME_SHADE[outcome] }} />
              {late > 0 && <span className="h-full" style={{ flexBasis: `${latePct}%`, backgroundImage: lateStripes(REPARTO_OUTCOME_SHADE[outcome]) }} />}
            </span>
          </span>
        </span>
        <span className={cn("text-right text-sm font-semibold tabular-nums", selected ? "text-brand-700" : "text-ink-900")}>{fmt(count)}</span>
        <span className="text-right text-[13px] tabular-nums text-ink-500">{repartoRate(count, total)}</span>
      </button>
    </li>
  );
}

function CoverageBranch({
  band,
  view,
  lateCount,
  maxTotal,
  selection,
  onSelect,
}: {
  band: RepartoBand;
  view: RepartoView;
  lateCount: number;
  /** La cobertura más grande del día: el ancho de las pistas se mide contra ella. */
  maxTotal: number;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const coverage = band.coverage as RepartoCoverage;
  const outcomes = VIEW_OUTCOMES[view].filter((o) => band.counts[o] > 0);
  const whole: Selection = { coverage, outcome: null };
  const unit = view === "salieron" ? (band.total === 1 ? "salida" : "salidas") : band.total === 1 ? "movimiento" : "movimientos";
  return (
    <div role="group" aria-label={band.label} className="grid gap-x-6 gap-y-3 px-4 py-4 sm:px-5 md:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="min-w-0">
        <button
          type="button"
          disabled={!band.total}
          aria-pressed={sameSelection(selection, whole)}
          onClick={() => onSelect(whole)}
          className={cn(
            "-mx-2 block rounded-md px-2 py-1 text-left transition-colors duration-150 disabled:cursor-default",
            sameSelection(selection, whole) ? "bg-brand-50 ring-2 ring-inset ring-brand-600" : "enabled:hover:bg-wash",
          )}
        >
          <span className="block text-sm font-semibold text-ink-900">{band.label}</span>
          <span className="mt-0.5 block text-xl font-semibold leading-7 tabular-nums text-ink-900">
            {fmt(band.total)} <span className="text-[13px] font-medium text-ink-500">{unit}</span>
          </span>
          {view === "salieron" && band.total > 0 && (
            <span className="block text-[13px] tabular-nums text-ink-500">
              {repartoRate(band.counts.entregado, band.total)} entregadas
            </span>
          )}
          {view === "movimientos" && lateCount > 0 && (
            <span className="block text-[13px] tabular-nums text-warn-fg">{fmt(lateCount)} son cargas atrasadas</span>
          )}
        </button>
      </div>
      {outcomes.length ? (
        <ul className="relative ml-5 space-y-0.5 before:absolute before:-left-5 before:bottom-4 before:top-4 before:w-px before:bg-line-strong md:self-start md:after:absolute md:after:-left-11 md:after:top-4 md:after:h-px md:after:w-6 md:after:bg-line-strong">
          {outcomes.map((o) => {
            const target: Selection = { coverage, outcome: o };
            return (
              <BranchRow
                key={o}
                outcome={o}
                count={band.counts[o]}
                total={band.total}
                scale={maxTotal ? band.total / maxTotal : 0}
                late={o === "entregado" ? lateCount : 0}
                view={view}
                selected={sameSelection(selection, target)}
                onSelect={() => onSelect(target)}
              />
            );
          })}
        </ul>
      ) : (
        <p className="self-center text-[13px] text-ink-500">
          {view === "salieron" ? "Ese día no salió nada con courier." : "No se registró nada ese día."}
        </p>
      )}
    </div>
  );
}

function TotalBand({
  band,
  view,
  selection,
  onSelect,
  lateTotal,
}: {
  band: RepartoBand;
  view: RepartoView;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
  /** En «Movimientos», cuántas entregas son cargas atrasadas. */
  lateTotal: number;
}) {
  const outcomes = VIEW_OUTCOMES[view].filter((o) => band.counts[o] > 0);
  return (
    <div className="space-y-3 px-4 py-5 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-base font-semibold leading-6 text-ink-900">Todo el Perú</h2>
        <p className="text-sm tabular-nums text-ink-600">
          {view === "salieron" ? (
            <>
              <span className="font-semibold text-ink-900">{fmt(band.total)}</span> {band.total === 1 ? "salida" : "salidas"}
              {band.total > 0 && (
                <>
                  {" · "}
                  <span className="font-semibold text-ink-900">{fmt(band.counts.entregado)}</span> entregadas ({repartoRate(band.counts.entregado, band.total)})
                </>
              )}
            </>
          ) : (
            <>
              <span className="font-semibold text-ink-900">{fmt(band.total)}</span> {band.total === 1 ? "movimiento" : "movimientos"}
            </>
          )}
        </p>
      </div>
      {band.total > 0 ? (
        <>
          <StackedBar
            counts={band.counts}
            total={band.total}
            outcomes={VIEW_OUTCOMES[view]}
            view={view}
            label="Todo el Perú"
            late={lateTotal}
            onPick={(o) => onSelect({ coverage: "total", outcome: o })}
          />
          <ul className="grid grid-cols-1 gap-0.5 sm:flex sm:flex-wrap sm:gap-1">
            {outcomes.map((o) => {
              const target: Selection = { coverage: "total", outcome: o };
              const on = sameSelection(selection, target);
              return (
                <li key={o}>
                  <button
                    type="button"
                    aria-pressed={on}
                    title={REPARTO_OUTCOME_HELP[view][o]}
                    onClick={() => onSelect(target)}
                    className={cn(
                      "flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-[13px] transition-colors duration-150 pointer-coarse:h-11 sm:inline-flex sm:w-auto",
                      on ? "bg-brand-50 text-brand-700 ring-2 ring-inset ring-brand-600" : "text-ink-700 hover:bg-wash",
                    )}
                  >
                    <Dot outcome={o} />
                    <span className="flex-1 text-left font-medium sm:flex-none">{REPARTO_OUTCOME_LABEL[view][o]}</span>
                    <span className={cn("font-semibold tabular-nums", on ? "text-brand-700" : "text-ink-900")}>{fmt(band.counts[o])}</span>
                    <span className="tabular-nums text-ink-500">{repartoRate(band.counts[o], band.total)}</span>
                    {o === "entregado" && lateTotal > 0 && <span className="tabular-nums text-warn-fg">· {fmt(lateTotal)} atrasadas</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <div aria-hidden className="h-4 rounded-sm bg-wash" />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Por courier

/** Las columnas de «Por courier»; «En agencia» solo si algún courier tiene alguna. */
function courierColumns(view: RepartoView, lines: readonly RepartoCourierLine[]): RepartoOutcome[] {
  if (view === "movimientos") return ["entregado", "novedad", "devuelto", "anulado"];
  const agency = lines.some((line) => line.counts.en_agencia > 0);
  return ["entregado", "novedad", "devuelto", "anulado", ...(agency ? (["en_agencia"] as const) : []), "en_ruta"];
}

function CountButton({
  value,
  selected,
  onClick,
  label,
  className,
}: {
  value: number;
  selected: boolean;
  onClick: () => void;
  label: string;
  className?: string;
}) {
  if (!value) return <span className={cn("text-sm tabular-nums text-ink-500", className)} aria-label={`${label}: 0`}>0</span>;
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`${label}: ${value}`}
      onClick={onClick}
      className={cn(
        "rounded px-1.5 py-0.5 text-sm font-semibold tabular-nums transition-colors duration-150 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        selected ? "bg-brand-50 text-brand-700 ring-2 ring-inset ring-brand-600" : "text-ink-900 hover:bg-wash hover:text-brand-700",
        className,
      )}
    >
      {fmt(value)}
    </button>
  );
}

function CourierCard({
  lines,
  view,
  lateRows,
  selection,
  onSelect,
}: {
  lines: RepartoCourierLine[];
  view: RepartoView;
  /** Las filas atrasadas de «Movimientos», para decirlo en cada courier. */
  lateRows: readonly RepartoRow[];
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const columns = courierColumns(view, lines);
  const lateOf = useMemo(() => {
    const out = new Map<string, number>();
    for (const row of lateRows) out.set(`${row.coverage}|${row.courier}`, (out.get(`${row.coverage}|${row.courier}`) ?? 0) + 1);
    return out;
  }, [lateRows]);
  const groups = useMemo(() => {
    const out: { coverage: RepartoCoverage; lines: RepartoCourierLine[] }[] = [];
    for (const line of lines) {
      const last = out[out.length - 1];
      if (last && last.coverage === line.coverage) last.lines.push(line);
      else out.push({ coverage: line.coverage, lines: [line] });
    }
    return out;
  }, [lines]);
  const colLabel = (o: RepartoOutcome) => REPARTO_OUTCOME_LABEL[view][o];
  // En la cabecera de la tabla, la palabra corta; el nombre entero va en `title`.
  const colShort = (o: RepartoOutcome) => (o === "anulado" ? (view === "salieron" ? "Cerradas" : "Cierres") : o === "novedad" && view === "salieron" ? "Novedad" : colLabel(o));
  const select = (line: RepartoCourierLine, outcome: RepartoOutcome | null) =>
    onSelect({ coverage: line.coverage, courier: line.courier, courierLabel: line.label, outcome });
  const isSelected = (line: RepartoCourierLine, outcome: RepartoOutcome | null) =>
    sameSelection(selection, { coverage: line.coverage, courier: line.courier, courierLabel: line.label, outcome });

  return (
    <section aria-labelledby="repartos-couriers" className="overflow-hidden rounded-lg bg-white shadow-control ring-1 ring-line">
      <div className="border-b border-line px-4 py-4 sm:px-5">
        <h2 id="repartos-couriers" className="text-base font-semibold leading-6 text-ink-900">Por courier</h2>
        <p className="mt-0.5 max-w-[68ch] text-[13px] leading-5 text-ink-500">
          {view === "salieron"
            ? "Cada courier dentro de su cobertura, con lo que salió con él ese día. Toca una cifra para ver esas salidas."
            : "Lo que cada courier registró ese día. Toca una cifra para ver esas salidas."}
        </p>
      </div>
      {!lines.length ? (
        <p className="px-4 py-10 text-center text-sm text-ink-500 sm:px-5">Nada que desglosar ese día.</p>
      ) : (
        <>
          {/* Escritorio ancho: una tabla con una columna por resultado. */}
          <table className="hidden w-full table-fixed text-sm xl:table">
            <thead>
              <tr className="border-b border-line text-left text-xs font-semibold text-ink-600">
                <th scope="col" className="w-[15%] px-5 py-2.5">Courier</th>
                <th scope="col" className="w-[8%] px-2 py-2.5 text-right">{view === "salieron" ? "Salidas" : "Total"}</th>
                <th scope="col" className="px-3 py-2.5"><span className="sr-only">Composición</span></th>
                {columns.map((o) => (
                  <th key={o} scope="col" title={colLabel(o)} className="w-[9%] px-2 py-2.5 text-right last:pr-5">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Dot outcome={o} />{colShort(o)}</span>
                  </th>
                ))}
                {view === "salieron" && <th scope="col" className="w-[10%] px-5 py-2.5 text-right">% entregadas</th>}
              </tr>
            </thead>
            {groups.map((group) => (
              <tbody key={group.coverage} className="[&>tr:last-child]:border-b-0">
                <tr className="border-b border-line bg-wash/70">
                  <th scope="colgroup" colSpan={columns.length + (view === "salieron" ? 4 : 3)} className="px-5 py-1.5 text-left text-xs font-semibold text-ink-600">
                    {REPARTO_COVERAGE_LABEL[group.coverage]}
                  </th>
                </tr>
                {group.lines.map((line) => (
                  <tr key={`${line.coverage}|${line.courier}`} className="border-b border-line">
                    <th scope="row" className="truncate px-5 py-2 text-left font-medium text-ink-900">
                      {line.label}
                      {lateOf.get(`${line.coverage}|${line.courier}`) ? (
                        <span className="block text-xs font-normal tabular-nums text-warn-fg">{fmt(lateOf.get(`${line.coverage}|${line.courier}`)!)} cargas atrasadas</span>
                      ) : null}
                    </th>
                    <td className="px-2 py-2 text-right">
                      <CountButton value={line.total} selected={isSelected(line, null)} onClick={() => select(line, null)} label={`${line.label}, total`} />
                    </td>
                    <td className="px-3 py-2">
                      <StackedBar counts={line.counts} total={line.total} outcomes={VIEW_OUTCOMES[view]} view={view} height="h-2.5" label={line.label} onPick={(o) => select(line, o)} />
                    </td>
                    {columns.map((o) => (
                      <td key={o} className="px-2 py-2 text-right last:pr-5">
                        <CountButton value={line.counts[o]} selected={isSelected(line, o)} onClick={() => select(line, o)} label={`${line.label}, ${colLabel(o)}`} />
                      </td>
                    ))}
                    {view === "salieron" && (
                      <td className="px-5 py-2 text-right text-[13px] tabular-nums text-ink-600">{repartoRate(line.counts.entregado, line.total)}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
          {/* Hasta 1280 px: una fila de lista por courier, sin desplazamiento horizontal. */}
          <div className="divide-y divide-line xl:hidden">
            {groups.map((group) => (
              <div key={group.coverage}>
                <p className="bg-wash/70 px-4 py-1.5 text-xs font-semibold text-ink-600 sm:px-5">{REPARTO_COVERAGE_LABEL[group.coverage]}</p>
                <ul className="divide-y divide-line border-t border-line">
                  {group.lines.map((line) => (
                    <li key={`${line.coverage}|${line.courier}`} className="space-y-2 px-4 py-3 sm:px-5">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate text-sm font-semibold text-ink-900">
                          {line.label}
                          {lateOf.get(`${line.coverage}|${line.courier}`) ? (
                            <span className="ml-2 text-xs font-normal tabular-nums text-warn-fg">{fmt(lateOf.get(`${line.coverage}|${line.courier}`)!)} cargas atrasadas</span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 items-baseline gap-2 text-[13px] text-ink-500">
                          <CountButton value={line.total} selected={isSelected(line, null)} onClick={() => select(line, null)} label={`${line.label}, total`} />
                          {view === "salieron" && <span className="tabular-nums">{repartoRate(line.counts.entregado, line.total)} entregadas</span>}
                        </span>
                      </div>
                      <StackedBar counts={line.counts} total={line.total} outcomes={VIEW_OUTCOMES[view]} view={view} height="h-2.5" label={line.label} />
                      <div className="flex flex-wrap gap-x-3 gap-y-1">
                        {columns.map((o) => {
                          const value = line.counts[o];
                          if (!value) return null;
                          return (
                            <span key={o} className="inline-flex items-center gap-1 text-[13px] text-ink-600">
                              <Dot outcome={o} />
                              {colLabel(o)}
                              <CountButton value={value} selected={isSelected(line, o)} onClick={() => select(line, o)} label={`${line.label}, ${colLabel(o)}`} />
                            </span>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// La lista de lo elegido

function selectionTitle(selection: Selection, view: RepartoView): string {
  const where = selection.coverage === "total" ? "Todo el Perú" : REPARTO_COVERAGE_LABEL[selection.coverage];
  const parts = [where, selection.courierLabel];
  if (selection.outcome) {
    parts.push(REPARTO_OUTCOME_LABEL[view][selection.outcome]);
  }
  return parts.filter(Boolean).join(" · ");
}

/** Con un solo resultado elegido, la fila dice su motivo y no repite el resultado. */
function RowOutcome({ row, view, single }: { row: RepartoRow; view: RepartoView; single: boolean }) {
  const label = REPARTO_OUTCOME_LABEL[view][row.outcome];
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
      <Dot outcome={row.outcome} />
      {single && row.reason ? (
        <span className="text-ink-700">{row.reason}</span>
      ) : (
        <>
          <span className="text-ink-700">{label}</span>
          {row.reason && <span className="text-ink-500">· {row.reason}</span>}
        </>
      )}
      {row.late && <Badge tone="warn" title={`Salió hace más de ${LATE_LOAD_DAYS} días`}>Carga atrasada</Badge>}
    </span>
  );
}

function SelectionList({
  rows,
  selection,
  view,
  onClear,
}: {
  rows: RepartoRow[];
  selection: Selection;
  view: RepartoView;
  onClear: () => void;
}) {
  const [shown, setShown] = useState(LIST_PAGE);
  const ref = useRef<HTMLElement>(null);
  const visible = rows.slice(0, shown);
  const timeHead = view === "salieron" ? "Salió" : "Hora";
  useEffect(() => {
    setShown(LIST_PAGE);
  }, [selection]);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rect = node.getBoundingClientRect();
    if (rect.top > window.innerHeight - 120 || rect.top < 0) node.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [selection]);

  return (
    <section ref={ref} aria-labelledby="repartos-lista" className="scroll-mt-4 overflow-hidden rounded-lg bg-white shadow-control ring-1 ring-line">
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {selection.outcome && <Dot outcome={selection.outcome} className="size-2.5" />}
            <h2 id="repartos-lista" className="text-base font-semibold leading-6 text-ink-900">{selectionTitle(selection, view)}</h2>
            <Badge tone="neutral" className="tabular-nums">{fmt(rows.length)}</Badge>
          </div>
          <p className="mt-0.5 text-[13px] leading-5 text-ink-500">Abre un pedido para ver su ficha sin salir de aquí.</p>
        </div>
        <OpsButton variant="ghost" size="sm" onClick={onClear} className="gap-1.5">
          <IconX /> Quitar
        </OpsButton>
      </div>
      {!rows.length ? (
        <p className="px-4 py-10 text-center text-sm text-ink-500 sm:px-5">No hay salidas en esta selección.</p>
      ) : (
        <>
          <table className="hidden w-full table-fixed text-sm lg:table">
            <thead>
              <tr className="border-b border-line text-left text-xs font-semibold text-ink-600">
                <th scope="col" className="w-[17%] px-5 py-2.5">Pedido</th>
                <th scope="col" className="w-[19%] px-3 py-2.5">Cliente</th>
                <th scope="col" className="w-[15%] px-3 py-2.5">Destino</th>
                <th scope="col" className="w-[12%] px-3 py-2.5">Courier</th>
                <th scope="col" className="px-3 py-2.5">Resultado</th>
                <th scope="col" className="w-[8%] px-5 py-2.5 text-right">{timeHead}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-b-0 hover:bg-wash/60">
                  <td className="px-5 py-2.5">
                    {row.orderId ? (
                      <OrderLink orderId={row.orderId} className="font-semibold text-ink-900 hover:text-brand-700 hover:underline">{row.orderName}</OrderLink>
                    ) : (
                      <span className="font-semibold text-ink-900">{row.orderName}</span>
                    )}
                    {row.code && <span className="block truncate font-mono text-xs text-ink-500">{row.code}</span>}
                  </td>
                  <td className="truncate px-3 py-2.5 text-ink-700">{row.customer ?? "—"}</td>
                  <td className="truncate px-3 py-2.5 text-ink-700">
                    {row.place ?? "—"}
                    {selection.coverage === "total" && <span className="block text-xs text-ink-500">{REPARTO_COVERAGE_LABEL[row.coverage]}</span>}
                  </td>
                  <td className="truncate px-3 py-2.5 text-ink-700">{row.courierLabel}</td>
                  <td className="px-3 py-2.5 text-[13px]"><RowOutcome row={row} view={view} single={!!selection.outcome} /></td>
                  <td className="px-5 py-2.5 text-right text-[13px] tabular-nums text-ink-600">{limaClock(row.at) ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y divide-line lg:hidden">
            {visible.map((row) => (
              <li key={row.id} className="space-y-1 px-4 py-3 sm:px-5">
                <div className="flex items-baseline justify-between gap-3">
                  {row.orderId ? (
                    <OrderLink orderId={row.orderId} className="truncate text-sm font-semibold text-ink-900 hover:text-brand-700">{row.orderName}</OrderLink>
                  ) : (
                    <span className="truncate text-sm font-semibold text-ink-900">{row.orderName}</span>
                  )}
                  <span className="shrink-0 text-[13px] tabular-nums text-ink-500">{limaClock(row.at) ?? ""}</span>
                </div>
                <p className="truncate text-[13px] text-ink-600">
                  {[row.customer, row.place, row.courierLabel].filter(Boolean).join(" · ")}
                </p>
                <div className="text-[13px]"><RowOutcome row={row} view={view} single={!!selection.outcome} /></div>
              </li>
            ))}
          </ul>
          {rows.length > shown && (
            <div className="border-t border-line px-4 py-3 text-center sm:px-5">
              <OpsButton variant="secondary" size="sm" onClick={() => setShown((n) => n + LIST_PAGE)}>
                Mostrar {fmt(Math.min(LIST_PAGE, rows.length - shown))} más
              </OpsButton>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// La página

function DayControls({
  day,
  today,
  view,
  navigate,
}: {
  day: string;
  today: string;
  view: RepartoView;
  navigate: (href: string) => void;
}) {
  const yesterday = shiftRepartoDay(today, -1);
  const go = (target: string) => navigate(repartosHref(target, today, view));
  const chip = (target: string, label: string) => (
    <Link
      href={repartosHref(target, today, view)}
      onClick={(event) => {
        event.preventDefault();
        go(target);
      }}
      aria-current={day === target ? "date" : undefined}
      className={cn(choiceChipClass(day === target), "min-w-16 justify-center")}
    >
      {label}
    </Link>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex w-full items-center gap-1 sm:w-auto">
        <OpsButton variant="secondary" size="sm" aria-label="Día anterior" onClick={() => go(shiftRepartoDay(day, -1))} className="w-8 px-0 pointer-coarse:w-11">
          <IconChevronRight className="rotate-180" />
        </OpsButton>
        <p className="min-w-[11.5rem] flex-1 px-2 text-center text-sm font-semibold text-ink-900 first-letter:uppercase sm:flex-none" aria-live="polite">
          {repartoDayLabel(day)}
        </p>
        <OpsButton variant="secondary" size="sm" aria-label="Día siguiente" disabled={day >= today} onClick={() => go(shiftRepartoDay(day, 1))} className="w-8 px-0 pointer-coarse:w-11">
          <IconChevronRight />
        </OpsButton>
      </div>
      {chip(today, "Hoy")}
      {chip(yesterday, "Ayer")}
      <label className="sr-only" htmlFor="repartos-dia">Elegir día</label>
      <input
        id="repartos-dia"
        type="date"
        value={day}
        max={today}
        onChange={(event) => {
          const value = event.target.value;
          if (value && value <= today) go(value);
        }}
        className={cn(FIELD_BOX, "h-8 px-2.5 text-[13px] tabular-nums pointer-coarse:h-11")}
      />
    </div>
  );
}

function Tabs({ day, today, view, counts, navigate }: { day: string; today: string; view: RepartoView; counts: Record<RepartoView, number>; navigate: (href: string) => void }) {
  const tabs: { id: RepartoView; label: string; short: string }[] = [
    { id: "salieron", label: "Salieron ese día", short: "Salieron" },
    { id: "movimientos", label: "Movimientos del día", short: "Movimientos" },
  ];
  return (
    <nav aria-label="Vistas de Repartos del día" className="grid grid-cols-2 gap-1 border-b border-line sm:flex sm:gap-6">
      {tabs.map((tab) => {
        const on = tab.id === view;
        const href = repartosHref(day, today, tab.id);
        return (
          <Link
            key={tab.id}
            href={href}
            onClick={(event) => {
              event.preventDefault();
              navigate(href);
            }}
            aria-current={on ? "page" : undefined}
            className={cn(
              "relative flex min-h-12 min-w-0 items-center justify-center gap-2 px-1 text-[13px] font-semibold transition-colors duration-150 sm:px-0 lg:text-sm",
              on ? "text-brand-700" : "text-ink-500 hover:text-ink-900",
            )}
          >
            <span className="truncate sm:hidden">{tab.short}</span>
            <span className="hidden truncate sm:inline">{tab.label}</span>
            <Badge tone={on ? "brand" : "neutral"} className="tabular-nums">{fmt(counts[tab.id])}</Badge>
            {on && <span aria-hidden className="absolute inset-x-1 bottom-[-1px] h-0.5 bg-brand-600 sm:inset-x-0" />}
          </Link>
        );
      })}
    </nav>
  );
}

export function RepartosDiaBoard({
  day,
  today,
  view,
  data,
  error,
  readAt,
}: {
  day: string;
  today: string;
  view: RepartoView;
  data: RepartosDia | null;
  error: string | null;
  readAt: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selection, setSelection] = useState<Selection | null>(null);
  const navigate = (href: string) => {
    setSelection(null);
    startTransition(() => router.push(href, { scroll: false }));
  };
  const refresh = () => startTransition(() => router.refresh());

  const current = data ? data[view] : null;
  const total = current?.bands[0];
  const coverageBands = current?.bands.slice(1) ?? [];
  const maxCoverage = Math.max(0, ...coverageBands.map((b) => b.total));
  const lateByCoverage = useMemo(() => {
    const out = new Map<RepartoCoverage, number>();
    if (view !== "movimientos" || !current) return out;
    for (const row of current.rows) if (row.late) out.set(row.coverage, (out.get(row.coverage) ?? 0) + 1);
    return out;
  }, [current, view]);
  const selectedRows = useMemo(() => (selection && current ? current.rows.filter((row) => matches(row, selection)) : []), [current, selection]);
  const lateRows = useMemo(() => (view === "movimientos" && current ? current.rows.filter((row) => row.late) : []), [current, view]);
  const toggle = (next: Selection) => setSelection((prev) => (sameSelection(prev, next) ? null : next));

  let body: ReactNode;
  if (error || !data || !current || !total) {
    body = (
      <Banner tone="crit" role="alert" title="No se pudieron leer los repartos del día">
        <p>{error ?? "La lectura no devolvió datos."} No se muestran ceros: vuelve a intentarlo.</p>
        <OpsButton variant="secondary" size="sm" className="mt-2" onClick={refresh}>Reintentar</OpsButton>
      </Banner>
    );
  } else {
    body = (
      <>
        {view === "salieron" && data.salieron.notLeft > 0 && (
          <Banner tone="neutral" title={`${fmt(data.salieron.notLeft)} ${data.salieron.notLeft === 1 ? "caja lista ese día no salió" : "cajas listas ese día no salieron"}`}>
            Se armaron ese día pero siguen en la empresa o su guía se anuló antes de salir: no cuentan como salidas.
          </Banner>
        )}
        {view === "movimientos" && data.movimientos.lateDeliveries > 0 && (
          <Banner tone="warn" title={`${fmt(data.movimientos.lateDeliveries)} ${data.movimientos.lateDeliveries === 1 ? "entrega es una carga atrasada" : "entregas son cargas atrasadas"}`}>
            Son de salidas de hace más de {LATE_LOAD_DAYS} días que {data.movimientos.lateCouriers.join(", ") || "el courier"} reportó ese día: no se entregaron ese día. En la lista llevan «Carga atrasada»; «Salieron ese día» no las cuenta.
          </Banner>
        )}
        <section aria-label="Embudo del día" className="overflow-hidden rounded-lg bg-white shadow-control ring-1 ring-line">
          <TotalBand band={total} view={view} selection={selection} onSelect={toggle} lateTotal={view === "movimientos" ? data.movimientos.lateDeliveries : 0} />
          <div className="divide-y divide-line border-t border-line">
            {coverageBands.map((band) => (
              <CoverageBranch
                key={band.coverage}
                band={band}
                view={view}
                lateCount={lateByCoverage.get(band.coverage as RepartoCoverage) ?? 0}
                maxTotal={maxCoverage}
                selection={selection}
                onSelect={toggle}
              />
            ))}
          </div>
        </section>
        {selection && <SelectionList rows={selectedRows} selection={selection} view={view} onClear={() => setSelection(null)} />}
        <CourierCard lines={current.couriers} view={view} lateRows={lateRows} selection={selection} onSelect={toggle} />
        <p className="text-[13px] leading-5 text-ink-500">
          {view === "salieron"
            ? "Cuenta cada salida que salió ese día con un courier (la señal de despacho de Entrega Lima) y en qué quedó hoy. Las cargas atrasadas de un courier no cambian este día."
            : `Cuenta lo que se registró ese día con cualquier salida. Una entrega de una salida de hace más de ${LATE_LOAD_DAYS} días es una carga atrasada.`}
        </p>
      </>
    );
  }

  return (
    <div className="mx-auto max-w-[80rem] space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em] text-ink-900">Repartos del día</h1>
          <p className="mt-1 max-w-[72ch] text-sm leading-6 text-ink-500">
            Qué salió y en qué quedó, en Lima, Provincia y Agencia. Cada cifra abre sus salidas.
          </p>
        </div>
        <div className="flex items-center gap-2 text-[13px] text-ink-500">
          <span className="tabular-nums" aria-live="polite">{pending ? "Leyendo…" : `Leído ${limaClock(readAt) ?? ""}`}</span>
          <OpsButton variant="secondary" size="sm" onClick={refresh} disabled={pending}>Actualizar</OpsButton>
        </div>
      </header>
      <DayControls day={day} today={today} view={view} navigate={navigate} />
      <Tabs
        day={day}
        today={today}
        view={view}
        counts={{ salieron: data?.salieron.bands[0]?.total ?? 0, movimientos: data?.movimientos.bands[0]?.total ?? 0 }}
        navigate={navigate}
      />
      <div aria-busy={pending} className={cn("space-y-4 transition-opacity duration-150", pending && "opacity-60")}>
        {body}
      </div>
    </div>
  );
}
