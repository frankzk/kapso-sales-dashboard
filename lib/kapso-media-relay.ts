// Entrega desde Kapta un archivo de WhatsApp guardado en Kapso (el voucher del
// Yape, una foto, un audio): el navegador no tiene la clave de Kapso, y la CSP
// solo deja cargar imágenes del mismo origen. Lo usan el chat de Leads
// (/api/leads/[id]/media) y la pestaña «Kapso» de la ficha del pedido
// (/api/pedidos/[id]/kapso-media). Cada ruta decide antes quién puede pedirlo.

const KAPSO_MEDIA_HOSTS = new Set(["app.kapso.ai", "api.kapso.ai"]);
const MAX_REDIRECTS = 5;
/** Techo de un archivo de WhatsApp (cuando Kapso declara el tamaño). */
export const KAPSO_MEDIA_MAX_BYTES = 25 * 1024 * 1024;
/** Lo que se espera a que Kapso empiece a responder. */
const HEADERS_TIMEOUT_MS = 20_000;

/**
 * El tipo con que se entrega el archivo. Se sirve desde ESTE origen, así que un
 * tipo que ejecute (text/html, image/svg+xml) no pasa: fuera de imágenes
 * comunes, audio, video y PDF, se entrega como descarga opaca. PURA.
 */
export function kapsoMediaContentType(raw: string | null | undefined): string {
  const ct = (raw ?? "").split(";")[0]!.trim().toLowerCase();
  return /^(image\/(png|jpe?g|gif|webp|bmp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|application\/pdf)$/.test(ct)
    ? ct
    : "application/octet-stream";
}

function plain(text: string, status: number): Response {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/**
 * Pide el archivo a Kapso con la clave de la tienda y lo devuelve tal cual,
 * sin guardarlo. Las redirecciones se siguen A MANO: Kapso manda a un CDN de
 * almacenamiento, y la clave solo viaja mientras el pedido sigue en un host de
 * Kapso (`fetch` conserva los encabezados al cambiar de origen).
 */
export async function relayKapsoMedia(
  target: URL,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADERS_TIMEOUT_MS);
  let current = target;
  let upstream: Response;
  try {
    let hops = 0;
    for (;;) {
      const onKapso = current.protocol === "https:" && KAPSO_MEDIA_HOSTS.has(current.hostname);
      upstream = await fetchImpl(current.toString(), {
        headers: onKapso ? { "X-API-Key": apiKey } : {},
        redirect: "manual",
        signal: controller.signal,
      });
      if (upstream.status < 300 || upstream.status >= 400) break;
      const loc = upstream.headers.get("location");
      if (!loc || hops >= MAX_REDIRECTS) return plain("too many redirects", 502);
      let next: URL;
      try {
        next = new URL(loc, current);
      } catch {
        return plain("bad redirect", 502);
      }
      if (next.protocol !== "https:") return plain("forbidden redirect", 502);
      current = next;
      hops += 1;
    }
  } catch {
    return plain("upstream error", 502);
  } finally {
    // Solo la espera de la respuesta: el archivo (un video largo) baja sin apuro.
    clearTimeout(timer);
  }
  if (!upstream.ok || !upstream.body) {
    return plain("media unavailable", upstream.status === 404 ? 404 : 502);
  }
  const declared = Number(upstream.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > KAPSO_MEDIA_MAX_BYTES) {
    return plain("media too large", 413);
  }
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": kapsoMediaContentType(upstream.headers.get("content-type")),
      "x-content-type-options": "nosniff",
      // De quien lo pidió y por una hora: reabrir la ficha o el chat es
      // instantáneo, sin dejar el archivo en cachés compartidos.
      "cache-control": "private, max-age=3600",
    },
  });
}
