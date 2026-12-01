// @vitest-environment happy-dom
//
// El fondo de la hoja lateral (SidePanel) solo cierra con un clic que empieza
// y termina en el fondo (01-12-2026). Arrastrar para seleccionar un texto de
// la hoja y soltar sobre el fondo también es un «click» para el navegador, y
// la ficha del lead se cerraba sola a mitad de una llamada con Anura.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidePanel } from "@/components/ops-ui";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function mount(onClose: () => void, lockBackdrop = false) {
  act(() => {
    root.render(
      createElement(SidePanel, {
        label: "Ficha",
        title: "Lead",
        width: "max-w-md",
        onClose,
        lockBackdrop,
        children: createElement("p", { id: "texto" }, "Dirección de la clienta"),
      }),
    );
  });
  const dialog = host.querySelector('[role="dialog"]') as HTMLElement;
  return { backdrop: dialog.parentElement as HTMLElement, inside: host.querySelector("#texto") as HTMLElement };
}

const fire = (el: HTMLElement, type: "mousedown" | "click") => act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true })));

describe("SidePanel: el fondo", () => {
  it("cierra con un clic que empieza y termina en el fondo", () => {
    const onClose = vi.fn();
    const { backdrop } = mount(onClose);
    fire(backdrop, "mousedown");
    fire(backdrop, "click");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("no cierra al soltar sobre el fondo una selección que empezó dentro de la hoja", () => {
    const onClose = vi.fn();
    const { backdrop, inside } = mount(onClose);
    fire(inside, "mousedown");
    // El navegador manda el click al ancestro común: el fondo.
    fire(backdrop, "click");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("con `lockBackdrop` (llamada en curso) el fondo no cierra; «Cerrar» sí", () => {
    const onClose = vi.fn();
    const { backdrop } = mount(onClose, true);
    fire(backdrop, "mousedown");
    fire(backdrop, "click");
    expect(onClose).not.toHaveBeenCalled();
    fire(host.querySelector('button[aria-label="Cerrar"]') as HTMLElement, "click");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("la ficha del lead con una llamada de Anura en curso", () => {
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

  it("no se cierra sola: fondo bloqueado y «Siguiente lead» apagado", () => {
    const drawer = read("components", "leads-drawer.tsx");
    expect(drawer).toContain("const callLive = useAnuraLiveLeadId() === lead.id;");
    expect(drawer).toContain("lockBackdrop={callLive}");
    expect(drawer).toContain("disabled={!next.lead || next.opening || callLive}");
  });

  it("la reserva se renueva, perderla no cierra la ficha y cerrarla no suelta el lead", () => {
    const board = read("components", "leads.tsx");
    expect(board).toContain("const onCall = liveCallLeadIdRef.current === openLeadId;");
    expect(board).toContain("if (!onCall && !shouldRenewClaim(lastActivityRef.current, Date.now())) return;");
    const lose = board.slice(board.indexOf("function loseLeadClaim("), board.indexOf("function closeDrawer("));
    expect(lose.indexOf("if (liveCallLeadIdRef.current === leadId) {")).toBeGreaterThan(-1);
    expect(lose.indexOf("if (liveCallLeadIdRef.current === leadId) {")).toBeLessThan(lose.indexOf("setSelected(null);"));
    expect(board).toContain("if (leadId && leadId !== nextLead.heldId && liveCallLeadIdRef.current !== leadId) void releaseLead(leadId);");
  });

  it("la tarjeta de la llamada trae «Abrir el lead» y Leads la obedece", () => {
    const phone = read("components", "anura-phone.tsx");
    expect(phone).toContain('export const ANURA_OPEN_LEAD_EVENT = "kapta:anura-open-lead";');
    expect(phone).toContain("Abrir el lead");
    expect(phone).toContain("router.push(`/dashboard/leads?open=${leadId}&oid=${Date.now()}`);");
    const board = read("components", "leads.tsx");
    expect(board).toContain("window.addEventListener(ANURA_OPEN_LEAD_EVENT, onOpenLead);");
    expect(board).toContain("void abrirLeadPorIdRef.current(leadId);");
  });
});
