-- ============================================================================
-- 0395_agent_anuncios_publicar.sql — El agente de IA sube videos e imágenes a
-- Meta como anuncios EN PAUSA (owner, 30-12-2026; MOM §42.17).
--
-- Un permiso nuevo en los tokens y en los códigos de OAuth: `anuncios.publicar`.
-- Va aparte de `anuncios.leer` y `anuncios.presupuesto`: publicar no deja
-- cambiar presupuestos ni al revés. No existe un permiso para activar anuncios:
-- eso es de una persona, en Ads Manager.
--
-- No cambia filas existentes: ningún token lo tiene hasta que alguien se lo
-- marque. Se puede correr otra vez. Se aplica a mano ANTES del código.
-- ============================================================================

alter table public.agent_tokens drop constraint if exists agent_tokens_scopes_check;
alter table public.agent_tokens add constraint agent_tokens_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion',
                      'anuncios.leer', 'anuncios.presupuesto', 'anuncios.publicar']::text[]
);

alter table public.agent_oauth_codes drop constraint if exists agent_oauth_codes_scopes_check;
alter table public.agent_oauth_codes add constraint agent_oauth_codes_scopes_check check (
  cardinality(scopes) between 1 and 20
  and scopes <@ array['pedidos.leer', 'conversaciones.leer', 'politicas.leer',
                      'pedidos.nota', 'whatsapp.enviar', 'aliclik.crear_guia', 'pedidos.ubicacion',
                      'anuncios.leer', 'anuncios.presupuesto', 'anuncios.publicar']::text[]
);
