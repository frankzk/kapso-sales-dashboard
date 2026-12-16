-- 0385_dashboard_conversation_summary_join.sql — el cruce con los pedidos del
-- resumen de conversaciones (0384) va por índice.
--
-- QUÉ PASABA (16-12-2026, primera apertura medida tras la 0384). La función
-- tardaba 3,8 y 5,9 s en producción (1,9 s sola): `kapso_conversation_id =
-- any(p_conv_ids)` dentro de la función comparaba cada conversación del rango
-- (42.000 en Aurela a 30 días) contra la lista de ~1.000 ids de pedidos.
--
-- QUÉ CAMBIA. Solo `matched`: se recorren los ids recibidos y cada uno se busca
-- en el índice único (store_id, kapso_conversation_id). El total y los
-- mensajes no cambian (80 ms con RLS). Mismo resultado; misma firma, mismos
-- permisos (SECURITY INVOKER). Se puede correr otra vez.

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
      from unnest(coalesce(p_conv_ids, '{}')) as ids(id)
      join conversations c on c.store_id = p_store and c.kapso_conversation_id = ids.id
     where c.started_at >= p_start and c.started_at <= p_end
  ), '[]'::jsonb))
$$;

revoke all on function public.dashboard_conversation_summary(uuid, timestamptz, timestamptz, text[]) from public, anon;
grant execute on function public.dashboard_conversation_summary(uuid, timestamptz, timestamptz, text[]) to authenticated, service_role;
