-- ============================================================================
-- 0393_email_flows_late.sql — Flujos de correo: el formulario que llega tarde
-- también entra (27-12-2026, MOM §46.8).
--
-- `email_flow_tick` solo miraba formularios con actividad en las últimas 3 horas.
-- La cola de la tienda llegó a avisar con 5 horas de atraso: esos formularios
-- nunca habrían entrado a «Sin pedido». Ahora mira 14 horas.
--
-- Solo cambia la función. No inscribe a nadie ni manda ningún correo.
-- ============================================================================

create or replace function public.email_flow_tick(p_store uuid, p_exclude_domains text[] default '{}')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org     uuid;
  v_sin     timestamptz;
  v_con     timestamptz;
  v_last    timestamptz;
  v_since   timestamptz;
  v_stopped integer := 0;
  v_sin_n   integer := 0;
  v_con_n   integer := 0;
begin
  select org_id into v_org from stores where id = p_store;
  select max(enabled_at) filter (where flow = 'sin_pedido'),
         max(enabled_at) filter (where flow = 'con_pedido'),
         min(coalesce(last_run_at, enabled_at))
    into v_sin, v_con, v_last
    from email_flow_settings
   where store_id = p_store and enabled;
  if v_org is null or v_last is null then
    return jsonb_build_object('sin_pedido', 0, 'con_pedido', 0, 'detenidos', 0);
  end if;
  -- Lo que tuvo actividad desde la última pasada, con 14 horas de traslape: la tienda puede avisar de un formulario con
  -- horas de atraso (el 27-12-2026, 5 horas). Pasadas 14, el primer correo ya no saldría (`lateHours`). Hasta 3 días.
  v_since := greatest(v_last - interval '14 hours', now() - interval '3 days');

  -- 1. Entran a «sin pedido» los formularios a medias de quien aceptó ofertas y no pidió desde el día anterior.
  if v_sin is not null then
    with formularios as materialized (
      select distinct on (lower(btrim(d.raw->'body'->'cliente'->>'email')))
             d.draft_order_gid as gid,
             lower(btrim(d.raw->'body'->'cliente'->>'email')) as email,
             d.customer_phone as phone,
             nullif(btrim(d.customer_name), '') as name,
             greatest(d.created_at, d.updated_at) as anchor_at
        from draft_orders d
       where d.store_id = p_store
         and d.platform = 'woocommerce'
         and d.status = 'open'
         and d.updated_at >= greatest(v_since, v_sin)
         and d.created_at >= v_sin
         and d.customer_phone is not null
         and d.raw->'body'->'cliente'->'suscripcion' = 'true'::jsonb
         and d.raw->'body'->>'recuperacion' like '%#cod-recuperar=%'
       order by lower(btrim(d.raw->'body'->'cliente'->>'email')), greatest(d.created_at, d.updated_at) desc
    ), nuevos as (
      insert into email_flow_enrollments (org_id, store_id, flow, source_key, email, phone, name, anchor_at, had_orders, next_at)
      select v_org, p_store, 'sin_pedido', f.gid, f.email, f.phone, f.name, f.anchor_at,
             exists (select 1 from orders o where o.store_id = p_store and o.customer_phone = f.phone)
               or exists (select 1 from shopify_history_orders h where h.store_id = p_store and h.email is not null and lower(trim(h.email)) = f.email),
             f.anchor_at + interval '1 hour'
        from formularios f
       where email_flow_email_ok(f.email, p_exclude_domains)
         and not exists (select 1 from orders o where o.store_id = p_store and o.customer_phone = f.phone and o.created_at >= f.anchor_at - interval '1 day')
         and not exists (select 1 from email_opt_outs x where x.store_id = p_store and x.email = f.email)
         and not exists (select 1 from contact_opt_outs x where x.store_id = p_store and x.phone = f.phone)
         and not exists (select 1 from email_flow_enrollments e where e.store_id = p_store and e.flow = 'sin_pedido' and e.email = f.email and e.created_at > now() - interval '30 days')
         and not exists (select 1 from email_flow_enrollments e where e.store_id = p_store and e.flow = 'sin_pedido' and e.phone = f.phone and e.created_at > now() - interval '30 days')
      on conflict (store_id, flow, source_key) do nothing
      returning 1
    )
    select count(*) into v_sin_n from nuevos;
  end if;

  -- 2. Quien ya pidió sale de «sin pedido», por celular o por correo. Va después de inscribir: quien entra en esta
  --    misma pasada y ya pidió con otro celular sale antes de recibir nada.
  with recientes as materialized (
    select o.customer_phone as phone, email_flow_order_email(o.raw) as email, o.created_at
      from orders o
     where o.store_id = p_store and o.created_at >= v_since
  ), fuera as (
    update email_flow_enrollments e
       set status = 'detenido', stop_reason = 'pidio', updated_at = now()
     where e.store_id = p_store and e.flow = 'sin_pedido' and e.status = 'activo'
       and exists (
         select 1 from recientes r
          where r.created_at >= e.anchor_at - interval '1 day'
            and (r.phone = e.phone or r.email = e.email)
       )
    returning 1
  )
  select count(*) into v_stopped from fuera;

  -- 3. Entran a «con pedido» los pedidos web con correo de quien aceptó ofertas.
  if v_con is not null then
    with pedidos as materialized (
      select o.id, o.created_at, o.customer_phone as phone, email_flow_order_email(o.raw) as email,
             nullif(btrim(coalesce(o.raw->'woo'->'billing'->>'first_name', '')), '') as name
        from orders o
       where o.store_id = p_store
         and o.platform = 'woocommerce'
         and o.created_at >= greatest(v_since, v_con)
         and o.cancelled_at is null
         and email_flow_order_subscribed(o.raw)
    ), unicos as (
      select distinct on (email) * from pedidos where email is not null order by email, created_at desc
    ), nuevos as (
      insert into email_flow_enrollments (org_id, store_id, flow, source_key, email, phone, name, anchor_at, next_at)
      select v_org, p_store, 'con_pedido', u.id::text, u.email, u.phone, u.name, u.created_at, u.created_at + interval '1 hour'
        from unicos u
       where email_flow_email_ok(u.email, p_exclude_domains)
         and not exists (select 1 from email_opt_outs x where x.store_id = p_store and x.email = u.email)
         and not exists (select 1 from contact_opt_outs x where x.store_id = p_store and x.phone = u.phone)
         and not exists (select 1 from email_flow_enrollments e where e.store_id = p_store and e.flow = 'con_pedido' and e.email = u.email and e.created_at > now() - interval '45 days')
      on conflict (store_id, flow, source_key) do nothing
      returning 1
    )
    select count(*) into v_con_n from nuevos;
  end if;

  update email_flow_settings set last_run_at = now() where store_id = p_store and enabled;
  return jsonb_build_object('sin_pedido', v_sin_n, 'con_pedido', v_con_n, 'detenidos', v_stopped);
end;
$$;

revoke all on function public.email_flow_tick(uuid, text[]) from public, anon, authenticated;
grant execute on function public.email_flow_tick(uuid, text[]) to service_role;
