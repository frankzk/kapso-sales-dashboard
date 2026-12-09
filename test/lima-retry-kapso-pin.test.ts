// La ubicación que la clienta ya mandó por WhatsApp en KAPSO (owner, 08-12-2026;
// MOM §9.5): «necesito que consigas el GPS, pedirla por whatsapp no es opcion,
// al menos que ya la haya proporcionado por esa via en chatby o kapso». La misma
// regla que Chatby, sin escribirle nada; y el agente ya ve ese pin.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  geocoded: [] as Row[],
  conversations: [] as Row[],
  transcripts: new Map<string, unknown[]>(),
  kapsoCalls: [] as string[],
  kapsoFails: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: { googleGeocodingApiKey: () => "k" } }));
vi.mock("@/lib/geocode-google-server", () => ({
  geocodeOrderAddress: async (_admin: unknown, order: Row) => {
    h.geocoded.push(order);
    return { kind: "ok", lat: -12.2, lng: -77.2 };
  },
  latestGeocodeLimaRun: async () => null,
  googlePinnedOrderIds: async () => new Set(),
}));
vi.mock("@/lib/chatby-api", () => ({ fetchChatbyConversation: async () => ({ status: "sin_conversacion" }) }));
vi.mock("@/lib/kapso", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/kapso")>();
  return {
    ...real,
    listConversationsByPhone: async (_opts: unknown, phone: string) => {
      h.kapsoCalls.push(phone);
      if (h.kapsoFails) throw new Error("Kapso caído");
      return h.conversations;
    },
    fetchConversationTranscript: async (_opts: unknown, id: string) => real.parseConversationMessages(h.transcripts.get(id) ?? []),
  };
});

import { kapsoMessageLocation, parseConversationMessages } from "@/lib/kapso";
import { kapsoPinMessages, kapsoRetryPin, locateRetryOrder } from "@/lib/lima-retry-location";
import { retryCoordinateNote, retryGpsSource, retryLocationMissing } from "@/lib/lima-retry-auto";
import { agentTranscript } from "@/lib/agent-tools";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

function admin(orders: Row[] = []) {
  return {
    from: () => {
      const filters: Array<(r: Row) => boolean> = [];
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
        neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return q; },
        gt: (k: string, v: string) => { filters.push((r) => String(r[k]) > v); return q; },
        lte: (k: string, v: string) => { filters.push((r) => String(r[k]) <= v); return q; },
        limit: () => q,
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: orders.filter((r) => filters.every((f) => f(r))), error: null }).then(done),
      };
      return q;
    },
  } as never;
}

/** Un mensaje de Kapso como lo devuelve /whatsapp/messages con `fields=kapso(default)`. */
const msg = (id: string, at: string, extra: Row, direction = "inbound") => ({ id, timestamp: String(Date.parse(at) / 1000), kapso: { direction }, ...extra });
const pinMsg = (id: string, at: string, lat = -12.0012, lng = -76.9988, direction = "inbound") =>
  msg(id, at, { type: "location", location: { latitude: lat, longitude: lng, name: "Mi casa" } }, direction);

const ORDER = {
  order_id: "o1", store_id: "s1", coverage: "lima", latitude: null, longitude: null,
  customer_phone: "51907638060", order_created_at: "2026-12-07T05:31:17Z",
  address: "Av. Las Flores, Paradero 21", district: "San Juan de Lurigancho",
};
const kapso = { key: async (storeId: string) => (storeId === "s1" ? "clave" : null) };

beforeEach(() => {
  h.geocoded = [];
  h.conversations = [{ id: "c1", last_active_at: "2026-12-07T05:32:38Z" }];
  h.transcripts = new Map([["c1", [
    msg("m1", "2026-12-07T05:26:51Z", { type: "text", text: { body: "Hola" } }),
    pinMsg("m2", "2026-12-07T05:30:00Z"),
    msg("m3", "2026-12-07T05:31:48Z", { type: "text", text: { body: "¡Gracias!" } }, "outbound"),
  ]]]);
  h.kapsoCalls = [];
  h.kapsoFails = false;
});

describe("la ubicación que trae un mensaje de Kapso", () => {
  it("un mensaje de ubicación de WhatsApp, también anidado o con números en texto", () => {
    expect(kapsoMessageLocation({ type: "location", location: { latitude: -12.0012, longitude: -76.9988 } })).toEqual({ lat: -12.0012, lng: -76.9988 });
    expect(kapsoMessageLocation({ message: { location: { latitude: "-12.05", longitude: "-77.04" } } })).toEqual({ lat: -12.05, lng: -77.04 });
    expect(kapsoMessageLocation({ kapso: { message_type_data: { location: { lat: -12.1, lng: -77.0 } } } })).toEqual({ lat: -12.1, lng: -77.0 });
  });
  it("«Lat: …, Long: …», como Kapso muestra la ubicación (09-12-2026, #AUR902168)", () => {
    expect(kapsoMessageLocation({ text: { body: "Lat: -12.1359226, Long: -76.9913971" } })).toEqual({ lat: -12.1359226, lng: -76.9913971 });
    expect(kapsoMessageLocation({ text: { body: "lat=-12.0500 lng=-77.0400" } })).toEqual({ lat: -12.05, lng: -77.04 });
    expect(kapsoMessageLocation({ text: { body: "Lat: 40.4168, Long: -3.7038" } })).toBeNull();
  });
  it("una coordenada escrita (enlace de Maps); nada fuera del Perú ni un texto sin coordenada", () => {
    expect(kapsoMessageLocation({ text: { body: "https://maps.google.com/?q=-12.0461,-77.0428" } })).toEqual({ lat: -12.0461, lng: -77.0428 });
    expect(kapsoMessageLocation({ type: "location", location: { latitude: 40.4, longitude: -3.7 } })).toBeNull();
    expect(kapsoMessageLocation({ text: { body: "Av. Las Flores, paradero 21" } })).toBeNull();
  });
  it("la conversación la lleva en cada mensaje, y el agente la ve (antes llegaba vacía)", () => {
    const parsed = parseConversationMessages(h.transcripts.get("c1")!);
    expect(parsed.map((m) => m.location ?? null)).toEqual([null, { lat: -12.0012, lng: -76.9988 }, null]);
    expect(agentTranscript(parsed, 10)[1]).toMatchObject({ autor: "cliente", ubicacion: { latitud: -12.0012, longitud: -76.9988 } });
    expect(agentTranscript(parsed, 10)[0]).not.toHaveProperty("ubicacion");
  });
});

describe("el pin de Kapso para el reintento: la regla de Chatby", () => {
  it("su último pin desde 3 días antes del pedido, de sus conversaciones de ese teléfono", async () => {
    expect(await kapsoRetryPin(admin(), ORDER, kapso)).toBe("-12.0012, -76.9988");
    expect(h.kapsoCalls).toEqual(["51907638060"]);
  });

  it("solo los de la clienta: un punto que mandó la tienda no es suyo", async () => {
    h.transcripts.set("c1", [pinMsg("m2", "2026-12-07T05:30:00Z", -12.0012, -76.9988, "outbound")]);
    expect(await kapsoRetryPin(admin(), ORDER, kapso)).toBeNull();
    expect(kapsoPinMessages(parseConversationMessages(h.transcripts.get("c1")!))[0]).toMatchObject({ kind: "equipo" });
  });

  it("un pin de antes de los 3 días no es de esta compra; tampoco si otro pedido suyo se creó después", async () => {
    h.transcripts.set("c1", [pinMsg("m2", "2026-12-02T05:30:00Z")]);
    expect(await kapsoRetryPin(admin(), ORDER, kapso)).toBeNull();
    h.transcripts.set("c1", [pinMsg("m2", "2026-12-07T05:30:00Z")]);
    const other = { order_id: "o2", customer_phone: "51907638060", order_created_at: "2026-12-08T10:00:00Z" };
    expect(await kapsoRetryPin(admin([other]), ORDER, kapso)).toBeNull();
  });

  it("se salta las conversaciones que terminaron antes de la ventana y junta las demás", async () => {
    h.conversations = [{ id: "c2", last_active_at: "2026-12-07T06:00:00Z" }, { id: "c1", last_active_at: "2026-12-07T05:32:38Z" }, { id: "viejo", last_active_at: "2026-10-01T00:00:00Z" }];
    h.transcripts.set("c2", [msg("m9", "2026-12-07T06:00:00Z", { type: "text", text: { body: "Ok" } })]);
    h.transcripts.set("viejo", [pinMsg("v1", "2026-10-01T00:00:00Z", -12.5, -76.5)]);
    expect(await kapsoRetryPin(admin(), ORDER, kapso)).toBe("-12.0012, -76.9988");
  });

  it("sin clave de Kapso, sin celular o si Kapso falla: no hay pin, y sigue Google", async () => {
    expect(await kapsoRetryPin(admin(), { ...ORDER, store_id: "s9" }, kapso)).toBeNull();
    expect(await kapsoRetryPin(admin(), { ...ORDER, customer_phone: null }, kapso)).toBeNull();
    expect(await kapsoRetryPin(admin(), ORDER, null)).toBeNull();
    h.kapsoFails = true;
    expect(await kapsoRetryPin(admin(), ORDER, kapso)).toBeNull();
  });
});

describe("dónde entra en la búsqueda: después de Chatby y antes de Google", () => {
  it("con el pin de Kapso no se le pregunta a Google", async () => {
    const where = await locateRetryOrder(admin(), ORDER, "k", { kapso });
    expect(where.located).toEqual({ coordinate: { value: "-12.0012, -76.9988", source: "kapso" } });
    expect(h.geocoded).toEqual([]);
  });
  it("sin pin en Kapso, Google como siempre; con el pin del pedido, ni Kapso", async () => {
    h.transcripts.set("c1", []);
    expect((await locateRetryOrder(admin(), ORDER, "k", { kapso })).located).toEqual({ coordinate: { value: "-12.2, -77.2", source: "google" } });
    h.kapsoCalls = [];
    expect((await locateRetryOrder(admin(), { ...ORDER, latitude: -12.1, longitude: -77.1 }, "k", { kapso })).located).toEqual({ coordinate: null });
    expect(h.kapsoCalls).toEqual([]);
  });
  it("lo que dicen el log y el aviso", () => {
    expect(retryCoordinateNote("kapso")).toBe("ubicación que mandó la clienta por WhatsApp (Kapso)");
    expect(retryLocationMissing({ ok: false, pinSinCorroborar: "Cae en otro distrito." }, "kapso")).toContain("La ubicación que mandó por WhatsApp no la respalda el pedido");
  });
});

describe("la pasada, «Aprobar» y el MOM", () => {
  it("las dos leen Kapso con la clave de cada tienda; la pasada no en el `?dry=1`", () => {
    const pass = read("lib/lima-retry-auto-server.ts");
    expect(pass).toContain("const kapsoRead = opts.noGeocode ? null : opts.kapso ?? retryKapsoReader(admin);");
    expect(read("app/dashboard/pedidos/repro-lima/retry-actions.ts")).toContain("kapso: retryKapsoReader(admin),");
    expect(read("lib/lima-retry-location.ts")).toContain('.then(({ getStoreCreds }) => getStoreCreds(storeId, admin))');
  });
  it("la guía queda rotulada «ubicación de WhatsApp», no «Google»", () => {
    expect(read("lib/lima-retry-approve.ts")).toContain("{ source: retryGpsSource(external!.source) }");
    expect(retryGpsSource("kapso")).toBe("whatsapp");
    expect(retryGpsSource("chatby")).toBe("whatsapp");
    expect(retryGpsSource("google")).toBe("google");
  });
  it("el MOM cita al owner y dice la regla", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**La que mandó por WhatsApp en Kapso (owner, 08-12-2026).**");
    expect(mom).toContain("«necesito que consigas el GPS, pedirla por whatsapp no es opcion, al menos que ya la haya proporcionado por esa via en chatby o kapso»");
    expect(mom).toContain("el pedido, Chatby, Kapso y, al final, Google");
  });
});
