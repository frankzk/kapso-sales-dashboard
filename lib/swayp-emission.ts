import type { SupabaseClient } from "@supabase/supabase-js";
import { createGuide, swaypOptsFromEnv, type SwaypCreateGuideInput, type SwaypError } from "@/lib/swayp";

export interface AutoEmission {
  evidence: Record<string, unknown>;
  stock: { codbar: string; disponible: number }[];
  readAt: string;
}

/**
 * ¿Swayp dijo que no? Una respuesta 4xx trae su motivo y Swayp no creó nada
 * (15-12-2026, #KP213504: HTTP 400 «No tienes autorización para usar los
 * productos: AURE026»): la emisión queda `rejected` y no frena el siguiente
 * intento (0383). Un timeout, un 5xx o un 200 sin guía son inciertos —Swayp
 * pudo haber creado el paquete— y siguen en `review`. La excepción es el destino
 * que su sistema no conoce: lo contesta con un 500, pero sin ciudad no hay guía
 * que crear (`swaypUnknownCity`). Pura.
 */
export function swaypRejected(err: unknown): err is SwaypError {
  // Por su forma y no con `instanceof`: el error puede venir de otra copia del módulo.
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; status?: unknown; body?: unknown };
  if (e.name !== "SwaypError" || typeof e.status !== "number" || typeof e.body !== "string") return false;
  return (e.status >= 400 && e.status < 500) || swaypUnknownCity(e.body);
}

/** «No se encontraron datos para la ciudad 120901!» (HTTP 500, 26-12-2026, #KP210314): Swayp no tiene ese destino. Pura. */
export function swaypUnknownCity(said: string | null | undefined): boolean {
  return /no se encontraron datos para la ciudad\s+\d+/i.test(said ?? "");
}

/** El motivo que dio Swayp, sin su envoltorio: «No tienes autorización para usar los productos: AURE026». Pura. */
export function swaypSaid(err: SwaypError): string {
  let said = err.body;
  try {
    const parsed = JSON.parse(err.body) as { error?: unknown; message?: unknown };
    const text = typeof parsed.error === "string" ? parsed.error : typeof parsed.message === "string" ? parsed.message : null;
    if (text) said = text;
  } catch {
    // No era JSON: se usa tal cual.
  }
  return said.replace(/^\s*ERROR\s*\([^)]*\)\s*:?\s*->\s*/i, "").trim().slice(0, 300) || `HTTP ${err.status}`;
}

/** Qué hacer con un rechazo, en palabras de la operación. Pura. */
export function swaypRejectionReason(err: SwaypError): string {
  const said = swaypSaid(err);
  const hint = swaypUnknownCity(said)
    ? " Swayp no tiene activo ese destino en su sistema: pídele que lo active. Si su panel sí lo ofrece, crea la guía ahí y escribe su número en «Guía Swayp directa»"
    : /autorizaci[oó]n para usar los productos/i.test(said)
    ? " Ese producto no está habilitado para la cuenta de Kapta en Swayp: pide a Swayp que lo habilite o revisa su código Swayp en «Catálogo de productos»; después vuelve a intentarlo"
    : " Corrígelo y vuelve a intentarlo";
  return `Swayp la rechazó: «${said}».${hint}`;
}

/** «15/12 12:16», en hora de Lima. */
function limaStamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Intl.DateTimeFormat("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Lima" })
    .format(new Date(ms))
    .replace(",", "");
}

/**
 * La reserva no pasó porque el pedido ya tiene una emisión sin confirmar: se
 * dice cuál y qué respondió Swayp, en vez de «Emisión previa o incierta».
 */
async function blockedReason(admin: SupabaseClient, orderId: string, fallback: string): Promise<string> {
  const { data } = await admin
    .from("swayp_guide_emissions")
    .select("id,state,error,created_at,child_id,guide_code")
    .eq("order_id", orderId)
    .neq("state", "rejected")
    .order("created_at", { ascending: false })
    .limit(5);
  const rows = (data ?? []) as { id: string; state: string; error: string | null; created_at: string; child_id: string | null; guide_code: string | null }[];
  const blocking = rows.find((row) => row.state !== "created" || !row.child_id);
  if (!blocking) return fallback;
  const when = limaStamp(blocking.created_at);
  if (blocking.guide_code) {
    return `El pedido ya tiene la guía Swayp ${blocking.guide_code} (${when}) sin registrar como salida. No emitas otra: revisa la emisión ${blocking.id}`;
  }
  const said = blocking.error ? ` Swayp respondió: «${blocking.error.slice(0, 200)}».` : " Swayp no respondió.";
  return `Hay un intento anterior sin confirmar (${when}).${said} Revisa en el panel de Swayp si la guía existe antes de emitir otra (emisión ${blocking.id})`;
}

/** Persist the claim before the only POST. Neither crashes nor timeouts unlock it; a 4xx rejection does (0383). */
export async function emitSwaypOnce(args: {
  admin: SupabaseClient; storeId: string; orderId: string; sourceKey: string; city: string;
  input: SwaypCreateGuideInput; automatic?: AutoEmission;
}): Promise<{ ok: true; guia: string; idEstado: number } | { ok: false; reason: string }> {
  const { admin, automatic } = args;
  const { data, error } = await admin.rpc("swayp_emission_claim", {
    p_store: args.storeId, p_order: args.orderId, p_key: args.sourceKey, p_city: args.city,
    p_products: args.input.productos ?? [], p_auto: !!automatic, p_evidence: automatic?.evidence ?? {},
    p_stock: automatic?.stock ?? null, p_read_at: automatic?.readAt ?? null,
  });
  if (error || !data?.id) {
    const reason = error?.message ?? data?.error ?? "No se pudo reservar la emisión";
    return { ok: false, reason: /^Emisión previa o incierta/.test(reason) ? await blockedReason(admin, args.orderId, reason) : reason };
  }
  const id = String(data.id);
  try {
    const result = await createGuide(swaypOptsFromEnv(), args.input);
    const guia = String(result.guia);
    const saved = await admin.from("swayp_guide_emissions").update({ state: "created", guide_code: guia, swayp_state: result.idEstado }).eq("id",id);
    if (saved.error) {
      // Do not lose the issued number even if local persistence is unavailable.
      console.error("[swayp-emission] Guía emitida sin guardar", { id, guia });
      return { ok: false, reason: `Swayp emitió ${guia}, pero falta registrarla. Revisar emisión ${id}; no repetir.` };
    }
    return { ok: true, guia, idEstado: result.idEstado };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Respuesta desconocida de Swayp";
    if (swaypRejected(err)) {
      // Swayp no creó nada: la emisión no frena el siguiente intento y su clave
      // queda libre para repetirlo corregido. Sin la 0383 la base no acepta
      // `rejected`: entonces queda en revisión, como antes.
      const rejected = await admin
        .from("swayp_guide_emissions")
        .update({ state: "rejected", error: message.slice(0, 1000), source_key: `${args.sourceKey}#rechazada-${id}` })
        .eq("id", id);
      if (!rejected.error) return { ok: false, reason: swaypRejectionReason(err) };
    }
    await admin.from("swayp_guide_emissions").update({ state: "review", error: message.slice(0,1000) }).eq("id",id);
    return { ok: false, reason: `Emisión ${id} pendiente de revisión: ${message}. No se repetirá automáticamente.` };
  }
}
