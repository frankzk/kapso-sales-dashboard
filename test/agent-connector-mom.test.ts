// El conector de IA (MOM §42, 08-11-2026): que lo que el MOM y el runbook citan
// —el prefijo, el tope, los permisos, las herramientas, los códigos de la ruta,
// la migración— sea lo que hacen el código y la base. Las reglas, a fondo, en
// test/agent-connector.test.ts y scripts/sql/agent_tokens_smoke.sql.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_CHATBY_PAUSE_MINUTES, AGENT_CHATS_PER_HOUR, AGENT_RATE_PER_MINUTE, AGENT_SCOPES, AGENT_TOKEN_PREFIX } from "@/lib/agent-auth";
import { ORIGIN_PLATFORMS, ORIGIN_SINCE } from "@/lib/order-attribution";
import { AGENT_TOOLS, SALES_HOURLY_MAX_DAYS, SALES_RANGE_MAX_DAYS, GUIDE_QUEUE_PAGE_MAX, LIST_PAGE_MAX, LIST_SCAN_MAX, agentTranscript } from "@/lib/agent-tools";
import {
  AGENT_BUTTON_MIN_AFTER_ORDER_MS, AGENT_CHAT_SALE_MAX_HOURS, AGENT_CONFIRMATION_MAX_DAYS, AGENT_GUIDE_WINDOW_DAYS, asksToCloseSale, asksWhenItArrives, choosesHowToPay, isChatSale, isCourtesyReaction, isPlainYes,
} from "@/lib/agent-guide-confirmation";
import { AGENT_GUIDE_RETRY_HOURS } from "@/lib/agent-guide-queue";
import { sundayPickupNotice } from "@/lib/aliclik-dispatch-date";
import { CHATBY_MESSAGES_LIMIT } from "@/lib/chatby-conversation";
import { tappedOption } from "@/lib/kapso";
import { MCP_INSTRUCTIONS, MCP_PROTOCOL_VERSIONS } from "@/lib/mcp-server";
import { ADELANTO_MINIMO_LABEL } from "@/lib/adelanto-minimo";
import { OAUTH_CODE_TTL_MS, OAUTH_DEFAULT_SCOPES, OAUTH_REGISTRATIONS_PER_HOUR, OAUTH_SCOPES, authorizationServerMetadata } from "@/lib/agent-oauth";
import {
  AGENT_ACTIONS_SHOWN,
  AGENT_ACTION_LABEL,
  AGENT_CODE_TTL_MS,
  AGENT_COMMENT_TYPE,
  AGENT_EVENT_SOURCE,
  AGENT_GUIDE_CAP_MAX,
  AGENT_GUIDE_ORIGIN_KIND,
  AGENT_NOTE_MAX,
  AGENT_STATUS_LABEL,
  AGENT_WHATSAPP_CAP_MAX,
  AGENT_WHATSAPP_EVENT,
  AGENT_WHATSAPP_MAX,
  DEFAULT_AGENT_SETTINGS,
  WHATSAPP_ORDER_GAP_MS,
  WHATSAPP_WINDOW_MS,
  agentExecution,
} from "@/lib/agent-actions";
import {
  POLICIES_FOR_AGENT_MAX,
  POLICY_BODY_MAX,
  POLICY_IMPORT_MAX,
  POLICY_SOURCE_MAX,
  POLICY_STATUS_LABEL,
  POLICY_TITLE_MAX,
  parsePoliciesMarkdown,
  policyStatus,
} from "@/lib/store-policies";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
const MOM = read("docs/mom/master-pedidos-v1.md");
const DEPLOY = read("DEPLOY.md");
const MIGRATION = read("db/migrations/0314_agent_tokens.sql");
// Los permisos que acepta la base: los del último check (0396 suma el de operar anuncios, 30-12-2026).
const SCOPES_MIGRATION = read("db/migrations/0396_agent_anuncios_operar.sql");
const ROUTE = read("app/api/mcp/route.ts");
const POLICIES_MIGRATION = read("db/migrations/0315_store_policies.sql");

function section(title: string): string {
  const start = MOM.indexOf(title);
  expect(start, title).toBeGreaterThan(-1);
  const level = title.match(/^#+/)![0].length;
  const rest = MOM.slice(start + title.length);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return flat(next === -1 ? rest : rest.slice(0, next));
}

describe("§42 Conector para agentes de IA", () => {
  const s42 = section("## 42. Conector para agentes de IA (Grok Bot, 08-11-2026)");

  it("registra lo que decidió el owner: dos partes de lectura y la tercera con los cambios permitidos", () => {
    expect(s42).toContain("«Quiero construir un agente de Grok Bot para que gestione cosas en específico del sistema»");
    expect(s42).toContain("crear guías de Aliclik, dejar notas en el pedido y enviar WhatsApp al cliente");
    expect(s42).toContain("No cambia estados ni anula guías.");
    expect(s42).toContain("**Las partes 1 y 2 son de solo lectura para el agente.**");
    expect(s42).toContain("La parte 3 (08-11-2026, 0323) le da los tres cambios permitidos");
    // Las de escritura son esos tres cambios; la ubicación propuesta (§42.11, 06-12-2026) es otra forma de nota,
    // y guardar la ubicación del pedido desde el chat (§42.14, 09-12-2026, 0378) es la cuarta.
    // La quinta no es de un pedido: el presupuesto de Meta (§42.16, 27-12-2026, 0391).
    // Las demás, tampoco: los anuncios que sube en pausa (§42.17, 30-12-2026, 0395 y 0397) y los que opera (§42.18, 0396).
    expect(AGENT_TOOLS.filter((t) => AGENT_SCOPES[t.scope].write && !t.readOnly).map((t) => t.name)).toEqual([
      "agregar_nota", "proponer_ubicacion", "guardar_ubicacion", "enviar_whatsapp", "crear_guia_aliclik", "cambiar_presupuesto",
      "crear_tanda_anuncios", "reintentar_tanda_fallidos", "cancelar_tanda_anuncios",
      "activar_tanda_anuncios", "cambiar_estado_meta", "actualizar_presupuesto_meta", "duplicar_campana_meta",
    ]);
  });

  it("las herramientas y sus permisos son los del código", () => {
    const s423 = section("### 42.3 Las herramientas de lectura");
    const s429 = section("### 42.9 Lo que el agente puede hacer: notas, WhatsApp y guía de Aliclik (parte 3, 08-11-2026; 0323)");
    for (const tool of AGENT_TOOLS) {
      expect(AGENT_SCOPES[tool.scope].write && !tool.readOnly ? s429 : s423).toContain(`| \`${tool.name}\` | \`${tool.scope}\` |`);
    }
    expect(AGENT_TOOLS.map((t) => t.name)).toEqual([
      "buscar_pedidos",
      "listar_pedidos",
      "obtener_pedido",
      "pedidos_resumen",
      "leer_conversacion",
      "consultar_politicas",
      "pedidos_sin_ubicacion",
      "pedidos_para_guia",
      "agregar_nota",
      "proponer_ubicacion",
      "guardar_ubicacion",
      "enviar_whatsapp",
      "crear_guia_aliclik",
      "ver_presupuestos",
      "cambiar_presupuesto",
      "listar_recursos_publicador",
      "crear_tanda_anuncios",
      "estado_tanda_anuncios",
      "reintentar_tanda_fallidos",
      "cancelar_tanda_anuncios",
      "activar_tanda_anuncios",
      "cambiar_estado_meta",
      "actualizar_presupuesto_meta",
      "duplicar_campana_meta",
    ]);
    expect(s423).toContain("Aparte, en `chatby`, los últimos 20 mensajes con el bot de confirmación Chatby");
    expect(s423).toContain(`(${ADELANTO_MINIMO_LABEL}, \`lib/adelanto-minimo.ts\`)`);
    expect(s423).toContain("**toda consulta va filtrada por las tiendas del token**");
  });

  it("§42.19: el origen y el resumen dicen los topes y los valores del código", () => {
    const s = section("### 42.19 De dónde vino cada pedido y cuánto se vendió");
    const [y, m, d] = ORIGIN_SINCE.split("-");
    expect(s).toContain(`todos los pedidos desde el ${d}-${m}-${y}`);
    for (const p of ORIGIN_PLATFORMS) expect(s).toContain(`\`${p}\``);
    expect(s).toContain(`hasta ${SALES_RANGE_MAX_DAYS} días (${SALES_HOURLY_MAX_DAYS} por hora)`);
  });

  it("los permisos de la base son los del código", () => {
    const scopes = Object.keys(AGENT_SCOPES);
    const inMigration = SCOPES_MIGRATION.match(/scopes <@ array\[([^\]]+)\]/)![1]!.match(/'([^']+)'/g)!.map((s) => s.slice(1, -1));
    expect(inMigration).toEqual(scopes);
    const s427 = section("### 42.7 Pendiente");
    expect(s427).toContain("**Pasar a Activo.**");
    expect(s427).toContain("**El origen lo declara el agente.**");
  });

  it("el token, el tope y las respuestas de la puerta son los del código", () => {
    const s422 = section("### 42.2 El token");
    expect(AGENT_TOKEN_PREFIX).toBe("kagt_");
    expect(s422).toContain("El token es `kagt_` + 32 bytes al azar en base64url; **se muestra una sola vez**");
    expect(AGENT_RATE_PER_MINUTE).toBe(60);
    expect(s422).toContain("**60 llamadas por minuto** por token");
    expect(s422).toContain(`**${AGENT_CHATS_PER_HOUR} chats por hora** con \`leer_conversacion\`, entre **todas** las conexiones`);
    expect(s422).toContain(`**ningún agente lee chats durante ${AGENT_CHATBY_PAUSE_MINUTES} minutos** (\`chatby_en_pausa\`)`);
    expect(AGENT_TOOLS.find((t) => t.name === "leer_conversacion")!.description).toContain(`Se pueden leer ${AGENT_CHATS_PER_HOUR} chats por hora entre todas las conexiones`);
    expect(ROUTE).toContain("chatStop: () => agentChatStop(admin)");
    expect(s422).toContain("**401 «No autorizado.»**");
    expect(s422).toContain("**403 `sin_tiendas`**");
    expect(ROUTE).toContain('`Bearer realm="kapta", resource_metadata="${protectedResourceMetadataUrl(req.nextUrl.origin)}"`');
    expect(s422).toContain('`WWW-Authenticate: Bearer realm="kapta", resource_metadata="…"`');
  });

  it("el protocolo es el de la ruta", () => {
    const s421 = section("### 42.1 El servidor");
    for (const v of MCP_PROTOCOL_VERSIONS) expect(s421).toContain(`\`${v}\``);
    expect(ROUTE).toContain("MCP_MAX_BODY_BYTES = 65_536");
    expect(s421).toContain("un cuerpo de más de 64 KB, **413**");
    expect(s421).toContain("Una notificación se contesta **202 sin cuerpo**");
    expect(ROUTE).toMatch(/export const GET = notAllowed;\nexport const DELETE = notAllowed;/);
  });

  it("el registro no guarda lo que se preguntó", () => {
    const s424 = section("### 42.4 El registro");
    expect(s424).toContain("**Sin lo que se preguntó ni lo que se contestó** (ni teléfonos ni nombres)");
    expect(MIGRATION).toMatch(/tool\s+text not null check \(tool ~ '\^\[a-z_\]\{2,40\}\$'\)/);
    expect(MIGRATION).not.toMatch(/agent_tool_calls[\s\S]*\b(arguments|request|response|phone)\b\s+(text|jsonb)/);
  });

  it("§40 lleva al conector y la migración está en la lista", () => {
    expect(section("## 40. Panel de automatizaciones (04-11-2026)")).toContain("**Conector de IA** (§42, 08-11-2026)");
    expect(s42).toContain("Migraciones `0314_agent_tokens.sql`, `0315_store_policies.sql` y `0319_agent_oauth.sql`.");
    expect(read("db/apply.sql")).toContain("0319_agent_oauth.sql");
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/agent_oauth_smoke.sql");
    expect(read("db/apply.sql")).toContain("0314_agent_tokens.sql");
    expect(read("db/apply.sql")).toContain("0315_store_policies.sql");
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/agent_tokens_smoke.sql");
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/store_policies_smoke.sql");
  });
});

describe("DEPLOY.md", () => {
  const title = "### 08-11-2026 · Conector de IA para Grok Bot: `/api/mcp` y sus tokens (0314, MOM §42)";
  it("la entrada dice que la 0314 va antes del código, cómo comprobarla y la marcha atrás", () => {
    const start = DEPLOY.indexOf(title);
    expect(start).toBeGreaterThan(-1);
    const next = DEPLOY.indexOf("\n### ", start + 10);
    const body = flat(DEPLOY.slice(start, next === -1 ? undefined : next));
    expect(body).toContain("**Aplicada en producción el 08-11-2026.**");
    expect(body).toContain("**Migración `0314_agent_tokens.sql`**, a mano, ANTES del código");
    expect(body).toContain("select to_regclass('public.agent_tokens'), to_regclass('public.agent_tool_calls');");
    expect(body).toContain("**Sin la migración**, `/api/mcp` contesta 503");
    expect(body).toContain("**Marcha atrás.**");
  });
});

describe("§42.6 Políticas escritas por tienda", () => {
  const s426 = section("### 42.6 Políticas escritas por tienda (parte 2, 08-11-2026; 0315)");

  it("los topes del formulario son los del código y los de la base", () => {
    expect([POLICY_TITLE_MAX, POLICY_BODY_MAX, POLICY_SOURCE_MAX]).toEqual([80, 4000, 200]);
    expect(s426).toContain("**título** (de 2 a 80 caracteres), **texto** (hasta 4000, con sus párrafos)");
    expect(s426).toContain("**fuente** (opcional, hasta 200: de dónde sale)");
    expect(POLICIES_MIGRATION).toContain("check (length(btrim(title)) between 2 and 80)");
    expect(POLICIES_MIGRATION).toContain("check (length(btrim(body)) between 2 and 4000)");
    expect(POLICIES_MIGRATION).toContain("length(btrim(source)) between 1 and 200");
  });

  it("los estados son los del código, con el último día incluido", () => {
    expect(Object.values(POLICY_STATUS_LABEL)).toEqual(["Vigente", "Programada", "Vencida", "Retirada"]);
    for (const label of Object.values(POLICY_STATUS_LABEL)) expect(s426).toContain(`**${label}**`);
    expect(policyStatus({ valid_from: "2026-11-01", valid_until: "2026-11-08", retired_at: null }, "2026-11-08")).toBe("vigente");
    expect(s426).toContain("**hasta** (opcional; ese día todavía vale)");
    expect(s426).toContain("No son estados del pedido: son de la política.");
  });

  it("versión, historial y retirada son de la base", () => {
    expect(s426).toContain("La versión la pone la base (1 al nacer, +1 en cada cambio), y guardar sin cambios no crea una.");
    expect(POLICIES_MIGRATION).toContain("new.version := old.version + 1;");
    expect(s426).toContain("**Retirar** es final");
    expect(POLICIES_MIGRATION).toContain("una política retirada no se edita");
    expect(s426).toContain("La escribe la base sola (disparador) y nadie la edita ni la borra, ni el servidor");
    expect(POLICIES_MIGRATION).toContain("grant select on store_policy_versions to service_role;");
    expect(POLICIES_MIGRATION).toContain("grant select, insert, update on store_policies to service_role;");
    expect(POLICIES_MIGRATION).not.toMatch(/grant[^;]*delete[^;]*store_polic/i);
  });

  it("importar desde Markdown", () => {
    expect(POLICY_IMPORT_MAX).toBe(50);
    expect(s426).toContain("**Importar desde Markdown** (08-11-2026, pedido del owner: «¿no puedo subir el md?»)");
    expect(s426).toContain("**No se importa** lo que todavía dice `[CONFIRMAR`");
    expect(s426).toContain("Hasta 50 por importación, todas desde el mismo día y en un solo `insert`.");
    const md = "## Kenku Peru\n### Cambios\nSiete días.\n## Cómo usar\n### Nota\nNo entra.\n## Aurela\n### Garantía\n[CONFIRMAR: plazo]";
    const out = parsePoliciesMarkdown(md, [{ id: "k", name: "Kenku Peru" }, { id: "a", name: "Aurela" }], null, "2026-11-08");
    expect(out.policies.map((p) => p.title)).toEqual(["Cambios"]);
    expect(out.skipped.map((p) => p.title)).toEqual(["Garantía"]);
  });

  it("lo que lee el agente", () => {
    expect(POLICIES_FOR_AGENT_MAX).toBe(20);
    expect(s426).toContain("las **vigentes ese día de Lima** de la tienda que pidió, por título, hasta 20");
    expect(s426).toContain("`escritas` es `null` con su nota, que no es lo mismo que «ninguna», y las calculadas siguen.");
  });
});

describe("DEPLOY.md 0315", () => {
  const title = "### 08-11-2026 · Políticas escritas por tienda para el agente de IA (0315, MOM §42.6)";
  it("la entrada dice que la 0315 va antes del código, cómo comprobarla y la marcha atrás", () => {
    const start = DEPLOY.indexOf(title);
    expect(start).toBeGreaterThan(-1);
    const next = DEPLOY.indexOf("\n### ", start + 10);
    const body = flat(DEPLOY.slice(start, next === -1 ? undefined : next));
    expect(body).toContain("**Aplicada en producción el 08-11-2026.**");
    expect(body).toContain("**Migración `0315_store_policies.sql`**, a mano, ANTES del código");
    expect(body).toContain("select to_regclass('public.store_policies'), to_regclass('public.store_policy_versions');");
    expect(body).toContain("**Marcha atrás.**");
  });
});

describe("§42.8 Conectar con OAuth", () => {
  const s428 = section("### 42.8 Conectar con OAuth, sin copiar tokens (08-11-2026; 0319)");
  const OAUTH_MIGRATION = read("db/migrations/0319_agent_oauth.sql");

  it("los números y las reglas son los del código", () => {
    expect(OAUTH_REGISTRATIONS_PER_HOUR).toBe(30);
    expect(s428).toContain("Tope: **30 registros nuevos por hora** entre todos.");
    expect(OAUTH_CODE_TTL_MS).toBe(10 * 60_000);
    expect(s428).toContain("crea un **código de un solo uso, de 10 minutos**");
    expect(authorizationServerMetadata("https://k.example")).toMatchObject({ code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
    expect(s428).toContain("solo `code`, `authorization_code`, clientes públicos (`none`) y PKCE `S256`.");
    expect(OAUTH_SCOPES).toEqual(Object.keys(AGENT_SCOPES));
    expect(OAUTH_DEFAULT_SCOPES.every((s) => !AGENT_SCOPES[s].write)).toBe(true);
    expect(s428).toContain("Desde la parte 3, por OAuth se pueden dar también las de escritura");
    expect(s428).toContain("o solo las de lectura si no pidió");
    expect(s428).toContain("**Registrarse no da acceso a nada.**");
    expect(s428).toContain("**no redirigen nunca**");
    expect(s428).toContain("**Si un código ya usado se vuelve a presentar, se revoca el token que se dio con él.**");
  });

  it("la migración guarda el hash del código, su vencimiento y de qué cliente vino cada token", () => {
    expect(OAUTH_MIGRATION).toContain("code_hash       text primary key check (code_hash ~ '^[0-9a-f]{64}$')");
    expect(OAUTH_MIGRATION).toContain("expires_at <= created_at + interval '15 minutes'");
    expect(OAUTH_MIGRATION).toContain("alter table agent_tokens add column if not exists oauth_client_id text;");
    expect(OAUTH_MIGRATION).not.toMatch(/client_secret/);
  });

  it("§42.2 y §42.5 lo citan", () => {
    expect(section("### 42.5 Cómo se conecta Grok")).toContain("**Grok Bot, con OAuth (§42.8):**");
  });
});

describe("DEPLOY.md 0319", () => {
  const title = "### 08-11-2026 · Conector de IA: conectar Grok con OAuth, sin copiar tokens (0319, MOM §42.8)";
  it("la entrada dice que la 0319 va antes del código, cómo comprobarla y la marcha atrás", () => {
    const start = DEPLOY.indexOf(title);
    expect(start).toBeGreaterThan(-1);
    const next = DEPLOY.indexOf("\n### ", start + 10);
    const body = flat(DEPLOY.slice(start, next === -1 ? undefined : next));
    expect(body).toContain("**Aplicada en producción el 08-11-2026.**");
    expect(body).toContain("**Migración `0319_agent_oauth.sql`**, a mano, ANTES del código");
    expect(body).toContain("select to_regclass('public.agent_oauth_clients'), to_regclass('public.agent_oauth_codes');");
    expect(body).toContain("**Marcha atrás.**");
  });
});

describe("§42.9 Lo que el agente puede hacer", () => {
  const s429 = section("### 42.9 Lo que el agente puede hacer: notas, WhatsApp y guía de Aliclik (parte 3, 08-11-2026; 0323)");
  // La 0378 suma la acción `ubicacion` (09-12-2026) y la 0391, `presupuesto` (27-12-2026).
  const ACTIONS_MIGRATION =
    read("db/migrations/0323_agent_actions.sql") + read("db/migrations/0378_agent_guardar_ubicacion.sql") + read("db/migrations/0391_agent_presupuesto_meta.sql");

  it("lo que decidió el owner", () => {
    expect(s429).toContain("**Notas: solas desde el primer día.**");
    expect(s429).toContain("**interruptor por organización Apagado / Simulación / Activo**");
    expect(s429).toContain("Nace en **Simulación**");
    expect(s429).toContain("**Lo que el owner pide en el chat y aprueba ahí se hace de verdad**, aun en Simulación.");
    expect(s429).toContain("**WhatsApp solo dentro de las 24 h**");
    expect(s429).toContain("El agente **no cambia estados ni anula guías**.");
  });

  it("la tabla del origen es `agentExecution`", () => {
    expect(s429).toContain("| Apagado | No se hace (ni deja pedir la vista previa) | No se hace |");
    expect(s429).toContain("| Simulación | **Se hace** | Se registra como **simulada**, sin hacerse |");
    expect(s429).toContain("| Activo | Se hace | Se hace |");
    expect([agentExecution("apagado", "chat"), agentExecution("apagado", "rutina")]).toEqual(["rechazar", "rechazar"]);
    expect([agentExecution("simulacion", "chat"), agentExecution("simulacion", "rutina")]).toEqual(["ejecutar", "simular"]);
    expect([agentExecution("activo", "chat"), agentExecution("activo", "rutina")]).toEqual(["ejecutar", "ejecutar"]);
    expect(s429).toContain("Kapta **no puede verificar** que una persona aprobó en el chat de Grok.");
  });

  it("los números son los del código y los de la base", () => {
    expect(AGENT_CODE_TTL_MS).toBe(10 * 60_000);
    expect(s429).toContain("**código de un solo uso, de 10 minutos**");
    expect(WHATSAPP_ORDER_GAP_MS).toBe(4 * 3600_000);
    expect(s429).toContain("un WhatsApp por pedido **cada 4 horas**");
    expect(WHATSAPP_WINDOW_MS).toBe(24 * 3600_000);
    expect(DEFAULT_AGENT_SETTINGS).toEqual({ whatsappMode: "simulacion", guideMode: "simulacion", whatsappDailyCap: 20, guideDailyCap: 10, budgetMode: "simulacion", budgetDailyCap: 10 });
    expect(s429).toContain("**20 WhatsApp** y **10 guías** de fábrica (hasta 200 y 100)");
    expect([AGENT_WHATSAPP_CAP_MAX, AGENT_GUIDE_CAP_MAX]).toEqual([200, 100]);
    expect(ACTIONS_MIGRATION).toContain("whatsapp_daily_cap  integer not null default 20 check (whatsapp_daily_cap between 1 and 200)");
    expect(ACTIONS_MIGRATION).toContain("guide_daily_cap     integer not null default 10 check (guide_daily_cap between 1 and 100)");
    expect(ACTIONS_MIGRATION).toContain("whatsapp_mode       text not null default 'simulacion'");
    expect(ACTIONS_MIGRATION).toContain("guide_mode          text not null default 'simulacion'");
    expect([AGENT_NOTE_MAX, AGENT_WHATSAPP_MAX]).toEqual([1000, 1000]);
    expect(s429).toContain("Hasta 1000 caracteres.");
    expect(AGENT_ACTIONS_SHOWN).toBe(60);
    expect(s429).toContain("las últimas 60 acciones");
  });

  it("los estados, acciones y marcas de la Actividad son los del código y los de la base", () => {
    for (const status of Object.keys(AGENT_STATUS_LABEL)) expect(ACTIONS_MIGRATION).toContain(`'${status}'`);
    expect(s429).toContain("prevista, en curso, simulada, hecha, rechazada, error o incierta");
    for (const action of Object.keys(AGENT_ACTION_LABEL)) expect(ACTIONS_MIGRATION).toContain(`'${action}'`);
    expect(AGENT_COMMENT_TYPE).toBe("Agente de IA");
    expect(AGENT_EVENT_SOURCE).toBe("agente_ia");
    expect(AGENT_WHATSAPP_EVENT).toBe("agent_whatsapp");
    expect(AGENT_GUIDE_ORIGIN_KIND).toBe("agente_ia");
    expect(s429).toContain("de tipo «Agente de IA», con `source = agente_ia` y sin persona");
    expect(s429).toContain("(`kind = agent_whatsapp`)");
    expect(s429).toContain("con origen `agente_ia`");
  });

  it("solo el servidor, sin borrar, y en la lista de migraciones", () => {
    expect(ACTIONS_MIGRATION).toContain("revoke all on agent_actions from anon, authenticated, service_role;");
    expect(ACTIONS_MIGRATION).toContain("grant select, insert, update on agent_actions to service_role;");
    expect(ACTIONS_MIGRATION).not.toMatch(/grant[^;]*delete[^;]*agent_action/i);
    expect(s429).toContain("Solo `service_role`, sin borrar.");
    expect(read("db/apply.sql")).toContain("0323_agent_actions.sql");
    expect(read("scripts/verify-db.sh")).toContain("scripts/sql/agent_actions_smoke.sql");
  });
});

describe("DEPLOY.md 0323", () => {
  const title = "### 08-11-2026 · El agente de IA hace notas, WhatsApp y guías de Aliclik (0323, MOM §42.9)";
  it("la entrada dice que la 0323 va antes del código, cómo comprobarla y la marcha atrás", () => {
    const start = DEPLOY.indexOf(title);
    expect(start).toBeGreaterThan(-1);
    const next = DEPLOY.indexOf("\n### ", start + 10);
    const body = flat(DEPLOY.slice(start, next === -1 ? undefined : next));
    expect(body).toContain("**Aplicada en producción el 08-11-2026.**");
    expect(body).toContain("**Migración `0323_agent_actions.sql`**, a mano, ANTES del código");
    expect(body).toContain("select to_regclass('public.agent_action_settings'), to_regclass('public.agent_actions');");
    expect(body).toContain("**Marcha atrás.**");
  });
});

describe("§42.10 Listar una etapa y lo que dijo Chatby", () => {
  const s4210 = section("### 42.10 Listar una etapa y lo que dijo Chatby (08-11-2026)");
  it("los topes y los estados son los del código", () => {
    expect(LIST_PAGE_MAX).toBe(50);
    expect(s4210).toContain("**Páginas de hasta 50** (25 si no se dice)");
    expect(LIST_SCAN_MAX).toBe(1500);
    expect(s4210).toContain("hasta **1500 pedidos**");
    for (const estado of ["confirmo_con_mensaje", "pulso_confirmar", "rechazo", "sin_respuesta", "no_leido"]) {
      expect(s4210).toContain(`| \`${estado}\` |`);
    }
    expect(s4210).toContain("**sin leer Chatby otra vez**");
    expect(s4210).toContain("No confirma, no cambia estados y no marca nada");
    expect(section("#### Confirmó por Chatby (decisión del owner, 01-11-2026)")).toContain("**El botón «Confirmar pedido» se anota, pero no confirma** (08-11-2026).");
  });
});

describe("§42.15 La guía por su cuenta", () => {
  const s4215 = section("### 42.15 La guía por su cuenta: el mensaje con el que confirmó la clienta (27-12-2026)");

  it("los números y los nombres son los del código", () => {
    expect(AGENT_GUIDE_WINDOW_DAYS).toBe(30);
    expect(s4215).toContain("de hace **30 días** a lo sumo");
    expect(AGENT_CONFIRMATION_MAX_DAYS).toBe(7);
    expect(s4215).toContain("de hace **7 días** a lo sumo");
    expect(AGENT_GUIDE_RETRY_HOURS).toBe(6);
    expect(s4215).toContain("**descansa 6 horas** antes de volver");
    expect(CHATBY_MESSAGES_LIMIT).toBe(20);
    expect(s4215).toContain("en Chatby (sus últimos 20 mensajes)");
    expect(GUIDE_QUEUE_PAGE_MAX).toBe(30);
    expect(section("### 42.3 Las herramientas de lectura")).toContain("hasta 30 por página (15 si no se dice)");
    expect(s4215).toContain("Una duda es un «no» con su motivo");
    expect(s4215).toContain("Con la guía creada, y nunca antes");
    expect(s4215).toContain("`source = agente_ia`");
  });

  it("lo que enseñó la primera corrida: «envíalo ya» y el lunes en que sí recogen", () => {
    expect(isPlainYes("Envíalo ya")).toBe(true);
    expect(isPlainYes("Envíalo a mi trabajo")).toBe(false);
    expect(s4215).toContain("Vale igual de tú, de usted y de ustedes");
    expect(s4215).toContain("«envíalo a mi trabajo» la sigue leyendo una persona");
    expect(sundayPickupNotice("2026-12-28")).toContain("el lunes 28/12, no el domingo");
    expect(s4215).toContain("Ahora dice el día en que sí recogen");
  });

  it("vale el botón de después del pedido, y preguntar la hora no frena", () => {
    expect(AGENT_BUTTON_MIN_AFTER_ORDER_MS).toBe(60_000);
    expect(s4215).toContain("**También vale el botón «Confirmar pedido»** (owner, 27-12-2026)");
    expect(s4215).toContain("**un minuto o más después** de hacerse el pedido");
    expect(s4215).toContain("es la compra, no la confirmación");
    expect(asksWhenItArrives("me confirma la fecha para esperar")).toBe(true);
    expect(asksWhenItArrives("¿a qué hora vienen?")).toBe(true);
    expect(asksWhenItArrives("¿a qué hora vienen? solo estoy hasta las 2")).toBe(false);
    expect(s4215).toContain("ni pone una condición («solo estoy hasta las 2»)");
    const guide = AGENT_TOOLS.find((t) => t.name === "crear_guia_aliclik")!;
    const list = AGENT_TOOLS.find((t) => t.name === "pedidos_para_guia")!;
    expect(guide.description).toContain("el mensaje exacto (o el botón)");
    expect(list.description).toContain("el botón «Confirmar pedido» que pulsó después de hacer el pedido");
    expect(MCP_INSTRUCTIONS).toContain("o el botón «Confirmar pedido» que pulsó después de hacer el pedido");
    // La pasada automática de Chatby no cambia.
    expect(section("#### Confirmó por Chatby (decisión del owner, 01-11-2026)")).toContain("esta pasada sigue sin confirmar con él");
  });

  it("lo que Kapso le añade al mensaje no es de la clienta: el botón del bot vale (30-12-2026)", () => {
    expect(s4215).toContain("**Lo que Kapso le añade al mensaje no es de la clienta** (30-12-2026)");
    expect(s4215).toContain("llega como «Selected: Confirmar pedido»");
    expect(tappedOption("Selected: Confirmar pedido")).toBe("Confirmar pedido");
    expect(s4215).toContain("(`tappedOption`, `lib/kapso.ts`)");
    expect(agentTranscript([{ id: "k1", dir: "inbound", t: 0, text: "Selected: Confirmar pedido", mediaKind: null, mediaUrl: null, status: null }], 5)[0]).toMatchObject({ texto: "Confirmar pedido", boton: true });
    expect(flat(DEPLOY)).toContain("el botón «Confirmar pedido» del bot (sin migración, MOM §42.15)");
  });

  it("una reacción 👍, ❤️ o 🙏 no frena, y ninguna confirma (30-12-2026)", () => {
    expect(s4215).toContain("**Una reacción 👍, ❤️ o 🙏 no frena la guía** (owner, 30-12-2026)");
    for (const e of ["👍", "👍🏿", "❤️", "🙏"]) expect(isCourtesyReaction(e), e).toBe(true);
    expect(s4215).toContain("Cualquier otra (👎, 😡, 😂, 🤔) la lee una persona");
    for (const e of ["👎", "😡", "😂", "🤔"]) expect(isCourtesyReaction(e), e).toBe(false);
    expect(s4215).toContain("Una reacción **no confirma**");
    expect(AGENT_TOOLS.find((t) => t.name === "pedidos_para_guia")!.description).toContain("o reaccione con 👍, ❤️ o 🙏 (`reaccion`), no es un cambio");
  });

  it("en una venta por chat vale el «sí» que la cerró, y en la web no", () => {
    expect(s4215).toContain("**En una venta por chat vale el «sí» que la cerró** (owner, 28-12-2026)");
    expect(AGENT_CHAT_SALE_MAX_HOURS).toBe(24);
    expect(s4215).toContain(`- es de las **${AGENT_CHAT_SALE_MAX_HOURS} horas** previas al registro`);
    expect(s4215).toContain("**elige con qué paga** («Efectivo gracias», «con Yape»)");
    expect(asksToCloseSale("Pago: contraentrega (efectivo, yape). ¿Confirmas y registro tu pedido?")).toBe(true);
    for (const t of ["Efectivo gracias", "con Yape"]) expect(choosesHowToPay(t), t).toBe(true);
    for (const t of ["ahí le yapeo", "no tengo Yape"]) expect(choosesHowToPay(t), t).toBe(false);
    expect(["chatbot", "asesora", "web_formulario", "web_carrito", "bot_carritos"].filter(isChatSale)).toEqual(["chatbot", "asesora"]);
    expect(s4215).toContain("(`sales_channel` = `chatbot` o `asesora`,");
    expect(s4215).toContain("El bot de carritos tampoco entra.");
    expect(s4215).toContain("**no se registró otro pedido** de la misma clienta entre ese «sí» y este");
    expect(asksToCloseSale("¿confirmamos tu pedido?")).toBe(true);
    expect(asksToCloseSale("¿me confirmas tu distrito?")).toBe(false);
    const guide = AGENT_TOOLS.find((t) => t.name === "crear_guia_aliclik")!;
    const list = AGENT_TOOLS.find((t) => t.name === "pedidos_para_guia")!;
    expect(list.description).toContain("Con `venta_por_chat: true`");
    expect(list.description).toContain(`hasta ${AGENT_CHAT_SALE_MAX_HOURS} horas antes del pedido`);
    expect((guide.input as unknown as { shape: { confirmacion: { description?: string } } }).shape.confirmacion.description).toContain("En una venta por chat (`venta_por_chat` en pedidos_para_guia)");
    expect(MCP_INSTRUCTIONS).toContain("en una venta que cerró el bot o una asesora por chat, el «sí» con el que aceptó antes de que se registrara");
  });

  it("la venta del bot se busca también por el chat donde se cerró", () => {
    expect(s4215).toContain("también por el chat donde se cerró** (`orders.kapso_conversation_id`; `findSaleChat`");
    expect(s4215).toContain("(`business_scoped_user_id`) aunque no muestre el número");
    const code = read("lib/agent-actions-server.ts");
    expect(code).toContain("async function findSaleChat(");
    expect(code).toContain("const SALE_CHAT_DAYS_BEFORE = 10;");
    expect(s4215).toContain("en los **10 días** previos");
    expect(s4215).toContain("no se decide (`chat_no_disponible`)");
  });

  it("la herramienta y las instrucciones le dicen al agente lo mismo", () => {
    const guide = AGENT_TOOLS.find((t) => t.name === "crear_guia_aliclik")!;
    const list = AGENT_TOOLS.find((t) => t.name === "pedidos_para_guia")!;
    expect(guide.description).toContain("solo vale para Provincia contraentrega en Por confirmar");
    expect(guide.input.safeParse({ pedido: "KP1", origen: "rutina", confirmacion: "Confirmo mi pedido" }).success).toBe(true);
    expect(list.description).toContain("Estar en la lista NO quiere decir que la clienta confirmó.");
    expect(list.description).toContain(`a las ${AGENT_GUIDE_RETRY_HOURS} horas`);
    expect(MCP_INSTRUCTIONS).toContain("pedidos_para_guia");
  });

  it("§6.1 y §42.9 llevan aquí, y DEPLOY dice que desplegar no crea guías", () => {
    expect(section("### 42.9 Lo que el agente puede hacer: notas, WhatsApp y guía de Aliclik (parte 3, 08-11-2026; 0323)")).toContain("**La guía por su cuenta necesita la confirmación de la clienta** (§42.15");
    const start = DEPLOY.indexOf("### 27-12-2026 · Conector de IA: la guía por su cuenta");
    expect(start).toBeGreaterThan(-1);
    const body = DEPLOY.slice(start, DEPLOY.indexOf("\n### ", start + 10));
    expect(body).toContain("**Sin migración.**");
    expect(body).toContain("**Desplegar no crea ninguna guía.**");
    expect(body).toContain("**Marcha atrás.**");
  });
});
