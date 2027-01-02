-- order_attribution (0404/0405) y agent_order_sales: el origen se guarda con el
-- pedido, sin datos de la clienta; un `raw` raro no impide guardar el pedido; y
-- las cuentas son las del Consolidado (ventas_por_origen, 0268). MOM §42.19.
begin;
insert into organizations(id,name) values('cc040400-0000-0000-0000-000000000001','Origen');
insert into stores(id,org_id,name,shopify_domain,timezone) values('cc040400-0000-0000-0000-000000000002','cc040400-0000-0000-0000-000000000001','Origen','origen.test','America/Lima');
insert into meta_ads(ad_id,campaign_id,campaign_name) values('120251739399700999','120247000000000999','WSP prueba');

insert into orders(store_id,shopify_order_id,name,created_at,total_amount,total_refunded,cancelled_at,line_items,raw) values
 -- Medianoche de Lima: el primero es del 30, el segundo del 29.
 ('cc040400-0000-0000-0000-000000000002','oa-1','#OA1','2026-12-30 05:00+00',150.10,0,null,'[{"title":"Semilla","price":150.10,"quantity":1}]',
  '{"note_attributes":[{"name":"utm_source","value":"tiktok"},{"name":"utm_campaign","value":"CBO Instinto | 2412"},{"name":"utm_content","value":"fk.mp4_1885113530627090"}],
    "woo":{"meta_data":[{"key":"_wc_order_attribution_source_type","value":"utm"},{"key":"_wc_order_attribution_session_entry","value":"https://ejemplo.test/p?phone=999&fbclid=x"},{"key":"_wc_order_attribution_referrer","value":"https://www.tiktok.com/#t"},{"key":"_billing_phone","value":"999999999"}]}}'),
 ('cc040400-0000-0000-0000-000000000002','oa-2','#OA2','2026-12-30 04:59+00',80,0,null,'[]','{"note_attributes":[]}'),
 ('cc040400-0000-0000-0000-000000000002','oa-3','#OA3','2026-12-30 20:00+00',100,0,'2026-12-30 21:00+00','[]','{"note_attributes":[{"name":"_utm_source","value":"facebook"},{"name":"ctwa_ad_id","value":"120251739399700999"}]}'),
 ('cc040400-0000-0000-0000-000000000002','oa-4','#OA4','2026-12-31 04:59+00',100,20,null,'[]','{"landing_site":"/products/x?utm_source=y","referring_site":""}'),
 -- Formas que no son las de siempre.
 ('cc040400-0000-0000-0000-000000000002','oa-5','#OA5','2026-12-30 20:00+00',null,0,null,'[]','{"note_attributes":{"a":1},"woo":{"meta_data":"x"}}'),
 ('cc040400-0000-0000-0000-000000000002','oa-6','#OA6','2026-12-30 20:00+00',10,0,null,'[]','{"note_attributes":["x",null,{"name":"utm_source","value":"  "}],"woo":[]}');

do $$
declare a order_attribution; n int; s uuid:='cc040400-0000-0000-0000-000000000002'; r jsonb; v jsonb; x timestamptz;
begin
 select t.* into a from order_attribution t join orders o on o.id=t.order_id where o.shopify_order_id='oa-1' and o.store_id=s;
 if a.utm_source is distinct from 'tiktok' or a.utm_id is not null or a.source_type is distinct from 'utm'
    or a.landing_url is distinct from 'https://ejemplo.test/p' or a.referrer is distinct from 'https://www.tiktok.com/' then raise exception 'origen mal leído: %',a; end if;
 if a::text like '%999999%' or a::text like '%phone%' then raise exception 'guardó un dato de la clienta'; end if;
 select count(*) into n from order_attribution t join orders o on o.id=t.order_id where o.store_id=s;
 if n<>3 then raise exception 'filas con señal: %, se esperaban 3',n; end if;

 -- Volver a guardar lo mismo no escribe; una marca nueva sí.
 update order_attribution set updated_at='2026-01-01' where order_id=a.order_id;
 update orders set raw=raw where id=a.order_id;
 select updated_at into x from order_attribution where order_id=a.order_id;
 if x<>'2026-01-01' then raise exception 'reescribió una fila sin cambios'; end if;
 update orders set raw=jsonb_set(raw,'{note_attributes,0,value}','"ig"') where id=a.order_id;
 if (select utm_source from order_attribution where order_id=a.order_id)<>'ig' then raise exception 'no siguió el cambio'; end if;

 -- Las cuentas del 30-12 son las del Consolidado.
 r:=agent_order_sales(s,'2026-12-30','2026-12-30');
 v:=ventas_por_origen(array[s],'2026-12-30','2026-12-30')->'filas';
 if (select sum((g->>'creados')::int-(g->>'anulados')::int) from jsonb_array_elements(r) g) is distinct from (select sum((g->>'pedidos')::int) from jsonb_array_elements(v) g)
 or (select sum((g->>'ventas')::numeric) from jsonb_array_elements(r) g) is distinct from (select sum((g->>'ingresos')::numeric) from jsonb_array_elements(v) g)
 or (select sum((g->>'anulados')::int) from jsonb_array_elements(r) g) is distinct from (select sum((g->>'cancelados')::int) from jsonb_array_elements(v) g)
 then raise exception 'no cuadra con ventas_por_origen: % contra %',r,v; end if;
 if (select sum((g->>'creados')::int) from jsonb_array_elements(r) g)<>5 then raise exception 'el día de Lima no corta bien: %',r; end if;
 if not exists(select 1 from jsonb_array_elements(r) g where g->>'ctwa_campaign_id'='120247000000000999' and (g->>'anulados')::int=1) then raise exception 'sin la campaña del clic a WhatsApp: %',r; end if;
 -- El mismo día, por pedido.
 r:=agent_order_sales(s,'2026-12-30','2026-12-30',true);
 if jsonb_array_length(r)<>5 or (select sum((g->>'neto')::numeric) from jsonb_array_elements(r) g where not (g->>'anulado')::boolean)<>240.10 then raise exception 'por producto: %',r; end if;
 if agent_order_sales(s,'2020-01-01','2020-01-02')<>'[]'::jsonb then raise exception 'sin pedidos debe ser una lista vacía'; end if;
 begin perform agent_order_sales(s,'2026-01-01','2026-12-31'); raise exception 'sin tope'; exception when raise_exception then if sqlerrm not like '%rango inv%' then raise; end if; end;

 -- Un fallo al copiar el origen no impide guardar el pedido.
 alter table order_attribution add constraint oa_falla check (utm_source is distinct from 'falla');
 insert into orders(store_id,shopify_order_id,created_at,raw) values(s,'oa-7',now(),'{"note_attributes":[{"name":"utm_source","value":"falla"}]}');
 if not exists(select 1 from orders where shopify_order_id='oa-7') then raise exception 'perdió el pedido'; end if;

 if has_table_privilege('authenticated','public.order_attribution','select') or has_table_privilege('anon','public.order_attribution','select')
 or has_function_privilege('authenticated','public.agent_order_sales(uuid,date,date,boolean)','execute')
 or not has_function_privilege('service_role','public.agent_order_sales(uuid,date,date,boolean)','execute') then raise exception 'permisos'; end if;
end $$;

-- Borrar un pedido borra su origen.
delete from orders where shopify_order_id='oa-1' and store_id='cc040400-0000-0000-0000-000000000002';
do $$ begin if exists(select 1 from order_attribution t where not exists(select 1 from orders o where o.id=t.order_id)) then raise exception 'origen huérfano'; end if; end $$;
set local role service_role;
insert into orders(store_id,shopify_order_id,created_at,raw) values('cc040400-0000-0000-0000-000000000002','oa-8','2026-12-30 20:00+00','{"note_attributes":[{"name":"utm_source","value":"tiktok"}]}');
do $$ begin if jsonb_array_length(agent_order_sales('cc040400-0000-0000-0000-000000000002','2026-12-30','2026-12-30'))<1 then raise exception 'el servidor no puede leer'; end if; end $$;
reset role;
rollback;
