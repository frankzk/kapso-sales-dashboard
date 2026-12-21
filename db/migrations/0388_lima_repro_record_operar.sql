-- ============================================================================
-- 0388_lima_repro_record_operar.sql — la guía generada desde «Operar» cuenta
-- como gestión de Repro Lima (owner, 20-12-2026: «que cuente la gestión y pase
-- a siguiente pedido si genero la guía desde operar»; MOM §9.5).
--
-- POR QUÉ. Un pedido del tablero de Repro Lima que se resolvía creando su
-- salida en la Mesa de ruta de la ficha (Swayp, Aliclik, GF Courier, Tanders,
-- Urpi, Axel o Grupo GF) no dejaba ninguna fila en `lima_repro_calls`: no
-- sumaba en «Gestión del equipo», ni en «Atendidos hoy», ni en «+N resueltos
-- hoy». Y la ficha se quedaba en el mismo pedido.
--
-- QUÉ HACE. `lima_repro_record_operar` solo ANOTA la gestión: una fila
-- «Confirma» por el canal nuevo `operar`, con el courier de la salida, la
-- fecha del día (Lima) y el paso del tablero. No toca el caso ni la salida:
-- la gestión normal («Confirma» por `lima_repro_record`) programa, mueve o
-- anula guías, y repetirla después de crear la salida podía deshacerla.
--   - Si el caso ya tiene un «Confirma» de hoy (se confirmó en la pestaña
--     Repro Lima y después se creó la salida en la Mesa de ruta), no anota
--     nada: la gestión ya se contó.
--   - El mismo `operation_id` dos veces no anota dos (doble clic).
--   - Shalom y Olva no están entre los couriers del acuerdo: no se anota.
--   - La caja: la del caso si es una de las de «Confirma»; si no, «mantener».
-- `lima_repro_calls` sigue append-only: solo INSERT.
--
-- Solo la llama el servidor (service_role), después de comprobar el permiso
-- de Repro Lima y la tienda. Se puede correr dos veces.
-- ============================================================================

alter table public.lima_repro_calls drop constraint if exists lima_repro_calls_channel_check;
alter table public.lima_repro_calls add constraint lima_repro_calls_channel_check
  check (channel in ('llamada', 'whatsapp', 'sin_contacto', 'operar'));

create or replace function public.lima_repro_record_operar(
  p_case uuid,
  p_actor uuid,
  p_operation uuid,
  p_courier text,
  p_from_step text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_case record;
  v_call uuid;
  v_today date := (now() at time zone 'America/Lima')::date;
  v_box text;
begin
  if p_case is null or p_actor is null or p_operation is null then
    raise exception 'Faltan el caso, quién generó la guía o el identificador del envío.';
  end if;

  select k.id into v_call from public.lima_repro_calls k where k.operation_id = p_operation;
  if found then
    return jsonb_build_object('recorded', false, 'duplicate', true, 'call_id', v_call);
  end if;

  select c.id, c.store_id, c.order_id, c.box_action into v_case
  from public.lima_repro_cases c where c.id = p_case;
  if not found then
    raise exception 'No encontramos el caso.';
  end if;

  if p_courier is null or p_courier not in ('propio', 'gf_courier', 'aliclik', 'tanders', 'fenix', 'urpi', 'axel') then
    return jsonb_build_object('recorded', false, 'reason', 'courier');
  end if;

  -- Confirmado hoy en la pestaña Repro Lima: esa gestión ya se contó.
  if exists (
    select 1 from public.lima_repro_calls k
    where k.case_id = p_case and k.outcome = 'confirma'
      and (k.occurred_at at time zone 'America/Lima')::date = v_today
  ) then
    return jsonb_build_object('recorded', false, 'reason', 'ya_confirmado');
  end if;

  v_box := case
    when v_case.box_action in ('mantener', 'reimprimir_misma_salida', 'salida_nueva_rearmar', 'desarmar_rearmar', 'caja_nueva_stock')
      then v_case.box_action
    else 'mantener'
  end;

  insert into public.lima_repro_calls (
    case_id, store_id, order_id, operation_id, outcome, channel,
    agreed_on, courier, box_action, note, actor, from_step
  ) values (
    p_case, v_case.store_id, v_case.order_id, p_operation, 'confirma', 'operar',
    v_today, p_courier, v_box, 'Guía generada desde Operar', p_actor,
    case when p_from_step in ('novedad', 'llamar_despues', 'no_entregados', 'por_sacar', 'nuevos', 'programados', 'con_courier', 'por_cerrar')
      then p_from_step end
  )
  returning id into v_call;

  return jsonb_build_object('recorded', true, 'call_id', v_call);
end
$$;

revoke all on function public.lima_repro_record_operar(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.lima_repro_record_operar(uuid, uuid, uuid, text, text) to service_role;

comment on function public.lima_repro_record_operar(uuid, uuid, uuid, text, text) is
  'La guía generada desde Operar cuenta como gestión de Repro Lima (0388): una fila «Confirma» por el canal operar, sin tocar el caso ni la salida. No anota si el caso ya se confirmó hoy, si el courier no es de acuerdo o si el operation_id ya existe.';
