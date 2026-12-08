-- El corte de 96 días sin una función aparte por lead (0376, 08-12-2026).
-- Sobre el clúster desechable, después de lead_queue_silence_smoke.sql (que
-- vuelve a aplicar la 0369 y deja la versión vieja): por eso empieza aplicando
-- la 0376. Reutiliza la tienda de rls_smoke.sql.
--
-- Comprueba que la regla es la misma de la 0369, lead por lead y en los
-- conteos; que Postgres la incrusta de verdad (el plan ya no llama a
-- `lead_queue_alive` y solo llama a `lead_queue_cart_alive` en la rama del
-- carrito); permisos; y que dos veces es una.

\ir ../../db/migrations/0376_lead_queue_alive_inline.sql

\set store '''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''

delete from leads where store_id = :store;
delete from draft_orders where store_id = :store and shopify_draft_order_id in ('37601', '37602', '37603');

insert into draft_orders (store_id, shopify_draft_order_id, draft_order_gid, status, created_at) values
  (:store, '37601', 'gid://shopify/DraftOrder/37601', 'open', now() - interval '5 days'),
  (:store, '37602', 'gid://shopify/DraftOrder/37602', 'open', now() - interval '200 days'),
  (:store, '37603', 'gid://shopify/DraftOrder/37603', 'open', now() + interval '1 day');

insert into leads (store_id, phone, name, category, status, first_seen_at, last_inbound_at, next_followup_at, draft_order_gid) values
  (:store, '+51937600001', 'reciente',               'open', 'nuevo', now() - interval '1 day',    null,                       null,                      null),
  (:store, '+51937600002', 'callado',                'open', 'nuevo', now() - interval '120 days', null,                       null,                      null),
  (:store, '+51937600003', 'volvio-a-escribir',      'hot',  'nuevo', now() - interval '120 days', now() - interval '10 days', null,                      null),
  (:store, '+51937600004', 'carrito-reciente',       'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/37601'),
  (:store, '+51937600005', 'carrito-viejo',          'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/37602'),
  (:store, '+51937600006', 'carrito-futuro',         'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/37603'),
  (:store, '+51937600007', 'carrito-de-otro-lado',   'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/99999'),
  (:store, '+51937600008', 'cita-futura',            'open', 'nuevo', now() - interval '120 days', null,                       now() + interval '1 day',  null),
  (:store, '+51937600009', 'cita-vencida',           'open', 'nuevo', now() - interval '120 days', null,                       now() - interval '2 days', null),
  (:store, '+51937600010', 'sin-fechas',             'open', 'nuevo', null,                        null,                       null,                      null),
  (:store, '+51937600011', 'sin-fechas-con-carrito', 'open', 'nuevo', null,                        null,                       null,                      'gid://shopify/DraftOrder/37602'),
  (:store, '+51937600012', 'yape-callado',           'open', 'yape_por_verificar', now() - interval '120 days', null,           null,                      null),
  (:store, '+51937600013', 'ganado-callado',         'won',  'pedido_generado', now() - interval '120 days', null,              null,                      null);

do $$
declare
  v_store uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  r record;
  v_alive text;
  v_column text;
  v_0369 text;
  v_plan text := '';
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Lima') at time zone 'America/Lima';
begin
  -- 1. La regla, lead por lead: la función, la columna calculada y la regla de
  --    la 0369 escrita a mano (con la subconsulta) dicen lo mismo.
  select string_agg(name, ',' order by name) filter (where public.lead_queue_alive(first_seen_at, last_inbound_at, next_followup_at, store_id, draft_order_gid, now())),
         string_agg(name, ',' order by name) filter (where public.queue_alive(l)),
         string_agg(name, ',' order by name) filter (where case
           when next_followup_at >= v_today then true
           when coalesce(greatest(first_seen_at, last_inbound_at) >= v_today - interval '96 days', true) then true
           when draft_order_gid is null then false
           else exists (select 1 from public.draft_orders d
                        where d.store_id = l.store_id and d.draft_order_gid = l.draft_order_gid and d.created_at <= now()
                          and d.created_at >= v_today - interval '96 days')
         end)
    into v_alive, v_column, v_0369
    from leads l where store_id = v_store and category in ('open', 'hot') and status <> 'yape_por_verificar';
  if v_alive is distinct from 'carrito-reciente,cita-futura,reciente,sin-fechas,sin-fechas-con-carrito,volvio-a-escribir' then
    raise exception 'lead_queue_alive: %', v_alive;
  end if;
  if v_column is distinct from v_alive then
    raise exception 'queue_alive (%) no es lead_queue_alive (%)', v_column, v_alive;
  end if;
  if v_0369 is distinct from v_alive then
    raise exception 'la 0376 (%) no dice lo mismo que la regla de la 0369 (%)', v_alive, v_0369;
  end if;

  -- 2. Los bordes, como en la 0369.
  if not public.lead_queue_alive(v_today - interval '96 days', null, null, v_store, null, now()) then
    raise exception 'el borde de 96 días debería seguir en la cola';
  end if;
  if public.lead_queue_alive(v_today - interval '96 days' - interval '1 second', null, null, v_store, null, now()) then
    raise exception 'un segundo antes del borde debería salir';
  end if;
  if not public.lead_queue_alive(now() - interval '300 days', null, v_today, v_store, null, now()) then
    raise exception 'una cita de hoy debería mantenerlo';
  end if;
  if not public.lead_queue_cart_alive(v_store, 'gid://shopify/DraftOrder/37601', now())
     or public.lead_queue_cart_alive(v_store, 'gid://shopify/DraftOrder/37602', now())
     or public.lead_queue_cart_alive(v_store, 'gid://shopify/DraftOrder/37603', now()) then
    raise exception 'lead_queue_cart_alive: solo cuenta el carrito de los últimos 96 días y no uno del futuro';
  end if;

  -- 3. Los conteos, como en la 0369: solo «Por llamar» y «Sin llamar» cortan.
  select * into r from public.lead_queue_counts(v_store, now() - interval '24 hours', now());
  if r.por_llamar <> 6 then raise exception 'por_llamar % (esperado 6)', r.por_llamar; end if;
  if r.sin_llamar <> 5 then raise exception 'sin_llamar % (esperado 5)', r.sin_llamar; end if;
  if r.yape <> 1 then raise exception 'yape % (esperado 1)', r.yape; end if;
  if r.ganados <> 1 then raise exception 'ganados % (esperado 1)', r.ganados; end if;
  if r.total <> 13 then raise exception 'total % (esperado 13)', r.total; end if;

  -- 4. Postgres la incrusta: en el plan ya no hay llamada a lead_queue_alive ni
  --    a queue_alive, y el carrito solo se busca en la última rama del CASE.
  for r in execute 'explain (verbose, costs off) select count(*) from public.leads l where public.queue_alive(l)' loop
    v_plan := v_plan || r."QUERY PLAN" || E'\n';
  end loop;
  if v_plan ~ 'lead_queue_alive\(' or v_plan ~ 'queue_alive\(l' then
    raise exception 'queue_alive no se incrustó: %', v_plan;
  end if;
  if v_plan !~ 'CASE WHEN' or v_plan !~ 'ELSE lead_queue_cart_alive\(' then
    raise exception 'el plan no tiene la regla incrustada con el carrito en la última rama: %', v_plan;
  end if;
  v_plan := '';
  for r in execute 'explain (verbose, costs off) select count(*) filter (where public.lead_queue_alive(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,now())) from public.leads' loop
    v_plan := v_plan || r."QUERY PLAN" || E'\n';
  end loop;
  if v_plan ~ 'lead_queue_alive\(' then
    raise exception 'lead_queue_alive no se incrustó en un conteo: %', v_plan;
  end if;

  -- 5. Sin cláusula SET (si la tuviera, no se incrustaría) y sin acceso para anon.
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('lead_queue_alive', 'queue_alive', 'lead_queue_cart_alive')
               and (p.proconfig is not null or p.prosecdef)) then
    raise exception 'el corte no debe llevar cláusula SET ni security definer';
  end if;
  if has_function_privilege('anon', 'public.lead_queue_cart_alive(uuid,text,timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz)', 'execute') then
    raise exception 'anon no debe ejecutar el corte';
  end if;
  if not has_function_privilege('authenticated', 'public.lead_queue_cart_alive(uuid,text,timestamptz)', 'execute')
     or not has_function_privilege('service_role', 'public.lead_queue_cart_alive(uuid,text,timestamptz)', 'execute') then
    raise exception 'la lista (authenticated) y el servidor (service_role) deben poder buscar el carrito';
  end if;
end $$;

-- 6. Dos veces es una.
\ir ../../db/migrations/0376_lead_queue_alive_inline.sql

do $$
begin
  if (select por_llamar from public.lead_queue_counts('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now() - interval '24 hours', now())) <> 6 then
    raise exception 'la 0376 aplicada dos veces cambió los conteos';
  end if;
end $$;

delete from leads where store_id = :store;
delete from draft_orders where store_id = :store and shopify_draft_order_id in ('37601', '37602', '37603');
