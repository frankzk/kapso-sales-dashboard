import { describe, expect, it } from "vitest";
import { buildShalomOrderPayload } from "@/lib/shalom/draft";
import {
  RENEW_CLAIM_MS,
  freshPickupCode,
  isShalomRateLimit,
  isYesterdayKeyRejection,
  keyIsFromYesterday,
  renewBlocker,
  renewCancelNote,
  renewClaimActive,
  renewalDraftInput,
  renewedGuidePatch,
  type RenewGuideRow,
} from "@/lib/shalom/renew";

const NOW = Date.parse("2026-12-01T14:00:00Z"); // 01/12 09:00 de Lima

function guide(over: Partial<RenewGuideRow> = {}): RenewGuideRow {
  return {
    id: "s1",
    store_id: "st",
    order_id: "o1",
    order_name: "#KP1",
    courier: "shalom",
    guide_code: "106067544",
    created_at: "2026-11-30T20:00:00Z",
    created_via: "shalom_pro_api",
    delivery_status: "pendiente",
    pickup_state: "pendiente_de_envio",
    customer_name: "Ana María Pérez Gómez",
    customer_phone: "51987654321",
    agency_branch: "Arequipa Centro",
    shalom_codigo: "AB12",
    shalom_serie: "S1",
    shalom_ose_id: 77,
    shalom_raw: { guia: "106067544" },
    ...over,
  };
}

const CREATED = { destiny_terminal_id: 120, product_id: 1096, quantity: 1, payer: "sender", declaracion_jurada: "ropa", aereo: true };
const DRAFT = { document_type: "DNI", document: "45678912" };

describe("renewBlocker", () => {
  it("deja renovar una guía por API pendiente de envío y reciente", () => {
    expect(renewBlocker(guide(), NOW)).toBeNull();
  });

  it("no renueva una caja que ya se dejó en agencia", () => {
    expect(renewBlocker(guide({ pickup_state: "registrado_en_agencia" }), NOW)).toMatch(/no venció/);
    expect(renewBlocker(guide({ delivery_status: "entregado" }), NOW)).toMatch(/no venció/);
  });

  it("no renueva guías de pro.shalom.pe ni de otro courier", () => {
    expect(renewBlocker(guide({ created_via: "shalom_pro_manual" }), NOW)).toMatch(/pro\.shalom\.pe/);
    expect(renewBlocker(guide({ courier: "olva" }), NOW)).toMatch(/Shalom/);
  });

  it("no vuelve a ofrecer una guía ya renovada hoy", () => {
    // #KP209149: renovada a las 08:07 y otra vez a las 08:41.
    expect(renewBlocker(guide({ shalom_raw: { renewed_at: "2026-12-01T13:07:00Z" } }), NOW)).toMatch(/Ya se renovó hoy/);
    // Renovada ayer y vencida otra vez: se puede renovar.
    expect(renewBlocker(guide({ shalom_raw: { renewed_at: "2026-11-30T15:00:00Z" } }), NOW)).toBeNull();
  });

  it("no ofrece una guía creada hoy: su registro sigue vigente", () => {
    expect(renewBlocker(guide({ created_at: "2026-12-01T12:30:00Z" }), NOW)).toMatch(/Se creó hoy/);
  });

  it("no ofrece guías de más de una semana", () => {
    expect(renewBlocker(guide({ created_at: "2026-11-20T00:00:00Z" }), NOW)).toMatch(/7 días/);
  });
});

describe("renewClaimActive", () => {
  it("bloquea mientras la marca es reciente y la suelta al vencer", () => {
    expect(renewClaimActive({ renewing_at: new Date(NOW - 60_000).toISOString() }, NOW)).toBe(true);
    expect(renewClaimActive({ renewing_at: new Date(NOW - RENEW_CLAIM_MS - 1).toISOString() }, NOW)).toBe(false);
    expect(renewClaimActive(null, NOW)).toBe(false);
  });
});

describe("renewalDraftInput", () => {
  it("rehace el payload original con la misma clave", () => {
    const res = renewalDraftInput({ guide: guide(), created: CREATED, draft: DRAFT, originTerminalId: 5, pickupCode: "2749" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const built = buildShalomOrderPayload(res.input);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.payload).toMatchObject({
      origin_terminal_id: 5,
      destiny_terminal_id: 120,
      product_id: 1096,
      quantity: 1,
      payer: "sender",
      declaracion_jurada: "ropa",
      aereo: true,
      pickup_code: "2749",
      receiver: { document_type: "DNI", document: "45678912", name: "Ana María", last_name: "Pérez", sur_name: "Gómez", phone: 987654321 },
    });
  });

  it("renueva con «Ropa» una guía hecha con «Artículos de uso personal», que Shalom eliminó el 04-12-2026", () => {
    const res = renewalDraftInput({ guide: guide(), created: { ...CREATED, declaracion_jurada: "art" }, draft: DRAFT, originTerminalId: 5, pickupCode: "2749" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.input.declaracionJurada).toBeUndefined();
    const built = buildShalomOrderPayload(res.input);
    expect(built.ok && built.payload.declaracion_jurada).toBe("ropa");
  });

  it("conserva una declaración que Shalom sigue aceptando", () => {
    const res = renewalDraftInput({ guide: guide(), created: { ...CREATED, declaracion_jurada: "cosmeticos" }, draft: DRAFT, originTerminalId: 5, pickupCode: "2749" });
    expect(res.ok && res.input.declaracionJurada).toBe("cosmeticos");
  });

  it("mantiene la vía terrestre si la original no voló", () => {
    const res = renewalDraftInput({ guide: guide(), created: { ...CREATED, aereo: false }, draft: DRAFT, originTerminalId: 5, pickupCode: "2749" });
    expect(res.ok && res.input.aereo).toBe(false);
  });

  it("se niega sin los datos de la guía original, el documento o la clave", () => {
    expect(renewalDraftInput({ guide: guide(), created: null, draft: DRAFT, originTerminalId: 5, pickupCode: "2749" }).ok).toBe(false);
    expect(renewalDraftInput({ guide: guide(), created: { ...CREATED, product_id: null }, draft: DRAFT, originTerminalId: 5, pickupCode: "2749" }).ok).toBe(false);
    expect(renewalDraftInput({ guide: guide(), created: CREATED, draft: null, originTerminalId: 5, pickupCode: "2749" }).ok).toBe(false);
    expect(renewalDraftInput({ guide: guide(), created: CREATED, draft: DRAFT, originTerminalId: 5, pickupCode: null }).ok).toBe(false);
  });
});

describe("renewedGuidePatch", () => {
  it("cambia número y código en la misma salida y reinicia el rastreo", () => {
    const patch = renewedGuidePatch(guide(), { guia: "107000001", codigo: "ZZ99", serie: "S2", ose_id: 88 }, "2026-12-01T02:00:00.000Z", "u1");
    expect(patch).toMatchObject({
      guide_code: "107000001",
      shalom_codigo: "ZZ99",
      shalom_serie: "S2",
      shalom_ose_id: 88,
      shalom_not_found_count: 0,
      shalom_not_found_since: null,
      last_report_at: null,
    });
    expect((patch.shalom_raw as { renewed_from: unknown[] }).renewed_from).toEqual([
      { guia: "106067544", codigo: "AB12", at: "2026-12-01T02:00:00.000Z" },
    ]);
    // No toca la preparación ni la custodia: la caja ya estaba lista.
    expect(patch).not.toHaveProperty("preparation_state");
    expect(patch).not.toHaveProperty("custody_state");
    expect(patch).not.toHaveProperty("renewing_at");
  });

  it("acumula la historia si se renueva dos veces", () => {
    const first = renewedGuidePatch(guide(), { guia: "2" }, "t1", "u");
    const second = renewedGuidePatch(
      guide({ guide_code: "2", shalom_codigo: null, shalom_raw: first.shalom_raw as Record<string, unknown> }),
      { guia: "3" },
      "t2",
      "u",
    );
    expect((second.shalom_raw as { renewed_from: { guia: string }[] }).renewed_from.map((r) => r.guia)).toEqual(["106067544", "2"]);
  });
});

it("la nota dice qué guía reemplaza y pide reimprimir", () => {
  expect(renewCancelNote("1", "AB", "2")).toMatch(/1 \(código AB\).*guía 2.*reimprime/);
});

describe("la clave de ayer", () => {
  // 01-12-2026 08:00 de Lima.
  const now = Date.parse("2026-12-01T13:00:00Z");

  it("reconoce una guía creada ayer en hora de Lima", () => {
    expect(keyIsFromYesterday("2026-11-30T23:48:00Z", now)).toBe(true); // 30/11 18:48 Lima
    expect(keyIsFromYesterday("2026-12-01T03:00:00Z", now)).toBe(true); // 30/11 22:00 Lima
  });

  it("la de anteayer o de hoy no es de ayer", () => {
    expect(keyIsFromYesterday("2026-11-29T23:53:00Z", now)).toBe(false); // 29/11 18:53 Lima
    expect(keyIsFromYesterday("2026-12-01T12:00:00Z", now)).toBe(false);
    expect(keyIsFromYesterday(null, now)).toBe(false);
  });

  it("reconoce el rechazo de Shalom", () => {
    expect(
      isYesterdayKeyRejection(
        "Shalom rechazó la solicitud (422): Shalom Pro: No puede usar la clave del día anterior. Puede reutilizar claves de días anteriores, excepto la de ayer.",
      ),
    ).toBe(true);
    expect(isYesterdayKeyRejection("El teléfono no es válido")).toBe(false);
  });

  it("genera una clave distinta de la anterior", () => {
    const seq = ["2749", "2749", "3816"];
    expect(freshPickupCode("2749", () => seq.shift() as string)).toBe("3816");
  });
});

describe("isShalomRateLimit", () => {
  it("el 503 de límite se puede reintentar; un 422 no", () => {
    expect(isShalomRateLimit(503, "Shalom está limitando las solicitudes en este momento")).toBe(true);
    expect(isShalomRateLimit(429, "")).toBe(true);
    expect(isShalomRateLimit(422, "No puede usar la clave del día anterior")).toBe(false);
  });
});
