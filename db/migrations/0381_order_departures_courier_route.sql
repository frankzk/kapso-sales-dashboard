-- 0381 — La última salida a ruta que reporta el courier (MOM §9.5, 10-12-2026, #KP209850).
--
-- GF Courier puede sacar la MISMA guía varias veces: la reprograma y la vuelve a
-- poner «en ruta» otro día. `shipments.dispatched_at` guarda solo la primera
-- salida, así que Repro Lima seguía diciendo «sáb 05/12 · En ruta» y «Trabado ·
-- 5 días» de un pedido que salió de nuevo el 10/12 y tuvo su novedad ese día.
-- Cada vuelta a «en ruta» ya queda como `order_events.kind = 'courier_status'`
-- con `new_status = 'en_ruta'`; aquí se lee:
--   • `last_departure_at` la incluye (salió a reparto, con cualquier courier);
--   • `last_route_at`, nueva, es SOLO esa salida reportada por el courier: el
--     día de la ruta de la fila y desde cuándo corre el reloj del trabado en
--     curso. No mezcla los resultados de Grupo GF (`stop_reported`,
--     `returned_to_office`), que no son salidas.
-- Cambia el tipo de retorno: se borra y se vuelve a crear con los mismos permisos.

drop function if exists public.gf_order_departures(uuid[]);

create function public.gf_order_departures(p_order_ids uuid[])
returns table(order_id uuid, last_departure_at timestamptz, last_route_at timestamptz)
language sql stable set search_path = public as $$
  select x.order_id, max(x.at) as last_departure_at, max(x.at) filter (where x.route) as last_route_at
  from (
    select e.order_id, e.occurred_at as at, false as route
      from order_events e
     where e.order_id = any(p_order_ids)
       and e.kind in ('pickup_checked', 'stop_reported', 'returned_to_office', 'delivered_unconfirmed_pickup')
    union all
    select e.order_id, e.occurred_at, true
      from order_events e
     where e.order_id = any(p_order_ids)
       and e.kind = 'courier_status'
       and e.new_status = 'en_ruta'
    union all
    select d.order_id, d.reported_at, false
      from delivery_stops d
     where d.order_id = any(p_order_ids)
       and d.reported_at is not null
    union all
    select s.order_id, s.dispatched_at, false
      from shipments s
     where s.order_id = any(p_order_ids)
       and s.dispatched_at is not null
  ) x
  group by x.order_id
$$;

revoke all on function public.gf_order_departures(uuid[]) from public, anon;
grant execute on function public.gf_order_departures(uuid[]) to authenticated, service_role;

notify pgrst, 'reload schema';
