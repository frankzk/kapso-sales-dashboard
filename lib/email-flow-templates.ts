// Los 8 correos de los flujos (MOM §46.8). Puro: recibe los datos ya leídos y
// devuelve asunto, HTML y texto. Mismo estilo que las campañas de Kenku: tabla de
// 600 px, banner morado, tarjeta del producto y botón.
//
// Reglas del texto:
//   · el asunto nunca nombra el producto (hay productos íntimos y la bandeja la ve
//     cualquiera);
//   · los plazos, los pagos y los cambios son los de las páginas de la tienda
//     («Envíos y entregas», «Preguntas frecuentes», «Cambios y devoluciones»);
//   · ningún resultado de salud: para usarlo se manda al envase y a la ficha.

import { firstName, shortProductName, soles, type EmailFlowStep, type FlowProductKind } from "@/lib/email-flows";

export interface FlowBrand {
  name: string;
  from: string;
  replyTo: string;
  siteUrl: string;
  /** Solo dígitos, con 51. */
  whatsapp: string;
  /** Carpeta y prefijo de los banners: `<bannerBase><clave>.jpg`. */
  bannerBase: string;
}

export interface FlowProduct {
  id: string;
  title: string;
  /** Con las marcas del correo. */
  url: string;
  image: string | null;
  /** La foto es horizontal (3:2): ocupa todo el ancho. */
  wide?: boolean;
  /** Precio de una unidad, si se conoce. */
  price: number | null;
  /** Tiene la oferta general de la tienda: paga 2 y se lleva 3. */
  pack: boolean;
  kind: FlowProductKind;
}

export type FlowPay =
  | { kind: "pagado" }
  /** Ya dejó un adelanto en la web. */
  | { kind: "resto"; amount: number }
  | { kind: "contra_entrega"; amount: number }
  /** Por agencia, o un pago online que no terminó: se coordina por WhatsApp. */
  | { kind: "coordinar"; amount: number };

export interface FlowEmailInput {
  brand: FlowBrand;
  key: EmailFlowStep["key"];
  name: string | null;
  unsubscribeUrl: string;
  /** El producto principal del formulario o del pedido. */
  product: FlowProduct | null;
  /** Unidades del producto principal. */
  quantity: number;
  /** Cuántos productos distintos más lleva. */
  others: number;
  total: number | null;
  /** El botón: el formulario lleno (sin pedido) o la ficha. */
  ctaUrl: string;
  discount: { percent: number; expiresAt: Date } | null;
  order: { number: string; lines: { title: string; quantity: number }[]; pay: FlowPay } | null;
  /** «Los más pedidos» y «van bien con el tuyo». */
  cards: FlowProduct[];
}

export interface FlowEmail {
  subject: string;
  preheader: string;
  html: string;
  text: string;
}

const F = "font-family:Arial,Helvetica,sans-serif;";
const INK = "#1d1426";
const BODY = "#4a4352";
const MUTED = "#6b6472";
const PURPLE = "#6d388b";
const NIGHT = "#2a1838";
const GOLD = "#e8c46a";
const PANEL = "#f7f3fb";

function esc(raw: string): string {
  return raw
    .replace(/S\/ (?=\d)/g, "S/\u00a0")
    .replace(/(\d) %/g, "$1\u00a0%")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // Sin acentos crudos: hay lectores que ignoran la codificación.
    .replace(/[\u0080-\uffff]/g, (c, i: number, s: string) => {
      const code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) return `&#${s.codePointAt(i)};`;
      if (code >= 0xdc00 && code <= 0xdfff) return "";
      return `&#${code};`;
    });
}

const title = (t: string) => `<tr><td style="${F}font-size:22px;line-height:28px;color:${INK};font-weight:bold;padding-bottom:6px;">${esc(t)}</td></tr>`;
const para = (t: string, pb = 14) => `<tr><td style="${F}font-size:15px;line-height:22px;color:${BODY};padding-bottom:${pb}px;">${esc(t)}</td></tr>`;
const small = (t: string) => `<tr><td style="${F}font-size:13px;line-height:19px;color:${MUTED};padding-top:12px;">${esc(t)}</td></tr>`;
const lead = (t: string) => `<tr><td style="${F}font-size:17px;line-height:24px;color:${INK};font-weight:bold;padding-bottom:4px;">${esc(t)}</td></tr>`;

function button(label: string, href: string, big = false): string {
  const pad = big ? "14px 32px" : "12px 24px";
  return `<table cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${PURPLE}" align="center" style="background-color:${PURPLE};border-radius:6px;"><a href="${esc(href)}" target="_blank" style="display:inline-block;padding:${pad};${F}font-size:${big ? 17 : 15}px;line-height:20px;color:#ffffff;font-weight:bold;text-decoration:none;">${esc(label)}</a></td></tr></table>`;
}

function block(head: string, rows: string, photo = ""): string {
  return `<tr><td style="padding:0 24px 12px 24px;"><table width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td bgcolor="${NIGHT}" style="background-color:${NIGHT};padding:10px 16px;${F}font-size:12px;line-height:16px;color:${GOLD};font-weight:bold;letter-spacing:1px;">${esc(head)}</td></tr>
${photo}<tr><td bgcolor="${PANEL}" style="background-color:${PANEL};padding:18px 16px;"><table width="100%" cellpadding="0" cellspacing="0" border="0">
${rows}
</table></td></tr></table></td></tr>
`;
}

function photoRow(p: FlowProduct, href: string): string {
  if (!p.image) return "";
  const w = p.wide ? 550 : 360;
  return `<tr><td bgcolor="#ffffff" align="center" style="background-color:#ffffff;border-left:1px solid #ece6f3;border-right:1px solid #ece6f3;"><a href="${esc(href)}" target="_blank" style="text-decoration:none;"><img src="${esc(p.image)}" width="${w}" border="0" alt="${esc(shortProductName(p.title))}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;${F}font-size:14px;line-height:20px;color:${INK};"></a></td></tr>
`;
}

function numbered(steps: readonly [string, string][]): string {
  return steps
    .map(
      ([t, d], i) =>
        `<tr><td style="padding-bottom:${i === steps.length - 1 ? 0 : 16}px;"><table width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="40" valign="top"><table cellpadding="0" cellspacing="0" border="0"><tr><td width="28" height="28" align="center" bgcolor="${PURPLE}" style="background-color:${PURPLE};border-radius:14px;${F}font-size:14px;line-height:28px;color:#ffffff;font-weight:bold;">${i + 1}</td></tr></table></td><td valign="top" style="${F}font-size:15px;line-height:22px;color:${BODY};"><strong style="color:${INK};font-size:16px;">${esc(t)}</strong><br>${esc(d)}</td></tr></table></td></tr>`,
    )
    .join("\n");
}

const PAY: readonly [string, string][] = [
  ["Al recibir tu pedido", "Pago contra entrega en Lima, Callao y los distritos con cobertura."],
  ["Online, con 10 % de descuento", "Con tarjeta o Yape, al terminar tu pedido en la web."],
  ["S/ 30 por Yape y el resto en la agencia", "Si tu zona va por agencia, pagas lo que falta al recoger."],
];

const HEALTH = "Si estás embarazada, das de lactar, tomas medicamentos o tienes una condición médica, consulta a un profesional de la salud antes de tomar un suplemento.";
const HOURS = "Te atendemos todos los días, de 10 a. m. a 10 p. m.";

/** «miércoles 30 de diciembre a las 3:15 p. m.» */
export function flowDeadline(d: Date): string {
  const day = new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", weekday: "long", day: "numeric", month: "long" }).format(d).replace(",", "");
  const time = new Intl.DateTimeFormat("en-US", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
  return `${day} a las ${time.replace(/\s?AM/, " a. m.").replace(/\s?PM/, " p. m.")}`;
}

function units(n: number): string {
  return n === 1 ? "1 unidad" : `${n} unidades`;
}

export function discountedTotal(total: number, percent: number): number {
  const cents = Math.round(total * 100);
  return (cents - Math.round((cents * percent) / 100)) / 100;
}

function packLines(p: FlowProduct): { title: string; detail: string; cta: string } {
  if (p.pack && p.price) {
    return {
      title: `3 unidades por ${soles(p.price * 2)}`,
      detail: `Pagas 2 y te llevas 3: cada una te sale a ${soles(Math.round((p.price * 200) / 3) / 100)} en vez de ${soles(p.price)}.`,
      cta: "Elegir pack de 3",
    };
  }
  return { title: p.price ? soles(p.price) : shortProductName(p.title), detail: "Con envío gratis a todo el Perú.", cta: "Ver producto" };
}

interface Draft {
  subject: string;
  preheader: string;
  alt: string;
  intro: string;
  blocks: string;
  text: string[];
  health: boolean;
}

export function flowEmail(input: FlowEmailInput): FlowEmail {
  const { brand, key, product } = input;
  const name = firstName(input.name);
  const hi = name ? `Hola, ${name}. ` : "";
  const wa = (msg: string) => `https://wa.me/${brand.whatsapp}?text=${encodeURIComponent(msg)}`;
  const short = product ? shortProductName(product.title) : "tu pedido";
  const more = input.others > 0 ? ` y ${input.others === 1 ? "1 producto más" : `${input.others} productos más`}` : "";
  const head = (product ? short : "Tu pedido").toLocaleUpperCase("es-PE");

  const d: Draft = (() => {
    switch (key) {
      case "retomar": {
        const what = input.total ? `${units(input.quantity)}${more} por ${soles(input.total)}` : short;
        return {
          subject: name ? `${name}, tu pedido quedó a medias` : "Tu pedido quedó a medias",
          preheader: "Guardamos tus datos. Solo falta que confirmes.",
          alt: "Tu pedido quedó a medias. Solo falta confirmar.",
          intro: `${hi}Guardamos lo que escribiste. Abre tu pedido, revisa que todo esté bien y confírmalo.`,
          blocks:
            block(head, `${title(what)}${para("Con envío gratis. Tus datos y tu dirección ya están llenos.")}<tr><td>${button("Terminar mi pedido", input.ctaUrl, true)}</td></tr>`, product ? photoRow(product, input.ctaUrl) : "") +
            block("ELIGE CÓMO PAGAR", PAY.map(([t, x], i) => lead(t) + para(x, i === PAY.length - 1 ? 0 : 14)).join("\n")) +
            helpBlock("¿Te quedó una duda?", wa("Hola, tengo una duda antes de terminar mi pedido.")),
          text: [what, "Terminar mi pedido: " + input.ctaUrl, "", ...PAY.map(([t, x]) => `- ${t}: ${x}`)],
          health: product?.kind === "suplemento",
        };
      }
      case "descuento": {
        const pct = input.discount?.percent ?? 0;
        const until = input.discount ? flowDeadline(input.discount.expiresAt) : "";
        const final = input.total ? discountedTotal(input.total, pct) : null;
        const price = input.total && final !== null
          ? `<tr><td style="${F}font-size:26px;line-height:32px;color:${INK};font-weight:bold;padding-bottom:4px;">${esc(soles(final))} <span style="font-size:17px;font-weight:normal;color:${MUTED};text-decoration:line-through;">${esc(soles(input.total))}</span></td></tr>${para(`${units(input.quantity)}${more}, con envío gratis. Ahorras ${soles(Math.round((input.total - final) * 100) / 100)}.`)}`
          : title(`${pct} % menos en tu pedido`) + para("Con envío gratis.");
        const fine = `El descuento se aplica solo al abrir este botón. Vale para un pedido y vence el ${until} No se suma al descuento por pagar online.`;
        return {
          subject: `${pct} % de descuento para terminar tu pedido`,
          preheader: `Vale 48 horas, también si pagas al recibir.`,
          alt: `${pct} % de descuento en tu pedido, solo por 48 horas.`,
          intro: `${hi}Si todavía lo quieres, te damos ${pct} % de descuento. Vale también si pagas al recibir.`,
          blocks:
            block(head, `${price}<tr><td>${button(`Usar mi ${pct} %`, input.ctaUrl, true)}</td></tr>${small(fine)}`, product ? photoRow(product, input.ctaUrl) : "") +
            helpBlock("¿Te quedó una duda?", wa("Hola, tengo una duda antes de terminar mi pedido.")),
          text: [final !== null ? `${soles(final)} en vez de ${soles(input.total!)}` : `${pct} % menos en tu pedido`, `Usar mi ${pct} %: ${input.ctaUrl}`, "", fine],
          health: product?.kind === "suplemento",
        };
      }
      case "como_llega": {
        const steps: [string, string][] = [
          ["Haces tu pedido", "En la web, sin pagar nada por adelantado si tu zona tiene pago contra entrega."],
          ["Lo confirmamos contigo", "Te escribimos por WhatsApp o te llamamos para confirmar tu dirección y la fecha."],
          ["Te lo llevamos gratis", "En Lima y Callao, de 1 a 2 días hábiles. En provincias, de 2 a 6 días hábiles."],
          ["Pagas al recibir", "Si tu zona va por agencia, pagas online, o S/ 30 por Yape y el resto al recoger."],
        ];
        const guard = "Si llega dañado o no es lo que pediste, avísanos dentro de las 48 horas y lo reemplazamos sin costo.";
        return {
          subject: `Así llega tu pedido de ${brand.name}`,
          preheader: "Con envío gratis. En Lima, de 1 a 2 días hábiles.",
          alt: `Así llega tu pedido de ${brand.name}.`,
          intro: `${hi}Pedir es simple. Esto es lo que pasa cuando confirmas.`,
          blocks:
            block("CÓMO FUNCIONA", numbered(steps) + small(guard)) +
            block(head, `${title(input.total ? `${units(input.quantity)}${more} por ${soles(input.total)}` : short)}${para("Tu pedido sigue guardado, con tus datos llenos.")}<tr><td>${button("Terminar mi pedido", input.ctaUrl, true)}</td></tr>`, product ? photoRow(product, input.ctaUrl) : "") +
            helpBlock("¿Te quedó una duda?", wa("Hola, tengo una duda sobre el envío.")),
          text: [...steps.map(([t, x], i) => `${i + 1}. ${t}: ${x}`), guard, "", "Terminar mi pedido: " + input.ctaUrl],
          health: product?.kind === "suplemento",
        };
      }
      case "mas_pedidos":
        return {
          subject: `Lo más pedido en ${brand.name}: paga 2 y llévate 3`,
          preheader: "Con envío gratis a todo el Perú.",
          alt: "Los más pedidos: paga 2 y llévate 3.",
          intro: `${hi}Esto es lo que más piden nuestros clientes. Pagas 2 unidades y te llevas 3, con envío gratis.`,
          blocks: cardBlocks(input.cards, "DE LOS MÁS PEDIDOS") + `<tr><td align="center" style="padding:12px 24px 16px 24px;">${button("Ver toda la tienda", input.ctaUrl, true)}</td></tr>`,
          text: [...input.cards.map((p) => `- ${shortProductName(p.title)}: ${packLines(p).title}. ${p.url}`), "", `Ver toda la tienda: ${input.ctaUrl}`],
          health: input.cards.some((p) => p.kind === "suplemento"),
        };
      case "gracias": {
        const o = input.order!;
        const pay = payText(o.pay);
        const steps: [string, string][] = [
          ["Confirmamos tus datos", "Te contactamos por WhatsApp o por llamada. Responde apenas puedas: solo sale lo que está confirmado."],
          ["Sale tu pedido", "A partir del día hábil siguiente a la confirmación."],
          ["Llega", "En Lima y Callao, de 1 a 2 días hábiles. En provincias, de 2 a 6 días hábiles."],
        ];
        return {
          subject: name ? `Gracias, ${name}. Esto es lo que sigue con tu pedido` : "Gracias por tu pedido. Esto es lo que sigue",
          preheader: pay.title,
          alt: `Gracias por tu compra en ${brand.name}.`,
          intro: `${hi}Ya tenemos tu pedido ${o.number}.`,
          blocks:
            block("TU PEDIDO", `${title(pay.title)}${para(pay.detail)}${o.lines.map((l) => para(`${l.quantity} × ${shortProductName(l.title)}`, 4)).join("\n")}`, product ? photoRow(product, product.url) : "") +
            block("QUÉ SIGUE", numbered(steps)) +
            helpBlock("¿Necesitas cambiar algo? Avísanos antes de que salga.", wa(`Hola, quiero hacer un cambio en mi pedido ${o.number}.`)),
          text: [pay.title, pay.detail, ...o.lines.map((l) => `- ${l.quantity} × ${shortProductName(l.title)}`), "", ...steps.map(([t, x], i) => `${i + 1}. ${t}: ${x}`), "", `WhatsApp: https://wa.me/${brand.whatsapp}`],
          health: false,
        };
      }
      case "uso": {
        const supplement = product?.kind === "suplemento";
        const durable = product?.kind === "durable";
        const steps: [string, string][] = supplement
          ? [
              ["Lee el envase primero", "Ahí están la porción y cómo tomarla. No tomes más de lo indicado."],
              ["Elige una hora fija", "Con una comida del día es más fácil no olvidarlo."],
              ["Guárdalo bien", "En un lugar fresco y seco, fuera del alcance de los niños."],
            ]
          : durable
            ? [
                ["Revisa que esté completo", "Si llegó con una falla de fábrica, tienes 7 días desde la entrega para avisarnos."],
                ["Mira cómo se usa", "En la página del producto están las indicaciones y las medidas."],
                ["Cuídalo", "Guárdalo limpio y seco para que te dure."],
              ]
            : [
                ["Lee el envase primero", "Ahí están las indicaciones y cada cuánto usarlo."],
                ["Pruébalo en una zona pequeña", "Espera un día antes de usarlo en el resto de la piel."],
                ["Úsalo a la misma hora", "En tu rutina de la mañana o de la noche es más fácil no olvidarlo."],
              ];
        return {
          subject: "¿Ya empezaste a usar tu pedido?",
          preheader: "Tres cosas simples para empezar bien.",
          alt: "Ya lo tienes contigo. Empieza bien.",
          intro: `${hi}Tu pedido ya llegó. Estas tres cosas te ayudan a empezar bien.`,
          blocks:
            block("PARA EMPEZAR", numbered(steps)) +
            (product ? block(head, `${para("En la página del producto está el modo de uso completo.")}<tr><td>${button("Ver cómo se usa", input.ctaUrl)}</td></tr>`, photoRow(product, input.ctaUrl)) : "") +
            helpBlock("¿Tienes una duda o llegó con algún problema?", wa(`Hola, tengo una consulta sobre mi pedido ${input.order?.number ?? ""}.`.replace(" .", "."))),
          text: [...steps.map(([t, x], i) => `${i + 1}. ${t}: ${x}`), "", `Ver cómo se usa: ${input.ctaUrl}`],
          health: supplement,
        };
      }
      case "complemento":
        return {
          subject: input.cards.length > 1 ? "Dos productos que van bien con tu pedido" : "Un producto que va bien con tu pedido",
          preheader: "Elegidos según lo que llevaste.",
          alt: "Para acompañar lo que ya tienes.",
          intro: `${hi}Elegimos esto para acompañar ${short}.`,
          blocks: cardBlocks(input.cards, "VA BIEN CON TU PEDIDO"),
          text: input.cards.map((p) => `- ${shortProductName(p.title)}: ${packLines(p).title}. ${p.url}`),
          health: input.cards.some((p) => p.kind === "suplemento"),
        };
      case "recompra": {
        const lines = product ? packLines(product) : { title: "Pide de nuevo", detail: "Con envío gratis a todo el Perú.", cta: "Ver producto" };
        return {
          subject: "¿Se te está acabando?",
          preheader: "Pídelo hoy y no te quedes sin él.",
          alt: "¿Se te está acabando? Pídelo hoy.",
          intro: `${hi}Si usas ${short} todos los días, mira cuánto te queda. Si lo pides hoy, te llega antes de que se acabe.`,
          blocks:
            block(head, `${title(lines.title)}${para(`${lines.detail} Con envío gratis y pago al recibir en las zonas con cobertura.`)}<tr><td>${button("Pedir de nuevo", input.ctaUrl, true)}</td></tr>`, product ? photoRow(product, input.ctaUrl) : "") +
            helpBlock("¿Prefieres pedirlo por WhatsApp?", wa(`Hola, quiero pedir de nuevo ${short}.`)),
          text: [lines.title, lines.detail, `Pedir de nuevo: ${input.ctaUrl}`],
          health: product?.kind === "suplemento",
        };
      }
    }
  })();

  const why = key === "retomar" || key === "descuento" || key === "como_llega" || key === "mas_pedidos"
    ? `Recibes este correo porque dejaste un pedido a medias en ${new URL(brand.siteUrl).host} y aceptaste recibir novedades.`
    : `Recibes este correo porque compraste en ${brand.name} y aceptaste recibir novedades.`;
  const off = `Ya no quiero recibir correos de ${brand.name}`;
  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(d.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f2f7;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f4f2f7;">${esc(d.preheader)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div>
<table width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f2f7" style="background-color:#f4f2f7;"><tr><td align="center" style="padding:24px 12px;">
<table width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;">
<tr><td><a href="${esc(input.ctaUrl)}" target="_blank" style="text-decoration:none;"><img src="${esc(`${brand.bannerBase}${key}.jpg`)}" width="600" height="250" border="0" alt="${esc(d.alt)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;background-color:${NIGHT};${F}font-size:20px;line-height:28px;color:#ffffff;"></a></td></tr>
<tr><td align="center" style="padding:24px 32px;${F}font-size:16px;line-height:24px;color:${BODY};">${esc(d.intro)}</td></tr>
${d.blocks}${d.health ? `<tr><td align="center" style="padding:8px 24px 20px 24px;${F}font-size:12px;line-height:18px;color:${MUTED};">${esc(HEALTH)}</td></tr>` : ""}
<tr><td bgcolor="#f4f2f7" align="center" style="background-color:#f4f2f7;padding:20px 24px;${F}font-size:12px;line-height:18px;color:${MUTED};">${esc(why)}<br><a href="${esc(input.unsubscribeUrl)}" target="_blank" style="color:${MUTED};text-decoration:underline;">${esc(off)}</a></td></tr>
</table></td></tr></table>
</body>
</html>`;
  const text = [d.intro, "", ...d.text, ...(d.health ? ["", HEALTH] : []), "", "--", why, `${off}: ${input.unsubscribeUrl}`].join("\n");
  return { subject: d.subject, preheader: d.preheader, html, text };
}

function payText(pay: FlowPay): { title: string; detail: string } {
  switch (pay.kind) {
    case "pagado":
      return { title: "Tu pedido ya está pagado", detail: "No tienes que pagar nada al recibirlo." };
    case "resto":
      return { title: `Te falta pagar ${soles(pay.amount)}`, detail: "Ya recibimos tu adelanto. Pagas el resto al recibir o recoger tu pedido." };
    case "coordinar":
      return { title: `El total es ${soles(pay.amount)}`, detail: "Te escribimos por WhatsApp para coordinar el pago y el envío." };
    case "contra_entrega":
      return { title: `Ten listos ${soles(pay.amount)}`, detail: "Es lo que pagas al recibir tu pedido. El envío es gratis." };
  }
}

function helpBlock(question: string, href: string): string {
  return `<tr><td align="center" style="padding:8px 24px 20px 24px;${F}font-size:15px;line-height:22px;color:${BODY};">${esc(question)}<br><a href="${esc(href)}" target="_blank" style="color:${PURPLE};font-weight:bold;">Escríbenos por WhatsApp</a>. ${esc(HOURS)}</td></tr>
`.replace("Escríbenos", "Escr&#237;benos");
}

function cardBlocks(cards: readonly FlowProduct[], label: string): string {
  return cards
    .map((p) => {
      const l = packLines(p);
      const name = shortProductName(p.title);
      return block(
        label,
        `${title(name)}${l.title === name ? "" : `${lead(l.title)}`}${para(l.detail)}<tr><td>${button(l.cta, p.url)}</td></tr>`,
        photoRow(p, p.url),
      );
    })
    .join("");
}
