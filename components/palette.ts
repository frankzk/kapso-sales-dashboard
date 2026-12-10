// Colores de los gráficos en hexadecimal (Recharts y SVG no leen clases de
// Tailwind). `CHART` es la paleta del aspecto anterior, que todavía usa
// components/leads-insights.tsx; lo nuevo usa `SERIES`, `VIZ` y compañía.

export const CHART = {
  brand: "#2f74ff",
  green: "#10b981",
  blue: "#3b82f6",
  teal: "#14b8a6",
  purple: "#8b5cf6",
  orange: "#f97316",
  yellow: "#eab308",
  amber: "#f59e0b",
  red: "#ef4444",
  slate: "#94a3b8",
  grid: "#eef2f7",
} as const;

/**
 * Paleta de DATOS del mundo de operación (Consolidado, 13-10-2026). Orden fijo:
 * la serie N lleva siempre el color N, y lo que no entra va en `SERIES_OTHER`.
 * Validada con el validador de dataviz en modo claro: diferencia mínima entre
 * vecinos con daltonismo ΔE 9.1 y con visión normal ΔE 19.6; aguamarina, ámbar
 * y rosa quedan bajo 3:1 sobre blanco, así que van siempre con etiqueta o con
 * la tabla al lado. Sin verde ni rojo: son colores de estado (`ok`, `crit`).
 */
export const SERIES = ["#2f74ff", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6"] as const;
/** «Otros», «Sin atribuir»: la tinta clara, fuera de la paleta. */
export const SERIES_OTHER = "#a3acba";

/** Los tokens de tinta y líneas del mundo de operación, en hexadecimal para Recharts y SVG. */
export const VIZ = {
  ink900: "#1a1b25",
  ink600: "#545969",
  ink500: "#687385",
  ink300: "#a3acba",
  line: "#ebeef1",
  lineStrong: "#d5dbe1",
  brand: "#2f74ff",
  brandSoft: "#8fbcff",
  ok: "#006908",
  warn: "#a82c00",
  crit: "#b3063d",
} as const;

/**
 * Los tres canales de cierre van en una escala de tinta, de menos a más mano
 * humana (bot → bot asistido → asesora): es un orden, no tres identidades, y así
 * no se confunden con los colores de las fuentes en el mismo panel.
 */
export const CHANNEL_SHADE = { bot: "#a3acba", bot_asistido: "#687385", asesora: "#1a1b25" } as const;

/**
 * Los cuatro grupos de «quién cerró» de TODAS las ventas (MOM §17.3), con el
 * mismo criterio: escala de tinta de más a menos mano humana (asesora → bot o
 * automatización → la clienta sola → otros), para no confundirse con los
 * colores de las fuentes del panel vecino. Validada con el validador de dataviz
 * en modo claro: luminosidad monótona y ΔE ≥ 15,9 entre vecinos (también con
 * daltonismo). «Otros» es la tinta clara de siempre y queda bajo 3:1 sobre
 * blanco: va siempre con etiqueta y con la tabla al lado.
 */
export const CLOSING_GROUP_SHADE = {
  humano: "#1a1b25",
  automatizacion: "#3f4453",
  web: "#6b7385",
  otros: "#a3acba",
} as const;

/**
 * Un color por fuente de venta, en el orden canónico de
 * `ATTRIBUTION_SOURCE_ORDER` (lib/metrics), que es el orden en que se apilan:
 * así los vecinos de la barra son los vecinos validados de `SERIES`.
 */
export const SOURCE_SERIES: Record<string, string> = {
  meta_ad: SERIES[0],
  fb_web: SERIES[1],
  // Las tres llegan desde la web (Email marketing también: la clienta escribe
  // por el botón de WhatsApp de la web después de abrir el correo): comparten
  // color y las separa su etiqueta (la paleta validada tiene seis y no hay séptimo).
  web: SERIES[1],
  email: SERIES[1],
  cod_cart: SERIES[2],
  abandoned_browse: SERIES[3],
  winback: SERIES[4],
  organic: SERIES[5],
  sin_atribucion: SERIES_OTHER,
};

/** El color de una serie de anuncios: por posición, y «Otros» en tinta clara. */
export function trendColor(key: string, index: number): string {
  return key === "otros" ? SERIES_OTHER : (SERIES[index % SERIES.length] ?? SERIES_OTHER);
}

/**
 * Los cuatro resultados de «Entrega Lima» (MOM §17.1.1, 04-12-2026), en el orden
 * en que se apilan. Son estados dentro de un dato, pero aquí el verde toca al
 * rojo en la misma barra y el par de siempre (`ok-fg` con `crit-fg`) no se
 * distingue con daltonismo (ΔE 5,3). Por eso los entregados llevan un verde un
 * paso más claro y los devueltos el ámbar de `SERIES`. Validada con el
 * validador de dataviz en modo claro y TODOS los pares (cualquier resultado
 * puede quedar en cero y juntar a dos): ΔE ≥ 8,7 con daltonismo y ≥ 18,5 con
 * visión normal. «En proceso» es la tinta clara a propósito —todavía no es un
 * resultado— y, como el ámbar, queda bajo 3:1 sobre blanco: la barra va siempre
 * con su lista de nombres y cifras.
 */
export const LIMA_OUTCOME_SHADE = {
  entregado: "#2e9d48",
  anulado: "#b3063d",
  devuelto: "#eda100",
  en_proceso: "#a3acba",
} as const;

/**
 * Los seis resultados de «Repartos del día» (MOM §17.1.2, 10-12-2026), en el
 * orden en que se apilan. Parte de `LIMA_OUTCOME_SHADE` (el mismo verde, ámbar
 * y rojo para entregadas, devueltas y cerradas sin entrega) y suma tres:
 * «En agencia» y «En camino» en dos pasos de tinta —todavía no son un
 * resultado; la agencia, más oscura, está más cerca de terminar— y «Con
 * novedad» en el violeta de `SERIES`, que no se confunde con ninguno. Validada
 * con el validador de dataviz en modo claro y TODOS los pares: ΔE ≥ 8,7 con
 * daltonismo y ≥ 17,1 con visión normal. Las dos tintas quedan bajo el piso de
 * croma a propósito (son grises), y el ámbar y la tinta clara bajo 3:1 sobre
 * blanco: cada barra va con su nombre y su cifra al lado.
 */
export const REPARTO_OUTCOME_SHADE = {
  entregado: "#2e9d48",
  en_agencia: "#687385",
  en_ruta: "#a3acba",
  novedad: "#6250d6",
  devuelto: "#eda100",
  anulado: "#b3063d",
} as const;
