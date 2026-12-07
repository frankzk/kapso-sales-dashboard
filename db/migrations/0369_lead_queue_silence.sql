-- ============================================================================
-- 0369_lead_queue_silence.sql — los leads callados hace más de 96 días salen de
-- «Por llamar» (decisión del owner, 07-12-2026; MOM «Los leads que ya no
-- vuelven salen de Por llamar»).
--
-- POR QUÉ. El owner: «en cierta fecha ya los leads mueren… a partir de qué
-- tiempo de un lead que se quedó quieto ya nunca se generó un pedido… más un
-- día por si acaso, sacarlos». Medido el 06-12-2026 en 4.276 ventas registradas
-- desde la gaveta con el silencio del cliente conocido: el 99 % se cerró antes
-- de 95,4 días de silencio. Corte: 96 días. El 07-12 la cola «Todas» iba en
-- ~17.300 leads, cerca del tope de lectura (20.000, que sube a 30.000 en el
-- mismo cambio del código); el corte saca ~1.750.
--
-- LA REGLA (`lead_queue_alive`). Un lead sigue en «Por llamar» si:
--   * el cliente escribió (`last_inbound_at`) o apareció (`first_seen_at`) en
--     los últimos 96 días, o armó un carrito en ese tiempo (`draft_orders`, la
--     misma señal de interés que usa el reparto). El 07-12 eran 151 leads que
--     nunca escribieron y sí armaron un carrito;
--   * o tiene una cita desde hoy en adelante (`next_followup_at`);
--   * o no tiene ninguna de las dos fechas (no se sabe cuánto lleva).
-- Los 96 días se cuentan desde la medianoche de hoy en Lima: el corte se mueve
-- una vez al día y lista y conteos usan el mismo. No se toca ningún lead.
--
-- QUÉ CAMBIA. Solo «Por llamar» y «Sin llamar»:
--   1. `lead_queue_alive` (nueva, sin cláusula SET para que se incruste; el
--      carrito se busca solo si los mensajes no alcanzan, por el índice
--      `draft_orders_store_gid_idx`, que ya trae `created_at`).
--   2. `queue_alive(leads)`: la misma regla como columna calculada, para que la
--      lista de la pantalla la lea con un filtro (`queue_alive=is.true`).
--   3. `lead_queue_counts`: el cuerpo de la 0289 con el corte en esos dos.
--   4. `lead_insights_rollup`: «sin llamar» por día con el corte (el de la 0289).
--   5. `lead_routing_scope`: el cuerpo de la 0359 con el corte en esos dos
--      conteos; el reparto, las reservas y los demás conteos, iguales. Repite
--      el `work_mem` de la 0362.
-- El código no corta mientras la 0369 no esté (la columna no existe y lee como
-- antes). Aplicada, corta solo en ≤ 10 minutos.
--
-- Se puede correr dos veces. No borra ni cambia datos.
-- ============================================================================

-- 1. ¿Sigue el lead en «Por llamar»? Estable (la zona de Lima y `draft_orders`).
create or replace function public.lead_queue_alive(
  p_first_seen timestamptz, p_last_inbound timestamptz, p_followup timestamptz,
  p_store_id uuid, p_draft_gid text, p_now timestamptz
) returns boolean language sql stable security invoker as $$
  select case
    when p_followup >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') then true
    when coalesce(greatest(p_first_seen, p_last_inbound)
      >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') - interval '96 days', true) then true
    when p_draft_gid is null then false
    else exists (
      select 1 from public.draft_orders d
      where d.store_id = p_store_id and d.draft_order_gid = p_draft_gid and d.created_at <= p_now
        and d.created_at >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') - interval '96 days')
  end
$$;
revoke all on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) from public, anon;
grant execute on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) to authenticated, service_role;

-- 2. La misma regla como columna calculada de `leads` (PostgREST: `queue_alive`).
create or replace function public.queue_alive(l public.leads)
returns boolean language sql stable security invoker as $$
  select public.lead_queue_alive(l.first_seen_at, l.last_inbound_at, l.next_followup_at, l.store_id, l.draft_order_gid, now())
$$;
revoke all on function public.queue_alive(public.leads) from public, anon;
grant execute on function public.queue_alive(public.leads) to authenticated, service_role;

-- 3. Los conteos por tienda (cuerpo de la 0289).
create or replace function public.lead_queue_counts(p_store_id uuid,p_handoff_cutoff timestamptz,p_now timestamptz)
returns table(por_llamar bigint,handoff bigint,yape bigint,seguimientos bigint,ganados bigint,perdidos bigint,sin_llamar bigint,total bigint,last_change timestamptz)
language sql stable security invoker set search_path = public as $$
  select
    count(*) filter (where category in ('open','hot') and status <> 'yape_por_verificar' and public.lead_queue_alive(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,p_now)),
    count(*) filter (where needs_attention and handoff_at >= p_handoff_cutoff),
    count(*) filter (where status = 'yape_por_verificar'),
    count(*) filter (where next_followup_at is not null and next_followup_at <= p_now),
    count(*) filter (where category = 'won'), count(*) filter (where category = 'lost'),
    count(*) filter (where public.lead_in_call_queue(status,category,call_queue_ready,contact_opt_out_at,has_order,order_id,next_followup_at) and public.lead_queue_alive(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,p_now)),
    count(*),max(updated_at)
  from public.leads where store_id = p_store_id
$$;
revoke all on function public.lead_queue_counts(uuid,timestamptz,timestamptz) from public, anon;
grant execute on function public.lead_queue_counts(uuid,timestamptz,timestamptz) to authenticated, service_role;

-- 4. «Sin llamar» por día del panel (cuerpo de la 0289).
create or replace function public.lead_insights_rollup(p_store_ids uuid[],p_window_start timestamptz,p_tz text,p_today text)
returns table(bucket text,key text,n bigint)
language sql stable security invoker set search_path = public as $$
  select 'sin_llamar', to_char(coalesce(last_interaction_at,first_seen_at) at time zone p_tz,'YYYY-MM-DD'),count(*)
  from public.leads
  where store_id = any(p_store_ids)
    and public.lead_in_call_queue(status,category,call_queue_ready,contact_opt_out_at,has_order,order_id,next_followup_at)
    and public.lead_queue_alive(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,now())
    and coalesce(last_interaction_at,first_seen_at) is not null group by 2
$$;
revoke all on function public.lead_insights_rollup(uuid[],timestamptz,text,text) from public, anon;
grant execute on function public.lead_insights_rollup(uuid[],timestamptz,text,text) to authenticated, service_role;

-- 5. El reparto (cuerpo de la 0359; solo cambian los conteos por_llamar y sin_llamar).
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
  -- 0359: si coordinación reasignó la cita que el lead tiene ahora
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
    -- 0369: «Por llamar» y «Sin llamar» sin los leads callados hace más de 96 días.
    'por_llamar',count(*) filter(where allowed and category in ('open','hot') and status<>'yape_por_verificar' and public.lead_queue_alive(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,now())),
    'handoff',count(*) filter(where allowed and needs_attention and handoff_at>=now()-interval '24 hours'),
    'yape',count(*) filter(where allowed and status='yape_por_verificar'),
    'seguimientos',count(*) filter(where allowed and next_followup_at<=now()),
    -- 0312: solo la cola entera lee ganados/perdidos; un lead suelto no los cuenta.
    'ganados',case when p_lead is null and (select bool_or(enabled and advisor) from scope) then (select count(*) from leads l join scope s on s.id=l.store_id where l.category='won') else 0 end, 'perdidos',case when p_lead is null and (select bool_or(enabled and advisor) from scope) then (select count(*) from leads l join scope s on s.id=l.store_id where l.category='lost') else 0 end,
    'sin_llamar',count(*) filter(where allowed and public.lead_in_call_queue(status,category,call_queue_ready,contact_opt_out_at,has_order,order_id,next_followup_at) and public.lead_queue_alive(first_seen_at,last_inbound_at,next_followup_at,store_id,draft_order_gid,now())))
) from permitted
$$;

revoke all on function public.lead_routing_scope(uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.lead_routing_scope(uuid,uuid[],uuid) to service_role;
-- `create or replace` borra las cláusulas SET que no nombra: se repite la de la 0362.
alter function public.lead_routing_scope(uuid, uuid[], uuid) set work_mem = '32MB';
comment on function public.lead_routing_scope(uuid,uuid[],uuid) is
  'Alcance del reparto de Leads por bloques (MOM «Bloques por asesora»; 0295, 0299, 0312). Desde la 0322 la reserva por cita se suelta 2 h después de la cita o cuando la clienta vuelve a escribir; desde la 0351 ese mensaje la devuelve 10 minutos a quien agendó; desde la 0359 coordinación puede reasignar la cita o soltarla; desde la 0369 los conteos de Por llamar y Sin llamar no cuentan a los leads callados hace más de 96 días.';
