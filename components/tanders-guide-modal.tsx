"use client";

import { useEffect, useState, useTransition } from "react";
import {
  createTandersGuide,
  loadTandersDraft,
  type TandersDraftView,
} from "@/app/dashboard/pedidos/tanders-actions";
import { mapsUrlFor, parseGeoLink } from "@/lib/geo-link";
import { Banner, FIELD, OpsButton } from "@/components/ops-ui";
import { TEXTAREA } from "@/components/settings-ui";
import { IconX } from "@/components/icons";
import { cn } from "@/components/ui";

/**
 * Crear una guía Tanders desde el drawer del Master.
 *
 * El flujo replica el formulario de tanders.app con los datos del pedido ya
 * puestos, salvo por una cosa: el punto del mapa. Tanders lo exige y Shopify no
 * entrega coordenadas, así que o el pedido ya tiene un punto confirmado o el
 * operador pega el enlace de Google Maps. Se muestra siempre el enlace al punto
 * elegido para que se pueda verificar ANTES de despachar.
 *
 * Caja XXS y 100 g son fijos por decisión de la operación (no hay pesos por
 * producto en el catálogo), así que no se piden acá.
 */
export function TandersGuideModal({
  orderId,
  onClose,
  onCreated,
}: {
  orderId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [draft, setDraft] = useState<TandersDraftView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [destination, setDestination] = useState("");
  const [mapLink, setMapLink] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [amount, setAmount] = useState("0");
  const [note, setNote] = useState("");
  const [motivo, setMotivo] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ code: string; labelUrl?: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await loadTandersDraft(orderId);
      if (!alive) return;
      if ("error" in res) {
        setLoadError(res.error);
        return;
      }
      const d = res.draft;
      setDraft(d);
      setDestination(d.destination);
      setName(d.recipientName ?? "");
      setPhone(d.recipientPhone ?? "");
      setAmount(String(d.collectionAmount));
      setNote(d.note);
    })();
    return () => {
      alive = false;
    };
  }, [orderId]);

  // El punto vigente: lo pegado gana sobre lo guardado, igual que en el servidor.
  const pasted = mapLink.trim() ? parseGeoLink(mapLink) : null;
  const point =
    pasted?.ok === true
      ? pasted.point
      : draft?.latitude != null && draft.longitude != null
        ? { lat: draft.latitude, lng: draft.longitude }
        : null;
  const pointError = pasted && !pasted.ok ? pasted.error : null;

  const blocked = (draft?.blockers.length ?? 0) > 0;
  // Con otra salida viva, en Lima no se bloquea: se pide el motivo (MOM §23).
  const faltaMotivo = Boolean(draft?.salidaAdicional) && !motivo.trim();
  const canSubmit = Boolean(
    draft && !blocked && !faltaMotivo && point && !pointError && !pending && !created,
  );

  function submit() {
    start(async () => {
      const res = await createTandersGuide(orderId, {
        destination,
        mapLink: mapLink.trim() || undefined,
        recipientName: name,
        recipientPhone: phone,
        collectionAmount: Number(amount) || 0,
        note,
        motivoSalidaAdicional: draft?.salidaAdicional ? motivo : null,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      setError(null);
      setCreated({ code: res.guideCode ?? "", labelUrl: res.labelUrl });
      onCreated();
    });
  }

  return (
    // El modal se monta DENTRO del drawer, que cierra al hacer click en su
    // fondo: sin frenar la propagación, cerrar el modal cerraría también el
    // pedido y el operador perdería el contexto.
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-900/30 p-4"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tanders-guia-titulo"
        onClick={(e) => e.stopPropagation()}
        className="max-h-full w-full max-w-lg overflow-y-auto overscroll-contain rounded-lg bg-white shadow-pop"
      >
        {/* Mundo de operación (DESIGN.md › Ficha del pedido, 28-11-2026). */}
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-white px-5 pb-3 pt-4">
          <div className="min-w-0">
            <h2 id="tanders-guia-titulo" className="text-lg font-semibold leading-7 text-ink-900">
              Crear guía Tanders
            </h2>
            <p className="text-[13px] leading-5 text-ink-500">
              {draft?.orderName ?? "Pedido"} · Caja XXS · 100 g
            </p>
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

        {loadError && (
          <div className="px-5 py-4">
            <Banner tone="crit" role="alert">
              {loadError}
            </Banner>
          </div>
        )}

        {!draft && !loadError && <p className="px-5 py-4 text-sm text-ink-500">Cargando…</p>}

        {draft && (
          <div className="space-y-4 px-5 py-4">
            {draft.blockers.map((b) => (
              <Banner key={b} tone="crit">
                {b}
              </Banner>
            ))}
            {draft.warnings.map((w) => (
              <Banner key={w} tone="warn">
                {w}
              </Banner>
            ))}

            {/* OTRA SALIDA VIVA EN LIMA. No es un bloqueo: el MOM permite varias
                salidas a la vez (principio 7, §9) y exige el motivo por escrito.
                Antes decía «anúlala antes de crear otra», y con la caja en la
                calle no había cómo. */}
            {draft.salidaAdicional && !created && (
              <div className="rounded-lg bg-warn-wash px-4 py-3 text-sm text-ink-700">
                <p className="font-medium leading-5 text-warn-fg">{draft.salidaAdicional}</p>
                <textarea
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  rows={2}
                  aria-label="Motivo de la salida adicional"
                  placeholder="Ej. Grupo GF no lo entregó hoy; sale mañana por Tanders sin esperar su reporte."
                  className={cn(TEXTAREA, "mt-2")}
                />
                <p className="mt-1.5 text-[13px] leading-5 text-ink-700">
                  Queda registrado en el pedido. Si la otra salida termina entregando, hay que
                  cancelar esta.
                </p>
              </div>
            )}

            {created ? (
              <Banner
                tone="ok"
                role="status"
                title={
                  <>
                    Guía creada: <span className="font-mono">{created.code}</span>
                  </>
                }
              >
                {created.labelUrl ? (
                  <a
                    href={created.labelUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block font-medium text-brand-700 underline underline-offset-4"
                  >
                    Abrir etiqueta PDF ↗
                  </a>
                ) : (
                  <p>La etiqueta todavía no está disponible; se puede descargar desde tanders.app.</p>
                )}
                <OpsButton size="sm" onClick={onClose} className="mt-3 pointer-coarse:h-11">
                  Cerrar
                </OpsButton>
              </Banner>
            ) : (
              <>
                <Field label="Origen">
                  <p className="rounded-lg bg-wash px-3 py-2 text-sm text-ink-700">
                    {draft.originAddress ?? "— sin configurar —"}
                  </p>
                </Field>

                <Field label="Dirección de destino">
                  <input
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    className={FIELD}
                    placeholder="Av. Ejemplo 123, Ate, Lima, Perú"
                  />
                </Field>

                <Field
                  label="Punto en el mapa"
                  hint="Busca la dirección en Google Maps y pega el enlace. Tanders no acepta solo el texto."
                >
                  <input
                    value={mapLink}
                    onChange={(e) => setMapLink(e.target.value)}
                    className={FIELD}
                    placeholder="https://www.google.com/maps/… o -12.054714, -76.956875"
                  />
                  {pointError && <p className="mt-1.5 text-[13px] leading-5 text-crit-fg">{pointError}</p>}
                  {!pointError && point && (
                    <p className="mt-1.5 text-[13px] leading-5 tabular-nums text-ink-500">
                      {point.lat.toFixed(6)}, {point.lng.toFixed(6)} ·{" "}
                      <a
                        href={mapsUrlFor(point)}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-brand-700 underline underline-offset-4"
                      >
                        verificar en el mapa ↗
                      </a>
                      {!mapLink.trim() && draft.geoSource ? ` · fuente: ${draft.geoSource}` : ""}
                    </p>
                  )}
                  {!point && !pointError && (
                    <p className="mt-1.5 text-[13px] leading-5 text-crit-fg">
                      Sin punto no se puede crear la guía.
                    </p>
                  )}
                </Field>

                <div className="grid grid-cols-2 gap-3">
                  <Field label="Destinatario">
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className={FIELD}
                    />
                  </Field>
                  <Field label="Teléfono">
                    <input
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className={FIELD}
                      placeholder="981535978"
                    />
                  </Field>
                </div>

                <Field label="Monto a cobrar al destinatario (S/)">
                  <input
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    inputMode="decimal"
                    className={FIELD}
                  />
                </Field>

                <Field
                  label="Nota interna"
                  hint="Precargada al abrir: referencia, nota del pedido, número de pedido, productos y datos de cobro. Corrígela si hace falta."
                >
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={7}
                    className={TEXTAREA}
                    placeholder="Esquina con la av. Urubamba"
                  />
                </Field>

                {error && (
                  <Banner tone="crit" role="alert">
                    {error}
                  </Banner>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <OpsButton variant="ghost" onClick={onClose}>
                    Cancelar
                  </OpsButton>
                  <OpsButton variant="primary" onClick={submit} disabled={!canSubmit}>
                    {pending ? "Creando…" : "Crear guía"}
                  </OpsButton>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-[13px] font-medium leading-5 text-ink-700">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-[13px] leading-5 text-ink-500">{hint}</p>}
    </div>
  );
}
