-- ============================================================================
-- 0364_lima_delivery_facts.sql — la lectura del panel «Entrega Lima»
-- (MOM §17.1.1, 04-12-2026). SOLO LECTURA: una función; no crea tablas ni
-- columnas, no toca una fila.
--
-- QUÉ ES. El owner pidió ver, en el Consolidado y en Repro Lima, qué pasó con
-- los pedidos de Lima que salieron: este mes, el anterior, los últimos 7 y 15
-- días, la semana pasada y los tres meses de antes. Son siete ventanas sobre
-- cuatro meses de salidas (~28.000) y ~15.000 pedidos: leídos de a 1.000 filas
-- desde el servidor serían más de cien viajes. Aquí es una sola consulta
-- (~0,3 s) que devuelve unas 130 filas.
--
-- QUÉ DEVUELVE. Por ventana, los pedidos de cobertura Lima con al menos una
-- salida despachada en ella, agrupados por lo que el código necesita para
-- decidir su resultado (lib/lima-delivery.ts, `limaOrderOutcome`): si alguna de
-- ESAS salidas figura entregada, el estado general del Master, si tiene fecha
-- de entrega y su macroetapa y subetapa. La regla —qué es entregado, anulado,
-- devuelto o en proceso— vive en el código y tiene sus pruebas; aquí solo se
-- cuentan hechos.
--
-- «Despachada» es la misma fecha que usa el indicador del Consolidado
-- (`dispatchSignalAt`, lib/mom-owner-summary.ts, MOM §17.1): Aliclik,
-- `dispatched_at`; Shalom y Olva, la creación de la guía; el resto, la entrega
-- de custodia o el escaneo «listo despacho».
--
-- SECURITY INVOKER a propósito: las políticas de `shipments` y `order_master`
-- siguen mandando, así que cada persona ve solo sus tiendas. Devuelve jsonb (un
-- solo valor) para no depender del tope de filas de la API.
--
-- Se puede correr dos veces.
-- ============================================================================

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
           case
             when lower(coalesce(s.courier, '')) like '%aliclik%' then s.dispatched_at
             when lower(coalesce(s.courier, '')) like '%shalom%'
               or lower(coalesce(s.courier, '')) like '%olva%' then coalesce(s.dispatched_at, s.created_at)
             else coalesce(s.dispatched_at, s.custody_transferred_at, s.ready_at)
           end as at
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
           count(*)::int as orders
      from cohort c
      join public.order_master om on om.order_id = c.order_id
     where om.coverage = 'lima'
       and om.store_id = any(p_store_ids)
     group by 1, 2, 3, 4, 5, 6
  )
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from facts f;
$$;

revoke all on function public.lima_delivery_facts(uuid[], text[], timestamptz[], timestamptz[]) from public, anon;
grant execute on function public.lima_delivery_facts(uuid[], text[], timestamptz[], timestamptz[]) to authenticated, service_role;
