-- THROWAWAY DATABASE ONLY. No production configuration or business rows.
-- 0400 changes HOW lead_routing_scope finds calls, carts and sellers, never WHAT
-- it answers: over an invented queue of 1,200 leads that mixes every condition
-- the routing reads, each (actor, stores, lead) answer must equal the 0369
-- body's, counts and signature included.
begin;
select setseed(0.4);
insert into auth.users(id,email)
select ('cc040000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'routing-once-'||n||'@test.invalid' from generate_series(10,21)n;
insert into organizations(id,name) values('cc040000-0000-0000-0000-000000000001','Routing once');
insert into memberships(user_id,org_id,role)
select ('cc040000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'cc040000-0000-0000-0000-000000000001',
  case when n=10 then 'owner' when n in (11,12) then 'admin' when n=21 then 'viewer' else 'vendedora' end
from generate_series(10,21)n;
-- 12: admin who also sells; 13: seller who also supervises (sees everything).
insert into membership_roles(org_id,user_id,role) values
 ('cc040000-0000-0000-0000-000000000001','cc040000-0000-0000-0000-000000000012','asesora'),
 ('cc040000-0000-0000-0000-000000000001','cc040000-0000-0000-0000-000000000013','supervision');
insert into stores(id,org_id,name,shopify_domain) values
 ('cc040000-0000-0000-0000-000000000002','cc040000-0000-0000-0000-000000000001','Once A','routing-once-a.test'),
 ('cc040000-0000-0000-0000-000000000003','cc040000-0000-0000-0000-000000000001','Once B','routing-once-b.test');
-- 20 only enters store A: her appointments in store B hold nobody.
insert into user_store_access(user_id,store_id)
select m.user_id,s.id from memberships m cross join stores s
 where m.org_id='cc040000-0000-0000-0000-000000000001' and s.org_id=m.org_id
   and not (right(m.user_id::text,2)='20' and s.name='Once B');

create temp table t as
select n, md5('once-'||n)::uuid id, ('cc040000-0000-0000-0000-00000000000'||(2+n%2))::uuid store_id,
  random() a, random() b, random() c, random() d, random() e, random() f from generate_series(1,1200)n;
insert into leads(id,store_id,phone,name,status,category,first_seen_at,last_interaction_at,last_inbound_at,cart_item_count,district,
  first_inbound_text,draft_order_gid,inbound_count,call_attempt_count,next_followup_at,needs_attention,handoff_at,updated_at)
select id,store_id,'51'||(940000000+n),'once '||n,
  case when a<0.03 then 'yape_por_verificar' when a<0.06 then 'casi_cierra' when a<0.3 then 'no_responde' else 'nuevo' end,
  case when b<0.1 then 'won' when b<0.2 then 'lost' when b<0.3 then 'hot' else 'open' end,
  case when c<0.03 then null else now()-c*(case when n%4=0 then interval '30 hours' else interval '190 days' end) end, now(),
  case when d<0.5 then now()-d*c*(case when n%4=0 then interval '30 hours' else interval '300 days' end) when d<0.53 then now()+interval '1 hour' when d<0.6 then now()-interval '4 minutes' end,
  case when e<0.15 then 1 else 0 end, case when e>0.9 then 'Lima' when e>0.88 then '  ' end,
  case when f<0.1 then 'Me interesa https://tienda.test/products/x' when f<0.15 then 'HTTPS://TIENDA.TEST/PRODUCTS/Y?z=1'
       when f<0.2 then 'https://tienda.test/collections/todo' when f<0.8 then 'Hola, información' end,
  case when n%5=0 then 'gid://shopify/DraftOrder/4000'||n when n%47=0 then '' end,1,(f*3)::int,
  case when d>0.75 then date_trunc('minute',now()+(a-0.5)*interval '12 hours') end,
  n%11=0, case when n%11=0 then now()-e*interval '40 hours' end, now()-a*interval '9 days'
from t;
-- Carts of every age, one of them missing and some with a second, newer draft.
insert into draft_orders(store_id,shopify_draft_order_id,draft_order_gid,status,created_at)
select store_id,'4000'||n,'gid://shopify/DraftOrder/4000'||n,'open',now()-f*f*interval '150 days' from t where n%5=0 and n%35<>0;
insert into draft_orders(store_id,shopify_draft_order_id,draft_order_gid,status,created_at)
select store_id,'future'||n,'gid://shopify/DraftOrder/4000'||n,'open',now()+interval '2 hours' from t where n%40=0
on conflict do nothing;
-- Calls: some book the current appointment, some come from people who cannot
-- sell there, some are in the future, some are not calls.
insert into lead_calls(lead_id,store_id,vendedora,kind,new_status,next_followup_at,occurred_at)
select t.id,t.store_id,case when g=1 and t.a<0.1 then null else ('cc040000-0000-0000-0000-'||lpad((10+(t.n*g)%12)::text,12,'0'))::uuid end,
  case when t.n%13=0 and g=2 then 'note' else 'call' end,'volver_a_llamar',
  case when (t.n+g)%3>0 then l.next_followup_at end,
  case when t.n%29=0 and g=3 then now()+interval '5 minutes' else now()-t.e*g*interval '20 hours' end
from t join leads l on l.id=t.id cross join generate_series(1,3)g where t.n%3>0 or t.d>0.75;
-- Reassigned appointments: to a seller, to someone who cannot sell there, and released.
update leads l set appointment_holder=case t.n%3 when 0 then 'cc040000-0000-0000-0000-000000000015'::uuid when 1 then 'cc040000-0000-0000-0000-000000000021' end,
  appointment_holder_for=case when t.n%7=0 then l.next_followup_at-interval '1 day' else l.next_followup_at end,
  appointment_holder_since=now()-t.f*interval '10 hours'
from t where t.id=l.id and t.n%4=0 and l.next_followup_at is not null;
update leads l set claimed_by=('cc040000-0000-0000-0000-'||lpad((14+t.n%3)::text,12,'0'))::uuid,
  claimed_at=now()-case when t.n%2=0 then interval '2 minutes' else interval '30 minutes' end
from t where t.id=l.id and t.n%90=0;
insert into user_presence(user_id,last_seen_at) values
 ('cc040000-0000-0000-0000-000000000016',now()),('cc040000-0000-0000-0000-000000000017',now()-interval '5 minutes')
 on conflict(user_id) do update set last_seen_at=excluded.last_seen_at;
do $$ begin
 perform save_lead_routing('cc040000-0000-0000-0000-000000000001','cc040000-0000-0000-0000-000000000010',0,true,24,'[
  {"userId":"cc040000-0000-0000-0000-000000000012","blocks":["carrito_reciente"],"backup":false},
  {"userId":"cc040000-0000-0000-0000-000000000014","blocks":["carrito_reciente","interes_reciente","nuevo_sin_intencion","pendiente_con_interes","recuperacion"],"backup":false},
  {"userId":"cc040000-0000-0000-0000-000000000015","blocks":["recuperacion"],"backup":false},
  {"userId":"cc040000-0000-0000-0000-000000000016","blocks":["pendiente_con_interes"],"backup":false},
  {"userId":"cc040000-0000-0000-0000-000000000017","blocks":["interes_reciente"],"backup":false},
  {"userId":"cc040000-0000-0000-0000-000000000018","blocks":[],"backup":true},
  {"userId":"cc040000-0000-0000-0000-000000000019","blocks":["nuevo_sin_intencion"],"backup":true}]'::jsonb);
end $$;
analyze leads; analyze lead_calls; analyze draft_orders;

-- Whole queues for everybody, and 260 single leads for the eight who route.
create temp table once_cases as
select row_number() over () as case_id, a.actor, s.stores, l.lead
from (select ('cc040000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid actor, n from generate_series(10,22)n) a
cross join (values (array['cc040000-0000-0000-0000-000000000002']::uuid[]),
  (array['cc040000-0000-0000-0000-000000000002','cc040000-0000-0000-0000-000000000003']::uuid[])) s(stores)
cross join (select null::uuid lead union all select id from t where n%5 in (0,4) and n<=640
  union all select 'cc040000-0000-0000-0000-0000000000ff'::uuid) l
where l.lead is null or (a.n in (10,12,13,14,15,18,19,20) and cardinality(s.stores)=2);
create temp table once_new as select case_id, lead_routing_scope(actor,stores,lead) j from once_cases;

-- The 0369 body, inside this transaction only, answers the same cases.
\ir ../../db/migrations/0369_lead_queue_silence.sql
create temp table once_old as select case_id, lead_routing_scope(actor,stores,lead) j from once_cases;
do $$
declare n int; total int; queues int; alive int; held int; d text;
begin
 select count(*) into total from once_cases;
 select count(*), min(c.actor||' '||coalesce(c.lead::text,'whole queue')||' '||(o.j->'counts')::text||' / '||(w.j->'counts')::text)
   into n, d from once_old o join once_new w using(case_id) join once_cases c using(case_id)
  where (o.j-'blockedIds') is distinct from (w.j-'blockedIds')
     or (select array_agg(x order by x) from jsonb_array_elements_text(o.j->'blockedIds') x)
        is distinct from (select array_agg(x order by x) from jsonb_array_elements_text(w.j->'blockedIds') x);
 if n>0 then raise exception '0400 scope differs from 0369 in % of % cases, e.g. %',n,total,d; end if;
 if total<2000 then raise exception 'too few cases compared: %',total; end if;
 -- The comparison bites: queues with routing on, leads left out as silent and
 -- leads held by somebody else's appointment.
 select count(*) into queues from once_cases c join once_new w using(case_id)
  where c.lead is null and (w.j->>'enabled')::boolean and jsonb_array_length(w.j->'blockedIds')>0;
 if queues<12 then raise exception 'only % routed queues compared',queues; end if;
 select count(*) filter (where lead_queue_alive(l.first_seen_at,l.last_inbound_at,l.next_followup_at,l.store_id,l.draft_order_gid,now())),
        count(*) filter (where not lead_queue_alive(l.first_seen_at,l.last_inbound_at,l.next_followup_at,l.store_id,l.draft_order_gid,now()))
   into alive, held from leads l join t using(id) where l.category in ('open','hot');
 if alive<200 or held<50 then raise exception 'seed does not exercise the silence cut: % alive, % silent',alive,held; end if;
 if not exists(select 1 from leads l join t using(id) where l.category='open' and l.draft_order_gid<>''
     and not lead_queue_alive(l.first_seen_at,l.last_inbound_at,l.next_followup_at,l.store_id,null,now())
     and lead_queue_alive(l.first_seen_at,l.last_inbound_at,l.next_followup_at,l.store_id,l.draft_order_gid,now())) then
   raise exception 'seed has no silent lead kept alive by a recent cart'; end if;
 -- The advisor with every block is only left out by other people's appointments.
 select jsonb_array_length(w.j->'blockedIds') into held from once_cases c join once_new w using(case_id)
  where c.lead is null and c.actor='cc040000-0000-0000-0000-000000000014' and cardinality(c.stores)=2;
 if coalesce(held,0)<5 then raise exception 'seed has only % appointments held by others',held; end if;
end $$;
rollback;
