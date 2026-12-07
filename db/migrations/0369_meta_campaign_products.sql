-- ============================================================================
-- 0369_meta_campaign_products.sql — Qué producto vende cada campaña de Meta,
-- confirmado por una persona, para el «CPA por producto» (MOM §17.8).
--
-- POR QUÉ. El owner (06-12-2026): «¿cómo sacamos CPA por producto? ¿debo
-- asignar manualmente campaña con cada producto? para saber qué escalar». El
-- gasto de Meta viene por anuncio y campaña, nunca por producto. Para repartirlo
-- hay que saber qué producto vende cada campaña. Asignarlo a mano, anuncio por
-- anuncio, no escala: Kenku Perú tiene decenas de campañas vivas.
--
-- CÓMO. Kapta SUGIERE el producto de la campaña a partir de sus propios
-- pedidos atribuidos (los de sus leads y los de la web con su `utm_id`): si
-- casi todos llevan el mismo producto, ese es. La sugerencia NO cuenta hasta
-- que una persona la confirma (un clic). Esta tabla guarda solo lo confirmado.
-- Es la misma regla del MOM para los anuncios: el producto no se deduce del
-- nombre ni se da por bueno sin firma.
--
-- QUÉ NO ES. No etiqueta leads: el producto de un lead sigue saliendo de
-- `ad_product_declarations` (0142). Esta tabla solo sirve para repartir el
-- gasto de Meta entre productos. Un anuncio con su propio producto
-- (`meta_ads.promoted_*`, 0071/0163) manda sobre la campaña: así se cubre el
-- conjunto «b12» dentro de la campaña «CBO R-alpha».
--
-- `product_name` + `skus` es la misma forma que `meta_ads.promoted_*`: el
-- nombre como se vende y, si se conocen, sus SKU. Una fila por campaña y
-- tienda; cambiar de producto sobrescribe (queda quién y cuándo).
--
-- Solo crea la tabla: no toca pedidos, anuncios ni gasto. Se puede correr dos
-- veces.
-- ============================================================================

create table if not exists meta_campaign_products (
  store_id      uuid not null references stores(id) on delete cascade,
  campaign_id   text not null,
  product_name  text not null,
  skus          text[] not null default '{}',
  confirmed_by  uuid references auth.users(id) on delete set null,
  confirmed_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (store_id, campaign_id),
  check (length(trim(campaign_id)) > 0),
  check (length(trim(product_name)) > 0)
);

comment on table meta_campaign_products is
  'Producto que vende cada campana de Meta, confirmado por una persona. Solo reparte el gasto en el CPA por producto (MOM 17.8); no etiqueta leads.';
comment on column meta_campaign_products.skus is
  'SKU del producto en mayusculas, si se conocen. Vacio = se reconoce por el nombre.';

drop trigger if exists meta_campaign_products_touch on meta_campaign_products;
create trigger meta_campaign_products_touch before update on meta_campaign_products
  for each row execute function public.touch_updated_at();

alter table meta_campaign_products enable row level security;

drop policy if exists meta_campaign_products_select on meta_campaign_products;
create policy meta_campaign_products_select on meta_campaign_products
  for select to authenticated using (store_id in (select auth_store_ids()));

drop policy if exists meta_campaign_products_write on meta_campaign_products;
create policy meta_campaign_products_write on meta_campaign_products
  for all to authenticated
  using (store_id in (select id from stores where org_id in (select auth_admin_org_ids())))
  with check (store_id in (select id from stores where org_id in (select auth_admin_org_ids())));
