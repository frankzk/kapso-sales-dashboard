-- El carrito del corte de 96 días sin recalcular la RLS por cada lead (0387,
-- 16-12-2026). Sobre el clúster desechable, después de
-- lead_queue_alive_inline_smoke.sql (que vuelve a aplicar la 0376/0386 y deja
-- la versión anterior): por eso empieza aplicando la 0387. Reutiliza las
-- tiendas y usuarias de rls_smoke.sql: la usuaria A ve la tienda A; la B, no.
--
-- Comprueba que la regla es la misma de la 0369, lead por lead y en los
-- conteos, también con la sesión de una usuaria (la RLS de `draft_orders` ya no
-- se evalúa por lead, la de `leads` sí); que la búsqueda del carrito está fuera
-- de `public`, con SECURITY DEFINER y search_path fijo; permisos; y que dos
-- veces es una.

\ir ../../db/migrations/0387_lead_queue_cart_alive_private.sql

\set store '''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''

delete from leads where store_id = :store;
delete from draft_orders where store_id = :store and shopify_draft_order_id in ('38701', '38702', '38703');

insert into draft_orders (store_id, shopify_draft_order_id, draft_order_gid, status, created_at) values
  (:store, '38701', 'gid://shopify/DraftOrder/38701', 'open', now() - interval '5 days'),
  (:store, '38702', 'gid://shopify/DraftOrder/38702', 'open', now() - interval '200 days'),
  (:store, '38703', 'gid://shopify/DraftOrder/38703', 'open', now() + interval '1 day');

insert into leads (store_id, phone, name, category, status, first_seen_at, last_inbound_at, next_followup_at, draft_order_gid) values
  (:store, '+51938700001', 'reciente',               'open', 'nuevo', now() - interval '1 day',    null,                       null,                      null),
  (:store, '+51938700002', 'callado',                'open', 'nuevo', now() - interval '120 days', null,                       null,                      null),
  (:store, '+51938700003', 'volvio-a-escribir',      'hot',  'nuevo', now() - interval '120 days', now() - interval '10 days', null,                      null),
  (:store, '+51938700004', 'carrito-reciente',       'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/38701'),
  (:store, '+51938700005', 'carrito-viejo',          'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/38702'),
  (:store, '+51938700006', 'carrito-futuro',         'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/38703'),
  (:store, '+51938700007', 'carrito-de-otro-lado',   'open', 'nuevo', now() - interval '120 days', null,                       null,                      'gid://shopify/DraftOrder/99999'),
  (:store, '+51938700008', 'cita-futura',            'open', 'nuevo', now() - interval '120 days', null,                       now() + interval '1 day',  null),
  (:store, '+51938700009', 'cita-vencida',           'open', 'nuevo', now() - interval '120 days', null,                       now() - interval '2 days', null),
  (:store, '+51938700010', 'sin-fechas',             'open', 'nuevo', null,                        null,                       null,                      null),
  (:store, '+51938700011', 'sin-fechas-con-carrito', 'open', 'nuevo', null,                        null,                       null,                      'gid://shopify/DraftOrder/38702'),
  (:store, '+51938700012', 'yape-callado',           'open', 'yape_por_verificar', now() - interval '120 days', null,           null,                      null),
  (:store, '+51938700013', 'ganado-callado',         'won',  'pedido_generado', now() - interval '120 days', null,              null,                      null);

-- 1. Sin sesión (el servidor): la regla de la 0369 escrita a mano, lead por lead.
do $$
declare
  v_store uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  r record;
  v_alive text;
  v_0369 text;
  v_plan text := '';
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Lima') at time zone 'America/Lima';
begin
  select string_agg(name, ',' order by name) filter (where public.queue_alive(l)),
         string_agg(name, ',' order by name) filter (where case
           when next_followup_at >= v_today then true
           when coalesce(greatest(first_seen_at, last_inbound_at) >= v_today - interval '96 days', true) then true
           when draft_order_gid is null then false
           else exists (select 1 from public.draft_orders d
                        where d.store_id = l.store_id and d.draft_order_gid = l.draft_order_gid and d.created_at <= now()
                          and d.created_at >= v_today - interval '96 days')
         end)
    into v_alive, v_0369
    from leads l where store_id = v_store and category in ('open', 'hot') and status <> 'yape_por_verificar';
  if v_alive is distinct from 'carrito-reciente,cita-futura,reciente,sin-fechas,sin-fechas-con-carrito,volvio-a-escribir' then
    raise exception 'queue_alive con la 0387: %', v_alive;
  end if;
  if v_0369 is distinct from v_alive then
    raise exception 'la 0387 (%) no dice lo mismo que la regla de la 0369 (%)', v_alive, v_0369;
  end if;
  if not private.lead_queue_cart_alive(v_store, 'gid://shopify/DraftOrder/38701', now())
     or private.lead_queue_cart_alive(v_store, 'gid://shopify/DraftOrder/38702', now())
     or private.lead_queue_cart_alive(v_store, 'gid://shopify/DraftOrder/38703', now()) then
    raise exception 'private.lead_queue_cart_alive: solo cuenta el carrito de los últimos 96 días y no uno del futuro';
  end if;

  select * into r from public.lead_queue_counts(v_store, now() - interval '24 hours', now());
  if r.por_llamar <> 6 then raise exception 'por_llamar % (esperado 6)', r.por_llamar; end if;
  if r.sin_llamar <> 5 then raise exception 'sin_llamar % (esperado 5)', r.sin_llamar; end if;

  -- Sigue incrustada: el plan no llama a lead_queue_alive y el carrito va por la función privada.
  for r in execute 'explain (verbose, costs off) select count(*) from public.leads l where public.queue_alive(l)' loop
    v_plan := v_plan || r."QUERY PLAN" || E'\n';
  end loop;
  if v_plan ~ 'lead_queue_alive\(' or v_plan ~ 'queue_alive\(l' then
    raise exception 'queue_alive no se incrustó: %', v_plan;
  end if;
  if v_plan !~ 'ELSE private\.lead_queue_cart_alive\(' then
    raise exception 'el carrito no va por private.lead_queue_cart_alive: %', v_plan;
  end if;
end $$;

-- 2. Con la sesión de la usuaria A (ve la tienda A): la misma cola, con el
--    carrito reciente adentro aunque `draft_orders` tenga RLS.
set request.test_uid = '00000000-0000-0000-0000-00000000000a';
set role authenticated;
do $$
declare v_alive text;
begin
  select string_agg(name, ',' order by name) filter (where public.queue_alive(l))
    into v_alive
    from leads l where store_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and category in ('open', 'hot') and status <> 'yape_por_verificar';
  if v_alive is distinct from 'carrito-reciente,cita-futura,reciente,sin-fechas,sin-fechas-con-carrito,volvio-a-escribir' then
    raise exception 'con la sesión de A la cola cambió: %', v_alive;
  end if;
end $$;
reset role;

-- 3. Con la sesión de la usuaria B (no ve la tienda A): la RLS de `leads` sigue
--    mandando, no ve ningún lead de A.
set request.test_uid = '00000000-0000-0000-0000-00000000000b';
set role authenticated;
do $$
begin
  if (select count(*) from leads l where store_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and public.queue_alive(l)) <> 0 then
    raise exception 'B ve leads de la tienda A';
  end if;
end $$;
reset role;

-- 4. Dónde y cómo vive la búsqueda del carrito, y quién la ejecuta.
do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname = 'lead_queue_cart_alive'
                   and p.prosecdef and p.proconfig @> array['search_path=public']) then
    raise exception 'private.lead_queue_cart_alive debe ser SECURITY DEFINER con search_path=public';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('lead_queue_alive', 'queue_alive')
               and (p.proconfig is not null or p.prosecdef)) then
    raise exception 'lead_queue_alive y queue_alive siguen sin SET y sin security definer, para incrustarse';
  end if;
  if has_function_privilege('anon', 'private.lead_queue_cart_alive(uuid,text,timestamptz)', 'execute')
     or has_schema_privilege('anon', 'private', 'usage') then
    raise exception 'anon no debe llegar a private';
  end if;
  if not has_function_privilege('authenticated', 'private.lead_queue_cart_alive(uuid,text,timestamptz)', 'execute')
     or not has_function_privilege('service_role', 'private.lead_queue_cart_alive(uuid,text,timestamptz)', 'execute') then
    raise exception 'la lista (authenticated) y el servidor (service_role) deben poder buscar el carrito';
  end if;
end $$;

-- 5. Dos veces es una.
\ir ../../db/migrations/0387_lead_queue_cart_alive_private.sql

do $$
begin
  if (select por_llamar from public.lead_queue_counts('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now() - interval '24 hours', now())) <> 6 then
    raise exception 'la 0387 aplicada dos veces cambió los conteos';
  end if;
end $$;

delete from leads where store_id = :store;
delete from draft_orders where store_id = :store and shopify_draft_order_id in ('38701', '38702', '38703');
