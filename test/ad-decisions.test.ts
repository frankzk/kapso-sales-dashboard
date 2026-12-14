// Decidir el gasto (owner, 14-12-2026): «3 días», la acción de cada producto y la fatiga de cada anuncio.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { adFatigue, fatigueFrom, fatigueText, shiftDay, type AdDailyInsight } from "@/lib/ad-fatigue";
import { defaultRange } from "@/lib/access";
import { productAction, type ProductBreakdownLine } from "@/lib/producto-cpa";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
/** Intl separa «S/» del monto con un espacio duro. */
const plain = (t: string | undefined) => (t ?? "").replace(/\u00a0/g, " ");
const TODAY = "2026-12-14";

describe("«3 días»: hoy y los 3 anteriores", () => {
  it("el 13/12 son el 10, 11, 12 y 13 (owner)", () => {
    expect(defaultRange(4, "America/Lima", "2026-12-13T18:00:00Z")).toEqual({ from: "2026-12-10", to: "2026-12-13" });
    const src = read("components/executive-dashboard.tsx");
    expect(src).toContain("const lastThree = defaultRange(4, timezone, now);");
    expect(src).toContain('{ label: "3 días", r: lastThree, title: `Hoy y los 3 días anteriores (${rangeLabel(lastThree)})` }');
    // Entre «Ayer» y «7 días».
    expect(src.indexOf('label: "Ayer"')).toBeLessThan(src.indexOf('label: "3 días"'));
    expect(src.indexOf('label: "3 días"')).toBeLessThan(src.indexOf("[7, 30, 90]"));
  });
});

describe("fatiga de un anuncio: el CTR cae 30 % o más y la frecuencia diaria no baja", () => {
  const days = (from: number, to: number, f: (d: string) => Omit<AdDailyInsight, "adId" | "date">, adId = "ad1") =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ adId, date: shiftDay(TODAY, -(to - i)), ...f(shiftDay(TODAY, -(to - i))) }));
  // Días 4-10 atrás: 4 % de CTR, frecuencia 1.10. Días 1-3: según el caso.
  const before = days(4, 10, () => ({ impressions: 1000, reach: 909, linkClicks: 40 }));

  it("marca el que cayó de 4 % a 2.5 % con la frecuencia subiendo", () => {
    const now = days(1, 3, () => ({ impressions: 1200, reach: 960, linkClicks: 30 }));
    const out = adFatigue([...before, ...now], TODAY);
    expect(out.get("ad1")).toMatchObject({ ctrBefore: 0.04, ctrNow: 0.025, frequencyBefore: 1.1001, frequencyNow: 1.25 });
    expect(fatigueText(out.get("ad1")!)).toBe("El CTR bajó de 4.0 % a 2.5 % en los últimos 3 días y la frecuencia diaria subió de 1.10 a 1.25: rota el creativo.");
  });

  it("no: el CTR cayó poco, la frecuencia bajó, o hay pocas impresiones", () => {
    const small = days(1, 3, () => ({ impressions: 1200, reach: 960, linkClicks: 40 })); // 3.3 %: cayó 17 %
    expect(adFatigue([...before, ...small], TODAY).size).toBe(0);
    const newPeople = days(1, 3, () => ({ impressions: 1200, reach: 1150, linkClicks: 30 })); // llega a gente nueva
    expect(adFatigue([...before, ...newPeople], TODAY).size).toBe(0);
    const thin = days(1, 3, () => ({ impressions: 900, reach: 700, linkClicks: 10 })); // 2.700 < 3.000
    expect(adFatigue([...before, ...thin], TODAY).size).toBe(0);
  });

  it("hoy no cuenta (está incompleto) y se lee desde 10 días atrás", () => {
    const now = days(1, 3, () => ({ impressions: 1200, reach: 960, linkClicks: 30 }));
    const todayRow = { adId: "ad1", date: TODAY, impressions: 50_000, reach: 10_000, linkClicks: 5000 };
    expect(adFatigue([...before, ...now, todayRow], TODAY).has("ad1")).toBe(true);
    expect(fatigueFrom(TODAY)).toBe("2026-12-04");
  });
});

describe("la acción de cada producto", () => {
  const line = (id: string, spend: number, orders: number): ProductBreakdownLine => ({
    id, name: id.toUpperCase(), campaignName: null, spend, attributedOrders: orders, attributedCpa: orders ? Math.round((spend / orders) * 100) / 100 : null, fatigue: null,
  });

  it("escalar: sube la campaña con el mejor CPA atribuido (con 2 pedidos o más)", () => {
    const a = productAction({ signal: "escalar", byCampaign: [line("c1", 300, 6), line("c2", 100, 4), line("c3", 10, 1)], byAd: [] });
    expect(a).toMatchObject({ kind: "subir", level: "campaña", id: "c2" });
    expect(plain(a!.text)).toBe("Sube el presupuesto de «C2»: el mejor CPA atribuido (S/ 25.00 por pedido, 4 pedidos). Hasta 20 % por día para no reiniciar el aprendizaje de Meta.");
    // Sin ninguna con 2 pedidos: la que trae los pedidos.
    expect(productAction({ signal: "escalar", byCampaign: [line("c1", 50, 1)], byAd: [] })).toMatchObject({ id: "c1" });
    expect(productAction({ signal: "escalar", byCampaign: [line("c1", 50, 0)], byAd: [] })).toBeNull();
  });

  it("reducir: primero el anuncio que más gastó sin pedidos; si todos tienen, el más caro", () => {
    const empty = productAction({ signal: "reducir", byCampaign: [], byAd: [line("a1", 80, 2), line("a2", 50, 0), line("a3", 20, 0)] });
    expect(empty).toMatchObject({ kind: "bajar", level: "anuncio", id: "a2" });
    expect(plain(empty!.text)).toBe("Pausa o baja el anuncio «A2»: gastó S/ 50.00 sin pedidos atribuidos.");
    const dear = productAction({ signal: "reducir", byCampaign: [], byAd: [line("a1", 80, 1), line("a2", 60, 3)] });
    expect(dear).toMatchObject({ id: "a1" });
    expect(plain(dear!.text)).toBe("Baja primero el anuncio «A1»: el más caro (S/ 80.00 por pedido).");
    // Sin anuncios con gasto: la campaña.
    expect(productAction({ signal: "reducir", byCampaign: [line("c1", 90, 1)], byAd: [] })).toMatchObject({ level: "campaña", id: "c1" });
  });

  it("mantener o sin decisión: ninguna acción", () => {
    expect(productAction({ signal: "mantener", byCampaign: [line("c1", 90, 3)], byAd: [] })).toBeNull();
    expect(productAction({ signal: null, byCampaign: [line("c1", 90, 3)], byAd: [] })).toBeNull();
  });
});
