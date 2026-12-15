import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createAdminSupabase } from "@/lib/db";
import { getStoreCreds } from "@/lib/ingest";
import { listOrders, type AliclikOrder } from "@/lib/aliclik";
import { ALICLIK_TRACK_COLUMNS, applyAliclikSnapshot, type TrackedShipment } from "@/lib/aliclik-track";
import { normalizePhone } from "@/lib/phone";
import { readOrderMarker } from "@/lib/aliclik-reconcile";
import { planSweep, readSweepCursor, recordSweep } from "@/lib/aliclik-sweep-state";
import { categoryOf } from "@/lib/shipments";
import { replaceOwnBoxWithAliclikGuide } from "@/lib/gf-replaced-by-guide";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Red de seguridad del webhook.
//
// POR QUÉ HACE FALTA. El webhook de Aliclik no viene firmado, no trae timestamp
// y no hay ninguna garantía de entrega documentada: no se sabe si reintenta
// cuando respondemos != 2xx. Un canal así no puede ser la única fuente del
// estado de un pedido. Este barrido relee los últimos días y aplica lo que
// diga Aliclik, de modo que un aviso perdido cuesta como mucho un ciclo.
//
// ADEMÁS RESUELVE LOS HUÉRFANOS. Cuando una creación se va en timeout, no
// sabemos si el pedido existe: la intención se queda en 'pending' (y sigue
// bloqueando un segundo intento, que es lo correcto). Aquí se busca entre los
// pedidos que Aliclik creó en esa ventana y, si aparece, se registra. Sin esto,
// un timeout dejaría el pedido bloqueado para siempre.
//
// Se empareja por la MARCA que estampamos en la nota al crear, que Aliclik
// devuelve al listar. El teléfono quedó como respaldo para las intenciones
// anteriores a la marca, y solo cuando señala a una sola candidata: hay clientes
// con dos pedidos abiertos a la vez.
//
// Y el rescate CREA la guía si no existe. Es lo normal, no la excepción: la fila
// se inserta después de que Aliclik responde, así que un timeout no deja
// ninguna. Antes esto era un UPDATE que no encontraba nada, no fallaba, y dejaba
// la intención marcada como resuelta sin haber registrado la guía.
//
// LO QUE ESTA RUTA YA NO HACE, Y POR QUÉ. Caducar los candados y perseguir a las
// guías rezagadas vivían aquí, detrás del bucle. El bucle creció hasta agotar
// `maxDuration` y la invocación empezó a morir dentro de él: las nueve pasadas
// de las tres horas previas al 10-08-2026 22:00 terminaron en 504. Todo lo que
// iba después del bucle dejó de ejecutarse siempre — un candado quedó diez horas
// puesto y 515 guías `en_ruta` acumularon una media de 8 días sin noticias.
//
// Un trabajo cuya ejecución depende de que otro más largo termine a tiempo no es
// un trabajo: es una apuesta. Ahora ese cierre vive en `/api/cron/aliclik-close`
// con su propio presupuesto, y esta ruta se limita a barrer y a DEJAR CONSTANCIA
// de lo que barrió (`aliclik_sweep_state`, 0116). La condición de seguridad no se
// aflojó al mudarse: sigue haciendo falta un recorrido completo para caducar
// nada, solo que ahora se lee de una fila en vez de una variable local.

const DAY_MS = 86_400_000;
/** Días hacia atrás que se releen. Cubre de sobra un fin de semana caído. */
const LOOKBACK_DAYS = 14;
/** Antigüedad mínima de una intención para considerarla huérfana. */
const ORPHAN_MIN_AGE_MS = 5 * 60_000;
/**
 * Cuánto tiempo se le deja al recorrido antes de cortarlo por las buenas.
 *
 * Por debajo de `maxDuration` a propósito: el corte tiene que ser NUESTRO. Una
 * pasada que se pasa de 300 s muere en 504 sin escribir el informe, sin anotar
 * su intento y sin dejar dicho hasta dónde llegó — que es como este barrido
 * estuvo fallando en silencio, contado como "el cron corre" porque cada pasada
 * sí aplicaba estados antes de morir. Cortando aquí, una pasada larga termina
 * siendo una pasada incompleta declarada, y el cierre sabe no fiarse de ella.
 */
const SWEEP_BUDGET_MS = 230_000;
/** Páginas de 100 que se leen como mucho. La ventana de 14 días son ~11. */
const MAX_PAGES = 50;

function secretEquals(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function authorized(req: NextRequest): boolean {
  const secret = env.cronSecret();
  const bearer = req.headers.get("authorization");
  if (bearer?.startsWith("Bearer ") && secretEquals(bearer.slice(7), secret)) return true;
  return secretEquals(req.nextUrl.searchParams.get("secret"), secret);
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

interface StoreReport {
  storeId: string;
  scanned: number;
  applied: number;
  /**
   * Snapshots que no traían nada nuevo y se saltaron sin consultar la guía. Es
   * la mayoría en régimen normal, y saberlo importa: si esto cae a cero, el
   * prefiltro dejó de filtrar y la pasada volvió a costar lo que costaba.
   */
  unchanged: number;
  /**
   * Guías sin novedad a las que se les renovó el sello de lectura
   * (`api_report_at`) de una vez por página, en vez de una escritura cada una
   * (15-12-2026). Si cae a cero con `unchanged` alto, la fila que trae el
   * prefiltro dejó de servirle al aplicador y la pasada volvió a costar una
   * lectura y una escritura por guía.
   */
  sealed: number;
  unknown: number;
  orphansLinked: number;
  /** Guías creadas de cero al rescatar una huérfana. */
  orphansCreated: number;
  /** Candidatas descartadas por ambiguas (mismo teléfono, varios pedidos). */
  orphansAmbiguous: number;
  /** Páginas del listado que se llegaron a leer. */
  pages: number;
  /**
   * ¿Se recorrió el listado ENTERO? Es lo único de esta pasada que el cierre
   * mira, y por eso se reporta: una racha de `false` explica un candado que no
   * se suelta sin tener que mirar los logs.
   */
  sweepComplete: boolean;
  /** Por qué se cortó, cuando se cortó. Vacío si terminó el recorrido. */
  stoppedBy: "" | "api_error" | "budget" | "max_pages";
  /** Página por la que empezó esta pasada (>1: continuó un ciclo cortado). */
  startPage: number;
  /** Por qué página sigue el ciclo si esta pasada no lo terminó. */
  resumePage: number | null;
  errors: string[];
}

/** El cuerpo que mandamos al crear, tal y como quedó guardado en la intención. */
interface OrphanRequest {
  note?: string | null;
  customer?: { name?: string | null; phone?: string | null; address?: string | null } | null;
  shipping?: {
    address1?: string | null;
    lat?: string | null;
    lng?: string | null;
    reference?: string | null;
  } | null;
}

interface Orphan {
  id: string;
  orderId: string | null;
  phone: string | null;
  marker: string | null;
  createdAt: string;
  /** El fallo que la dejó en 'pending' — casi siempre el timeout de creación. */
  error: string | null;
  request: OrphanRequest;
}

/**
 * Qué intención huérfana corresponde a este pedido de Aliclik.
 *
 * La marca manda. El teléfono solo desempata cuando hay UNA sola candidata: dos
 * pedidos del mismo cliente son indistinguibles por teléfono, y vincular la guía
 * al pedido equivocado deja a los dos mal — uno con una salida que no es suya y
 * el otro esperando la propia.
 *
 * `ambiguous` recoge a las que quedaron en ese empate. Importa más allá del
 * contador: una intención ahí NO puede caducarse después, porque el barrido vio
 * un pedido sin registrar que podría ser el suyo. Su ausencia no está probada.
 * Por eso la duda se estampa luego en la fila (`ambiguous_at`) en vez de morir
 * con la invocación: quien caduca ya no es este cron.
 */
function matchOrphan(
  order: AliclikOrder,
  orphans: Orphan[],
  ambiguous: Set<string>,
  report: StoreReport,
): Orphan | undefined {
  const marker = readOrderMarker(order.note);
  if (marker) {
    const exact = orphans.find((o) => o.marker && o.marker === marker);
    if (exact) return exact;
  }

  const phone = normalizePhone(order.customer?.phone ?? null);
  if (!phone) return undefined;
  const samePhone = orphans.filter((o) => o.phone && o.phone === phone);
  if (samePhone.length === 1) return samePhone[0];
  if (samePhone.length > 1) {
    report.orphansAmbiguous++;
    for (const o of samePhone) ambiguous.add(o.id);
  }
  return undefined;
}

/**
 * Deja la guía huérfana registrada. Devuelve `true` solo si de verdad quedó.
 *
 * ANTES ESTO ERA UN UPDATE A SECAS, y ahí estaba el fallo: la fila de la guía se
 * inserta DESPUÉS de que Aliclik responde, así que tras un timeout no existe
 * ninguna. El update no encontraba nada, PostgREST no considera error actualizar
 * cero filas, y el barrido marcaba la intención como resuelta sin haber creado
 * nada. La guía quedaba invisible para siempre y el registro decía lo contrario.
 *
 * Ahora: si la fila existe se enlaza; si no existe se CREA con los datos de la
 * intención —que son los mismos que mandamos a Aliclik— y se vuelve a aplicar el
 * snapshot, que ya la encuentra y le escribe estado, custodia y Master.
 */
async function rescueOrphanGuide(
  admin: ReturnType<typeof createAdminSupabase>,
  order: AliclikOrder,
  orphan: Orphan,
  report: StoreReport,
): Promise<boolean> {
  const orderNumber = (order.orderNumber ?? "").trim();
  if (!orderNumber || !orphan.orderId) return false;

  // 1) ¿Ya está registrada? Entonces no hay nada que rescatar.
  const { data: already } = await admin
    .from("shipments")
    .select("id")
    .eq("external_order_number", orderNumber)
    .limit(1);
  if ((already ?? []).length) return true;

  // 2) ¿Hay una guía del pedido todavía sin identificador? Se le pone. Solo a
  //    una sin código o con ESTE código: un pedido puede tener otra guía de
  //    Aliclik ya cerrada, importada del Excel sin identificador (MOM §10.2,
  //    03-11-2026), y ponerle el número de la nueva mezclaría las dos.
  const { data: linked, error: linkErr } = await admin
    .from("shipments")
    .update({ external_order_number: orderNumber })
    .eq("order_id", orphan.orderId)
    .eq("courier", "aliclik")
    .is("external_order_number", null)
    .or(/^[A-Za-z0-9_-]+$/.test(orderNumber) ? `guide_code.is.null,guide_code.eq.${orderNumber}` : "guide_code.is.null")
    .select("id");
  if (linkErr) {
    report.errors.push(`huérfana ${orderNumber}: ${linkErr.message}`);
    return false;
  }
  // `.select()` es lo que permite saber si tocó algo. Sin él, cero filas y éxito
  // son indistinguibles — que es exactamente cómo se perdían estas guías.
  if ((linked ?? []).length) return true;

  // 3) No existe: se crea desde lo que mandamos.
  const req = orphan.request;
  const lat = Number(req.shipping?.lat);
  const lng = Number(req.shipping?.lng);
  const { data: inserted, error: insErr } = await admin.from("shipments").insert({
    store_id: report.storeId,
    courier: "aliclik",
    guide_code: orderNumber,
    external_order_number: orderNumber,
    delivery_status: "pendiente",
    status_category: categoryOf("pendiente"),
    order_id: orphan.orderId,
    matched: true,
    match_method: "manual",
    order_name: orphan.marker,
    customer_name: req.customer?.name ?? null,
    customer_phone: orphan.phone,
    delivery_address: req.shipping?.address1 ?? req.customer?.address ?? null,
    delivery_reference: req.shipping?.reference ?? null,
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lng) ? lng : null,
    created_via: "aliclik_api",
  }).select("id").single();
  if (insErr) {
    report.errors.push(`huérfana ${orderNumber}: ${insErr.message}`);
    return false;
  }
  report.orphansCreated++;

  // Ya existe la fila: el snapshot que acabamos de recibir se aplica sobre ella
  // y arrastra estado, custodia y recálculo del Master.
  await applyAliclikSnapshot(order, admin);

  // La guía rescatada es la salida nueva del pedido, como si se hubiera
  // guardado al crearla: la caja de Grupo GF que el motorizado todavía tiene
  // «No entregado» queda en devolución (0337, MOM §9.5). Después del snapshot:
  // una guía que Aliclik ya anuló no saca el pedido. La base decide si aplica;
  // un fallo no deshace el rescate.
  const insertedId = (inserted as { id?: string } | null)?.id;
  if (insertedId) {
    const gf = await replaceOwnBoxWithAliclikGuide(admin, insertedId, null);
    if (gf.error) report.errors.push(`huérfana ${orderNumber}: la caja de Grupo GF no quedó en devolución: ${gf.error}`);
    if (gf.replaced.length) await recomputeOrderMasterSafe(admin, [orphan.orderId]);
  }
  return true;
}

/**
 * Lo que ya sabemos de las guías de esta página, en dos consultas en vez de 200.
 *
 * DE DÓNDE SALE EL COSTE. `applyAliclikSnapshot` empieza buscando la guía por
 * `external_order_number` y, si no la encuentra, por `guide_code`: una o dos
 * consultas por pedido. Con ~1.100 pedidos en la ventana son más de dos mil
 * viajes a la base, en serie, y la inmensa mayoría para descubrir que el
 * snapshot no traía nada nuevo. Eso es lo que agotaba `maxDuration`.
 *
 * QUÉ SE SALTA Y QUÉ NO. Solo se saltan los casos en los que el aplicador habría
 * salido sin escribir una sola fila:
 *   * la guía no existe → `unknown_order`, que aquí se atiende igual (es la vía
 *     de rescate de huérfanas);
 *   * el snapshot es más viejo que nuestra última lectura → la guarda monotónica
 *     lo descarta.
 * Cualquier otro caso baja al aplicador de siempre, que sigue siendo la única
 * vía de escritura. El prefiltro decide a quién NO preguntar, nunca qué escribir.
 *
 * Los identificadores raros se dejan fuera del filtro `in` y caen al camino de
 * una en una: el valor viene de la API, y PostgREST parsea la lista como texto
 * donde una coma o una comilla cambiarían la consulta. Con `.eq()` viaja como
 * parámetro y no hay nada que escapar — el mismo motivo por el que el aplicador
 * evita `.or(...)`.
 */
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * LA FILA ENTERA, NO SOLO `last_report_at` (15-12-2026). El prefiltro ya hacía
 * estas dos consultas por página, pero solo traía la fecha: para toda guía que
 * no saltaba por vieja, el aplicador volvía a pedir su fila y le escribía los
 * sellos, una por una. Medido el 14-12-2026 en los registros de la base:
 * 227.000 lecturas y 186.000 escrituras al día sobre `shipments`, las mismas a
 * las 2 de la madrugada que a mediodía. Ahora las mismas dos consultas traen
 * lo que el aplicador necesita (`ALICLIK_TRACK_COLUMNS`) y se lo pasan.
 *
 * `row` es null cuando dos filas responden al mismo identificador: no se
 * adivina cuál es, se deja que el aplicador la busque como siempre.
 */
interface KnownGuide {
  last_report_at: string | null;
  row: TrackedShipment | null;
}

async function prefetchKnownGuides(
  admin: ReturnType<typeof createAdminSupabase>,
  orderNumbers: readonly string[],
  report: StoreReport,
): Promise<Map<string, KnownGuide>> {
  const known = new Map<string, KnownGuide>();
  const safe = orderNumbers.filter((n) => SAFE_ID.test(n));
  if (!safe.length) return known;

  // Por `guide_code` primero y por `external_order_number` después, para que el
  // segundo pise al primero: es el mismo orden de preferencia que aplica el
  // aplicador cuando una guía se puede encontrar por las dos vías.
  const byGuide = await admin
    .from("shipments")
    .select(ALICLIK_TRACK_COLUMNS)
    .eq("courier", "aliclik")
    .in("guide_code", safe);
  if (byGuide.error) {
    report.errors.push(`prefiltro (guide_code): ${byGuide.error.message}`);
    return known;
  }
  for (const row of (byGuide.data ?? []) as unknown as TrackedShipment[]) {
    const code = (row.guide_code ?? "").trim();
    if (code) known.set(code, { last_report_at: row.last_report_at, row });
  }

  const byExternal = await admin
    .from("shipments")
    .select(ALICLIK_TRACK_COLUMNS)
    .in("external_order_number", safe);
  if (byExternal.error) {
    report.errors.push(`prefiltro (external_order_number): ${byExternal.error.message}`);
    return known;
  }
  // `external_order_number` es único por courier, no entre couriers: si dos
  // filas traen el mismo, la fila queda sin adelantar (`row: null`).
  const seen = new Set<string>();
  for (const row of (byExternal.data ?? []) as unknown as TrackedShipment[]) {
    const code = (row.external_order_number ?? "").trim();
    if (!code) continue;
    known.set(code, { last_report_at: row.last_report_at, row: seen.has(code) ? null : row });
    seen.add(code);
  }

  return known;
}

/**
 * El sello de lectura de las guías sin novedad de esta página, en UNA escritura.
 *
 * Es el mismo `api_report_at = ahora` que el aplicador le ponía a cada una
 * (mientras la lectura de API esté fresca, un Excel no pisa el estado; y el
 * cierre lo mira para no volver a consultar lo recién leído). Solo ese sello:
 * `shipments_touch_updated_at` lo ignora, así que `updated_at` no se mueve,
 * igual que antes. Si falla, se informa y la próxima pasada lo vuelve a poner.
 */
async function sealReadGuides(
  admin: ReturnType<typeof createAdminSupabase>,
  ids: ReadonlySet<string>,
  report: StoreReport,
): Promise<void> {
  if (!ids.size) return;
  const { error } = await admin
    .from("shipments")
    .update({ api_report_at: new Date().toISOString() })
    .in("id", [...ids]);
  if (error) {
    report.errors.push(`sello de lectura (${ids.size} guías): ${error.message}`);
    return;
  }
  report.sealed += ids.size;
}

/** ¿El snapshot es más viejo que lo último que aplicamos? Entonces no aporta. */
function isStale(order: AliclikOrder, guide: KnownGuide): boolean {
  if (!order.updatedAt || !guide.last_report_at) return false;
  const updatedAt = new Date(order.updatedAt);
  if (!Number.isFinite(updatedAt.getTime())) return false;
  return updatedAt.toISOString() < guide.last_report_at;
}

const emptyReport = (storeId: string): StoreReport => ({
  storeId,
  scanned: 0,
  applied: 0,
  unchanged: 0,
  sealed: 0,
  unknown: 0,
  orphansLinked: 0,
  orphansCreated: 0,
  orphansAmbiguous: 0,
  pages: 0,
  sweepComplete: false,
  stoppedBy: "",
  startPage: 1,
  resumePage: null,
  errors: [],
});

async function reconcileStore(
  storeId: string,
  apiToken: string,
  admin: ReturnType<typeof createAdminSupabase>,
  deadline: number,
): Promise<StoreReport> {
  const report = emptyReport(storeId);
  const startedAt = new Date();
  // Un recorrido entero puede no caber en una pasada: si la anterior se cortó,
  // esta sigue por su página y con su misma ventana (0217). El inicio del CICLO
  // es lo que vale como evidencia cuando se termina.
  const plan = planSweep(await readSweepCursor(admin, storeId), startedAt, LOOKBACK_DAYS * DAY_MS);
  const windowFrom = plan.windowFrom;
  const startDate = dateKey(windowFrom);
  const endDate = dateKey(startedAt);
  report.startPage = plan.startPage;

  // Intenciones que se quedaron sin respuesta. Se cargan ANTES del barrido para
  // poder emparejarlas con lo que devuelva Aliclik en la misma pasada.
  const { data: pending } = await admin
    .from("aliclik_order_requests")
    .select("id,order_id,request,created_at,error")
    .eq("store_id", storeId)
    .eq("status", "pending")
    .lt("created_at", new Date(startedAt.getTime() - ORPHAN_MIN_AGE_MS).toISOString());

  const orphans: Orphan[] = (pending ?? []).map((p) => {
    const req = (p.request ?? {}) as OrphanRequest;
    return {
      id: p.id,
      orderId: p.order_id,
      phone: normalizePhone(req.customer?.phone ?? null),
      // La marca que estampamos en la nota al crear. Es la identidad; el
      // teléfono queda solo como respaldo para las intenciones anteriores a esto.
      marker: readOrderMarker(req.note),
      createdAt: p.created_at,
      error: p.error,
      request: req,
    };
  });

  // Intenciones que el barrido vio pero no pudo descartar por ambigüedad de
  // teléfono. Nunca caducan mientras la duda siga en pie: ver matchOrphan.
  const ambiguous = new Set<string>();

  // ¿Se llegó a recorrer el listado ENTERO? Solo entonces "no aparece" significa
  // "no existe", y solo entonces el cierre podrá caducar una intención. Un corte
  // por error de la API, por el tope de páginas o por agotar el presupuesto de
  // tiempo deja esto en false a propósito.
  let sweepComplete = false;
  // Por qué página tiene que seguir la próxima pasada si esta no termina.
  let resumePage: number | null = null;

  const lastPage = plan.startPage + MAX_PAGES - 1;
  for (let page = plan.startPage; page <= lastPage; page++) {
    resumePage = page;
    if (Date.now() > deadline) {
      report.stoppedBy = "budget";
      break;
    }

    const res = await listOrders({ apiToken }, { page, limit: 100, startDate, endDate });
    if (!res.ok) {
      report.errors.push(res.error);
      report.stoppedBy = "api_error";
      break;
    }
    report.pages = page;
    const rows = res.data.data ?? [];
    if (!rows.length) {
      sweepComplete = true;
      break;
    }

    const known = await prefetchKnownGuides(
      admin,
      rows.map((o) => (o.orderNumber ?? "").trim()).filter(Boolean),
      report,
    );

    // Guías de esta página sin novedad: su sello de lectura va junto, al final.
    const readSeals = new Set<string>();

    for (const order of rows) {
      report.scanned++;
      const orderNumber = (order.orderNumber ?? "").trim();
      // Un identificador que el prefiltro no pudo consultar no es una guía
      // desconocida: es una guía sin averiguar. Baja al aplicador, que la busca
      // con `.eq()` igual que siempre.
      const prefiltered = Boolean(orderNumber) && SAFE_ID.test(orderNumber);
      const guide = prefiltered ? known.get(orderNumber) : undefined;

      // Conocida y sin novedad: el aplicador habría salido sin escribir nada.
      if (guide && isStale(order, guide)) {
        report.unchanged++;
        continue;
      }

      let missing = true;
      if (guide || !prefiltered) {
        // Con la fila del prefiltro el aplicador no la vuelve a pedir, y solo
        // la usa para NO escribir (ver `ApplySnapshotOptions`).
        const applied = await applyAliclikSnapshot(
          order,
          admin,
          guide?.row ? { known: guide.row, deferReadSeal: (id) => readSeals.add(id) } : {},
        );
        missing = applied.outcome === "unknown_order";
        if (applied.outcome === "applied") report.applied++;
        else if (applied.outcome === "unchanged") report.unchanged++;
        else if (applied.outcome === "error" && applied.error) {
          report.errors.push(`snapshot ${orderNumber || "(sin número)"}: ${applied.error}`);
        }
      }
      if (!missing) continue;

      // No la conocemos. ¿Es el pedido de una creación que se fue en timeout?
      //
      // Primero por la MARCA que estampamos en la nota (§ stampOrderMarker):
      // es identidad, no parecido. El teléfono queda como respaldo para las
      // intenciones anteriores a la marca, y solo si es inequívoco: hay
      // clientes con dos pedidos abiertos a la vez, y pegarle la guía al
      // equivocado es peor que no pegarla.
      report.unknown++;
      const orphan = matchOrphan(order, orphans, ambiguous, report);
      if (orphan && order.orderNumber) {
        const rescued = await rescueOrphanGuide(admin, order, orphan, report);
        if (rescued) {
          await admin
            .from("aliclik_order_requests")
            .update({
              status: "sent",
              order_number: order.orderNumber,
              completed_at: new Date().toISOString(),
              error: "Vinculado por el barrido tras un timeout de creación.",
            })
            .eq("id", orphan.id);
          report.orphansLinked++;
          // Ya no está huérfana: no volver a usarla en esta pasada.
          orphans.splice(orphans.indexOf(orphan), 1);
        }
      }
    }

    // Por página y no al final: si la pasada se corta, lo ya leído queda sellado.
    await sealReadGuides(admin, readSeals, report);

    const totalPages = res.data.pagination?.totalPages ?? 1;
    if (page >= (totalPages || 1)) {
      sweepComplete = true;
      break;
    }
    // Esta página quedó leída entera: si la pasada se corta ahora, se sigue por
    // la siguiente.
    resumePage = page + 1;
    if (page === lastPage) report.stoppedBy = "max_pages";
  }

  report.sweepComplete = sweepComplete;
  if (sweepComplete) report.stoppedBy = "";

  // La duda por ambigüedad se estampa en la propia intención. Antes vivía en el
  // Set de arriba y le bastaba, porque quien caducaba era esta misma invocación;
  // ahora quien caduca es otro cron y el hecho tiene que sobrevivir al proceso.
  if (ambiguous.size) {
    const { error } = await admin
      .from("aliclik_order_requests")
      .update({ ambiguous_at: startedAt.toISOString() })
      .in("id", [...ambiguous]);
    if (error) report.errors.push(`marcar ambiguas: ${error.message}`);
  }

  // La constancia va SIEMPRE, complete o no: una pasada truncada solo anota el
  // intento y deja intactas las marcas del último barrido bueno.
  const stateErr = await recordSweep(admin, storeId, {
    startedAt: plan.cycleStartedAt,
    finishedAt: new Date(),
    windowFrom,
    complete: sweepComplete,
    resumePage: sweepComplete ? null : resumePage,
  });
  report.resumePage = sweepComplete ? null : resumePage;
  if (stateErr) report.errors.push(`constancia del barrido: ${stateErr}`);

  return report;
}

async function run(req: NextRequest) {
  if (!authorized(req)) return new NextResponse("unauthorized", { status: 401 });

  const admin = createAdminSupabase();
  const single = req.nextUrl.searchParams.get("storeId");
  const deadline = Date.now() + SWEEP_BUDGET_MS;

  let storeIds: string[];
  if (single) {
    storeIds = [single];
  } else {
    const { data, error } = await admin.from("stores").select("id").eq("status", "active");
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    storeIds = (data ?? []).map((s: { id: string }) => s.id);
  }

  const reports: StoreReport[] = [];
  for (const storeId of storeIds) {
    const creds = await getStoreCreds(storeId, admin);
    if (!creds?.aliclik_api_token) continue;
    try {
      // El presupuesto se reparte entre las tiendas que quedan por barrer. Sin
      // esto, la primera podría gastárselo entero y las siguientes no llegarían
      // a leer ni una página — que es la forma silenciosa de que una tienda deje
      // de reconciliarse sin que nadie lo note.
      const remaining = storeIds.length - reports.length;
      const share = Math.max(0, deadline - Date.now()) / Math.max(1, remaining);
      reports.push(await reconcileStore(storeId, creds.aliclik_api_token, admin, Date.now() + share));
    } catch (e) {
      reports.push({
        ...emptyReport(storeId),
        errors: [e instanceof Error ? e.message : String(e)],
      });
    }
  }

  // Una línea por pasada en los logs. Sin ella, por qué un barrido no terminaba
  // (tiempo, error de la API, tope de páginas) solo se veía llamando al cron a
  // mano: desde el 29-09 ninguna pasada se completó y nadie lo supo hasta el
  // 02-10 (0217).
  console.info(
    "aliclik-reconcile",
    JSON.stringify(reports.map((r) => ({
      store: r.storeId, pages: r.pages, startPage: r.startPage, resumePage: r.resumePage,
      complete: r.sweepComplete, stoppedBy: r.stoppedBy, scanned: r.scanned, applied: r.applied,
      unchanged: r.unchanged, sealed: r.sealed,
      errors: r.errors.slice(0, 3),
    }))),
  );
  return NextResponse.json({ ok: true, reports });
}

export async function GET(req: NextRequest) {
  return run(req);
}
export async function POST(req: NextRequest) {
  return run(req);
}
