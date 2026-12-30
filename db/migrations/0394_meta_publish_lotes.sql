-- ============================================================================
-- 0394_meta_publish_lotes.sql — «Publicar videos» por lotes de hasta 200
-- archivos, con imágenes, ritmo seguro por cuenta y avance en segundo plano
-- (owner, 30-12-2026; MOM §17.9).
--
-- POR QUÉ. El owner quiere que Grok Bot suba hasta unos 200 videos o imágenes
-- al día en Kenku y Aurela, sin una pestaña abierta y sin que Meta frene la
-- cuenta por crear anuncios en ráfaga.
--
--   * `meta_publish_jobs`: un lote de más de 50 archivos son varias tandas
--     («Parte 1», «Parte 2»…) unidas por `batch_group_id`; presupuesto diario
--     propio en campañas ABO; textos o enlace distintos de los del modelo;
--     cuándo se vuelve a intentar y por qué se espera; y qué token de agente
--     la pidió.
--   * `meta_publish_items`: el archivo puede ser video o imagen. La imagen no
--     se sube por trozos: Meta devuelve su `image_hash`.
--   * `meta_ad_account_pacing`: el ritmo de cada cuenta publicitaria. Un turno a
--     la vez, las últimas creaciones (ventana de 5 minutos) y la pausa si Meta
--     pide esperar. `version` es lo que hace atómico el cambio: quien escribe
--     sobre una versión vieja no escribe nada y vuelve a leer.
--
-- No guarda el token de Meta. Las filas que existan quedan como tandas de una
-- sola parte y de video. Se puede correr otra vez. Se aplica a mano ANTES del
-- código (DEPLOY.md): el código viejo sigue funcionando con estas columnas.
-- ============================================================================

alter table public.meta_publish_jobs
  add column if not exists batch_group_id uuid not null default gen_random_uuid(),
  add column if not exists part           integer not null default 1,
  add column if not exists parts          integer not null default 1,
  add column if not exists request_key    text,
  add column if not exists daily_budget   numeric,
  add column if not exists copy_overrides jsonb,
  add column if not exists next_retry_at  timestamptz,
  add column if not exists wait_kind      text,
  add column if not exists wait_reason    text,
  add column if not exists agent_token_id uuid references public.agent_tokens(id) on delete set null;

alter table public.meta_publish_jobs drop constraint if exists meta_publish_jobs_part_check;
alter table public.meta_publish_jobs add constraint meta_publish_jobs_part_check
  check (parts between 1 and 20 and part between 1 and parts);
alter table public.meta_publish_jobs drop constraint if exists meta_publish_jobs_daily_budget_check;
alter table public.meta_publish_jobs add constraint meta_publish_jobs_daily_budget_check
  check (daily_budget is null or daily_budget > 0);
-- El presupuesto propio es de una campaña ABO y el tope de gasto, de una CBO: nunca los dos.
alter table public.meta_publish_jobs drop constraint if exists meta_publish_jobs_budget_or_cap_check;
alter table public.meta_publish_jobs add constraint meta_publish_jobs_budget_or_cap_check
  check (daily_budget is null or daily_spend_cap is null);
alter table public.meta_publish_jobs drop constraint if exists meta_publish_jobs_copy_overrides_check;
alter table public.meta_publish_jobs add constraint meta_publish_jobs_copy_overrides_check
  check (copy_overrides is null or jsonb_typeof(copy_overrides) = 'object');
alter table public.meta_publish_jobs drop constraint if exists meta_publish_jobs_wait_kind_check;
alter table public.meta_publish_jobs add constraint meta_publish_jobs_wait_kind_check
  check (wait_kind is null or wait_kind in ('pace', 'usage', 'limit', 'hold', 'token'));

create index if not exists meta_publish_jobs_group_idx on public.meta_publish_jobs (batch_group_id, part);
-- Lo que mira el cron cada minuto: solo las tandas abiertas.
create index if not exists meta_publish_jobs_active_idx on public.meta_publish_jobs (created_at, part)
  where status in ('pending', 'running');
-- El mismo pedido dos veces a la vez (un doble clic, un agente que reintenta) no abre dos lotes.
create unique index if not exists meta_publish_jobs_live_key on public.meta_publish_jobs (store_id, request_key, part)
  where request_key is not null and status in ('pending', 'running');

comment on column public.meta_publish_jobs.batch_group_id is
  'MOM 17.9: une las partes de un mismo lote. Una tanda de 50 archivos o menos es un lote de una parte.';
comment on column public.meta_publish_jobs.request_key is
  'Huella de lo pedido (campana, anuncio de modelo, carpeta y archivos): dos lotes abiertos no pueden tener la misma.';
comment on column public.meta_publish_jobs.daily_budget is
  'Presupuesto diario del conjunto nuevo en una campana ABO, en la moneda de la cuenta. Null = el del conjunto de modelo.';
comment on column public.meta_publish_jobs.copy_overrides is
  'Textos o enlace que reemplazan los del anuncio de modelo: primary_text, headline, description, link_url. Null = los del modelo.';
comment on column public.meta_publish_jobs.next_retry_at is
  'Cuando vuelve a intentarlo el cron. Null = ya. wait_kind y wait_reason dicen por que se espera.';
comment on column public.meta_publish_jobs.agent_token_id is
  'El token del agente de IA que pidio la tanda (MOM 42.17). Null = una persona en la pantalla.';

alter table public.meta_publish_items
  add column if not exists media_type text not null default 'video',
  add column if not exists mime_type  text,
  add column if not exists image_hash text;
alter table public.meta_publish_items drop constraint if exists meta_publish_items_media_type_check;
alter table public.meta_publish_items add constraint meta_publish_items_media_type_check
  check (media_type in ('video', 'image'));

comment on column public.meta_publish_items.image_hash is
  'Lo que devuelve Meta al subir una imagen (adimages). Vacio en un video, que lleva video_id.';

create table if not exists public.meta_ad_account_pacing (
  account_id        text primary key,
  recent_creations  timestamptz[] not null default '{}',
  lock_holder       uuid,
  lock_until        timestamptz,
  paused_until      timestamptz,
  pause_kind        text,
  pause_reason      text,
  strikes           integer not null default 0,
  usage_pct         numeric,
  usage_at          timestamptz,
  version           bigint not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint meta_ad_account_pacing_account_check check (account_id ~ '^[0-9]{1,30}$'),
  constraint meta_ad_account_pacing_kind_check check (pause_kind is null or pause_kind in ('usage', 'limit', 'hold', 'token')),
  constraint meta_ad_account_pacing_strikes_check check (strikes >= 0),
  constraint meta_ad_account_pacing_recent_check check (cardinality(recent_creations) <= 100)
);

comment on table public.meta_ad_account_pacing is
  'MOM 17.9: el ritmo con el que Kapta crea en cada cuenta publicitaria de Meta. Un turno a la vez, ventana de 5 minutos y pausas.';
comment on column public.meta_ad_account_pacing.strikes is
  'Frenadas seguidas de Meta. Alarga la espera; vuelve a cero cuando una creacion sale bien.';

drop trigger if exists meta_ad_account_pacing_touch on public.meta_ad_account_pacing;
create trigger meta_ad_account_pacing_touch before update on public.meta_ad_account_pacing
  for each row execute function public.touch_updated_at();

-- Solo el servidor: ni lectura desde el navegador.
alter table public.meta_ad_account_pacing enable row level security;
revoke all on public.meta_ad_account_pacing from anon, authenticated;
grant select, insert, update on public.meta_ad_account_pacing to service_role;
