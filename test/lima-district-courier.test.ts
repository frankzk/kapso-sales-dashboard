// El primer courier por distrito en Lima (MOM §29.17; owner, 28-12-2026:
// «pasa Carabayllo a AUTOECOM», «Callao para Swayp»). Lo que se fija aquí: qué
// pedidos entran, que lo elegido a mano manda, que lo que el courier no puede
// llevar sigue por GF Courier, y que con una guía dudosa NO se crea otra.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  locate: vi.fn(),
  preview: vi.fn(),
  createAliclik: vi.fn(),
  swayp: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: { aliclikWriteEnabled: () => true, swaypEnabled: () => true, chatbyApiKey: () => "" } }));
vi.mock("@/lib/lima-retry-location", () => ({
  locateRetryOrder: mocks.locate,
  retryAgentReadForStore: async () => null,
  retryGeocodeKeyForStore: async () => null,
  retryKapsoReader: () => null,
}));
vi.mock("@/lib/aliclik-guide", () => ({
  aliclikReadScopeFor: async () => ({ scope: { orgId: "org" } }),
  aliclikContextFor: async () => ({ ctx: { row: {} } }),
  previewAliclikGuideFor: mocks.preview,
  createAliclikGuideFor: mocks.createAliclik,
}));
vi.mock("@/lib/swayp-directa", () => ({ emitirGuiaSwaypDirecta: mocks.swayp }));
vi.mock("@/lib/swayp-reenvio", () => ({ DIRECT_GUIDE_ORDER_COLUMNS: "id" }));

import {
  LIMA_FIRST_COURIER,
  aliclikAttemptState,
  isFirstSend,
  limaFirstCourier,
  limaFirstCourierDryNote,
  limaFirstCourierSkipped,
  swaypAttemptState,
  swaypDistrictDay,
} from "@/lib/lima-district-courier";
import { sendByDistrictCourier } from "@/lib/lima-district-courier-server";
import { guideCreatorPhrase } from "@/lib/guide-note";
import { MOTIVE_ORIGIN_KINDS } from "@/lib/aliclik-output-policy";
import type { OrderMasterRow } from "@/lib/types";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const row = (over: Partial<OrderMasterRow> = {}) =>
  ({ order_id: "o1", store_id: "s1", order_name: "#KP1", district: "Carabayllo", dispatch_courier: null, dispatch_scheduled_on: null, ...over }) as OrderMasterRow;

const CARABAYLLO = LIMA_FIRST_COURIER["150106"]!;
const CALLAO = LIMA_FIRST_COURIER["070101"]!;

describe("qué pedidos entran a la regla", () => {
  it("Carabayllo por AUTOECOM y Callao por Swayp, se escriba como se escriba", () => {
    for (const d of ["Carabayllo", "CARABAYLLO", " carabayllo "]) expect(limaFirstCourier(row({ district: d }))?.courier).toBe("aliclik");
    for (const d of ["Callao", "CALLAO", "callao"]) expect(limaFirstCourier(row({ district: d }))?.courier).toBe("fenix");
  });

  it("solo esos dos distritos: los demás del Callao y «Lima» a secas siguen por GF Courier", () => {
    for (const d of ["Ventanilla", "Bellavista", "La Perla", "Comas", "Lima", "", null]) expect(limaFirstCourier(row({ district: d }))).toBeNull();
    expect(Object.keys(LIMA_FIRST_COURIER).sort()).toEqual(["070101", "150106"]);
  });

  it("un courier elegido a mano o un día programado mandan sobre la regla", () => {
    expect(limaFirstCourier(row({ dispatch_courier: "gf_courier" }))).toBeNull();
    expect(limaFirstCourier(row({ dispatch_scheduled_on: "2027-01-05" }))).toBeNull();
  });

  it("solo el primer envío: nada que ya salió, ni una guía de ese courier que alguien anuló", () => {
    const o = (over: object) => ({ courier: "gf_courier", delivery_status: "anulado", custody_state: "empresa", ...over });
    expect(isFirstSend("aliclik", [])).toBe(true);
    expect(isFirstSend("aliclik", [o({})])).toBe(true);
    expect(isFirstSend("aliclik", [o({ courier: "por_definir", delivery_status: "pendiente" })])).toBe(true);
    expect(isFirstSend("aliclik", [o({ dispatched_at: "2026-12-20T10:00:00Z" })])).toBe(false);
    expect(isFirstSend("aliclik", [o({ custody_state: "devuelto" })])).toBe(false);
    expect(isFirstSend("aliclik", [o({ courier: "aliclik" })])).toBe(false);
    expect(isFirstSend("fenix", [o({ courier: "fenix" })])).toBe(false);
  });
});

describe("el día de la guía Swayp", () => {
  it("mañana, hasta el corte del turno noche (21:20); después, el siguiente", () => {
    expect(swaypDistrictDay("2026-12-28", 10 * 60)).toBe("2026-12-29");
    expect(swaypDistrictDay("2026-12-28", 21 * 60 + 19)).toBe("2026-12-29");
    expect(swaypDistrictDay("2026-12-28", 21 * 60 + 20)).toBe("2026-12-30");
  });
  it("el sábado, el lunes a cualquier hora; el domingo tarde ya no llega al lunes", () => {
    expect(swaypDistrictDay("2027-01-02", 22 * 60)).toBe("2027-01-04");
    expect(swaypDistrictDay("2027-01-03", 12 * 60)).toBe("2027-01-04");
    expect(swaypDistrictDay("2027-01-03", 22 * 60)).toBe("2027-01-05");
  });
});

describe("¿se puede sacar por otro courier?", () => {
  it("Aliclik: solo sin intento o con un 4xx", () => {
    expect(aliclikAttemptState(null, false)).toBe("libre");
    expect(aliclikAttemptState({ status: "failed", http_status: 400 }, false)).toBe("libre");
    expect(aliclikAttemptState({ status: "pending", http_status: null }, false)).toBe("en_curso");
    expect(aliclikAttemptState({ status: "failed", http_status: 500 }, false)).toBe("revisar");
    expect(aliclikAttemptState({ status: "failed", http_status: null }, false)).toBe("revisar");
    expect(aliclikAttemptState({ status: "sent", http_status: 201 }, false)).toBe("revisar");
    expect(aliclikAttemptState({ status: "sent", http_status: 201 }, true)).toBe("libre");
  });
  it("Swayp: un rechazo no frena; lo pedido sin salida en Kapta, sí", () => {
    expect(swaypAttemptState([])).toBe("libre");
    expect(swaypAttemptState([{ state: "rejected", child_id: null }, { state: "created", child_id: "x" }])).toBe("libre");
    for (const state of ["review", "pending", "created"]) expect(swaypAttemptState([{ state, child_id: null }])).toBe("revisar");
  });
});

/** Un `admin` mínimo: cada tabla responde una lista (o la siguiente de una cola). */
function fakeAdmin(tables: Record<string, unknown[][]>) {
  const reads: string[] = [];
  return {
    reads,
    from(table: string) {
      reads.push(table);
      const queue = tables[table] ?? [[]];
      const rows = queue.length > 1 ? queue.shift()! : queue[0]!;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok);
      return q;
    },
  };
}
type Admin = Parameters<typeof sendByDistrictCourier>[0];
const send = (tables: Record<string, unknown[][]>, rule = CARABAYLLO, now = new Date("2026-12-28T15:00:00Z")) =>
  sendByDistrictCourier(fakeAdmin(tables) as unknown as Admin, row({ district: rule.district }), rule, now);

const AUTO = { transportId: 7, transportName: "AutoEcom Logistic", selectable: true };
const ORDER = { id: "o1", total_refunded: 0, financial_status: "pending", payment_gateway: "cod" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.locate.mockResolvedValue({ located: { coordinate: null } });
  mocks.preview.mockResolvedValue({ ok: true, collectTotal: 149, couriers: [{ transportId: 3, transportName: "ALIDRIVER", selectable: true }, AUTO] });
  mocks.createAliclik.mockResolvedValue({ orderNumber: "AUR5X1" });
  mocks.swayp.mockResolvedValue({ code: "50000132589" });
});

describe("Carabayllo por AUTOECOM", () => {
  it("crea la guía de AUTOECOM, nunca la de ALIDRIVER, como primer envío", async () => {
    expect(await send({})).toMatchObject({ outcome: "creada", guide: "AUR5X1" });
    expect(mocks.createAliclik.mock.calls[0]![1]).toMatchObject({ transportId: 7, expectedCollectTotal: 149, motivoSalidaAdicional: null });
    expect(mocks.createAliclik.mock.calls[0]![3]).toMatchObject({ kind: "distrito_lima", scheduledOn: "2026-12-28" });
  });

  it("cotiza y crea con la ubicación que mandó la clienta por WhatsApp, y lo dice", async () => {
    mocks.locate.mockResolvedValue({ located: { coordinate: { value: "-11.8, -77.0", source: "kapso" } } });
    const sent = await send({});
    expect(mocks.preview.mock.calls[0]![1]).toMatchObject({ coordinate: "-11.8, -77.0" });
    expect(mocks.createAliclik.mock.calls[0]![1]).toMatchObject({ coordinate: "-11.8, -77.0" });
    expect(sent).toMatchObject({ outcome: "creada", detail: expect.stringContaining("WhatsApp") });
  });

  it("sin ubicación, sin AUTOECOM o con un no de Aliclik: sigue por GF Courier", async () => {
    mocks.locate.mockResolvedValueOnce({ located: { miss: "sin_edificio" } });
    expect(await send({})).toMatchObject({ outcome: "sigue_gf", detail: expect.stringContaining("no tiene ubicación") });
    mocks.preview.mockResolvedValueOnce({ ok: true, couriers: [{ transportId: 3, transportName: "ALIDRIVER", selectable: true }] });
    expect(await send({})).toMatchObject({ outcome: "sigue_gf" });
    expect(mocks.createAliclik).not.toHaveBeenCalled();
    mocks.createAliclik.mockResolvedValueOnce({ error: "Aliclik rechazó el pedido: No hay stock disponible" });
    expect(await send({ aliclik_order_requests: [[], [{ status: "failed", http_status: 400 }]] })).toMatchObject({
      outcome: "sigue_gf",
      detail: expect.stringContaining("No hay stock disponible"),
    });
  });

  it("si no se sabe si Aliclik la creó, no se crea otra", async () => {
    mocks.createAliclik.mockResolvedValueOnce({ timedOut: true, error: "Aliclik no respondió a tiempo." });
    expect(await send({})).toMatchObject({ outcome: "en_curso" });
    mocks.createAliclik.mockResolvedValueOnce({ locked: true, error: "Hay otra creación en marcha." });
    expect(await send({})).toMatchObject({ outcome: "en_curso" });
    mocks.createAliclik.mockResolvedValueOnce({ error: "Internal server error" });
    expect(await send({ aliclik_order_requests: [[], [{ status: "failed", http_status: 500 }]] })).toMatchObject({ outcome: "revisar" });
    mocks.createAliclik.mockResolvedValueOnce({ error: "No se pudo guardar en Kapta.", orderNumber: "AUR5X9" });
    expect(await send({})).toMatchObject({ outcome: "revisar" });
  });

  it("en la pasada siguiente, un intento sin resolver frena antes de buscar la ubicación", async () => {
    expect(await send({ aliclik_order_requests: [[{ status: "pending", http_status: null }]] })).toMatchObject({ outcome: "en_curso" });
    expect(await send({ aliclik_order_requests: [[{ status: "failed", http_status: 500 }]] })).toMatchObject({ outcome: "revisar" });
    expect(mocks.locate).not.toHaveBeenCalled();
    expect(mocks.createAliclik).not.toHaveBeenCalled();
  });

  it("un pedido que ya salió va como siempre", async () => {
    expect(await send({ shipments: [[{ courier: "gf_courier", delivery_status: "anulado", dispatched_at: "2026-12-20T10:00:00Z" }]] })).toEqual({ outcome: "no_aplica" });
  });
});

describe("Callao por Swayp", () => {
  it("emite la guía para mañana, como automático de la regla", async () => {
    const sent = await send({ orders: [[ORDER]] }, CALLAO);
    expect(sent).toMatchObject({ outcome: "creada", guide: "50000132589" });
    expect(mocks.swayp.mock.calls[0]![1]).toMatchObject({
      actorId: null,
      dispatchDateIso: "2026-12-29T00:00:00.000Z",
      automatico: { origen: "distrito_lima", distrito: "Callao" },
    });
  });

  it("sin stock en Swayp (hoy, todo lo de Aurela) sigue por GF Courier", async () => {
    mocks.swayp.mockResolvedValueOnce({ error: "Sin stock Swayp en lima para: Producto X." });
    expect(await send({ orders: [[ORDER]] }, CALLAO)).toMatchObject({ outcome: "sigue_gf", detail: expect.stringContaining("Sin stock Swayp") });
  });

  it("con un pago registrado o pagado en la web no va por Swayp: cobraría el total otra vez", async () => {
    expect(await send({ orders: [[ORDER]], order_payments: [[{ id: "p" }]] }, CALLAO)).toMatchObject({ outcome: "sigue_gf" });
    expect(await send({ orders: [[{ ...ORDER, financial_status: "paid", payment_gateway: "checkout" }]] }, CALLAO)).toMatchObject({ outcome: "sigue_gf" });
    expect(mocks.swayp).not.toHaveBeenCalled();
  });

  it("si Swayp pudo haberla emitido, no se crea otra: la mira una persona", async () => {
    mocks.swayp.mockResolvedValueOnce({ error: "Emisión pendiente de revisión: timeout" });
    expect(await send({ orders: [[ORDER]], swayp_guide_emissions: [[], [{ state: "review", child_id: null }]] }, CALLAO)).toMatchObject({ outcome: "revisar" });
    mocks.swayp.mockClear();
    expect(await send({ orders: [[ORDER]], swayp_guide_emissions: [[{ state: "review", child_id: null }]] }, CALLAO)).toMatchObject({ outcome: "revisar" });
    expect(mocks.swayp).not.toHaveBeenCalled();
  });
});

describe("la pasada de la guía GF", () => {
  const server = read("lib/gf-auto-guide-server.ts");
  it("intenta el courier del distrito después de mirar guías vivas y antes de crear la de GF", () => {
    const at = server.indexOf("await sendByDistrictCourier(");
    expect(at).toBeGreaterThan(server.indexOf("await pendingGfIntent(admin, row.order_id)"));
    expect(at).toBeLessThan(server.indexOf("result = await createGfGuideFor("));
  });
  it("solo en Activo, y con una guía dudosa avisa en vez de seguir por GF", () => {
    expect(server).toContain("if (rule && !simulate) {");
    expect(server).toMatch(/if \(sent\.outcome === "revisar"\) \{[^}]*await fail\(sent\.detail\);\s*continue;/);
    expect(server).toContain('if (sent.outcome === "sigue_gf") districtNote = sent.detail;');
  });
});

describe("lo que se lee", () => {
  it("el registro dice por qué fue por GF Courier, y la simulación qué intentaría", () => {
    expect(limaFirstCourierSkipped(CALLAO, "Sin stock Swayp en lima.")).toBe("Callao sale primero por Swayp, pero no pudo: Sin stock Swayp en lima. Fue por GF Courier.");
    expect(limaFirstCourierDryNote(CARABAYLLO)).toBe("En Activo se intentaría primero por AUTOECOM (primer courier de Carabayllo).");
  });
  it("el origen se nombra y no puede justificar otra salida", () => {
    expect(guideCreatorPhrase(null, "distrito_lima")).toBe("automáticamente (primer courier del distrito)");
    expect(MOTIVE_ORIGIN_KINDS).not.toContain("distrito_lima");
  });
  it("el MOM y el panel dicen lo mismo que el código", () => {
    const mom = read("docs/mom/master-pedidos-v1.md");
    expect(mom).toContain("**Primer courier por distrito (owner, 28-12-2026).**");
    const catalog = read("lib/automations-catalog.ts");
    for (const { district } of Object.values(LIMA_FIRST_COURIER)) {
      expect(mom).toContain(`| ${district} |`);
      expect(catalog).toContain(district);
    }
  });
});
