-- ============================================================================
-- 0397_meta_publish_cancelar.sql — Cancelar lo que falta de una tanda de
-- «Publicar videos» (owner, 30-12-2026; MOM §17.9 y §42.17).
--
-- POR QUÉ. Una tanda en cola solo se detenía esperando a que fallara. Ahora el
-- agente la cancela con `cancelar_tanda_anuncios`: lo que todavía no es anuncio
-- queda `cancelled` y el cron lo omite. Lo ya creado en Meta no se toca ni se
-- borra.
--
-- El estado nuevo, `cancelled`, en las dos tablas. Un paso puede estar trabajando
-- un archivo justo cuando se cancela; dos triggers hacen que lo cancelado no
-- reviva, venga de donde venga la escritura:
--   * un archivo cancelado solo cambia a `done`, y solo con su `ad_id`: el anuncio
--     alcanzó a crearse, en pausa, y hay que decirlo;
--   * una tanda cancelada no vuelve a otro estado mientras no tenga archivos
--     abiertos: solo «Reintentar los que fallaron», que primero reabre los
--     fallidos, la pone en marcha otra vez. El conjunto que alcanzó a crearse sí
--     se anota.
--
-- No cambia filas. Se puede correr otra vez. Se aplica a mano ANTES del código; el
-- código anterior funciona con ella puesta.
-- ============================================================================

-- Los checks de la 0382 no tienen nombre propio: se quitan los que miran `status`.
do $$
declare
  c record;
begin
  for c in
    select con.conrelid::regclass as tabla, con.conname
      from pg_constraint con
     where con.contype = 'c'
       and con.conrelid in ('public.meta_publish_jobs'::regclass, 'public.meta_publish_items'::regclass)
       and con.conkey = array[(select a.attnum from pg_attribute a where a.attrelid = con.conrelid and a.attname = 'status')]
  loop
    execute format('alter table %s drop constraint %I', c.tabla, c.conname);
  end loop;
end $$;

alter table public.meta_publish_jobs add constraint meta_publish_jobs_status_check
  check (status in ('pending', 'running', 'done', 'failed', 'cancelled'));
alter table public.meta_publish_items add constraint meta_publish_items_status_check
  check (status in ('pending', 'uploading', 'processing', 'done', 'failed', 'cancelled'));

create or replace function public.meta_publish_job_keep_cancelled()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'cancelled' and new.status is distinct from 'cancelled'
     and not exists (
       select 1 from public.meta_publish_items i
        where i.job_id = new.id and i.status in ('pending', 'uploading', 'processing')
     ) then
    new.status := 'cancelled';
    new.next_retry_at := null;
    new.wait_kind := null;
    new.wait_reason := null;
  end if;
  return new;
end $$;

create or replace function public.meta_publish_item_keep_cancelled()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'cancelled' and new.status is distinct from 'cancelled'
     and not (new.status = 'done' and new.ad_id is not null) then
    new.status := 'cancelled';
  end if;
  return new;
end $$;

drop trigger if exists meta_publish_jobs_keep_cancelled on public.meta_publish_jobs;
create trigger meta_publish_jobs_keep_cancelled before update on public.meta_publish_jobs
  for each row execute function public.meta_publish_job_keep_cancelled();
drop trigger if exists meta_publish_items_keep_cancelled on public.meta_publish_items;
create trigger meta_publish_items_keep_cancelled before update on public.meta_publish_items
  for each row execute function public.meta_publish_item_keep_cancelled();

revoke all on function public.meta_publish_job_keep_cancelled() from public, anon, authenticated;
revoke all on function public.meta_publish_item_keep_cancelled() from public, anon, authenticated;
