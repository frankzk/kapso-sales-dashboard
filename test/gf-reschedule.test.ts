// GF Courier volvió a programar su guía después de la novedad (owner, 21-11-2026, #KP207270; MOM §9.5 y §29.17):
// el último cambio de fecha recibido después del último cambio de estado.
import { describe, expect, it } from "vitest";
import { gfRescheduleAfterIncident } from "@/lib/gf-reschedule";

const status = (at: string) => ({ type: "order.status_changed", received_at: at });
const date = (at: string, newDate: string | null) => ({ type: "order.delivery_date_changed", received_at: at, new_date: newDate });

describe("gfRescheduleAfterIncident", () => {
  it("#KP207270: la novedad del 19/11 y GF la cambia al 24/11 el 20/11 → vuelve a salir el 24/11", () => {
    expect(gfRescheduleAfterIncident([
      status("2026-11-19T15:36:23Z"), // en reparto
      status("2026-11-19T18:11:36Z"), // INCIDENT:NO_ANSWER
      { type: "order.returned_to_warehouse", received_at: "2026-11-20T15:01:52Z" },
      date("2026-11-20T15:06:06Z", "2026-11-24"),
    ])).toEqual({ date: "2026-11-24", at: "2026-11-20T15:06:06Z" });
  });

  it("un cambio de estado posterior (salió otra vez, otra visita fallida) lo deja sin efecto", () => {
    expect(gfRescheduleAfterIncident([status("2026-11-19T18:11:36Z"), date("2026-11-20T15:06:06Z", "2026-11-24"), status("2026-11-24T14:00:00Z")])).toBeNull();
  });

  it("un cambio de fecha de antes de la novedad («No respondió antes de salir») no cuenta", () => {
    expect(gfRescheduleAfterIncident([date("2026-11-17T13:00:00Z", "2026-11-18"), status("2026-11-18T15:00:00Z"), status("2026-11-18T18:00:00Z")])).toBeNull();
  });

  it("manda el último cambio de fecha; uno sin día válido no cuenta", () => {
    expect(gfRescheduleAfterIncident([
      status("2026-11-19T18:11:36Z"),
      date("2026-11-20T15:06:06Z", "2026-11-24"),
      date("2026-11-21T10:00:00Z", "2026-11-25"),
      date("2026-11-21T11:00:00Z", "mañana"),
    ])).toEqual({ date: "2026-11-25", at: "2026-11-21T10:00:00Z" });
    expect(gfRescheduleAfterIncident([status("2026-11-19T18:11:36Z"), date("2026-11-20T15:06:06Z", null)])).toBeNull();
  });

  // Owner, 10-12-2026, #KP207558: GF lo reprogramó al 10/12 y esa mañana, al asignarlo a Roycker, mandó dos avisos
  // `INCIDENT` → `INCIDENT` (NO_ANSWER). Anulaban el cambio de fecha y el pedido volvía a «Novedad del courier» el día
  // que salía (14 pedidos ese día).
  const st = (at: string, code: string, sub: string | null) => ({ type: "order.status_changed", received_at: at, status_code: code, status_sub: sub });
  it("#KP207558: el aviso con el mismo estado (GF asigna el motorizado) no anula la reprogramación", () => {
    expect(gfRescheduleAfterIncident([
      st("2026-12-07T15:36:25Z", "OUT_FOR_DELIVERY", null),
      st("2026-12-08T20:11:54Z", "INCIDENT", "NO_ANSWER"),
      { type: "order.returned_to_warehouse", received_at: "2026-12-09T16:02:59Z" },
      date("2026-12-09T16:15:17Z", "2026-12-10"),
      st("2026-12-10T13:29:26Z", "INCIDENT", "NO_ANSWER"),
      st("2026-12-10T14:54:49Z", "INCIDENT", "NO_ANSWER"),
    ])).toEqual({ date: "2026-12-10", at: "2026-12-09T16:15:17Z" });
  });

  it("en desorden también: compara cada estado con el anterior en el tiempo", () => {
    expect(gfRescheduleAfterIncident([
      st("2026-12-10T14:54:49Z", "INCIDENT", "no_answer"),
      date("2026-12-09T16:15:17Z", "2026-12-10"),
      st("2026-12-08T20:11:54Z", "INCIDENT", "NO_ANSWER"),
    ])).toEqual({ date: "2026-12-10", at: "2026-12-09T16:15:17Z" });
  });

  it("un estado distinto después del cambio de fecha sí lo anula: salió otra vez u otra incidencia", () => {
    const base = [st("2026-12-08T20:11:54Z", "INCIDENT", "NO_ANSWER"), date("2026-12-09T16:15:17Z", "2026-12-10")];
    expect(gfRescheduleAfterIncident([...base, st("2026-12-10T15:36:25Z", "OUT_FOR_DELIVERY", null)])).toBeNull();
    expect(gfRescheduleAfterIncident([...base, st("2026-12-10T15:36:25Z", "INCIDENT", "REJECTED")])).toBeNull();
    // Sin estado legible no se puede comparar: cuenta como cambio, como antes.
    expect(gfRescheduleAfterIncident([...base, status("2026-12-10T15:36:25Z")])).toBeNull();
  });

  it("sin un cambio de estado conocido no se sabe de cuándo es la fecha: no cuenta", () => {
    expect(gfRescheduleAfterIncident([date("2026-11-20T15:06:06Z", "2026-11-24")])).toBeNull();
    expect(gfRescheduleAfterIncident([])).toBeNull();
  });
});
