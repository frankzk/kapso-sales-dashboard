-- ============================================================================
-- 0358_lead_appointment_reassign.sql — coordinación reasigna o suelta la cita
-- de un lead (decisión del owner, 28-11-2026; MOM «Bloques por asesora»).
--
-- POR QUÉ. Caso real (28-11-2026): Ross quiso tomar a una clienta de Kenku y
-- Kapta respondió «Este lead tiene una cita vigente con jessicagalarraga0. Pide
-- a coordinación que lo reasigne». La cita era para dentro de cuatro días y la
-- asesora no estaba; coordinación no tenía cómo reasignarla: la base bloquea a
-- todos por igual (también al owner) hasta 2 h después de la cita (0322) o 10
-- minutos después de que la clienta escriba (0351). El owner: «agrega el botón
-- reasignar para poder corregir estos de aquí y salvarlos».
--
-- LA REGLA.
--   * Quien tiene `leads.reassign` (dueño, admin, Supervisión, o concedido en
--     Equipo; lo comprueba el servidor) pasa la cita vigente del lead a otra
--     asesora de la tienda, o la suelta para que siga el reparto normal.
--   * La reasignación vale para ESA cita: se guarda la hora agendada
--     (`appointment_holder_for`). Si después alguien agenda otra fecha, manda la
--     llamada nueva como siempre y la reasignación queda sin efecto.
--   * Con la cita reasignada, la dueña es la nueva asesora y las reglas de
--     siempre cuentan desde la reasignación: se suelta 2 h después de la hora de
--     la cita, o cuando la clienta escribe DESPUÉS de la reasignación (con sus 10
--     minutos para la nueva dueña, 0351).
--   * Una asesora que deja de poder vender en la tienda no conserva la cita.
--   * Si otra persona tenía el lead abierto (reserva de 10 minutos), se le quita:
--     coordinación decide quién lo atiende ahora.
--   * Nada se borra: la llamada que agendó, la hora de la cita, los intentos y la
--     cola siguen igual. Queda el registro en `lead_appointment_reassignments`
--     (quién, de quién, a quién, motivo) y una línea en el historial del lead.
--
-- ALCANCE. Columnas nuevas en `leads`, una tabla de historial y dos funciones
-- nuevas; se reescriben con su cuerpo vigente letra a letra:
--   * `lead_routing_scope` (0351): la dueña de la cita sale de la reasignación
--     si la hay (`ap`); el resto, igual.
--   * `lead_manual_take_check` (0351): misma dueña, y dice CUÁNDO se suelta
--     (`releasesAt`, `byReply`) para que el aviso lo diga.
-- Rendimiento: tres columnas más del lead ya leído y, solo en los leads con una
-- reasignación vigente, la comprobación de la asesora. Sin índices nuevos. No
-- cambia datos. Correrla otra vez no cambia nada.
-- ============================================================================

alter table public.leads
  add column if not exists appointment_holder uuid references auth.users(id),
  add column if not exists appointment_holder_for timestamptz,
  add column if not exists appointment_holder_since timestamptz;
comment on column public.leads.appointment_holder is
  'Asesora a la que coordinación reasignó la cita (0358). Nula con appointment_holder_for = cita soltada para el reparto normal.';
comment on column public.leads.appointment_holder_for is
  'La hora de la cita (next_followup_at) que se reasignó. Si el lead agenda otra fecha, la reasignación deja de valer.';
comment on column public.leads.appointment_holder_since is
  'Cuándo se reasignó: desde ahí cuenta el mensaje de la clienta que suelta la cita.';

create table if not exists public.lead_appointment_reassignments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  store_id uuid not null references public.stores(id),
  lead_id uuid not null references public.leads(id) on delete cascade,
  actor uuid not null references auth.users(id),
  from_user uuid references auth.users(id),
  to_user uuid references auth.users(id),
  followup_at timestamptz not null,
  reason text,
  occurred_at timestamptz not null default clock_timestamp()
);
create index if not exists lead_appointment_reassignments_lead_idx on public.lead_appointment_reassignments(lead_id,occurred_at desc);
alter table public.lead_appointment_reassignments enable row level security;
revoke all on public.lead_appointment_reassignments from public,anon,authenticated;
grant select,insert on public.lead_appointment_reassignments to service_role;

-- La dueña de la cita vigente de UN lead y desde cuándo cuenta. Es la misma
-- regla que `lead_routing_scope` aplica a la cola entera (allí en bloque, por
-- rendimiento): la última llamada de una asesora habilitada con la misma fecha
-- agendada, salvo que coordinación la haya reasignado (0358).
create or replace function public.lead_appointment_booking(p_lead uuid)
returns table(owner uuid, booked_at timestamptz, reassigned boolean)
language sql stable security invoker set search_path=public,pg_temp as $$
  with l as (
    select x.*,s.org_id from leads x join stores s on s.id=x.store_id where x.id=p_lead
  ), booking as (
    select c.vendedora,c.occurred_at from lead_calls c
    join l on l.id=c.lead_id and l.store_id=c.store_id
    join memberships m on m.user_id=c.vendedora and m.org_id=l.org_id
    where c.kind='call' and l.category in ('open','hot') and l.next_followup_at is not null and c.next_followup_at=l.next_followup_at
      and c.occurred_at<=now()
      and (m.role in ('owner','admin','vendedora') or exists(select 1 from membership_roles r where r.org_id=l.org_id and r.user_id=c.vendedora and r.role='asesora'))
      and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=c.vendedora and sa.store_id=l.store_id))
    order by c.occurred_at desc,c.id desc limit 1
  ), r as (
    select l.*,(l.category in ('open','hot') and l.next_followup_at is not null
      and l.appointment_holder_for is not null and l.appointment_holder_for=l.next_followup_at) as reassigned from l
  )
  select
    case when r.reassigned then
      case when r.appointment_holder is not null and exists(select 1 from memberships m
        where m.user_id=r.appointment_holder and m.org_id=r.org_id
        and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=m.user_id and sa.store_id=r.store_id))
        and (m.role in ('owner','admin','vendedora') or exists(select 1 from membership_roles mr where mr.org_id=m.org_id and mr.user_id=m.user_id and mr.role='asesora')))
      then r.appointment_holder end
    else (select vendedora from booking) end,
    case when r.reassigned then greatest((select occurred_at from booking),r.appointment_holder_since)
    else (select occurred_at from booking) end,
    r.reassigned
  from r
$$;
revoke all on function public.lead_appointment_booking(uuid) from public,anon,authenticated;
grant execute on function public.lead_appointment_booking(uuid) to service_role;

create or replace function public.lead_routing_scope(p_actor uuid,p_stores uuid[],p_lead uuid default null)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
with scope as materialized (
  select s.id,s.org_id,coalesce(cfg.enabled,false) as enabled,coalesce(cfg.fresh_hours,24) as hours,coalesce(cfg.revision,0) as revision,
    (m.role='vendedora' or exists(select 1 from membership_roles r where r.org_id=m.org_id and r.user_id=m.user_id and r.role='asesora'))
    and m.role<>'owner' and not exists(select 1 from membership_roles r where r.org_id=m.org_id and r.user_id=m.user_id and r.role in ('administracion','supervision')) as advisor,
    coalesce(a.blocks,'{}'::text[]) as blocks,coalesce(a.backup,false) as backup
  from stores s join memberships m on m.org_id=s.org_id and m.user_id=p_actor
  left join lead_routing_settings cfg on cfg.org_id=s.org_id
  left join lead_routing_assignments a on a.org_id=s.org_id and a.user_id=p_actor
  where s.id=any(p_stores) and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.store_id=s.id and sa.user_id=p_actor))
), base as materialized (
  select l.id,l.store_id,l.category,l.status,l.call_attempt_count,l.first_seen_at,l.last_inbound_at,l.draft_order_gid,l.next_followup_at,l.claimed_by,l.claimed_at,l.updated_at,l.needs_attention,l.handoff_at,l.call_queue_ready,l.contact_opt_out_at,l.has_order,l.order_id,l.appointment_holder,l.appointment_holder_for,l.appointment_holder_since,sc.hours,sc.revision,sc.enabled and sc.advisor as restricted,sc.blocks,sc.backup,
    (coalesce(l.cart_item_count,0)>0 or nullif(l.draft_order_gid,'') is not null) as cart,
    (nullif(trim(l.district),'') is not null or coalesce(l.first_inbound_text,'') ~* 'https?://[^[:space:]]*/products/[^[:space:]]' or l.status in ('casi_cierra','yape_por_verificar')) as interest
  -- 0312: dos ramas excluyentes en vez de un OR sobre p_lead. La cola entera
  -- (p_lead nulo) entra por leads_store_category_idx y un lead suelto por
  -- leads_pkey; el OR obligaba a recorrer `leads` entera en las dos. Mismas
  -- filas que el filtro de la 0299.
  from scope sc cross join lateral (
    select l.id,l.store_id,l.category,l.status,l.call_attempt_count,l.first_seen_at,l.last_inbound_at,l.draft_order_gid,l.next_followup_at,l.claimed_by,l.claimed_at,l.updated_at,l.needs_attention,l.handoff_at,l.call_queue_ready,l.contact_opt_out_at,l.has_order,l.order_id,l.cart_item_count,l.district,l.first_inbound_text,l.appointment_holder,l.appointment_holder_for,l.appointment_holder_since from leads l
     where p_lead is null and sc.enabled and sc.advisor and l.store_id=sc.id and l.category in ('open','hot')
    union all
    select l.id,l.store_id,l.category,l.status,l.call_attempt_count,l.first_seen_at,l.last_inbound_at,l.draft_order_gid,l.next_followup_at,l.claimed_by,l.claimed_at,l.updated_at,l.needs_attention,l.handoff_at,l.call_queue_ready,l.contact_opt_out_at,l.has_order,l.order_id,l.cart_item_count,l.district,l.first_inbound_text,l.appointment_holder,l.appointment_holder_for,l.appointment_holder_since from leads l
     where l.id=p_lead and l.store_id=sc.id
  ) l
), drafts as materialized (
  select d.store_id,d.draft_order_gid,max(d.created_at) as created_at from draft_orders d
  join (select distinct store_id,draft_order_gid from base where category in ('open','hot') and restricted and draft_order_gid is not null)b using(store_id,draft_order_gid)
  where d.created_at<=now() group by d.store_id,d.draft_order_gid
), calls as materialized (
  -- 0322: la llamada que agendó la cita vigente con una asesora habilitada se
  -- marca una vez (`appointment`) y da la dueña y CUÁNDO se agendó. Mismas
  -- filas y mismo índice que la 0312; `offset 0` evita que la marca se copie
  -- en los dos agregados.
  select x.lead_id,max(x.occurred_at) as last_call_at,
    (array_agg(x.vendedora order by x.occurred_at desc,x.id desc) filter(where x.appointment))[1] as appointment_owner,
    max(x.occurred_at) filter(where x.appointment) as appointment_booked_at
  from (
    select c.lead_id,c.occurred_at,c.id,c.vendedora,
      (b.next_followup_at is not null and c.next_followup_at=b.next_followup_at
      and exists(select 1 from memberships m join stores st on st.org_id=m.org_id and st.id=c.store_id
        where m.user_id=c.vendedora and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=m.user_id and sa.store_id=st.id))
        and (m.role in ('owner','admin','vendedora') or exists(select 1 from membership_roles mr where mr.org_id=m.org_id and mr.user_id=m.user_id and mr.role='asesora')))) as appointment
    from lead_calls c join base b on b.id=c.lead_id and b.store_id=c.store_id
    where b.restricted and b.category in ('open','hot') and c.kind='call' and c.vendedora is not null and c.occurred_at<=now()
    offset 0
  ) x group by x.lead_id
), classified as materialized (
  select b.*,ap.appointment_owner,
    -- 0322: la reserva por cita se suelta 2 h después de la hora de la cita, o
    -- cuando la clienta escribió después de que se agendó (lib/lead-appointment-hold.ts).
    -- 0351: salvo durante los 10 minutos que siguen a ese mensaje, en los que el
    -- lead vuelve a ser de quien agendó, aunque la cita ya esté vencida.
    -- `coalesce`: sin mensaje entrante la comparación da nulo, y un nulo en el
    -- `case` de `permitted` saltaría la reserva en vez de mantenerla.
    coalesce(ap.appointment_owner is not null
      and not coalesce(b.last_inbound_at<=now() and b.last_inbound_at>ap.appointment_booked_at
        and b.last_inbound_at>now()-interval '10 minutes',false)
      and (b.next_followup_at<=now()-interval '2 hours'
      or (b.last_inbound_at<=now() and b.last_inbound_at>ap.appointment_booked_at)),false) as appointment_released,
    case
    when status='yape_por_verificar' then 'interes_reciente'
    when greatest(case when b.first_seen_at<=now() then b.first_seen_at end,case when b.last_inbound_at<=now() then b.last_inbound_at end,d.created_at)>=now()-make_interval(hours=>b.hours)
      and (coalesce(call_attempt_count,0)=0 or c.last_call_at is null or greatest(case when b.first_seen_at<=now() then b.first_seen_at end,case when b.last_inbound_at<=now() then b.last_inbound_at end,d.created_at)>c.last_call_at)
      then case when cart then 'carrito_reciente' when interest then 'interes_reciente' else 'nuevo_sin_intencion' end
    when cart or interest then 'pendiente_con_interes' else 'recuperacion' end as block
  from base b left join drafts d using(store_id,draft_order_gid) left join calls c on c.lead_id=b.id
  -- 0358: si coordinación reasignó la cita que el lead tiene ahora
  -- (`appointment_holder_for` = `next_followup_at`), la dueña es la nueva
  -- asesora —o nadie, si la soltó— y la reserva cuenta desde la reasignación.
  -- Una asesora que ya no puede vender en la tienda no conserva la cita.
  cross join lateral (
    select case when b.appointment_holder_for is not null and b.appointment_holder_for=b.next_followup_at
        then case when b.appointment_holder is not null and exists(select 1 from memberships m join stores st on st.org_id=m.org_id and st.id=b.store_id
          where m.user_id=b.appointment_holder and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=m.user_id and sa.store_id=st.id))
          and (m.role in ('owner','admin','vendedora') or exists(select 1 from membership_roles mr where mr.org_id=m.org_id and mr.user_id=m.user_id and mr.role='asesora')))
          then b.appointment_holder end
        else c.appointment_owner end as appointment_owner,
      case when b.appointment_holder_for is not null and b.appointment_holder_for=b.next_followup_at
        then greatest(c.appointment_booked_at,b.appointment_holder_since)
        else c.appointment_booked_at end as appointment_booked_at
  ) ap
), available as materialized (
  select a.org_id,sa.store_id,a.user_id,a.blocks from lead_routing_assignments a
  join memberships m on m.user_id=a.user_id and m.org_id=a.org_id
  join user_store_access sa on sa.user_id=a.user_id
  join scope s on s.id=sa.store_id and s.org_id=a.org_id
  join user_presence p on p.user_id=a.user_id and p.last_seen_at>=now()-interval '40 seconds'
  where (m.role='vendedora' or exists(select 1 from membership_roles mr where mr.org_id=m.org_id and mr.user_id=m.user_id and mr.role='asesora'))
  and (select count(*) from leads held where held.claimed_by=a.user_id and held.claimed_at>now()-interval '10 minutes' and held.category not in ('won','lost'))<2
), permitted as materialized (
  select c.*,case
    when not restricted or category not in ('open','hot') then true
    when claimed_by=p_actor and claimed_at>now()-interval '10 minutes' then true
    -- 0322: una cita suelta ya no reserva; sigue el reparto normal de abajo.
    when appointment_owner is not null and not appointment_released then appointment_owner=p_actor
    when block=any(blocks) then true
    when backup and block<>'recuperacion' and not exists(select 1 from available av where av.store_id=c.store_id and c.block=any(av.blocks)) then true
    else false end as allowed from classified c
)
select jsonb_build_object(
  'enabled',coalesce((select bool_or(enabled and advisor) from scope),false),
  'blocks',coalesce((select jsonb_agg(distinct b) from scope cross join unnest(blocks)b),'[]'::jsonb),
  'blockedIds',coalesce(jsonb_agg(id) filter(where not allowed),'[]'::jsonb),
  'allowed',case when p_lead is null then exists(select 1 from scope) else coalesce(bool_and(allowed),false) end,
  'signature',concat(max(updated_at),'|',max(revision),'|',md5(coalesce(string_agg(id::text,',' order by id) filter(where not allowed),'')),'|',floor(extract(epoch from now())/60)),
  'counts',jsonb_build_object(
    'por_llamar',count(*) filter(where allowed and category in ('open','hot') and status<>'yape_por_verificar'),
    'handoff',count(*) filter(where allowed and needs_attention and handoff_at>=now()-interval '24 hours'),
    'yape',count(*) filter(where allowed and status='yape_por_verificar'),
    'seguimientos',count(*) filter(where allowed and next_followup_at<=now()),
    -- 0312: solo la cola entera lee ganados/perdidos; un lead suelto no los cuenta.
    'ganados',case when p_lead is null and (select bool_or(enabled and advisor) from scope) then (select count(*) from leads l join scope s on s.id=l.store_id where l.category='won') else 0 end, 'perdidos',case when p_lead is null and (select bool_or(enabled and advisor) from scope) then (select count(*) from leads l join scope s on s.id=l.store_id where l.category='lost') else 0 end,
    'sin_llamar',count(*) filter(where allowed and public.lead_in_call_queue(status,category,call_queue_ready,contact_opt_out_at,has_order,order_id,next_followup_at)))
) from permitted
$$;
revoke all on function public.lead_routing_scope(uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.lead_routing_scope(uuid,uuid[],uuid) to service_role;
revoke all on function public.lead_routing_scope(uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.lead_routing_scope(uuid,uuid[],uuid) to service_role;
comment on function public.lead_routing_scope(uuid,uuid[],uuid) is
  'Alcance del reparto de Leads por bloques (MOM «Bloques por asesora»; 0295, 0299, 0312). Desde la 0322 la reserva por cita se suelta 2 h después de la cita o cuando la clienta vuelve a escribir; desde la 0351 ese mensaje la devuelve 10 minutos a quien agendó; desde la 0358 coordinación puede reasignar la cita o soltarla.';

create or replace function public.lead_manual_take_check(p_actor uuid,p_lead uuid)
returns jsonb language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare l leads%rowtype; o uuid; routed boolean; appointment record; by_reply boolean;
begin
  select * into l from leads where id=p_lead;
  if not found then return jsonb_build_object('ok',false,'reason','store'); end if;
  select s.org_id into o from stores s join memberships m on m.org_id=s.org_id and m.user_id=p_actor
    where s.id=l.store_id
    and (m.role in ('owner','admin','vendedora') or exists(select 1 from membership_roles r where r.org_id=m.org_id and r.user_id=m.user_id and r.role='asesora'))
    and (m.role in ('owner','admin') or exists(select 1 from user_store_access sa where sa.user_id=p_actor and sa.store_id=s.id));
  if o is null then return jsonb_build_object('ok',false,'reason','store'); end if;
  if l.claimed_by is not null and l.claimed_by<>p_actor and l.claimed_at>now()-interval '10 minutes' then
    return jsonb_build_object('ok',false,'reason','claimed','holder',l.claimed_by);
  end if;
  -- Same appointment ownership/release rule as 0322 and 0351. A manual
  -- permission cannot take a different advisor's still-valid appointment.
  -- 0358: the owner is the reassigned advisor when coordination reassigned it.
  select b.owner as vendedora,b.booked_at as occurred_at into appointment from lead_appointment_booking(l.id) b;
  by_reply:=coalesce(l.last_inbound_at<=now() and l.last_inbound_at>appointment.occurred_at
        and l.last_inbound_at>now()-interval '10 minutes',false);
  if appointment.vendedora is not null and appointment.vendedora<>p_actor
    and (by_reply
      or (l.next_followup_at>now()-interval '2 hours'
        and not coalesce(l.last_inbound_at<=now() and l.last_inbound_at>appointment.occurred_at,false))) then
    -- 0358: también cuándo se suelta sola, para que el aviso lo diga.
    return jsonb_build_object('ok',false,'reason','appointment','holder',appointment.vendedora,
      'releasesAt',case when by_reply then l.last_inbound_at+interval '10 minutes' else l.next_followup_at+interval '2 hours' end,
      'byReply',by_reply);
  end if;
  routed:=coalesce((lead_routing_scope(p_actor,array[l.store_id],l.id)->>'allowed')::boolean,false);
  if not routed and not(l.store_id=any(lead_manual_take_stores(p_actor,array[l.store_id]))) then
    return jsonb_build_object('ok',false,'reason','permission');
  end if;
  if (select count(*) from leads held where held.claimed_by=p_actor and held.claimed_at>now()-interval '10 minutes'
    and held.id<>l.id and held.category not in ('won','lost'))>=2 then
    return jsonb_build_object('ok',false,'reason','capacity');
  end if;
  return jsonb_build_object('ok',true,'manualException',not routed);
end $$;

revoke all on function public.lead_manual_take_check(uuid,uuid) from public,anon,authenticated;
grant execute on function public.lead_manual_take_check(uuid,uuid) to service_role;

-- Coordinación pasa la cita vigente a otra asesora (p_to) o la suelta (p_to
-- nulo). El permiso `leads.reassign` lo comprueba el servidor antes de llamar;
-- aquí se comprueba que quien reasigna y la asesora nueva pertenecen a la tienda.
-- p_note es la línea que queda en el historial del lead (con los nombres).
create or replace function public.reassign_lead_appointment(p_actor uuid,p_lead uuid,p_to uuid,p_reason text,p_note text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare l leads%rowtype; o uuid; cur record;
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
  if l.next_followup_at<=now()-interval '2 hours' then
    return jsonb_build_object('ok',false,'reason','vencida');
  end if;
  select b.owner,b.booked_at,b.reassigned into cur from lead_appointment_booking(l.id) b;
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
    claimed_by=case when claimed_by is distinct from p_to then null else claimed_by end,
    claimed_at=case when claimed_by is distinct from p_to then null else claimed_at end
  where id=l.id;
  insert into lead_appointment_reassignments(org_id,store_id,lead_id,actor,from_user,to_user,followup_at,reason)
    values(o,l.store_id,l.id,p_actor,cur.owner,p_to,l.next_followup_at,nullif(trim(coalesce(p_reason,'')),''));
  insert into lead_calls(lead_id,store_id,vendedora,kind,note)
    values(l.id,l.store_id,p_actor,'system',coalesce(nullif(trim(coalesce(p_note,'')),''),'Cita reasignada por coordinación'));
  return jsonb_build_object('ok',true,'from',cur.owner,'to',p_to);
end $$;
revoke all on function public.reassign_lead_appointment(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.reassign_lead_appointment(uuid,uuid,uuid,text,text) to service_role;
