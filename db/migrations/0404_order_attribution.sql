-- ============================================================================
-- 0404_order_attribution.sql — de dónde vino cada pedido, al alcance del agente
-- (owner, 01-01-2027: «datos para CPA intradía y surf scaling»; MOM §42.19).
--
-- QUÉ PASABA. La web guarda en el pedido las marcas del enlace (`utm_*`), pero
-- Kapta solo las tenía a mano en `orders.utm_meta` (0156), que queda vacía si
-- falta `utm_id`. La plantilla de TikTok de Kenku no lo manda: del 18 al
-- 31-12-2026, los pedidos de «CBO Instinto» y «CBO GC HAIR + 2912» traían su
-- campaña y su anuncio y ningún panel los veía.
--
-- QUÉ AGREGA.
--   1. `order_attribution`: una fila por pedido con alguna señal de origen. Sale
--      de `orders.raw` y NO guarda datos de la clienta: las direcciones de
--      entrada y de referencia van sin lo que sigue al «?».
--   2. Un disparador en `orders` que la mantiene. Si falla, avisa en el registro
--      y el pedido se guarda igual: perder un origen no puede costar un pedido.
--   3. `agent_order_sales(tienda, desde, hasta, con_productos)`: los pedidos de
--      esos días de Lima ya contados, para `pedidos_resumen`.
--
-- POR QUÉ UNA TABLA Y NO CAMBIAR `utm_meta`. Es una columna generada: cambiar su
-- regla reescribe toda `orders` con la tabla bloqueada. Y leer `raw` en cada
-- consulta cuesta segundos (0156). `utm_meta` y sus paneles siguen igual.
--
-- Idempotente. No cambia `orders` ni ningún otro dato. Lo anterior a esta
-- migración lo llena la 0405.
-- ============================================================================

set lock_timeout = '5s';

create table if not exists public.order_attribution (
  order_id      uuid primary key references public.orders(id) on delete cascade,
  utm_source    text,
  utm_medium    text,
  utm_campaign  text,
  utm_content   text,
  utm_term      text,
  utm_id        text,
  -- Lo que decidió WooCommerce: utm, organic, referral, typein (directo), admin…
  source_type   text,
  landing_url   text,
  referrer      text,
  -- El anuncio de un clic a WhatsApp (pedidos del bot).
  ctwa_ad_id    text,
  updated_at    timestamptz not null default now()
);

alter table public.order_attribution enable row level security;
revoke all on public.order_attribution from public, anon, authenticated;
grant select, insert, update, delete on public.order_attribution to service_role;

comment on table public.order_attribution is
  'De dónde vino cada pedido (utm_*, entrada, referencia), sacado de orders.raw por un disparador. Sin datos de la clienta. Solo el servidor. Un pedido sin fila no traía ninguna señal. MOM §42.19.';

-- Las señales de un `raw`, tal como llegaron (sin decodificar: lo hace lib/order-attribution.ts).
create or replace function public.order_attribution_fields(p_raw jsonb)
returns table (
  utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text, utm_id text,
  source_type text, landing_url text, referrer text, ctwa_ad_id text
)
language sql
immutable
set search_path = public, pg_temp
as $$
  with notes as (
    select lower(ltrim(a ->> 'name', '_')) as k, nullif(left(btrim(a ->> 'value'), 500), '') as v
      from jsonb_array_elements(
             case when jsonb_typeof(p_raw -> 'note_attributes') = 'array' then p_raw -> 'note_attributes' else '[]'::jsonb end) a
     where jsonb_typeof(a) = 'object'
  ), meta as (
    select a ->> 'key' as k, nullif(left(btrim(a ->> 'value'), 500), '') as v
      from jsonb_array_elements(
             case when jsonb_typeof(p_raw -> 'woo' -> 'meta_data') = 'array' then p_raw -> 'woo' -> 'meta_data' else '[]'::jsonb end) a
     where jsonb_typeof(a) = 'object' and a ->> 'key' like '\_wc\_order\_attribution\_%'
  ), n as (
    select max(v) filter (where k = 'utm_source')   as utm_source,
           max(v) filter (where k = 'utm_medium')   as utm_medium,
           max(v) filter (where k = 'utm_campaign') as utm_campaign,
           max(v) filter (where k = 'utm_content')  as utm_content,
           max(v) filter (where k = 'utm_term')     as utm_term,
           max(v) filter (where k = 'utm_id')       as utm_id,
           max(v) filter (where k = 'ctwa_ad_id')   as ctwa_ad_id
      from notes
  ), m as (
    select max(v) filter (where k = '_wc_order_attribution_source_type')   as source_type,
           max(v) filter (where k = '_wc_order_attribution_session_entry') as entry,
           max(v) filter (where k = '_wc_order_attribution_referrer')      as referrer
      from meta
  )
  select n.utm_source, n.utm_medium, n.utm_campaign, n.utm_content, n.utm_term, n.utm_id,
         m.source_type,
         nullif(regexp_replace(coalesce(m.entry, p_raw ->> 'landing_site', ''), '[?#].*$', ''), ''),
         nullif(regexp_replace(coalesce(m.referrer, p_raw ->> 'referring_site', ''), '[?#].*$', ''), ''),
         n.ctwa_ad_id
    from n, m;
$$;

create or replace function public.orders_attribution_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.order_attribution as t
        (order_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, source_type, landing_url, referrer, ctwa_ad_id)
  select new.id, f.utm_source, f.utm_medium, f.utm_campaign, f.utm_content, f.utm_term, f.utm_id, f.source_type, f.landing_url, f.referrer, f.ctwa_ad_id
    from public.order_attribution_fields(new.raw) f
   where coalesce(f.utm_source, f.utm_medium, f.utm_campaign, f.utm_content, f.utm_id, f.source_type, f.landing_url, f.referrer, f.ctwa_ad_id) is not null
  on conflict (order_id) do update
     set utm_source = excluded.utm_source, utm_medium = excluded.utm_medium, utm_campaign = excluded.utm_campaign,
         utm_content = excluded.utm_content, utm_term = excluded.utm_term, utm_id = excluded.utm_id,
         source_type = excluded.source_type, landing_url = excluded.landing_url, referrer = excluded.referrer,
         ctwa_ad_id = excluded.ctwa_ad_id, updated_at = now()
   -- La sincronización reescribe el mismo pedido muchas veces al día: sin cambios no se escribe nada.
   where (t.utm_source, t.utm_medium, t.utm_campaign, t.utm_content, t.utm_term, t.utm_id, t.source_type, t.landing_url, t.referrer, t.ctwa_ad_id)
         is distinct from
         (excluded.utm_source, excluded.utm_medium, excluded.utm_campaign, excluded.utm_content, excluded.utm_term, excluded.utm_id,
          excluded.source_type, excluded.landing_url, excluded.referrer, excluded.ctwa_ad_id);
  return null;
exception when others then
  raise warning 'order_attribution %: %', new.id, sqlerrm;
  return null;
end;
$$;

drop trigger if exists orders_attribution_sync on public.orders;
create trigger orders_attribution_sync
  after insert or update of raw on public.orders
  for each row execute function public.orders_attribution_sync();

-- Los pedidos de una tienda en esos días de Lima (los dos incluidos).
--   sin productos: contados por día, hora, canal y marcas del enlace;
--   con productos: una fila por pedido con sus líneas (qué es «un producto» lo
--   decide lib/producto-cpa.ts, como en §17.8).
-- «Anulado» y «venta» son los de §17.4: cancelado en la tienda, y total − reembolsado
-- de los que no. «No entregado»: sin cancelar en la tienda, pero Kapta lo da por anulado.
-- «Entregado»: lo que dice Kapta (`general_status`).
create or replace function public.agent_order_sales(p_store uuid, p_from date, p_to date, p_lines boolean default false)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  t_from timestamptz := p_from::timestamp at time zone 'America/Lima';
  t_to   timestamptz := (p_to + 1)::timestamp at time zone 'America/Lima';
begin
  if p_to < p_from or p_to - p_from > 31 then
    raise exception 'agent_order_sales: rango inválido';
  end if;
  if p_lines then
    return (
      select coalesce(jsonb_agg(jsonb_build_object(
               'dia', (o.created_at at time zone 'America/Lima')::date,
               'anulado', o.cancelled_at is not null,
               'no_entregado', o.cancelled_at is null and m.general_status is not distinct from 'anulado',
               'entregado', m.general_status is not distinct from 'entregado',
               'neto', coalesce(o.total_amount, 0) - coalesce(o.total_refunded, 0),
               'lineas', o.line_items)), '[]'::jsonb)
        from public.orders o
        left join public.order_master m on m.order_id = o.id
       where o.store_id = p_store and o.created_at >= t_from and o.created_at < t_to);
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb)
      from (
        select (o.created_at at time zone 'America/Lima')::date                   as dia,
               extract(hour from o.created_at at time zone 'America/Lima')::int   as hora,
               m.sales_channel                                                    as canal,
               a.utm_source, a.utm_medium, a.utm_campaign, a.utm_content, a.utm_id, a.source_type,
               a.ctwa_ad_id, ad.campaign_id as ctwa_campaign_id, ad.campaign_name as ctwa_campaign,
               count(*)                                                           as creados,
               count(*) filter (where o.cancelled_at is not null)                 as anulados,
               count(*) filter (where o.cancelled_at is null and m.general_status = 'anulado') as no_entregados,
               count(*) filter (where m.general_status = 'entregado')             as entregados,
               coalesce(sum(coalesce(o.total_amount, 0) - coalesce(o.total_refunded, 0)) filter (where o.cancelled_at is null), 0) as ventas
          from public.orders o
          left join public.order_master m on m.order_id = o.id
          left join public.order_attribution a on a.order_id = o.id
          -- Un clic a WhatsApp dice el anuncio; su campaña la sabe `meta_ads`.
          left join public.meta_ads ad on ad.ad_id = a.ctwa_ad_id
         where o.store_id = p_store and o.created_at >= t_from and o.created_at < t_to
         group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
      ) g);
end;
$$;

revoke all on function public.order_attribution_fields(jsonb) from public, anon, authenticated;
revoke all on function public.orders_attribution_sync() from public, anon, authenticated;
revoke all on function public.agent_order_sales(uuid, date, date, boolean) from public, anon, authenticated;
grant execute on function public.order_attribution_fields(jsonb) to service_role;
grant execute on function public.agent_order_sales(uuid, date, date, boolean) to service_role;

comment on function public.agent_order_sales(uuid, date, date, boolean) is
  'Los pedidos de una tienda por día de Lima, ya contados, para pedidos_resumen (MOM §42.19). Hasta 32 días. Solo el servidor.';
