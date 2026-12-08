// La ubicación que investigó el agente de IA para un pedido (MOM §42.11 y
// §9.5, «La ubicación que propone el agente»; owner, 06-12-2026).
//
// POR QUÉ. El agente (Grok) revisa cada pedido y deja en la Actividad una nota
// «Ubicación (revisión dd-mm-aaaa): <clase>. Coordenadas: …». Eran 3.589 notas
// al 06-12-2026 y nadie las usaba sin copiarlas a mano: las guías y los
// reintentos no leen notas. Y los reintentos «Alexis/Urpi → AUTOECOM» se quedan
// «Sin ubicación» en 4 de cada 5 pedidos, porque Aliclik exige la coordenada y
// a Grupo GF van justo los que no la tienen.
//
// QUÉ TAN EXACTO ES (medido el 06-12-2026 contra el pin real del pedido, en
// Lima, donde existen los dos y no son el mismo punto): «Domicilio localizado»
// 77 de 90 a 300 m o menos (mediana 24 m; 7 a más de 1 km); «GPS compartido por
// cliente» 46 de 67 (20 a más de 1 km); «Referencia pública» 108 de 181 y
// «Calle/sector» 104 de 189, con una de cada cuatro a más de 1 km. Ninguna
// llega al 90 % que Kapta le exige a un punto para usarlo sin persona.
//
// LA REGLA (owner: «esto bastaría», «ármalo así»).
//   * Solo dos clases se ofrecen: «Domicilio localizado» y «GPS compartido por
//     la clienta». Las demás (manzana, calle, referencia pública) no.
//   * Es una SUGERENCIA: una persona mira el punto en Maps y lo acepta («Usar
//     esta ubicación»). Nada automático la usa.
//   * Manda la ÚLTIMA nota de ubicación del pedido: si la revisión más reciente
//     dice «no localizado» o «referencia pública», no hay sugerencia aunque una
//     anterior dijera «domicilio».
//   * El agente la entrega como dato con `proponer_ubicacion`
//     (`agent_actions.details.ubicacion`). Las notas anteriores, escritas a
//     mano por su rutina, se leen del texto.
//
// SIN PERSONA, SOLO «DOMICILIO LOCALIZADO» A 300 M O MENOS (owner, 08-12-2026:
// «puede ser con precisión de hasta 300m?»). El agente declara su precisión
// (`precision_m`: a cuántos metros como mucho está la puerta de ese punto) y
// los reintentos de Lima usan su punto sin persona solo si es un domicilio
// localizado de 300 m o menos, y solo con «Usar la ubicación del agente» en
// Activo (`agentLocationAutoUsable`). En la medición del 08-12-2026, «Domicilio
// localizado» quedó a 300 m o menos del pin real en 43 de 48. Lo demás sigue
// siendo una sugerencia.
//
// Pura: sin base ni red. La lectura está en lib/agent-location-access.ts.

export const AGENT_LOCATION_CLASSES = [
  "domicilio_localizado",
  "gps_cliente",
  "manzana",
  "calle_sector",
  "referencia_publica",
  "no_localizado",
] as const;
export type AgentLocationClass = (typeof AGENT_LOCATION_CLASSES)[number];

export const AGENT_LOCATION_CLASS_LABEL: Record<AgentLocationClass, string> = {
  domicilio_localizado: "Domicilio localizado",
  gps_cliente: "GPS compartido por la clienta",
  manzana: "Manzana",
  calle_sector: "Calle o sector aproximado",
  referencia_publica: "Referencia pública",
  no_localizado: "No localizado",
};

/** La clase dentro de una frase: en minúscula, salvo la sigla. */
export const AGENT_LOCATION_CLASS_INLINE: Record<AgentLocationClass, string> = {
  domicilio_localizado: "domicilio localizado",
  gps_cliente: "GPS compartido por la clienta",
  manzana: "manzana",
  calle_sector: "calle o sector aproximado",
  referencia_publica: "referencia pública",
  no_localizado: "no localizado",
};

/** Las clases que se ofrecen como sugerencia. */
export const AGENT_LOCATION_USABLE: readonly AgentLocationClass[] = ["domicilio_localizado", "gps_cliente"];

/** La clave con que la herramienta guarda el dato en `agent_actions.details`. */
export const AGENT_LOCATION_DETAILS_KEY = "ubicacion";

export interface AgentLocation {
  clase: AgentLocationClass;
  /** Sin punto en «no localizado», o si la nota no trae uno legible. */
  lat: number | null;
  lng: number | null;
  /** A cuántos metros como mucho está la puerta, según el agente; null si no lo dijo (08-12-2026). */
  precisionM?: number | null;
}

export interface AgentLocationSuggestion {
  clase: AgentLocationClass;
  lat: number;
  lng: number;
  /** Cuándo la dejó el agente (ISO). */
  at: string;
  /** La precisión que declaró el agente, en metros; null si no la dijo. */
  precisionM?: number | null;
}

/** Hasta cuántos metros vale el punto del agente sin persona (owner, 08-12-2026). */
export const AGENT_AUTO_MAX_METERS = 300;
/** La precisión que se acepta del agente: un entero de 1 a 5000 m. */
export const AGENT_PRECISION_RANGE = [1, 5000] as const;

function precisionOf(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n >= AGENT_PRECISION_RANGE[0] && n <= AGENT_PRECISION_RANGE[1] ? Math.round(n) : null;
}

/** La precisión solo si el agente la dijo: sin ella, el dato queda como antes del 08-12-2026. */
function withPrecision(precisionM: number | null | undefined): { precisionM?: number } {
  return precisionM != null ? { precisionM } : {};
}

/**
 * ¿Los reintentos pueden usar este punto sin persona? Solo un «Domicilio
 * localizado» que el agente declaró a 300 m o menos (owner, 08-12-2026). Sin
 * precisión declarada, no. Pura.
 */
export function agentLocationAutoUsable(s: Pick<AgentLocationSuggestion, "clase" | "precisionM"> | null | undefined): boolean {
  return !!s && s.clase === "domicilio_localizado" && s.precisionM != null && s.precisionM <= AGENT_AUTO_MAX_METERS;
}

/** El Perú, con margen: fuera de esto la coordenada es un error de tipeo. */
export const AGENT_LAT_RANGE = [-18.5, -0.01] as const;
export const AGENT_LNG_RANGE = [-81.5, -68.5] as const;

export function agentCoordinateOk(lat: unknown, lng: unknown): lat is number {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= AGENT_LAT_RANGE[0] && lat <= AGENT_LAT_RANGE[1] && lng >= AGENT_LNG_RANGE[0] && lng <= AGENT_LNG_RANGE[1];
}

function isClass(value: unknown): value is AgentLocationClass {
  return typeof value === "string" && (AGENT_LOCATION_CLASSES as readonly string[]).includes(value);
}

const plain = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** La clase de una nota escrita por la rutina del agente, por cómo empieza. */
function legacyClass(head: string): AgentLocationClass | null {
  const text = plain(head).trim();
  if (text.startsWith("domicilio localizado")) return "domicilio_localizado";
  if (text.startsWith("gps compartido por")) return "gps_cliente";
  if (text.startsWith("manzana")) return "manzana";
  if (text.startsWith("calle")) return "calle_sector";
  if (text.startsWith("referencia publica")) return "referencia_publica";
  if (text.startsWith("no localizado") || text.startsWith("sin punto sustentado") || text.startsWith("sin datos geocodificables")) return "no_localizado";
  return null;
}

const PAIR = /(-\d{1,2}\.\d{3,})\s*,\s*(-\d{2,3}\.\d{3,})/;

/**
 * La ubicación de una nota de la rutina («Ubicación (revisión …): <clase>.
 * Coordenadas: lat, lng — …»), o null si no es una nota de ubicación que se
 * entienda. El punto es el que sigue a «Coordenadas:»; si no lo dice así, el
 * primero del texto. Fuera del Perú no hay punto. Pura.
 */
export function parseAgentLocationNote(body: string | null | undefined): AgentLocation | null {
  const text = (body ?? "").trim();
  const head = /^ubicaci[oó]n[^:\n]{0,40}:\s*([^\n]+)/i.exec(text);
  if (!head) return null;
  const clase = legacyClass(head[1]!);
  if (!clase) return null;
  const labelled = /coordenadas\s*:\s*/i.exec(text);
  const pair = (labelled ? PAIR.exec(text.slice(labelled.index)) : null) ?? PAIR.exec(text);
  const lat = pair ? Number(pair[1]) : null;
  const lng = pair ? Number(pair[2]) : null;
  const precisionM = precisionOf(/precisi[oó]n\s*:\s*(?:unos\s*|~\s*)?(\d{1,4})\s*m\b/i.exec(text)?.[1]);
  return agentCoordinateOk(lat, lng) ? { clase, lat, lng: lng as number, ...withPrecision(precisionM) } : { clase, lat: null, lng: null };
}

/**
 * La ubicación de una nota del agente: el dato de `proponer_ubicacion` si
 * está (`details.ubicacion`), y si no, lo que diga el texto. Pura.
 */
export function agentLocationOf(row: { body?: string | null; details?: Record<string, unknown> | null }): AgentLocation | null {
  const data = row.details?.[AGENT_LOCATION_DETAILS_KEY] as { clase?: unknown; lat?: unknown; lng?: unknown; precision_m?: unknown } | undefined;
  if (data && isClass(data.clase)) {
    const precisionM = precisionOf(data.precision_m);
    return agentCoordinateOk(data.lat, data.lng)
      ? { clase: data.clase, lat: data.lat, lng: data.lng as number, ...withPrecision(precisionM) }
      : { clase: data.clase, lat: null, lng: null };
  }
  return parseAgentLocationNote(row.body);
}

/**
 * La sugerencia para un pedido: la ÚLTIMA nota de ubicación manda, y solo si
 * es de una clase que se ofrece y trae un punto. `rows` son las notas hechas
 * del pedido, en cualquier orden. Pura.
 */
export function agentLocationSuggestion(
  rows: readonly { body?: string | null; details?: Record<string, unknown> | null; created_at: string }[],
): AgentLocationSuggestion | null {
  let latest: { location: AgentLocation; at: string } | null = null;
  for (const row of rows) {
    const location = agentLocationOf(row);
    if (!location) continue;
    if (!latest || row.created_at > latest.at) latest = { location, at: row.created_at };
  }
  if (!latest || !AGENT_LOCATION_USABLE.includes(latest.location.clase)) return null;
  const { clase, lat, lng } = latest.location;
  return lat !== null && lng !== null ? { clase, lat, lng, at: latest.at, ...withPrecision(latest.location.precisionM) } : null;
}

const round6 = (n: number) => Number(n.toFixed(6));

/**
 * La nota que deja `proponer_ubicacion`, con el formato de las que ya escribía
 * la rutina (el equipo las lee igual en la Actividad). Pura.
 */
export function agentLocationNoteBody(input: {
  clase: AgentLocationClass;
  lat?: number | null;
  lng?: number | null;
  fuente: string;
  pendiente?: string | null;
  /** A cuántos metros como mucho está la puerta (08-12-2026). */
  precisionM?: number | null;
  /** El día de Lima, YYYY-MM-DD. */
  today: string;
}): string {
  const date = `${input.today.slice(8, 10)}-${input.today.slice(5, 7)}-${input.today.slice(0, 4)}`;
  const sentence = (text: string) => text.trim().replace(/[.\s]+$/, "");
  const parts = [`Ubicación (revisión ${date}): ${AGENT_LOCATION_CLASS_INLINE[input.clase]}.`];
  if (agentCoordinateOk(input.lat, input.lng)) parts.push(`Coordenadas: ${round6(input.lat)}, ${round6(input.lng as number)}.`);
  const precisionM = precisionOf(input.precisionM);
  if (precisionM !== null && agentCoordinateOk(input.lat, input.lng)) parts.push(`Precisión: unos ${precisionM} m.`);
  parts.push(`Fuente: ${sentence(input.fuente)}.`);
  if (input.pendiente?.trim()) parts.push(`Pendiente: ${sentence(input.pendiente)}.`);
  parts.push(input.clase === "gps_cliente" ? "Lo mandó la clienta; falta que una persona lo confirme." : "No es confirmación del cliente.");
  return parts.join(" ");
}

/** El dato que guarda la herramienta junto a la nota. Pura. */
export function agentLocationDetails(input: { clase: AgentLocationClass; lat?: number | null; lng?: number | null; fuente: string; precisionM?: number | null }): Record<string, unknown> {
  const located = agentCoordinateOk(input.lat, input.lng);
  const point = located ? { lat: round6(input.lat as number), lng: round6(input.lng as number) } : {};
  const precisionM = located ? precisionOf(input.precisionM) : null;
  return {
    [AGENT_LOCATION_DETAILS_KEY]: { clase: input.clase, ...point, ...(precisionM !== null ? { precision_m: precisionM } : {}), fuente: input.fuente.trim().slice(0, 200) },
  };
}

/** El punto en Google Maps, para mirarlo antes de aceptarlo. Pura. */
export function agentLocationMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${round6(lat)},${round6(lng)}`;
}
