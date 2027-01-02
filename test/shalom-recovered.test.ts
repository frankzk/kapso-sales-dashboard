// La guía que vuelve a contestar tras días callada (MOM §12, 02-01-2027): su
// estado se escribe, el WhatsApp atrasado no sale. Y la pasada entera del cron,
// con Shalom y la base de mentira.

import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LATE_NOTICE_REASON, lateNoticeKinds, silenceLateNotices, trackedLate, wasSilent } from "@/lib/shalom/recovered";

const h = vi.hoisted(() => ({ track: vi.fn(), admin: {} as unknown, apply: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/db", () => ({ createAdminSupabase: () => h.admin }));
vi.mock("@/lib/env", () => ({ env: { cronSecret: () => "s3cr3t", shalomConfigured: () => true } }));
vi.mock("@/lib/shalom/session", () => ({ publicClient: () => ({ trackBatch: h.track, rateLimit: {} }) }));
vi.mock("@/lib/order-master", () => ({ recomputeOrderMasterSafe: vi.fn() }));
vi.mock("@/lib/shalom/account-cotejo", () => ({ GUIDE_CHECK_EVENT: "guide_check" }));
vi.mock("@/lib/shalom/reconcile", () => ({ applyShalomTracking: h.apply }));
vi.mock("@/lib/shalom/ose-backfill", () => ({
  backfillManualOseIds: async () => ({ buscadas: 0, resueltas: 0, sinResolver: [], errores: [] }),
}));
vi.mock("@/lib/shalom/transit-notify", async (real) => ({
  ...(await real<typeof import("@/lib/shalom/transit-notify")>()),
  enqueueTransitNotification: h.enqueue,
  processTransitNotifications: async () => ({ sent: 0, failed: 0, skipped: 0, deferred: 0, errors: [] }),
}));
vi.mock("@/lib/shalom/pickup-reminder", async (real) => ({
  ...(await real<typeof import("@/lib/shalom/pickup-reminder")>()),
  enqueueDueReminders: async () => ({ tiendas: 0, guias: 0, encolados: 0, porTope: 0, motivos: {}, errores: [] }),
}));

const { GET } = await import("@/app/api/cron/shalom-reconcile/route");

const NOW = "2027-01-02T15:00:00.000Z";
const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
/** Como lo manda Shalom: hora de Lima, sin zona. */
const lima = (n: number) => new Date(Date.now() - (n + 5) * 3_600_000).toISOString().slice(0, 19).replace("T", " ");

describe("qué avisos ya son atrasados", () => {
  it("callada: más de 48 h sin contestar; la que nunca contestó, desde que se registró", () => {
    expect(wasSilent({ last_report_at: "2026-12-16T18:00:28Z" }, NOW)).toBe(true);
    expect(wasSilent({ last_report_at: "2027-01-01T10:00:00Z" }, NOW)).toBe(false);
    expect(wasSilent({ last_report_at: null, created_at: "2026-12-17T10:00:00Z" }, NOW)).toBe(true);
    expect(wasSilent({ last_report_at: null, created_at: null }, NOW)).toBe(false);
  });

  it("la hecha a mano que Kapta ya tenía cuando pasó el hito, aunque contestara ayer", () => {
    // 02-01-2027: llegó el 11-12, Shalom decía «registrada» y el aviso salió 22 días tarde.
    const kp = { last_report_at: "2027-01-02T14:30:00Z", created_at: "2026-12-11T01:11:07Z", created_via: "shalom_pro_manual" };
    expect(trackedLate(kp, "2026-12-11 22:09:00", NOW)).toBe(true);
    // Registrada en Kapta después de llegar: su primer aviso sale.
    expect(trackedLate({ ...kp, created_at: "2027-01-02T14:00:00Z" }, "2026-12-30 10:00:00", NOW)).toBe(false);
    // La de la API que contesta siempre, como siempre.
    expect(trackedLate({ ...kp, created_via: "shalom_api" }, "2026-12-11 22:09:00", NOW)).toBe(false);
    expect(trackedLate(kp, null, NOW)).toBe(false);
  });

  it("el del hito que ya pasó y los recordatorios que ya tocaban; el de hoy sí sale", () => {
    expect(lateNoticeKinds("en_transito", "2026-12-20 10:00:00", NOW)).toEqual(["transito"]);
    expect(lateNoticeKinds("disponible_para_recojo", "2026-12-20 10:00:00", NOW)).toEqual(["disponible", "recordatorio_d3", "recordatorio_d7"]);
    // Llegó hace 4 días: el del día 7 todavía llegará a tiempo.
    expect(lateNoticeKinds("disponible_para_recojo", "2026-12-29 08:00:00", NOW)).toEqual(["disponible", "recordatorio_d3"]);
    expect(lateNoticeKinds("disponible_para_recojo", "2027-01-02 08:00:00", NOW)).toEqual([]);
    expect(lateNoticeKinds("disponible_para_recojo", null, NOW)).toEqual(["disponible", "recordatorio_d3", "recordatorio_d7"]);
    expect(lateNoticeKinds("recogido", "2026-12-20 10:00:00", NOW)).toEqual([]);
  });

  it("los cierra sin pisar uno que ya salió", async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    const admin = { from: () => ({ upsert }) } as unknown as SupabaseClient;
    expect(await silenceLateNotices(admin, { id: "g1", store_id: "t1", order_id: "o1" }, ["transito"])).toBeNull();
    expect(upsert).toHaveBeenCalledWith(
      [{ store_id: "t1", shipment_id: "g1", order_id: "o1", kind: "transito", courier: "shalom", status: "skipped", error: LATE_NOTICE_REASON }],
      { onConflict: "shipment_id,kind", ignoreDuplicates: true },
    );
    await silenceLateNotices(admin, { id: "g1", store_id: "t1", order_id: "o1" }, []);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe("la pasada del rastreo", () => {
  type Write = { table: string; op: string; value: Record<string, unknown>; ids: string[] };
  const writes: Write[] = [];
  let live: Record<string, unknown>[] = [];
  let upsertError: { message: string } | null = null;

  const guide = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    store_id: "t1",
    order_id: `o-${id}`,
    guide_code: `9000000${id.length}${id.charCodeAt(0)}`,
    shalom_codigo: "AB12",
    shalom_ose_id: 77,
    created_via: "shalom_pro_manual",
    delivery_status: "pendiente",
    pickup_state: "pendiente_de_envio",
    last_report_at: hoursAgo(400),
    created_at: hoursAgo(500),
    shalom_not_found_since: null,
    shalom_not_found_count: 0,
    ...over,
  });
  const transit = (id: string, ago: number) => ({ custom_id: id, ok: true, tracking: { status: { registrado: { fecha: lima(ago + 5) }, transito: { fecha: lima(ago) } } } });
  const no = (id: string, code: string) => ({ custom_id: id, ok: false, error: { code, message: "" } });
  const run = async () => (await GET(new NextRequest("https://x.test/api/cron/shalom-reconcile?secret=s3cr3t"))).json();
  const stampOf = (id: string) => writes.filter((w) => w.table === "shipments" && w.ids.includes(id)).map((w) => w.value);

  beforeEach(() => {
    writes.length = 0;
    upsertError = null;
    h.track.mockReset();
    h.enqueue.mockReset().mockResolvedValue(true);
    h.apply.mockReset().mockResolvedValue({ kind: "aplicado", retorno: false, pickupState: "en_transito" });
    vi.spyOn(console, "info").mockImplementation(() => {});
    h.admin = {
      from: (table: string) => {
        const w: Write = { table, op: "select", value: {}, ids: [] };
        const b: Record<string, unknown> = {};
        for (const m of ["select", "eq", "not", "order", "limit"]) b[m] = () => b;
        b.in = (_: string, ids: string[]) => ((w.ids = ids), b);
        b.update = (value: Record<string, unknown>) => ((w.op = "update"), (w.value = value), writes.push(w), b);
        b.upsert = async (rows: Record<string, unknown>[]) => {
          for (const value of rows) writes.push({ table, op: "upsert", value, ids: [] });
          return { error: upsertError };
        };
        b.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: w.op === "select" && table === "shipments" ? live : [], error: null }).then(ok);
        return b;
      },
    };
  });

  it("la recuperada cambia de estado con su aviso atrasado cerrado antes", async () => {
    live = [guide("a")];
    h.track.mockResolvedValue([transit("a", 200)]);
    h.apply.mockImplementation(async () => {
      expect(writes.filter((w) => w.op === "upsert").map((w) => [w.value.kind, w.value.status])).toEqual([["transito", "skipped"]]);
      return { kind: "aplicado", retorno: false, pickupState: "en_transito" };
    });
    const res = await run();
    expect(h.track).toHaveBeenCalledTimes(1);
    expect(h.track.mock.calls[0]![0]).toEqual([{ custom_id: "a", numero: live[0]!.guide_code, codigo: "AB12" }]);
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ applied: 1, reported: 1 });
  });

  it("la que contesta siempre avisa como siempre: la de la API, y la de mano que se acaba de mover", async () => {
    live = [guide("a", { last_report_at: hoursAgo(1), created_via: "shalom_api" }), guide("bb", { last_report_at: hoursAgo(1) })];
    h.track.mockResolvedValue([transit("a", 200), transit("bb", 2)]);
    await run();
    expect(writes.some((w) => w.op === "upsert")).toBe(false);
    for (const shipmentId of ["a", "bb"]) expect(h.enqueue).toHaveBeenCalledWith(h.admin, expect.objectContaining({ shipmentId, kind: "transito" }));
  });

  it("la de mano que contestaba con el estado congelado tampoco manda el aviso atrasado", async () => {
    live = [guide("a", { last_report_at: hoursAgo(1) })];
    h.track.mockResolvedValue([transit("a", 200)]);
    await run();
    expect(writes.filter((w) => w.op === "upsert").map((w) => [w.value.kind, w.value.status])).toEqual([["transito", "skipped"]]);
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it("si el aviso no se puede cerrar, no se escribe el estado y la guía sigue callada", async () => {
    upsertError = { message: "sin conexión" };
    live = [guide("a")];
    h.track.mockResolvedValue([transit("a", 200)]);
    const res = await run();
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(stampOf("a").every((v) => !("last_report_at" in v))).toBe(true);
    expect(res.errors[0]).toContain("aviso atrasado sin cerrar");
  });

  it("rechazada por el código, se pregunta por el OSE ID en el lote siguiente y se sella una vez", async () => {
    live = [guide("a"), guide("bb"), guide("ccc")];
    h.track.mockImplementation(async (items: { custom_id: string; ose_id?: string }[]) =>
      items.map((i) => {
        if (!i.ose_id) return no(i.custom_id, "not_found");
        return i.custom_id === "a" ? transit("a", 200) : no(i.custom_id, i.custom_id === "bb" ? "upstream_rejected" : "not_found");
      }),
    );
    await run();
    expect(h.track).toHaveBeenCalledTimes(2);
    expect(h.track.mock.calls[1]![0]).toEqual(["a", "bb", "ccc"].map((custom_id) => ({ custom_id, ose_id: "77" })));
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(stampOf("a")).toHaveLength(1);
    expect(stampOf("a")[0]).toHaveProperty("last_report_at");
    // «Ingrese un código» por el OSE ID: la caja se movió y el código está mal. No
    // es una guía vencida: sin racha, para que nadie le genere otra.
    expect(stampOf("bb")).toEqual([{ shalom_checked_at: expect.any(String) }]);
    // Ninguna de las dos formas la encuentra: esa sí suma.
    expect(stampOf("ccc")).toEqual([expect.objectContaining({ shalom_not_found_count: 1 })]);
  });
});
