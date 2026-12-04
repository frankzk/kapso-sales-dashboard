// Renovar el registro de una guía Shalom que venció sin dejarse en agencia
// (MOM §12, «Renovar registros Shalom», 01-12-2026). Puro: lo que decide si una
// guía se puede renovar, con qué datos se vuelve a crear y cómo queda la salida.
//
// El caso: Shalom estuvo sin sistema el 30-11-2026 y las preguías creadas por
// API que esperaban en el almacén vencieron. La caja sigue armada y rotulada;
// lo que caducó es el registro en Shalom. Renovar = crear en Shalom una guía
// nueva con los MISMOS datos (agencia, paquete, pagador, vía, destinatario) y,
// por decisión del owner, la MISMA clave de recojo, y escribirla encima de la
// MISMA salida: cambian el número de guía y el código, no la caja.

import { splitReceiverName, type ShalomDraftInput } from "@/lib/shalom/draft";
import { SHALOM_ORIGIN } from "@/lib/shalom/origin";
import { isDeclaracionJurada, type ShalomDocumentType, type ShalomOrderResult, type ShalomPayer } from "@/lib/shalom/types";

/** Columnas de `shipments` que hacen falta para decidir y renovar. */
export const RENEW_GUIDE_COLUMNS =
  "id,store_id,order_id,order_name,courier,guide_code,created_at,created_via,delivery_status,pickup_state," +
  "customer_name,customer_phone,agency_branch,shalom_codigo,shalom_serie,shalom_ose_id,shalom_raw";

/** Guías más viejas que esto no se ofrecen: llevan semanas sin caja detrás. */
export const RENEW_WINDOW_DAYS = 7;

/** Una renovación en curso bloquea a otra sobre la misma guía durante esto. */
export const RENEW_CLAIM_MS = 10 * 60_000;

export interface RenewGuideRow {
  id: string;
  store_id: string;
  order_id: string | null;
  order_name: string | null;
  courier: string;
  guide_code: string | null;
  created_at: string | null;
  created_via: string | null;
  delivery_status: string;
  pickup_state: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  agency_branch: string | null;
  shalom_codigo: string | null;
  shalom_serie: string | null;
  shalom_ose_id: number | null;
  shalom_raw: Record<string, unknown> | null;
}

/**
 * ¿Se puede renovar? Solo una guía creada por API (sus datos están en Kapta),
 * viva y todavía «pendiente de envío»: la caja no llegó a la agencia. Una que
 * ya se dejó en agencia o salió no venció: renovarla duplicaría el envío.
 */
export function renewBlocker(g: RenewGuideRow, nowMs: number): string | null {
  if (g.courier !== "shalom") return "No es una guía Shalom.";
  if (!g.order_id) return "La guía no está ligada a un pedido.";
  if (!(g.guide_code ?? "").trim()) return "La guía no tiene número.";
  if (g.created_via !== SHALOM_ORIGIN.api) {
    return "Solo se renuevan guías creadas desde Kapta: las de pro.shalom.pe se renuevan allá y se registran como guía manual.";
  }
  if (g.delivery_status !== "pendiente" || g.pickup_state !== "pendiente_de_envio") {
    return "La caja ya no está pendiente de envío: no venció, no se renueva.";
  }
  // Una guía ya renovada sigue «pendiente de envío» y con la fecha de creación
  // de la caja: sin esto volvía a la lista y se renovaba otra vez, dejando en
  // Shalom una guía viva sin caja (01-12-2026: #KP209149, #KP209088, #KP209826).
  const renewed = Date.parse(String(g.shalom_raw?.renewed_at ?? ""));
  if (Number.isFinite(renewed) && limaDay(renewed) === limaDay(nowMs)) {
    return "Ya se renovó hoy: su registro está vigente.";
  }
  const created = Date.parse(g.created_at ?? "");
  if (Number.isFinite(created) && limaDay(created) === limaDay(nowMs)) {
    return "Se creó hoy: su registro sigue vigente.";
  }
  if (Number.isFinite(created) && nowMs - created > RENEW_WINDOW_DAYS * 86_400_000) {
    return `La guía tiene más de ${RENEW_WINDOW_DAYS} días: revisa primero si la caja sigue en el almacén.`;
  }
  return null;
}

/** ¿Hay otra renovación en curso sobre esta guía? (marca en `shalom_raw`). */
export function renewClaimActive(raw: Record<string, unknown> | null | undefined, nowMs: number): boolean {
  const at = Date.parse(String(raw?.renewing_at ?? ""));
  return Number.isFinite(at) && nowMs - at < RENEW_CLAIM_MS;
}

/** Lo que dejó la creación original en la línea de tiempo (`guide_created`). */
export interface CreatedGuidePayload {
  destiny_terminal_id?: unknown;
  product_id?: unknown;
  quantity?: unknown;
  payer?: unknown;
  declaracion_jurada?: unknown;
  aereo?: unknown;
}

function int(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Los datos de la guía nueva, sacados de lo que Kapta guardó al crear la
 * original: el payload del evento `guide_created` (agencia, paquete, pagador,
 * vía), el borrador del pedido (documento) y la salida (destinatario y
 * teléfono). El nombre de la salida es el `name last_name sur_name` que se le
 * mandó a Shalom; aunque el corte en tres no fuera exacto da igual, porque la
 * persona ya existe en la cuenta y Shalom la reconoce por el documento.
 */
export function renewalDraftInput(args: {
  guide: Pick<RenewGuideRow, "customer_name" | "customer_phone">;
  created: CreatedGuidePayload | null;
  draft: { document_type: string | null; document: string | null } | null;
  originTerminalId: number | null;
  pickupCode: string | null;
}): { ok: true; input: ShalomDraftInput } | { ok: false; error: string } {
  const { guide, created, draft } = args;
  if (!created) return { ok: false, error: "No encontré los datos con que se creó la guía (agencia, paquete): renuévala desde el pedido." };
  const destinyTerminalId = int(created.destiny_terminal_id);
  const productId = int(created.product_id);
  if (!destinyTerminalId || !productId) {
    return { ok: false, error: "Faltan la agencia de destino o el tipo de paquete de la guía original: renuévala desde el pedido." };
  }
  if (!draft?.document || !draft.document_type) {
    return { ok: false, error: "Falta el documento del destinatario: renuévala desde el pedido." };
  }
  if (!args.pickupCode) return { ok: false, error: "No encontré la clave de recojo guardada: renuévala desde el pedido." };
  const split = splitReceiverName(guide.customer_name);
  const isCompany = draft.document_type === "RUC";
  return {
    ok: true,
    input: {
      originTerminalId: args.originTerminalId,
      destinyTerminalId,
      productId,
      quantity: int(created.quantity) ?? 1,
      payer: (created.payer === "receiver" ? "receiver" : "sender") as ShalomPayer,
      // Solo si Shalom la sigue aceptando: una guía hecha antes del 04-12-2026
      // con «Artículos de uso personal» (`art`) se renueva con la de siempre.
      ...(isDeclaracionJurada(created.declaracion_jurada)
        ? { declaracionJurada: created.declaracion_jurada }
        : {}),
      documentType: draft.document_type as ShalomDocumentType,
      document: draft.document,
      name: isCompany ? (guide.customer_name ?? "").trim() : split.name,
      lastName: isCompany ? null : split.last_name,
      surName: isCompany ? null : split.sur_name,
      phone: guide.customer_phone,
      pickupCode: args.pickupCode,
      aereo: created.aereo === true || created.aereo === "true",
    },
  };
}

/**
 * La salida con la guía nueva. Misma fila —misma caja, mismo código de salida—
 * con el número, el código y el OSE de Shalom nuevos, y el rastreo empezado de
 * cero: la racha de «no encontrada» y el último reporte eran de la vieja.
 * `preparation_state` y `custody_state` no se tocan: la caja ya estaba lista.
 */
export function renewedGuidePatch(
  old: Pick<RenewGuideRow, "guide_code" | "shalom_codigo" | "shalom_raw">,
  result: ShalomOrderResult,
  nowIso: string,
  actor: string,
): Record<string, unknown> {
  const prior = Array.isArray(old.shalom_raw?.renewed_from) ? (old.shalom_raw?.renewed_from as unknown[]) : [];
  return {
    guide_code: String(result.guia).trim(),
    shalom_codigo: result.codigo ?? null,
    shalom_serie: result.serie ?? null,
    shalom_ose_id: typeof result.ose_id === "number" ? result.ose_id : null,
    shalom_order_id: null,
    shalom_raw: {
      ...result,
      renewed_at: nowIso,
      renewed_by: actor,
      renewed_from: [...prior, { guia: old.guide_code, codigo: old.shalom_codigo, at: nowIso }],
    },
    shalom_not_found_count: 0,
    shalom_not_found_since: null,
    shalom_checked_at: null,
    last_report_at: null,
    reported_status: null,
    updated_at: nowIso,
  };
}

/** La nota de la línea de tiempo de la guía vieja. */
export function renewCancelNote(oldCode: string, oldCodigo: string | null, newCode: string): string {
  return (
    `Registro Shalom vencido: la guía ${oldCode}${oldCodigo ? ` (código ${oldCodigo})` : ""} no se dejó en agencia a tiempo ` +
    `y se renovó con la guía ${newCode}. La caja es la misma; reimprime el rótulo.`
  );
}

// ---------------------------------------------------------------------------
// La clave de ayer (01-12-2026)
// ---------------------------------------------------------------------------

/** Fecha de Lima (AAAA-MM-DD) de un instante. */
function limaDay(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * ¿La guía se creó AYER (hora de Lima)? Shalom Pro no deja usar la clave de
 * recojo del día anterior: «No puede usar la clave del día anterior. Puede
 * reutilizar claves de días anteriores, excepto la de ayer.» (422, 01-12-2026,
 * las 27 guías del 30-11). La de anteayer o antes sí se puede repetir.
 */
export function keyIsFromYesterday(guideCreatedAt: string | null, nowMs: number): boolean {
  const created = Date.parse(guideCreatedAt ?? "");
  if (!Number.isFinite(created)) return false;
  return limaDay(created) === limaDay(nowMs - 86_400_000);
}

/** ¿Shalom rechazó la guía por repetir la clave de ayer? */
export function isYesterdayKeyRejection(message: string | null | undefined): boolean {
  return /clave del d[ií]a anterior|excepto la de ayer/i.test(message ?? "");
}

/** ¿Shalom pidió esperar (límite de solicitudes)? No creó nada: se puede reintentar. */
export function isShalomRateLimit(status: number | null | undefined, message: string | null | undefined): boolean {
  return status === 429 || status === 503 || /limitando las solicitudes|rate.?limit|too many/i.test(message ?? "");
}

/** Una clave válida distinta de la que se tenía. */
export function freshPickupCode(previous: string | null, generate: () => string): string {
  for (let i = 0; i < 16; i++) {
    const code = generate();
    if (code !== previous) return code;
  }
  return generate();
}
