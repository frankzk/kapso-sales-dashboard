"use client";

// «Ticket promedio» del Consolidado, que se abre (owner, 18-12-2026): la celda
// se lee igual que las otras cifras del periodo y, al tocarla, un panel lateral
// pone el ticket de ayer, 3, 7, 30 y 90 días, este mes y los tres meses
// anteriores junto al que se está mirando (MOM §17.4, DESIGN.md › Consolidado).
// El panel pide sus cifras al abrirse (o al pasar por encima): la página no
// espera por ellas. Las cifras de la celda llegan ya armadas del servidor; el
// panel solo existe en el navegador.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";
import { Badge, Banner, OpsButton, SidePanel, Skeleton } from "@/components/ops-ui";
import { Change } from "@/components/figures";
import { IconChevronRight } from "@/components/icons";
import type { DateRange } from "@/lib/access";
import {
  TICKET_GROUPS,
  ticketChange,
  ticketDay,
  ticketRangeLabel,
  type TicketHistoryResponse,
  type TicketHistoryRow,
} from "@/lib/ticket-history";

/** Pasado este tiempo, volver a abrir el panel relee las cifras. */
const FRESH_MS = 5 * 60_000;

const nf = new Intl.NumberFormat("es-PE");

function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${currency} ${Math.round(n)}`;
  }
}

const ordersText = (n: number) => `${nf.format(n)} ${n === 1 ? "pedido" : "pedidos"}`;

export interface TicketViewed {
  range: DateRange;
  aov: number;
  orders: number;
}

type Load = { state: "idle" } | { state: "loading" } | { state: "done"; data: TicketHistoryResponse; at: number } | { state: "failed" };

/**
 * La celda «Ticket promedio» de las cifras del periodo, con el panel. Mismo
 * marco que `Figure` (components/figures.tsx); el botón cubre la celda entera.
 */
export function TicketFigure({
  label,
  value,
  delta,
  className,
  tienda,
  viewed,
  currency,
  meta,
}: {
  label: string;
  value: ReactNode;
  delta?: ReactNode;
  className?: string;
  /** null = todas las tiendas que ve quien mira. */
  tienda: string | null;
  viewed: TicketViewed;
  currency: string;
  /** «15 – 18 dic · todas las tiendas»: el rango y el alcance, como el resto de paneles. */
  meta: string;
}) {
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const busy = useRef(false);

  const read = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoad((l) => (l.state === "done" ? l : { state: "loading" }));
    try {
      const qs = tienda ? `?${new URLSearchParams({ tienda })}` : "";
      const res = await fetch(`/api/dashboard/ticket${qs}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as TicketHistoryResponse;
      setLoad({ state: "done", data, at: Date.now() });
    } catch {
      setLoad({ state: "failed" });
    } finally {
      busy.current = false;
    }
  }, [tienda]);

  const prefetch = () => {
    if (load.state === "idle") void read();
  };
  const show = () => {
    setOpen(true);
    if (load.state !== "done" || Date.now() - load.at > FRESH_MS) void read();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className={cn("group relative flex min-w-0 flex-col bg-white px-4 py-3 transition-colors hover:bg-wash", className)}>
      <dt className="text-[13px] font-medium leading-5 text-ink-600">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={show}
          onPointerEnter={prefetch}
          onFocus={prefetch}
          // El anillo va por dentro de la celda: el marco recorta lo de fuera.
          style={{ outline: "none" }}
          className="flex w-full cursor-pointer items-start justify-between gap-2 text-left after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand-500"
        >
          <span className="min-w-0">
            {label}
            <span className="sr-only">: ver en otros periodos</span>
          </span>
          <IconChevronRight
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-ink-300 transition-[color,transform] group-hover:translate-x-0.5 group-hover:text-ink-600"
          />
        </button>
      </dt>
      <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <span className="text-xl font-semibold leading-7 tabular-nums text-ink-900">{value}</span>
        {delta}
      </dd>

      {open && (
        <SidePanel label="Ticket promedio" title="Ticket promedio" meta={meta} width="max-w-[640px]" onClose={() => setOpen(false)}>
          <TicketPanelBody load={load} viewed={viewed} currency={currency} onRetry={() => void read()} />
        </SidePanel>
      )}
    </div>
  );
}

export function TicketPanelBody({
  load,
  viewed,
  currency,
  onRetry,
}: {
  load: Load;
  viewed: TicketViewed;
  currency: string;
  onRetry: () => void;
}) {
  const intro = (
    <p className="text-pretty text-[13px] leading-5 text-ink-600">
      Ingresos ÷ pedidos de todas las ventas de cada periodo, sin los cancelados: el mismo cálculo que la celda. El que ves es{" "}
      <b className="font-semibold tabular-nums text-ink-900">{money(viewed.aov, currency)}</b> ({ticketRangeLabel(viewed.range)},{" "}
      {ordersText(viewed.orders)}); la última columna lo compara con el de cada periodo.
    </p>
  );

  if (load.state === "failed") {
    return (
      <div className="flex flex-col gap-4">
        {intro}
        <Banner tone="warn" role="status" title="No se pudo leer el ticket de los otros periodos">
          <p>El resto del Consolidado sigue disponible.</p>
          <OpsButton size="sm" className="mt-2" onClick={onRetry}>
            Reintentar
          </OpsButton>
        </Banner>
      </div>
    );
  }
  if (load.state !== "done") {
    return (
      <div className="flex flex-col gap-4" aria-busy>
        {intro}
        <div aria-hidden className="flex flex-col gap-2">
          {Array.from({ length: 9 }, (_, i) => (
            <Skeleton key={i} className="h-11" />
          ))}
        </div>
      </div>
    );
  }

  const { data } = load;
  if (data.status !== "ok") {
    const copy =
      data.status === "sin_migracion"
        ? { tone: "warn" as const, title: "Falta aplicar la migración 0268", body: "Sin ella Kapta no puede contar todas las ventas de cada periodo." }
        : data.status === "sin_cobertura"
          ? { tone: "info" as const, title: "Sin ventas que comparar", body: "Kapta todavía no cuenta todas las ventas de estas tiendas en estos periodos." }
          : { tone: "warn" as const, title: "No se pudo leer el ticket de los otros periodos", body: data.message };
    return (
      <div className="flex flex-col gap-4">
        {intro}
        <Banner tone={copy.tone} role="status" title={copy.title}>
          <p>{copy.body}</p>
          {data.status === "error" && (
            <OpsButton size="sm" className="mt-2" onClick={onRetry}>
              Reintentar
            </OpsButton>
          )}
        </Banner>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {intro}
      <TicketTable rows={data.rows} viewed={viewed} currency={currency} />
      {data.notCounted.length > 0 && (
        <p className="text-pretty text-xs leading-4 text-ink-500">
          {data.notCounted.join(", ")} todavía no {data.notCounted.length > 1 ? "cuentan" : "cuenta"} todas sus ventas en Kapta: no{" "}
          {data.notCounted.length > 1 ? "entran" : "entra"} en ningún periodo.
        </p>
      )}
    </div>
  );
}

const TH = "px-3 py-2 text-xs font-semibold text-ink-600";

function TicketTable({ rows, viewed, currency }: { rows: TicketHistoryRow[]; viewed: TicketViewed; currency: string }) {
  const isViewed = (r: TicketHistoryRow) => r.range.from === viewed.range.from && r.range.to === viewed.range.to;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Ticket promedio por periodo, contra el del periodo que ves</caption>
      <thead>
        <tr className="border-b border-line text-left">
          <th scope="col" className={cn(TH, "pl-0")}>
            Periodo
          </th>
          <th scope="col" className={cn(TH, "text-right")}>
            Ticket
          </th>
          <th scope="col" className={cn(TH, "pr-0 text-right")} title="El ticket que ves contra el de ese periodo: verde si el que ves es más alto">
            El que ves vs. este
          </th>
        </tr>
      </thead>
      {TICKET_GROUPS.map((g) => {
        const groupRows = rows.filter((r) => r.group === g.key);
        if (!groupRows.length) return null;
        return (
          <tbody key={g.key} className="border-b border-line">
            <tr>
              <th scope="colgroup" colSpan={3} className="pb-1 pt-4 text-left text-xs font-semibold leading-4 text-ink-500">
                {g.label}
              </th>
            </tr>
            {groupRows.map((r, i) => {
              const here = isViewed(r);
              const notes = [
                r.orders ? ordersText(r.orders) : "sin ventas",
                r.countsFrom ? `desde el ${ticketDay(r.countsFrom)}` : null,
                r.missing.length ? `sin ${r.missing.join(", ")}` : null,
              ].filter(Boolean);
              return (
                <tr key={r.key} className={cn(i > 0 && "border-t border-line")}>
                  <th scope="row" className="py-2.5 pr-3 text-left align-top font-normal">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium text-ink-900" title={r.title}>
                        {r.label}
                      </span>
                      {here && <Badge tone="brand">El que ves</Badge>}
                    </span>
                    <span className="mt-0.5 block text-xs leading-4 tabular-nums text-ink-500">
                      {ticketRangeLabel(r.range)}
                      {notes.map((n) => (
                        <span key={n}>{`\u00a0· ${n}`}</span>
                      ))}
                    </span>
                  </th>
                  <td className="px-3 py-2.5 text-right align-top font-semibold tabular-nums text-ink-900">
                    {r.aov != null ? money(r.aov, currency) : "—"}
                  </td>
                  <td className="py-2.5 pl-3 text-right align-top">
                    {here ? (
                      <span className="text-xs font-medium text-ink-500">es este</span>
                    ) : r.aov == null ? (
                      <span className="text-xs font-medium text-ink-500">—</span>
                    ) : (
                      <Change pct={ticketChange(viewed.aov, r.aov)} title={`${money(viewed.aov, currency)} contra ${money(r.aov, currency)}`} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}
