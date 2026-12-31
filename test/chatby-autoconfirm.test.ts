// Confirmación automática por Chatby y guía Aliclik con tope diario (MOM §6.1,
// «Confirmó por Chatby», decisión del owner del 01-11-2026). Las reglas puras
// (lib/chatby-autoconfirm.ts) y lo que el servidor, el cron y la migración
// tienen que respetar.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatbyMessage } from "@/lib/chatby-conversation";
import {
  CHATBY_HOLD_REASONS,
  DEFAULT_CHATBY_AUTO_SETTINGS,
  addressMatchesOrder,
  amountMatchesTotal,
  chatbyAutoSettingsFrom,
  chatbyCheckDue,
  chatbyConfirmationNote,
  CHATBY_PIN_MAX_DAYS_BEFORE_ORDER,
  chatbyGuideHold,
  chatbyGuidePin,
  chatbyGuideBlock,
  chatbyHoldNote,
  chatbyLocationWatch,
  isGuideHoldReason,
  chatbyOperationId,
  chatbyOrderSkip,
  chatbyReadOrder,
  confirmationAmountCents,
  direccionCompleta,
  evaluateChatbyConfirmation,
  guideCapLeft,
  isCourtesy,
  limaDayStartIso,
  messageAddress,
  parseSolesCents,
  saysConfirm,
  saysPayAtHome,
  type ChatbyCandidate,
} from "@/lib/chatby-autoconfirm";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const CREATED = "2026-11-01T14:00:00.000Z";
const CONFIRMA =
  "Hola equipo Aurela, deseo confirmar mi pedido AUR900226 y pagaré S/ 178.00 en casa.\n" +
  "Faja moldeadora x1\n" +
  "Dirección: Jr huallaga 765 barrio huayco, San Martín, Tarapoto";

let seq = 0;
function msg(over: Partial<ChatbyMessage> = {}): ChatbyMessage {
  seq++;
  return {
    id: `m${seq}`,
    kind: "cliente",
    at: "2026-11-01T14:10:00.000Z",
    text: "",
    template: null,
    button: false,
    media: null,
    mediaUrl: null,
    error: false,
    agent: null,
    location: null,
    ...over,
  };
}

const ORDER = {
  address: "Jr huallaga 765 barrio huayco",
  reference: null,
  district: "Tarapoto",
  province: "San Martin",
  region: "San Martín",
};

function evaluate(messages: ChatbyMessage[], over: { totalAmount?: number; order?: Partial<typeof ORDER> } = {}) {
  return evaluateChatbyConfirmation({
    messages,
    orderName: "#AUR900226",
    orderCreatedAt: CREATED,
    totalAmount: over.totalAmount ?? 178,
    order: { ...ORDER, ...(over.order ?? {}) },
  });
}

describe("el mensaje de la clienta", () => {
  it("el mensaje del owner confirma", () => {
    const m = msg({ text: CONFIRMA });
    expect(evaluate([msg({ kind: "bot", text: "Hemos recibido tu pedido #AUR900226", at: "2026-11-01T14:01:00Z" }), m])).toEqual({
      confirm: true,
      messageId: m.id,
      at: m.at,
      amountCents: 17800,
    });
  });

  it("con «#» delante del número, también", () => {
    expect(evaluate([msg({ text: CONFIRMA.replace("AUR900226", "#AUR900226") })]).confirm).toBe(true);
  });

  it("solo la clienta: el mismo texto escrito por el bot o por el equipo no confirma", () => {
    expect(evaluate([msg({ kind: "bot", text: CONFIRMA })])).toEqual({ confirm: false, final: false, reason: "sin_confirmacion" });
    expect(evaluate([msg({ kind: "equipo", text: CONFIRMA })])).toEqual({ confirm: false, final: false, reason: "sin_confirmacion" });
  });

  it("tiene que nombrar ESTE pedido: el de otra marca u otro número no cuenta", () => {
    expect(evaluate([msg({ text: CONFIRMA.replace("AUR900226", "KP200123") })]).confirm).toBe(false);
    expect(evaluate([msg({ text: CONFIRMA.replace("AUR900226", "AUR9002261") })]).confirm).toBe(false);
  });

  it("un mensaje de antes del pedido no es su confirmación", () => {
    expect(evaluate([msg({ text: CONFIRMA, at: "2026-10-20T10:00:00Z" })]).confirm).toBe(false);
  });

  it("sin «confirmar», no: un «hola, ¿cuándo llega mi pedido AUR900226?» espera", () => {
    expect(evaluate([msg({ text: "Hola, cuándo llega mi pedido AUR900226? pagaré S/ 178.00 en casa" })])).toEqual({
      confirm: false,
      final: false,
      reason: "sin_confirmacion",
    });
  });

  it("un botón tocado no es el mensaje de confirmación", () => {
    expect(evaluate([msg({ text: CONFIRMA, button: true })]).confirm).toBe(false);
  });

  it("sin pagar en casa o contraentrega, para la asesora", () => {
    const v = evaluate([msg({ text: CONFIRMA.replace(" en casa", " por Yape") })]);
    expect(v).toMatchObject({ confirm: false, final: true, reason: "sin_pago_en_casa" });
  });

  it("el monto: otro total para la asesora, céntimos de redondeo no", () => {
    expect(evaluate([msg({ text: CONFIRMA.replace("178.00", "150.00") })])).toMatchObject({
      final: true,
      reason: "monto_distinto",
      amountCents: 15000,
    });
    expect(evaluate([msg({ text: CONFIRMA })], { totalAmount: 178.5 }).confirm).toBe(true);
    expect(evaluate([msg({ text: CONFIRMA })], { totalAmount: 179 }).confirm).toBe(false);
    expect(evaluate([msg({ text: CONFIRMA.replace("S/ 178.00", "") })])).toMatchObject({ reason: "sin_monto" });
  });

  it("un «no lo quiero» de la clienta pesa más que la confirmación", () => {
    const v = evaluate([msg({ text: CONFIRMA }), msg({ text: "Ya no lo quiero, cancelar mi pedido", at: "2026-11-01T15:00:00Z" })]);
    expect(v).toMatchObject({ confirm: false, final: true, reason: "rechazo" });
    expect(evaluate([msg({ text: "No deseo el pedido AUR900226" })])).toMatchObject({ final: true, reason: "rechazo" });
    expect(evaluate([msg({ text: "Quiero anular mi pedido" })])).toMatchObject({ final: true, reason: "rechazo" });
    // Un «no» que no rechaza no cuenta.
    expect(evaluate([msg({ text: CONFIRMA }), msg({ text: "ok gracias", at: "2026-11-01T15:00:00Z" })]).confirm).toBe(true);
  });

  it("una nota de anulación del equipo, también", () => {
    const v = evaluate([msg({ text: CONFIRMA }), msg({ kind: "nota", text: "PEDIDO ANULADO", at: "2026-11-01T15:00:00Z" })]);
    expect(v).toMatchObject({ final: true, reason: "anulado_en_chat" });
  });

  it("después de confirmar: un «gracias 🙏» o la ubicación no cambian nada; una pregunta sí", () => {
    const later = (over: Partial<ChatbyMessage>) => evaluate([msg({ text: CONFIRMA }), msg({ at: "2026-11-01T14:20:00Z", ...over })]);
    expect(later({ text: "Muchas gracias 🙏" }).confirm).toBe(true);
    expect(later({ text: "Ubicación", location: { lat: -6.48, lng: -76.36 } }).confirm).toBe(true);
    expect(later({ text: "¿Puede llegar el lunes mejor?" })).toMatchObject({ final: true, reason: "mensaje_posterior" });
    expect(later({ text: "", media: "audio" })).toMatchObject({ reason: "mensaje_posterior" });
    // Un mensaje sobre otro pedido de la otra marca no es de este.
    expect(later({ text: "Y mi pedido KP200999 cuándo llega?" }).confirm).toBe(true);
  });
});

describe("la dirección", () => {
  it("lo que sigue a «Dirección:»", () => {
    expect(messageAddress(CONFIRMA)).toBe("Jr huallaga 765 barrio huayco, San Martín, Tarapoto");
    expect(messageAddress("Dirección: Av. Perú 123, Lima. Referencia: frente al parque")).toBe("Av. Perú 123, Lima");
    expect(messageAddress("sin dirección aquí")).toBeNull();
  });

  it("completa: tipo de vía y número, o manzana y lote", () => {
    expect(direccionCompleta("Jr huallaga 765 barrio huayco")).toBe(true);
    expect(direccionCompleta("Av. Los Incas N° 1203")).toBe(true);
    expect(direccionCompleta("Psje. Las Flores 12")).toBe(true);
    expect(direccionCompleta("AA.HH. Villa Sol Mz B Lt 3")).toBe(true);
    expect(direccionCompleta("Av. Las Torres")).toBe(false);
    expect(direccionCompleta("Av. 31 de Octubre")).toBe(false);
    expect(direccionCompleta("Agencia Shalom Av. Grau 120")).toBe(false);
    expect(direccionCompleta("")).toBe(false);
  });

  // Owner, 08-11-2026: 88 pedidos quedaron «direccion_incompleta» en 3 días con
  // direcciones que el courier encuentra. Estas son las de esos pedidos.
  it("completa sin «calle»: el nombre de la calle y su número (grupo A)", () => {
    for (const a of [
      "antenor orrego 341",
      "Sucre 116A",
      "Jorge chavez #212",
      "Chile y Venezuela 154",
      "San Martin 265",
      "Fco de paula vigil 215diego ferre",
      "R Pedro Gálvez 1305",
      "Mercedes ayarza de morales #1291",
      "Mercedes ayarza de morales #1291 Urb San Fernando",
      "Cabo reyes 133",
      "Pedro villa apaga 113",
      "Francisco cabrera 1542",
      "Begonias 490 Urb. California",
      "Santa rosa 400 esquina con rio chirinos urb las delicias restaurante la negra concha",
      "Pasajr los heroes 211",
      "José Gálvez 415",
      "Huallaga 765",
      "Huallaga N° 765",
      "Sucre 116 entre Grau y Bolívar",
    ]) {
      expect([a, direccionCompleta(a)]).toEqual([a, true]);
    }
  });

  it("completa: urbanización, AA.HH., APV o asociación con su lote corto (grupo B)", () => {
    for (const a of [
      "Urb Quinta Tristán T 13",
      "Urb Canchis A- 11",
      "Urb. Colinas victoria F.10",
      "Juana Blanco b6",
      "Sta Rita De Casia b53",
      "La victoria h7",
      "Viva el Perú ll 21",
      "Viva el Perú ll 21comite comité 5",
      "A A HH tincoc D 15",
      "A A HH tincoc D 15 huancaro",
      "Psj.imperial B2",
      "Urbanización casuarinas r6",
      "Los profetas T 7",
      "Parque 78 1B",
      "COVIDUC C 1",
      "Agrupamiento Justo Arias Araguez G 302",
      "Urb. Solar de challapampa B8",
      "Apvis Nuevo Horizonte A-20",
      "Ah camino del solar BN 17",
      "Ah camino del solar BN 17 IV etapa Miraflores country club",
      "Via de evitamiento norte g21",
      "Asentamiento humano chavidehuatar MZ alote11",
      "Avenida Andres Avelino Caceres E13",
      "Calle capitan nohova B2",
      "Urbanización Las Begonias J6",
      "Urb las casuarinas d.5",
    ]) {
      expect([a, direccionCompleta(a)]).toEqual([a, true]);
    }
  });

  it("sigue incompleta: mercado, cruce, kilómetro, paradero o señas (grupo C)", () => {
    for (const a of [
      "Mercado modelo Piura puesto número 12",
      "Mercado modelo Piura puesto número 12 sección fruta",
      "mercado bolognesi interior puesto 8",
      "Mercado mayorista puesto 64 C Trujillo",
      "Mercado atusparias",
      "Entre Avenida Maria Miranda y Circunvalacion",
      "Entre Avenida Maria Miranda y.Circunvalacion Chupaca",
      "Entre la Av Dolores y la Av Venezuela Hostal Alexsbder",
      "Parque Miraflore - intersección JR. Los claveles con pje 9 de diciembre",
      "Cruse de huachac chupaca",
      "Km 4.5 salida a puno",
      "Km 4.5 Aproximadamente salida a puno",
      "Km50 Chulucanas",
      "Km6 carretera cusco",
      "C.f.b.km 6.800",
      "Planta de Petroperú - Juliaca, Kilómetro 2.5 salida a Puno",
      "Esquina paradero Entrada a Ccollana San Jerónimo Cusco",
      "Paradero penal de bajada",
      "Puerta número 16 cercado la tinguiña",
      "Apipa sector 3",
    ]) {
      expect([a, direccionCompleta(a)]).toEqual([a, false]);
    }
  });

  it("sigue incompleta: la calle sin número, s/n, basura y agencias (grupo D)", () => {
    for (const a of [
      "Calle Cordova",
      "Av floral",
      "Tupac Amaru",
      "Arias araguez",
      "Calle Lambayeque sin número",
      "Barrio canto grande s/n corani",
      "Los Pinos s/n",
      "Avenida Alberto laveau S N urbanización Guardia civil III etapa",
      "Los Pinos S N",
      "Whatsaap",
      "En dirección que ustedes tienen",
      "Juliaca Juliaca",
      "Llamar llamar",
      "Empresa Shalon PAITA",
      "Shalon av ucayali",
      "Agencia Shalom Av. Grau 120",
      "Olva Courier Sucre 116",
    ]) {
      expect([a, direccionCompleta(a)]).toEqual([a, false]);
    }
  });

  it("un número que no es el de la casa no cuenta: km, puesto, puerta, celular, año, fecha, etapa, cuadras", () => {
    for (const a of [
      "Los Pinos km 12",
      "Los Pinos kilómetro 3",
      "Los Pinos puesto 12",
      "Los Pinos puerta 16",
      "Los Pinos piso 3",
      "Los Pinos 987654321",
      "Los Pinos 987 654 321",
      "Los Pinos +51 987654321",
      "Los Pinos 054-123456",
      "Los Pinos 2020",
      "Villa del 2020",
      "Los Pinos 28 de julio",
      "Los Pinos III etapa",
      "Los Pinos 2da etapa",
      "Los Pinos a 3 cuadras del parque",
      "Los Pinos 1ro",
      "Magisterial III y 501",
      "Magisterial III 501",
    ]) {
      expect([a, direccionCompleta(a)]).toEqual([a, false]);
    }
    // Con el número de la casa al lado, ese otro número no estorba.
    expect(direccionCompleta("Los Pinos 340 piso 3")).toBe(true);
    expect(direccionCompleta("Los Pinos 340 cel 987654321")).toBe(true);
    expect(direccionCompleta("Barra 6 Dpto 107 Res.huaranguillo")).toBe(true);
  });

  it("la regla de antes no cambia: con tipo de vía y número, o manzana y lote", () => {
    // Lo que ya se daba por bueno sigue igual, aunque diga «s/n» o un cruce.
    expect(direccionCompleta("Jr Los Pinos s/n Mz A Lt 5")).toBe(true);
    expect(direccionCompleta("Av. Pedro de Osma 428 Barranco Lima")).toBe(true);
    expect(direccionCompleta("Av. 31 de Octubre")).toBe(false);
    expect(direccionCompleta("Calle grau")).toBe(false);
  });

  it("la del pedido, con su distrito o provincia", () => {
    expect(addressMatchesOrder("Jr huallaga 765 barrio huayco, San Martín, Tarapoto", ORDER)).toEqual({ ok: true });
    expect(addressMatchesOrder("Jr. Huallaga N° 765 Barrio Huayco - Tarapoto", ORDER)).toEqual({ ok: true });
  });

  it("otro número u otra calle es otra dirección", () => {
    expect(addressMatchesOrder("Jr huallaga 999 barrio huayco, San Martín, Tarapoto", ORDER)).toEqual({ ok: false, reason: "direccion_distinta" });
    expect(addressMatchesOrder("Jr ucayali 765 barrio huayco, San Martín, Tarapoto", ORDER)).toEqual({ ok: false, reason: "direccion_distinta" });
  });

  it("otro distrito, o solo el departamento, es otro destino", () => {
    expect(addressMatchesOrder("Jr huallaga 765 barrio huayco, San Martín, Morales", ORDER)).toEqual({ ok: false, reason: "destino_distinto" });
    expect(addressMatchesOrder("Jr huallaga 765 barrio huayco, Moyobamba", ORDER)).toEqual({ ok: false, reason: "destino_distinto" });
    expect(
      addressMatchesOrder("Jr huallaga 765 barrio huayco, La Libertad", { ...ORDER, region: "La Libertad", province: "Trujillo", district: "Trujillo" }),
    ).toEqual({ ok: false, reason: "destino_distinto" });
  });

  it("unos números pegados al nombre del destino son un error de tecleo (#KP218197)", () => {
    const piura = { address: "Jr. Los Cedros 245 Urb. Las Flores", reference: "Portón verde", district: "Piura", province: "Piura", region: "Piura" };
    const street = "Jr. Los Cedros 245 Urb. Las Flores";
    for (const ok of [`${street}, Piura, Piura99`, `${street}, Piura99`, `${street} - PIURA99.`]) expect(addressMatchesOrder(ok, piura), ok).toEqual({ ok: true });
    // Sueltos pueden ser otra puerta; con otra ciudad sigue siendo otro destino; y no completan un nombre de dos palabras.
    expect(addressMatchesOrder(`${street}, Piura 99`, piura)).toEqual({ ok: false, reason: "destino_distinto" });
    expect(addressMatchesOrder(`${street}, Sullana99`, piura)).toEqual({ ok: false, reason: "destino_distinto" });
    expect(addressMatchesOrder(`${street}, Piura, Piura9999`, piura)).toEqual({ ok: false, reason: "destino_distinto" });
    // El número de la casa no se pierde aunque la calle se llame como la ciudad.
    expect(addressMatchesOrder("Av. Piura99, Piura", { ...piura, address: "Av. Piura 245" })).toEqual({ ok: false, reason: "direccion_distinta" });
    expect(addressMatchesOrder("Av. Piura99, Piura", { ...piura, address: "Av. Piura99" })).toEqual({ ok: true });
    expect(addressMatchesOrder("Jr huallaga 765 barrio huayco, San99, Tarapoto", ORDER)).toEqual({ ok: true });
  });

  it("en el veredicto: la dirección distinta o incompleta queda para la asesora", () => {
    expect(evaluate([msg({ text: CONFIRMA.replace("765", "766") })])).toMatchObject({ final: true, reason: "direccion_distinta" });
    expect(evaluate([msg({ text: CONFIRMA })], { order: { address: "Huallaga" } })).toMatchObject({ reason: "direccion_incompleta" });
    expect(evaluate([msg({ text: CONFIRMA })], { order: { address: "Jr huallaga s/n barrio huayco" } })).toMatchObject({ reason: "direccion_incompleta" });
    // Sin «Jr.» la dirección ya está completa (owner, 08-11-2026): lo que la
    // deja para la asesora es que no es la del mensaje.
    expect(evaluate([msg({ text: CONFIRMA })], { order: { address: "Huallaga 765" } })).toMatchObject({ reason: "direccion_distinta" });
    expect(evaluate([msg({ text: CONFIRMA.split("\nDirección")[0]! })])).toMatchObject({ reason: "sin_direccion" });
    expect(evaluate([msg({ text: CONFIRMA })], { order: { district: "Morales" } })).toMatchObject({ final: true });
  });
});

describe("las piezas del mensaje", () => {
  it("confirmar y pagar en casa", () => {
    expect(saysConfirm("Deseo confirmar mi pedido")).toBe(true);
    expect(saysConfirm("Confirmo")).toBe(true);
    expect(saysConfirm("Hola")).toBe(false);
    expect(saysPayAtHome("pagaré en casa")).toBe(true);
    expect(saysPayAtHome("pago contraentrega")).toBe(true);
    expect(saysPayAtHome("pago contra entrega")).toBe(true);
    expect(saysPayAtHome("pago por Yape")).toBe(false);
  });

  it("los soles, con punto o coma", () => {
    expect(parseSolesCents("178.00")).toBe(17800);
    expect(parseSolesCents("178,00")).toBe(17800);
    expect(parseSolesCents("1,178.00")).toBe(117800);
    expect(parseSolesCents("1.178,50")).toBe(117850);
    expect(parseSolesCents("1,178")).toBe(117800);
    expect(parseSolesCents("178")).toBe(17800);
    expect(parseSolesCents("abc")).toBeNull();
  });

  it("el monto es el que dice que paga, no el precio del producto", () => {
    expect(confirmationAmountCents("Producto S/ 89 x2. Pagaré S/ 178.00 en casa")).toBe(17800);
    expect(confirmationAmountCents("total S/.178")).toBe(17800);
    expect(confirmationAmountCents("sin monto")).toBeNull();
  });

  it("menos de S/ 1 de diferencia es redondeo (lib/payment-rounding.ts)", () => {
    expect(amountMatchesTotal(17800, 178)).toBe(true);
    expect(amountMatchesTotal(17800, 178.99)).toBe(true);
    expect(amountMatchesTotal(17800, 177.01)).toBe(true);
    expect(amountMatchesTotal(17800, 179)).toBe(false);
    expect(amountMatchesTotal(null, 178)).toBe(false);
    expect(amountMatchesTotal(17800, null)).toBe(false);
  });

  it("cortesía", () => {
    expect(isCourtesy("ok gracias")).toBe(true);
    expect(isCourtesy("👍")).toBe(true);
    expect(isCourtesy("Buenas tardes, muchas gracias señorita")).toBe(true);
    expect(isCourtesy("a qué hora llega")).toBe(false);
  });

  it("cada motivo tiene su texto para la línea de tiempo", () => {
    for (const text of Object.values(CHATBY_HOLD_REASONS)) expect(text.length).toBeGreaterThan(10);
  });
});

describe("qué pedido se lee", () => {
  const NOW = new Date("2026-11-01T18:00:00Z");
  const settings = { ...DEFAULT_CHATBY_AUTO_SETTINGS, org_id: "org" };
  const cand = (over: { master?: Partial<ChatbyCandidate["master"]>; order?: Partial<ChatbyCandidate["order"]>; notes?: string[] } = {}): ChatbyCandidate => ({
    master: {
      macro_stage: "por_confirmar",
      macro_substage: "sin_llamar",
      shipping_mode: "cod",
      coverage: "provincia_cod",
      region: "San Martín",
      province: "San Martin",
      district: "Tarapoto",
      address: ORDER.address,
      reference: null,
      payment_state: null,
      customer_phone: "+51987654321",
      ...(over.master ?? {}),
    },
    order: {
      name: "#AUR900226",
      created_at: CREATED,
      cancelled_at: null,
      total_amount: 178,
      total_refunded: 0,
      currency: "PEN",
      shopify_note: null,
      ...(over.order ?? {}),
    },
    contactNotes: over.notes ?? [],
  });

  it("Provincia COD en Por confirmar, sin llamar o por confirmar, de las últimas 72 h", () => {
    expect(chatbyOrderSkip(cand(), settings, NOW)).toBeNull();
    expect(chatbyOrderSkip(cand({ master: { macro_substage: "por_confirmar" } }), settings, NOW)).toBeNull();
  });

  it("Lima y Agencia no", () => {
    expect(chatbyOrderSkip(cand({ master: { coverage: "lima", region: "Lima", province: "Lima" } }), settings, NOW)).toBe("no_provincia_cod");
    expect(chatbyOrderSkip(cand({ master: { coverage: "agencia" } }), settings, NOW)).toBe("no_provincia_cod");
    expect(chatbyOrderSkip(cand({ master: { shipping_mode: "agency" } }), settings, NOW)).toBe("no_provincia_cod");
    expect(chatbyOrderSkip(cand({ master: { address: "Recojo en agencia Shalom" } }), settings, NOW)).toBe("agencia");
  });

  it("con fecha pactada, abono pendiente u otra etapa, no", () => {
    expect(chatbyOrderSkip(cand({ master: { macro_substage: "volver_a_contactar" } }), settings, NOW)).toBe("etapa");
    expect(chatbyOrderSkip(cand({ master: { macro_stage: "preparacion", macro_substage: "por_generar_rotulo" } }), settings, NOW)).toBe("etapa");
  });

  it("anulado, viejo, con pago o con un rechazo anotado, no", () => {
    expect(chatbyOrderSkip(cand({ order: { cancelled_at: "2026-11-01T15:00:00Z" } }), settings, NOW)).toBe("pedido_invalido");
    expect(chatbyOrderSkip(cand({ order: { created_at: "2026-10-28T10:00:00Z" } }), settings, NOW)).toBe("fuera_de_ventana");
    expect(chatbyOrderSkip(cand({ master: { payment_state: "adelanto_cargado" } }), settings, NOW)).toBe("con_pago");
    expect(chatbyOrderSkip(cand({ master: { customer_phone: null } }), settings, NOW)).toBe("sin_celular");
    expect(chatbyOrderSkip(cand({ notes: ["La clienta no desea el pedido"] }), settings, NOW)).toBe("rechazo_registrado");
  });

  it("lo resuelto no se vuelve a leer; lo pendiente, cada `recheck_minutes`", () => {
    expect(chatbyCheckDue(null, NOW, settings)).toBe(true);
    expect(chatbyCheckDue({ outcome: "confirmado", checked_at: "2026-10-01T00:00:00Z" }, NOW, settings)).toBe(false);
    expect(chatbyCheckDue({ outcome: "para_asesora", checked_at: "2026-10-01T00:00:00Z" }, NOW, settings)).toBe(false);
    expect(chatbyCheckDue({ outcome: "sin_confirmacion", checked_at: "2026-11-01T17:45:00Z" }, NOW, settings)).toBe(false);
    expect(chatbyCheckDue({ outcome: "sin_confirmacion", checked_at: "2026-11-01T17:30:00Z" }, NOW, settings)).toBe(true);
    expect(chatbyCheckDue({ outcome: "error", checked_at: "2026-11-01T17:00:00Z" }, NOW, settings)).toBe(true);
  });

  it("primero los que nunca se leyeron (el más nuevo), después el que se leyó hace más", () => {
    const rows = [
      { id: "a", createdAt: "2026-11-01T10:00:00Z", checkedAt: "2026-11-01T17:00:00Z" },
      { id: "b", createdAt: "2026-11-01T09:00:00Z", checkedAt: null },
      { id: "c", createdAt: "2026-11-01T11:00:00Z", checkedAt: null },
      { id: "d", createdAt: "2026-11-01T08:00:00Z", checkedAt: "2026-11-01T16:00:00Z" },
    ];
    expect([...rows].sort(chatbyReadOrder).map((r) => r.id)).toEqual(["c", "b", "d", "a"]);
  });
});

describe("los ajustes", () => {
  it("la fila de la base, con sus rangos", () => {
    // Sin la columna de la 0301 no se consulta a Google.
    expect(chatbyAutoSettingsFrom({ org_id: "o", enabled: true, daily_cap: 20 })).toEqual({
      ...DEFAULT_CHATBY_AUTO_SETTINGS,
      org_id: "o",
      geocode_enabled: false,
    });
    expect(chatbyAutoSettingsFrom({ org_id: "o", enabled: true, geocode_enabled: true })?.geocode_enabled).toBe(true);
    expect(chatbyAutoSettingsFrom({ org_id: "o", enabled: false })?.enabled).toBe(false);
    expect(chatbyAutoSettingsFrom({ org_id: "o", enabled: true, daily_cap: 5, guide_enabled: false })).toMatchObject({ daily_cap: 5, guide_enabled: false });
    expect(chatbyAutoSettingsFrom({ org_id: "o", enabled: true, daily_cap: -3, max_orders_per_run: 900 })).toMatchObject({ daily_cap: 20, max_orders_per_run: 20 });
    expect(chatbyAutoSettingsFrom({ enabled: true })).toBeNull();
  });

  it("los valores por defecto que pidió el owner: encendido y 20 guías por día", () => {
    expect(DEFAULT_CHATBY_AUTO_SETTINGS.enabled).toBe(true);
    expect(DEFAULT_CHATBY_AUTO_SETTINGS.daily_cap).toBe(20);
    expect(DEFAULT_CHATBY_AUTO_SETTINGS.window_hours).toBe(72);
  });
});

describe("lo que se escribe", () => {
  it("el operation_id es el mismo para el mismo pedido y mensaje: no se duplica", () => {
    const a = chatbyOperationId("11111111-1111-4111-8111-111111111111", "m1");
    expect(a).toBe(chatbyOperationId("11111111-1111-4111-8111-111111111111", "m1"));
    expect(a).not.toBe(chatbyOperationId("11111111-1111-4111-8111-111111111111", "m2"));
    // El formato que acepta la mesa (uuid v4).
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("la nota no copia la dirección ni el nombre", () => {
    const note = chatbyConfirmationNote({ orderName: "#AUR900226", at: "2026-11-01T15:32:00Z", amountCents: 17800 });
    expect(note).toBe("Confirmó por Chatby: mensaje de la clienta del 01-11 a las 10:32 con el pedido #AUR900226, S/ 178.00 contra entrega y la dirección del pedido.");
    expect(note).not.toContain("huallaga");
  });
});

describe("la guía automática", () => {
  const prep = {
    macro_stage: "preparacion",
    macro_substage: "por_generar_rotulo",
    dispatch_scheduled_on: null,
    shipping_mode: "cod",
    coverage: "provincia_cod",
    region: "San Martín",
    province: "San Martin",
    district: "Tarapoto",
  };

  it("con envío programado, la guía es la del día programado (§6.2)", () => {
    expect(chatbyGuideBlock({ dispatch_scheduled_on: null })).toBeNull();
    expect(chatbyGuideBlock({ dispatch_scheduled_on: "2026-11-03" })).toBe("programado");
  });

  it("si la guía no sale, la nota dice que sigue en Por confirmar y por qué", () => {
    for (const reason of ["sin_ubicacion", "pin_sin_respaldo", "shalom", "programado", "guia_no_creada"] as const) {
      expect(isGuideHoldReason(reason)).toBe(true);
      expect(chatbyHoldNote(reason)).toContain("Sigue en Por confirmar");
      expect(CHATBY_HOLD_REASONS[reason].length).toBeGreaterThan(10);
    }
    expect(isGuideHoldReason("sin_monto")).toBe(false);
    expect(chatbyHoldNote("guia_no_creada", "Sin stock en el almacén.")).toContain("(Sin stock en el almacén.)");
  });

  it("Shalom elegido o un pago registrado son de una persona (§6.2)", () => {
    expect(chatbyGuideHold({ hasShalomDraft: false, paymentState: null })).toBeNull();
    expect(chatbyGuideHold({ hasShalomDraft: false, paymentState: "sin_pago" })).toBeNull();
    expect(chatbyGuideHold({ hasShalomDraft: true, paymentState: null })).toBe("shalom");
    expect(chatbyGuideHold({ hasShalomDraft: false, paymentState: "adelanto_validado" })).toBe("con_pago");
  });

  it("el tope del día", () => {
    expect(guideCapLeft(0, 20)).toBe(20);
    expect(guideCapLeft(19, 20)).toBe(1);
    expect(guideCapLeft(20, 20)).toBe(0);
    expect(guideCapLeft(25, 20)).toBe(0);
    expect(guideCapLeft(0, 0)).toBe(0);
  });

  it("el día de Lima empieza a medianoche de Lima", () => {
    expect(limaDayStartIso(new Date("2026-11-02T03:00:00Z"))).toBe("2026-11-01T00:00:00-05:00");
    expect(limaDayStartIso(new Date("2026-11-02T06:00:00Z"))).toBe("2026-11-02T00:00:00-05:00");
  });
});

describe("la coordenada de la guía automática", () => {
  const PIN = { lat: -6.4875, lng: -76.3653 };

  it("usa la última ubicación que mandó la clienta, como par", () => {
    const messages = [
      msg({ location: { lat: -6.1, lng: -76.1 }, at: "2026-11-01T13:00:00.000Z" }),
      msg({ location: PIN, at: "2026-11-01T14:20:00.000Z" }),
      msg({ text: "gracias" }),
    ];
    expect(chatbyGuidePin(messages, CREATED)).toEqual({ coordinate: "-6.4875, -76.3653", at: "2026-11-01T14:20:00.000Z" });
  });

  it("nunca la del bot ni la del equipo", () => {
    expect(chatbyGuidePin([msg({ kind: "bot", location: PIN }), msg({ kind: "equipo", location: PIN })], CREATED)).toBeNull();
  });

  it("vale la que mandó hasta unos días antes del pedido, no la de una compra vieja", () => {
    const days = (n: number) => new Date(Date.parse(CREATED) - n * 86_400_000).toISOString();
    expect(chatbyGuidePin([msg({ location: PIN, at: days(CHATBY_PIN_MAX_DAYS_BEFORE_ORDER - 0.1) })], CREATED)).not.toBeNull();
    expect(chatbyGuidePin([msg({ location: PIN, at: days(CHATBY_PIN_MAX_DAYS_BEFORE_ORDER + 0.1) })], CREATED)).toBeNull();
    // La última es vieja: no se busca otra más vieja todavía.
    expect(chatbyGuidePin([msg({ location: PIN, at: days(40) }), msg({ text: "hola" })], CREATED)).toBeNull();
  });

  it("sin fecha del mensaje o del pedido, no", () => {
    expect(chatbyGuidePin([msg({ location: PIN, at: null })], CREATED)).toBeNull();
    expect(chatbyGuidePin([msg({ location: PIN })], null)).toBeNull();
    expect(chatbyGuidePin([], CREATED)).toBeNull();
  });

  it("el servidor la pasa a la cotización y a la creación, y sin ubicación o con pin sin respaldo queda para una persona", () => {
    const server = read("lib/chatby-autoconfirm-server.ts");
    expect(server).toContain("chatbyGuidePin(messages, row.order_created_at)");
    expect(server).toContain('previewAliclikGuideFor(aliclik, { modality: "cod", coordinate }, scope)');
    expect(server).toMatch(/note: null, coordinate \}/);
    expect(server).toContain('reason: "sin_ubicacion"');
    expect(server).toContain('reason: "pin_sin_respaldo"');
    // Nunca levanta la puerta del pin con una excepción escrita.
    expect(server).not.toContain("pinExceptionReason");
  });
});

describe("solo sale de Por confirmar con la guía creada (owner, 02-11-2026)", () => {
  const server = read("lib/chatby-autoconfirm-server.ts");
  it("la guía va ANTES que la confirmación", () => {
    const guide = server.indexOf("await tryChatbyGuide(guide, master, conversation.messages, history ? { history } : {})");
    const confirm = server.indexOf('admin.rpc("register_confirmation_attempt_v2"');
    expect(guide).toBeGreaterThan(0);
    expect(confirm).toBeGreaterThan(guide);
  });
  it("sin guía no hay confirmación: ni con la guía apagada ni con Aliclik cerrado", () => {
    expect(server).toContain("sin guía no se confirma nada");
    expect(server).toContain("!settings.guide_enabled || (!dry && !env.aliclikWriteEnabled())");
    expect(server).not.toContain("guidePass");
  });
  it("lo que no sale queda para la asesora o se vuelve a leer, sin confirmar", () => {
    expect(server).toMatch(/if \(g\.kind === "wait"\)[\s\S]*?continue;/);
    expect(server).toMatch(/if \(g\.kind === "hold"\)[\s\S]*?holdForAdvisor[\s\S]*?continue;/);
  });
});

describe("mirar el chat hasta que llegue la ubicación (owner, 02-11-2026)", () => {
  const PIN = { lat: -6.4875, lng: -76.3653 };
  const watch = (messages: ChatbyMessage[]) =>
    chatbyLocationWatch({ messages, orderName: "#AUR900226", orderCreatedAt: CREATED, totalAmount: 178, order: ORDER });
  const confirma = () => msg({ text: CONFIRMA, at: "2026-11-01T14:10:00.000Z" });

  it("la confirmación sigue en pie: confirma", () => {
    expect(watch([confirma()]).kind).toBe("confirm");
  });

  it("le pidieron la ubicación y contestó antes de mandarla: si lo último es su ubicación, confirma", () => {
    const c = confirma();
    const v = watch([c, msg({ kind: "equipo", text: "Nos compartes tu ubicación?" }), msg({ text: "ya te mando" }), msg({ location: PIN, text: "Ubicación" })]);
    expect(v).toEqual({ kind: "confirm", messageId: c.id, at: c.at, amountCents: 17800 });
  });

  it("si lo último no es su ubicación, espera", () => {
    expect(watch([confirma(), msg({ text: "ya te mando" })]).kind).toBe("wait");
    expect(watch([confirma(), msg({ location: PIN }), msg({ text: "¿puede ser el lunes?" })]).kind).toBe("wait");
  });

  it("un «no lo quiero» lo pasa a la asesora", () => {
    expect(watch([confirma(), msg({ text: "ya no lo deseo, quiero anular" })])).toEqual({ kind: "hold", reason: "rechazo" });
  });

  it("el servidor: los dos casos, sin ubicación solo vuelve a mirar, y con ella crea la guía (y confirma si seguía en Por confirmar)", () => {
    const server = read("lib/chatby-autoconfirm-server.ts");
    expect(server).toContain("await watchPass(admin, settings, ctx, guide, report)");
    expect(server).toContain('.eq("reason", "sin_ubicacion")');
    expect(server).toContain('.eq("guide_detail", "sin_ubicacion")');
    expect(server).toMatch(/g\.kind === "hold" && g\.reason === "sin_ubicacion"\)\) \{[\s\S]*?await touch\(r\);/);
    expect(server).toContain("await confirmWithGuide(admin, key, master, master.order_name");
  });
});

describe("la coordenada por dirección en la guía automática (0301, owner 02-11-2026)", () => {
  const server = read("lib/chatby-autoconfirm-server.ts");
  it("primero WhatsApp; Google solo sin ella, solo Provincia COD y nunca en dry", () => {
    const whatsapp = server.indexOf("chatbyGuidePin(messages, row.order_created_at)");
    const google = server.indexOf("geocodeOrderAddress(");
    expect(whatsapp).toBeGreaterThan(0);
    expect(google).toBeGreaterThan(whatsapp);
    expect(server).toContain('g.geocodeKey && !g.dry && row.coverage === "provincia_cod"');
    expect(server).toContain("settings.geocode_enabled ? env.googleGeocodingApiKey() || null : null");
  });
  it("la guía deja escrito de dónde salió la coordenada", () => {
    expect(server).toContain("coordenada: dirección en Google (edificio)");
    expect(server).toContain("coordenada: ubicación de WhatsApp");
  });
  it("la migración: la caché por pedido y el interruptor", () => {
    const sql = read("db/migrations/0301_order_geocodes.sql");
    expect(sql).toContain("create table if not exists order_geocodes");
    expect(sql).toContain("address_hash  text not null");
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("add column if not exists geocode_enabled boolean not null default true");
  });
});

describe("el servidor, el cron y la migración", () => {
  const server = read("lib/chatby-autoconfirm-server.ts");
  const route = read("app/api/cron/chatby-autoconfirm/route.ts");
  const migration = read("db/migrations/0297_chatby_autoconfirm.sql");

  it("confirma por el registro de la mesa, sin actor y con origen chatby", () => {
    expect(server).toContain('admin.rpc("register_confirmation_attempt_v2"');
    expect(server).toContain("p_actor: null");
    expect(server).toContain('p_result: "confirmado"');
    expect(server).toContain('p_channel: "mensaje"');
    expect(server).toContain("p_source: CHATBY_SOURCE");
  });

  it("la guía, por el camino del botón", () => {
    expect(server).toContain("createAliclikGuideFor(");
    expect(server).toContain("previewAliclikGuideFor(");
    expect(server).toContain("activeAliclikBlocker(");
    expect(server).toContain("env.aliclikWriteEnabled()");
    expect(server).toContain("kind: CHATBY_GUIDE_ORIGIN");
  });

  it("Chatby se lee con la función de la ficha; solo escribe la pedida automática (0318), por el envío de la ficha", () => {
    expect(server).toContain("fetchChatbyConversation(");
    expect(server).not.toMatch(/method:\s*"POST"/);
    // (owner, 08-11-2026; 0318) La única escritura: el mensaje que pide la
    // dirección o la ubicación, una sola llamada, dentro de `autoAsk`, que
    // corta en Apagado antes de nada.
    expect(server.match(/sendChatbyReply\(/g)?.length).toBe(1);
    const autoAsk = server.slice(server.indexOf("async function autoAsk("));
    expect(autoAsk).toContain("sendChatbyReply(");
    expect(autoAsk.indexOf('if (ctx.askMode === "apagado") return;')).toBeLessThan(autoAsk.indexOf("sendChatbyReply("));
    // lib/chatby-api.ts solo escribe para que una persona responda desde la
    // ficha (MOM §25, «Chatby», 02-11-2026): las dos llamadas de sendChatbyReply.
    const api = read("lib/chatby-api.ts");
    expect(api).not.toMatch(/method:\s*"(PUT|PATCH|DELETE)"/);
    const writes = [...api.matchAll(/\$\{CHATBY_API_BASE\}\/subscriber\/([a-z-]+)`,\s*\n\s*"/g)].map((m) => m[1]);
    expect(writes).toEqual(["send-content", "pause-bot"]);
  });

  it("sin la 0297 no hace nada", () => {
    expect(server).toContain("isMissingTable(error)");
    expect(route).toContain('skipped: "sin_migracion_0297"');
  });

  it("el cron pide CRON_SECRET y no escribe fuera de producción", () => {
    expect(route).toContain("internalAuthorized(req)");
    expect(route).toContain('process.env.VERCEL_ENV !== "production"');
    const cron = JSON.parse(read("vercel.json")) as { crons: { path: string; schedule: string }[] };
    expect(cron.crons.find((c) => c.path === "/api/cron/chatby-autoconfirm")?.schedule).toBe("9,19,29,39,49,59 * * * *");
  });

  it("la migración nace encendida con 20 guías por día, y no para las tiendas cliente (§29.15.1)", () => {
    expect(migration).toContain("enabled            boolean not null default true");
    expect(migration).toContain("daily_cap          integer not null default 20");
    expect(migration).toContain("logistics_service_agreements");
    // No guarda la conversación: ni texto ni dirección.
    expect(migration).not.toMatch(/\b(text_body|message_text|address)\b\s+text/);
  });

  it("el MOM lo cuenta", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    expect(mom).toContain("#### Confirmó por Chatby (decisión del owner, 01-11-2026)");
    expect(mom).toContain("`/api/cron/chatby-autoconfirm`");
    expect(mom).toContain("`chatby_auto_settings`");
  });

  it("el MOM cuenta la dirección completa del 08-11-2026, sin estados nuevos", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    expect(mom).toContain("**el nombre de la calle y su número aunque no diga «calle»** (owner, 08-11-2026)");
    expect(mom).toContain("**la urbanización, el AA.HH., la APV, la asociación o la calle con su código corto de manzana y lote** (owner, 08-11-2026)");
    expect(mom).toContain("**«Magisterial III y 501» queda para la asesora**");
    expect(mom).toContain("la coordenada sigue pidiendo el **edificio** en Google (`ROOFTOP`, más abajo)");
    const deploy = read("DEPLOY.md");
    const title =
      "### 08-11-2026 · Confirmación por Chatby: direcciones con número sin «calle» y lotes cortos cuentan como completas (sin migración, MOM §6.1)";
    expect(deploy).toContain(title);
    const body = deploy.slice(deploy.indexOf(title), deploy.indexOf("\n### ", deploy.indexOf(title) + 10));
    expect(body).toContain("**Sin migración**");
    expect(body).toContain("**Qué mirar después.**");
    expect(body).toContain("**Marcha atrás.**");
  });
});
