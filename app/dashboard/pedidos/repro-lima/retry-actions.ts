"use server";

// La bandeja «Reintentos Aliclik» de Repro Lima (MOM §9.5, entrega 2,
// 03-11-2026): «Aprobar» crea la guía de Aliclik del reintento con el
// transporte que toca, y «A Repro Lima» saca el pedido de la cadena con un
// motivo. Las abren las asesoras y Despacho (`repro_lima.retries`); crear la
// guía pide además `aliclik.create_guide`, como el panel de la ficha.
//
// La cadena se vuelve a calcular aquí, con los hechos de ahora: lo que mostró
// la pantalla es una intención, no un hecho (el paquete pudo no haber vuelto,
// o alguien pudo acordar otra cosa entre la carga y el clic). La guía sale por
// el mismo camino que el botón de la ficha (`createAliclikGuideFor`), con todas
// sus compuertas: el monto, el pin, el historial, la salida adicional en Lima.

import { revalidatePath } from "next/cache";
import { revalidateReproLima } from "@/lib/just-saved-server";
import { redirect } from "next/navigation";
import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getMasterPermissions } from "@/lib/permissions-access";
import { approveLimaRetry, RETRY_TRANSPORT_LABEL } from "@/lib/lima-retry-approve";
import { retryApproveNoLocation } from "@/lib/lima-retry-auto";
import { locateRetryOrder, retryAgentReadForStore, retryGeocodeKeyForStore, retryKapsoReader, type RetryCoordinate } from "@/lib/lima-retry-location";
import { env } from "@/lib/env";
import { loadReproFacts, retryChainOf } from "@/lib/repro-lima-access";
import { CHAIN_EVENT_KINDS, GF_INCIDENT_CUTOFF_LABEL, chainNextIsAliclik, isChainAlternative, pickRetryOption, type ChainNext } from "@/lib/lima-retry-chain";
import { limaTodayKey } from "@/lib/shipments";
import { AGENT_LOCATION_CLASS_INLINE } from "@/lib/agent-location";
import { loadAgentLocationSuggestions } from "@/lib/agent-location-access";
import { saveOrderCoordinate } from "@/lib/order-coordinate-save";
import { recomputeOrderMasterSafe } from "@/lib/order-master";
import type { OrderMasterRow } from "@/lib/types";
import { requestAgentLocation } from "@/lib/agent-location-requests-server";
import { agentLocationMapsUrl } from "@/lib/agent-location";
import type { RetryLocationStatus } from "@/lib/retry-location-status";

/** La bandeja y el Master: los dos enseñan el pedido que se acaba de aprobar, mover o corregir. */
async function revalidateTray(): Promise<void> {
  await revalidateReproLima();
  revalidatePath("/dashboard/pedidos");
}

export interface RetryActionState {
  error?: string;
  notice?: string;
  /** El pedido salió de la bandeja (guía creada, o pasó a Repro Lima). */
  done?: boolean;
}

const TRANSPORT_LABEL = RETRY_TRANSPORT_LABEL;

/**
 * Quién pide, con sesión; sin el permiso, el motivo. `createGuide`: el courier
 * de la guía que se crearía. AUTOECOM → GF Courier (08-12-2026) pide el permiso
 * de GF, como el botón de la Mesa de ruta.
 */
async function gate(createGuide: ChainNext | null): Promise<{ userId: string } | { error: string }> {
  const perms = await getMasterPermissions();
  if (!perms.can("repro_lima.retries") && !perms.can("repro_lima.manage")) {
    return { error: "Tu rol no permite los reintentos de Aliclik en Lima." };
  }
  if (createGuide === "gf_courier" && !perms.can("gf_courier.create_guide")) {
    return { error: "Tu rol no permite crear guías de GF Courier." };
  }
  if (createGuide && createGuide !== "gf_courier" && !perms.can("aliclik.create_guide")) {
    return { error: "Tu rol no permite crear guías de Aliclik." };
  }
  const sb = await createServerSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) redirect("/login");
  return { userId: user.id };
}

/** El pedido por RLS (un pedido de otra tienda no aparece) y su cadena de ahora. */
async function readChain(orderId: string) {
  const sb = await createServerSupabase();
  const { data } = await sb.from("order_master").select("*").eq("order_id", orderId).maybeSingle();
  if (!data) return { error: "Sin acceso a este pedido." } as const;
  const row = data as unknown as OrderMasterRow;
  const admin = createAdminSupabase();
  const facts = (await loadReproFacts(admin, [orderId])).get(orderId);
  if (!facts) return { error: "No se pudo leer el pedido." } as const;
  const open = facts.open && facts.open.episode_key === facts.episode.key ? facts.open : null;
  // Con la hora: el reintento de GF Courier se aprueba el mismo día desde las 19:30 (MOM §9.5).
  return { row, admin, facts, chain: retryChainOf(facts, open, limaTodayKey(), new Date()) } as const;
}

/**
 * «Aprobar»: crea ahora la guía de Aliclik del reintento. Si ya pasó el corte
 * de Aliclik (2:00 p. m.), Aliclik la recoge al día siguiente: la fecha la
 * decide Aliclik, como en la ficha.
 *
 * La cotización, el transporte y la creación son los de la pasada automática
 * (`approveLimaRetry`, lib/lima-retry-approve.ts); aquí quedan el permiso, la
 * RLS y los mensajes de la bandeja.
 *
 * Sin coordenada en el pedido (owner, 08-11-2026): la que la clienta ya mandó
 * por WhatsApp (su conversación de Chatby, sin mandarle nada) y, si no, la de
 * su dirección en Google, solo el edificio, si el interruptor de
 * Automatizaciones está encendido y la medición de Lima cumple B («mismo
 * candado»), como la pasada (`locateRetryOrder`). Si no, dice por qué y no
 * cotiza. Con «Usar la ubicación del agente» en Activo (0377), antes de Google
 * el domicilio que localizó el agente de IA a 300 m o menos.
 *
 * AUTOECOM → GF Courier (08-12-2026): si AUTOECOM abrió la cadena, crea la guía
 * de GF Courier por el camino del botón de la Mesa de ruta (`createGfGuideFor`),
 * con el permiso de GF y sin buscar la coordenada.
 *
 * DOS OPCIONES (owner, 26-12-2026): en esa misma fila la persona puede elegir
 * ALIDRIVER. `choice` es el courier del botón que pulsó; si la fila ya no lo
 * ofrece, no se crea nada con otro.
 */
export async function approveAliclikRetry(orderId: string, choice?: ChainNext): Promise<RetryActionState> {
  const allowed = await gate(null);
  if ("error" in allowed) return { error: allowed.error };
  const read = await readChain(orderId);
  if ("error" in read) return { error: read.error };
  const { row, admin, facts, chain: offered } = read;
  if (!offered || facts.retryChain.state !== "siguiente") {
    return { error: "Este pedido ya no está en la cadena (se entregó, se acordó otra cosa en Repro Lima o venció). Recarga la lista.", done: true };
  }
  const chain = pickRetryOption(offered, choice);
  if (!chain) return { error: "Este pedido ya no ofrece ese courier: su reintento cambió. Recarga la lista.", done: true };
  // El permiso de crear es el del courier que toca: Aliclik o GF Courier.
  const who = await gate(chain.next);
  if ("error" in who) return { error: who.error };
  // Aliclik todavía tiene abierta la guía que falló: no se crea otra encima (06-12-2026).
  if (chain.aliclikOpen) {
    return { error: "Aliclik todavía no cierra la guía que falló y no deja crear otra encima. El reintento se aprueba cuando la cierre; si no puede esperar, pásalo «A Repro Lima» y reprográmalo con otro courier." };
  }
  // Otro día que el intento que falló; no espera la devolución (owner, 03-11-2026).
  if (!chain.ready) {
    return {
      error: chain.carrier === "gf_courier"
        ? `GF Courier lo reportó hoy: el reintento se aprueba desde las ${GF_INCIDENT_CUTOFF_LABEL}.`
        : "El intento falló hoy: el reintento sale otro día. Apruébalo desde mañana.",
    };
  }

  // GF Courier no exige la coordenada (08-12-2026): solo Aliclik la busca.
  let coordinate: RetryCoordinate | null = null;
  if (chainNextIsAliclik(chain.next)) {
    const chatbyApiKey = env.chatbyApiKey();
    const where = await locateRetryOrder(admin, row, await retryGeocodeKeyForStore(admin, row.store_id), {
      chatby: chatbyApiKey ? { apiKey: chatbyApiKey } : null,
      // La que mandó por WhatsApp en Kapso (08-12-2026), como la pasada.
      kapso: retryKapsoReader(admin),
      // Y el domicilio que localizó el agente a 300 m o menos, con su interruptor en Activo (0377).
      agent: await retryAgentReadForStore(admin, row.store_id),
    });
    if ("miss" in where.located) return { error: retryApproveNoLocation(where.located.miss) };
    coordinate = where.located.coordinate;
  }
  const result = await approveLimaRetry({
    admin, row, chain, raw: { ...facts.retryChain, next: chain.next }, actor: { userId: who.userId }, ...(coordinate ? { coordinate } : {}),
  });
  const { transport } = result;
  switch (result.outcome) {
    case "sin_transporte":
      // La otra opción de la fila no la saca de la bandeja: le queda GF Courier (26-12-2026).
      if (isChainAlternative(chain)) return { error: `Aliclik no ofrece ${transport} para esta dirección. Puedes aprobarlo con GF Courier.` };
      // Decisión del owner (03-11-2026): el núcleo ya dejó el hecho; el pedido pasa a Repro Lima.
      await revalidateTray();
      return {
        error: chain.next === "gf_courier"
          ? "GF Courier no cubre esta dirección. El pedido pasa a Repro Lima."
          : `Aliclik no ofrece ${transport} para esta dirección. El pedido pasa a Repro Lima.`,
        done: true,
      };
    case "no_seleccionable":
      return { error: result.reason ?? `${transport} no se puede agendar ahora. Vuelve a aprobar más tarde.` };
    case "creada":
      await revalidateTray();
      return {
        notice: `Guía con ${transport} creada${result.guide ? `: ${result.guide}` : ""}.${result.coordinateNote ? ` ${result.coordinateNote}` : ""}${result.note ? ` ${result.note}` : ""}`,
        done: true,
      };
    case "simulada":
      // Sin `dry` no ocurre; si ocurriera, nada se creó.
      return { error: "No se creó la guía. Vuelve a aprobar." };
    default:
      if (result.stage !== "creacion") return { error: result.error };
      return { error: `${result.error}${result.locked ? "" : " Si hace falta un motivo o una excepción, créala desde la ficha del pedido."}` };
  }
}

/** «A Repro Lima»: lo saca de la cadena, con motivo. La tienda lo atiende como siempre. */
/**
 * «Usar esta ubicación» (owner, 06-12-2026; MOM §9.5 y §42.11): guarda en el
 * pedido el punto que propuso el agente de IA, donde lo deja «Corregir
 * ubicación». El punto NO llega del navegador: se vuelve a leer la última nota
 * de ubicación del pedido, y solo vale una clase que se ofrece. No crea la
 * guía: después se aprueba como cualquier otro (o lo toma la pasada).
 */
export async function applyAgentLocation(orderId: string): Promise<RetryActionState> {
  const who = await gate(null);
  if ("error" in who) return { error: who.error };
  const read = await readChain(orderId);
  if ("error" in read) return { error: read.error };
  const { row, admin } = read;
  if (row.latitude != null && row.longitude != null) {
    return { error: "Este pedido ya tiene ubicación. Recarga la lista.", done: true };
  }
  let suggestion;
  try {
    suggestion = (await loadAgentLocationSuggestions(admin, [orderId])).get(orderId) ?? null;
  } catch {
    return { error: "No se pudo leer la ubicación que propuso el agente. Intenta de nuevo." };
  }
  if (!suggestion) {
    return { error: "El agente ya no propone una ubicación utilizable para este pedido. Recarga la lista.", done: true };
  }
  const saveError = await saveOrderCoordinate(admin, { orderId, storeId: row.store_id, userId: who.userId, lat: suggestion.lat, lng: suggestion.lng });
  if (saveError) return { error: saveError };
  const label = AGENT_LOCATION_CLASS_INLINE[suggestion.clase];
  await admin.from("order_events").insert({
    store_id: row.store_id,
    order_id: orderId,
    kind: "comment",
    occurred_at: new Date().toISOString(),
    actor: who.userId,
    source: "manual",
    comment_type: "ubicacion",
    note: `Ubicación tomada de la que propuso el agente de IA (${label}), aceptada en Reintentos Aliclik. coordenadas: ${suggestion.lat}, ${suggestion.lng}`,
    payload: { agent_location: { clase: suggestion.clase, at: suggestion.at } },
  });
  await recomputeOrderMasterSafe(admin, [orderId]);
  await revalidateTray();
  return { notice: "Ubicación guardada. Ya se puede aprobar el reintento.", done: true };
}

export interface RetryLocateResult extends RetryActionState {
  /** Lo que encontró «Pedir GPS» (o que se le pidió a Grok), para la chapa junto a «Aprobar». */
  status?: RetryLocationStatus;
  /** El punto encontrado en Google Maps, para mirarlo. */
  mapsUrl?: string;
}

const LOCATED_TEXT: Record<"chatby" | "kapso" | "google" | "agente", string> = {
  chatby: "la ubicación que mandó la clienta por WhatsApp",
  kapso: "la ubicación que mandó la clienta por WhatsApp (Kapso)",
  google: "el edificio de su dirección en Google",
  agente: "el domicilio que localizó el agente de IA",
};

/**
 * «Pedir GPS» (owner, 09-12-2026: «un boton que diga pedir GPS y se vaya a
 * buscar en los chats y en grok»): la misma búsqueda que «Aprobar»
 * (`locateRetryOrder`: el pedido, el pin de WhatsApp en Chatby y Kapso, el
 * domicilio del agente en Activo y Google con su candado), sin cotizar ni
 * crear nada y sin guardar el punto en el pedido. Si no hay GPS, se lo pide al
 * agente (`agent_location_requests`, una vez cada 3 días): lo toma la rutina
 * de Grok y, con «Pedirle la ubicación a Grok», Kapta por la API.
 */
export async function findRetryLocation(orderId: string): Promise<RetryLocateResult> {
  const who = await gate(null);
  if ("error" in who) return { error: who.error };
  const read = await readChain(orderId);
  if ("error" in read) return { error: read.error };
  const { row, admin, chain } = read;
  if (!chain) return { error: "Este pedido ya no está en la cadena. Recarga la lista.", done: true };
  if (!chainNextIsAliclik(chain.next) && !chain.alternative) return { notice: "GF Courier no pide el GPS: se aprueba sin él." };
  const chatbyApiKey = env.chatbyApiKey();
  const where = await locateRetryOrder(admin, row, await retryGeocodeKeyForStore(admin, row.store_id), {
    chatby: chatbyApiKey ? { apiKey: chatbyApiKey } : null,
    kapso: retryKapsoReader(admin),
    agent: await retryAgentReadForStore(admin, row.store_id),
  });
  if (!("miss" in where.located)) {
    const coordinate = where.located.coordinate;
    if (!coordinate) return { notice: "El pedido ya tiene su GPS: se puede aprobar.", status: { kind: "pedido" } };
    const [lat, lng] = coordinate.value.split(",").map((part) => Number(part.trim()));
    return {
      notice: `Tiene GPS: ${LOCATED_TEXT[coordinate.source]}. «Aprobar» cotiza con él.`,
      status: { kind: "encontrado", source: coordinate.source },
      ...(Number.isFinite(lat) && Number.isFinite(lng) ? { mapsUrl: agentLocationMapsUrl(lat!, lng!) } : {}),
    };
  }
  // Sin GPS: si el agente ya propone uno, lo mira una persona; si no, se le pide.
  let suggestion = null;
  try {
    suggestion = (await loadAgentLocationSuggestions(admin, [orderId])).get(orderId) ?? null;
  } catch {
    suggestion = null;
  }
  if (suggestion) {
    return {
      notice: "No está en el pedido, en los chats ni en Google, pero el agente ya propone una ubicación: mírala en Maps y pulsa «Usar esta ubicación».",
      status: { kind: "sugerencia" },
    };
  }
  const asked = await requestAgentLocation(admin, {
    orgId: await orgOf(admin, row.store_id),
    storeId: row.store_id,
    orderId,
    orderName: row.order_name ?? null,
    today: limaTodayKey(),
  });
  const searched = where.located.miss === "error" ? "No se pudo consultar Google, y no está en el pedido ni en los chats." : "No está en el pedido, en los chats de WhatsApp ni en Google.";
  if (typeof asked === "object") return { error: `${searched} Y no se pudo pedir a Grok: ${asked.error}` };
  return {
    notice: asked === "pedida"
      ? `${searched} Se le pidió a Grok: su propuesta aparece aquí cuando la deje.`
      : `${searched} Ya se le pidió a Grok en estos días: su propuesta aparece aquí cuando la deje.`,
    status: { kind: "pedida", at: new Date().toISOString() },
  };
}

/** La organización de la tienda, para la cola del agente. */
async function orgOf(admin: ReturnType<typeof createAdminSupabase>, storeId: string): Promise<string> {
  const { data } = await admin.from("stores").select("org_id").eq("id", storeId).maybeSingle();
  return (data as { org_id?: string } | null)?.org_id ?? "";
}

export async function dismissAliclikRetry(orderId: string, reason: string): Promise<RetryActionState> {
  const why = reason.trim();
  if (why.length < 3) return { error: "Escribe por qué pasa a Repro Lima." };
  if (why.length > 500) return { error: "El motivo es demasiado largo (máx. 500)." };
  const who = await gate(null);
  if ("error" in who) return { error: who.error };
  const read = await readChain(orderId);
  if ("error" in read) return { error: read.error };
  const { row, admin, chain } = read;
  if (!chain) return { notice: "Este pedido ya no estaba en la cadena.", done: true };
  await admin.from("order_events").insert({
    store_id: row.store_id,
    order_id: row.order_id,
    kind: CHAIN_EVENT_KINDS.dismissed,
    occurred_at: new Date().toISOString(),
    actor: who.userId,
    source: "manual",
    reason: why,
    payload: { attempt: chain.attempt, of: chain.of, transport: TRANSPORT_LABEL[chain.next], why: "manual" },
  });
  await revalidateTray();
  return { notice: "Pasó a Repro Lima: la tienda lo atiende como siempre.", done: true };
}
