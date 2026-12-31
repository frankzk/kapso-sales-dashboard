// La guía que el agente de IA crea por su cuenta (MOM §42.15): qué se comprueba
// en el chat, con qué ubicación sale y qué pedidos entran en la lista. Los
// mensajes son inventados, con la forma de los que escriben las clientas.
import { describe, expect, it } from "vitest";
import {
  AGENT_CHAT_SALE_MAX_HOURS,
  AGENT_CONFIRMATION_MAX_DAYS,
  AGENT_CONFIRMATION_PROBLEMS,
  AGENT_ORDER_PROBLEMS,
  agentChatMessages,
  mergeChatbyChats,
  agentConfirmationNote,
  agentGuidePoint,
  agentOrderBlock,
  asksForChange,
  asksToCloseSale,
  choosesHowToPay,
  asksToConfirm,
  asksWhenItArrives,
  assertsConfirmation,
  buttonConfirmsOrder,
  confirmationExcerpt,
  evaluateAgentConfirmation,
  isChatSale,
  isCourtesyReaction,
  isPlainYes,
  plainWords,
  talksAboutAnotherTime,
  type AgentConfirmationInput,
  type AgentGuideFacts,
} from "@/lib/agent-guide-confirmation";
import { AGENT_GUIDE_TRANSIENT_CODES, agentGuideMissing, selectAgentGuideQueue, type AgentGuideQueueCheck, type AgentGuideQueueRow } from "@/lib/agent-guide-queue";
import { CHATBY_MESSAGES_LIMIT, type ChatbyMessage } from "@/lib/chatby-conversation";
import type { ConversationMessage } from "@/lib/kapso";

const NOW = new Date("2026-12-27T18:00:00Z");
const CREATED = "2026-12-26T15:00:00Z";
const ORDER = "#KP300001";

let seq = 0;
const at = (minutes: number) => new Date(Date.parse(CREATED) + minutes * 60_000).toISOString();
function chatby(kind: ChatbyMessage["kind"], minutes: number | null, text: string, over: Partial<ChatbyMessage> = {}): ChatbyMessage {
  return {
    id: `c${++seq}`, kind, at: minutes === null ? null : at(minutes), text,
    template: null, button: false, media: null, mediaUrl: null, error: false, agent: null, location: null, ...over,
  };
}
function kapso(dir: ConversationMessage["dir"], minutes: number, text: string, over: Partial<ConversationMessage> = {}): ConversationMessage {
  return { id: `k${++seq}`, dir, t: Date.parse(at(minutes)), text, mediaKind: null, mediaUrl: null, status: null, ...over };
}

function judge(chat: ChatbyMessage[], quote: string, over: Partial<AgentConfirmationInput> & { kapso?: ConversationMessage[] } = {}) {
  const { kapso: k, ...rest } = over;
  return evaluateAgentConfirmation({
    messages: agentChatMessages(chat, k ?? []),
    ref: { quote },
    orderName: ORDER,
    orderCreatedAt: CREATED,
    totalAmount: 178,
    order: { address: "Jr. Los Olivos 245", reference: null, district: "Yanahuara", province: "Arequipa", region: "Arequipa" },
    otherOrders: [],
    now: NOW,
    ...rest,
  });
}
const codeOf = (v: ReturnType<typeof judge>) => (v.ok ? "ok" : v.code);

const ASK = () => chatby("bot", 5, `Hola, ¿confirmas tu pedido ${ORDER} por S/ 178.00?`);

describe("el mensaje dice que confirma", () => {
  it("afirmaciones, preguntas y aplazamientos", () => {
    for (const t of ["Confirmo mi pedido", "Hola buenas tardes, confirmo", "Quiero confirmar mi pedido", "Confirmado", "Ya lo confirmé", "Confirmo mi pedido, ¿cuándo llega?", "Solo quiero confirmar mi pedido"]) {
      expect(assertsConfirmation(t), t).toBe(true);
    }
    for (const t of ["¿Cómo confirmo?", "como confirmo", "Todavía no confirmo", "¿Está confirmado?", "No confirmo nada", "Confirmo que no lo pedí", "Gracias", "sin confirmar"]) {
      expect(assertsConfirmation(t), t).toBe(false);
    }
  });

  it("un sí, sin nada más", () => {
    for (const t of ["Sí", "Si por favor", "Es correcto.", "Así es", "Lo quiero", "Envíelo por favor", "De acuerdo", "Conforme, gracias"]) expect(isPlainYes(t), t).toBe(true);
    for (const t of ["Ok", "Gracias", "Listo", "Si pero en azul", "Si no hay problema", "Sí, el lunes", ""]) expect(isPlainYes(t), t).toBe(false);
  });

  it("«envíalo» vale igual de tú, de usted o de ustedes, pero solo si no dice nada más", () => {
    for (const t of ["Envíalo ya", "envialo", "Envíamelo por favor", "Mándalo", "Mándamela ya", "Envíelos", "Envíenmelo", "Mándenlo, gracias"]) expect(isPlainYes(t), t).toBe(true);
    for (const t of ["No lo envíes", "No envíalo", "Envíalo a mi trabajo", "Envíalo mañana", "¿Ya lo enviaste?", "Envía", "Mándame fotos", "Enviarlo"]) expect(isPlainYes(t), t).toBe(false);
  });

  it("lo que pregunta la tienda, otro momento, cambios y la pregunta por la entrega", () => {
    expect(asksToConfirm("¿Confirmas tu pedido?")).toBe(true);
    expect(asksToConfirm("Tu pedido fue registrado")).toBe(false);
    expect(talksAboutAnotherTime("Le confirmo en la tarde")).toBe(true);
    expect(talksAboutAnotherTime("Buenas tardes, confirmo mi pedido")).toBe(false);
    // Una calle no es un día.
    expect(talksAboutAnotherTime("Confirmo mi pedido\nDirección: Calle Domingo Savio 120")).toBe(false);
    expect(asksForChange("Quiero en vez de azul, negro")).toBe(true);
    expect(asksForChange("Disculpa solo la crema")).toBe(true);
    expect(asksForChange("Solo quiero confirmar mi pedido")).toBe(false);
    expect(asksForChange("Confirmo\nDirección: Av. Cambio Puente 200")).toBe(false);
    expect(asksWhenItArrives("Para cuando estará llegando")).toBe(true);
    expect(asksWhenItArrives("¿Puede llegar mañana? ¿cuándo?")).toBe(false);
  });

  it("preguntar la fecha o la hora no cambia nada; un día o una condición, sí", () => {
    for (const t of [
      "Me confirma la fecha y hora para esperar", "¿Qué fecha y a qué hora llega?", "A qué hora vienen", "Me avisa la hora por favor", "¿Qué día llega?", "¿A qué hora?",
      "¿Y la hora?", "Fecha y hora para esperar por favor", "Quisiera saber la fecha", "Hola, ¿me podría confirmar la fecha y hora de entrega?", "¿Cuál es el horario de entrega?",
      `¿Cuándo llega mi pedido ${ORDER}?`, "¿En qué horario lo traen?",
    ]) expect(asksWhenItArrives(t), t).toBe(true);
    for (const t of [
      "¿A qué hora llegan hoy?", "¿Cuándo llega? Lo necesito para el 31", "¿A qué hora llega? Solo estoy hasta las dos", "¿Cuándo llega? Es que viajo", "Le confirmo la hora",
      "¿Llega antes de Navidad?", "¿A qué hora atienden?", "¿Cuándo puedo devolver el pedido?", "Llámeme una hora antes", "¿A qué hora llega? Estaré fuera", "Buenos días", "¿Cuál es la dirección?",
    ]) expect(asksWhenItArrives(t), t).toBe(false);
  });
});

describe("evaluateAgentConfirmation: lo que vale", () => {
  it("«Confirmo mi pedido» después de la plantilla, aunque el agente cambie tildes y signos", () => {
    const chat = [ASK(), chatby("cliente", 9, "Hola, sí, confirmo mi pedido 🙏")];
    const v = judge(chat, "hola si confirmo mi pedido");
    expect(v).toEqual({ ok: true, confirmation: { channel: "chatby", id: chat[1]!.id, at: chat[1]!.at, excerpt: "Hola, sí, confirmo mi pedido 🙏" } });
  });

  it("un «sí» que contesta a «¿confirmas?», también en Kapso", () => {
    const k = [kapso("outbound", 10, `¿Nos confirmas tu pedido ${ORDER}?`), kapso("inbound", 12, "Sí, es correcto")];
    expect(judge([], "Sí, es correcto", { kapso: k })).toMatchObject({ ok: true, confirmation: { channel: "kapso", id: k[1]!.id } });
  });

  it("después puede agradecer, mandar su ubicación, un sticker o preguntar cuándo llega", () => {
    const chat = [ASK(), chatby("cliente", 9, "Confirmo mi pedido"), chatby("cliente", 10, "Muchas gracias"), chatby("cliente", 11, "Para cuando estará llegando?"), chatby("cliente", 12, "Ubicación", { location: { lat: -16.39, lng: -71.54 } })];
    // Kapso le pone su propio texto al sticker.
    for (const text of ["", "Sticker attached (sticker_1.webp) [Size: 52.2 KB | Type: image/webp] URL: https://kapso.example/s.webp"]) {
      expect(judge(chat, "Confirmo mi pedido", { kapso: [kapso("inbound", 20, text, { mediaKind: "sticker" })] }).ok, text).toBe(true);
    }
    // Lo que sí trae algo que leer, no.
    expect(codeOf(judge(chat, "Confirmo mi pedido", { kapso: [kapso("inbound", 20, "Audio attached (audio_1.ogg)", { mediaKind: "audio" })] }))).toBe("mensaje_posterior");
  });

  it("después puede reaccionar con 👍, ❤️ o 🙏; otra reacción la lee una persona (30-12-2026)", () => {
    const chat = [ASK(), chatby("cliente", 9, "Confirmo mi pedido")];
    const react = (emoji: string, minutes = 20) => kapso("inbound", minutes, `Reacted with ${emoji} to message wamid.PRUEBA123`);
    for (const e of ["👍", "👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿", "❤️", "❤", "🙏", "🙏🏽"]) {
      expect(isCourtesyReaction(e), e).toBe(true);
      expect(judge(chat, "Confirmo mi pedido", { kapso: [react(e)] }).ok, e).toBe(true);
    }
    for (const e of ["👎", "👎🏻", "😡", "😂", "🤔", "🥱", "😢", "❤️‍🩹", "💔", "🎉"]) {
      expect(isCourtesyReaction(e), e).toBe(false);
      expect(codeOf(judge(chat, "Confirmo mi pedido", { kapso: [react(e)] })), e).toBe("mensaje_posterior");
    }
    // No tapa lo que escriba después, y no confirma: ni citada ni en lugar del «sí».
    expect(codeOf(judge(chat, "Confirmo mi pedido", { kapso: [react("👍"), kapso("inbound", 25, "Ya no lo quiero")] }))).toBe("rechazo");
    expect(codeOf(judge(chat, "Confirmo mi pedido", { kapso: [react("👍"), kapso("inbound", 25, "¿Es original?")] }))).toBe("mensaje_posterior");
    const only = [kapso("outbound", 10, `¿Nos confirmas tu pedido ${ORDER}?`), react("👍", 12)];
    expect(codeOf(judge([], only[1]!.text, { kapso: only }))).toBe("no_confirma");
    expect(codeOf(judge([], "👍", { kapso: only }))).toBe("falta_confirmacion");
  });

  it("después puede apurar el envío: «Hola», «Envíalo ya» (el caso del 27-12-2026)", () => {
    const chat = [ASK(), chatby("cliente", 9, "Confirmo mi pedido"), chatby("cliente", 20, "Hola"), chatby("cliente", 21, "Envíalo ya")];
    expect(judge(chat, "Confirmo mi pedido").ok).toBe(true);
    // Con algo más, la sigue leyendo una persona.
    expect(codeOf(judge([...chat, chatby("cliente", 22, "Envíalo a la casa de mi hermana")], "Confirmo mi pedido"))).toBe("mensaje_posterior");
  });

  it("después puede preguntar la fecha y la hora (el caso del 27-12-2026)", () => {
    const chat = [ASK(), chatby("cliente", 9, "Confirmo mi pedido"), chatby("cliente", 20, "Me confirma la fecha y hora para esperar")];
    expect(judge(chat, "Confirmo mi pedido").ok).toBe(true);
    expect(codeOf(judge([...chat, chatby("cliente", 22, "Que sea a las 5")], "Confirmo mi pedido"))).toBe("mensaje_posterior");
  });

  it("el botón «Confirmar pedido» de la plantilla, en Chatby y en Kapso", () => {
    const press = (minutes = 9) => chatby("cliente", minutes, "Confirmar pedido", { button: true });
    const chat = [ASK(), press(), chatby("bot", 10, "¡Gracias! Mándanos tu ubicación"), chatby("cliente", 12, "¿A qué hora llega?")];
    expect(judge(chat, "Confirmar pedido")).toEqual({
      ok: true,
      confirmation: { channel: "chatby", id: chat[1]!.id, at: chat[1]!.at, excerpt: "Confirmar pedido", button: true },
    });
    // Kapso lo entrega como un texto cualquiera.
    const k = [kapso("outbound", 10, `¿Nos confirmas tu pedido ${ORDER}?`), kapso("inbound", 12, "Confirmar pedido")];
    expect(judge([], "Confirmar pedido", { kapso: k })).toMatchObject({ ok: true, confirmation: { channel: "kapso", button: true } });
    // Uno escrito no lleva la marca.
    expect(judge([ASK(), chatby("cliente", 9, "Confirmo mi pedido")], "Confirmo mi pedido")).not.toHaveProperty("confirmation.button");
  });

  it("al confirmar se busca el mismo mensaje por su id", () => {
    const chat = [ASK(), chatby("cliente", 9, "Confirmo mi pedido")];
    const messages = agentChatMessages(chat, []);
    expect(judge(chat, "", { messages, ref: { channel: "chatby", id: chat[1]!.id } }).ok).toBe(true);
    expect(codeOf(judge(chat, "", { messages, ref: { channel: "kapso", id: chat[1]!.id } }))).toBe("mensaje_no_encontrado");
  });
});

describe("mergeChatbyChats: la clienta que escribe desde dos celulares", () => {
  const at = (day: number, i = 0) => new Date(Date.UTC(2026, 11, day, 12, i)).toISOString();
  const m = (id: string, when: string | null) => ({ id, kind: "cliente", at: when, text: id }) as unknown as ChatbyMessage;
  const full = (id: string, day: number) => Array.from({ length: CHATBY_MESSAGES_LIMIT }, (_, i) => m(`${id}${i}`, at(day, i)));
  const ids = (chats: ChatbyMessage[][]) => mergeChatbyChats(chats).map((x) => x.id);

  it("con un solo chat no toca nada; con dos cortos, los junta", () => {
    expect(ids([])).toEqual([]);
    expect(mergeChatbyChats([full("a", 26)])).toHaveLength(CHATBY_MESSAGES_LIMIT);
    expect(ids([[m("a", at(20))], [m("b", at(26)), m("c", null)]])).toEqual(["a", "b", "c"]);
  });

  it("si uno vino lleno, lo anterior a su primer mensaje no se cuenta en ninguno", () => {
    const out = ids([[m("viejo", at(20)), m("nuevo", at(27))], full("b", 26)]);
    expect(out).toHaveLength(CHATBY_MESSAGES_LIMIT + 1);
    expect(out).toContain("nuevo");
    expect(out).not.toContain("viejo");
    // Con los dos llenos manda el que empieza más tarde.
    expect(ids([full("a", 25), full("b", 26)]).every((x) => x.startsWith("b"))).toBe(true);
  });
});

describe("evaluateAgentConfirmation: lo que no", () => {
  const c = (text: string, over: Partial<ChatbyMessage> = {}) => chatby("cliente", 9, text, over);
  const cases: [string, ChatbyMessage[], string, string][] = [
    ["no está en el chat", [ASK(), c("Hola")], "Confirmo mi pedido", "mensaje_no_encontrado"],
    ["cita vacía", [ASK(), c("Hola")], " … ", "falta_confirmacion"],
    ["lo escribió la tienda", [chatby("equipo", 9, "La clienta confirmó su pedido")], "La clienta confirmó su pedido", "no_es_de_la_clienta"],
    ["otro botón", [ASK(), c("Confirmar dirección", { button: true })], "Confirmar dirección", "otro_boton"],
    ["el botón que hizo el pedido", [chatby("cliente", -0.1, "Confirmar pedido", { button: true })], "Confirmar pedido", "boton_de_la_compra"],
    ["el botón de otra plantilla", [ASK(), chatby("bot", 7, "¿Confirmas tu pedido #AUR900111?"), c("Confirmar pedido", { button: true })], "Confirmar pedido", "otro_pedido"],
    ["el botón y después un cambio", [ASK(), c("Confirmar pedido", { button: true }), chatby("cliente", 30, "Quiero cambiar el color")], "Confirmar pedido", "pide_cambio"],
    ["el botón y después una duda", [ASK(), c("Confirmar pedido", { button: true }), chatby("cliente", 30, "¿Es original?")], "Confirmar pedido", "mensaje_posterior"],
    ["el botón y después un día", [ASK(), c("Confirmar pedido", { button: true }), chatby("cliente", 30, "Que llegue el lunes")], "Confirmar pedido", "mensaje_posterior"],
    ["el botón y después un rechazo", [ASK(), c("Confirmar pedido", { button: true }), chatby("cliente", 30, "Ya no lo quiero")], "Confirmar pedido", "rechazo"],
    ["un audio con texto", [ASK(), c("Confirmo", { media: "audio" })], "Confirmo", "es_un_adjunto"],
    ["antes del pedido", [chatby("cliente", -30, "Confirmo mi pedido")], "Confirmo mi pedido", "antes_del_pedido"],
    ["sin hora", [chatby("cliente", null, "Confirmo mi pedido")], "Confirmo mi pedido", "antes_del_pedido"],
    ["nombra otro pedido", [ASK(), c("Confirmo mi pedido #AUR900111")], "Confirmo mi pedido #AUR900111", "otro_pedido"],
    ["la tienda preguntó por otro", [ASK(), chatby("bot", 7, "¿Confirmas tu pedido #AUR900111?"), c("Confirmo mi pedido")], "Confirmo mi pedido", "otro_pedido"],
    ["no dice que confirma", [ASK(), c("Hola, una consulta")], "Hola, una consulta", "no_confirma"],
    ["un ok", [ASK(), c("Ok gracias")], "Ok gracias", "no_confirma"],
    ["un sí a otra pregunta", [ASK(), chatby("bot", 6, "¿Eres de Arequipa?"), c("Sí")], "Sí", "no_confirma"],
    ["lo deja para después", [ASK(), c("Mañana le confirmo")], "Mañana le confirmo", "otro_momento"],
    ["pide un día", [ASK(), c("Confirmo mi pedido para el lunes")], "Confirmo mi pedido para el lunes", "otro_momento"],
    ["otro monto", [ASK(), c("Confirmo mi pedido, pagaré S/ 150.00")], "Confirmo mi pedido, pagaré S/ 150.00", "monto_distinto"],
    ["agencia", [ASK(), c("Confirmo mi pedido, lo recojo en Shalom")], "Confirmo mi pedido, lo recojo en Shalom", "pide_agencia"],
    ["un cambio antes", [ASK(), chatby("cliente", 6, "Quiero cambiar el color"), c("Confirmo mi pedido")], "Confirmo mi pedido", "pide_cambio"],
    ["la anuló el equipo", [ASK(), c("Confirmo mi pedido"), chatby("nota", 30, "Anulado a pedido de la clienta")], "Confirmo mi pedido", "anulado_en_chat"],
    ["rechazó después", [ASK(), c("Confirmo mi pedido"), chatby("cliente", 30, "Ya no lo quiero")], "Confirmo mi pedido", "rechazo"],
    ["preguntó algo más", [ASK(), c("Confirmo mi pedido"), chatby("cliente", 30, "¿Tienen en blanco?")], "Confirmo mi pedido", "mensaje_posterior"],
    ["mandó un audio después", [ASK(), c("Confirmo mi pedido"), chatby("cliente", 30, "", { media: "audio" })], "Confirmo mi pedido", "mensaje_posterior"],
  ];
  it.each(cases)("%s", (_name, chat, quote, code) => {
    expect(codeOf(judge(chat, quote))).toBe(code);
  });

  it("una cita parcial no esconde el resto del mensaje", () => {
    const chat = [ASK(), c("Todavía no confirmo mi pedido, ya no lo quiero")];
    expect(codeOf(judge(chat, "confirmo mi pedido"))).toBe("rechazo");
    expect(codeOf(judge([ASK(), c("¿Cómo confirmo mi pedido?")], "confirmo mi pedido"))).toBe("no_confirma");
  });

  it("el rechazo cuenta aunque haya sido en el otro chat o no traiga hora", () => {
    const chat = [ASK(), c("Confirmo mi pedido")];
    expect(codeOf(judge(chat, "Confirmo mi pedido", { kapso: [kapso("inbound", 40, "Quiero anular")] }))).toBe("rechazo");
    expect(codeOf(judge([chatby("cliente", null, "Ya no lo quiero"), ...chat], "Confirmo mi pedido"))).toBe("rechazo");
  });

  it(`a los ${AGENT_CONFIRMATION_MAX_DAYS} días se vuelve a preguntar`, () => {
    const chat = [ASK(), c("Confirmo mi pedido")];
    const later = (days: number) => new Date(Date.parse(chat[1]!.at!) + days * 86_400_000);
    expect(judge(chat, "Confirmo mi pedido", { now: later(7) }).ok).toBe(true);
    expect(codeOf(judge(chat, "Confirmo mi pedido", { now: later(7.1) }))).toBe("mensaje_viejo");
  });

  it("dos pedidos por confirmar: solo si el mensaje o la tienda dicen cuál", () => {
    const bare = [chatby("cliente", 9, "Confirmo mi pedido")];
    expect(judge(bare, "Confirmo mi pedido").ok).toBe(true);
    expect(codeOf(judge(bare, "Confirmo mi pedido", { otherOrders: ["#AUR900111"] }))).toBe("varios_pedidos");
    expect(judge([ASK(), ...bare], "Confirmo mi pedido", { otherOrders: ["#AUR900111"] }).ok).toBe(true);
  });

  it("la dirección que escribió tiene que ser la del pedido", () => {
    const text = `Confirmo mi pedido ${ORDER}\nDirección: Av. Ejército 900, Cayma`;
    const v = judge([ASK(), c(text)], text);
    expect(["direccion_distinta", "destino_distinto"]).toContain(codeOf(v));
    const same = `Confirmo mi pedido ${ORDER}\nDirección: Jr. Los Olivos 245, Yanahuara`;
    expect(judge([ASK(), c(same)], same).ok).toBe(true);
    // Un número pegado al distrito es un error de tecleo (#KP218197).
    expect(judge([ASK(), c(`${same}99`)], `${same}99`).ok).toBe(true);
  });

  it("lo que no se ve no autoriza: un mensaje raro de Kapso, o Chatby que no llega hasta la confirmación", () => {
    const chat = [ASK(), c("Confirmo mi pedido")];
    expect(codeOf(judge(chat, "Confirmo mi pedido", { kapso: [kapso("inbound", 40, "")] }))).toBe("mensaje_posterior");
    const k = [kapso("inbound", 9, "Confirmo mi pedido")];
    const many = Array.from({ length: CHATBY_MESSAGES_LIMIT }, (_, i) => chatby("bot", 60 + i, "Aviso"));
    expect(codeOf(judge(many, "Confirmo mi pedido", { kapso: k }))).toBe("mensaje_posterior");
    expect(judge(many.slice(1), "Confirmo mi pedido", { kapso: k }).ok).toBe(true);
  });

  it("con el botón no se sabe cuál de sus dos pedidos: lo decide una persona", () => {
    const chat = [ASK(), c("Confirmar pedido", { button: true })];
    expect(codeOf(judge(chat, "Confirmar pedido", { otherOrders: ["#AUR900111"] }))).toBe("varios_pedidos");
  });

  it("con el botón, la dirección que haya escrito antes también tiene que ser la del pedido", () => {
    const press = c("Confirmar pedido", { button: true });
    expect(["direccion_distinta", "destino_distinto"]).toContain(codeOf(judge([ASK(), chatby("cliente", 6, "Dirección: Av. Ejército 900, Cayma"), press], "Confirmar pedido")));
    expect(judge([ASK(), chatby("cliente", 6, "Dirección: Jr. Los Olivos 245, Yanahuara"), press], "Confirmar pedido").ok).toBe(true);
  });

  it("solo cuenta el botón de un minuto o más después del pedido", () => {
    expect(buttonConfirmsOrder("2026-12-26T14:59:55Z", CREATED)).toBe(false);
    expect(buttonConfirmsOrder("2026-12-26T15:00:09Z", CREATED)).toBe(false);
    expect(buttonConfirmsOrder("2026-12-26T15:01:00Z", CREATED)).toBe(true);
    for (const missing of [null, undefined, "", "ayer"]) {
      expect(buttonConfirmsOrder(missing, CREATED)).toBe(false);
      expect(buttonConfirmsOrder("2026-12-26T16:00:00Z", missing)).toBe(false);
    }
  });

  it("cada «no» tiene su motivo escrito", () => {
    for (const text of [...Object.values(AGENT_CONFIRMATION_PROBLEMS), ...Object.values(AGENT_ORDER_PROBLEMS)]) expect(text.length).toBeGreaterThan(20);
  });
});

describe("la venta que se cerró por chat (owner, 28-12-2026)", () => {
  // El bot pregunta, ella acepta y dos minutos después se registra el pedido.
  const CLOSE = (minutes = -4) => kapso("outbound", minutes, "Resumen: 1 crema, S/ 178.00, Jr. Los Olivos 245. ¿Confirmamos tu pedido?");
  const yes = (text = "Si claro", minutes = -2) => kapso("inbound", minutes, text);
  const sale = (k: ConversationMessage[], quote: string, over: Partial<AgentConfirmationInput> = {}, chat: ChatbyMessage[] = []) =>
    judge(chat, quote, { salesChannel: "chatbot", ...over, kapso: k });

  it("solo el bot y las asesoras; ni la web ni el bot de carritos", () => {
    expect(["chatbot", "asesora"].every(isChatSale)).toBe(true);
    for (const c of ["web_formulario", "web_carrito", "bot_carritos", "catalogo", "otro", null, undefined]) expect(isChatSale(c), String(c)).toBe(false);
  });

  it("vale el «sí» con el que aceptó antes de que existiera el pedido, y queda dicho", () => {
    const k = [CLOSE(), yes(), kapso("outbound", 1, `Listo, tu pedido ${ORDER} ha sido reservado`), kapso("inbound", 2, "Muchas gracias")];
    expect(sale(k, "Si claro")).toEqual({ ok: true, confirmation: { channel: "kapso", id: k[1]!.id, at: at(-2), excerpt: "Si claro", sale: true } });
    expect(sale(k, "Si claro", { salesChannel: "asesora" }).ok).toBe(true);
    expect(codeOf(sale(k, "Si claro", { salesChannel: "web_carrito" }))).toBe("antes_del_pedido");
    expect(codeOf(sale(k, "Si claro", { salesChannel: null }))).toBe("antes_del_pedido");
  });

  it("y el botón «Confirmar pedido» del bot, que en la web es solo la compra", () => {
    for (const minutes of [-2, -0.05, 0.05]) {
      const k = [CLOSE(-6), kapso("inbound", minutes, "Confirmar pedido")];
      expect(sale(k, "Confirmar pedido"), String(minutes)).toMatchObject({ ok: true, confirmation: { button: true } });
      expect(codeOf(sale(k, "Confirmar pedido", { salesChannel: "web_carrito" }))).toBe("boton_de_la_compra");
    }
  });

  it("el botón del bot llega como «Selected: Confirmar pedido», y vale igual (30-12-2026)", () => {
    const SUMMARY = kapso("outbound", -6, "*Pago:* contraentrega\n\n¿Todo correcto? 👇\nOptions:\n• Confirmar pedido\n• Modificar pedido");
    const tap = (option: string, minutes = -2) => kapso("inbound", minutes, `Selected: ${option}`);
    const k = [SUMMARY, tap("Confirmar pedido"), kapso("outbound", 1, `Listo, tu pedido ${ORDER} ha sido reservado`)];
    // Con el texto de antes, con el que ve ahora el agente y con sus asteriscos o espacios.
    for (const quote of ["Selected: Confirmar pedido", "Confirmar pedido", " selected:  *Confirmar pedido* "]) {
      expect(sale(k, quote), quote).toEqual({ ok: true, confirmation: { channel: "kapso", id: k[1]!.id, at: at(-2), excerpt: "Confirmar pedido", button: true, sale: true } });
    }
    // En la web sigue siendo la compra.
    expect(codeOf(sale(k, "Confirmar pedido", { salesChannel: "web_carrito" }))).toBe("boton_de_la_compra");
    // Los demás botones no confirman, y lo que frena a la confirmación la frena igual.
    for (const option of ["Modificar pedido", "Provincia", "Si, la misma", "2x1 (S/ 149)", "Hablar con asesora"]) expect(sale([SUMMARY, tap(option)], option).ok, option).toBe(false);
    expect(codeOf(sale([...k, tap("Modificar pedido", 5)], "Confirmar pedido"))).toBe("pide_cambio");
    expect(codeOf(sale([...k, tap("Hablar con asesora", 5)], "Confirmar pedido"))).toBe("mensaje_posterior");
    expect(codeOf(sale([...k, kapso("inbound", 5, "Ya no lo quiero")], "Confirmar pedido"))).toBe("rechazo");
    expect(codeOf(sale(k, "Confirmar pedido", { otherOrders: ["#AUR900111"] }))).toBe("varios_pedidos");
    // Modificó, el bot le volvió a preguntar y confirmó: vale lo último.
    expect(sale([SUMMARY, tap("Modificar pedido", -5), kapso("outbound", -4, SUMMARY.text), tap("Confirmar pedido")], "Confirmar pedido").ok).toBe(true);
  });

  it("entre el «sí» y el registro, las reacciones cuentan igual que después del pedido", () => {
    const react = (emoji: string) => kapso("inbound", -5, `Reacted with ${emoji} to message wamid.PRUEBA123`);
    expect(sale([CLOSE(-10), yes("Sí", -9), react("👍🏼")], "Sí").ok).toBe(true);
    expect(codeOf(sale([CLOSE(-10), yes("Sí", -9), react("👎")], "Sí"))).toBe("mensaje_posterior");
  });

  it("lo que se conversó antes de aceptar no cuenta: colores, precios, un «no gracias»", () => {
    const k = [kapso("inbound", -20, "Quiero cambiar el color, mejor en azul"), kapso("inbound", -15, "No quiero la promo"), kapso("inbound", -12, "¿Es original?"), CLOSE(), yes()];
    expect(sale(k, "Si claro").ok).toBe(true);
  });

  it("entre el «sí» y el registro puede mandar sus datos y su ubicación", () => {
    const data = [kapso("inbound", -8, "María Prueba, Jr. Los Olivos 245, frente al parque"), kapso("inbound", -7, "", { location: { lat: -16.39, lng: -71.54 } } as Partial<ConversationMessage>)];
    expect(sale([CLOSE(-10), yes("Sí", -9), ...data], "Sí").ok).toBe(true);
    // Los mismos datos después del pedido los lee una persona, como siempre.
    expect(codeOf(sale([CLOSE(-10), yes("Sí", -9), kapso("inbound", 5, "María Prueba, Jr. Las Flores 900")], "Sí"))).toBe("mensaje_posterior");
  });

  const no: [string, ConversationMessage[], string, Partial<AgentConfirmationInput>, string][] = [
    ["un sí a otra pregunta", [kapso("outbound", -4, "¿Me confirmas si eres de Arequipa?"), yes("Sí")], "Sí", {}, "no_confirma"],
    ["un sí a la dirección", [kapso("outbound", -4, "¿Confirmas tu dirección para el pedido?"), yes("Sí")], "Sí", {}, "no_confirma"],
    ["un sí a la talla, con el pedido nombrado antes", [kapso("outbound", -4, "Para confirmar tu pedido, ¿eres talla M?"), yes("Sí")], "Sí", {}, "no_confirma"],
    ["la talla no es un sí", [CLOSE(), yes("Si en talla M")], "Si en talla M", {}, "no_confirma"],
    ["la forma de pago tampoco", [CLOSE(), yes("Al recibir")], "Al recibir", {}, "no_confirma"],
    ["más de un día antes", [CLOSE(-25 * 60), yes("Si claro", -24 * 60 - 1)], "Si claro", {}, "antes_del_pedido"],
    ["se arrepintió antes de que se registrara", [CLOSE(-10), yes("Sí", -9), kapso("inbound", -5, "Mejor ya no lo quiero")], "Sí", {}, "rechazo"],
    ["y si fue después", [CLOSE(), yes(), kapso("inbound", 30, "Quiero anular")], "Si claro", {}, "rechazo"],
    ["lo está pensando", [CLOSE(-10), yes("Sí", -9), kapso("inbound", -5, "Déjeme consultarlo con mi esposo")], "Sí", {}, "mensaje_posterior"],
    ["pregunta algo más", [CLOSE(-10), yes("Sí", -9), kapso("inbound", -5, "¿Tiene garantía?")], "Sí", {}, "mensaje_posterior"],
    ["pide un día", [CLOSE(-10), yes("Sí", -9), kapso("inbound", -5, "Que llegue el lunes")], "Sí", {}, "mensaje_posterior"],
    ["un audio", [CLOSE(-10), yes("Sí", -9), kapso("inbound", -5, "", { mediaKind: "audio" })], "Sí", {}, "mensaje_posterior"],
    ["cambió algo", [CLOSE(-10), yes("Sí", -9), kapso("inbound", -5, "Quiero agregar otro")], "Sí", {}, "pide_cambio"],
    ["habló de agencia antes de aceptar", [kapso("inbound", -30, "Lo recojo en la agencia Shalom"), CLOSE(), yes()], "Si claro", {}, "pide_agencia"],
    ["otro monto", [CLOSE(), yes("Sí, confirmo mi pedido por S/ 150.00")], "Sí, confirmo mi pedido por S/ 150.00", {}, "monto_distinto"],
    ["otro pedido por confirmar", [CLOSE(), yes()], "Si claro", { otherOrders: ["#AUR900111"] }, "varios_pedidos"],
    ["la tienda hablaba de otro pedido", [kapso("outbound", -40, "Tu pedido #AUR900111 va en camino"), CLOSE(), yes()], "Si claro", {}, "otro_pedido"],
    ["otro pedido registrado entre el sí y este", [CLOSE(-90), yes("Si claro", -80)], "Si claro", { previousOrdersAt: [at(-75)] }, "varios_pedidos"],
  ];
  it.each(no)("no vale: %s", (_name, k, quote, over, code) => {
    expect(codeOf(sale(k, quote, over))).toBe(code);
  });

  it("un pedido de antes del «sí» no estorba, ni lo que se habló de él hace días", () => {
    const k = [kapso("outbound", -3 * 24 * 60, "Tu pedido #AUR900111 fue entregado"), CLOSE(), yes()];
    expect(sale(k, "Si claro", { previousOrdersAt: [at(-20 * 60)] }).ok).toBe(true);
  });

  it("qué pregunta cierra la venta", () => {
    for (const t of [
      "¿Confirmamos tu pedido?", "Total S/ 129.00\n¿Confirmas tu pedido por S/ 129.00?", "Son S/ 129.00 al recibir. Confirmas la compra?", "Todo listo 🙌 ¿Lo confirmamos?", "¿Todo correcto, confirmas?",
      "¿Deseas confirmar el pedido? 😊", "Responde SÍ para confirmar tu pedido",
      // Las de verdad, del bot de Kapso y de las asesoras (29-12-2026).
      "¿Confirmas y registro tu pedido? 😊", "¿Confirmas y lo registro?", "¿Confirmas para dejártelo registrado? 😊", "¿Confirmas para registrar tu pedido?", "¿Todo correcto para registrarlo?",
      "*Me confirmas si deseas continuar con tu pedido?*", "*Me confirmas para programar tu pedido?*", "¿Confirmas que avanzamos con este pedido?", "¿Confirmas el resumen para registrar tu pedido y asegurar tu promo 2x1?",
      "¿Confirmamos entonces tu pedido para programar el despacho?", "¿Confirmas *tu pedido*?", "*Me confirmas?*",
      "*Pago:* contraentrega (efectivo, yape)\n\n¿Todo correcto? 👇\nOptions:\n• Confirmar pedido\n• Modificar pedido",
    ]) expect(asksToCloseSale(t), t).toBe(true);
    for (const t of [
      "¿Me confirmas tu distrito?", "¿Confirmas tu dirección?", "¿Me confirmas si eres de Puno?", "Para confirmar tu pedido, ¿cuál es tu talla?", "¿Confirmamos tu pedido? ¿Cuál es tu DNI?", "Tu pedido fue confirmado",
      "¿Lo registramos como Puno, Puno?", "",
      "¿Te lo separamos?", "¿Me confirmas tu distrito para registrar tu pedido?", "¿Me confirmas tus datos para dejarlo listo?", "¿Me confirmas estos datos?", "¿Me confirmas tu nombre completo y registro tu pedido?",
      "¿Todo correcto?", "¿Todo bien con tu entrega?\nOptions:\n• Sí\n• No",
      "¿Confirmas que coordinamos la entrega a este mismo número?", "*Me confirmas si esta es la agencia donde recibes tu pedido?*", "¿Me confirmas si estás en *Lima* o en *provincia* para dejártelo listo?",
    ]) expect(asksToCloseSale(t), t).toBe(false);
  });

  it("también vale elegir con qué paga, si contesta al cierre o a cómo va a pagar (#AUR904087)", () => {
    const SUMMARY = "Resumen: 1 crema, S/ 178.00\n*Pago:* contraentrega (al recibir: efectivo, yape, tarjeta, plin o transferencia)\n\n¿Confirmas y registro tu pedido? 😊";
    const asks = (text: string) => kapso("outbound", -4, text);
    expect(sale([asks(SUMMARY), yes("Efectivo gracias")], "Efectivo gracias")).toMatchObject({ ok: true, confirmation: { excerpt: "Efectivo gracias", sale: true, payment: true } });
    for (const q of ["¿Cómo vas a pagar?", "¿Pagas en efectivo o con Yape?", "¿Efectivo o Yape?", "¿Con qué deseas pagar?"]) expect(sale([asks(q), yes("Con yape por favor")], "Con yape por favor").ok, q).toBe(true);
    // Un «sí» a cómo paga no dice nada, y los datos o el adelanto son otra cosa.
    expect(codeOf(sale([asks("¿Pagas en efectivo o con Yape?"), yes("Sí")], "Sí"))).toBe("no_confirma");
    for (const q of ["¿Te lo separamos?", "¿A qué distrito te lo enviamos?", "¿Cómo vas a pagar el adelanto?", "Elige cómo pagar 👇", "Aceptamos efectivo o Yape."]) {
      expect(codeOf(sale([asks(q), yes("Efectivo gracias")], "Efectivo gracias")), q).toBe("no_confirma");
    }
    // Lo que frena a un «sí» lo frena igual.
    expect(codeOf(sale([asks(SUMMARY), yes("Efectivo", -3), yes("Mejor ya no lo quiero", -2)], "Efectivo"))).toBe("rechazo");
    expect(codeOf(sale([asks(SUMMARY), yes("Efectivo", -3), yes("¿Es original?", -2)], "Efectivo"))).toBe("mensaje_posterior");
    expect(codeOf(sale([asks(SUMMARY), yes("Efectivo", -25 * 60)], "Efectivo"))).toBe("antes_del_pedido");
    expect(codeOf(sale([asks(SUMMARY), yes("Efectivo")], "Efectivo", { previousOrdersAt: [at(-1)] }))).toBe("varios_pedidos");
    // En la web, y después de hecho el pedido, no.
    expect(codeOf(sale([asks(SUMMARY), yes("Efectivo")], "Efectivo", { salesChannel: "web_formulario" }))).toBe("antes_del_pedido");
    expect(codeOf(sale([kapso("outbound", 4, SUMMARY), yes("Efectivo", 5)], "Efectivo"))).toBe("no_confirma");
  });

  it("qué es elegir el pago y qué no", () => {
    for (const t of ["Efectivo", "Efectivo gracias", "Yape", "con yape al recibir", "Pago con yape, contra entrega", "Lo pagaré en efectivo", "Sí, en efectivo", "Yape o plin"]) expect(choosesHowToPay(t), t).toBe(true);
    for (const t of ["Ahí le yapeo", "No tengo yape", "¿Yape?", "A qué número yapeo", "Mañana en efectivo", "Al recibir", "Tengo 50 soles en efectivo", "Gracias", ""]) expect(choosesHowToPay(t), t).toBe(false);
  });

  it("la nota y el motivo lo explican", () => {
    const paid = agentConfirmationNote({ confirmation: { channel: "kapso", id: "k1", at: at(-2), excerpt: "Efectivo gracias", sale: true, payment: true }, agent: "Grok", orderName: ORDER, location: false });
    expect(paid).toContain("«Efectivo gracias». Con eso cerró la venta por chat, eligiendo cómo pagar, antes de que se registrara el pedido.");
    const note = agentConfirmationNote({ confirmation: { channel: "kapso", id: "k1", at: at(-2), excerpt: "Si claro", sale: true }, agent: "Grok", orderName: ORDER, location: false });
    expect(note).toContain("«Si claro». Con eso cerró la venta por chat, antes de que se registrara el pedido. Lo encontró el agente de IA «Grok»");
    expect(AGENT_CONFIRMATION_PROBLEMS.antes_del_pedido).toContain(`en las ${AGENT_CHAT_SALE_MAX_HOURS} horas previas al pedido`);
  });

  it("en la lista van con las del botón: después de los que escribieron y antes del resto", () => {
    const row = (id: string, sales_channel: string | null, created: string): AgentGuideQueueRow => ({
      order_id: id, store_id: "s1", order_name: `#KP${id}`, order_created_at: created, region: "Arequipa", province: "Arequipa", district: "Yanahuara", address: "Jr. Los Olivos 245", reference: null,
      order_total: 178, payment_state: "sin_pago", customer_phone: "51900000001", latitude: null, longitude: null, geo_source: "ubigeo", dispatch_scheduled_on: null, sales_channel,
    });
    const rows = [row("web", "web_formulario", "2026-12-27T10:00:00Z"), row("bot", "chatbot", "2026-12-25T10:00:00Z"), row("escribio", "web_formulario", "2026-12-24T10:00:00Z")];
    const checks = new Map<string, AgentGuideQueueCheck>([["escribio", { outcome: "para_asesora", reason: "sin_ubicacion", evidence: null, checked_at: "2026-12-26T12:00:00Z" }]]);
    expect(selectAgentGuideQueue({ rows, checks, done: new Set(), resting: new Set() }).items.map((i) => i.row.order_id)).toEqual(["escribio", "bot", "web"]);
  });
});

describe("lo que queda escrito", () => {
  const facts = (over: { master?: Partial<AgentGuideFacts["candidate"]["master"]>; order?: Partial<AgentGuideFacts["candidate"]["order"]> } & Partial<AgentGuideFacts> = {}): AgentGuideFacts => {
    const { master, order, ...rest } = over;
    return {
      candidate: {
        master: {
          order_id: "o1", store_id: "s1", macro_stage: "por_confirmar", macro_substage: "sin_llamar", shipping_mode: null, coverage: "contraentrega",
          region: "Arequipa", province: "Arequipa", district: "Yanahuara", address: "Jr. Los Olivos 245", reference: null, payment_state: "sin_pago",
          customer_phone: "51900000001", ...master,
        } as AgentGuideFacts["candidate"]["master"],
        order: { name: ORDER, created_at: CREATED, cancelled_at: null, total_amount: 178, total_refunded: 0, currency: "PEN", shopify_note: null, ...order } as AgentGuideFacts["candidate"]["order"],
        contactNotes: [],
      },
      scheduledOn: null,
      hasShalomDraft: false,
      point: { hasCoordinate: true, source: "shopify" },
      otherOrders: [],
      messages: [],
      ...rest,
    };
  };

  it("solo Provincia contraentrega en Por confirmar, sin pago, fecha, agencia ni Shalom", () => {
    expect(agentOrderBlock(facts(), NOW)).toBeNull();
    expect(agentOrderBlock(facts({ master: { macro_stage: "preparacion" } }), NOW)?.code).toBe("etapa");
    expect(agentOrderBlock(facts({ master: { macro_substage: "volver_a_contactar" } }), NOW)?.code).toBe("etapa");
    expect(agentOrderBlock(facts({ master: { region: "Lima", province: "Lima", district: "Surco" } }), NOW)?.code).toBe("no_provincia_cod");
    expect(agentOrderBlock(facts({ master: { payment_state: "parcial" } }), NOW)?.code).toBe("con_pago");
    expect(agentOrderBlock(facts({ master: { address: "Recojo en agencia Shalom" } }), NOW)?.code).toBe("agencia");
    expect(agentOrderBlock(facts({ order: { cancelled_at: CREATED } }), NOW)?.code).toBe("pedido_invalido");
    expect(agentOrderBlock(facts({ order: { created_at: "2026-11-20T00:00:00Z" } }), NOW)?.code).toBe("fuera_de_ventana");
    expect(agentOrderBlock(facts({ scheduledOn: "2026-12-30" }), NOW)?.code).toBe("programado");
    expect(agentOrderBlock(facts({ hasShalomDraft: true }), NOW)?.code).toBe("shalom");
  });

  it("la del pedido si su dirección está completa; si no, la que mandó la clienta", () => {
    const pin = agentChatMessages([chatby("cliente", 20, "Ubicación", { location: { lat: -16.39, lng: -71.54 } })], []);
    const none = { hasCoordinate: false, source: null };
    expect(agentGuidePoint(facts({ messages: pin }))).toEqual({ ok: true, source: "pedido", coordinate: null });
    expect(agentGuidePoint(facts({ messages: pin, point: none }))).toMatchObject({ ok: true, source: "whatsapp", coordinate: expect.stringContaining("-16.39") });
    expect(agentGuidePoint(facts({ point: none }))).toMatchObject({ ok: false, code: "sin_ubicacion" });
    // Con la dirección incompleta, el GPS del pedido es una aproximación: no sirve.
    const incomplete = { address: "Frente al colegio" };
    expect(agentGuidePoint(facts({ master: incomplete }))).toMatchObject({ ok: false, code: "direccion_incompleta" });
    expect(agentGuidePoint(facts({ master: incomplete, messages: pin }))).toMatchObject({ ok: true, source: "whatsapp" });
    // Salvo que una persona ya haya corregido la ubicación.
    expect(agentGuidePoint(facts({ master: incomplete, point: { hasCoordinate: true, source: "manual" } }))).toMatchObject({ ok: true, source: "pedido" });
  });
});

describe("lo que queda escrito", () => {
  it("el extracto no copia la dirección y se corta", () => {
    expect(confirmationExcerpt("Confirmo mi pedido\nDirección: Jr. Los Olivos 245\nReferencia: portón verde\nGracias")).toBe("Confirmo mi pedido Gracias");
    expect(confirmationExcerpt("confirmo ".repeat(60)).length).toBeLessThanOrEqual(160);
    expect(plainWords("  ¡Sí, CONFIRMO! 🙏 ")).toBe("si confirmo");
  });

  it("la nota dice quién lo encontró, dónde y cuándo", () => {
    const note = agentConfirmationNote({ confirmation: { channel: "kapso", id: "k1", at: "2026-12-26T15:09:00Z", excerpt: "Confirmo mi pedido" }, agent: "Grok", orderName: ORDER, location: true });
    expect(note).toContain("Confirmó por WhatsApp (Kapso)");
    expect(note).toContain("«Confirmo mi pedido»");
    expect(note).toContain("Lo encontró el agente de IA «Grok» y Kapta lo comprobó en el chat del pedido #KP300001.");
    expect(note).toContain("ubicación que ella mandó por WhatsApp");
    const button = agentConfirmationNote({ confirmation: { channel: "chatby", id: "c1", at: "2026-12-26T15:09:00Z", excerpt: "Confirmar pedido", button: true }, agent: "Grok", orderName: ORDER, location: false });
    expect(button).toContain("Confirmó por WhatsApp (Chatby): pulsó el botón «Confirmar pedido» del 26-12 a las 10:09.");
  });
});

describe("la lista de trabajo", () => {
  const row = (id: string, over: Partial<AgentGuideQueueRow> = {}): AgentGuideQueueRow => ({
    order_id: id, store_id: "s1", order_name: `#KP${id}`, order_created_at: "2026-12-26T10:00:00Z", region: "Arequipa", province: "Arequipa", district: "Yanahuara",
    address: "Jr. Los Olivos 245", reference: null, order_total: 178, payment_state: "sin_pago", customer_phone: "51900000001",
    latitude: -16.39, longitude: -71.54, geo_source: "shopify", dispatch_scheduled_on: null, ...over,
  });
  const check = (outcome: string, reason: string | null = null, evidence: Record<string, unknown> | null = null): AgentGuideQueueCheck => ({ outcome, reason, evidence, checked_at: "2026-12-26T12:00:00Z" });

  it("primero los que escribieron, después el botón y luego el resto; el más reciente arriba", () => {
    const rows = [row("1"), row("2", { order_created_at: "2026-12-27T10:00:00Z" }), row("3"), row("4")];
    const checks = new Map([["3", check("sin_confirmacion", null, { boton_confirmar_at: "2026-12-26T11:00:00Z" })], ["4", check("para_asesora", "direccion_incompleta")]]);
    const { items } = selectAgentGuideQueue({ rows, checks, done: new Set(), resting: new Set() });
    expect(items.map((i) => i.row.order_id)).toEqual(["4", "3", "2", "1"]);
    // El botón con el que hizo el pedido no adelanta a nadie.
    const purchase = new Map([["3", check("sin_confirmacion", null, { boton_confirmar_at: "2026-12-26T09:59:57Z" })]]);
    expect(selectAgentGuideQueue({ rows, checks: purchase, done: new Set(), resting: new Set() }).items.map((i) => i.row.order_id)).toEqual(["2", "1", "3", "4"]);
  });

  it("fuera: pagados, programados, agencia, rechazos, los ya hechos y los que descansan", () => {
    const rows = [
      row("1"), row("2", { payment_state: "parcial" }), row("3", { dispatch_scheduled_on: "2026-12-30" }), row("4", { address: "Agencia Shalom" }),
      row("5"), row("6"), row("7"), row("8", { customer_phone: null }),
    ];
    const out = selectAgentGuideQueue({ rows, checks: new Map([["5", check("para_asesora", "rechazo")]]), done: new Set(["6"]), resting: new Set(["7", "2"]) });
    expect(out.items.map((i) => i.row.order_id)).toEqual(["1"]);
    expect(out.resting).toBe(1);
  });

  it("dice qué le falta", () => {
    expect(agentGuideMissing(row("1"))).toEqual([]);
    expect(agentGuideMissing(row("1", { latitude: null, longitude: null }))[0]).toContain("No tiene ubicación");
    expect(agentGuideMissing(row("1", { address: "Frente al colegio" }))[0]).toContain("dirección está incompleta");
    expect(agentGuideMissing(row("1", { address: "Frente al colegio", geo_source: "manual" }))).toEqual([]);
  });

  it("un «no» sobre el pedido descansa; uno pasajero no", () => {
    for (const code of ["mensaje_posterior", "pide_cambio", "regla_kapta", "sin_ubicacion", "otro_boton", "boton_de_la_compra"]) expect(AGENT_GUIDE_TRANSIENT_CODES).not.toContain(code);
    for (const code of ["tope_por_minuto", "chat_no_disponible", "mensaje_no_encontrado", "codigo_vencido"]) expect(AGENT_GUIDE_TRANSIENT_CODES).toContain(code);
  });
});
