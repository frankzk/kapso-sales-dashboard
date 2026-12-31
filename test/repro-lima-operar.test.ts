// La guía generada desde «Operar» cuenta como gestión de Repro Lima y la ficha
// pasa al siguiente pedido del tablero (owner, 20-12-2026: «que cuente la
// gestión y pase a siguiente pedido si genero la guía desde operar»; MOM §9.5,
// migración 0388).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { operarGuideCourier, operarHandoffText, REPRO_OPERAR_CHANNEL, REPRO_OPERAR_NOTE } from "@/lib/repro-lima-operar";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("el courier del acuerdo de cada salida de la Mesa de ruta", () => {
  it("Swayp es fenix y Grupo GF es propio; los demás, el suyo", () => {
    expect(operarGuideCourier("swayp")).toBe("fenix");
    expect(operarGuideCourier("grupo_gf")).toBe("propio");
    expect(operarGuideCourier("gf_courier")).toBe("gf_courier");
    expect(operarGuideCourier("aliclik")).toBe("aliclik");
    expect(operarGuideCourier("tanders")).toBe("tanders");
    expect(operarGuideCourier("urpi")).toBe("urpi");
    expect(operarGuideCourier("axel")).toBe("axel");
  });

  it("Shalom y Olva no son couriers de Repro Lima: no anotan gestión", () => {
    expect(operarGuideCourier("shalom")).toBeNull();
    expect(operarGuideCourier("olva")).toBeNull();
    expect(operarGuideCourier(null)).toBeNull();
    expect(operarGuideCourier("otro")).toBeNull();
  });

  it("el aviso del siguiente pedido dice qué pasó con la gestión", () => {
    expect(operarHandoffText({ recorded: true })).toBe("Salida creada desde Operar · gestión registrada.");
    expect(operarHandoffText({ recorded: false, reason: "ya_confirmado" })).toBe("Salida creada desde Operar · la gestión ya se contó al confirmar.");
    expect(operarHandoffText({ recorded: false, reason: "courier" })).toContain("no suma como gestión");
    expect(operarHandoffText({ recorded: false, error: "sin red" })).toBe("Salida creada desde Operar · la gestión no se registró: sin red");
    expect(operarHandoffText(null)).toBe("Salida creada desde Operar.");
  });
});

describe("la base anota solo la gestión (0388)", () => {
  const sql = read("db/migrations/0388_lima_repro_record_operar.sql");

  it("abre el canal operar y la función solo la llama el servidor", () => {
    expect(sql).toContain("check (channel in ('llamada', 'whatsapp', 'sin_contacto', 'operar'))");
    expect(sql).toContain("revoke all on function public.lima_repro_record_operar(uuid, uuid, uuid, text, text) from public, anon, authenticated;");
    expect(sql).toContain("grant execute on function public.lima_repro_record_operar(uuid, uuid, uuid, text, text) to service_role;");
    expect(sql).toContain(`'${REPRO_OPERAR_NOTE}'`);
    expect(sql).toContain(`'${REPRO_OPERAR_CHANNEL}'`);
  });

  it("una fila «Confirma» por operar, sin tocar el caso ni la salida", () => {
    const body = sql.slice(sql.indexOf("create or replace function public.lima_repro_record_operar"), sql.indexOf("$$;"));
    expect(body).toContain("'confirma', 'operar'");
    expect(body).toContain("insert into public.lima_repro_calls");
    expect(body).not.toMatch(/update\s+public\.lima_repro_cases/i);
    expect(body).not.toMatch(/\bupdate\s+public\.lima_repro_calls/i);
    expect(body).not.toMatch(/shipments|order_events/);
    // No cuenta dos veces lo confirmado hoy en la pestaña Repro Lima.
    expect(body).toContain("'ya_confirmado'");
    expect(body).toContain("(k.occurred_at at time zone 'America/Lima')::date = v_today");
  });

  it("la gestión normal sigue sin aceptar el canal operar", () => {
    const record = read("db/migrations/0380_lima_repro_record_from_step.sql");
    expect(record).not.toContain("'operar'");
  });

  it("verify-db corre su smoke", () => {
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/lima_repro_record_operar_smoke.sql");
    expect(read("db/apply.sql")).toContain("0388_lima_repro_record_operar");
  });
});

describe("el servidor y la ficha", () => {
  const actions = read("app/dashboard/pedidos/repro-lima/actions.ts");
  const action = actions.slice(actions.indexOf("export async function recordReproGuideFromOperar"));
  const drawer = read("components/order-drawer.tsx");

  it("la acción comprueba el permiso y la tienda, usa el caso del episodio y suelta el candado propio", () => {
    expect(action).toContain("const scope = await requireReproLima();");
    expect(action).toContain("if (!scope.storeIds.has(f.storeId)) return { recorded: false, error: REPRO_OUTSIDE_STORE };");
    expect(action).toContain("sameEpisode(f.open) ?? sameEpisode(f.latestClosed)");
    expect(action).toContain('admin.rpc("lima_repro_record_operar"');
    expect(action).toContain('.eq("claimed_by", scope.userId);');
    // No revalida: la ficha pasa al siguiente y pide la lista de fondo.
    expect(action).not.toMatch(/revalidate(Path|ReproLima)/);
  });

  it("solo un pedido abierto desde el tablero anota y pasa al siguiente", () => {
    // El tablero abierto, aunque el pedido sea el último de su lista (sin siguiente).
    expect(drawer).toContain("if (!reproRow || !reproStepHint(orderId) || !reproLimaBoardOpen()) return false;");
    expect(read("lib/repro-lima-queue.ts")).toContain("export function reproLimaBoardOpen(): boolean {\n  return queue !== null;\n}");
    expect(drawer).toContain("goToNextRepro(orderId, next);");
    expect(drawer).toContain("advanceReproLima(orderId, next, true);");
    expect(drawer).toContain("handOffReproLima(next, { orderName: detail?.row.order_name ?? \"\", text: pending.text });");
  });

  it("cada salida de la Mesa de ruta engancha: sin modal en el acto, con modal al cerrarlo", () => {
    for (const salida of ["gf_courier", "aliclik", "grupo_gf"]) {
      expect(drawer).toContain(`operarSalidaCreated("${salida}")`);
    }
    for (const salida of ["tanders", "shalom", "swayp"]) {
      expect(drawer).toContain(`operarSalidaCreatedInModal("${salida}")`);
    }
    expect(drawer).toContain('operarSalidaCreatedInModal(manualRoute.key as "axel" | "urpi" | "olva")');
    expect(drawer.match(/closeOperarModal\(\);/g)).toHaveLength(4);
  });

  it("el historial lo dice: «(guía desde Operar)»", () => {
    expect(read("components/repro-lima-panel.tsx")).toContain('call.channel === REPRO_OPERAR_CHANNEL ? " (guía desde Operar)"');
  });

  it("el MOM lo documenta", () => {
    const mom = read("docs/mom/master-pedidos-v1.md").replace(/\s+/g, " ");
    expect(mom).toContain("La guía generada desde «Operar» cuenta como gestión (20-12-2026");
  });
});
