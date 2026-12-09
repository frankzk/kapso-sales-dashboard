-- ============================================================================
-- 0379_lead_reassign_reply_hold.sql — «Reasignar cita» también durante los 10
-- minutos en que la clienta escribió (owner, 09-12-2026; MOM «Bloques por
-- asesora», «Coordinación reasigna o suelta la cita»).
--
-- POR QUÉ. millonesalbornoz quiso tomar un lead y Kapta respondió «La clienta
-- acaba de escribir y el lead vuelve a millonestania5, que agendó la llamada:
-- es suyo hasta hoy a las 14:59. Puedes reasignarla con «Reasignar cita»». El
-- owner intentó soltarla y Kapta dijo «La cita venció hace más de 2 horas: el
-- lead ya está libre para quien le toque». No lo estaba: la toma (0351) retiene
-- el lead 10 minutos para quien agendó cuando la clienta escribe, AUNQUE la
-- cita esté vencida, y la reasignación (0359) rechazaba toda cita vencida sin
-- mirar esa retención. En esos 10 minutos nadie podía tomarlo ni soltarlo.
--
-- LA REGLA. La cita vencida hace más de 2 horas sigue sin reasignarse, salvo
-- mientras la clienta la retiene con su mensaje (los mismos 10 minutos de
-- `lead_manual_take_check`). Entonces coordinación puede:
--   * soltarla: nadie la retiene y sigue el reparto normal;
--   * pasarla a otra asesora: como la cita ya venció, lo único que retenía era
--     el mensaje, así que la asesora nueva se queda con esos 10 minutos como
--     reserva del lead abierto (`claimed_by`, la de 10 minutos de siempre).
-- Lo demás de la 0359 no cambia. Solo se reescribe `reassign_lead_appointment`.
-- No cambia datos. Correrla otra vez no cambia nada.
-- ============================================================================

create or replace function public.reassign_lead_appointment(p_actor uuid,p_lead uuid,p_to uuid,p_reason text,p_note text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare l leads%rowtype; o uuid; cur record; by_reply boolean; expired boolean;
begin
  select * into l from leads where id=p_lead for update;
  if not found then return jsonb_build_object('ok',false,'reason','store'); end if;
  select s.org_id into o from stores s join memberships m on m.org_id=s.org_id and m.user_id=p_actor
    where s.id=l.store_id and m.role<>'viewer'
    and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=p_actor and sa.store_id=s.id));
  if o is null then return jsonb_build_object('ok',false,'reason','store'); end if;
  if l.category not in ('open','hot') or l.next_followup_at is null then
    return jsonb_build_object('ok',false,'reason','sin_cita');
  end if;
  select b.owner,b.booked_at,b.reassigned into cur from lead_appointment_booking(l.id) b;
  -- 0379: la clienta escribió después de que se agendó, hace 10 minutos o menos:
  -- la toma se lo devuelve a quien agendó aunque la cita esté vencida (0351).
  by_reply:=coalesce(cur.owner is not null and l.last_inbound_at<=now() and l.last_inbound_at>cur.booked_at
    and l.last_inbound_at>now()-interval '10 minutes',false);
  expired:=l.next_followup_at<=now()-interval '2 hours';
  if expired and not by_reply then
    return jsonb_build_object('ok',false,'reason','vencida');
  end if;
  -- Sin llamada que la agendara ni reasignación previa, no hay cita que mover.
  -- Una cita ya soltada por coordinación sí se puede volver a asignar.
  if cur.owner is null and not coalesce(cur.reassigned,false) then return jsonb_build_object('ok',false,'reason','sin_cita'); end if;
  if p_to is not distinct from cur.owner then return jsonb_build_object('ok',false,'reason','misma'); end if;
  if p_to is not null and not exists(select 1 from memberships m
      where m.user_id=p_to and m.org_id=o
      and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=m.user_id and sa.store_id=l.store_id))
      and (m.role in ('owner','admin','vendedora') or exists(select 1 from membership_roles mr where mr.org_id=m.org_id and mr.user_id=m.user_id and mr.role='asesora'))) then
    return jsonb_build_object('ok',false,'reason','destino');
  end if;
  update leads set appointment_holder=p_to,appointment_holder_for=l.next_followup_at,appointment_holder_since=clock_timestamp(),
    -- 0379: con la cita vencida y retenida por el mensaje, la asesora nueva se queda con esos 10 minutos.
    claimed_by=case when expired and p_to is not null then p_to when claimed_by is distinct from p_to then null else claimed_by end,
    claimed_at=case when expired and p_to is not null then clock_timestamp() when claimed_by is distinct from p_to then null else claimed_at end
  where id=l.id;
  insert into lead_appointment_reassignments(org_id,store_id,lead_id,actor,from_user,to_user,followup_at,reason)
    values(o,l.store_id,l.id,p_actor,cur.owner,p_to,l.next_followup_at,nullif(trim(coalesce(p_reason,'')),''));
  insert into lead_calls(lead_id,store_id,vendedora,kind,note)
    values(l.id,l.store_id,p_actor,'system',coalesce(nullif(trim(coalesce(p_note,'')),''),'Cita reasignada por coordinación'));
  return jsonb_build_object('ok',true,'from',cur.owner,'to',p_to);
end $$;
revoke all on function public.reassign_lead_appointment(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.reassign_lead_appointment(uuid,uuid,uuid,text,text) to service_role;
comment on function public.reassign_lead_appointment(uuid,uuid,uuid,text,text) is
  'Coordinación reasigna o suelta la cita de un lead (0359). Desde la 0379 también una cita vencida mientras la clienta la retiene con su mensaje (10 minutos): soltarla la libera y pasarla a otra asesora le da esos 10 minutos.';
