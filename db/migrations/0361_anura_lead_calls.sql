-- ============================================================================
-- 0361_anura_lead_calls.sql — «Llamar con Anura» desde Leads (MOM §8.7,
-- 01-12-2026).
--
-- QUÉ ES. Hasta ahora cada llamada de Anura salía de la ficha de un PEDIDO
-- (`mode = 'pedido'`, con `order_id`). El owner pidió llamar también desde el
-- cajón de Leads, con las mismas líneas compartidas: un lead todavía no tiene
-- pedido, así que la llamada queda ligada al lead.
--
-- QUÉ AGREGA (aditiva: no reescribe ninguna fila).
--   * `anura_calls.lead_id`: el lead de la llamada (borrar el lead borra sus
--     llamadas, como con el pedido).
--   * `mode = 'lead'`: saliente, con `lead_id` y `store_id`, sin `order_id`.
--   * Los dos índices únicos de llamada viva (una por persona y una por línea)
--     cuentan también las de leads: si no, una asesora podría tener una
--     llamada de pedido y otra de lead a la vez, o dos personas la misma
--     línea.
--   * Índice para leer las llamadas de un lead.
--
-- Lectura por RLS: la misma de siempre (`store_id` en las tiendas de quien
-- mira); un lead tiene tienda. Escribe solo el servidor. Correrla otra vez no
-- cambia nada.
-- ============================================================================

alter table public.anura_calls
  add column if not exists lead_id uuid references public.leads(id) on delete cascade;

alter table public.anura_calls drop constraint if exists anura_calls_mode_check;
alter table public.anura_calls
  add constraint anura_calls_mode_check check (mode = any (array['pedido'::text, 'prueba'::text, 'lead'::text, 'entrante'::text]));

alter table public.anura_calls drop constraint if exists anura_calls_mode_ck;
alter table public.anura_calls
  add constraint anura_calls_mode_ck check (
    ((mode = 'pedido') and (order_id is not null) and (store_id is not null) and (lead_id is null) and (direction = 'out'))
    or ((mode = 'lead') and (lead_id is not null) and (store_id is not null) and (order_id is null) and (direction = 'out'))
    or ((mode = 'prueba') and (order_id is null) and (lead_id is null) and (direction = 'out'))
    or ((mode = 'entrante') and (order_id is null) and (lead_id is null) and (direction = 'in'))
  );

drop index if exists public.anura_calls_one_active_per_user;
create unique index anura_calls_one_active_per_user on public.anura_calls (user_id)
  where status_rank < 100 and mode = any (array['pedido'::text, 'prueba'::text, 'lead'::text]) and user_id is not null;

drop index if exists public.anura_calls_one_active_per_extension;
create unique index anura_calls_one_active_per_extension on public.anura_calls (org_id, extension)
  where status_rank < 100 and mode = any (array['pedido'::text, 'prueba'::text, 'lead'::text]) and extension is not null;

create index if not exists anura_calls_lead_idx on public.anura_calls (lead_id, requested_at desc)
  where lead_id is not null;
