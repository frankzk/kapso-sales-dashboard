// «¿Se llama?» en el cajón de Repro Provincia (owner, 30-11-2026: «no nos queda
// claro qué significa el estado de anulado, si lo tenemos que llamar o no»;
// MOM §11). PURO: dice, para una guía anulada, si toca llamar y por qué, con
// las mismas reglas que deciden la segunda mitad del badge (`recoveryOutcome`).
//
// - «Anulado · Reproprovincia» (recuperación activa): SÍ se llama, hasta el
//   último día de la ventana; si quiere, se reenvía; si no, «Cliente no quiere».
// - «Recuperación vencida», «Rechazo no reenviado», «Descartada» o sin
//   recuperación (anulado en la tienda, o ya resuelto por otra guía): NO se llama.

import type { RecoveryKind } from "@/lib/reproprovincia";

export interface CallAdviceInput {
  deliveryStatus: string | null;
  recovery: RecoveryKind | null | undefined;
  recoveryDeadline: string | null | undefined;
  /** Gestiones (llamadas) registradas en la guía. */
  callCount: number;
  /** La última llamada registrada: cuándo y quién. */
  lastCall?: { at: string; by: string | null } | null;
  /** Lo que dijo Aliclik al anular («CANCEL · PICKED · CONFIRMED»…). */
  reportedStatus?: string | null;
  /** Swayp no tiene stock en el destino: reenviar por Swayp no se puede ahora. */
  swaypSinStock?: boolean;
  now?: Date;
}

export interface CallAdvice {
  call: boolean;
  /** «Sí, llama…» / «No se llama…». */
  title: string;
  /** Por qué y qué hacer, en una o dos frases. */
  body: string;
  /** Lo que ya se hizo: «Nadie la ha llamado todavía» o «2 llamadas · la última el …». */
  done: string;
  tone: "info" | "neutral";
}

const DAY = 86_400_000;

/** «07/12», en Lima. */
function limaDate(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", day: "2-digit", month: "2-digit" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}`;
}

export function callAdvice(input: CallAdviceInput): CallAdvice | null {
  if (input.deliveryStatus !== "anulado") return null;
  const now = input.now ?? new Date();
  const done = input.callCount === 0
    ? "Nadie la ha llamado todavía desde Repro Provincia."
    : `${input.callCount} ${input.callCount === 1 ? "llamada registrada" : "llamadas registradas"}${input.lastCall ? ` · la última el ${limaDate(input.lastCall.at)}${input.lastCall.by ? ` por ${input.lastCall.by}` : ""}` : ""}.`;
  const deadline = input.recoveryDeadline ? Date.parse(input.recoveryDeadline) : NaN;

  if (input.recovery === "activa") {
    const days = Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - now.getTime()) / DAY)) : null;
    const until = Number.isFinite(deadline)
      ? ` hasta el ${limaDate(input.recoveryDeadline!)}${days != null ? ` (${days === 0 ? "vence hoy" : days === 1 ? "queda 1 día" : `quedan ${days} días`})` : ""}`
      : "";
    const swayp = input.swaypSinStock ? " Ojo: Swayp no tiene stock en este destino, así que el reenvío por Swayp está apagado hasta que llegue stock; igual llama para saber si aún lo quiere." : "";
    return {
      call: true,
      title: "Sí, llama: la venta se puede recuperar",
      body: `El courier anuló la guía, pero el pedido se puede reenviar${until}. Si la clienta quiere, reenvíalo; si no, registra «Cliente no quiere».${swayp}`,
      done,
      tone: "info",
    };
  }
  if (input.recovery === "vencida") {
    return {
      call: false,
      title: "No se llama: venció la recuperación",
      body: `Pasó la ventana para reenviar${Number.isFinite(deadline) ? ` (venció el ${limaDate(input.recoveryDeadline!)})` : ""}. Queda en el registro; el pedido va a cierre.`,
      done,
      tone: "neutral",
    };
  }
  if (input.recovery === "rechazo_no_reenviado") {
    return {
      call: false,
      title: "No se llama: rechazó en la puerta",
      body: "La clienta rechazó el pedido al recibirlo; un rechazo normalmente no se reenvía.",
      done,
      tone: "neutral",
    };
  }
  if (input.recovery === "descartada") {
    return {
      call: false,
      title: "No se llama: la recuperación se descartó",
      body: "Alguien registró que la clienta no quiere (el motivo está en el historial). El pedido va a cierre.",
      done,
      tone: "neutral",
    };
  }
  return {
    call: false,
    title: "No se llama",
    body: "Esta guía no está en recuperación: el pedido se anuló en la tienda, ya se resolvió con otra guía o la guía se anuló antes de salir.",
    done,
    tone: "neutral",
  };
}
