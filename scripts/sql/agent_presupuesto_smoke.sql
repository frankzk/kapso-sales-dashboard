\set ON_ERROR_STOP on
-- 0391: el agente de IA cambia el presupuesto de Meta (MOM §42.16). El
-- interruptor nace en Simulación con 10 cambios al día y solo acepta sus tres
-- posiciones y un tope de 1 a 50; la acción `presupuesto` va con su campaña o
-- conjunto y sin pedido, y las demás siguen exigiendo su pedido; los permisos
-- nuevos entran en los tokens y uno inventado no.
begin;

do $test$
declare
  org uuid := '39100000-0000-0000-0000-000000000001';
  store uuid := '39100000-0000-0000-0000-0000000000a1';
  person uuid := '39100000-0000-0000-0000-000000000009';
  tok uuid := '39100000-0000-0000-0000-0000000000f1';
  ord uuid := '39100000-0000-0000-0000-0000000000b1';
  s agent_action_settings;
begin
  insert into agent_action_settings(org_id) values (org) returning * into s;
  if s.budget_mode <> 'simulacion' or s.budget_daily_cap <> 10 then raise exception 'FAIL default budget settings'; end if;
  begin
    update agent_action_settings set budget_mode = 'encendido' where org_id = org;
    raise exception 'FAIL unknown budget mode';
  exception when check_violation then null; end;
  begin
    update agent_action_settings set budget_daily_cap = 51 where org_id = org;
    raise exception 'FAIL budget cap above 50';
  exception when check_violation then null; end;
  begin
    update agent_action_settings set budget_daily_cap = 0 where org_id = org;
    raise exception 'FAIL budget cap zero';
  exception when check_violation then null; end;

  insert into agent_actions(token_id, org_id, store_id, target_id, acting_user, action, origin, status, code_hash)
  values (tok, org, store, '120200000000000001', person, 'presupuesto', 'chat', 'prevista', repeat('e', 64));
  begin
    insert into agent_actions(token_id, org_id, store_id, acting_user, action, origin, status)
    values (tok, org, store, person, 'presupuesto', 'chat', 'hecha');
    raise exception 'FAIL budget without target';
  exception when check_violation then null; end;
  begin
    insert into agent_actions(token_id, org_id, store_id, order_id, target_id, acting_user, action, origin, status)
    values (tok, org, store, ord, '120200000000000001', person, 'presupuesto', 'chat', 'hecha');
    raise exception 'FAIL budget with an order';
  exception when check_violation then null; end;
  begin
    insert into agent_actions(token_id, org_id, store_id, target_id, acting_user, action, origin, status)
    values (tok, org, store, 'act_1/../me', person, 'presupuesto', 'chat', 'hecha');
    raise exception 'FAIL target that is not an id';
  exception when check_violation then null; end;
  begin
    insert into agent_actions(token_id, org_id, store_id, acting_user, action, origin, status, body)
    values (tok, org, store, person, 'nota', 'chat', 'hecha', 'sin pedido');
    raise exception 'FAIL note without order';
  exception when check_violation then null; end;

  insert into agent_tokens(org_id, created_by, label, token_hash, token_hint, store_ids, scopes)
  values (org, person, 'Grok', repeat('a', 63) || '9', 'kagt_AbCd', array[store], array['anuncios.leer', 'anuncios.presupuesto']);
  begin
    insert into agent_tokens(org_id, created_by, label, token_hash, token_hint, store_ids, scopes)
    values (org, person, 'Grok', repeat('b', 63) || '9', 'kagt_AbCe', array[store], array['anuncios.borrar']);
    raise exception 'FAIL unknown scope';
  exception when check_violation then null; end;
end $test$;
rollback;
