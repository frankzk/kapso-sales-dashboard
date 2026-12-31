import "server-only";
import { createAdminSupabase } from "@/lib/db";
import {
  buildLimaDeliverySummary,
  limaDeliveryPeriods,
  limaRouteProbeWindows,
  type LimaDeliveryFactRow,
  type LimaDeliverySummary,
} from "@/lib/lima-delivery";
import { macroSubstageLabel } from "@/lib/order-macro-stage";
import { sharedCopy } from "@/lib/shared-copy";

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
 * consulta (`lima_delivery_facts`, migraciones 0364 y 0365). Un error se dice, no
 * se convierte en ceros: una tasa sobre datos que faltan engaña.
 *
 * GUARDADO 5 MINUTOS (31-12-2026). Repro Lima lo pide en cada entrada y el 30-12
 * eran unas 80 veces por hora, 4,6 s cada una. Ahora lo lee una y lo comparten
 * todos los que ven exactamente las mismas tiendas (lib/shared-copy.ts); la hora
 * que enseña el panel es la de esa lectura. Va con el cliente de servicio porque
 * el resultado ya no es de una sola persona: quien llama comprueba ANTES el
 * permiso y pasa SOLO las tiendas de quien pregunta (`getAccessibleStores`).
 */
export const LIMA_DELIVERY_COPY_MS = 5 * 60_000;
const copy = sharedCopy<LimaDeliverySummary>({ name: "entrega-lima", ttlMs: LIMA_DELIVERY_COPY_MS });

export async function getLimaDeliverySummary(storeIds: string[], now = new Date()): Promise<LimaDeliverySummary> {
  const ids = [...new Set(storeIds)].sort();
  if (!ids.length) throw new Error("No se pudo leer la entrega de Lima: sin tiendas.");
  // El día va en la clave: a medianoche las siete ventanas son otras.
  return (await copy.read(`${limaTodayKey(now)}:${ids.join(",")}`, () => readLimaDeliverySummary(ids, now))).value;
}

async function readLimaDeliverySummary(storeIds: string[], now: Date): Promise<LimaDeliverySummary> {
  const today = limaTodayKey(now);
  const periods = limaDeliveryPeriods(today);
  // Las siete ventanas y, si alguna cruza el día desde el que se sabe quién
  // salió (octubre de 2026), su tramo de antes: `limaRouteProbeWindows`.
  const windows = [...periods, ...limaRouteProbeWindows(periods)];
  const { data, error } = await createAdminSupabase().rpc("lima_delivery_facts", {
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
