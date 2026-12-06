"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  connectShalomSession,
  createShalomGuide,
  registerManualShalomGuide,
  loadShalomAgency,
  loadShalomDraft,
  loadShalomProducts,
  lookupShalomPerson,
  quoteShalomTariff,
  searchShalomAgencies,
  type ShalomDraftView,
} from "@/app/dashboard/pedidos/shalom-actions";
import {
  documentError,
  needsCustomDimensions,
  pickupCodeError,
  preferredShalomProductId,
  sessionStaleAt as staleAtFrom,
  sessionTimerDelay,
  shalomSubmitMissing,
  MIN_OVERRIDE_REASON,
  shalomAirRoute,
  defaultAirChoice,
  effectiveAirRoute,
  DEFAULT_DECLARACION,
  DEFAULT_PAYER,
} from "@/lib/shalom/draft";
import {
  DECLARACIONES_JURADAS,
  type DeclaracionJurada,
  type ShalomAgency,
  type ShalomDocumentType,
  type ShalomPayer,
  type ShalomProduct,
} from "@/lib/shalom/types";
import { Banner, CHECKBOX, FIELD, FIELD_BOX, OpsButton } from "@/components/ops-ui";
import { TEXTAREA } from "@/components/settings-ui";
import { IconX } from "@/components/icons";
import { cn } from "@/components/ui";

/**
 * Crear una preguía de Shalom desde el drawer del Master.
 *
 * El orden de la pantalla sigue el de la API, que no es arbitrario:
 *
 *  1. CONECTAR. El wrapper hace un login real contra pro.shalom.pe y tarda hasta
 *     2 minutos la primera vez. Es un paso visible y con su propio aviso porque
 *     si no, parece que la aplicación se colgó. Dura 2 h: la segunda guía del
 *     día no lo vuelve a pagar.
 *  2. AGENCIA DE DESTINO. Se busca por texto; solo pide la API key, así que
 *     funciona incluso antes de conectar.
 *  3. DESTINATARIO. Shalom lo identifica por documento y el pedido no lo trae
 *     (Shopify no pide DNI). Al escribirlo se consulta /v1/persons/search y, si
 *     el cliente ya envió antes por Shalom, se rellenan nombre y apellidos.
 *  4. PAQUETE. El catálogo es por cuenta, así que se lista en vivo.
 *
 * La clave de recojo NO se pide ni se muestra: la genera el servidor y va
 * cifrada a la tabla de siempre. Quien crea la guía no necesita verla — se
 * revela desde la salida Shalom cuando el cobro está validado, con auditoría.
 * Solo un rol que ya puede ver claves la ve acá.
 */
export function ShalomGuideModal({
  orderId,
  initialMode = "api",
  onClose,
  onCreated,
}: {
  orderId: string;
  initialMode?: "api" | "manual";
  onClose: () => void;
  onCreated: () => void;
}) {
  const [draft, setDraft] = useState<ShalomDraftView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Sesión. Se guarda CUÁNDO vence, no un «sí/no»: dura 2 h y el modal puede
  // seguir abierto después. Al vencer, el modal lo dice y vuelve a ofrecer
  // «Conectar con Shalom» en vez de dejar un botón que falla al pulsarlo.
  // El instante es del reloj del navegador, pero sale de la DURACIÓN que dio
  // el servidor (`sessionMsLeft`/`msLeft`), contada desde que llegó: un reloj
  // del equipo adelantado no puede dar por vencida una sesión viva.
  const [sessionStaleAt, setSessionStaleAt] = useState<number | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionCheck, setSessionCheck] = useState(0);
  const sessionReady = sessionStaleAt != null && !sessionExpired;
  const [connecting, setConnecting] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  // Agencia de destino
  const [agencyQuery, setAgencyQuery] = useState("");
  const [agencies, setAgencies] = useState<ShalomAgency[]>([]);
  const [agencySearching, setAgencySearching] = useState(false);
  const [agency, setAgency] = useState<ShalomAgency | null>(null);
  /**
   * La agencia prellenada llega del cobro con id y nombre y nada más. Mientras
   * el directorio no la complete no se puede decir nada de la vía aérea, y
   * decirlo antes de tiempo sería afirmar un «no vuela» que no consta.
   */
  const [agencyDetailing, setAgencyDetailing] = useState(false);

  // Destinatario
  const [documentType, setDocumentType] = useState<ShalomDocumentType>("DNI");
  const [documentValue, setDocumentValue] = useState("");
  const [name, setName] = useState("");
  const [lastName, setLastName] = useState("");
  const [surName, setSurName] = useState("");
  const [phone, setPhone] = useState("");
  const [personNotice, setPersonNotice] = useState<string | null>(null);

  // Paquete
  const [products, setProducts] = useState<ShalomProduct[]>([]);
  const [productId, setProductId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [payer, setPayer] = useState<ShalomPayer>(DEFAULT_PAYER);
  const [declaracion, setDeclaracion] = useState<DeclaracionJurada>(DEFAULT_DECLARACION);
  const [dims, setDims] = useState({ weight_kg: "", height_m: "", length_m: "", width_m: "" });
  const [pickupCode, setPickupCode] = useState("");

  const [quote, setQuote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // El error rojo de abajo vino de la sesión («No hay sesión de Shalom
  // activa…» o Shalom rechazando el token): al reconectar se borra, para que
  // no siga diciendo que no hay sesión debajo de «✓ Conectado».
  const errorFromSession = useRef(false);
  const [created, setCreated] = useState<{ notice: string; code: string } | null>(null);
  const [pending, start] = useTransition();

  // Contingencia: la guía ya fue creada en pro.shalom.pe y solo se vincula.
  // Este modo no usa sesión ni llama al API de creación.
  const [mode, setMode] = useState<"api" | "manual">(initialMode);
  const [manualGuideCode, setManualGuideCode] = useState("");
  const [manualCodigo, setManualCodigo] = useState("");
  const [manualPickupCode, setManualPickupCode] = useState("");
  const [manualAgency, setManualAgency] = useState("");
  const [manualSerie, setManualSerie] = useState("");
  const [manualOseId, setManualOseId] = useState("");
  const [manualOrderId, setManualOrderId] = useState("");

  // ── Carga inicial ─────────────────────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await loadShalomDraft(orderId);
      if (!alive) return;
      if ("error" in res) {
        setLoadError(res.error);
        return;
      }
      const d = res.draft;
      setDraft(d);
      setSessionStaleAt(d.sessionReady ? staleAtFrom(d.sessionMsLeft, Date.now()) : null);
      setAgencyQuery(d.agencyQuery);
      setName(d.receiverName);
      setLastName(d.receiverLastName);
      setSurName(d.receiverSurName);
      setPhone(d.receiverPhone ?? "");
      setProductId(d.defaultProductId);
      if (d.pickupCode) setPickupCode(d.pickupCode);

      // Lo apuntado al registrar el pago (0073). Es el punto de todo esto: quien
      // cobró tenía a la clienta al teléfono; quien crea la guía, no. Puede venir
      // a medias —el DNI sí y la agencia no—, así que cada campo se rellena por
      // separado y todos quedan editables: es un adelanto, no una imposición.
      if (d.prefilledDocument) {
        setDocumentValue(d.prefilledDocument);
        if (d.prefilledDocumentType) setDocumentType(d.prefilledDocumentType);
      }
      if (d.prefilledTerminalId) {
        // Se pinta ya con lo guardado —el modal no espera a nadie— y se
        // completa después con el directorio: `aereo`, `origenes_aereos` y
        // `reparto_habilitado` no están en nuestra base, y sin ellos la vía
        // aérea no se puede ni ofrecer ni descartar.
        setAgency({
          id: d.prefilledTerminalId,
          nombre: d.prefilledTerminalName ?? `Agencia ${d.prefilledTerminalId}`,
        });
        // Con la agencia ya elegida no hace falta gastar una búsqueda del cupo
        // compartido solo para volver a encontrar lo que ya sabemos.
        setAgencyQuery("");
        setAgencyDetailing(true);
        void loadShalomAgency(d.storeId, d.prefilledTerminalId).then((res) => {
          if (!alive) return;
          setAgencyDetailing(false);
          // Un fallo aquí no es motivo para tocar nada: la agencia elegida
          // sigue siendo válida y la vía aérea se queda en «no consta», que es
          // exactamente lo que sabemos.
          if ("error" in res) return;
          setAgency((prev) => (prev && prev.id === res.agency.id ? res.agency : prev));
        });
      }
      setManualAgency(d.prefilledTerminalName ?? "");
    })();
    return () => {
      alive = false;
    };
  }, [orderId]);

  const storeId = draft?.storeId ?? null;

  // ── Vencimiento de la sesión ──────────────────────────────────────────────
  // Un temporizador hasta el instante en que el servidor dejaría de darla por
  // buena (con el margen de `sessionIsFresh`). Al dispararse vuelve a mirar en
  // vez de darla por vencida a ciegas: el plazo va acotado a lo que acepta
  // `setTimeout` (`sessionTimerDelay`). Si el equipo se durmió, llega tarde, y
  // ahí no frena nada: el servidor decide y devuelve `sessionExpired`.
  useEffect(() => {
    if (sessionStaleAt == null || sessionExpired) return;
    const delay = sessionTimerDelay(sessionStaleAt, Date.now());
    if (delay <= 0) {
      setSessionExpired(true);
      return;
    }
    const t = setTimeout(() => setSessionCheck((n) => n + 1), delay);
    return () => clearTimeout(t);
  }, [sessionStaleAt, sessionExpired, sessionCheck]);

  // ── Búsqueda de agencias (con rebote: el rate limit son 60/min) ───────────
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (mode !== "api" || !storeId || agency) return;
    const q = agencyQuery.trim();
    if (q.length < 2) {
      setAgencies([]);
      return;
    }
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setAgencySearching(true);
      void searchShalomAgencies(storeId, q).then((res) => {
        if (cancelled) return;
        setAgencySearching(false);
        if ("error" in res) {
          errorFromSession.current = false;
          setError(res.error);
          return;
        }
        setAgencies(res.agencies);
      });
    }, 450);
    return () => {
      cancelled = true;
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [agencyQuery, storeId, agency, mode]);

  // ── Productos: en cuanto hay sesión ───────────────────────────────────────
  useEffect(() => {
    if (!storeId || !sessionReady || products.length > 0) return;
    void loadShalomProducts(storeId).then((res) => {
      if ("error" in res) return; // No es bloqueante: se puede escribir el id.
      setProducts(res.products);
      // Decisión operativa: Shalom siempre abre en Caja Paquete XXS. La
      // operadora puede cambiarlo para una excepción, pero no debe heredar
      // SOBRE ni otra preferencia antigua de la tienda.
      setProductId((current) => preferredShalomProductId(res.products, current));
    });
  }, [storeId, sessionReady, products.length]);

  const connect = useCallback(() => {
    if (!storeId) return;
    setConnecting(true);
    setSessionError(null);
    void connectShalomSession(storeId).then((res) => {
      setConnecting(false);
      if ("error" in res) {
        setSessionError(res.error);
        return;
      }
      setSessionStaleAt(staleAtFrom(res.msLeft, Date.now()));
      setSessionExpired(false);
      if (errorFromSession.current) {
        errorFromSession.current = false;
        setError(null);
      }
    });
  }, [storeId]);

  // ── Autocompletar destinatario por documento ──────────────────────────────
  const docErr = documentValue.trim() ? documentError(documentType, documentValue) : null;

  function lookupDocument() {
    if (!storeId || docErr) return;
    setPersonNotice(null);
    void lookupShalomPerson(storeId, documentValue.trim(), documentType).then((res) => {
      if ("error" in res) {
        setPersonNotice(res.error);
        return;
      }
      if (!res.person) {
        setPersonNotice("No figura en Shalom Pro: se registrará con los datos de abajo.");
        return;
      }
      setName(res.person.name || name);
      setLastName(res.person.lastName || lastName);
      setSurName(res.person.surName || surName);
      if (res.person.phone) setPhone(res.person.phone);
      setPersonNotice("Ya registrado en Shalom Pro: se reusan sus datos.");
    });
  }

  function fetchQuote() {
    if (!storeId || !agency) return;
    setQuote(null);
    void quoteShalomTariff(storeId, {
      destinyTerminalId: agency.id,
      productId: productId ?? undefined,
    }).then((res) => {
      if ("error" in res) {
        setQuote(res.error);
        return;
      }
      setQuote(
        res.price != null
          ? `${res.currency} ${res.price.toFixed(2)} para el paquete elegido.`
          : `Sin precio puntual; tarifas: ${Object.entries(res.breakdown)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ")}`,
      );
    });
  }

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === productId) ?? null,
    [products, productId],
  );
  const wantsDims = needsCustomDimensions(selectedProduct?.title);
  // `aereo` en la agencia dice que ELLA vuela, no que haya vuelo desde nuestro
  // origen: eso lo dice `origenes_aereos`. Ver shalomAirRoute.
  // Las agencias a las que Shalom ya contestó «sin vuelo desde tu origen» al
  // crear (04-11-2026, isShalomAirRouteRejection): su respuesta manda sobre lo
  // que el directorio no aclaró, y la casilla queda bloqueada en tierra.
  const [airRejected, setAirRejected] = useState<ReadonlySet<number>>(() => new Set());
  const air = effectiveAirRoute(
    shalomAirRoute(agency, draft?.originTerminalId ?? null),
    agency ? airRejected.has(agency.id) : false,
  );
  const [overrideReason, setOverrideReason] = useState("");
  const [aereo, setAereo] = useState(false);
  // Vía aérea por defecto (03-11-2026, ver defaultAirChoice). Se marca UNA vez
  // por agencia, cuando su ficha del directorio ya llegó: antes de eso la ruta
  // es «no consta» y la casilla se marcaría para desmarcarse sola un instante
  // después. Lo que la persona cambie a mano después ya no se pisa.
  const airDefaultedFor = useRef<number | null>(null);
  const airDefault = defaultAirChoice(air);
  useEffect(() => {
    if (!agency || agencyDetailing) return;
    if (airDefaultedFor.current === agency.id) return;
    airDefaultedFor.current = agency.id;
    setAereo(airDefault);
  }, [agency, agencyDetailing, airDefault]);
  // Lo que se manda: nunca aéreo en una ruta sin vuelo, aunque el estado
  // hubiera quedado marcado de una agencia anterior.
  const sendAereo = aereo && air.offered && air.fromOrigin !== "no";
  const canSeeKey = Boolean(draft?.pickupCode);
  const keyErr = canSeeKey && pickupCode ? pickupCodeError(pickupCode) : null;

  const blocked = (draft?.blockers.length ?? 0) > 0;
  const contingencyBlocked = (draft?.contingencyBlockers.length ?? 0) > 0;
  // Freno blando: deshabilita, pero se levanta escribiendo un motivo. El mínimo
  // existe porque "ok" o "." no explican nada a quien lea esto en un mes.
  const soft = draft?.softBlockers ?? [];
  const softHeld = soft.length > 0 && overrideReason.trim().length < MIN_OVERRIDE_REASON;
  // Lo que falta para poder pulsar «Crear guía», en palabras. Es LA condición
  // del botón (shalomSubmitMissing): si se dice, es porque frena; si frena, se
  // dice. En #KP202968 el botón estaba gris sin decir por qué y la operadora lo
  // atribuyó al aviso del pago, que no frenaba nada.
  // Los bultos tal como se mandan (`submit`): lo que se valida es lo que sale.
  const quantityToSend = Number(quantity) || 1;
  const missing = shalomSubmitMissing({
    loaded: Boolean(draft),
    blockers: draft?.blockers ?? [],
    softBlockers: soft,
    overrideReason,
    sessionReady,
    sessionExpired,
    originTerminalId: draft?.originTerminalId ?? null,
    destinyTerminalId: agency?.id ?? null,
    productId,
    quantity: quantityToSend,
    documentType,
    document: documentValue,
    name,
    lastName,
    phone,
    pickupCodeError: keyErr,
    pending,
    created: Boolean(created),
  });
  const canSubmit = missing.length === 0;
  const showMissing = !pending && !created && missing.length > 0;

  function submit() {
    if (!agency || !productId) return;
    start(async () => {
      const parsedDims =
        wantsDims && dims.weight_kg
          ? {
              weight_kg: Number(dims.weight_kg) || 0,
              height_m: Number(dims.height_m) || 0,
              length_m: Number(dims.length_m) || 0,
              width_m: Number(dims.width_m) || 0,
            }
          : null;

      const res = await createShalomGuide(orderId, {
        destinyTerminalId: agency.id,
        destinyTerminalName: agency.nombre,
        productId,
        quantity: quantityToSend,
        payer,
        declaracionJurada: declaracion,
        documentType,
        document: documentValue.trim(),
        name: name.trim(),
        lastName: lastName.trim(),
        surName: surName.trim(),
        phone: phone.trim(),
        overrideReason: overrideReason.trim() || null,
        aereo: sendAereo || undefined,
        dimensions: parsedDims,
        ...(canSeeKey && pickupCode ? { pickupCode } : {}),
      });
      if (res.error) {
        // La sesión la juzga el servidor; el modal solo le hace caso.
        if (res.sessionExpired) setSessionExpired(true);
        errorFromSession.current = Boolean(res.sessionExpired);
        if (res.airRouteRejected) {
          const rejectedId = agency.id;
          setAirRejected((prev) => new Set(prev).add(rejectedId));
          setAereo(false);
        }
        setError(res.error);
        return;
      }
      errorFromSession.current = false;
      setError(null);
      setCreated({ notice: res.notice ?? "", code: res.guideCode ?? "" });
      onCreated();
    });
  }

  function submitManual() {
    start(async () => {
      const res = await registerManualShalomGuide(orderId, {
        guideCode: manualGuideCode,
        codigo: manualCodigo,
        pickupCode: manualPickupCode,
        agencyBranch: manualAgency,
        serie: manualSerie,
        oseId: manualOseId,
        shalomOrderId: manualOrderId,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      setError(null);
      setCreated({ notice: res.notice ?? "", code: res.guideCode ?? manualGuideCode.trim() });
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
        aria-labelledby="shalom-guia-titulo"
        onClick={(e) => e.stopPropagation()}
        className="max-h-full w-full max-w-lg overflow-y-auto overscroll-contain rounded-lg bg-white shadow-pop"
      >
        {/* Mundo de operación (DESIGN.md › Ficha del pedido, 28-11-2026): velo de
            tinta, hoja de 8 px con sombra de popover y cabecera fija. */}
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-white px-5 pb-3 pt-4">
          <div className="min-w-0">
            <h2 id="shalom-guia-titulo" className="text-lg font-semibold leading-7 text-ink-900">
              Guía Shalom
            </h2>
            <p className="text-[13px] leading-5 text-ink-500">
              {draft?.orderName ?? "Pedido"}
              {draft?.originTerminalName ? ` · desde ${draft.originTerminalName}` : ""}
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
            {mode === "api" &&
              draft.blockers.map((b) => (
                <Banner key={b} tone="crit">
                  {b}
                </Banner>
              ))}
            {mode === "api" &&
              draft.warnings.map((w) => (
                <Banner key={w} tone="warn">
                  {w}
                </Banner>
              ))}

            {/* Freno blando: no es un aviso más ni un muro. Se explica, se pide
                el motivo, y el motivo queda con nombre en la línea de tiempo.
                El servidor exige lo mismo: el botón solo es la cortesía. */}
            {soft.length > 0 && !created && (
              <div className="space-y-3 rounded-lg bg-crit-wash px-4 py-3">
                {soft.map((b) => (
                  <p key={b} className="text-sm font-medium leading-5 text-crit-fg">
                    {b}
                  </p>
                ))}
                <label className="block">
                  <span className="text-[13px] font-medium leading-5 text-ink-700">
                    Motivo para crearla igual (queda registrado con tu nombre)
                  </span>
                  <textarea
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    rows={2}
                    placeholder="Ej.: la clienta pagó completo por transferencia, comprobante en el grupo"
                    className={cn(TEXTAREA, "mt-1.5")}
                  />
                  {softHeld && (
                    <span className="mt-1.5 block text-[13px] leading-5 text-crit-fg">
                      Escribe al menos {MIN_OVERRIDE_REASON} caracteres para poder crear la guía.
                    </span>
                  )}
                </label>
              </div>
            )}

            {created ? (
              <Banner
                tone="ok"
                role="status"
                title={
                  <>
                    Guía registrada: <span className="font-mono">{created.code}</span>
                  </>
                }
              >
                <p>{created.notice}</p>
                <OpsButton size="sm" onClick={onClose} className="mt-3 pointer-coarse:h-11">
                  Cerrar
                </OpsButton>
              </Banner>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-wash p-0.5 ring-1 ring-inset ring-line">
                  <button
                    type="button"
                    onClick={() => {
                      setMode("api");
                      setError(null);
                    }}
                    aria-pressed={mode === "api"}
                    className={cn(
                      "h-9 rounded-md px-3 text-[13px] font-semibold transition-[background-color,color,box-shadow] duration-150 pointer-coarse:h-11",
                      mode === "api" ? "bg-white text-ink-900 shadow-control ring-1 ring-line" : "text-ink-500 hover:text-ink-900",
                    )}
                  >
                    Crear con API
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("manual");
                      setError(null);
                    }}
                    aria-pressed={mode === "manual"}
                    className={cn(
                      "h-9 rounded-md px-3 text-[13px] font-semibold transition-[background-color,color,box-shadow] duration-150 pointer-coarse:h-11",
                      mode === "manual" ? "bg-white text-ink-900 shadow-control ring-1 ring-line" : "text-ink-500 hover:text-ink-900",
                    )}
                  >
                    Ya la creé en Shalom Pro
                  </button>
                </div>

                {mode === "manual" ? (
                  <div className="space-y-4">
                    <Banner tone="info" title="Modo contingencia">
                      No crea ni reintenta una guía. Vincula la que ya existe en Shalom Pro,
                      genera una salida y QR propios en Kapta y la sigue por su número cuando el
                      tracking de Shalom responda.
                    </Banner>

                    {/* La contingencia se salta los frenos del API —para eso
                        existe— pero no el de una salida ya viva: ahí el problema
                        no es la llamada, es que el pedido acabaría con dos
                        paquetes en la calle. */}
                    {/* La guía muerta (MOM §12): no frena; se dice qué va a pasar. */}
                    {!contingencyBlocked &&
                      draft?.deadGuideNotices.map((n) => (
                        <Banner key={n} tone="warn">
                          {n}
                        </Banner>
                      ))}
                    {contingencyBlocked && (
                      <Banner tone="crit">
                        {draft?.contingencyBlockers.map((b) => (
                          <p key={b}>{b}</p>
                        ))}
                      </Banner>
                    )}

                    <Field
                      label="Número de guía Shalom *"
                      hint="Es el número impreso que se usa para tracking. Debe copiarse exactamente de Shalom Pro."
                    >
                      <input
                        value={manualGuideCode}
                        onChange={(e) => setManualGuideCode(e.target.value)}
                        autoComplete="off"
                        className={cn(FIELD, "font-mono")}
                        placeholder="Ej. 009989001"
                      />
                    </Field>

                    <div className="grid grid-cols-2 gap-3">
                      <Field
                        label="Código Shalom"
                        hint="Código corto que aparece junto a la guía."
                      >
                        <input
                          value={manualCodigo}
                          onChange={(e) => setManualCodigo(e.target.value)}
                          autoComplete="off"
                          className={cn(FIELD, "font-mono")}
                          placeholder="Opcional"
                        />
                      </Field>
                      <Field
                        label="Clave de recojo"
                        hint="Se cifra; nunca aparece en la línea de tiempo."
                      >
                        <input
                          value={manualPickupCode}
                          onChange={(e) => setManualPickupCode(e.target.value.replace(/\D+/g, "").slice(0, 4))}
                          inputMode="numeric"
                          autoComplete="off"
                          className={cn(FIELD, "font-mono")}
                          placeholder="4 dígitos"
                        />
                      </Field>
                    </div>

                    <Field
                      label="Agencia de destino"
                      hint="Sirve para identificar dónde debe recoger el cliente; no afecta el tracking."
                    >
                      <input
                        value={manualAgency}
                        onChange={(e) => setManualAgency(e.target.value)}
                        className={FIELD}
                        placeholder="Ej. REQUE · CHICLAYO"
                      />
                    </Field>

                    <details className="rounded-lg bg-wash px-3 py-2">
                      <summary className="cursor-pointer text-[13px] font-medium leading-5 text-ink-700">
                        Identificadores adicionales (opcionales)
                      </summary>
                      <div className="mt-3 grid grid-cols-3 gap-2">
                        <Field label="Serie">
                          <input
                            value={manualSerie}
                            onChange={(e) => setManualSerie(e.target.value)}
                            className={cn(FIELD_BOX, "h-9 w-full px-2 text-[13px]")}
                            placeholder="v872"
                          />
                        </Field>
                        <Field label="OSE ID">
                          <input
                            value={manualOseId}
                            onChange={(e) => setManualOseId(e.target.value.replace(/\D+/g, ""))}
                            inputMode="numeric"
                            className={cn(FIELD_BOX, "h-9 w-full px-2 text-[13px]")}
                          />
                        </Field>
                        <Field label="ID orden">
                          <input
                            value={manualOrderId}
                            onChange={(e) => setManualOrderId(e.target.value.replace(/\D+/g, ""))}
                            inputMode="numeric"
                            className={cn(FIELD_BOX, "h-9 w-full px-2 text-[13px]")}
                          />
                        </Field>
                      </div>
                      <p className="mt-2 text-xs leading-4 text-ink-500">
                        OSE ID habilita el rótulo/comprobante; ID orden permite anular por API. No
                        son necesarios para el seguimiento por número de guía.
                      </p>
                    </details>

                    {!manualPickupCode && (
                      <Banner tone="warn">
                        Puedes vincular la guía sin clave, pero tendrás que registrarla después en
                        la credencial de esta salida, dentro de “Salidas y guías”.
                      </Banner>
                    )}

                    {error && (
                      <Banner tone="crit" role="alert">
                        {error}
                      </Banner>
                    )}

                    <div className="flex justify-end gap-2 pt-1">
                      <OpsButton variant="ghost" onClick={onClose}>
                        Cancelar
                      </OpsButton>
                      <OpsButton
                        variant="primary"
                        onClick={submitManual}
                        disabled={!manualGuideCode.trim() || pending || contingencyBlocked}
                      >
                        {pending ? "Vinculando…" : "Vincular guía externa"}
                      </OpsButton>
                    </div>
                  </div>
                ) : (
                  <>
                {/* 1. Sesión */}
                <div className="rounded-lg px-3 py-3 ring-1 ring-inset ring-line">
                  {sessionReady ? (
                    <p className="text-[13px] font-medium leading-5 text-ok-fg">
                      ✓ Conectado a Shalom Pro. La sesión dura 2 horas.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {sessionExpired && (
                        <p className="text-[13px] font-medium leading-5 text-warn-fg">
                          La sesión de Shalom venció: vuelve a conectar. Lo que ya llenaste se
                          conserva.
                        </p>
                      )}
                      <p className="text-[13px] leading-5 text-ink-700">
                        Hay que conectar la cuenta de Shalom Pro antes de crear la guía.{" "}
                        <strong className="font-semibold text-ink-900">La primera conexión tarda hasta 2 minutos</strong> porque Shalom hace
                        un inicio de sesión real; después queda lista por 2 horas.
                      </p>
                      <OpsButton
                        variant="primary"
                        size="sm"
                        onClick={connect}
                        disabled={connecting || !draft.configured}
                      >
                        {connecting ? "Conectando… (puede tardar 2 min)" : "Conectar con Shalom"}
                      </OpsButton>
                      {sessionError && <p role="alert" className="text-[13px] leading-5 text-crit-fg">{sessionError}</p>}
                    </div>
                  )}
                </div>

                {/* 2. Agencia de destino */}
                <Field
                  label="Agencia de destino"
                  hint="Búsqueda por texto sobre el directorio de Shalom (distrito, provincia o nombre de la agencia)."
                >
                  {agency ? (
                    <>
                    <div className="flex items-center justify-between gap-3 rounded-lg bg-wash px-3 py-2 text-sm">
                      <span>
                        <span className="font-medium text-ink-900">{agency.nombre}</span>{" "}
                        <span className="tabular-nums text-ink-500">#{agency.id}</span>
                        {agency.departamento ? (
                          <span className="block text-[13px] leading-5 text-ink-500">
                            {[agency.departamento, agency.provincia, agency.distrito]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        ) : null}
                      </span>
                      <button
                        onClick={() => {
                          setAgency(null);
                          setQuote(null);
                          setAereo(false);
                          airDefaultedFor.current = null;
                        }}
                        className="shrink-0 text-[13px] font-medium text-brand-700 underline-offset-4 hover:underline"
                      >
                        cambiar
                      </button>
                    </div>
                    {/* La agencia que viene del cobro se guarda con id y nombre;
                        el resto se está pidiendo al directorio. Un instante sin
                        casilla es mejor que una casilla que cambie sola. */}
                    {agencyDetailing && (
                      <p className="mt-2 text-[13px] text-ink-500">Consultando la agencia…</p>
                    )}
                    {agency.reparto_habilitado === false && (
                      <Banner tone="warn" className="mt-2">
                        Esta agencia es <strong className="font-semibold">solo recojo</strong>: no hace entrega a domicilio.
                        El cliente tiene que ir a recogerlo.
                      </Banner>
                    )}
                    {/* Vía aérea. Empieza marcada siempre que se pueda
                        (03-11-2026, defaultAirChoice); quien despacha la
                        desmarca para una excepción. Solo aparece si la agencia
                        vuela, y se bloquea si no hay ruta desde nuestro origen
                        — marcarla ahí sería pedir algo que no existe. */}
                    {!agencyDetailing && air.offered && (
                      <div className="mt-2 rounded-lg bg-info-wash px-3 py-2">
                        <label className="flex items-start gap-2 text-sm text-ink-900">
                          <input
                            type="checkbox"
                            checked={aereo}
                            disabled={air.fromOrigin === "no"}
                            onChange={(e) => setAereo(e.target.checked)}
                            className={cn(CHECKBOX, "mt-0.5")}
                          />
                          <span>
                            Enviar por <strong className="font-semibold">vía aérea</strong>
                            {air.fromOrigin === "yes" && (
                              <span className="block text-[13px] leading-5 text-info-fg">
                                Hay ruta aérea desde tu agencia de origen.
                              </span>
                            )}
                            {air.fromOrigin === "no" && (
                              <span className="block text-[13px] leading-5 text-crit-fg">
                                {airRejected.has(agency.id)
                                  ? "Shalom confirmó que no hay vuelo entre tu agencia de origen y esta. Va por tierra."
                                  : "Esta agencia vuela, pero no desde tu agencia de origen. No se puede pedir aéreo en esta ruta."}
                              </span>
                            )}
                            {air.fromOrigin === "unknown" && (
                              <span className="block text-[13px] leading-5 text-ink-700">
                                No consta la ruta aérea de esta agencia, así que no se pudo
                                confirmar ni descartar. Si el destino no tiene acceso por carretera
                                —Iquitos, por ejemplo—, marca.
                              </span>
                            )}
                            {aereo && (
                              <span className="block text-[13px] leading-5 text-warn-fg">
                                La cotización de abajo puede no incluir el recargo aéreo: Shalom no
                                acepta la vía al cotizar, solo al crear.
                              </span>
                            )}
                          </span>
                        </label>
                      </div>
                    )}
                    </>
                  ) : (
                    <>
                      <input
                        value={agencyQuery}
                        onChange={(e) => setAgencyQuery(e.target.value)}
                        className={FIELD}
                        placeholder="arequipa"
                      />
                      {agencySearching && <p className="mt-1.5 text-[13px] text-ink-500">Buscando…</p>}
                      {agencies.length > 0 && (
                        <ul className="mt-1.5 max-h-44 divide-y divide-line overflow-y-auto rounded-lg ring-1 ring-inset ring-line">
                          {agencies.map((a) => (
                            <li key={a.id}>
                              <button
                                onClick={() => setAgency(a)}
                                className="block w-full px-3 py-2 text-left text-sm hover:bg-wash"
                              >
                                <span className="font-medium text-ink-900">{a.nombre}</span>{" "}
                                <span className="text-[13px] tabular-nums text-ink-500">#{a.id}</span>
                                <span className="block text-[13px] leading-5 text-ink-500">
                                  {[a.departamento, a.provincia, a.distrito].filter(Boolean).join(" · ")}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </Field>

                {/* LA NOTA DEL PEDIDO, justo encima del destinatario.
                    Va ACÁ y no al principio del modal a propósito: el documento
                    y la agencia son lo que más veces lleva escrito, justo antes
                    de los campos donde se copian. Cuando nadie apuntó el DNI, el
                    aviso de arriba dice que «el pedido no lo trae», y muchas
                    veces la nota sí lo trae; antes había que abrir el admin de
                    Shopify en otra pestaña para leerlo.

                    Se muestra tal cual y no se rellena nada solo: lo escribe una
                    persona distinta cada vez —«dni 42771213», «DNI: 42771213»,
                    o el documento de quien pagó, que no es el destinatario— y
                    una regla que acierte «casi siempre» aquí significa emitir
                    una guía a nombre de quien no es. Lee y decide el operador. */}
                {/* Neutra, no ámbar: es una nota de la operación, no un motivo de
                    bloqueo (DESIGN.md). En ámbar, «pedir el pago por adelantado»
                    se leyó como un pendiente con el adelanto ya validado. */}
                {draft.shopifyNote && (
                  <div className="rounded-lg bg-wash p-3">
                    <p className="text-[13px] font-semibold leading-5 text-ink-900">
                      Nota del pedido
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-ink-900">
                      {draft.shopifyNote}
                    </p>
                    {/* La nota no se oculta —puede traer el DNI o la agencia—,
                        pero si pide cobrar por adelantado y eso ya se hizo, se
                        dice (#KP202968, shalomNotePaymentLine). */}
                    {draft.notePaymentLine && (
                      <p className="mt-2 rounded-md bg-ok-wash px-2 py-1.5 text-[13px] leading-5 text-ok-fg">
                        ✓ {draft.notePaymentLine}
                      </p>
                    )}
                  </div>
                )}

                {/* 3. Destinatario */}
                <div className="grid grid-cols-[7rem_1fr] gap-3">
                  <Field label="Tipo doc.">
                    <select
                      value={documentType}
                      onChange={(e) => setDocumentType(e.target.value as ShalomDocumentType)}
                      className={FIELD}
                    >
                      <option value="DNI">DNI</option>
                      <option value="RUC">RUC</option>
                      <option value="CE">CE</option>
                    </select>
                  </Field>
                  <Field label="Documento del destinatario">
                    <div className="flex gap-2">
                      <input
                        value={documentValue}
                        onChange={(e) => setDocumentValue(e.target.value)}
                        onBlur={lookupDocument}
                        className={FIELD}
                        placeholder="70123456"
                      />
                      <OpsButton
                        onClick={lookupDocument}
                        disabled={!sessionReady || Boolean(docErr) || !documentValue.trim()}
                      >
                        Buscar
                      </OpsButton>
                    </div>
                    {docErr && <p className="mt-1.5 text-[13px] leading-5 text-crit-fg">{docErr}</p>}
                    {personNotice && <p className="mt-1.5 text-[13px] leading-5 text-ink-500">{personNotice}</p>}
                  </Field>
                </div>

                <Field
                  label={documentType === "RUC" ? "Razón social" : "Nombres"}
                  hint={
                    documentType === "RUC"
                      ? "La razón social completa va en un solo campo."
                      : "Sugerido a partir del nombre del pedido: verifica los apellidos."
                  }
                >
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={FIELD}
                  />
                </Field>

                {documentType !== "RUC" && (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Primer apellido">
                      <input
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        className={FIELD}
                      />
                    </Field>
                    <Field label="Segundo apellido">
                      <input
                        value={surName}
                        onChange={(e) => setSurName(e.target.value)}
                        className={FIELD}
                      />
                    </Field>
                  </div>
                )}

                <Field label="Teléfono" hint="Celular peruano de 9 dígitos.">
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className={FIELD}
                    placeholder="981535978"
                  />
                </Field>

                {/* 4. Paquete */}
                <div className="grid grid-cols-[1fr_5rem] gap-3">
                  <Field label="Tipo de paquete">
                    {products.length > 0 ? (
                      <select
                        value={productId ?? ""}
                        onChange={(e) => setProductId(Number(e.target.value) || null)}
                        className={FIELD}
                      >
                        <option value="">— elegir —</option>
                        {/* El catálogo de la cuenta repite ids: Shalom devuelve
                            id=2 para «Caja Paquete L» y para «Otra Medida». El
                            id no sirve como clave. */}
                        {products.map((p, i) => (
                          <option key={`${p.id}-${i}`} value={p.id}>
                            {p.title}
                            {p.content ? ` — ${p.content}` : ""}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={productId ?? ""}
                        onChange={(e) => setProductId(Number(e.target.value) || null)}
                        inputMode="numeric"
                        placeholder="id de producto"
                        className={FIELD}
                      />
                    )}
                  </Field>
                  <Field label="Bultos">
                    <input
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      inputMode="numeric"
                      className={FIELD}
                    />
                  </Field>
                </div>

                {wantsDims && (
                  <Field
                    label="Medidas (solo «Otra Medida»)"
                    hint="Peso en kg, medidas en metros."
                  >
                    <div className="grid grid-cols-4 gap-2">
                      {(["weight_kg", "height_m", "length_m", "width_m"] as const).map((k) => (
                        <input
                          key={k}
                          value={dims[k]}
                          onChange={(e) => setDims({ ...dims, [k]: e.target.value })}
                          inputMode="decimal"
                          placeholder={k.replace(/_/g, " ")}
                          className={cn(FIELD_BOX, "h-9 w-full px-2 text-[13px]")}
                        />
                      ))}
                    </div>
                  </Field>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <Field label="Paga el flete">
                    <select
                      value={payer}
                      onChange={(e) => setPayer(e.target.value as ShalomPayer)}
                      className={FIELD}
                    >
                      <option value="sender">Remitente (al despachar)</option>
                      <option value="receiver">Destinatario (contra entrega)</option>
                    </select>
                  </Field>
                  <Field label="Declaración jurada">
                    <select
                      value={declaracion}
                      onChange={(e) => setDeclaracion(e.target.value as DeclaracionJurada)}
                      className={FIELD}
                    >
                      {DECLARACIONES_JURADAS.map((d) => (
                        <option key={d.value} value={d.value}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>

                {canSeeKey ? (
                  <Field
                    label="Clave de recojo"
                    hint="Generada automáticamente. Se guarda cifrada y se entrega al cliente solo cuando el cobro esté validado."
                  >
                    <input
                      value={pickupCode}
                      onChange={(e) => setPickupCode(e.target.value)}
                      inputMode="numeric"
                      maxLength={4}
                      className={cn(FIELD_BOX, "h-9 w-32 px-3 font-mono")}
                    />
                    {keyErr && <p className="mt-1.5 text-[13px] leading-5 text-crit-fg">{keyErr}</p>}
                  </Field>
                ) : (
                  <p className="rounded-lg bg-wash px-3 py-2 text-[13px] leading-5 text-ink-500">
                    La clave de recojo se genera sola y queda cifrada. Se gestiona desde la salida
                    Shalom y solo se entrega cuando el cobro esté validado.
                  </p>
                )}

                <div className="flex items-center gap-3">
                  <OpsButton size="sm" onClick={fetchQuote} disabled={!sessionReady || !agency}>
                    Cotizar
                  </OpsButton>
                  {quote && <p className="text-[13px] leading-5 text-ink-700">{quote}</p>}
                </div>

                {error && (
                  <Banner tone="crit" role="alert">
                    {error}
                  </Banner>
                )}

                <p className="text-[13px] leading-5 text-ink-500">
                  Esto crea una preguía <strong className="font-semibold text-ink-700">real y cobrable</strong> en la cuenta de Shalom Pro.
                  No hay reintento automático: si la llamada se corta, el sistema va a buscar la guía
                  en Shalom antes de dar nada por perdido.
                </p>

                {/* Por qué el botón está gris, justo encima de él. Las mismas
                    razones que lo deshabilitan (shalomSubmitMissing). Es un
                    motivo de bloqueo: aviso `warn` con título en ámbar y el
                    cuerpo en tinta (DESIGN.md, Tono Emparejado). */}
                {showMissing && (
                  <div
                    id="shalom-submit-missing"
                    className="rounded-lg bg-warn-wash px-4 py-3"
                  >
                    <p className="text-[13px] font-semibold leading-5 text-warn-fg">
                      Para poder crear la guía:
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[13px] leading-5 text-ink-700">
                      {missing.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <OpsButton variant="ghost" onClick={onClose}>
                    Cancelar
                  </OpsButton>
                  <OpsButton
                    variant="primary"
                    onClick={submit}
                    disabled={!canSubmit}
                    aria-describedby={showMissing ? "shalom-submit-missing" : undefined}
                  >
                    {pending ? "Creando…" : "Crear guía"}
                  </OpsButton>
                </div>
                  </>
                )}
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
