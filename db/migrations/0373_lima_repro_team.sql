-- ============================================================================
-- 0373_lima_repro_team.sql — la gestión de cada persona en Repro Lima y lo que
-- falta hoy en cada paso (owner, 08-12-2026; MOM §9.5).
--
-- POR QUÉ. El owner: «me hace falta ver exactamente la gestión de cada persona
-- y la productividad en diferentes rangos… cuántos atendieron, cuántos
-- reprogramaron, cuántos anularon» y, en cada paso, «cuántos se atendieron hoy
-- y cuántos faltan». Un pedido atendido sale de su paso (un no entregado
-- reprogramado pasa a Programados): para decir «+N resueltos hoy» en el paso
-- de donde salió, y para separar «Programado» (primera fecha) de
-- «Reprogramado» (ya tenía una), cada gestión guarda el paso en que estaba el
-- pedido cuando la persona lo atendió.
--
--   * lima_repro_calls.from_step: el paso del flujo del día cuando se guardó
--     la gestión (`LimaStep`, lib/repro-lima-blocks.ts). Null en las de antes
--     del 08-12-2026 y si la ficha se abrió fuera del tablero.
--   * Índice por tienda y momento: el panel lee las gestiones de un periodo.
--
-- Columna nueva y nula: no cambia datos. Correrla otra vez no cambia nada.
-- ============================================================================

alter table public.lima_repro_calls add column if not exists from_step text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lima_repro_calls_from_step_check') then
    alter table public.lima_repro_calls add constraint lima_repro_calls_from_step_check check (
      from_step is null or from_step in ('novedad', 'llamar_despues', 'no_entregados', 'por_sacar', 'nuevos', 'programados', 'con_courier', 'por_cerrar'));
  end if;
end $$;

comment on column public.lima_repro_calls.from_step is
  'El paso del flujo del día (Repro Lima) en que estaba el pedido cuando se guardó la gestión. Null antes del 08-12-2026.';

create index if not exists lima_repro_calls_store_time_idx
  on public.lima_repro_calls(store_id, occurred_at desc);
