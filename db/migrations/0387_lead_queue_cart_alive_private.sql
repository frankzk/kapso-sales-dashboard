-- ============================================================================
-- 0387_lead_queue_cart_alive_private.sql — el carrito del corte de 96 días se
-- busca sin recalcular, lead por lead, las tiendas de quien mira (16-12-2026,
-- owner: «hacer ambos esta noche»; MOM «Los leads que ya no vuelven salen de
-- Por llamar»). LA REGLA NO CAMBIA.
--
-- POR QUÉ. La 0376 (0386 aquí) dejó la búsqueda del carrito en
-- `lead_queue_cart_alive`, que corre solo para el lead callado que tiene un
-- carrito (~1.900 de ~19.000 abiertos), y lo midió sin RLS (143 ms). Con la
-- sesión de una usuaria la función lee `draft_orders` con su RLS, y cada
-- llamada vuelve a calcular `auth_store_ids()` (sus tiendas, leyendo la sesión):
-- ~0,9 ms por lead. Medido el 16-12-2026 en producción, con la sesión del
-- owner: contar la cola de las dos tiendas, 988 ms; con esta migración probada
-- dentro de una transacción deshecha, 102 ms, y el mismo conteo (17.104). Es
-- la misma cola que leen la lista, cada recarga parcial (las versiones, de a 16
-- tramos), el reparto (`lead_routing_scope`, dos veces por lead) y los
-- conteos: en horario de atención, la mayor carga de la base (pg_stat_statements
-- del 14 al 16-12: la lectura de las versiones es el 22 % del tiempo de la base,
-- ~550 ms por tramo).
--
-- QUÉ CAMBIA.
--   1. `private.lead_queue_cart_alive`: la misma pregunta de la 0376 (¿armó un
--      carrito en los últimos 96 días, desde la medianoche de Lima?), con
--      SECURITY DEFINER: lee `draft_orders` sin la RLS de cada llamada.
--      Va en el esquema `private`, que PostgREST no publica: no se puede llamar
--      desde la API, solo desde `lead_queue_alive`.
--   2. `lead_queue_alive`: las mismas tres preguntas, en el mismo orden, y el
--      carrito por `private.lead_queue_cart_alive`. Sigue sin cláusula SET y
--      SECURITY INVOKER: se incrusta, y la cola sigue leyendo `leads` con la
--      RLS de quien mira. `queue_alive`, `lead_queue_counts`,
--      `lead_insights_rollup` y `lead_routing_scope` la llaman por su nombre.
--   `public.lead_queue_cart_alive` (0376) se queda, sin uso.
--
-- QUÉ SE PUEDE SABER CON ELLA. Solo sí o no: si la tienda X tiene el borrador
-- de Shopify Y creado en los últimos 96 días. Sin datos del borrador ni del
-- cliente, y para preguntarlo por `lead_queue_alive` hay que conocer el id de
-- la tienda (uuid, que la RLS de `stores` no muestra fuera de la organización).
--
-- Se puede correr dos veces. No borra ni cambia datos. Sin ella, todo funciona
-- como con la 0376, solo más lento.
-- ============================================================================

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

-- 1. ¿Armó un carrito en los últimos 96 días (desde la medianoche de hoy en Lima)?
create or replace function private.lead_queue_cart_alive(
  p_store_id uuid, p_draft_gid text, p_now timestamptz
) returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.draft_orders d
    where d.store_id = p_store_id and d.draft_order_gid = p_draft_gid and d.created_at <= p_now
      and d.created_at >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') - interval '96 days')
$$;
revoke all on function private.lead_queue_cart_alive(uuid,text,timestamptz) from public, anon;
grant execute on function private.lead_queue_cart_alive(uuid,text,timestamptz) to authenticated, service_role;
comment on function private.lead_queue_cart_alive(uuid,text,timestamptz) is
  '¿El lead armó un carrito (draft_orders) en los últimos 96 días, desde la medianoche de Lima? SECURITY DEFINER para no recalcular la RLS de draft_orders por cada lead (0387). Fuera de la API: solo la llama lead_queue_alive.';

-- 2. ¿Sigue el lead en «Por llamar»? Las mismas preguntas de la 0369 y la 0376.
create or replace function public.lead_queue_alive(
  p_first_seen timestamptz, p_last_inbound timestamptz, p_followup timestamptz,
  p_store_id uuid, p_draft_gid text, p_now timestamptz
) returns boolean language sql stable security invoker as $$
  select case
    when p_followup >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') then true
    when coalesce(greatest(p_first_seen, p_last_inbound)
      >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') - interval '96 days', true) then true
    when p_draft_gid is null then false
    else private.lead_queue_cart_alive(p_store_id, p_draft_gid, p_now)
  end
$$;
revoke all on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) from public, anon;
grant execute on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) to authenticated, service_role;
comment on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) is
  '¿Sigue el lead en «Por llamar»? Escribió o apareció en los últimos 96 días (desde la medianoche de Lima), tiene una cita desde hoy, no tiene ninguna de esas fechas o armó un carrito en ese tiempo (0369). Una sola expresión que se incrusta (0376); el carrito lo busca private.lead_queue_cart_alive sin la RLS de cada llamada (0387).';
