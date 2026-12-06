"use client";

// Ajustes › Meta Ads › «Estado de las cuentas» (owner, 06-12-2026).
//
// Lo que Meta dice ahora de cada cuenta guardada (activa, deshabilitada y por
// qué), leído en vivo con el token de la tienda, junto a lo que la cuenta
// entregó en los últimos 30 días según el historial de Kapta. Así se ve de un
// vistazo la cuenta que suma al ROAS y al CPA sin gastar nada. Solo lectura.

import { useCallback, useEffect, useState, useTransition } from "react";
import { Badge, Banner, OpsButton, Skeleton } from "@/components/ops-ui";
import { HELP, ROW } from "@/components/settings-ui";
import { cn } from "@/components/ui";
import {
  getStoreMetaAccountStatuses,
  type MetaAccountStatusReport,
} from "@/app/dashboard/[storeId]/settings/actions";
import { metaAccountStatusView, type MetaAccountStatusView, type MetaAccountTone } from "@/lib/meta-marketing";

type AccountRow = MetaAccountStatusReport["accounts"][number];

/** Primero lo que necesita atención; dentro de cada tono, el orden guardado. */
const SEVERITY: Record<MetaAccountTone, number> = { crit: 0, warn: 1, neutral: 2, ok: 3 };

const DETAIL_TEXT: Record<MetaAccountTone, string> = {
  crit: "text-crit-fg",
  warn: "text-warn-fg",
  neutral: "text-ink-700",
  ok: "text-ink-700",
};

function viewOf(account: AccountRow): MetaAccountStatusView {
  if (!account.accessible) {
    return {
      label: "Sin acceso",
      tone: "crit",
      detail: "El token de la tienda ya no ve esta cuenta: Kapta no puede leer su estado ni su gasto.",
    };
  }
  return metaAccountStatusView(account.status, account.disableReason);
}

function money(amount: number, currency: string): string {
  // «US$», como en el resto del panel: Intl en es-PE escribe «USD 12,754».
  if (currency.toUpperCase() === "USD") return `US$\u00a0${Math.round(amount).toLocaleString("es-PE")}`;
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${Math.round(amount).toLocaleString("es-PE")} ${currency}`;
  }
}

function dayLabel(date: string): string {
  return new Intl.DateTimeFormat("es-PE", { day: "numeric", month: "short", timeZone: "UTC" })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(".", "");
}

/** Lo que entregó la cuenta en el historial de Kapta, en una línea. */
function deliveryText(account: AccountRow): string | null {
  const d = account.delivery;
  if (!d) return null;
  if (!d.lastDate) return "Sin entrega en 30 días";
  const spend = d.spend == null ? "gasto en varias monedas" : d.currency ? money(d.spend, d.currency) : `${d.spend}`;
  return `${spend} en 30 días · último día ${dayLabel(d.lastDate)}`;
}

export function MetaAccountStatusList({ storeId, savedKey }: { storeId: string; /** Cambia al guardar otra selección. */ savedKey: string }) {
  const [report, setReport] = useState<MetaAccountStatusReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(() => {
    start(async () => {
      const res = await getStoreMetaAccountStatuses(storeId);
      if ("error" in res) {
        setError(res.error);
        setReport(null);
        return;
      }
      setError(null);
      setReport(res);
    });
  }, [storeId]);

  // Una consulta al abrir Ajustes y otra cada vez que cambia la selección guardada.
  useEffect(() => {
    load();
  }, [load, savedKey]);

  const rows = report
    ? report.accounts
        .map((account, index) => ({ account, view: viewOf(account), index }))
        .sort((a, b) => SEVERITY[a.view.tone] - SEVERITY[b.view.tone] || a.index - b.index)
    : [];
  const active = rows.filter((r) => r.view.tone === "ok").length;
  const blocked = rows.length - active;
  const idle = rows.filter((r) => r.account.delivery && !r.account.delivery.lastDate).length;

  return (
    <section aria-labelledby={`meta-estado-${storeId}`} aria-busy={pending}>
      <div className={cn(ROW, "flex flex-wrap items-start justify-between gap-3")}>
        <div className="min-w-0 flex-1 basis-64">
          <h4 id={`meta-estado-${storeId}`} className="text-sm font-semibold leading-5 text-ink-900">
            Estado de las cuentas
          </h4>
          <p className={cn(HELP, "mt-0.5")}>
            Lo que Meta dice ahora de cada cuenta guardada, con el token de la tienda, y lo que entregó en los últimos
            30 días según el historial de Kapta.
          </p>
          {report && (
            <p className="mt-1.5 text-[13px] font-medium leading-5 tabular-nums text-ink-700" aria-live="polite">
              {active === 1 ? "1 activa" : `${active} activas`}
              {blocked > 0 && ` · ${blocked} con problema`}
              {idle > 0 && ` · ${idle === 1 ? "1 sin entrega" : `${idle} sin entrega`} en 30 días`}
            </p>
          )}
        </div>
        <OpsButton size="sm" onClick={load} disabled={pending} className="pointer-coarse:h-11">
          {pending ? "Consultando Meta…" : "Actualizar"}
        </OpsButton>
      </div>

      {error && (
        <div className={cn(ROW, "pt-0")}>
          <Banner tone="crit" role="alert" title="No se pudo leer el estado">
            {error}
          </Banner>
        </div>
      )}

      {!report && !error && (
        <ul aria-label="Cargando el estado de las cuentas" className="divide-y divide-line border-t border-line">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-5 w-20" />
            </li>
          ))}
        </ul>
      )}

      {report && (
        <>
          {report.deliveryError && (
            <div className={cn(ROW, "pt-0")}>
              <Banner tone="warn" role="status">
                El historial de Kapta no se pudo leer ({report.deliveryError}); el estado de Meta sí está al día.
              </Banner>
            </div>
          )}
          <ul className="divide-y divide-line border-t border-line">
            {rows.map(({ account, view }) => {
              const delivery = deliveryText(account);
              return (
                <li key={account.id} className="px-4 py-3 sm:px-5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 truncate text-sm font-medium leading-5 text-ink-900">{account.name}</p>
                    <Badge tone={view.tone} className="shrink-0">
                      {view.label}
                    </Badge>
                  </div>
                  {/* En el teléfono, el id y la entrega van uno bajo el otro:
                      lado a lado se pisaban a 390 px (06-12-2026). */}
                  <div className="mt-0.5 flex flex-col gap-x-4 sm:flex-row sm:items-baseline sm:justify-between">
                    <p className="min-w-0 truncate text-[13px] leading-5 tabular-nums text-ink-500">
                      {account.id}
                      {account.currency ? ` · ${account.currency}` : ""}
                    </p>
                    {delivery && (
                      <p
                        className={cn(
                          "text-[13px] leading-5 tabular-nums sm:shrink-0 sm:whitespace-nowrap sm:text-right",
                          account.delivery?.lastDate ? "text-ink-700" : "font-medium text-warn-fg",
                        )}
                      >
                        {delivery}
                      </p>
                    )}
                  </div>
                  {view.tone !== "ok" && view.detail && (
                    <p className={cn("mt-1 text-pretty text-[13px] leading-5", DETAIL_TEXT[view.tone])}>{view.detail}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
