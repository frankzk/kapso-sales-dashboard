-- THROWAWAY DATABASE ONLY. 0401 + 0402: the phone search uses its index and
-- returns what a full read returns; the three functions that skip RLS are only
-- for the server.
begin;
do $$
declare f regprocedure;
begin
 foreach f in array array['public.read_lead_experiment(text,integer)','public.read_lead_coverage(text,integer)','public.backfill_order_sales()']::regprocedure[] loop
   if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
   or not has_function_privilege('service_role',f,'execute') then raise exception '% is open to the browser',f; end if;
   if exists(select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid=f and a.grantee=0) then raise exception '% is open to public',f; end if;
 end loop;
end $$;
set local role authenticated;
do $$ begin
 perform public.backfill_order_sales();
 raise exception 'a signed-in browser ran backfill_order_sales';
exception when insufficient_privilege then null; end $$;
reset role;
set local role service_role;
select count(*) from public.read_lead_experiment('sin-datos',7);
select count(*) from public.read_lead_coverage('sin-datos',7);
reset role;

insert into organizations(id,name) values('cc040100-0000-0000-0000-000000000001','Phone tail');
insert into stores(id,org_id,name,shopify_domain) values('cc040100-0000-0000-0000-000000000002','cc040100-0000-0000-0000-000000000001','Tail','phone-tail.test');
insert into orders(store_id,shopify_order_id,customer_phone,created_at)
select 'cc040100-0000-0000-0000-000000000002','tail-'||n,
  case n%5 when 0 then '+51 9'||lpad((n/5)::text,8,'0') when 1 then '519'||lpad((n/5)::text,8,'0') when 2 then '9'||lpad((n/5)::text,8,'0')
       when 3 then '00519'||lpad((n/5)::text,8,'0') end, now()-interval '1 day' from generate_series(0,4999)n;
insert into shipments(id,store_id,order_id,courier,guide_code,delivery_status)
select 'cc040100-0000-0000-0000-000000000009',store_id,id,'aliclik','TAIL1','anulado' from orders where shopify_order_id='tail-35';
analyze orders;
do $$
declare line text; plan text:=''; n int;
begin
 -- Same customer, four ways of writing the phone; the source order itself does not count.
 n:=jsonb_array_length(swayp_auto_snapshot('cc040100-0000-0000-0000-000000000009')->'history');
 if n<>3 then raise exception 'customer history has % orders, expected 3',n; end if;
 -- The expression below is the one in swayp_auto_snapshot, letter by letter.
 if (select prosrc from pg_proc where oid='public.swayp_auto_snapshot(uuid)'::regprocedure)
    not like '%right(regexp_replace(h.customer_phone,''[^0-9]'','''',''g''),9)=right(regexp_replace(o.customer_phone,''[^0-9]'','''',''g''),9)%' then
   raise exception 'swayp_auto_snapshot no longer searches by the indexed expression'; end if;
 for line in execute $q$explain select h.id from orders h where right(regexp_replace(h.customer_phone,'[^0-9]','','g'),9)='900000007'$q$ loop plan:=plan||line||E'\n'; end loop;
 if plan !~ 'orders_phone_tail_idx' then raise exception 'phone search does not use its index: %',plan; end if;
end $$;
rollback;
