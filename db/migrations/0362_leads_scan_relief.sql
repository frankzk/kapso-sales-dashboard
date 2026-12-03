-- ============================================================================
-- 0362_leads_scan_relief.sql — Leads deja de recorrer la tabla entera para tres
-- preguntas que se hacen en cada refresco. SOLO RENDIMIENTO: ninguna regla de
-- negocio cambia (MOM §16 y «Bloques por asesora» intactos) y ninguna función
-- devuelve algo distinto.
--
-- POR QUÉ. El 02-12-2026 la base volvió a «Unhealthy» (owner: «se está
-- saturando el sistema, me ha demorado en cargar leads y consolidado»). En los
-- logs de ese día hubo tres episodios (19:01, 20:31 y 20:48 UTC) en que TODAS
-- las lecturas de Leads, hasta las triviales, subieron de ~0,2 s a 2–5 s a la
-- vez: la base (2 núcleos) sin CPU. Medido en producción ese día:
--
--   1. «¿Cuántos leads tiene tomados esta asesora?» (`claimed_by = … and
--      claimed_at > …`) no tenía índice: recorría las 108.900 filas de `leads`
--      (12.668 bloques, 71 ms) cada vez. La pregunta la hacen la pantalla
--      (52.700 veces en 18 días), `claim_routed_lead` (50.500) y el CTE
--      `available` de `lead_routing_scope`, una vez por asesora en línea.
--      Solo 638 filas tienen reserva: el índice parcial pesa unos KB.
--
--   2. `lead_in_call_queue` es una expresión pura, pero se creó con
--      `set search_path` y una función SQL con cláusula SET no se puede
--      incrustar en la consulta que la usa: se ejecutaba como llamada aparte,
--      fila por fila. `lead_insights_rollup` tardaba 741 ms (12.900 llamadas,
--      10.800 s de base) y `lead_queue_counts` 585 ms por tienda (5.900
--      llamadas), casi todo en esas 108.900 llamadas. Sin la cláusula SET el
--      planificador la incrusta y, además, puede usar `leads_store_category_idx`
--      porque ve `category in ('open','hot')`. El cuerpo es el de la 0289, letra
--      a letra; no nombra tablas ni funciones propias, así que el `search_path`
--      no le hacía falta.
--
--   3. `lead_routing_scope` con la cola entera guarda tres veces sus ~15.000
--      filas (CTE `base`, `classified` y `permitted`) y con el `work_mem` de la
--      base (7 MB) las vuelca a disco: 8 MB de archivos temporales por llamada,
--      142 GB en 18 días. Con 32 MB para ESTA función caben en memoria. La
--      memoria se usa solo mientras dura la llamada (~0,4 s) y solo lo que
--      ocupan las filas (~20 MB).
--
-- QUIEN VUELVA A CREAR `lead_routing_scope` en otra migración tiene que
-- repetir el `alter function … set work_mem` (un `create or replace` borra las
-- cláusulas SET que no nombra). Lo vigila test/leads-scan-relief.test.ts.
--
-- Se puede correr dos veces.
-- ============================================================================

-- 1. Las reservas vigentes de una asesora, sin recorrer `leads`.
create index if not exists leads_claimed_by_idx
  on public.leads (claimed_by, claimed_at)
  where claimed_by is not null;

-- 2. La pertenencia a la cola de llamadas, incrustable. Mismo cuerpo que la
--    0289 (lib/lead-call-queue.ts); lo único que cambia es que ya no lleva
--    `set search_path`.
create or replace function public.lead_in_call_queue(p_status text, p_category text, p_ready boolean, p_opt_out timestamptz, p_has_order boolean, p_order_id uuid, p_followup timestamptz)
returns boolean language sql immutable security invoker as $$
  select p_category in ('open','hot') and p_opt_out is null and (
    (p_status = 'nuevo' and p_followup is null) or (p_ready and not p_has_order and p_order_id is null and p_status in (
      'nuevo','no_responde','buzon','cuelga','casi_cierra','volver_a_llamar','contactado_dejo_wsp','otros_productos'
    ))
  )
$$;
-- Por si una base la conserva de antes: `create or replace` ya la quita, esto lo deja dicho.
alter function public.lead_in_call_queue(text,text,boolean,timestamptz,boolean,uuid,timestamptz) reset all;
revoke all on function public.lead_in_call_queue(text,text,boolean,timestamptz,boolean,uuid,timestamptz) from public, anon;
grant execute on function public.lead_in_call_queue(text,text,boolean,timestamptz,boolean,uuid,timestamptz) to authenticated, service_role;

-- 3. La cola entera del reparto, en memoria en vez de en disco.
alter function public.lead_routing_scope(uuid, uuid[], uuid) set work_mem = '32MB';

analyze public.leads;
