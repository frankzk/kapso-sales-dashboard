-- ============================================================================
-- 0380_lima_repro_record_from_step.sql — la gestión guarda su paso al nacer
-- (owner, 10-12-2026; MOM §9.5).
--
-- POR QUÉ. 0373 agregó `lima_repro_calls.from_step` y el servidor lo llenaba
-- con un UPDATE después de la RPC. Pero `lima_repro_calls` es append-only
-- (0251: trigger `reject_mutation` y sin UPDATE para service_role): cada UPDATE
-- respondió «permission denied» y las 58 gestiones del 10-12-2026 quedaron sin
-- paso, así que «+N resueltos hoy» decía 0 en todos los pasos («ya hemos
-- atendido un montón… ¿por qué no los cuenta?»). La tabla sigue append-only:
-- el paso entra en el mismo INSERT, por la RPC.
--
-- `lima_repro_record` gana `p_from_step text default null` al final; un valor
-- que no es un paso entra como null (no frena la gestión). Se borra la firma
-- anterior para que PostgREST no tenga dos candidatas con los mismos nombres.
-- Mismo cuerpo que 0251 en todo lo demás. Correrla otra vez no cambia nada.
-- ============================================================================

drop function if exists public.lima_repro_record(uuid, uuid, uuid, text, text, text, timestamptz, date, text, jsonb, text, text, text, text, integer);

create or replace function public.lima_repro_record(
  p_case uuid,
  p_actor uuid,
  p_operation uuid,
  p_episode text,
  p_outcome text,
  p_channel text,
  p_next_call_at timestamptz default null,
  p_agreed_on date default null,
  p_courier text default null,
  p_changes jsonb default '{}'::jsonb,
  p_box_action text default null,
  p_box_location text default null,
  p_note text default null,
  p_event_note text default null,
  p_ttl_minutes integer default 10,
  p_from_step text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_case lima_repro_cases%rowtype;
  v_prev lima_repro_calls%rowtype;
  v_call uuid;
  v_today date := (now() at time zone 'America/Lima')::date;
  v_changes jsonb := coalesce(p_changes, '{}'::jsonb);
  v_contact integer := case when p_channel = 'sin_contacto' then 0 else 1 end;
  v_until timestamptz;
begin
  if p_actor is null then
    raise exception 'Falta quién registra la llamada.';
  end if;
  if p_operation is null then
    raise exception 'Falta el identificador del envío.';
  end if;
  if p_outcome is null or p_outcome not in ('confirma', 'llamar_despues', 'no_contesta', 'no_quiere') then
    raise exception 'Resultado de la llamada inválido.';
  end if;
  if p_channel is null or p_channel not in ('llamada', 'whatsapp', 'sin_contacto') then
    raise exception 'Canal de la llamada inválido.';
  end if;
  if p_ttl_minutes is null or p_ttl_minutes not between 1 and 15 then
    raise exception 'El candado dura entre 1 y 15 minutos.';
  end if;

  select * into v_case from lima_repro_cases where id = p_case for update;
  if not found then
    raise exception 'No encontramos el caso.';
  end if;

  select * into v_prev from lima_repro_calls where operation_id = p_operation;
  if found then
    if v_prev.case_id <> p_case or v_prev.outcome <> p_outcome
       or v_prev.agreed_on is distinct from p_agreed_on then
      raise exception 'Ya se guardó otra llamada con este envío: vuelve a abrir el caso.';
    end if;
    return jsonb_build_object('call_id', v_prev.id, 'duplicate', true);
  end if;

  if v_case.closed_at is not null then
    raise exception 'El caso ya está cerrado.';
  end if;
  if v_case.claimed_by is distinct from p_actor or v_case.claimed_until <= now() then
    raise exception 'Ya no tienes este caso: vuelve a tomarlo.';
  end if;
  if v_case.episode_key is distinct from p_episode then
    raise exception 'El pedido tuvo otro intento de entrega: vuelve a abrirlo.';
  end if;

  if p_outcome = 'confirma' and p_agreed_on is not null then
    if p_agreed_on < v_today then
      raise exception 'La nueva fecha no puede ser anterior a hoy.';
    end if;
    if p_agreed_on > v_today + 60 then
      raise exception 'La nueva fecha no puede pasar de 60 días.';
    end if;
  end if;
  if p_next_call_at is not null then
    if p_next_call_at <= now() then
      raise exception 'Elige una hora que todavía no pasó.';
    end if;
    if p_next_call_at > now() + interval '60 days' then
      raise exception 'La próxima llamada no puede pasar de 60 días.';
    end if;
  end if;

  -- La forma (qué lleva cada resultado) la valida el CHECK de la tabla.
  insert into lima_repro_calls (
    case_id, store_id, order_id, operation_id, outcome, channel, next_call_at,
    agreed_on, courier, changes, box_action, box_location, note, actor, from_step
  ) values (
    p_case, v_case.store_id, v_case.order_id, p_operation, p_outcome, p_channel, p_next_call_at,
    p_agreed_on, p_courier, v_changes, p_box_action, p_box_location, nullif(btrim(p_note), ''), p_actor,
    -- El paso del tablero (0373). Uno desconocido no frena la gestión: queda sin paso.
    case when p_from_step in ('novedad', 'llamar_despues', 'no_entregados', 'por_sacar', 'nuevos', 'programados', 'con_courier', 'por_cerrar')
         then p_from_step end
  ) returning id into v_call;

  v_until := now() + make_interval(mins => p_ttl_minutes);

  if p_outcome = 'confirma' then
    update lima_repro_cases
       set call_count = call_count + v_contact,
           last_call_at = now(), last_outcome = p_outcome, next_call_at = null,
           agreement_call_id = v_call, agreed_on = p_agreed_on, agreed_courier = p_courier,
           changes = v_changes, box_action = p_box_action, box_location = p_box_location,
           decided_by = p_actor, decided_at = now(),
           materialized_at = null, materialized_on = null,
           claimed_until = v_until
     where id = p_case;
  elsif p_outcome = 'no_contesta' then
    update lima_repro_cases
       set call_count = call_count + v_contact, no_answer_count = no_answer_count + 1,
           last_call_at = now(), last_outcome = p_outcome, next_call_at = p_next_call_at,
           claimed_until = v_until
     where id = p_case;
  elsif p_outcome = 'llamar_despues' then
    update lima_repro_cases
       set call_count = call_count + v_contact,
           last_call_at = now(), last_outcome = p_outcome, next_call_at = p_next_call_at,
           agreement_call_id = null, agreed_on = null, agreed_courier = null,
           changes = '{}'::jsonb, box_action = null, box_location = null,
           decided_by = null, decided_at = null,
           materialized_at = null, materialized_on = null,
           claimed_until = v_until
     where id = p_case;
  else
    update lima_repro_cases
       set call_count = call_count + v_contact,
           last_call_at = case when v_contact = 1 then now() else last_call_at end,
           last_outcome = case when v_contact = 1 then p_outcome else last_outcome end,
           next_call_at = null,
           agreement_call_id = null, agreed_on = null, agreed_courier = null,
           changes = '{}'::jsonb, box_action = 'desarmar_cerrar', box_location = null,
           decided_by = null, decided_at = null,
           materialized_at = null, materialized_on = null,
           closed_at = now(), closed_by = p_actor, close_reason = 'desarmar_cerrar',
           close_note = left(btrim(p_note), 500),
           claimed_by = null, claimed_until = null
     where id = p_case;
  end if;

  insert into order_events (store_id, order_id, kind, actor, source, note, operation_id, payload)
  values (
    v_case.store_id, v_case.order_id,
    case p_outcome
      when 'confirma' then 'lima_repro_agreed'
      when 'no_quiere' then 'lima_repro_closed'
      else 'lima_repro_call'
    end,
    p_actor, 'repro_lima', nullif(btrim(p_event_note), ''), p_operation,
    jsonb_build_object(
      'case_id', p_case,
      'call_id', v_call,
      'outcome', p_outcome,
      'channel', p_channel,
      'next_call_at', p_next_call_at,
      'agreed_on', p_agreed_on,
      'courier', p_courier,
      'changes', v_changes,
      'box_action', p_box_action,
      'box_location', p_box_location
    )
  );

  return jsonb_build_object('call_id', v_call, 'duplicate', false);
end;
$$;

revoke all on function public.lima_repro_record(uuid, uuid, uuid, text, text, text, timestamptz, date, text, jsonb, text, text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.lima_repro_record(uuid, uuid, uuid, text, text, text, timestamptz, date, text, jsonb, text, text, text, text, integer, text) to service_role;
