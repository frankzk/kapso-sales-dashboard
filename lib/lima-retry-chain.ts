// La cadena de reintentos por Aliclik en Lima (MOM §9.5, «Reintentos Aliclik»,
// 03-11-2026, decisión del owner; entrega 1).
//
// POR QUÉ. De 670 pedidos de Lima que Grupo GF no entregó por «no contesta»,
// «no estaba» u «otro» entre septiembre y octubre, solo 194 volvieron a salir;
// los que salieron se entregaron en 37–50 %. El segundo intento era lo que
// faltaba, no otro courier.
//
// LA REGLA. Un no entregado de Lima con un motivo de la cadena vuelve a salir
// por Aliclik, hasta tres intentos:
//
//   Alexis (Grupo GF), Urpi o GF Courier → AUTOECOM → ALIDRIVER
//   AUTOECOM → GF Courier (o ALIDRIVER, si una persona lo elige en la bandeja: 26-12-2026)
//
// AUTOECOM como primer intento sigue por GF Courier desde el 08-12-2026 (owner:
// «Tampoco veo automatizacion autoecom - grupo gf. O chocaria con la de
// alidriver?»; «Si» a la propuesta). Era AUTOECOM → ALIDRIVER: en Lima, ALIDRIVER
// entregó 8 de 102 guías desde noviembre (4 de 82 después de un AUTOECOM
// cancelado). Si la guía de GF Courier también falla, la cadena se agota.
//
// GF Courier entra el 08-12-2026 (owner): su incidencia («no contesta», «no
// estaba», «otro» o «se cayó el pedido») cuenta como intento fallido aunque GF
// todavía tenga la guía abierta, pero el reintento no se crea antes de las
// 19:30 del día en que salió: «para dar chance a que de repente ya entregó el
// pedido». Desde esa hora sale al día siguiente.
//
// Entran «no contesta», «no estaba» y «otro». No entran el rechazo en puerta, el
// reprogramado (tienen su flujo), la dirección errada ni «sin dinero» (necesitan
// a alguien antes de volver a salir). Los demás motorizados de Grupo GF, Swayp,
// Axel y ALIDRIVER como primer intento no abren cadena. Se corta al tercer
// fallo, a los 10 días del primero (eran 7 hasta el 23-11-2026), si el pedido se anula o si la tienda acuerda
// otra cosa en Repro Lima: en todos esos casos sigue Repro Lima como siempre.
//
// En la entrega 1 Kapta propone el siguiente intento y lo muestra en Repro Lima
// («Reintentos Aliclik»); la guía la crea una persona desde la ficha.
//
// Pura: sin base ni red. La alimenta `loadReproFacts` (lib/repro-lima-program.ts).

/**
 * Los motivos con los que el pedido sigue por la cadena. «Se cayó el pedido»
 * (`pedido_caido`) solo lo da GF Courier (`INCIDENT:ORDER_DROPPED`): era «otro»
 * hasta el 08-12-2026, cuando el owner pidió medir y encender cada motivo por
 * separado («como para desglosar y medir cada motivo independiente para
 * activar la automatizacion sobre los motivos que realmente funcionan»).
 */
export const CHAIN_REASONS = ["no_contesta", "no_estaba", "otro", "pedido_caido"] as const;
export type ChainReason = (typeof CHAIN_REASONS)[number];

/**
 * La nota con que el manifiesto de devolución reporta la parada de una caja que
 * llegó a la oficina sin reporte (0307, regla 4: «No entregado», motivo
 * «otro»). Nadie fue a la puerta: no es un intento que abra o siga la cadena.
 */
export const ARRIVED_WITHOUT_REPORT_NOTE = "Llegó a oficina sin reporte";
/** El motivo con que esa parada entra a la cadena: ninguno de `CHAIN_REASONS`. */
export const ARRIVED_WITHOUT_REPORT_CHAIN_REASON = "llego_sin_reporte";

/**
 * El motivo de una parada «No entregado» para la cadena. La que reportó el
 * manifiesto de devolución (nota «Llegó a oficina sin reporte …») queda fuera:
 * sigue Repro Lima, nunca un reintento por Aliclik sin persona. Pura.
 */
export function stopChainReason(outcomeReason: string | null | undefined, note: string | null | undefined): string | null {
  if ((note ?? "").trim().startsWith(ARRIVED_WITHOUT_REPORT_NOTE)) return ARRIVED_WITHOUT_REPORT_CHAIN_REASON;
  return outcomeReason ?? null;
}

/**
 * Cuántos días desde el primer intento sigue abierta la cadena. Eran 7; el
 * owner los subió a 10 el 23-11-2026: diez pedidos que salieron con Alexis el
 * sáb 14/11 vencieron el 21/11 a las 12:29, minutos antes de la pasada
 * automática por AUTOECOM, y quedaron para llamar.
 */
export const CHAIN_MAX_DAYS = 10;

/** El rider de Grupo GF cuyas rutas abren la cadena (owner, 03-11-2026). */
export const CHAIN_GF_RIDER = "Alexis";

export type ChainCarrier = "alexis" | "urpi" | "gf_courier" | "autoecom" | "alidriver" | "otro";

export const CHAIN_CARRIER_LABEL: Record<ChainCarrier, string> = {
  alexis: "Alexis (Grupo GF)",
  urpi: "Urpi",
  gf_courier: "GF Courier",
  autoecom: "Aliclik AUTOECOM",
  alidriver: "Aliclik ALIDRIVER",
  otro: "otro courier",
};

/** Los que abren la cadena de tres (el primer intento). */
const CHAIN_OPENERS: ReadonlySet<ChainCarrier> = new Set(["alexis", "urpi", "gf_courier"]);

/**
 * Desde qué hora de Lima del día en que salió la guía de GF Courier su
 * incidencia deja crear el reintento (owner, 08-12-2026: «a partir de las 7:30
 * de la noche»). Antes, GF todavía puede entregarlo ese día.
 */
export const GF_INCIDENT_CUTOFF_MINUTE = 19 * 60 + 30;
export const GF_INCIDENT_CUTOFF_LABEL = "19:30";

/**
 * El motivo de una guía de GF Courier en el vocabulario de la parada, por su
 * estado (`shipments.reported_status`, «INCIDENT:NO_ANSWER»). Siguen la cadena
 * «no contesta», «no estaba», «otro» y «se cayó el pedido» (la visita fallida
 * sin motivo, su propio motivo desde el 08-12-2026); el rechazo, el pedido de
 * otra fecha, la dirección y «sin dinero» tienen su flujo. Null si no es una
 * incidencia ni un rechazo. Pura.
 */
export function gfCourierChainReason(reportedStatus: string | null | undefined): string | null {
  const raw = (reportedStatus ?? "").trim().toUpperCase();
  if (raw === "REFUSED" || raw.startsWith("REFUSED:")) return "rechazado";
  if (raw !== "INCIDENT" && !raw.startsWith("INCIDENT:")) return null;
  const sub = raw.slice("INCIDENT:".length);
  if (sub === "NO_ANSWER") return "no_contesta";
  if (sub === "CUSTOMER_ABSENT") return "no_estaba";
  if (sub === "RESCHEDULE_REQUESTED") return "reprogramado";
  // «Reprogramación con otro courier» de GF (owner, 18-12-2026): pidió 2 días o más; GF devuelve la caja y Kapta lo
  // programa con otro courier. También es un reprogramado, no la cadena de «no contesta».
  if (sub === "RESCHEDULE_OTHER_COURIER") return "reprogramado";
  if (sub === "WRONG_ADDRESS") return "direccion_errada";
  if (sub === "NO_CASH") return "sin_dinero";
  // Ni duplicado ni anulado por la tienda son una visita a la puerta.
  if (sub === "DUPLICATE" || sub === "CANCELLED_BY_STORE") return null;
  // «Se cayó el pedido»: su propio motivo desde el 08-12-2026 (era «otro»).
  if (sub === "ORDER_DROPPED") return "pedido_caido";
  return "otro";
}

/**
 * El intento de una guía de GF Courier con incidencia, o null. Cuenta aunque GF
 * no la haya cerrado (`pendiente`, con la caja en su poder): salió
 * (`dispatched_at`) y GF reportó la visita fallida. El instante es el de la
 * salida: GF reparte el mismo día que sale. Pura.
 */
export function gfCourierIncidentAttempt(output: {
  courier?: string | null;
  reported_status?: string | null;
  delivery_status?: string | null;
  dispatched_at?: string | null;
}): ChainAttempt | null {
  if ((output.courier ?? "").trim().toLowerCase() !== "gf_courier") return null;
  if (output.delivery_status === "entregado" || !output.dispatched_at) return null;
  const reason = gfCourierChainReason(output.reported_status);
  if (!reason) return null;
  return { carrier: "gf_courier", reason, at: output.dispatched_at };
}

/** Un intento fallido, del más viejo al más nuevo da igual: se ordena aquí. */
export interface ChainAttempt {
  carrier: ChainCarrier;
  /** El motivo en el vocabulario de la parada (`NON_DELIVERY_REASONS`). */
  reason: string | null;
  /** ISO: cuándo salió el intento (día de la ruta o despacho de la guía). */
  at: string;
}

/** El courier del siguiente intento: un transporte de Aliclik, o GF Courier después de un AUTOECOM que abrió la cadena. */
export type ChainNext = "autoecom" | "alidriver" | "gf_courier";

/** «AUTOECOM», «ALIDRIVER», «GF Courier»: el nombre corto del siguiente intento. */
export const CHAIN_NEXT_LABEL: Record<ChainNext, string> = {
  autoecom: "AUTOECOM",
  alidriver: "ALIDRIVER",
  gf_courier: "GF Courier",
};

/**
 * La otra opción que elige una PERSONA en la bandeja (owner, 26-12-2026:
 * «¿puedes poner ambas opciones?»). Donde la regla propone GF Courier —AUTOECOM
 * abrió la cadena y falló— también se puede aprobar con ALIDRIVER. Sigue siendo
 * el segundo y último intento: si ALIDRIVER falla, la cadena se agota. La pasada
 * automática no la usa: sigue por GF Courier. Pura.
 */
export function chainAlternative(chain: { next: ChainNext; of: number }): ChainNext | null {
  return chain.next === "gf_courier" && chain.of === 2 ? "alidriver" : null;
}

/** ¿Esta cadena es la otra opción (ALIDRIVER en una de dos)? La regla nunca la propone. Pura. */
export function isChainAlternative(chain: { next: ChainNext; of: number }): boolean {
  return chain.next === "alidriver" && chain.of === 2;
}

/** ¿El siguiente intento es otra guía de Aliclik? GF Courier no lo es. */
export function chainNextIsAliclik(next: ChainNext): boolean {
  return next === "autoecom" || next === "alidriver";
}

export type LimaRetryChain =
  | {
      state: "siguiente";
      /** El intento que toca: 2 o 3. */
      attempt: number;
      /** De cuántos es la cadena: 3 si empezó con Alexis, Urpi o GF Courier; 2 si con AUTOECOM. */
      of: number;
      next: ChainNext;
      failed: ChainAttempt;
      /** El primer intento de la cadena. */
      startedAt: string;
    }
  | { state: "fuera"; why: "sin_cadena" | "motivo" | "agotada" | "vencida" | "descartada"; failed: ChainAttempt | null };

/** Los hechos del historial que deja la bandeja (entrega 2, 03-11-2026). */
export const CHAIN_EVENT_KINDS = {
  /** «Aprobar»: se creó la guía de Aliclik del reintento. */
  approved: "lima_retry_approved",
  /** «A Repro Lima»: alguien lo sacó de la cadena, con motivo. */
  dismissed: "lima_retry_dismissed",
} as const;

/**
 * La cadena, salvo que alguien la haya sacado («A Repro Lima») después del
 * último fallo: entonces sigue Repro Lima. Un fallo nuevo vuelve a abrirla. Pura.
 */
export function withDismissal(chain: LimaRetryChain, dismissedAt: string | null | undefined): LimaRetryChain {
  if (chain.state !== "siguiente" || !dismissedAt) return chain;
  return Date.parse(dismissedAt) >= Date.parse(chain.failed.at) ? { state: "fuera", why: "descartada", failed: chain.failed } : chain;
}

function isChainReason(reason: string | null | undefined): reason is ChainReason {
  return (CHAIN_REASONS as readonly string[]).includes(reason ?? "");
}

/** ¿Es un motorizado de Grupo GF que abre la cadena? Solo Alexis. */
export function isChainRider(riderName: string | null | undefined): boolean {
  const name = (riderName ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
  return name === CHAIN_GF_RIDER.toLowerCase() || name.startsWith(`${CHAIN_GF_RIDER.toLowerCase()} `);
}

/**
 * El motivo de una guía de Aliclik que no entregó, en el vocabulario de la
 * parada: `REFUSED` es rechazo en puerta, `RESCHEDULED` reprogramado,
 * `NOT_RESPOND` no contestó; lo demás (`CANCEL`, `ANNULLED`, en devolución)
 * no dice por qué y cuenta como «otro».
 *
 * El «SUB ESTADO» del Excel de Aliclik (0304, owner 03-11-2026) dice el porqué
 * de un cancelado: «DE VIAJE» y «POR CLIENTE» son un reprogramado (el cliente
 * pidió otra fecha o canceló: hay que llamar, no reintentar al día siguiente)
 * y «FUERA DE COBERTURA» es la dirección. Manda sobre el estado. Pura.
 */
export function aliclikChainReason(reportedStatus: string | null | undefined, subStatus?: string | null): string {
  const sub = (subStatus ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toUpperCase();
  if (sub === "DE VIAJE" || sub === "POR CLIENTE") return "reprogramado";
  if (sub === "FUERA DE COBERTURA") return "direccion_errada";
  const status = (reportedStatus ?? "").split(" · ")[0]?.trim().toUpperCase() ?? "";
  if (status === "REFUSED") return "rechazado";
  if (status === "RESCHEDULED") return "reprogramado";
  if (status === "NOT_RESPOND") return "no_contesta";
  return "otro";
}

/**
 * El motivo de un no entregado de Urpi. Su reporte trae el resultado y el
 * motivo en texto libre («Motivo principal»): se lee lo que se puede y lo
 * demás cuenta como «otro». Un rechazo dicho con otras palabras queda como
 * «otro»; por eso la bandeja enseña el motivo tal como vino. Pura.
 */
export function urpiChainReason(resultCode: string | null | undefined, reasonText: string | null | undefined): string {
  if (resultCode === "reprogramado") return "reprogramado";
  const text = (reasonText ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/rechaz|no (lo )?quiere|ya no desea|desist|no acepta/.test(text)) return "rechazado";
  if (/reprogram|otro dia|otra fecha/.test(text)) return "reprogramado";
  if (/direcci|ubicaci|no existe/.test(text)) return "direccion_errada";
  if (/dinero|efectivo|no tiene para pagar/.test(text)) return "sin_dinero";
  if (/no contest|no respond|apagado|no atiende/.test(text)) return "no_contesta";
  if (/no estaba|ausente|no se encontr/.test(text)) return "no_estaba";
  return "otro";
}

/** El carrier de una guía de Aliclik por su transporte. */
export function aliclikCarrier(transportName: string | null | undefined): ChainCarrier {
  const key = (transportName ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (key.includes("AUTOECOM")) return "autoecom";
  if (key.includes("ALIDRIVER")) return "alidriver";
  return "otro";
}

const DAY_MS = 86_400_000;

/**
 * ¿Qué toca con este pedido? Se mira el último intento que falló y el anterior:
 * así se sabe si la cadena es de 3 (Alexis, Urpi o GF Courier → AUTOECOM →
 * ALIDRIVER) o de 2 (AUTOECOM → GF Courier, desde el 08-12-2026), y si un GF
 * Courier que falló abre la cadena o era el último intento de una que empezó
 * en AUTOECOM. Pura.
 */
export function limaRetryChain(attempts: readonly ChainAttempt[], now: Date): LimaRetryChain {
  const sorted = [...attempts].filter((a) => Number.isFinite(Date.parse(a.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = sorted.at(-1) ?? null;
  if (!last) return { state: "fuera", why: "sin_cadena", failed: null };
  if (!isChainReason(last.reason)) {
    return { state: "fuera", why: last.carrier === "otro" ? "sin_cadena" : "motivo", failed: last };
  }
  const previous = sorted.length > 1 ? sorted.at(-2)! : null;
  let result: { attempt: number; of: number; next: ChainNext; startedAt: string } | null = null;
  // GF Courier después de un AUTOECOM de la cadena (en sus 10 días): era el
  // último intento, no el primero de otra cadena (08-12-2026).
  const afterAutoecom =
    previous?.carrier === "autoecom" && isChainReason(previous.reason) &&
    Date.parse(last.at) - Date.parse(previous.at) <= CHAIN_MAX_DAYS * DAY_MS;
  if (last.carrier === "gf_courier" && afterAutoecom) {
    return { state: "fuera", why: "agotada", failed: last };
  }
  if (CHAIN_OPENERS.has(last.carrier)) {
    result = { attempt: 2, of: 3, next: "autoecom", startedAt: last.at };
  } else if (last.carrier === "autoecom") {
    // Viene de Alexis, Urpi o GF Courier, con motivo de la cadena: es el 3 de 3.
    // Si AUTOECOM abrió la cadena, el segundo y último sale por GF Courier.
    const chained = previous && CHAIN_OPENERS.has(previous.carrier) && isChainReason(previous.reason);
    result = chained
      ? { attempt: 3, of: 3, next: "alidriver", startedAt: previous!.at }
      : { attempt: 2, of: 2, next: "gf_courier", startedAt: last.at };
  } else if (last.carrier === "alidriver") {
    return { state: "fuera", why: "agotada", failed: last };
  } else {
    return { state: "fuera", why: "sin_cadena", failed: last };
  }
  if (now.getTime() - Date.parse(result.startedAt) > CHAIN_MAX_DAYS * DAY_MS) {
    return { state: "fuera", why: "vencida", failed: last };
  }
  return { state: "siguiente", ...result, failed: last };
}

const REASON_LABEL: Record<string, string> = {
  no_contesta: "no contestó",
  no_estaba: "no estaba",
  otro: "otro motivo",
  pedido_caido: "se cayó el pedido",
};

/** El día de Lima (YYYY-MM-DD) de un instante, o null si no es una fecha. Pura. */
export function chainLimaDay(iso: string): string | null {
  return limaDayOf(iso);
}

/** El día de Lima (YYYY-MM-DD) de un instante. */
function limaDayOf(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/**
 * ¿Ya se puede aprobar el reintento? Sale OTRO día que el intento que falló, y
 * no espera a que el paquete vuelva a oficina (owner, 03-11-2026: «no necesito
 * esperar la devolución para sacar el pedido, solo que se saque un día
 * distinto»). `today` es el día de Lima. Pura.
 */
export function chainReadyOn(failed: Pick<ChainAttempt, "at"> & { carrier?: ChainCarrier }, today: string, now?: Date): boolean {
  const day = limaDayOf(failed.at);
  if (day === null) return false;
  if (day < today) return true;
  // GF Courier: el mismo día desde las 19:30, para salir al día siguiente (08-12-2026).
  return failed.carrier === "gf_courier" && !!now && day === today && limaMinuteOf(now) >= GF_INCIDENT_CUTOFF_MINUTE;
}

/** El minuto del día en Lima (UTC−5, sin horario de verano). */
function limaMinuteOf(now: Date): number {
  const ms = now.getTime() - 5 * 60 * 60 * 1000;
  const d = new Date(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/**
 * ¿La guía de Aliclik del intento que falló sigue ABIERTA en Aliclik? (owner,
 * 06-12-2026)
 *
 * Desde el 02-12-2026 un «no contestó» de Aliclik que vuelve
 * (`NOT_RESPOND · STORE_CENTRAL`) cuenta en Lima como intento fallido aunque
 * Aliclik todavía no anule la guía (`aliclikNoEntregaVuelveLima`): así Repro
 * Lima puede reprogramarlo con otro courier sin esperar unos nueve días. Pero
 * el siguiente paso de la cadena es OTRA guía de Aliclik, y sobre una de
 * Aliclik abierta no se crea una segunda (`aliclikOutputPolicy`). El pedido
 * entraba igual a la bandeja: «Aprobar» respondía «ya tiene una guía activa» y
 * la simulación del 05-12 dio 15 de 36 «Activo no la crearía… y lo pasaría a
 * Repro Lima». En Activo la pasada los habría sacado de la cadena, uno por uno
 * y con aviso, justo a los «no contestó» que se quieren reintentar.
 *
 * Con la guía abierta el reintento ESPERA: sigue en la bandeja, no se puede
 * aprobar y la pasada no lo toma ni lo saca. Cuando Aliclik la cierra, toca.
 * `output` es la salida del intento que falló (`ReproFacts.failedOutput`). Pura.
 */
export function aliclikAttemptStillOpen(
  failed: Pick<ChainAttempt, "carrier" | "at">,
  output: { courier?: string | null; delivery_status?: string | null; dispatched_at?: string | null } | null | undefined,
): boolean {
  if (failed.carrier !== "autoecom" && failed.carrier !== "alidriver") return false;
  if (!output || (output.courier ?? "").trim().toLowerCase() !== "aliclik") return false;
  // Otra guía de Aliclik del mismo pedido no es la del intento que falló.
  if (output.dispatched_at && output.dispatched_at !== failed.at) return false;
  return output.delivery_status === "pendiente" || output.delivery_status === "en_ruta";
}

/** «Reintento Aliclik 2 de 3 · AUTOECOM» o «Reintento 2 de 2 · GF Courier» para la chapa. Pura. */
export function chainChipText(chain: Pick<Extract<LimaRetryChain, { state: "siguiente" }>, "attempt" | "of" | "next">): string {
  const who = chainNextIsAliclik(chain.next) ? "Reintento Aliclik" : "Reintento";
  return `${who} ${chain.attempt} de ${chain.of} · ${CHAIN_NEXT_LABEL[chain.next]}`;
}

/** La chapa de la fila con sus dos opciones: «Reintento 2 de 2 · GF Courier o ALIDRIVER». El hecho y el motivo dicen solo la elegida (`chainChipText`). Pura. */
export function chainOptionsText(
  chain: Pick<Extract<LimaRetryChain, { state: "siguiente" }>, "attempt" | "of" | "next"> & { alternative?: { next: ChainNext } | null },
): string {
  return `${chainChipText(chain)}${chain.alternative ? ` o ${CHAIN_NEXT_LABEL[chain.alternative.next]}` : ""}`;
}

/**
 * La cadena con el courier que eligió la persona: el que propone la regla
 * (`choice` vacío o el mismo) o la otra opción. Null si lo que eligió ya no se
 * ofrece: la fila cambió desde que se cargó la pantalla, y no se crea la guía
 * con otro courier que el del botón. Pura.
 */
export function pickRetryOption<T extends {
  next: ChainNext; ready: boolean; aliclikOpen: boolean;
  alternative?: { next: ChainNext; ready: boolean; aliclikOpen: boolean } | null;
}>(chain: T, choice?: ChainNext | null): T | null {
  if (!choice || choice === chain.next) return chain;
  const alt = chain.alternative;
  if (!alt || alt.next !== choice) return null;
  return { ...chain, next: alt.next, ready: alt.ready, aliclikOpen: alt.aliclikOpen, alternative: null };
}

/** Con qué courier sale una fila al aprobar varias: el elegido si lo ofrece; si no, el suyo. Pura. */
export function bulkRetryNext(chain: { next: ChainNext; alternative?: { next: ChainNext } | null }, choice: ChainNext | null): ChainNext {
  return choice && chain.alternative?.next === choice ? choice : chain.next;
}

/** «Se crearán 5 guías: 3 con GF Courier y 2 con ALIDRIVER. ¿Seguir?» Pura. */
export function bulkRetryConfirmText(nexts: readonly ChainNext[], picked: boolean): string {
  const counts = new Map<ChainNext, number>();
  for (const next of nexts) counts.set(next, (counts.get(next) ?? 0) + 1);
  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([next, n]) => ({ n, label: CHAIN_NEXT_LABEL[next] }));
  const head = `Se ${nexts.length === 1 ? "creará 1 guía" : `crearán ${nexts.length} guías`}`;
  const who = parts.length === 1
    ? ` con ${parts[0]!.label}`
    : `: ${parts.slice(0, -1).map((p) => `${p.n} con ${p.label}`).join(", ")} y ${parts.at(-1)!.n} con ${parts.at(-1)!.label}`;
  return `${head}${who}${picked ? " (las elegidas)" : ""}. ¿Seguir?`;
}

/** «Falló con Alexis (Grupo GF) el 02/11: no contestó». Pura. */
export function chainFailureText(failed: ChainAttempt): string {
  const day = failed.at.slice(0, 10);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : "";
  return `Falló con ${CHAIN_CARRIER_LABEL[failed.carrier]}${date ? ` el ${date}` : ""}: ${REASON_LABEL[failed.reason ?? ""] ?? failed.reason ?? "sin motivo"}`;
}

/**
 * Lo inverso de `chainFailureText`: de qué courier y con qué motivo de la
 * cadena falló. Lo usa el historial de cada variante (lib/lima-retry-history.ts)
 * para los hechos «Aprobar» anteriores al 06-12-2026, que guardaban el texto y
 * no la variante. Null si el texto no es de un intento de la cadena. Pura.
 */
export function parseChainFailureText(text: string | null | undefined): { carrier: ChainCarrier; reason: ChainReason } | null {
  const value = (text ?? "").trim();
  const prefix = "Falló con ";
  const cut = value.lastIndexOf(": ");
  if (!value.startsWith(prefix) || cut < 0) return null;
  const who = value.slice(prefix.length, cut);
  const carrier = (Object.keys(CHAIN_CARRIER_LABEL) as ChainCarrier[])
    .find((key) => who === CHAIN_CARRIER_LABEL[key] || who.startsWith(`${CHAIN_CARRIER_LABEL[key]} el `));
  const reason = CHAIN_REASONS.find((key) => REASON_LABEL[key] === value.slice(cut + 2));
  return carrier && reason ? { carrier, reason } : null;
}
