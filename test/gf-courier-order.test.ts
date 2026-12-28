import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { allocateLines, buildGfOrderInput, gfDistrictText, GF_CONFIRMS_WITHOUT_DATE, gfGuideConfirmed, gfNotesInSync, gfOrderNote, splitName, type GfOrderSource } from "@/lib/gf-courier-order";
import { mapGfStatus } from "@/lib/gf-courier-status";

const sum = (items: { quantity: number; unit_price: number }[]) => Math.round(items.reduce((s, i) => s + i.unit_price * 100 * i.quantity, 0));
const base: GfOrderSource = { externalId: "#1001", customerName: "María Quispe Rojas", customerPhone: "987654321", district: "San Juan de Lurigancho",
  address: "Av. Próceres 1234", reference: "Frente al parque", latitude: -11.98, longitude: -77.01, orderTotal: 129, advancePaid: 30,
  lines: [{ sku: "FAJ-M", title: "Faja", quantity: 1, price: 149 }] };

describe("pedido Kapta → GF", () => {
  it("arma el cuerpo con nombre separado, gps, adelanto y monto a cobrar", () => {
    const r = buildGfOrderInput(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.recipient).toEqual({ first_name: "María", last_name: "Quispe Rojas", phone: "987654321" });
    expect(r.input.destination).toEqual({ district: "San Juan de Lurigancho", address: "Av. Próceres 1234", reference: "Frente al parque", gps: "-11.98,-77.01" });
    expect(r.input.payment).toEqual({ total: 129, advance_paid: 30, amount_to_collect: 99 });
    expect(sum(r.input.items)).toBe(12900);
  });
  it("prefiere el ubigeo del territorio cuando existe", () => {
    const r = buildGfOrderInput({ ...base, ubigeo: "150132" });
    expect(r.ok && r.input.destination.ubigeo).toBe("150132");
  });
  it("cuadra al céntimo aunque el importe no se divida entre las unidades", () => {
    const items = allocateLines([{ sku: "A", quantity: 3, price: 10 }, { sku: "B", quantity: 2, price: 7.5 }], 4999)!;
    expect(sum(items)).toBe(4999);
    expect(items.filter((i) => i.sku === "A").reduce((s, i) => s + i.quantity, 0)).toBe(3);
    expect(new Set(items.filter((i) => i.sku === "A").map((i) => i.unit_price)).size).toBeLessThanOrEqual(2);
  });
  it("no inventa datos: rechaza sin SKU, sin apellido, sin distrito o con adelanto mayor al total", () => {
    expect(buildGfOrderInput({ ...base, lines: [{ sku: null, quantity: 1, price: 10 }] })).toMatchObject({ ok: false });
    expect(buildGfOrderInput({ ...base, customerName: "   " })).toMatchObject({ ok: false, reason: expect.stringContaining("nombre") });
    // Solo nombre (#KP205891 «Mariela»): GF lo acepta sin apellido.
    const solo = buildGfOrderInput({ ...base, customerName: "Mariela" });
    expect(solo.ok && solo.input.recipient).toMatchObject({ first_name: "Mariela" });
    expect(solo.ok && "last_name" in solo.input.recipient).toBe(false);
    expect(buildGfOrderInput({ ...base, district: null, ubigeo: null })).toMatchObject({ ok: false, reason: expect.stringContaining("distrito") });
    expect(buildGfOrderInput({ ...base, advancePaid: 200 })).toMatchObject({ ok: false });
    expect(splitName("  Ana   Pérez  ")).toEqual({ first_name: "Ana", last_name: "Pérez" });
  });
  // #AUR901038 (09-12-2026): Chatby armó el pedido con un cargo suelto; el motivo dice qué falta.
  it("sin productos dice que falta el producto, no que no se pudo repartir el total", () => {
    expect(buildGfOrderInput({ ...base, lines: [] })).toEqual({ ok: false,
      reason: "El pedido no tiene productos: agrega el producto con su variante en la tienda y vuelve a crear la guía." });
  });
});

// #AUR901126 (owner, 09-12-2026): «No reconocemos "Villa María" como distrito de Lima o Callao».
describe("el distrito que va a GF", () => {
  it("una grafía que Kapta reconoce va con el nombre oficial", () => {
    expect(gfDistrictText("Villa María")).toBe("villa maria del triunfo");
    expect(gfDistrictText("  Molina ")).toBe("la molina");
    expect(gfDistrictText("Agustino")).toBe("el agustino");
    expect(gfDistrictText("Huachipa")).toBe("lurigancho");
    expect(gfDistrictText("S.J.L.")).toBe("san juan de lurigancho");
    const r = buildGfOrderInput({ ...base, district: "Villa María" });
    expect(r.ok && r.input.destination.district).toBe("villa maria del triunfo");
  });
  it("lo que Kapta lleva al Cercado va como «Cercado de Lima»; «Lima» a secas no se toca", () => {
    expect(gfDistrictText("Santa Beatriz")).toBe("Cercado de Lima");
    expect(gfDistrictText("cercado")).toBe("Cercado de Lima");
    // Para GF «Lima» no es un distrito: busca el real en la dirección.
    expect(gfDistrictText("Lima")).toBe("Lima");
  });
  it("un nombre oficial o uno que Kapta no conoce va como vino", () => {
    expect(gfDistrictText("San Juan de Lurigancho")).toBe("San Juan de Lurigancho");
    expect(gfDistrictText("Jesús María")).toBe("Jesús María");
    expect(gfDistrictText("Ventanilla - Pachacútec")).toBe("Ventanilla - Pachacútec");
    expect(gfDistrictText(null)).toBe("");
  });
});

describe("estados GF → salida Kapta", () => {
  it("traduce la tabla sin inventar estados", () => {
    expect(mapGfStatus("CREATED")).toMatchObject({ deliveryStatus: "pendiente", terminal: false });
    expect(mapGfStatus("OUT_FOR_DELIVERY")).toMatchObject({ deliveryStatus: "en_ruta", custodyState: "courier" });
    expect(mapGfStatus("INCIDENT", "NO_ANSWER")).toMatchObject({ deliveryStatus: "en_ruta", operational: "intento_de_entrega", attemptFailed: true });
    expect(mapGfStatus("INCIDENT", "RESCHEDULE_REQUESTED")).toMatchObject({ operational: "reprogramado", attemptFailed: false });
    expect(mapGfStatus("REFUSED")).toMatchObject({ deliveryStatus: "en_ruta", terminal: false });
    expect(mapGfStatus("RETURNED")).toMatchObject({ deliveryStatus: "anulado", returned: true, terminal: true, custodyState: "devuelto" });
    expect(mapGfStatus("DELIVERED")).toMatchObject({ deliveryStatus: "entregado", terminal: true });
    expect(mapGfStatus("CANCELLED")).toMatchObject({ deliveryStatus: "anulado", returned: false, terminal: true });
    expect(mapGfStatus("LOST")).toMatchObject({ deliveryStatus: null, unknown: ["status=LOST"] });
  });
});

describe("cobro de la guía GF", () => {
  it("un pedido pagado completo viaja con cobro cero", () => {
    const r = buildGfOrderInput({ ...base, advancePaid: 129 });
    expect(r.ok && r.input.payment).toEqual({ total: 129, advance_paid: 129, amount_to_collect: 0 });
  });
  it("descuenta adelanto, diferencia y total validados (como Aliclik) y no filtra por modalidad", () => {
    const src = readFileSync(join(process.cwd(), "lib/gf-courier-guide.ts"), "utf8");
    expect(src).toContain('.in("kind", [...CUSTOMER_PAYMENT_KINDS])');
    expect(src).not.toContain("shipping_mode !==");
    expect(readFileSync(join(process.cwd(), "app/dashboard/pedidos/gf-courier-actions.ts"), "utf8")).not.toContain("shipping_mode !==");
  });
});

describe("pagado en el checkout web: la guía sale sin cobro (17-11-2026, #KP206871)", () => {
  it("advance_paid = total y amount_to_collect = 0", () => {
    const r = buildGfOrderInput({ ...base, orderTotal: 134.1, advancePaid: 0, webPrepaid: true });
    expect(r.ok && r.input.payment).toEqual({ total: 134.1, advance_paid: 134.1, amount_to_collect: 0 });
  });
  it("los tres caminos que crean la guía leen el prepago web", () => {
    for (const f of ["lib/gf-courier-guide.ts", "lib/gf-auto-guide-server.ts", "lib/gf-courier-simulate-server.ts"])
      expect(readFileSync(join(process.cwd(), f), "utf8")).toContain("webPrepaid: isWebPrepaid(");
  });
});

describe("«Confirmado» en GF (owner, 20-11-2026)", () => {
  it("por ahora (owner, 28-12-2026) solo confirma un día acordado: ni la persona que la crea ni la venta de Leads", () => {
    expect(GF_CONFIRMS_WITHOUT_DATE).toBe(false);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null })).toBe(false);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null })).toBe(false);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null, closedInLeads: true })).toBe(false);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: "2026-12-30" })).toBe(true);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: "2026-12-30", closedInLeads: true })).toBe(true);
    // La fecha acordada en Repro Lima con otro courier también es un día acordado; la automática sigue sin confirmar.
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null, agreed: true })).toBe(true);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null, agreed: true })).toBe(false);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null, agreed: true, callAgain: true })).toBe(false);
  });
  it("la regla anterior, si se vuelve a encender: la de una persona o con día acordado sí", () => {
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null }, true)).toBe(false);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null }, true)).toBe(true);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: "2026-11-21" }, true)).toBe(true);
  });
  it("tras una visita fallida (owner, 22-12-2026) solo la confirma el día acordado", () => {
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null, callAgain: true }, true)).toBe(false);
    expect(gfGuideConfirmed({ actor: null, scheduledDate: null, closedInLeads: true, callAgain: true }, true)).toBe(false);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: "2026-12-23", callAgain: true }, true)).toBe(true);
    expect(gfGuideConfirmed({ actor: "user-1", scheduledDate: null, callAgain: false }, true)).toBe(true);
  });
  it("manda confirmed:true solo cuando corresponde", () => {
    const yes = buildGfOrderInput({ ...base, confirmed: true }), no = buildGfOrderInput(base);
    expect(yes.ok && yes.input.confirmed).toBe(true);
    expect(no.ok && "confirmed" in no.input).toBe(false);
  });
});

describe("nota del pedido en el rótulo de GF (owner, 20-11-2026)", () => {
  it("la nota del pedido (raw.note, la misma de shopify_note) va como observations, limpia y hasta 500", () => {
    expect(gfOrderNote({ note: "  CNF - ALEXIS\n// entrega después de las 5 pm " })).toBe("CNF - ALEXIS // entrega después de las 5 pm");
    expect(gfOrderNote({ note: "   " })).toBeNull();
    expect(gfOrderNote({})).toBeNull();
    expect(gfOrderNote(null)).toBeNull();
    expect(gfOrderNote({ note: "x".repeat(900) })!.length).toBe(500);
    const r = buildGfOrderInput({ ...base, observations: gfOrderNote({ note: "Pedir ubicación por WhatsApp" }) });
    expect(r.ok && r.input.observations).toBe("Pedir ubicación por WhatsApp");
    const none = buildGfOrderInput({ ...base, observations: gfOrderNote({ note: "" }) });
    expect(none.ok && "observations" in none.input).toBe(false);
  });
  it("sabe si la nota que tiene GF es la vigente, también si GF la recortó por su límite", () => {
    expect(gfNotesInSync("CNF - ALEXIS", "CNF - ALEXIS")).toBe(true);
    expect(gfNotesInSync(null, null)).toBe(true);
    expect(gfNotesInSync(null, "")).toBe(true);
    expect(gfNotesInSync("CNF - ALEXIS", null)).toBe(false);
    expect(gfNotesInSync(null, "Llamar antes")).toBe(false);
    expect(gfNotesInSync("CNF - ALEXIS // 5 pm", "CNF - ALEXIS")).toBe(false); // corta: no es un recorte de GF
    const long = "a".repeat(500);
    expect(gfNotesInSync(long, long.slice(0, 445))).toBe(true);
  });
  it("las tres lecturas de la guía (crear, vista previa automática y simulación) mandan la misma nota", () => {
    for (const path of ["lib/gf-courier-guide.ts", "lib/gf-auto-guide-server.ts", "lib/gf-courier-simulate-server.ts"]) {
      expect(readFileSync(join(process.cwd(), path), "utf8"), path).toContain("observations: gfOrderNote(order.data.raw),");
    }
  });
});
