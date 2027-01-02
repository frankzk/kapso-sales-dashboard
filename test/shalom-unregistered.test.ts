import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * «Guías de Shalom» (MOM §12, 31-12-2026, 0398). El caso: preguntaron de qué
 * pedido era una guía que estaba en la cuenta de Shalom y no en Kapta. Cotejar
 * Shalom no la iba a encontrar: su pedido ya tenía otra. Nombres, celulares y
 * documentos de aquí son inventados.
 */

const track = vi.fn();
const list = vi.fn();
vi.mock("@/lib/shalom/session", () => ({
  SHALOM_STORE_COLUMNS: "org_id,shalom_pro_email",
  publicClient: () => ({ trackBatch: track }),
  readWithFreshSession: async (_a: unknown, _s: string, _st: unknown, run: (c: unknown) => unknown) => run({ ordersSince: list }),
}));

import {
  classifyGuide,
  competingSiblings,
  EXPIRED_STATE,
  guideGroup,
  guideQueries,
  matchOrders,
  readMatches,
  shalomInstant,
  siblingsOf,
  wasSent,
  type CandidateOrder,
  type MatchableOrder,
  type OrderGuide,
} from "@/lib/shalom/unregistered";
import { saveShalomListings, saveUnregisteredGuides, type ShalomListingRead } from "@/lib/shalom/unregistered-server";
import type { ShalomListingGuide } from "@/lib/shalom/account-match";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

const guide = (over: Partial<ShalomListingGuide> = {}): ShalomListingGuide => ({
  guia: "900000001",
  codigo: "AB12",
  serie: "S1",
  listingId: 11,
  createdAt: "2026-12-14T21:00:00.000Z",
  document: "10000001",
  phone: "900000001",
  name: "ROSA PRUEBA EJEMPLO",
  ...over,
});
const order = (over: Partial<MatchableOrder> = {}): MatchableOrder => ({
  orderId: "o1",
  createdAt: "2026-12-10T15:00:00Z",
  customerName: "Rosa Prueba",
  customerPhone: "51900000001",
  document: "10000001",
  ...over,
});
const own = (over: Partial<OrderGuide> = {}): OrderGuide => ({
  courier: "shalom",
  guideCode: "900000099",
  deliveryStatus: "entregado",
  pickupState: "recogido",
  createdAt: "2026-12-12T15:00:00Z",
  dead: false,
  ...over,
});
const candidate = (guides: OrderGuide[], over: Partial<CandidateOrder> = {}): CandidateOrder => ({
  orderId: "o1",
  via: "dni",
  closed: false,
  guides,
  ...over,
});

describe("de qué pedido puede ser la guía", () => {
  it("por DNI, por celular con o sin el mismo nombre, y por dos nombres solo si no hay nada mejor", () => {
    expect(matchOrders(guide(), [order()])).toEqual([{ order_id: "o1", via: "dni" }]);
    expect(matchOrders(guide({ document: null }), [order()])).toEqual([{ order_id: "o1", via: "telefono_nombre" }]);
    expect(matchOrders(guide({ document: null, name: "LUIS OTRO" }), [order()])).toEqual([{ order_id: "o1", via: "telefono" }]);
    const byName = order({ orderId: "o2", customerPhone: "51900000777", document: null, customerName: "Prueba Rosa María" });
    expect(matchOrders(guide(), [byName])).toEqual([{ order_id: "o2", via: "nombre" }]);
    expect(matchOrders(guide(), [byName, order()])).toEqual([{ order_id: "o1", via: "dni" }]);
  });

  it("un solo nombre en común, u otro DNI, no alcanza", () => {
    const other = { customerPhone: "51900000777", document: null };
    expect(matchOrders(guide(), [order({ ...other, customerName: "Rosa Distinta" })])).toEqual([]);
    expect(matchOrders(guide(), [order({ customerPhone: "51900000777", document: "20000002" })])).toEqual([]);
  });

  it("fuera de la ventana de Cotejar Shalom no es suya", () => {
    expect(matchOrders(guide(), [order({ createdAt: "2026-12-20T15:00:00Z" })])).toEqual([]);
    expect(matchOrders(guide(), [order({ createdAt: "2026-10-01T15:00:00Z" })])).toEqual([]);
  });

  it("lo guardado se lee con cuidado", () => {
    expect(readMatches([{ order_id: "o1", via: "dni" }, { order_id: "o2", via: "otro" }, null, "x"])).toEqual([{ order_id: "o1", via: "dni" }]);
    expect(readMatches("no")).toEqual([]);
  });
});

describe("el veredicto", () => {
  it("el pedido ya tenía otra guía: enviada de más si Shalom recibió la caja, aparte si no", () => {
    expect(classifyGuide([candidate([own()])], [], true)).toBe("duplicada");
    expect(guideGroup("duplicada", true)).toBe("duplicadas");
    expect(guideGroup("duplicada", false)).toBe("sin_enviar");
    // Sin dato del rastreo se mira con las enviadas, no se esconde.
    expect(guideGroup("duplicada", null)).toBe("duplicadas");
  });

  it("la entregada por otro courier también cubre el pedido", () => {
    expect(classifyGuide([candidate([own({ courier: "olva", pickupState: null })])], [], true)).toBe("duplicada");
  });

  it("viajó con esta y la de Kapta no se movió: no es un envío de más", () => {
    const quiet = own({ deliveryStatus: "pendiente", pickupState: "pendiente_de_envio" });
    expect(classifyGuide([candidate([quiet])], [], true)).toBe("cambiar_guia");
    expect(guideGroup("cambiar_guia", true)).toBe("registrar");
    // Ninguna de las dos salió: sobra una.
    expect(classifyGuide([candidate([quiet])], [], false)).toBe("duplicada");
  });

  it("la que volvió, la anulada y la que Shalom no conoce no cubren el pedido", () => {
    for (const g of [
      own({ deliveryStatus: "anulado", pickupState: "retorno_iniciado" }),
      own({ deliveryStatus: "anulado", pickupState: null }),
      own({ deliveryStatus: "devuelto", pickupState: "devuelto_al_origen" }),
      own({ deliveryStatus: "pendiente", pickupState: "pendiente_de_envio", dead: true }),
    ]) {
      expect(classifyGuide([candidate([g])], [], true)).toBe("falta_registrar");
    }
  });

  it("dos pedidos posibles: es del que espera guía; duplicada si los dos tienen; el anulado sin guía no discute", () => {
    const free = candidate([], { orderId: "o2" });
    expect(classifyGuide([candidate([own()]), free], [], true)).toBe("falta_registrar");
    // Con un parecido flojo, o si esperan los dos, decide una persona.
    expect(classifyGuide([candidate([own()]), { ...free, via: "telefono" }], [], true)).toBe("varios");
    expect(classifyGuide([candidate([]), free], [], true)).toBe("varios");
    expect(classifyGuide([candidate([own()]), candidate([own()], { orderId: "o2" })], [], true)).toBe("duplicada");
    expect(classifyGuide([candidate([own()]), { ...free, closed: true }], [], true)).toBe("duplicada");
  });

  it("dos guías sueltas de la misma persona se señalan entre ellas", () => {
    expect(classifyGuide([candidate([])], ["900000002"], true)).toBe("duplicada");
    expect(classifyGuide([], ["900000002"], true)).toBe("duplicada");
    expect(classifyGuide([], [], true)).toBe("sin_pedido");
    const p = (guideNumber: string, document: string | null, phone: string | null, name: string) => ({ guideNumber, document, phone, name });
    const a = p("1", "10000001", "900000001", "Rosa Prueba");
    expect(siblingsOf(a, [a, p("2", "10000001", null, "R"), p("3", "20000002", "900000001", "Rosa Prueba"), p("4", null, "900000001", "Rosa P")]).map((g) => g.guideNumber)).toEqual(["2", "4"]);
  });

  it("la vencida no llevó ninguna caja: va aparte y no acusa a las demás", () => {
    expect(wasSent(EXPIRED_STATE)).toBe(false);
    for (const v of ["duplicada", "falta_registrar", "varios", "sin_pedido"] as const) expect(guideGroup(v, false, true)).toBe("sin_enviar");
    const expired = { n: "1", sent: false, expired: true };
    const paper = { n: "2", sent: false, expired: false };
    const moved = { n: "3", sent: true, expired: false };
    expect(competingSiblings(true, [expired, paper, moved]).map((s) => s.n)).toEqual(["3"]);
    expect(competingSiblings(false, [expired, paper, moved]).map((s) => s.n)).toEqual(["2", "3"]);
  });

  it("salió si Shalom la tuvo en sus manos", () => {
    expect(wasSent("pendiente_de_envio")).toBe(false);
    for (const s of ["registrado_en_agencia", "en_transito", "disponible_para_recojo", "recogido"]) expect(wasSent(s)).toBe(true);
    expect(wasSent(null)).toBeNull();
  });
});

describe("lo que se escribe en el buscador", () => {
  it("el número, venga como venga", () => {
    expect(guideQueries("108068239")).toEqual(["108068239"]);
    expect(guideQueries(" guía 108 068 239 ")[0]).toBe("108068239");
    expect(guideQueries("108068239 - D7MN")[0]).toBe("108068239");
    expect(guideQueries("aur5x754016722201")).toContain("AUR5X754016722201");
    expect(guideQueries("2660913-26")).toEqual(["2660913", "2660913-26"]);
    expect(guideQueries("hola")).toEqual([]);
    expect(guideQueries("")).toEqual([]);
  });

  it("la fecha de Shalom sin zona es la de Lima", () => {
    expect(shalomInstant("2026-12-14 22:30:00")).toBe("2026-12-15T03:30:00.000Z");
    expect(shalomInstant("2026-12-14T22:30:00Z")).toBe("2026-12-14T22:30:00.000Z");
    expect(shalomInstant("2026-12-14")).toBe("2026-12-14T17:00:00.000Z");
    expect(shalomInstant("ayer")).toBeNull();
  });
});

// ── La escritura ─────────────────────────────────────────────────────────────

type Tables = Record<string, Record<string, unknown>[]>;
/** Una base mínima: filtra por eq/in/is y deja anotado lo que se escribe. */
function fakeDb(tables: Tables, failing: Record<string, string> = {}) {
  const upserts: { table: string; rows: Record<string, unknown>[] }[] = [];
  const updates: { table: string; patch: Record<string, unknown>; numbers: unknown }[] = [];
  const admin = {
    from(table: string) {
      let rows = tables[table] ?? [];
      let patch: Record<string, unknown> | null = null;
      let numbers: unknown = null;
      const done = () => {
        if (failing[table]) return { data: null, error: { message: failing[table] } };
        if (patch) updates.push({ table, patch, numbers });
        return { data: rows, error: null };
      };
      const q = {
        select: () => q,
        update: (p: Record<string, unknown>) => ((patch = p), q),
        upsert: (r: Record<string, unknown> | Record<string, unknown>[]) => {
          if (!failing[table]) upserts.push({ table, rows: Array.isArray(r) ? r : [r] });
          return Promise.resolve({ error: failing[table] ? { message: failing[table] } : null });
        },
        eq: (c: string, v: unknown) => {
          if (c === "guide_number") numbers = v;
          if (!patch) rows = rows.filter((r) => r[c] === undefined || r[c] === v);
          return q;
        },
        in: (c: string, v: unknown[]) => {
          if (c === "guide_number") numbers = v;
          if (!patch) rows = rows.filter((r) => v.includes(r[c]));
          return q;
        },
        is: () => q,
        not: () => q,
        gte: () => q,
        lte: () => q,
        or: () => q,
        limit: () => q,
        then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(done()).then(ok, ko),
      };
      return q;
    },
  };
  return { admin: admin as never, upserts, updates };
}

const ORG = "org-1";
const listing = (guides: ShalomListingGuide[], over: Partial<ShalomListingRead> = {}): ShalomListingRead => ({
  orgId: ORG,
  storeIds: ["tienda-b", "tienda-a"],
  desde: "2026-11-17",
  guides,
  entero: true,
  ...over,
});
const master = (id: string, phone: string, name = "Rosa Prueba") => ({
  order_id: id,
  store_id: "tienda-a",
  order_created_at: "2026-12-10T15:00:00Z",
  customer_name: name,
  customer_phone: phone,
});
const deadline = () => ({ deadlineMs: Date.now() + 200_000 });

beforeEach(() => {
  track.mockReset();
  track.mockResolvedValue([]);
  list.mockReset();
  // La repetición espera unos segundos a que Shalom se desahogue.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => vi.useRealTimers());
/** Corre el guardado sin esperar de verdad. */
async function run<T>(work: Promise<T>): Promise<T> {
  let settled = false;
  const done = work.finally(() => void (settled = true));
  while (!settled) await vi.advanceTimersByTimeAsync(1_000);
  return done;
}
const reply = (guia: string, code: string, message = "") => ({ custom_id: guia, ok: false, error: { code, message } });

describe("guardar lo que Kapta no tiene", () => {
  it("solo las que no están en Kapta, con su pedido, y la que Kapta anuló con el suyo", async () => {
    const db = fakeDb({
      shipments: [
        { guide_code: "900000002", courier: "shalom", delivery_status: "entregado", pickup_state: "recogido", order_id: "o9" },
        { guide_code: "900000003", courier: "shalom", delivery_status: "anulado", pickup_state: null, order_id: "o8" },
        // Volvió: «anulado» con retorno no es una guía anulada.
        { guide_code: "900000004", courier: "shalom", delivery_status: "anulado", pickup_state: "retorno_iniciado", order_id: "o7" },
      ],
      shalom_order_drafts: [{ order_id: "o1", store_id: "tienda-a", document: "10000001" }],
      order_master: [master("o1", "51900000555")],
    });
    const report = await run(saveUnregisteredGuides(
      db.admin,
      listing([guide(), guide({ guia: "900000002" }), guide({ guia: "900000003" }), guide({ guia: "900000004" })]),
      deadline(),
    ));
    expect(report).toMatchObject({ listado: 4, sinRegistrar: 1, anuladas: 1, conPedido: 2, errores: [] });
    const rows = db.upserts.find((u) => u.table === "shalom_unregistered_guides")!.rows;
    expect(rows.map((r) => [r.guide_number, r.kapta_status, r.order_matches])).toEqual([
      ["900000001", "sin_registrar", [{ order_id: "o1", via: "dni" }]],
      ["900000003", "anulada", [{ order_id: "o8", via: "anulada" }]],
    ]);
    // Siempre la misma tienda para la cuenta, y nunca se pisa quién la revisó.
    expect(rows[0]).toMatchObject({ org_id: ORG, account_store_id: "tienda-a", registered_at: null, gone_at: null });
    for (const r of rows) {
      expect(Object.keys(r)).not.toContain("dismissed_at");
      expect(Object.keys(r)).not.toContain("first_seen_at");
    }
    expect(db.upserts.find((u) => u.table === "shalom_listing_reads")!.rows[0]).toMatchObject({ guides: 4, unregistered: 1, listed_from: "2026-11-17" });
  });

  it("pregunta a Shalom por las que siguen en viaje y guarda su hito", async () => {
    track.mockResolvedValue([
      { custom_id: "900000001", ok: true, tracking: { status: { registrado: { fecha: "2026-12-14 16:00:00" }, destino: { fecha: "2026-12-16 09:00:00" } } } },
      reply("900000005", "shalom_quota_exceeded", "hay mucha demanda"),
    ]);
    const db = fakeDb({
      shalom_unregistered_guides: [
        { guide_number: "900000006", shalom_created_at: "2026-12-14T21:00:00Z", shalom_state: "recogido", dismissed_at: null },
      ],
    });
    const report = await run(saveUnregisteredGuides(
      db.admin,
      listing([guide(), guide({ guia: "900000005" }), guide({ guia: "900000006" }), guide({ guia: "900000007", codigo: null })]),
      deadline(),
    ));
    // La recogida ya no cambia, y sin código no hay cómo preguntar.
    expect(track.mock.calls[0]![0].map((i: { numero: string }) => i.numero)).toEqual(["900000001", "900000005"]);
    expect(report).toMatchObject({ rastreadas: 1, vencidas: 0, rechazos: { "shalom_quota_exceeded: hay mucha demanda": 1 } });
    // La que no atendió por demanda se pregunta otra vez, sola.
    expect(track.mock.calls[1]![0].map((i: { numero: string }) => i.numero)).toEqual(["900000005"]);
    expect(db.updates).toEqual([
      {
        table: "shalom_unregistered_guides",
        numbers: "900000001",
        patch: expect.objectContaining({ shalom_state: "disponible_para_recojo", shalom_state_at: "2026-12-16T14:00:00.000Z" }),
      },
    ]);
  });

  it("la que Shalom no encuentra se confirma por su OSE ID antes de darla por vencida", async () => {
    track.mockImplementation(async (items: { custom_id: string; ose_id?: string }[]) =>
      items.map((i) =>
        // Una se encuentra por el OSE ID: su código estaba mal, no venció.
        i.ose_id === "22"
          ? { custom_id: i.custom_id, ok: true, tracking: { status: { transito: { fecha: "2026-12-16 09:00:00" } } } }
          : reply(i.custom_id, "not_found", "No se encontró la orden de servicio."),
      ),
    );
    const tables: Tables = {
      // La guía conocida que prueba que el `id` del listado es el OSE ID.
      shipments: [{ guide_code: "900000050", courier: "shalom", delivery_status: "pendiente", pickup_state: null, order_id: "o9", shalom_ose_id: 50 }],
      shalom_unregistered_guides: [{ guide_number: "900000003", shalom_created_at: "2026-12-14T21:00:00Z", shalom_state: "en_transito", dismissed_at: null }],
    };
    const guides = [
      guide({ guia: "900000050", listingId: 50 }),
      guide({ guia: "900000001", listingId: 21 }),
      guide({ guia: "900000002", listingId: 22 }),
      guide({ guia: "900000003", listingId: 23 }),
    ];
    const db = fakeDb(tables);
    const report = await run(saveUnregisteredGuides(db.admin, listing(guides), deadline()));
    expect(track.mock.calls[1]![0]).toEqual([
      { custom_id: "900000001", ose_id: "21" },
      { custom_id: "900000002", ose_id: "22" },
      { custom_id: "900000003", ose_id: "23" },
    ]);
    expect(report).toMatchObject({ rastreadas: 3, vencidas: 2, rechazos: {}, errores: [] });
    const states = Object.fromEntries(db.updates.map((u) => [u.numbers, "shalom_state" in u.patch ? u.patch.shalom_state : "(igual)"]));
    // La que ya había viajado conserva lo último que se supo de ella.
    expect(states).toEqual({ "900000001": EXPIRED_STATE, "900000002": "en_transito", "900000003": "(igual)" });

    // Si el `id` del listado no es el OSE ID, no se pregunta por él.
    track.mockClear();
    await run(saveUnregisteredGuides(fakeDb(tables).admin, listing([guide({ guia: "900000050", listingId: 51 }), ...guides.slice(1)]), deadline()));
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("cierra la que ya se registró y la que borraron en Shalom; con el listado a medias no da ninguna por borrada", async () => {
    const tables: Tables = {
      shipments: [{ guide_code: "900000002", courier: "shalom", delivery_status: "pendiente", pickup_state: null, order_id: "o1" }],
      shalom_unregistered_guides: [
        { guide_number: "900000002", shalom_created_at: "2026-12-14T21:00:00Z", shalom_state: null, dismissed_at: null },
        { guide_number: "900000008", shalom_created_at: "2026-12-14T21:00:00Z", shalom_state: null, dismissed_at: null },
        // Del borde viejo, que Shalom entrega a medias: no se sabe.
        { guide_number: "900000009", shalom_created_at: "2026-11-18T21:00:00Z", shalom_state: null, dismissed_at: null },
      ],
    };
    const whole = fakeDb(tables);
    await run(saveUnregisteredGuides(whole.admin, listing([guide({ guia: "900000002" })]), deadline()));
    expect(whole.updates.map((u) => [Object.keys(u.patch)[0], u.numbers])).toEqual([
      ["registered_at", ["900000002"]],
      ["gone_at", ["900000008"]],
    ]);
    const half = fakeDb(tables);
    await run(saveUnregisteredGuides(half.admin, listing([guide({ guia: "900000002" })], { entero: false }), deadline()));
    expect(half.updates.map((u) => Object.keys(u.patch)[0])).toEqual(["registered_at"]);
  });

  it("sin la 0398 lo dice y no rompe el cron", async () => {
    const db = fakeDb({}, { shalom_unregistered_guides: "relation does not exist" });
    const report = await run(saveUnregisteredGuides(db.admin, listing([guide()]), deadline()));
    expect(report.errores).toEqual(["guías guardadas: relation does not exist"]);
    expect(track).not.toHaveBeenCalled();
  });

  it("el cron reutiliza el listado que ya bajó y lee solo la cuenta que nadie intentó", async () => {
    const store = (id: string, email: string) => ({ id, org_id: ORG, shalom_pro_email: email, shalom_pro_password_enc: "x" });
    const db = fakeDb({ stores: [store("tienda-b", "uno@prueba.test"), store("tienda-a", "UNO@prueba.test"), store("tienda-c", "dos@prueba.test")] });
    list.mockResolvedValue([]);
    const reports = await run(saveShalomListings(db.admin, [listing([guide()])], ["tienda-a", "tienda-b"], deadline()));
    expect(reports).toHaveLength(2);
    expect(list).toHaveBeenCalled();
    list.mockClear();
    await run(saveShalomListings(db.admin, [], ["tienda-a", "tienda-c"], deadline()));
    expect(list).not.toHaveBeenCalled();
  });
});

describe("lo que nunca puede pasar", () => {
  const files = [
    "db/migrations/0398_shalom_unregistered_guides.sql",
    "lib/shalom/unregistered.ts",
    "lib/shalom/unregistered-server.ts",
    "lib/shalom/unregistered-access.ts",
    "app/dashboard/envios/shalom/actions.ts",
    "components/shalom-guides.tsx",
  ];
  it("la clave de recojo no se guarda ni se enseña", () => {
    for (const f of files) expect(read(f)).not.toMatch(/pickup_code|pickupCode|listingPickupCodes/);
  });
  it("no crea, vincula ni anula guías, ni toca pedidos", () => {
    const server = read("lib/shalom/unregistered-server.ts") + read("app/dashboard/envios/shalom/actions.ts");
    expect(server).not.toMatch(/registerExistingShalomGuide|deleteOrder|createOrder|order_events/);
    for (const m of server.matchAll(/from\("([a-z_]+)"\)\s*\.(?:update|upsert|insert|delete)/g)) {
      expect(m[1]).toMatch(/^shalom_(unregistered_guides|listing_reads)$/);
    }
  });
  it("revisar y leer piden gestionar envíos", () => {
    const actions = read("app/dashboard/envios/shalom/actions.ts");
    expect(actions.match(/await session\(\)/g)).toHaveLength(2);
    expect(actions).toContain('can("master.edit")');
  });
  it("el cron guarda después de cotejar, con el listado que ya tiene", () => {
    const route = read("app/api/cron/shalom-cotejo/route.ts");
    expect(route.indexOf("saveShalomListings(admin")).toBeGreaterThan(route.indexOf("await cotejarShalom("));
  });
});
