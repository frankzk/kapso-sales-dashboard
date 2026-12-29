import { NextResponse, type NextRequest } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminSupabase } from "@/lib/db";
import { env } from "@/lib/env";
import { gfCourier } from "@/lib/gf-courier";
import { closeGhostGfGuide, confirmLeadsSalesInGf, createGfGuideFor, loadGfStore, syncGfNoteFor } from "@/lib/gf-courier-guide";
import { applyGfSnapshot, GF_COURIER } from "@/lib/gf-courier-track";
import { gfGhostCandidates } from "@/lib/gf-ghost-guide";
import { gfReadAhead } from "@/lib/gf-read-ahead";
import { mapBounded } from "@/lib/lead-routing-batch";
import { readAllPages } from "@/lib/postgrest-pages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const NOTES_PER_RUN = 120;
// Desde el 03-12-2026 (666 guías GF vivas) la pasada leía las guías de a una y se pasaba de sus 5 minutos en cada
// vuelta: Vercel la cortaba y el paso 4 no llegaba a correr. Desde entonces empieza por las guías que llevan más tiempo
// sin leerse y deja de empezar lecturas nuevas pasado `STATES_BUDGET_MS`: lo que no alcance va primero en la siguiente
// pasada. Los webhooks de GF siguen siendo la vía principal; esto es la red de seguridad.
// De a UNA otra vez desde el 07-12-2026: con 840 guías vivas, 4 lecturas a la vez durante los 200 s llenaban la base de
// GF en cada pasada (:00, :20, :40). Cada lectura subía de ~1,2 s a ~6 s y las pantallas de GF (cotejo, escaneo, Reparto,
// Finanzas) respondían «La base está ocupada» (503) tras 5 s de espera: 29 de los 35 de ese día cayeron en esos minutos.
// De a una se leen tantas guías por pasada como de a 4 (~150; GF ya no se atora) y la carga para GF es una lectura a la vez.
const GF_CONCURRENCY = 1;
const STATES_BUDGET_MS = 200_000;
const LIVE_GUIDES_PER_RUN = 1000;
// Anular una guía de más son varias llamadas a GF (~6 s): pasado este punto no empieza otra y sigue en la próxima pasada,
// para que Vercel no corte la pasada a los 5 minutos antes del paso 5.
const GHOSTS_PER_RUN = 40;
const GHOSTS_BUDGET_MS = 255_000;

// Red de seguridad de GF Courier (MOM §29.17), cada 20 minutos.
//  1. HUÉRFANOS: intenciones 'pending' (timeout al crear). Se busca la guía por external_id; si existe se vincula
//     reintentando la creación con la MISMA Idempotency-Key (GF devuelve la misma guía). Si GF no la tiene, se marca
//     fallida para que se pueda volver a crear.
//  2. ESTADOS: relee las guías GF vivas y aplica el estado actual, por si se perdió un webhook (de a una, las que llevan
//     más tiempo sin leerse primero, con tope de tiempo; ver `STATES_BUDGET_MS`). Una guía que GF no cambió solo recibe
//     el sello de lectura: su pedido no se recalcula.
//  3. NOTAS: con la misma lectura, si la nota del pedido ya no es la que tiene GF, se la manda (owner, 20-11-2026: la nota
//     sale en el rótulo de GF y a veces se escribe después de la guía automática).
//  4. GUÍAS GF DE MÁS (owner, 24-11-2026, lib/gf-ghost-guide.ts): la guía GF abierta de un pedido que ya salió con otro
//     courier, creado después: si GF ya tiene la caja en su almacén, se anula sola. Por si el aviso de GF se perdió, o
//     la caja volvió antes de esta regla (#KP207043). Desde el 26-12-2026, también la de un pedido que otro courier YA
//     ENTREGÓ, aunque su guía la haya creado el reintento automático; esas van primero.
//  5. VENTAS DE LEADS EN «POR LLAMAR» (owner, 10-12-2026): la guía viva que GF tiene en «Por llamar» de una venta que
//     cerró una vendedora en Leads se confirma en GF, una sola vez (`confirmLeadsSalesInGf`). Apagado por ahora desde
//     el 28-12-2026 (`GF_CONFIRMS_WITHOUT_DATE`): esas ventas también se llaman.
const eq = (a: string | null, b: string) => { if (!a) return false; const x = createHash("sha256").update(a).digest(), y = createHash("sha256").update(b).digest(); return timingSafeEqual(x, y); };
function authorized(req: NextRequest) {
  const secret = env.cronSecret(), bearer = req.headers.get("authorization");
  return (bearer?.startsWith("Bearer ") && eq(bearer.slice(7), secret)) || eq(req.nextUrl.searchParams.get("secret"), secret);
}

async function run(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const admin = createAdminSupabase();
  const startedAt = Date.now();
  const report = { orphans: 0, linked: 0, released: 0, refreshed: 0, applied: 0, sealed: 0, notes: 0, ghosts: 0, ghostsClosed: 0, ghostsSkipped: 0, leadsToConfirm: 0, leadsConfirmed: 0, live: 0, skipped: 0, errors: [] as string[] };

  const old = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data: pending } = await admin.from("gf_order_requests").select("id,store_id,order_id,external_id").eq("status", "pending").lt("created_at", old).limit(50);
  for (const intent of pending ?? []) {
    report.orphans++;
    const store = await loadGfStore(admin, intent.store_id);
    if (!store?.token) continue;
    const found = await gfCourier.findByExternalId({ apiToken: store.token }, intent.external_id);
    if (found.ok) {
      const r = await createGfGuideFor(intent.order_id, { userId: null }, admin);
      if (r.ok) report.linked++; else report.errors.push(`${intent.external_id}: ${r.error}`);
    } else if (found.status === 404) {
      await admin.from("gf_order_requests").update({ status: "failed", error_code: "NOT_CREATED", updated_at: new Date().toISOString() }).eq("id", intent.id);
      report.released++;
    }
  }

  // Las que llevan más tiempo sin LEERSE, primero (y antes que todas, las que nunca se leyeron). Se ordena por el reloj
  // de lectura, `api_report_at`, y no por `updated_at`: desde el 15-12-2026 releer una guía que no cambió ya no mueve
  // `updated_at` (MOM §19.2), y con ese orden la pasada releería siempre las mismas.
  const { data: live } = await admin.from("shipments").select("store_id,guide_code,order_id").eq("courier", GF_COURIER)
    .in("delivery_status", ["pendiente", "en_ruta"]).order("api_report_at", { ascending: true, nullsFirst: true }).limit(LIVE_GUIDES_PER_RUN);
  report.live = live?.length ?? 0;
  const orderIds = [...new Set((live ?? []).map((s) => s.order_id).filter(Boolean))] as string[];
  // La nota en la columna `shopify_note` (= raw->>note, 0098): no se trae el JSON crudo de 300 pedidos.
  const notes = new Map<string, string | null>();
  for (let i = 0; i < orderIds.length; i += 100) {
    const { data, error } = await admin.from("orders").select("id,shopify_note").in("id", orderIds.slice(i, i + 100));
    if (error) report.errors.push(`notas: ${error.message}`);
    for (const o of data ?? []) notes.set(o.id as string, (o.shopify_note as string | null) ?? null);
  }
  const tokens = new Map<string, string | null>();
  // Los tokens antes de leer en paralelo: uno por tienda, no uno por guía.
  for (const storeId of new Set((live ?? []).map((s) => s.store_id as string))) {
    tokens.set(storeId, (await loadGfStore(admin, storeId))?.token ?? null);
  }
  let notesStarted = 0;
  // Las filas se leen de a 25 guías y el sello de las que no cambiaron va junto (15-12-2026, lib/gf-read-ahead.ts):
  // eran una lectura y una escritura de `shipments` por guía, en cada pasada.
  const position = new Map((live ?? []).map((s, i) => [s, i] as const));
  const ahead = gfReadAhead(admin, (live ?? []).map((s) => s.guide_code as string | null), (message) => report.errors.push(message));
  await mapBounded(live ?? [], GF_CONCURRENCY, async (s) => {
    if (Date.now() - startedAt > STATES_BUDGET_MS) { report.skipped++; return; }
    const token = tokens.get(s.store_id);
    if (!token || !s.guide_code) return;
    report.refreshed++;
    const current = await gfCourier.getOrder({ apiToken: token }, s.guide_code);
    if (!current.ok) { report.errors.push(`${s.guide_code}: ${current.error.code}`); return; }
    const known = await ahead.rowFor(position.get(s) ?? -1, current.data.tracking_id);
    const applied = await applyGfSnapshot(current.data, admin, known ? { known, deferReadSeal: ahead.seal } : {});
    if (applied.outcome === "applied") report.applied++;
    // Tope por pasada: la primera vez hay ~200 guías vivas con nota y la pasada no debe pasar sus 5 minutos.
    // Se reserva el cupo ANTES de esperar, para que las lecturas en paralelo no lo pasen.
    if (s.order_id && notes.has(s.order_id) && notesStarted < NOTES_PER_RUN) {
      notesStarted++;
      const note = await syncGfNoteFor({ token, orderId: s.order_id, current: current.data, raw: { note: notes.get(s.order_id) } });
      if (note === "sent") report.notes++;
      else if (typeof note === "object") report.errors.push(`${s.guide_code} (nota): ${note.error}`);
    }
  });
  // Lo que quedó juntado de la última tanda, antes de seguir: las guías leídas quedan selladas aunque lo de abajo falle.
  await ahead.flush();
  report.sealed = ahead.sealed();
  // 4. Guías GF de más: solo las de pedidos con una guía de otro courier creada después o ya entregada (pocas), con su
  // propia lectura. Por páginas: la base corta en 1000 filas sin avisar y el 26-12-2026 había 1.411 guías GF vivas.
  const { rows: gfOpen, error: gfOpenError } = await readAllPages<{ store_id: string; guide_code: string; order_id: string | null; created_at: string }>(
    (from, to) => admin.from("shipments").select("store_id,guide_code,order_id,created_at")
      .eq("courier", GF_COURIER).in("delivery_status", ["pendiente", "en_ruta"]).is("returned_at", null).not("guide_code", "is", null)
      .order("id", { ascending: true }).range(from, to));
  if (gfOpenError) report.errors.push(`guías de más: ${gfOpenError.message}`);
  const gfOrderIds = [...new Set(gfOpen.map((g) => g.order_id).filter(Boolean))] as string[];
  const otherOutputs: { order_id: string | null; delivery_status: string; created_at: string }[] = [];
  for (let i = 0; i < gfOrderIds.length; i += 100) {
    const { data: others, error } = await admin.from("shipments").select("order_id,delivery_status,created_at")
      .in("order_id", gfOrderIds.slice(i, i + 100)).not("courier", "in", `(${GF_COURIER},propio)`)
      .in("delivery_status", ["pendiente", "en_ruta", "entregado"]).is("returned_at", null).not("guide_code", "is", null);
    if (error) { report.errors.push(`guías de más: ${error.message}`); continue; }
    otherOutputs.push(...((others ?? []) as typeof otherOutputs));
  }
  const ghostList = gfGhostCandidates(gfOpen, otherOutputs).slice(0, GHOSTS_PER_RUN);
  for (const storeId of new Set(ghostList.map((c) => c.store_id))) {
    if (!tokens.has(storeId)) tokens.set(storeId, (await loadGfStore(admin, storeId))?.token ?? null);
  }
  await mapBounded(ghostList, GF_CONCURRENCY, async (c) => {
    if (Date.now() - startedAt > GHOSTS_BUDGET_MS) { report.ghostsSkipped++; return; }
    const token = tokens.get(c.store_id);
    if (!token) return;
    report.ghosts++;
    const current = await gfCourier.getOrder({ apiToken: token }, c.guide_code);
    if (!current.ok) { report.errors.push(`${c.guide_code} (de más): ${current.error.code}`); return; }
    const ghost = await closeGhostGfGuide(admin, c.orderId, current.data);
    if (ghost.closed) report.ghostsClosed++;
    else if (ghost.error) report.errors.push(`${c.guide_code} (de más): ${ghost.error}`);
  });
  // 5. Ventas cerradas en Leads que GF tiene en «Por llamar»: se confirman (pocas; con su propia lectura).
  const leads = await confirmLeadsSalesInGf(admin);
  report.leadsToConfirm = leads.candidates;
  report.leadsConfirmed = leads.confirmed;
  report.errors.push(...leads.errors);
  return NextResponse.json(report);
}
export async function GET(req: NextRequest) { return run(req); }
export async function POST(req: NextRequest) { return run(req); }
