-- ============================================================================
-- 0382_meta_publish_jobs.sql — Las tandas de «Publicar videos» (MOM §17.9):
-- videos de una carpeta de Drive que Kapta sube a Meta y deja como anuncios EN
-- PAUSA dentro de un conjunto nuevo de una campaña que ya existe.
--
-- POR QUÉ. El owner (14-12-2026), con una carpeta de 24 videos y la campaña
-- «CBO R-alpha» a la vista: «¿podríamos publicar estos videos que están en
-- Drive en Meta Ads, como un nuevo conjunto de anuncios dentro de esta misma
-- CBO?» y «debes subirlo a través del marketing api de Kapta». Hasta hoy Kapta
-- solo LEÍA de Meta.
--
-- CÓMO. Subir 24 videos de 25–45 MB no cabe en una petición: se hace por
-- pasos, y cada paso deja aquí por dónde va. `meta_publish_jobs` es la tanda
-- (qué campaña, qué conjunto y anuncio de modelo, qué carpeta, el conjunto
-- nuevo); `meta_publish_items` es cada video con su estado:
--   pending → uploading → processing → done, o failed desde cualquiera.
-- Si la pestaña se cierra a la mitad, la tanda se retoma sin subir nada dos
-- veces. `locked_until` es quién tiene el video ahora: se suelta solo.
--
-- QUÉ NO ES. No guarda el token de Meta ni los videos: solo ids, nombres y el
-- creativo del anuncio de modelo (`template`: página, textos, botón y URL, lo
-- mismo que se ve en Ads Manager). No activa nada: todo nace en pausa y
-- activar es de una persona, en Ads Manager.
--
-- QUIÉN. Solo quien administra la tienda (owner/admin o el rol
-- Administración). Las escrituras van por el servidor con la clave de
-- servicio; la política de lectura es la defensa de fondo.
--
-- Solo crea dos tablas: no toca anuncios, gasto ni pedidos. Se puede correr dos
-- veces.
-- ============================================================================

create table if not exists meta_publish_jobs (
  id                 uuid primary key default gen_random_uuid(),
  store_id           uuid not null references stores(id) on delete cascade,
  created_by         uuid references auth.users(id) on delete set null,
  account_id         text not null,
  campaign_id        text not null,
  campaign_name      text,
  model_adset_id     text not null,
  model_adset_name   text,
  model_ad_id        text not null,
  model_ad_name      text,
  template           jsonb not null,
  conversion_domain  text,
  drive_folder_id    text not null,
  drive_folder_name  text,
  adset_name         text not null,
  daily_spend_cap    numeric,
  new_adset_id       text,
  adset_ready        boolean not null default false,
  status             text not null default 'pending',
  error              text,
  warning            text,
  attempts           integer not null default 0,
  locked_until       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (status in ('pending', 'running', 'done', 'failed')),
  check (length(trim(adset_name)) > 0),
  check (daily_spend_cap is null or daily_spend_cap > 0)
);

comment on table meta_publish_jobs is
  'Tandas de Publicar videos (MOM 17.9): una carpeta de Drive que se sube a Meta como anuncios en pausa dentro de un conjunto nuevo.';
comment on column meta_publish_jobs.account_id is 'Cuenta publicitaria de Meta, sin el prefijo act_.';
comment on column meta_publish_jobs.template is
  'Creativo del anuncio de modelo al crear la tanda (pagina, textos, boton, URL). Cada video lo reutiliza cambiando solo el video.';
comment on column meta_publish_jobs.daily_spend_cap is
  'Tope de gasto diario del conjunto nuevo, en la moneda de la cuenta. Null = sin tope.';
comment on column meta_publish_jobs.adset_ready is
  'True cuando el conjunto nuevo ya existe en Meta con su nombre. Antes de eso no se sube ningun video.';

create index if not exists meta_publish_jobs_store_idx on meta_publish_jobs (store_id, created_at desc);

drop trigger if exists meta_publish_jobs_touch on meta_publish_jobs;
create trigger meta_publish_jobs_touch before update on meta_publish_jobs
  for each row execute function public.touch_updated_at();

create table if not exists meta_publish_items (
  id                 uuid primary key default gen_random_uuid(),
  job_id             uuid not null references meta_publish_jobs(id) on delete cascade,
  store_id           uuid not null references stores(id) on delete cascade,
  position           integer not null,
  drive_file_id      text not null,
  file_name          text not null,
  file_size          bigint not null,
  ad_name            text not null,
  status             text not null default 'pending',
  upload_session_id  text,
  video_id           text,
  next_start         bigint,
  next_end           bigint,
  uploaded_at        timestamptz,
  creative_id        text,
  ad_id              text,
  attempts           integer not null default 0,
  upload_starts      integer not null default 0,
  error              text,
  locked_until       timestamptz,
  next_check_at      timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (job_id, position),
  check (status in ('pending', 'uploading', 'processing', 'done', 'failed')),
  check (file_size > 0)
);

comment on table meta_publish_items is
  'Cada video de una tanda de Publicar videos (MOM 17.9), con su estado: pending, uploading, processing, done o failed.';
comment on column meta_publish_items.next_start is
  'Primer byte que Meta espera en el siguiente trozo de la subida. Sirve para retomar sin empezar de cero.';
comment on column meta_publish_items.locked_until is
  'Hasta cuando el video esta tomado por un paso en curso. Vencido = se puede retomar.';

create index if not exists meta_publish_items_job_idx on meta_publish_items (job_id, position);

drop trigger if exists meta_publish_items_touch on meta_publish_items;
create trigger meta_publish_items_touch before update on meta_publish_items
  for each row execute function public.touch_updated_at();

alter table meta_publish_jobs enable row level security;
alter table meta_publish_items enable row level security;

-- Solo lectura, y solo para quien administra la organización de la tienda. No
-- hay política de escritura: crear y avanzar una tanda pasa por el servidor.
drop policy if exists meta_publish_jobs_select on meta_publish_jobs;
create policy meta_publish_jobs_select on meta_publish_jobs
  for select to authenticated
  using (store_id in (select id from stores where org_id in (select auth_admin_org_ids())));

drop policy if exists meta_publish_items_select on meta_publish_items;
create policy meta_publish_items_select on meta_publish_items
  for select to authenticated
  using (store_id in (select id from stores where org_id in (select auth_admin_org_ids())));
