// Pedido de Kapta → cuerpo de POST /v1/orders de GF Courier (COD_LIMA). Función pura: la lectura de la base vive en
// lib/gf-courier-guide.ts. Nunca envía datos inventados: si falta algo obligatorio, devuelve el motivo para mostrarlo.
//
// - Nombre: Kapta guarda un solo `customer_name`; se separa en primera palabra / resto (GF exige ambos).
// - Destino: Kapta no guarda ubigeo. Se manda el ubigeo del territorio de WooCommerce si vino; si no, el distrito en
//   texto (GF lo resuelve con alias y responde DISTRICT_NOT_COVERED con la lista válida si no lo cubre).
// - Precios: el total del pedido se reparte en CÉNTIMOS exactos entre las líneas, en proporción a precio × cantidad.
//   Si el importe de una línea no se divide entre sus unidades, se envía el mismo SKU en dos líneas que difieren en
//   S/ 0.01 (GF las agrupa). Así GF cobra exactamente el total, sin el redondeo a soles enteros de Aliclik.
// - Cobro: amount_to_collect = total − adelantos validados. Pagado en el checkout web (`isWebPrepaid`): 0 por cobrar
//   (17-11-2026, #KP206871: la guía salió con S/ 134.10 a cobrar y el motorizado no podía reportar «Sin cobro»).
import type { GfOrderInput } from "@/lib/gf-courier";
import { normalizeCoverageLabel, resolveLimaDistrict } from "@/lib/order-coverage";

export interface GfOrderSource {
  externalId: string;
  customerName: string | null;
  customerPhone: string | null;
  district: string | null;
  ubigeo?: string | null;
  address: string | null;
  reference?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  orderTotal: number | null;
  advancePaid: number;
  /** Pagado en el checkout web: GF no cobra nada en la puerta. */
  webPrepaid?: boolean;
  scheduledFor?: string | null;
  observations?: string | null;
  /** Coordinado por una persona (guía a mano, «Programar envío» o acuerdo de Repro Lima): GF lo marca «Confirmado». */
  confirmed?: boolean;
  lines: { sku: string | null; title?: string | null; quantity: number; price: number }[];
}
export type GfOrderBuild = { ok: true; input: GfOrderInput } | { ok: false; reason: string };

const cents = (soles: number) => Math.round((soles + Number.EPSILON) * 100);
const soles = (c: number) => c / 100;
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/gu, " ").trim() : "");

/**
 * El distrito en texto que se le manda a GF (owner, 09-12-2026, #AUR901126: «No reconocemos "Villa María" como
 * distrito de Lima o Callao»). Kapta ya lo había reconocido como Villa María del Triunfo —por eso sugería GF—, pero
 * mandaba lo que escribió la clienta, y GF no tiene todas las grafías de Kapta («Villa María», «Molina», «Agustino»,
 * «Huachipa», «Santa Beatriz», «S J L»…). Si es una grafía que Kapta reconoce (`resolveLimaDistrict`), va el nombre
 * oficial; un nombre oficial, o uno que Kapta no conoce, va como vino y GF lo resuelve con lo suyo (zona dentro del
 * distrito, errores de escritura, la dirección). «Lima» a secas no se toca: para GF no es un distrito y busca el
 * distrito real en la dirección; lo que Kapta lleva al Cercado («Cercado», «Santa Beatriz») va como «Cercado de Lima».
 */
export function gfDistrictText(raw: string | null | undefined): string {
  const text = clean(raw);
  const known = text ? resolveLimaDistrict(text) : null;
  if (!known || known === normalizeCoverageLabel(text)) return text;
  return known === "lima" ? "Cercado de Lima" : known;
}

// GF acepta el pedido solo con el nombre (16-11-2026): sin apellido, se envía solo first_name.
export function splitName(full: string | null): { first_name: string; last_name?: string } | null {
  const parts = clean(full).split(" ").filter(Boolean);
  if (!parts.length) return null;
  if (parts.length === 1) return { first_name: parts[0]!.slice(0, 70) };
  return { first_name: parts[0]!.slice(0, 70), last_name: parts.slice(1).join(" ").slice(0, 70) };
}

/** Reparte `totalCents` entre las líneas y devuelve ítems de GF que suman exactamente ese total. */
export function allocateLines(lines: GfOrderSource["lines"], totalCents: number): GfOrderInput["items"] | null {
  if (!lines.length || totalCents <= 0 || lines.some((l) => !Number.isInteger(l.quantity) || l.quantity <= 0)) return null;
  const subtotal = lines.reduce((s, l) => s + cents(l.price) * l.quantity, 0);
  const units = lines.reduce((s, l) => s + l.quantity, 0);
  const amounts = lines.map((l) => Math.floor((totalCents * (subtotal > 0 ? cents(l.price) * l.quantity : l.quantity)) / (subtotal > 0 ? subtotal : units)));
  amounts[amounts.length - 1]! += totalCents - amounts.reduce((s, a) => s + a, 0);
  const items: GfOrderInput["items"] = [];
  lines.forEach((l, i) => {
    const amount = amounts[i]!, unit = Math.floor(amount / l.quantity), rest = amount - unit * l.quantity;
    const name = clean(l.title) || undefined;
    if (rest > 0) items.push({ sku: l.sku!, ...(name ? { name } : {}), quantity: rest, unit_price: soles(unit + 1) });
    if (l.quantity - rest > 0) items.push({ sku: l.sku!, ...(name ? { name } : {}), quantity: l.quantity - rest, unit_price: soles(unit) });
  });
  return items;
}

export function buildGfOrderInput(src: GfOrderSource): GfOrderBuild {
  const name = splitName(src.customerName);
  if (!name) return { ok: false, reason: "Falta el nombre del cliente." };
  const phone = clean(src.customerPhone);
  if (!phone) return { ok: false, reason: "Falta el teléfono del cliente." };
  const address = clean(src.address);
  if (address.length < 5) return { ok: false, reason: "Falta la dirección de entrega." };
  const ubigeo = clean(src.ubigeo);
  const district = gfDistrictText(src.district);
  if (!/^\d{6}$/.test(ubigeo) && !district) return { ok: false, reason: "Falta el distrito de entrega." };
  if (src.lines.some((l) => !clean(l.sku))) return { ok: false, reason: "Hay un producto sin SKU: GF solo despacha productos de su catálogo." };
  if (src.orderTotal == null || !(src.orderTotal > 0)) return { ok: false, reason: "El pedido no tiene un total válido." };
  const total = cents(src.orderTotal), advance = src.webPrepaid ? total : Math.max(0, cents(src.advancePaid));
  if (advance > total) return { ok: false, reason: "Los adelantos validados superan el total del pedido." };
  // Sin productos (#AUR901038, 09-12-2026): Chatby armó el pedido con un cargo suelto porque el formulario no traía la
  // talla. Antes salía «No se pudo repartir el total entre los productos», que no decía qué hacer.
  if (!src.lines.length) {
    return { ok: false, reason: "El pedido no tiene productos: agrega el producto con su variante en la tienda y vuelve a crear la guía." };
  }
  const items = allocateLines(src.lines.map((l) => ({ ...l, sku: clean(l.sku) })), total);
  if (!items) return { ok: false, reason: "No se pudo repartir el total entre los productos." };
  const gps = src.latitude != null && src.longitude != null && Number.isFinite(src.latitude) && Number.isFinite(src.longitude)
    ? `${src.latitude},${src.longitude}` : undefined;
  const reference = clean(src.reference);
  const observations = clean(src.observations);
  return {
    ok: true,
    input: {
      external_id: src.externalId,
      service: "COD_LIMA",
      recipient: { ...name, phone },
      destination: { ...(/^\d{6}$/.test(ubigeo) ? { ubigeo } : {}), ...(district ? { district } : {}), address: address.slice(0, 300),
        ...(reference ? { reference: reference.slice(0, 300) } : {}), ...(gps ? { gps } : {}) },
      items,
      payment: { total: soles(total), advance_paid: soles(advance), amount_to_collect: soles(total - advance) },
      ...(src.scheduledFor ? { scheduled_date: src.scheduledFor } : {}),
      ...(observations ? { observations: observations.slice(0, 500) } : {}),
      ...(src.confirmed ? { confirmed: true } : {}),
    },
  };
}

/**
 * La nota del pedido (`orders.raw.note`, la misma columna `shopify_note` que imprime el rótulo de Kapta): «CNF - ALEXIS»,
 * «entrega después de las 5 pm», «pedir ubicación por WhatsApp». Va a GF como `observations` y sale en su rótulo como
 * «Notas del pedido» (owner, 20-11-2026: «en los rótulos de GF no se está mostrando las notas que vienen de Kapta»).
 */
export function gfOrderNote(raw: unknown): string | null {
  const note = raw && typeof raw === "object" ? (raw as { note?: unknown }).note : null;
  return clean(note).slice(0, 500) || null;
}

/**
 * ¿La nota que tiene GF es la del pedido? GF guarda hasta 500 caracteres contando lo que antepone él («Distrito tomado de la
 * dirección: …»), así que una nota muy larga puede volver recortada: si lo que tiene GF es el comienzo de la nota y está
 * cerca del límite, ya está al día (si no, se reenviaría cada vez sin cambiar nada).
 */
export function gfNotesInSync(note: string | null, gf: string | null | undefined): boolean {
  const want = note ?? "", have = clean(gf);
  return want === have || (have.length >= 440 && want.length > have.length && want.startsWith(have));
}

/**
 * ¿Basta con que la creara una persona, o con la venta de Leads, para que la guía entre a GF «Confirmada»? Por ahora no
 * (owner, 28-12-2026: «que ya no entren como con la etiqueta "confirmado" por ahora»): solo un día acordado con la clienta.
 * Con Alexis, las ventas de Leads que entraban solas como confirmadas se entregaron el 35 % de las veces en la primera
 * visita. `true` devuelve la regla anterior, también a `confirmLeadsSalesInGf`.
 */
export const GF_CONFIRMS_WITHOUT_DATE: boolean = false;

/**
 * ¿La guía GF nace «Confirmada»? Desde el 28-12-2026, solo con un día acordado (`GF_CONFIRMS_WITHOUT_DATE`). Lo que sigue es
 * la regla completa, que vuelve con `withoutDate` (owner, 20-11-2026: «los que solo tienen guía automática y no tienen una
 * acción concreta de programación… van a ser llamados»). Sí si una persona la creó (Mesa de ruta, Repro Lima),
 * si el pedido trae un día acordado («Programar envío» o el acuerdo de Repro Lima) o si la venta la cerró una vendedora en Leads (`order_sales`; owner,
 * 10-12-2026: «algo que cierre en Leads Tania Millones o Rosario Millones Albornoz o cualquiera de ellas debería entrar
 * directamente como confirmado a GF Courier»). La guía automática de un pedido que nadie cerró en Leads (formulario web,
 * chatbot) y sin día no: en GF pasa por «Por llamar» si su motorizado sale solo con confirmados (Alexis).
 *
 * `callAgain` (owner, 22-12-2026; `gfMustCallAgain`, lib/gf-failed-visit.ts): la guía sale después de una visita fallida y
 * la clienta no acordó otra fecha desde entonces. La persona que la creó y la venta de Leads ya no la confirman; un día
 * acordado, sí.
 *
 * `agreed` (`gfAgreedDate`): la clienta acordó una fecha vigente en Repro Lima, aunque fuera con otro courier.
 */
export function gfGuideConfirmed(input: {
  actor: string | null; scheduledDate: string | null | undefined; closedInLeads?: boolean; callAgain?: boolean; agreed?: boolean;
}, withoutDate: boolean = GF_CONFIRMS_WITHOUT_DATE): boolean {
  if (input.scheduledDate) return true;
  return (withoutDate || Boolean(input.agreed)) && !input.callAgain && (Boolean(input.actor) || Boolean(input.closedInLeads));
}

/**
 * El día que Kapta le pide a GF (`scheduled_date`): solo un día que viene. Hoy no se pide: lo decide el corte de GF (hoy si
 * llega antes; después, el siguiente día de reparto, de lunes a sábado). Owner, 05-12-2026, #KP211416: «entiendo que pasó
 * la hora, pero igual se debería de crear para la siguiente fecha disponible; si lo quiero sacar hoy, dentro de GF lo jalo
 * a hoy». Antes Kapta pedía hoy y, pasado el corte, GF respondía CUTOFF_EXCEEDED y la guía no se creaba.
 * `today` es YYYY-MM-DD de Lima. Un día que ya pasó tampoco se pide.
 */
export function gfRequestedDay(day: string | null | undefined, today: string): string | null {
  const d = day?.slice(0, 10) ?? null;
  return d && d > today ? d : null;
}

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const dayLabel = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()]} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
};

/**
 * Lo que dice el aviso al crear la guía cuando GF la dejó para otro día porque hoy ya no sale (#KP211416). Nada si se le
 * pidió un día que viene o si sale hoy.
 */
export function gfNextDayNote(input: { asked: string | null; estimated: string | null | undefined; today: string }): string | null {
  const estimated = input.estimated?.slice(0, 10) ?? "";
  if (input.asked || !/^\d{4}-\d{2}-\d{2}$/.test(estimated) || estimated <= input.today) return null;
  const sunday = new Date(`${input.today}T12:00:00Z`).getUTCDay() === 0;
  return sunday
    ? `GF no reparte los domingos: sale el ${dayLabel(estimated)}.`
    : `Pasó el corte de hoy en GF: sale el ${dayLabel(estimated)}. Si tiene que salir hoy, pásala a hoy desde GF (Cambiar fecha).`;
}

/** Lo que la guía GF viva no tiene igual que el pedido de hoy (owner, 03-12-2026, #KP210502). */
export interface GfGuideMismatch {
  /** Lo que GF cobra (`payment.amount_to_collect` de la guía creada). */
  sentCollect: number;
  /** Lo que habría que cobrar hoy: total − adelantos validados (0 si se pagó en la web). */
  nowCollect: number;
  /** Productos del pedido que la guía no lleva (o lleva en menos unidades). */
  missing: { sku: string; title: string | null; quantity: number }[];
}

/**
 * ¿La guía GF que se creó coincide con el pedido de hoy? La pasada automática la creaba a los pocos minutos de entrar el
 * pedido, mientras la tienda todavía lo cambiaba (#KP210502: GF cobraba S/ 149 de un pedido de S/ 350; #KP210292: a la
 * caja le faltaba un producto). Kapta no corrige una guía ya creada: esto es para avisarlo en el pedido. Cuenta el
 * monto y las unidades por SKU (la guía puede llevar un SKU en dos líneas). null si coinciden. PURA.
 */
export function gfGuideMismatch(
  sent: unknown,
  now: Pick<GfOrderSource, "orderTotal" | "advancePaid" | "webPrepaid"> & { lines: { sku: string | null; title?: string | null; quantity: number }[] },
): GfGuideMismatch | null {
  const req = sent && typeof sent === "object" ? (sent as { payment?: { amount_to_collect?: unknown }; items?: unknown }) : null;
  const sentRaw = Number(req?.payment?.amount_to_collect);
  if (!req || !Number.isFinite(sentRaw) || now.orderTotal == null || !Number.isFinite(Number(now.orderTotal))) return null;
  const total = cents(Number(now.orderTotal)), advance = now.webPrepaid ? total : Math.max(0, cents(now.advancePaid));
  const sentCollect = cents(sentRaw), nowCollect = Math.max(0, total - advance);
  const sentUnits = new Map<string, number>();
  for (const item of Array.isArray(req.items) ? (req.items as { sku?: unknown; quantity?: unknown }[]) : []) {
    const sku = clean(item?.sku as string | null);
    if (sku) sentUnits.set(sku, (sentUnits.get(sku) ?? 0) + Math.max(0, Number(item?.quantity) || 0));
  }
  const wanted = new Map<string, { title: string | null; quantity: number }>();
  for (const line of now.lines) {
    const sku = clean(line.sku);
    if (!sku) continue;
    const prev = wanted.get(sku);
    wanted.set(sku, { title: prev?.title ?? clean(line.title ?? null) ?? null, quantity: (prev?.quantity ?? 0) + Math.max(0, Number(line.quantity) || 0) });
  }
  const missing = [...wanted].flatMap(([sku, w]) => {
    const short = w.quantity - (sentUnits.get(sku) ?? 0);
    return short > 0 ? [{ sku, title: w.title || null, quantity: short }] : [];
  });
  if (sentCollect === nowCollect && !missing.length) return null;
  return { sentCollect: soles(sentCollect), nowCollect: soles(nowCollect), missing };
}