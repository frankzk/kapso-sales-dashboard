// Fatiga de un anuncio (owner, 14-12-2026, MOM §17.8): avisar «rotar creativo» cuando la gente ya lo vio de más.
// Puro + testeado.
//
// La propuesta era «frecuencia sobre 3 con el CPA que sube o el CTR que baja». Meta nos da la frecuencia POR DÍA
// (`meta_ad_insights_daily.frequency`: en Kenku la mediana es 1.15 y el más alto de una semana, 1.8), y la de 7 días no
// se puede sumar (el alcance de dos días repite personas). Así que se mira la tendencia de lo que sí tenemos:
//
//   FATIGA = en los últimos 3 días completos el CTR de enlace cayó al 70 % o menos del de los 7 días anteriores,
//            Y la frecuencia diaria no bajó (lo ven las mismas personas, no gente nueva).
//
// Con al menos 3.000 impresiones en cada tramo, para no avisar por un día flojo. El 14-12-2026 marcaba 1 de 25
// anuncios comparables de Kenku.

/** Una fila de `meta_ad_insights_daily` para la fatiga. */
export interface AdDailyInsight {
  adId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  impressions: number;
  reach: number;
  linkClicks: number;
}

/** Días completos recientes (ayer y los 2 anteriores) y los de comparación (los 7 de antes). */
export const FATIGUE_RECENT_DAYS = 3;
export const FATIGUE_BASE_DAYS = 7;
/** Impresiones mínimas en cada tramo. */
export const FATIGUE_MIN_IMPRESSIONS = 3000;
/** El CTR reciente al 70 % o menos del anterior (cayó 30 % o más). */
export const FATIGUE_CTR_RATIO = 0.7;

export interface AdFatigue {
  adId: string;
  ctrNow: number;
  ctrBefore: number;
  frequencyNow: number;
  frequencyBefore: number;
}

/** `YYYY-MM-DD` más `days`. */
export function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Desde qué día hay que leer para `adFatigue` (hoy en el día local de la tienda). */
export function fatigueFrom(today: string): string {
  return shiftDay(today, -(FATIGUE_RECENT_DAYS + FATIGUE_BASE_DAYS));
}

/** Los anuncios con fatiga, por id. `today` es el día local de la tienda: hoy no cuenta (está incompleto). */
export function adFatigue(rows: readonly AdDailyInsight[], today: string): Map<string, AdFatigue> {
  const recentFrom = shiftDay(today, -FATIGUE_RECENT_DAYS);
  const baseFrom = shiftDay(today, -(FATIGUE_RECENT_DAYS + FATIGUE_BASE_DAYS));
  type Acc = { imp: number; reach: number; clicks: number };
  const acc = new Map<string, { now: Acc; before: Acc }>();
  for (const r of rows) {
    if (!r.adId || r.date >= today || r.date < baseFrom) continue;
    let a = acc.get(r.adId);
    if (!a) acc.set(r.adId, (a = { now: { imp: 0, reach: 0, clicks: 0 }, before: { imp: 0, reach: 0, clicks: 0 } }));
    const side = r.date >= recentFrom ? a.now : a.before;
    side.imp += Math.max(0, r.impressions || 0);
    side.reach += Math.max(0, r.reach || 0);
    side.clicks += Math.max(0, r.linkClicks || 0);
  }
  const out = new Map<string, AdFatigue>();
  const round4 = (n: number) => Math.round(n * 10000) / 10000;
  for (const [adId, { now, before }] of acc) {
    if (now.imp < FATIGUE_MIN_IMPRESSIONS || before.imp < FATIGUE_MIN_IMPRESSIONS || !now.reach || !before.reach) continue;
    const ctrNow = now.clicks / now.imp;
    const ctrBefore = before.clicks / before.imp;
    const frequencyNow = now.imp / now.reach;
    const frequencyBefore = before.imp / before.reach;
    if (ctrBefore <= 0 || ctrNow > FATIGUE_CTR_RATIO * ctrBefore || frequencyNow < frequencyBefore) continue;
    out.set(adId, { adId, ctrNow: round4(ctrNow), ctrBefore: round4(ctrBefore), frequencyNow: round4(frequencyNow), frequencyBefore: round4(frequencyBefore) });
  }
  return out;
}

/** «El CTR bajó de 4.1 % a 2.6 % y la frecuencia diaria subió de 1.12 a 1.25.» */
export function fatigueText(f: AdFatigue): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)} %`;
  const freq = (n: number) => n.toFixed(2);
  const freqPart = f.frequencyNow > f.frequencyBefore
    ? `la frecuencia diaria subió de ${freq(f.frequencyBefore)} a ${freq(f.frequencyNow)}`
    : `la frecuencia diaria sigue en ${freq(f.frequencyNow)}`;
  return `El CTR bajó de ${pct(f.ctrBefore)} a ${pct(f.ctrNow)} en los últimos 3 días y ${freqPart}: rota el creativo.`;
}
