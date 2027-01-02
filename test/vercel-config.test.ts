import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COTEJO_HORAS_LIMA } from "@/lib/shalom/account-match";

// Guarda de `vercel.json`.
//
// POR QUÉ EXISTE ESTE TEST. Una clave desconocida en vercel.json no produce un
// aviso: Vercel rechaza el fichero contra su esquema y el despliegue falla ANTES
// de compilar, sin logs de build. El síntoma es "producción se quedó en el
// commit anterior", que es de los más difíciles de atribuir — y bloquea también
// los despliegues siguientes de cualquier otra rama.
//
// Pasó de verdad: se añadió una clave "//regions" a modo de comentario (JSON no
// admite comentarios, y este esquema tampoco claves extra) y tumbó dos
// despliegues a producción seguidos.

const cfg = JSON.parse(
  readFileSync(fileURLToPath(new URL("../vercel.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;

/** Claves que acepta el esquema de vercel.json. */
const ALLOWED = new Set([
  "$schema",
  "build",
  "buildCommand",
  "builds",
  "cleanUrls",
  "crons",
  "devCommand",
  "env",
  "framework",
  "functionFailoverRegions",
  "functions",
  "git",
  "github",
  "headers",
  "ignoreCommand",
  "images",
  "installCommand",
  "name",
  "outputDirectory",
  "public",
  "redirects",
  "regions",
  "rewrites",
  "routes",
  "trailingSlash",
  "version",
]);

describe("vercel.json", () => {
  it("no tiene claves desconocidas — una sola tumba el despliegue sin logs", () => {
    const unknown = Object.keys(cfg).filter((k) => !ALLOWED.has(k));
    expect(unknown).toEqual([]);
  });

  it("no intenta usar claves de comentario, que este esquema no admite", () => {
    const commentish = Object.keys(cfg).filter((k) => k.startsWith("//") || k.startsWith("#"));
    expect(commentish).toEqual([]);
  });

  it("declara la región de las funciones", () => {
    // gru1 = São Paulo, donde vive el proyecto de Supabase (sa-east-1). Sin esto
    // Vercel usa iad1 (Virginia) y cada consulta cruza el hemisferio.
    expect(cfg.regions).toEqual(["gru1"]);
  });

  it("las ramas de los agentes no construyen vista previa; `main` sí despliega", () => {
    // Owner, 15-12-2026, con la factura de Vercel ($60 de builds al mes): cada
    // cambio se construía 3 o 4 veces (un build por push a la rama de trabajo,
    // el de producción y otro al volver la rama a `main`). El PR ya lo compila
    // y lo prueba GitHub (.github/workflows/ci.yml), y esas vistas previas no
    // las abría nadie. Producción sale de `main`, que NO puede quedar apagada:
    // sin regla, una rama despliega (y con una regla en true también).
    const enabled = (cfg.git as { deploymentEnabled?: unknown } | undefined)?.deploymentEnabled;
    expect(enabled).toEqual({ "claude/*": false, "codex/*": false, "agent/*": false });
    const rules = enabled as Record<string, boolean>;
    const matches = (pattern: string, branch: string) =>
      new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`).test(branch);
    const off = (branch: string) => {
      const hit = Object.entries(rules).filter(([pattern]) => matches(pattern, branch));
      return hit.length > 0 && hit.every(([, on]) => on === false);
    };
    expect(off("claude/kapta-mom-versioning-4dk11k")).toBe(true);
    expect(off("codex/arreglo")).toBe(true);
    expect(off("main")).toBe(false);
    // Una rama con otro nombre sigue teniendo vista previa, por si un día hace falta.
    expect(off("preview/prueba")).toBe(false);
  });

  it("mantiene los crons con expresiones válidas de 5 campos", () => {
    const crons = cfg.crons as { path: string; schedule: string }[];
    // El conteo es el guardarraíl contra un borrado accidental, y sube cuando se
    // añade uno a propósito: 14 hasta el 14-09-2026, 15 desde el espejo de fotos
    // de producto, 16 desde el rastreo de Olva (20-09-2026), 17 desde el barrido
    // del agente de voz (MOM §11.8), 18 desde el sync del inventario de Swayp
    // (29-09-2026), 19 desde el barrido de estados de Swayp (29-09-2026). Que la
    // ruta exista lo comprueba la última prueba de este archivo; no hace falta
    // repetirlo acá.
    // 20: reintento Aliclik → Swayp sin contacto (MOM §11.9).
    // 21: lectura automática de programaciones mensuales de Urpi.
    // 22: «Cotejar Olva», el tracking desde el portal de clientes (MOM §12).
    // 23: «Cotejar Shalom» con reloj propio (MOM §12, 10-10-2026).
    // 24: barrido del agente de voz para leads (MOM §33).
    // 25: Swayp automático desde Por confirmar, piloto A/B (MOM §11.13, 13-10-2026).
    // 26: barrido de comprobantes electrónicos por RUC (MOM §35, 14-10-2026).
    // 27: guía Aliclik automática el día programado (MOM §6.2, 16-10-2026).
    // 28: renovación del acceso de las tiendas con app propia de Shopify
    //     (0271, MOM §36.3, 23-10-2026).
    // 29: la foto de los pedidos de Shopify para sus boletas, antes del cierre
    //     de Shopify de Kenku y Aurela (0275, MOM §35.10, 23-10-2026).
    // 30: la copia de las fotos de producto de WhatsApp a Storage, antes del
    //     mismo cierre (MOM §39, 23-10-2026).
    // 31: la revisión de los webhooks de WooCommerce, que WooCommerce
    //     desactiva solo tras 5 fallos (MOM §38.14, 25-10-2026).
    // 32: cierre de stock Woo tras recepción e inventario, con turno recuperable (§38.18).
    // 33: confirmación automática por Chatby y su guía Aliclik con tope diario
    //     (0297, MOM §6.1, «Confirmó por Chatby», 01-11-2026).
    // 34: reintentos Aliclik automáticos en Lima, por variante y con tope
    //     (0306, MOM §9.5 entrega 3, 04-11-2026).
    // 35: la regla automática de la «Lista de pago adelantado», cada hora
    //     (0309, MOM §41, 05-11-2026).
    // 36: el mantenimiento de «Llamar con Anura»: grabaciones pendientes,
    //     llamadas colgadas y bitácora, cada 10 minutos (MOM §8.7, 06-11-2026).
    // 37: «Pago solo online (lista automática)», cada minuto de las 05:00 de
    //     Lima: el cálculo diario, el envío a las tiendas y sus reintentos
    //     (0326, MOM §41.11, 09-11-2026).
    // 38: el recruce de Yape con los movimientos ya guardados, cada media hora
    //     (MOM §16.2, 13-11-2026).
    // 39: el vigía del buzón (Yape y Olva por correo), a las 8:23, 13:23 y
    //     18:23 de Lima (MOM §16.2, 14-11-2026).
    // 40: la red de seguridad de GF Courier por API: guías vivas y creaciones
    //     huérfanas, cada 20 minutos (0344, MOM §29.17, 14-11-2026).
    // 41: la guía GF automática, a las 9:00, 10:00 y 11:00 de Lima del día del
    //     despacho (0345, MOM §29.17, 15-11-2026).
    // 42: el catálogo sincronizado con GF Courier, cada hora a los :37 (MOM
    //     §29.17, 16-11-2026).
    // 44: el avance de los avisos de cobranza, cada 5 minutos (MOM §12,
    //     25-11-2026): antes lo hacía cada consulta de cada pestaña.
    // 43: se apagó la foto de pedidos de Shopify para boletas (MOM §35.10,
    //     25-11-2026): Shopify cerró y cada pasada terminaba en error.
    // 44: pedirle la ubicación al agente de IA (Grok), 10 y 20 minutos después
    //     de cada pasada de los reintentos de Lima (0377, MOM §42.13, 08-12-2026).
    // 45: el «Pago por WhatsApp» con el pago validado pasa a «Procesando» en WooCommerce, cada 10 minutos
    //     (MOM §38.20, 13-12-2026).
    // 46: el resumen diario del gasto en Meta por correo, a las 8:37 de Lima (MOM §17.8, 14-12-2026).
    // 47: el repaso de los links de cobro de Flow, diez veces por hora (MOM §12, 22-12-2026).
    // 48: los correos automáticos «sin pedido» y «con pedido», cada 10 minutos de 8 a. m. a 10 p. m. (MOM §46.8, 27-12-2026).
    // 49: «Publicar videos» avanza cada minuto en segundo plano (MOM §17.9, 30-12-2026).
    // 50: el vigía de la base, cada cinco minutos (0403, MOM §16, 31-12-2026).
    expect(crons).toHaveLength(50);
    for (const c of crons) {
      expect(c.path.startsWith("/api/cron/")).toBe(true);
      expect(c.schedule.trim().split(/\s+/)).toHaveLength(5);
    }
  });

  // La entrega del experimento de cobertura sale DENTRO del horario de trabajo,
  // y eso es parte del tratamiento, no una preferencia. Fuera de la franja 7-18
  // de Lima solo ocurre el 10,7% de los toques humanos: una lista mandada de
  // madrugada la lee nadie, y el brazo de tratamiento acabaría igual que el de
  // control — que es exactamente cómo se murió v1.
  it("la lista por llamar sale en horario de trabajo de Lima", () => {
    const crons = cfg.crons as { path: string; schedule: string }[];
    const cron = crons.find((c) => c.path === "/api/cron/coverage-push");
    expect(cron).toBeDefined();
    const [minuto, horas] = cron!.schedule.split(" ");
    expect(minuto).toBe("0");
    // Perú es UTC-5 fijo (sin horario de verano), así que la conversión es una
    // resta y no cambia dos veces al año.
    const enLima = horas!.split(",").map((h) => (Number(h) + 24 - 5) % 24);
    expect(enLima).toEqual([8, 10, 12, 14, 16]);
    for (const h of enLima) {
      expect(h).toBeGreaterThanOrEqual(7);
      expect(h).toBeLessThanOrEqual(18);
    }
  });

  it("Cotejar Shalom corre a sus horas de Lima y lejos de las pasadas del rastreo", () => {
    // Tiene cron propio porque, colgado del final de shalom-reconcile, se
    // quedaba sin tiempo para bajar el listado (10-10-2026, 16:00). Si
    // arrancara en el mismo minuto que el rastreo (:00 y :30) volverían a
    // pelearse por el mismo cupo de la API de Shalom.
    const crons = cfg.crons as { path: string; schedule: string }[];
    const cron = crons.find((c) => c.path === "/api/cron/shalom-cotejo");
    expect(cron).toBeDefined();
    const [minuto, horas] = cron!.schedule.split(" ");
    expect(["0", "30"]).not.toContain(minuto);
    const enLima = horas!.split(",").map((h) => (Number(h) + 24 - 5) % 24).sort((a, b) => a - b);
    expect(enLima).toEqual([...COTEJO_HORAS_LIMA]);
  });

  it("el barrido de Aliclik y su cierre no arrancan en el mismo minuto", () => {
    // Son dos crones justamente porque no caben en una invocación: el barrido
    // agotaba `maxDuration` y el cierre, que iba detrás, no llegaba a correr
    // nunca. Lanzarlos a la vez les haría pelearse por la misma ventana de
    // ejecución y por el mismo cupo de la API de Aliclik. El cierre va al medio,
    // sobre el barrido ya terminado y con su constancia recién escrita.
    const crons = cfg.crons as { path: string; schedule: string }[];
    const at = (path: string) => crons.find((c) => c.path === path)?.schedule;
    expect(at("/api/cron/aliclik-reconcile")).toBe("*/20 * * * *");
    expect(at("/api/cron/aliclik-close")).toBe("10,30,50 * * * *");
  });

  it("el catálogo de Aliclik se refresca cada hora", () => {
    // El resolutor decide si un pedido es creable con este espejo. Con una sola
    // pasada diaria, lo que cambiaba en Aliclik durante el día (stock,
    // elegibilidad para agencia, productos nuevos) bloqueaba pedidos hasta que
    // alguien sincronizaba a mano. Pasó el 1 y el 2-10-2026. Volver a
    // espaciarlo "para ahorrar llamadas" debe ser una decisión consciente.
    // El minuto 7 lo aleja de los demás crons y la pasada de las 09:07 UTC
    // termina mucho antes de la franja mala de la API (09:25-09:45 UTC).
    const crons = cfg.crons as { path: string; schedule: string }[];
    const cron = crons.find((c) => c.path === "/api/cron/aliclik-catalog");
    expect(cron?.schedule).toBe("7 * * * *");
  });

  it("las tarifas de Aliclik NO se cotizan en la franja mala de su API", () => {
    // Los 5xx de Aliclik llegan siempre a la misma hora: el 29/07 fallaron 136
    // de 203 peticiones entre las 09:25 y las 09:45 UTC, y el 17/08 saltó una
    // alerta de Vercel con 78 fallos a partir de las 09:30 UTC clavadas — la
    // hora a la que estaba agendado este cron. Son las 04:25-04:45 de Lima:
    // parece su ventana de mantenimiento.
    //
    // Devolverlo a esa hora no rompe nada de forma visible: el cron sigue
    // "funcionando", solo que las tarifas no se refrescan y llega un correo de
    // alerta que se parece demasiado a una caída de verdad. Por eso se fija acá.
    const crons = cfg.crons as { path: string; schedule: string }[];
    const schedule = crons.find((c) => c.path === "/api/cron/aliclik-tariffs")?.schedule;
    expect(schedule).toBeDefined();
    const [minute, hour] = schedule!.trim().split(/\s+/);
    // Una hora fija, no un comodín: `*` o `*/n` lo harían pasar por la franja.
    expect(hour).toMatch(/^\d+$/);
    expect(minute).toMatch(/^\d+$/);
    const minutosUtc = Number(hour) * 60 + Number(minute);
    // Ventana vedada con margen a cada lado: la racha dura minutos, y la pasada
    // también, así que arrancar cerca del borde igual la pisa.
    const desde = 8 * 60 + 30; // 08:30 UTC
    const hasta = 10 * 60 + 45; // 10:45 UTC
    expect(minutosUtc >= desde && minutosUtc <= hasta).toBe(false);
  });

  it("cada cron apunta a una ruta que existe", () => {
    // Un cron con la ruta mal escrita no falla el despliegue: se ejecuta y
    // devuelve 404 en silencio, que es la forma más cara de no enterarse.
    const crons = cfg.crons as { path: string; schedule: string }[];
    for (const c of crons) {
      const route = new URL(`../app${c.path}/route.ts`, import.meta.url);
      expect(() => readFileSync(fileURLToPath(route), "utf8"), c.path).not.toThrow();
    }
  });
});
