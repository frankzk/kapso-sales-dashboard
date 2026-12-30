"use client";

// «Publicar videos en una campaña» (MOM §17.9). Tres momentos en una página:
// elegir (campaña, modelo, carpeta), revisar lo que se va a crear, y ver cómo
// sube cada archivo. Nada se crea hasta «Crear todo en pausa», y lo que se crea
// nace en pausa: activar es de una persona, en Ads Manager. La tanda avanza
// también sin esta pantalla (`/api/cron/meta-publish-step`).

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/components/ui";
import { Badge, Banner, FIELD, OpsButton, SECTION_CARD, CARD_ZONE, SectionHead, Skeleton, Step, opsButtonClass, type BadgeTone } from "@/components/ops-ui";
import { IconArrowLeft, IconArrowUpRight } from "@/components/icons";
import type { AdReview, AdReviewState, PublishAdSet, PublishCampaign, TemplateSummary } from "@/lib/meta-ads-publish";
import type { PublishItemStatus, PublishItemView, PublishJobView } from "@/lib/meta-publish-job";
import type { PreviewVideo, PublishPreview } from "@/lib/meta-publish-server";
import {
  createPublish,
  loadPublishAdSets,
  loadPublishAds,
  loadPublishCampaigns,
  loadPublishJob,
  loadPublishParts,
  loadPublishReview,
  previewPublish,
  resumePublish,
  retryPublish,
  type PublishAdOption,
  type PublishPart,
  type PublishReview,
} from "@/app/dashboard/[storeId]/publicar-anuncios/actions";

export interface PublishJobSummary {
  id: string;
  adsetName: string;
  campaignName: string | null;
  status: PublishJobView["status"];
  total: number;
  done: number;
  failed: number;
  /** true: la pidió el agente de IA. */
  byAgent: boolean;
  createdAt: string;
}

export interface MetaPublishData {
  storeId: string;
  storeName: string;
  hasToken: boolean;
  accounts: { id: string; name: string }[];
  /** Qué permisos tiene el token guardado; `error` si Meta no lo dejó leer. null sin token. */
  permissions: { canPublish: boolean; granted: string[]; missingPage: string[] } | { error: string } | null;
  drive: { configured: boolean; shareEmail: string | null };
  /** true: a la base le faltan las tablas de 0382 o las columnas de 0394. */
  tablesMissing: boolean;
  recent: PublishJobSummary[];
  initialJob: PublishJobView | null;
}

/** Cuántas subidas van a la vez. Cada una toma un archivo distinto. */
const WORKERS = 3;
/** Cada cuánto se vuelve a mirar mientras la cuenta espera su turno. */
const WAIT_POLL_MS = { min: 3_000, max: 30_000 };
/** Meta frenó la cuenta o el token: de nada sirve insistir con la pantalla abierta. */
const needsPerson = (job: PublishJobView) => job.wait?.kind === "hold" || job.wait?.kind === "token";

const CTA_LABEL: Record<string, string> = {
  SHOP_NOW: "Comprar",
  BUY_NOW: "Comprar ahora",
  ORDER_NOW: "Pedir ahora",
  LEARN_MORE: "Más información",
  GET_OFFER: "Obtener oferta",
  SIGN_UP: "Registrarte",
  CONTACT_US: "Contactar",
  WHATSAPP_MESSAGE: "Enviar mensaje de WhatsApp",
  MESSAGE_PAGE: "Enviar mensaje",
  SEND_MESSAGE: "Enviar mensaje",
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** «0:42 · 1080 × 1920 · 31 MB»: lo que Drive sabe del archivo; lo que no sabe, no sale. */
function videoFacts(video: PreviewVideo): string {
  const parts: string[] = [];
  if (video.durationMs) {
    const total = Math.round(video.durationMs / 1000);
    parts.push(total >= 3600 ? `${Math.round(total / 60)} min` : `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`);
  }
  if (video.width && video.height) parts.push(`${Math.round(video.width)} × ${Math.round(video.height)}`);
  parts.push(megabytes(video.size));
  return parts.join(" · ");
}

function money(amount: number, currency: string | null): string {
  if (!currency) return amount.toLocaleString("es-PE", { maximumFractionDigits: 2 });
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

function when(iso: string): string {
  return new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

const clock = (iso: string) => new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

const LABEL = "block text-[13px] font-medium text-ink-700";

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className={LABEL}>
        {label}
      </label>
      <div className="mt-1.5">{children}</div>
      {hint && <div className="mt-1.5 max-w-[68ch] text-[13px] leading-5 text-ink-500">{hint}</div>}
    </div>
  );
}

/** «`a` y `b`», con cada permiso en su tipografía de código. */
function PermissionList({ names }: { names: string[] }) {
  return (
    <>
      {names.map((name, i) => (
        <span key={name}>
          {i > 0 ? (i === names.length - 1 ? " ni " : ", ") : ""}
          <code>{name}</code>
        </span>
      ))}
    </>
  );
}

const statusWord = (s: string | null) => (s === "ACTIVE" ? "" : s === "PAUSED" ? " · en pausa" : s ? ` · ${s.toLowerCase().replace(/_/g, " ")}` : "");

// ── La página ──────────────────────────────────────────────────────────────

export function MetaPublish({ data }: { data: MetaPublishData }) {
  const [job, setJob] = useState<PublishJobView | null>(data.initialJob);
  const settingsHref = `/dashboard/${data.storeId}/settings#meta`;

  const openJob = useCallback((next: PublishJobView | null) => {
    setJob(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("job", next.id);
    else url.searchParams.delete("job");
    window.history.replaceState(null, "", url);
  }, []);

  const blockers: ReactNode[] = [];
  if (data.tablesMissing) {
    blockers.push(
      <Banner key="tables" tone="crit" title="Faltan aplicar las migraciones 0382 y 0394">
        La base de datos todavía no tiene lo que usa esta función. Hasta entonces no se puede abrir una tanda.
      </Banner>,
    );
  }
  if (!data.hasToken) {
    blockers.push(
      <Banner key="token" tone="crit" title="Esta tienda no tiene access token de Meta">
        Pégalo en{" "}
        <Link href={settingsHref} className="font-medium text-brand-700 hover:underline">
          Ajustes › Meta Ads
        </Link>{" "}
        y elige ahí las cuentas publicitarias.
      </Banner>,
    );
  } else if (data.permissions && "error" in data.permissions) {
    blockers.push(
      <Banner key="perm-error" tone="crit" title="Meta rechazó el token guardado">
        {data.permissions.error}. Revísalo en{" "}
        <Link href={settingsHref} className="font-medium text-brand-700 hover:underline">
          Ajustes › Meta Ads
        </Link>
        .
      </Banner>,
    );
  } else if (data.permissions && !data.permissions.canPublish) {
    blockers.push(
      <Banner key="perm" tone="crit" title="El token guardado solo puede leer">
        <p>
          Para crear conjuntos y anuncios Meta pide el permiso <code>ads_management</code>, y el token de esta tienda no lo tiene
          {data.permissions.granted.length ? (
            <>
              {" "}
              (tiene: <code>{data.permissions.granted.join(", ")}</code>)
            </>
          ) : null}
          . Genera uno que lo incluya —lo ideal es un <em>system user</em> con acceso a la cuenta publicitaria y a la página— y cámbialo en{" "}
          <Link href={settingsHref} className="font-medium text-brand-700 hover:underline">
            Ajustes › Meta Ads
          </Link>
          .
        </p>
      </Banner>,
    );
  } else if (!data.accounts.length) {
    blockers.push(
      <Banner key="accounts" tone="warn" title="Todavía no hay cuentas publicitarias guardadas">
        Elígelas en{" "}
        <Link href={settingsHref} className="font-medium text-brand-700 hover:underline">
          Ajustes › Meta Ads
        </Link>
        .
      </Banner>,
    );
  }
  if (!data.drive.configured) {
    blockers.push(
      <Banner key="drive" tone="crit" title="Kapta no tiene conexión con Google">
        Falta configurar la cuenta de integración de Google en el servidor (<code>URPI_GOOGLE_CLIENT_EMAIL</code> y{" "}
        <code>URPI_GOOGLE_PRIVATE_KEY</code>). Sin ella Kapta no puede leer la carpeta de Drive.
      </Banner>,
    );
  }

  // Lo que conviene saber antes de empezar pero no impide hacerlo.
  const missingPage = data.permissions && !("error" in data.permissions) && data.permissions.canPublish ? data.permissions.missingPage : [];
  const notices: ReactNode[] = [];
  if (missingPage.length && !job) {
    notices.push(
      <Banner key="page-perms" tone="warn" title="Al token le pueden faltar permisos de página">
        El token guardado no tiene <PermissionList names={missingPage} />. Las guías de Meta piden <code>pages_manage_ads</code> y{" "}
        <code>pages_read_engagement</code> para crear anuncios a nombre de una página. Puedes seguir: si de verdad hacen falta, Meta rechazará
        los anuncios y cada fila dirá por qué. Para evitarlo, genera el token con esos permisos y cámbialo en{" "}
        <Link href={settingsHref} className="font-medium text-brand-700 hover:underline">
          Ajustes › Meta Ads
        </Link>
        .
      </Banner>,
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <header>
        <Link href={`/dashboard/${data.storeId}/settings`} className="inline-flex items-center gap-1 text-[13px] font-medium text-ink-500 hover:text-ink-900">
          <IconArrowLeft className="size-3.5" /> Ajustes de {data.storeName}
        </Link>
        <h1 className="mt-2 text-xl font-semibold tracking-tight text-ink-900">Publicar videos en una campaña</h1>
        <p className="mt-1 max-w-[68ch] text-sm leading-6 text-ink-600">
          Sube los videos y las imágenes de una carpeta de Drive como anuncios nuevos dentro de un conjunto nuevo de una campaña de testeo que
          ya existe. El conjunto copia el público de uno que ya funciona y cada anuncio reutiliza su texto, su página y su URL. Todo se crea{" "}
          <strong className="font-semibold text-ink-900">en pausa</strong>: tú lo activas en Ads Manager.
        </p>
      </header>

      {blockers}
      {!blockers.length && notices}

      {job ? (
        <JobPanel
          key={job.id}
          storeId={data.storeId}
          job={job}
          onJob={setJob}
          onOpen={openJob}
          onClose={() => openJob(null)}
        />
      ) : (
        <>
          <PublishForm data={data} disabled={blockers.length > 0} onCreated={openJob} />
          <RecentJobs storeId={data.storeId} recent={data.recent} onOpen={openJob} />
        </>
      )}
    </div>
  );
}

// ── Elegir y revisar ───────────────────────────────────────────────────────

type Loadable<T> = { state: "idle" } | { state: "loading" } | { state: "ready"; rows: T[] } | { state: "error"; error: string };

function PublishForm({ data, disabled, onCreated }: { data: MetaPublishData; disabled: boolean; onCreated: (job: PublishJobView) => void }) {
  const { storeId } = data;
  const [accountId, setAccountId] = useState(data.accounts.length === 1 ? data.accounts[0]!.id : "");
  const [campaignId, setCampaignId] = useState("");
  const [adsetId, setAdsetId] = useState("");
  const [adId, setAdId] = useState("");
  const [folderLink, setFolderLink] = useState("");
  const [adsetName, setAdsetName] = useState("");
  const [cap, setCap] = useState("");
  const [currency, setCurrency] = useState<string | null>(null);

  const [campaigns, setCampaigns] = useState<Loadable<PublishCampaign>>({ state: "idle" });
  const [adsets, setAdsets] = useState<Loadable<PublishAdSet>>({ state: "idle" });
  const [ads, setAds] = useState<Loadable<PublishAdOption>>({ state: "idle" });

  const [preview, setPreview] = useState<PublishPreview | null>(null);
  const [busy, setBusy] = useState<"review" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Cada lista depende de la anterior: al cambiar una, las de abajo se vacían.
  useEffect(() => {
    setCampaignId("");
    setCampaigns({ state: "idle" });
    setCurrency(null);
    if (!accountId || disabled) return;
    let alive = true;
    setCampaigns({ state: "loading" });
    loadPublishCampaigns(storeId, accountId).then((res) => {
      if (!alive) return;
      if ("error" in res) return setCampaigns({ state: "error", error: res.error });
      setCampaigns({ state: "ready", rows: res.campaigns });
      setCurrency(res.currency);
    });
    return () => {
      alive = false;
    };
  }, [storeId, accountId, disabled]);

  useEffect(() => {
    setAdsetId("");
    setAdsets({ state: "idle" });
    if (!campaignId) return;
    let alive = true;
    setAdsets({ state: "loading" });
    loadPublishAdSets(storeId, accountId, campaignId).then((res) => {
      if (!alive) return;
      setAdsets("error" in res ? { state: "error", error: res.error } : { state: "ready", rows: res.adsets });
    });
    return () => {
      alive = false;
    };
    // `accountId` cambia siempre junto con `campaignId` (que se vacía arriba).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, campaignId]);

  useEffect(() => {
    setAdId("");
    setAds({ state: "idle" });
    if (!adsetId) return;
    let alive = true;
    setAds({ state: "loading" });
    loadPublishAds(storeId, accountId, adsetId).then((res) => {
      if (!alive) return;
      if ("error" in res) return setAds({ state: "error", error: res.error });
      setAds({ state: "ready", rows: res.ads });
      // El primero que sirve y está activo es el modelo por defecto.
      const first = res.ads.find((a) => !a.blocked && a.status === "ACTIVE") ?? res.ads.find((a) => !a.blocked);
      if (first) setAdId(first.id);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, adsetId]);

  // Cambiar cualquier cosa invalida lo revisado: se vuelve a revisar.
  useEffect(() => {
    setPreview(null);
    setError(null);
  }, [accountId, campaignId, adsetId, adId, folderLink, adsetName, cap]);

  const campaign = campaigns.state === "ready" ? campaigns.rows.find((c) => c.id === campaignId) : undefined;
  const ad = ads.state === "ready" ? ads.rows.find((a) => a.id === adId) : undefined;
  const capValue = cap.trim() ? Number(cap.replace(",", ".")) : null;
  const capInvalid = capValue != null && (!Number.isFinite(capValue) || capValue <= 0);
  const ready = Boolean(accountId && campaignId && adsetId && adId && !ad?.blocked && folderLink.trim() && adsetName.trim() && !capInvalid);
  const input = () => ({ accountId, campaignId, adsetId, adId, folderLink, adsetName, dailySpendCap: capValue });

  const review = async () => {
    setBusy("review");
    setError(null);
    const res = await previewPublish(storeId, input());
    setBusy(null);
    if ("error" in res) return setError(res.error);
    setPreview(res.preview);
  };

  const create = async () => {
    setBusy("create");
    setError(null);
    const created = await createPublish(storeId, input());
    if ("error" in created) {
      setBusy(null);
      return setError(created.error);
    }
    const loaded = await loadPublishJob(storeId, created.jobId);
    setBusy(null);
    if ("error" in loaded) return setError(loaded.error);
    onCreated(loaded.job);
  };

  const locked = disabled || busy !== null;

  return (
    <section className={SECTION_CARD} aria-labelledby="publish-new">
      <SectionHead id="publish-new" title="Nueva tanda" help="Nada se crea en Meta hasta que revises y confirmes." />
      <ol className="mt-5">
        <Step n={1} title="La campaña" done={Boolean(campaignId)} help="La campaña de testeo donde va el conjunto nuevo.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Cuenta publicitaria" htmlFor="publish-account">
              <select id="publish-account" className={FIELD} value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={locked}>
                <option value="">Elige una cuenta…</option>
                {data.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Campaña" htmlFor="publish-campaign">
              <LoadableSelect
                id="publish-campaign"
                value={campaignId}
                onChange={setCampaignId}
                list={campaigns}
                disabled={locked}
                idle="Elige primero la cuenta"
                placeholder="Elige una campaña…"
                empty="La cuenta no tiene campañas activas ni en pausa"
                option={(c) => ({ value: c.id, label: `${c.name}${statusWord(c.status)}` })}
              />
            </Field>
          </div>
          {campaign && (
            <p className="text-[13px] leading-5 text-ink-500">
              {campaign.campaignBudget
                ? campaign.dailyBudget != null
                  ? `Presupuesto de campaña: ${money(campaign.dailyBudget, currency)} al día, que Meta reparte entre sus conjuntos.`
                  : "El presupuesto es de la campaña: Meta lo reparte entre sus conjuntos."
                : "Cada conjunto lleva su propio presupuesto: el nuevo nace con el mismo que el de modelo."}
            </p>
          )}
        </Step>

        <Step
          n={2}
          title="El modelo"
          done={Boolean(adId && !ad?.blocked)}
          help="El conjunto nuevo copia el público, el píxel y la optimización del conjunto de modelo. Cada anuncio nuevo lleva la página, el texto, el botón y la URL del anuncio de modelo."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Conjunto de modelo" htmlFor="publish-adset">
              <LoadableSelect
                id="publish-adset"
                value={adsetId}
                onChange={setAdsetId}
                list={adsets}
                disabled={locked}
                idle="Elige primero la campaña"
                placeholder="Elige un conjunto…"
                empty="La campaña no tiene conjuntos"
                option={(s) => ({ value: s.id, label: `${s.name}${statusWord(s.status)}${s.blocked ? " — no sirve" : ""}`, disabled: Boolean(s.blocked) })}
              />
            </Field>
            <Field label="Anuncio de modelo" htmlFor="publish-ad">
              <LoadableSelect
                id="publish-ad"
                value={adId}
                onChange={setAdId}
                list={ads}
                disabled={locked}
                idle="Elige primero el conjunto"
                placeholder="Elige un anuncio…"
                empty="El conjunto no tiene anuncios"
                option={(a) => ({ value: a.id, label: `${a.name}${statusWord(a.status)}${a.blocked ? " — no sirve" : ""}`, disabled: Boolean(a.blocked) })}
              />
            </Field>
          </div>
          {ad?.blocked && <Banner tone="warn">{ad.blocked}</Banner>}
          {ad && !ad.blocked && ad.summary && <Reused summary={ad.summary} thumbnailUrl={ad.thumbnailUrl} />}
        </Step>

        <Step
          n={3}
          title="Los videos y las imágenes"
          done={Boolean(folderLink.trim())}
          help="Un anuncio por cada video o imagen de la carpeta, con el nombre del archivo. Hasta 200; con más de 50 se reparten en varios conjuntos."
        >
          <Field
            label="Enlace de la carpeta de Drive"
            htmlFor="publish-folder"
            hint={
              data.drive.shareEmail ? (
                <>
                  Kapta la lee con su propia cuenta de Google. Comparte la carpeta como lector con{" "}
                  <code className="select-all text-ink-700 [overflow-wrap:anywhere]">{data.drive.shareEmail}</code>, o ponla como «cualquier persona con el
                  enlace».
                </>
              ) : undefined
            }
          >
            <input
              id="publish-folder"
              className={FIELD}
              value={folderLink}
              onChange={(e) => setFolderLink(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/…"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              disabled={locked}
            />
          </Field>
        </Step>

        <Step n={4} title="El conjunto nuevo" done={Boolean(adsetName.trim()) && !capInvalid} last>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_13rem]">
            <Field label="Nombre del conjunto" htmlFor="publish-name">
              <input
                id="publish-name"
                className={FIELD}
                value={adsetName}
                onChange={(e) => setAdsetName(e.target.value)}
                maxLength={250}
                placeholder="p. ej. r-alpha | videos Sebastián dic"
                autoComplete="off"
                disabled={locked}
              />
            </Field>
            {campaign?.campaignBudget !== false && (
              <Field label={`Tope de gasto diario${currency ? ` (${currency})` : ""}`} htmlFor="publish-cap">
                <input
                  id="publish-cap"
                  className={cn(FIELD, "tabular-nums")}
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                  placeholder="Sin tope"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={capInvalid || undefined}
                  disabled={locked}
                />
              </Field>
            )}
          </div>
          {campaign?.campaignBudget !== false && (
            <p className="max-w-[68ch] text-[13px] leading-5 text-ink-500">
              El presupuesto de la campaña es uno solo: al activar el conjunto nuevo, Meta puede quitarle gasto a los que ya rinden. El tope
              limita cuánto se lleva el nuevo cada día; es opcional.
            </p>
          )}
          {capInvalid && <p className="text-[13px] text-crit-fg">El tope tiene que ser un monto mayor que cero.</p>}
        </Step>
      </ol>

      {error && (
        <Banner tone="crit" role="alert" className="mt-5">
          {error}
        </Banner>
      )}

      {preview ? (
        <div className={cn(CARD_ZONE, "mt-5 space-y-4")}>
          <Review preview={preview} currency={currency} />
          <div className="flex flex-wrap items-center gap-2">
            <OpsButton variant="primary" onClick={create} disabled={locked}>
              {busy === "create" ? "Abriendo la tanda…" : `Crear ${preview.videos.length === 1 ? "el anuncio" : `los ${preview.videos.length} anuncios`} en pausa`}
            </OpsButton>
            <OpsButton onClick={() => setPreview(null)} disabled={locked}>
              Cambiar algo
            </OpsButton>
          </div>
        </div>
      ) : (
        <div className={cn(CARD_ZONE, "mt-5 flex flex-wrap items-center gap-3")}>
          <OpsButton variant="primary" onClick={review} disabled={locked || !ready}>
            {busy === "review" ? "Leyendo la carpeta…" : "Revisar"}
          </OpsButton>
          <p className="text-[13px] text-ink-500">Revisar no crea nada: solo lee la carpeta y el anuncio de modelo.</p>
        </div>
      )}
    </section>
  );
}

function LoadableSelect<T>({
  id,
  value,
  onChange,
  list,
  disabled,
  idle,
  placeholder,
  empty,
  option,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  list: Loadable<T>;
  disabled: boolean;
  idle: string;
  placeholder: string;
  empty: string;
  option: (row: T) => { value: string; label: string; disabled?: boolean };
}) {
  if (list.state === "loading") return <Skeleton className="h-9 w-full" />;
  if (list.state === "error") {
    return (
      <p role="alert" className="rounded-md bg-crit-wash px-3 py-2 text-[13px] leading-5 text-ink-700">
        {list.error}
      </p>
    );
  }
  const rows = list.state === "ready" ? list.rows.map(option) : [];
  return (
    <select id={id} className={FIELD} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled || list.state === "idle" || !rows.length}>
      <option value="">{list.state === "idle" ? idle : rows.length ? placeholder : empty}</option>
      {rows.map((row) => (
        <option key={row.value} value={row.value} disabled={row.disabled}>
          {row.label}
        </option>
      ))}
    </select>
  );
}

/** Lo que cada anuncio nuevo hereda del anuncio de modelo. */
function Reused({ summary, thumbnailUrl }: { summary: TemplateSummary; thumbnailUrl: string | null }) {
  const rows: [string, ReactNode][] = [];
  if (summary.bodies.length) {
    rows.push([
      summary.bodies.length > 1 ? `Textos (${summary.bodies.length}, Meta los rota)` : "Texto",
      <span key="body" className="line-clamp-3 whitespace-pre-line">
        {summary.bodies[0]}
      </span>,
    ]);
  }
  if (summary.titles.length) rows.push([summary.titles.length > 1 ? `Títulos (${summary.titles.length})` : "Título", summary.titles[0]]);
  if (summary.cta) rows.push(["Botón", CTA_LABEL[summary.cta] ?? summary.cta.toLowerCase().replace(/_/g, " ")]);
  if (summary.link) rows.push(["Destino", <span key="link" className="break-all">{summary.link}</span>]);
  if (summary.urlTags) rows.push(["Parámetros de URL", <span key="tags" className="break-all font-mono text-xs">{summary.urlTags}</span>]);
  rows.push(["Página", summary.pageId ? `Facebook ${summary.pageId}${summary.instagramId ? ` · Instagram ${summary.instagramId}` : ""}` : "—"]);
  return (
    <div className="flex gap-3 rounded-lg bg-wash p-3">
      {thumbnailUrl && (
        // La miniatura viene del CDN de Meta con una firma que caduca: no pasa por el optimizador.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumbnailUrl} alt="" className="size-14 shrink-0 rounded-md object-cover ring-1 ring-line" />
      )}
      <dl className="min-w-0 flex-1 space-y-1.5 text-[13px] leading-5">
        <p className="font-medium text-ink-900">Se reutiliza en cada anuncio nuevo</p>
        {rows.map(([term, value]) => (
          <div key={term} className="grid gap-x-3 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
            <dt className="text-ink-500">{term}</dt>
            <dd className="min-w-0 text-ink-700">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * Sombra arriba o abajo solo cuando la lista sigue en esa dirección: las filas
 * no miden lo mismo (las que llevan aviso son más altas), así que cortar una a
 * la mitad no alcanza para saber que hay más.
 */
const SCROLL_HINT: CSSProperties = {
  background: [
    "linear-gradient(#fff 30%, transparent) top / 100% 2.5rem no-repeat local",
    "linear-gradient(transparent, #fff 70%) bottom / 100% 2.5rem no-repeat local",
    "radial-gradient(farthest-side at 50% 0, rgb(26 31 54 / 0.16), transparent) top / 100% 0.75rem no-repeat scroll",
    "radial-gradient(farthest-side at 50% 100%, rgb(26 31 54 / 0.16), transparent) bottom / 100% 0.75rem no-repeat scroll",
  ].join(", "),
};

function Review({ preview, currency }: { preview: PublishPreview; currency: string | null }) {
  const count = preview.videos.length;

  // Lo que conviene saber antes de crear. Ninguno frena: avisan.
  const notes: [string, ReactNode][] = [];
  const parts = preview.partNames.length;
  const images = preview.videos.filter((v) => v.mediaType === "image").length;
  const videos = count - images;
  const media = !images ? "los videos" : !videos ? "las imágenes" : `${plural(videos, "video", "videos")} y ${plural(images, "imagen", "imágenes")}`;
  if (preview.capIgnored) {
    notes.push([
      "cap",
      "El tope no aplica: en esta campaña cada conjunto lleva su presupuesto, y el nuevo nace con el mismo que el de modelo. Ajústalo en Ads Manager antes de activarlo.",
    ]);
  }
  if (preview.missingPagePermissions.length) {
    notes.push([
      "page",
      <>
        El token guardado no tiene <PermissionList names={preview.missingPagePermissions} />. Si Meta lo exige para esta página, los anuncios
        saldrán con fallo; el conjunto nace en pausa y se pueden reintentar después de cambiar el token.
      </>,
    ]);
  }
  if (preview.warnedVideos) {
    notes.push([
      "videos",
      `${plural(preview.warnedVideos, images ? "archivo no encaja" : "video no encaja", images ? "archivos no encajan" : "videos no encajan")} del todo con los requisitos de Meta: ${
        preview.warnedVideos === 1 ? "está marcado" : "están marcados"
      } abajo. No frena la tanda; depende de las ubicaciones del conjunto y la última palabra la tiene Meta al revisar cada anuncio.`,
    ]);
  }

  // Lo demás que se leyó, en voz baja.
  const facts: string[] = [];
  if (preview.skipped) {
    facts.push(
      preview.skipped === 1
        ? "1 archivo de la carpeta no es un video ni una imagen y se deja fuera."
        : `${preview.skipped} archivos de la carpeta no son videos ni imágenes y se dejan fuera.`,
    );
  }
  if (preview.uncheckedVideos) {
    facts.push(
      preview.uncheckedVideos === 1
        ? "Drive todavía no da la duración o las medidas de 1 video: ese no se pudo comparar con los límites de Meta."
        : `Drive todavía no da la duración o las medidas de ${preview.uncheckedVideos} videos: esos no se pudieron comparar con los límites de Meta.`,
    );
  } else if (!preview.warnedVideos) {
    facts.push(`Peso, formato, duración y medidas de los ${images ? "archivos" : "videos"} están dentro de los límites que publica Meta.`);
  }
  facts.push("Duración y medidas, según Google Drive.");
  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-sm font-semibold text-ink-900">Esto es lo que se va a crear</h4>
        <p className="mt-1 max-w-[68ch] text-sm leading-6 text-ink-700">
          En la campaña <strong className="font-semibold text-ink-900">{preview.campaignName ?? "elegida"}</strong>,{" "}
          {parts > 1 ? `${parts} conjuntos nuevos, ` : "un conjunto nuevo "}
          <strong className="font-semibold text-ink-900">«{parts > 1 ? `${preview.partNames[0]}» a «Parte ${parts}` : preview.adsetName}»</strong>
          {parts > 1 ? ", copiados " : " copiado "}de «{preview.modelAdsetName}», con {plural(count, "anuncio", "anuncios")}{" "}
          {count === 1 ? "hecho" : "hechos"} con el anuncio «{preview.modelAdName}» y {media} de la carpeta «{preview.folderName}» (
          {megabytes(preview.totalBytes)}).{" "}
          {parts > 1 ? "Meta admite 50 anuncios por conjunto. " : ""}
          {preview.dailySpendCap != null ? `Tope de gasto diario${parts > 1 ? " de cada conjunto" : ""}: ${money(preview.dailySpendCap, currency)}. ` : ""}
          Todo en pausa.
        </p>
      </div>
      {notes.length > 0 && (
        <Banner tone="warn" title={notes.length === 1 ? "Un aviso antes de crear" : `${notes.length} avisos antes de crear`}>
          {notes.length === 1 ? (
            notes[0]![1]
          ) : (
            <ul className="list-disc space-y-1 pl-4">
              {notes.map(([key, note]) => (
                <li key={key}>{note}</li>
              ))}
            </ul>
          )}
        </Banner>
      )}
      {facts.length > 0 && <p className="max-w-[68ch] text-[13px] leading-5 text-ink-500">{facts.join(" ")}</p>}
      <ul className="max-h-[17.25rem] divide-y divide-line overflow-y-auto rounded-lg ring-1 ring-line" style={SCROLL_HINT}>
        {preview.videos.map((video) => (
          <li key={video.adName} className="px-3 py-2 text-[13px]">
            <div className="flex flex-col gap-x-3 gap-y-0.5 sm:flex-row sm:items-baseline sm:justify-between">
              <span className="min-w-0 break-all text-ink-900">{video.adName}</span>
              <span className="shrink-0 tabular-nums text-ink-500">{videoFacts(video)}</span>
            </div>
            {video.warnings.length > 0 && (
              <ul className="mt-1 space-y-0.5 leading-5 text-warn-fg">
                {video.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── La tanda en marcha ─────────────────────────────────────────────────────

const ITEM_BADGE: Record<PublishItemStatus, { tone: BadgeTone; label: string }> = {
  pending: { tone: "neutral", label: "En cola" },
  uploading: { tone: "info", label: "Subiendo" },
  processing: { tone: "info", label: "Meta lo procesa" },
  done: { tone: "ok", label: "Anuncio creado" },
  failed: { tone: "crit", label: "Falló" },
  cancelled: { tone: "neutral", label: "Cancelado" },
};

function JobPanel({
  storeId,
  job,
  onJob,
  onOpen,
  onClose,
}: {
  storeId: string;
  job: PublishJobView;
  onJob: (job: PublishJobView) => void;
  onOpen: (job: PublishJobView) => void;
  onClose: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [review, setReview] = useState<PublishReview | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const stop = useRef(false);
  const active = useRef(false);

  // La revisión de Meta se lee en vivo: al abrir la tanda, al terminar de subir y a pedido.
  const checkReview = useCallback(async () => {
    setReviewing(true);
    const res = await loadPublishReview(storeId, job.id);
    setReviewing(false);
    if ("error" in res) return setReviewError(res.error);
    setReviewError(null);
    setReview(res.review);
  }, [storeId, job.id]);

  const run = useCallback(async () => {
    if (active.current) return;
    active.current = true;
    stop.current = false;
    setRunning(true);
    setError(null);
    const worker = async (delay: number) => {
      await sleep(delay);
      let failures = 0;
      while (!stop.current) {
        try {
          const res = await fetch("/api/meta-publish/step", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ storeId, jobId: job.id }),
          });
          const body = (await res.json().catch(() => null)) as { next?: string; job?: PublishJobView; error?: string } | null;
          if (res.status >= 400 && res.status < 500) {
            stop.current = true;
            setError(body?.error ?? "No se pudo avanzar la tanda.");
            return;
          }
          if (!res.ok || !body?.job) throw new Error(body?.error ?? "sin respuesta");
          failures = 0;
          onJob(body.job);
          if (body.next === "stop" || needsPerson(body.job)) stop.current = true;
          else if (body.next === "wait") {
            const left = body.job.wait ? Date.parse(body.job.wait.until) - Date.now() : 0;
            await sleep(Math.min(WAIT_POLL_MS.max, Math.max(WAIT_POLL_MS.min, left)));
          }
        } catch {
          failures += 1;
          if (failures >= 5) {
            stop.current = true;
            setError("Se perdió la conexión con Kapta. La tanda sigue en segundo plano: pulsa «Continuar» para ver el avance aquí.");
            return;
          }
          await sleep(2000 * failures);
        }
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, (_, i) => worker(i * 900)));
    const fresh = await loadPublishJob(storeId, job.id);
    if (!("error" in fresh)) onJob(fresh.job);
    active.current = false;
    setRunning(false);
  }, [storeId, job.id, onJob]);

  // Una tanda sin terminar avanza sola al abrirla, salvo que Meta espere a una persona.
  const startOnMount = useRef((job.status === "pending" || job.status === "running") && !needsPerson(job));
  useEffect(() => {
    stop.current = false;
    if (startOnMount.current) {
      startOnMount.current = false;
      void run();
    }
    return () => {
      stop.current = true;
    };
  }, [run]);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    const res = await retryPublish(storeId, job.id);
    setRetrying(false);
    if ("error" in res) return setError(res.error);
    onJob(res.job);
    void run();
  };

  const resume = async () => {
    setRetrying(true);
    setError(null);
    const res = await resumePublish(storeId, job.id);
    setRetrying(false);
    if ("error" in res) return setError(res.error);
    onJob(res.job);
    void run();
  };

  const { counts } = job;
  const reviewable = Boolean(job.newAdsetId) && counts.done > 0;
  useEffect(() => {
    if (reviewable && !running) void checkReview();
  }, [reviewable, running, checkReview]);

  const unfinished = job.status === "pending" || job.status === "running";
  const share = (n: number) => (counts.total ? (n / counts.total) * 100 : 0);
  const percent = Math.round(share(counts.done + counts.failed + counts.cancelled));
  const adsUrl = job.adsManagerUrl;

  const badge: { tone: BadgeTone; label: string } =
    job.status === "failed"
      ? { tone: "crit", label: job.newAdsetId ? `Detenida · ${counts.done} de ${counts.total}` : "No se pudo crear el conjunto" }
      : job.status === "cancelled"
        ? { tone: "neutral", label: counts.done ? `Cancelada · ${counts.done} de ${counts.total}` : "Cancelada" }
      : job.status === "done"
        ? counts.failed
          ? { tone: "warn", label: `Terminó con ${counts.failed === 1 ? "1 fallo" : `${counts.failed} fallos`}` }
          : { tone: "ok", label: "Listo, en pausa" }
        : needsPerson(job)
          ? { tone: "crit", label: `Detenida · ${counts.done} de ${counts.total}` }
          : !job.newAdsetId
            ? { tone: "info", label: running ? "Creando el conjunto" : "Sin empezar" }
            : { tone: "info", label: running ? `Subiendo · ${counts.done} de ${counts.total}` : `En segundo plano · ${counts.done} de ${counts.total}` };

  return (
    <section className={SECTION_CARD} aria-labelledby="publish-job">
      <SectionHead
        id="publish-job"
        title={job.adsetName}
        badge={<Badge tone={badge.tone}>{badge.label}</Badge>}
        help={
          <>
            Campaña {job.campaignName ?? "—"} · carpeta «{job.folderName ?? "—"}» · modelo «{job.modelAdName ?? "—"}»
            {job.dailySpendCap != null && !job.warning ? ` · tope de gasto diario ${job.dailySpendCap.toLocaleString("es-PE")}` : ""}
            {job.dailyBudget != null && !job.warning ? ` · presupuesto diario ${job.dailyBudget.toLocaleString("es-PE")}` : ""}
            {job.byAgent ? " · la pidió el agente de IA" : ""}
          </>
        }
        aside={
          adsUrl ? (
            <a href={adsUrl} target="_blank" rel="noreferrer" className={opsButtonClass("secondary", "sm")}>
              Abrir en Ads Manager <IconArrowUpRight />
            </a>
          ) : undefined
        }
      />

      <div className="mt-4 space-y-3">
        {job.parts > 1 && <BatchParts storeId={storeId} job={job} onOpen={onOpen} />}
        {unfinished && !needsPerson(job) && (
          <Banner tone="info" role="status">
            Avanza también en segundo plano: puedes cerrar esta pestaña. No se sube nada dos veces.
          </Banner>
        )}
        {unfinished && job.wait && <WaitNotice storeId={storeId} wait={job.wait} busy={retrying} onResume={() => void resume()} />}
        {error && (
          <Banner tone="crit" role="alert">
            {error}
          </Banner>
        )}
        {job.status === "failed" && job.error && (
          <Banner tone="crit" title={job.newAdsetId ? "La tanda se detuvo" : "Meta no dejó crear el conjunto nuevo"} role="alert">
            {job.error}
          </Banner>
        )}
        {job.warning && <Banner tone="warn">{job.warning}</Banner>}
        {job.status === "cancelled" && (
          <Banner tone="info">
            Lo que faltaba no se publicó. {counts.done ? "Lo que ya estaba creado sigue en Meta, sin cambios." : "No se creó ningún anuncio."}
          </Banner>
        )}
        {job.status === "done" && counts.done > 0 && (
          <Banner tone="ok" title={counts.done === 1 ? "1 anuncio creado, en pausa" : `${counts.done} anuncios creados, en pausa`}>
            Están en el conjunto «{job.adsetName}», que también nació en pausa. Revísalos y actívalos en Ads Manager. Desde aquí Kapta no
            activa nada; el agente de IA solo puede si le diste ese permiso.
          </Banner>
        )}
        {reviewable && !running && <ReviewSummary review={review} error={reviewError} loading={reviewing} />}

        <div>
          <div className="flex items-baseline justify-between text-[13px] text-ink-500">
            <span>
              {counts.done} de {counts.total} {counts.total === 1 ? "anuncio creado" : "anuncios creados"}
              {counts.failed ? ` · ${counts.failed} con fallo` : ""}
              {counts.cancelled ? ` · ${counts.cancelled === 1 ? "1 cancelado" : `${counts.cancelled} cancelados`}` : ""}
            </span>
            <span className="tabular-nums">{percent}%</span>
          </div>
          <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-wash" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="h-full bg-brand-600 transition-[width] duration-500" style={{ width: `${share(counts.done)}%` }} />
            <div className="h-full bg-crit-fg transition-[width] duration-500" style={{ width: `${share(counts.failed)}%` }} />
          </div>
        </div>
      </div>

      <ul className={cn(CARD_ZONE, "mt-4 divide-y divide-line !pt-0")}>
        {job.items.map((item) => (
          <ItemRow key={item.id} item={item} waiting={job.wait != null} review={item.adId ? review?.ads[item.adId] : undefined} />
        ))}
      </ul>

      {!running && (
        <div className={cn(CARD_ZONE, "mt-0 flex flex-wrap items-center gap-2")}>
          {unfinished && !needsPerson(job) && (
            <OpsButton variant="primary" onClick={() => void run()}>
              {job.newAdsetId || counts.done ? "Continuar" : "Empezar"}
            </OpsButton>
          )}
          {(counts.failed > 0 || job.status === "failed") && (
            <OpsButton variant={unfinished ? "secondary" : "primary"} onClick={retry} disabled={retrying}>
              {retrying ? "Reabriendo…" : job.status === "failed" ? "Reintentar" : counts.failed === 1 ? "Reintentar el que falló" : `Reintentar los ${counts.failed} que fallaron`}
            </OpsButton>
          )}
          {reviewable && (
            <OpsButton onClick={() => void checkReview()} disabled={reviewing}>
              {reviewing ? "Consultando a Meta…" : "Actualizar revisión de Meta"}
            </OpsButton>
          )}
          <OpsButton onClick={onClose}>{unfinished ? "Volver" : "Nueva tanda"}</OpsButton>
        </div>
      )}
    </section>
  );
}

/** Por qué no avanza ahora y cuándo sigue. Lo que pide una persona lleva su botón. */
function WaitNotice({ storeId, wait, busy, onResume }: { storeId: string; wait: NonNullable<PublishJobView["wait"]>; busy: boolean; onResume: () => void }) {
  if (wait.kind === "pace") {
    return (
      <p className="max-w-[68ch] text-[13px] leading-5 text-ink-500">
        {wait.reason} Sigue a las {clock(wait.until)}
      </p>
    );
  }
  const person = wait.kind === "hold" || wait.kind === "token";
  const title =
    wait.kind === "hold" ? "Meta frenó la creación de anuncios en esta cuenta" : wait.kind === "token" ? "Meta no acepta el token de la tienda" : "Meta pidió ir más despacio";
  return (
    <Banner tone={person ? "crit" : "warn"} title={title} role={person ? "alert" : "status"}>
      <p>{wait.reason.replace(`${title}. `, "")}</p>
      <p className="mt-1">Próximo intento de Kapta: {when(wait.until)}</p>
      {person && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <OpsButton size="sm" onClick={onResume} disabled={busy}>
            {busy ? "Reabriendo…" : "Ya lo resolví: continuar"}
          </OpsButton>
          {wait.kind === "token" && (
            <Link href={`/dashboard/${storeId}/settings#meta`} className="text-[13px] font-medium text-brand-700 hover:underline">
              Ajustes › Meta Ads
            </Link>
          )}
        </div>
      )}
    </Banner>
  );
}

/** Las partes de un lote de más de 50 archivos: cómo va cada una, y saltar a otra. */
function BatchParts({ storeId, job, onOpen }: { storeId: string; job: PublishJobView; onOpen: (job: PublishJobView) => void }) {
  const [parts, setParts] = useState<PublishPart[]>([]);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const res = await loadPublishParts(storeId, job.id).catch(() => null);
      if (!alive) return;
      const rows = res && "parts" in res ? res.parts : null;
      if (rows) setParts(rows);
      // Las otras partes avanzan en segundo plano: se vuelve a mirar mientras quede alguna abierta.
      if (!rows || rows.some((p) => p.status === "pending" || p.status === "running")) timer = setTimeout(load, 20_000);
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [storeId, job.id]);

  const open = async (id: string) => {
    setOpening(id);
    const res = await loadPublishJob(storeId, id).catch(() => null);
    setOpening(null);
    if (res && "job" in res) onOpen(res.job);
  };

  return (
    <nav aria-label="Partes del lote" className="space-y-1.5">
      <p className="text-[13px] text-ink-500">
        Parte {job.part} de {job.parts}. Meta admite 50 anuncios por conjunto.
      </p>
      <ul className="flex flex-wrap gap-2">
        {parts.map((p) => {
          const current = p.id === job.id;
          const counts = current ? job.counts : p.counts;
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => void open(p.id)}
                disabled={current || opening !== null}
                aria-current={current ? "true" : undefined}
                className={cn(
                  "rounded-md px-3 py-1.5 text-left text-[13px] ring-1 transition-colors",
                  current ? "bg-brand-50 font-medium text-ink-900 ring-brand-600" : "text-ink-700 ring-line hover:bg-wash",
                )}
              >
                Parte {p.part} <span className="tabular-nums text-ink-500">· {counts.done} de {counts.total}</span>
                {counts.failed || p.status === "failed" ? <span className="text-crit-fg"> · con fallos</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Lo que se enseña en la fila; `clear` y `unknown` no añaden nada a «Anuncio creado». */
const REVIEW_BADGE: Partial<Record<AdReviewState, { tone: BadgeTone; label: string }>> = {
  rejected: { tone: "crit", label: "Rechazado por Meta" },
  in_review: { tone: "info", label: "En revisión" },
  processing: { tone: "info", label: "Meta lo procesa" },
  issues: { tone: "warn", label: "Con problemas" },
  gone: { tone: "neutral", label: "Ya no está en Meta" },
};

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * Qué dice Meta de los anuncios ya creados: un aviso por lo más grave que haya
 * (qué hacer) y una línea con la cuenta entera (cómo está todo).
 */
function ReviewSummary({ review, error, loading }: { review: PublishReview | null; error: string | null; loading: boolean }) {
  if (error) {
    return (
      <p role="alert" className="max-w-[68ch] text-[13px] leading-5 text-warn-fg">
        {error} Lo creado no cambia: pulsa «Actualizar revisión de Meta» para volver a intentar.
      </p>
    );
  }
  if (!review) return loading ? <p className="text-[13px] text-ink-500">Consultando la revisión de Meta…</p> : null;

  const { counts } = review;
  const waiting = counts.in_review + counts.processing;
  const at = new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit" }).format(new Date(review.checkedAt));
  const tally = [
    counts.rejected ? plural(counts.rejected, "rechazado", "rechazados") : "",
    waiting ? `${waiting} en revisión` : "",
    counts.issues ? `${counts.issues} con problemas` : "",
    counts.gone ? (counts.gone === 1 ? "1 ya no está en Meta" : `${counts.gone} ya no están en Meta`) : "",
    counts.clear ? `${counts.clear} sin rechazo` : "",
  ].filter(Boolean);

  return (
    <>
      {counts.rejected ? (
        <Banner tone="crit" title={`Meta rechazó ${plural(counts.rejected, "anuncio", "anuncios")}`} role="status">
          El motivo está en su fila, con las palabras de Meta. No vuelvas a subir ese video sin corregirlo: los rechazos repetidos pueden
          restringir la cuenta publicitaria, y borrar el anuncio no quita la infracción. Si crees que es un error, pide otra revisión en Ads
          Manager.
        </Banner>
      ) : counts.issues ? (
        <Banner tone="warn" title={`Meta ve problemas en ${plural(counts.issues, "anuncio", "anuncios")}`} role="status">
          El detalle está en su fila, con las palabras de Meta. Corrígelo en Ads Manager antes de activar.
        </Banner>
      ) : waiting ? (
        <Banner tone="info" title={`Meta está revisando ${plural(waiting, "anuncio", "anuncios")}`} role="status">
          La mayoría de las revisiones termina en menos de 24 horas. Vuelve a esta tanda y pulsa «Actualizar revisión de Meta».
        </Banner>
      ) : null}
      <p className="max-w-[68ch] text-[13px] leading-5 text-ink-500">
        Revisión de Meta ({at}): {tally.length ? `${tally.join(" · ")}.` : "Meta no devolvió el estado de los anuncios."}
        {counts.clear > 0 && " «Sin rechazo» no es aprobado: mientras están en pausa Meta puede no haberlos revisado todavía, así que vuelve a mirar después de activarlos."}
        {!review.detail && " Meta no devolvió los motivos, solo el estado: míralos en Ads Manager."}
      </p>
    </>
  );
}

function ItemRow({ item, waiting, review }: { item: PublishItemView; waiting: boolean; review?: AdReview }) {
  // Ya está en Meta y solo falta crear su anuncio: Meta no lo está procesando.
  const inLine = item.status === "processing" && (item.mediaType === "image" || waiting);
  const badge = inLine ? { tone: "neutral" as const, label: "Espera su turno" } : ITEM_BADGE[item.status];
  const reviewBadge = item.status === "done" && review ? REVIEW_BADGE[review.state] : undefined;
  const percent = Math.round(item.uploaded * 100);
  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 break-all text-sm text-ink-900">{item.adName}</span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-[13px] tabular-nums text-ink-500">
            {item.status === "uploading" ? `${percent}% de ${megabytes(item.size)}` : megabytes(item.size)}
          </span>
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {reviewBadge && <Badge tone={reviewBadge.tone}>{reviewBadge.label}</Badge>}
        </span>
      </div>
      {reviewBadge && review && review.reasons.length > 0 && (
        <ul className={cn("mt-1 space-y-0.5 break-words text-[13px] leading-5", review.state === "rejected" ? "text-crit-fg" : "text-warn-fg")}>
          {review.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {item.status === "uploading" && (
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-wash">
          <div className="h-full rounded-full bg-brand-600 transition-[width] duration-500" style={{ width: `${percent}%` }} />
        </div>
      )}
      {item.error && (
        <p className={cn("mt-1 break-words text-[13px] leading-5", item.status === "failed" ? "text-crit-fg" : "text-ink-500")}>
          {item.status === "failed" ? item.error : `Reintentando: ${item.error}`}
        </p>
      )}
    </li>
  );
}

// ── Tandas anteriores ──────────────────────────────────────────────────────

function RecentJobs({ storeId, recent, onOpen }: { storeId: string; recent: PublishJobSummary[]; onOpen: (job: PublishJobView) => void }) {
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!recent.length) return null;

  const open = async (id: string) => {
    setOpening(id);
    setError(null);
    const res = await loadPublishJob(storeId, id);
    setOpening(null);
    if ("error" in res) return setError(res.error);
    onOpen(res.job);
  };

  return (
    <section className={SECTION_CARD} aria-labelledby="publish-recent">
      <SectionHead id="publish-recent" title="Tandas anteriores" />
      {error && (
        <Banner tone="crit" role="alert" className="mt-4">
          {error}
        </Banner>
      )}
      <ul className="mt-1 divide-y divide-line">
        {recent.map((job) => {
          const unfinished = job.status === "pending" || job.status === "running";
          const tone: BadgeTone = job.status === "failed" ? "crit" : job.status === "cancelled" ? "neutral" : unfinished ? "info" : job.failed ? "warn" : "ok";
          const label =
            job.status === "failed"
              ? "No se creó el conjunto"
              : job.status === "cancelled"
                ? `Cancelada · ${job.done} de ${job.total}`
              : unfinished
                ? `En marcha · ${job.done} de ${job.total}`
                : job.failed
                  ? `${job.done} de ${job.total} · ${job.failed === 1 ? "1 fallo" : `${job.failed} fallos`}`
                  : `${job.done} ${job.done === 1 ? "anuncio" : "anuncios"}`;
          return (
            <li key={job.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium text-ink-900">{job.adsetName}</p>
                <p className="text-[13px] text-ink-500">
                  {job.campaignName ?? "Campaña"} · {when(job.createdAt)}
                  {job.byAgent ? " · agente de IA" : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge tone={tone}>{label}</Badge>
                <OpsButton size="sm" onClick={() => void open(job.id)} disabled={opening !== null}>
                  {opening === job.id ? "Abriendo…" : unfinished ? "Ver avance" : "Ver"}
                </OpsButton>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
