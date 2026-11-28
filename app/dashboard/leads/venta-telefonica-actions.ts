"use server";

// Registrar la venta de alguien que NO está en la cola.
//
// EL CASO. A veces el cliente no llegó por WhatsApp: llamó, escribió por otro
// lado, o alguien lo trajo. La venta existe y hoy no se le cuenta a nadie —
// medido: de 1.226 pedidos `venta_manual` en 90 días, 30 no tienen lead con ese
// teléfono, así que su asesor no aparece en Productividad.
//
// POR QUÉ ESTO CREA UN LEAD Y NO UN PEDIDO SUELTO. La acreditación al asesor
// vive en `lead_calls`, cuya columna `lead_id` es NOT NULL. Sin lead no hay a
// quién acreditarle la venta, que es exactamente lo que se venía a arreglar. Y
// creado el lead, el resto del camino es el que ya existe: `generateOrder`, con
// sus validaciones, su etiqueta y su confirmación por WhatsApp. Un formulario
// paralelo garantizaría que dentro de tres meses uno valide el distrito y el
// otro no.

import { createAdminSupabase, createServerSupabase } from "@/lib/db";
import { getAccessibleStores } from "@/lib/access";
import { normalizePhone } from "@/lib/phone";
import { getPedidosRecientesPorTelefono } from "@/lib/leads-access";
import { avisoDuplicado, type AvisoDuplicado } from "@/lib/pedido-duplicado";
import { takeLeadManually, type ReassignOffer } from "./manual-take-actions";
import {
  VENTANA_CANDIDATOS_MS,
  ordenarCandidatos,
  type CandidatoSinNumero,
} from "@/lib/lead-sin-numero";

export interface ClienteParaVenta {
  ok: boolean;
  error?: string;
  leadId?: string;
  /** ¿El lead ya existía en la cola, o se acaba de crear? */
  existia?: boolean;
  nombre?: string | null;
  aviso?: AvisoDuplicado | null;
  /** Conversaciones abiertas sin teléfono, cuando el número tecleado no existe.
   *  Vacío cuando el cliente sí apareció: ahí no hay nada que desambiguar. */
  candidatos?: CandidatoSinNumero[];
  takeError?: string;
  manualTakeRequired?: boolean;
  /** 0359: otra asesora tiene la cita y quien mira puede reasignarla. */
  reassign?: ReassignOffer;
}

/**
 * Qué sabemos de este teléfono antes de abrirle un pedido.
 *
 * No escribe nada: solo mira. Es la pantalla previa al formulario, para que el
 * aviso de duplicado salga ANTES de que alguien llene diez campos.
 */
export async function consultarClientePorTelefono(
  storeId: string,
  phone: string,
  nombre?: string | null,
): Promise<ClienteParaVenta> {
  const stores = await getAccessibleStores();
  if (!stores.some((s) => s.id === storeId)) return { ok: false, error: "Tienda inválida o sin acceso." };

  const tel = normalizePhone(phone);
  if (!tel) return { ok: false, error: "Escribe un celular válido." };

  const sb = await createServerSupabase();
  const { data: lead } = await sb
    .from("leads")
    .select("id,name,status")
    .eq("store_id", storeId)
    .eq("phone", tel)
    .maybeSingle();

  const previos = await getPedidosRecientesPorTelefono(storeId, tel);
  // Todavía no se sabe qué va a pedir, así que el aviso se calcula sin
  // productos: sirve para «ya tiene un pedido abierto» y «ya le entregamos».
  // El de MISMOS productos vuelve a calcularse al confirmar, cuando ya hay
  // líneas — es el momento en que la comparación puede ser cierta.
  const aviso = avisoDuplicado(previos, [], new Date().toISOString());

  const l = lead as { id: string; name: string | null } | null;

  // SI NO APARECIÓ NADIE, puede que el cliente SÍ esté en la cola sin número.
  // Desde agosto de 2026 hay quien escribe con nombre de usuario de WhatsApp y
  // Meta no entrega su teléfono, así que su lead nace con `phone` vacío y esta
  // búsqueda —que va por `(store_id, phone)`— no lo encuentra jamás. Crear otro
  // lead parte al cliente en dos y le quita la venta al anuncio que lo trajo
  // (ver lib/lead-sin-numero.ts). Antes de dejar que eso pase, se le enseñan a
  // la asesora las conversaciones abiertas sin número para que reconozca la suya.
  const candidatos = l ? [] : await conversacionesSinNumero(storeId, nombre);
  const access = l ? await takeLeadManually(l.id, "venta_telefonica", true) : null;

  return {
    ok: true,
    leadId: l?.id,
    existia: !!l,
    nombre: l?.name ?? null,
    aviso,
    candidatos,
    takeError: access?.error,
    manualTakeRequired: access?.manualException,
    ...(access?.reassign ? { reassign: access.reassign } : {}),
  };
}

/**
 * Conversaciones recientes de esa tienda cuyo lead no tiene teléfono.
 *
 * NO FILTRA POR NOMBRE, ordena por él: el nombre es opcional en el formulario y
 * muchas fichas llegan con el apodo de WhatsApp («andreita😘») en vez del nombre
 * real, así que descartar por no coincidir escondería justo al cliente que se
 * busca. Medido sobre 7 días de Kenku en ventanas de dos horas salen 3 de media
 * y 16 en el peor caso, así que la lista corta cabe en pantalla.
 */
async function conversacionesSinNumero(
  storeId: string,
  nombre?: string | null,
): Promise<CandidatoSinNumero[]> {
  const sb = await createServerSupabase();
  const desde = new Date(Date.now() - VENTANA_CANDIDATOS_MS).toISOString();
  const { data } = await sb
    .from("leads")
    .select("id,name,username,ad_headline,last_interaction_at")
    .eq("store_id", storeId)
    .is("phone", null)
    .gte("last_interaction_at", desde)
    .order("last_interaction_at", { ascending: false })
    .limit(40);
  const filas = (data ?? []) as {
    id: string;
    name: string | null;
    username: string | null;
    ad_headline: string | null;
    last_interaction_at: string | null;
  }[];
  return ordenarCandidatos(
    filas.map((f) => ({
      id: f.id,
      name: f.name,
      username: f.username,
      adHeadline: f.ad_headline,
      lastInteractionAt: f.last_interaction_at,
    })),
    nombre,
  );
}

/**
 * Abre el cliente para venderle: devuelve su lead, creándolo si no existe.
 *
 * Empareja por `(store_id, phone)`, que es el índice único de `leads`. Buscar
 * primero no es cortesía: insertar a ciegas lo rechazaría la base y el asesor
 * vería un error de índice después de llenar el formulario.
 */
export async function abrirClienteParaVenta(input: {
  storeId: string;
  phone: string;
  nombre?: string | null;
}): Promise<ClienteParaVenta> {
  const previo = await consultarClientePorTelefono(input.storeId, input.phone);
  if (!previo.ok) return previo;
  if (previo.leadId) {
    const taken = await takeLeadManually(previo.leadId, "venta_telefonica");
    return taken.error
      ? { ...previo, ok: false, error: taken.error, takeError: undefined, reassign: taken.reassign }
      : { ...previo, takeError: undefined, reassign: undefined };
  }

  const tel = normalizePhone(input.phone)!;
  const admin = createAdminSupabase();
  const nowIso = new Date().toISOString();
  const { data, error } = await admin
    .from("leads")
    .insert({
      store_id: input.storeId,
      phone: tel,
      name: input.nombre?.trim() || null,
      status: "nuevo",
      category: "open",
      needs_attention: false,
      // Fuente PROPIA y no null. Null significa «orgánico» en el reparto por
      // fuente, y meter ahí las ventas telefónicas ensuciaría esa métrica sin
      // que nadie lo note. `manual` dice lo que es: alguien lo registró a mano.
      source: "manual",
      first_seen_at: nowIso,
      last_interaction_at: nowIso,
    })
    .select("id")
    .single();
  // Carrera: dos asesores con el mismo cliente a la vez. El índice único evita
  // el duplicado; acá se recupera el que ganó en vez de devolver un error que
  // no le dice nada a quien está con el cliente al teléfono.
  if (error) {
    const { data: existente } = await admin
      .from("leads")
      .select("id,name")
      .eq("store_id", input.storeId)
      .eq("phone", tel)
      .maybeSingle();
    const e = existente as { id: string; name: string | null } | null;
    if (!e) return { ok: false, error: error.message };
    const taken = await takeLeadManually(e.id, "venta_telefonica");
    return taken.error ? { ...previo, ok: false, error: taken.error } : { ...previo, leadId: e.id, existia: true, nombre: e.name };
  }

  const id = (data as { id: string }).id;
  const taken = await takeLeadManually(id, "venta_telefonica");
  return taken.error ? { ...previo, ok: false, error: taken.error } : { ...previo, leadId: id, existia: false };
}
