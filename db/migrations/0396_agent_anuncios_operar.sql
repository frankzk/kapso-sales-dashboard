-- ============================================================================
-- 0396_agent_anuncios_operar.sql — El agente de IA opera anuncios que gastan:
-- activar, pausar, duplicar campañas y ajustar presupuestos (owner, 30-12-2026;
-- MOM §42.18).
--
-- POR QUÉ. Hasta la 0395 el agente solo dejaba anuncios EN PAUSA y activar era de
-- una persona, en Ads Manager. El owner pidió que Grok Bot pueda llevar el ciclo
-- completo «manteniendo permisos separados en tokens/OAuth, guardrails de
-- presupuesto y registro de auditoría».
--
--   1. Un permiso aparte, `anuncios.operar`, en los tokens y en los códigos de
--      OAuth. Con `anuncios.publicar` todo sigue naciendo en pausa.
--   2. El tope de presupuesto diario por token, en soles y en dólares: cada
--      cuenta publicitaria usa el de su moneda. Vacío = el tope de fábrica del
--      servidor (S/ 1,000 o US$ 300).
--   3. `meta_agent_audit_log`: una fila por cada cosa que el agente cambia en
--      Meta, con lo de antes y lo de después. La fila se escribe ANTES de tocar
--      Meta (`ok` vacío) y se cierra con el resultado: sin registro no hay cambio.
--
-- No cambia filas existentes: ningún token ni cliente de OAuth recibe el permiso
-- hasta que alguien se lo marque. Se puede correr otra vez. Se aplica a mano
-- ANTES del código; el código anterior funciona con ella puesta.
-- ============================================================================

-- ── 1. El permiso ────────────────────────────────────────────────────────────
alter table public.agent_tokens drop constraint if exists agent_tokens_scopes_check;
alter table public.agent_tokens add constraint agent_tokens_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion',
                      'anuncios.leer', 'anuncios.presupuesto', 'anuncios.publicar', 'anuncios.operar']::text[]
);

alter table public.agent_oauth_codes drop constraint if exists agent_oauth_codes_scopes_check;
alter table public.agent_oauth_codes add constraint agent_oauth_codes_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion',
                      'anuncios.leer', 'anuncios.presupuesto', 'anuncios.publicar', 'anuncios.operar']::text[]
);

-- ── 2. El tope de presupuesto diario ─────────────────────────────────────────
alter table public.agent_tokens
  add column if not exists max_daily_budget_pen numeric,
  add column if not exists max_daily_budget_usd numeric;
alter table public.agent_tokens drop constraint if exists agent_tokens_max_daily_budget_check;
alter table public.agent_tokens add constraint agent_tokens_max_daily_budget_check check (
  (max_daily_budget_pen is null or (max_daily_budget_pen > 0 and max_daily_budget_pen <= 100000))
  and (max_daily_budget_usd is null or (max_daily_budget_usd > 0 and max_daily_budget_usd <= 100000))
);

comment on column public.agent_tokens.max_daily_budget_pen is
  'MOM 42.18: lo mas que este agente puede poner de presupuesto diario a una campana o conjunto en una cuenta en soles. Null = el tope de fabrica (1000).';
comment on column public.agent_tokens.max_daily_budget_usd is
  'MOM 42.18: lo mismo en una cuenta en dolares. Null = el tope de fabrica (300).';

-- ── 3. El registro de lo que cambia en Meta ──────────────────────────────────
create table if not exists public.meta_agent_audit_log (
  id             uuid primary key default gen_random_uuid(),
  token_id       uuid not null,
  -- La persona que conectó el agente: actúa con sus permisos.
  actor          uuid,
  store_id       uuid not null,
  tool_name      text not null,
  ad_account_id  text not null,
  resource_type  text not null,
  resource_id    text not null,
  before_json    jsonb,
  after_json     jsonb,
  -- Vacío: se pidió a Meta y no se sabe si quedó. true: hecho. false: Meta dijo que no.
  ok             boolean,
  error_text     text,
  created_at     timestamptz not null default now(),
  constraint meta_agent_audit_log_tool_check check (tool_name ~ '^[a-z_]{2,40}$'),
  constraint meta_agent_audit_log_account_check check (ad_account_id ~ '^[0-9]{1,30}$'),
  constraint meta_agent_audit_log_type_check check (resource_type in ('campaign', 'adset', 'ad')),
  constraint meta_agent_audit_log_resource_check check (resource_id ~ '^[0-9]{1,30}$'),
  constraint meta_agent_audit_log_before_check check (before_json is null or jsonb_typeof(before_json) = 'object'),
  constraint meta_agent_audit_log_after_check check (after_json is null or jsonb_typeof(after_json) = 'object'),
  constraint meta_agent_audit_log_error_check check (error_text is null or length(error_text) <= 500)
);

comment on table public.meta_agent_audit_log is
  'MOM 42.18: cada escritura del agente de IA sobre campanas, conjuntos y anuncios que ya existen en Meta, con antes y despues. Sin tokens ni datos de clientes. Solo service_role, y sin borrar.';
comment on column public.meta_agent_audit_log.resource_id is
  'El id en Meta. En duplicar_campana_meta es la campana base; el de la copia va en after_json.';

create index if not exists meta_agent_audit_log_store_idx on public.meta_agent_audit_log (store_id, created_at desc);
create index if not exists meta_agent_audit_log_resource_idx on public.meta_agent_audit_log (resource_id, created_at desc);

-- Solo el servidor, y el registro no se borra: ni él tiene `delete`.
alter table public.meta_agent_audit_log enable row level security;
revoke all on public.meta_agent_audit_log from anon, authenticated, service_role;
grant select, insert, update on public.meta_agent_audit_log to service_role;
