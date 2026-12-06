-- ============================================================================
-- 0366_lead_catalog_snapshots.sql — la copia del catálogo de productos de Leads,
-- compartida entre servidores. SOLO RENDIMIENTO: no cambia qué producto se le
-- reconoce a ningún lead.
--
-- POR QUÉ. El owner, 25-11-2026: «es clave el tiempo de carga del sistema».
-- Para marcar el producto de cada lead, la cola de Leads necesita el catálogo
-- de cada tienda: el archivo de productos y los publicados en WooCommerce, que
-- se piden página por página (3 a 4,5 s). Cada servidor guardaba su copia en
-- memoria; uno recién encendido no tenía ninguna y la carga lo esperaba entero
-- (`productos` en `[leads] carga`, `catalogos` en `[leads-parcial] carga`):
-- picos de 5 a 6 s en la carga entera y 1 de cada 4 parciales al empezar.
--
-- QUÉ HACE. Cada lectura completa del catálogo se guarda aquí (una fila por
-- tienda, solo si es más nueva que la guardada). El tablero usa la copia más
-- nueva que conozca —la suya o esta— y, si pasó de 5 minutos, la renueva por
-- detrás. Así un servidor nuevo pinta en milisegundos y todos usan la misma
-- copia (menos recargas enteras por «catálogo distinto»).
--
-- La caché de datos de Next no sirve para esto: cualquier `revalidatePath` de
-- /dashboard/leads (cada mensaje enviado, cada guía de Aliclik) la vacía para
-- las lecturas de esa página, que volverían a esperar a WooCommerce.
--
-- Sin esta migración el código sigue como antes (cada servidor con su copia).
-- Se puede correr dos veces. No borra ni cambia datos de nadie.
-- ============================================================================

create table if not exists public.lead_catalog_snapshots (
  store_id        uuid primary key references public.stores(id) on delete cascade,
  -- Cuándo EMPEZÓ la lectura que dio esta copia (la edad se cuenta desde ahí).
  read_started_at timestamptz not null,
  catalogue       jsonb not null check (jsonb_typeof(catalogue) = 'array'),
  products        integer not null default 0,
  updated_at      timestamptz not null default now()
);

alter table public.lead_catalog_snapshots enable row level security;
revoke all on public.lead_catalog_snapshots from public, anon, authenticated;
grant select, insert, update on public.lead_catalog_snapshots to service_role;

-- Guarda la copia solo si es más nueva que la que hay. Devuelve si la guardó.
create or replace function public.save_lead_catalog_snapshot(
  p_store_id uuid,
  p_read_started_at timestamptz,
  p_catalogue jsonb
) returns boolean
language sql
security invoker
set search_path = public
as $$
  with saved as (
    insert into public.lead_catalog_snapshots as s (store_id, read_started_at, catalogue, products, updated_at)
    values (p_store_id, p_read_started_at, p_catalogue, jsonb_array_length(p_catalogue), now())
    on conflict (store_id) do update
      set read_started_at = excluded.read_started_at,
          catalogue = excluded.catalogue,
          products = excluded.products,
          updated_at = now()
      where s.read_started_at < excluded.read_started_at
    returning 1
  )
  select exists (select 1 from saved);
$$;

revoke all on function public.save_lead_catalog_snapshot(uuid, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.save_lead_catalog_snapshot(uuid, timestamptz, jsonb) to service_role;
