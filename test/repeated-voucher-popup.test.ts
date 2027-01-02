// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ alerts: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/dashboard/cobranza/actions", () => ({
  listMyCollectionAlerts: async () => m.alerts,
  attendRepeatedVoucherAlert: vi.fn(),
  discardCollectionAlert: vi.fn(),
}));

import { CollectionAlerts } from "@/components/collection-alerts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => {
  document.body.innerHTML = "";
});

const alerta = (over: Record<string, unknown> = {}) => ({
  id: "a-1",
  storeId: "kenku",
  storeName: "Kenku Peru",
  kind: "comprobante_repetido",
  orderId: "o-980",
  orderName: "#KP218980",
  phone: null,
  amount: 30,
  detail: "El mismo comprobante (subido a mano) aparece en 2 pedidos: #KP218980, #KP218974.",
  waitingMinutes: 10,
  escalations: 0,
  mine: true,
  ownerName: null,
  uploaderName: "rosa.demo",
  ...over,
});

async function popup(): Promise<string> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(CollectionAlerts, {}));
  });
  const text = container.textContent ?? "";
  await act(async () => {
    root.unmount();
  });
  return text;
}

it("el aviso dice quién lo subió, antes del detalle", async () => {
  m.alerts = [alerta()];
  const text = await popup();
  expect(text).toContain("Lo subió rosa.demo");
  expect(text.indexOf("Lo subió")).toBeLessThan(text.indexOf("El mismo comprobante"));
});

it("si no lo subió una persona, no deja un renglón vacío", async () => {
  m.alerts = [alerta({ uploaderName: null })];
  const text = await popup();
  expect(text).toContain("#KP218980");
  expect(text).not.toContain("Lo subió");
});
