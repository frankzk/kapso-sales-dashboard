-- THROWAWAY DATABASE ONLY. 0359: coordinación reasigna o suelta la cita de un lead (y 0379: durante los 10 minutos del mensaje).
begin;
insert into auth.users(id,email) select ('cc035800-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'reassign-'||n||'@test.invalid' from generate_series(10,16)n;
insert into organizations(id,name) values('cc035800-0000-0000-0000-000000000001','Reassign'),('cc035800-0000-0000-0000-000000000004','Other');
-- 10 owner · 11, 12, 13 vendedoras · 14 owner de otra org · 15 viewer · 16 vendedora sin la tienda
insert into memberships(user_id,org_id,role) select ('cc035800-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'cc035800-0000-0000-0000-000000000001',case when n=10 then 'owner' when n=15 then 'viewer' else 'vendedora' end from generate_series(10,16)n where n<>14;
insert into memberships(user_id,org_id,role) values('cc035800-0000-0000-0000-000000000014','cc035800-0000-0000-0000-000000000004','owner');
insert into stores(id,org_id,name,shopify_domain) values('cc035800-0000-0000-0000-000000000002','cc035800-0000-0000-0000-000000000001','Reassign A','reassign-a.test');
insert into user_store_access(user_id,store_id) select user_id,'cc035800-0000-0000-0000-000000000002' from memberships
  where org_id='cc035800-0000-0000-0000-000000000001' and user_id<>'cc035800-0000-0000-0000-000000000016';
insert into leads(id,store_id,phone,name,status,category,first_seen_at,last_interaction_at,call_attempt_count,next_followup_at)
values('cc035800-0000-0000-0000-000000000101','cc035800-0000-0000-0000-000000000002','51935800001','Reasignar','nuevo','open',now()-interval '4 days',now()-interval '4 days',1,now()+interval '3 days');
do $$
declare
 o uuid:='cc035800-0000-0000-0000-000000000001'; s uuid:='cc035800-0000-0000-0000-000000000002';
 boss uuid:='cc035800-0000-0000-0000-000000000010'; a uuid:='cc035800-0000-0000-0000-000000000011';
 b uuid:='cc035800-0000-0000-0000-000000000012'; c uuid:='cc035800-0000-0000-0000-000000000013';
 foreign_owner uuid:='cc035800-0000-0000-0000-000000000014'; viewer uuid:='cc035800-0000-0000-0000-000000000015';
 outsider uuid:='cc035800-0000-0000-0000-000000000016';
 l uuid:='cc035800-0000-0000-0000-000000000101';
 cfg jsonb; r jsonb; followup timestamptz; before_row jsonb;
begin
 -- Reparto encendido: las tres asesoras con todos los bloques; la cita manda sobre los bloques.
 cfg:=jsonb_build_array(
   jsonb_build_object('userId',a,'blocks',array['carrito_reciente','interes_reciente','nuevo_sin_intencion','pendiente_con_interes','recuperacion'],'backup',false,'manualTake',true),
   jsonb_build_object('userId',b,'blocks',array['carrito_reciente','interes_reciente','nuevo_sin_intencion','pendiente_con_interes','recuperacion'],'backup',false,'manualTake',true),
   jsonb_build_object('userId',c,'blocks',array['carrito_reciente','interes_reciente','nuevo_sin_intencion','pendiente_con_interes','recuperacion'],'backup',false,'manualTake',true));
 perform save_lead_routing(o,boss,0,true,24,cfg);
 select next_followup_at into followup from leads where id=l;
 insert into lead_calls(lead_id,store_id,vendedora,kind,next_followup_at,occurred_at) values(l,s,b,'call',followup,now()-interval '2 days');

 -- La cita es de b: a no lo toma, y el aviso sabe cuándo se suelta.
 r:=lead_manual_take_check(a,l);
 if r->>'reason'<>'appointment' or (r->>'holder')::uuid<>b then raise exception 'appointment not protected: %',r; end if;
 if (r->>'releasesAt')::timestamptz<>followup+interval '2 hours' or (r->>'byReply')::boolean then raise exception 'release time wrong: %',r; end if;
 if (lead_routing_scope(a,array[s],l)->>'allowed')::boolean then raise exception 'queue ignored the appointment'; end if;

 -- Validaciones de la reasignación.
 if reassign_lead_appointment(foreign_owner,l,a,null,null)->>'reason'<>'store' then raise exception 'other org reassigned'; end if;
 if reassign_lead_appointment(viewer,l,a,null,null)->>'reason'<>'store' then raise exception 'viewer reassigned'; end if;
 if reassign_lead_appointment(boss,l,b,null,null)->>'reason'<>'misma' then raise exception 'same owner accepted'; end if;
 if reassign_lead_appointment(boss,l,viewer,null,null)->>'reason'<>'destino' then raise exception 'viewer accepted as advisor'; end if;
 if reassign_lead_appointment(boss,l,outsider,null,null)->>'reason'<>'destino' then raise exception 'advisor without the store accepted'; end if;
 if exists(select 1 from lead_appointment_reassignments where lead_id=l) then raise exception 'refused reassignment left a record'; end if;

 -- Pasa a a: ahora es de a; b ya no lo toma; a lo ve en su cola.
 update leads set claimed_by=b,claimed_at=now()-interval '1 minute' where id=l;
 select to_jsonb(x)-'claimed_by'-'claimed_at'-'updated_at'-'appointment_holder'-'appointment_holder_for'-'appointment_holder_since' into before_row from leads x where id=l;
 r:=reassign_lead_appointment(boss,l,a,'b no vino','Cita reasignada de B a A');
 if not (r->>'ok')::boolean or (r->>'from')::uuid<>b or (r->>'to')::uuid<>a then raise exception 'reassign failed: %',r; end if;
 if (select claimed_by from leads where id=l) is not null then raise exception 'previous claim kept the lead'; end if;
 if lead_manual_take_check(b,l)->>'reason'<>'appointment' or (lead_manual_take_check(b,l)->>'holder')::uuid<>a then raise exception 'reassigned appointment not protected'; end if;
 if not (lead_manual_take_check(a,l)->>'ok')::boolean then raise exception 'new owner cannot take: %',lead_manual_take_check(a,l); end if;
 if not (lead_routing_scope(a,array[s],l)->>'allowed')::boolean then raise exception 'new owner does not see it'; end if;
 if (lead_routing_scope(b,array[s],l)->>'allowed')::boolean then raise exception 'previous owner still sees it'; end if;
 if (select count(*) from lead_appointment_reassignments where lead_id=l and from_user=b and to_user=a and reason='b no vino' and actor=boss)<>1 then raise exception 'history missing'; end if;
 if (select count(*) from lead_calls where lead_id=l and kind='system' and note='Cita reasignada de B a A')<>1 then raise exception 'timeline line missing'; end if;
 if (select to_jsonb(x)-'claimed_by'-'claimed_at'-'updated_at'-'appointment_holder'-'appointment_holder_for'-'appointment_holder_since' from leads x where id=l)<>before_row
   then raise exception 'reassign changed the appointment or the lead history'; end if;

 -- La clienta escribe DESPUÉS de reasignar: 10 minutos para a, después se suelta.
 update leads set appointment_holder_since=now()-interval '30 minutes',last_inbound_at=now()-interval '1 minute' where id=l;
 r:=lead_manual_take_check(b,l);
 if r->>'reason'<>'appointment' or not (r->>'byReply')::boolean or (r->>'releasesAt')::timestamptz<>now()+interval '9 minutes' then raise exception 'reply hold wrong: %',r; end if;
 update leads set last_inbound_at=now()-interval '11 minutes' where id=l;
 if lead_manual_take_check(b,l)->>'reason' is not distinct from 'appointment' then raise exception 'reply did not release the reassigned appointment'; end if;
 -- Un mensaje ANTERIOR a la reasignación no la suelta.
 update leads set last_inbound_at=now()-interval '40 minutes' where id=l;
 if lead_manual_take_check(b,l)->>'reason'<>'appointment' then raise exception 'older reply released the reassignment'; end if;

 -- Si a deja de poder vender en la tienda, la cita no queda trabada.
 delete from user_store_access where user_id=a and store_id=s;
 if lead_manual_take_check(b,l)->>'reason' is not distinct from 'appointment' then raise exception 'removed advisor kept the appointment'; end if;
 if (select owner from lead_appointment_booking(l)) is not null then raise exception 'booking kept removed advisor'; end if;
 insert into user_store_access(user_id,store_id) values(a,s);

 -- Soltar: nadie la retiene; sigue el reparto normal.
 r:=reassign_lead_appointment(boss,l,null,null,null);
 if not (r->>'ok')::boolean then raise exception 'release failed: %',r; end if;
 if lead_manual_take_check(b,l)->>'reason' is not distinct from 'appointment' or lead_manual_take_check(c,l)->>'reason' is not distinct from 'appointment' then raise exception 'released appointment still held'; end if;
 if (select count(*) from lead_calls where lead_id=l and kind='system' and note='Cita reasignada por coordinación')<>1 then raise exception 'default timeline line missing'; end if;
 if reassign_lead_appointment(boss,l,null,null,null)->>'reason'<>'misma' then raise exception 'released twice'; end if;
 -- Una cita soltada se puede volver a asignar.
 if not (reassign_lead_appointment(boss,l,c,null,null)->>'ok')::boolean then raise exception 'released appointment could not be assigned again'; end if;
 if (lead_manual_take_check(a,l)->>'holder')::uuid<>c then raise exception 'second reassignment not applied'; end if;

 -- Una cita NUEVA de b vuelve a mandar la llamada: la reasignación vieja ya no vale.
 update leads set next_followup_at=now()+interval '5 days',last_inbound_at=null where id=l;
 insert into lead_calls(lead_id,store_id,vendedora,kind,next_followup_at,occurred_at) select l,s,b,'call',next_followup_at,now()-interval '1 minute' from leads where id=l;
 if (lead_manual_take_check(a,l)->>'holder')::uuid<>b then raise exception 'new appointment did not override the old reassignment'; end if;

 -- Una cita que venció hace más de 2 horas ya está suelta: no hay nada que reasignar.
 update leads set next_followup_at=now()-interval '3 hours' where id=l;
 update lead_calls set next_followup_at=now()-interval '3 hours' where lead_id=l and kind='call' and occurred_at=now()-interval '1 minute';
 if reassign_lead_appointment(boss,l,a,null,null)->>'reason'<>'vencida' then raise exception 'expired appointment reassigned'; end if;

 -- 0379: vencida pero la clienta acaba de escribir: la toma se la devuelve 10 minutos a b
 -- (aunque la cita esté vencida), y coordinación ahora sí la puede soltar.
 update leads set last_inbound_at=now()-interval '30 seconds' where id=l;
 r:=lead_manual_take_check(a,l);
 if r->>'reason'<>'appointment' or not (r->>'byReply')::boolean or (r->>'holder')::uuid<>b then raise exception 'reply hold on expired appointment missing: %',r; end if;
 r:=reassign_lead_appointment(boss,l,null,null,null);
 if not (r->>'ok')::boolean then raise exception 'expired appointment held by reply could not be released: %',r; end if;
 if lead_manual_take_check(a,l)->>'reason' is not distinct from 'appointment' then raise exception 'released reply hold still held'; end if;
 -- Ya soltada, no queda nada que retenga: vuelve a ser «vencida».
 if reassign_lead_appointment(boss,l,a,null,null)->>'reason'<>'vencida' then raise exception 'released expired appointment reassigned again'; end if;
 -- Pasarla a otra asesora en esos 10 minutos: se queda con la reserva de lead abierto.
 update leads set appointment_holder=null,appointment_holder_for=null,appointment_holder_since=null,last_inbound_at=now()-interval '20 seconds',claimed_by=null,claimed_at=null where id=l;
 r:=reassign_lead_appointment(boss,l,c,null,null);
 if not (r->>'ok')::boolean or (r->>'to')::uuid<>c then raise exception 'expired reply hold could not be reassigned: %',r; end if;
 if (select claimed_by from leads where id=l)<>c then raise exception 'new advisor did not get the 10 minutes'; end if;
 r:=lead_manual_take_check(a,l);
 if r->>'reason'<>'claimed' or (r->>'holder')::uuid<>c then raise exception 'others can take the reassigned reply hold: %',r; end if;

 -- Solo el servidor.
 if has_function_privilege('anon','public.reassign_lead_appointment(uuid,uuid,uuid,text,text)','execute')
   or has_function_privilege('authenticated','public.reassign_lead_appointment(uuid,uuid,uuid,text,text)','execute')
   or has_function_privilege('authenticated','public.lead_appointment_booking(uuid)','execute')
   or has_table_privilege('authenticated','public.lead_appointment_reassignments','select') then raise exception 'reassignment exposed to the browser'; end if;
end $$;
rollback;
