\set ON_ERROR_STOP on
-- 0389: todo rechazo en la puerta entra en la Lista negra automática (owner,
-- 25-12-2026; MOM §41.11). Corre en el clúster desechable de verify-db, después
-- de todas las migraciones, en una transacción que se deshace.
--
-- Lo que se fija aquí:
--   · un rechazo cuenta aunque el pedido tenga un hecho de anulación de la
--     tienda; sin rechazo, ese pedido sigue sin contar;
--   · cuenta lo que la guía dijo antes (GF «Rechazada en puerta» que hoy es
--     «Devuelta», Aliclik y Swayp en la línea de tiempo);
--   · cuentan las novedades 15 y 16 de Swayp, y no las otras;
--   · quien recibió algo, la agencia y un comentario que habla de un rechazo no.
begin;
insert into organizations(id,name) values ('38900000-0000-0000-0000-000000000001','Rechazo smoke');
insert into stores(id,org_id,name,shopify_domain) values
 ('38900000-0000-0000-0000-000000000002','38900000-0000-0000-0000-000000000001','Rechazo smoke','rechazo-smoke.test');

create temp table caso(n int, phone text, cov text, status text, reported text, courier text, ev_kind text, ev_source text, ev_note text, cancel text) on commit drop;
insert into caso values
 -- 1: #KP214275 — Aliclik REFUSED y la venta terminada.
 ( 1,'931000001','lima','anulado','REFUSED · STORE_CENTRAL · CONFIRMED','aliclik',null,null,null,'woo_sale_ended_pending_return'),
 -- 2: GF dijo «Rechazada en puerta» y hoy la guía es «Devuelta».
 ( 2,'931000002','lima','anulado','RETURNED','gf_courier','courier_status','gf_courier','GF Courier: pendiente · Rechazada en puerta.','cancelled_woocommerce'),
 -- 3 y 4: Swayp, hoy (16) y en la línea de tiempo (15).
 ( 3,'931000003','provincia_cod','anulado','Swayp · Destinatario indica que ya no desea el producto (16)','fenix',null,null,null,'cancelled_woocommerce'),
 ( 4,'931000004','lima','anulado',null,'fenix','courier_status','fenix','Swayp: Novedad (6) · Destinatario indica que no ha comprado ningún producto (15).',null),
 -- 5: Aliclik lo dijo antes y hoy la guía es CANCEL.
 ( 5,'931000005','lima','anulado','CANCEL · RETURNED · CONFIRMED','aliclik','courier_status','aliclik','Aliclik: en_ruta · REFUSED · PICKED · CONFIRMED.','legacy_shopify_sale_cancelled'),
 -- 6: GF hoy, con subestado.
 ( 6,'931000006','lima','en_proceso','REFUSED:OTHER','gf_courier',null,null,null,null),
 -- 7: anulado sin rechazo: no cuenta.
 ( 7,'931000007','lima','anulado','CANCEL · RETURNED · CONFIRMED','aliclik',null,null,null,'woo_sale_ended_pending_return'),
 -- 8: otra novedad de Swayp: no es un rechazo.
 ( 8,'931000008','lima','anulado','Swayp · Teléfono errado (4)','fenix','courier_status','fenix','Swayp: Novedad (6) · Teléfono errado (4).',null),
 -- 9 y 10: rechazó uno y recibió otro: fuera.
 ( 9,'931000009','lima','anulado','REFUSED · RETURNED · CONFIRMED','aliclik',null,null,null,'cancelled_woocommerce'),
 (10,'931000009','agencia','entregado',null,'shalom',null,null,null,null),
 -- 11: por agencia no cuenta.
 (11,'931000011','agencia','anulado','REFUSED · RETURNED · CONFIRMED','aliclik',null,null,null,null),
 -- 12: un comentario que lo menciona no es un hecho del courier.
 (12,'931000012','lima','anulado',null,'aliclik','comment','manual','Aliclik: en_ruta · REFUSED · PICKED.',null);

insert into orders(id,store_id,shopify_order_id,name,customer_phone,raw)
 select ('38900000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,'38900000-0000-0000-0000-000000000002','lr-'||n,'#LR'||n,phone,'{}'::jsonb from caso;
insert into order_master(order_id,store_id,shopify_order_id,order_name,customer_phone,general_status)
 select ('38900000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,'38900000-0000-0000-0000-000000000002','lr-'||n,'#LR'||n,phone,status from caso;
insert into shipments(store_id,order_id,guide_code,courier,delivery_status,reported_status)
 select '38900000-0000-0000-0000-000000000002',('38900000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,'LR-'||n,courier,'anulado',reported from caso;
insert into order_events(store_id,order_id,kind,source,note)
 select '38900000-0000-0000-0000-000000000002'::uuid,('38900000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,ev_kind,ev_source,ev_note from caso where ev_kind is not null
 union all
 select '38900000-0000-0000-0000-000000000002'::uuid,('38900000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,cancel,'system',null from caso where cancel is not null;
-- La cobertura y el estado, a mano: los triggers los calculan desde el destino y las guías.
alter table order_master disable trigger user;
update order_master om set coverage=c.cov, general_status=c.status from caso c where om.shopify_order_id='lr-'||c.n;
alter table order_master enable trigger user;

do $$
declare
  org uuid := '38900000-0000-0000-0000-000000000001';
  got text;
  want text := '931000001:rechazo:1/1,931000002:rechazo:1/1,931000003:rechazo:1/1,931000004:rechazo:1/1,931000005:rechazo:1/1,931000006:rechazo:1/1';
begin
  select string_agg(phone||':'||reason||':'||failed||'/'||orders, ',' order by phone) into got from pago_online_candidates(org);
  if got is distinct from want then raise exception 'FAIL candidates: %', got; end if;
  if (pago_online_build(org, null, 'adelanto')->>'rechazos')::int <> 6 then raise exception 'FAIL rechazos count'; end if;
  if has_function_privilege('authenticated','public.pago_online_candidates(uuid)','execute')
     or has_function_privilege('anon','public.pago_online_candidates(uuid)','execute') then
    raise exception 'FAIL browser can call it';
  end if;
end $$;
rollback;
