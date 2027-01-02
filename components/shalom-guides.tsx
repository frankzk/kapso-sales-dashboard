"use client";

// «Guías de Shalom» (MOM §12, 31-12-2026, 0398): el buscador por número y las
// guías de la cuenta de Shalom que Kapta no tiene, separadas por lo que son:
// enviadas de más, repetidas que no salieron, por registrar y por revisar.
//
// Esta pantalla explica y enlaza; no crea, vincula ni anula guías. Registrar se
// hace en la ficha del pedido («Ya la creé en Shalom Pro») y anular, en Shalom Pro.

import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { cn } from "@/components/ui";
import { Badge, Banner, FIELD, FIELD_BOX, OpsButton, SECTION_CARD, SectionHead, StatusCard, type BadgeTone } from "@/components/ops-ui";
import { CopyButton } from "@/components/copy-button";
import { IconSearch } from "@/components/icons";
import { readShalomNow, reviewShalomGuide, type ShalomGuideActionState } from "@/app/dashboard/envios/shalom/actions";
import { orderDrawerHref } from "@/lib/order-drawer-href";
import { GUIDE_GROUPS, MATCH_VIA_LABEL, type GuideGroup } from "@/lib/shalom/unregistered";
import type { ShalomGuideLookup, ShalomGuideOrder, ShalomGuidesData, ShalomGuideView } from "@/lib/shalom/unregistered-access";

const LIMA = new Intl.DateTimeFormat("es-PE", {
  timeZone: "America/Lima",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parts(iso: string): Record<string, string> {
  return Object.fromEntries(LIMA.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
}
function day(iso: string | null): string | null {
  if (!iso) return null;
  const p = parts(iso);
  return `${p.day}-${p.month}`;
}
function stamp(iso: string): string {
  const p = parts(iso);
  return `${p.day}-${p.month} ${p.hour}:${p.minute}`;
}

const GROUP: Record<GuideGroup, { label: string; help: string; empty: string }> = {
  duplicadas: {
    label: "Enviadas de más",
    help: "El pedido ya tenía otra guía y Shalom recibió también la caja de esta. Confirma con la clienta cuál recogió y pide el retorno de la otra.",
    empty: "Ningún pedido tiene dos envíos por Shalom.",
  },
  sin_enviar: {
    label: "Sin enviar",
    help: "Guías que se crearon y Shalom nunca recibió la caja: no costaron un envío. Las «Vencidas» ya no sirven y no hay que hacer nada con ellas. Las «Repetidas» todavía se pueden usar: anúlalas en Shalom Pro.",
    empty: "No hay guías sin enviar.",
  },
  registrar: {
    label: "Por registrar",
    help: "La caja de este pedido va con esta guía y Kapta no lo sabe: no la rastrea ni le avisa a la clienta. Abre el pedido → Operar → Shalom → «Ya la creé en Shalom Pro» y escribe el número y el código.",
    empty: "No falta registrar ninguna guía.",
  },
  revisar: {
    label: "Por revisar",
    help: "No hay un pedido en Kapta con ese DNI, celular o nombre, o hay más de uno posible. Puede ser un envío que no es de una venta.",
    empty: "No queda ninguna guía por revisar.",
  },
};

/** Qué es esta guía, en una chapa. */
function verdictBadge(g: ShalomGuideView): { tone: BadgeTone; text: string } {
  if (g.expired) return { tone: "neutral", text: "Vencida, no salió" };
  const sure = g.orders.length > 0 && g.orders.every((o) => o.via !== "nombre" && o.via !== "telefono");
  if (g.verdict === "duplicada") {
    if (g.sent === false) return { tone: "neutral", text: "Repetida, sin enviar" };
    return sure && g.sent ? { tone: "crit", text: "Enviada de más" } : { tone: "warn", text: "Posible duplicada" };
  }
  if (g.verdict === "cambiar_guia") return { tone: "warn", text: "La caja va con esta guía" };
  if (g.verdict === "falta_registrar") return { tone: "warn", text: "Falta registrarla" };
  if (g.verdict === "varios") return { tone: "neutral", text: "Más de un pedido posible" };
  return { tone: "neutral", text: "Sin pedido en Kapta" };
}

const DISCARDED = { volvio: "volvió", anulada: "anulada en Kapta", no_existe: "Shalom ya no la encuentra" } as const;

function OrderLine({ order }: { order: ShalomGuideOrder }) {
  const pathname = usePathname();
  const search = useSearchParams();
  return (
    <div className="rounded-lg bg-wash px-3 py-2 text-[13px] leading-5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <Link
          href={orderDrawerHref(order.orderId, "operar", { pathname, search: search.toString() })}
          className="font-semibold text-brand-700 hover:underline"
        >
          {order.orderName}
        </Link>
        <span className="text-ink-700">{order.statusLabel}</span>
        <span className="text-ink-500">
          {[order.storeName, order.createdAt ? `pedido del ${day(order.createdAt)}` : null, MATCH_VIA_LABEL[order.via]].filter(Boolean).join(" · ")}
        </span>
      </div>
      {order.products && <p className="text-ink-500">{order.products}</p>}
      {order.guides.length ? (
        <ul className="mt-1 space-y-0.5">
          {order.guides.map((g, i) => (
            <li key={`${g.number ?? g.courier}-${i}`} className={g.discarded ? "text-ink-500" : "text-ink-700"}>
              {g.courier}
              {g.number && <span className="ml-1 font-mono tabular-nums">{g.number}</span>}
              {g.discarded !== "anulada" && ` · ${g.stateLabel}`}
              {g.createdAt && ` · creada el ${day(g.createdAt)}`}
              {g.discarded && ` · ${DISCARDED[g.discarded]}`}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-ink-500">Sin otra guía en Kapta.</p>
      )}
    </div>
  );
}

function GuideRow({ guide, canManage }: { guide: ShalomGuideView; canManage: boolean }) {
  const router = useRouter();
  const [reviewing, setReviewing] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const badge = verdictBadge(guide);

  const send = (reviewed: boolean) =>
    startTransition(async () => {
      setError(null);
      const res = await reviewShalomGuide(guide.guideNumber, reviewed, note);
      if (res.error) setError(res.error);
      else {
        setReviewing(false);
        router.refresh();
      }
    });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-mono text-sm font-semibold tabular-nums text-ink-900">{guide.guideNumber}</span>
        <CopyButton value={guide.guideNumber} label="el número de guía" />
        <Badge tone={badge.tone}>{badge.text}</Badge>
        {guide.gone && <Badge>Ya no está en Shalom</Badge>}
        <span className="text-[13px] text-ink-700">
          {guide.stateLabel
            ? `${guide.stateLabel}${guide.stateAt ? ` el ${day(guide.stateAt)}` : ""}`
            : "Shalom no dio su estado"}
        </span>
      </div>
      <p className="text-[13px] leading-5 text-ink-500">
        <span className="text-ink-700">{guide.recipientName ?? "Sin destinatario"}</span>
        {[
          guide.recipientPhone,
          guide.createdAt ? `creada el ${day(guide.createdAt)}` : null,
          guide.codigo ? `código ${guide.codigo}` : null,
          guide.cancelledInKapta ? "Kapta la anuló" : null,
        ]
          .filter(Boolean)
          .map((t) => ` · ${t}`)
          .join("")}
      </p>
      {guide.orders.map((o) => (
        <OrderLine key={o.orderId} order={o} />
      ))}
      {guide.expired && guide.waitingOrders.length > 0 && (
        <p className="text-[13px] font-medium text-warn-fg">
          {guide.waitingOrders.join(" y ")} {guide.waitingOrders.length === 1 ? "sigue" : "siguen"} sin terminar y sin una guía que sirva: revisa si la caja salió.
        </p>
      )}
      {guide.hiddenOrders > 0 && (
        <p className="text-[13px] text-ink-500">
          {guide.hiddenOrders === 1 ? "Puede ser de un pedido de una tienda que no ves." : `Puede ser de ${guide.hiddenOrders} pedidos de una tienda que no ves.`}
        </p>
      )}
      {guide.siblings.length > 0 && (
        <p className="text-[13px] text-ink-700">
          La misma persona tiene {guide.siblings.length === 1 ? "otra guía" : "otras guías"} que Kapta no tiene:{" "}
          <span className="font-mono tabular-nums">{guide.siblings.join(", ")}</span>
        </p>
      )}
      {guide.dismissed ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-500">
          <span>
            Revisada el {stamp(guide.dismissed.at)}
            {guide.dismissed.note ? `: ${guide.dismissed.note}` : ""}
          </span>
          {canManage && (
            <OpsButton variant="ghost" size="sm" onClick={() => send(false)} disabled={pending}>
              Devolver a la lista
            </OpsButton>
          )}
        </div>
      ) : (
        canManage &&
        !guide.gone &&
        (reviewing ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send(true);
            }}
          >
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              autoFocus
              placeholder="Qué se hizo (se pidió el retorno, no es una venta…)"
              className={cn(FIELD_BOX, "h-8 w-full px-3 text-[13px] sm:w-96 pointer-coarse:h-11")}
              aria-label={`Qué se hizo con la guía ${guide.guideNumber}`}
            />
            <OpsButton type="submit" size="sm" disabled={pending || !note.trim()}>
              {pending ? "Guardando…" : "Guardar"}
            </OpsButton>
            <OpsButton variant="ghost" size="sm" onClick={() => setReviewing(false)} disabled={pending}>
              Cancelar
            </OpsButton>
          </form>
        ) : (
          <OpsButton variant="ghost" size="sm" className="-ml-2" onClick={() => setReviewing(true)}>
            Marcar como revisada
          </OpsButton>
        ))
      )}
      {error && (
        <p role="alert" className="text-[13px] text-crit-fg">
          {error}
        </p>
      )}
    </div>
  );
}

/** La respuesta del buscador: de quién es, o por qué no aparece. */
function SearchResult({ result, query, read, canManage }: {
  result: ShalomGuideLookup | null;
  query: string;
  read: ShalomGuidesData["read"];
  canManage: boolean;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  if (!result) return <Banner tone="crit" role="alert">No se pudo buscar. Inténtalo de nuevo.</Banner>;
  switch (result.kind) {
    case "sin_numero":
      return <Banner tone="warn" role="status">Escribe el número de la guía, por ejemplo 108045202.</Banner>;
    case "otra_tienda":
      return <Banner tone="neutral" role="status">La guía {result.guideNumber} está en Kapta, en un pedido de una tienda que no ves.</Banner>;
    case "no_esta":
      return (
        <Banner tone="warn" role="status" title={`La guía ${result.query} no aparece`}>
          {read
            ? `No está en Kapta ni en la cuenta de Shalom, leída el ${stamp(read.at)}${read.from ? ` desde el ${read.from.slice(8, 10)}-${read.from.slice(5, 7)}` : ""}. Si se creó después, lee Shalom otra vez; si es más antigua, búscala en Shalom Pro.`
            : "No está en Kapta. Todavía no se ha leído la cuenta de Shalom."}
        </Banner>
      );
    case "sin_registrar":
      return (
        <section aria-label={`Resultado de ${query}`} className={SECTION_CARD}>
          <GuideRow guide={result.guide} canManage={canManage} />
        </section>
      );
    case "registrada":
      return (
        <section aria-label={`Resultado de ${query}`} className={cn("space-y-2", SECTION_CARD)}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="font-mono text-sm font-semibold tabular-nums text-ink-900">{result.guideNumber}</span>
            <CopyButton value={result.guideNumber} label="el número de guía" />
            <Badge tone={result.cancelled ? "neutral" : "ok"}>{result.cancelled ? "Anulada en Kapta" : "Registrada en Kapta"}</Badge>
            <span className="text-[13px] text-ink-700">
              {result.courier} · {result.stateLabel}
            </span>
          </div>
          <p className="text-[13px] leading-5 text-ink-500">
            {result.orderId ? (
              <Link
                href={orderDrawerHref(result.orderId, "operar", { pathname, search: search.toString() })}
                className="font-semibold text-brand-700 hover:underline"
              >
                {result.orderName ?? "Abrir el pedido"}
              </Link>
            ) : (
              <span className="text-ink-700">{result.orderName ?? "Sin pedido vinculado"}</span>
            )}
            {[result.customerName, result.storeName, result.createdAt ? `creada el ${day(result.createdAt)}` : null]
              .filter(Boolean)
              .map((t) => ` · ${t}`)
              .join("")}
          </p>
        </section>
      );
  }
}

export function ShalomGuides({ query, result, data, canManage }: {
  query: string;
  /** undefined: no se buscó nada. null: la búsqueda falló. */
  result: ShalomGuideLookup | null | undefined;
  /** Null: la lista no se pudo leer. */
  data: ShalomGuidesData | null;
  canManage: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [text, setText] = useState(query);
  const [searching, startSearch] = useTransition();
  const [reading, startReading] = useTransition();
  const [message, setMessage] = useState<ShalomGuideActionState | null>(null);
  const guides = data?.guides ?? [];
  const count = (g: GuideGroup) => guides.filter((x) => x.group === g).length;
  const [picked, setPicked] = useState<GuideGroup | null>(null);
  // Sin elegir, el primer montón con algo: las enviadas de más van antes.
  const group = picked ?? GUIDE_GROUPS.find((g) => count(g) > 0) ?? "duplicadas";
  const shown = guides.filter((g) => g.group === group);
  const unknown = guides.filter((g) => g.sent === null).length;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    startSearch(() => router.push(value ? `${pathname}?guia=${encodeURIComponent(value)}` : pathname));
  };
  const read = () =>
    startReading(async () => {
      setMessage(null);
      const res = await readShalomNow();
      setMessage(res);
      if (!res.error) router.refresh();
    });

  return (
    <div className="space-y-6">
      <header className="space-y-4">
        <div className="min-w-0">
          <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em] text-ink-900">Guías de Shalom</h1>
          <p className="mt-1 max-w-[72ch] text-sm text-ink-500">
            Busca de qué pedido es una guía, aunque no esté registrada, y revisa las de la cuenta de Shalom que Kapta no tiene.
          </p>
        </div>
        <form role="search" onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
          <div className="relative sm:w-96">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500" />
            <input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Número de guía"
              aria-label="Número de guía"
              className={cn(FIELD, "pl-9 pointer-coarse:h-11 pointer-coarse:text-base")}
            />
          </div>
          <OpsButton type="submit" variant="primary" disabled={searching} className="pointer-coarse:h-11">
            {searching ? "Buscando…" : "Buscar guía"}
          </OpsButton>
        </form>
      </header>

      {result !== undefined && <SearchResult result={result} query={query} read={data?.read ?? null} canManage={canManage} />}

      <section aria-labelledby="shalom-sobrantes-title" className={cn("space-y-4", SECTION_CARD)}>
        <SectionHead
          id="shalom-sobrantes-title"
          title="En Shalom y no en Kapta"
          badge={data ? <Badge tone={guides.length ? "warn" : "ok"}>{guides.length}</Badge> : undefined}
          help={
            data?.read
              ? `Última lectura de la cuenta: ${stamp(data.read.at)}, ${data.read.guides.toLocaleString("es-PE")} guías. Se lee sola a las 8:10, 12:10, 16:10 y 20:10.`
              : "La cuenta se lee sola a las 8:10, 12:10, 16:10 y 20:10."
          }
          aside={
            canManage && data ? (
              <OpsButton size="sm" onClick={read} disabled={reading} className="pointer-coarse:h-11">
                {reading ? "Leyendo Shalom…" : "Leer Shalom ahora"}
              </OpsButton>
            ) : undefined
          }
        />
        {reading && (
          <p role="status" className="text-[13px] text-ink-500">
            Shalom entrega la cuenta entera: puede tardar hasta dos minutos.
          </p>
        )}
        {message && (
          <Banner tone={message.error ? "crit" : "ok"} role={message.error ? "alert" : "status"}>
            {message.error ?? message.notice}
          </Banner>
        )}
        {!data ? (
          <Banner tone="warn">No se pudo leer la lista. El buscador sí encuentra las guías registradas en Kapta.</Banner>
        ) : !data.read ? (
          <Banner tone="info">Todavía no se ha leído la cuenta de Shalom con esta función. La lista aparece después de la próxima lectura.</Banner>
        ) : (
          <>
            {unknown > 0 && (
              <Banner tone="warn">
                {unknown === 1 ? "Shalom no dio el estado de 1 guía" : `Shalom no dio el estado de ${unknown} guías`}. Hasta que lo
                dé, no se sabe si la caja salió. Se vuelve a preguntar en la próxima lectura.
              </Banner>
            )}
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {GUIDE_GROUPS.map((g) => (
                <StatusCard key={g} label={GROUP[g].label} value={count(g)} active={g === group} onClick={() => setPicked(g)} />
              ))}
            </div>
            {shown.length ? (
              <>
                <p className="max-w-[80ch] text-[13px] leading-5 text-ink-500">{GROUP[group].help}</p>
                <ul className="divide-y divide-line">
                  {shown.map((g) => (
                    <li key={g.guideNumber} className="py-4 first:pt-0 last:pb-0">
                      <GuideRow guide={g} canManage={canManage} />
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="py-6 text-center text-sm text-ink-500">{GROUP[group].empty}</p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
