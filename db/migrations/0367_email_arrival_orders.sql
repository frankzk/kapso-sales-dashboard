-- ============================================================================
-- 0367_email_arrival_orders.sql — Los pedidos que llegaron por un correo, para
-- el Consolidado (MOM §17.4, «Ventas web que llegaron por un correo»).
--
-- POR QUÉ. El owner, mirando «Fuente de las ventas del bot» (05-12-2026): «aquí
-- faltaría añadir email marketing… ya aparece en el drawer del master de
-- pedidos». La ficha dice «Llegó por: Correo · black_friday_2026» leyendo las
-- marcas del enlace (`utm_*`) que el pedido trae en `raw.note_attributes`
-- (`orderArrival`, lib/order-origin.ts). Esos pedidos entraron por el
-- formulario de la web, no por el bot: el panel no los ve. El owner eligió una
-- línea aparte debajo de la tabla, sin sumarlos a las ventas del bot.
--
-- POR QUÉ NO `orders.utm_meta` (0156). Esa columna solo se llena si el pedido
-- trae `utm_id`, y el enlace de un correo no lo trae.
--
-- POR QUÉ UN ÍNDICE. Leer `raw` de los pedidos del periodo para buscar la marca
-- costó 420 ms y 90.000 bloques por carga (30 días, dos tiendas, 8.904
-- pedidos para devolver 8). El Consolidado ya se saturó por lecturas así. El
-- índice parcial solo guarda los pedidos con marca de correo: unos KB.
--
-- 1. `order_arrival_is_email(raw)`: la regla de `orderArrival` para «Correo»,
--    sobre `raw.note_attributes` ({name|key, value}, con o sin «_» delante):
--    `utm_source` es un remitente de correo (resend, klaviyo, mailchimp, brevo,
--    sendinblue, email, newsletter) o `utm_medium` dice e-mail/newsletter. Lo
--    vigila test/email-arrival.test.ts contra `EMAIL_SOURCES`. No lee
--    `landing_site` (Shopify): 8 pedidos de 45.509 lo traen con `utm_` y
--    ninguna tienda activa es Shopify. plpgsql: no se incrusta en la consulta,
--    así la condición es idéntica a la del índice.
-- 2. El índice parcial.
-- 3. `pedidos_llegados_por_correo(tiendas, desde, hasta)`: lo que necesita la
--    línea, con RLS (invoker): pedido, fecha, monto, reembolso, anulación,
--    etiquetas y campaña. Tope de 2.000 filas por llamada.
--
-- Solo lectura sobre los pedidos: no escribe ni cambia ninguno. Se puede correr
-- dos veces.
-- ============================================================================

create or replace function public.order_arrival_is_email(p_raw jsonb)
returns boolean
language plpgsql
immutable
parallel safe
set search_path = pg_catalog, pg_temp
as $$
declare
  v_attrs jsonb := case when jsonb_typeof(p_raw -> 'note_attributes') = 'array' then p_raw -> 'note_attributes' else '[]'::jsonb end;
begin
  return exists (
    select 1
    from jsonb_array_elements(v_attrs) a,
      lateral (select lower(regexp_replace(coalesce(a ->> 'name', a ->> 'key', ''), '^_', '')) as k,
                      lower(btrim(coalesce(a ->> 'value', ''))) as v) x
    where (x.k = 'utm_source' and x.v in ('resend', 'klaviyo', 'mailchimp', 'brevo', 'sendinblue', 'email', 'newsletter'))
       or (x.k = 'utm_medium' and (x.v ~ '(^|[^a-z])e-?mail([^a-z]|$)' or x.v ~ 'newsletter'))
  );
end;
$$;

revoke all on function public.order_arrival_is_email(jsonb) from public, anon;
grant execute on function public.order_arrival_is_email(jsonb) to authenticated, service_role;

create index if not exists orders_email_arrival_idx
  on public.orders (store_id, created_at)
  where public.order_arrival_is_email(raw);

create or replace function public.pedidos_llegados_por_correo(p_tiendas uuid[], p_desde timestamptz, p_hasta timestamptz)
returns table (
  id uuid,
  store_id uuid,
  name text,
  created_at timestamptz,
  total_amount numeric,
  total_refunded numeric,
  cancelled_at timestamptz,
  tags text[],
  campaign text
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select o.id, o.store_id, o.name, o.created_at, o.total_amount, o.total_refunded, o.cancelled_at, o.tags,
    (select nullif(btrim(a ->> 'value'), '')
       from jsonb_array_elements(case when jsonb_typeof(o.raw -> 'note_attributes') = 'array' then o.raw -> 'note_attributes' else '[]'::jsonb end) a
      where lower(regexp_replace(coalesce(a ->> 'name', a ->> 'key', ''), '^_', '')) = 'utm_campaign'
      limit 1) as campaign
  from public.orders o
  where o.store_id = any(p_tiendas)
    and o.created_at >= p_desde
    and o.created_at < p_hasta
    and public.order_arrival_is_email(o.raw)
  order by o.created_at desc
  limit 2000
$$;

revoke all on function public.pedidos_llegados_por_correo(uuid[], timestamptz, timestamptz) from public, anon;
grant execute on function public.pedidos_llegados_por_correo(uuid[], timestamptz, timestamptz) to authenticated, service_role;

comment on function public.pedidos_llegados_por_correo(uuid[], timestamptz, timestamptz) is
  'Pedidos cuyo enlace traía la marca de un correo (utm_source remitente de correo o utm_medium e-mail), para la línea «Ventas web que llegaron por un correo» del Consolidado (MOM §17.4). Con RLS. Usa orders_email_arrival_idx.';
