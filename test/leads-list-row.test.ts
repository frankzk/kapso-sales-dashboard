// «Por llamar» más liviana (08-12-2026, MOM «La lista no lleva lo que no
// muestra»): la lista no lleva el id del clic del anuncio ni el id del mensaje de
// cada señal de producto, y el texto de la consulta va corto. Nada aquí toca una
// base de verdad.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { LEAD_LIST_EVIDENCE_CHARS, leadListRow, listProductSignal, type LeadProductSignal } from "@/lib/lead-products";
import { isPackedRows, packRows, unpackRows } from "@/lib/packed-rows";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

const signal = (evidence: string, extra: Partial<LeadProductSignal> = {}): LeadProductSignal => ({
  handle: "faja-reductora",
  title: "Faja reductora",
  source: "customer_text",
  at: "2026-12-07T15:00:00.000Z",
  message_id: "wamid.HBgLNTE5OTk5OTk5OTkVAgASGBQzQTQ1",
  evidence,
  ...extra,
});

describe("listProductSignal", () => {
  it("quita el id del mensaje como campo, no como undefined", () => {
    const out = listProductSignal(signal("¿Tienen la faja en talla M?"));
    expect(out).toEqual({
      handle: "faja-reductora",
      title: "Faja reductora",
      source: "customer_text",
      at: "2026-12-07T15:00:00.000Z",
      evidence: "¿Tienen la faja en talla M?",
    });
    expect(Object.prototype.hasOwnProperty.call(out, "message_id")).toBe(false);
    expect(JSON.stringify(out)).not.toContain("message_id");
  });

  it("un texto de hasta 120 caracteres queda igual", () => {
    const exact = "a".repeat(LEAD_LIST_EVIDENCE_CHARS);
    expect(listProductSignal(signal(exact))?.evidence).toBe(exact);
  });

  it("un texto más largo se corta en 120 caracteres con «…»", () => {
    const long = `${"hola quiero la faja ".repeat(20)}fin`;
    const shown = listProductSignal(signal(long))!.evidence;
    expect(shown.length).toBeLessThanOrEqual(LEAD_LIST_EVIDENCE_CHARS);
    expect(shown.endsWith("…")).toBe(true);
    expect(long.startsWith(shown.slice(0, -1))).toBe(true);
    // Sin espacio colgando antes de «…».
    expect(shown).not.toMatch(/\s…$/);
  });

  it("nunca corta un emoji por la mitad", () => {
    const text = `${"a".repeat(LEAD_LIST_EVIDENCE_CHARS - 2)}😀😀😀`;
    const shown = listProductSignal(signal(text))!.evidence;
    expect(shown).toBe(`${"a".repeat(LEAD_LIST_EVIDENCE_CHARS - 2)}…`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(shown)).toBe(false);
  });

  it("producto, origen y fecha no cambian: la lista sigue reconociendo lo mismo", () => {
    const ambiguous = signal("x".repeat(400), { source: "ambiguous", handle: null, title: null });
    const out = listProductSignal(ambiguous)!;
    expect(out.handle).toBeNull();
    expect(out.title).toBeNull();
    expect(out.source).toBe("ambiguous");
    expect(out.at).toBe(ambiguous.at);
  });

  it("sin señal, igual", () => {
    expect(listProductSignal(null)).toBeNull();
    expect(listProductSignal(undefined)).toBeUndefined();
  });

  it("no toca la señal original", () => {
    const original = signal("y".repeat(300));
    listProductSignal(original);
    expect(original.message_id).toBe("wamid.HBgLNTE5OTk5OTk5OTkVAgASGBQzQTQ1");
    expect(original.evidence).toHaveLength(300);
  });
});

describe("leadListRow", () => {
  const row = (entry: LeadProductSignal | null, interest: LeadProductSignal | null) => ({
    id: "l1",
    store_id: "s1",
    phone: "999",
    entry_product: entry,
    interest_product: interest,
    updated_at: "2026-12-07T15:00:00.000Z",
  });

  it("recorta las dos señales y deja el resto de la fila igual", () => {
    const out = leadListRow(row(signal("a".repeat(200)), signal("corto")));
    expect(out.id).toBe("l1");
    expect(out.updated_at).toBe("2026-12-07T15:00:00.000Z");
    expect(out.entry_product).not.toHaveProperty("message_id");
    expect(out.entry_product!.evidence).toHaveLength(LEAD_LIST_EVIDENCE_CHARS);
    const { message_id: _drop, ...short } = signal("corto");
    expect(out.interest_product).toEqual(short);
  });

  it("no agrega ni quita campos: la cola sigue viajando como filas", () => {
    const rows = [row(signal("uno"), null), row(null, signal("dos".repeat(80))), row(null, null)].map(leadListRow);
    for (const r of rows) expect(Object.keys(r)).toEqual(["id", "store_id", "phone", "entry_product", "interest_product", "updated_at"]);
    const packed = packRows(rows);
    expect(isPackedRows(packed)).toBe(true);
    expect(unpackRows(packed)).toEqual(rows);
  });

  it("una fila sin las columnas de producto (select de antes de la 0043) no gana campos", () => {
    const legacy: { id: string; store_id: string; updated_at: string; entry_product?: LeadProductSignal | null } = {
      id: "l2",
      store_id: "s1",
      updated_at: "2026-12-07T15:00:00.000Z",
    };
    expect(leadListRow(legacy)).toBe(legacy);
    expect(Object.keys(leadListRow(legacy))).toEqual(["id", "store_id", "updated_at"]);
  });
});

describe("dónde se aplica", () => {
  it("la lista ya no pide el id del clic del anuncio; la ficha lo lee de la fila completa", () => {
    const access = read("lib/leads-access.ts");
    const select = access.slice(access.indexOf("const LEAD_BOARD_SELECT = ["), access.indexOf('].join(",");'));
    expect(select).not.toContain('"ctwa_clid"');
    expect(select).toContain('"ad_headline"');
    expect(access).toContain('const { data: lead } = await sb.from("leads").select("*").eq("id", leadId).maybeSingle();');
    expect(read("components/leads-drawer.tsx")).toContain("{lead.ctwa_clid ? ` · clic ${lead.ctwa_clid}` : \"\"}");
  });

  it("la página recorta después de reconocer el producto y antes de empaquetar", () => {
    const page = flat(read("app/dashboard/leads/page.tsx"));
    expect(page).toContain("const markedLeads = withListaNegra(leads, listaNegra, storeOrg, (l) => l.phone).map(leadListRow);");
    expect(page).toContain("leads={packRows(markedLeads)}");
    expect(page.indexOf("withProductOpeners(createAdminSupabase(), rows")).toBeLessThan(page.indexOf(".map(leadListRow)"));
  });

  it("la recarga parcial manda las filas con la misma forma", () => {
    const delta = flat(read("lib/leads-delta-server.ts"));
    expect(delta).toContain(') as LeadRow[]).map(leadListRow);');
    expect(delta).toContain("rows: packRows(decorated),");
    expect(delta.indexOf('withProductOpeners(admin, wideVisible, { catalogs })')).toBeLessThan(delta.indexOf(".map(leadListRow)"));
  });

  it("el navegador no lee el id del mensaje de una señal", () => {
    for (const path of ["components/leads.tsx", "components/leads-next.tsx", "components/leads-drawer.tsx"]) {
      expect(read(path)).not.toMatch(/(entry_product|interest_product|signal)\??\.message_id/);
    }
  });

  it("el MOM documenta el cambio", () => {
    const mom = read("docs/mom/master-pedidos-v1.md");
    expect(mom).toContain("**La lista no lleva lo que no muestra (08-12-2026");
    expect(mom).toContain("`LEAD_LIST_EVIDENCE_CHARS`");
  });
});
