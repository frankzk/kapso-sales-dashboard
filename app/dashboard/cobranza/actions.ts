"use server";

// Las acciones de la cola de cobranza: lo que la pantalla necesita para
// enseñarle a cada uno SUS alertas y dejarle tomarlas, pasarlas o cerrarlas.
//
// QUIÉN HACE AVANZAR LOS AVISOS (owner, 25-11-2026). Hasta entonces el
// escalamiento se reconciliaba AQUÍ, en cada listado: quien abre la pantalla ve
// el estado de verdad, y ocurre aunque no haya ningún cron mirando. Pero cada
// pestaña lista cada 20 s, y eran unas 150 pasadas por minuto. Ahora un proceso
// los hace avanzar cada 5 minutos, haya o no alguien conectado, y este listado
// lo sigue haciendo como mucho una vez por minuto por servidor y tienda: si el
// proceso se cayera en silencio, los avisos seguirían avanzando como siempre.
// Ver lib/collection-alerts-advance.ts.

import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getAccessibleStores } from "@/lib/access";
import { resolveAgentNames } from "@/lib/agent-names";
import { resolveCollectionAlert } from "@/lib/collection-alerts-access";
import { advanceCollectionAlerts, claimAdvanceTurn } from "@/lib/collection-alerts-advance";
import { alertVisibleTo, waitingMinutes } from "@/lib/collection-escalation";
import { getMasterPermissions } from "@/lib/permissions-access";
import { loadRepeatedVoucherAttempts, repeatedVoucherUploader } from "@/lib/repeated-voucher-alert";

export interface CollectionAlertView {
  id: string;
  storeId: string;
  storeName: string;
  kind: "registrado" | "sin_atribuir" | "comprobante_repetido";
  orderId: string | null;
  orderName: string | null;
  phone: string | null;
  amount: number | null;
  detail: string | null;
  waitingMinutes: number;
  /** Por cuántas manos pasó antes de llegar aquí. */
  escalations: number;
  /** ¿Es MI turno, o me llegó porque escaló y sigo viéndola? */
  mine: boolean;
  /** Quién la tiene de turno ahora. Para saber a quién preguntar. */
  ownerName: string | null;
  /** Comprobante repetido: quién del equipo lo estaba subiendo. Nulo si no fue una persona. */
  uploaderName: string | null;
}

/**
 * Las alertas que me salen a MÍ, en las tiendas a las que tengo acceso.
 * Primero hace avanzar la escalera; después mira cuáles me alcanzan.
 *
 * ME ALCANZAN LAS MÍAS Y LAS QUE TUVE ANTES. La escalera suma: si a Gerardo se
 * le escaló a Yohalis, Gerardo la sigue viendo —con el aviso de a quién le toca
 * ahora— hasta que se resuelva. Quitársela daría por hecho que ya no va a
 * atenderla, y le ocultaría el final de un trabajo que empezó él.
 */
export async function listMyCollectionAlerts(): Promise<CollectionAlertView[]> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return [];

  // Las tiendas que este usuario puede ver salen por RLS y se recuerdan un
  // minuto (31-12-2026): cada pestaña pregunta cada 20 s. La reconciliación va
  // con service-role porque tiene que mover alertas ofrecidas a OTROS.
  const stores = await getAccessibleStores();
  if (!stores.length) return [];

  const admin = createAdminSupabase();
  const nowMs = Date.now();
  for (const s of stores) {
    // Como mucho una vez por minuto por servidor y tienda; entre medias, esta
    // consulta solo lee. Primero se retira lo que ya está hecho y después se
    // hace avanzar la escalera (`advanceCollectionAlerts`): al revés, una
    // alerta resuelta podría escalar a otra persona justo antes de retirarse,
    // y ésa recibiría un aviso de trabajo hecho.
    if (!claimAdvanceTurn(s.id, nowMs)) continue;
    await advanceCollectionAlerts(admin, s.id, nowMs);
  }

  // Se traen las abiertas de sus tiendas y el filtro lo hace `alertVisibleTo`,
  // que es donde vive la regla. Un `where offered_to = yo` en la consulta dejaba
  // esa definición escrita en SQL, fuera del alcance de cualquier prueba, y es
  // la regla que decide si alguien se entera o no de un cobro pendiente.
  const { data } = await admin
    .from("collection_alerts")
    .select("id,store_id,kind,order_id,phone,amount,detail,created_at,passed,offered_to")
    .in(
      "store_id",
      stores.map((s) => s.id),
    )
    .eq("status", "abierta")
    .order("created_at", { ascending: true })
    .limit(200);
  // La de comprobante repetido no tiene escalera: la ven todos los que tienen
  // el permiso, a la vez (0226).
  const seesRepeated = (await getMasterPermissions()).can("alerts.repeated_voucher");
  const rows = ((data ?? []) as {
    id: string;
    store_id: string;
    kind: CollectionAlertView["kind"];
    order_id: string | null;
    phone: string | null;
    amount: number | null;
    detail: string | null;
    created_at: string;
    passed: string[] | null;
    offered_to: string | null;
  }[]).filter((r) =>
    r.kind === "comprobante_repetido"
      ? seesRepeated
      : alertVisibleTo(
          { offeredTo: r.offered_to, offeredAt: null, passed: r.passed ?? [], claimedBy: null },
          user.id,
        ),
  );
  if (!rows.length) return [];

  const orderIds = [...new Set(rows.map((r) => r.order_id).filter(Boolean))] as string[];
  const { data: pedidos } = orderIds.length
    ? await admin.from("orders").select("id,name").in("id", orderIds)
    : { data: [] };
  const nombre = new Map(
    ((pedidos ?? []) as { id: string; name: string | null }[]).map((o) => [o.id, o.name]),
  );
  const tienda = new Map(stores.map((s) => [s.id, s.name]));
  // Quién la tiene de turno, por su nombre: a Gerardo le sirve saber que ahora
  // la mira Yohalis, y a Frank le sirve saber a quién preguntar antes de entrar.
  // Y en la de comprobante repetido, quién lo estaba subiendo: es a quien hay
  // que preguntarle cuál de los pedidos pagó ese Yape.
  const repetidas = rows.filter((r) => r.kind === "comprobante_repetido" && r.order_id);
  const intentos = await loadRepeatedVoucherAttempts(admin, [...new Set(repetidas.map((r) => r.order_id!))]);
  const subidaPor = new Map(
    repetidas.map((r) => [r.id, repeatedVoucherUploader({ orderId: r.order_id, createdAt: r.created_at }, intentos)]),
  );
  const personas = [
    ...new Set([...rows.map((r) => r.offered_to), ...subidaPor.values()].filter(Boolean)),
  ] as string[];
  const nombreDe = personas.length ? await resolveAgentNames(personas, admin) : {};

  // Las MÍAS primero y, dentro de cada grupo, la que más lleva esperando. Con
  // tres personas viendo la misma cola, lo que no puede pasar es que el trabajo
  // de uno quede debajo del que solo está mirando.
  const vista = rows.map((r) => ({
    id: r.id,
    storeId: r.store_id,
    storeName: tienda.get(r.store_id) ?? "Tienda",
    kind: r.kind,
    orderId: r.order_id,
    orderName: r.order_id ? (nombre.get(r.order_id) ?? null) : null,
    phone: r.phone,
    amount: r.amount == null ? null : Number(r.amount),
    detail: r.detail,
    waitingMinutes: waitingMinutes(r.created_at, nowMs),
    escalations: (r.passed ?? []).length,
    // La urgente es de todos los que la reciben: va arriba como «mía».
    mine: r.kind === "comprobante_repetido" || r.offered_to === user.id,
    ownerName: r.offered_to ? (nombreDe[r.offered_to] ?? null) : null,
    uploaderName: nombreDe[subidaPor.get(r.id) ?? ""] ?? null,
  }));
  return vista.sort((a, b) =>
    a.mine === b.mine ? b.waitingMinutes - a.waitingMinutes : a.mine ? -1 : 1,
  );
}

async function authorize(alertId: string): Promise<{ userId: string; storeId: string } | null> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return null;
  // La lectura va por RLS: si no puede ver la alerta, no puede tocarla.
  const { data } = await sb.from("collection_alerts").select("id,store_id").eq("id", alertId).maybeSingle();
  const row = data as { store_id: string } | null;
  if (!row) return null;
  return { userId: user.id, storeId: row.store_id };
}

/**
 * Descartar: lo único que una persona tiene que cerrar a mano.
 *
 * Las demás se cierran solas con el hecho que las resuelve —el pago validado,
 * el comprobante subido— porque pedir un clic de confirmación de algo que el
 * sistema ya sabe es el clic que se deja de dar a la semana. Esto es para lo
 * que NUNCA se va a resolver solo: una foto de producto que la visión confundió
 * con un Yape, o un comprobante de otra tienda.
 */
export async function discardCollectionAlert(
  alertId: string,
  motivo: string,
): Promise<{ ok: boolean; error?: string }> {
  const ctx = await authorize(alertId);
  if (!ctx) return { ok: false, error: "Sin acceso a esta alerta." };
  const ok = await resolveCollectionAlert(
    createAdminSupabase(),
    alertId,
    ctx.userId,
    motivo.trim() || "descartada a mano",
    "descartada",
  );
  return ok ? { ok: true } : { ok: false, error: "Ya estaba cerrada." };
}

/**
 * Cerrar una alerta de comprobante repetido diciendo qué se hizo. A diferencia
 * de las de cobranza, ningún HECHO del sistema la resuelve: decidir cuál de los
 * pedidos está pagado de verdad lo hace una persona, y lo que decidió queda
 * escrito para quien la vea después.
 */
export async function attendRepeatedVoucherAlert(
  alertId: string,
  resolucion: string,
): Promise<{ ok: boolean; error?: string }> {
  const ctx = await authorize(alertId);
  if (!ctx) return { ok: false, error: "Sin acceso a esta alerta." };
  if (!(await getMasterPermissions()).can("alerts.repeated_voucher")) {
    return { ok: false, error: "No tienes el permiso de esta alerta." };
  }
  const texto = resolucion.trim();
  if (texto.length < 5) return { ok: false, error: "Escribe qué se hizo (cuál pedido sí estaba pagado)." };
  const ok = await resolveCollectionAlert(createAdminSupabase(), alertId, ctx.userId, texto, "atendida");
  return ok ? { ok: true } : { ok: false, error: "Ya estaba cerrada." };
}

/** Los usuarios de la tienda que pueden entrar en la escalera. */
export async function listEscalationCandidates(
  storeId: string,
): Promise<{ id: string; name: string }[]> {
  const sb = await createServerSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return [];
  const admin = createAdminSupabase();
  const { data: store } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
  const orgId = (store as { org_id?: string } | null)?.org_id;
  if (!orgId) return [];
  const { data: mem } = await admin.from("memberships").select("user_id").eq("org_id", orgId);
  const ids = [...new Set(((mem as { user_id: string }[] | null) ?? []).map((m) => m.user_id))];
  if (!ids.length) return [];
  const names = await resolveAgentNames(ids, admin);
  return ids
    .map((id) => ({ id, name: names[id] ?? id.slice(0, 8) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
