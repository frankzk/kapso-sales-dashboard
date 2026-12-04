// La guía GF automática espera a que el pedido deje de cambiar, y la ficha avisa si la guía viva no coincide con el pedido
// (owner, 03-12-2026, #KP210502: «¿por qué sale cobrar 149 soles si es 350 soles?»). El pedido entró a las 2:29 p. m.; la
// tienda le agregó productos y a las 2:32:03 llegó un cambio con los 3 productos pero el total todavía en S/ 149; la pasada
// creó la guía un segundo después y el total se corrigió a S/ 350 a las 2:34:55. Datos FICTICIOS salvo los montos.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GF_AUTO_QUIET_MINUTES, gfAutoStillChanging } from "@/lib/gf-auto-guide";
import { buildGfOrderInput, gfGuideMismatch, type GfOrderSource } from "@/lib/gf-courier-order";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

describe("la guía automática espera 15 minutos sin cambios de la tienda", () => {
  const changed = "2026-12-02T19:34:55Z";
  it("son 15 minutos", () => expect(GF_AUTO_QUIET_MINUTES).toBe(15));
  it("con un cambio de hace menos de 15 minutos espera, y lo dice", () => {
    expect(gfAutoStillChanging(changed, new Date("2026-12-02T19:35:30Z"))).toBe("La tienda lo cambió hace menos de un minuto: la guía sale cuando lleve 15 min sin cambios.");
    expect(gfAutoStillChanging(changed, new Date("2026-12-02T19:42:10Z"))).toBe("La tienda lo cambió hace 7 min: la guía sale cuando lleve 15 min sin cambios.");
    expect(gfAutoStillChanging(changed, new Date("2026-12-02T19:49:54Z"))).not.toBeNull();
  });
  it("a los 15 minutos sigue: la pasada de las 2:52 p. m. la habría creado con S/ 350", () => {
    expect(gfAutoStillChanging(changed, new Date("2026-12-02T19:49:55Z"))).toBeNull();
    expect(gfAutoStillChanging(changed, new Date("2026-12-02T19:52:00Z"))).toBeNull();
  });
  it("sin fecha legible no frena (no inventa una espera)", () => {
    expect(gfAutoStillChanging(null, new Date())).toBeNull();
    expect(gfAutoStillChanging("no es fecha", new Date())).toBeNull();
  });
  it("la pasada lo aplica: lee el último cambio de cada pedido, no es un fallo ni un intento, y la pasada siguiente lo vuelve a mirar", () => {
    const server = read("lib/gf-auto-guide-server.ts");
    expect(server).toContain('admin.from("orders").select("id,created_at,updated_at")');
    expect(server).toContain('const changing = gfAutoStillChanging(changedAt.get(row.order_id), new Date());');
    expect(server).toMatch(/item\.outcome = "esperando_cambios";\s*item\.detail = changing;\s*continue;/);
    // Va antes de crear nada: antes de leer la guía viva y de `createGfGuideFor`.
    expect(server.indexOf('item.outcome = "esperando_cambios"')).toBeLessThan(server.indexOf("activeAliclikBlocker(admin, row.order_id)"));
    // Y no escribe el renglón del registro ni el hecho de fallo.
    const block = server.slice(server.indexOf("const changing ="), server.indexOf("continue;", server.indexOf("const changing =")));
    expect(block).not.toContain("log()");
    expect(block).not.toContain("fail(");
  });
});

describe("¿la guía GF viva coincide con el pedido de hoy?", () => {
  const lines = [
    { sku: "63603555", title: "Cayenne Pepper", quantity: 1, price: 149 },
    { sku: "69958226", title: "Pumpkin Seed Oil", quantity: 1, price: 104 },
    { sku: "23813798", title: "Hígado", quantity: 1, price: 97 },
  ];
  const src = (total: number, l = lines): GfOrderSource => ({ externalId: "#KP210502", customerName: "Cliente Ficticio", customerPhone: "999888777",
    district: "Pueblo Libre", address: "Av. Ficticia 123", orderTotal: total, advancePaid: 0, lines: l });
  const sent = (total: number, l = lines) => { const r = buildGfOrderInput(src(total, l)); if (!r.ok) throw new Error(r.reason); return r.input; };

  it("#KP210502: la guía cobra S/ 149 y el pedido es de S/ 350; lleva los 3 productos", () => {
    expect(gfGuideMismatch(sent(149), { orderTotal: 350, advancePaid: 0, lines })).toEqual({ sentCollect: 149, nowCollect: 350, missing: [] });
  });
  it("#KP210292: además a la guía le falta un producto (2 de 3)", () => {
    expect(gfGuideMismatch(sent(416, lines.slice(0, 2)), { orderTotal: 499, advancePaid: 0, lines })).toEqual({
      sentCollect: 416, nowCollect: 499, missing: [{ sku: "23813798", title: "Hígado", quantity: 1 }] });
  });
  it("una unidad de menos también falta; un SKU repartido en dos líneas de la guía cuenta junto", () => {
    const two = [{ ...lines[0]!, quantity: 2 }];
    const guide = sent(298, two);
    expect(guide.items.filter((i) => i.sku === "63603555").reduce((s, i) => s + i.quantity, 0)).toBe(2);
    expect(gfGuideMismatch(guide, { orderTotal: 298, advancePaid: 0, lines: two })).toBeNull();
    expect(gfGuideMismatch(guide, { orderTotal: 447, advancePaid: 0, lines: [{ ...lines[0]!, quantity: 3 }] })?.missing).toEqual([{ sku: "63603555", title: "Cayenne Pepper", quantity: 1 }]);
  });
  it("coincide: sin aviso, también con adelanto validado o pagado en la web", () => {
    expect(gfGuideMismatch(sent(350), { orderTotal: 350, advancePaid: 0, lines })).toBeNull();
    const withAdvance = buildGfOrderInput({ ...src(350), advancePaid: 50 });
    expect(withAdvance.ok && gfGuideMismatch(withAdvance.input, { orderTotal: 350, advancePaid: 50, lines })).toBeNull();
    const web = buildGfOrderInput({ ...src(350), webPrepaid: true });
    expect(web.ok && gfGuideMismatch(web.input, { orderTotal: 350, advancePaid: 0, webPrepaid: true, lines })).toBeNull();
  });
  it("un adelanto validado después de la guía también es un monto distinto (GF cobraría de más)", () => {
    expect(gfGuideMismatch(sent(350), { orderTotal: 350, advancePaid: 100, lines })).toEqual({ sentCollect: 350, nowCollect: 250, missing: [] });
  });
  it("sin la guía o sin total, no avisa (no inventa)", () => {
    expect(gfGuideMismatch(null, { orderTotal: 350, advancePaid: 0, lines })).toBeNull();
    expect(gfGuideMismatch({ payment: {} }, { orderTotal: 350, advancePaid: 0, lines })).toBeNull();
    expect(gfGuideMismatch(sent(350), { orderTotal: null, advancePaid: 0, lines })).toBeNull();
  });
  it("la ficha lo lee solo con una guía GF viva y lo muestra arriba, sin «x»", () => {
    const loader = read("lib/gf-guide-mismatch-read.ts");
    expect(loader).toContain('["pendiente", "en_ruta"].includes(g.delivery_status ?? "") && !g.returned_at');
    expect(loader).toContain('.eq("tracking_id", live.guide_code!).eq("status", "sent")');
    expect(loader).toContain("if (!live || input.payments === null || input.orderTotal == null) return null;");
    expect(read("lib/orders-master-access.ts")).toContain("const gfGuideMismatch = await loadGfGuideMismatch(sb, { orderId, orderTotal: row.order_total, guides, lines: rawItems, payments: puntoPayments })");
    const drawer = read("components/order-drawer.tsx");
    expect(drawer).toContain("{detail.gfGuideMismatch && <GfGuideMismatchBanner mismatch={detail.gfGuideMismatch} />}");
    expect(drawer).toContain("GF Courier cobrará ${pen(mismatch.sentCollect)}, pero hoy hay que cobrar ${pen(mismatch.nowCollect)}.");
    expect(drawer).toContain("administración de GF puede editarla (monto y productos); si ya salió, avísale al motorizado.");
  });
  it("el MOM lo dice", () => {
    const mom = read("docs/mom/master-pedidos-v1.md");
    expect(mom).toContain("la tienda no lo cambió en los últimos 15 minutos");
    expect(mom).toContain("Guía GF distinta del pedido (owner, 03-12-2026, #KP210502)");
  });
});
