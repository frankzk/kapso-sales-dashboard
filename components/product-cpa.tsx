"use client";

// «CPA por producto» (MOM §17.8): el panel del tablero. Arriba la tabla que
// decide (CPA ÷ ticket debajo de 16 %: escalar; más de 19 %: reducir), debajo las campañas con su
// producto confirmado o la sugerencia de Kapta para confirmar con un clic. Los
// números vienen calculados del servidor (lib/producto-cpa.ts); aquí solo se
// enseñan y se confirma.

import { Fragment, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatCurrency } from "@/lib/metrics";
import {
  OTHER_ORDERS_VIAS,
  REDUCE_ABOVE,
  SCALE_BELOW,
  campaignAssigned,
  type CampaignProductRow,
  type OtherOrdersVia,
  type ProductBreakdownLine,
  type ProductChoice,
  type ProductCpa,
  type ProductCpaRow,
  type StoreProductCpa,
} from "@/lib/producto-cpa";
import { confirmCampaignProducts, removeCampaignProduct } from "@/app/dashboard/producto-cpa-actions";
import { searchPromotedProducts } from "@/app/dashboard/actions";
import { fatigueText } from "@/lib/ad-fatigue";
import { pctText } from "@/components/figures";
import { cn } from "@/components/ui";
import { Badge, Banner, FIELD_BOX, OpsButton } from "@/components/ops-ui";

const nf = new Intl.NumberFormat("es-PE");
const SEP = " · ";
const TH = "px-3 py-2 text-xs font-semibold text-ink-600";
const TD = "px-3 py-2 align-top tabular-nums";
/** Campañas que se ven antes de «Ver todas». */
const FIRST_CAMPAIGNS = 15;
/** Anuncios del desglose de un producto que se ven antes de «Ver todos». */
const FIRST_ADS = 8;
const RATIO_TONE = { escalar: "text-ok-fg", mantener: "text-ink-900", reducir: "text-warn-fg" } as const;

function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${currency} ${Math.round(n)}`;
  }
}

function shortDay(iso: string): string {
  const [, m, d] = iso.split("-");
  const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${Number(d)} ${months[Number(m) - 1] ?? ""}`;
}

/** Los días que cuentan, para el título: «del 23 dic al 25 dic», o «25 dic» si es uno solo. */
function windowText(w: { from: string; to: string }): string {
  return w.from === w.to ? shortDay(w.to) : `del ${shortDay(w.from)} al ${shortDay(w.to)}`;
}

function SignalBadge({ row }: { row: ProductCpaRow }) {
  if (row.signal === "escalar") return <Badge tone="ok" title={`CPA ÷ ticket debajo del ${pctText(SCALE_BELOW, 0)}`}>Escalar</Badge>;
  if (row.signal === "mantener") {
    return (
      <Badge tone="neutral" title={`CPA ÷ ticket entre el ${pctText(SCALE_BELOW, 0)} y el ${pctText(REDUCE_ABOVE, 0)}`}>
        Mantener
      </Badge>
    );
  }
  if (row.signal === "reducir") return <Badge tone="warn" title={`CPA ÷ ticket de más del ${pctText(REDUCE_ABOVE, 0)}`}>Reducir</Badge>;
  if (row.undecided) {
    return (
      <span
        className="text-[13px] text-warn-fg"
        title="Con su gasto sale una decisión y sumándole el de sus campañas sin confirmar sale otra: confírmalas abajo para decidir"
      >
        Confirma sus campañas
      </span>
    );
  }
  return <span className="text-[13px] text-ink-500">{row.orders ? "—" : "Sin pedidos"}</span>;
}

/** Una tabla del desglose: campañas o anuncios del producto, con su gasto, sus pedidos atribuidos y su CPA atribuido. */
function BreakdownTable({
  title,
  lines,
  cur,
  ads,
  target,
}: {
  title: string;
  lines: ProductBreakdownLine[];
  cur: string;
  ads?: boolean;
  /** La línea de la acción sugerida, para marcarla. */
  target?: { id: string; kind: "subir" | "bajar" } | null;
}) {
  const [all, setAll] = useState(false);
  const shown = ads && !all ? lines.slice(0, FIRST_ADS) : lines;
  return (
    <div className="flex flex-col gap-1.5">
      <h5 className="text-xs font-semibold text-ink-700">{title}</h5>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-xs text-ink-500">
            <th scope="col" className="py-1 pr-3 font-medium">{ads ? "Anuncio" : "Campaña"}</th>
            <th scope="col" className="py-1 pr-3 text-right font-medium">Gasto</th>
            <th scope="col" className="py-1 pr-3 text-right font-medium" title="Pedidos que llegaron por esta campaña o anuncio y llevan el producto">
              Pedidos
            </th>
            <th scope="col" className="py-1 text-right font-medium" title="Gasto ÷ esos pedidos">
              CPA atribuido
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((line) => (
            <tr key={line.id} className="border-b border-line/60 last:border-0">
              <td className="py-1.5 pr-3 align-top">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="break-words text-ink-900">{line.name ?? (ads ? "Anuncio sin nombre" : "Campaña sin nombre")}</span>
                  {target?.id === line.id && (
                    <Badge tone={target.kind === "subir" ? "ok" : "warn"}>{target.kind === "subir" ? "Subir" : "Bajar primero"}</Badge>
                  )}
                  {line.fatigue && (
                    <Badge tone="warn" title={fatigueText(line.fatigue)}>
                      Fatiga
                    </Badge>
                  )}
                </div>
                {ads && line.campaignName && <div className="break-words text-xs text-ink-500">{line.campaignName}</div>}
              </td>
              <td className="py-1.5 pr-3 text-right align-top tabular-nums">{money(line.spend, cur)}</td>
              <td className={cn("py-1.5 pr-3 text-right align-top tabular-nums", line.attributedOrders ? "font-medium text-ink-900" : "text-ink-500")}>
                {nf.format(line.attributedOrders)}
              </td>
              <td className="py-1.5 text-right align-top tabular-nums">{line.attributedCpa != null ? formatCurrency(line.attributedCpa, cur) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ads && lines.length > FIRST_ADS && (
        <div>
          <OpsButton size="sm" variant="ghost" onClick={() => setAll((v) => !v)} className="pointer-coarse:h-11">
            {all ? "Ver menos" : `Ver los ${nf.format(lines.length)} anuncios`}
          </OpsButton>
        </div>
      )}
    </div>
  );
}

const VIA_LABEL: Record<OtherOrdersVia, { title: string; sub: string }> = {
  whatsapp: { title: "Leads · WhatsApp", sub: "los cerró una asesora (llamada o chat) o un bot por WhatsApp" },
  web: { title: "Página web", sub: "la clienta compró sola en el formulario de la web" },
  otros: { title: "Otros", sub: "recompra automática, catálogo de WhatsApp, pedidos a mano…" },
  sin_dato: { title: "Sin dato del canal", sub: "no se pudo leer por dónde se cerró" },
};

const VIA_IN_TEXT: Record<OtherOrdersVia, string> = { whatsapp: "Leads · WhatsApp", web: "la página web", otros: "otro canal", sin_dato: "un canal sin dato" };

const ordersText = (n: number) => `${nf.format(n)} ${n === 1 ? "pedido" : "pedidos"}`;
/** «a», «a y b», «a, b y c». */
const listText = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`);

/**
 * De dónde salieron los pedidos del producto que NO trajeron sus campañas (owner, 15-12-2026: «faltan 16 pedidos por
 * mapear, ¿dónde están esos?… tiene que decir Leads · WhatsApp u orgánico»). Primero por dónde compró la clienta
 * (WhatsApp o la página web) y dentro, qué la trajo: otra campaña de Meta, un anuncio de TikTok, o nada (orgánico).
 */
function OtherOrdersTable({ row, channelsMissing, leadAdsMissing }: { row: ProductCpaRow; channelsMissing: boolean; leadAdsMissing: boolean }) {
  const rest = row.otherOrders.reduce((n, l) => n + l.orders, 0);
  const groups = OTHER_ORDERS_VIAS.map((via) => ({ via, lines: row.otherOrders.filter((l) => l.via === via) }))
    .map((g) => ({ ...g, orders: g.lines.reduce((n, l) => n + l.orders, 0) }))
    .filter((g) => g.orders > 0);
  const tiktok = row.otherOrders.filter((l) => l.kind === "tiktok").reduce((n, l) => n + l.orders, 0);
  const split = OTHER_ORDERS_VIAS.filter((v) => v !== "sin_dato" && row.ordersByVia[v] > 0);
  return (
    <div className="flex flex-col gap-1.5">
      <h5 className="text-xs font-semibold text-ink-700">
        De dónde salieron los otros {ordersText(rest)}
      </h5>
      <p className="text-xs leading-5 text-ink-600">
        {ordersText(row.orders)} {row.orders === 1 ? "lleva" : "llevan"} este producto: {nf.format(row.attributedOrders)} por sus campañas
        {row.earlierLeadOrders > 0 && (
          <>
            {" "}
            ({nf.format(row.earlierLeadOrders)} de {row.earlierLeadOrders === 1 ? "una clienta que escribió" : "clientas que escribieron"} días antes
            y compraron en el periodo)
          </>
        )}{" "}
        y {nf.format(rest)} por otro lado.
        {!channelsMissing && split.length > 0 && (
          <> De los {nf.format(row.orders)}, {listText(split.map((v) => `${nf.format(row.ordersByVia[v])} por ${VIA_IN_TEXT[v]}`))}.</>
        )}
      </p>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-xs text-ink-500">
            <th scope="col" className="py-1 pr-3 font-medium">Por dónde compró y qué la trajo</th>
            <th scope="col" className="py-1 text-right font-medium">Pedidos</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.via}>
              <tr className="border-b border-line/60">
                <th scope="rowgroup" className="py-1.5 pr-3 text-left align-top font-semibold text-ink-900">
                  {VIA_LABEL[g.via].title}
                  <div className="text-xs font-normal text-ink-500">{VIA_LABEL[g.via].sub}</div>
                </th>
                <td className="py-1.5 text-right align-top font-semibold tabular-nums text-ink-900">
                  {nf.format(g.orders)}
                  {row.orders > 0 && <div className="text-xs font-normal text-ink-500">{pctText(g.orders / row.orders, 0)} del total</div>}
                </td>
              </tr>
              {g.lines.map((l) => (
                <tr key={`${l.label}|${l.hint ?? ""}`} className="border-b border-line/60 last:border-0">
                  <td className="py-1.5 pl-4 pr-3 align-top">
                    <div className="break-words text-ink-900">{l.label}</div>
                    {l.hint && <div className="break-words text-xs text-ink-500">{l.hint}</div>}
                  </td>
                  <td className="py-1.5 text-right align-top tabular-nums">{nf.format(l.orders)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      {tiktok > 0 && (
        <p className="text-xs leading-5 text-warn-fg">
          {ordersText(tiktok)} {tiktok === 1 ? "llegó" : "llegaron"} por anuncios de TikTok. Kapta no lee el gasto de TikTok: el CPA de esta fila solo
          divide el gasto de Meta, así que el costo real de cada pedido es más alto.
        </p>
      )}
      {channelsMissing && (
        <p className="text-xs text-warn-fg">No se pudo leer por dónde se cerró cada pedido: sin eso no se distingue WhatsApp de la página web.</p>
      )}
      {leadAdsMissing && (
        <p className="text-xs text-warn-fg">
          No se pudo leer el anuncio del lead de cada pedido: el CPA atribuido solo cuenta a las clientas que escribieron en el periodo, y
          algunos de los que salen sin anuncio pueden venir de uno.
        </p>
      )}
    </div>
  );
}

/**
 * El desglose de un producto (owner, 13-12-2026): qué campaña y qué anuncio le trajeron los pedidos. Cuenta solo los
 * pedidos atribuidos (por el lead del anuncio o el `utm` de la web), como el «CPA atribuido». Y debajo de las campañas,
 * de dónde salieron los demás (owner, 15-12-2026).
 */
function ProductBreakdown({
  row,
  cur,
  channelsMissing,
  leadAdsMissing,
}: {
  row: ProductCpaRow;
  cur: string;
  channelsMissing: boolean;
  leadAdsMissing: boolean;
}) {
  return (
    <div className="flex flex-col gap-4 rounded-lg bg-wash px-3 py-3">
      {row.byCampaign.length > 0 && (
        <BreakdownTable
          title="Por campaña"
          lines={row.byCampaign}
          cur={cur}
          target={row.action?.level === "campaña" ? { id: row.action.id, kind: row.action.kind } : null}
        />
      )}
      {row.otherOrders.length > 0 && <OtherOrdersTable row={row} channelsMissing={channelsMissing} leadAdsMissing={leadAdsMissing} />}
      {row.byAd.length > 0 && (
        <BreakdownTable
          title="Por anuncio"
          lines={row.byAd}
          cur={cur}
          ads
          target={row.action?.level === "anuncio" ? { id: row.action.id, kind: row.action.kind } : null}
        />
      )}
      {row.fatiguedAds > 0 && (
        <p className="text-xs text-warn-fg">
          «Fatiga»: en los últimos 3 días el CTR cayó 30 % o más y la frecuencia diaria no bajó. Pasa el cursor sobre la etiqueta para ver los
          números; rota el creativo.
        </p>
      )}
      {row.campaignOnlyOrders > 0 && (
        <p className="text-xs text-ink-500">
          {nf.format(row.campaignOnlyOrders)} {row.campaignOnlyOrders === 1 ? "pedido llegó" : "pedidos llegaron"} con la campaña pero sin el anuncio
          (la web solo dijo la campaña): cuentan en su campaña, no en un anuncio.
        </p>
      )}
    </div>
  );
}

function ProductTable({ store }: { store: StoreProductCpa }) {
  const cur = store.currency;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const unassigned = Math.max(0, store.spend - store.assignedSpend);
  if (!store.rows.length) {
    return (
      <p className="text-sm text-ink-600">
        Todavía ninguna campaña tiene su producto confirmado. Confírmalo abajo: con eso aparece aquí el CPA de cada producto.
      </p>
    );
  }
  return (
    <div className="@container -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th scope="col" className={cn(TH, "pl-0")}>Producto</th>
            <th scope="col" className={cn(TH, "text-right")}>Gasto</th>
            <th scope="col" className={cn(TH, "text-right")}>Pedidos</th>
            <th scope="col" className={cn(TH, "text-right")}>Ticket</th>
            <th scope="col" className={cn(TH, "text-right")}>CPA</th>
            <th scope="col" className={cn(TH, "text-right")}>CPA ÷ ticket</th>
            <th scope="col" className={TH}>Decisión</th>
            <th scope="col" className={cn(TH, "pr-0 text-right")} title="Gasto ÷ los pedidos de esos días que llegaron por sus anuncios y lo llevan, aunque la clienta escribiera días antes">
              CPA atribuido
            </th>
          </tr>
        </thead>
        <tbody>
          {store.rows.map((row) => {
            const expandable = row.byCampaign.length > 0 || row.byAd.length > 0 || row.otherOrders.length > 0;
            const isOpen = open.has(row.key);
            return (
            <Fragment key={row.key}>
            <tr className={cn("border-b border-line", isOpen && "border-b-0")}>
              <td className={cn(TD, "pl-0")}>
                <div className="font-medium text-ink-900">{row.title}</div>
                {/* En el teléfono la decisión va aquí: sin desplazar la tabla. */}
                {row.ratio != null && (
                  <div className="mt-1 flex items-center gap-2 sm:hidden">
                    <span className={cn("text-[13px] font-semibold", RATIO_TONE[row.signal ?? "mantener"])}>
                      {pctText(row.ratio)}
                    </span>
                    <SignalBadge row={row} />
                  </div>
                )}
                <div className="text-xs text-ink-500">
                  {[
                    row.campaigns ? `${nf.format(row.campaigns)} ${row.campaigns === 1 ? "campaña" : "campañas"}` : null,
                    row.ads ? `${nf.format(row.ads)} ${row.ads === 1 ? "anuncio" : "anuncios"} con su producto` : null,
                    row.unsold ? "sin ventas en el periodo" : null,
                  ]
                    .filter(Boolean)
                    .join(SEP)}
                </div>
                {row.action && (
                  <div className={cn("mt-1 max-w-[52ch] text-xs leading-5", row.action.kind === "subir" ? "text-ok-fg" : "text-warn-fg")}>
                    {row.action.text}
                  </div>
                )}
                {row.fatiguedAds > 0 && (
                  <div className="text-xs text-warn-fg">
                    {nf.format(row.fatiguedAds)} {row.fatiguedAds === 1 ? "anuncio con fatiga: rota el creativo" : "anuncios con fatiga: rota los creativos"}
                  </div>
                )}
                {row.pendingSpend > 0 && (
                  <div
                    className="text-xs text-warn-fg"
                    title="Sus pedidos llevan este producto, pero su gasto no cuenta hasta que la confirmes abajo: el CPA de esta fila puede quedarse corto."
                  >
                    + {money(row.pendingSpend, cur)} de {nf.format(row.pendingCampaigns)}{" "}
                    {row.pendingCampaigns === 1 ? "campaña sin confirmar que parece suya" : "campañas sin confirmar que parecen suyas"}
                  </div>
                )}
                {expandable && (
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggle(row.key)}
                    className="mt-1 inline-flex min-h-6 items-center text-xs font-medium text-brand-700 hover:text-brand-800 pointer-coarse:min-h-11"
                  >
                    {isOpen ? "Ocultar de dónde salen" : "Ver de dónde salen sus pedidos"}
                  </button>
                )}
              </td>
              <td className={cn(TD, "text-right")}>{money(row.spend, cur)}</td>
              <td className={cn(TD, "text-right")}>{nf.format(row.orders)}</td>
              <td className={cn(TD, "text-right")}>{row.ticket != null ? formatCurrency(row.ticket, cur) : "—"}</td>
              <td className={cn(TD, "text-right")}>{row.cpa != null ? formatCurrency(row.cpa, cur) : "—"}</td>
              <td className={cn(TD, "text-right font-semibold", RATIO_TONE[row.signal ?? "mantener"])}>
                {row.ratio != null ? pctText(row.ratio) : "—"}
              </td>
              <td className={TD}>
                <SignalBadge row={row} />
              </td>
              <td className={cn(TD, "pr-0 text-right text-ink-600")}>
                {row.attributedCpa != null ? formatCurrency(row.attributedCpa, cur) : "—"}
                {row.attributedOrders > 0 && <div className="text-xs text-ink-500">{nf.format(row.attributedOrders)} ped.</div>}
              </td>
            </tr>
            {isOpen && (
              <tr className="border-b border-line">
                <td colSpan={8} className="pb-3 pl-0 pr-0">
                  {/* En el teléfono la tabla se desplaza de lado: el desglose se queda en lo que se ve. */}
                  <div className="sticky left-0 max-w-[100cqw]">
                    <ProductBreakdown row={row} cur={cur} channelsMissing={store.channelsMissing} leadAdsMissing={store.leadAdsMissing} />
                  </div>
                </td>
              </tr>
            )}
            </Fragment>
            );
          })}
          {unassigned > 0.5 && (
            <tr className="border-b border-line text-ink-600">
              <td className={cn(TD, "pl-0")}>
                <div className="font-medium">Sin producto</div>
                <div className="text-xs text-ink-500">campañas sin confirmar: no se reparte</div>
              </td>
              <td className={cn(TD, "text-right")}>{money(unassigned, cur)}</td>
              <td colSpan={6} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Sin tildes ni mayúsculas, para buscar «shilajit» o «8 en 1» como se escriba. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

type PickerOption = ProductChoice & { source: "vendido" | "catalogo" };

/**
 * Buscador del producto de una campaña (owner, 13-12-2026: «escribir como si fuese un buscador»). Mientras se escribe
 * filtra los productos vendidos en el periodo y, desde 2 letras, busca también en el catálogo de la tienda
 * (`searchPromotedProducts`, el mismo de «Anuncios de Meta»): así aparece un producto que no se vendió estos días.
 */
function ProductPicker({
  storeId,
  label,
  choices,
  pending,
  onSave,
  onCancel,
}: {
  storeId: string;
  label: string;
  choices: readonly ProductChoice[];
  pending: boolean;
  onSave: (productName: string, skus: string[]) => void;
  onCancel: (() => void) | null;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<PickerOption | null>(null);
  const [openList, setOpenList] = useState(true);
  const [active, setActive] = useState(-1);
  const [remote, setRemote] = useState<PickerOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const version = useRef(0);
  const q = query.trim();

  const local = useMemo<PickerOption[]>(() => {
    const words = plain(q).split(/\s+/).filter(Boolean);
    return choices
      .filter((c) => {
        const hay = plain(`${c.productName} ${c.skus.join(" ")}`);
        return words.every((w) => hay.includes(w));
      })
      .map((c) => ({ ...c, source: "vendido" as const }));
  }, [choices, q]);

  useEffect(() => {
    const v = ++version.current;
    setSearchError(null);
    if (q.length < 2 || (picked && picked.productName === q)) {
      setRemote([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const result = await searchPromotedProducts([storeId], q);
        if (v !== version.current) return;
        setRemote(result.products.map((p) => ({ productName: p.title, skus: p.skus, orders: 0, source: "catalogo" as const })));
        if (result.error) setSearchError(result.error);
      } catch {
        if (v === version.current) setSearchError("No se pudo buscar en el catálogo de la tienda.");
      } finally {
        if (v === version.current) setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [q, storeId, picked]);

  // El catálogo sin repetir lo que ya está entre los vendidos.
  const seen = new Set(local.map((o) => plain(o.productName)));
  const options: PickerOption[] = [...local, ...remote.filter((o) => !seen.has(plain(o.productName)))];
  const choose = (o: PickerOption) => {
    setPicked(o);
    setQuery(o.productName);
    setOpenList(false);
    setActive(-1);
  };
  const showList = openList && !picked && (options.length > 0 || searching || q.length >= 2);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-start gap-2">
        <div className="relative w-full max-w-[420px]">
          <input
            type="text"
            role="combobox"
            aria-label={label}
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            placeholder="Escribe el producto o su SKU…"
            value={query}
            disabled={pending}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
              setPicked(null);
              setOpenList(true);
              setActive(-1);
            }}
            onFocus={() => setOpenList(true)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpenList(true);
                setActive((i) => Math.min(options.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (picked) onSave(picked.productName, picked.skus);
                else if (active >= 0 && options[active]) choose(options[active]!);
              } else if (e.key === "Escape") {
                setOpenList(false);
              }
            }}
            className={cn(FIELD_BOX, "h-9 w-full px-3 pointer-coarse:h-11")}
          />
          {showList && (
            <ul
              id={listId}
              role="listbox"
              aria-label="Productos"
              className="absolute left-0 right-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-lg bg-white py-1 shadow-lg ring-1 ring-line-strong"
            >
              {options.map((o, i) => {
                const firstCatalog = o.source === "catalogo" && (i === 0 || options[i - 1]!.source !== "catalogo");
                return (
                  <Fragment key={`${o.source}-${o.productName}-${i}`}>
                    {i === 0 && o.source === "vendido" && (
                      <li role="presentation" className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-500">
                        Vendidos en el periodo
                      </li>
                    )}
                    {firstCatalog && (
                      <li role="presentation" className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ink-500">
                        Catálogo de la tienda
                      </li>
                    )}
                    <li
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === active}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choose(o)}
                      className={cn(
                        "cursor-pointer px-3 py-2 text-[13px] leading-5 text-ink-900 pointer-coarse:py-3",
                        i === active ? "bg-brand-50" : "hover:bg-wash",
                      )}
                    >
                      <span>{o.productName}</span>
                      <span className="ml-1.5 text-xs text-ink-500">
                        {o.source === "vendido" ? `${nf.format(o.orders)} ${o.orders === 1 ? "pedido" : "pedidos"}` : o.skus.length ? `SKU ${o.skus.join(", ")}` : ""}
                      </span>
                    </li>
                  </Fragment>
                );
              })}
              {searching && <li role="presentation" className="px-3 py-2 text-[13px] text-ink-500">Buscando en el catálogo…</li>}
              {!searching && q.length >= 2 && options.length === 0 && (
                <li role="presentation" className="px-3 py-2 text-[13px] text-ink-500">
                  Ningún producto con «{q}». Prueba con otra palabra o con el SKU.
                </li>
              )}
              {searchError && <li role="presentation" className="px-3 py-2 text-[13px] text-crit-fg">{searchError}</li>}
            </ul>
          )}
        </div>
        <OpsButton
          size="sm"
          variant="primary"
          disabled={pending || !picked}
          onClick={() => picked && onSave(picked.productName, picked.skus)}
          className="h-9 pointer-coarse:h-11"
        >
          Guardar
        </OpsButton>
        {onCancel && (
          <OpsButton size="sm" variant="ghost" disabled={pending} onClick={onCancel} className="h-9 pointer-coarse:h-11">
            Cancelar
          </OpsButton>
        )}
      </div>
    </div>
  );
}

function CampaignProductCell({
  storeId,
  row,
  store,
  canAssign,
  locked,
}: {
  storeId: string;
  row: CampaignProductRow;
  store: StoreProductCpa;
  canAssign: boolean;
  locked: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = canAssign && !locked;
  const save = (productName: string, skus: string[]) =>
    startTransition(async () => {
      setError(null);
      const result = await confirmCampaignProducts({ storeId, items: [{ campaignId: row.campaignId, productName, skus }] });
      if (!result.ok) return setError(result.error);
      setChoosing(false);
      router.refresh();
    });
  const remove = () =>
    startTransition(async () => {
      setError(null);
      const result = await removeCampaignProduct({ storeId, campaignId: row.campaignId });
      if (!result.ok) return setError(result.error);
      router.refresh();
    });

  if (row.adLevelSpend >= row.spend) {
    return <Badge tone="neutral" title="Cada anuncio tiene su producto en «Anuncios de Meta»: manda sobre la campaña">Por anuncio</Badge>;
  }
  const leaderNote = row.leader
    ? `${pctText(row.leader.share, 0)} de ${nf.format(row.attributedOrders)} ${row.attributedOrders === 1 ? "pedido" : "pedidos"}`
    : row.attributedOrders
      ? `${nf.format(row.attributedOrders)} pedidos sin productos`
      : "sin pedidos atribuidos";

  const picker = (
    <ProductPicker
      storeId={storeId}
      label={`Producto de la campaña ${row.campaignName ?? row.campaignId}`}
      choices={store.choices}
      pending={pending}
      onSave={save}
      onCancel={row.confirmed || row.leader ? () => setChoosing(false) : null}
    />
  );

  return (
    <div className="flex flex-col gap-1.5">
      {row.confirmed ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-ink-900">{row.confirmed.productName}</span>
          <Badge tone="ok">Confirmado</Badge>
          {row.adLevelSpend > 0 && <span className="text-xs text-ink-500">{money(row.adLevelSpend, store.currency)} de anuncios con su producto</span>}
          {editable && !choosing && (
            <>
              <OpsButton size="sm" variant="ghost" disabled={pending} onClick={() => setChoosing(true)} className="pointer-coarse:h-11">
                Cambiar
              </OpsButton>
              <OpsButton size="sm" variant="ghost" disabled={pending} onClick={remove} className="pointer-coarse:h-11">
                Quitar
              </OpsButton>
            </>
          )}
        </div>
      ) : row.suggested && row.leader ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-ink-900">
            <span className="text-ink-500">Sugerido: </span>
            <span className="font-medium">{row.leader.productName}</span>
          </span>
          <span className="text-xs text-ink-500">{leaderNote}</span>
          {editable && !choosing && (
            <>
              <OpsButton
                size="sm"
                variant="primary"
                disabled={pending}
                onClick={() => save(row.leader!.productName, row.leader!.skus)}
                className="pointer-coarse:h-11"
              >
                Confirmar
              </OpsButton>
              <OpsButton size="sm" variant="ghost" disabled={pending} onClick={() => setChoosing(true)} className="pointer-coarse:h-11">
                Elegir otro
              </OpsButton>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-[13px] text-ink-600">
            Sin sugerencia{SEP}
            {row.leader ? `${row.leader.productName}: ${leaderNote}` : leaderNote}
          </span>
          {editable && !choosing && (
            <div>
              <OpsButton size="sm" disabled={pending} onClick={() => setChoosing(true)} className="pointer-coarse:h-11">
                Elegir producto
              </OpsButton>
            </div>
          )}
        </div>
      )}
      {editable && choosing && picker}
      {error && (
        <p role="alert" className="text-xs text-crit-fg">
          {error}
        </p>
      )}
    </div>
  );
}

type CampaignTab = "todos" | "asignados" | "por_asignar";
const CAMPAIGN_TABS: readonly { key: CampaignTab; label: string }[] = [
  { key: "todos", label: "Todos" },
  { key: "asignados", label: "Asignados" },
  { key: "por_asignar", label: "Por asignar" },
];

function CampaignTable({ store, canAssign, locked }: { store: StoreProductCpa; canAssign: boolean; locked: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [all, setAll] = useState(false);
  const [tab, setTab] = useState<CampaignTab>("todos");
  const [error, setError] = useState<string | null>(null);
  const suggested = store.campaigns.filter((c) => c.suggested && c.leader);
  const counts: Record<CampaignTab, number> = {
    todos: store.campaigns.length,
    asignados: store.campaigns.filter(campaignAssigned).length,
    por_asignar: store.campaigns.filter((c) => !campaignAssigned(c)).length,
  };
  const listed = tab === "todos" ? store.campaigns : store.campaigns.filter((c) => campaignAssigned(c) === (tab === "asignados"));
  const shown = all ? listed : listed.slice(0, FIRST_CAMPAIGNS);
  const confirmAll = () =>
    startTransition(async () => {
      setError(null);
      const result = await confirmCampaignProducts({
        storeId: store.storeId,
        items: suggested.map((c) => ({ campaignId: c.campaignId, productName: c.leader!.productName, skus: c.leader!.skus })),
      });
      if (!result.ok) return setError(result.error);
      router.refresh();
    });
  return (
    <div className="flex flex-col gap-3">
      {canAssign && !locked && suggested.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <OpsButton variant="primary" size="sm" disabled={pending} onClick={confirmAll} className="pointer-coarse:h-11">
            Confirmar las {nf.format(suggested.length)} sugeridas
          </OpsButton>
          <span className="text-[13px] text-ink-500">
            {money(suggested.reduce((n, c) => n + c.spend, 0), store.currency)} de gasto. Revisa la lista antes: una vez confirmada, la campaña cuenta para ese producto.
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-crit-fg">
          {error}
        </p>
      )}
      {/* Owner, 13-12-2026: «3 tabs, todos, asignados y por asignar». */}
      <div role="tablist" aria-label="Campañas" className="inline-flex w-fit gap-0.5 rounded-lg bg-wash p-0.5 ring-1 ring-inset ring-line">
        {CAMPAIGN_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => {
              setTab(t.key);
              setAll(false);
            }}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium pointer-coarse:h-11",
              tab === t.key ? "bg-white text-ink-900 shadow-sm ring-1 ring-line" : "text-ink-600 hover:text-ink-900",
            )}
          >
            {t.label}
            <span className={cn("tabular-nums", tab === t.key ? "text-ink-600" : "text-ink-500")}>{nf.format(counts[t.key])}</span>
          </button>
        ))}
      </div>
      {!listed.length && (
        <p className="text-sm text-ink-600">{tab === "asignados" ? "Ninguna campaña tiene su producto todavía." : "Todas las campañas tienen su producto."}</p>
      )}
      {/* En el teléfono cada campaña va en bloque: nombre y gasto arriba, producto debajo a todo el ancho. */}
      {listed.length > 0 && (
      <table className="block w-full text-sm sm:table">
        <thead className="hidden sm:table-header-group">
          <tr className="border-b border-line text-left">
            <th scope="col" className={cn(TH, "pl-0")}>Campaña</th>
            <th scope="col" className={cn(TH, "text-right")}>Gasto</th>
            <th scope="col" className={cn(TH, "pr-0")}>Producto</th>
          </tr>
        </thead>
        <tbody className="block sm:table-row-group">
          {shown.map((row) => (
            <tr key={row.campaignId} className="grid grid-cols-[minmax(0,1fr)_auto] border-b border-line pb-2 sm:table-row sm:pb-0">
              <td className={cn(TD, "pl-0 sm:max-w-[280px]")}>
                <div className="break-words font-medium text-ink-900">{row.campaignName ?? "Campaña sin nombre"}</div>
                <div className="break-all font-mono text-xs text-ink-500">{row.campaignId}</div>
              </td>
              <td className={cn(TD, "pr-0 text-right sm:pr-3")}>{money(row.spend, store.currency)}</td>
              <td className={cn(TD, "col-span-2 pl-0 pr-0 pt-0 sm:pl-3 sm:pt-2")}>
                <CampaignProductCell storeId={store.storeId} row={row} store={store} canAssign={canAssign} locked={locked} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      )}
      {listed.length > FIRST_CAMPAIGNS && (
        <div>
          <OpsButton size="sm" variant="ghost" onClick={() => setAll((v) => !v)} className="pointer-coarse:h-11">
            {all ? "Ver menos" : `Ver las ${nf.format(listed.length)} campañas`}
          </OpsButton>
        </div>
      )}
    </div>
  );
}

export function ProductCpaPanel({
  data,
  storeNames,
  canAssign,
  single,
}: {
  data: ProductCpa;
  storeNames: Record<string, string>;
  canAssign: boolean;
  single: boolean;
}) {
  return (
    <div className="flex flex-col gap-8">
      {data.confirmationsMissing && (
        <Banner tone="warn" title="Falta aplicar la migración 0370">
          Mientras tanto solo cuenta el producto puesto en cada anuncio (en «Anuncios de Meta») y no se pueden confirmar campañas.
        </Banner>
      )}
      {!canAssign && (
        <p className="text-[13px] text-ink-500">Tu rol puede ver el CPA por producto, pero no confirmar el producto de una campaña.</p>
      )}
      {data.stores.map((store) => {
        const coverage = store.spend > 0 ? store.assignedSpend / store.spend : 0;
        const pendingSuggestions = store.campaigns.filter((c) => c.suggested).length;
        return (
          <div key={store.storeId} className="flex flex-col gap-6">
            {!single && <h3 className="text-base font-semibold text-ink-900">{storeNames[store.storeId] ?? "Tienda"}</h3>}
            <section className="flex flex-col gap-3">
              <div>
                <h4 className="text-sm font-semibold leading-5 text-ink-900">
                  Por producto{SEP}
                  {windowText(store.window)}
                </h4>
                {store.cut && (
                  <p className="mt-0.5 max-w-[72ch] text-[13px] font-medium leading-5 text-ink-900">
                    Cuenta el gasto y los pedidos hasta el {shortDay(store.window.to)}. Si en Meta ves más gasto, es de los días siguientes, que aún no
                    entran aquí.
                  </p>
                )}
                <p className="mt-0.5 max-w-[72ch] text-[13px] leading-5 text-ink-500">
                  CPA = gasto ÷ todos los pedidos de la tienda que llevan el producto. CPA ÷ ticket = gasto ÷ ventas del producto: debajo del{" "}
                  {pctText(SCALE_BELOW, 0)}, escalar; más del {pctText(REDUCE_ABOVE, 0)}, reducir; entre los dos, mantener.{" "}
                  {pctText(coverage, 0)} del gasto ({money(store.assignedSpend, store.currency)} de {money(store.spend, store.currency)}) tiene producto.
                  {store.unknownCurrencies.length ? ` Sin el gasto en ${store.unknownCurrencies.join(", ")}.` : ""}
                </p>
              </div>
              <ProductTable store={store} />
            </section>
            <section className="flex flex-col gap-3">
              <div>
                <h4 className="text-sm font-semibold leading-5 text-ink-900">Producto de cada campaña</h4>
                <p className="mt-0.5 max-w-[72ch] text-[13px] leading-5 text-ink-500">
                  Kapta sugiere el producto cuando 10 o más pedidos de la campaña y el 80 % o más llevan el mismo. La sugerencia no cuenta hasta que la
                  confirmas. Un anuncio con su propio producto (en «Anuncios de Meta») manda sobre su campaña.
                  {pendingSuggestions ? ` ${nf.format(pendingSuggestions)} por confirmar.` : ""}
                </p>
              </div>
              {store.campaigns.length ? (
                <CampaignTable store={store} canAssign={canAssign} locked={data.confirmationsMissing} />
              ) : (
                <p className="text-sm text-ink-600">Sin campañas con gasto en esos días.</p>
              )}
            </section>
          </div>
        );
      })}
    </div>
  );
}
