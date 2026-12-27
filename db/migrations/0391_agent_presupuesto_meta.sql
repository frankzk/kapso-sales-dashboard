-- ============================================================================
-- 0391_agent_presupuesto_meta.sql — El agente de IA sube y baja el presupuesto
-- de Meta (owner, 27-12-2026; MOM §42.16).
--
-- POR QUÉ. El owner, sobre cambiar el presupuesto desde Kapta: «lo que vamos a
-- hacer es construirle la posibilidad de que un agente de Grok pueda subirlo y
-- bajarlo». Va por el conector (§42), con su permiso, su interruptor y su tope.
--
--   * Dos permisos nuevos en los tokens y en los códigos de OAuth:
--     `anuncios.leer` (ver los presupuestos con el CPA por producto) y
--     `anuncios.presupuesto` (cambiarlos).
--   * La acción `presupuesto` en `agent_actions`. No es de un pedido: `order_id`
--     va vacío y `target_id` es la campaña o el conjunto de Meta. Las demás
--     acciones siguen exigiendo su pedido.
--   * El interruptor y el tope del día en `agent_action_settings`: nace en
--     Simulación y con 10 cambios al día.
--
-- No cambia filas existentes (las columnas nuevas nacen con su valor de fábrica)
-- y se puede correr otra vez. Se aplica a mano ANTES del código (DEPLOY.md).
-- ============================================================================

alter table public.agent_tokens drop constraint if exists agent_tokens_scopes_check;
alter table public.agent_tokens add constraint agent_tokens_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion',
                      'anuncios.leer', 'anuncios.presupuesto']::text[]
);

alter table public.agent_oauth_codes drop constraint if exists agent_oauth_codes_scopes_check;
alter table public.agent_oauth_codes add constraint agent_oauth_codes_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion',
                      'anuncios.leer', 'anuncios.presupuesto']::text[]
);

alter table public.agent_action_settings
  add column if not exists budget_mode text not null default 'simulacion',
  add column if not exists budget_daily_cap integer not null default 10;
alter table public.agent_action_settings drop constraint if exists agent_action_settings_budget_mode_check;
alter table public.agent_action_settings add constraint agent_action_settings_budget_mode_check
  check (budget_mode in ('apagado', 'simulacion', 'activo'));
alter table public.agent_action_settings drop constraint if exists agent_action_settings_budget_daily_cap_check;
alter table public.agent_action_settings add constraint agent_action_settings_budget_daily_cap_check
  check (budget_daily_cap between 1 and 50);

alter table public.agent_actions add column if not exists target_id text;
alter table public.agent_actions alter column order_id drop not null;
alter table public.agent_actions drop constraint if exists agent_actions_action_check;
alter table public.agent_actions add constraint agent_actions_action_check
  check (action in ('nota', 'whatsapp', 'guia_aliclik', 'ubicacion', 'presupuesto'));
-- El presupuesto lleva su campaña o conjunto y ningún pedido; lo demás, al revés.
alter table public.agent_actions drop constraint if exists agent_actions_target_check;
alter table public.agent_actions add constraint agent_actions_target_check check (
  case when action = 'presupuesto'
    then order_id is null and target_id is not null and target_id ~ '^[0-9]{5,25}$'
    else order_id is not null and target_id is null
  end
);

create index if not exists agent_actions_target_idx on public.agent_actions (org_id, target_id, created_at desc) where target_id is not null;

comment on column public.agent_actions.target_id is
  'MOM §42.16: la campaña o el conjunto de Meta de la acción `presupuesto`. Vacío en las demás, que llevan `order_id`.';
