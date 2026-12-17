-- ============================================================================
-- 0386_lead_queue_alive_inline.sql — el corte de 96 días de «Por llamar» sin una
-- función aparte por lead (08-12-2026, owner: «si» a la propuesta de la revisión;
-- MOM «Los leads que ya no vuelven salen de Por llamar»). LA REGLA NO CAMBIA.
--
-- POR QUÉ. Desde el corte (0369, 07-12) el servidor de Leads tarda ~1 s más en
-- cada carga entera y en cada recarga parcial. Medido el 08-12-2026 en
-- producción (registros y la base, solo lectura):
--   * el reparto (`lead_routing_scope`) pasó de ~0,65 s a ~2,1 s y la lectura
--     de las versiones de la cola de ~0,55 s a ~1,65 s, justo cuando la cola
--     bajó de ~17.300 a ~15.500 leads (el corte entró);
--   * leer las versiones de la cola: 64 ms sin el corte, 351 ms con él.
-- La 0369 quiso que `lead_queue_alive` se incrustara en cada consulta (por eso
-- no lleva cláusula SET), pero Postgres no incrusta una función con una
-- subconsulta adentro, y la del carrito (`exists … draft_orders`) lo impedía:
-- la llamaba como una función aparte por cada lead, ~19.000 veces por lectura,
-- y dos veces por lead en el reparto («Por llamar» y «Sin llamar»).
--
-- QUÉ CAMBIA.
--   1. `lead_queue_cart_alive` (nueva): ¿armó un carrito en los últimos 96 días?
--      Es la misma subconsulta de la 0369, sola, con las mismas fechas.
--   2. `lead_queue_alive`: las mismas tres preguntas, en el mismo orden, como
--      una sola expresión sin subconsulta. Así Postgres la incrusta en cada
--      consulta (y con ella `queue_alive`) y solo llama a
--      `lead_queue_cart_alive` para el lead callado que tiene un carrito (~1.800
--      el 08-12). Con la misma consulta escrita así, las versiones bajaron de
--      351 ms a 143 ms.
-- `queue_alive`, `lead_queue_counts`, `lead_insights_rollup` y
-- `lead_routing_scope` la llaman por su nombre: se aceleran sin tocarlas.
--
-- Mismo resultado lead por lead: el carrito se sigue buscando solo cuando los
-- mensajes y la cita no alcanzan, con las mismas fechas. Sigue sin cláusula SET
-- y sin acceso para `anon`. Se puede correr dos veces. No borra ni cambia datos.
-- Sin la 0376, todo funciona como con la 0369, solo más lento.
--
-- EN PRODUCCIÓN SE APLICÓ COMO `0376_lead_queue_alive_inline` (08-12-2026), pero el
-- archivo quedó en una rama sin fusionar y 0376 ya era otra migración aquí. Se
-- agrega el 16-12-2026 con número libre, igual que la 0373 (0372 en producción).
-- ============================================================================

-- 1. ¿Armó un carrito en los últimos 96 días (desde la medianoche de hoy en Lima)?
create or replace function public.lead_queue_cart_alive(
  p_store_id uuid, p_draft_gid text, p_now timestamptz
) returns boolean language sql stable security invoker as $$
  select exists (
    select 1 from public.draft_orders d
    where d.store_id = p_store_id and d.draft_order_gid = p_draft_gid and d.created_at <= p_now
      and d.created_at >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') - interval '96 days')
$$;
revoke all on function public.lead_queue_cart_alive(uuid,text,timestamptz) from public, anon;
grant execute on function public.lead_queue_cart_alive(uuid,text,timestamptz) to authenticated, service_role;
comment on function public.lead_queue_cart_alive(uuid,text,timestamptz) is
  '¿El lead armó un carrito (draft_orders) en los últimos 96 días, desde la medianoche de Lima? La parte de lead_queue_alive que necesita leer otra tabla (0376): va aparte para que lead_queue_alive se incruste.';

-- 2. ¿Sigue el lead en «Por llamar»? Las mismas preguntas de la 0369, sin subconsulta.
create or replace function public.lead_queue_alive(
  p_first_seen timestamptz, p_last_inbound timestamptz, p_followup timestamptz,
  p_store_id uuid, p_draft_gid text, p_now timestamptz
) returns boolean language sql stable security invoker as $$
  select case
    when p_followup >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') then true
    when coalesce(greatest(p_first_seen, p_last_inbound)
      >= (date_trunc('day', p_now at time zone 'America/Lima') at time zone 'America/Lima') - interval '96 days', true) then true
    when p_draft_gid is null then false
    else public.lead_queue_cart_alive(p_store_id, p_draft_gid, p_now)
  end
$$;
revoke all on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) from public, anon;
grant execute on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) to authenticated, service_role;
comment on function public.lead_queue_alive(timestamptz,timestamptz,timestamptz,uuid,text,timestamptz) is
  '¿Sigue el lead en «Por llamar»? Escribió o apareció en los últimos 96 días (desde la medianoche de Lima), tiene una cita desde hoy, no tiene ninguna de esas fechas o armó un carrito en ese tiempo (0369). Desde la 0376 es una sola expresión sin subconsulta, para que Postgres la incruste: el carrito lo busca lead_queue_cart_alive.';
