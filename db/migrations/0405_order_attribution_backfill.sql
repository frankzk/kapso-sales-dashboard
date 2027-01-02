-- ============================================================================
-- 0405_order_attribution_backfill.sql — el origen de los pedidos que ya estaban
-- (desde el 01-12-2026), para que el agente pueda comparar con los últimos días
-- desde el primer uso. MOM §42.19.
--
-- Va aparte de la 0404 a propósito: el disparador ya está puesto, así que no se
-- pierde ningún pedido entre las dos, y esta lectura larga no tiene bloqueada la
-- tabla `orders`. Solo lee `orders` y agrega filas que faltan: correrla otra vez
-- no cambia nada.
-- ============================================================================

insert into public.order_attribution
      (order_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, source_type, landing_url, referrer, ctwa_ad_id)
select o.id, f.utm_source, f.utm_medium, f.utm_campaign, f.utm_content, f.utm_term, f.utm_id, f.source_type, f.landing_url, f.referrer, f.ctwa_ad_id
  from public.orders o
 cross join lateral public.order_attribution_fields(o.raw) f
 where o.created_at >= timestamptz '2026-12-01 00:00-05'
   and coalesce(f.utm_source, f.utm_medium, f.utm_campaign, f.utm_content, f.utm_id, f.source_type, f.landing_url, f.referrer, f.ctwa_ad_id) is not null
on conflict (order_id) do nothing;

analyze public.order_attribution;
