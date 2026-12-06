"use client";

import { ADELANTO_MINIMO_LABEL } from "@/lib/adelanto-minimo";
import { useState, useTransition } from "react";
import Link from "next/link";
import {
  createManualRouteOutput,
  type ManualRouteCourier,
} from "@/app/dashboard/pedidos/actions";
import { limaTodayKey } from "@/lib/shipments";
import type { RouteCandidate } from "@/lib/order-route-plan";
import {
  DISTRICT_MISMATCH_BLOCK_REASON,
  DistrictMismatchWarning,
  useDistrictMismatchCheck,
} from "@/components/district-mismatch-warning";
import { Banner, FIELD, OpsButton, opsButtonClass } from "@/components/ops-ui";
import { Field, TEXTAREA } from "@/components/settings-ui";
import { IconX } from "@/components/icons";
import { cn } from "@/components/ui";

export function ManualRouteOutputModal({
  orderId,
  route,
  activeOutputs,
  onClose,
  onCreated,
}: {
  orderId: string;
  route: RouteCandidate & { key: ManualRouteCourier };
  activeOutputs: number;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [dispatchDate, setDispatchDate] = useState(limaTodayKey());
  const [note, setNote] = useState("");
  const [olvaTracking, setOlvaTracking] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    notice: string;
    outputCode: string;
    labelUrl: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();
  // «Distrito por revisar» (MOM §19.0.3): la guía de Olva lleva el distrito.
  const districtCheck = useDistrictMismatchCheck(route.key === "olva" ? orderId : null);

  function create() {
    startTransition(async () => {
      const result = await createManualRouteOutput(orderId, {
        courier: route.key,
        dispatchDate,
        note,
        ...(route.key === "olva" && olvaTracking.trim() ? { olvaTracking: olvaTracking.trim() } : {}),
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      setError(null);
      setCreated({
        notice: result.notice ?? "Salida creada.",
        outputCode: result.outputCode ?? "Salida creada",
        labelUrl: result.labelUrl ?? "#",
      });
      onCreated();
    });
  }

  // Mundo de operación (DESIGN.md › Ficha del pedido, 28-11-2026): velo de tinta,
  // hoja de 8 px con sombra de popover, cabecera con hairline y avisos en Banner.
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-900/30 p-4 sm:p-8" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="salida-manual-titulo"
        className="w-full max-w-lg rounded-lg bg-white shadow-pop"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 pb-3 pt-4">
          <div className="min-w-0">
            <h2 id="salida-manual-titulo" className="text-lg font-semibold leading-7 text-ink-900">
              Nueva salida · {route.label}
            </h2>
            <p className="text-[13px] leading-5 text-ink-500">Kapta generará un rótulo interno y un QR único para esta caja.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-wash hover:text-ink-900 pointer-coarse:size-11"
          >
            <IconX aria-hidden className="size-4" />
          </button>
        </header>

        {created ? (
          <div className="space-y-3 px-5 py-4">
            <Banner tone="ok" role="status" title={<span className="font-mono">{created.outputCode}</span>}>
              {created.notice}
            </Banner>
            <a
              href={created.labelUrl}
              target="_blank"
              rel="noreferrer"
              className={opsButtonClass("primary", "lg", "w-full")}
            >
              Imprimir rótulo con QR
            </a>
            {/* Recién impreso el rótulo, lo que sigue es armar la caja y
                escanearla; la ruta se decide después, en la mesa. */}
            <Link href="/dashboard/pedidos/almacen" className={opsButtonClass("secondary", "lg", "w-full")}>
              Ir al Almacén a escanear
            </Link>
          </div>
        ) : (
          <div className="space-y-4 px-5 py-4">
            {activeOutputs > 0 && (
              <Banner tone="warn">
                Este pedido tiene {activeOutputs} salida{activeOutputs === 1 ? "" : "s"} activa{activeOutputs === 1 ? "" : "s"}. La nueva caja tendrá otro QR; debes escribir por qué sale en paralelo.
              </Banner>
            )}
            {route.key === "olva" && <DistrictMismatchWarning orderId={orderId} check={districtCheck} />}
            {route.key === "olva" && (
              <Banner tone="info">
                Antes de crear Olva Agencia, el adelanto validado acumulado debe llegar como mínimo a {ADELANTO_MINIMO_LABEL}, salvo que el pedido ya esté pagado.
              </Banner>
            )}
            {route.key === "olva" && (
              // El tracking lo emite Olva en el mostrador y llega por correo,
              // casi siempre DESPUÉS de armar la caja: por eso es opcional aquí
              // y se puede registrar luego desde Salidas y guías. Con él, Kapta
              // consulta el estado en Olva sola (§12).
              <Field
                label="Tracking de Olva (opcional, si ya lo tienes)"
                htmlFor="salida-olva-tracking"
                hint="Como lo trae el correo de Olva («26-2552504») o su página («2552504 - 26»). Se puede registrar después."
              >
                <input
                  id="salida-olva-tracking"
                  type="text"
                  inputMode="numeric"
                  value={olvaTracking}
                  onChange={(event) => setOlvaTracking(event.target.value)}
                  placeholder="2552504-26"
                  className={cn(FIELD, "font-mono")}
                />
              </Field>
            )}
            <Field label="Fecha prevista de salida" htmlFor="salida-fecha">
              <input
                id="salida-fecha"
                type="date"
                value={dispatchDate}
                onChange={(event) => setDispatchDate(event.target.value)}
                className={cn(FIELD, "tabular-nums")}
              />
            </Field>
            <Field
              label={<>Motivo / coordinación {activeOutputs > 0 ? "(obligatorio)" : "(opcional)"}</>}
              htmlFor="salida-nota"
            >
              <textarea
                id="salida-nota"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={3}
                placeholder={activeOutputs > 0 ? "Ej.: salida anterior en retorno; cliente reconfirmó…" : "Horario, coordinación o indicación para el equipo…"}
                className={TEXTAREA}
              />
            </Field>
            <Banner tone="neutral">
              La salida quedará como <b className="font-semibold text-ink-900">Rótulo generado</b> y en custodia de la empresa. No se considera despachada hasta completar el doble cotejo.
            </Banner>
            {error && (
              <Banner tone="crit" role="alert">
                {error}
              </Banner>
            )}
            {districtCheck.blocking && (
              <p className="text-[13px] font-medium leading-5 text-warn-fg">{DISTRICT_MISMATCH_BLOCK_REASON}</p>
            )}
            <OpsButton
              variant="primary"
              size="lg"
              className="w-full"
              onClick={create}
              disabled={pending || !dispatchDate || (activeOutputs > 0 && !note.trim()) || districtCheck.blocking}
            >
              {pending ? "Creando salida…" : "Crear salida y QR"}
            </OpsButton>
          </div>
        )}
      </div>
    </div>
  );
}

