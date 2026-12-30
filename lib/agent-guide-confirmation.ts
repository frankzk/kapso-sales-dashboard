// La guía que el agente de IA crea POR SU CUENTA (origen «rutina»): qué
// comprueba Kapta antes de dejarlo (MOM §42.15, 27-12-2026). Todo puro; lo que
// se lee de la base, de Chatby y de Kapso lo junta lib/agent-actions-server.ts.
//
// El owner: «Necesito que mis agentes de Grok puedan generar las guías de
// Aliclick cuando ya la confirmación está hecha y expresa».
//
// QUIÉN DECIDE QUÉ. Grok lee la conversación y dice con qué mensaje confirmó la
// clienta: eso es lo que la confirmación automática de Chatby (§6.1) no sabe
// hacer cuando el mensaje no trae el monto y la dirección. Kapta no le cree:
// vuelve a leer el chat, busca ESE mensaje y comprueba lo que se puede
// comprobar sin interpretar. Una duda es un «no» con su motivo, y el pedido
// sigue en Por confirmar para una persona.
//
// También vale el botón «Confirmar pedido» (owner, 27-12-2026), si lo pulsó
// después de hacer el pedido: el que lo hace es la compra.
//
// En una venta que cerró el bot o una asesora por chat, la clienta dice que sí
// ANTES de que exista el pedido: ahí vale ese «sí» (owner, 28-12-2026).
//
// Vale para Provincia contraentrega: Lima no pasa por confirmación y Agencia
// confirma con el pago, no con un mensaje.

import {
  addressMatchesOrder,
  amountMatchesTotal,
  chatbyGuideBlock,
  chatbyGuidePin,
  chatbyOrderSkip,
  confirmationAmountCents,
  customerRejects,
  direccionCompleta,
  isCourtesy,
  limaStamp,
  messageAddress,
  namesAnotherOrder,
  type ChatbyCandidate,
  type ChatbyOrderSkip,
} from "@/lib/chatby-autoconfirm";
import { CHATBY_MESSAGES_LIMIT, chatbyMentionsOrder, type ChatbyMediaKind, type ChatbyMessage } from "@/lib/chatby-conversation";
import { reactionEmoji, tappedOption, type ConversationMessage, type MediaKind } from "@/lib/kapso";
import type { SalesChannel } from "@/lib/sales-channel";
import { esRecojoEnAgencia } from "@/lib/swayp-por-confirmar-auto";

// ---------------------------------------------------------------------------
// Los dos chats en uno
// ---------------------------------------------------------------------------

export type AgentChatChannel = "chatby" | "kapso";

/** Un mensaje de cualquiera de los dos chats, con la forma de Chatby. `reaction`: no escribió, reaccionó a otro con ese emoji. */
export type AgentChatMessage = ChatbyMessage & { channel: AgentChatChannel; reaction?: string };

export const AGENT_CHAT_LABEL: Record<AgentChatChannel, string> = { chatby: "Chatby", kapso: "Kapso" };

const KAPSO_MEDIA: Record<MediaKind, ChatbyMediaKind | null> = {
  image: "imagen",
  audio: "audio",
  video: "video",
  document: "archivo",
  // Un sticker es un gesto, como un emoji: no trae nada que leer.
  sticker: null,
};

/** Solo letras y dígitos, sin tildes ni mayúsculas: dos copias del mismo mensaje dan lo mismo. PURA. */
export function plainWords(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * El botón de la plantilla. Chatby lo marca (`button`); Kapso lo entrega como
 * un texto cualquiera («Selected: Confirmar pedido» si es del bot), así que se
 * reconoce por lo que dice.
 */
const BUTTON_TEXTS = new Set(["confirmar pedido", "confirmar mi pedido"]);

/** Lo que dice el botón que confirma el pedido. «Confirmar dirección» es otra cosa. */
const CONFIRM_BUTTON = /^(?:si )?confirm(?:o|ar)(?: (?:el|mi|este))?(?: (?:pedido|compra|orden))?$/;

function isConfirmButton(m: AgentChatMessage): boolean {
  const words = plainWords(m.text);
  return (m.button || BUTTON_TEXTS.has(words)) && CONFIRM_BUTTON.test(words);
}

/**
 * En los carritos que se completan por Chatby (§6), «Confirmar pedido» es el
 * botón que HACE el pedido: queda pulsado entre 2 y 16 segundos antes de que
 * exista. Ese dice que compró, no que confirmó: 1 de cada 3 se anuló antes de
 * tener guía, el doble que con el botón de la plantilla, que llega minutos
 * después (medido el 27-12-2026). El minuto cubre la diferencia de relojes.
 */
export const AGENT_BUTTON_MIN_AFTER_ORDER_MS = 60_000;

/** ¿El botón es de después de hacer el pedido? Solo ese confirma. PURA. */
export function buttonConfirmsOrder(buttonAt: string | null | undefined, orderCreatedAt: string | null | undefined): boolean {
  const at = Date.parse(buttonAt ?? "");
  const created = Date.parse(orderCreatedAt ?? "");
  return Number.isFinite(at) && Number.isFinite(created) && at - created >= AGENT_BUTTON_MIN_AFTER_ORDER_MS;
}

/**
 * Lo que dijo la clienta, sin lo que Kapso le añade: el «Selected:» de un botón o
 * de una lista, y el «Sticker attached (…)» de un sticker, que no trae texto
 * (30-12-2026: ese «Selected:» hacía que el botón del bot no confirmara). PURA.
 */
function kapsoText(m: ConversationMessage): string {
  if (m.dir !== "inbound") return m.text ?? "";
  if (m.mediaKind === "sticker") return "";
  return tappedOption(m.text) ?? m.text ?? "";
}

function fromKapso(m: ConversationMessage): AgentChatMessage {
  const text = kapsoText(m);
  const reaction = m.dir === "inbound" ? reactionEmoji(text) : null;
  // Un tipo de mensaje que Kapta no conoce llega vacío: no se puede dar por «no
  // dijo nada». Un sticker sí.
  const unreadable = !text.trim() && !m.mediaKind && !m.location;
  return {
    channel: "kapso",
    id: m.id ?? `t${m.t}`,
    // De lo que sale de la tienda, Kapso no distingue el bot de la asesora.
    kind: m.dir === "inbound" ? "cliente" : "bot",
    at: new Date(m.t).toISOString(),
    text: unreadable ? "[mensaje que Kapta no sabe leer]" : text,
    template: m.templateName ?? null,
    button: m.dir === "inbound" && BUTTON_TEXTS.has(plainWords(text)),
    media: m.mediaKind ? KAPSO_MEDIA[m.mediaKind] : null,
    mediaUrl: null,
    error: false,
    agent: null,
    location: m.location ?? null,
    ...(reaction ? { reaction } : {}),
  };
}

/**
 * Las reacciones que no dicen nada nuevo, como el mismo emoji escrito (owner,
 * 30-12-2026). Con cualquier tono de piel. Otra (😡, 😂, 🤔) la lee una persona.
 */
const REACCIONES_DE_CORTESIA = new Set(["👍", "❤", "🙏"]);

/** ¿Es una reacción que no cambia nada? PURA. */
export function isCourtesyReaction(emoji: string): boolean {
  return REACCIONES_DE_CORTESIA.has(emoji.replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, ""));
}

/**
 * Los chats de Chatby de una clienta que escribe desde dos celulares, en uno.
 * Chatby solo entrega los últimos `CHATBY_MESSAGES_LIMIT` de cada uno: si uno vino
 * lleno, de lo anterior a su primer mensaje no se sabe todo, y no se cuenta en
 * ninguno. PURA.
 */
export function mergeChatbyChats(chats: readonly (readonly ChatbyMessage[])[]): ChatbyMessage[] {
  if (chats.length < 2) return [...(chats[0] ?? [])];
  const time = (m: ChatbyMessage) => (m.at ? Date.parse(m.at) : NaN);
  const from = Math.max(-Infinity, ...chats.filter((c) => c.length >= CHATBY_MESSAGES_LIMIT).map((c) => Math.min(...c.map(time).filter(Number.isFinite))));
  return chats.flat().filter((m) => !(time(m) < from));
}

/** Los mensajes de los dos chats, del más antiguo al más nuevo; los que no traen hora, al principio. PURA. */
export function agentChatMessages(chatby: readonly ChatbyMessage[], kapso: readonly ConversationMessage[]): AgentChatMessage[] {
  const all: AgentChatMessage[] = [...chatby.map((m) => ({ ...m, channel: "chatby" as const })), ...kapso.map(fromKapso)];
  const time = (m: AgentChatMessage) => {
    const at = m.at ? Date.parse(m.at) : NaN;
    return Number.isFinite(at) ? at : -Infinity;
  };
  return all
    .map((m, i) => ({ m, i, t: time(m) }))
    .sort((a, b) => (a.t === b.t ? a.i - b.i : a.t - b.t))
    .map((x) => x.m);
}

// ---------------------------------------------------------------------------
// ¿El mensaje confirma?
// ---------------------------------------------------------------------------

const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * El texto sin sus renglones de datos («Dirección: …», «Referencia: …»,
 * «Producto: …»): ahí hay calles que se llaman Domingo o Cambio Puente, y no
 * dicen nada de cuándo ni de qué quiere la clienta.
 */
function withoutData(text: string): string {
  return text.replace(/(?:direcci[oó]n|referencia|ref\.?|producto|productos)\b[^\n:：]{0,24}[:：][^\n]*/gi, " ");
}

const NO_CONFIRMA = /\b(?:no|aun|todavia|sin|tampoco)\b[^.!?\n]{0,15}\bconfirm|\bconfirm\w*\s+que\s+no\b/;
const PREGUNTA_COMO = /\b(?:como|donde|cuando|para\s+que|que)\s+(?:lo\s+|la\s+|le\s+|les\s+)?confirm/;
const AFIRMA =
  /\bconfirm(?:o|ado|ada|amos)\b|\b(?:quiero|deseo|quisiera|queria|escribo\s+para)\s+confirmar\b|\bya\s+(?:lo\s+|la\s+|le\s+|les\s+)?confirme\b/;
const AFIRMA_SU_PEDIDO = /\bconfirmo\s+(?:mi|el|la)\s+(?:pedido|compra|envio|orden)\b/;

/** ¿Dice que confirma, afirmando? «Confirmo mi pedido» sí; «¿cómo confirmo?», «todavía no confirmo» o «¿está confirmado?», no. PURA. */
export function assertsConfirmation(text: string): boolean {
  return withoutData(text)
    .split(/(?<=[.!?\n])|(?=¿)/)
    .some((part) => {
      const t = sinTildes(part);
      if (!AFIRMA.test(t) || NO_CONFIRMA.test(t) || PREGUNTA_COMO.test(t)) return false;
      // «Confirmo mi pedido, cuándo llega?» afirma y además pregunta.
      return !/[?¿]/.test(part) || AFIRMA_SU_PEDIDO.test(t);
    });
}

/** «Envíelo», «envíenmelo», «envíalo» o «mándamela»: de usted, de ustedes o de tú (27-12-2026). */
const ENVIELO = String.raw`(?:envi|mand)(?:en?|a)(?:me)?l[oa]s?`;
const ES_ENVIELO = new RegExp(`^${ENVIELO}$`);

const SI = new RegExp(
  String.raw`\b(?:si+|sip|correct[oa]|asi\s+es|exacto|conforme|de\s+acuerdo|afirmativo|efectivamente|proceda[n]?|(?:lo|la|los|las)\s+(?:quiero|deseo)|${ENVIELO})\b`,
);
const PALABRAS_DE_SI = new Set([
  "si", "sii", "siii", "siiii", "sip", "correcto", "correcta", "asi", "es", "exacto", "conforme", "acuerdo", "de", "esta", "todo", "bien",
  "lo", "la", "los", "las", "quiero", "deseo", "mi", "el", "pedido", "en", "efecto", "efectivamente", "afirmativo", "proceda", "procedan",
  "senor", "senora", "senorita", "amigo", "amiga", "con", "gusto",
]);

/** Un «sí» y nada más: «Sí, por favor», «Es correcto», «Lo quiero», «Envíalo ya». PURA. */
export function isPlainYes(text: string): boolean {
  const t = plainWords(text);
  return SI.test(t) && t.split(" ").every((w) => PALABRAS_DE_SI.has(w) || ES_ENVIELO.test(w) || isCourtesy(w));
}

/** ¿El mensaje de la tienda le pide confirmar? «¿Confirmas tu pedido?», «Para que confirmes…». PURA. */
export function asksToConfirm(text: string): boolean {
  return /\bconfirm(?:a|as|ar|arlo|arnos|an|e|es|en|amos|emos)\b/.test(sinTildes(text));
}

/** Un «sí» contesta a lo último que preguntó la tienda; pasados tres días ya no se sabe a qué contesta. */
const ANSWER_MAX_MS = 72 * 3600_000;

/**
 * Las ventas que se cierran conversando (owner, 28-12-2026): la clienta acepta en
 * el chat y DESPUÉS el bot o la asesora registran el pedido. No entran el carrito
 * ni el formulario de la web: ahí lo que hay antes del pedido es la compra.
 */
const CHAT_SALE_CHANNELS: readonly SalesChannel[] = ["chatbot", "asesora"];

/** ¿La venta la cerró el bot o una asesora por chat? PURA. */
export function isChatSale(channel: string | null | undefined): boolean {
  return CHAT_SALE_CHANNELS.some((c) => c === channel);
}

/**
 * Lo más que puede preceder al pedido el «sí» que cerró la venta. En las 449
 * ventas del bot de 45 días (Provincia contraentrega, medido el 28-12-2026) la
 * conversación empezó 13 minutos antes del pedido en la mitad, y más de un día
 * antes en 11.
 */
export const AGENT_CHAT_SALE_MAX_HOURS = 24;

/** «¿Confirmamos tu pedido?», «¿Confirmas la compra?». Confirmar la dirección, la talla o «si eres de Puno» es otra cosa. */
const CIERRA_LA_VENTA = /\bconfirm(?:a|as|ar|amos|emos|e|es|en|o)\s+(?:entonces\s+)?(?:(?:con\s+)?(?:tu|su|el|la|este|esta)\s+)?(?:pedido|compra|orden|reserva|envio)\b/;
/**
 * «¿Confirmas y registro tu pedido?», «¿Me confirmas si deseas continuar con tu
 * pedido?», «¿Todo correcto para registrarlo?»: las de verdad del bot de Kapso y de
 * las asesoras (29-12-2026). Entre confirmar y registrar no puede pedir un dato:
 * «¿me confirmas tu distrito para registrarlo?» no es la compra.
 */
const CONFIRMA_Y_REGISTRA =
  /\b(?:confirm(?:a|as|amos)|correcto|conforme)\s+(?:(?:y|para|que|si|entonces|lo|la|te|el|resumen|deseas?|quieres?|dejar(?:te)?l[oa])\s+)*(?:registr(?:o|ar|arl[oa]|amos|ad[oa])|(?:continu(?:ar|amos)|proced(?:er|emos)|avanz(?:ar|amos)|program(?:ar|amos))\s+(?:con\s+)?(?:tu|su|el|la|este|esta)\s+(?:pedido|compra|orden))\b/;
/** «¿Confirmas?», «¿Lo confirmamos?», «¿Todo correcto, confirmas?». */
const SOLO_CONFIRMAS = /^(?:(?:entonces|todo|esta|bien|correcto|conforme|y|me|nos|lo|la|te|deseas?|quieres?|podemos)\s+)*confirm(?:a|as|ar|arlo|amos|o)(?:\s+(?:entonces|por\s+favor|porfavor))?$/;
/** «Responde SÍ para confirmar tu pedido». */
const RESPONDE_SI = /\b(?:respond|escrib|contest)\w*\b/;

/** «¿Todo correcto? 👇 • Confirmar pedido • Modificar pedido»: la pregunta la completan los botones. */
const TODO_CORRECTO = /^(?:esta\s+)?todo\s+(?:esta\s+)?(?:correcto|bien|conforme)$/;

/** Lo último que pregunta un mensaje, en letras y dígitos (el bot escribe «¿Confirmas *tu pedido*?»), y lo que sigue. PURA. */
function lastQuestion(text: string): { words: string; rest: string } | null {
  const end = text.lastIndexOf("?");
  if (end < 0) return null;
  const previous = end > 0 ? text.lastIndexOf("?", end - 1) : -1;
  const open = text.lastIndexOf("¿", end);
  // Sin «¿», la pregunta empieza donde termina la frase anterior. El punto de «129.00» no termina nada.
  const question = open > previous ? text.slice(open + 1, end) : text.slice(previous + 1, end).split(/[.!:]\s|\n/).at(-1)!;
  return { words: plainWords(question), rest: plainWords(text.slice(end + 1)) };
}

/**
 * ¿La tienda le pide cerrar la venta? Más estricta que `asksToConfirm`: antes de
 * que exista el pedido el bot pregunta muchas cosas, y un «sí» a «¿me confirmas tu
 * distrito?» no es la compra. Cuenta su ÚLTIMA pregunta. PURA.
 */
export function asksToCloseSale(text: string): boolean {
  const q = lastQuestion(text);
  if (!q) return RESPONDE_SI.test(sinTildes(text)) && CIERRA_LA_VENTA.test(sinTildes(text));
  return (
    CIERRA_LA_VENTA.test(q.words) || CONFIRMA_Y_REGISTRA.test(q.words) || SOLO_CONFIRMAS.test(q.words) ||
    (TODO_CORRECTO.test(q.words) && /\bconfirmar (?:mi |el )?pedido\b/.test(q.rest))
  );
}

/** «¿Cómo vas a pagar?», «¿Con qué deseas pagar?», «¿Pagas en efectivo o con Yape?», «¿Efectivo o Yape?». */
const COMO_PAGA =
  /^(?:(?:y|entonces)\s+)?(?:como|con\s+que|de\s+que\s+(?:forma|manera))\s+(?:(?:lo|nos|te|le|va|vas|a|deseas?|quieres?|gustaria|prefieres?)\s+)*(?:pag|cancel)\w*|\b(?:pag|cancel)\w*\b.*\b(?:efectivo|yape)\b|^(?:(?:es|sera|seria|va|a|ser|con|en)\s+)*(?:efectivo|yape|plin|tarjeta)\s+(?:o|u)\s+(?:(?:con|en|por)\s+)?(?:efectivo|yape|plin|tarjeta|transferencia)\b/;

/** ¿La tienda pregunta cómo va a pagar al recibir? El adelanto y el saldo de una agencia son otra cosa. PURA. */
export function asksHowToPay(text: string): boolean {
  const q = lastQuestion(text);
  return q !== null && COMO_PAGA.test(q.words) && !/\b(?:adelant\w*|saldo|separ\w*)\b/.test(q.words);
}

const MEDIO_DE_PAGO = /\b(?:efectivo|yape|plin|tarjeta|transferencia)\b/;
const PALABRAS_DE_PAGO = new Set(
  ("efectivo yape plin tarjeta transferencia pago pagare pagaria pagar voy va ser sera seria con en por al contra entrega contraentrega recibir recibirlo " +
    "cuando llegue llega el la mi y o").split(" "),
);

/**
 * «Efectivo gracias», «con Yape al recibir»: elige con qué paga, y nada más. «Ahí
 * le yapeo», «no tengo Yape» o «¿a qué número yapeo?» no. PURA.
 */
export function choosesHowToPay(text: string): boolean {
  const t = plainWords(text);
  return MEDIO_DE_PAGO.test(t) && !/[?¿]/.test(text) && t.split(" ").every((w) => PALABRAS_DE_PAGO.has(w) || PALABRAS_DE_SI.has(w) || isCourtesy(w));
}

const DUDA = /\b(?:pens(?:ar|arlo|arla|are|ando)|pienso|consult(?:o|ar|arlo|are|ando)|no\s+se|no\s+estoy\s+segur[oa]|todavia\s+no|aun\s+no)\b/;

/**
 * Lo que puede escribir entre el «sí» y el registro del pedido: sus datos, que son
 * los que lleva el pedido. Una duda, otra pregunta, otro momento o un adjunto lo
 * lee una persona. PURA.
 */
function harmlessInSale(m: AgentChatMessage): boolean {
  if (harmlessAfter(m)) return true;
  if (m.media || m.button || m.reaction) return false;
  return !/[?¿]/.test(m.text) && !talksAboutAnotherTime(m.text) && !DUDA.test(sinTildes(m.text));
}

const OTRO_MOMENTO =
  /\b(?:luego|despues|mas\s+(?:tarde|rato)|manana|ahorita|en\s+un\s+(?:rato|momento)|en\s+la\s+(?:tarde|noche)|proxim[oa]s?|fin\s+de\s+mes|quincena|lunes|martes|miercoles|jueves|viernes|sabado|domingo|(?:te|le|les)\s+avis\w+)\b/;

/** ¿Habla de otro momento? «Le confirmo en la tarde» aplaza; «para el lunes» pide fecha. PURA. */
export function talksAboutAnotherTime(text: string): boolean {
  // El saludo no es un momento.
  return OTRO_MOMENTO.test(sinTildes(withoutData(text)).replace(/\bbuen[oa]s?\s+(?:dias?|tardes?|noches?)\b/g, " "));
}

const PIDE_CAMBIO =
  /\bcambiar(?:lo|la|los|las|me)?\b|\bcambi(?:e|en|eme|enme)\b|\bcambio\s+de\b|\ben\s+(?:vez|lugar)\s+de\b|\bagregar\w*\b|\banadir\w*\b|\baument(?:ar|e|en|eme)\b|\bquit(?:ar|e|en|eme|arlo|arle)\b|\bmodificar\w*\b|\bcorregir\w*\b|\botra\s+(?:direccion|talla|casa)\b|\botro\s+(?:numero|celular|color|modelo|producto)\b|\bsolo\s+(?:la|el|los|las|un|una|uno|1)\b|\bsolo\s+(?:quiero|deseo)\b(?!\s+confirmar)/;

/** ¿Pide cambiar algo del pedido? El pedido de Kapta puede no ser ya el que ella confirmó. PURA. */
export function asksForChange(text: string): boolean {
  return PIDE_CAMBIO.test(sinTildes(withoutData(text)));
}

/** «¿cuándo…?», «¿a qué hora…?», «¿qué fecha…?», «¿cuál es el horario?». */
const PREGUNTA_CUANDO =
  /\b(?:cuando|en\s+cuanto|cuanto\s+(?:demora|tarda)|(?:que|cual(?:\s+(?:es|seria|sera))?(?:\s+(?:la|el))?)\s+(?:dia|fecha|hora|horario)s?)\b/g;
/** «Me confirma la fecha», «me avisa la hora», «quisiera saber el día»: se lo pide a la tienda. «Le confirmo la hora» no: aplaza ella. */
const PIDE_QUE_LE_DIGAN =
  /\b(?:(?:confirm|avis)(?:a|as|an|e|es|en|ame|eme|enme)|di(?:ce|ces|cen|ga|gan|me|game|ganme)|indi(?:ca|can|que|quen|came|queme)|inform(?:a|an|e|en|ame|eme)|(?:pued(?:e|es|en)|podri(?:a|as|an))\s+(?:confirmar|avisar|decir|indicar|informar|dar|brindar)(?:me)?|saber)\s+(?:por\s+favor\s+|porfa\s+)?(?:(?:la|el)\s+)?(?:dia|fecha|hora|horario)s?\b/g;
const DE_LA_ENTREGA = /\b(?:lleg|estar|entreg|demor|tard|envi|mand|vien|ven(?:ir|ga|dr)|recib|tra(?:e|ig)|esper)/;
/** Pone una condición o nombra un día: ya no es solo una pregunta. */
const CONDICION =
  /\d|\b(?:hoy|no|solo|solamente|unicamente|hasta|desde|antes|a\s+partir|pero|porque|trabaj\w*|viaj\w*|salgo|fuera|ocupad\w*|navidad|ano\s+nuevo|enero|febrero|marzo|abril|mayo|junio|julio|agosto|se(?:p)?tiembre|octubre|noviembre|diciembre)\b/;
/** Lo que acompaña a una pregunta sin verbo: «¿Y a qué hora?», «Fecha y hora para esperar, por favor». */
const SUELTAS = new Set(
  ("y o a en la el de del me mi para mas menos hora horas fecha dia horario pedido paquete entrega llegada envio exacta exacto aproximada aproximado " +
    "seria sera quisiera quiero deseo necesito esperar esperarlo esperarla esperarlos recibir recibirlo recibirla estar pendiente " +
    "senorita senor senora amiga amigo disculpe disculpa").split(" "),
);

/**
 * «¿Para cuándo llega?», «¿a qué hora vienen?», «me confirma la fecha para
 * esperar»: pregunta por la entrega, sin pedir un día ni poner una condición. PURA.
 */
export function asksWhenItArrives(text: string): boolean {
  // El número del pedido no es una fecha.
  const t = sinTildes(text).replace(/#?\b[a-z]{0,4}\d{5,}\b/g, " ");
  if (t.length > 140 || talksAboutAnotherTime(text) || CONDICION.test(t)) return false;
  const rest = t.replace(PIDE_QUE_LE_DIGAN, " ").replace(PREGUNTA_CUANDO, " ");
  const loose = plainWords(rest).split(" ").every((w) => SUELTAS.has(w) || isCourtesy(w));
  return rest === t ? loose && /\b(?:fecha|hora|horario)\b/.test(t) : loose || DE_LA_ENTREGA.test(rest);
}

/** Lo que puede escribir después de confirmar sin que cambie nada. */
function harmlessAfter(m: AgentChatMessage): boolean {
  if (m.location) return true;
  if (m.media) return false;
  if (m.reaction) return isCourtesyReaction(m.reaction);
  if (m.button) return /\bconfirm/.test(sinTildes(m.text));
  if (!m.text.trim() || isCourtesy(m.text)) return true;
  if (talksAboutAnotherTime(m.text)) return false;
  return assertsConfirmation(m.text) || isPlainYes(m.text) || asksWhenItArrives(m.text);
}

// ---------------------------------------------------------------------------
// El veredicto sobre el mensaje
// ---------------------------------------------------------------------------

export type AgentConfirmationProblem =
  | "falta_confirmacion"
  | "mensaje_no_encontrado"
  | "no_es_de_la_clienta"
  | "otro_boton"
  | "boton_de_la_compra"
  | "es_un_adjunto"
  | "antes_del_pedido"
  | "mensaje_viejo"
  | "otro_pedido"
  | "varios_pedidos"
  | "no_confirma"
  | "otro_momento"
  | "rechazo"
  | "anulado_en_chat"
  | "monto_distinto"
  | "direccion_distinta"
  | "destino_distinto"
  | "pide_agencia"
  | "pide_cambio"
  | "mensaje_posterior";

/** Una confirmación más vieja se vuelve a preguntar. */
export const AGENT_CONFIRMATION_MAX_DAYS = 7;

export const AGENT_CONFIRMATION_PROBLEMS: Record<AgentConfirmationProblem, string> = {
  falta_confirmacion:
    "Para crear la guía por tu cuenta indica en `confirmacion` el mensaje exacto con el que la clienta confirmó, copiado de leer_conversacion.",
  mensaje_no_encontrado: "Ese mensaje no está en el chat de la clienta. Cópialo tal cual de leer_conversacion.",
  no_es_de_la_clienta: "Ese mensaje lo escribió la tienda o el bot, no la clienta.",
  otro_boton: "Es un botón, pero no el de «Confirmar pedido»: no dice que confirma.",
  boton_de_la_compra: "Ese botón es el que hizo el pedido: dice que lo compró, no que lo confirmó después. Falta que ella lo confirme.",
  es_un_adjunto: "Es un audio, una foto u otro adjunto: lo tiene que escuchar o ver una persona.",
  antes_del_pedido:
    "Es de antes de este pedido, o no trae hora: no se sabe si lo confirma. " +
    `Lo de antes solo vale en una venta que cerró el bot o una asesora por chat, en las ${AGENT_CHAT_SALE_MAX_HOURS} horas previas al pedido.`,
  mensaje_viejo: `Confirmó hace más de ${AGENT_CONFIRMATION_MAX_DAYS} días: hay que volver a preguntarle.`,
  otro_pedido: "Habla de otro pedido, no de este.",
  varios_pedidos: "La clienta tiene otro pedido y el mensaje (o el botón) no dice cuál confirma: lo decide una persona.",
  no_confirma: "Ese mensaje no dice que confirma. Vale «confirmo…», un «sí» a la pregunta de si confirma o el botón «Confirmar pedido».",
  otro_momento: "Habla de otro momento: puede estar aplazando la confirmación o pidiendo una fecha. Lo ve una persona.",
  rechazo: "La clienta escribió que no quiere el pedido.",
  anulado_en_chat: "En el chat quedó una nota de anulación.",
  monto_distinto: "El monto que ella dice no coincide con el total del pedido.",
  direccion_distinta: "La dirección que ella escribió no es la del pedido.",
  destino_distinto: "El distrito o la provincia que ella escribió no son los del pedido.",
  pide_agencia: "La clienta habla de recoger en una agencia: el envío lo decide una persona.",
  pide_cambio: "La clienta pidió cambiar algo del pedido: que una persona revise que el pedido ya esté corregido.",
  mensaje_posterior: "La clienta escribió algo más después de confirmar: lo tiene que leer una persona.",
};

/** Qué mensaje se busca: el texto que da el agente o, al confirmar, el que ya se encontró. */
export type AgentConfirmationRef = { quote: string } | { channel: AgentChatChannel; id: string };

export interface AgentConfirmation {
  channel: AgentChatChannel;
  id: string;
  at: string;
  /** Lo que dijo, recortado y sin su dirección. */
  excerpt: string;
  /** No lo escribió: pulsó el botón «Confirmar pedido». */
  button?: true;
  /** Es el «sí» con el que cerró la venta por chat, de antes de que existiera el pedido. */
  sale?: true;
  /** La cerró eligiendo con qué paga («Efectivo gracias»). */
  payment?: true;
}

export type AgentConfirmationVerdict = { ok: true; confirmation: AgentConfirmation } | { ok: false; code: AgentConfirmationProblem; message: string };

function problem(code: AgentConfirmationProblem): AgentConfirmationVerdict {
  return { ok: false, code, message: AGENT_CONFIRMATION_PROBLEMS[code] };
}

/** Lo que dijo la clienta, en una línea y sin la dirección que haya escrito: lo que se guarda y se muestra. PURA. */
export function confirmationExcerpt(text: string): string {
  const line = withoutData(text).replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 159).trimEnd()}…` : line;
}

function millis(m: AgentChatMessage): number {
  const at = m.at ? Date.parse(m.at) : NaN;
  return Number.isFinite(at) ? at : NaN;
}

/** El mensaje citado: igual palabra por palabra o, si la cita es un trozo de verdad, el que lo contiene. El último de la clienta. */
function findMessage(messages: readonly AgentChatMessage[], ref: AgentConfirmationRef): AgentChatMessage | null {
  if (!("quote" in ref)) return messages.find((m) => m.channel === ref.channel && m.id === ref.id) ?? null;
  const wanted = plainWords(tappedOption(ref.quote) ?? ref.quote);
  if (!wanted) return null;
  const equal = messages.filter((m) => plainWords(m.text) === wanted);
  const hits = equal.length || wanted.length < 8 ? equal : messages.filter((m) => plainWords(m.text).includes(wanted));
  const fromClient = hits.filter((m) => m.kind === "cliente");
  return (fromClient.length ? fromClient : hits).at(-1) ?? null;
}

export interface AgentConfirmationInput {
  /** Los de `agentChatMessages`, en orden. */
  messages: readonly AgentChatMessage[];
  ref: AgentConfirmationRef;
  orderName: string;
  orderCreatedAt: string;
  totalAmount: number | null;
  order: { address?: string | null; reference?: string | null; district?: string | null; province?: string | null; region?: string | null };
  /** Los otros pedidos de la misma clienta que siguen en Por confirmar. */
  otherOrders: readonly string[];
  /** Por dónde se generó el pedido (`order_master.sales_channel`). */
  salesChannel?: string | null;
  /** En una venta por chat, cuándo se registraron los pedidos anteriores de la misma clienta. */
  previousOrdersAt?: readonly string[];
  now: Date;
}

/**
 * ¿Ese mensaje confirma ESTE pedido, y nada de lo que escribió la clienta lo
 * contradice? Se juzga siempre el mensaje ENTERO del chat, no el trozo que citó
 * el agente: de «no confirmo» se puede citar «confirmo». PURA.
 */
export function evaluateAgentConfirmation(input: AgentConfirmationInput): AgentConfirmationVerdict {
  const { messages, orderName } = input;
  const m = findMessage(messages, input.ref);
  if (!m) return problem("quote" in input.ref && !plainWords(input.ref.quote) ? "falta_confirmacion" : "mensaje_no_encontrado");
  if (m.kind !== "cliente") return problem("no_es_de_la_clienta");
  const button = isConfirmButton(m);
  if (m.button && !button) return problem("otro_boton");
  if (m.media) return problem("es_un_adjunto");

  const created = Date.parse(input.orderCreatedAt);
  const at = millis(m);
  if (!Number.isFinite(created) || !Number.isFinite(at)) return problem("antes_del_pedido");
  // En una venta por chat ella acepta y después se registra el pedido: el «sí» (o
  // el botón «Confirmar pedido» del bot) de esas horas es el que la cerró.
  const chatSale = isChatSale(input.salesChannel);
  const saleStart = created - AGENT_CHAT_SALE_MAX_HOURS * 3600_000;
  const sale = chatSale && at < created && at >= saleStart;
  if (button && !chatSale && !buttonConfirmsOrder(m.at, input.orderCreatedAt)) return problem("boton_de_la_compra");
  if (at < created && !sale) return problem("antes_del_pedido");
  if (input.now.getTime() - at > AGENT_CONFIRMATION_MAX_DAYS * 86_400_000) return problem("mensaje_viejo");

  // De qué pedido habla: el que ella nombra o, si no nombra ninguno, el último
  // que nombró la tienda antes. Sin ninguno, solo si no tiene otro por confirmar.
  const index = messages.indexOf(m);
  const mentions = (x: AgentChatMessage) => chatbyMentionsOrder(x, orderName);
  // En la venta, lo que la tienda nombró antes de esa conversación ya no cuenta.
  const before = messages.slice(0, index).filter((x) => (x.kind === "bot" || x.kind === "equipo") && !(sale && millis(x) < saleStart));
  // Con otro pedido registrado entre su «sí» y este, el «sí» pudo cerrar aquel.
  if (sale && input.previousOrdersAt?.some((x) => !(Date.parse(x) < at))) return problem("varios_pedidos");
  if (button) {
    // El botón contesta a una plantilla de su mismo chat, que pudo ser cualquiera
    // de las que recibió: con otro pedido por confirmar no se sabe cuál.
    const asked = before.filter((x) => x.channel === m.channel && (mentions(x) || namesAnotherOrder(x.text, orderName))).at(-1);
    if (asked && !mentions(asked)) return problem("otro_pedido");
    if (input.otherOrders.length) return problem("varios_pedidos");
  } else if (!mentions(m)) {
    if (namesAnotherOrder(m.text, orderName)) return problem("otro_pedido");
    const named = before.filter((x) => mentions(x) || namesAnotherOrder(x.text, orderName)).at(-1);
    if (named && !mentions(named)) return problem("otro_pedido");
    if (!named && input.otherOrders.length) return problem("varios_pedidos");
  }

  // Lo que pesa más que cualquier confirmación, haya sido antes o después.
  const own = (x: AgentChatMessage) => mentions(x) || !namesAnotherOrder(x.text, orderName);
  // Uno sin hora no se sabe si es de antes del pedido: cuenta. En la venta por
  // chat cuenta desde su «sí»: lo de antes es la conversación que lo trajo.
  const sinceOrder = messages.filter((x) => !(millis(x) < (sale ? at : created)) && own(x));
  const fromClient = sinceOrder.filter((x) => x.kind === "cliente");
  if (fromClient.some((x) => x.text && customerRejects(x.text))) return problem("rechazo");
  if (sinceOrder.some((x) => x.kind === "nota" && /\banulad|\bcancelad/.test(sinTildes(x.text)))) return problem("anulado_en_chat");

  let payment = false;
  if (!button && !assertsConfirmation(m.text)) {
    const asked = before.filter((x) => x.channel === m.channel && at - millis(x) <= ANSWER_MAX_MS).at(-1)?.text ?? "";
    // El resumen del bot dice «Pago: contraentrega (efectivo, yape…). ¿Confirmas y
    // registro tu pedido?»: hay quien contesta con qué paga (owner, 29-12-2026).
    payment = sale && choosesHowToPay(m.text) && (asksToCloseSale(asked) || asksHowToPay(asked));
    const answers = isPlainYes(m.text) && (sale ? asksToCloseSale(asked) : asksToConfirm(asked));
    if (!payment && !answers) return problem(talksAboutAnotherTime(m.text) && /\bconfirm/.test(sinTildes(m.text)) ? "otro_momento" : "no_confirma");
  }
  if (talksAboutAnotherTime(m.text)) return problem("otro_momento");

  // Si además escribió el monto o la dirección, tienen que ser los del pedido.
  const cents = confirmationAmountCents(m.text);
  if (cents !== null && !amountMatchesTotal(cents, input.totalAmount)) return problem("monto_distinto");
  // El botón no trae dirección: cuenta la que haya escrito en esta compra.
  for (const said of button ? fromClient : [m]) {
    const written = messageAddress(said.text);
    if (!written) continue;
    const match = addressMatchesOrder(written, input.order);
    if (!match.ok) return problem(match.reason);
  }

  // La agencia se conversa antes de cerrar: en la venta cuenta desde el principio.
  const inSale = sale ? messages.filter((x) => x.kind === "cliente" && millis(x) >= saleStart && millis(x) < at) : [];
  if ([...inSale, ...fromClient].some((x) => esRecojoEnAgencia(x.text))) return problem("pide_agencia");
  if (fromClient.some((x) => asksForChange(x.text))) return problem("pide_cambio");
  if (fromClient.some((x) => messages.indexOf(x) > index && !(millis(x) < created ? harmlessInSale(x) : harmlessAfter(x)))) return problem("mensaje_posterior");
  // Chatby solo entrega los últimos mensajes: si ninguno alcanza al de la
  // confirmación (que está en Kapso), puede haber otros que no se ven.
  const chatby = messages.filter((x) => x.channel === "chatby");
  if (m.channel !== "chatby" && chatby.length >= CHATBY_MESSAGES_LIMIT && !chatby.some((x) => millis(x) <= at)) return problem("mensaje_posterior");

  return { ok: true, confirmation: { channel: m.channel, id: m.id, at: m.at!, excerpt: confirmationExcerpt(m.text), ...(button ? { button: true as const } : {}), ...(sale ? { sale: true as const } : {}), ...(payment ? { payment: true as const } : {}) } };
}

// ---------------------------------------------------------------------------
// El pedido y su ubicación
// ---------------------------------------------------------------------------

/** Lo que se lee de Kapta y de los chats para decidir una guía. */
export interface AgentGuideFacts {
  candidate: ChatbyCandidate;
  scheduledOn: string | null;
  hasShalomDraft: boolean;
  /** La coordenada que tiene el pedido y quién la puso (`geo_source`). */
  point: { hasCoordinate: boolean; source: string | null };
  otherOrders: string[];
  /** Por dónde se generó el pedido y, si fue por chat, cuándo se registraron los anteriores de la clienta. */
  salesChannel?: string | null;
  previousOrdersAt?: string[];
  /** Otro pedido de la clienta que ya se prepara o va en camino con alguno de los mismos productos. */
  repeatedOrder?: string | null;
  messages: AgentChatMessage[];
}

/** Un pedido más viejo que esto lo revisa una persona, aunque la clienta haya escrito hoy. */
export const AGENT_GUIDE_WINDOW_DAYS = 30;

export type AgentOrderProblem = ChatbyOrderSkip | "shalom" | "programado" | "pedido_repetido";

export const AGENT_ORDER_PROBLEMS: Record<AgentOrderProblem, string> = {
  etapa: "Por tu cuenta solo se crea la guía de un pedido en Por confirmar (Sin llamar o Por confirmar). Este ya no está ahí, o una persona ya acordó algo con la clienta.",
  no_provincia_cod: "Por tu cuenta solo se crean guías de Provincia contraentrega. Para otro destino, que te lo pidan en el chat.",
  fuera_de_ventana: "El pedido es demasiado viejo para crear su guía sin una persona.",
  pedido_invalido: "El pedido está anulado, reembolsado o sin total: lo revisa una persona.",
  con_pago: "El pedido tiene un pago registrado: la guía contra entrega la decide una persona.",
  sin_celular: "El pedido no trae celular: no se puede leer su conversación.",
  agencia: "La dirección del pedido es un recojo en agencia: la guía la decide una persona.",
  rechazo_registrado: "En las notas del pedido consta un rechazo de la clienta: lo decide una persona.",
  shalom: "Tiene «DNI y agencia Shalom» guardado: la salida la decide una persona.",
  programado: "Tiene envío programado: su guía sale el día programado.",
  pedido_repetido: "La clienta ya tiene otro pedido con el mismo producto en preparación o en camino: una persona le pregunta si quiere los dos.",
};

/** Por qué el agente no puede crear POR SU CUENTA la guía de este pedido, o null. Lo que decide la base, sin mirar el chat. PURA. */
export function agentOrderBlock(facts: Pick<AgentGuideFacts, "candidate" | "scheduledOn" | "hasShalomDraft" | "repeatedOrder">, now: Date): { code: AgentOrderProblem; message: string } | null {
  const code: AgentOrderProblem | null =
    chatbyOrderSkip(facts.candidate, { window_hours: AGENT_GUIDE_WINDOW_DAYS * 24 }, now) ??
    chatbyGuideBlock({ dispatch_scheduled_on: facts.scheduledOn }) ??
    (facts.hasShalomDraft ? "shalom" : null) ??
    (facts.repeatedOrder ? "pedido_repetido" : null);
  if (!code) return null;
  return { code, message: code === "pedido_repetido" ? `${AGENT_ORDER_PROBLEMS[code]} Es el ${facts.repeatedOrder}.` : AGENT_ORDER_PROBLEMS[code] };
}

export type AgentGuidePoint =
  /** La coordenada que ya tiene el pedido. */
  | { ok: true; source: "pedido"; coordinate: null }
  /** La ubicación que la clienta mandó por WhatsApp en esta compra. */
  | { ok: true; source: "whatsapp"; coordinate: string }
  | { ok: false; code: "sin_ubicacion" | "direccion_incompleta"; message: string };

/**
 * Con qué ubicación sale la guía, con la misma regla que la de Chatby (§6.1):
 * la del pedido si su dirección está completa (o si una persona corrigió la
 * ubicación); si no, la que la clienta mandó por WhatsApp en esta compra. PURA.
 */
export function agentGuidePoint(facts: Pick<AgentGuideFacts, "candidate" | "point" | "messages">): AgentGuidePoint {
  const pin = chatbyGuidePin(facts.messages, facts.candidate.order.created_at);
  const complete = facts.point.source === "manual" || direccionCompleta(facts.candidate.master.address);
  if (complete && facts.point.hasCoordinate) return { ok: true, source: "pedido", coordinate: null };
  if (pin) return { ok: true, source: "whatsapp", coordinate: pin.coordinate };
  return complete
    ? { ok: false, code: "sin_ubicacion", message: "El pedido no tiene ubicación y la clienta no la mandó por WhatsApp en esta compra. Aliclik la exige: hay que pedírsela." }
    : {
        ok: false,
        code: "direccion_incompleta",
        message: "La dirección del pedido está incompleta y la clienta no mandó su ubicación por WhatsApp. Hay que pedirle la dirección completa o su ubicación.",
      };
}

// ---------------------------------------------------------------------------
// Lo que se escribe
// ---------------------------------------------------------------------------

/** La nota de la confirmación que registra el agente, sin copiar la dirección. PURA. */
export function agentConfirmationNote(input: { confirmation: AgentConfirmation; agent: string; orderName: string; location: boolean }): string {
  const c = input.confirmation;
  return (
    `Confirmó por WhatsApp (${AGENT_CHAT_LABEL[c.channel]}): ` +
    (c.button ? `pulsó el botón «${c.excerpt}»${limaStamp(c.at)}. ` : `mensaje de la clienta${limaStamp(c.at)}, «${c.excerpt}». `) +
    (c.sale ? `Con eso cerró la venta por chat${c.payment ? ", eligiendo cómo pagar," : ","} antes de que se registrara el pedido. ` : "") +
    `Lo encontró el agente de IA «${input.agent.trim() || "Agente de IA"}» y Kapta lo comprobó en el chat del pedido ${input.orderName}.` +
    (input.location ? " La guía va con la ubicación que ella mandó por WhatsApp." : "")
  );
}
