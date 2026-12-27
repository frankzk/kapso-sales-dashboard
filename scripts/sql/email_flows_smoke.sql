\set ON_ERROR_STOP on
-- 0392: flujos de correo «sin pedido» y «con pedido» (owner, 27-12-2026; MOM
-- §46.8). Corre en el clúster desechable de verify-db, en una transacción que se
-- deshace. Lo que se fija:
--   · nace apagado: sin encender, el tick no inscribe a nadie;
--   · «sin pedido» pide la casilla marcada, un correo usable y ningún pedido desde
--     el día anterior; quien ya compró antes queda marcado;
--   · un pedido, por celular o por correo, lo saca;
--   · «con pedido» toma los pedidos web con correo y casilla, no los cancelados;
--   · un formulario que la tienda avisa con horas de atraso también entra (0393),
--     y si en el medio pidió, sale en la misma pasada;
--   · dos veces es una, y ninguna tabla ni función se ve desde el navegador.
begin;
insert into organizations(id,name) values ('39100000-0000-0000-0000-000000000001','Flujos smoke');
insert into stores(id,org_id,name,shopify_domain) values
 ('39100000-0000-0000-0000-000000000002','39100000-0000-0000-0000-000000000001','Flujos smoke','flujos-smoke.test');

create or replace function pg_temp.formulario(n int, phone text, correo text, susc text, creado interval, estado text default 'open') returns void language sql as $$
  insert into draft_orders(store_id, shopify_draft_order_id, draft_order_gid, name, status, platform, customer_phone, customer_name, created_at, updated_at, raw)
  values ('39100000-0000-0000-0000-000000000002','cod-'||n,'cod-core://x/formulario/'||n,'#F'||n,estado,'woocommerce',phone,'Ana Prueba',now()-creado,now()-creado,
    jsonb_build_object('body', jsonb_build_object('recuperacion','https://x.test/products/a/#cod-recuperar=abc','cliente',
      jsonb_strip_nulls(jsonb_build_object('email',correo,'suscripcion',susc::jsonb)))));
$$;
create or replace function pg_temp.pedido(n int, phone text, correo text, susc text, creado interval, cancelado boolean default false) returns void language sql as $$
  insert into orders(id,store_id,shopify_order_id,name,platform,customer_phone,created_at,cancelled_at,raw)
  values (('39100000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,'39100000-0000-0000-0000-000000000002','x-'||n,'#X'||n,'woocommerce',phone,now()-creado,case when cancelado then now() end,
    jsonb_build_object('woo', jsonb_build_object('billing', jsonb_build_object('email',correo,'first_name','Ana'),'meta_data', jsonb_build_array(jsonb_build_object('key','_cod_suscripcion','value',susc)))));
$$;

-- 1: entra. 2: sin la casilla. 3: la casilla en no. 4: dominio mal escrito. 5: ya pidió hoy.
-- 6: compró hace un mes (entra, marcado). 7: se dio de baja. 8: creado antes de encender. 9: ya recuperado.
select pg_temp.formulario(1,'51910000001','Uno@Gmail.com ','true','40 minutes');
select pg_temp.formulario(2,'51910000002','dos@gmail.com',null,'40 minutes');
select pg_temp.formulario(3,'51910000003','tres@gmail.com','false','40 minutes');
select pg_temp.formulario(4,'51910000004','cuatro@gmial.com','true','40 minutes');
select pg_temp.formulario(5,'51910000005','cinco@gmail.com','true','40 minutes');
select pg_temp.pedido(5,'51910000005',null,'no','20 minutes');
select pg_temp.formulario(6,'51910000006','seis@gmail.com','true','40 minutes');
select pg_temp.pedido(6,'51910000006',null,'no','30 days');
select pg_temp.formulario(7,'51910000007','siete@gmail.com','true','40 minutes');
insert into email_opt_outs(store_id,email) values ('39100000-0000-0000-0000-000000000002','siete@gmail.com');
select pg_temp.formulario(8,'51910000008','ocho@gmail.com','true','3 hours');
select pg_temp.formulario(9,'51910000009','nueve@gmail.com','true','40 minutes','completed');
-- Pedidos web: 11 entra; 12 sin casilla; 13 cancelado; 14 sin correo.
select pg_temp.pedido(11,'51910000011','Once@gmail.com','yes','30 minutes');
select pg_temp.pedido(12,'51910000012','doce@gmail.com','no','30 minutes');
select pg_temp.pedido(13,'51910000013','trece@gmail.com','yes','30 minutes',true);
select pg_temp.pedido(14,'51910000014',null,'yes','30 minutes');

do $$
declare
  st uuid := '39100000-0000-0000-0000-000000000002';
  org uuid := '39100000-0000-0000-0000-000000000001';
  r jsonb;
  got text;
begin
  r := email_flow_tick(st, array['gmial.com']);
  if (select count(*) from email_flow_enrollments where store_id = st) <> 0 then raise exception 'apagado, no debe inscribir: %', r; end if;
  insert into email_flow_settings(store_id,flow,org_id) values (st,'sin_pedido',org),(st,'con_pedido',org);
  r := email_flow_tick(st, array['gmial.com']);
  if (select count(*) from email_flow_enrollments where store_id = st) <> 0 then raise exception 'nace apagado: %', r; end if;

  update email_flow_settings set enabled = true, enabled_at = now() - interval '2 hours' where store_id = st;
  r := email_flow_tick(st, array['gmial.com']);
  select string_agg(flow||':'||email||case when had_orders then '*' else '' end, ' ' order by flow, email) into got from email_flow_enrollments where store_id = st;
  if got is distinct from 'con_pedido:once@gmail.com sin_pedido:seis@gmail.com* sin_pedido:uno@gmail.com' then raise exception 'inscritos: % (%)', got, r; end if;
  if (select next_at - anchor_at from email_flow_enrollments where email = 'uno@gmail.com') <> interval '1 hour' then raise exception 'el primero sale a la hora'; end if;

  r := email_flow_tick(st, array['gmial.com']);
  if (select count(*) from email_flow_enrollments where store_id = st) <> 3 then raise exception 'dos veces es una: %', r; end if;

  -- Pide con otro celular y el mismo correo: sale del flujo y entra al otro.
  perform pg_temp.pedido(21,'51910000099','uno@gmail.com','yes','1 minute');
  -- Pide sin dejar correo, con el mismo celular.
  perform pg_temp.pedido(22,'51910000006',null,'no','1 minute');
  r := email_flow_tick(st, array['gmial.com']);
  if (r->>'detenidos')::int <> 2 or (select count(*) from email_flow_enrollments where store_id = st and flow = 'sin_pedido' and status = 'activo') <> 0 then
    raise exception 'el pedido debe sacarlos: %', r;
  end if;
  if not exists (select 1 from email_flow_enrollments where store_id = st and flow = 'con_pedido' and email = 'uno@gmail.com') then raise exception 'debe entrar a con_pedido'; end if;

  -- Un correo por paso.
  insert into email_flow_sends(enrollment_id,org_id,store_id,flow,step,status) select id,org,st,flow,1,'enviado' from email_flow_enrollments where store_id = st and email = 'uno@gmail.com' and flow = 'sin_pedido';
  begin
    insert into email_flow_sends(enrollment_id,org_id,store_id,flow,step) select id,org,st,flow,1 from email_flow_enrollments where store_id = st and email = 'uno@gmail.com' and flow = 'sin_pedido';
    raise exception 'dejó mandar dos veces el mismo paso';
  exception when unique_violation then null;
  end;
  if (select sum(ordered) from email_flow_stats(org) where flow = 'sin_pedido') <> 1 then raise exception 'cuenta quien pidió después de un correo'; end if;

  -- 0393: la tienda avisa tarde. El cron pasó hace 10 minutos y recién llegan formularios de hace horas.
  update email_flow_settings set enabled_at = now() - interval '2 days', last_run_at = now() - interval '10 minutes' where store_id = st;
  perform pg_temp.formulario(31,'51910000031','tarde@gmail.com','true','5 hours 40 minutes');
  perform pg_temp.formulario(32,'51910000032','tardepidio@gmail.com','true','5 hours 40 minutes');
  perform pg_temp.pedido(32,'51910000098','tardepidio@gmail.com','no','5 hours');
  perform pg_temp.formulario(33,'51910000033','muytarde@gmail.com','true','15 hours');
  r := email_flow_tick(st, array['gmial.com']);
  select string_agg(split_part(email,'@',1)||':'||status, ' ' order by email) into got from email_flow_enrollments where store_id = st and email like '%tarde%';
  if got is distinct from 'tarde:activo tardepidio:detenido' then raise exception 'formularios atrasados: % (%)', got, r; end if;

  if has_table_privilege('authenticated','public.email_flow_enrollments','select') or has_table_privilege('authenticated','public.email_flow_sends','select')
     or has_table_privilege('authenticated','public.email_flow_settings','select') or has_table_privilege('authenticated','public.email_opt_outs','select')
     or has_function_privilege('authenticated','public.email_flow_tick(uuid,text[])','execute') or has_function_privilege('anon','public.email_flow_stats(uuid)','execute') then
    raise exception 'el navegador no debe ver los flujos';
  end if;
end $$;
rollback;
