-- 0384_dashboard_conversation_summary.sql — el Consolidado pide el resumen de
-- las conversaciones del periodo en vez de bajarlas todas.
--
-- QUÉ PASABA (16-12-2026, owner: «mucho en cargarlo de consolidado,
-- demasiado»). A 30 días el tablero bajaba ~67.000 conversaciones (21 MB, en
-- tandas de 1.000) y solo usaba tres cosas: cuántas son, cuántos mensajes
-- suman y cuáles de ellas aparecen en un pedido del bot (MOM §17.4.2, «Embudo
-- conversacional» y «Pedidos del bot emparejados»). Además se cortaba en
-- 50.000: a 30 días «Conversaciones iniciadas» decía 50.000 aunque eran más.
--
-- QUÉ HACE. Una tienda y un rango (el día local, como `daily_rollups`), y los
-- ids de Kapso de los pedidos del bot del periodo. Devuelve:
--   count     conversaciones que empezaron en el rango;
--   messages  la suma de `message_count` de esas conversaciones;
--   matched   cuáles de los ids recibidos son conversaciones del rango.
-- SECURITY INVOKER: corre con la RLS de quien mira (`conversations_select`).
-- Solo lee; se puede correr otra vez.

create or replace function public.dashboard_conversation_summary(
  p_store uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_conv_ids text[] default '{}'
)
returns jsonb
language sql stable set search_path = public as $$
  select (
    select jsonb_build_object('count', count(*), 'messages', coalesce(sum(c.message_count), 0))
      from conversations c
     where c.store_id = p_store and c.started_at >= p_start and c.started_at <= p_end
  ) || jsonb_build_object('matched', coalesce((
    select jsonb_agg(distinct c.kapso_conversation_id)
      from conversations c
     where c.store_id = p_store
       and c.kapso_conversation_id = any(coalesce(p_conv_ids, '{}'))
       and c.started_at >= p_start and c.started_at <= p_end
  ), '[]'::jsonb))
$$;

revoke all on function public.dashboard_conversation_summary(uuid, timestamptz, timestamptz, text[]) from public, anon;
grant execute on function public.dashboard_conversation_summary(uuid, timestamptz, timestamptz, text[]) to authenticated, service_role;
