-- ============================================================================
-- 0389_lista_negra_todo_rechazo.sql — Lista negra automática: todo rechazo en
-- la puerta cuenta (MOM §41.11; owner 25-12-2026).
--
-- POR QUÉ. #KP214275: Aliclik avisó `REFUSED` el 23-12 a las 17:10, el pedido
-- se anuló y su cliente nunca entró en la lista. La 0334 decía «el rechazo es
-- el hecho», pero lo perdía de tres formas:
--   1. La 0326 no cuenta los pedidos con `cancelled_woocommerce`,
--      `legacy_shopify_sale_cancelled` o `woo_sale_ended_pending_return`, por
--      la mudanza de Shopify a WooCommerce. Desde noviembre esos hechos los
--      deja casi toda anulación normal, así que un rechazo anulado salía de la
--      cuenta.
--   2. Solo miraba lo que la guía dice HOY. GF Courier pasa de «Rechazada en
--      puerta» a «Devuelta» y el rechazo se perdía.
--   3. Las novedades 15 y 16 de Swayp («no ha comprado ningún producto», «ya no
--      desea el producto») no se miraban.
-- Medido el 25-12-2026: de unos 600 clientes que rechazaron y nunca recibieron
-- nada, unos 230 estaban fuera (sin contar Swayp). El owner: «Todo rechazo en la
-- puerta entra a lista negra».
--
-- QUÉ CAMBIA. Solo `pago_online_candidates`:
--   * `rej` suma la línea de tiempo (`courier_status` de Aliclik, GF Courier y
--     Swayp) y las novedades 15/16 de Swayp.
--   * Un pedido rechazado cuenta aunque tenga un hecho de anulación.
-- Lo demás sigue: cualquier entregado saca de la lista (0328), solo contra
-- entrega, 9 dígitos, y los pedidos anulados SIN rechazo siguen sin contar.
-- Es `pagoOnlineListOf` en lib/pago-online.ts.
--
-- No cambia datos. Correrla otra vez no cambia nada. La lista nueva aparece con
-- la corrida siguiente (05:00 de Lima, o «Calcular ahora»).
-- ============================================================================

create or replace function public.pago_online_candidates(p_org uuid)
returns table(phone text, failed integer, reason text, orders integer, emails text[], excepted boolean)
language sql stable
set search_path = public
as $$
  with st as materialized (select s.id from public.stores s where s.org_id = p_org),
  mig as materialized (
    select distinct ev.order_id from public.order_events ev join st on st.id = ev.store_id
    where ev.kind in ('cancelled_woocommerce', 'legacy_shopify_sale_cancelled', 'woo_sale_ended_pending_return')
  ),
  -- Los pedidos rechazados en la puerta: lo que dice hoy la guía o lo que dijo
  -- alguna vez (0389). El rechazo es un hecho: no se borra porque después la
  -- guía pase a devuelta o anulada.
  rej as materialized (
    -- El motorizado de Grupo GF (0334).
    select ev.order_id from public.order_events ev join st on st.id = ev.store_id
    where ev.kind = 'stop_reported' and ev.payload->>'outcome_reason' = 'rechazado'
    union
    -- La guía, hoy: `REFUSED` (Aliclik, GF Courier) o la novedad 15/16 de
    -- Swayp (`swaypLabelSaysRejection`).
    select sh.order_id from public.shipments sh join st on st.id = sh.store_id
    where sh.order_id is not null
      and (upper(btrim(split_part(coalesce(sh.reported_status, ''), ' · ', 1))) = 'REFUSED'
           or split_part(sh.reported_status, ':', 1) = 'REFUSED'
           or (sh.courier in ('fenix', 'swayp') and sh.reported_status ~ '^Swayp · .*\((15|16)\)\s*$'))
    union
    -- La guía, antes: la línea de tiempo guarda cada estado del courier.
    select ev.order_id from public.order_events ev join st on st.id = ev.store_id
    where ev.kind = 'courier_status' and ev.order_id is not null
      and ((ev.source = 'aliclik' and ev.note ~ ' · REFUSED( ·|\.|$)')
           or (ev.source = 'gf_courier' and ev.note like '% · Rechazada en puerta%')
           or (ev.source = 'fenix' and ev.note ~ '\((15|16)\)\.?\s*$'))
  ),
  h as materialized (
    select right(regexp_replace(coalesce(om.customer_phone, ''), '\D', '', 'g'), 9) as phone,
      count(*)::int as orders,
      count(*) filter (where om.general_status = 'devuelto')::int as devueltos,
      count(*) filter (where om.general_status = 'anulado')::int as anulados,
      count(*) filter (where exists (select 1 from rej where rej.order_id = om.order_id))::int as rechazos
    from public.order_master om join st on st.id = om.store_id
    where om.coverage in ('lima', 'provincia_cod')
      -- 0389: un pedido con hecho de anulación de la tienda no cuenta (0326),
      -- salvo que lo hayan rechazado en la puerta.
      and (not exists (select 1 from mig where mig.order_id = om.order_id)
           or exists (select 1 from rej where rej.order_id = om.order_id))
    group by 1
  ),
  -- 0328: «recibió» es cualquier pedido entregado del celular, sea cual sea su
  -- cobertura y aunque tenga un hecho de la migración.
  rcv as materialized (
    select distinct right(regexp_replace(coalesce(om.customer_phone, ''), '\D', '', 'g'), 9) as phone
    from public.order_master om join st on st.id = om.store_id
    where om.general_status = 'entregado'
  ),
  l as materialized (
    select h.phone,
      case when h.devueltos >= 1 then h.devueltos
           when h.rechazos >= 1 then h.rechazos
           else h.anulados end as failed,
      case when h.devueltos >= 1 then 'devuelto'
           when h.rechazos >= 1 then 'rechazo'
           else 'anulador' end as reason,
      h.orders
    from h
    where length(h.phone) = 9
      and not exists (select 1 from rcv where rcv.phone = h.phone)
      and (h.devueltos >= 1
           -- (C) 0334 y 0389: rechazó en la puerta al menos una vez.
           or h.rechazos >= 1
           -- (B) el anulador: 5 y 0,75, los mismos de lib/pago-online.ts.
           or (h.orders >= 5 and h.anulados::numeric >= 0.75 * h.orders))
  ),
  e as materialized (
    select right(regexp_replace(coalesce(o.customer_phone, ''), '\D', '', 'g'), 9) as phone,
      lower(btrim(coalesce(o.raw->'woo'->'billing'->>'email', o.raw->'billing'->>'email', o.raw->>'email'))) as email
    from public.orders o join st on st.id = o.store_id
    where coalesce(o.raw->'woo'->'billing'->>'email', o.raw->'billing'->>'email', o.raw->>'email') like '%@%'
  ),
  ev as materialized (
    select e.email, min(e.phone) as phone from e
    where e.email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' and length(e.email) <= 254 and length(e.phone) = 9
    group by e.email having count(distinct e.phone) = 1
  ),
  em as materialized (select ev.phone, array_agg(ev.email order by ev.email) as emails from ev group by ev.phone)
  select l.phone, l.failed, l.reason, l.orders, coalesce(em.emails, '{}'::text[]),
    exists (select 1 from public.pago_online_exceptions x where x.org_id = p_org and x.phone = l.phone and x.removed_at is null)
  from l left join em on em.phone = l.phone
  order by l.phone;
$$;

revoke all on function public.pago_online_candidates(uuid) from public, anon, authenticated;
grant execute on function public.pago_online_candidates(uuid) to service_role;
