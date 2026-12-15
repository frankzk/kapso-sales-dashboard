-- GF Courier: fechar bien las novedades de las guías vivas, UNA SOLA VEZ (MOM §19.2, 15-12-2026).
--
-- ✅ YA SE CORRIÓ en producción el 15-12-2026 a las 11:29 am de Lima, con la aprobación del owner («Publicar con
-- ajuste»), después de publicar el cambio y de comprobar la pasada de las 11:20: 988 guías ajustadas. Las novedades de
-- GF fechadas ese día pasaron de 878 a 23, todas con un reporte de GF de ese día. NO hace falta volver a correrlo: se
-- queda como constancia de lo que se hizo.
--
-- ⚠️ ESCRIBE EN PRODUCCIÓN (~1.100 guías). Solo con la aprobación del owner, y DESPUÉS de publicar el cambio de
-- «releer no es reportar»: si se corre antes, la siguiente pasada de gf-reconcile vuelve a poner «ahora».
--
-- POR QUÉ. Hasta ese cambio, cada relectura dejaba `last_report_at = ahora` en todas las guías GF vivas. Al publicarlo,
-- las guías vivas se quedan con el `last_report_at` de su última relectura (el día de la publicación) hasta que GF las
-- cambie: en Repartos del día → Movimientos, ese día seguiría contando como «novedad» cada guía viva con incidencia
-- (878 el 15-12-2026, cuando 10 tenían un intento reportado ese día).
--
-- QUÉ HACE. Deja `last_report_at` en el último cambio que GF reportó de verdad: el último evento `courier_status` de GF
-- de esa guía; sin evento, su salida; sin salida, su creación. Solo MUEVE HACIA ATRÁS, y más de un minuto: una guía que
-- GF cambió después de publicar ya tiene su fecha buena y no se toca (su evento y su reloj difieren en milisegundos).
--
-- QUÉ MÁS MUEVE. `updated_at` de esas guías pasa a «ahora» (el disparador de `shipments`), así que el barrido del
-- Master recalcula sus pedidos una vez: la misma carga que tenía CADA pasada de 20 minutos antes del cambio. No cambia
-- estados, montos ni eventos.

-- ── 1. Vista previa (solo lectura): cuántas guías se moverían y a qué día ────────────────────────────────────────────
-- Medido el 15-12-2026 antes de publicar: 1.052 de 1.097 guías vivas (502 con su último cambio de hace más de 7 días).
with live as (
  select s.id, s.guide_code, s.last_report_at, s.dispatched_at, s.created_at
    from shipments s
   where s.courier = 'gf_courier' and s.delivery_status in ('pendiente', 'en_ruta')
), ev as (
  -- Una sola pasada por los eventos de esas guías (una subconsulta por guía no termina en un minuto).
  select e.guide_code, max(e.occurred_at) as last_event
    from order_events e
   where e.kind = 'courier_status' and e.source = 'gf_courier' and e.guide_code in (select guide_code from live)
   group by 1
), real as (
  select l.id, l.last_report_at, coalesce(ev.last_event, l.dispatched_at, l.created_at) as real_at
    from live l left join ev on ev.guide_code = l.guide_code
)
select (real_at at time zone 'America/Lima')::date as dia_real, count(*) as guias
  from real
 where real_at < last_report_at - interval '1 minute'
 group by 1
 order by 1;

-- ── 2. El ajuste ────────────────────────────────────────────────────────────────────────────────────────────────────
begin;

with live as (
  select s.id, s.guide_code, s.last_report_at, s.dispatched_at, s.created_at
    from shipments s
   where s.courier = 'gf_courier' and s.delivery_status in ('pendiente', 'en_ruta')
), ev as (
  -- Una sola pasada por los eventos de esas guías (una subconsulta por guía no termina en un minuto).
  select e.guide_code, max(e.occurred_at) as last_event
    from order_events e
   where e.kind = 'courier_status' and e.source = 'gf_courier' and e.guide_code in (select guide_code from live)
   group by 1
), real as (
  select l.id, l.last_report_at, coalesce(ev.last_event, l.dispatched_at, l.created_at) as real_at
    from live l left join ev on ev.guide_code = l.guide_code
)
update shipments s
   set last_report_at = real.real_at
  from real
 where s.id = real.id
   and s.courier = 'gf_courier' and s.delivery_status in ('pendiente', 'en_ruta')
   and real.real_at is not null
   and real.real_at < s.last_report_at - interval '1 minute';

commit;

-- ── 3. Comprobación: ninguna guía GF viva queda fechada hoy sin un evento de GF de hoy ──────────────────────────────
with live as (
  select s.guide_code
    from shipments s
   where s.courier = 'gf_courier' and s.delivery_status in ('pendiente', 'en_ruta')
     and (s.last_report_at at time zone 'America/Lima')::date = (now() at time zone 'America/Lima')::date
), hoy as (
  select distinct e.guide_code
    from order_events e
   where e.kind = 'courier_status' and e.source = 'gf_courier' and e.guide_code in (select guide_code from live)
     and (e.occurred_at at time zone 'America/Lima')::date = (now() at time zone 'America/Lima')::date
)
select count(*) as fechadas_hoy_sin_evento
  from live
 where guide_code not in (select guide_code from hoy);
