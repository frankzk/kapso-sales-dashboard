-- ============================================================================
-- 0377_agent_location_requests.sql — Pedirle la ubicación al agente (Grok) y
-- usar su «Domicilio localizado» de hasta 300 m en los reintentos de Lima
-- (owner, 08-12-2026; MOM §9.5 y §42.13).
--
-- POR QUÉ. #AUR902411 (Aurela) quedó «Sin ubicación»: sin GPS, sin número en
-- la dirección y sin pin en Chatby. El owner: «se me ocurre que se pueda
-- mandar un webhook o solicitud a mi agente de grok y el nos devuelva la
-- ubicacion»; a «A o B» respondió «ambos puede ser?», y a usar «Domicilio
-- localizado» sin persona, «puede ser con precisión de hasta 300m?».
--
--   * `lima_retry_auto_settings.agent_location_mode`: si la pasada y «Aprobar»
--     usan el punto del agente (`apagado` / `simulacion` / `activo`; nace
--     apagado). Solo un «Domicilio localizado» que el agente declara a 300 m o
--     menos.
--   * `lima_retry_auto_settings.agent_ask_enabled`: si Kapta le pide la
--     ubicación a Grok por la API de xAI cuando un reintento queda «Sin
--     ubicación» (nace apagado).
--   * `agent_location_requests`: la cola de pedidos a los que les falta la
--     ubicación. Kapta se la manda a Grok (API) y la rutina de Grok la lee con
--     `pedidos_sin_ubicacion` (conector). Una por pedido y día de Lima.
--
-- Aditiva: columnas nuevas con valor por defecto y una tabla nueva. No toca
-- datos y se puede correr otra vez.
-- ============================================================================

alter table public.lima_retry_auto_settings
  add column if not exists agent_location_mode text not null default 'apagado',
  add column if not exists agent_ask_enabled boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lima_retry_auto_settings_agent_location_mode_check') then
    alter table public.lima_retry_auto_settings add constraint lima_retry_auto_settings_agent_location_mode_check
      check (agent_location_mode in ('apagado', 'simulacion', 'activo'));
  end if;
end $$;

create table if not exists public.agent_location_requests (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations(id) on delete cascade,
  store_id     uuid not null references public.stores(id) on delete cascade,
  order_id     uuid not null references public.orders(id) on delete cascade,
  order_name   text,
  lima_day     date not null,
  -- pendiente: nadie la tomó; enviada: Kapta se la mandó a Grok; respondida:
  -- el agente dejó su propuesta después de pedirla; fallo: la API no respondió.
  status       text not null default 'pendiente' check (status in ('pendiente', 'enviada', 'respondida', 'fallo')),
  attempts     integer not null default 0 check (attempts >= 0),
  requested_at timestamptz not null default now(),
  sent_at      timestamptz,
  answered_at  timestamptz,
  error        text check (error is null or length(error) <= 500),
  updated_at   timestamptz not null default now()
);

create unique index if not exists agent_location_requests_order_day_uniq
  on public.agent_location_requests (order_id, lima_day);
create index if not exists agent_location_requests_status_idx
  on public.agent_location_requests (status, requested_at);

alter table public.agent_location_requests enable row level security;
drop policy if exists agent_location_requests_read on public.agent_location_requests;
create policy agent_location_requests_read on public.agent_location_requests
  for select to authenticated using (store_id in (select auth_store_ids()));
revoke all on public.agent_location_requests from anon, authenticated;
grant select on public.agent_location_requests to authenticated;
grant all on public.agent_location_requests to service_role;
