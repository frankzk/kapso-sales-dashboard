// Owner, 11-12-2026: «¿cómo hacemos para que se cuente la gestión en
// automático?» y «basta con 2 intentos en días distintos y ahí quedó». La
// llamada con Anura que termina sin respuesta registra sola el «No contesta» en
// la guía Pendiente del pedido, una vez por día de Lima, y el segundo día
// cierra la incidencia (anula la guía y descarta la recuperación).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/anura-fake-db";

const discard = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock("@/lib/recovery-discard", () => ({ discardRecovery: (...a: unknown[]) => discard(...a) }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterForShipmentsSafe: vi.fn(async () => ({})) }));
vi.mock("@/lib/shipments-access", () => ({
  withRecoveryState: vi.fn(async (_sb: unknown, rows: { id: string }[]) => rows.map((r) => ({ ...r, recovery: "activa" }))),
}));

import { ANURA_NO_ANSWER_MIN_RING_S, anuraCallCountsAsNoAnswer } from "@/lib/repro-provincia-anura";
import { registerAnuraNoAnswerOnGuide } from "@/lib/repro-provincia-anura-server";
import { REPRO_NO_ANSWER_CLOSE_REASON } from "@/lib/shipments";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

const STORE = "dcab8bf5-23ec-49f5-8e20-f75a8f978297";
const ORDER = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

function call(over: Partial<Parameters<typeof anuraCallCountsAsNoAnswer>[0] & { id: string }> = {}) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    mode: "pedido",
    direction: "out",
    order_id: ORDER,
    store_id: STORE,
    user_id: USER,
    status: "no_contestada" as const,
    closed_by_timeout: false,
    bill_seconds: 0,
    started_at: "2026-12-11T15:00:00Z",
    answered_at: null,
    ended_at: "2026-12-11T15:00:40Z", // 10:00 en Lima, timbró 40 s
    ...over,
  };
}

describe("qué llamada de Anura cuenta como «No contesta»", () => {
  it("no contestó con timbre suficiente, ocupado o buzón", () => {
    expect(anuraCallCountsAsNoAnswer(call())).toBe(true);
    expect(anuraCallCountsAsNoAnswer(call({ status: "ocupado", ended_at: "2026-12-11T15:00:03Z" }))).toBe(true);
    expect(
      anuraCallCountsAsNoAnswer(
        call({ status: "contestada", answered_at: "2026-12-11T15:00:40Z", ended_at: "2026-12-11T15:00:42Z", bill_seconds: 2 }),
      ),
    ).toBe(true);
  });

  it("no cuenta: colgada al instante, una charla de verdad, fallida, cerrada por Kapta, lead o sin quien llamó", () => {
    expect(ANURA_NO_ANSWER_MIN_RING_S).toBe(15);
    expect(anuraCallCountsAsNoAnswer(call({ ended_at: "2026-12-11T15:00:05Z" }))).toBe(false);
    expect(
      anuraCallCountsAsNoAnswer(
        call({ status: "contestada", answered_at: "2026-12-11T15:00:10Z", ended_at: "2026-12-11T15:02:00Z", bill_seconds: 110 }),
      ),
    ).toBe(false);
    expect(anuraCallCountsAsNoAnswer(call({ status: "fallida" }))).toBe(false);
    expect(anuraCallCountsAsNoAnswer(call({ closed_by_timeout: true }))).toBe(false);
    expect(anuraCallCountsAsNoAnswer(call({ mode: "lead" }))).toBe(false);
    expect(anuraCallCountsAsNoAnswer(call({ user_id: null }))).toBe(false);
  });
});

describe("registerAnuraNoAnswerOnGuide", () => {
  let db: FakeDb;
  const guide = (over: Record<string, unknown> = {}) => ({
    id: "44444444-4444-4444-8444-444444444444",
    store_id: STORE,
    order_id: ORDER,
    courier: "aliclik",
    delivery_status: "pendiente",
    status_category: "in_transit",
    reroute_attempts: 0,
    next_followup_at: null,
    created_at: "2026-12-01T10:00:00Z",
    ...over,
  });
  beforeEach(() => {
    discard.mockClear();
    db = createFakeDb({ shipments: [guide()], shipment_calls: [] });
  });

  it("primer día: suma el intento a nombre de quien llamó y la guía sigue Pendiente", async () => {
    const detail = await registerAnuraNoAnswerOnGuide(db.client, call());
    expect(detail).toBe("gestión automática: «No contesta», Intento 1");
    expect(db.tables.shipments![0]).toMatchObject({ delivery_status: "pendiente", reroute_attempts: 1, next_followup_at: null });
    expect(db.tables.shipment_calls!).toHaveLength(1);
    expect(db.tables.shipment_calls![0]).toMatchObject({
      agent: USER,
      kind: "call",
      new_status: "pendiente",
      occurred_at: "2026-12-11T15:00:40Z",
    });
    expect(db.tables.shipment_calls![0]!.note).toContain("No contesta (llamada con Anura: no contestó");
    expect(discard).not.toHaveBeenCalled();
  });

  it("la segunda llamada del mismo día no suma", async () => {
    await registerAnuraNoAnswerOnGuide(db.client, call());
    const detail = await registerAnuraNoAnswerOnGuide(db.client, call({ id: "55555555-5555-4555-8555-555555555555", ended_at: "2026-12-11T15:01:40Z" }));
    expect(detail).toBe("gestión automática: hoy ya contaba un «No contesta»");
    expect(db.tables.shipments![0]!.reroute_attempts).toBe(1);
    expect(db.tables.shipment_calls!).toHaveLength(1);
  });

  it("el segundo día distinto cierra: anula la guía y descarta la recuperación", async () => {
    db = createFakeDb({
      shipments: [guide({ reroute_attempts: 1 })],
      shipment_calls: [{ shipment_id: guide().id, kind: "call", new_status: "pendiente", occurred_at: "2026-12-10T15:00:00Z" }],
    });
    const detail = await registerAnuraNoAnswerOnGuide(db.client, call());
    expect(detail).toBe("gestión automática: «No contesta», guía anulada");
    expect(db.tables.shipments![0]).toMatchObject({ delivery_status: "anulado", reroute_attempts: 2, claimed_by: null });
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard.mock.calls[0]![1]).toMatchObject({
      orderId: ORDER,
      actor: USER,
      reason: REPRO_NO_ANSWER_CLOSE_REASON,
      payload: { via: "sin_respuesta" },
    });
  });

  it("sin guía Pendiente del pedido no toca nada", async () => {
    db = createFakeDb({ shipments: [guide({ delivery_status: "en_ruta" })], shipment_calls: [] });
    expect(await registerAnuraNoAnswerOnGuide(db.client, call())).toBeNull();
    expect(db.tables.shipment_calls!).toHaveLength(0);
  });

  it("una llamada que no cuenta no toca nada", async () => {
    expect(await registerAnuraNoAnswerOnGuide(db.client, call({ status: "fallida" }))).toBeNull();
    expect(db.tables.shipments![0]!.reroute_attempts).toBe(0);
  });
});

describe("el webhook y la ficha usan la misma regla", () => {
  it("el webhook la llama al terminar una llamada de pedido y nunca se cae por ella", () => {
    const src = flat(read("lib/anura/webhook.ts"));
    expect(src).toContain("if (anuraCallCountsAsNoAnswer(updated)) { try {");
    expect(src).toContain('await import("@/lib/repro-provincia-anura-server")');
  });
  it("«No contesta» a mano: el segundo del mismo día se anota sin sumar, y el último descarta la recuperación", () => {
    const src = flat(read("app/dashboard/envios/actions.ts"));
    expect(src).toContain("if (noAnswerCountedToday(");
    expect(src).toContain("No contesta (hoy ya contaba un intento; este no suma).");
    expect(src).toContain('(input.disposition === "no_contesta" && t.status === "anulado" ? REPRO_NO_ANSWER_CLOSE_REASON : null)');
    expect(src).toContain('via: cancelReason ? "cliente_cancela" : "sin_respuesta"');
  });
});

describe("el MOM, DESIGN y DEPLOY lo documentan", () => {
  it("la regla y la excepción de Anura", () => {
    const mom = flat(read("docs/mom/master-pedidos-v1.md"));
    expect(mom).toContain("**Dos «No contesta» en días distintos y ahí quedó (owner, 11-12-2026:");
    expect(mom).toContain("**Con una excepción desde el 11-12-2026** (owner: «¿cómo hacemos para que se cuente la gestión en automático?»)");
    expect(mom).toContain("(2 «No contesta» en días distintos; eran 7 hasta el 11-12-2026)");
    expect(read("DESIGN.md")).toContain("«Hoy ya se contó un intento: se anota y no suma»");
    expect(read("DEPLOY.md")).toContain("### 11-12-2026 · Repro Provincia: dos «No contesta» en días distintos cierran la incidencia");
  });
});
