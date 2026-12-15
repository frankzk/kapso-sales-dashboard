-- 0383_swayp_emission_rejected.sql — un rechazo de Swayp ya no traba el pedido.
--
-- QUÉ PASABA (15-12-2026, #KP213504). Al crear la guía Swayp directa, Swayp
-- respondió HTTP 400 «No tienes autorización para usar los productos: AURE026»
-- (el mismo código salió 164 veces hasta el 12-12; hoy Swayp también rechaza
-- AURE024). Swayp no creó nada, pero `emitSwaypOnce` deja TODO error en
-- `review`, y `swayp_emission_claim` lee una emisión en `review` como «a medio
-- hacer»: cada intento siguiente decía «Emisión previa o incierta: revisar
-- antes de emitir otra guía» y el pedido quedaba trabado sin decir por qué.
-- Eran tres pedidos el 15-12-2026.
--
-- QUÉ CAMBIA.
--   - Un estado nuevo, `rejected`: Swayp respondió 4xx con su motivo, así que
--     no hay guía que buscar. Lo escribe la app (lib/swayp-emission.ts), que
--     además libera la `source_key` (le agrega «#rechazada-<id>») para que el
--     mismo intento se pueda repetir corregido.
--   - `swayp_emission_claim` (la de la 0231, sin otro cambio) no cuenta una
--     emisión `rejected` como previa ni sus productos como reservados.
--   - Lo incierto sigue igual: un timeout, un 5xx o una respuesta sin guía
--     quedan en `review` y frenan, porque ahí Swayp pudo haber creado el
--     paquete.
--   - Las emisiones que hoy están en `review` por un 4xx (sin hija, con su
--     error «Swayp API HTTP 4xx») pasan a `rejected` con la clave liberada.

alter table swayp_guide_emissions drop constraint if exists swayp_guide_emissions_state_check;
alter table swayp_guide_emissions add constraint swayp_guide_emissions_state_check
  check (state in ('sending','created','review','rejected'));

create or replace function swayp_emission_claim(p_store uuid,p_order uuid,p_key text,p_city text,p_products jsonb,
  p_auto boolean default false,p_evidence jsonb default '{}',p_stock jsonb default null,p_read_at timestamptz default null)
returns jsonb language plpgsql set search_path=public as $$
declare v_org uuid; v_id uuid; c swayp_auto_settings; v_source shipments; r record; v_reserved numeric; v_available numeric;
begin
  select org_id into v_org from stores where id=p_store and status='active';
  if v_org is null or not exists(select 1 from orders where id=p_order and store_id=p_store) then
    return jsonb_build_object('error','Pedido o tienda inválidos'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text,209));
  -- 0383: un intento que Swayp RECHAZÓ (respuesta 4xx: no creó nada) ya no
  -- frena al pedido; sigue frenando lo incierto (timeout, 5xx) y lo emitido.
  if exists(select 1 from swayp_guide_emissions where source_key=p_key
    or (order_id=p_order and state<>'rejected' and (state<>'created' or child_id is null))) then
    return jsonb_build_object('error','Emisión previa o incierta: revisar antes de emitir otra guía'); end if;
  if p_auto then
    -- Solo el automático exige que no quede otra salida viva: su origen es una
    -- guía Aliclik ya anulada. Por botón o voz, la salida «por definir» se
    -- rellena y la adicional de Lima lleva motivo (puertaDeSalidaAdicional, MOM
    -- §9); este chequeo las rechazaba todas (0219).
    if exists(select 1 from shipments where order_id=p_order and id::text<>p_key
      and delivery_status not in ('anulado','devuelto','transferido')) then
      return jsonb_build_object('error','El pedido tiene otra guía activa o entregada'); end if;
    select * into c from swayp_auto_settings where org_id=v_org;
    if c.org_id is null or not c.enabled then return jsonb_build_object('error','Automático desactivado'); end if;
    if exists(select 1 from swayp_guide_emissions where order_id=p_order and automatic) then
      return jsonb_build_object('error','El pedido ya tuvo su intento automático'); end if;
    if (select count(*) from swayp_guide_emissions where org_id=v_org and automatic
      and created_at>=(date_trunc('day',now() at time zone 'America/Lima') at time zone 'America/Lima'))>=c.daily_cap then
      return jsonb_build_object('error','Tope diario alcanzado'); end if;
    select * into v_source from shipments where id=p_key::uuid and order_id=p_order for update;
    if v_source.id is null or v_source.delivery_status<>'anulado' or v_source.fenix_shipment_id is not null
      or v_source.claimed_by is not null then return jsonb_build_object('error','La guía cambió o está tomada'); end if;
    if p_evidence->>'fingerprint' is distinct from md5(swayp_auto_snapshot(v_source.id)::text) then
      return jsonb_build_object('error','Los datos cambiaron; se reevaluará'); end if;
    if p_evidence->>'cohort'='recent_no_history' then
      if not c.pilot_enabled then return jsonb_build_object('error','Piloto desactivado'); end if;
      if (select count(*) from swayp_guide_emissions where org_id=v_org and automatic
        and evidence->>'cohort'='recent_no_history'
        and created_at>=(date_trunc('day',now() at time zone 'America/Lima') at time zone 'America/Lima'))>=c.pilot_daily_cap then
        return jsonb_build_object('error','Piloto: cupo diario alcanzado'); end if;
      -- 0231: Aliclik tuvo que IR. Al menos un intento informado y el paquete
      -- en reparto o de vuelta; sin visita no hay reenvío automático.
      if v_source.aliclik_attempts is null or v_source.aliclik_attempts not between 1 and 2
        or split_part(coalesce(v_source.reported_status,''),' · ',2) not in ('PICKED','TO_RETURN','RETURNED')
        or not exists(select 1 from orders where id=p_order and created_at between now()-interval '14 days' and now() and total_amount>0 and total_amount<=500)
        or exists(select 1 from order_payments where order_id=p_order and validation_status<>'rechazado')
        or p_evidence#>>'{location,ok}' is distinct from 'true' then
        return jsonb_build_object('error','El pedido no cumple el piloto sin historial'); end if;
    end if;
    if p_read_at is null or p_read_at<now()-interval '2 minutes' or p_stock is null then
      return jsonb_build_object('error','Se requiere inventario Swayp recién leído'); end if;
    for r in select value->>'codbar' codbar,sum((value->>'cantidad')::numeric) qty from jsonb_array_elements(p_products) group by 1 loop
      select coalesce(sum((x->>'disponible')::numeric),0) into v_available from jsonb_array_elements(p_stock) x where x->>'codbar'=r.codbar;
      select coalesce(sum((x->>'cantidad')::numeric),0) into v_reserved
        from swayp_guide_emissions e cross join lateral jsonb_array_elements(e.products) x
        where e.org_id=v_org and e.city=p_city and x->>'codbar'=r.codbar
          and e.state<>'rejected'
          and (e.created_at>=p_read_at or e.state<>'created' or e.child_id is null);
      if v_available-v_reserved<r.qty then return jsonb_build_object('error','Stock insuficiente después de reservas'); end if;
    end loop;
    if jsonb_array_length(p_products)=0 then return jsonb_build_object('error','Sin productos vinculados'); end if;
  end if;
  insert into swayp_guide_emissions(source_key,order_id,store_id,org_id,automatic,city,products,evidence)
    values(p_key,p_order,p_store,v_org,p_auto,p_city,p_products,p_evidence) returning id into v_id;
  return jsonb_build_object('id',v_id);
end;
$$;

-- Las que quedaron trabadas por un rechazo 4xx: no hay guía (Swayp no la creó).
update swayp_guide_emissions
   set state = 'rejected',
       source_key = source_key || '#rechazada-' || id::text
 where state = 'review'
   and child_id is null
   and guide_code is null
   and error ~ '^Swayp API HTTP 4[0-9][0-9]:';
