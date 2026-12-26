// Lista negra automática (C): rechazó en la puerta y nunca recibió (owner
// 12-11-2026, 0334). En Lima un rechazo termina «anulado» y no entraba: había
// 135 clientes de Lima que rechazaron y solo 1 estaba en la lista.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPagoOnlineReason, pagoOnlineListOf, pagoOnlineMotivo, pagoOnlineReasonOf, type PagoOnlineOrderFact } from "@/lib/pago-online";
import { lnMotivo } from "@/lib/lista-negra-copy";
import { gfReportedStatus } from "@/lib/gf-courier-status";
import { swaypLabelSaysRejection, swaypNoveltyLabel } from "@/lib/swayp";

const read = (p: string) => readFileSync(p, "utf8");
const o = (phone: string, coverage: string, status: string, rejected = false): PagoOnlineOrderFact => ({
  customer_phone: phone, coverage, general_status: status, door_rejected: rejected,
});

describe("rechazó en la puerta y nunca recibió", () => {
  it("un rechazo en Lima, aunque termine anulado o siga en reprogramación, entra", () => {
    expect(pagoOnlineListOf([o("51987000001", "lima", "anulado", true)])).toEqual([{ phone: "987000001", reason: "rechazo", failed: 1, orders: 1 }]);
    expect(pagoOnlineListOf([o("987000002", "lima", "en_proceso", true), o("987000002", "lima", "anulado", true)]))
      .toEqual([{ phone: "987000002", reason: "rechazo", failed: 2, orders: 2 }]);
  });

  it("si recibió algo, no entra; el devuelto manda sobre el rechazo y el rechazo sobre el anulador", () => {
    expect(pagoOnlineListOf([o("987000003", "lima", "anulado", true), o("987000003", "agencia", "entregado")])).toEqual([]);
    expect(pagoOnlineListOf([o("987000004", "provincia_cod", "devuelto", true)])).toEqual([{ phone: "987000004", reason: "devuelto", failed: 1, orders: 1 }]);
    expect(pagoOnlineReasonOf({ orders: 5, devueltos: 0, anulados: 5, received: 0, rechazos: 1 })).toBe("rechazo");
    expect(pagoOnlineReasonOf({ orders: 5, devueltos: 0, anulados: 5, received: 0 })).toBe("anulador");
  });

  it("el motivo es explícito", () => {
    expect(isPagoOnlineReason("rechazo")).toBe(true);
    expect(pagoOnlineMotivo({ reason: "rechazo", failed: 1, orders: 3 })).toBe("Rechazó 1 pedido en la puerta y nunca recibió");
    expect(lnMotivo({ kind: "rechazo", n: 2 })).toBe("Rechazó 2 pedidos en la puerta y nunca recibió");
  });

  it("la 0334 cuenta los dos hechos de rechazo y guarda el motivo y la cuenta", () => {
    const sql = read("db/migrations/0334_lista_negra_rechazo.sql");
    expect(sql).toContain("ev.kind = 'stop_reported' and ev.payload->>'outcome_reason' = 'rechazado'");
    expect(sql).toContain("upper(btrim(split_part(coalesce(sh.reported_status, ''), ' · ', 1))) = 'REFUSED'");
    expect(sql).toContain("check (reason in ('devuelto', 'anulador', 'rechazo'))");
    expect(sql).toMatch(/when h\.devueltos >= 1 then 'devuelto'\s+when h\.rechazos >= 1 then 'rechazo'\s+else 'anulador'/);
    expect(sql).toContain("'rechazos', v_rech");
    expect(read("lib/pago-online-server.ts")).toContain("rechazos: counts.rechazos,");
  });

  it("el MOM lo documenta", () => {
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("**(C) Rechazó en la puerta (12-11-2026).**");
  });
});

// «Todo rechazo en la puerta entra a lista negra» (owner, 25-12-2026, 0389).
// #KP214275: Aliclik avisó REFUSED, el pedido se anuló y el cliente no entró.
describe("todo rechazo cuenta, aunque el pedido se anule después (0389)", () => {
  const kinds = ["cancelled_woocommerce", "legacy_shopify_sale_cancelled", "woo_sale_ended_pending_return"];

  it("con un hecho de anulación de la tienda, el rechazo entra; sin rechazo, sigue sin contar", () => {
    for (const kind of kinds) {
      expect(pagoOnlineListOf([{ ...o("987000005", "lima", "anulado", true), event_kinds: [kind] }]), kind)
        .toEqual([{ phone: "987000005", reason: "rechazo", failed: 1, orders: 1 }]);
      expect(pagoOnlineListOf([{ ...o("987000005", "lima", "anulado"), event_kinds: [kind] }]), kind).toEqual([]);
      expect(pagoOnlineListOf([{ ...o("987000005", "lima", "devuelto"), event_kinds: [kind] }]), kind).toEqual([]);
    }
  });

  it("quien recibió algún pedido sigue fuera, y la agencia no cuenta", () => {
    expect(pagoOnlineListOf([{ ...o("987000006", "lima", "anulado", true), event_kinds: kinds }, o("987000006", "lima", "entregado")])).toEqual([]);
    expect(pagoOnlineListOf([{ ...o("987000007", "agencia", "anulado", true), event_kinds: kinds }])).toEqual([]);
  });

  const sql = read("db/migrations/0389_lista_negra_todo_rechazo.sql");

  it("la 0389 lee el rechazo de hoy y el de la línea de tiempo, de los tres couriers", () => {
    expect(sql).toContain("ev.kind = 'stop_reported' and ev.payload->>'outcome_reason' = 'rechazado'");
    expect(sql).toMatch(/not exists \(select 1 from mig where mig\.order_id = om\.order_id\)\s+or exists \(select 1 from rej where rej\.order_id = om\.order_id\)/);
    expect(sql).toContain("to service_role;");
  });

  it("los textos que busca la 0389 son los que escribe cada courier", () => {
    // Si alguien cambia la nota o la etiqueta, esta prueba avisa: el rechazo se dejaría de ver.
    expect(read("lib/aliclik-track.ts")).toContain("note: `Aliclik: ${next}${etiqueta ? ` · ${etiqueta}` : \"\"}.`");
    expect(sql).toContain("ev.source = 'aliclik' and ev.note ~ ' · REFUSED( ·|\\.|$)'");
    expect("Aliclik: en_ruta · REFUSED · PICKED · CONFIRMED.").toMatch(/ · REFUSED( ·|\.|$)/);

    expect(read("lib/gf-courier-track.ts")).toContain("note: `GF Courier: ${next} · ${order.status?.name ?? reported}.`");
    expect(sql).toContain("ev.source = 'gf_courier' and ev.note like '% · Rechazada en puerta%'");
    expect(gfReportedStatus("REFUSED", null).split(":")[0]).toBe("REFUSED");
    expect(sql).toContain("split_part(sh.reported_status, ':', 1) = 'REFUSED'");

    const swayp = /^Swayp · .*\((15|16)\)\s*$/;
    expect(sql).toContain("sh.reported_status ~ '^Swayp · .*\\((15|16)\\)\\s*$'");
    for (const id of [4, 15, 16, 20]) {
      const label = swaypNoveltyLabel({ id, name: "Destinatario indica algo" });
      expect(swayp.test(label), label).toBe(swaypLabelSaysRejection(label));
    }
    expect("Swayp: Devolución (8) · Destinatario indica que ya no desea el producto (16).").toMatch(/\((15|16)\)\.?\s*$/);
    expect("Swayp: Novedad (6) · Teléfono errado (4).").not.toMatch(/\((15|16)\)\.?\s*$/);
  });

  it("el MOM lo documenta", () => {
    expect(read("docs/mom/master-pedidos-v1.md")).toContain("**Todo rechazo cuenta, aunque el pedido se anule después (25-12-2026, 0389).**");
  });
});
