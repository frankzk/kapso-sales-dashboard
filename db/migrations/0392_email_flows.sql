-- ============================================================================
-- 0392_email_flows.sql — Flujos de correo «sin pedido» y «con pedido»
-- (owner, 27-12-2026: «Podemos implementar flujos de bienvenida… separando si es
-- que ha hecho pedido o no»; «Armar con 10%». MOM §46.8).
--
-- 1. `email_flow_settings`: por tienda y flujo, encendido o apagado. NACE
--    APAGADO: aplicar esta migración no manda ningún correo.
-- 2. `email_flow_enrollments`: cada persona en un flujo (un formulario a medias o
--    un pedido), con el paso que sigue y cuándo.
-- 3. `email_flow_sends`: un correo por inscripción y paso (la llave única evita
--    mandar dos veces el mismo).
-- 4. `email_opt_outs`: quien pidió no recibir más correos de una tienda.
-- 5. `resend_settings.flow_daily_cap`: tope de correos de los flujos por día. 90 de
--    fábrica, porque el plan gratis de Resend permite 100 al día.
-- 6. `email_flow_tick(tienda, dominios)`: inscribe a los nuevos y detiene a quien
--    ya pidió. La corre el cron antes de enviar; no manda nada.
--
-- Aditiva. Sin ella, la página dice «Falta la migración 0392» y el cron no hace
-- nada.
-- ============================================================================

create table if not exists public.email_flow_settings (
  store_id    uuid not null references public.stores(id) on delete cascade,
  flow        text not null,
  org_id      uuid not null references public.organizations(id) on delete cascade,
  enabled     boolean not null default false,
  enabled_at  timestamptz,
  last_run_at timestamptz,
  updated_by  uuid references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (store_id, flow)
);
alter table public.email_flow_settings drop constraint if exists email_flow_settings_flow_check;
alter table public.email_flow_settings add constraint email_flow_settings_flow_check
  check (flow in ('sin_pedido', 'con_pedido'));
alter table public.email_flow_settings drop constraint if exists email_flow_settings_enabled_check;
alter table public.email_flow_settings add constraint email_flow_settings_enabled_check
  check (not enabled or enabled_at is not null);

create table if not exists public.email_flow_enrollments (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations(id) on delete cascade,
  store_id      uuid not null references public.stores(id) on delete cascade,
  flow          text not null,
  -- `draft_orders.draft_order_gid` (sin pedido) u `orders.id` (con pedido).
  source_key    text not null,
  email         text not null,
  phone         text,
  name          text,
  -- La última actividad del formulario, o la hora del pedido.
  anchor_at     timestamptz not null,
  -- Ya había comprado antes: en «sin pedido» recibe solo el recordatorio.
  had_orders    boolean not null default false,
  status        text not null default 'activo',
  stop_reason   text,
  next_step     smallint not null default 1,
  next_at       timestamptz not null,
  opt_out_token uuid not null default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.email_flow_enrollments drop constraint if exists email_flow_enrollments_flow_check;
alter table public.email_flow_enrollments add constraint email_flow_enrollments_flow_check
  check (flow in ('sin_pedido', 'con_pedido'));
alter table public.email_flow_enrollments drop constraint if exists email_flow_enrollments_status_check;
alter table public.email_flow_enrollments add constraint email_flow_enrollments_status_check
  check (status in ('activo', 'terminado', 'detenido'));
create unique index if not exists email_flow_enrollments_source_uidx
  on public.email_flow_enrollments (store_id, flow, source_key);
create unique index if not exists email_flow_enrollments_token_uidx
  on public.email_flow_enrollments (opt_out_token);
create index if not exists email_flow_enrollments_due_idx
  on public.email_flow_enrollments (store_id, next_at) where status = 'activo';
create index if not exists email_flow_enrollments_email_idx
  on public.email_flow_enrollments (store_id, flow, email, created_at desc);
create index if not exists email_flow_enrollments_phone_idx
  on public.email_flow_enrollments (store_id, flow, phone, created_at desc);

create table if not exists public.email_flow_sends (
  id            uuid primary key default gen_random_uuid(),
  enrollment_id uuid not null references public.email_flow_enrollments(id) on delete cascade,
  org_id        uuid not null references public.organizations(id) on delete cascade,
  store_id      uuid not null references public.stores(id) on delete cascade,
  flow          text not null,
  step          smallint not null,
  -- reservado: se va a mandar; enviado: Resend lo aceptó; fallido: Resend lo rechazó.
  status        text not null default 'reservado',
  resend_id     text,
  error         text,
  created_at    timestamptz not null default now(),
  sent_at       timestamptz
);
alter table public.email_flow_sends drop constraint if exists email_flow_sends_status_check;
alter table public.email_flow_sends add constraint email_flow_sends_status_check
  check (status in ('reservado', 'enviado', 'fallido'));
create unique index if not exists email_flow_sends_step_uidx
  on public.email_flow_sends (enrollment_id, step);
create index if not exists email_flow_sends_org_day_idx
  on public.email_flow_sends (org_id, created_at desc);

create table if not exists public.email_opt_outs (
  store_id   uuid not null references public.stores(id) on delete cascade,
  email      text not null,
  source     text not null default 'correo',
  created_at timestamptz not null default now(),
  primary key (store_id, email)
);

alter table public.resend_settings add column if not exists flow_daily_cap integer not null default 90;
alter table public.resend_settings drop constraint if exists resend_settings_flow_daily_cap_check;
alter table public.resend_settings add constraint resend_settings_flow_daily_cap_check
  check (flow_daily_cap between 0 and 20000);

comment on table public.email_flow_settings is 'Flujos de correo (0392, MOM §46.8): encendido por tienda y flujo. Nace apagado. Solo servidor.';
comment on table public.email_flow_enrollments is 'Flujos de correo (0392): cada persona en un flujo, con su próximo paso. Lleva correos y celulares: solo servidor.';
comment on table public.email_flow_sends is 'Flujos de correo (0392): un correo por inscripción y paso. Solo servidor.';
comment on table public.email_opt_outs is 'Correos que pidieron no recibir más de una tienda (0392). Solo servidor.';

-- Llevan correos de clientes: ninguna se lee desde el navegador.
alter table public.email_flow_settings enable row level security;
alter table public.email_flow_enrollments enable row level security;
alter table public.email_flow_sends enable row level security;
alter table public.email_opt_outs enable row level security;
revoke all on public.email_flow_settings, public.email_flow_enrollments, public.email_flow_sends, public.email_opt_outs from anon, authenticated;
grant all on public.email_flow_settings, public.email_flow_enrollments, public.email_flow_sends, public.email_opt_outs to service_role;

-- El correo de un pedido web, en minúsculas; null si no dejó.
create or replace function public.email_flow_order_email(p_raw jsonb)
returns text language sql immutable set search_path = '' as $$
  select nullif(lower(btrim(coalesce(
    nullif(p_raw->'woo'->'billing'->>'email', ''),
    nullif(p_raw->>'contact_email', ''),
    nullif(p_raw->'customer'->>'email', '')
  ))), '');
$$;

-- ¿Marcó la casilla de novedades y ofertas al pedir? (COD Core, `_cod_suscripcion`).
create or replace function public.email_flow_order_subscribed(p_raw jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(p_raw->'woo'->'meta_data') = 'array' then p_raw->'woo'->'meta_data' else '[]'::jsonb end) m
     where m->>'key' = '_cod_suscripcion' and m->>'value' = 'yes'
  );
$$;

-- Un correo que se puede usar: con forma de correo y sin un dominio mal escrito.
create or replace function public.email_flow_email_ok(p_email text, p_exclude_domains text[])
returns boolean language sql immutable set search_path = '' as $$
  select p_email ~ '^[a-z0-9._%+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$'
     and not (split_part(p_email, '@', 2) = any (coalesce(p_exclude_domains, '{}'::text[])));
$$;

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
  -- Lo que entró desde la última pasada, con 3 horas de traslape (un aviso que llegó tarde), hasta 3 días.
  v_since := greatest(v_last - interval '3 hours', now() - interval '3 days');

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

-- Las cifras de la pantalla: enviados por paso en 30 días, y cuántos pidieron después de recibir al menos un correo.
create or replace function public.email_flow_stats(p_org uuid)
returns table (store_id uuid, flow text, step smallint, sent bigint, active bigint, ordered bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.store_id, s.flow, s.step, count(*) filter (where s.status = 'enviado'), 0::bigint, 0::bigint
    from email_flow_sends s
   where s.org_id = p_org and s.created_at > now() - interval '30 days'
   group by 1, 2, 3
  union all
  select e.store_id, e.flow, 0::smallint, 0::bigint,
         count(*) filter (where e.status = 'activo'),
         count(*) filter (where e.stop_reason = 'pidio' and exists (
           select 1 from email_flow_sends s where s.enrollment_id = e.id and s.status = 'enviado'))
    from email_flow_enrollments e
   where e.org_id = p_org and (e.status = 'activo' or e.created_at > now() - interval '30 days')
   group by 1, 2;
$$;

revoke all on function public.email_flow_order_email(jsonb) from public, anon, authenticated;
revoke all on function public.email_flow_order_subscribed(jsonb) from public, anon, authenticated;
revoke all on function public.email_flow_email_ok(text, text[]) from public, anon, authenticated;
revoke all on function public.email_flow_tick(uuid, text[]) from public, anon, authenticated;
revoke all on function public.email_flow_stats(uuid) from public, anon, authenticated;
grant execute on function public.email_flow_order_email(jsonb) to service_role;
grant execute on function public.email_flow_order_subscribed(jsonb) to service_role;
grant execute on function public.email_flow_email_ok(text, text[]) to service_role;
grant execute on function public.email_flow_tick(uuid, text[]) to service_role;
grant execute on function public.email_flow_stats(uuid) to service_role;
