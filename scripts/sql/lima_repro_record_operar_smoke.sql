\set ON_ERROR_STOP on
-- 0388: la guía generada desde «Operar» cuenta como gestión de Repro Lima
-- (owner, 20-12-2026; MOM §9.5). Corre en el clúster desechable de verify-db,
-- después de todas las migraciones y de rls_smoke.sql (tiendas A y B, usuarios
-- a–d), dentro de una transacción que se deshace.
--
-- Lo que se fija aquí lo garantiza la base:
--   · una fila «Confirma» por el canal `operar`, con el courier, la fecha del
--     día en Lima, la caja del caso (o «mantener») y el paso del tablero;
--   · el mismo `operation_id` no anota dos; un caso ya confirmado hoy no anota
--     otra; Shalom/Olva no anotan; un paso desconocido entra como null;
--   · no toca el caso; la tabla sigue append-only; solo service_role la llama;
--   · la gestión normal (`lima_repro_record`) sigue sin aceptar `operar`.
begin;

insert into orders(id,store_id,shopify_order_id,name) values
 ('38800000-0000-0000-0000-000000000011','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','op-1','#OP1'),
 ('38800000-0000-0000-0000-000000000012','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','op-2','#OP2');
insert into lima_repro_cases(id,store_id,order_id,episode_key,episode_at,box_action,claimed_by,claimed_until) values
 ('38800000-0000-0000-0000-000000000021','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','38800000-0000-0000-0000-000000000011','s:1|o:-',now() - interval '1 day','reimprimir_misma_salida','00000000-0000-0000-0000-00000000000c',now() + interval '10 minutes'),
 ('38800000-0000-0000-0000-000000000022','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','38800000-0000-0000-0000-000000000012','s:1|o:-',now() - interval '1 day',null,null,null);

do $$
declare
  c1 uuid := '38800000-0000-0000-0000-000000000021';
  c2 uuid := '38800000-0000-0000-0000-000000000022';
  uc uuid := '00000000-0000-0000-0000-00000000000c';
  op1 uuid := '38800000-0000-0000-0000-000000000031';
  v jsonb;
  r record;
  n int;
  today date := (now() at time zone 'America/Lima')::date;
begin
  -- 1. Anota la gestión «Confirma» por `operar`.
  v := lima_repro_record_operar(c1, uc, op1, 'fenix', 'nuevos');
  if not coalesce((v->>'recorded')::boolean, false) then raise exception 'FAIL not recorded: %', v; end if;
  select * into r from lima_repro_calls where operation_id = op1;
  if r.outcome <> 'confirma' or r.channel <> 'operar' or r.courier <> 'fenix' or r.agreed_on <> today
     or r.box_action <> 'reimprimir_misma_salida' or r.from_step <> 'nuevos' or r.actor <> uc
     or r.note <> 'Guía generada desde Operar' or r.order_id <> '38800000-0000-0000-0000-000000000011' then
    raise exception 'FAIL wrong row: %', row_to_json(r);
  end if;

  -- 2. El mismo envío no anota dos.
  v := lima_repro_record_operar(c1, uc, op1, 'fenix', 'nuevos');
  if not coalesce((v->>'duplicate')::boolean, false) then raise exception 'FAIL duplicate not detected: %', v; end if;

  -- 3. Ya confirmado hoy: no anota otra.
  v := lima_repro_record_operar(c1, uc, gen_random_uuid(), 'aliclik', 'nuevos');
  if coalesce((v->>'recorded')::boolean, true) or v->>'reason' <> 'ya_confirmado' then raise exception 'FAIL second gestión: %', v; end if;
  select count(*) into n from lima_repro_calls where case_id = c1;
  if n <> 1 then raise exception 'FAIL expected 1 row on c1, got %', n; end if;

  -- 4. Shalom/Olva no son couriers del acuerdo: no anota.
  v := lima_repro_record_operar(c2, uc, gen_random_uuid(), 'shalom', 'nuevos');
  if coalesce((v->>'recorded')::boolean, true) or v->>'reason' <> 'courier' then raise exception 'FAIL shalom recorded: %', v; end if;
  select count(*) into n from lima_repro_calls where case_id = c2;
  if n <> 0 then raise exception 'FAIL shalom left a row'; end if;

  -- 5. Un paso desconocido entra como null; sin caja en el caso, «mantener».
  v := lima_repro_record_operar(c2, uc, gen_random_uuid(), 'gf_courier', 'no-es-un-paso');
  if not coalesce((v->>'recorded')::boolean, false) then raise exception 'FAIL c2 not recorded: %', v; end if;
  select * into r from lima_repro_calls where case_id = c2;
  if r.from_step is not null or r.box_action <> 'mantener' or r.courier <> 'gf_courier' then raise exception 'FAIL c2 row: %', row_to_json(r); end if;

  -- 6. No toca el caso: ni candado, ni llamadas, ni acuerdo.
  select * into r from lima_repro_cases where id = c1;
  if r.claimed_by is distinct from uc or r.call_count <> 0 or r.agreement_call_id is not null or r.last_outcome is not null then
    raise exception 'FAIL case touched: %', row_to_json(r);
  end if;

  -- 7. Sigue append-only.
  begin
    update lima_repro_calls set note = 'x' where operation_id = op1;
    raise exception 'FAIL update allowed';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;

  -- 8. Un caso que no existe: error.
  begin
    perform lima_repro_record_operar(gen_random_uuid(), uc, gen_random_uuid(), 'fenix', null);
    raise exception 'FAIL unknown case accepted';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;

  -- 9. Solo el servidor.
  if has_function_privilege('anon', 'public.lima_repro_record_operar(uuid,uuid,uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.lima_repro_record_operar(uuid,uuid,uuid,text,text)', 'execute') then
    raise exception 'FAIL anon/authenticated can execute';
  end if;
  if not has_function_privilege('service_role', 'public.lima_repro_record_operar(uuid,uuid,uuid,text,text)', 'execute') then
    raise exception 'FAIL service_role cannot execute';
  end if;

  -- 10. El canal nuevo solo existe para esta función: la gestión normal no lo acepta.
  if position('''operar''' in pg_get_functiondef('public.lima_repro_record(uuid,uuid,uuid,text,text,text,timestamptz,date,text,jsonb,text,text,text,text,integer,text)'::regprocedure)) > 0 then
    raise exception 'FAIL lima_repro_record accepts operar';
  end if;

  raise notice '  ✅ 0388: la guía desde Operar anota una gestión «Confirma» por operar (courier, día, caja y paso), sin duplicar, sin contar dos veces lo confirmado hoy, sin Shalom/Olva, sin tocar el caso, append-only y solo del servidor';
end $$;

rollback;
