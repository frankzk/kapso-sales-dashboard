// El texto que Kapso pone a un mensaje con archivo y la dirección del archivo
// guardado (MOM §25, owner 14-12-2026, #AUR902984: «puedes mostrar la vista
// previa de la imagen? sin tener que abrir la url en otra pestaña?»).
//
// Kapso no da un pie de foto vacío: el cuerpo del mensaje es
//
//   Image attached (image_431ce8e72d0f.jpeg) [Size: 85.0 KB | Type: image/jpeg]
//   URL: https://app.kapso.ai/rails/active_storage/blobs/redirect/…/image_431ce8e72d0f.jpeg
//
// y así salía en el hilo, en vez de la foto. Aquí se separa ese texto de lo que
// la persona escribió de verdad, y se reconoce la dirección del archivo.
//
// PURO: sin red ni base. Lo usan la pestaña «Kapso» de la ficha, el chat de
// Leads y la ruta que entrega el archivo.

import type { MediaKind } from "@/lib/kapso";

export interface KapsoAttachmentText {
  /** Qué archivo dice el texto que es (`Image attached` → imagen). */
  kind: MediaKind;
  /** El nombre del archivo, el que va entre paréntesis. */
  fileName: string | null;
  /** La dirección que trae el texto, tal cual (se valida con `kapsoBlobUrl`). */
  url: string | null;
  /** Lo que queda del texto: el pie que escribió la persona, o vacío. */
  caption: string;
}

const KIND: Record<string, MediaKind> = {
  image: "image",
  photo: "image",
  sticker: "sticker",
  audio: "audio",
  voice: "audio",
  video: "video",
  document: "document",
  file: "document",
};

// «<Tipo> attached (<archivo>) [<tamaño | tipo>] URL: <dirección>», cada parte
// después de «attached» opcional; al menos una tiene que estar (más abajo).
const ATTACHED =
  /^\s*(image|photo|sticker|audio|voice|video|document|file)\s+attached\b[ \t]*(?:\(([^)\n]*)\))?\s*(?:\[([^\]\n]*)\])?\s*(?:URL:\s*(\S+))?/i;

/**
 * El texto de Kapso de un mensaje con archivo, separado. Null si el texto no
 * es ese: un «Image attached» suelto, sin archivo, tamaño ni dirección, puede
 * haberlo escrito la clienta y se deja como está. PURA.
 */
export function kapsoAttachmentText(text: string | null | undefined): KapsoAttachmentText | null {
  const source = typeof text === "string" ? text : "";
  const match = ATTACHED.exec(source);
  if (!match) return null;
  const [whole, word, fileName, details, url] = match;
  if (!fileName && !details && !url) return null;
  const caption = source
    .slice(whole.length)
    .replace(/^\s*(?:caption|pie(?: de foto)?)\s*:\s*/i, "")
    .trim();
  return {
    kind: KIND[(word ?? "").toLowerCase()] ?? "document",
    fileName: fileName?.trim() || null,
    url: url ?? null,
    caption,
  };
}

/**
 * La dirección de un archivo guardado en Kapso que Kapta puede pedir con la
 * clave de la tienda: https, `app.kapso.ai` y bajo `/rails/active_storage/`
 * (donde Kapso guarda los archivos de WhatsApp). Cualquier otra, null: el
 * mensaje viene de afuera, y con la clave no se piden otras páginas de Kapso
 * ni de nadie. PURA.
 */
export function kapsoBlobUrl(raw: string | null | undefined): URL | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "app.kapso.ai" || url.port !== "") return null;
  if (url.username || url.password) return null;
  if (!url.pathname.startsWith("/rails/active_storage/")) return null;
  // `..` ya lo resuelve `new URL`; se descarta igual si quedó codificado.
  if (/%2e%2e/i.test(url.pathname)) return null;
  return url;
}
