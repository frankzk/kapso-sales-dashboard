-- ============================================================================
-- 0365_lima_delivery_lists.sql — «Entrega Lima»: los anulados que nunca
-- salieron y el listado de cada resultado en el Master (MOM §17.1.1, owner,
-- 04-12-2026). SOLO LECTURA: funciones; no crea tablas ni columnas, no toca
-- una fila.
--
-- QUÉ PIDIÓ EL OWNER, mirando el panel:
--   1. «Saca del denominador los anulados que nunca salieron, como métrica
--      adicional». La cohorte de «Entrega Lima» son los pedidos con el escaneo
--      «listo despacho» en la ventana, y una parte se anuló con la caja armada
--      y sin salir del almacén (251 de 4.322 en noviembre de 2026).
--   2. «A los en proceso y a los devueltos, un botón que me lleve a ese
--      listado».
--
-- QUÉ AGREGA.
--   * `shipment_dispatch_signal`: cuándo se despachó una salida, la misma
--     fecha de `dispatchSignalAt` (lib/mom-owner-summary.ts, MOM §17.1). Antes
--     estaba escrita dentro de la 0364; ahora la usan dos funciones.
--   * `lima_delivery_outcome`: el resultado de un pedido que salió (entregado,
--     devuelto, anulado, en_proceso). ES LA MISMA REGLA que `limaOrderOutcome`
--     (lib/lima-delivery.ts): el listado se pagina en la base y necesita
--     decidirlo ahí. test/lima-delivery.test.ts las mantiene juntas.
--   * `lima_order_never_left`: un pedido sin ninguna señal de haber salido del
--     almacén: sin «Salió con», sin ninguna salida con despacho, custodia o
--     retorno, y sin que un motorizado dijera «Lo llevo», reportara su parada o
--     devolviera la caja.
--   * `lima_delivery_facts` (la de la 0364), con una columna más por grupo:
--     `never_left`, que solo se calcula para los anulados sin entrega.
--   * `order_master_lima_delivery`: los pedidos de un resultado, como filas de
--     `order_master`, para que el Master los liste, cuente, pagine y exporte
--     con la misma lectura que usa para todo lo demás (como
--     `order_master_agency_payments`, 0336).
--
-- SECURITY INVOKER en todas: las políticas de `shipments`, `order_master` y
-- `order_events` siguen mandando. Se puede correr dos veces.
-- ============================================================================

-- Sin `set search_path`: no toca tablas, y así el planificador la incrusta.
create or replace function public.shipment_dispatch_signal(
  p_courier text,
  p_dispatched_at timestamptz,
  p_created_at timestamptz,
  p_custody_at timestamptz,
  p_ready_at timestamptz
)
returns timestamptz
language sql
immutable
security invoker
as $$
  select case
    when lower(coalesce(p_courier, '')) like '%aliclik%' then p_dispatched_at
    when lower(coalesce(p_courier, '')) like '%shalom%'
      or lower(coalesce(p_courier, '')) like '%olva%' then coalesce(p_dispatched_at, p_created_at)
    else coalesce(p_dispatched_at, p_custody_at, p_ready_at)
  end
$$;

revoke all on function public.shipment_dispatch_signal(text, timestamptz, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function public.shipment_dispatch_signal(text, timestamptz, timestamptz, timestamptz, timestamptz) to authenticated, service_role;

-- La misma regla que `limaOrderOutcome` (lib/lima-delivery.ts), en el mismo orden.
create or replace function public.lima_delivery_outcome(
  p_shipment_delivered boolean,
  p_general_status text,
  p_has_delivered_at boolean,
  p_stage text,
  p_substage text
)
returns text
language sql
immutable
security invoker
as $$
  select case
    when coalesce(p_shipment_delivered, false) then 'entregado'
    when coalesce(p_general_status, 'en_proceso') in ('en_proceso', 'pendiente')
      and p_stage = 'por_cerrar' and p_substage = 'validacion_cierre_pendiente' then 'entregado'
    when p_general_status = 'entregado' or coalesce(p_has_delivered_at, false) then 'entregado'
    when p_general_status = 'devuelto' then 'devuelto'
    when p_general_status = 'anulado' then 'anulado'
    else 'en_proceso'
  end
$$;

revoke all on function public.lima_delivery_outcome(boolean, text, boolean, text, text) from public, anon;
grant execute on function public.lima_delivery_outcome(boolean, text, boolean, text, text) to authenticated, service_role;

create or replace function public.lima_order_never_left(p_order_id uuid, p_dispatched_with text[])
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(array_length(p_dispatched_with, 1), 0) = 0
     and not exists (
       select 1 from public.shipments s
        where s.order_id = p_order_id
          and (s.dispatched_at is not null or s.custody_transferred_at is not null or s.returned_at is not null)
     )
     and not exists (
       select 1 from public.order_events e
        where e.order_id = p_order_id
          and e.kind in ('pickup_checked', 'stop_reported', 'returned_to_office')
     )
$$;

revoke all on function public.lima_order_never_left(uuid, text[]) from public, anon;
grant execute on function public.lima_order_never_left(uuid, text[]) to authenticated, service_role;

create or replace function public.lima_delivery_facts(
  p_store_ids uuid[],
  p_keys text[],
  p_from timestamptz[],
  p_to timestamptz[]
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with w as (
    select u.key, u.from_at, u.to_at
      from unnest(p_keys, p_from, p_to) as u(key, from_at, to_at)
     where u.key is not null and u.from_at is not null and u.to_at is not null
  ),
  sig as (
    select s.order_id,
           s.delivery_status,
           public.shipment_dispatch_signal(s.courier, s.dispatched_at, s.created_at, s.custody_transferred_at, s.ready_at) as at
      from public.shipments s
     where s.store_id = any(p_store_ids)
       and s.order_id is not null
  ),
  cohort as (
    select w.key,
           sig.order_id,
           bool_or(sig.delivery_status = 'entregado') as shipment_delivered
      from w
      join sig on sig.at >= w.from_at and sig.at < w.to_at
     group by w.key, sig.order_id
  ),
  facts as (
    select c.key as "window",
           om.general_status,
           (om.delivered_at is not null) as has_delivered_at,
           c.shipment_delivered,
           om.macro_stage,
           om.macro_substage,
           -- Solo para los anulados sin entrega: es lo único que lo pregunta.
           case
             when public.lima_delivery_outcome(c.shipment_delivered, om.general_status, om.delivered_at is not null, om.macro_stage, om.macro_substage) = 'anulado'
               then public.lima_order_never_left(om.order_id, om.dispatched_with)
             else false
           end as never_left,
           count(*)::int as orders
      from cohort c
      join public.order_master om on om.order_id = c.order_id
     where om.coverage = 'lima'
       and om.store_id = any(p_store_ids)
     group by 1, 2, 3, 4, 5, 6, 7
  )
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from facts f;
$$;

revoke all on function public.lima_delivery_facts(uuid[], text[], timestamptz[], timestamptz[]) from public, anon;
grant execute on function public.lima_delivery_facts(uuid[], text[], timestamptz[], timestamptz[]) to authenticated, service_role;

-- El listado de un resultado. Las fechas son días de Lima: desde `p_from`
-- (incluido) hasta `p_to` (excluido), 31 días como mucho.
create or replace function public.order_master_lima_delivery(
  p_store_ids uuid[],
  p_from date,
  p_to date,
  p_outcome text
)
returns setof public.order_master
language sql
stable
security invoker
set search_path = public
as $$
  with cohort as (
    select s.order_id,
           bool_or(s.delivery_status = 'entregado') as shipment_delivered
      from public.shipments s
     where s.store_id = any(p_store_ids)
       and s.order_id is not null
       and p_to - p_from between 1 and 31
       and public.shipment_dispatch_signal(s.courier, s.dispatched_at, s.created_at, s.custody_transferred_at, s.ready_at)
             >= (p_from::timestamp at time zone 'America/Lima')
       and public.shipment_dispatch_signal(s.courier, s.dispatched_at, s.created_at, s.custody_transferred_at, s.ready_at)
             < (p_to::timestamp at time zone 'America/Lima')
     group by s.order_id
  )
  select m.*
    from public.order_master m
    join cohort c on c.order_id = m.order_id
   where m.store_id = any(p_store_ids)
     and m.coverage = 'lima'
     and p_outcome in ('entregado', 'anulado', 'devuelto', 'en_proceso')
     and public.lima_delivery_outcome(c.shipment_delivered, m.general_status, m.delivered_at is not null, m.macro_stage, m.macro_substage) = p_outcome
$$;

revoke all on function public.order_master_lima_delivery(uuid[], date, date, text) from public, anon;
grant execute on function public.order_master_lima_delivery(uuid[], date, date, text) to authenticated, service_role;

notify pgrst, 'reload schema';
