# Consultas de solo lectura

Probadas el 31-12-2026 (las de la consulta 2, en una copia: la tabla nace con la 0403). Las de registros van con `query_logs` (ClickHouse), con `iso_timestamp_start` e
`iso_timestamp_end` en UTC (`Z`) y 24 horas como mucho. Las de base van con `execute_sql`.

## 1. Estado de ahora (base)

```sql
select to_char(now() at time zone 'America/Lima', 'DD HH24:MI') as ahora,
       to_char(pg_postmaster_start_time() at time zone 'America/Lima', 'DD HH24:MI:SS') as arranque,
       (select sum(numbackends) from pg_stat_database) as conexiones,
       current_setting('max_connections') as max_conexiones,
       current_setting('shared_buffers') as shared_buffers,
       pg_size_pretty(pg_database_size(current_database())) as tamano,
       (select json_agg(x) from (
          select state, wait_event_type, count(*) as n,
                 max(round(extract(epoch from now() - query_start))) as max_s
            from pg_stat_activity where datname = current_database()
           group by 1, 2 order by 3 desc) x) as actividad;
```

Consultas que llevan más de 2 segundos:

```sql
select usename, round(extract(epoch from now() - query_start)) as seg,
       wait_event_type || ':' || wait_event as espera,
       left(regexp_replace(query, '\s+', ' ', 'g'), 160) as consulta
  from pg_stat_activity
 where state = 'active' and pid <> pg_backend_pid() and now() - query_start > interval '2 seconds'
 order by query_start limit 12;
```

## 2. Lo que midió el vigía (base, desde la 0403)

```sql
select to_char(date_trunc('hour', sampled_at) at time zone 'America/Lima', 'DD HH24') as hora,
       count(*) as muestras,
       min(mem_available_mb) as libre_min_mb, max(mem_total_mb) as total_mb,
       round(100.0 * min(mem_available_mb::numeric / nullif(mem_total_mb, 0))) as libre_min_pct,
       round(100.0 * max(committed_mb::numeric / nullif(commit_limit_mb, 0))) as prometida_max_pct,
       max(swap_used_mb) as swap_mb, max(connections) as conexiones, max(load1) as carga
  from public.db_watch_samples
 where sampled_at > now() - interval '24 hours'
 group by date_trunc('hour', sampled_at) order by date_trunc('hour', sampled_at);
```

Cada fila después de la primera es un reinicio:

```sql
select to_char(started_at at time zone 'America/Lima', 'DD HH24:MI:SS') as arranque,
       to_char(max(sampled_at) at time zone 'America/Lima', 'DD HH24:MI') as visto_por_ultima_vez
  from public.db_watch_samples
 where sampled_at > now() - interval '7 days' and started_at is not null
 group by started_at order by started_at;
```

## 3. Reinicios (registros)

```sql
select timestamp, left(event_message, 160) as msg
  from logs
 where source = 'postgres_logs'
   and (event_message ilike '%starting PostgreSQL%' or event_message ilike '%interrupted; last known%'
        or event_message ilike '%not properly shut down%' or event_message ilike '%shutdown request%'
        or event_message ilike '%terminated by signal%')
 order by timestamp limit 60
```

## 4. Forma del día, por hora (registros)

```sql
select toStartOfHour(timestamp) as h, count() as pedidos,
       countIf(toInt32OrZero(log_attributes['response.status_code']) >= 500) as e5xx,
       round(quantile(0.5)(toFloat64OrZero(log_attributes['response.origin_time']))) as p50_ms,
       round(quantile(0.95)(toFloat64OrZero(log_attributes['response.origin_time']))) as p95_ms,
       round(sum(toFloat64OrZero(log_attributes['response.origin_time'])) / 1000) as seg_base,
       countIf(log_attributes['request.path'] = '/rest/v1/memberships') as lecturas_de_rol,
       countIf(log_attributes['request.path'] = '/rest/v1/rpc/gf_order_departures') as repro_lima
  from logs where source = 'edge_logs' group by h order by h
```

## 5. Quién carga (registros)

```sql
select log_attributes['request.method'] as m, log_attributes['request.path'] as ruta, count() as n,
       round(sum(toFloat64OrZero(log_attributes['response.origin_time'])) / 1000) as seg_total,
       round(avg(toFloat64OrZero(log_attributes['response.origin_time']))) as ms,
       countIf(toInt32OrZero(log_attributes['response.status_code']) >= 500) as e5xx
  from logs where source = 'edge_logs' group by m, ruta order by seg_total desc limit 25
```

## 6. Minuto a minuto, alrededor de una caída (registros, ventana de 30 a 60 minutos)

```sql
select toStartOfMinute(timestamp) as t, count() as n,
       countIf(toInt32OrZero(log_attributes['response.status_code']) >= 500) as e5xx,
       round(quantile(0.95)(toFloat64OrZero(log_attributes['response.origin_time']))) as p95_ms,
       round(sum(toFloat64OrZero(log_attributes['response.origin_time'])) / 60000, 1) as a_la_vez
  from logs where source = 'edge_logs' group by t order by t
```

## 7. Pedidos lentos, de más de 8 segundos (registros)

No copies `request.search` en la respuesta: puede llevar un celular o un nombre buscado.

```sql
select timestamp as fin, round(toFloat64OrZero(log_attributes['response.origin_time']) / 1000) as seg,
       log_attributes['response.status_code'] as estado, log_attributes['request.path'] as ruta
  from logs
 where source = 'edge_logs' and toFloat64OrZero(log_attributes['response.origin_time']) > 8000
 order by timestamp limit 60
```

## 8. «Se me quitaron los permisos» (registros)

```sql
select toStartOfInterval(timestamp, interval 5 minute) as t, count() as fallos,
       uniqExact(log_attributes['request.sb.auth_user']) as personas,
       countIf(log_attributes['request.path'] = '/rest/v1/memberships') as rol,
       countIf(log_attributes['request.path'] = '/rest/v1/user_permissions') as permisos,
       countIf(log_attributes['request.path'] = '/rest/v1/stores') as tiendas
  from logs
 where source = 'edge_logs' and toInt32OrZero(log_attributes['response.status_code']) >= 500
   and log_attributes['request.path'] in ('/rest/v1/memberships', '/rest/v1/membership_roles',
                                          '/rest/v1/user_permissions', '/rest/v1/stores')
 group by t order by t
```

Pestañas que más piden (solo 8 caracteres del id):

```sql
select left(log_attributes['request.sb.auth_user'], 8) as persona, count() as n
  from logs where source = 'edge_logs' group by persona order by n desc limit 20
```

## 9. Consultas caras desde el último arranque (base)

```sql
select round(total_exec_time / 1000) as seg, calls, round(mean_exec_time) as ms, round(max_exec_time) as max_ms,
       round(temp_blks_written * 8 / 1024.0) as mb_temp,
       left(regexp_replace(query, '\s+', ' ', 'g'), 200) as consulta
  from extensions.pg_stat_statements order by total_exec_time desc limit 15;
```

## 10. Funciones de Vercel por ruta

`query_observability_metrics` con `vercel.function_invocation.count`, `groupBy: ["route"]`, el proyecto y el equipo de
`SKILL.md`, y la misma franja en un día normal para comparar.
