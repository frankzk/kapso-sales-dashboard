"use client";

// Pantalla de mapeo SKU de la tienda → EAN de Aliclik. La lista sale del
// catálogo de Shopify o, en una tienda que ya crea en WooCommerce, del de
// WooCommerce (MOM §38.12): los textos nombran esa fuente (`view.source`).
//
// Sin esto no se puede crear ninguna guía, y el mapeo no sale gratis: los SKUs
// de las dos plataformas no tienen relación. El sync empareja por NOMBRE lo que
// puede; esta pantalla es donde una persona resuelve el resto y revisa lo que se
// propuso automáticamente.
//
// La cola de trabajo son los productos SIN mapear, así que salen primero y el
// filtro abre en ellos.

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Card, EmptyState } from "@/components/ui";
import { catalogSourceIn, catalogSourceTag, type CatalogPlatform } from "@/lib/catalog-source";
import {
  MISSING_SKU_KIND_LABEL,
  groupMissingSku,
  missingSkuCounts,
  missingSkuFix,
  missingSkuSummary,
} from "@/lib/catalog-missing-sku";
import {
  mapSku,
  mapSwaypCodbar,
  searchAliclikSkus,
  syncCatalog,
  unmapSku,
  unmapSwaypCodbar,
  type AliclikSkuOption,
  type CatalogRow,
  type CatalogView,
} from "@/app/dashboard/envios/aliclik/actions";

type Filter = "sin_mapear" | "retirados" | "mapeados" | "sin_swayp" | "sin_sku" | "todos";

export function AliclikCatalog({
  view,
  storeId,
  storeName,
  canManage,
}: {
  view: CatalogView;
  storeId: string;
  storeName: string;
  canManage: boolean;
}) {
  const [filter, setFilter] = useState<Filter>(view.unmapped ? "sin_mapear" : "todos");
  const [search, setSearch] = useState("");
  // El mensaje recuerda DE QUÉ FILA salió. Sin eso se pintaba sólo arriba del
  // todo, y en una lista larga eso está fuera de pantalla: pulsabas «Vincular»,
  // la acción fallaba y la pantalla no hacía nada visible. Pasó de verdad con la
  // migración 0151 sin aplicar — el error existía y nadie podía verlo.
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string; rowKey?: string } | null>(
    null,
  );
  const [pending, startTransition] = useTransition();

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return view.rows.filter((r) => {
      if (filter === "sin_mapear" && r.ean) return false;
      if (filter === "retirados" && !r.goneSince) return false;
      if (filter === "mapeados" && !r.ean) return false;
      if (filter === "sin_swayp" && r.codbar) return false;
      if (filter === "sin_sku" && r.shopifySku) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        (r.variantTitle ?? "").toLowerCase().includes(q) ||
        (r.shopifySku ?? "").toLowerCase().includes(q)
      );
    });
  }, [view.rows, filter, search]);
  // La pestaña «Sin SKU» (17-11-2026): una tarjeta por producto, clasificada por
  // cómo se arregla. Respeta la búsqueda.
  const missingGroups = useMemo(() => (filter === "sin_sku" ? groupMissingSku(rows) : []), [filter, rows]);

  const run = (fd: FormData, fn: typeof mapSku, rowKey?: string) => {
    setMsg(null);
    startTransition(async () => {
      const res = await fn({}, fd);
      if (res.error) setMsg({ kind: "error", text: res.error, rowKey });
      else if (res.notice) setMsg({ kind: "ok", text: res.notice, rowKey });
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Catálogo de productos · {storeName}</h1>
          <p className="text-sm text-slate-500">
            {view.mapped} de {view.mapped + view.unmapped} productos asociados ·{" "}
            {view.catalogSize} SKUs en el catálogo de Aliclik
            {view.syncedAt ? ` · sincronizado ${new Date(view.syncedAt).toLocaleString("es-PE")}` : ""}
          </p>
        </div>
        {canManage && (
          <form
            action={(fd) => {
              fd.set("store_id", storeId);
              run(fd, syncCatalog);
            }}
          >
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {pending ? "Sincronizando…" : "Sincronizar catálogo"}
            </button>
          </form>
        )}
      </div>

      {view.unmapped > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="font-medium">{view.unmapped} producto(s) sin asociar.</span> Un pedido que
          incluya cualquiera de ellos no se puede crear en Aliclik: no sabemos qué producto pedirle.
        </div>
      )}

      {view.gone > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="font-medium">
            {view.gone === 1
              ? "1 producto asociado ya no está en el catálogo de Aliclik."
              : `${view.gone} productos asociados ya no están en el catálogo de Aliclik.`}
          </span>{" "}
          Aliclik rechaza la guía de un pedido que lo lleve. Puede estar agotado o tener otro EAN.
        </div>
      )}

      {view.swaypUnmapped > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="font-medium">{view.swaypUnmapped} producto(s) sin vincular a Swayp.</span>{" "}
          Una guía que incluya cualquiera de ellos no sale por su API y cae al Excel: Swayp descuenta
          stock por el código de barras, y sin él no sabría qué descontar.
        </div>
      )}

      {view.sourceNotice && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {view.sourceNotice}
        </div>
      )}

      {view.missingSku > 0 && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span className="font-medium">
            {view.missingSku} producto(s) {view.source === "woocommerce" ? "publicado(s)" : "activo(s)"} no
            tienen SKU {catalogSourceIn(view.source)}.
          </span>{" "}
          Ya aparecen en esta pantalla, pero deben recibir un SKU antes de poder asociarlos y crear guías en Aliclik.
        </div>
      )}

      {msg && !msg.rowKey && (
        <p
          className={`rounded-lg border px-3 py-2 text-sm ${
            msg.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-700"
          }`}
        >
          {msg.text}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(["sin_mapear", "retirados", "mapeados", "sin_swayp", "sin_sku", "todos"] as Filter[])
          .filter((f) => f !== "sin_sku" || view.missingSku > 0 || filter === "sin_sku")
          .filter((f) => f !== "retirados" || view.gone > 0 || filter === "retirados")
          .map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1.5 text-sm ${
              filter === f
                ? "bg-brand-700 text-white"
                : "border border-slate-300 text-slate-700 hover:bg-slate-50"
            }`}
          >
            {f === "sin_mapear"
              ? `Sin asociar Aliclik (${view.unmapped})`
              : f === "retirados"
              ? `Ya no están en Aliclik (${view.gone})`
              : f === "mapeados"
                ? `Asociados Aliclik (${view.mapped})`
                : f === "sin_swayp"
                  ? `Sin vincular Swayp (${view.swaypUnmapped})`
                  : f === "sin_sku"
                    ? `Sin SKU ${catalogSourceIn(view.source)} (${view.missingSku})`
                    : "Todos"}
          </button>
        ))}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nombre o SKU"
          className="ml-auto w-64 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
        />
      </div>

      {filter === "sin_sku" && rows.length > 0 ? (
        <MissingSkuGroups groups={missingGroups} source={view.source} />
      ) : rows.length === 0 ? (
        <EmptyState title="Nada que mostrar">
          {view.catalogSize === 0
            ? "El catálogo de Aliclik está vacío. Pulsa «Sincronizar catálogo»."
            : "Ningún producto coincide con el filtro."}
        </EmptyState>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <CatalogRowCard
              key={r.rowKey}
              row={r}
              source={view.source}
              storeId={storeId}
              canManage={canManage}
              pending={pending}
              onMap={(fd) => run(fd, mapSku, r.rowKey)}
              onUnmap={(fd) => run(fd, unmapSku, r.rowKey)}
              onMapSwayp={(fd) => run(fd, mapSwaypCodbar, r.rowKey)}
              onUnmapSwayp={(fd) => run(fd, unmapSwaypCodbar, r.rowKey)}
              msg={msg?.rowKey === r.rowKey ? msg : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CatalogRowCard({
  row,
  source,
  storeId,
  canManage,
  pending,
  onMap,
  onUnmap,
  onMapSwayp,
  onUnmapSwayp,
  msg,
}: {
  row: CatalogRow;
  /** De dónde sale la fila: Shopify o WooCommerce. */
  source: CatalogPlatform;
  storeId: string;
  canManage: boolean;
  pending: boolean;
  onMap: (fd: FormData) => void;
  onUnmap: (fd: FormData) => void;
  onMapSwayp: (fd: FormData) => void;
  onUnmapSwayp: (fd: FormData) => void;
  /** Resultado de la última acción sobre ESTA fila. */
  msg: { kind: "ok" | "error"; text: string } | null;
}) {
  const [choice, setChoice] = useState(row.suggestion?.ean ?? "");

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-4">
        {/* En el teléfono, el texto a todo el ancho y las acciones debajo. */}
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          <p className="truncate text-sm font-medium text-slate-900">{row.title}</p>
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-medium uppercase tracking-wide text-slate-400">
              Variante {catalogSourceTag(source)}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 ${
                row.variantTitle
                  ? "bg-sky-50 font-medium text-sky-800"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              {row.variantTitle ?? "Sin variante"}
            </span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            SKU {catalogSourceTag(source)}{" "}
            {row.shopifySku ? (
              <code className="rounded bg-slate-100 px-1">{row.shopifySku}</code>
            ) : (
              <span className="rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700">
                Falta SKU {catalogSourceIn(source)}
              </span>
            )}
          </p>

          {!row.shopifySku && row.parentSku ? (
            <p className="mt-1 text-xs text-rose-700">
              El SKU <code className="rounded bg-rose-50 px-1">{row.parentSku}</code> está en el producto, no en la
              variación: ponlo en la variación (Variaciones) y vuelve a sincronizar.
            </p>
          ) : !row.shopifySku ? (
            <p className="mt-1 text-xs text-rose-700">
              Abre este producto {catalogSourceIn(source)}, asigna un SKU a la variante y vuelve a sincronizar.
            </p>
          ) : row.goneSince ? (
            // Sin ✓ y sin stock: el que guardamos es de cuando se vio por última vez.
            <p className="mt-1 text-xs text-amber-800">
              <span className="font-medium">Ya no está en Aliclik desde el {row.goneSince}.</span> Puede estar agotado o
              tener otro EAN: si es otro, búscalo y asócialo.
              <span className="block text-slate-500">
                Estaba asociado a EAN {row.ean}
                {row.aliclikName ? ` · ${row.aliclikName}` : ""}
                {row.warehouseName ? ` · ${row.warehouseName}` : ""}
              </span>
            </p>
          ) : row.ean ? (
            <p className="mt-1 text-xs text-emerald-700">
              ✓ EAN {row.ean}
              {row.aliclikName ? ` · ${row.aliclikName}` : ""}
              {row.aliclikVariant ? ` · Variante Aliclik: ${row.aliclikVariant}` : ""}
              {row.warehouseName ? ` · ${row.warehouseName}` : ""}
              {row.stockVirtual != null ? ` · stock ${row.stockVirtual}` : ""}
              {row.source === "auto" ? (
                <span className="ml-1 text-slate-500">(automático — conviene revisarlo)</span>
              ) : null}
            </p>
          ) : row.suggestion ? (
            <p className="mt-1 text-xs text-amber-700">
              Candidato por nombre: {row.suggestion.name} (EAN {row.suggestion.ean})
            </p>
          ) : (
            <p className="mt-1 text-xs text-slate-500">
              Sin candidato automático: elígelo de la lista.
            </p>
          )}
        </div>

        {canManage && (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
            {!row.shopifySku ? (
              <span className="max-w-xs rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                No se puede asociar sin SKU.
              </span>
            ) : row.ean && !row.goneSince ? (
              <form
                action={(fd) => {
                  fd.set("store_id", storeId);
                  fd.set("shopify_sku", row.shopifySku!);
                  onUnmap(fd);
                }}
              >
                <button
                  type="submit"
                  disabled={pending}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Desasociar
                </button>
              </form>
            ) : (
              <form
                action={(fd) => {
                  fd.set("store_id", storeId);
                  fd.set("shopify_sku", row.shopifySku!);
                  onMap(fd);
                }}
                className="flex w-full flex-col gap-2 sm:w-auto"
              >
                <input type="hidden" name="ean" value={choice} />
                <SkuPicker
                  storeId={storeId}
                  value={choice}
                  suggestion={row.suggestion}
                  onPick={setChoice}
                />
                <button
                  type="submit"
                  disabled={pending || !choice}
                  className="rounded-lg bg-brand-700 px-3 py-2 text-sm font-medium text-white hover:bg-brand-800 disabled:opacity-50"
                >
                  Asociar
                </button>
              </form>
            )}
          </div>
        )}
      </div>

      {msg && (
        <p
          className={`mt-2 rounded-lg border px-2.5 py-1.5 text-xs ${
            msg.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-700"
          }`}
        >
          {msg.text}
        </p>
      )}

      <SwaypCodbarRow
        row={row}
        storeId={storeId}
        canManage={canManage}
        pending={pending}
        onMap={onMapSwayp}
        onUnmap={onUnmapSwayp}
      />
    </Card>
  );
}

/**
 * El vínculo con Swayp: SKU de la tienda → código de barras de su inventario.
 *
 * Va en la MISMA fila que el de Aliclik y no en otra pantalla porque la unidad
 * de trabajo es el producto, no el courier: quien está vinculando el catálogo
 * quiere resolver un producto entero de una sentada.
 *
 * A diferencia de Aliclik, acá se escribe el código a mano: todavía no tenemos
 * el endpoint de referencias de Swayp, así que no hay lista de dónde elegir ni
 * forma de validar que el código exista. Un error se descubre cuando Swayp
 * rechace la guía. Cuando den ese endpoint, esto pasa a ser un buscador como el
 * de Aliclik.
 */
function SwaypCodbarRow({
  row,
  storeId,
  canManage,
  pending,
  onMap,
  onUnmap,
}: {
  row: CatalogRow;
  storeId: string;
  canManage: boolean;
  pending: boolean;
  onMap: (fd: FormData) => void;
  onUnmap: (fd: FormData) => void;
}) {
  const [codbar, setCodbar] = useState("");

  // Sin SKU en la tienda no hay clave con la que vincular, y el bloque de arriba
  // ya lo dice con su propio aviso; repetirlo sería ruido.
  if (!row.shopifySku) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
      <p className="text-xs">
        <span className="font-medium uppercase tracking-wide text-slate-400">Swayp</span>{" "}
        {row.codbar ? (
          <span className="text-emerald-700">
            ✓ {row.codbar}
            {row.codbarNombre ? ` · ${row.codbarNombre}` : ""}
          </span>
        ) : (
          <span className="text-amber-700">
            Sin vincular — no puede salir por la API de Swayp.
          </span>
        )}
      </p>

      {canManage &&
        (row.codbar ? (
          <form
            action={(fd) => {
              fd.set("store_id", storeId);
              fd.set("shopify_sku", row.shopifySku!);
              onUnmap(fd);
            }}
          >
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Desvincular
            </button>
          </form>
        ) : (
          <form
            action={(fd) => {
              fd.set("store_id", storeId);
              fd.set("shopify_sku", row.shopifySku!);
              onMap(fd);
              setCodbar("");
            }}
            className="flex items-center gap-2"
          >
            <input
              name="codbar"
              value={codbar}
              onChange={(e) => setCodbar(e.target.value)}
              placeholder="Código de barras (AURE001)"
              className="w-52 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs uppercase"
            />
            <input
              name="nombre"
              placeholder="Nombre en Swayp (opcional)"
              className="w-52 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={pending || !codbar.trim()}
              className="rounded-lg bg-brand-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-brand-800 disabled:opacity-50"
            >
              Vincular
            </button>
          </form>
        ))}
    </div>
  );
}

/**
 * Buscador de productos de Aliclik.
 *
 * Reemplaza a un `<select>` con miles de opciones. El catálogo pasa de 3.600
 * SKUs: en el móvil ese desplegable abre una lista alfabética interminable por
 * la que hay que desplazarse a ciegas, sin forma de filtrar. Y mandar las 3.600
 * opciones al navegador son cientos de kilobytes por cada carga de la página.
 *
 * Así que la búsqueda ocurre en el SERVIDOR y devuelve como mucho 40
 * resultados. Se escribe, se ve, se elige.
 */
function SkuPicker({
  storeId,
  value,
  suggestion,
  onPick,
}: {
  storeId: string;
  value: string;
  suggestion: { ean: string; name: string } | null;
  onPick: (ean: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<AliclikSkuOption[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const picked = useRef<AliclikSkuOption | null>(null);

  // Búsqueda con freno: sin esto cada tecla dispara una consulta y las
  // respuestas pueden llegar desordenadas, pintando resultados de una búsqueda
  // vieja sobre la nueva. `cancelled` cierra esa carrera.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(async () => {
      const res = await searchAliclikSkus(storeId, query);
      if (cancelled) return;
      setOptions(res);
      setLoading(false);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, open, storeId]);

  const chosen = picked.current && picked.current.ean === value ? picked.current : null;

  if (value && chosen) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-emerald-900">{chosen.label}</span>
          {chosen.variantLabel ? (
            <span className="block text-xs font-medium text-emerald-800">
              Variante Aliclik: {chosen.variantLabel}
            </span>
          ) : null}
          <span className="text-xs text-emerald-700">
            EAN {chosen.ean}
            {chosen.sku ? ` · SKU ${chosen.sku}` : ""}
            {chosen.warehouseName ? ` · ${chosen.warehouseName}` : ""}
            {chosen.stockVirtual != null ? ` · stock ${chosen.stockVirtual}` : ""}
          </span>
        </span>
        <button
          type="button"
          onClick={() => {
            picked.current = null;
            onPick("");
            setOpen(true);
          }}
          className="shrink-0 text-xs text-emerald-800 underline"
        >
          Cambiar
        </button>
      </div>
    );
  }

  return (
    <div className="w-full sm:w-96">
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setOpen(true)}
        placeholder="Buscar producto de Aliclik por nombre, SKU o EAN…"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />

      {/* El candidato por nombre, a un toque. Es el caso mayoritario cuando lo
          hay, y obligar a buscar lo que ya sabemos sería trabajo de más. */}
      {suggestion && !query ? (
        <button
          type="button"
          onClick={() => {
            picked.current = {
              ean: suggestion.ean,
              label: suggestion.name,
              variantLabel: null,
              sku: null,
              warehouseName: null,
              stockVirtual: null,
            };
            onPick(suggestion.ean);
            setOpen(false);
          }}
          className="mt-1 block w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs text-amber-900"
        >
          Usar el candidato por nombre: <span className="font-medium">{suggestion.name}</span>
        </button>
      ) : null}

      {open ? (
        <div className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white">
          {loading ? (
            <p className="px-3 py-2 text-xs text-slate-500">Buscando…</p>
          ) : options.length === 0 ? (
            <p className="px-3 py-2 text-xs text-slate-500">
              {query ? "Sin resultados. Prueba con menos palabras." : "Escribe para buscar."}
            </p>
          ) : (
            options.map((o) => (
              <button
                key={o.ean}
                type="button"
                onClick={() => {
                  picked.current = o;
                  onPick(o.ean);
                  setOpen(false);
                  setQuery("");
                }}
                className="block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-slate-50"
              >
                <span className="block truncate text-slate-900">{o.label}</span>
                {o.variantLabel ? (
                  <span className="block text-xs font-medium text-sky-700">
                    Variante Aliclik: {o.variantLabel}
                  </span>
                ) : null}
                <span className="text-xs text-slate-500">
                  EAN {o.ean}
                  {o.sku ? ` · SKU ${o.sku}` : ""}
                  {o.warehouseName ? ` · ${o.warehouseName}` : ""}
                  {o.stockVirtual != null ? ` · stock ${o.stockVirtual}` : ""}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * La pestaña «Sin SKU»: una tarjeta por producto, primero los que tienen el SKU
 * solo en el producto (hay que moverlo a la variación) y después los que no lo
 * tienen en ningún lado. Sin botones: aquí no hay nada que asociar hasta que
 * la tienda tenga el SKU.
 */
function MissingSkuGroups({
  groups,
  source,
}: {
  groups: ReturnType<typeof groupMissingSku<CatalogRow>>;
  source: CatalogPlatform;
}) {
  const counts = missingSkuCounts(groups);
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        {missingSkuSummary(groups)} ·{" "}
        <span className="font-medium text-slate-800">{counts.solo_en_producto}</span>{" "}
        {MISSING_SKU_KIND_LABEL.solo_en_producto.toLowerCase()} ·{" "}
        <span className="font-medium text-slate-800">{counts.sin_sku}</span> sin SKU en ningún lado
      </p>
      {groups.map((group) => (
        <Card key={group.title}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="min-w-0 flex-1 text-sm font-medium text-slate-900">{group.title}</p>
            <span
              className={`shrink-0 rounded px-2 py-0.5 text-xs font-medium ${
                group.kind === "solo_en_producto" ? "bg-amber-50 text-amber-800" : "bg-rose-50 text-rose-700"
              }`}
            >
              {MISSING_SKU_KIND_LABEL[group.kind]}
            </span>
          </div>
          {group.parentSku && (
            <p className="mt-1 text-xs text-slate-600">
              SKU del producto: <code className="rounded bg-slate-100 px-1">{group.parentSku}</code>
            </p>
          )}
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-medium uppercase tracking-wide text-slate-400">
              {group.rows.length === 1 ? "Variante sin SKU" : `${group.rows.length} variantes sin SKU`}
            </span>
            {group.rows.map((row) => (
              <span key={row.rowKey} className="rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">
                {row.variantTitle ?? "Producto simple"}
              </span>
            ))}
          </p>
          <p className="mt-2 text-xs text-rose-700">{missingSkuFix(group.kind, catalogSourceIn(source))}</p>
        </Card>
      ))}
    </div>
  );
}
