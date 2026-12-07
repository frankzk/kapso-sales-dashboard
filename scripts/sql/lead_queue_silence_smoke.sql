-- Los leads que ya no vuelven salen de «Por llamar» (0369, owner 07-12-2026).
-- Sobre el clúster desechable, después de aplicar todas las migraciones.
-- Reutiliza la tienda de rls_smoke.sql.
--
-- Un lead sigue en la cola si el cliente escribió o apareció en los últimos 96
-- días (desde la medianoche de hoy en Lima), armó un carrito en ese tiempo,
-- tiene una cita desde hoy, o no tiene ninguna de las dos fechas. Lo comprueba
-- en `lead_queue_alive`, en la columna `queue_alive` y en `lead_queue_counts`,
-- y que los demás conteos no cambian. Después aplica la 0369 otra vez.

\set store '''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''

delete from leads where store_id = :store;
delete from draft_orders where store_id = :store and shopify_draft_order_id in ('36901', '36902');

insert into draft_orders (store_id, shopify_draft_order_id, draft_order_gid, status, created_at) values
  (:store, '36901', 'gid://shopify/DraftOrder/36901', 'open', now() - interval '5 days'),
  (:store, '36902', 'gid://shopify/DraftOrder/36902', 'open', now() - interval '200 days');

insert into leads (store_id, phone, name, category, status, first_seen_at, last_inbound_at, next_followup_at, draft_order_gid) values
  (:store, '+51936900001', 'reciente',             'open', 'nuevo', now() - interval '1 day',    null,                       null,                          null),
  (:store, '+51936900002', 'callado',              'open', 'nuevo', now() - interval '120 days', null,                       null,                          null),
  (:store, '+51936900003', 'volvio-a-escribir',    'hot',  'nuevo', now() - interval '120 days', now() - interval '10 days', null,                          null),
  (:store, '+51936900004', 'carrito-reciente',     'open', 'nuevo', now() - interval '120 days', null,                       null,                          'gid://shopify/DraftOrder/36901'),
  (:store, '+51936900005', 'carrito-viejo',        'open', 'nuevo', now() - interval '120 days', null,                       null,                          'gid://shopify/DraftOrder/36902'),
  (:store, '+51936900006', 'cita-futura',          'open', 'nuevo', now() - interval '120 days', null,                       now() + interval '1 day',      null),
  (:store, '+51936900007', 'cita-vencida',         'open', 'nuevo', now() - interval '120 days', null,                       now() - interval '2 days',     null),
  (:store, '+51936900008', 'sin-fechas',           'open', 'nuevo', null,                        null,                       null,                          null),
  (:store, '+51936900009', 'yape-callado',         'open', 'yape_por_verificar', now() - interval '120 days', null,           null,                          null),
  (:store, '+51936900010', 'ganado-callado',       'won',  'pedido_generado', now() - interval '120 days', null,              null,                          null);

do $$
declare
  v_store uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  r record;
  v_alive text;
  v_column text;
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Lima') at time zone 'America/Lima';
begin
  -- 1. La regla, lead por lead, en la función y en la columna calculada.
  select string_agg(name, ',' order by name) filter (where public.lead_queue_alive(first_seen_at, last_inbound_at, next_followup_at, store_id, draft_order_gid, now())),
         string_agg(name, ',' order by name) filter (where public.queue_alive(l))
    into v_alive, v_column
    from leads l where store_id = v_store and category in ('open', 'hot') and status <> 'yape_por_verificar';
  if v_alive is distinct from 'carrito-reciente,cita-futura,reciente,sin-fechas,volvio-a-escribir' then
    raise exception 'lead_queue_alive: %', v_alive;
  end if;
  if v_column is distinct from v_alive then
    raise exception 'queue_alive (%) no es lead_queue_alive (%)', v_column, v_alive;
  end if;

  -- 2. El borde: 96 días justos desde la medianoche de Lima siguen; un segundo antes, no.
  if not public.lead_queue_alive(v_today - interval '96 days', null, null, v_store, null, now()) then
    raise exception 'el borde de 96 días debería seguir en la cola';
  end if;
  if public.lead_queue_alive(v_today - interval '96 days' - interval '1 second', null, null, v_store, null, now()) then
    raise exception 'un segundo antes del borde debería salir';
  end if;
  if not public.lead_queue_alive(now() - interval '300 days', null, v_today, v_store, null, now()) then
    raise exception 'una cita de hoy debería mantenerlo';
  end if;

  -- 3. Los conteos: solo «Por llamar» y «Sin llamar» cortan.
  select * into r from public.lead_queue_counts(v_store, now() - interval '24 hours', now());
  -- Por llamar: reciente, volvio-a-escribir, carrito-reciente, cita-futura, sin-fechas.
  if r.por_llamar <> 5 then raise exception 'por_llamar % (esperado 5)', r.por_llamar; end if;
  -- Sin llamar: los de arriba que son `nuevo` sin cita.
  if r.sin_llamar <> 4 then raise exception 'sin_llamar % (esperado 4)', r.sin_llamar; end if;
  if r.yape <> 1 then raise exception 'yape % (esperado 1: el corte no lo toca)', r.yape; end if;
  if r.ganados <> 1 then raise exception 'ganados % (esperado 1)', r.ganados; end if;
  if r.seguimientos <> 1 then raise exception 'seguimientos % (esperado 1: la cita vencida)', r.seguimientos; end if;
  if r.total <> 10 then raise exception 'total % (esperado 10)', r.total; end if;

  -- 4. Sin cláusula SET (se incrustan) y sin acceso para anon.
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('lead_queue_alive', 'queue_alive') and p.proconfig is not null) then
    raise exception 'lead_queue_alive / queue_alive no deben llevar cláusula SET';
  end if;
  if has_function_privilege('anon', 'public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.queue_alive(public.leads)', 'execute') then
    raise exception 'anon no debe ejecutar el corte';
  end if;
  if not exists (select 1 from pg_proc where proname = 'lead_routing_scope'
                 and proconfig @> array['work_mem=32MB']) then
    raise exception 'lead_routing_scope perdió el work_mem de la 0362';
  end if;
end $$;

-- 5. Dos veces es una.
\ir ../../db/migrations/0369_lead_queue_silence.sql

do $$
begin
  if (select por_llamar from public.lead_queue_counts('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now() - interval '24 hours', now())) <> 5 then
    raise exception 'la 0369 aplicada dos veces cambió los conteos';
  end if;
end $$;

delete from leads where store_id = :store;
delete from draft_orders where store_id = :store and shopify_draft_order_id in ('36901', '36902');
