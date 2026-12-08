// La recarga parcial de «Por llamar», lado servidor (28-11-2026). Las reglas y
// el porqué están en lib/leads-delta.ts. Aquí: qué se lee y en qué orden.
//
// Lee lo mismo que la página (mismo filtro, mismo reparto, mismos mapas), con
// una diferencia: de la cola entera solo trae ocho columnas por lead (la
// versión y lo que alimenta los mapas); las cuarenta y ocho, solo de los que
// cambiaron. Con eso calcula la huella de la cola y los mapas enteros, y manda
// al navegador los leads cambiados, los que salieron y los mapas cuya huella
// cambió. Cualquier lectura que falle → `{ ok: false }` y la cola entera.

import { getAdNames, getWaNumbers } from "@/lib/access";
import { getAdProductMap } from "@/lib/ad-products-access";
import { resolveAgentNames } from "@/lib/agent-names";
import { callbackHolders } from "@/lib/lead-callback";
import { createAdminSupabase } from "@/lib/db";
import { loadOpenerCatalogs, leadCatalogVersion, withProductOpeners } from "@/lib/lead-products-server";
import { leadListRow } from "@/lib/lead-products";
import { routingLabel } from "@/lib/lead-routing";
import { filterRoutedLeads, getLeadRoutingScope } from "@/lib/lead-routing-access";
import { activeClaimHolders } from "@/lib/leads";
import {
  getDistrictCoverageRules,
  getLeadIdsChangedSince,
  getLeadPriorCoverage,
  getLeadQueueSnapshot,
  getLeadShopifyLocations,
  getPorLlamarRowsByIds,
  getPorLlamarVersions,
  type StoreScope,
} from "@/lib/leads-access";
import {
  LEADS_DELTA_MARGIN_MS,
  LEADS_DELTA_MAX_AGE_MS,
  LEADS_DELTA_MAX_ROWS,
  LEADS_SIDE_MAP_NAMES,
  changedMembershipBuckets,
  membershipBucket,
  queueMembership,
  hashValue,
  listaNegraHash,
  queueDigest,
  type LeadsDeltaRequest,
  type LeadsDeltaResult,
  type LeadsHashName,
  type LeadsSideMaps,
} from "@/lib/leads-delta";
import { withListaNegra } from "@/lib/lista-negra";
import { listaNegraMarksAmong } from "@/lib/lista-negra-server";
import { packRows, type PackedRows } from "@/lib/packed-rows";
import { pageLoadTimer } from "@/lib/page-load-log";
import type { LeadRow, ListaNegraRowMark, StoreSummary } from "@/lib/types";

/**
 * Lo que arma los mapas laterales, la lista negra y las reservas a partir de la
 * versión ligera de cada lead (`LEAD_VERSION_SELECT`). Si una ficha cambió
 * durante la lectura sin tocar nada de esto, sus mapas siguen valiendo.
 */
const LEAD_MAP_INPUTS = ["store_id", "phone", "ad_id", "wa_phone_number_id", "claimed_by", "claimed_at", "callback_user_id", "callback_at"] as const;

/** Quién falla primero manda: el motivo viaja como código, nunca el error. */
class DeltaRefused extends Error {
  constructor(readonly reason: "lectura" | "lista_negra" | "tope" | "muchos" | "catalogo" | "columnas" | "huella") {
    super(reason);
  }
}

/**
 * Los cambios de «Por llamar» desde `input.since`, o `{ ok: false, reason }`
 * para que el navegador recargue la cola entera. `scope` ya viene recortado a
 * las tiendas de la persona; `stores` son sus tiendas (para la lista negra).
 */
export async function readLeadsQueueDelta(
  scope: StoreScope,
  stores: ReadonlyArray<Pick<StoreSummary, "id" | "org_id">>,
  input: LeadsDeltaRequest,
  now: () => number = Date.now,
): Promise<LeadsDeltaResult<LeadRow[] | PackedRows>> {
  const first = await readDeltaAttempt(scope, stores, input, now, false);
  if (first.ok || first.reason !== "huella") return first;
  const second = await readDeltaAttempt(scope, stores, input, now, true);
  return { ...second, versionRetried: true };
}

async function readDeltaAttempt(
  scope: StoreScope,
  stores: ReadonlyArray<Pick<StoreSummary, "id" | "org_id">>,
  input: LeadsDeltaRequest,
  now: () => number,
  retry: boolean,
): Promise<LeadsDeltaResult<LeadRow[] | PackedRows>> {
  // Los catálogos que se comparan son solo de tiendas de la vista: la lectura de
  // catálogos usa el cliente de servicio.
  if (Object.keys(input.catalogs).some((id) => !scope.includes(id))) return { ok: false, reason: "alcance" };
  const sinceMs = Date.parse(input.since);
  const startedAt = now();
  if (!Number.isFinite(sinceMs) || startedAt - sinceMs > LEADS_DELTA_MAX_AGE_MS || sinceMs - startedAt > LEADS_DELTA_MARGIN_MS) {
    return { ok: false, reason: "vieja" };
  }
  // La base nueva: la hora de antes de leer. Lo que cambie mientras se lee entra en la próxima.
  const nextSince = new Date(startedAt).toISOString();
  const fromIso = new Date(sinceMs - LEADS_DELTA_MARGIN_MS).toISOString();
  const admin = createAdminSupabase();
  // Una línea por lectura parcial, como `[leads] carga` (28-11-2026): medida en
  // producción tardaba 1,2–5,2 s contra ~2 s de la entera, y sin etapas no se
  // sabía qué esperaba. Solo milisegundos y conteos.
  const load = pageLoadTimer("leads-parcial", { now });
  try {
    const routingRead = getLeadRoutingScope(scope, null, { fresh: retry });
    // Lo que no hace falta para saber QUÉ cambió (conteos, coberturas, redes y
    // el catálogo) empieza ya y se recoge al final: antes la segunda tanda de
    // lecturas lo esperaba entero.
    const sideRead = Promise.all([
      load.timed("cola", getLeadQueueSnapshot(scope, routingRead)),
      load.timed("coberturaAnterior", getLeadPriorCoverage(scope)),
      load.timed("reglas", getDistrictCoverageRules(scope)),
      load.timed("shopify", getLeadShopifyLocations(scope)),
      load.timed("redes", countSocialPending(scope)),
    ]);
    const catalogsRead = load.timed("catalogos", loadOpenerCatalogs(admin, scope));
    // Si algo falla antes de recogerlas, que no queden como rechazos sin dueño.
    sideRead.catch(() => undefined);
    catalogsRead.catch(() => undefined);
    const [versions, changedAny, routing] = await Promise.all([
      load.timed("versiones", getPorLlamarVersions(scope)),
      // Solo durante la reconciliación las bajas se identifican por grupo de ids.
      input.membership ? { versions: new Map<string, string | null>(), over: false }
        : load.timed("cambios", getLeadIdsChangedSince(scope, fromIso, LEADS_DELTA_MAX_ROWS)),
      load.timed("reparto", routingRead),
    ]);
    if (versions.failed) throw new DeltaRefused("lectura");
    if (versions.capped) throw new DeltaRefused("tope");
    if (changedAny.over) throw new DeltaRefused("muchos");

    // La cola visible, como en la página: el reparto decide qué se devuelve.
    const visible = filterRoutedLeads(versions.rows, routing);
    if (!visible.every((r) => typeof r.updated_at === "string" && r.updated_at)) throw new DeltaRefused("columnas");
    const fromMs = sinceMs - LEADS_DELTA_MARGIN_MS;
    const changedIds = new Set<string>();
    const replaced = new Set(input.membership ? changedMembershipBuckets(input.membership, queueMembership(visible)) : []);
    for (const r of visible) {
      if (Date.parse(r.updated_at!) >= fromMs || (replaced.size > 0 && replaced.has(membershipBucket(r.id)))) changedIds.add(r.id);
    }
    const visibleIds = new Set(visible.map((r) => r.id));
    for (const id of changedAny.versions.keys()) if (visibleIds.has(id)) changedIds.add(id);
    if (changedIds.size > LEADS_DELTA_MAX_ROWS) throw new DeltaRefused("muchos");

    const storeOrg = new Map(stores.map((s) => [s.id, s.org_id]));
    const orgIds = [...new Set(stores.filter((s) => scope.includes(s.id)).map((s) => s.org_id))];
    const [wide, marks, catalogs, adNames, waNumbers, adProductMap, agentNames] = await Promise.all([
      load.timed("filas", getPorLlamarRowsByIds(scope, [...changedIds])),
      load.timed("listaNegra", listaNegraMarksAmong(admin, orgIds, visible.map((r) => r.phone))).catch(() => {
        throw new DeltaRefused("lista_negra");
      }),
      // Los catálogos de las tiendas de la vista, leídos UNA vez para comparar y
      // marcar (empezaron al principio).
      catalogsRead,
      load.timed("anuncios", getAdNames(visible.map((r) => r.ad_id))),
      load.timed("numeros", getWaNumbers(visible.map((r) => r.wa_phone_number_id))),
      load.timed("productosAnuncio", getAdProductMap(scope, visible.map((r) => r.ad_id))),
      load.timed("asesoras", resolveAgentNames([...activeClaimHolders(visible), ...callbackHolders(visible)])),
    ]);

    // Un catálogo distinto cambiaría el producto de leads que no cambiaron: la cola entera.
    const catalogVersions: Record<string, string> = {};
    for (const [storeId, catalogue] of catalogs) catalogVersions[storeId] = leadCatalogVersion(catalogue);
    for (const [storeId, version] of Object.entries(input.catalogs)) {
      if (catalogVersions[storeId] !== version) throw new DeltaRefused("catalogo");
    }

    // Solo los que siguen en la cola visible; los que salieron mientras se leía, fuera.
    const wideVisible = wide.filter((r) => visibleIds.has(r.id));
    if (!wideVisible.every((r) => typeof r.updated_at === "string" && r.updated_at)) throw new DeltaRefused("columnas");
    // Los mapas se armaron con las versiones ligeras. Si la ficha cambió durante
    // la segunda lectura, no combinar dos versiones en la ficha.
    //
    // PERO SOLO SI CAMBIÓ ALGO DE LO QUE ARMA LOS MAPAS (07-12-2026). En horario
    // de atención un lead con conversación activa cambia cada pocos segundos (un
    // mensaje mueve `last_interaction_at`), y descartar la recarga por eso hacía
    // que 4 de cada 10 se leyeran dos veces y 1 de cada 4 acabara en la cola
    // entera (07-12, de 08:00 a 11:00 de Lima). Si lo que cambió no toca teléfono,
    // anuncio, número de WhatsApp, reserva ni tienda, los mapas siguen valiendo:
    // la ficha nueva entra con SU versión, y la huella se calcula con ella. El
    // reparto no depende de la ficha (solo de `blockedIds`). Una ficha que salió
    // de la cola, o que cambió algo de eso, sigue pidiendo el reintento.
    const wideById = new Map(wideVisible.map((r) => [r.id, r]));
    let refreshedVersions = 0;
    let mixed = false;
    const settled = visible.map((r) => {
      if (!changedIds.has(r.id)) return r;
      const fresh = wideById.get(r.id);
      if (!fresh) {
        mixed = true;
        return r;
      }
      if (fresh.updated_at === r.updated_at) return r;
      if (LEAD_MAP_INPUTS.some((field) => (fresh[field] ?? null) !== (r[field] ?? null))) {
        mixed = true;
        return r;
      }
      refreshedVersions += 1;
      return { ...r, updated_at: fresh.updated_at };
    });
    if (mixed) {
      // Recoger la primera tanda antes de repetirla con versiones, reparto y conteos frescos.
      await sideRead;
      throw new DeltaRefused("huella");
    }
    // Como la página (08-12-2026): cada señal de producto como viaja en la lista.
    const decorated = (withListaNegra(
      await load.timed("productos", withProductOpeners(admin, wideVisible, { catalogs })),
      marks,
      storeOrg,
      (l) => l.phone,
    ) as LeadRow[]).map(leadListRow);

    const removed: Array<[string, string | null]> = [];
    for (const [id, version] of changedAny.versions) if (!visibleIds.has(id)) removed.push([id, version]);
    const digest = queueDigest(settled);

    // La lista negra de toda la cola visible, por lead, como la marca la página.
    const listaNegra: Record<string, ListaNegraRowMark> = {};
    for (const r of withListaNegra(settled, marks, storeOrg, (l) => l.phone)) {
      if (r.lista_negra) listaNegra[r.id] = r.lista_negra as ListaNegraRowMark;
    }

    const [snapshot, priorCoverage, coverageRules, shopifyLocations, socialPending] = await sideRead;
    const maps: LeadsSideMaps = {
      adNames,
      waNumbers,
      adDeclarations: Object.fromEntries(adProductMap),
      agentNames,
      priorCoverage,
      shopifyLocations,
      coverageRules,
    };
    const hashes = {} as Record<LeadsHashName, string>;
    const changedMaps: Partial<LeadsSideMaps> = {};
    for (const name of LEADS_SIDE_MAP_NAMES) {
      hashes[name] = hashValue(maps[name] ?? null);
      if (hashes[name] !== input.hashes[name]) changedMaps[name] = maps[name];
    }
    hashes.listaNegra = listaNegraHash(listaNegra);
    load.done({ filas: visible.length, cambiados: decorated.length, quitados: removed.length, tramosReemplazados: replaced.size, versionesAlDia: refreshedVersions });

    return {
      ok: true,
      since: nextSince,
      digest,
      rows: packRows(decorated),
      removed,
      ...(input.membership ? { replacedBuckets: [...replaced] } : {}),
      snapshot: { counts: { ...snapshot.counts }, signature: snapshot.signature },
      routingLabel: routing.enabled ? routingLabel(routing.blocks) : null,
      socialPending,
      routed: routing.enabled,
      maps: changedMaps,
      ...(hashes.listaNegra !== input.hashes.listaNegra ? { listaNegra } : {}),
      hashes,
      catalogs: catalogVersions,
    };
  } catch (error) {
    const reason = error instanceof DeltaRefused ? error.reason : "lectura";
    // El motivo como conteo (`entera_catalogo: 1`…): la línea lleva solo números.
    const outcome = reason === "huella" && !retry ? "reintentarVersion" : `entera_${reason}`;
    load.done({ [outcome]: 1 });
    return { ok: false, reason };
  }
}

/** Leads → Redes: lo mismo que cuenta la página. Sin la 0354 todavía, 0. */
async function countSocialPending(scope: StoreScope): Promise<number> {
  const { count } = await createAdminSupabase().from("social_threads")
    .select("id", { count: "exact", head: true }).in("store_id", scope).eq("status", "abierto").eq("last_direction", "in");
  return count ?? 0;
}
