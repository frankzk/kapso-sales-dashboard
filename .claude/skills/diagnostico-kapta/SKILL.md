---
name: diagnostico-kapta
description: "Diagnostica Kapta en producción cuando va lento, se cae, da errores 5xx, se reinicia la base o a alguien «se le quitan los permisos». Úsala con frases como «está lento», «se cayó», «diagnostica la base», «revisa el vigía de la base», «¿necesito un servidor más grande?», capturas de Supabase Observability o un aviso del vigía por Telegram. Trae el orden de revisión, las consultas de solo lectura ya probadas, las cifras normales para comparar y las trampas conocidas."
---

# Diagnóstico de Kapta

Kapta es Next.js en Vercel (región `gru1`) con Supabase (Postgres, São Paulo). Casi todo lo que el equipo llama «está
lento» o «me quitó los permisos» es la base sin memoria o reiniciándose. Empieza por ahí y descártalo con datos.

- Supabase: proyecto `pmihklgtbyuurpkrxtoz`.
- Vercel: proyecto `prj_zRmfZufLTOCjDsFl6WLConG0ICrn`, equipo `team_xuuGPoRqgPy9HHI9lYRRcwVE`.
- Lima es UTC-5 todo el año. Los registros vienen en UTC; a la persona dile siempre la hora de Lima.

Las consultas están en [consultas.md](consultas.md), numeradas como los pasos de abajo.

## Reglas

1. **Solo lectura.** Ningún cambio de datos, esquema, ajustes ni compute sin un sí de la persona para eso mismo.
2. **Pocas consultas y livianas.** Si la base está al límite, tu consulta la empuja. Primero los registros
   (`query_logs`), que no cargan la base; después `execute_sql`, de a una. Nunca recorras tablas grandes enteras
   (`order_events`, `conversations.raw`, `order_master`, `shipments`).
3. **Ventanas de 24 horas como mucho** en `query_logs`, siempre con inicio y fin en UTC.
4. **Compara con un día normal, a la misma hora.** Una cifra sola no dice nada.
5. **Sin datos personales.** De las personas, los 8 primeros caracteres del id. Nada de nombres, celulares ni tokens,
   tampoco en la respuesta.
6. **No llames** a las rutas de cron ni a las API de los couriers para «probar».

## Orden

1. **¿Está viva y desde cuándo?** Hora de arranque, conexiones y tamaño (consulta 1). Un arranque reciente que nadie
   pidió ya es la mitad de la respuesta.
2. **¿Qué vio el vigía?** `db_watch_samples` guarda memoria, conexiones y arranque cada 5 minutos (consulta 2; MOM §16,
   «La base se vigila»). Dice si la memoria subió antes de la caída. Si la tabla no tiene filas de hoy, mira en Vercel
   los registros `[db-watch]`.
3. **Reinicios del día** en `postgres_logs` (consulta 3). «interrupted; last known up at» = se cortó de golpe, casi
   siempre por memoria. «received fast shutdown request» = reinicio pedido (cambio de plan, actualización, botón).
4. **Forma del día:** pedidos por hora, 5xx, p50 y p95 (consulta 4). Compárala con el día normal.
5. **Quién carga:** rutas por segundos totales, no por número de pedidos (consulta 5). Mira la hora punta y la hora
   anterior a la primera caída.
6. **Los minutos antes de cada caída** (consultas 6 y 7): qué subió y qué consulta no terminó.
7. **Si se quejan de permisos:** fallos de lectura de acceso por persona (consulta 8). En Vercel busca
   `[acceso] sin respuesta de la base`. Fallo de lectura no es permiso quitado: compruébalo en `memberships` antes de
   hablar de permisos.
   Si dicen «Se cortó la conexión» o «Esta pantalla no cargó», busca `[pantalla]`: `conexion` es la red de esa persona;
   `servidor` trae el código del error; `codigo` y `archivo` apuntan a la publicación.
8. **Consultas caras** con `pg_stat_statements` (consulta 9). Se borra en cada reinicio: anota desde cuándo cuenta.
9. **Vercel:** `get_runtime_errors` y `get_runtime_logs` (`level: error, fatal`, `group_by: requestPath`), y qué se
   publicó justo antes (`list_deployments`, `target: production`). Un salto que empieza con una publicación apunta al
   código; uno que crece con el horario de trabajo apunta a la carga.

## Cómo leerlo

| Lo que ves | Qué significa |
|---|---|
| Menos del 15 % de memoria libre, o más del 80 % de la de reserva (swap), más de 10 min | Cerca de caerse. De madrugada queda libre la mitad |
| «Memory commitment» en SEVERE, pero con memoria libre y swap baja | Normal aquí: la prometida pasa del 100 % hasta de madrugada. Mira la libre y la swap |
| CPU baja con p95 alto | Espera por memoria, bloqueos o conexiones, no por cálculo |
| Conexiones ≥ 85 % del máximo | Se acaban las conexiones: revisa consultas largas antes de subir el máximo |
| p95 alto en una sola ruta | Es esa consulta o esa pantalla, no el servidor |
| Todo sube junto a las 9, 11 y 15 h de Lima | Carga del equipo en hora punta |

Para comparar, el 30-12-2026 (Medium, 4 GB), el día de los once reinicios. Horas de Lima:

| Hora | Pedidos | 5xx | Segundos de base | Lecturas de rol |
|---|---|---|---|---|
| 8 | 184.530 | 2 | 11.211 | 18.458 |
| 9 (reinicio) | 198.603 | 1.240 | 28.890 | 21.436 |
| 11 (reinicio) | 265.725 | 278 | 48.486 | 24.325 |
| 13 (dos reinicios) | 197.093 | 1.052 | 26.336 | 17.692 |
| 16 (reinicio) | 209.441 | 199 | 33.526 | 15.681 |
| 18 | 112.477 | 1 | 7.789 | 8.506 |
| 23 | 23.543 | 0 | 436 | 98 |

Los días 26, 28 y 29 no hubo reinicios. Desde la noche del 30-12 el código lee el rol bastante menos.

Para ver qué pantalla sube: Repro Lima llama a `/rest/v1/rpc/gf_order_departures`; Leads, a
`/rest/v1/rpc/lead_prior_order_coverage`; Pedidos, a `/rest/v1/rpc/master_facets`. Son llamadas, no pantallas abiertas:
una carga puede hacer varias.

## Trampas

- El «Database errors %» del resumen de Supabase es sobre todo inserciones repetidas de webhooks que Kapta descarta a
  propósito. No es una falla.
- `pg_stat_statements`, `pg_stat_user_tables` y las conexiones empiezan de cero tras cada reinicio.
- PostgREST corta en 1.000 filas sin avisar: una lista «completa» de 1.000 no lo es.
- Una captura con promedio de 24 h esconde los picos. Pide la hora o mira los registros por minuto.
- Subir `max_connections` con poca memoria empeora las caídas.
- Tras cambiar el compute, el primer rato va más lento: la caché de Postgres está vacía.

## Qué se puede hacer

De menos a más, y siempre preguntando antes:

1. Quitar lecturas repetidas de la ruta que más segundos gasta (ejemplos en `DEPLOY.md`, 30-12-2026, y
   `docs/plan/rendimiento-carga.md`).
2. Índice o reescritura de la consulta cara. Usa `supabase-postgres-best-practices` y pruébalo con `explain` en una
   copia. La migración va en `db/migrations/` y se corre a mano.
3. Bajar el «Pool size» de la Data API (menos conexiones, menos memoria). Es gratis y reversible.
4. Subir el compute en Supabase → Settings → Infrastructure. Corta menos de 2 minutos, normalmente: fuera de hora punta.
   Large tiene 8 GB, 160 conexiones y cuesta unos US$110 al mes. Para volver a uno menor, pide una semana de
   `db_watch_samples` en la que lo usado (`mem_total_mb - mem_available_mb`) quepa holgado en el tamaño chico.

## Cómo contarlo

En español, corto y con la respuesta primero: qué pasó, desde cuándo, a quién afectó, por qué y qué recomiendas. Separa
lo que mediste de lo que supones. Si algo no se pudo comprobar, dilo. Si un arreglo cambia una regla, va con su sección
del MOM y sus pruebas.
