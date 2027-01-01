"use client";

import { LN_NAME, LN_PATH } from "@/lib/lista-negra-copy";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type SVGProps,
} from "react";
import { cn } from "@/components/ui";
import {
  IconActivity,
  IconBot,
  IconChat,
  IconClipboard,
  IconMoney,
  IconGrid,
  IconHeadset,
  IconPackage,
  IconPlug,
  IconStore,
  IconTruck,
  IconUsers,
} from "@/components/icons";
import {
  canBackgroundPrefetch,
  panelPrefetchOrder,
  registerPanelPrefetch,
  startPanelNavigation,
} from "@/lib/client-performance";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
interface NavItem {
  href: string;
  label: string;
  icon: Icon;
}

/**
 * «Repro Lima» (MOM §9.5): los clientes de Lima con entrega fallida, para
 * quien llama o despacha (`repro_lima.manage`). Va justo después de «Repro
 * Provincia» y gana al Master por el prefijo más largo.
 */
const REPRO_LIMA_ITEM: NavItem = { href: "/dashboard/pedidos/repro-lima", label: "Repro Lima", icon: IconTruck };
/**
 * «Repartos del día» (MOM §17.1.2): qué salió un día y en qué quedó, en Lima,
 * Provincia y Agencia. Lo ve quien ve reportes (todo menos solo vendedora o
 * motorizado) y la vendedora que trabaja Repro Lima. Gana al Master por el
 * prefijo más largo.
 */
const REPARTOS_ITEM: NavItem = { href: "/dashboard/pedidos/repartos", label: "Repartos del día", icon: IconActivity };
/**
 * «Lista negra» (MOM §41 y §41.11): las dos listas que frenan el contra
 * entrega, en una página. La ve todo el equipo que ve pedidos; cambiarla pide
 * `prepay_list.manage`, que la página y sus acciones vuelven a mirar.
 */
const PREPAY_LIST_ITEM: NavItem = { href: LN_PATH, label: LN_NAME, icon: IconMoney };
/**
 * «Pago de diferencia» (MOM §44): los pedidos de Agencia que esperan el pago
 * de lo que falta, con la última gestión del equipo, y desde el 10-11-2026
 * «Cotejar Olva» adentro (ya no tiene entrada propia). La ve todo el que ve
 * pedidos, en sus tiendas. Gana al Master por el prefijo más largo.
 */
const PAGO_DIFERENCIA_ITEM: NavItem = { href: "/dashboard/pedidos/pago-diferencia", label: "Pago de diferencia", icon: IconMoney };

/**
 * «Guías de Shalom» (MOM §12): de qué pedido es una guía por su número, y las de
 * la cuenta que Kapta no tiene. Va después de «Recuperar devueltos»: se consulta,
 * no se drena.
 */
const SHALOM_GUIDES_ITEM: NavItem = { href: "/dashboard/envios/shalom", label: "Guías de Shalom", icon: IconPackage };

/**
 * Qué entradas de administración ve la persona, por permiso (MOM §16,
 * 12-10-2026). Owner y admin las tienen todas, así que para ellos el menú es el
 * de siempre; quien entra al panel completo por un rol (Supervisión,
 * Administración) ve solo las suyas.
 */
export interface NavAccess {
  reports: boolean;
  catalog: boolean;
  mapAds: boolean;
  stores: boolean;
  costs: boolean;
  team: boolean;
  /** El historial de Shopify (MOM §37): lo mismo que bajar la base de pedidos. */
  history: boolean;
  /** El panel «Automatizaciones» (MOM §40): `automations.manage`, del dueño. */
  automations: boolean;
  /** «Compras» (MOM §45): `purchases.manage`, `purchases.money` o `purchases.receive`. */
  purchases?: boolean;
}

const FULL_ACCESS: NavAccess = { reports: true, catalog: true, mapAds: true, stores: true, costs: true, team: true, history: true, automations: true, purchases: true };

export function navItems(
  isVendedoraOnly: boolean,
  canValidatePayments: boolean,
  canManageLogistics: boolean,
  access: NavAccess = FULL_ACCESS,
  canReproLima = false,
): NavItem[] {
  if (isVendedoraOnly) {
    const items: NavItem[] = [
      { href: "/dashboard/leads", label: "Leads", icon: IconChat },
      { href: "/dashboard/pedidos", label: "Master de Pedidos", icon: IconClipboard },
      PREPAY_LIST_ITEM,
      PAGO_DIFERENCIA_ITEM,
      { href: "/dashboard/envios", label: "Repro Provincia", icon: IconTruck },
      ...(canReproLima ? [REPRO_LIMA_ITEM] : []),
      ...(canReproLima ? [REPARTOS_ITEM] : []),
      { href: "/dashboard/envios/recuperacion", label: "Recuperar devueltos", icon: IconChat },
      // Liquidaciones y Liquidaciones 2 fuera del menú desde el 22-09-2026 (a
      // pedido de operación); las páginas siguen en su URL.
      // Modo solo: la página filtra server-side a la fila propia — una
      // vendedora nunca ve los resultados del resto del equipo.
      { href: "/dashboard/productividad", label: "Mi productividad", icon: IconHeadset },
    ];
    // La bodega con el rol «Almacén» trae «Recepción de compras» (MOM §45.11):
    // la vendedora con algún permiso de Compras la ve en su menú. Sin `access`
    // explícito (FULL_ACCESS), el menú de la vendedora es el de siempre.
    if (access !== FULL_ACCESS && access.purchases) {
      items.push({ href: "/dashboard/compras", label: "Compras", icon: IconTruck });
    }
    if (canValidatePayments) {
      items.splice(2, 0, { href: "/dashboard/pagos", label: "Validar pagos", icon: IconMoney });
    }
    if (canManageLogistics) {
      items.push({ href: "/dashboard/courier", label: "Grupo GF Courier", icon: IconTruck });
      items.push({ href: "/dashboard/urpi", label: "Programaciones Urpi", icon: IconTruck });
    }
    return items;
  }
  const items: NavItem[] = [
    ...(access.reports ? [{ href: "/dashboard", label: "Consolidado", icon: IconGrid }] : []),
    { href: "/dashboard/leads", label: "Leads", icon: IconChat },
    // Comentarios y mensajes directos de Facebook e Instagram, por Zernio (MOM §25.4).
    { href: "/dashboard/leads/redes", label: "Redes (FB / IG)", icon: IconChat },
    { href: "/dashboard/pedidos", label: "Master de Pedidos", icon: IconClipboard },
    PREPAY_LIST_ITEM,
    PAGO_DIFERENCIA_ITEM,
    { href: "/dashboard/envios", label: "Repro Provincia", icon: IconTruck },
    ...(canReproLima ? [REPRO_LIMA_ITEM] : []),
    REPARTOS_ITEM,
    // Primer contacto con la clienta cuya guía volvió (MOM §11.1). Va acá y no
    // dentro de Envíos porque es una COLA que se drena, no una vista de guías.
    { href: "/dashboard/envios/recuperacion", label: "Recuperar devueltos", icon: IconChat },
    SHALOM_GUIDES_ITEM,
    // Dato maestro de la integración con Aliclik: se configura una vez por
    // tienda, no pedido a pedido. Sin el mapeo SKU→EAN no se crea ninguna guía.
    ...(access.catalog ? [{ href: "/dashboard/envios/aliclik", label: "Catálogo de productos", icon: IconPlug }] : []),
    // Dato maestro de la cola de leads, del mismo tipo que el catálogo Aliclik:
    // se declara una vez por anuncio, no lead a lead. Sin él, los leads que
    // llegan por anuncio no tienen producto y no se pueden agrupar para llamar.
    ...(access.mapAds ? [{ href: "/dashboard/leads/anuncios", label: "Producto por anuncio", icon: IconPlug }] : []),
    { href: "/dashboard/productividad", label: access.reports ? "Productividad" : "Mi productividad", icon: IconHeadset },
    ...(access.stores ? [{ href: "/dashboard/stores", label: "Tiendas", icon: IconStore }] : []),
    // Los pedidos y clientes de Shopify de antes de Kapta, como archivo (MOM §37).
    ...(access.history ? [{ href: "/dashboard/stores/historial", label: "Historial Shopify", icon: IconClipboard }] : []),
    // Liquidaciones (/dashboard/liquidaciones) y Liquidaciones 2
    // (/dashboard/liquidaciones-2, hojas por dominio, 0176, MOM §30) fuera del
    // menú desde el 22-09-2026 a pedido de operación. Las páginas siguen
    // funcionando en su URL; para volver a mostrarlas, repón estas dos líneas.
    ...(access.costs ? [{ href: "/dashboard/costos", label: "Costos", icon: IconMoney }] : []),
    // Importaciones (MOM §45): junto a Costos, que es donde termina su costo aterrizado.
    ...(access.purchases ? [{ href: "/dashboard/compras", label: "Compras", icon: IconTruck }] : []),
    ...(canManageLogistics
      ? [
        { href: "/dashboard/courier", label: "Grupo GF Courier", icon: IconTruck },
        { href: "/dashboard/urpi", label: "Programaciones Urpi", icon: IconTruck },
      ]
      : []),
    ...(access.team ? [{ href: "/dashboard/team", label: "Equipo", icon: IconUsers }] : []),
    // Un solo lugar para encender y apagar lo que crea guías, llama o escribe
    // a clientas sin persona (MOM §40). Junto a Equipo: es administración.
    ...(access.automations ? [{ href: "/dashboard/automatizaciones", label: "Automatizaciones", icon: IconBot }] : []),
    ...(access.stores ? [{ href: "/dashboard/stores/new", label: "Conectar tienda", icon: IconPlug }] : []),
  ];
  if (canValidatePayments) {
    // Detrás de «Master de Pedidos», esté o no «Consolidado» delante.
    const master = items.findIndex((it) => it.href === "/dashboard/pedidos");
    items.splice(master + 1, 0, { href: "/dashboard/pagos", label: "Validar pagos", icon: IconMoney });
  }
  return items;
}

const SIDEBAR_COLLAPSED_KEY = "kapta.sidebar.collapsed";

function navLabel(it: NavItem, badges?: Record<string, number>): string {
  const n = badges?.[it.href] ?? 0;
  return n > 0 ? `${it.label} (${n} pendientes)` : it.label;
}

/** El número de pendientes al lado de la entrada; nada si es cero. */
function NavBadge({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <span
      aria-label={`${count} pendientes`}
      className="ml-auto shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 tabular-nums"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

function Brand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className={cn("flex items-center", collapsed ? "justify-center" : "gap-2.5")}>
      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-white">
        <IconChat className="h-4 w-4" />
      </div>
      {!collapsed && <span className="text-sm font-semibold text-slate-900">Kapso Sales</span>}
    </div>
  );
}

export function Sidebar({
  isVendedoraOnly,
  signOut,
  userEmail,
  roleLabel,
  canValidatePayments,
  canManageLogistics,
  canReproLima = false,
  navAccess,
  badges,
  pendingHref,
  onNavigate,
}: {
  isVendedoraOnly: boolean;
  signOut: () => void | Promise<void>;
  userEmail?: string | null;
  roleLabel: string;
  canValidatePayments: boolean;
  canManageLogistics: boolean;
  /** `repro_lima.manage`: la entrada «Repro Lima» después de «Repro Provincia». */
  canReproLima?: boolean;
  navAccess?: NavAccess;
  /** Pendientes por entrada del menú (href → cuántos), p. ej. «Cotejar Olva». */
  badges?: Record<string, number>;
  pendingHref?: string | null;
  onNavigate?: (href: string) => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { setMobileOpen(false); }, [pathname]);
  const items = navItems(isVendedoraOnly, canValidatePayments, canManageLogistics, navAccess, canReproLima);
  const pendingPath = pendingHref?.split("?", 1)[0] ?? null;
  const displayPath = pendingPath ?? pathname;

  // Se restaura antes de que el navegador pinte para evitar que el contenido
  // salte de 240 px a 64 px al recargar.
  useLayoutEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true");
    } catch {
      // localStorage puede estar bloqueado; el menú simplemente queda abierto.
    }
  }, []);

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // La preferencia no persiste, pero el control sigue funcionando.
      }
      return next;
    });
  }

  // Longest-prefix match so /dashboard/stores/new highlights "Conectar tienda"
  // (not "Tiendas") and bare /dashboard highlights only "Consolidado".
  const activeHref = items
    .filter((it) => displayPath === it.href || displayPath.startsWith(it.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  const prepare = useCallback((href: string) => {
    if (href === pathname || !registerPanelPrefetch(href)) return;
    router.prefetch(href);
  }, [pathname, router]);

  // Warm the likely next operational panels. Requests are staggered and only
  // start while the browser is idle, never on data-saver or a 2G connection.
  // Intent (hover/focus/touch) still prefetches immediately.
  useEffect(() => {
    if (!canBackgroundPrefetch()) return;
    const timers: number[] = [];
    const idleHandles: number[] = [];
    panelPrefetchOrder(pathname, isVendedoraOnly).forEach((href, index) => {
      timers.push(window.setTimeout(() => {
        if (document.visibilityState !== "visible") return;
        const run = () => prepare(href);
        if (typeof window.requestIdleCallback === "function") {
          idleHandles.push(window.requestIdleCallback(run, { timeout: 2_000 }));
        } else {
          run();
        }
      }, 800 + index * 1_400));
    });
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      if (typeof window.cancelIdleCallback === "function") {
        idleHandles.forEach((handle) => window.cancelIdleCallback(handle));
      }
    };
  }, [isVendedoraOnly, pathname, prepare]);

  function beginNavigation(
    event: React.MouseEvent<HTMLAnchorElement>,
    href: string,
  ) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      href === pathname
    ) {
      return;
    }
    startPanelNavigation(pathname, href);
    onNavigate?.(href);
  }

  return (
    <>
      {/* Desktop rail */}
      <aside
        className={cn(
          "hidden md:sticky md:top-0 md:flex md:h-screen md:shrink-0 md:flex-col md:border-r md:border-slate-200 md:bg-white md:transition-[width] md:duration-200 md:ease-out",
          collapsed ? "md:w-16" : "md:w-60",
        )}
      >
        <div className={cn("py-4", collapsed ? "px-2" : "px-5")}>
          <Brand collapsed={collapsed} />
        </div>
        <nav
          aria-label="Navegación principal"
          className={cn("flex-1 space-y-1 overflow-y-auto py-2", collapsed ? "px-2" : "px-3")}
        >
          {items.map((it) => {
            const active = it.href === activeHref;
            const Ico = it.icon;
            return (
              <Link
                key={it.href}
                href={it.href}
                prefetch={false}
                onPointerEnter={() => prepare(it.href)}
                onFocus={() => prepare(it.href)}
                onTouchStart={() => prepare(it.href)}
                onClick={(event) => beginNavigation(event, it.href)}
                aria-current={active ? "page" : undefined}
                aria-label={collapsed ? navLabel(it, badges) : undefined}
                title={collapsed ? navLabel(it, badges) : undefined}
                className={cn(
                  "flex h-9 items-center rounded-lg text-sm font-medium transition",
                  collapsed ? "justify-center px-2" : "gap-3 px-3",
                  active
                    ? "bg-brand-50 text-brand-700"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
                )}
              >
                <span className="relative shrink-0">
                  <Ico className="h-[18px] w-[18px]" />
                  {collapsed && (badges?.[it.href] ?? 0) > 0 ? (
                    <span aria-hidden="true" className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-500" />
                  ) : null}
                </span>
                {!collapsed && <span className="min-w-0 flex-1 truncate">{it.label}</span>}
                {!collapsed ? <NavBadge count={badges?.[it.href]} /> : null}
              </Link>
            );
          })}
        </nav>

        <div className={cn("border-t border-slate-200 py-2", collapsed ? "px-2" : "px-3")}>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Desplegar menú lateral" : "Colapsar menú lateral"}
            title={collapsed ? "Desplegar menú" : "Colapsar menú"}
            className={cn(
              "flex h-9 w-full items-center rounded-lg text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
              collapsed ? "justify-center" : "justify-between px-3",
            )}
          >
            {!collapsed && <span>Colapsar menú</span>}
            <svg
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
              className={cn("h-4 w-4 transition-transform duration-200", collapsed && "rotate-180")}
            >
              <path
                d="m12.5 4.75-5 5.25 5 5.25"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        <div className={cn("border-t border-slate-200 py-3", collapsed ? "px-2" : "px-3")}>
          <div
            className={cn(
              "flex items-center rounded-lg py-1.5",
              collapsed ? "justify-center" : "gap-2.5 px-2",
            )}
            title={collapsed ? `${userEmail ?? "Cuenta"} · ${roleLabel}` : undefined}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">
              {(userEmail ?? "?").slice(0, 1).toUpperCase()}
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-800">{userEmail ?? "Cuenta"}</p>
                <p className="text-xs text-slate-400">{roleLabel}</p>
              </div>
            )}
          </div>
          <form action={signOut}>
            <button
              aria-label="Salir"
              title={collapsed ? "Salir" : undefined}
              className={cn(
                "mt-1 flex h-9 w-full items-center rounded-lg text-sm text-slate-500 transition hover:bg-slate-50 hover:text-slate-900",
                collapsed ? "justify-center" : "px-3 text-left",
              )}
            >
              {collapsed ? (
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
                  <path
                    d="M8.25 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16h2.75M11 6.5l3.5 3.5-3.5 3.5M7.5 10h7"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                "Salir"
              )}
            </button>
          </form>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="relative z-30 border-b border-slate-200 bg-white md:hidden" onKeyDown={(event) => {
        if (event.key === "Escape" && mobileOpen) { setMobileOpen(false); menuButton.current?.focus(); }
      }}>
        <div className="flex min-h-14 items-center justify-between gap-3 px-4">
          <span className="min-w-0 text-sm font-semibold text-slate-900">{items.find((item) => item.href === activeHref)?.label ?? "Kapso Sales"}</span>
          <button ref={menuButton} type="button" aria-expanded={mobileOpen} aria-controls="mobile-navigation" onClick={() => setMobileOpen(!mobileOpen)} className="flex min-h-12 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-brand-500">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d={mobileOpen ? "m6 6 12 12M6 18 18 6" : "M4 6h16M4 12h16M4 18h16"} /></svg>
            {mobileOpen ? "Cerrar" : "Menú"}
          </button>
        </div>
        <nav id="mobile-navigation" aria-label="Navegación principal" hidden={!mobileOpen} className="border-t border-slate-100 px-3 pb-4 text-sm">
          {items.map((it) => {
            const active = it.href === activeHref;
            return (
              <Link
                key={it.href}
                href={it.href}
                prefetch={false}
                onPointerEnter={() => prepare(it.href)}
                onFocus={() => prepare(it.href)}
                onTouchStart={() => prepare(it.href)}
                onClick={(event) => { beginNavigation(event, it.href); if (!event.metaKey && !event.ctrlKey) setMobileOpen(false); }}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-12 items-center gap-3 rounded-lg px-3 py-3 font-medium transition",
                  active ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-50",
                )}
              >
                <it.icon aria-hidden="true" className="size-5 shrink-0" />
                <span className="flex-1">{it.label}</span>
                <NavBadge count={badges?.[it.href]} />
              </Link>
            );
          })}
          <form action={signOut} className="mt-3 border-t border-slate-200 pt-3">
            <button className="min-h-12 rounded-lg px-3 text-sm font-medium text-slate-600">Salir de la cuenta</button>
          </form>
        </nav>
      </header>
    </>
  );
}
