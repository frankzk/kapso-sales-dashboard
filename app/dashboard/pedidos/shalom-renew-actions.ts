"use server";

// «Renovar registros Shalom» (MOM §12, 01-12-2026). Las preguías creadas por
// API que vencieron sin dejarse en agencia se vuelven a crear en Shalom con los
// mismos datos y la misma clave, y se escriben encima de la misma salida.
//
// Una guía por llamada, a propósito: cada creación en Shalom tarda hasta 2
// minutos y no se puede reintentar a ciegas. La página las recorre de una en
// una y muestra el resultado de cada una.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { decryptOrNull, encrypt } from "@/lib/crypto";
import { getMasterPermissions } from "@/lib/permissions-access";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import { warmShalomLabel } from "@/lib/shalom/label-cache";
import { SHALOM_ORIGIN } from "@/lib/shalom/origin";
import { describeShalomError, findCreatedOrder, type ShalomClient } from "@/lib/shalom/client";
import { clearRejectedSession, clientFor, configurationBlocker, loadStoreShalom, type StoreShalom } from "@/lib/shalom/session";
import { buildShalomOrderPayload, generatePickupCode, pickupCodeError } from "@/lib/shalom/draft";
import {
  RENEW_CLAIM_MS,
  RENEW_GUIDE_COLUMNS,
  freshPickupCode,
  isShalomRateLimit,
  isYesterdayKeyRejection,
  keyIsFromYesterday,
  renewBlocker,
  renewCancelNote,
  renewClaimActive,
  renewalDraftInput,
  renewedGuidePatch,
  type CreatedGuidePayload,
  type RenewGuideRow,
} from "@/lib/shalom/renew";
import { ShalomApiError, ShalomTimeoutError, type ShalomOrderResult } from "@/lib/shalom/types";

const PATHS = ["/dashboard/pedidos", "/dashboard/pedidos/shalom-renovar", "/dashboard/pedidos/rotulos"];

export interface RenewableGuide {
  id: string;
  storeId: string;
  storeName: string;
  orderName: string | null;
  guideCode: string;
  createdAt: string | null;
  agency: string | null;
  sessionReady: boolean;
}

async function currentUser(): Promise<string> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  return user.id;
}

/** Las tiendas que el usuario ve (RLS), con su nombre. */
async function visibleStores(): Promise<Map<string, string>> {
  const sb = await createServerSupabase();
  const { data } = await sb.from("stores").select("id,name");
  return new Map(((data ?? []) as { id: string; name: string | null }[]).map((s) => [s.id, s.name ?? ""]));
}

/** Las guías que se pueden renovar: por API, pendientes de envío, de los últimos días. */
export async function listRenewableShalomGuides(): Promise<
  { guides: RenewableGuide[]; olderCount: number } | { error: string }
> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.create_guide")) return { error: "Tu rol no permite crear guías Shalom." };
  await currentUser();
  const stores = await visibleStores();
  if (!stores.size) return { guides: [], olderCount: 0 };

  const admin = createAdminSupabase();
  const { data, error } = await admin
    .from("shipments")
    .select(RENEW_GUIDE_COLUMNS)
    .in("store_id", [...stores.keys()])
    .eq("courier", "shalom")
    .eq("delivery_status", "pendiente")
    .eq("pickup_state", "pendiente_de_envio")
    .eq("created_via", SHALOM_ORIGIN.api)
    .order("created_at", { ascending: true });
  if (error) return { error: `No se pudieron leer las guías: ${error.message}` };

  const now = Date.now();
  const rows = (data ?? []) as unknown as RenewGuideRow[];
  const renewable = rows.filter((g) => !renewBlocker(g, now));
  const olderCount = rows.filter((g) => /más de \d+ días/.test(renewBlocker(g, now) ?? "")).length;

  const sessions = new Map<string, boolean>();
  for (const storeId of new Set(renewable.map((g) => g.store_id))) {
    const store = await loadStoreShalom(admin, storeId);
    sessions.set(storeId, Boolean(store && !configurationBlocker(store) && clientFor(store as StoreShalom).sessionReady));
  }

  return {
    guides: renewable.map((g) => ({
      id: g.id,
      storeId: g.store_id,
      storeName: stores.get(g.store_id) ?? "",
      orderName: g.order_name,
      guideCode: g.guide_code as string,
      createdAt: g.created_at,
      agency: g.agency_branch,
      sessionReady: sessions.get(g.store_id) ?? false,
    })),
    olderCount,
  };
}

/**
 * Renueva UNA guía: la crea de nuevo en Shalom con los mismos datos y la misma
 * clave, y la escribe encima de la misma salida. La vieja no se borra en Shalom:
 * ya venció, y buscarla en el listado para borrarla cuesta minutos.
 */
export async function renewShalomGuide(
  shipmentId: string,
): Promise<
  | { notice: string; guideCode: string; newKey: boolean }
  | { error: string; sessionExpired?: boolean; retryable?: boolean }
> {
  const perms = await getMasterPermissions();
  if (!perms.can("shalom.create_guide")) return { error: "Tu rol no permite crear guías Shalom." };
  const userId = await currentUser();
  const stores = await visibleStores();

  const admin = createAdminSupabase();
  const { data: row, error: readError } = await admin.from("shipments").select(RENEW_GUIDE_COLUMNS).eq("id", shipmentId).maybeSingle();
  if (readError) return { error: `No se pudo leer la guía: ${readError.message}` };
  if (!row) return { error: "No se encontró la guía." };
  const guide = row as unknown as RenewGuideRow;
  if (!stores.has(guide.store_id)) return { error: "Sin acceso a esta tienda." };

  const now = Date.now();
  const blocker = renewBlocker(guide, now);
  if (blocker) return { error: blocker };
  if (renewClaimActive(guide.shalom_raw, now)) {
    return { error: "Otra persona está renovando esta guía en este momento. Espera unos minutos y actualiza." };
  }
  const oldCode = guide.guide_code as string;
  const orderId = guide.order_id as string;

  const store = await loadStoreShalom(admin, guide.store_id);
  const configBlocker = configurationBlocker(store);
  if (configBlocker) return { error: configBlocker };
  const s = store as StoreShalom;

  const [{ data: created }, { data: draft }, { data: key }] = await Promise.all([
    admin
      .from("order_events")
      .select("payload")
      .eq("order_id", orderId)
      .eq("kind", "guide_created")
      .eq("guide_code", oldCode)
      .order("occurred_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin.from("shalom_order_drafts").select("document_type,document").eq("order_id", orderId).maybeSingle(),
    admin.from("shalom_pickup_keys").select("key_enc").eq("order_id", orderId).maybeSingle(),
  ]);

  const savedKey = key?.key_enc ? decryptOrNull(key.key_enc as string) : null;
  if (savedKey && pickupCodeError(savedKey)) {
    return { error: "La clave de recojo guardada no es válida para Shalom: renueva esta guía desde el pedido." };
  }
  // La misma clave, salvo que la guía sea de AYER: Shalom no deja repetir la
  // clave del día anterior (MOM §12). Entonces se genera una nueva de entrada.
  let pickupCode = savedKey && keyIsFromYesterday(guide.created_at, now) ? freshPickupCode(savedKey, () => generatePickupCode()) : savedKey;
  const input = renewalDraftInput({
    guide,
    created: ((created as { payload?: CreatedGuidePayload } | null)?.payload ?? null) as CreatedGuidePayload | null,
    draft: draft as { document_type: string | null; document: string | null } | null,
    originTerminalId: s.shalom_origin_terminal_id,
    pickupCode,
  });
  if (!input.ok) return { error: input.error };
  const built = buildShalomOrderPayload(input.input);
  if (!built.ok) return { error: `${built.errors.join(" ")} Renueva esta guía desde el pedido.` };
  let payload = built.payload;

  const made = clientFor(s);
  if (!made.sessionReady) {
    return { error: "No hay sesión de Shalom activa para esta tienda. Pulsa «Conectar con Shalom» y vuelve a intentarlo.", sessionExpired: true };
  }
  const client: ShalomClient = made.client;

  // Se reserva la guía antes de crear nada: dos personas renovando la misma
  // crearían dos guías cobrables. La marca caduca sola a los 10 minutos.
  const claimAt = new Date(now).toISOString();
  const staleBefore = new Date(now - RENEW_CLAIM_MS).toISOString();
  const claim = await admin
    .from("shipments")
    .update({ shalom_raw: { ...(guide.shalom_raw ?? {}), renewing_at: claimAt, renewing_by: userId } })
    .eq("id", guide.id)
    .eq("guide_code", oldCode)
    .eq("delivery_status", "pendiente")
    .eq("pickup_state", "pendiente_de_envio")
    .or(`shalom_raw->>renewing_at.is.null,shalom_raw->>renewing_at.lt."${staleBefore}"`)
    .select("id");
  if (claim.error) return { error: `No se pudo reservar la guía: ${claim.error.message}` };
  if (!((claim.data ?? []) as unknown[]).length) {
    return { error: "La guía cambió o ya se está renovando. Actualiza la lista." };
  }
  const release = () => admin.from("shipments").update({ shalom_raw: guide.shalom_raw }).eq("id", guide.id).eq("guide_code", oldCode);

  let result: ShalomOrderResult | null = null;
  let recovered = false;
  try {
    try {
      result = await client.createOrder(payload);
    } catch (first) {
      // Shalom no deja repetir la clave de ayer y su 422 no creó nada: se
      // reintenta UNA vez con una clave nueva (MOM §12).
      if (!(first instanceof ShalomApiError && first.status === 422 && isYesterdayKeyRejection(describeShalomError(first)))) throw first;
      pickupCode = freshPickupCode(savedKey, () => generatePickupCode());
      const again = buildShalomOrderPayload({ ...input.input, pickupCode });
      if (!again.ok) throw first;
      payload = again.payload;
      result = await client.createOrder(payload);
    }
  } catch (err) {
    if (err instanceof ShalomTimeoutError) {
      // Sin respuesta la guía puede existir igual: se busca, no se reintenta. La
      // vieja tiene el mismo documento y la misma clave, así que se descarta.
      const known = new Set(
        [oldCode, ...((guide.shalom_raw?.renewed_from as { guia?: string }[] | undefined) ?? []).map((r) => r?.guia ?? "")]
          .map((c) => String(c).trim())
          .filter(Boolean),
      );
      try {
        const orders = (await client.recentOrders()).filter((o) => !known.has(String(o.guia ?? "").trim()));
        const found = findCreatedOrder(orders, { document: payload.receiver.document, pickupCode: payload.pickup_code });
        if (found?.guia) {
          result = {
            guia: String(found.guia),
            serie: found.serie ?? null,
            codigo: found.codigo ?? null,
            ose_id: typeof found.ose_id === "number" ? found.ose_id : null,
          };
          recovered = true;
        }
      } catch {
        /* la verificación también falló */
      }
      if (!result) {
        // La reserva queda puesta: nadie debe reintentar hasta revisar Shalom.
        return {
          error: `Shalom no respondió y no se pudo verificar si la guía nueva de ${guide.order_name ?? oldCode} se creó. Revisa en pro.shalom.pe antes de reintentar (en 10 minutos se podrá volver a intentar).`,
        };
      }
    } else {
      await release();
      const shalomErr = err instanceof ShalomApiError ? err : null;
      if (shalomErr?.isShalomAuth) {
        await clearRejectedSession(admin, guide.store_id, s);
        return { error: describeShalomError(err), sessionExpired: true };
      }
      if (isShalomRateLimit(shalomErr?.status, describeShalomError(err))) {
        return { error: "Shalom pidió esperar (límite de solicitudes); no creó nada.", retryable: true };
      }
      return { error: `Shalom no creó la guía nueva: ${describeShalomError(err)}` };
    }
  }

  const newCode = String(result?.guia ?? "").trim();
  if (!result || !newCode) {
    return { error: `Shalom respondió sin número de guía para ${guide.order_name ?? oldCode}. Revisa en pro.shalom.pe antes de reintentar.` };
  }

  const nowIso = new Date().toISOString();
  const updated = await admin
    .from("shipments")
    .update(renewedGuidePatch(guide, result, nowIso, userId))
    .eq("id", guide.id)
    .eq("guide_code", oldCode)
    .select("id");
  if (updated.error || !((updated.data ?? []) as unknown[]).length) {
    return {
      error: `La guía nueva SÍ se creó en Shalom (${newCode}${result.codigo ? ` / ${result.codigo}` : ""}) pero no se pudo guardar en la salida de ${guide.order_name ?? oldCode}${updated.error ? `: ${updated.error.message}` : ""}. Anótala y regístrala como guía manual.`,
    };
  }

  // Clave nueva (la de ayer no se puede repetir): se guarda cifrada en su
  // tabla, como al crear. Si la clienta ya tenía la anterior, hay que avisarle.
  const newKey = payload.pickup_code !== savedKey;
  let keyNote = "";
  if (newKey) {
    const keyWrite = await admin.from("shalom_pickup_keys").upsert(
      { order_id: orderId, store_id: guide.store_id, key_enc: encrypt(payload.pickup_code), created_by: userId, replaced_at: nowIso, replaced_by: userId },
      { onConflict: "order_id" },
    );
    const [{ data: viewed }, { data: shares }] = await Promise.all([
      admin.from("order_events").select("id").eq("order_id", orderId).in("kind", ["key_view", "key_shared"]).limit(1),
      admin.from("pickup_key_shares").select("id").eq("order_id", orderId).limit(1),
    ]);
    const given = Boolean((viewed ?? []).length || (shares ?? []).length);
    keyNote = keyWrite.error
      ? ` ATENCIÓN: la clave nueva NO se pudo guardar (${keyWrite.error.message}); regístrala desde la salida Shalom con la clave que muestra Shalom Pro.`
      : ` Clave de recojo NUEVA: Shalom no deja repetir la del día anterior.${given ? " La clienta ya tenía la anterior: avísale la clave nueva." : ""}`;
  }

  const createdPayload = (created as { payload?: Record<string, unknown> } | null)?.payload ?? {};
  await admin.from("order_events").insert([
    {
      store_id: guide.store_id,
      order_id: orderId,
      kind: "guide_cancelled",
      occurred_at: nowIso,
      actor: userId,
      source: "shalom",
      courier: "shalom",
      guide_code: oldCode,
      note: renewCancelNote(oldCode, guide.shalom_codigo, newCode),
      payload: { motivo: "registro_vencido", codigo: guide.shalom_codigo, reemplazada_por: newCode, shipment_id: guide.id },
    },
    {
      store_id: guide.store_id,
      order_id: orderId,
      kind: "guide_created",
      occurred_at: new Date(Date.parse(nowIso) + 1).toISOString(),
      actor: userId,
      source: "shalom",
      courier: "shalom",
      guide_code: newCode,
      shipment_id: guide.id,
      note:
        `Guía Shalom renovada${recovered ? " (recuperada tras un corte de conexión)" : ""}: reemplaza a ${oldCode}, cuyo registro venció.` +
        (newKey ? " Mismos datos." : " Mismos datos y misma clave de recojo.") +
        (guide.agency_branch ? ` Destino: ${guide.agency_branch}.` : "") +
        keyNote,
      // Los mismos campos que el `guide_created` original: así una guía renovada
      // se puede volver a renovar. La clave nunca va en la línea de tiempo.
      payload: {
        ...createdPayload,
        source: SHALOM_ORIGIN.api,
        codigo: result.codigo ?? null,
        serie: result.serie ?? null,
        ose_id: typeof result.ose_id === "number" ? result.ose_id : null,
        renueva: oldCode,
        recovered,
        clave_nueva: newKey,
      },
    },
  ]);

  await recomputeOrderMasterSafe(admin, [orderId]);
  for (const p of PATHS) revalidatePath(p);
  void warmShalomLabel(admin, guide.store_id, s, typeof result.ose_id === "number" ? result.ose_id : null);

  return {
    guideCode: newCode,
    newKey,
    notice: `${guide.order_name ?? ""}: ${oldCode} → ${newCode}${result.codigo ? ` · código ${result.codigo}` : ""}.${keyNote}`,
  };
}
