\set ON_ERROR_STOP on
-- 0396 y 0397: el agente opera anuncios (MOM §42.18) y se cancela lo que falta
-- de una tanda (§17.9). El permiso nuevo no entra solo a ningún token; el tope
-- va dentro de sus límites; el registro es del servidor y no se borra; y lo
-- cancelado no revive, venga de donde venga la escritura.
begin;

do $test$
declare
  org uuid := '39600000-0000-0000-0000-000000000001';
  store uuid := '39600000-0000-0000-0000-0000000000a1';
  person uuid := '39600000-0000-0000-0000-000000000009';
  tok agent_tokens;
  j meta_publish_jobs;
  a uuid; b uuid; c uuid;
  s text;
  t text;
begin
  insert into organizations(id, name) values (org, 'Operar smoke');
  insert into stores(id, org_id, name, shopify_domain) values (store, org, 'Operar smoke', 'operar-smoke.test');

  -- Un token como los que ya existen: sin el permiso y con el tope de fábrica.
  insert into agent_tokens(org_id, created_by, label, token_hash, token_hint, store_ids, scopes)
  values (org, person, 'Grok', repeat('a', 63) || '6', 'kagt_AbCd', array[store], array['anuncios.publicar']) returning * into tok;
  if tok.max_daily_budget_pen is not null or tok.max_daily_budget_usd is not null then raise exception 'FAIL default caps are not null'; end if;
  if exists (select 1 from agent_tokens where 'anuncios.operar' = any(scopes)) then raise exception 'FAIL a token got the scope by itself'; end if;
  if exists (select 1 from agent_oauth_codes where 'anuncios.operar' = any(scopes)) then raise exception 'FAIL an oauth code got the scope by itself'; end if;

  update agent_tokens set scopes = array['anuncios.publicar', 'anuncios.operar'], max_daily_budget_pen = 500, max_daily_budget_usd = 150 where id = tok.id;
  foreach s in array array['0', '-1', '100001'] loop
    begin
      update agent_tokens set max_daily_budget_pen = s::numeric where id = tok.id;
      raise exception 'FAIL cap % accepted', s;
    exception when check_violation then null; end;
  end loop;
  begin
    update agent_tokens set scopes = array['anuncios.activar'] where id = tok.id;
    raise exception 'FAIL unknown scope';
  exception when check_violation then null; end;
  if pg_get_constraintdef((select oid from pg_constraint where conname = 'agent_oauth_codes_scopes_check')) not like '%anuncios.operar%' then
    raise exception 'FAIL oauth codes do not accept the scope';
  end if;

  -- El registro: se abre sin resultado y se cierra con él.
  insert into meta_agent_audit_log(token_id, actor, store_id, tool_name, ad_account_id, resource_type, resource_id, before_json)
  values (tok.id, person, store, 'cambiar_estado_meta', '123456', 'ad', '9000003', '{"estado":"PAUSED"}'::jsonb) returning id into a;
  if (select ok from meta_agent_audit_log where id = a) is not null then raise exception 'FAIL an open row has a result'; end if;
  update meta_agent_audit_log set ok = true, after_json = '{"estado":"ACTIVE"}'::jsonb where id = a;
  foreach t in array array['account', 'creative'] loop
    begin
      insert into meta_agent_audit_log(token_id, store_id, tool_name, ad_account_id, resource_type, resource_id) values (tok.id, store, 'x_y', '123456', t, '1');
      raise exception 'FAIL resource type %', t;
    exception when check_violation then null; end;
  end loop;
  begin
    insert into meta_agent_audit_log(token_id, store_id, tool_name, ad_account_id, resource_type, resource_id) values (tok.id, store, 'x_y', 'act_123456', 'ad', '1');
    raise exception 'FAIL account that is not a number';
  exception when check_violation then null; end;
  begin
    insert into meta_agent_audit_log(token_id, store_id, tool_name, ad_account_id, resource_type, resource_id, error_text) values (tok.id, store, 'x_y', '1', 'ad', '1', repeat('x', 501));
    raise exception 'FAIL endless error text';
  exception when check_violation then null; end;

  foreach t in array array['anon', 'authenticated'] loop
    if has_table_privilege(t, 'public.meta_agent_audit_log', 'select') or has_table_privilege(t, 'public.meta_agent_audit_log', 'insert') then
      raise exception 'FAIL % reaches the log', t;
    end if;
  end loop;
  if not has_table_privilege('service_role', 'public.meta_agent_audit_log', 'insert')
     or not has_table_privilege('service_role', 'public.meta_agent_audit_log', 'update')
     or has_table_privilege('service_role', 'public.meta_agent_audit_log', 'delete')
     or has_table_privilege('service_role', 'public.meta_agent_audit_log', 'truncate')
     or not (select relrowsecurity from pg_class where oid = 'public.meta_agent_audit_log'::regclass) then
    raise exception 'FAIL the log is only for the server and is never deleted';
  end if;

  -- 0397: cancelar. Tres archivos: uno por subir, uno a punto de ser anuncio y uno fallido.
  insert into meta_publish_jobs(store_id, account_id, campaign_id, campaign_name, model_adset_id, model_ad_id, drive_folder_id, adset_name, template, status)
  values (store, '123456', '9000001', 'Testeo', '9000002', '9000003', 'carpeta', 'Videos', '{}'::jsonb, 'running') returning * into j;
  insert into meta_publish_items(job_id, store_id, position, drive_file_id, file_name, file_size, ad_name) values (j.id, store, 1, 'f1', 'a.mp4', 10, 'a') returning id into a;
  insert into meta_publish_items(job_id, store_id, position, drive_file_id, file_name, file_size, ad_name, status) values (j.id, store, 2, 'f2', 'b.mp4', 10, 'b', 'processing') returning id into b;
  insert into meta_publish_items(job_id, store_id, position, drive_file_id, file_name, file_size, ad_name, status, error) values (j.id, store, 3, 'f3', 'c.mp4', 10, 'c', 'failed', 'x') returning id into c;
  update meta_publish_items set status = 'cancelled' where job_id = j.id and status in ('pending', 'uploading', 'processing');
  update meta_publish_jobs set status = 'cancelled', next_retry_at = null where id = j.id;

  -- Un paso que venía trabajando no revive nada.
  update meta_publish_items set status = 'uploading', next_start = 4 where id = a;
  if (select status from meta_publish_items where id = a) <> 'cancelled' then raise exception 'FAIL a cancelled file came back'; end if;
  update meta_publish_items set status = 'done' where id = a;
  if (select status from meta_publish_items where id = a) <> 'cancelled' then raise exception 'FAIL done without an ad'; end if;
  update meta_publish_jobs set status = 'running', new_adset_id = 'NEWSET', next_retry_at = now(), wait_kind = 'pace', wait_reason = 'x' where id = j.id returning * into j;
  if j.status <> 'cancelled' or j.next_retry_at is not null or j.wait_kind is not null then raise exception 'FAIL a cancelled batch came back'; end if;
  if j.new_adset_id is distinct from 'NEWSET' then raise exception 'FAIL the created ad set was lost'; end if;
  -- El anuncio que alcanzó a crearse sí se dice.
  update meta_publish_items set status = 'done', ad_id = 'AD1' where id = b;
  if (select status from meta_publish_items where id = b) <> 'done' then raise exception 'FAIL the created ad was hidden'; end if;
  -- Reintentar los fallidos la pone en marcha otra vez.
  update meta_publish_items set status = 'pending', error = null where id = c;
  update meta_publish_jobs set status = 'running' where id = j.id;
  if (select status from meta_publish_jobs where id = j.id) <> 'running' then raise exception 'FAIL retry after cancel'; end if;

  begin
    update meta_publish_jobs set status = 'borrada' where id = j.id;
    raise exception 'FAIL unknown batch status';
  exception when check_violation then null; end;
  begin
    update meta_publish_items set status = 'borrado' where id = c;
    raise exception 'FAIL unknown file status';
  exception when check_violation then null; end;

  -- La marcha atrás de DEPLOY.md: el código anterior no conoce «cancelled».
  update meta_publish_items set status = 'cancelled' where id = c;
  update meta_publish_jobs set status = 'cancelled' where id = j.id;
  alter table meta_publish_items disable trigger meta_publish_items_keep_cancelled;
  alter table meta_publish_jobs disable trigger meta_publish_jobs_keep_cancelled;
  update meta_publish_items set status = 'failed', error = 'Cancelado' where status = 'cancelled';
  update meta_publish_jobs set status = 'failed', error = 'Cancelada' where status = 'cancelled';
  if exists (select 1 from meta_publish_items where status = 'cancelled') or exists (select 1 from meta_publish_jobs where status = 'cancelled') then
    raise exception 'FAIL the rollback left cancelled rows';
  end if;
end $test$;
rollback;
