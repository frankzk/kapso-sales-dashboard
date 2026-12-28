// Reintentos Aliclik automáticos en Lima (MOM §9.5, entrega 3, y §40 «Panel de
// automatizaciones», 04-11-2026, pedido del owner).
//
// POR QUÉ. La bandeja «Reintentos Aliclik» (entrega 2) ya decide QUÉ toca con
// cada no entregado de la cadena; faltaba que alguien pulsara «Aprobar». El
// owner pidió que cada variante de la automatización se pueda encender sola,
// desde un panel, y que antes de crear guías de verdad pase por una simulación.
//
// LA REGLA. Una variante es el PASO de la cadena (de qué courier viene y a qué
// transporte va) por el MOTIVO del intento que falló. Cada variante tiene tres
// posiciones:
//   * `apagado`    — la bandeja la sigue mostrando para aprobar a mano.
//   * `simulacion` — la pasada dice qué guía habría creado y no crea nada.
//   * `activo`     — la pasada crea la guía como «Aprobar», sin persona.
// Lo demás no cambia: la cadena, quién entra, cuándo se corta y que el
// reintento salga OTRO día que el intento que falló son los de la entrega 2.
//
// Pura: sin base ni red. La pasada está en `lib/lima-retry-auto-server.ts`.

import {
  CHAIN_REASONS,
  GF_INCIDENT_CUTOFF_LABEL,
  GF_INCIDENT_CUTOFF_MINUTE,
  CHAIN_NEXT_LABEL,
  chainLimaDay,
  chainNextIsAliclik,
  isChainAlternative,
  type ChainCarrier,
  type ChainReason,
  type LimaRetryChain,
} from "@/lib/lima-retry-chain";

/** Los motivos que tiene todo paso: los que dan todos los couriers. Son las columnas del panel. */
export const RETRY_BASE_REASONS = ["no_contesta", "no_estaba", "otro"] as const satisfies readonly ChainReason[];
const BASE_REASONS = RETRY_BASE_REASONS;

/**
 * Los pasos de la cadena, en el orden del panel, con los motivos que puede
 * traer el intento que falló. «Se cayó el pedido» solo lo da GF Courier
 * (08-12-2026): solo su paso tiene ese interruptor.
 */
export const RETRY_STEPS = [
  {
    key: "alexis_autoecom",
    label: "Alexis (Grupo GF) → AUTOECOM",
    hint: "Segundo intento de una cadena de tres: falló Alexis y sale por Aliclik AUTOECOM.",
    reasons: BASE_REASONS,
  },
  {
    key: "urpi_autoecom",
    label: "Urpi → AUTOECOM",
    hint: "Segundo intento de una cadena de tres: falló Urpi y sale por Aliclik AUTOECOM.",
    reasons: BASE_REASONS,
  },
  {
    key: "gfcourier_autoecom",
    label: "GF Courier → AUTOECOM",
    hint: "Segundo intento de una cadena de tres: GF Courier reportó la incidencia y, desde las 19:30 de ese día, sale por Aliclik AUTOECOM al día siguiente.",
    reasons: [...BASE_REASONS, "pedido_caido"],
  },
  {
    key: "autoecom_alidriver_3",
    label: "AUTOECOM → ALIDRIVER (tercer intento)",
    hint: "Último intento de la cadena que empezó con Alexis, Urpi o GF Courier: falló AUTOECOM y sale por ALIDRIVER.",
    reasons: BASE_REASONS,
  },
  {
    // Era «AUTOECOM → ALIDRIVER (cadena de dos)» hasta el 08-12-2026 (owner): en
    // Lima, ALIDRIVER entregó 8 de 102 guías desde noviembre. Sus renglones
    // viejos (`autoecom_alidriver_2:*`) quedan en la base y la pasada ya no los
    // lee; ALIDRIVER sigue como opción de una persona (`RETRY_CHOICE_STEP`).
    key: "autoecom_gfcourier",
    label: "AUTOECOM → GF Courier (cadena de dos)",
    hint: "AUTOECOM fue el primer intento y falló: el segundo y último sale por GF Courier, que no pide la coordenada.",
    reasons: BASE_REASONS,
  },
] as const satisfies readonly { key: string; label: string; hint: string; reasons: readonly ChainReason[] }[];

export type RetryStep = (typeof RETRY_STEPS)[number]["key"];

/** Las columnas del panel: los motivos con los que el pedido sigue en la cadena. */
export const RETRY_REASON_LABEL: Record<ChainReason, string> = {
  no_contesta: "No contesta",
  no_estaba: "No estaba",
  otro: "Otro",
  pedido_caido: "Se cayó el pedido",
};

/** La explicación de un motivo que no es columna del panel (va en su propia fila). */
export const RETRY_EXTRA_REASON_HINT: Partial<Record<ChainReason, string>> = {
  pedido_caido: "GF Courier reportó «se cayó el pedido» (la visita fallida sin motivo). Era parte de «Otro» hasta el 08-12-2026: ahora se enciende aparte.",
};

/** ¿Este paso tiene ese motivo? «Se cayó el pedido» solo en «GF Courier → AUTOECOM». Pura. */
export function retryStepHasReason(step: (typeof RETRY_STEPS)[number], reason: ChainReason): boolean {
  return (step.reasons as readonly ChainReason[]).includes(reason);
}

export const RETRY_MODES = ["apagado", "simulacion", "activo"] as const;
export type RetryMode = (typeof RETRY_MODES)[number];

export const RETRY_MODE_LABEL: Record<RetryMode, string> = {
  apagado: "Apagado",
  simulacion: "Simulación",
  activo: "Activo",
};

/** «alexis_autoecom:no_contesta». */
export type RetryVariant = `${RetryStep}:${ChainReason}`;

/** Las dieciséis variantes: cada paso por cada uno de sus motivos (eran quince hasta «Se cayó el pedido»). */
export const RETRY_VARIANTS: readonly RetryVariant[] = RETRY_STEPS.flatMap((step) =>
  (step.reasons as readonly ChainReason[]).map((reason) => `${step.key}:${reason}` as RetryVariant),
);

export function isRetryVariant(value: unknown): value is RetryVariant {
  return typeof value === "string" && (RETRY_VARIANTS as readonly string[]).includes(value);
}

export function isRetryMode(value: unknown): value is RetryMode {
  return typeof value === "string" && (RETRY_MODES as readonly string[]).includes(value);
}

/** Tope de guías automáticas por día de Lima, entre las tiendas de la organización. */
export const RETRY_DAILY_CAP_DEFAULT = 10;
export const RETRY_DAILY_CAP_MIN = 1;
export const RETRY_DAILY_CAP_MAX = 50;

/**
 * Las horas de Lima en que corre la pasada: de 8:00 a 13:59, antes del corte
 * de Aliclik (2:00 p. m.) para que la guía salga ese mismo día. Lo de la tarde
 * espera a la primera pasada del día siguiente.
 */
export const RETRY_FIRST_HOUR_LIMA = 8;
export const RETRY_LAST_HOUR_LIMA = 13;

export function retryPassOpen(limaHour: number): boolean {
  return limaHour >= RETRY_FIRST_HOUR_LIMA && limaHour <= RETRY_LAST_HOUR_LIMA;
}

/**
 * La pasada de la noche, solo para «GF Courier → AUTOECOM» (owner, 08-12-2026):
 * desde las 19:30 de Lima, cuando GF ya no entregó ese día, hasta las 23:59.
 * La guía sale al día siguiente: ya pasó el corte de Aliclik.
 */
export function retryNightPassOpen(limaMinute: number): boolean {
  return limaMinute >= GF_INCIDENT_CUTOFF_MINUTE && limaMinute < 24 * 60;
}

/** Los pasos que corren en la pasada de la noche. */
export const RETRY_NIGHT_STEPS: readonly RetryStep[] = ["gfcourier_autoecom"];

// ---------------------------------------------------------------------------
// Cuándo sale el reintento automático (owner, 06-12-2026)
//
// De 271 segundos intentos por Aliclik en Lima (septiembre a noviembre de
// 2026), los que salieron un SÁBADO casi no se entregaron (1 de 26; por
// AUTOECOM 1 de 13 contra 67 de 179 de lunes a viernes), y los que salieron a
// los 3 o 4 días del fallo se entregaron más que los de 1 o 2 días (AUTOECOM:
// 28 de 54 contra 12 de 34; ALIDRIVER: 4 de 23 contra 0 de 17). Por eso la
// pasada automática espera: no crea en sábado y toma el pedido desde el tercer
// día después del intento que falló. No hay tope de días propio: lo pone la
// cadena (`CHAIN_MAX_DAYS`). «Aprobar» de la bandeja no espera nada: una
// persona puede saber algo que la regla no (habló con la clienta).

/** Desde qué día después del intento que falló toma el pedido la pasada automática. */
export const RETRY_AUTO_MIN_DAYS = 3;

/** Los días de la semana (0 = domingo … 6 = sábado) en que la pasada no crea reintentos. */
export const RETRY_AUTO_SKIP_WEEKDAYS: readonly number[] = [6];

/** Por qué la pasada automática todavía no toma un pedido que ya se puede aprobar a mano. */
export type RetryAutoWaitWhy = "sabado" | "pronto";

export interface RetryAutoWait {
  why: RetryAutoWaitWhy;
  /** El primer día de Lima (YYYY-MM-DD) en que la pasada lo tomaría. */
  from: string;
  detail: string;
}

const DAY_MS = 86_400_000;

function dayMs(day: string): number {
  return Date.parse(`${day}T12:00:00Z`);
}

function addDay(day: string, days: number): string {
  return new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10);
}

function weekday(day: string): number {
  return new Date(dayMs(day)).getUTCDay();
}

/** «lun 08/12». */
function dayLabel(day: string): string {
  const name = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][weekday(day)];
  return `${name} ${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

/**
 * GF Courier no espera los tres días (owner, 08-12-2026: «para poder sacarlo al
 * día siguiente»), pero tampoco sale en sábado, el día que casi no entrega: el
 * sábado no se crea, ni el viernes desde las 19:30 (saldría el sábado). Pura.
 */
function gfCourierWait(today: string, limaMinute: number): RetryAutoWait | null {
  const day = weekday(today);
  const fridayNight = day === 5 && limaMinute >= GF_INCIDENT_CUTOFF_MINUTE;
  if (!RETRY_AUTO_SKIP_WEEKDAYS.includes(day) && !fridayNight) return null;
  let from = addDay(today, 1);
  for (let i = 0; i < 7 && RETRY_AUTO_SKIP_WEEKDAYS.includes(weekday(from)); i += 1) from = addDay(from, 1);
  return {
    why: "sabado",
    from,
    detail: fridayNight
      ? `Viernes desde las ${GF_INCIDENT_CUTOFF_LABEL}: saldría el sábado, así que el automático lo toma el ${dayLabel(from)}.`
      : `Hoy es sábado: el automático no crea reintentos y lo toma el ${dayLabel(from)}.`,
  };
}

/**
 * ¿La pasada automática espera con este pedido? Null: lo toma hoy. Si no, por
 * qué y desde qué día. `failedAt` es cuándo salió el intento que falló
 * (`ChainAttempt.at`) y `today`, el día de Lima. Un `failedAt` ilegible no
 * espera: eso ya lo frena `chainReadyOn`. Pura.
 */
export function retryAutoWait(input: {
  failedAt: string;
  today: string;
  /** Quién falló. GF Courier no espera los tres días: sale al día siguiente (08-12-2026). */
  carrier?: ChainCarrier;
  /** El minuto de Lima de la pasada: el viernes desde las 19:30, la de GF saldría el sábado. */
  limaMinute?: number;
}): RetryAutoWait | null {
  const failedDay = chainLimaDay(input.failedAt);
  if (!failedDay || !/^\d{4}-\d{2}-\d{2}$/.test(input.today)) return null;
  if (input.carrier === "gf_courier") return gfCourierWait(input.today, input.limaMinute ?? 0);
  let from = addDay(failedDay, RETRY_AUTO_MIN_DAYS);
  const early = from > input.today;
  if (!early) from = input.today;
  // El primer día que no sea de los que se saltan (hoy, si hoy sirve).
  for (let i = 0; i < 7 && RETRY_AUTO_SKIP_WEEKDAYS.includes(weekday(from)); i += 1) from = addDay(from, 1);
  if (from === input.today) return null;
  if (early) {
    const days = Math.round((dayMs(input.today) - dayMs(failedDay)) / DAY_MS);
    return {
      why: "pronto",
      from,
      detail: `Falló hace ${days} ${days === 1 ? "día" : "días"}: el automático lo toma el ${dayLabel(from)} (desde el día ${RETRY_AUTO_MIN_DAYS}, nunca en sábado).`,
    };
  }
  return { why: "sabado", from, detail: `Hoy es sábado: el automático no crea reintentos y lo toma el ${dayLabel(from)}.` };
}

/**
 * El paso de la cadena que toca, o null si la cadena no sigue. Lo decide el
 * intento que falló: Alexis, Urpi o GF Courier → AUTOECOM; AUTOECOM → ALIDRIVER
 * si la cadena empezó antes de AUTOECOM (de tres), y AUTOECOM → GF Courier si
 * empezó en AUTOECOM (de dos, desde el 08-12-2026). Pura.
 */
export function retryStepOf(chain: LimaRetryChain): RetryStep | null {
  if (chain.state !== "siguiente") return null;
  const carrier = chain.failed.carrier;
  if (chain.next === "autoecom") {
    if (carrier === "alexis") return "alexis_autoecom";
    if (carrier === "urpi") return "urpi_autoecom";
    if (carrier === "gf_courier") return "gfcourier_autoecom";
    return null;
  }
  if (carrier !== "autoecom") return null;
  if (chain.next === "gf_courier") return chain.of === 2 ? "autoecom_gfcourier" : null;
  return chain.of === 3 ? "autoecom_alidriver_3" : null;
}

/** Los pasos que crean la guía en GF Courier y no en Aliclik (08-12-2026). */
export const RETRY_GF_STEPS: readonly RetryStep[] = ["autoecom_gfcourier"];

/** ¿Esta variante crea la guía en GF Courier? Pura. */
export function retryVariantIsGf(variant: RetryVariant): boolean {
  return RETRY_GF_STEPS.includes(variant.split(":")[0] as RetryStep);
}

/** «Aliclik» o «GF Courier»: el courier que crea la guía de la variante, para los avisos. Pura. */
export function retryVariantCourier(variant: RetryVariant): string {
  return retryVariantIsGf(variant) ? "GF Courier" : "Aliclik";
}

/** La pregunta antes de poner una variante en Activo: qué courier crea y a qué horas. Pura. */
export function retryActivateConfirmText(variant: RetryVariant): string {
  const step = variant.split(":")[0] as RetryStep;
  const when = RETRY_NIGHT_STEPS.includes(step) ? "entre 8:00 a. m. y 2:00 p. m., y desde las 7:30 p. m." : "entre 8:00 a. m. y 2:00 p. m.";
  return `¿Poner en Activo «${retryVariantLabel(variant)}»? Kapta creará guías de ${retryVariantCourier(variant)} de verdad, sin que nadie las apruebe, ${when}`;
}

/** La variante de una cadena que sigue: el paso y el motivo del intento que falló. Pura. */
export function retryVariantOf(chain: LimaRetryChain): RetryVariant | null {
  const step = retryStepOf(chain);
  if (!step || chain.state !== "siguiente") return null;
  const reason = chain.failed.reason;
  if (!(CHAIN_REASONS as readonly string[]).includes(reason ?? "")) return null;
  // Solo las variantes que existen: «se cayó el pedido» solo en el paso de GF Courier.
  const variant = `${step}:${reason as ChainReason}`;
  return isRetryVariant(variant) ? variant : null;
}

/**
 * El paso que solo elige una persona en la bandeja (26-12-2026): AUTOECOM abrió
 * la cadena y se aprueba con ALIDRIVER en vez de GF Courier. No es una variante
 * del panel —ningún automático la corre—, pero su historial se cuenta aparte
 * para compararlo con el de GF Courier.
 */
export const RETRY_CHOICE_STEP = "autoecom_alidriver_2";
/** Las variantes con historial: las del panel y las que solo elige una persona. */
export type RetryHistoryVariant = RetryVariant | `${typeof RETRY_CHOICE_STEP}:${ChainReason}`;

export function isRetryHistoryVariant(value: unknown): value is RetryHistoryVariant {
  if (isRetryVariant(value)) return true;
  if (typeof value !== "string") return false;
  const [step, reason, ...rest] = value.split(":");
  return step === RETRY_CHOICE_STEP && !rest.length && (BASE_REASONS as readonly string[]).includes(reason ?? "");
}

/** La variante con que se cuenta el historial de una cadena: la del panel o la que eligió una persona. Pura. */
export function retryHistoryVariantOf(chain: LimaRetryChain): RetryHistoryVariant | null {
  const variant = retryVariantOf(chain);
  if (variant || chain.state !== "siguiente") return variant;
  if (!isChainAlternative(chain) || chain.failed.carrier !== "autoecom") return null;
  const choice = `${RETRY_CHOICE_STEP}:${chain.failed.reason ?? ""}`;
  return isRetryHistoryVariant(choice) ? choice : null;
}

/** La posición de cada variante; lo que no está guardado está apagado. Pura. */
export function retryModes(rows: readonly { variant: string; mode: string }[]): Record<RetryVariant, RetryMode> {
  const modes = Object.fromEntries(RETRY_VARIANTS.map((v) => [v, "apagado"])) as Record<RetryVariant, RetryMode>;
  for (const row of rows) {
    if (isRetryVariant(row.variant) && isRetryMode(row.mode)) modes[row.variant] = row.mode;
  }
  return modes;
}

/** ¿Alguna variante hace algo (simula o crea)? Si no, la pasada ni lee pedidos. Pura. */
export function anyRetryVariantOn(modes: Record<RetryVariant, RetryMode>): boolean {
  return RETRY_VARIANTS.some((v) => modes[v] !== "apagado");
}

/** «Alexis (Grupo GF) → AUTOECOM · no contesta». Pura. */
export function retryVariantLabel(variant: RetryVariant): string {
  const [step, reason] = variant.split(":") as [RetryStep, ChainReason];
  const stepLabel = RETRY_STEPS.find((s) => s.key === step)?.label ?? step;
  return `${stepLabel} · ${RETRY_REASON_LABEL[reason].toLowerCase()}`;
}

/**
 * Lo que pasó con un pedido en una pasada (`lima_retry_auto_log.outcome`).
 *   * `simulada`         — en simulación: habría creado la guía.
 *   * `creada`           — guía creada.
 *   * `fallo`            — Aliclik o Kapta rechazaron la creación (avisa por Telegram).
 *                          En simulación: «Activo no la crearía» (una compuerta
 *                          de Kapta). Si el «no» es una regla de Kapta, Activo
 *                          además lo pasa a Repro Lima (no se reintenta).
 *   * `incierto`         — Aliclik no respondió a tiempo (pudo haberse creado), o
 *                          la creó y Kapta no pudo guardarla (lleva su código).
 *   * `sin_transporte`   — Aliclik no ofrece ese transporte: pasa a Repro Lima.
 *   * `no_seleccionable` — lo ofrece pero hoy no se puede agendar: se reintenta.
 *   * `en_curso`         — esta pasada (u otra) la está creando; o el candado lo tiene otra creación.
 *   * `tope`             — se llegó al tope del día: se reintenta mañana.
 *   * `atendiendo`       — una persona tiene el caso tomado en Repro Lima: se reintenta.
 *   * `esperando_aliclik`— Aliclik está fallando: se reintenta en la pasada siguiente.
 *   * `sin_ubicacion`    — el pedido no tiene coordenada usable y Aliclik la exige
 *                          (05-11-2026). Se reintenta, no cuenta para el tope, no
 *                          avisa por Telegram, no deja hecho de fallo y no saca
 *                          el pedido de la cadena: sigue en la bandeja hasta
 *                          que una persona pone la ubicación en la ficha del
 *                          pedido («Corregir ubicación»).
 */
export const RETRY_OUTCOMES = [
  "simulada",
  "creada",
  "fallo",
  "incierto",
  "sin_transporte",
  "no_seleccionable",
  "en_curso",
  "tope",
  "atendiendo",
  "esperando_aliclik",
  "sin_ubicacion",
] as const;
export type RetryOutcome = (typeof RETRY_OUTCOMES)[number];

/** Lo que se vuelve a intentar en la siguiente pasada del mismo día. */
export const RETRY_OUTCOMES_RETRYABLE: readonly RetryOutcome[] = ["no_seleccionable", "tope", "atendiendo", "esperando_aliclik", "sin_ubicacion"];

/** Lo que cuenta para el tope del día: lo creado y lo que pudo crearse. */
export const RETRY_OUTCOMES_COUNTED: readonly RetryOutcome[] = ["creada", "incierto", "en_curso"];

export const RETRY_OUTCOME_LABEL: Record<RetryOutcome, string> = {
  simulada: "Habría creado la guía",
  creada: "Guía creada",
  fallo: "No se pudo crear",
  incierto: "Puede estar creada: revisar en Aliclik",
  sin_transporte: "Sin ese transporte: pasó a Repro Lima",
  no_seleccionable: "No se puede agendar ahora",
  en_curso: "Creándose",
  tope: "Tope del día alcanzado",
  atendiendo: "Una persona lo está atendiendo",
  esperando_aliclik: "Esperando a que Aliclik responda",
  sin_ubicacion: "Sin ubicación: falta la coordenada",
};

/** Lo que cuenta hoy para cada tope: el de Aliclik y el de GF Courier (27-12-2026). */
export interface RetryCounted {
  aliclik: number;
  gf: number;
}

/**
 * Reparte lo contado de hoy entre los dos topes. Desde el 27-12-2026 cada
 * courier tiene el suyo: la pasada toma primero el fallo más viejo, los de
 * «AUTOECOM → GF Courier» siempre lo son (esperan tres días) y se llevaban el
 * tope entero, sin dejar salir a «GF Courier → AUTOECOM». Una variante vieja
 * que la pasada ya no lee contaba en Aliclik y ahí sigue. Pura.
 */
export function retryCountedByCourier(rows: readonly { variant: string | null }[]): RetryCounted {
  const gf = rows.filter((r) => RETRY_GF_STEPS.includes((r.variant ?? "").split(":")[0] as RetryStep)).length;
  return { aliclik: rows.length - gf, gf };
}

/** Quedan guías para hoy. Pura. */
export function retryCapLeft(countedToday: number, cap: number): number {
  return Math.max(0, cap - countedToday);
}

/**
 * Lo que decide la pasada justo antes de crear, con el pedido y la posición
 * de la variante leídos OTRA VEZ (04-11-2026). La lista de candidatos se lee
 * al empezar y la pasada puede durar cuatro minutos: entretanto la tienda pudo
 * pasarlo «A Repro Lima», acordar otra cosa, tomar el caso, o el owner apagar
 * la variante. Pura.
 *   * `crear`      — todo sigue igual: se crea.
 *   * `atendiendo` — una persona tomó el caso: es suyo, se reintenta después.
 *   * `soltar`     — ya no toca (o no en Activo): no se crea y se suelta el
 *                    candado del log, como si esta pasada no lo hubiera tomado.
 */
export type RetryRecheck = { action: "crear" } | { action: "atendiendo" } | { action: "soltar"; reason: string };

export function retryRecheck(input: {
  /** `retryChainOf` con los hechos de ahora (null: la cadena no sigue). */
  chain: { ready: boolean } | null;
  /** La cadena cruda de ahora (`facts.retryChain`). */
  raw: LimaRetryChain | null;
  /** La variante con la que se tomó el pedido. */
  variant: RetryVariant;
  /** La posición guardada AHORA de esa variante. */
  mode: RetryMode;
  /** Una persona tiene el caso tomado ahora. */
  claimed: boolean;
}): RetryRecheck {
  if (!input.chain || !input.raw || input.raw.state !== "siguiente") {
    return { action: "soltar", reason: "Ya no está en la cadena: pasó a Repro Lima, se acordó otra cosa, salió de la etapa o venció." };
  }
  if (!input.chain.ready) return { action: "soltar", reason: "El intento falló hoy: el reintento sale otro día." };
  if (retryVariantOf(input.raw) !== input.variant) {
    return { action: "soltar", reason: "Cambió el paso o el motivo de la cadena: lo decide la pasada siguiente." };
  }
  if (input.mode !== "activo") {
    return { action: "soltar", reason: `La variante pasó a ${RETRY_MODE_LABEL[input.mode]} durante la pasada.` };
  }
  if (input.claimed) return { action: "atendiendo" };
  return { action: "crear" };
}

/**
 * El motivo con el que la pasada saca de la cadena un pedido que una regla de
 * Kapta no deja crear (`kaptaBlock`): repetir mañana daría el mismo «no», así
 * que pasa a Repro Lima en vez de fallar y avisar cada día. Pura.
 */
export function retryKaptaBlockReason(error: string): string {
  const why = error.trim().replace(/\.$/, "");
  return `Kapta no deja crear el reintento automático (${why}). Pasa a Repro Lima.`;
}

/**
 * Qué decir de un pedido con una creación de Aliclik sin su guía en Kapta
 * (`unsavedAliclikIntent`): la pasada no lo cotiza ni lo toma, es de una
 * persona. Pura.
 */
export function retryHeldDetail(unsaved: { status: string; orderNumber: string | null }): string {
  if (unsaved.status !== "pending" && unsaved.orderNumber) {
    return `Aliclik ya tiene la guía ${unsaved.orderNumber} de este pedido y Kapta no la guardó: vincúlala o revísala a mano. No se crea otra.`;
  }
  return "Hay una creación en Aliclik sin respuesta o en curso: revisa en Aliclik antes de crear otra. No se crea otra.";
}

/** El motivo de la salida adicional de Lima que lleva la guía automática. Pura. */
export function autoRetryMotive(chain: Extract<LimaRetryChain, { state: "siguiente" }>, failedText: string): string {
  // El de Aliclik no cambia: lo lleva la salida adicional de la guía. GF Courier dice el suyo (08-12-2026).
  const who = chainNextIsAliclik(chain.next)
    ? `Reintento Aliclik ${chain.attempt} de ${chain.of}`
    : `Reintento ${chain.attempt} de ${chain.of} por ${CHAIN_NEXT_LABEL[chain.next]}`;
  return `${who} automático (regla encendida en Automatizaciones). ${failedText}.`;
}

// ---------------------------------------------------------------------------
// Sin ubicación (owner, 05-11-2026)
//
// Desde WooCommerce, en Lima solo un 10–20 % de los pedidos trae coordenada (en
// Shopify, el 99 %), y Aliclik no cotiza sin ella: la simulación del 05-11-2026
// dio 1 de 19 «Habría creado» y 18 «Este pedido no tiene coordenada». No es un
// fallo de Aliclik ni una regla de Kapta: falta un dato que una persona puede
// poner (el enlace de Maps de la clienta) o que la ubicación por dirección
// (Google, edificio) puede dar si el owner la encendió. Por eso es su propio
// resultado: se reintenta, no cuenta para el tope, no avisa por Telegram, no
// deja `lima_retry_auto_failed` y no saca el pedido de la cadena.

/** De dónde salió la coordenada con la que se cotiza el reintento. */
export type RetryCoordinateSource = "pedido" | "google" | "chatby" | "kapso" | "agente";

/** Lo que queda en el detalle del log cuando la coordenada vino de Google (como Chatby). */
export const RETRY_GOOGLE_COORDINATE_NOTE = "ubicación por dirección (Google, edificio)";

/** Lo mismo cuando es la ubicación que la clienta ya mandó por WhatsApp (08-11-2026). */
export const RETRY_CHATBY_COORDINATE_NOTE = "ubicación que mandó la clienta por WhatsApp";

/** Y cuando la mandó por WhatsApp en Kapso (08-12-2026). */
export const RETRY_KAPSO_COORDINATE_NOTE = "ubicación que mandó la clienta por WhatsApp (Kapso)";

/**
 * Y cuando es el domicilio que localizó el agente de IA, a 300 m o menos
 * (owner, 08-12-2026: «puede ser con precisión de hasta 300m?»).
 */
export const RETRY_AGENT_COORDINATE_NOTE = "ubicación del domicilio que localizó el agente de IA (300 m o menos)";

/** La nota de la coordenada que no es la del pedido. */
export function retryCoordinateNote(source: Exclude<RetryCoordinateSource, "pedido">): string {
  if (source === "agente") return RETRY_AGENT_COORDINATE_NOTE;
  if (source === "kapso") return RETRY_KAPSO_COORDINATE_NOTE;
  return source === "chatby" ? RETRY_CHATBY_COORDINATE_NOTE : RETRY_GOOGLE_COORDINATE_NOTE;
}

/**
 * Lo que dice el log en Simulación de «Usar la ubicación del agente» (0377):
 * el agente tiene un domicilio localizado a 300 m o menos y en Activo se
 * cotizaría con él. Pura.
 */
export function retryAgentWouldDetail(precisionM: number | null | undefined): string {
  const near = precisionM != null ? ` (a unos ${precisionM} m)` : "";
  return `En Activo, «Usar la ubicación del agente» lo cotizaría con el domicilio que localizó el agente de IA${near}.`;
}

/** Lo que dice el log cuando el pedido entra (o ya estaba) en la cola del agente (0377). Pura. */
export function retryAgentRequestDetail(outcome: "pedida" | "ya_pedida" | "pediria"): string {
  if (outcome === "pediria") return "Se le pediría la ubicación al agente de IA.";
  return outcome === "pedida" ? "Se le pidió la ubicación al agente de IA." : "La ubicación ya se le pidió al agente de IA.";
}

/**
 * Cómo queda rotulado el GPS de la guía (lib/guide-gps.ts) según de dónde salió
 * la coordenada que no es la del pedido: Google, el agente de IA o WhatsApp
 * (Chatby o Kapso). Pura.
 */
export function retryGpsSource(source: Exclude<RetryCoordinateSource, "pedido">): "google" | "agente" | "whatsapp" {
  if (source === "google") return "google";
  return source === "agente" ? "agente" : "whatsapp";
}

/** Por qué no se buscó o no sirvió la ubicación por dirección. */
export type RetryGeocodeMiss =
  /** El interruptor apagado, sin clave o la última medición de Lima no cumple B. */
  | "apagado"
  /** Google no dio el edificio, o el candado no lo dejó pasar. */
  | "sin_edificio"
  /** El pedido no trae calle que mandar. */
  | "sin_direccion"
  /** Se agotó el cupo diario de Google en esta pasada. */
  | "sin_cupo"
  /** Google o la caché fallaron: se vuelve a probar en la pasada siguiente. */
  | "error";

/** El detalle de un `sin_ubicacion` según por qué no hubo coordenada. Pura. */
export function retryNoLocationDetail(miss: RetryGeocodeMiss): string {
  // «Aprobar» en Repro Lima no tiene dónde pegar la ubicación: se pone en la
  // ficha del pedido («Corregir ubicación»), que la guarda en el pedido.
  const base =
    "El pedido no tiene coordenada y Aliclik la exige. Pon la ubicación de la clienta en la ficha del pedido («Corregir ubicación», con el enlace de Maps) y apruébalo en Repro Lima";
  switch (miss) {
    case "sin_edificio":
      return `${base}: Google no dio el edificio para esta dirección.`;
    case "sin_direccion":
      return `${base}: la dirección no trae calle para buscarla en Google.`;
    case "sin_cupo":
      return `${base}: se acabó el cupo diario de Google; se vuelve a buscar mañana.`;
    case "error":
      return `${base}: Google no respondió; se vuelve a buscar en la pasada siguiente.`;
    default:
      return `${base}.`;
  }
}

/**
 * Lo que dice «Aprobar» de Repro Lima cuando no hay coordenada con la que
 * cotizar (owner, 08-11-2026: «mismo candado»): por qué no sirvió Google y qué
 * hacer. Corto: la bandeja lo muestra por pedido. Pura.
 */
export function retryApproveNoLocation(miss: RetryGeocodeMiss): string {
  const paste = "pega el enlace de Google Maps de la clienta en la ficha del pedido («Corregir ubicación»)";
  switch (miss) {
    case "sin_edificio":
      return `Sin coordenada: Google no dio el edificio para esta dirección. Para crearla, ${paste}.`;
    case "sin_direccion":
      return `Sin coordenada: la dirección no trae calle para buscarla en Google. Para crearla, ${paste}.`;
    case "sin_cupo":
      return `Sin coordenada: se acabó el cupo diario de Google. Vuelve a aprobar mañana, o ${paste}.`;
    case "error":
      return `Sin coordenada: no se pudo consultar Google. Vuelve a aprobar en un momento, o ${paste}.`;
    default:
      return `Sin coordenada: la ubicación por dirección (Google) está apagada o Lima no está medida (Automatizaciones). Para crearla, ${paste}.`;
  }
}

/**
 * ¿La cotización dice que falta la ubicación? Para la pasada automática, sí
 * cuando Aliclik pide la coordenada (`needsCoordinate`), y cuando el pin que
 * dio GOOGLE no lo respalda el pedido (`pinSinCorroborar`): es un punto que
 * puso Kapta, no la clienta, así que hace falta que una persona lo mire. Un pin
 * del propio pedido que no se respalda sigue siendo un fallo, como hoy.
 * Devuelve el detalle, o null si no es falta de ubicación. Pura.
 */
export function retryLocationMissing(
  preview: { ok: boolean; needsCoordinate?: boolean; pinSinCorroborar?: string },
  source: RetryCoordinateSource,
): string | null {
  if (preview.ok) return null;
  if (preview.needsCoordinate) return retryNoLocationDetail("apagado");
  if (preview.pinSinCorroborar && source !== "pedido") {
    const why = preview.pinSinCorroborar.trim().replace(/\.$/, "");
    const what = source === "chatby" || source === "kapso"
      ? "La ubicación que mandó por WhatsApp"
      : source === "agente" ? "El domicilio que localizó el agente de IA" : "La ubicación por dirección (Google)";
    return `${what} no la respalda el pedido: ${why}. Pon la ubicación de la clienta en la ficha del pedido («Corregir ubicación») y apruébalo en Repro Lima.`;
  }
  return null;
}
