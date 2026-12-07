"use client";

// «CPA por producto» (MOM §17.8): el panel del tablero. Arriba la tabla que
// decide (CPA ÷ ticket debajo de 16 %: escalar; más de 19 %: reducir), debajo las campañas con su
// producto confirmado o la sugerencia de Kapta para confirmar con un clic. Los
// números vienen calculados del servidor (lib/producto-cpa.ts); aquí solo se
// enseñan y se confirma.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatCurrency } from "@/lib/metrics";
import { REDUCE_ABOVE, SCALE_BELOW, type CampaignProductRow, type ProductCpa, type ProductCpaRow, type StoreProductCpa } from "@/lib/producto-cpa";
import { confirmCampaignProducts, removeCampaignProduct } from "@/app/dashboard/producto-cpa-actions";
import { pctText } from "@/components/figures";
import { cn } from "@/components/ui";
import { Badge, Banner, FIELD_BOX, OpsButton } from "@/components/ops-ui";

const nf = new Intl.NumberFormat("es-PE");
const SEP = " · ";
const TH = "px-3 py-2 text-xs font-semibold text-ink-600";
const TD = "px-3 py-2 align-top tabular-nums";
/** Campañas que se ven antes de «Ver todas». */
const FIRST_CAMPAIGNS = 15;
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

function ProductTable({ store }: { store: StoreProductCpa }) {
  const cur = store.currency;
  const unassigned = Math.max(0, store.spend - store.assignedSpend);
  if (!store.rows.length) {
    return (
      <p className="text-sm text-ink-600">
        Todavía ninguna campaña tiene su producto confirmado. Confírmalo abajo: con eso aparece aquí el CPA de cada producto.
      </p>
    );
  }
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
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
            <th scope="col" className={cn(TH, "pr-0 text-right")} title="Gasto ÷ los pedidos que llegaron por sus anuncios y lo llevan">
              CPA atribuido
            </th>
          </tr>
        </thead>
        <tbody>
          {store.rows.map((row) => (
            <tr key={row.key} className="border-b border-line">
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
                {row.pendingSpend > 0 && (
                  <div
                    className="text-xs text-warn-fg"
                    title="Sus pedidos llevan este producto, pero su gasto no cuenta hasta que la confirmes abajo: el CPA de esta fila puede quedarse corto."
                  >
                    + {money(row.pendingSpend, cur)} de {nf.format(row.pendingCampaigns)}{" "}
                    {row.pendingCampaigns === 1 ? "campaña sin confirmar que parece suya" : "campañas sin confirmar que parecen suyas"}
                  </div>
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
          ))}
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
  const [choice, setChoice] = useState("");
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
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={`Producto de la campaña ${row.campaignName ?? row.campaignId}`}
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        className={cn(FIELD_BOX, "h-8 max-w-[280px] px-2.5 pointer-coarse:h-11")}
        disabled={pending}
      >
        <option value="">Elige el producto…</option>
        {store.choices.map((c, i) => (
          <option key={`${c.productName}-${i}`} value={String(i)}>
            {c.productName} ({nf.format(c.orders)})
          </option>
        ))}
      </select>
      <OpsButton
        size="sm"
        variant="primary"
        disabled={pending || choice === ""}
        onClick={() => {
          const c = store.choices[Number(choice)];
          if (c) save(c.productName, c.skus);
        }}
        className="pointer-coarse:h-11"
      >
        Guardar
      </OpsButton>
      {row.confirmed || row.leader ? (
        <OpsButton size="sm" variant="ghost" disabled={pending} onClick={() => setChoosing(false)} className="pointer-coarse:h-11">
          Cancelar
        </OpsButton>
      ) : null}
    </div>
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

function CampaignTable({ store, canAssign, locked }: { store: StoreProductCpa; canAssign: boolean; locked: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggested = store.campaigns.filter((c) => c.suggested && c.leader);
  const shown = all ? store.campaigns : store.campaigns.slice(0, FIRST_CAMPAIGNS);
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
      {/* En el teléfono cada campaña va en bloque: nombre y gasto arriba, producto debajo a todo el ancho. */}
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
      {store.campaigns.length > FIRST_CAMPAIGNS && (
        <div>
          <OpsButton size="sm" variant="ghost" onClick={() => setAll((v) => !v)} className="pointer-coarse:h-11">
            {all ? "Ver menos" : `Ver las ${nf.format(store.campaigns.length)} campañas`}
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
        <Banner tone="warn" title="Falta aplicar la migración 0369">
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
                <h4 className="text-sm font-semibold leading-5 text-ink-900">Por producto</h4>
                <p className="mt-0.5 max-w-[72ch] text-[13px] leading-5 text-ink-500">
                  CPA = gasto ÷ todos los pedidos de la tienda que llevan el producto. CPA ÷ ticket = gasto ÷ ventas del producto: debajo del{" "}
                  {pctText(SCALE_BELOW, 0)}, escalar; más del {pctText(REDUCE_ABOVE, 0)}, reducir; entre los dos, mantener. Del {shortDay(store.window.from)} al {shortDay(store.window.to)}
                  {store.cut ? " (sin los días cuyo gasto aún no llega)" : ""}
                  {SEP}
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
