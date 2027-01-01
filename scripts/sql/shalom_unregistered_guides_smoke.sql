\set ON_ERROR_STOP on
-- 0398: las guías de la cuenta de Shalom que Kapta no tiene (MOM §12). Una fila
-- por guía y organización, guardar otra vez no pisa la revisión, y cada
-- organización ve solo las suyas; escribir es del servidor.
begin;

do $test$
declare
  org uuid := '39800000-0000-0000-0000-000000000001';
  other uuid := '39800000-0000-0000-0000-000000000002';
  store uuid := '39800000-0000-0000-0000-0000000000a1';
  r shalom_unregistered_guides;
begin
  insert into organizations(id, name) values (org, 'Guias smoke'), (other, 'Otra');
  insert into stores(id, org_id, name, shopify_domain) values (store, org, 'Guias smoke', 'guias-smoke.test');

  insert into shalom_unregistered_guides(org_id, guide_number, account_store_id, order_matches)
  values (org, '900000001', store, '[{"order_id":"39800000-0000-0000-0000-0000000000b1","via":"dni"}]');
  update shalom_unregistered_guides set dismissed_at = now(), dismiss_note = 'revisada' where guide_number = '900000001';
  insert into shalom_unregistered_guides(org_id, guide_number, account_store_id, codigo, last_seen_at)
  values (org, '900000001', store, 'AB12', now())
  on conflict (org_id, guide_number) do update set codigo = excluded.codigo, last_seen_at = excluded.last_seen_at;
  select * into r from shalom_unregistered_guides where org_id = org and guide_number = '900000001';
  if r.dismissed_at is null or r.dismiss_note <> 'revisada' or r.codigo <> 'AB12' or jsonb_array_length(r.order_matches) <> 1 then
    raise exception 'FAIL saving again loses the review';
  end if;

  begin
    insert into shalom_unregistered_guides(org_id, guide_number, account_store_id, kapta_status) values (org, '900000002', store, 'otra');
    raise exception 'FAIL unknown status';
  exception when check_violation then null; end;
  begin
    insert into shalom_unregistered_guides(org_id, guide_number, account_store_id, order_matches) values (org, '900000002', store, '{}');
    raise exception 'FAIL matches must be an array';
  exception when check_violation then null; end;

  if exists (select 1 from information_schema.columns where table_name in ('shalom_unregistered_guides', 'shalom_listing_reads')
              and (column_name like '%pickup%' or column_name like '%clave%' or column_name like '%key%')) then
    raise exception 'FAIL a column could hold the pickup key';
  end if;
  if not (select bool_and(relrowsecurity) from pg_class where relname in ('shalom_unregistered_guides', 'shalom_listing_reads')) then
    raise exception 'FAIL rls off';
  end if;
  if has_table_privilege('anon', 'shalom_unregistered_guides', 'select')
     or has_table_privilege('authenticated', 'shalom_unregistered_guides', 'insert')
     or has_table_privilege('authenticated', 'shalom_unregistered_guides', 'update')
     or has_table_privilege('authenticated', 'shalom_listing_reads', 'update') then
    raise exception 'FAIL browser can write, or anon can read';
  end if;
  if not has_table_privilege('authenticated', 'shalom_unregistered_guides', 'select')
     or not has_table_privilege('service_role', 'shalom_unregistered_guides', 'insert') then
    raise exception 'FAIL missing grants';
  end if;
end $test$;

rollback;

-- Dos veces es una.
\ir ../../db/migrations/0398_shalom_unregistered_guides.sql
