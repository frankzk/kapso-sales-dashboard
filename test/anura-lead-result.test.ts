// El resultado que Kapta sugiere tras una llamada con Anura (MOM §8.7,
// 01-12-2026): «No contestó» si no contestó, «Buzón» si lo atendió el buzón.
// Los casos son los de las primeras llamadas reales de Leads de ese día.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANURA_SHORT_TALK_MAX_S,
  ANURA_VOICEMAIL_MIN_RING_S,
  anuraCallNote,
  anuraCallReading,
  anuraRingSeconds,
} from "@/lib/anura/events";
import { anuraEndedLine } from "@/lib/anura/ui";
import { ANURA_SUGGESTION_MAX_AGE_MS, anuraLeadResultSuggestion, applyResultSuggestion } from "@/lib/anura/lead-result";

const NOW = Date.parse("2026-12-01T20:00:00Z");
const ENDED = "2026-12-01T19:59:00Z";

function call(over: Partial<Parameters<typeof anuraLeadResultSuggestion>[0] & object> = {}) {
  return {
    id: "c1",
    active: false,
    status: "no_contestada" as const,
    billSeconds: 0,
    ringSeconds: 40,
    requestedAt: "2026-12-01T19:58:00Z",
    endedAt: ENDED,
    ...over,
  };
}

describe("cuánto sonó y cómo leer una «contestada» corta", () => {
  it("cuenta desde que Anura marca hasta que contestan, o hasta el fin si nadie contestó", () => {
    expect(anuraRingSeconds({ started_at: "2026-12-01T19:13:23Z", answered_at: "2026-12-01T19:13:37Z", ended_at: "2026-12-01T19:14:24Z" })).toBe(14);
    expect(anuraRingSeconds({ started_at: "2026-12-01T19:14:19Z", answered_at: null, ended_at: "2026-12-01T19:14:59Z" })).toBe(40);
    expect(anuraRingSeconds({ started_at: null, answered_at: null, ended_at: null })).toBeNull();
  });

  it("sonó ~40 s y duró 1 a 4 s: posible buzón (el operador pasa al buzón a los ~40 s)", () => {
    for (const [ring, talk] of [[40, 1], [42, 3], [39, 2], [38, 1], [42, 4]] as const) {
      expect(anuraCallReading({ status: "contestada", billSeconds: talk, ringSeconds: ring })).toBe("posible_buzon");
    }
    expect(ANURA_VOICEMAIL_MIN_RING_S).toBe(35);
    expect(ANURA_SHORT_TALK_MAX_S).toBe(5);
  });

  it("contestó pronto y duró 1 o 2 s: se cortó al instante", () => {
    for (const [ring, talk] of [[9, 1], [13, 1], [8, 2], [23, 2]] as const) {
      expect(anuraCallReading({ status: "contestada", billSeconds: talk, ringSeconds: ring })).toBe("se_corto");
    }
  });

  it("una conversación de verdad, o una no contestada, no se relee", () => {
    expect(anuraCallReading({ status: "contestada", billSeconds: 11, ringSeconds: 14 })).toBeNull();
    expect(anuraCallReading({ status: "contestada", billSeconds: 17, ringSeconds: 40 })).toBeNull();
    expect(anuraCallReading({ status: "no_contestada", billSeconds: 0, ringSeconds: 40 })).toBeNull();
  });

  it("la nota del historial y la tarjeta lo dicen", () => {
    const base = { phone: "987654321", extension: "104", failureReason: null };
    expect(anuraCallNote({ ...base, status: "contestada", billSeconds: 2, ringSeconds: 40 })).toMatch(
      /\(anexo 104\): posible buzón de voz \(contestó tras 40 s y duró 2 s\)\.$/,
    );
    // Sin saber cuánto sonó, la nota de siempre.
    expect(anuraCallNote({ ...base, status: "contestada", billSeconds: 2 })).toMatch(/: contestó, 2 s de conversación\.$/);
    expect(anuraCallNote({ ...base, status: "contestada", billSeconds: 48, ringSeconds: 14 })).toMatch(/: contestó, 48 s de conversación\.$/);
    expect(anuraEndedLine({ status: "contestada", billSeconds: 2, failureReason: null, ringSeconds: 40, reading: "posible_buzon" })).toBe(
      "Posible buzón de voz · contestó tras 40 s y duró 2 s",
    );
    expect(anuraEndedLine({ status: "contestada", billSeconds: 1, failureReason: null, ringSeconds: 9, reading: "se_corto" })).toBe(
      "Contestó y se cortó a los 1 s",
    );
    expect(anuraEndedLine({ status: "contestada", billSeconds: 48, failureReason: null })).toBe("Contestó · 48 s de conversación");
  });
});

describe("anuraLeadResultSuggestion", () => {
  it("no contestó u ocupado: «No contestó»", () => {
    expect(anuraLeadResultSuggestion(call(), [], NOW)).toEqual({ callId: "c1", status: "no_responde", reason: "no contestó." });
    expect(anuraLeadResultSuggestion(call({ status: "ocupado" }), [], NOW)?.status).toBe("no_responde");
  });

  it("posible buzón: «Buzón»; se cortó al instante: «No contestó»", () => {
    const buzon = anuraLeadResultSuggestion(call({ status: "contestada", billSeconds: 3, ringSeconds: 42 }), [], NOW);
    expect(buzon).toEqual({ callId: "c1", status: "buzon", reason: "posible buzón de voz (contestó tras 42 s y duró 3 s)." });
    const corte = anuraLeadResultSuggestion(call({ status: "contestada", billSeconds: 1, ringSeconds: 9 }), [], NOW);
    expect(corte).toEqual({ callId: "c1", status: "no_responde", reason: "contestó y se cortó a los 1 s." });
  });

  it("una conversación de verdad no sugiere nada: el resultado lo decide la asesora", () => {
    expect(anuraLeadResultSuggestion(call({ status: "contestada", billSeconds: 48, ringSeconds: 14 }), [], NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(call({ status: "fallida" }), [], NOW)).toBeNull();
  });

  it("no sugiere con la llamada viva, con el historial sin cargar, ni una llamada vieja", () => {
    expect(anuraLeadResultSuggestion(call({ active: true }), [], NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(call(), null, NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(null, [], NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(call(), [], Date.parse(ENDED) + ANURA_SUGGESTION_MAX_AGE_MS + 1)).toBeNull();
  });

  it("si ya registró un resultado después de la llamada, nada; la línea de Anura o un mensaje no cuentan", () => {
    const after = "2026-12-01T19:59:30Z";
    expect(anuraLeadResultSuggestion(call(), [{ kind: "call", occurred_at: after }], NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(call(), [{ kind: "sale", occurred_at: after }], NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(call(), [{ kind: "call" }], NOW)).toBeNull();
    expect(anuraLeadResultSuggestion(call(), [{ kind: "system", occurred_at: after }, { kind: "message", occurred_at: after }], NOW)?.status).toBe("no_responde");
    // Un resultado de ANTES de la llamada no la cubre.
    expect(anuraLeadResultSuggestion(call(), [{ kind: "call", occurred_at: "2026-12-01T19:50:00Z" }], NOW)?.status).toBe("no_responde");
  });
});

describe("applyResultSuggestion: preseleccionar sin pisar a la asesora", () => {
  const s1 = { token: "c1", status: "no_responde" };
  const empty = { current: "", auto: null, seen: new Set<string>() };

  it("con el formulario vacío, la sugerencia se preselecciona", () => {
    expect(applyResultSuggestion(empty, s1)).toEqual({ status: "no_responde", auto: s1, markSeen: "c1" });
  });

  it("si la asesora ya eligió otra cosa, no se toca", () => {
    expect(applyResultSuggestion({ ...empty, current: "casi_cierra" }, s1)).toEqual({ status: null, auto: null, markSeen: null });
  });

  it("cada llamada sugiere una vez: si la asesora la quitó, no vuelve", () => {
    expect(applyResultSuggestion({ current: "", auto: null, seen: new Set(["c1"]) }, s1).status).toBeNull();
    expect(applyResultSuggestion({ current: "no_responde", auto: s1, seen: new Set(["c1"]) }, s1).status).toBeNull();
  });

  it("empieza otra llamada o ya se registró: el chip que puso Kapta se quita; el que puso ella, no", () => {
    expect(applyResultSuggestion({ current: "no_responde", auto: s1, seen: new Set(["c1"]) }, null)).toEqual({ status: "", auto: null, markSeen: null });
    expect(applyResultSuggestion({ current: "volver_a_llamar", auto: s1, seen: new Set(["c1"]) }, null).status).toBeNull();
  });

  it("otra llamada sin contestar reemplaza la sugerencia anterior de Kapta", () => {
    const s2 = { token: "c2", status: "buzon" };
    expect(applyResultSuggestion({ current: "no_responde", auto: s1, seen: new Set(["c1"]) }, s2)).toEqual({ status: "buzon", auto: s2, markSeen: "c2" });
  });
});

describe("el cajón de Leads lo usa", () => {
  const drawer = readFileSync(join(process.cwd(), "components", "leads-drawer.tsx"), "utf8");

  it("sugiere con la última llamada del lead y nunca con una en curso; solo preselecciona", () => {
    expect(drawer).toContain("const s = callLive ? null : anuraLeadResultSuggestion(lastAnuraCall, calls, Date.now());");
    expect(drawer).toContain("<CallForm key={lead.id} leadId={lead.id} onRegistered={onRegistered} suggestion={callFormSuggestion} />");
    expect(drawer).toContain("Sugerido por la llamada con Anura:");
    // El resultado se guarda solo con «Guardar resultado»: la sugerencia no llama a registerCall.
    const effect = drawer.slice(drawer.indexOf("const next = applyResultSuggestion("), drawer.indexOf("const suggested = suggestion !== null"));
    expect(effect).not.toContain("registerCall");
    expect(effect).not.toContain("requestSubmit");
  });
});
