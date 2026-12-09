import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOrderRoutePlan } from "@/lib/order-route-plan";

const grupoGfDisponible = {
  known: true,
  eligible: true,
  reason: "Tarifa S/ 13.00 incluida IGV.",
  providerId: "provider-1",
  districtKey: "san miguel",
  agreementId: "agreement-1",
  tariffId: "tariff-1",
  tariffAmount: 13,
  currency: "PEN",
  sameDayCutoff: "11:30",
} as const;

describe("motor de rutas MOM Fase 3", () => {
  it("sugiere Aliclik primero para Provincia COD nueva", () => {
    const plan = buildOrderRoutePlan({
      operation: "provincia_cod",
      outputs: [],
      paymentState: "sin_pago",
      swayp: { known: true, covered: true, stockOk: true, city: "cusco" },
    });
    expect(plan.candidates.find((route) => route.recommended)?.key).toBe("aliclik");
    expect(plan.candidates.find((route) => route.key === "shalom")?.availability).toBe("warning");
    expect(plan.candidates.some((route) => route.key === "tanders")).toBe(false);
  });

  it("Tanders ya no se ofrece en ninguna operación; Aliclik sí entra a Lima (26-10-2026)", () => {
    for (const operation of ["lima", "provincia_cod", "agencia"] as const) {
      expect(
        buildOrderRoutePlan({ operation, outputs: [] }).candidates.some((route) => route.key === "tanders"),
        operation,
      ).toBe(false);
    }
    expect(
      buildOrderRoutePlan({ operation: "lima", outputs: [] }).candidates.some((route) => route.key === "aliclik"),
    ).toBe(true);
    expect(
      buildOrderRoutePlan({ operation: "agencia", outputs: [] }).candidates.some(
        (route) => route.key === "tanders",
      ),
    ).toBe(false);
  });

  it("muestra Grupo GF Courier para un pedido Lima elegible", () => {
    const plan = buildOrderRoutePlan({
      operation: "lima",
      outputs: [],
      grupoGfCourier: grupoGfDisponible,
      // 10:00 en Lima: todavía entra al corte de 11:30.
      now: new Date("2026-08-31T15:00:00Z"),
    });
    const grupoGf = plan.candidates.find((route) => route.key === "propio");
    expect(grupoGf).toMatchObject({
      label: "Grupo GF Courier",
      availability: "available",
      recommended: true,
    });
    expect(grupoGf?.timing).toContain("corte 11:30");
    expect(grupoGf?.reason).toContain("S/ 13.00");
  });

  it("explica por qué Grupo GF no es elegible y recomienda otra ruta", () => {
    const plan = buildOrderRoutePlan({
      operation: "lima",
      outputs: [],
      grupoGfCourier: {
        ...grupoGfDisponible,
        eligible: false,
        tariffAmount: null,
        reason: "Sin tarifa configurada para este distrito.",
      },
      now: new Date("2026-08-31T15:00:00Z"),
    });
    const grupoGf = plan.candidates.find((route) => route.key === "propio");
    expect(grupoGf?.availability).toBe("blocked");
    expect(grupoGf?.reason).toContain("Sin tarifa");
    // Antes sugería Axel antes del mediodía. Desde el 09-10-2026 Axel casi no
    // se usa (1 salida en 60 días en Lima) y la sugerencia pasó a Tanders; desde
    // el 26-10-2026 Tanders no crea guías y la sugerencia es Aliclik (AUTOECOM).
    expect(plan.candidates.find((route) => route.recommended)?.key).toBe("aliclik");
  });

  it("Axel y Urpi casi no se usan: van al final, plegados, y nunca se sugieren (09-10-2026)", () => {
    for (const now of ["2026-10-09T14:00:00Z", "2026-10-09T22:00:00Z"]) {
      const plan = buildOrderRoutePlan({
        operation: "lima",
        outputs: [],
        grupoGfCourier: { ...grupoGfDisponible, eligible: false, reason: "Sin tarifa." },
        now: new Date(now),
      });
      const keys = plan.candidates.map((route) => route.key);
      expect(keys.slice(-2)).toEqual(["axel", "urpi"]);
      expect(plan.candidates.filter((route) => route.rarelyUsed).map((route) => route.key)).toEqual(["axel", "urpi"]);
      expect(plan.candidates.find((route) => route.recommended)?.key).not.toMatch(/axel|urpi/);
    }
  });

  it("Grupo GF Courier no aparece fuera de Lima Metropolitana y Callao", () => {
    for (const operation of ["provincia_cod", "agencia"] as const) {
      const plan = buildOrderRoutePlan({
        operation,
        outputs: [],
        grupoGfCourier: grupoGfDisponible,
      });
      expect(plan.candidates.some((route) => route.key === "propio")).toBe(false);
    }
  });

  it("una salida propia histórica bloquea una segunda salida Grupo GF activa", () => {
    const plan = buildOrderRoutePlan({
      operation: "lima",
      outputs: [{ id: "legacy-1", courier: "propio", deliveryStatus: "pendiente" }],
      grupoGfCourier: grupoGfDisponible,
    });
    const grupoGf = plan.candidates.find((route) => route.key === "propio");
    expect(grupoGf?.availability).toBe("blocked");
    expect(grupoGf?.reason).toContain("salida activa");
  });

  it("Agencia no ofrece Aliclik: van Shalom u Olva", () => {
    // El drawer decide con esto si dibuja el panel de crear guía Aliclik. Si
    // esta regla se aflojara, volvería a aparecer un formulario para crear una
    // guía de una ruta que el pedido no puede tomar.
    const plan = buildOrderRoutePlan({ operation: "agencia", outputs: [] });
    expect(plan.candidates.some((route) => route.action === "aliclik")).toBe(false);
    expect(plan.candidates.map((route) => route.key)).toEqual(["shalom", "olva"]);
  });

  it("Provincia COD y cobertura desconocida sí lo ofrecen", () => {
    // Sin geografía no se puede afirmar que sea Agencia; cerrarle Aliclik a un
    // pedido «desconocida» lo dejaría sin ninguna ruta interprovincial.
    for (const operation of ["provincia_cod", "desconocida"] as const) {
      const plan = buildOrderRoutePlan({ operation, outputs: [] });
      expect(plan.candidates.some((route) => route.action === "aliclik")).toBe(true);
    }
  });

  it("prioriza Swayp después de una salida Aliclik fallida si hay stock", () => {
    const plan = buildOrderRoutePlan({
      operation: "provincia_cod",
      outputs: [{ id: "a1", courier: "aliclik", deliveryStatus: "anulado" }],
      swayp: { known: true, covered: true, stockOk: true, city: "trujillo" },
    });
    const swayp = plan.candidates.find((route) => route.key === "swayp");
    expect(swayp?.recommended).toBe(true);
    expect(swayp?.relatedShipmentId).toBe("a1");
  });

  it("considera fallida una Aliclik pendiente cuando ya reporta intentos", () => {
    const plan = buildOrderRoutePlan({
      operation: "provincia_cod",
      outputs: [{ id: "a2", courier: "aliclik", deliveryStatus: "pendiente", attempts: 1 }],
      swayp: { known: true, covered: true, stockOk: true, city: "huancayo" },
    });
    expect(plan.candidates.find((route) => route.key === "swayp")?.recommended).toBe(true);
  });

  it("bloquea agencia hasta validar el adelanto", () => {
    const blocked = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [],
      paymentState: "adelanto_cargado",
    });
    expect(blocked.candidates.every((route) => route.availability === "warning")).toBe(true);

    const ready = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [],
      paymentState: "adelanto_validado",
    });
    expect(ready.candidates.find((route) => route.key === "shalom")?.availability).toBe("available");
  });

  it("bloquea repetir Swayp en Lima y permite repetir Axel", () => {
    const outputs = [
      { id: "s1", courier: "fenix", deliveryStatus: "anulado" },
      { id: "a1", courier: "axel", deliveryStatus: "anulado" },
    ];
    const plan = buildOrderRoutePlan({ operation: "lima", outputs });
    expect(plan.candidates.find((route) => route.key === "swayp")?.availability).toBe("blocked");
    expect(plan.candidates.find((route) => route.key === "axel")?.availability).not.toBe("blocked");
  });

  it("bloquea todas las rutas al llegar a cinco salidas", () => {
    const outputs = Array.from({ length: 5 }, (_, index) => ({
      id: String(index),
      courier: "axel",
      deliveryStatus: "anulado",
    }));
    const plan = buildOrderRoutePlan({ operation: "lima", outputs });
    expect(plan.candidates.every((route) => route.availability === "blocked")).toBe(true);
    expect(plan.warnings.join(" ")).toContain("límite máximo");
  });
});

describe("una salida viva bloquea repetir ese mismo courier", () => {
  // La regla ya vivía en el sistema, pero solo en el último paso: el modal de
  // Shalom contesta "el pedido ya tiene una guía activa: …, anúlala antes de
  // crear otra". Hasta ahí, la mesa seguía enseñando "Abrir Shalom" y encima con
  // el sello de Sugerido, así que el camino recomendado terminaba en un rechazo.
  it("Shalom con guía pendiente deja de ofrecerse, y no como sugerido", () => {
    const plan = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [{ id: "g1", courier: "shalom", deliveryStatus: "pendiente" }],
    });
    const shalom = plan.candidates.find((route) => route.key === "shalom");
    expect(shalom?.availability).toBe("blocked");
    expect(shalom?.recommended).toBe(false);
    expect(shalom?.reason).toContain("ya tiene una salida activa");
  });

  // La mesa de ruta debe enseñar el CÓDIGO de la guía que bloquea, para ubicarla
  // sin ir a otra pestaña. Se toma la última guía activa con código.
  it("expone el código de la guía activa que bloquea el courier", () => {
    const plan = buildOrderRoutePlan({
      operation: "provincia_cod",
      outputs: [
        { id: "g1", courier: "aliclik", deliveryStatus: "en_ruta", guideCode: "AUR5X040110019435" },
      ],
    });
    const aliclik = plan.candidates.find((route) => route.key === "aliclik");
    expect(aliclik?.availability).toBe("blocked");
    expect(aliclik?.blockingOutput?.guideCode).toBe("AUR5X040110019435");
  });

  it("no inventa código cuando la guía activa no tiene uno", () => {
    const plan = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [{ id: "g1", courier: "shalom", deliveryStatus: "pendiente" }],
    });
    const shalom = plan.candidates.find((route) => route.key === "shalom");
    expect(shalom?.availability).toBe("blocked");
    // La salida se nombra igual —hay una y bloquea—, pero sin número inventado.
    expect(shalom?.blockingOutput?.guideCode ?? null).toBeNull();
  });

  it("entre varias activas prefiere la última que TENGA número", () => {
    // Una salida sin código no sirve para ir a buscarla al panel del courier,
    // que es exactamente para lo que se enseña.
    const plan = buildOrderRoutePlan({
      operation: "provincia_cod",
      outputs: [
        { id: "g1", courier: "aliclik", deliveryStatus: "en_ruta", guideCode: "AUR5X001" },
        { id: "g2", courier: "aliclik", deliveryStatus: "en_ruta", guideCode: null },
      ],
    });
    expect(
      plan.candidates.find((route) => route.key === "aliclik")?.blockingOutput?.guideCode,
    ).toBe("AUR5X001");
  });

  // Lo importante del caso: mira ACTIVA, no "ya se usó alguna vez". Bloquear por
  // haberlo usado condenaría el pedido a no volver a salir nunca por Shalom
  // después de anular una guía — que es justo lo que manda hacer el modal.
  it("anulada o entregada NO bloquean: el pedido puede volver a salir", () => {
    for (const deliveryStatus of ["anulado", "entregado"]) {
      const plan = buildOrderRoutePlan({
        operation: "agencia",
        outputs: [{ id: "g1", courier: "shalom", deliveryStatus }],
      });
      expect(plan.candidates.find((route) => route.key === "shalom")?.availability).not.toBe(
        "blocked",
      );
    }
  });

  it("una salida devuelta tampoco bloquea, aunque su estado siga vivo", () => {
    const plan = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [
        { id: "g1", courier: "shalom", deliveryStatus: "pendiente", custodyState: "devuelto" },
      ],
    });
    expect(plan.candidates.find((route) => route.key === "shalom")?.availability).not.toBe(
      "blocked",
    );
  });

  it("nombra la salida que bloquea, no solo dice que existe", () => {
    // «No disponible» a secas obliga a bajar hasta «Salidas y guías» para saber
    // de cuál se habla, y en el panel de Shalom hay que buscarla por su número.
    const plan = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [
        {
          id: "g1",
          courier: "shalom",
          deliveryStatus: "pendiente",
          guideCode: "90484166",
          shortCode: "MCMH",
          pickupState: "pendiente_de_envio",
        },
      ],
    });
    expect(plan.candidates.find((route) => route.key === "shalom")?.blockingOutput).toEqual({
      id: "g1",
      guideCode: "90484166",
      shortCode: "MCMH",
      deliveryStatus: "pendiente",
      pickupState: "pendiente_de_envio",
      custodyState: null,
      courier: "shalom",
      swaypState: null,
      reportedStatus: null,
      active: true,
    });
  });

  it("una guía que vuelve no se manda a anular: dice que está en devolución (#KP132318)", () => {
    // Swayp marcó DEVOLUCIÓN; el barrido la guarda como en_ruta + custodia retorno.
    const plan = buildOrderRoutePlan({
      operation: "lima",
      outputs: [
        {
          id: "g1",
          courier: "fenix",
          deliveryStatus: "en_ruta",
          custodyState: "retorno",
          swaypState: 8,
          guideCode: "50000142099",
        },
      ],
    });
    const swayp = plan.candidates.find((route) => route.key === "swayp");
    expect(swayp?.availability).toBe("blocked");
    expect(swayp?.reason).toMatch(/no entregó: su guía está en devolución/);
    expect(swayp?.reason).not.toMatch(/Anúlala/);
    expect(swayp?.blockingOutput?.custodyState).toBe("retorno");
  });

  it("una ruta libre no arrastra la identidad de otra", () => {
    // La tarjeta usa `blockingOutput` para decidir si pinta la ficha: si Olva
    // heredara la de Shalom, diría que ya tiene una salida que no es suya.
    const plan = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [{ id: "g1", courier: "shalom", deliveryStatus: "pendiente", guideCode: "9048" }],
    });
    expect(plan.candidates.find((route) => route.key === "olva")?.blockingOutput ?? null).toBeNull();
  });

  it("un bloqueo por tope de salidas no finge una salida que bloquea", () => {
    // Ahí no hay una guía concreta que anular: el límite es del pedido entero.
    const outputs = Array.from({ length: 5 }, (_, index) => ({
      id: String(index),
      courier: "axel",
      deliveryStatus: "anulado",
    }));
    const plan = buildOrderRoutePlan({ operation: "lima", outputs });
    expect(plan.candidates.every((route) => !route.blockingOutput)).toBe(true);
  });

  it("bloquea el courier ocupado sin arrastrar a los demás", () => {
    const plan = buildOrderRoutePlan({
      operation: "agencia",
      outputs: [{ id: "g1", courier: "shalom", deliveryStatus: "pendiente" }],
    });
    expect(plan.candidates.find((route) => route.key === "olva")?.availability).not.toBe("blocked");
  });
});

describe("el aviso de la mesa distingue la salida que estorba de la que se rellena", () => {
  // POR QUÉ. Una salida «por definir» no impide nada: crear la guía del courier
  // la RELLENA en vez de abrir otra. El aviso decía «una salida adicional exige
  // motivo y seguimiento independiente» sobre ella — describía el mundo anterior
  // al relleno y frenaba justo en el caso que ya no tiene problema. Pasó en
  // #KP128892: había que preguntar si crear en Tanders duplicaba la salida.

  const porDefinir = (over: Record<string, unknown> = {}) => ({
    id: "s1",
    courier: "por_definir",
    createdVia: "mom_manual_route",
    deliveryStatus: "pendiente",
    custodyState: "empresa",
    custodyTransferredAt: null,
    outputCode: "KP128892-S01",
    outputNumber: 1,
    ...over,
  });

  const avisos = (outputs: Parameters<typeof buildOrderRoutePlan>[0]["outputs"]) =>
    buildOrderRoutePlan({ operation: "lima", outputs }).warnings.join(" ");

  it("una salida por definir NO advierte de salida adicional", () => {
    const texto = avisos([porDefinir()]);
    expect(texto).not.toContain("salida adicional");
    expect(texto).toContain("KP128892-S01");
    expect(texto).toContain("sin abrir otra");
  });

  it("una guía de courier viva SÍ sigue advirtiendo", () => {
    // El aviso no desaparece: sigue siendo verdad cuando hay un paquete en la
    // calle, que es para lo que se escribió.
    const texto = avisos([{ id: "g1", courier: "tanders", deliveryStatus: "en_ruta" }]);
    expect(texto).toContain("salida adicional exige motivo");
  });

  it("con las dos, cuenta solo la que estorba", () => {
    // Decir «2 salidas siguen activas» mezclaría una caja en la calle con una
    // caja en el almacén esperando courier. Solo una de las dos exige motivo.
    const texto = avisos([porDefinir(), { id: "g1", courier: "tanders", deliveryStatus: "en_ruta" }]);
    expect(texto).toContain("1 salida sigue activa");
    expect(texto).toContain("KP128892-S01");
  });

  it("si la caja ya salió con el motorizado, vuelve a advertir", () => {
    // Ahí sí se creará una salida nueva: hay un paquete en la calle y rellenar
    // su fila lo borraría del seguimiento.
    for (const salida of [
      porDefinir({ custodyTransferredAt: "2026-08-18T10:00:00Z" }),
      porDefinir({ custodyState: "motorizado" }),
    ]) {
      const texto = avisos([salida]);
      expect(texto).toContain("salida adicional exige motivo");
      expect(texto).not.toContain("sin abrir otra");
    }
  });

  it("nombra la salida de consecutivo más alto, que es la que se rellena", () => {
    // Misma regla que `pickFillableRouteOutput`: es la última creada, o sea la
    // caja que el almacén tiene delante. Nombrar otra mandaría a rotular mal.
    const texto = avisos([
      porDefinir({ id: "a", outputCode: "KP128892-S01", outputNumber: 1 }),
      porDefinir({ id: "b", outputCode: "KP128892-S03", outputNumber: 3 }),
      porDefinir({ id: "c", outputCode: "KP128892-S02", outputNumber: 2 }),
    ]);
    expect(texto).toContain("3 salidas por definir");
    expect(texto).toContain("KP128892-S03");
  });

  it("sin código de salida el aviso sigue siendo legible", () => {
    expect(avisos([porDefinir({ outputCode: null })])).toContain("La salida está por definir");
  });

  it("una salida sin `createdVia` no se da por rellenable", () => {
    // Es el caso de las guías que emite el courier del otro lado: escribirles
    // encima dejaría su guía viva allá y otra distinta acá. Ante la duda, avisa.
    const texto = avisos([porDefinir({ createdVia: null })]);
    expect(texto).toContain("salida adicional exige motivo");
  });

  it("el Master pasa de verdad los cuatro campos que deciden el aviso", () => {
    // Las pruebas de arriba llaman a `buildOrderRoutePlan` directamente, así que
    // no verían que el ÚNICO llamador real dejara de mandar `createdVia`. Y no
    // rompería nada visible: los campos son opcionales, la salida dejaría de
    // parecer rellenable y el aviso volvería a advertir de una salida adicional
    // que no se va a crear — el bug que esto arregla, reaparecido en silencio.
    const source = readFileSync(resolve(process.cwd(), "lib/orders-master-access.ts"), "utf8");
    const start = source.indexOf("routePlan: buildOrderRoutePlan({");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = source.slice(start, source.indexOf("})),", start));
    for (const field of ["createdVia", "custodyTransferredAt", "outputCode", "outputNumber"]) {
      expect(block, field).toContain(`${field}:`);
    }
  });
});

// Una guía Swayp en devolución (08-10-2026, MOM §11.8). En provincia, la mesa
// manda al «Reenviar por Swayp» de Envíos; en Lima, Swayp no se repite.
describe("Swayp en devolución en la mesa de ruta", () => {
  const enDevolucion = {
    id: "s1",
    courier: "fenix",
    deliveryStatus: "en_ruta",
    swaypState: 8,
    custodyState: "retorno",
    guideCode: "50000137273",
  };
  const swaypDe = (operation: "provincia_cod" | "lima") =>
    buildOrderRoutePlan({
      operation,
      outputs: [enDevolucion],
      paymentState: "sin_pago",
      swayp: { known: true, covered: true, stockOk: true, city: "arequipa" },
    }).candidates.find((route) => route.key === "swayp");

  it("en provincia sigue bloqueada aquí, pero dice dónde se reenvía", () => {
    const swayp = swaypDe("provincia_cod");
    expect(swayp?.availability).toBe("blocked");
    expect(swayp?.reason).toContain("usa «Reenviar por Swayp» en la ficha de esa guía en Envíos");
    expect(swayp?.reason).not.toContain("no se crea otra");
  });

  it("en Lima no se crea otra con Swayp", () => {
    const swayp = swaypDe("lima");
    expect(swayp?.availability).toBe("blocked");
    expect(swayp?.reason).toContain("Mientras esa guía siga abierta no se crea otra con");
  });
});

describe("GF Courier por API en la mesa de ruta (MOM §29.17, owner 15-11-2026)", () => {
  // «Ojo que GF Courier no ha quedado dentro de la mesa de ruta. Diría que
  // debería estar ahí, junto a todas las opciones logísticas.»
  const gfOn = { enabled: true, blockedReason: null } as const;
  const lima = (extra: Partial<Parameters<typeof buildOrderRoutePlan>[0]> = {}) =>
    buildOrderRoutePlan({
      operation: "lima",
      outputs: [],
      grupoGfCourier: grupoGfDisponible,
      now: new Date("2026-08-31T15:00:00Z"),
      ...extra,
    });
  const gfGuide = (deliveryStatus: string, extra: Record<string, unknown> = {}) => ({
    id: `gf-${deliveryStatus}`,
    courier: "gf_courier",
    deliveryStatus,
    guideCode: "GF26AF62464D9F42F7",
    createdVia: "gf_courier_api",
    ...extra,
  });

  it("con la API encendida va primero y sugerida, y Grupo GF deja de ofrecerse", () => {
    const plan = lima({ gfCourier: gfOn });
    expect(plan.candidates[0]).toMatchObject({
      key: "gf_courier",
      label: "GF Courier",
      action: "gf_courier",
      recommended: true,
      availability: "available",
    });
    expect(plan.candidates.some((route) => route.key === "propio")).toBe(false);
    expect(plan.candidates.find((route) => route.key === "aliclik")?.recommended).toBe(false);
  });

  it("sin la API, la mesa sigue igual: Grupo GF sugerido y sin GF Courier", () => {
    const plan = lima({ gfCourier: { enabled: false } });
    expect(plan.candidates.find((route) => route.recommended)?.key).toBe("propio");
    expect(plan.candidates.some((route) => route.key === "gf_courier")).toBe(false);
    expect(lima().candidates.some((route) => route.key === "gf_courier")).toBe(false);
  });

  it("encendida pero sin token: bloqueada con el motivo y la sugerencia pasa a Aliclik", () => {
    const plan = lima({ gfCourier: { enabled: true, blockedReason: "La tienda no tiene token de GF Courier." } });
    const gf = plan.candidates.find((route) => route.key === "gf_courier");
    expect(gf).toMatchObject({ availability: "blocked", recommended: false, reason: "La tienda no tiene token de GF Courier." });
    expect(plan.candidates.find((route) => route.recommended)?.key).toBe("aliclik");
  });

  // #KP211317 (owner, 09-12-2026): Ancón no está en el contrato de la tienda en GF.
  it("distrito fuera de la cobertura de GF de la tienda: bloqueada con el motivo y la sugerencia pasa a Aliclik", () => {
    const reason = "GF Courier no cubre Ancón en el contrato de esta tienda. Usa otra salida o pide a GF que agregue el distrito.";
    const plan = lima({ gfCourier: { enabled: true, blockedReason: reason } });
    expect(plan.candidates.find((route) => route.key === "gf_courier")).toMatchObject({ availability: "blocked", recommended: false, reason });
    expect(plan.candidates.find((route) => route.recommended)?.key).toBe("aliclik");
  });

  it("una guía GF viva bloquea crear otra y la nombra, para poder anularla", () => {
    const gf = lima({ gfCourier: gfOn, outputs: [gfGuide("pendiente", { quotedCost: 13.5 })] }).candidates.find(
      (route) => route.key === "gf_courier",
    );
    expect(gf?.availability).toBe("blocked");
    expect(gf?.recommended).toBe(false);
    expect(gf?.blockingOutput).toMatchObject({ guideCode: "GF26AF62464D9F42F7", courier: "gf_courier", quotedCost: 13.5 });
    expect(gf?.reason).toContain("GF solo la anula antes de prepararla");
  });

  it("con la guía anterior cerrada se crea otra, sin el tope de cinco salidas", () => {
    // «GF Courier es la única opción de Lima a la que puedo crearle guías
    // ilimitadas. Obviamente sería una guía por día.»
    const outputs = [
      ...Array.from({ length: 4 }, (_, index) => ({ id: `axel-${index}`, courier: "axel", deliveryStatus: "anulado" })),
      gfGuide("anulado"),
      gfGuide("entregado", { id: "gf-2" }),
    ];
    const plan = lima({ gfCourier: gfOn, outputs });
    const gf = plan.candidates.find((route) => route.key === "gf_courier");
    expect(gf).toMatchObject({ availability: "available", recommended: true });
    expect(plan.candidates.find((route) => route.key === "aliclik")?.availability).toBe("blocked");
    expect(plan.warnings.join(" ")).toContain("solo GF Courier admite otra");
  });

  it("con una salida activa de otro courier la tarjeta de GF sale bloqueada y la nombra (owner, 23-11-2026, #KP207468)", () => {
    const outputs = [gfGuide("anulado"), { id: "a1", courier: "aliclik", deliveryStatus: "en_ruta", guideCode: "AUR5XFICTICIO" }];
    const gf = lima({ gfCourier: gfOn, outputs }).candidates.find((route) => route.key === "gf_courier");
    expect(gf).toMatchObject({ availability: "blocked", recommended: false });
    expect(gf?.reason).toBe("Aliclik ya tiene una salida activa en este pedido (guía AUR5XFICTICIO): no se crea la guía de GF Courier. Anúlala o ciérrala primero.");
    expect(gf?.blockingOutput).toBeUndefined();
    // Cerrada (entregada o devuelta), GF vuelve a estar disponible.
    const closed = lima({ gfCourier: gfOn, outputs: [{ id: "a1", courier: "aliclik", deliveryStatus: "en_ruta", custodyState: "devuelto" }] });
    expect(closed.candidates.find((route) => route.key === "gf_courier")?.availability).toBe("available");
  });

  it("#AUR900765: la guía GF con «no contesta» y la caja de Grupo GF reprogramada al 14-11 ya no son activas (owner, 24-11-2026)", () => {
    const outputs = [
      { id: "p1", courier: "propio", deliveryStatus: "pendiente", custodyState: "courier", guideCode: "MOM-AUR-PROPIO", outputCode: "AUR900765-S01",
        createdVia: "grupo_gf_courier", custodyTransferredAt: "2026-11-14T16:07:59Z", nextFollowupAt: "2026-11-14T17:00:00Z" },
      gfGuide("pendiente", { id: "g2", custodyState: "courier", reportedStatus: "INCIDENT:NO_ANSWER", custodyTransferredAt: "2026-11-17T17:32:03Z",
        lastCourierChangeAt: "2026-11-17T21:36:57Z" }),
    ];
    const plan = lima({ gfCourier: gfOn, outputs });
    expect(plan.activeOutputCount).toBe(0);
    expect(plan.warnings.join(" ")).not.toContain("activa");
    // Aliclik ya no la anula: no está activa.
    expect(plan.candidates.find((route) => route.key === "aliclik")?.reason ?? "").not.toContain("anula la guía de GF");
    // Repetir GF o Grupo GF sigue con su regla, pero la mesa no las llama «activas».
    const gf = plan.candidates.find((route) => route.key === "gf_courier");
    expect(gf?.blockingOutput?.active).toBe(false);
  });

  it("Grupo GF reaparece solo para nombrar una salida propia que sigue viva", () => {
    const plan = lima({ gfCourier: gfOn, outputs: [{ id: "p1", courier: "propio", deliveryStatus: "en_ruta", guideCode: "KP1-S01" }] });
    const propio = plan.candidates.find((route) => route.key === "propio");
    expect(propio?.availability).toBe("blocked");
    expect(propio?.blockingOutput?.id).toBe("p1");
    expect(plan.candidates[0]?.key).toBe("gf_courier");
  });

  it("una guía GF viva se nombra también si la tienda apagó la API o el pedido no es de Lima", () => {
    const off = lima({ gfCourier: { enabled: false }, outputs: [gfGuide("en_ruta")] });
    expect(off.candidates.find((route) => route.key === "gf_courier")?.blockingOutput?.guideCode).toBe("GF26AF62464D9F42F7");
    const provincia = buildOrderRoutePlan({ operation: "provincia_cod", outputs: [gfGuide("pendiente")] });
    expect(provincia.candidates.find((route) => route.key === "gf_courier")?.availability).toBe("blocked");
    expect(buildOrderRoutePlan({ operation: "provincia_cod", outputs: [] }).candidates.some((route) => route.key === "gf_courier")).toBe(false);
  });

  it("la tarjeta crea y anula en la mesa; el panel suelto ya no existe", () => {
    const desk = readFileSync(resolve(__dirname, "../components/order-route-desk.tsx"), "utf8");
    expect(desk).toContain('gf_courier: "Crear guía en GF Courier"');
    expect(desk).toContain("Anular guía");
    expect(desk).toContain("Confirmar anulación");
    const drawer = readFileSync(resolve(__dirname, "../components/order-drawer.tsx"), "utf8");
    expect(drawer).toContain("createGfCourierGuide(orderId)");
    expect(drawer).toContain("cancelGfCourierGuide(orderId, reason)");
    expect(drawer).not.toContain("GfCourierGuidePanel");
    expect(drawer).not.toContain('data-drawer-section="gf-courier"');
    const access = readFileSync(resolve(__dirname, "../lib/orders-master-access.ts"), "utf8");
    expect(access).toContain("gfCourier,");
    expect(access).toContain("quotedCost: guide.quoted_delivery_cost ?? null");
  });
});

describe("la tarjeta de Aliclik con una guía GF viva (owner, 15-11-2026)", () => {
  const gfLive = (deliveryStatus: string) => ({ id: "gf", courier: "gf_courier", deliveryStatus, guideCode: "GF26AF62464D9F42F7" });
  const aliclikOf = (deliveryStatus: string) =>
    buildOrderRoutePlan({ operation: "lima", outputs: [gfLive(deliveryStatus)], gfCourier: { enabled: true } }).candidates.find(
      (route) => route.key === "aliclik",
    );

  it("sin asignar: avisa que al crearla Kapta anula la de GF", () => {
    expect(aliclikOf("pendiente")).toMatchObject({ availability: "available" });
    expect(aliclikOf("pendiente")?.reason).toContain("Kapta anula la guía de GF Courier GF26AF62464D9F42F7");
  });

  it("asignada a motorizado: Aliclik bloqueada", () => {
    expect(aliclikOf("en_ruta")).toMatchObject({ availability: "blocked", recommended: false });
    expect(aliclikOf("en_ruta")?.reason).toContain("ya asignó el pedido a un motorizado");
  });
});
