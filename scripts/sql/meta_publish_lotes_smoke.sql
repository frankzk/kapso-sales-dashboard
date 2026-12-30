\set ON_ERROR_STOP on
-- 0394 y 0395: los lotes de «Publicar videos» (MOM §17.9) y el permiso del
-- agente (§42.17). Lo de antes queda como tanda de una parte y de video; el
-- mismo pedido abierto dos veces no entra; el presupuesto y el tope no van
-- juntos; el ritmo de cada cuenta se escribe solo sobre la versión leída y el
-- navegador no lo ve.
begin;

do $test$
declare
  org uuid := '39400000-0000-0000-0000-000000000001';
  store uuid := '39400000-0000-0000-0000-0000000000a1';
  grp uuid := '39400000-0000-0000-0000-0000000000c1';
  j meta_publish_jobs;
  i meta_publish_items;
  n integer;
begin
  insert into organizations(id, name) values (org, 'Publicar smoke');
  insert into stores(id, org_id, name, shopify_domain) values (store, org, 'Publicar smoke', 'publicar-smoke.test');

  -- Como la inserta el código anterior: sin ninguna columna nueva.
  insert into meta_publish_jobs(store_id, account_id, campaign_id, campaign_name, model_adset_id, model_ad_id, drive_folder_id, adset_name, template)
  values (store, '123456', '9000001', 'Testeo', '9000002', '9000003', 'carpeta', 'Videos dic', '{}'::jsonb) returning * into j;
  if j.batch_group_id is null or j.part <> 1 or j.parts <> 1 or j.next_retry_at is not null or j.request_key is not null then
    raise exception 'FAIL defaults of an old job';
  end if;
  insert into meta_publish_items(job_id, store_id, position, drive_file_id, file_name, file_size, ad_name)
  values (j.id, store, 1, 'f1', 'a.mp4', 10, 'a') returning * into i;
  if i.media_type <> 'video' or i.image_hash is not null then raise exception 'FAIL defaults of an old item'; end if;
  begin
    update meta_publish_items set media_type = 'gif' where id = i.id;
    raise exception 'FAIL unknown media type';
  exception when check_violation then null; end;

  -- Un lote de cuatro partes con el mismo pedido.
  insert into meta_publish_jobs(store_id, account_id, campaign_id, campaign_name, model_adset_id, model_ad_id, drive_folder_id, adset_name, template, batch_group_id, part, parts, request_key, daily_budget)
  select store, '123456', '9000001', 'Testeo', '9000002', '9000003', 'carpeta', 'Videos · Parte ' || p, '{}'::jsonb, grp, p, 4, 'huella', 35 from generate_series(1, 4) p;
  begin
    insert into meta_publish_jobs(store_id, account_id, campaign_id, campaign_name, model_adset_id, model_ad_id, drive_folder_id, adset_name, template, part, parts, request_key)
    values (store, '123456', '9000001', 'Testeo', '9000002', '9000003', 'carpeta', 'otra', '{}'::jsonb, 1, 4, 'huella');
    raise exception 'FAIL same request open twice';
  exception when unique_violation then null; end;
  update meta_publish_jobs set status = 'done' where batch_group_id = grp;
  insert into meta_publish_jobs(store_id, account_id, campaign_id, campaign_name, model_adset_id, model_ad_id, drive_folder_id, adset_name, template, part, parts, request_key)
  values (store, '123456', '9000001', 'Testeo', '9000002', '9000003', 'carpeta', 'otra vez', '{}'::jsonb, 1, 4, 'huella');

  begin
    update meta_publish_jobs set part = 5 where batch_group_id = grp and part = 4;
    raise exception 'FAIL part above parts';
  exception when check_violation then null; end;
  begin
    update meta_publish_jobs set daily_budget = 0 where id = j.id;
    raise exception 'FAIL budget zero';
  exception when check_violation then null; end;
  begin
    update meta_publish_jobs set daily_budget = 35, daily_spend_cap = 10 where id = j.id;
    raise exception 'FAIL budget and cap together';
  exception when check_violation then null; end;
  begin
    update meta_publish_jobs set copy_overrides = '["x"]'::jsonb where id = j.id;
    raise exception 'FAIL overrides that are not an object';
  exception when check_violation then null; end;
  begin
    update meta_publish_jobs set wait_kind = 'cualquiera' where id = j.id;
    raise exception 'FAIL unknown wait kind';
  exception when check_violation then null; end;

  -- El ritmo: quien escribe sobre una versión vieja no escribe nada.
  insert into meta_ad_account_pacing(account_id) values ('123456');
  update meta_ad_account_pacing set version = 1, recent_creations = array[now()] where account_id = '123456' and version = 0;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL first write of the pace'; end if;
  update meta_ad_account_pacing set version = 1, lock_until = now() where account_id = '123456' and version = 0;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL stale write of the pace'; end if;
  begin
    insert into meta_ad_account_pacing(account_id) values ('act_1/../me');
    raise exception 'FAIL account that is not an id';
  exception when check_violation then null; end;
  begin
    update meta_ad_account_pacing set pause_kind = 'pace' where account_id = '123456';
    raise exception 'FAIL unknown pause kind';
  exception when check_violation then null; end;

  if has_table_privilege('authenticated', 'public.meta_ad_account_pacing', 'select')
     or has_table_privilege('anon', 'public.meta_ad_account_pacing', 'select')
     or not has_table_privilege('service_role', 'public.meta_ad_account_pacing', 'update')
     or not (select relrowsecurity from pg_class where oid = 'public.meta_ad_account_pacing'::regclass) then
    raise exception 'FAIL pacing is only for the server';
  end if;

  -- 0395: el permiso entra en los tokens y uno para activar no existe.
  insert into agent_tokens(org_id, created_by, label, token_hash, token_hint, store_ids, scopes)
  values (org, '39500000-0000-0000-0000-000000000009', 'Grok', repeat('a', 63) || '5', 'kagt_AbCd', array[store], array['anuncios.publicar']);
  begin
    insert into agent_tokens(org_id, created_by, label, token_hash, token_hint, store_ids, scopes)
    values (org, '39500000-0000-0000-0000-000000000009', 'Grok', repeat('b', 63) || '5', 'kagt_AbCe', array[store], array['anuncios.activar']);
    raise exception 'FAIL scope to activate ads';
  exception when check_violation then null; end;
end $test$;
rollback;
