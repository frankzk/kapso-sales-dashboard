// 30-12-2026: la base se quedó sin memoria once veces en un día. Lo que más pedía era lo mismo, repetido: las guías de
// los pedidos de Lima seis veces por carga, el historial de reintentos en cada carga, el permiso del chat abierto cada
// 12 segundos y un año de pedidos cada hora. Ninguna regla cambia: se lee menos veces.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { catalogOrderDays } from "@/lib/aliclik-catalog";
import { forgetRetryHistory, loadRecentRetryHistory } from "@/lib/lima-retry-history-access";
import { forgetOpenLeads, OPEN_LEAD_ACCESS_MS, openLeadAccess, type AuthorizedLeadContext } from "@/lib/open-lead-access";
import { isWaitingPickup } from "@/lib/repro-lima-pending-access";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("Repro Lima lee las salidas una sola vez por carga", () => {
  const src = read("lib/repro-lima-pending-access.ts");

  it("una lectura de `shipments` en toda la carga", () => {
    expect(src.match(/from\("shipments"\)/g)).toHaveLength(1);
    expect(read("lib/lima-management-access.ts")).not.toContain('"shipments"');
    // Todas las columnas que mira cada parte van en esa lectura.
    for (const column of ["status_category", "aliclik_transport_name", "aliclik_expected_dispatch_date", "aliclik_reported_dispatch_date"]) {
      expect(src).toContain(column);
    }
  });

  it("la guía por recoger se filtra igual que en la base: un estado vacío no cuenta", () => {
    const guide = { courier: "aliclik", status_category: "pending", delivery_status: "pendiente", dispatched_at: null, out_for_delivery_at: null, returned_at: null };
    expect(isWaitingPickup(guide)).toBe(true);
    expect(isWaitingPickup({ ...guide, courier: "gf_courier" })).toBe(true);
    for (const change of [
      { courier: "fenix" }, { courier: null }, { status_category: "delivered" }, { status_category: null },
      { delivery_status: "anulado" }, { delivery_status: "transferido" }, { delivery_status: null },
      { dispatched_at: "2026-12-30T15:00:00Z" }, { out_for_delivery_at: "2026-12-30T15:00:00Z" }, { returned_at: "2026-12-30T15:00:00Z" },
    ]) expect(isWaitingPickup({ ...guide, ...change }), JSON.stringify(change)).toBe(false);
  });
});

describe("el historial de reintentos se recuerda 10 minutos", () => {
  beforeEach(() => forgetRetryHistory());
  const NOW = new Date("2026-12-30T20:00:00Z");
  const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  const fakeAdmin = (fail = false) => {
    let reads = 0;
    const query: Record<string, unknown> = {};
    for (const step of ["select", "in", "eq", "gte", "order", "range"]) query[step] = () => query;
    query.then = (ok: (value: unknown) => unknown) => { reads += 1; return Promise.resolve({ data: [], error: fail ? { message: "sin conexión" } : null }).then(ok); };
    return { admin: { from: () => query } as never, reads: () => reads };
  };

  it("quienes ven las mismas tiendas comparten la lectura, en cualquier orden", async () => {
    const db = fakeAdmin();
    await Promise.all([loadRecentRetryHistory(db.admin, ["s1", "s2"], NOW), loadRecentRetryHistory(db.admin, ["s2", "s1"], later(0.1))]);
    await loadRecentRetryHistory(db.admin, ["s1", "s2"], later(9));
    expect(db.reads()).toBe(1);
    await loadRecentRetryHistory(db.admin, ["s1"], later(9));
    expect(db.reads()).toBe(2);
    await loadRecentRetryHistory(db.admin, ["s1", "s2"], later(10));
    expect(db.reads()).toBe(3);
  });

  it("un fallo no se recuerda", async () => {
    await expect(loadRecentRetryHistory(fakeAdmin(true).admin, ["s1"], NOW)).rejects.toThrow("sin conexión");
    await expect(loadRecentRetryHistory(fakeAdmin().admin, ["s1"], NOW)).resolves.toEqual({});
  });
});

describe("la ficha abierta del lead", () => {
  beforeEach(() => forgetOpenLeads());
  const yes: AuthorizedLeadContext = { userId: "ana", storeId: "s1", phone: null, kapsoConversationId: null, waPhoneNumberId: null, routingEnabled: false };

  it("recuerda el sí 30 segundos, por persona y por lead", async () => {
    const ask = vi.fn(async () => yes);
    await openLeadAccess("ana", "l1", ask, 0);
    await openLeadAccess("ana", "l1", ask, OPEN_LEAD_ACCESS_MS - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    await openLeadAccess("beto", "l1", ask, 1);
    await openLeadAccess("ana", "l2", ask, 1);
    expect(ask).toHaveBeenCalledTimes(3);
    await openLeadAccess("ana", "l1", ask, OPEN_LEAD_ACCESS_MS);
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("solo la usan las dos relecturas: tomar, renovar y enviar preguntan siempre", () => {
    const actions = read("app/dashboard/leads/actions.ts");
    expect(actions.match(/authorizeOpenLead\(leadId\)/g)).toHaveLength(2);
    expect(actions.match(/getRecentStoreCreds\(/g)).toHaveLength(1);
    expect(actions).toContain("const live = refreshActiveOnly && !includeOlder;");
    for (const name of ["claimLead", "renewLeadClaim"]) {
      const fn = actions.slice(actions.indexOf(`export async function ${name}(`));
      expect(fn.slice(0, 400), name).toContain("await authorizeLead(leadId)");
    }
  });

  it("las credenciales recordadas no incluyen una tienda con app propia ni una lectura fallida", () => {
    expect(read("lib/ingest.ts")).toContain("keep: (creds) => creds !== null && creds.shopify_app !== OWN_APP,");
  });
});

describe("el catálogo de Aliclik de cada hora", () => {
  it("mira el año a las 3 a. m. de Lima y los últimos 30 días en las demás", () => {
    expect(catalogOrderDays(new Date("2026-12-30T08:07:00Z"))).toBe(365);
    for (const hour of ["00", "07", "09", "15", "20"]) expect(catalogOrderDays(new Date(`2026-12-30T${hour}:07:00Z`)), hour).toBe(30);
  });

  it("solo el cron: el botón de sincronizar mira el año", () => {
    expect(read("app/api/cron/aliclik-catalog/route.ts")).toContain("{ orderDays: catalogOrderDays(new Date()) },");
    expect(read("app/dashboard/envios/aliclik/actions.ts")).not.toContain("orderDays");
    expect(read("lib/aliclik-catalog.ts")).toContain("sync.orderDays ?? CATALOG_ORDER_DAYS_FULL");
  });
});

describe("el MOM y el DEPLOY lo cuentan", () => {
  it("MOM §9.5, §16 y §38.12", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    for (const text of [
      "**Las guías de los pedidos se leen una vez por carga (30-12-2026).**",
      "El porcentaje se calcula cada 10 minutos",
      "**Que la base no responda no es no tener permisos (30-12-2026).**",
      "«No pudimos leer tus permisos»",
      "el cron de cada hora mira el último año una vez al día, a las 3 a. m. de Lima, y los últimos 30 días en las demás pasadas",
    ]) expect(mom).toContain(text);
  });
  it("DEPLOY", () => {
    expect(read("DEPLOY.md")).toContain("### 30-12-2026 · La base no responde: aviso en vez de «sin permisos», y menos lecturas (sin migración");
  });
});
