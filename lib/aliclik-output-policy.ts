import { swaypGuiaDeVuelta } from "@/lib/swayp-desde-confirmacion";
import {
  gfNoEntregadaReportada, isFillableRouteOutput, MAX_OUTPUTS_PER_ORDER, puertaDeSalidaAdicional, salidaActiva,
  type PuertaDeSalidaAdicional, type SalidaExistente,
} from "@/lib/shipment-output";

export interface AliclikExistingOutput extends SalidaExistente {
  id: string;
  swayp_state?: number | null;
  returned_at?: string | null;
}

/**
 * El origen de guía automática que SÍ puede justificar otra salida en Lima: el
 * reintento Aliclik de la cadena (MOM §9.5, entrega 3, owner 04-11-2026). La
 * caja que falló sigue viva hasta que vuelve, y el reintento sale sin esperarla
 * (owner, 03-11-2026); sin motivo, cada reintento de Alexis se cortaba en
 * «pide motivo». El motivo no lo pone una persona: lo escribe la regla que el
 * owner encendió en Automatizaciones, y el texto lo dice.
 */
export const MOTIVE_ORIGIN_KINDS = ["reintento_lima", "dia_programado_lima"] as const;

/**
 * ¿Puede esta creación justificar otra salida con motivo? Una persona, sí; el
 * automático, solo con un origen de `MOTIVE_ORIGIN_KINDS`. El origen nunca
 * viene del navegador (`AliclikGuideOrigin` va aparte de lo que manda la
 * acción). Pura.
 */
export function aliclikMotiveAllowed(userId: string | null | undefined, originKind?: string | null): boolean {
  if (userId) return true;
  return (MOTIVE_ORIGIN_KINDS as readonly string[]).includes(originKind ?? "");
}

/**
 * Otra caja de Grupo GF en Lima pide motivo; no implica anularla ni recibirla.
 * Si sigue con el motorizado «No entregado», al guardar la guía queda en
 * devolución y vuelve a stock cuando la traiga (0337, `createAliclikGuideFor`).
 */
export function aliclikOutputPolicy(input: {
  outputs: readonly AliclikExistingOutput[];
  operation: "lima" | "provincia_cod" | "agencia" | "desconocida";
  motivo?: string | null;
  manual: boolean;
  /**
   * La crea una PERSONA (no un automático, ni el reintento de Lima). Solo ella
   * hace que Kapta anule la guía GF viva (`gfToCancel`).
   */
  person?: boolean;
}): AliclikOutputPolicyResult {
  const live = input.outputs.filter((output) =>
    !["anulado", "transferido"].includes(output.delivery_status) &&
    !isFillableRouteOutput(output) && !swaypGuiaDeVuelta(output) &&
    // La caja de Grupo GF ya reportada «No entregado» (16-11-2026): no estorba;
    // al crear la guía queda «en devolución» (`gf_replace_output_with_aliclik`).
    !gfNoEntregadaReportada(output),
  );
  // Salida activa de OTRO courier (owner, 23-11-2026): una guía GF con la visita fallida y sin reprogramar, o sin
  // reporte pasado el día de su ruta, ya no se anula ni frena a Aliclik (`salidaActiva`). Otra de Aliclik sigue
  // frenando como antes (abajo): no se crea una segunda guía de Aliclik sobre la que espera su reprogramación.
  // GF Courier por API → Aliclik (owner, 15-11-2026). Si una persona decide
  // mandarlo por Aliclik, Kapta anula sola la guía GF mientras GF todavía no la
  // asignó a un motorizado. Preparada sin asignar todavía se anula. Asignada
  // («en ruta» para Kapta) ya no, y entonces no se crea la de Aliclik. El
  // automático no anula guías de nadie.
  const liveGf = live.filter((output) => isGfCourier(output.courier) && output.delivery_status !== "entregado" && salidaActiva(output));
  const assignedGf = liveGf.find((output) => output.delivery_status !== "pendiente");
  if (assignedGf) {
    return {
      ok: false, pideMotivo: false, estorban: [assignedGf],
      error: `GF Courier ya asignó el pedido a un motorizado (guía ${assignedGf.guide_code ?? assignedGf.output_code ?? "sin código"}): no se crea la guía de Aliclik.`,
    };
  }
  if (liveGf.length > 0 && !input.person) {
    return {
      ok: false, pideMotivo: false, estorban: liveGf,
      error: `Tiene una guía de GF Courier viva (${liveGf[0]!.guide_code ?? "sin código"}). El automático no la anula: lo decide una persona.`,
    };
  }
  const gfToCancel = liveGf;
  // La guía GF que ya no está activa pero sigue abierta en GF (owner, 24-11-2026, #KP206970: volvió por «no contestó»
  // y quedó guardada en su almacén) no frena a Aliclik; Kapta intenta anularla DESPUÉS de crear la de Aliclik, para que
  // GF desarme la caja y no quede una guía fantasma. Si GF no puede (la caja sigue con el motorizado), queda abierta.
  const gfToTry = input.person
    ? live.filter((output) => isGfCourier(output.courier) && !liveGf.includes(output) && !output.returned_at &&
      ["pendiente", "en_ruta"].includes(output.delivery_status) && Boolean(output.guide_code))
    : [];
  const candidates = live.filter((output) => !gfToCancel.includes(output));
  // El motivo no permite duplicar Aliclik ni emitir sobre una entrega ya hecha.
  const blocking = candidates.find((output) =>
    output.delivery_status === "entregado" || output.courier.trim().toLowerCase() === "aliclik",
  ) ?? (input.operation !== "lima" ? candidates[0] : null);
  if (blocking) {
    return {
      ok: false, pideMotivo: false, estorban: [blocking],
      error: `Este pedido ya tiene una guía ${blocking.delivery_status === "entregado" ? "entregada" : "activa"} (${blocking.guide_code ?? blocking.output_code ?? "sin código"}).`,
    };
  }

  // Una «por definir» se rellena: no consume una sexta salida. Las cerradas sí
  // cuentan para el presupuesto, aunque ninguna de ellas esté todavía viva.
  const fillable = input.outputs.find(isFillableRouteOutput);
  const counted = input.outputs.filter((output) => output !== fillable);
  if (counted.length >= MAX_OUTPUTS_PER_ORDER) {
    return {
      ok: false, pideMotivo: false, estorban: [],
      error: `El pedido ya alcanzó el máximo de ${MAX_OUTPUTS_PER_ORDER} salidas.`,
    };
  }
  const gate = puertaDeSalidaAdicional({
    courier: "aliclik", operation: input.operation,
    // La guía GF que se va a anular no pide motivo: deja de estar viva antes del POST.
    outputs: counted.filter((output) => !swaypGuiaDeVuelta(output) && !gfToCancel.includes(output)),
    // El automático no justifica otra salida en nombre de una persona; solo el
    // reintento de Lima, con su propio motivo (`aliclikMotiveAllowed`).
    motivo: input.manual ? input.motivo : null,
  });
  if (!gate.ok) return gate;
  return {
    ...gate,
    ...(gfToCancel.length > 0 ? { gfToCancel } : {}),
    ...(gfToTry.length > 0 ? { gfToTry } : {}),
  };
}

/**
 * La salida que impide VINCULAR una guía de Aliclik ya creada en su portal, o null (owner, 02-12-2026, #KP208679).
 *
 * #KP208679: GF Courier reportó la visita fallida (`INCIDENT:ORDER_DROPPED`) el 26-11 y su guía seguía `pendiente` en
 * Kapta; no se podía anular («ya está en reparto con un motorizado») y la asesora creó la de Aliclik en su portal para el
 * día siguiente. «Vincular una guía ya creada en Aliclik» respondía «Este pedido ya tiene una guía activa
 * (KENKU-KP208679)», porque contaba como activa cualquier guía no anulada. Crear la guía desde Kapta sí la dejaba
 * pasar: la regla es la salida activa del 23-11-2026 (`salidaActiva`), que vale para todos los couriers y decide si otro
 * courier puede salir. Vincular usa la misma.
 *
 * Frena: una entrega (no se vincula otra guía sobre un pedido entregado) o una salida todavía activa (por preparar,
 * pendiente o en ruta sin reporte de no entrega, o reprogramada). No frena: la anulada o transferida, la Swayp que
 * vuelve (§11.11), ni la que su courier ya reportó como no entregada. Quien llama descarta la misma guía que se vincula.
 */
export function salidaQueFrenaVincular<T extends SalidaExistente & { swayp_state?: number | null; returned_at?: string | null }>(
  outputs: readonly T[],
  today?: string,
): T | null {
  return outputs.find((output) =>
    !["anulado", "transferido"].includes(output.delivery_status) &&
    !swaypGuiaDeVuelta(output) &&
    (output.delivery_status === "entregado" || salidaActiva(output, today)),
  ) ?? null;
}

/**
 * La puerta de salidas, más las guías GF que Kapta anula antes de crear la de Aliclik (`gfToCancel`: si GF no la anula,
 * no se crea) y las que intenta anular después, sin frenar (`gfToTry`: ya no están activas).
 */
export type AliclikOutputPolicyResult =
  | (Extract<PuertaDeSalidaAdicional, { ok: true }> & { gfToCancel?: AliclikExistingOutput[]; gfToTry?: AliclikExistingOutput[] })
  | Extract<PuertaDeSalidaAdicional, { ok: false }>;

function isGfCourier(courier: string): boolean {
  const key = courier.trim().toLowerCase();
  return key === "gf_courier" || key === "gf courier";
}
