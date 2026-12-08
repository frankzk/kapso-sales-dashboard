-- ============================================================================
-- 0372_lead_callbacks.sql — «Devolvieron la llamada» en Leads (owner,
-- 08-12-2026; MOM «Las llamadas que entran, en la ficha del lead»).
--
-- POR QUÉ. Cuando una clienta devuelve la llamada a la central y nadie
-- contesta, el lead ya sube a «Atender ahora» con «Te devolvió la llamada»
-- (0361). Pero la chapa la veían todas igual, sin saber a quién buscaba la
-- clienta, y desaparecía en cuanto alguien gestionaba el lead. El owner pidió
-- («ambas»): que la asesora que la llamó lo vea como suyo, que las demás sepan
-- de quién es, y un segmento para ver a quienes devolvieron la llamada aunque
-- ya se hayan atendido.
--
--   * leads.callback_at: la última vez que la clienta devolvió la llamada y
--     nadie contestó. No se borra al atenderla: la pestaña «Devolvieron la
--     llamada» muestra los últimos 7 días.
--   * leads.callback_user_id: la asesora a la que devolvía la llamada (la
--     última que la llamó desde Kapta con Anura antes de ese momento; si no,
--     la última que registró una llamada en su historial). Null = no se sabe.
--   * leads.callback_count: cuántas veces devolvió la llamada.
--   * Índice para la pestaña (por tienda, la más reciente primero).
--
-- Columnas nuevas: no cambia ningún dato existente. El relleno solo llena las
-- columnas nuevas con lo que ya está en el historial (las notas «Llamada
-- perdida…» de los últimos 30 días). Correrla otra vez da lo mismo.
-- ============================================================================

alter table leads add column if not exists callback_at      timestamptz;
alter table leads add column if not exists callback_user_id uuid references auth.users(id) on delete set null;
alter table leads add column if not exists callback_count   integer not null default 0;

create index if not exists leads_callback_idx
  on leads (store_id, callback_at desc)
  where callback_at is not null;

-- Relleno: lo que ya quedó en el historial desde que Kapta registra las
-- entrantes de Anura (02-12-2026).
with missed as (
  select lead_id, count(*)::int as n, max(occurred_at) as last_at
  from lead_calls
  where kind = 'system'
    and note like 'Llamada perdida:%'
    and occurred_at >= now() - interval '30 days'
  group by lead_id
),
who as (
  select
    m.lead_id,
    m.n,
    m.last_at,
    coalesce(
      (select a.user_id from anura_calls a
        where a.lead_id = m.lead_id and a.direction = 'out' and a.user_id is not null
          and a.requested_at <= m.last_at
        order by a.requested_at desc limit 1),
      (select c.vendedora from lead_calls c
        where c.lead_id = m.lead_id and c.kind = 'call' and c.vendedora is not null
          and c.occurred_at <= m.last_at
        order by c.occurred_at desc limit 1)
    ) as user_id
  from missed m
)
update leads l
set callback_at      = w.last_at,
    callback_count   = w.n,
    callback_user_id = w.user_id
from who w
where l.id = w.lead_id
  and (l.callback_at is null or l.callback_at < w.last_at);
