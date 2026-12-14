// Las fotos de la clienta en la pestaña «Kapso» de la ficha (MOM §25, owner
// 14-12-2026, #AUR902984: «puedes mostrar la vista previa de la imagen? sin
// tener que abrir la url en otra pestaña?»). Lo que se fija:
//   - el texto que Kapso pone a un archivo («Image attached (…) [Size… | Type…]
//     URL: …») no se muestra, solo el pie que escribió la persona;
//   - la foto sale por una ruta de Kapta, del mismo origen, y solo si es un
//     archivo guardado en Kapso;
//   - la entrega: la clave nunca viaja fuera de Kapso; el tipo no ejecuta (la
//     ruta, en test/order-kapso-media-route.test.ts);
//   - el hilo la muestra ahí mismo, y el MOM lo cita.
// Sin red ni base real.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ConversationMessage } from "@/lib/kapso";
import { kapsoAttachmentText, kapsoBlobUrl } from "@/lib/kapso-attachment";
import { kapsoMediaContentType, relayKapsoMedia } from "@/lib/kapso-media-relay";
import { kapsoThreadMessages, orderKapsoMediaHref } from "@/lib/order-kapso";

const BLOB =
  "https://app.kapso.ai/rails/active_storage/blobs/redirect/eyJfcmFpbHMiOnsiZGF0YSI6IjI4M2JmZTk4My1iZmFhIiwicHVyIjoiYmxvYl9pZCJ9fQ==--b0d3d43d17616da43781d930c127fc7aaf32b3fe/image_431ce8e72d0f.jpeg";
const KAPSO_TEXT = `Image attached (image_431ce8e72d0f.jpeg) [Size: 85.0 KB | Type: image/jpeg] URL: ${BLOB}`;

const msg = (over: Partial<ConversationMessage>): ConversationMessage => ({
  id: "m1",
  dir: "inbound",
  t: Date.UTC(2026, 11, 14, 3, 23),
  text: "",
  mediaKind: null,
  mediaUrl: null,
  status: null,
  ...over,
});

describe("kapsoAttachmentText", () => {
  it("separa el texto de Kapso (el de #AUR902984) del pie que escribió la persona", () => {
    expect(kapsoAttachmentText(KAPSO_TEXT)).toEqual({
      kind: "image",
      fileName: "image_431ce8e72d0f.jpeg",
      url: BLOB,
      caption: "",
    });
    expect(kapsoAttachmentText(`${KAPSO_TEXT}\nCaption: mi voucher`)).toMatchObject({ caption: "mi voucher" });
    expect(kapsoAttachmentText(`${KAPSO_TEXT}\nya pagué`)).toMatchObject({ caption: "ya pagué" });
    expect(kapsoAttachmentText("Audio attached (audio.ogg) [Size: 12 KB | Type: audio/ogg]")).toMatchObject({
      kind: "audio",
      url: null,
      caption: "",
    });
    expect(kapsoAttachmentText("Document attached (boleta.pdf)")).toMatchObject({ kind: "document", fileName: "boleta.pdf" });
  });

  it("un texto de la clienta queda como está", () => {
    expect(kapsoAttachmentText("hola, ya pagué")).toBeNull();
    expect(kapsoAttachmentText("Image attached")).toBeNull();
    expect(kapsoAttachmentText("te mando la Image attached (foto)")).toBeNull();
    expect(kapsoAttachmentText(null)).toBeNull();
  });
});

describe("kapsoBlobUrl", () => {
  it("solo un archivo guardado en Kapso, por https", () => {
    expect(kapsoBlobUrl(BLOB)?.hostname).toBe("app.kapso.ai");
    for (const bad of [
      BLOB.replace("https:", "http:"),
      BLOB.replace("app.kapso.ai", "evil.example"),
      BLOB.replace("app.kapso.ai", "app.kapso.ai.evil.example"),
      BLOB.replace("app.kapso.ai", "app.kapso.ai:8443"),
      BLOB.replace("https://", "https://user:pw@"),
      "https://app.kapso.ai/projects/cf65efcf/inbox",
      "https://api.kapso.ai/platform/v1/whatsapp/conversations",
      "https://app.kapso.ai/rails/active_storage/../../projects/x",
      "https://app.kapso.ai/rails/active_storage/%2e%2e/projects",
      "no es una url",
      "",
      null,
    ]) {
      expect(kapsoBlobUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("kapsoThreadMessages con fotos", () => {
  const href = (url: string) => orderKapsoMediaHref("o-1", url);

  it("la foto sale por la ruta de Kapta y sin el texto de Kapso", () => {
    const [m] = kapsoThreadMessages([msg({ mediaKind: "image", mediaUrl: BLOB, text: KAPSO_TEXT })], undefined, { mediaHref: href });
    expect(m).toMatchObject({ media: "imagen", text: "", mediaUrl: `/api/pedidos/o-1/kapso-media?u=${encodeURIComponent(BLOB)}` });
  });

  it("sin `media_url`, la dirección del texto; sin tipo, el que dice el texto", () => {
    const [m] = kapsoThreadMessages([msg({ text: KAPSO_TEXT })], undefined, { mediaHref: href });
    expect(m).toMatchObject({ media: "imagen", text: "", mediaUrl: href(BLOB) });
  });

  it("un archivo que no es de Kapso, o sin la ruta, queda sin enlace", () => {
    const [other] = kapsoThreadMessages([msg({ mediaKind: "image", mediaUrl: "https://evil.example/x.jpg" })], undefined, {
      mediaHref: href,
    });
    expect(other).toMatchObject({ media: "imagen", mediaUrl: null });
    const [plain] = kapsoThreadMessages([msg({ mediaKind: "image", mediaUrl: BLOB, text: KAPSO_TEXT })]);
    expect(plain).toMatchObject({ media: "imagen", text: "", mediaUrl: null });
    expect(JSON.stringify(plain)).not.toContain("active_storage");
  });

  it("un audio sale por la misma ruta y sin el texto de Kapso", () => {
    const audio = BLOB.replace("image_431ce8e72d0f.jpeg", "audio_9a1b.ogg");
    const [m] = kapsoThreadMessages(
      [msg({ mediaKind: "audio", mediaUrl: audio, text: `Audio attached (audio_9a1b.ogg) [Size: 12.3 KB | Type: audio/ogg; codecs=opus] URL: ${audio}` })],
      undefined,
      { mediaHref: href },
    );
    expect(m).toMatchObject({ media: "audio", text: "", mediaUrl: href(audio) });
  });

  it("un texto común no cambia", () => {
    const [m] = kapsoThreadMessages([msg({ text: "Cuando puedo recoger" })], undefined, { mediaHref: href });
    expect(m).toMatchObject({ media: null, text: "Cuando puedo recoger", mediaUrl: null });
  });
});

describe("relayKapsoMedia", () => {
  it("la clave solo viaja a Kapso; el CDN la recibe sin clave", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      expect(init?.redirect).toBe("manual");
      if (url.startsWith("https://app.kapso.ai")) {
        return new Response(null, { status: 302, headers: { location: "https://cdn.storage.example/blob.jpg?sig=1" } });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } });
    });
    const res = await relayKapsoMedia(new URL(BLOB), "kk", fetchImpl as unknown as typeof fetch);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls[0]!.headers).toEqual({ "X-API-Key": "kk" });
    expect(calls[1]).toEqual({ url: "https://cdn.storage.example/blob.jpg?sig=1", headers: {} });
  });

  it("no baja a http, no sigue sin fin, no entrega lo enorme ni lo que no hay", async () => {
    const to = (location: string) => async () => new Response(null, { status: 302, headers: { location } });
    expect((await relayKapsoMedia(new URL(BLOB), "kk", to("http://cdn.example/x") as never)).status).toBe(502);
    expect((await relayKapsoMedia(new URL(BLOB), "kk", to(BLOB) as never)).status).toBe(502);
    const big = async () =>
      new Response("x", { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(30 * 1024 * 1024) } });
    expect((await relayKapsoMedia(new URL(BLOB), "kk", big as never)).status).toBe(413);
    const gone = async () => new Response("no", { status: 404 });
    expect((await relayKapsoMedia(new URL(BLOB), "kk", gone as never)).status).toBe(404);
    const down = async () => {
      throw new Error("ECONNRESET");
    };
    expect((await relayKapsoMedia(new URL(BLOB), "kk", down as never)).status).toBe(502);
  });

  it("lo que podría ejecutarse en Kapta se entrega como descarga", () => {
    expect(kapsoMediaContentType("image/jpeg; charset=binary")).toBe("image/jpeg");
    expect(kapsoMediaContentType("image/webp")).toBe("image/webp");
    expect(kapsoMediaContentType("audio/ogg")).toBe("audio/ogg");
    expect(kapsoMediaContentType("application/pdf")).toBe("application/pdf");
    for (const bad of ["text/html", "image/svg+xml", "application/javascript", "", null]) {
      expect(kapsoMediaContentType(bad)).toBe("application/octet-stream");
    }
  });
});

describe("el hilo y el MOM", () => {
  const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

  it("la foto se ve en el hilo, solo del mismo origen; un clic la amplía ahí", () => {
    const panel = read("components/order-chatby-panel.tsx");
    expect(panel).toContain('message.media === "imagen" && message.mediaUrl?.startsWith("/") ? (');
    expect(panel).toContain("<ChatImage src={message.mediaUrl} onLoad={onMediaLoad} />");
    expect(panel).toContain('aria-label={big ? "Achicar la imagen" : "Ampliar la imagen"}');
    // La CSP solo deja imágenes de este origen: la de Chatby (afuera) sigue como enlace.
    expect(read("next.config.ts")).toContain("img-src 'self' data: blob:");
    // La pestaña pide las fotos por la ruta de Kapta.
    expect(read("app/dashboard/pedidos/actions.ts")).toContain(
      "kapsoThreadMessages(transcript, undefined, { mediaHref: (url) => orderKapsoMediaHref(orderId, url) })",
    );
  });

  it("el audio se escucha en el hilo, solo del mismo origen, y baja al darle play", () => {
    const panel = read("components/order-chatby-panel.tsx");
    expect(panel).toContain('message.media === "audio" && message.mediaUrl?.startsWith("/") ? (');
    expect(panel).toContain("<ChatAudio src={message.mediaUrl} />");
    expect(panel).toMatch(/<audio\s+controls\s+preload="none"/);
    expect(panel).toContain("Audio · no se pudo reproducir");
    expect(read("next.config.ts")).toContain(`"media-src 'self'"`);
    expect(kapsoMediaContentType("audio/ogg; codecs=opus")).toBe("audio/ogg");
  });

  it("el chat de Leads tampoco muestra el texto de Kapso bajo la foto", () => {
    expect(read("app/dashboard/leads/actions.ts")).toContain("text: attached && mediaKind ? attached.caption : m.text,");
    expect(read("app/api/leads/[leadId]/media/route.ts")).toContain("return relayKapsoMedia(target, creds.kapso_api_key);");
  });

  it("§25 lo cita", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    expect(mom).toContain("Las fotos de la conversación se ven en el hilo (14-12-2026, owner con #AUR902984");
    expect(mom).toContain("`/api/pedidos/<pedido>/kapso-media`");
    expect(mom).toContain("**los audios se escuchan en el globo**");
  });
});
