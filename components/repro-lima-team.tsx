"use client";

// «Gestión del equipo» arriba de Repro Lima (owner, 08-12-2026; MOM §9.5): qué
// hizo cada persona en el periodo y cómo va avanzando durante el día. Las
// cuentas son de lib/repro-lima-team.ts; la lectura, de team-actions.ts.
//
// Un pedido cuenta una vez por persona, por lo mejor que logró con él, así que
// Programados + Reprogramados + Anulados + Llamar después + No contesta suman
// los Atendidos. El ritmo es una barra por hora (un solo día) o por día (un
// periodo), con su cifra al pasar el puntero.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/components/ui";
import { Banner, ChoiceChip, OpsButton, Skeleton } from "@/components/ops-ui";
import { DateRangePill } from "@/components/facet-pill";
import { IconChevronDown } from "@/components/icons";
import { getReproLimaTeam } from "@/app/dashboard/pedidos/repro-lima/team-actions";
import { limaClock } from "@/lib/grupo-gf-courier";
import { programDayLabel } from "@/lib/dispatch-day";
import {
  TEAM_RANGES,
  hourLabel,
  hourWindow,
  teamRange,
  teamRangeKey,
  validTeamRange,
  type TeamCounts,
  type TeamPerson,
  type TeamRange,
  type TeamSummary,
} from "@/lib/repro-lima-team";
import type { LimaTodayMove } from "@/lib/repro-lima-today";

/** Hoy se relee cada minuto: «cómo va avanzando durante el día». */
const REFRESH_MS = 60_000;
const OPEN_KEY = "repro-lima-equipo-abierto";

type SortKey = "atendidos" | "programado" | "reprogramado" | "anulado" | "llamar_despues" | "no_contesta" | "resueltos" | "gestiones";

const RESULT_COLUMNS: readonly { key: SortKey; label: string; hint: string }[] = [
  { key: "programado", label: "Programados", hint: "La primera fecha del pedido: venía de «Nuevos» o «Sacar a reparto»." },
  { key: "reprogramado", label: "Reprogramados", hint: "Una fecha nueva para un pedido que ya tuvo una o un intento: venía de «Novedad del courier», «No entregados», «Llamar después» o «Programados»." },
  { key: "anulado", label: "Anulados", hint: "«Desarmar y cerrar» y las ventas que anuló o terminó en pedidos de Repro Lima." },
  { key: "llamar_despues", label: "Llamar después", hint: "Lo último que logró fue una hora para volver a llamar." },
  { key: "no_contesta", label: "No contesta", hint: "Lo último fue que no contestó." },
];

function fmt(n: number): string {
  return n.toLocaleString("es-PE");
}

/** «8:32 am»: la hora de Lima, corta. */
function timeOf(iso: string | null): string {
  if (!iso) return "—";
  const { minute } = limaClock(new Date(iso));
  const h = Math.floor(minute / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(minute % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** «8 am», «10 pm»: el borde de una hora en el eje. */
function hourMark(h: number): string {
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 || h === 24 ? "am" : "pm"}`;
}

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)} %` : "—";
}

function rangeText(range: TeamRange, today: string): string {
  const key = teamRangeKey(range, today);
  if (key !== "rango") return TEAM_RANGES.find((r) => r.key === key)!.label;
  return range.from === range.to ? programDayLabel(range.from) : `${programDayLabel(range.from)} – ${programDayLabel(range.to)}`;
}

/** Una celda numérica: el cero se aclara para que se lea lo que sí pasó. */
function Num({ value, strong }: { value: number; strong?: boolean }) {
  return <span className={cn("tabular-nums", value === 0 ? "text-ink-300" : strong ? "font-semibold text-ink-900" : "text-ink-700")}>{fmt(value)}</span>;
}

/**
 * El ritmo: una barra por hora (o por día), alta según sus gestiones. Al pasar
 * el puntero o con el teclado, la cifra de esa barra (y el acumulado en un día).
 */
function Rhythm({ counts, single, days, max, height, label, axis = false }: {
  counts: TeamCounts;
  single: boolean;
  days: readonly string[];
  /** La barra más alta de la tabla: todas las personas en la misma escala. */
  max: number;
  height: number;
  label: string;
  axis?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const span = single ? hourWindow(counts.buckets) : { from: 0, to: counts.buckets.length - 1 };
  const bars: { i: number; value: number; text: string }[] = [];
  let running = 0;
  for (let i = 0; i <= span.to; i++) {
    const value = counts.buckets[i] ?? 0;
    running += value;
    if (i < span.from) continue;
    const when = single ? hourLabel(i) : programDayLabel(days[i] ?? "");
    bars.push({ i, value, text: single ? `${when}: ${fmt(value)} ${value === 1 ? "gestión" : "gestiones"} · ${fmt(running)} en el día` : `${when}: ${fmt(value)} ${value === 1 ? "gestión" : "gestiones"}` });
  }
  const shown = hover != null ? bars.find((b) => b.i === hover) : null;
  return (
    <div className="min-w-0">
      <div
        role="img"
        aria-label={`${label}: ${bars.filter((b) => b.value > 0).map((b) => b.text).join("; ") || "sin gestiones"}`}
        className="flex items-end gap-px"
        style={{ height }}
        onMouseLeave={() => setHover(null)}
      >
        {bars.map((b) => (
          <span
            key={b.i}
            onMouseEnter={() => setHover(b.i)}
            title={b.text}
            className="flex h-full min-w-[3px] flex-1 items-end"
          >
            <span
              className={cn("w-full rounded-t-[2px] transition-colors", b.value === 0 ? "bg-line" : hover === b.i ? "bg-brand-700" : "bg-brand-500")}
              style={{ height: b.value === 0 ? 2 : Math.max(3, Math.round((b.value / Math.max(1, max)) * height)) }}
            />
          </span>
        ))}
      </div>
      {axis && (
        <div aria-hidden className="mt-1 flex justify-between text-[11px] leading-4 tabular-nums text-ink-500">
          {single ? (
            <>
              <span>{hourMark(span.from)}</span>
              <span className="text-ink-700">{shown ? shown.text : `${fmt(counts.gestiones)} gestiones${counts.lastAt ? ` · la última a las ${timeOf(counts.lastAt)}` : ""}`}</span>
              <span>{hourMark(span.to + 1)}</span>
            </>
          ) : (
            <>
              <span>{programDayLabel(days[0] ?? "")}</span>
              <span className="text-ink-700">{shown ? shown.text : `${fmt(counts.gestiones)} gestiones en ${fmt(counts.activeDays)} ${counts.activeDays === 1 ? "día" : "días"}`}</span>
              <span>{programDayLabel(days[days.length - 1] ?? "")}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Las cifras del equipo en una franja: cada pedido una vez, aunque lo hayan atendido dos. */
export function TeamStrip({ summary }: { summary: TeamSummary }) {
  const t = summary.team;
  const cells: { label: string; value: number; hint: string; note?: string }[] = [
    { label: "Atendidos", value: t.atendidos, hint: "Pedidos distintos gestionados por el equipo. Uno que atendieron dos personas cuenta una vez.", note: `${pct(t.resueltos, t.atendidos)} resueltos` },
    ...RESULT_COLUMNS.map((c) => ({ label: c.label, value: t[c.key as keyof TeamCounts] as number, hint: c.hint })),
  ];
  return (
    <div className="grid gap-x-6 gap-y-4 border-b border-line px-4 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(240px,0.8fr)]">
      <dl className="grid grid-cols-3 gap-x-4 gap-y-3 sm:grid-cols-6">
        {cells.map((c, i) => (
          <div key={c.label} title={c.hint} className={cn("min-w-0", i === 0 && "col-span-3 sm:col-span-1")}>
            <dt className="truncate text-xs font-medium text-ink-500">{c.label}</dt>
            <dd className={cn("mt-0.5 tabular-nums tracking-[-0.015em]", i === 0 ? "text-[22px] font-semibold leading-7 text-ink-900" : "text-lg font-semibold leading-7", i > 0 && (c.value === 0 ? "text-ink-300" : "text-ink-900"))}>
              {fmt(c.value)}
            </dd>
            {c.note && <dd className="text-xs tabular-nums text-ink-500">{c.note}</dd>}
          </div>
        ))}
      </dl>
      <div>
        <p className="mb-1.5 text-xs font-medium text-ink-500">{summary.single ? "Gestiones del equipo por hora" : "Gestiones del equipo por día"}</p>
        <Rhythm counts={t} single={summary.single} days={summary.days} max={Math.max(1, ...t.buckets)} height={44} label="Ritmo del equipo" axis />
      </div>
    </div>
  );
}

export function PeopleTable({ summary }: { summary: TeamSummary }) {
  const [sort, setSort] = useState<SortKey>("atendidos");
  const people = useMemo(() => [...summary.people].sort((a, b) => (b[sort] as number) - (a[sort] as number) || b.atendidos - a.atendidos || a.name.localeCompare(b.name, "es")), [summary.people, sort]);
  const max = Math.max(1, ...summary.people.flatMap((p) => p.buckets));
  const head = (key: SortKey, label: string, hint: string) => (
    <th key={key} scope="col" aria-sort={sort === key ? "descending" : undefined} className="px-3 py-2 text-right font-medium">
      <button type="button" onClick={() => setSort(key)} title={`${hint} Toca para ordenar de mayor a menor.`} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded hover:text-ink-900", sort === key ? "text-ink-900" : "text-ink-500")}>
        {label}
        <IconChevronDown aria-hidden className={cn("size-3", sort === key ? "opacity-100" : "opacity-0")} />
      </button>
    </th>
  );
  return (
    <>
    {/* En el teléfono, una lista: el nombre, sus atendidos y en qué terminaron (la tabla no cabe). */}
    <ul className="divide-y divide-line sm:hidden" aria-label="Gestión de cada persona">
      {people.map((p) => (
        <li key={p.userId} className="space-y-1.5 px-4 py-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-[13px] font-medium text-ink-900">{p.name}</span>
            <span className="shrink-0 text-[13px] tabular-nums text-ink-700"><b className="font-semibold text-ink-900">{fmt(p.atendidos)}</b> atendidos · {pct(p.resueltos, p.atendidos)}</span>
          </div>
          <p className="text-xs leading-4 tabular-nums text-ink-500">
            {RESULT_COLUMNS.map((c) => `${fmt(p[c.key] as number)} ${c.label.toLowerCase()}`).join(" · ")}
          </p>
          <Rhythm counts={p} single={summary.single} days={summary.days} max={max} height={18} label={`Ritmo de ${p.name}`} />
          <p className="text-xs tabular-nums text-ink-500">
            {fmt(p.gestiones)} {p.gestiones === 1 ? "gestión" : "gestiones"} · {summary.single ? `${timeOf(p.firstAt)} a ${timeOf(p.lastAt)}` : `${fmt(p.activeDays)} de ${fmt(summary.days.length)} días`}
          </p>
        </li>
      ))}
    </ul>
    <div className="hidden overflow-x-auto sm:block">
      <table className="w-full min-w-[920px] border-collapse text-[13px]">
        <caption className="sr-only">Gestión de cada persona en Repro Lima</caption>
        <thead className="bg-wash/60 text-xs">
          <tr className="border-b border-line">
            <th scope="col" className="px-4 py-2 text-left font-medium text-ink-500">Persona</th>
            {head("atendidos", "Atendidos", "Pedidos distintos que gestionó. Cada uno cuenta una vez, por lo mejor que logró: las cinco columnas siguientes suman esta.")}
            {RESULT_COLUMNS.map((c) => head(c.key, c.label, c.hint))}
            {head("resueltos", "% resuelto", "Con fecha o anulados, sobre sus atendidos: lo que ya no vuelve a la lista.")}
            <th scope="col" className="px-3 py-2 text-left font-medium text-ink-500">{summary.single ? "Ritmo por hora" : "Ritmo por día"}</th>
            <th scope="col" className="px-4 py-2 text-right font-medium text-ink-500">{summary.single ? "Primera · última" : "Días activos"}</th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => <PersonRow key={p.userId} p={p} summary={summary} max={max} />)}
        </tbody>
      </table>
    </div>
    </>
  );
}

function PersonRow({ p, summary, max }: { p: TeamPerson; summary: TeamSummary; max: number }) {
  return (
    <tr className="border-b border-line last:border-b-0 hover:bg-wash/50">
      <th scope="row" className="px-4 py-2.5 text-left font-normal">
        <span className="block truncate font-medium text-ink-900">{p.name}</span>
        <span className="block text-xs tabular-nums text-ink-500">{fmt(p.gestiones)} {p.gestiones === 1 ? "gestión" : "gestiones"}</span>
      </th>
      <td className="px-3 py-2.5 text-right"><Num value={p.atendidos} strong /></td>
      {RESULT_COLUMNS.map((c) => <td key={c.key} className="px-3 py-2.5 text-right"><Num value={p[c.key] as number} /></td>)}
      <td className="px-3 py-2.5 text-right tabular-nums text-ink-700">{pct(p.resueltos, p.atendidos)}</td>
      <td className="w-[180px] px-3 py-2.5">
        <Rhythm counts={p} single={summary.single} days={summary.days} max={max} height={22} label={`Ritmo de ${p.name}`} />
      </td>
      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-ink-700">
        {summary.single ? `${timeOf(p.firstAt)} · ${timeOf(p.lastAt)}` : `${fmt(p.activeDays)} de ${fmt(summary.days.length)}`}
      </td>
    </tr>
  );
}

export function ReproLimaTeam({ refreshKey, onTodayMoves }: {
  /** Cambia cuando el tablero relee (una gestión guardada): el panel también. */
  refreshKey: string;
  /** Las gestiones de hoy con su paso, para los «+N resueltos hoy» de cada paso. */
  onTodayMoves: (moves: LimaTodayMove[]) => void;
}) {
  const today = limaClock(new Date()).day;
  const [range, setRange] = useState<TeamRange>(() => teamRange("hoy", today));
  const [draft, setDraft] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [summary, setSummary] = useState<TeamSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(true);
  const seq = useRef(0);
  const movesRef = useRef(onTodayMoves);
  movesRef.current = onTodayMoves;

  useEffect(() => {
    try {
      if (window.localStorage.getItem(OPEN_KEY) === "0") setOpen(false);
    } catch { /* sin almacenamiento: abierto */ }
  }, []);

  const load = useCallback(async (r: TeamRange) => {
    const mine = ++seq.current;
    setLoading(true);
    const res = await getReproLimaTeam(r).catch((e: unknown) => ({ error: e instanceof Error ? e.message : "No se pudo leer la gestión del equipo." }));
    if (mine !== seq.current) return;
    setLoading(false);
    if ("error" in res) { setError(res.error); return; }
    setError(null);
    setSummary(res.data.summary);
    movesRef.current(res.data.todayMoves);
  }, []);

  useEffect(() => { void load(range); }, [load, range, refreshKey]);

  // Lo de hoy se mueve: se relee cada minuto y al volver a la pestaña.
  const live = range.to === today;
  useEffect(() => {
    if (!live) return;
    const tick = () => { if (document.visibilityState === "visible") void load(range); };
    const id = window.setInterval(tick, REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, [live, load, range]);

  const key = teamRangeKey(range, today);
  function pick(next: TeamRange) {
    setDraft({ from: "", to: "" });
    setRange(next);
  }
  function custom(from: string, to: string) {
    if (!from && !to) { pick(teamRange("hoy", today)); return; }
    setDraft({ from, to });
    const next = { from, to: to || from };
    if (validTeamRange(next, today)) setRange(next);
  }
  function toggle() {
    setOpen((v) => {
      try { window.localStorage.setItem(OPEN_KEY, v ? "0" : "1"); } catch { /* nada */ }
      return !v;
    });
  }

  const people = summary?.people.length ?? 0;
  return (
    <section aria-labelledby="repro-equipo" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h2 id="repro-equipo" className="text-base font-semibold tracking-[-0.01em] text-ink-900">Gestión del equipo</h2>
            <span className="text-[13px] tabular-nums text-ink-500" aria-live="polite">
              {rangeText(range, today)}{summary ? ` · ${fmt(people)} ${people === 1 ? "persona" : "personas"}` : ""}{loading && summary ? " · actualizando…" : ""}
            </span>
          </div>
          <p className="mt-0.5 text-[13px] leading-5 text-ink-500">
            Lo que registró cada persona en Repro Lima. Cada pedido cuenta una vez por persona, por lo mejor que logró: las columnas suman los atendidos.
          </p>
        </div>
        <div role="group" aria-label="Periodo" className="flex flex-wrap items-center gap-1.5">
          {TEAM_RANGES.map((r) => (
            <ChoiceChip key={r.key} label={r.label} active={key === r.key} onClick={() => pick(teamRange(r.key, today))} />
          ))}
          <DateRangePill
            label="Rango"
            from={key === "rango" ? range.from : draft.from}
            to={key === "rango" ? range.to : draft.to}
            onChange={custom}
            presets={[]}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg bg-white shadow-control ring-1 ring-line-strong/70">
        {error && !summary ? (
          <div className="p-4">
            <Banner tone="crit" title="No se pudo leer la gestión del equipo">
              <p>{error}</p>
              <button type="button" onClick={() => void load(range)} className="mt-1 font-medium text-brand-700 hover:underline">Reintentar</button>
            </Banner>
          </div>
        ) : !summary ? (
          <div aria-label="Cargando la gestión del equipo" className="space-y-3 p-4">
            <Skeleton className="h-12 w-full bg-line" />
            <Skeleton className="h-8 w-full bg-line" />
            <Skeleton className="h-8 w-5/6 bg-line" />
          </div>
        ) : (
          <>
            <TeamStrip summary={summary} />
            {people === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-ink-500">
                Nadie registró gestiones en Repro Lima {key === "hoy" ? "hoy todavía" : key === "ayer" ? "ayer" : "en este periodo"}.
              </p>
            ) : (
              <>
                {open && <PeopleTable summary={summary} />}
                <div className={cn("flex items-center justify-between gap-3 bg-wash/60 px-4 py-2", open && "border-t border-line")}>
                  <span className="text-xs text-ink-500">{error ? `No se pudo actualizar: ${error}` : live ? "Se actualiza cada minuto." : null}</span>
                  <OpsButton size="sm" variant="ghost" onClick={toggle} aria-expanded={open}>
                    {open ? "Ocultar por persona" : `Ver por persona (${fmt(people)})`}
                  </OpsButton>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
