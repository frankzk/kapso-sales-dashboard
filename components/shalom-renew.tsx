"use client";

// «Renovar registros Shalom» (MOM §12). Lista las preguías creadas por API que
// siguen «pendiente de envío» y las renueva de una en una: Shalom tarda hasta 2
// minutos por guía y no admite reintentos a ciegas.

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Badge, Banner, CHECKBOX, OpsButton } from "@/components/ops-ui";
import { opsButtonClass } from "@/components/ops-styles";
import { connectShalomSession } from "@/app/dashboard/pedidos/shalom-actions";
import {
  listRenewableShalomGuides,
  renewShalomGuide,
  type RenewableGuide,
} from "@/app/dashboard/pedidos/shalom-renew-actions";

type RowState = { kind: "waiting" } | { kind: "running"; text?: string } | { kind: "ok"; text: string } | { kind: "error"; text: string };

// Shalom limita las solicitudes (503, 01-12-2026): se espera entre guías y,
// si igual pide esperar, se reintenta la misma guía. Ese 503 no crea nada.
const PAUSE_MS = 4_000;
const RATE_LIMIT_WAIT_MS = 30_000;
const RATE_LIMIT_TRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fmt(iso: string | null): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

export function ShalomRenew() {
  const [guides, setGuides] = useState<RenewableGuide[] | null>(null);
  const [olderCount, setOlderCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [states, setStates] = useState<Record<string, RowState>>({});
  const [running, setRunning] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);

  async function load() {
    const res = await listRenewableShalomGuides();
    if ("error" in res) {
      setLoadError(res.error);
      return;
    }
    setLoadError(null);
    setGuides(res.guides);
    setOlderCount(res.olderCount);
    setSelected((prev) => new Set([...prev].filter((id) => res.guides.some((g) => g.id === id))));
  }

  useEffect(() => {
    void load();
  }, []);

  const stores = useMemo(() => {
    const m = new Map<string, { name: string; ready: boolean; count: number }>();
    for (const g of guides ?? []) {
      const s = m.get(g.storeId) ?? { name: g.storeName, ready: g.sessionReady, count: 0 };
      s.count += 1;
      m.set(g.storeId, s);
    }
    return m;
  }, [guides]);

  const pendingIds = (guides ?? []).filter((g) => states[g.id]?.kind !== "ok").map((g) => g.id);
  const allSelected = pendingIds.length > 0 && pendingIds.every((id) => selected.has(id));
  const done = Object.values(states).filter((s) => s.kind === "ok").length;
  const failed = Object.values(states).filter((s) => s.kind === "error").length;

  async function connect(storeId: string) {
    setConnecting(storeId);
    setSessionMsg(null);
    const res = await connectShalomSession(storeId);
    setConnecting(null);
    if ("error" in res) setSessionMsg(res.error);
    await load();
  }

  async function renewSelected() {
    const queue = (guides ?? []).filter((g) => selected.has(g.id) && states[g.id]?.kind !== "ok");
    if (!queue.length) return;
    setRunning(true);
    setStates((prev) => ({ ...prev, ...Object.fromEntries(queue.map((g) => [g.id, { kind: "waiting" } as RowState])) }));
    for (const [i, g] of queue.entries()) {
      if (i > 0) await sleep(PAUSE_MS);
      setStates((prev) => ({ ...prev, [g.id]: { kind: "running" } }));
      let state: RowState;
      try {
        let res = await renewShalomGuide(g.id);
        for (let t = 1; "error" in res && res.retryable && t < RATE_LIMIT_TRIES; t++) {
          setStates((prev) => ({ ...prev, [g.id]: { kind: "running", text: `Shalom pidió esperar: reintento ${t + 1} de ${RATE_LIMIT_TRIES} en 30 s` } }));
          await sleep(RATE_LIMIT_WAIT_MS);
          res = await renewShalomGuide(g.id);
        }
        state = "error" in res
          ? { kind: "error", text: res.retryable ? `${res.error} Vuelve a seleccionarla y pulsa «Renovar» en un par de minutos.` : res.error }
          : { kind: "ok", text: res.notice };
        if ("error" in res && res.sessionExpired) {
          setStates((prev) => ({ ...prev, [g.id]: state }));
          setSessionMsg(`Se cortó la sesión de Shalom de ${g.storeName}: conéctala y vuelve a pulsar «Renovar».`);
          break;
        }
      } catch {
        state = { kind: "error", text: "Se perdió la conexión con Kapta. Revisa en pro.shalom.pe si la guía se creó antes de reintentar." };
      }
      setStates((prev) => ({ ...prev, [g.id]: state }));
      if (state.kind === "ok") setSelected((prev) => { const n = new Set(prev); n.delete(g.id); return n; });
    }
    setStates((prev) => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, v.kind === "waiting" ? ({ kind: "error", text: "No se intentó." } as RowState) : v])));
    setRunning(false);
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header className="space-y-1">
        <Link href="/dashboard/pedidos" className="text-sm text-ink-500 hover:text-ink-900">← Master de Pedidos</Link>
        <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em] text-ink-900">Renovar registros Shalom</h1>
        <p className="max-w-3xl text-sm text-ink-500">
          Guías creadas desde Kapta cuya caja sigue en el almacén (pendiente de envío). Renovar crea en Shalom una guía nueva con los
          mismos datos y la <strong className="font-semibold text-ink-700">misma clave de recojo</strong>, y la escribe en la misma salida:
          cambian el número de guía y el código. Shalom no deja repetir la clave del día anterior: las guías creadas ayer salen con
          una clave nueva, y la fila lo avisa. Después hay que <strong className="font-semibold text-ink-700">reimprimir el rótulo</strong>.
        </p>
      </header>

      <Banner tone="warn" title="Cada guía renovada es una guía nueva en Shalom">
        Renueva solo las cajas que no se dejaron en agencia porque su registro venció. Una guía que ya se dejó en agencia no se renueva.
      </Banner>

      {loadError && <Banner tone="crit" role="alert">{loadError}</Banner>}
      {sessionMsg && <Banner tone="warn" role="alert">{sessionMsg}</Banner>}

      {stores.size > 0 && (
        <section aria-label="Sesión de Shalom por tienda" className="flex flex-wrap gap-2">
          {[...stores.entries()].map(([id, s]) => (
            <div key={id} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm ring-1 ring-line">
              <span className="font-semibold text-ink-900">{s.name}</span>
              <span className="text-ink-500">{s.count} guías</span>
              {s.ready ? (
                <Badge tone="ok">Sesión Shalom activa</Badge>
              ) : (
                <OpsButton size="sm" variant="secondary" disabled={connecting !== null || running} onClick={() => void connect(id)}>
                  {connecting === id ? "Conectando… (hasta 2 min)" : "Conectar con Shalom"}
                </OpsButton>
              )}
            </div>
          ))}
        </section>
      )}

      {guides === null && !loadError && <p className="text-sm text-ink-500">Cargando guías…</p>}

      {guides && guides.length === 0 && (
        <p className="rounded-lg bg-white px-4 py-6 text-center text-sm text-ink-500 ring-1 ring-line">
          No hay guías por renovar: ninguna guía creada desde Kapta está pendiente de envío en los últimos días.
        </p>
      )}

      {guides && guides.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm text-ink-700">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={allSelected}
                disabled={running}
                onChange={() => setSelected(allSelected ? new Set() : new Set(pendingIds))}
              />
              Seleccionar todas ({pendingIds.length})
            </label>
            <div className="flex items-center gap-3">
              {(done > 0 || failed > 0) && (
                <span className="text-sm text-ink-500">{done} renovadas{failed ? ` · ${failed} con error` : ""}</span>
              )}
              <OpsButton variant="primary" disabled={running || selected.size === 0} onClick={() => void renewSelected()}>
                {running ? "Renovando… no cierres esta pestaña" : `Renovar ${selected.size || ""} seleccionadas`.replace("  ", " ")}
              </OpsButton>
            </div>
          </div>

          <ul className="divide-y divide-line overflow-hidden rounded-lg bg-white ring-1 ring-line">
            {guides.map((g) => {
              const st = states[g.id];
              return (
                <li key={g.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                  <input
                    type="checkbox"
                    aria-label={`Renovar ${g.orderName ?? g.guideCode}`}
                    className={`${CHECKBOX} mt-0.5`}
                    checked={selected.has(g.id)}
                    disabled={running || st?.kind === "ok"}
                    onChange={() => setSelected((prev) => { const n = new Set(prev); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-ink-900">
                      {g.orderName ?? "Sin pedido"} <span className="font-normal text-ink-500">· {g.storeName}</span>
                    </p>
                    <p className="text-sm text-ink-500">
                      Guía {g.guideCode} · creada {fmt(g.createdAt)}{g.agency ? ` · ${g.agency}` : ""}
                    </p>
                    {st?.kind === "running" && st.text && <p className="mt-1 text-sm text-ink-500">{st.text}</p>}
                    {st?.kind === "ok" && <p className="mt-1 text-sm text-ok-fg">Renovada: {st.text}</p>}
                    {st?.kind === "error" && <p className="mt-1 text-sm text-crit-fg">{st.text}</p>}
                  </div>
                  <div className="shrink-0 pt-0.5">
                    {st?.kind === "running" && <Badge tone="info">Renovando…</Badge>}
                    {st?.kind === "waiting" && <Badge>En cola</Badge>}
                    {st?.kind === "ok" && <Badge tone="ok">Renovada</Badge>}
                    {st?.kind === "error" && <Badge tone="crit">No se renovó</Badge>}
                  </div>
                </li>
              );
            })}
          </ul>

          {done > 0 && (
            <p className="text-sm text-ink-700">
              Reimprime los rótulos de las renovadas desde{" "}
              <Link href="/dashboard/pedidos/rotulos" className={opsButtonClass("ghost", "sm")}>Rótulos</Link>
            </p>
          )}
        </section>
      )}

      {olderCount > 0 && (
        <p className="text-sm text-ink-500">
          Hay {olderCount} guías más antiguas pendientes de envío que no se ofrecen: llevan más de una semana y conviene revisar primero
          si la caja sigue en el almacén.
        </p>
      )}
    </div>
  );
}
