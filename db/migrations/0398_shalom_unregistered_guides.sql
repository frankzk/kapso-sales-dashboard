-- ============================================================================
-- 0398_shalom_unregistered_guides.sql — las guías de la cuenta de Shalom que
-- Kapta no tiene, y si son un envío duplicado (MOM §12, «Guías de Shalom»,
-- 31-12-2026, pedido del owner).
--
-- EL HUECO. Cotejar Shalom solo busca la guía de los pedidos que esperan una.
-- Una SEGUNDA guía hecha a mano en pro.shalom.pe para un pedido que ya tenía la
-- suya no la buscaba nadie: estaba en el listado de la cuenta (1.075 guías al
-- 31-12-2026), no en Kapta (1.042), y solo se veía si alguien preguntaba por el
-- número.
--
-- AHORA la misma lectura del listado deja aquí una fila por guía que Kapta no
-- tiene, con su destinatario, de qué pedidos puede ser y en qué estado va en
-- Shalom. «Guías de Shalom» las enseña con su veredicto, que se calcula al abrir
-- la página con los pedidos de ese momento. También entra la guía que Kapta
-- anuló y que sigue en Shalom (`kapta_status = 'anulada'`).
--
-- NUNCA guarda la clave de recojo: ni columna, ni dentro de `order_matches`.
-- Desde aquí no se crea, vincula ni anula ninguna guía, ni se toca un pedido.
--
-- `shalom_listing_reads`: cuándo se leyó cada cuenta por última vez y cuántas
-- guías trajo, para que «no aparece» se pueda leer con su hora.
--
-- EL CÓDIGO NO LAS NECESITA PARA ARRANCAR: sin ellas el cron lo anota como error
-- y sigue cotejando, y la página dice que falta la actualización. Se aplica a
-- mano ANTES del código. No cambia filas de otras tablas; se puede correr otra vez.
-- ============================================================================

create table if not exists public.shalom_unregistered_guides (
  org_id              uuid not null references public.organizations(id) on delete cascade,
  guide_number        text not null,
  -- La tienda que representa a la cuenta de Shalom Pro (la compartida por varias).
  account_store_id    uuid not null references public.stores(id) on delete cascade,
  codigo              text,
  serie               text,
  listing_id          bigint,
  shalom_created_at   timestamptz,
  recipient_name      text,
  recipient_phone     text,
  recipient_document  text,
  -- sin_registrar: no está en shipments. anulada: está, pero Kapta la anuló.
  kapta_status        text not null default 'sin_registrar',
  -- [{"order_id": uuid, "via": "dni"|"telefono_nombre"|"telefono"|"nombre"|"anulada"}]
  order_matches       jsonb not null default '[]'::jsonb,
  -- El hito más avanzado del rastreo de Shalom (los de shipments.pickup_state).
  shalom_state        text,
  shalom_state_at     timestamptz,
  tracked_at          timestamptz,
  first_seen_at       timestamptz not null default now(),
  last_seen_at        timestamptz not null default now(),
  -- Ya se registró en Kapta / ya no está en el listado de Shalom.
  registered_at       timestamptz,
  gone_at             timestamptz,
  -- «Ya está revisada»: deja de salir, con quién y por qué.
  dismissed_at        timestamptz,
  dismissed_by        uuid references auth.users(id) on delete set null,
  dismiss_note        text,
  primary key (org_id, guide_number),
  constraint shalom_unregistered_guides_number_check check (guide_number ~ '^[0-9A-Z-]{3,40}$'),
  constraint shalom_unregistered_guides_status_check check (kapta_status in ('sin_registrar', 'anulada')),
  constraint shalom_unregistered_guides_matches_check check (jsonb_typeof(order_matches) = 'array')
);

create index if not exists shalom_unregistered_guides_open_idx
  on public.shalom_unregistered_guides (org_id, shalom_created_at desc)
  where registered_at is null and gone_at is null and dismissed_at is null;

comment on table public.shalom_unregistered_guides is
  'Guías del listado de la cuenta de Shalom Pro que no están en shipments, o que Kapta anuló (0398, MOM §12). Nunca la clave de recojo. La página «Guías de Shalom» calcula si son un duplicado.';

create table if not exists public.shalom_listing_reads (
  org_id            uuid not null references public.organizations(id) on delete cascade,
  account_store_id  uuid not null references public.stores(id) on delete cascade,
  read_at           timestamptz not null default now(),
  -- Desde qué día se pidió el listado, y cuántas guías trajo.
  listed_from       date,
  guides            integer not null default 0,
  unregistered      integer not null default 0,
  primary key (org_id, account_store_id)
);

comment on table public.shalom_listing_reads is
  'La última lectura completa del listado de cada cuenta de Shalom Pro (0398, MOM §12).';

-- La ve quien es de la organización; solo el servidor escribe.
alter table public.shalom_unregistered_guides enable row level security;
alter table public.shalom_listing_reads enable row level security;
drop policy if exists shalom_unregistered_guides_select on public.shalom_unregistered_guides;
create policy shalom_unregistered_guides_select on public.shalom_unregistered_guides for select to authenticated
  using (org_id in (select public.auth_org_ids()));
drop policy if exists shalom_listing_reads_select on public.shalom_listing_reads;
create policy shalom_listing_reads_select on public.shalom_listing_reads for select to authenticated
  using (org_id in (select public.auth_org_ids()));

revoke all on public.shalom_unregistered_guides, public.shalom_listing_reads from anon, authenticated;
grant select on public.shalom_unregistered_guides, public.shalom_listing_reads to authenticated;
grant all privileges on public.shalom_unregistered_guides, public.shalom_listing_reads to service_role;
