-- ============================================================================
-- 0403_db_watch.sql — Vigía de la base (owner, 31-12-2026: «Prepara los dos»;
-- MOM §16).
--
-- POR QUÉ. El 30-12-2026 la base se quedó sin memoria y se reinició once veces.
-- Nadie avisó: se supo porque al equipo «se le quitaban los permisos». Ahora
-- `/api/cron/db-watch` la mira cada cinco minutos y avisa por el Telegram de las
-- tiendas.
--
-- `db_pulse()`: cuándo arrancó Postgres y cuántas conexiones tiene. Es también
-- la prueba de vida: entra por la misma puerta que usan las pantallas.
--
-- `db_watch_samples`: una fila por pasada (288 al día) con lo medido y lo que se
-- avisó. Es la historia con la que se diagnostica y con la que se decide si el
-- servidor puede volver a ser más chico. `state` es la memoria del vigía. El cron
-- borra lo de hace más de 120 días. No lleva datos de tiendas ni de clientas.
--
-- Solo agrega. Se puede correr otra vez. Se aplica a mano ANTES del código; sin
-- ella el vigía sigue viendo la memoria y las caídas, pero no los reinicios.
-- ============================================================================

create table if not exists public.db_watch_samples (
  id                bigint generated always as identity primary key,
  sampled_at        timestamptz not null default now(),
  started_at        timestamptz,
  connections       integer,
  max_connections   integer,
  mem_total_mb      integer,
  mem_available_mb  integer,
  swap_total_mb     integer,
  swap_used_mb      integer,
  committed_mb      integer,
  commit_limit_mb   integer,
  load1             numeric(8, 2),
  cpus              integer,
  alerts            text[] not null default '{}',
  state             jsonb not null default '{}'::jsonb
);

create index if not exists db_watch_samples_sampled_at_idx
  on public.db_watch_samples (sampled_at desc);

comment on table public.db_watch_samples is
  'Vigía de la base (0403): memoria, conexiones y arranque cada 5 minutos. Solo el servidor.';

-- Es salud de la infraestructura, no de una tienda: nadie la lee con su sesión.
alter table public.db_watch_samples enable row level security;
revoke all on table public.db_watch_samples from public, anon, authenticated;
grant select, insert, delete on table public.db_watch_samples to service_role;

create or replace function public.db_pulse()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'started_at', pg_catalog.pg_postmaster_start_time(),
    'connections', (select sum(d.numbackends)::integer from pg_catalog.pg_stat_database d),
    'max_connections', pg_catalog.current_setting('max_connections')::integer
  );
$$;

comment on function public.db_pulse() is
  'Vigía de la base (0403): arranque de Postgres y conexiones abiertas. Solo el servidor.';

revoke all on function public.db_pulse() from public, anon, authenticated;
grant execute on function public.db_pulse() to service_role;
