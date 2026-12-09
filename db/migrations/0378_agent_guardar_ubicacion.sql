-- ============================================================================
-- 0378_agent_guardar_ubicacion.sql — El agente de IA guarda la ubicación del
-- pedido cuando se lo piden en el chat (owner, 09-12-2026; MOM §42.14).
--
-- POR QUÉ. El agente de ubicaciones (Grok) le pasó al bot del owner los puntos
-- de #KP210463 y #AUR902400, y el bot quiso entrar al dashboard con la
-- computadora del owner para pegarlos en «Corregir ubicación». El owner: «como
-- el grok puede subir el GPS que le pasa el grok de ubicaciones?», y a la
-- herramienta del conector (en dos pasos, solo desde el chat, con su propio
-- permiso), «si».
--
--   * El permiso nuevo `pedidos.ubicacion` («Corregir la ubicación del pedido»)
--     en los tokens del conector y en los códigos de OAuth.
--   * La acción nueva `ubicacion` en `agent_actions` (vista previa con código,
--     confirmación, resultado), como el WhatsApp y la guía.
--
-- Solo amplía los checks: no toca datos y se puede correr otra vez.
-- ============================================================================

alter table public.agent_tokens drop constraint if exists agent_tokens_scopes_check;
alter table public.agent_tokens add constraint agent_tokens_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion']::text[]
);

alter table public.agent_oauth_codes drop constraint if exists agent_oauth_codes_scopes_check;
alter table public.agent_oauth_codes add constraint agent_oauth_codes_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion']::text[]
);

alter table public.agent_actions drop constraint if exists agent_actions_action_check;
alter table public.agent_actions add constraint agent_actions_action_check
  check (action in ('nota', 'whatsapp', 'guia_aliclik', 'ubicacion'));
