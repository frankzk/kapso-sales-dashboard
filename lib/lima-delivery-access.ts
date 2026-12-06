import "server-only";
import { createServerSupabase } from "@/lib/db";
import {
  buildLimaDeliverySummary,
  limaDeliveryPeriods,
  limaRouteProbeWindows,
  type LimaDeliveryFactRow,
  type LimaDeliverySummary,
} from "@/lib/lima-delivery";
import { macroSubstageLabel } from "@/lib/order-macro-stage";

function limaTodayKey(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/**
 * El panel «Entrega Lima» (MOM §17.1.1): las siete ventanas en una sola
 * consulta (`lima_delivery_facts`, migraciones 0364 y 0365). Con la sesión de quien
 * mira: las políticas de `shipments` y `order_master` deciden qué tiendas ve.
 * Un error se dice, no se convierte en ceros: una tasa sobre datos que faltan
 * engaña.
 */
export async function getLimaDeliverySummary(storeIds: string[], now = new Date()): Promise<LimaDeliverySummary> {
  const today = limaTodayKey(now);
  const periods = limaDeliveryPeriods(today);
  // Las siete ventanas y, si alguna cruza el día desde el que se sabe quién
  // salió (octubre de 2026), su tramo de antes: `limaRouteProbeWindows`.
  const windows = [...periods, ...limaRouteProbeWindows(periods)];
  const sb = await createServerSupabase();
  const { data, error } = await sb.rpc("lima_delivery_facts", {
    p_store_ids: storeIds,
    p_keys: windows.map((window) => window.key),
    p_from: windows.map((window) => window.startIso),
    p_to: windows.map((window) => window.endIso),
  });
  if (error) throw new Error(`No se pudo leer la entrega de Lima: ${error.message}`);
  if (!Array.isArray(data)) throw new Error("No se pudo leer la entrega de Lima: respuesta inesperada.");
  const raw = data as Array<Record<string, unknown>>;
  // Antes de la 0365 la función no trae `never_left`: sin él no hay «Entrega en
  // ruta» ni listados, y el panel sigue con lo demás.
  const neverLeftKnown = raw.length > 0 && raw.every((row) => typeof row.never_left === "boolean");
  const rows: LimaDeliveryFactRow[] = raw.map((row) => ({
    window: String(row.window ?? ""),
    orders: Math.max(0, Math.trunc(Number(row.orders) || 0)),
    shipmentDelivered: row.shipment_delivered === true,
    generalStatus: text(row.general_status),
    hasDeliveredAt: row.has_delivered_at === true,
    stage: text(row.macro_stage),
    substage: text(row.macro_substage),
    neverLeft: row.never_left === true,
  }));
  return buildLimaDeliverySummary({
    today,
    nowIso: now.toISOString(),
    rows,
    neverLeftKnown,
    routeProbed: true,
    substageLabel: (substage) => (substage ? macroSubstageLabel(substage) : "Sin etapa"),
  });
}
