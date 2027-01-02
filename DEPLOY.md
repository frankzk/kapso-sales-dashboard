### 14-11-2026 · GF Courier por API: reemplaza al reparto propio (0344, MOM §29.17)

**Migración 0344_gf_courier_api: ya aplicada en producción (14-11-2026), antes del código.** Se aplicó con el nombre provisional 0342_gf_courier_api, que chocó con la 0342 de Compras entrada directo en `main`; el contenido es el mismo e idempotente, así que correr `db/apply.sql` otra vez no cambia nada. Agrega a `stores`
`gf_courier_api_token_enc`, `gf_courier_webhook_secret_enc` y `gf_courier_enabled` (por defecto `false`), y crea
`gf_order_requests` (intención antes del POST, una viva por pedido) y `gf_webhook_events` (append-only, con
`reject_mutation()`). Sin `drop`; no toca datos; se puede correr otra vez. Sin ella, el panel y la configuración
de GF no funcionan; «Tomar» de Grupo GF se comporta como antes.

Variables nuevas en Vercel (Production):
- `GF_COURIER_WRITE_ENABLED=true`, la llave global; sin ella el panel explica que está apagado;
- `GF_COURIER_API_BASE`, opcional; por defecto `https://gf-courier.vercel.app`.

Cron nuevo: `/api/cron/gf-reconcile` cada 20 minutos (`vercel.json`), con `CRON_SECRET`.

Por tienda, en Configuración → Conexiones → GF Courier: pegar el token que emite GF (credencial con
`shipments:read`, `shipments:write`, `catalogue:read`, `inventory:read` y `webhooks:manage`), «Probar conexión»,
«Conectar webhook» y activar «Crear guías en GF Courier». Permisos nuevos: `gf_courier.create_guide` y
`gf_courier.cancel_guide`; van con los roles que ya crean guías de Aliclik.

Verificar con un pedido de prueba:
1. «Crear guía en GF Courier» en el Master: aparece la guía `GF…` con su costo.
2. Al anularla, la salida queda `anulado`.
3. Un webhook de GF cambia el estado (`gf_webhook_events.outcome = applied`).
4. «Tomar» de Grupo GF rechaza el pedido de esa tienda con el aviso.

### 15-11-2026 · Guía GF automática a las 9, 10 y 11 de Lima (0345 y 0346, MOM §29.17 y §40)

**Migraciones `0345_gf_auto_guide.sql` y `0346_gf_requests_lock_en_curso.sql`: ya aplicadas en producción
(15-11-2026), antes del código.**

La 0346 rehace `gf_order_requests_live_uniq` para que cuente solo las creaciones en curso (`status = 'pending'`).
Con la 0344, la intención enviada de la primera guía bloqueaba para siempre la `-S2` del mismo pedido. Antes de
aplicarla había una sola intención en la tabla (#AUR900859), así que nadie llegó a chocar.

La 0345 crea `gf_auto_guide_settings` (la posición por
organización; sin fila es Apagado) y `gf_auto_guide_log` (lo que hizo o habría hecho cada pasada, uno por pedido,
día y modo). Las dos tienen RLS de lectura para la organización y escritura solo del servidor. Es aditiva: sin `drop`,
no toca datos y se puede correr otra vez. Sin ella, el cron responde 502 con «Falta la migración 0345» y la fila del
panel queda bloqueada como Apagado; no se crea ninguna guía.

Cron nuevo: `/api/cron/gf-auto-guide` a las `0 14,15,16 * * *` UTC (9:00, 10:00 y 11:00 de Lima), con `CRON_SECRET`.
Sin variables nuevas: usa `GF_COURIER_WRITE_ENABLED` y el interruptor y el token de GF Courier de cada tienda (0344).
**Nace Apagado en todas las organizaciones**: desplegar no crea ninguna guía.

Verificar:
1. `select count(*) from gf_auto_guide_settings;` → 0, y en Automatizaciones → «Logística Lima» la «Guía GF
   automática» sale en Apagado, con las tiendas que tienen GF Courier por API.
2. `GET /api/cron/gf-auto-guide?dry=1` con `Authorization: Bearer $CRON_SECRET` responde 200 con `candidates` e
   `items` (`simulada`, `fallo`…) y no escribe nada: `gf_auto_guide_log` sigue vacío.
3. Poner Simulación. Después de la pasada de las 9:00, «Guía GF automática: hoy y ayer» lista los pedidos de Lima por
   generar rótulo con «Habría creado la guía» o «No la crearía», sin guías nuevas en GF ni avisos por Telegram.
4. Activo pide confirmación. Sin `GF_COURIER_WRITE_ENABLED` responde «No se puede poner en Activo». En Activo, un
   pedido sin SKU deja «Guía GF automática no creada» en su historial y una sola alerta por Telegram, y la pasada de
   las 10:00 no lo repite.

### 15-11-2026 · GF Courier en los acuerdos de Repro Lima (0347, MOM §9.5 y §29.17)

**Migración 0347: ya aplicada en producción (15-11-2026), antes del código.** `0347_lima_repro_gf_courier.sql` solo
amplía dos CHECK para que admitan `gf_courier`: `lima_repro_cases.agreed_courier` y `lima_repro_calls.courier`. Es lo
mismo que hizo la 0283 con Aliclik. Usa `drop constraint if exists` y `add constraint`, no toca filas y se puede correr
otra vez. Sin ella, guardar un acuerdo con GF Courier falla con el error del CHECK y los demás couriers siguen igual.

Sin crons, variables ni permisos nuevos. Usa `GF_COURIER_WRITE_ENABLED` y el interruptor y el token de GF Courier de
cada tienda (0344). No escribe nada al desplegar.
- En una tienda con GF Courier por API, la hoja de Repro Lima ofrece GF Courier primero y por defecto, sin Grupo GF.
  Las demás tiendas siguen igual. El servidor lo vuelve a validar al guardar y al mover.
- Al guardar el acuerdo con GF Courier, Kapta crea la guía GF para el día acordado (`scheduled_date`). Si había una
  guía GF viva sin asignar, la anula antes («Nuevo acuerdo en Repro Lima»). Si GF ya la asignó a un motorizado, no
  crea otra y lo dice.
- Si GF no anula o no crea, el acuerdo queda guardado y el aviso dice lo que respondió GF, con la Mesa de ruta.
- «Agendar» y «Mover a…» hacen lo mismo con el día nuevo. Con la guía asignada, no se mueve.
- La guía GF automática ya no toma un pedido con acuerdo de Repro Lima (`acuerdo_repro_lima` en el informe de la
  pasada).

Verificar:
1. Que la 0347 está: `select pg_get_constraintdef(oid) from pg_constraint where conname in
   ('lima_repro_cases_agreed_courier_check', 'lima_repro_calls_courier_check');` → las dos listas incluyen
   `'gf_courier'`.
2. En un pedido de Aurela en Repro Lima, «Atender» → «Confirma fecha» marca GF Courier y no ofrece Grupo GF. En Kenku
   (sin la API) sigue Grupo GF por defecto y no aparece GF Courier.
3. Guardar con GF Courier para mañana deja la guía `GF…` en la Mesa de ruta y, en el historial, «Repro Lima: acuerdo
   con la clienta para el …». Su intención en `gf_order_requests` lleva `request->>'scheduled_date'` = ese día.
4. «Agendar» ese pedido para otro día: la guía anterior queda `anulado` («Nuevo acuerdo en Repro Lima») y hay una
   `-S2` para el día nuevo. En la Agenda sale ese día.
5. `GET /api/cron/gf-auto-guide?dry=1` con `Authorization: Bearer $CRON_SECRET`: un pedido por generar rótulo con
   acuerdo de Repro Lima sale con `outcome: "acuerdo_repro_lima"` y no se crea su guía.

### 02-01-2027 · El aviso de memoria mira la que queda libre (sin migración, MOM §16)

Sin migración, variables ni crons. El vigía avisaba con el 90 % de la memoria **prometida**, y en este servidor esa
medida nunca bajó del 100 % en sus primeras 129 mediciones, tampoco de madrugada con la mitad libre. Ahora avisa con
menos del 15 % de memoria libre, o con más del 80 % de la de reserva (swap) usada, durante 10 minutos. Se repite como
mucho cada seis horas, igual que antes.

Con las mediciones de la mañana del 02-01 habría sonado una vez, a las 9:59 (341 MB libres de 3,7 GB).

Verificar: `GET /api/cron/db-watch?dry=1` con `Authorization: Bearer $CRON_SECRET` no trae `memoria` en `alerts` con la
base tranquila, y en Telegram dejan de llegar avisos de memoria cada seis horas.

Volver atrás: revertir el commit.

### 02-01-2027 · Shalom: las guías hechas a mano vuelven a tener estado, sin avisos atrasados (sin migración, MOM §12)

Desde el 14-12-2026 Shalom ya no resuelve solo por el OSE ID una guía que se movió, y 25 pedidos registrados a mano quedaron
sin seguimiento. Ahora se pregunta por número y código, y el OSE ID queda de segunda. La guía que vuelve tras más de 48 h
callada, o la hecha a mano cuyo estado estaba congelado, cambia de estado sin el WhatsApp atrasado. Sin migración, crons,
variables ni permisos.

Verificar: en `[shalom-reconcile]`, los rechazos «Ingrese un código de orden» bajan casi a cero y `calladas` también. Los
avisos cerrados: `select kind, count(*) from shalom_transit_notifications where status='skipped' and error like 'Shalom estuvo
sin dar%' group by 1;`.

### 01-01-2027 · El origen de cada pedido y el resumen de ventas, para el agente (0404 y 0405, MOM §42.19)

**Migraciones, a mano y ANTES del código, en este orden.** No cambian ningún pedido. Se pueden correr otra vez. Sin
variables, crons ni permisos nuevos: usa `pedidos.leer`, que Grok ya tiene.

- **`0404_order_attribution.sql`**: la tabla `order_attribution` (solo el servidor, sin datos de la clienta), el disparador
  `orders_attribution_sync` que la llena al guardar un pedido, y la función `agent_order_sales`. Poner el disparador detiene
  un instante las escrituras en `orders`. Si en 5 segundos no consigue el turno, falla sin dejar nada a medias: correrla otra
  vez.
- **`0405_order_attribution_backfill.sql`**: llena los pedidos desde el 01-12-2026. Unos segundos; no bloquea `orders`.

Sin ellas el código no falla: `listar_pedidos` y `obtener_pedido` avisan en una nota que falta el origen y
`pedidos_resumen` contesta `falta_migracion`.

Después de publicar, **volver a conectar Kapta en Grok** si no ve `pedidos_resumen`: la lista de herramientas se lee al
conectar.

Verificar:

1. `select count(*), count(utm_campaign) from order_attribution;` → las dos mayores que 0, y la primera sube con los
   pedidos nuevos.
2. `select sum((r->>'creados')::int), sum((r->>'anulados')::int), sum((r->>'ventas')::numeric) from stores s,
   jsonb_array_elements(agent_order_sales(s.id, '2026-12-30', '2026-12-30')) r where s.name ilike 'kenku%';` → creados
   menos anulados y las ventas son los «Pedidos» y los «Ingresos» de Kenku en el Consolidado de ese día.
3. En Grok: «resumen de pedidos de Kenku de ayer por campaña». Salen campañas de TikTok aunque su enlace no traiga
   `utm_id`.

Volver atrás: `drop trigger orders_attribution_sync on public.orders;`. La tabla y las funciones pueden quedarse.

### 01-01-2027 · Cuatro arreglos: el reparto de Leads, el historial por celular, tres funciones cerradas y la conexión cortada (0400, 0401 y 0402, MOM §9.5 y §16)

**Migraciones, a mano y ANTES del código, en este orden.** Ninguna cambia datos ni reglas, las tres se pueden correr otra
vez y el código de antes funciona con ellas. Sin variables nuevas.

- **`0400_lead_routing_scope_once.sql`**: reemplaza `lead_routing_scope` por otra que responde lo mismo leyendo las llamadas
  una sola vez y con el plan guardado (1,3 MB de memoria por conexión).
- **`0401_orders_phone_tail_idx.sql`**: índice de `orders` por los últimos 9 dígitos del celular. Mientras se crea (menos de
  un segundo) los pedidos no se pueden escribir. Si en 5 segundos no consigue el turno, falla sin dejar nada a medias:
  correrla otra vez.
- **`0402_close_open_functions.sql`**: `read_lead_experiment`, `read_lead_coverage` y `backfill_order_sales` dejan de
  poder llamarse desde el navegador. En el editor de SQL siguen funcionando.

En el código: «Se cortó la conexión» se reintenta sola, y toda pantalla que no carga deja una línea `[pantalla]` en los
registros (ruta nueva `/api/screen-error`, con sesión).

Aparte y de noche, una vez: `vacuum (analyze)` de `lead_calls`, `draft_orders`, `leads`, `orders` y `order_events`, que se
quedaron sin estadísticas tras los reinicios del 30-12. Sin eso, el reparto lee unas tres veces lo que necesita (estimado). No bloquea a
nadie, pero lee mucho disco. Va fuera de una transacción: una tabla por vez en el editor de SQL.

Verificar:

1. Leads con una asesora: los mismos leads y los mismos conteos de las pestañas que antes de la migración.
2. `select calls, round(mean_exec_time) ms, shared_blks_hit / calls bloques from pg_stat_statements where query ilike '%lead_routing_scope%' order by total_exec_time desc limit 5;`
   Antes, 121 ms de media.
3. `select has_function_privilege('anon','public.backfill_order_sales()','execute');` → `false`.
4. En el teléfono, abrir el Consolidado y poner el modo avión mientras carga: «Se cortó la conexión», y al quitarlo carga
   sola. En los registros de Vercel, `[pantalla]` con `"kind":"conexion"`.

Volver atrás: la parte 5 de la 0369 más su `alter function … set work_mem` devuelve el reparto de antes;
`drop index public.orders_phone_tail_idx;`. El código se revierte solo.

### 31-12-2026 · Menos trabajo para la base: copias cortas y el buscador de Leads con índices (0399, MOM §9.5, §16 y §17.1.1)

**Migración `0399_lead_search.sql`**, a mano y ANTES del código. Solo agrega la función `lead_search`. Se puede correr otra
vez. Sin ella el buscador de Leads sigue por el camino de antes y deja `[leads] lead_search` en los registros. Sin variables
nuevas.

- **Repro Lima**: quienes ven las mismas tiendas comparten la lectura hasta 15 segundos, en todos los servidores (caché de
  Vercel, `@vercel/functions`). Quien guarda lee de la base: lo dice la cabecera de la acción y una galleta de 30 segundos
  (`kapta_guardo`).
- **Entrega Lima**: el resultado se guarda 5 minutos.
- **Datos de la tienda**: cada servidor recuerda un minuto qué tiendas ve cada persona y las claves de la tienda para leer
  chats y avisos. A quien se le quita una tienda puede verla hasta un minuto más.
- **Buscador de Leads**: una llamada a `lead_search` en vez de una consulta por columna.

Verificar:

1. Registros de Vercel, `[repro-lima] carga`: `"de":"copia"` con `"edadMs"` menor que 15000 en una parte de las cargas, y
   `"de":"base"` con los tiempos de siempre en las demás. Si todas dicen `base` con varias personas dentro, la caché de Vercel
   no está respondiendo: la pantalla funciona igual, sin el ahorro.
2. Registrar una llamada en Repro Lima: la fila cambia en el acto, también al recargar.
3. Buscar un nombre y un celular en Leads: mismos resultados, y ningún `[leads] lead_search` en los errores.
4. `select count(*) from public.lead_search(array(select id from stores), 'maria');` en el editor SQL → 0 (sin sesión no hay
   tiendas).

Volver atrás: revertir el código. La función puede quedarse.

### 31-12-2026 · El vigía de la base avisa por Telegram, y skills para diagnosticar (0403, MOM §16)

**Migración `0403_db_watch.sql`**, a mano y ANTES del código. Solo agrega la tabla `db_watch_samples` y la función
`db_pulse()`, las dos solo para el servidor. Se puede correr otra vez. Sin ella el código no falla: avisa de caídas y de
memoria, pero no ve los reinicios ni guarda la historia.

- Nuevo cron `/api/cron/db-watch` (`4,9,14,19,24,29,33,39,44,49,54,59 * * * *`): si la base no responde, volvió, se reinició o se queda sin memoria
  o sin conexiones, avisa en los chats de Telegram de las tiendas activas.
- Lee la memoria del punto de métricas de Supabase (`/customer/v1/privileged/metrics`) con
  `SUPABASE_SERVICE_ROLE_KEY`, que ya está en Vercel. **No hay variables nuevas.**
- Paquete nuevo `@vercel/functions` 3.3.4 (caché de Vercel): guarda fuera de la base los chats y lo último visto, para
  poder avisar justo cuando la base no contesta.
- `.claude/skills/`: `diagnostico-kapta` (nuestra) y las dos oficiales de Supabase. No llegan a producción: son para
  quien trabaja en el repositorio.

Verificar:

1. En Vercel, registros de `/api/cron/db-watch`: cada cinco minutos una línea `[db-watch]` con `"alive":true`,
   `memory` con números, `"contacts"` mayor que 0 y `"saved":{"cache":true,"table":true}`. Si `memory` sale `null`,
   `notes` dice por qué; un día así y el propio vigía lo avisa.
2. `GET /api/cron/db-watch?dry=1` con `Authorization: Bearer $CRON_SECRET`: lo leído y lo que avisaría, sin mandar nada.
3. `select sampled_at, started_at, committed_mb, commit_limit_mb, connections from db_watch_samples order by id desc limit 3;`

Cambiar el tamaño del servidor reinicia la base: el vigía lo va a contar, y es normal.

Volver atrás: quitar el cron de `vercel.json`. La tabla puede quedarse.

### 01-01-2027 · Guías de Shalom: las vencidas que nunca salieron (sin migración, MOM §12)

Shalom contesta `not_found` por un registro vencido aunque lo siga listando. «Guías de Shalom» descartaba esa respuesta y
ahora la guarda como «Vencida, no salió», en el montón «Sin enviar». Las lecturas del 01-01 no dieron el estado de ninguna por
otra causa: la consulta en vivo de Shalom estaba caída. La página lo avisa y se vuelve a preguntar en cada lectura. Sin
migración, crons, variables ni permisos.

Verificar: después de la siguiente lectura, `[shalom-guias]` trae `rastreadas` mayor que cero y, si algo no se supo, el
motivo en `rechazos`. `select shalom_state, count(*) from shalom_unregistered_guides group by 1;` ya no es todo nulo.

### 31-12-2026 · Guías de Shalom: buscador, las que Kapta no tiene y los envíos repetidos (0398, MOM §12)

**Migración `0398_shalom_unregistered_guides.sql`**, a mano y ANTES del código. Crea `shalom_unregistered_guides` (una fila
por guía de la cuenta que no está en `shipments`, o que Kapta anuló) y `shalom_listing_reads` (la última lectura de cada
cuenta). RLS de lectura para la organización; solo escribe el servidor. No cambia filas de otras tablas y se puede correr
otra vez. Sin ella el cron lo anota en `guiasSinRegistrar[].errores` y sigue cotejando, y la página lo dice; el buscador
encuentra igual las registradas.

Sin crons, variables ni permisos nuevos: lo guarda `/api/cron/shalom-cotejo` con el listado que ya baja, y «Leer Shalom
ahora» pide `master.edit`. Al desplegar no escribe nada: la lista aparece después de la siguiente lectura.

Verificar:
1. Después de las 8:10, 12:10, 16:10 o 20:10, la bitácora trae `[shalom-guias]` con `sinRegistrar` y `errores: []`, y
   `select read_at, guides, unregistered from shalom_listing_reads;` tiene la hora de esa pasada.
2. En «Guías de Shalom», buscar un número registrado abre su pedido, y buscar uno de la lista dice de quién es.
3. Registrar una de «Por registrar» con «Ya la creé en Shalom Pro» la saca de la lista al recargar.

### 31-12-2026 · «Piura99» es Piura: un número pegado al distrito no frena la confirmación (sin migración, MOM §6.1)

La clienta de #KP218197 confirmó con su dirección completa, pero escribió «Piura99», y Kapta lo leyó como otro destino: lo
frenaron la confirmación automática de Chatby y la guía del agente. Ahora, hasta tres números pegados al nombre del distrito,
la provincia o el departamento **del pedido** se ignoran. Otra ciudad, otra calle, otro número o un número suelto siguen
quedando para una persona. Un pedido que Chatby ya dejó para la asesora no se vuelve a leer solo; el agente sí lo
reintenta a las 6 horas. Sin variables ni pasos manuales.

### 30-12-2026 · El agente de IA opera Meta Ads: activar, pausar, presupuesto, duplicar y cancelar (0396 y 0397, MOM §17.9, §42.17 y §42.18)

**Migraciones `0396_agent_anuncios_operar.sql` y `0397_meta_publish_cancelar.sql`**, a mano y en ese orden, ANTES del
código. La 0396 suma el permiso `anuncios.operar` a los tokens y a OAuth, el tope de presupuesto diario por token
(`max_daily_budget_pen`, `max_daily_budget_usd`; vacío = S/ 1,000 y US$ 300) y crea `meta_agent_audit_log` (solo servidor,
sin borrar). La 0397 suma el estado `cancelled` a las tandas y a sus archivos, con dos triggers que impiden que lo cancelado
reviva. No cambian filas y se pueden correr otra vez; el código anterior funciona con ellas puestas. **Sin la 0396 el
conector contesta 503** a todos los agentes (el servidor lee las columnas del tope). Sin variables nuevas.

- Con `anuncios.publicar`: `cancelar_tanda_anuncios`; los textos, el botón y el enlace que heredaría cada anuncio modelo; las
  subcarpetas de Drive; y un modelo de otra campaña de la misma cuenta, para llenar una recién duplicada.
- Con `anuncios.operar`, aparte: `activar_tanda_anuncios`, `cambiar_estado_meta`, `actualizar_presupuesto_meta` y
  `duplicar_campana_meta`. **Encienden gasto de verdad.** Nada se borra ni se archiva.
- Ningún token ni conexión que ya existía recibe el permiso nuevo.

Para usarlo:
1. Automatizaciones › Conector de IA › «Cambiar herramientas» en el token de Grok y marcar «Activar, pausar, duplicar
   campañas y ajustar presupuestos en Meta Ads». Solo aparece para quien tiene «Administrar tiendas».
2. Ahí mismo, el tope de presupuesto diario en soles y en dólares. Es de cada presupuesto, no la suma del día.

Verificar:
1. `select pg_get_constraintdef(oid) from pg_constraint where conname = 'agent_tokens_scopes_check';` incluye
   `anuncios.operar`.
2. `select count(*) from agent_tokens where 'anuncios.operar' = any(scopes);` da 0 hasta que alguien lo marque.
3. `select has_table_privilege('service_role', 'public.meta_agent_audit_log', 'DELETE');` da `false`.
4. `select conname from pg_constraint where conname in ('meta_publish_jobs_status_check', 'meta_publish_items_status_check');`
   da las dos, y sus definiciones incluyen `cancelled`.
5. Una primera prueba con un anuncio: `cambiar_estado_meta` a `PAUSED` y mirar que Ads Manager diga lo mismo.

Lo último que cambió el agente en Meta (solo lectura; `ok` vacío = no se supo si quedó):

```sql
select created_at at time zone 'America/Lima' as hora, tool_name, ad_account_id, resource_type, resource_id,
       before_json, after_json, ok, error_text
  from meta_agent_audit_log order by created_at desc limit 50;
```

**Marcha atrás.** Lo más rápido: quitar `anuncios.operar` del token o revocarlo; corta al instante. Para sacarlo de todos:
`update agent_tokens set scopes = array_remove(scopes, 'anuncios.operar') where 'anuncios.operar' = any(scopes) and
cardinality(scopes) > 1;`. Lo que el agente encendió sigue encendido: se apaga en Ads Manager, con los ids de la consulta de
arriba. Se puede volver al código anterior con las dos migraciones puestas, pero ese código no conoce `cancelled` y «Publicar
videos» falla al abrir una tanda cancelada. Si hay alguna (`select count(*) from meta_publish_items where status =
'cancelled';`), antes pasarlas a fallidas:

```sql
begin;
alter table meta_publish_items disable trigger meta_publish_items_keep_cancelled;
alter table meta_publish_jobs disable trigger meta_publish_jobs_keep_cancelled;
update meta_publish_items set status = 'failed', error = 'Cancelado' where status = 'cancelled';
update meta_publish_jobs set status = 'failed', error = 'Cancelada' where status = 'cancelled';
commit;

### 30-12-2026 · La base no responde: aviso en vez de «sin permisos», y menos lecturas (sin migración, MOM §9.5 y §16)

La base (Supabase, compute Medium) se reinició once veces ese día por falta de memoria. Dos cosas a la vez:

**El aviso.** Una lectura del rol, los permisos o las tiendas que falla por algo pasajero ya no se toma como «no tiene»:
se repite y, si sigue igual, la pantalla dice «No pudimos leer tus permisos» y reintenta sola. En los logs queda
`[acceso] sin respuesta de la base: …`, sin datos de nadie. Una acción sigue rechazando, nunca concede.

**Menos lecturas**, sin cambiar ninguna regla (medido el 30-12, de 15:00 a 16:00 de Lima):
- el guardia del panel (`proxy.ts`) leía el rol en cada enlace, 11.600 veces por hora; ahora una vez cada 10 minutos por
  persona y servidor;
- los roles acumulables se leen una vez por petición, no dos;
- Repro Lima lee las guías una vez por carga (eran seis), calcula el historial de reintentos cada 10 minutos y, al volver
  a la pestaña, relee si pasó un minuto (eran 20 segundos);
- la ficha abierta de un lead recuerda su permiso y las credenciales de la tienda 30 segundos; quién la atiende y el
  estado se leen siempre;
- el cron `aliclik-catalog` mira un año de pedidos solo a las 3 a. m. de Lima, y 30 días en las demás horas.

Es alivio, no reemplaza subir el compute mientras la memoria siga al límite.

Verificar, en Supabase → Logs (cuántas lecturas del rol por hora; antes, unas 17.000 en hora punta):

```sql
select toStartOfHour(timestamp) as hora, count() as lecturas
  from logs
 where source = 'edge_logs' and log_attributes['request.path'] = '/rest/v1/memberships'
 group by hora order by hora desc;

```

### 30-12-2026 · Publicar en Meta: imágenes, lotes de 200, ritmo seguro, segundo plano y agente de IA (0394 y 0395, MOM §17.9 y §42.17)

**Migraciones `0394_meta_publish_lotes.sql` y `0395_agent_anuncios_publicar.sql`**, a mano y en ese orden, ANTES del
código. La 0394 suma columnas a `meta_publish_jobs` y `meta_publish_items` (lote, partes, presupuesto, textos, espera, tipo
de archivo) y crea `meta_ad_account_pacing`, el ritmo de cada cuenta publicitaria (solo servidor). La 0395 suma el permiso
`anuncios.publicar` a los tokens y a OAuth. No cambian filas y se pueden correr otra vez; el código anterior funciona con
ellas puestas. **Sin ellas**, la página avisa que faltan y no deja abrir una tanda, el cron no hace nada y dar el permiso
nuevo falla.

**Cron nuevo**: `/api/cron/meta-publish-step`, cada minuto, con el `CRON_SECRET` de siempre. Sin tandas abiertas es una
consulta y termina. Sin variables nuevas.

- «Publicar videos» toma también JPG, PNG y WEBP; hasta 200 archivos, en conjuntos de 50 («Parte 1», «Parte 2»…); y sigue
  sin la pestaña abierta.
- Por cuenta publicitaria: una escritura a la vez y 28 creaciones cada 5 minutos (200 archivos, unos 73 minutos). Si Meta
  frena la cuenta (código 31/3858385), Kapta espera, lo dice en la tanda y no gasta los intentos.
- El agente de IA publica con `listar_recursos_publicador`, `crear_tanda_anuncios`, `estado_tanda_anuncios` y
  `reintentar_tanda_fallidos`. **Todo queda en pausa**; no hay forma de activar desde Kapta.

Para usarlo:
1. El token de Meta de cada tienda (Ajustes › Meta Ads) necesita `ads_management`, `pages_manage_ads` y
   `pages_read_engagement`.
2. Compartir la carpeta de Drive como lector con el correo que muestra «Publicar videos».
3. Automatizaciones › Conector de IA: crear un token, o «Cambiar herramientas» en el de Grok, y marcar «Subir videos e
   imágenes a Meta como anuncios en pausa». Quien lo crea necesita «Administrar tiendas».

Verificar:
1. `select count(*) from meta_ad_account_pacing;` responde (0 al principio).
2. `select pg_get_constraintdef(oid) from pg_constraint where conname = 'agent_tokens_scopes_check';` incluye
   `anuncios.publicar`.
3. Un primer lote de 2 o 3 archivos: el conjunto y los anuncios salen en Ads Manager **en pausa**.

Cómo va cada cuenta (solo lectura):

```sql
select account_id, cardinality(recent_creations) as ultimas, pause_kind, paused_until, strikes, usage_pct, updated_at
  from meta_ad_account_pacing order by updated_at desc;
```

**Marcha atrás.** Quitar el cron de `vercel.json` detiene el avance en segundo plano. Quitar `anuncios.publicar` del token
detiene al agente. Con el código anterior, una tanda de imágenes abierta no avanza bien: terminarla o borrarla antes.

### 29-12-2026 · Ingreso: Google primero y el enlace por correo como segunda opción (sin migración)

Supabase avisó que podía cortar sus correos por rebotes. Son los de acceso a Kapta (enlace para entrar e
invitaciones), no los de Resend. En los 7 días anteriores salieron 5, todos a una misma cuenta que siempre entra con
Google.

- `/login` y `/signup` muestran solo el botón de Google. Debajo, «Entrar con un enlace por correo» (o «Crear cuenta con
  otro correo») y «Entrar con usuario y contraseña» abren su formulario.
- En `/login` el enlace ya no crea cuentas (`shouldCreateUser: false`): un correo mal escrito recibe el aviso «No
  encontramos una cuenta con ese correo» y no sale ningún mensaje. `/signup` sigue creando cuentas.
- Nunca sale un enlace al correo interno de un motorizado (`@motorizados.kapta.local`): no existe y siempre rebota.
- Si una invitación al equipo no sale, el aviso ahora dice que la persona entre con Google usando ese correo.

Sin variables ni pasos manuales. Verificar: en `/login`, el enlace con un correo sin cuenta muestra el aviso; Google y
usuario con contraseña entran igual que antes. Reglas en `lib/auth-login.ts` (`test/auth-login.test.ts`).

### 30-12-2026 · Guías del agente: una reacción 👍, ❤️ o 🙏 no frena (sin migración, MOM §42.15)

Kapso entrega una reacción como «Reacted with 👍 to message…», y Kapta contestaba
`mensaje_posterior` porque la clienta «escribió algo más». Con 👍, ❤️ o 🙏, de cualquier
tono de piel, ya no frena; con otra, la sigue leyendo una persona. Una reacción no
confirma. `leer_conversacion` la muestra en `reaccion`.

Cuántos pedidos frenó `mensaje_posterior` por día (solo lectura):

```sql
select date_trunc('day', created_at at time zone 'America/Lima') as dia,
       count(distinct order_id) as pedidos
  from agent_tool_calls
 where tool = 'crear_guia_aliclik' and error_code = 'mensaje_posterior'
   and created_at > now() - interval '7 days'
 group by 1 order by 1 desc;
```

### 30-12-2026 · Guías del agente: el botón «Confirmar pedido» del bot (sin migración, MOM §42.15)

Kapso entrega el botón que toca la clienta como «Selected: Confirmar pedido», y Kapta
contestaba `no_confirma`. Ahora lo lee sin ese «Selected:» y vale como el de Chatby;
`leer_conversacion` lo muestra igual, con `boton: true`. Un sticker de Kapso después de
confirmar ya no deja la guía para una persona. Los demás botones siguen sin confirmar.

Qué contestó Kapta en las ventas por chat (solo lectura):

```sql
select o.order_name, o.sales_channel, o.macro_stage, c.created_at, c.ok, c.error_code
  from agent_tool_calls c
  join order_master o on o.order_id = c.order_id
 where c.tool = 'crear_guia_aliclik' and c.created_at > now() - interval '3 days'
   and o.sales_channel in ('chatbot', 'asesora')
 order by c.created_at desc;
```

Las guías que salieron por el botón llevan `payload.agente.button` y `payload.agente.sale`
en su confirmación (`order_events`, `source = 'agente_ia'`).

### 30-12-2026 · Guías del agente: el chat donde el bot cerró la venta (sin migración, MOM §42.15)

En una venta del bot, Kapta busca la confirmación también en el chat donde se cerró,
aunque WhatsApp no muestre el número o la clienta haya dejado otro celular para la
entrega. Lee además sus otras conversaciones y mira los pedidos que salieron de ese
chat. #AUR904134 y #KP217851 daban `mensaje_no_encontrado` por esto. Si compró con
el celular del pedido, nada cambia.

Qué contestó Kapta en las ventas del bot sin número o con otro celular (solo lectura):

```sql
select o.order_name, o.macro_stage, c.created_at, c.ok, c.error_code
  from agent_tool_calls c
  join order_master o on o.order_id = c.order_id
  join orders r on r.id = o.order_id
  join conversations v on v.store_id = o.store_id and v.kapso_conversation_id = r.kapso_conversation_id
 where c.tool = 'crear_guia_aliclik' and c.created_at > now() - interval '3 days'
   and right(regexp_replace(coalesce(v.raw->>'phone_number', ''), '\D', '', 'g'), 9)
       <> right(regexp_replace(coalesce(o.customer_phone, ''), '\D', '', 'g'), 9)
 order by c.created_at desc;
```

### 29-12-2026 · Los agentes de IA no dejan al equipo sin Chatby (sin migración, MOM §42.2 y §25)

Los agentes leen como mucho 150 chats por hora entre todas las conexiones, y paran
10 minutos cuando Chatby contesta 429. Para todos, Kapta espera hasta 2 segundos y
reintenta una vez ese 429. El registro `[chatby]` de Vercel lleva ahora `espera` y
`tope`, lo que Chatby diga de su límite (`Retry-After`, `X-RateLimit-Limit`): con
eso se puede ajustar `AGENT_CHATS_PER_HOUR`.

Cuántos chats leen por hora y cuántas veces pararon (solo lectura):

```sql
select date_trunc('hour', created_at at time zone 'America/Lima') as hora,
       count(*) filter (where ok) as leidos,
       count(*) filter (where error_code = 'tope_de_chats') as por_tope,
       count(*) filter (where error_code = 'chatby_saturado') as chatby_rechazo,
       count(*) filter (where error_code = 'chatby_en_pausa') as en_pausa
  from agent_tool_calls
 where tool = 'leer_conversacion' and created_at > now() - interval '2 days'
 group by 1 order by 1 desc;
```

### 29-12-2026 · Guías del agente: elegir con qué paga cierra la venta por chat (sin migración, MOM §42.15)

En una venta del bot o de una asesora, «Efectivo gracias» o «con Yape» confirma si
contesta a la pregunta que cierra la venta o a la de cómo va a pagar. Los demás
frenos (24 horas, otro pedido, rechazo, cambio, agencia, algo escrito después) no
cambian, y la web tampoco. También cuenta el «sí» a «¿Todo correcto?» cuando trae
los botones «Confirmar pedido» y «Modificar pedido».

Cómo van las confirmadas así (solo lectura):

```sql
select o.order_name, o.macro_stage, e.occurred_at
  from order_events e join order_master o on o.order_id = e.order_id
 where e.source = 'agente_ia' and e.kind = 'confirmed' and e.payload->'agente'->>'payment' = 'true'
 order by e.occurred_at desc;
```

### 29-12-2026 · Guías del agente: pedidos repetidos y las preguntas con que cierra el bot (sin migración, MOM §42.15)

- **Pedido repetido.** El agente no crea por su cuenta la guía si la clienta ya
  tiene otro pedido con alguno de los mismos productos en Preparación, Por despachar
  o En curso (`pedido_repetido`). El freno de §8.3 solo mira paquetes que ya
  salieron: #KP217406 salió junto con #KP216615.
- **Cierre de la venta por chat.** «¿Confirmas y registro tu pedido?» y las demás
  preguntas reales del bot de Kapso y de las asesoras cuentan como cierre; con la
  lista anterior esos «sí» daban `no_confirma`.

Para comprobarlo al día siguiente (solo lectura):

```sql
select c.error_code, count(distinct c.order_id)
  from agent_tool_calls c join order_master o on o.order_id = c.order_id
 where c.tool = 'crear_guia_aliclik' and not c.ok and c.created_at > now() - interval '1 day'
   and (o.sales_channel in ('chatbot','asesora') or c.error_code = 'pedido_repetido')
 group by 1 order by 2 desc;
```

### 28-12-2026 · Guías del agente: en una venta por chat vale el «sí» que la cerró (sin migración, MOM §42.15)

**Sin migración.** Sin variables, crones ni permisos nuevos. Solo cambia la guía que el agente pide por su cuenta en Provincia
contraentrega: si la venta la cerró el bot de WhatsApp o una asesora (`order_master.sales_channel` = `chatbot` o `asesora`),
vale el mensaje o el botón «Confirmar pedido» de hasta 24 horas antes del pedido. La web y el bot de carritos siguen igual.

`pedidos_para_guia` marca esos pedidos con `venta_por_chat` y los sube después de los que ya escribieron. Los que Kapta
devolvió con `antes_del_pedido` descansan 6 horas y vuelven solos. La descripción de las herramientas ya se lo dice al agente;
si el texto de la rutina en Grok pide «después de hacer el pedido», hay que agregarle la excepción.

Verificar, con la rutina corriendo:

1. `select error_code, count(*) from agent_tool_calls where tool = 'crear_guia_aliclik' and created_at > now() - interval '1 day' group by 1;`:
   `antes_del_pedido` baja, y en esas ventas pasa a `sin_ubicacion` o `direccion_incompleta` si la clienta no mandó su ubicación.
   Si sube `no_confirma` en ventas por chat, la pregunta con la que cierra el bot no está entre las que reconoce `asksToCloseSale`.
2. Las guías que salgan así: `select order_id, occurred_at from order_events where payload->'agente'->>'sale' = 'true';`.

### 27-12-2026 · Reintentos de Lima: un tope del día por courier (sin migración, MOM §9.5)

«AUTOECOM → GF Courier (cadena de dos)» quedó en Activo con sus tres motivos (interruptores en `automation_switch_events`,
ids 100 a 102). La pasada toma primero el fallo más viejo, así que sus 117 pedidos en espera se llevaban el tope único de 25
y dejaban sin salir a «GF Courier → AUTOECOM». El número de «Tope del día» (`lima_retry_auto_settings.daily_cap`) vale ahora
para Aliclik y para GF Courier por separado. No cambia ningún dato guardado.

Verificar: en Automatizaciones, «Tope del día» dice «Hoy: Aliclik n · GF Courier n, de 25 cada uno»; y tras la pasada de las
8:35, `select variant, outcome, count(*) from lima_retry_auto_log where lima_day = '2026-12-28' and mode = 'activo' group by 1, 2;`
no tiene `tope` en `gfcourier_autoecom:*` con menos de 25 guías de Aliclik creadas.

### 27-12-2026 · Guías del agente: vale el botón «Confirmar pedido», y preguntar la hora no frena (sin migración, MOM §42.15)

**Sin migración.** Sin variables, crones ni permisos nuevos. Solo cambia la guía que el agente pide por su cuenta en Provincia
contraentrega; la confirmación automática de Chatby (§6.1) sigue sin confirmar con el botón.

- Vale el botón «Confirmar pedido» si lo pulsó un minuto o más después de hacer el pedido. El de los carritos que se completan
  por Chatby es la compra y no vale (`boton_de_la_compra`).
- «¿A qué hora vienen?» o «me confirma la fecha para esperar» después de confirmar ya no la dejan para una persona. Nombrar un
  día o una condición, sí.

**Guías del agente está en Activo:** desde este despliegue, la siguiente corrida puede crear guías reales con el botón, con el tope
de 10 al día.

La rutina de Grok tiene que dejar de descartar esos casos: si su texto dice que el botón no confirma, hay que cambiarlo.

Verificar: `select a.status, a.details->'confirmacion' from agent_actions a where a.action = 'guia_aliclik' and
a.details->'confirmacion'->>'boton' = 'true' order by a.created_at desc;` lista las guías pedidas con el botón, y en «Lo que hizo el
agente» dicen «pulsó el botón «Confirmar pedido»».

**Marcha atrás.** Volver al código anterior; o Guías en Simulación o Apagado, con efecto inmediato.

### 27-12-2026 · Guías del agente: «envíalo» vale como «envíelo», y el aviso del domingo dice el lunes (sin migración, MOM §42.15)

**Sin migración.** Sin variables, crones ni permisos nuevos. Dos correcciones de la primera corrida de la rutina de Grok:

- «Envíalo ya», «mándamelo» y parecidos cuentan como un «sí», igual que «envíelo», si el mensaje no dice nada más.
- Cuando Aliclik puede fechar la guía en domingo, la vista previa del agente dice «Lo recogen el lunes 28/12, no el domingo».
  En Repro Lima, la guía rápida dice «Aliclik puede fecharlo en domingo» en lugar de «cae en domingo».

**Guías del agente ya está en Activo** (27-12-2026, 11:47 a. m. de Lima, decisión del owner): desde este despliegue, un «Envíalo ya»
sin nada más puede terminar en una guía real, con el tope de 10 al día.

Verificar: `crear_guia_aliclik` de un pedido como #KP216721 ya no responde `mensaje_posterior`.

**Marcha atrás.** Volver al código anterior; o Guías en Simulación o Apagado, con efecto inmediato.

### 27-12-2026 · Correos automáticos: el formulario que llega tarde también entra (0393, MOM §46.8)

Aplicar la migración **0393**: solo cambia la función `email_flow_tick`, que ahora mira 14 horas de actividad y no 3. Desde el
26-12 la tienda de Kenku avisa de los formularios a medias con hasta 5 horas de atraso. Los flujos siguen apagados.

### 27-12-2026 · Correos automáticos de Kenku: «Sin pedido» y «Con pedido», apagados (0392, MOM §46.8)

1. Aplicar la migración **0392** antes de publicar el código. Es aditiva y no manda ningún correo. Sin ella, la página dice
   «Falta la migración 0392» y el cron no hace nada.
2. Cron nuevo: `/api/cron/email-flows`, cada 10 minutos de 8 a. m. a 10 p. m. de Lima. Con todo apagado hace una sola lectura.
3. Sin variables ni permisos nuevos (`automations.manage`).

Antes de encender (Automatizaciones › Correo · Resend):

- Publicar **COD Core 0.10.97** en kenku.pe. Sin él, «Sin pedido» no se puede encender y el descuento no se aplica.
- Revisar que el correo de carrito abandonado de Brevo esté apagado, para no mandar dos.
- Subir el plan de Resend y el «Máximo de correos al día». El plan gratis permite 100 al día y 3.000 al mes.

Verificar: en la página, los dos flujos dicen «Apagado»; «Ver correo» abre cada uno con productos reales; «Enviarme una prueba»
llega a tu correo. Para volver atrás: apagar los dos flujos.

### 27-12-2026 · Conector de IA: el agente sube y baja el presupuesto de Meta (0391, MOM §42.16)

**Migración `0391_agent_presupuesto_meta.sql`**, a mano, ANTES del código. Suma los permisos `anuncios.leer` y
`anuncios.presupuesto` a los tokens y a OAuth, la acción `presupuesto` en `agent_actions` (sin pedido, con la campaña o el
conjunto en `target_id`; las demás siguen exigiendo su pedido) y el interruptor y el tope en `agent_action_settings`
(Simulación y 10). No cambia filas y se puede correr otra vez. **Sin ella**, dar los permisos nuevos falla, la vista previa
contesta que falta la migración y la pantalla guarda lo demás igual. Sin crons ni variables nuevas.

- `ver_presupuestos` lista los presupuestos diarios activos de Meta con la decisión de «CPA por producto»;
  `cambiar_presupuesto` los sube o baja en dos pasos: hasta 20 % por vez, uno por día en cada presupuesto y 10 al día.
- Nace en Simulación: por su cuenta solo registra; lo que se aprueba en el chat **sí cambia Meta**.
- Para usarlo: en el token de Grok, «Cambiar herramientas» y marcar «Ver los presupuestos de Meta y el CPA por producto» y
  «Subir y bajar el presupuesto de Meta». Quien creó ese token necesita «Administrar tiendas», y el token de Meta de la
  tienda, `ads_management`.

Verificar:
1. `select pg_get_constraintdef(oid) from pg_constraint where conname in ('agent_tokens_scopes_check', 'agent_actions_action_check', 'agent_actions_target_check');`
   incluye `anuncios.presupuesto`, `presupuesto` y `target_id`.
2. Automatizaciones › Conector de IA muestra «Presupuesto de Meta» en Simulación con 10 cambios.
3. En el chat: «¿qué presupuestos de Kenku Perú conviene mover?» → la lista con su decisión. «Sube … a S/ …» → vista previa →
   «sí» → Meta muestra el monto nuevo y «Lo que hizo el agente», el cambio.

**Marcha atrás.** Poner «Presupuesto de Meta» en Apagado basta para frenarlo. El código anterior funciona con la 0391 puesta.

### 27-12-2026 · Conector de IA: la guía por su cuenta, con el mensaje de la clienta comprobado (sin migración, MOM §42.15)

**Sin migración.** Sin variables ni crones nuevos. El agente de IA ya podía crear guías de Aliclik; ahora, cuando lo hace
por su cuenta (origen «rutina»), tiene que indicar en `confirmacion` el mensaje con el que la clienta confirmó y Kapta lo
comprueba en Chatby y Kapso, en la vista previa y otra vez al crear. Solo Provincia contraentrega en Por confirmar. Si al
pedido le falta la ubicación, usa la que ella mandó por WhatsApp. Con la guía creada, registra la confirmación del pedido.

- Herramienta nueva: `pedidos_para_guia` (permiso `pedidos.leer`), la lista de pedidos a revisar.
- **Desplegar no crea ninguna guía.** Guías sigue en Simulación (Automatizaciones › Conector de IA) hasta que el owner la
  pase a Activo, y nadie llama a la herramienta hasta que se arme la rutina en Grok.
- Una rutina que ya pida guías sin `confirmacion` recibe `falta_confirmacion`: a propósito.

Para usarla: un token nuevo solo para esto (el tope es de 60 llamadas por minuto por token) con «Buscar y ver pedidos»,
«Leer la conversación de WhatsApp» y «Crear guías de Aliclik», y la rutina en Grok.

Verificar:
1. Con ese token, `tools/list` trae `pedidos_para_guia` y `crear_guia_aliclik` acepta `confirmacion`.
2. Tras la primera pasada en Simulación, «Lo que hizo el agente» lista guías «Simulada» con lo que dijo la clienta, y no
   hay guías nuevas en Aliclik ni pedidos confirmados por el agente:
   `select count(*) from order_events where source = 'agente_ia' and kind = 'confirmed';` → 0.
3. `select error_code, count(*) from agent_tool_calls where tool = 'crear_guia_aliclik' and not ok group by 1;` dice por qué
   Kapta dijo que no.

**Marcha atrás.** Guías en Apagado, o revocar el token: efecto inmediato. O volver al código anterior: no hay datos que
deshacer.

### 27-12-2026 · Se revierte la lectura de Meta de las 08:15, y «CPA por producto» dice hasta qué día cuenta (sin migración, MOM §17.7 y §17.8)

Sin migración, variables ni permisos nuevos.

- **Reversa del #1395.** `/api/cron/meta-insights` vuelve a `15 10 * * *` (05:15 de Lima) y el día anterior cuenta desde esa
  lectura. El #1395 suponía que a las 05:15 Meta no había terminado de reportar el día anterior. No era así: al volver a
  leer el 25-12 el día 27, cada cuenta cambió menos de 1 %.
- **«CPA por producto».** El título de la tabla lleva los días que cuentan y, si el periodo llega más lejos que el gasto, un
  aviso lo dice. La diferencia de Nails Repairing con Meta (S/ 174 contra S/ 404.90) era el gasto del 26, que aún no entraba.

Verificar: con un periodo que incluya hoy, «CPA por producto» dice «Por producto · del … al <ayer>» y «Cuenta el gasto y los
pedidos hasta el <ayer>». Con «Ayer», después de las 05:20 de Lima, el aviso no sale.

### 26-12-2026 · Reintentos Aliclik: GF Courier o ALIDRIVER en la misma fila (sin migración, MOM §9.5)

Sin migración, variables ni permisos nuevos.

- Si AUTOECOM fue el primer intento, la fila lleva dos botones: «Aprobar · GF Courier» y «Aprobar · ALIDRIVER». ALIDRIVER
  pide GPS y que Aliclik haya cerrado la guía que falló.
- Al aprobar varios, «Aprobar con» elige el courier; por defecto, GF Courier. La confirmación dice cuántas van con cada uno.
- La pasada automática no cambia: sigue por GF Courier.

Verificar: en Repro Lima › Reintentos Aliclik, una fila «Reintento 2 de 2 · GF Courier o ALIDRIVER» muestra los dos botones
y la chapa de historial de cada courier.

### 26-12-2026 · Swayp: Chupaca por confirmar, y un destino desconocido ya no traba el pedido (0390, MOM §11)

Migración **0390**: pasa a `rejected` las emisiones que quedaron en revisión por «No se encontraron datos para la ciudad
…» (tres al escribirla). Sin variables ni permisos nuevos.

- La guía a Chupaca (Junín) se le pide a Swayp desde la bodega de Huancayo, con destino `120901`. Swayp contestó que no
  conoce ese código: hay que pedirle que lo active. Mientras tanto solo la intenta una persona; el agente de voz y los
  automáticos no la ofrecen.
- Esa respuesta de Swayp (HTTP 500) cuenta como rechazo: no crea guía, no traba el pedido y el aviso dice qué hacer.

Cuando Swayp la active: crear la guía de un pedido de Chupaca y, si sale, agregar `chupaca` a `SWAYP_HUANCAYO_DISTRICTS`.

### 26-12-2026 · Catálogo de productos: avisa cuando Aliclik retiró un producto (sin migración, MOM §38.12)

Sin migración, variables ni permisos nuevos.

- Un producto asociado que no viene en el catálogo de Aliclik desde hace más de 3 horas ya no sale con ✓ y stock: dice
  desde cuándo falta y deja asociarlo a otro ahí mismo. Aviso arriba y pestaña «Ya no están en Aliclik (N)».
- La cotización de la guía lo avisa, sin bloquear. El rechazo de Aliclik por EAN desconocido dice qué corregir.
- El buscador, el candidato por nombre y «Asociar» solo aceptan productos vigentes.
- «SKUs en el catálogo de Aliclik» baja (en Kenku, de unos 5.300 a unos 4.200): antes contaba también los retirados.

Verificar: en Aurela, «Catálogo de productos» muestra BeeWax (SKU 855652366, EAN 1480110112016) en «Ya no están en
Aliclik», desde el 11/12/2026.

### 26-12-2026 · La caja que GF Courier ya cerró no espera devolución (sin migración, MOM §29.17)

Sin migración, variables, permisos ni crons nuevos.

- Con la guía GF en `CANCELLED`, el pedido sale de «Devolución física pendiente»: entregado, a «Pendiente de
  liquidación»; anulado o devuelto, a «Devolución pendiente de inventario».
- «Recibir devolución» sigue en la Mesa de cierre para esas cajas: el reingreso a stock la pide antes.
- Con la anulación solo pedida (`CANCEL_REQUESTED`), u otra caja afuera, no cambia nada.

No sube la versión del MOM (recalcularía todo el histórico). Después del despliegue, marcar como desfasadas las filas
afectadas para que el barrido las recalcule (unas 340 el 26-12-2026, y subiendo
mientras `gf-reconcile` anula las guías que quedaron de más):

```sql
update order_master om set macro_version = 'mom-v1.41-recalc'
 where om.macro_stage = 'por_cerrar' and 'devolucion_fisica_pendiente' = any(om.macro_reasons)
   and exists (select 1 from shipments s where s.order_id = om.order_id and s.courier = 'gf_courier'
     and s.delivery_status = 'anulado' and s.reported_status = 'CANCELLED'
     and s.returned_at is null and s.custody_state = 'courier');
```

Verificar: esa misma condición con `select count(*)` y `macro_substage = 'devolucion_fisica_pendiente'` baja de unos
335 a unos 28, que son los pedidos con otra caja todavía afuera. Ninguna fila queda en `mom-v1.41-recalc`.

Volver atrás: revertir el commit y correr el mismo `update` sobre los pedidos con esa guía.

### 26-12-2026 · La guía de GF Courier se anula sola si otro courier ya entregó (sin migración, MOM §29.17)

Sin migración, variables, permisos ni crons nuevos.

- Con el pedido entregado por Aliclik o Swayp, Kapta anula en GF Courier la guía que quedó abierta, aunque la otra guía la
  haya creado el reintento automático. Con la caja en la calle espera a que vuelva a GF.
- No toca una guía GF creada después de que Kapta supo de la entrega.
- `gf-reconcile` revisa todas las guías GF vivas (la base le cortaba la lista en 1.000 y había 1.411).

**Al publicar anula guías reales en GF**, sin costo: el 26-12-2026 había 68 pedidos así. Va de a unas 10 por pasada (cada
20 minutos), así que la primera limpieza toma unas 2 a 3 horas. Las que GF tiene en la calle quedan para cuando vuelvan.

Verificar:
1. `select count(*) from order_events where note like 'Guía de GF Courier anulada sola por Kapta: % ya entregó%';` sube en
   cada pasada.
2. Lo que falta: `select count(*) from shipments g where g.courier = 'gf_courier' and g.delivery_status in ('pendiente','en_ruta') and g.returned_at is null and exists (select 1 from shipments o where o.order_id = g.order_id and o.courier in ('aliclik','fenix','swayp') and o.delivery_status = 'entregado' and o.returned_at is null);`
   baja de 68 a las pocas que GF tiene en la calle.

Volver atrás: revertir el commit. Las guías ya anuladas en GF no se reabren.

### 26-12-2026 · Lista negra: todo rechazo en la puerta entra, aunque el pedido se anule (0389, MOM §41.11)

Migración **0389** (solo la función `pago_online_candidates`; no cambia datos). Sin variables ni permisos nuevos. El
código y la migración se pueden aplicar en cualquier orden: la que corre es la de la base.

- Un pedido rechazado en la puerta cuenta aunque después se anule en la tienda, y aunque la guía ya diga «Devuelta».
- Suman los rechazos de Swayp (novedades 15 y 16). Antes solo contaban Aliclik, GF Courier y el motorizado propio.
- La lista nueva aparece con la corrida de las 05:00 de Lima (o «Calcular ahora») y se manda a las tiendas ese día.

Medido antes de aplicarla: de 4.490 a 4.844 clientes; entran 354 y no sale nadie. Está lejos del freno de cambio brusco
(el doble).

Verificar tras la corrida:
1. `select run_date, status, phones, rechazos, guard from pago_online_runs order by started_at desc limit 2;` → `rechazos`
   pasa de unos 190 a unos 550.
2. `select store_id, status, phones_sent from pago_online_sends order by started_at desc limit 2;` → `enviado` en las dos.
3. En Clientes › Lista negra, el celular de #KP214275 dice «Rechazó 1 pedido en la puerta y nunca recibió».

Volver atrás: volver a crear `pago_online_candidates` como en la 0334.

### 23-12-2026 · Aliclik en Lima: ALIDRIVER se puede elegir siempre a mano (sin migración, MOM §9 «ALIDRIVER, a mano y siempre»)

Sin migración, variables ni permisos nuevos.

- En Lima, la ficha y «Guía Aliclik» de Repro Lima dejan elegir ALIDRIVER desde el primer envío. Hasta hoy solo se
  abría si el pedido ya había salido con AUTOECOM. AUTOECOM viene marcado siempre, aunque ALIDRIVER cueste menos.
- Chatby, el agente y la guía del día programado siguen saliendo por AUTOECOM en Lima: antes elegían el más barato de
  los elegibles y ahora usan el transporte propuesto. Provincia COD no cambia.
- «Recojo» muestra la fecha del transporte elegido.

Verificar:
1. Un pedido de Lima sin envíos previos, «Crear guía en Aliclik» › «Cotizar»: AutoEcom Logistic marcado y ALIDRIVER
   elegible.
2. Las guías automáticas de Lima no pasan a ALIDRIVER, salvo los reintentos a los que les toca:
   `select s.aliclik_transport_name, count(*) from shipments s join order_master m on m.order_id = s.order_id where s.courier = 'aliclik' and m.macro_operation = 'lima' and s.created_at > '2026-12-23' group by 1;`

### 22-12-2026 · Los pagos con link de Flow se registran solos y sueltan la clave (MOM §12)

Sin migración, variables ni permisos nuevos. **Cron nuevo** en `vercel.json`: `/api/cron/flow-reconcile`, diez
veces por hora (`3,8,13,18,28,33,38,43,53,58 * * * *`; deja libres el 23 y el 48, de otros procesos).

El caso: #KP214336 pagó S/ 348 con el link y Kapta no se enteró. Ninguno de los 67 links desde septiembre se confirmó
por el aviso de Flow, y el registro no decía por qué.

- El repaso le pregunta a Flow por los links sin comprobante, registra y valida los pagados y, si el pago completa un
  pedido de agencia, manda la clave por WhatsApp (mismas rejas que Yape: envío automático encendido, 24 h, una vez).
- El aviso y el repaso comparten función: comprobante por la validación de siempre, hora de Lima (antes quedaba 5 h
  corrida) y nunca dos veces la misma orden.
- La constancia de Flow subida a mano también suelta la clave.
- Los montos de Flow llegan como texto («348.00») y Kapta solo los leía como número: el pago parecía sin monto. La
  primera pasada (12:38) dejó por eso #KP214336 «por revisar», y es también por lo que ninguna constancia subida a mano
  se validaba sola. Corregido el mismo día. Para que el repaso vuelva a tomar ese link:
  `update flowcl_payment_links set status = 'creado', register_error = null where flow_order = 193119532 and payment_id is null;`
- Un link vencido se sigue consultando mientras Flow lo tenga pendiente: tarda unos días en anularlo.
- La ventana de 24 h se le pregunta a Kapso cuando lo que sabe Kapta dice «cerrada».
- El aviso lee el token venga como venga y anota cada rechazo con su motivo (`[flowcl-webhook] rechazado`).

**Al desplegar escribe datos reales.** La primera pasada consulta los links de los últimos 120 días: registra los
pagados que nadie cargó y puede mandar claves a clientas dentro de las 24 h. Los ya cargados a mano con su orden solo
quedan atados al link.

Verificar:
1. `GET /api/cron/flow-reconcile?dry=1` con `Authorization: Bearer $CRON_SECRET`: cuenta los pagados
   (`resultados.pagado_dry`) sin escribir ni enviar nada.
2. Tras una pasada, el log `[flow-reconcile]` trae conteos y `errores: []`. En la base:
   `select status, count(*), count(payment_id), count(register_error) from flowcl_payment_links group by 1;`
3. Un link pagado: el pedido muestra el pago «Validado por la pasarela» y, si quedó completo, «Clave de recojo enviada»
   o «Clave de recojo sin enviar» con el motivo.
4. Con el próximo pago por link, buscar `[flowcl-webhook]` en los logs: `outcome` si el aviso entró, o `rechazado` con
   su motivo. `secreto_distinto` = el link se creó con otro secreto del webhook (§5v.1).

### 20-12-2026 · Repro Lima: la guía desde Operar cuenta como gestión y pasa al siguiente (0388, MOM §9.5 «La guía generada desde «Operar» cuenta como gestión»)

**Migración `0388_lima_repro_record_operar.sql`: ya aplicada en producción el 20-12-2026 a las 9:00 pm de Lima**
(domingo, sin candados vivos). Verificada en producción: el canal acepta `operar`; solo service_role ejecuta la
función; `lima_repro_record` sigue sin aceptar `operar`; probada con un caso real dentro de un bloque que se deshace
(anota «Confirma · operar · fenix · mantener · nuevos», el mismo envío no anota otra y una segunda salida del día
responde `ya_confirmado`; no quedó ninguna fila). Sin ella, crear la salida igual pasa al siguiente, pero la gestión no se anota (la acción responde «No se
pudo registrar la gestión.» y el aviso lo dice). Se puede correr dos veces; no borra ni cambia datos.

Owner: «que cuente la gestión y pase a siguiente pedido si genero la guía desde operar».

- `lima_repro_calls.channel` acepta `operar`. `lima_repro_record_operar` (service_role) inserta una fila «Confirma»
  por `operar` con el courier del acuerdo, el día en Lima, la caja del caso (o «mantener») y el paso del tablero. No
  toca el caso ni la salida. No anota si el caso ya tiene un «Confirma» de hoy, si el `operation_id` ya existe o si la
  salida es de Shalom/Olva. `lima_repro_record` (la gestión normal) sigue sin aceptar `operar`.
- La ficha, solo en un pedido abierto desde el tablero: al crear la salida en la Mesa de ruta anota la gestión
  (`recordReproGuideFromOperar`) y pasa al siguiente del tablero. GF Courier, Aliclik y el rótulo de Grupo GF, en el
  acto; Tanders, Shalom, Swayp, Axel, Urpi y Olva, al cerrar su ventana.
- «Gestión del equipo», «Atendidos hoy», «+N resueltos hoy» y la productividad por sección la cuentan sin más cambios.
- Pruebas: `test/repro-lima-operar.test.ts` y `scripts/sql/lima_repro_record_operar_smoke.sql` (en `verify-db.sh`).

Verificar tras aplicarla y desplegar:

1. Desde el tablero de Repro Lima, abrir un pedido, ir a Operar y crear su salida (p. ej. Aliclik): la ficha pasa al
   siguiente con «Salida creada desde Operar · gestión registrada.», y en «Gestión del equipo» suma una gestión.
2. Con «Confirma» guardado antes en la pestaña Repro Lima y la salida creada después: pasa al siguiente con «la
   gestión ya se contó al confirmar» y no suma otra.

### 19-12-2026 · CPA: los dólares de Meta a S/ 3.50, no 3.75 (sin migración, MOM §17.2, §17.7 y §17.8)

Owner: «El tipo de cambio anda como en 3.50 soles el dólar en Perú. Quizás por eso el CPA me sale un poco más elevado.»

- `USD_TO_PEN` pasa de 3.75 (fijado el 13-10-2026) a 3.50. Es el mismo cambio para LTV : CPA, el CPA del periodo y
  el CPA por producto, y vale para todos los meses, también los pasados. La pantalla dice «US$ a S/ 3.50».
- Qué mueve (diciembre hasta el 18): Aurela gasta todo en dólares (US$ 6.821), así que su gasto en soles y su CPA
  bajan 6,7 %. Kenku tiene 3 cuentas en dólares (US$ 13.516) y 4 en soles (S/ 60.253): su gasto en soles baja ~3 %.
- Pruebas: `test/ltv.test.ts`, `test/periodo-cpa.test.ts`, `test/producto-cpa.test.ts`.
- Verificar tras el deploy: en Consolidado, «Gasto en Meta» dice «US$ a S/ 3.50» y el CPA del periodo baja en la
  misma proporción.

### 18-12-2026 · CPA por producto: el anuncio de un pedido web por su nombre (sin migración, MOM §17.8)

Owner, con la captura de Kenku: Ads Manager da 24 compras a «CBO KC ETHIOPIAN 0211 CINCO» y Kapta le ponía 0 pedidos y «Bajar primero».

- Kenku manda el nombre del anuncio en `utm_medium`, no su id. El CPA por producto solo leía ids: del 15 al 17-12, 208 de 299 pedidos web de Kenku caían en su campaña y su anuncio salía en cero. Ahora usa `atribuyePedidoWeb`, la misma regla del panel de campañas: el id o, si no, el nombre dentro de su campaña, solo si un anuncio y nada más lo lleva.
- Lectura: el resumen diario por correo (`loadStoreProductCpa`) lee ahora `getMetaAdCatalog`, como el Consolidado y la página de la tienda.
- El CPA, el CPA ÷ ticket y la decisión no cambian; sí «Por anuncio», el CPA atribuido de cada anuncio y la acción («Bajar primero» / «Sube»).
- Verificar tras el deploy: Consolidado, 15–17 dic, CPA por producto → Ethiopian → «Ver de dónde salen sus pedidos» → «Por anuncio»: «CBO KC ETHIOPIAN 0211 CINCO» con unos 21 pedidos y CPA atribuido de unos S/ 66, sin «Bajar primero».

### 18-12-2026 · Consolidado: «Ticket promedio» abre el ticket de otros periodos (sin migración, MOM §17.4.4)

Owner: «cuando en consolidado le doy click a ticket promedio que me abra un drawer con el comparativo en diferentes periodos del ticket promedio… ayer, 3 dias, 7 dias, 30 dias, 90 dias, mes actual, mes anterior (noviembre) y así 2 meses más atrás.»

- La celda «Ticket promedio» (Consolidado y página de cada tienda) abre un panel con el ticket de Ayer, 3, 7, 30 y 90 días, Este mes, Noviembre, Octubre y Septiembre: pedidos, ticket y el ticket que se ve contra el de cada periodo. El mismo cálculo que la celda (todas las ventas, `ventas_por_origen`); la fila del periodo elegido dice «El que ves».
- Se lee al abrir el panel (`GET /api/dashboard/ticket`), no con la página. Sin la 0268 la celda es «Ticket promedio del bot» y no abre nada.
- Verificar tras el deploy: Consolidado → «3 días» → tocar «Ticket promedio»: el panel abre con 9 filas; «3 días» lleva «El que ves» y su ticket es el de la celda (S/ 165 en la captura del owner). Abrir una tienda y tocar la celda: las cifras son solo de esa tienda.

### 18-12-2026 · Leads: la lista del día guarda el 20 % para los leads de hoy (sin migración, MOM «Una parte de la lista del día para los leads de hoy»)

Owner: las vendedoras «solo ven chats de días anteriores»; decidió «Reservar para nuevos».

- Los leads del 981 sí entraban (114 nuevos el 17-12, el último a las 4:48 pm). Lo que no los dejaba ver era la
  lista del día de las asesoras con «Leads por día» (3, con 250 y Kenku al 10, 40 y 70 %): en Kenku, 21 carritos y
  427 leads con distrito o producto de días anteriores puntúan por encima de un chat nuevo que solo saludó o
  conversó, y llenaban el cupo; un lead nuevo así entraba solo en su primera hora.
- `dailyLeadList` guarda el 20 % del cupo de cada tienda para los leads de hoy (día local de la tienda), los más
  recientes primero. Lo más prioritario sigue entrando antes; sin leads de hoy suficientes, el sitio vuelve a la
  prioridad. La cabecera dice «· N de hoy». Sin «Leads por día» no cambia nada.
- Pruebas: `test/lead-daily-list.test.ts`.
- Verificar tras el deploy: una asesora con «Leads por día» ve en su lista leads de hoy de Kenku y la cabecera dice
  «· N de hoy».

### 17-12-2026 · Repro Lima: «Sin guía» de Programados con su cuenta por día, y la llamada saca la novedad de Trabados (sin migración, MOM §9.5 y §9.6)

Owner: «Que diga todos. Y sin guía, para saber exactamente cuáles se nos están quedando sin guía. Y menciona cuántos hay en cada uno.» Y #KP210566: «pedido trabajado pero está en la sección de trabado».

- Flujo del día: el primer chip de lo de adentro dice «Todos» (antes «Todos (programados)», «Todos (novedad del courier)»…).
- Programados: debajo de los días, la fila «Sin guía:» con Todos, Hoy, Mañana y Después y la cifra de cada uno, siempre a la vista (en 0, apagado). «Después sin guía» y «Programados sin guía» son filtros nuevos (`?atencion=despues_sin_guia`, `programados_sin_guia`). Las alertas no cambian (Hoy desde las 10:30; Mañana si la automática no la crea).
- Trabados · «El courier reporta una novedad con la clienta»: la última llamada de la asesora después de la novedad reinicia el reloj, conteste o no. Con una llamada hoy o ayer ya no sale como trabado; vuelve si pasa un día de reparto entero sin llamar, y la fila dice «Última llamada: …». Los demás motivos no cambian.
- Verificar tras el deploy: Repro Lima → Programados: «Dentro de Programados: Todos 105 · Hoy · Mañana · Después · Reprogramados» y debajo «Sin guía: Todos N · Hoy N · Mañana N · Después N», con Todos = Hoy + Mañana + Después. Novedad del courier → Trabados: #KP210566 (llamada hoy) ya no está y la cifra de Trabados baja.

### 17-12-2026 · CPA por producto: el pedido cuenta el día que entra, aunque la clienta escribiera antes (sin migración, MOM §17.8)

Owner: «la gente no decide su compra el mismo día, a veces tarda días en pedir. La idea es dividir el gasto del día entre los pedidos que entraron ese mismo día.»

- El pedido del periodo cuyo lead llegó por un anuncio de Meta **antes** del periodo ya no se muestra aparte: **cuenta** para ese anuncio y su campaña (CPA atribuido, «Por campaña», «Por anuncio», la sugerencia de producto). Si el pedido ya trae un lead del periodo o la marca `utm` de la web, gana esa.
- La frase dice «… N por sus campañas (E de clientas que escribieron días antes y compraron en el periodo) y R por otro lado».
- El CPA, el CPA ÷ ticket y la decisión (escalar, mantener, reducir) no cambian: ya usaban todos los pedidos del producto. La tabla de campañas de Meta del tablero sigue con la cohorte del periodo.
- Misma lectura que la entrada siguiente (`getOrderLeadAds`). Si falla, el bloque lo avisa y el CPA atribuido cuenta solo a las clientas que escribieron en el periodo.
- Verificar tras el deploy: en el Consolidado, «14–17 dic», CPA por producto → AirClip 360: CPA atribuido de unos S/ 27 a unos S/ 21 (unos 96 pedidos por sus campañas en vez de 75); en «Ver de dónde salen sus pedidos», la frase dice «(21 de clientas que escribieron días antes…)», «Por campaña» sube en «ABO | Airclip | 3/12» y «CBO High Speed Fan - 14/10», y «Lo cerró una asesora» baja de 39 a 18. El CPA y la señal de la fila no cambian.

### 17-12-2026 · CPA por producto: el anuncio del lead aunque escribiera antes del periodo (sin migración, MOM §17.8)

- En «De dónde salieron los otros N pedidos», un pedido cuyo lead llegó por un anuncio de Meta ANTES del periodo ya no sale como «Lo cerró una asesora»: dice la campaña del anuncio y, en la nota, «de sus campañas · el lead escribió antes del periodo» (o «es de «X»» / «sin producto asignado»). La frase de arriba separa cuántos son de sus propias campañas. No cambia ninguna cifra: el CPA atribuido sigue contando solo los leads del periodo.
- Un anuncio que Kapta no tiene en `meta_ads` sale «Anuncio de Meta que Kapta no conoce» con su id en la nota, en vez de «Campaña de Meta · 1974555836839949».
- Lectura nueva: `getOrderLeadAds` lee `order_id, ad_id, first_seen_at` de `leads` para las ventas del periodo que la cohorte no trajo, por `order_id` (índice `leads_order_id_idx`, ya existe), de 200 en 200: ~2 ms por consulta en Kenku. Y sus etiquetas de `meta_ads` con `getAdNames`. La usan los dos tableros y el resumen diario por correo (`loadStoreProductCpa`). Si falla, el bloque lo avisa y esos pedidos vuelven a quién los cerró.
- Verificar tras el deploy: en el Consolidado, «14–17 dic», CPA por producto → AirClip 360 → «Ver de dónde salen sus pedidos»: en Leads · WhatsApp, «Campaña de Meta · ABO | Airclip | 3/12» (11) y «Campaña de Meta · CBO High Speed Fan - 14/10» (10) con la nota «de sus campañas · el lead escribió antes del periodo», «Anuncio de Meta que Kapta no conoce» (1) y «Lo cerró una asesora» bajando de 39 a 18. Las cifras de la fila (CPA, CPA atribuido, señal) no cambian.

### 16-12-2026 · Consolidado por partes: el marco y las cifras sin esperar a los módulos (sin migración)

Owner: «mucho en cargarlo de consolidado, demasiado». **Las cifras no cambian**: es el mismo tablero, en otro orden.

- Medido el 16-12-2026 en `[consolidado-timing]`: el bloque principal (~24 lecturas) tardaba 3,7 a 7,5 s, y la
  página no enseñaba nada hasta tenerlo entero. Después leía la fatiga de los anuncios (~9.500 filas de
  `meta_ad_insights_daily`, página tras página y tienda tras tienda): otros 3,5 a 5,5 s en blanco. Recién entonces
  pedía la operación (5 a 7 s) y LTV : CPA. En total, 13 a 18 s hasta ver la operación.
- Ahora: el título, «Cómo van las ventas», la operación, LTV : CPA, «Ventas del periodo» y los filtros salen al
  instante, cada bloque con su esqueleto; la operación, LTV y la fatiga se piden al empezar, en paralelo. Las cifras
  (ingresos, pedidos, ticket, gasto en Meta y CPA) llegan con los cierres diarios, el origen y el gasto de Meta
  (`periodHeadline`); la rejilla de módulos llega al final (`ExecutiveDashboard part="board"`). Si las cifras o los
  módulos fallan, su bloque lo dice y lo demás queda.
- `getAdFatigue` lee las tiendas a la vez. La página de una tienda sigue con el tablero entero, pero ya no lee las
  campañas, los pedidos web y la fatiga uno detrás de otro.
- Pruebas: `test/consolidado-por-partes.test.ts`.

Verificar tras el deploy, en una pestaña nueva:

1. El Consolidado enseña el título y los filtros al instante, y la operación sin esperar a los módulos.
2. `[consolidado-timing]`: aparece `{"bloque":"cabecera",...}` antes que `principal`; `operacion` y `ltv` llegan con
   segundos de diferencia del principal, no 5 a 7 s después; en `principal`, `fatiga` y `cpaProductoMs`.

### 16-12-2026 · Leads: el carrito del corte de 96 días sin recalcular la RLS por lead (0387, MOM «Los leads que ya no vuelven salen de Por llamar»)

**Migración `0387_lead_queue_cart_alive_private.sql`: ya aplicada en producción el 16-12-2026 a las 9:10 pm de Lima**
(fuera del horario de atención; owner: «hacer ambos esta noche»). El código no cambia. Se puede correr dos veces; no
borra ni cambia datos. **La regla no cambia**: mismos leads en «Por llamar» y en los conteos. Trae además al repositorio la 0376 de producción como 0386
(ver su entrada).

- Medido el 16-12-2026 con la sesión del owner: contar la cola de las dos tiendas tarda 988 ms; con la 0387 probada
  dentro de una transacción deshecha, 102 ms, y el mismo conteo (17.104). La 0376 se había medido sin RLS (143 ms):
  con la sesión de una usuaria, `lead_queue_cart_alive` lee `draft_orders` con su RLS y recalcula `auth_store_ids()`
  por cada lead con carrito (~1.900, ~0,9 ms cada uno). Lo pagan la lista, cada recarga parcial (las versiones, 16
  tramos), el reparto y los conteos: del 14 al 16-12 las versiones fueron el 22 % del tiempo de la base.
- `private.lead_queue_cart_alive`: la misma pregunta, SECURITY DEFINER con `search_path = public`, en un esquema que
  PostgREST no publica. `lead_queue_alive` la llama en la última rama y sigue incrustándose; `leads` se sigue leyendo
  con la RLS de quien mira. Solo responde sí o no a «¿la tienda X tiene el borrador Y de los últimos 96 días?».
- Pruebas: `scripts/sql/lead_queue_cart_alive_private_smoke.sql` (en `verify-db.sh`) y `test/lead-queue-silence.test.ts`.

Verificado al aplicarla, con la sesión del owner:

- Los leads sin pedido de Kenku y Aurela que siguen vivos en el corte: 2.620 ms antes, 426 ms después (87.524 y
  87.539: los 15 de diferencia son los 15 leads que entraron en esos 10 minutos).
- La función vieja y la nueva, lead por lead, en los 12.096 leads con carrito: 0 diferencias. La regla no cambia.
- `private.lead_queue_cart_alive` es SECURITY DEFINER con `search_path = public`; anon no la ejecuta ni usa el
  esquema `private`. `lead_queue_alive` sigue como invoker, sin SET, y se incrusta (el plan muestra el CASE).

Por verificar en horario de atención:

1. Con la sesión de una usuaria, contar la cola de Kenku y Aurela: el mismo número y bastante menos tiempo.
2. En los registros, `[leads-parcial] carga`: `versiones` (hoy ~2 a 2,8 s) y `reparto` deberían bajar a la mitad o
   menos; en pg_stat_statements, la lectura de las versiones baja de ~550 ms por tramo.

### 16-12-2026 · Consolidado: los leads del periodo llegan con 12 columnas, no 23 (sin migración)

- Medido el 16-12-2026 a la 1:08 pm, a 30 días: `leads` 6,8 s, el más lento del bloque principal tras el resumen de
  conversaciones. Pedía 23 columnas (~680 bytes por lead, 38 MB) y el tablero lee 12: categoría, estado y pedido
  (pérdidas y embudo), teléfono y número de WhatsApp (ventas por número), fuente y carrito (carritos abandonados), más
  `id` y `last_interaction_at` del cursor. Las campañas tienen su propia cohorte y no cambian.
- `DASHBOARD_LEAD_COLUMNS` (lib/access.ts). Una prueba fija que pérdidas, carritos, ventas por número y embudo dan lo
  mismo con esas columnas que con la ficha entera. Las cifras no cambian.
- Verificar tras el deploy: `[consolidado-timing]` a 30 días, `leads` debería bajar a la mitad o menos.

### 16-12-2026 · Resumen de conversaciones: el cruce con los pedidos va por índice (0385)

**Migración 0385_dashboard_conversation_summary_join: ya aplicada en producción (16-12-2026).** Reescribe solo la parte
`matched` de `dashboard_conversation_summary` (0384): recorre los ids de los pedidos y busca cada uno en el índice único
`(store_id, kapso_conversation_id)`, en vez de comparar cada conversación del rango contra la lista. Misma firma, mismo
resultado, mismos permisos (SECURITY INVOKER). En la primera apertura tras la 0384 la llamada tardó 3,8 y 5,9 s; con la
0385, ~70 ms con la base caliente (Aurela, 42.000 conversaciones a 30 días). Sin cambio de código.

### 16-12-2026 · Consolidado: menos datos por apertura (0384)

**Migración 0384_dashboard_conversation_summary: ya aplicada en producción (16-12-2026), antes del código.** Crea
`dashboard_conversation_summary(tienda, desde, hasta, ids)`: cuántas conversaciones empezaron en el rango, cuántos
mensajes suman y cuáles de los ids de Kapso recibidos son de ese rango. SECURITY INVOKER (la RLS de quien mira), solo
para `authenticated` y `service_role`. Solo lee; se puede correr otra vez. Sin ella el código vuelve a leer las filas.

- Lo medido tras #1375 y #1376: a 30 días el Consolidado seguía en 6 a 9 s y «Operación» en 7 a 10 s. Cada consulta
  cuesta 40 a 80 ms en la base; el límite es cuánto mueve Supabase (~11 MB/s), y cada apertura movía ~110 MB:
  conversaciones 21, leads 38, «Operación» ~47.
- Conversaciones: el tablero solo usaba el total, la suma de mensajes y cuáles están en un pedido del bot. Ahora pide
  ese resumen (una llamada por tienda, 0,3 s) en vez de ~67.000 filas. **Cambia una cifra:** a 30 días,
  «Conversaciones iniciadas» decía 50.000 por el tope de lectura; ahora dice el total real (66.288 al 16-12-2026).
- «Operación»: «por cerrar» se lee entero y aparte, y las demás lecturas de pedidos lo dejan fuera (de los 14.138
  quietos, 13.999 eran «por cerrar»; del mes, 8.183). Las salidas se leen una vez con `or` sobre sus tres fechas, no
  tres veces. Mismo conjunto, ~45 % menos datos.
- Los tramos en paralelo de #1375 pasan de uno por día a cuatro por rango: menos consultas a medio llenar.
- Verificar tras el deploy: `[consolidado-timing]` a 30 días; `conversaciones` debería quedar en menos de 1 s y
  `"bloque":"operacion"` bajar de 7 a 10 s.

### 16-12-2026 · Consolidado: «Operación» pide sus páginas en paralelo (sin migración)

- Primera carga medida tras el cambio de los leads (16-12-2026, 9:33 am, «Hoy»): el bloque principal tardó 1,4 s, pero
  «Operación» (`getMomOwnerSummary`) siguió en 8,2 s. Lee ~100.000 filas con OFFSET, de a 1.000 y una detrás de otra: la
  más larga, los 29.161 pedidos «por cerrar» (30 páginas). Después, los pedidos que faltan y la conciliación de Agencia,
  en lotes de 200 también en serie.
- `readPages` (lib/mom-owner-summary-access.ts) pide la primera página sola y, si llega llena, las siguientes de a
  cuatro. Cada consulta paginada ordena al final por `id`: con OFFSET y sin una columna única, las filas del mismo
  instante podían salir dos veces o ninguna en el borde de una página (los pagos se suman: un repetido inflaría el
  cobrado). Los lotes de pedidos y de Agencia van de a cuatro (`lib/map-limit.ts`).
- Verificar tras el deploy: `[consolidado-timing]` con `"bloque":"operacion"` debería bajar de 6 a 8 s a unos 2 a 3 s.
  Las cifras de «Operación» no cambian.

### 16-12-2026 · Consolidado: los leads y las conversaciones del mes se leen por días en paralelo (sin migración)

- El owner: «mucho en cargarlo de consolidado, demasiado». Medido con `[consolidado-timing]` del 03 al 09-12-2026, a
  30 días el bloque principal tardaba 9 a 11 s: casi todo en leads (~55.000), conversaciones (~67.000) y la cohorte de
  anuncios, leídos de a 1.000 filas, una página detrás de otra. Cada página cuesta 40 ms en la base con RLS, pero
  ~200 a 500 ms de ida y vuelta con PostgREST.
- `drainStoresByRecency` (lib/access.ts) corta el rango en días y pide cuatro días a la vez por tienda, cada uno con su
  cursor. Los tramos no se solapan y se juntan del más reciente al más antiguo: salen las mismas filas, una vez y en el
  mismo orden, con el mismo tope de 50.000. La cohorte de anuncios (`getCampaignLeadsForDashboard`) deja el OFFSET y
  usa lo mismo; un error sigue siendo un error de la cohorte. Los pedidos y entregas de esa cohorte van en lotes de a
  cuatro a la vez.
- `[consolidado-timing]` vuelve a anotar cada carga hasta el 22-12-2026 (fin del día en Lima) para comprobar la baja.
- Verificar tras el deploy: abrir el Consolidado con el periodo por defecto (30 días) y, en los logs de Vercel,
  `[consolidado-timing]` del bloque principal: `leads`, `conversaciones` y `entregasCampanas` deberían bajar de 6 a 11 s
  a unos 2 s. Las cifras del tablero no cambian.

### 15-12-2026 · Swayp: un rechazo (4xx) ya no traba el pedido (0383, MOM §11)

**Migración 0383_swayp_emission_rejected: ya aplicada en producción (15-12-2026), antes del código.** Agrega el estado `rejected` al
CHECK de `swayp_guide_emissions.state`, reescribe `swayp_emission_claim` (la de la 0231, con dos cambios: una
emisión `rejected` no frena ni reserva stock) y pasa a `rejected`, con su `source_key` liberada, las emisiones en
`review` por un 4xx sin guía ni hija (tres pedidos el 15-12-2026: AURE026 y AURE024 «No tienes autorización»).
Sin `drop` de datos; se puede correr otra vez. Sin ella el código sigue funcionando: un rechazo queda en revisión
como antes.

### 15-12-2026 · CPA por producto: de dónde salen los pedidos que no trajeron sus campañas (sin migración, MOM §17.8)

- En el tablero, «Ver de dónde salen sus pedidos» abre, debajo de «Por campaña», el bloque «De dónde salieron los otros N pedidos»: cada pedido del producto que no trajeron sus campañas, por dónde compró la clienta (Leads · WhatsApp, Página web, Otros) y qué la trajo (otra campaña de Meta, un anuncio de TikTok, orgánico…). Suman pedidos − pedidos atribuidos.
- Lectura nueva: `getOrderChannels` lee `id, created_at, canal` de la vista `pedidos_canal` (0268, ya aplicada) en el periodo, por cursor y todas o ninguna. Medido en Kenku a 30 días: 13 ms por página de 1.000. La usan los dos tableros y el resumen diario por correo (`loadStoreProductCpa`).
- Si la vista no se puede leer, el bloque dice «Sin dato del canal» y avisa; el CPA no cambia.
- Verificar tras el deploy: en Kenku Perú, «3 días», abrir Astaxantina: el bloque cuenta los pedidos que faltaban (pedidos − los de «Por campaña») y la mayoría de la web dice «Anuncio de TikTok · Astaxantina | 26.09», con el aviso de que Kapta no lee el gasto de TikTok.

### 15-12-2026 · GF Courier: releer una guía no la «mueve» (sin migración, MOM §19.2 y §29.17)

- Una guía de GF Courier que GF no cambió solo recibe `api_report_at` («la miramos»). Ya no se le escribe `last_report_at`, que movía `updated_at`: su pedido dejaba de estar al día y el Master lo recalculaba cada 20 minutos (~1.100 pedidos por vuelta).
- `last_report_at` se mueve solo cuando GF dice algo distinto de lo guardado. La cola de `/api/cron/gf-reconcile` se ordena por `api_report_at` (nulos primero).
- Qué se ve distinto: en Repartos del día → Movimientos, la novedad de una guía GF viva sale el día en que GF la reportó, no «hoy» todos los días; en el Master, el «último movimiento» de un pedido con guía GF deja de ser «hace minutos»; en Envíos, las guías GF vivas dejan de estar siempre arriba.
- Transición: las guías vivas al publicar quedan con `last_report_at` y `updated_at` del momento de la publicación hasta que GF las cambie. Para fechar bien las novedades desde el primer día hay un ajuste de datos de una sola vez (`scripts/sql/gf_last_report_backfill.sql`, con su vista previa): **solo con la aprobación del owner**.
- ✅ **Publicado y ajustado el 15-12-2026** (owner: «Publicar con ajuste»). Deploy a las 11:10 am de Lima. La pasada de las 11:20 leyó 811 guías y dejó «movidas» 56, las que GF cambió (antes, las 811). El ajuste corrió a las 11:29: 988 guías fechadas con su último cambio real; las novedades de GF fechadas ese día pasaron de 878 a 23. No hay nada pendiente de aplicar.
- Verificar tras el deploy: (1) el informe de la pasada sigue con `sealed` ≈ `refreshed` − `applied` y `errors: []`; (2) todas las guías GF vivas tienen `api_report_at` de hace menos de 25 minutos; (3) casi ninguna tiene `updated_at` de la última hora (solo las que GF cambió); (4) los recálculos del Master por hora bajan (de ~1.600 a unos cientos).
- Si la pasada deja de rotar (guías vivas con `api_report_at` de hace más de una hora): revisar `errors` del informe; el orden de la cola es `api_report_at` ascendente.

### 15-12-2026 · La pasada de GF Courier lee y sella por tandas (sin migración, MOM §29.17)

- `/api/cron/gf-reconcile` (cada 20 min): la fila de cada guía se lee de a 25 y los relojes de lectura de las que no cambiaron van en una escritura por tanda (`lib/gf-read-ahead.ts`). Antes: una lectura y una escritura de `shipments` por guía, unas 3.000 y 3.000 por hora.
- El informe trae `sealed`: cuántas guías se sellaron así. Debe parecerse a `refreshed` menos `applied`.
- Verificar tras el deploy: todas las guías GF vivas siguen con `api_report_at` y `updated_at` de hace menos de 25 minutos; en Supabase, los GET y PATCH a `shipments` de los procesos bajan a unos cientos por hora.
- Si `sealed` sale en 0 o hay errores «lectura por tandas»: la pasada volvió a leer y escribir guía por guía (más caro, pero correcto).

### 15-12-2026 · Los barridos de Aliclik y de Kapso escriben solo lo que cambia (sin migración, MOM §19.2)

- Por qué: en la factura de Vercel, cada consulta a la base es tiempo de función y un evento. El 14-12 estos dos procesos hacían 675.000 de los 2,4 millones de consultas del día, casi todas para reescribir lo mismo.
- `/api/cron/aliclik-reconcile` (cada 20 min): el prefiltro trae la fila entera y el sello de lectura (`api_report_at`) va en una escritura por página. El informe trae `sealed`: cuántas guías se sellaron así.
- `/api/cron/sync` (cada 5 min): el enriquecimiento de leads compara antes de escribir (`lib/lead-enrich-writes.ts`). El reloj de la rotación y el aviso de Yape se siguen escribiendo siempre.
- Verificar tras el deploy: en los logs, `aliclik-reconcile` con `sealed` parecido a `unchanged` y `complete: true`; las guías de Aliclik siguen con `api_report_at` de hace menos de 25 minutos; en Supabase, los PATCH a `shipments` bajan de ~12.000 por hora a unos cientos.
- Si `sealed` sale en 0 con `unchanged` alto: el barrido volvió a pedir y escribir guía por guía (más caro, pero correcto); revisar `soloMueveLaLectura`.

### 15-12-2026 · Publicar videos de Drive como anuncios en pausa en una campaña de Meta (0382, MOM §17.9)

**Migración `0382_meta_publish_jobs.sql`: ya aplicada en producción (15-12-2026), antes del código.** Para otra base,
a mano y antes del código. Crea `meta_publish_jobs` y `meta_publish_items` (RLS de solo lectura para quien administra la
organización; las escrituras van por el servidor). Es aditiva: no borra tablas ni datos y se puede correr otra vez. Si
el código sale antes, la página avisa «Falta aplicar la migración 0382» y no deja abrir una tanda; el resto de Kapta no
cambia.

Es la primera vez que Kapta **escribe** en Meta. Todo lo que crea nace en pausa; no hay nada que active anuncios.

Antes de usarla, por tienda:
1. **Token de Meta con `ads_management`** (Ajustes › Meta Ads). El que había pide solo `ads_read`. Lo ideal es un
   *system user* con acceso a la cuenta publicitaria y a la página de Facebook de los anuncios, generado también con
   `pages_manage_ads` y `pages_read_engagement`. La página «Publicar videos» lee los permisos del token: sin
   `ads_management` no ofrece nada; sin los de página avisa y deja seguir.
2. **Google Drive API activada** en el proyecto de Google de la cuenta de integración (`URPI_GOOGLE_CLIENT_EMAIL`, la
   misma de Programaciones Urpi). Si no lo está, «Revisar» responde con el enlace para activarla. Sin variables nuevas.
3. **La carpeta compartida** como lector con ese correo (la página lo enseña), o «cualquier persona con el enlace».

Ruta nueva: `POST /api/meta-publish/step` (`maxDuration` 300; cada paso trabaja ~50 s). Sin crons.

Verificar después del deploy:
1. `select count(*) from meta_publish_jobs;` → 0.
2. Ajustes › Meta Ads muestra «Publicar videos en una campaña». Con el token viejo, la página dice «El token guardado
   solo puede leer» y no ofrece nada.
3. Con el token nuevo: elegir campaña, conjunto y anuncio de modelo, pegar una carpeta con **un** video corto y
   «Revisar» → «Crear en pausa». En Ads Manager aparece el conjunto nuevo **en pausa** con un anuncio **en pausa**, con
   el texto, la página y la URL del anuncio de modelo.
4. `select status, error from meta_publish_items order by created_at desc limit 5;` → `done`, sin error.

5. **Comprobaciones (MOM §17.9, sin migración ni variables nuevas).** En «Revisar», cada video trae su duración y sus
   medidas («0:42 · 1080 × 1920 · 31 MB»); si Drive todavía no las calculó, lo dice y no avisa por ellas. Con un token
   sin `pages_manage_ads` o `pages_read_engagement` sale el aviso «Al token le pueden faltar permisos de página» (no
   bloquea). Al terminar la tanda de prueba aparece la línea «Revisión de Meta: …» y el botón «Actualizar revisión de
   Meta»; si en su lugar sale «Meta no devolvió la revisión de los anuncios: …», copiar el mensaje: es una lectura y no
   afecta lo creado.

Las llamadas de escritura a Meta no se pudieron probar contra la API real antes del deploy (no había token con
`ads_management`): el paso 3 es la prueba. Si Meta rechaza algo, el mensaje sale tal cual en la tanda. Lo mismo la
lectura de la revisión (`ad_review_feedback`, `issues_info`): si Meta no acepta esos campos, la tanda se queda con el
estado de cada anuncio y avisa que los motivos se ven en Ads Manager.

**Marcha atrás.** Revertir el commit: la página y la ruta desaparecen. Lo creado en Meta se queda en pausa y se borra
en Ads Manager. Las tablas pueden quedarse vacías o borrarse con
`drop table meta_publish_items; drop table meta_publish_jobs;`.

### 15-12-2026 · Vercel: las ramas de los agentes ya no construyen vista previa (sin migración)

- `vercel.json` → `git.deploymentEnabled`: `claude/*`, `codex/*` y `agent/*` en `false`. Producción sigue saliendo de `main`, igual que antes.
- Por qué: la factura de Vercel traía $60 al mes de builds; cada cambio se construía 3 o 4 veces y solo servía el de producción. El PR ya lo compila y prueba GitHub.
- Qué cambia al trabajar: el PR ya no trae el chequeo «Vercel Preview Comments» ni enlace de vista previa. Para tener una, usar una rama con otro prefijo (`preview/…`).
- Verificar: tras un push a una rama `claude/*`, en Vercel → Deployments no aparece un build nuevo de esa rama; al fusionar en `main`, sí el de producción.

### 14-12-2026 · Ficha → Kapso: los audios se escuchan en el hilo (sin migración, MOM §25)

- Nada que configurar: misma ruta que las fotos (`/api/pedidos/<pedido>/kapso-media`).
- Después del deploy: en un pedido cuya clienta mandó una nota de voz por Kapso, el globo trae un reproductor; el audio se descarga recién al darle play. Si falla: «Audio · no se pudo reproducir».

### 14-12-2026 · Ficha → Kapso: las fotos de la clienta se ven en el hilo (sin migración, MOM §25)

- Nada que configurar: usa la clave de Kapso que ya tiene cada tienda.
- Después del deploy: abrir la ficha de #AUR902984 → pestaña «Kapso». El voucher de las 22:23 sale como foto dentro del globo (un clic la amplía) y ya no el texto «Image attached … URL: …». En Leads, bajo la foto, tampoco.
- Si una foto no carga, el globo dice «Imagen · no se pudo cargar»: revisar en los logs de Vercel `/api/pedidos/<pedido>/kapso-media` (502 = Kapso no la entregó).

### 14-12-2026 · Resumen diario del gasto en Meta por correo a los dueños (sin migración, MOM §17.8)

- Cron nuevo `/api/cron/ads-digest` (`37 13 * * *`, 8:37 de Lima): por organización con clave de Resend, el CPA por
  producto de cada tienda con el rango «3 días» (escalar, reducir, acciones, fatiga, gasto sin producto) a los dueños
  (`memberships.role = 'owner'`). Remitente `Kapta <reportes@kenku.pe>`. Una vez por día (idempotencia de Resend).
- `lib/service-context.ts` + `lib/db.ts`: `asService` hace que `createServerSupabase()` use el cliente de servicio SOLO dentro de este cron, para
  leer con las mismas funciones del tablero.
- Probar sin mandar: `GET /api/cron/ads-digest?dry=1` con el secreto del cron.
- Verificar: llega el correo a las 8:37; en los logs, `[ads-digest]` con `sent: true`.

### 14-12-2026 · Tablero: «3 días», la acción de cada producto y la fatiga de cada anuncio (sin migración, MOM §17.8)

- Chip «3 días»: hoy y los 3 días anteriores.
- CPA por producto: «Escalar» sugiere subir la campaña con el mejor CPA atribuido; «Reducir», bajar primero el
  anuncio más caro (o el que gastó sin pedidos). Va bajo el producto y marcado en el desglose.
- «Fatiga» en los anuncios del desglose: el CTR de los últimos 3 días cayó 30 % o más contra los 7 anteriores y la
  frecuencia diaria no bajó (lee `meta_ad_insights_daily`, 10 días).
- Verificar: Tablero → «3 días» → CPA por producto → un producto «Escalar» o «Reducir» dice su acción.

### 13-12-2026 · CPA por producto: buscador con el catálogo, pestañas de campañas y desglose por campaña y anuncio (sin migración, MOM §17.8)

- El producto de una campaña se elige escribiendo: primero lo vendido en el periodo y, desde 2 letras, el catálogo de la
  tienda (`searchPromotedProducts`). Antes era una lista con solo lo vendido en el periodo (el 8 en 1 Shilajit no salía).
- «Producto de cada campaña» con pestañas Todos / Asignados / Por asignar.
- Cada producto se abre con su desglose por campaña y por anuncio: gasto, pedidos atribuidos y CPA atribuido.
- Verificar: Tablero → CPA por producto → «Elegir producto», escribir «shilajit»: aparece en «Catálogo de la tienda».

### 13-12-2026 · Kapta: el «Pago por WhatsApp» con el pago validado pasa a «Procesando» en WooCommerce (sin migración, MOM §38.20)

- Owner, 13-12-2026: la tienda retiene el Purchase de Meta hasta «Procesando». Cron nuevo `/api/cron/woo-pago-whatsapp`
  (`2,12,22,32,42,52 * * * *`): los pedidos con `kapta_pago_whatsapp = si` y el primer pago validado en Kapta pasan de
  «Por confirmar» (`cod-pending`) a «Procesando» (relee antes; un anulado no se toca). Hecho `woo_processing_kapta`.
- Al desplegar: 5 pedidos con el adelanto validado siguen en «Por confirmar» y pasan en la primera pasada (sale su Purchase).
- Probar sin escribir: `GET /api/cron/woo-pago-whatsapp?dry=1` con el secreto del cron.
- Verificar: `select count(*) from order_events where kind = 'woo_processing_kapta'` y el pedido en wp-admin en «Procesando».

### 12-12-2026 · Kapta: el «Pago por WhatsApp» sigue la cobertura de Kapta y puede salir por Aliclik (sin migración, MOM §38.20)

- Owner, 12-12-2026 (#KP213138, Cerro Colorado): donde Aliclik tiene contra entrega, el pedido de «Pago por WhatsApp»
  puede salir por Aliclik. `kapta_pago_whatsapp` ya no pone `shipping_mode = agency`: manda la cobertura de Kapta.
- Datos: el único pedido afectado (#KP213138, `provincia_cod`) volvió a `shipping_mode` nulo y el barrido lo recalculó a Provincia COD
  el 12-12-2026. Los demás con la marca tenían cobertura de agencia y no cambian.
- Verificar: `select o.shipping_mode, m.macro_operation from orders o join order_master m on m.order_id = o.id where o.name = '#KP213138'`
  da nulo / `provincia_cod`, y en la ficha la Mesa de ruta ofrece Aliclik.

### 11-12-2026 · Kapta: el «Pago por WhatsApp» de la web entra como agencia (sin migración, MOM §38.20)

- Contrato de la tienda: `docs/kapta/pago-whatsapp.md` (kenkupe-woo, cod-core 0.10.81). El pedido llega como un
  contra entrega (`cod`, «Por confirmar») con `kapta_pago_whatsapp = si`.
- Kapta: `kapta_pago_whatsapp = si` → `orders.shipping_mode = agency` (`deriveOrderFlags`). Así es Agencia en el Master,
  y Chatby y el Swayp automático no lo tratan como contra entrega en los distritos donde la cobertura de Kapta dice
  contra entrega y la de la web no (Huancayo, Sullana, Puno, Abancay…).
- Sin pedidos con la marca todavía: no hay nada que recalcular.
- Verificar con el primer pedido: `select o.shipping_mode, m.macro_operation from orders o join order_master m on m.order_id = o.id`
  `where o.raw->'note_attributes' @> '[{"name":"kapta_pago_whatsapp"}]'` da `agency` / `agencia`.

### 11-12-2026 · Repro Provincia: dos «No contesta» en días distintos cierran la incidencia, y la llamada con Anura los cuenta sola (sin migración, MOM §11 y §8.7)

- Regla (owner, 11-12-2026): en una guía Pendiente cuenta un «No contesta» por día de Lima; el segundo día anula la guía
  y descarta la recuperación con «No contestó en 2 días distintos (Repro Provincia).». Eran 7 y la anulación reabría la
  recuperación. Las guías con 2 o más intentos de antes se cierran con su próximo «No contesta».
- Un segundo «No contesta» el mismo día (a mano o desde Anura) se anota y no suma.
- Al terminar una llamada de pedido con Anura sin respuesta (ocupado, no contestó con 15 s o más de timbre, o buzón),
  el webhook registra el «No contesta» en la guía Pendiente de ese pedido a nombre de quien llamó.
- No toca la recuperación de guías ya anuladas ni el agente de voz. No cancela nada en Aliclik.

Verificar en producción: llamar con Anura a un pedido con guía Pendiente y no contestar 20 s → la ficha muestra
«Intento 1» y la nota «registrado por Kapta»; volver a llamar el mismo día → sigue en «Intento 1»; el registro del aviso
(`anura_webhook_events.detail`) termina en «(gestión automática: …)».

**Marcha atrás.** Revertir el commit: vuelve el tope de 7 y Anura deja de registrar. Las gestiones ya registradas quedan.

### 10-12-2026 · Repro Provincia: buscador por nombre y todas las guías, y la hora de Aliclik en la cola (sin migración, MOM §11)

- El buscador encuentra por guía de Aliclik o GF, guía Swayp, número de pedido de Aliclik, código de salida, tracking de
  Olva, pedido, celular (con o sin 51) y nombre del cliente (palabras en cualquier orden).
- Debajo del «Motivo anterior» de cada guía de Aliclik: «Aliclik · hoy 17:35», la última vez que cambió en Aliclik.
- Webhook de Aliclik configurado el 10-12-2026 en el panel de Aliclik (Kenku); entra también lo de Aurela.

Verificar en producción: buscar en `/dashboard/envios` por dos palabras del nombre de un cliente (en desorden), por una guía Swayp y por un celular sin el 51; la cola Pendiente
muestra «Aliclik · …» debajo del motivo.

### 10-12-2026 · Repro Lima: la guía de GF Courier que vuelve a salir muestra la ruta y la novedad de hoy (0381, MOM §9.5)

**Migración 0381_order_departures_courier_route: ya aplicada en producción (10-12-2026).**
`gf_order_departures` se borra y se vuelve a crear con una columna más,
`last_route_at` (la última salida «en ruta» que reportó el courier), e incluye
esa salida en `last_departure_at`. Mismos permisos. Quien la llama sin leer la
columna nueva no cambia.

- Arreglo (#KP209850): GF volvió a sacar la misma guía el 10/12 y la fila seguía
  con «sáb 05/12 · En ruta», «Trabado · 5 días» y «0 intentos». Ahora el día de
  la ruta y el reloj del trabado En curso cuentan desde la última salida, la
  fila dice «Novedad en la ruta» con la novedad del courier, y los intentos de
  GF Courier se cuentan por sus estados (en ruta → intento de entrega).
- Los intentos viven en `order_master.attempt_count`: cada pedido se corrige con
  su próximo recálculo (el próximo aviso de GF o el barrido del Master).
- Verificar: `select * from gf_order_departures(array['d7f256d8-db78-430a-93ca-f6c37414168c']::uuid[])`
  da `last_route_at` del 10/12; en Repro Lima, #KP209850 dice «Hoy · Novedad en la ruta» sin «Trabado».

### 10-12-2026 · Repro Lima: lo atendido hoy queda atendido y la gestión guarda su paso (0380, MOM §9.5)

**Migración 0380_lima_repro_record_from_step: ya aplicada en producción (10-12-2026).**
`lima_repro_record` gana `p_from_step text default null` (se borra la firma de 15
argumentos; la nueva acepta las llamadas sin él) y guarda el paso en el INSERT.

- Arreglo: del 08 al 10-12 el paso se intentaba guardar con un UPDATE sobre
  `lima_repro_calls`, que es append-only: la base respondió «permission denied»
  y ninguna gestión tuvo paso, así que «+N resueltos hoy» decía 0. Ahora va por
  la RPC. Las gestiones de esos días siguen sin paso (la tabla no se reescribe).
- Regla (owner, 10-12-2026): lo atendido hoy queda en «Atendidos hoy» hasta
  mañana; el «No contesta» de hace más de 2 horas (o con su hora cumplida) y el
  «Llamar después» con su hora se ven dentro como «N por rellamar». «Faltan hoy»
  son solo los que nadie tocó hoy.
- Verificar: registrar una gestión desde «Atender» y comprobar
  `select from_step from lima_repro_calls order by occurred_at desc limit 1`.

### 10-12-2026 · Repro Provincia: «Llamar con Anura» en la ficha de la guía (sin migración, MOM §8.7)

La ficha de la guía de Repro Provincia lleva «Llamar con Anura», el mismo botón de la ficha del pedido, con el pedido de
la guía. Sale solo si quien mira puede llamar con Anura (anexo propio o línea compartida, y `master.edit`) y el celular
del pedido es peruano. Al terminar, «Registrar el resultado» lleva a «Registrar o programar llamada» de la misma ficha.

Verificar en producción: abrir una guía pendiente en `/dashboard/envios` con un usuario con anexo: aparece «Llamar con
Anura» junto a «Llamar»; una llamada de prueba queda en el historial del pedido.

### 10-12-2026 · Repro Lima: la guía GF reprogramada no vuelve a «Novedad del courier» al asignarse (sin migración, MOM §9.5)

Al asignar a un motorizado la guía que GF reprogramó, GF manda `order.status_changed` con el mismo estado
(`INCIDENT` → `INCIDENT`, `NO_ANSWER`). Eso anulaba la reprogramación (`gfRescheduleAfterIncident`) y el pedido volvía a
«Novedad del courier» la mañana en que salía: 14 pedidos el 10-12-2026 (#KP207558, #KP209907…). Ahora un aviso con el
mismo código y subestado que el anterior no cuenta como cambio.

Verificar en producción: #KP207558 (si sigue sin salir) aparece con «GF Courier lo reprogramó después de la novedad:
vuelve a salir hoy con la misma guía» y no en «Novedad del courier».

### 09-12-2026 · Leads: «Reasignar cita» también durante los 10 minutos del mensaje de la clienta (0379, MOM «Bloques por asesora»)

**Migración 0379_lead_reassign_reply_hold: ya aplicada en producción (09-12-2026).** Reescribe solo
`reassign_lead_appointment`: con la cita vencida hace más de 2 horas pero retenida porque la clienta escribió hace 10
minutos o menos (la regla de la 0351), coordinación ya puede soltarla o pasarla a otra asesora (que se queda con esos 10
minutos como reserva del lead abierto). Antes respondía «La cita venció hace más de 2 horas: el lead ya está libre» y no
lo estaba. No cambia datos y se puede correr otra vez. Sin código nuevo en la app: el arreglo está en la base.

Verificar: con un lead así, «Reasignar cita» → «Soltarla» responde bien y la otra asesora ya lo puede tomar.

### 09-12-2026 · Conector de IA: `guardar_ubicacion` (0378, MOM §42.14)

**Migración 0378_agent_guardar_ubicacion: ya aplicada en producción (09-12-2026), antes del código.** Amplía tres checks: el permiso
`pedidos.ubicacion` en `agent_tokens.scopes` y `agent_oauth_codes.scopes`, y la acción `ubicacion` en
`agent_actions.action`. No toca datos y se puede correr otra vez. Sin ella, crear un token con el permiso nuevo falla.

- La herramienta nueva `guardar_ubicacion` guarda la coordenada del pedido como «Corregir ubicación», solo cuando se lo
  piden en el chat y en dos pasos (vista previa con código, confirmación).
- Para usarla, el owner le da al agente el permiso «Corregir la ubicación del pedido (GPS)»: un token nuevo en
  Automatizaciones → Conector de IA, o reconectar el conector por OAuth marcándolo.

Verificar:
1. `select pg_get_constraintdef(oid) from pg_constraint where conname in ('agent_tokens_scopes_check', 'agent_actions_action_check');`
   incluye `pedidos.ubicacion` y `ubicacion`.
2. En el chat: «guarda esta ubicación en el #KP…» → vista previa con el mapa → «sí» → el pedido queda con GPS y la
   Actividad lo dice.

### 09-12-2026 · Repro Lima: si tiene GPS junto a «Aprobar», y «Pedir GPS» (MOM §9.5)

**Sin migración.** Junto a «Aprobar · AUTOECOM/ALIDRIVER» (Reintentos Aliclik y Novedad del courier), una chapa dice si
hay GPS («Con GPS», «GPS del agente», «Sin GPS · el agente propone uno», «Sin GPS · pedido a Grok», «Sin GPS»). Sin GPS,
«Pedir GPS» lo busca como «Aprobar» (pedido, WhatsApp en Chatby y Kapso, agente en Activo, Google) sin crear la guía y,
si no está, se lo pide a Grok (`agent_location_requests`).

Verificar: en un reintento sin coordenada, «Pedir GPS» dice de dónde salió el GPS o «Se le pidió a Grok…», y la fila
aparece en `agent_location_requests`.

### 09-12-2026 · «Novedad del courier»: «Aprobar · AUTOECOM» y la ubicación del agente (MOM §9.5 y §42.13)

**Sin migración.** Usa la 0377, ya aplicada.

- En Repro Lima → «Novedad del courier», la fila de una novedad de GF Courier (no contesta, no estaba, se cayó el
  pedido u otro) trae su reintento «GF Courier → AUTOECOM»: «Aprobar · AUTOECOM» desde las 19:30 del día en que salió,
  «A Repro Lima» y, sin coordenada, la ubicación que propuso el agente. No crea casos de Repro Lima.
- «Aprobar» y la pantalla cuentan las 19:30 con la hora (antes lo dejaban para el día siguiente).
- El cron `/api/cron/agent-location` cambia de horario a `45,55 0-2,13-23 * * *` (8:45 a 21:55 de Lima) y pone en la
  cola del agente las novedades de GF Courier sin coordenada, si «Usar la ubicación del agente» no está Apagado o
  «Pedirle la ubicación a Grok» está encendido.

Verificar:
1. En «Novedad del courier», una novedad de GF de un día anterior muestra «Reintento 2 de 3 · AUTOECOM» y el botón azul.
2. Con «Usar la ubicación del agente» en Simulación, después del cron las novedades de GF sin coordenada aparecen en
   `agent_location_requests` y en `pedidos_sin_ubicacion`.

### 08-12-2026 · Reintentos de Lima: la ubicación del agente de IA y pedírsela a Grok (0377, MOM §9.5, §42.11 y §42.13)

**Migración 0377_agent_location_requests: ya aplicada en producción (08-12-2026), antes del código.** Agrega a
`lima_retry_auto_settings` `agent_location_mode` (`apagado` / `simulacion` / `activo`, nace `apagado`) y
`agent_ask_enabled` (nace `false`), y crea la cola `agent_location_requests` (una fila por pedido y día de Lima; lectura
por RLS de las tiendas del usuario, escritura solo del servicio). Aditiva: no toca datos y se puede correr otra vez. Sin
ella, los dos controles nuevos quedan bloqueados y todo funciona como hoy.

- **«Usar la ubicación del agente»:** en Activo, la pasada y «Aprobar» cotizan con el «Domicilio localizado» que el agente
  declaró a 300 m o menos (después de WhatsApp, antes de Google). En Simulación, «Hoy y ayer» dice con cuál lo habría
  cotizado.
- **La cola:** lo que queda «Sin ubicación» entra en `agent_location_requests` (una vez cada 3 días por pedido) y la
  rutina de Grok la lee con la herramienta nueva `pedidos_sin_ubicacion`.
- **«Pedirle la ubicación a Grok»:** el cron nuevo `/api/cron/agent-location` (`45,55 0,2,13-18 * * *`, con
  `CRON_SECRET`, solo en producción) le manda a Grok por la API de xAI hasta 4 pedidos por pasada y 40 por día.
- `proponer_ubicacion` acepta `precision_m`; `/api/mcp` acepta el token también sin «Bearer» o con uno de más.

Variables nuevas en Vercel (Production), solo para «Pedirle la ubicación a Grok»:
- `XAI_API_KEY`: la clave de la API de xAI (console.x.ai);
- `KAPTA_AGENT_TOKEN`: un token `kagt_…` creado en Automatizaciones → Conector de IA, con `pedidos.leer`,
  `conversaciones.leer` y `pedidos.nota`, y las tiendas cuyos pedidos debe ubicar;
- `XAI_LOCATION_MODEL`, opcional; por defecto `grok-4.3`. Si xAI dice que el modelo no existe, el error sale en el panel
  y en la fila de la cola: poner aquí el nombre que muestre la consola de xAI.

En la rutina de Grok (lo hace el owner): «empieza por `pedidos_sin_ubicacion`» y «pasa `precision_m` en
`proponer_ubicacion`».

Verificar:
1. `select agent_location_mode, agent_ask_enabled from lima_retry_auto_settings;` devuelve `apagado` y `false`.
2. En Automatizaciones → Reintentos Aliclik en Lima aparece «Ubicación del agente de IA» con los dos controles.
3. Con «Usar la ubicación del agente» en Simulación, el siguiente «Sin ubicación» de «Hoy y ayer» dice «Se le pidió la
   ubicación al agente de IA.» y la fila aparece en `agent_location_requests`.
4. Con las claves y «Pedirle la ubicación a Grok» encendido, tras el cron la fila pasa a `respondida` y el pedido tiene
   una nota «Ubicación (revisión …)» del agente; o a `fallo` con el porqué.

### 08-12-2026 · Reintentos de Lima: «Se cayó el pedido» aparte y lo que entregó cada variante (0376, MOM §9.5 y §40)

**Migración 0376_lima_retry_pedido_caido_variant: ya aplicada en producción (08-12-2026), antes del código.** Rehace el check
`lima_retry_auto_variants_variant_check` para admitir `gfcourier_autoecom:pedido_caido`. No toca datos y se puede correr
otra vez. Sin ella, el panel no guarda el interruptor nuevo.

- GF Courier `INCIDENT:ORDER_DROPPED` («se cayó el pedido») deja de ser «otro»: es su propio motivo y solo «GF Courier →
  AUTOECOM» lo tiene, en su propia fila. Nace apagado: los pedidos con ese motivo que hoy simulaba «otro» quedan para
  aprobar a mano hasta que se encienda.
- Debajo de cada posición del panel: «Entregó N de M (X %)» de los últimos 90 días (el historial de la bandeja de Repro
  Lima, para las tiendas de la organización). Solo suman los reintentos que salieron (Activo o «Aprobar»).

Verificar:
1. `select pg_get_constraintdef(oid) from pg_constraint where conname = 'lima_retry_auto_variants_variant_check';`
   incluye `gfcourier_autoecom:pedido_caido`.
2. En Automatizaciones → Reintentos de Lima, debajo de «GF Courier → AUTOECOM» aparece «· Se cayó el pedido», y cada
   posición tiene su línea de lo entregado.
### 08-12-2026 · Leads: el corte de 96 días sin una función aparte por lead (0376, MOM «Los leads que ya no vuelven salen de Por llamar»)

Decisión del owner («si» a la propuesta de la revisión del 08-12). **Migración `0386_lead_queue_alive_inline.sql`
(en producción `0376_lead_queue_alive_inline`): ya aplicada el 08-12-2026.** El archivo quedó en una rama sin fusionar
y entra al repositorio el 16-12-2026 con número libre (0376 ya era otra aquí). Se puede correr dos veces; no borra ni cambia
datos. **La regla no cambia**: mismos leads en «Por llamar» y en los conteos.

- Medido el 08-12 (registros y la base, solo lectura): desde el corte de la 0369 el servidor de Leads tardaba ~1 s más
  en cada carga entera (~2,5 → ~3,6 s) y en cada recarga parcial (~1,1 → ~2,7 s). El reparto pasó de ~0,65 a ~2,1 s y
  las versiones de la cola de ~0,55 a ~1,65 s. Causa: `lead_queue_alive` buscaba el carrito con una subconsulta y
  Postgres no podía incrustarla; la ejecutaba aparte por cada lead (~19.000 veces por lectura).
- La 0376 deja las preguntas de fechas en una sola expresión que se incrusta y pasa la búsqueda del carrito a
  `lead_queue_cart_alive`, que solo corre para el lead callado que tiene un carrito (~1.800). Con la consulta de las
  versiones escrita así: 351 ms → 143 ms en la base (sin el corte, 64 ms).
- `queue_alive`, `lead_queue_counts`, `lead_insights_rollup` y `lead_routing_scope` no se tocan: llaman a
  `lead_queue_alive` por su nombre y se aceleran solas.

Verificar después de aplicar la 0376:

1. `explain (verbose, costs off) select count(*) from leads l where public.queue_alive(l);` — el filtro es un
   `CASE WHEN …` con `ELSE lead_queue_cart_alive(…)` y ya no dice `lead_queue_alive(`.
2. `select count(*) filter (where public.queue_alive(l)) en_cola, count(*) abiertos from leads l where category in
   ('open','hot') and status <> 'yape_por_verificar';` — el mismo `en_cola` que antes de aplicarla (el 08-12: 16.122).
3. En los registros, `[leads] carga` y `[leads-parcial] carga`: `reparto` (hoy ~2,1 s) y `versiones` (hoy ~1,65 s)
   bajan hacia lo de antes del corte (~0,65 s y ~0,55 s), y con ellos el total de la carga entera y de la parcial.

### 08-12-2026 · Reintentos de Lima: «AUTOECOM → GF Courier (cadena de dos)» (0375, MOM §9.5)

**Migración 0375_lima_retry_autoecom_gf_variant: ya aplicada en producción (08-12-2026), antes del código.** Rehace el check
`lima_retry_auto_variants_variant_check` para admitir `autoecom_gfcourier:{no_contesta,no_estaba,otro}`; sigue
admitiendo `autoecom_alidriver_2`, cuyos renglones viejos quedan sin leerse. No toca datos y se puede correr otra vez.
Sin ella, el panel no guarda el paso nuevo («No se pudo guardar»), como pasó con la 0374.

Si AUTOECOM fue el primer intento y falló, el segundo y último sale por GF Courier (`createGfGuideFor`) y no por
ALIDRIVER. Las tres variantes nacen apagadas; «AUTOECOM → ALIDRIVER (cadena de dos)» desaparece del panel. La creación
automática usa `GF_COURIER_WRITE_ENABLED` (ya está en producción). Sin cron nuevo.

Verificar:
1. `select pg_get_constraintdef(oid) from pg_constraint where conname = 'lima_retry_auto_variants_variant_check';`
   incluye `autoecom_gfcourier`.
2. En Automatizaciones → Reintentos de Lima aparece «AUTOECOM → GF Courier (cadena de dos)» y se puede poner en
   Simulación.
3. Un pedido cuyo AUTOECOM (primer intento) falló sale en Repro Lima como «Reintento 2 de 2 · GF Courier», con
   «Aprobar · GF Courier».

### 08-12-2026 · Reintentos de Lima: el panel guarda «GF Courier → AUTOECOM» (0374, MOM §9.5)

**Migración 0374_lima_retry_gf_courier_variant: ya aplicada en producción (08-12-2026).** Rehace el check
`lima_retry_auto_variants_variant_check` de la 0306 para admitir `gfcourier_autoecom:{no_contesta,no_estaba,otro}`.
Con #1336 el paso apareció en Automatizaciones → Reintentos de Lima, pero el check viejo rechazaba sus variantes:
elegir Simulación o Activo decía «No se pudo guardar. Intenta de nuevo.» y la variante seguía Apagado, así que
la pasada de la noche no hacía nada por GF Courier. No toca datos: las filas de hoy ya cumplen el check viejo,
que es más estrecho. Correrla otra vez deja el mismo check. El código no cambia.

Verificar:
1. `select pg_get_constraintdef(oid) from pg_constraint where conname = 'lima_retry_auto_variants_variant_check';`
   incluye `gfcourier_autoecom`.
2. En el panel, poner «GF Courier → AUTOECOM · No contesta» en Simulación: guarda sin aviso.

### 08-12-2026 · Repro Lima: «Gestión del equipo» y «Faltan hoy» en cada paso (0373, MOM §9.5)

**Migración 0373_lima_repro_team: ya aplicada en producción (08-12-2026; en Supabase quedó registrada como «0372_lima_repro_team»).**
`lima_repro_calls.from_step` (columna nueva y nula, con su check) y el índice
`lima_repro_calls_store_time_idx`.

- Arriba de Repro Lima, «Gestión del equipo»: por persona y por periodo (Hoy,
  Ayer, 7 días, semana, mes, rango), atendidos, programados, reprogramados,
  anulados, llamar después, no contesta, % resuelto, ritmo por hora y primera y
  última gestión.
- Cada paso del trabajo lleva dos mini bloques: «Faltan hoy» (llevarlo a 0) y
  «Atendidos hoy», y debajo lo que hoy no tiene tarea («N para otro día», «N
  para más tarde», «N salen otro día»: los tres suman la cifra del paso) y «+N
  resueltos hoy». Filtran la lista.
- Cada gestión guarda el paso de donde salió (`from_step`). Las de antes no lo
  tienen: sus «resueltos» no cuentan y programado/reprogramado sale del caso.
- Verificar: Repro Lima → «Gestión del equipo» con Hoy; registrar una gestión
  desde «Atender» y ver que suba su fila, «Atendidos hoy» de su paso y, si salió
  del paso, «+1 resuelto hoy».

### 08-12-2026 · Leads: «Devolvieron la llamada», aviso a la asesora y etiqueta en Kapso (0372, MOM §8.7)

**Migración 0372_lead_callbacks: ya aplicada en producción (08-12-2026), antes de publicar el código** (la lista de Leads la lee; rellenó 24 leads: Kenku 20, Aurela 4, todos con asesora). Columnas nuevas en
`leads`: `callback_at`, `callback_user_id` (→ `auth.users`, `on delete set null`) y `callback_count` (0 por defecto), el
índice parcial `leads_callback_idx` y el relleno desde las notas «Llamada perdida…» de los últimos 30 días.

- Llamada perdida de Anura: el lead guarda cuándo devolvió la llamada, cuántas veces y a quién buscaba (la última
  asesora que la llamó con Anura; si no, la última llamada de su historial).
- Leads: chip «Devolvieron la llamada» (7 días, sin reparto); la chapa dice «Te devolvió la llamada» a esa asesora y
  «Devolvió la llamada a {nombre}» a las demás.
- Aviso flotante a esa asesora en la pila de «Tu cliente respondió» (2 h, mientras siga en «Atender ahora»).
- Kapso: después de responder a Anura, el contacto de WhatsApp gana la etiqueta `devolvio_llamada` (`metadata.tags`,
  GET y PATCH al proxy de Meta de Kapso con la clave de la tienda). Best effort: si falla, nada se rompe.

Verificar en producción:
1. `select count(*) filter (where callback_at is not null) from leads;` da los leads del relleno.
2. En Leads, el chip «Devolvieron la llamada» muestra esos leads y la chapa nombra a la asesora.
3. Tras la próxima llamada perdida: la bitácora de Anura (`anura_webhook_events.detail`) dice «devolvió la llamada
   (N con asesora)» y, si el lead tiene número de WhatsApp, «etiqueta Kapso en cola»; el registro de Vercel muestra
   `[anura] etiqueta Kapso` con `ok`. Confirmar en el panel de Kapso que el contacto tiene `devolvio_llamada` y que
   las campañas permiten filtrar por esa etiqueta.

### 07-12-2026 · Redes: ocultar quejas (con privado), copias y respuestas (0371, MOM §25.4)

**Migración 0371_social_reply_moderation: ya aplicada en producción (07-12-2026).**
Columnas nuevas y nulas en `social_messages` (`hidden_at`, `hidden_reason`,
`hidden_by`, `hide_error`, `moderation`) y `social_threads` (`moderation`,
`replies_hidden_at`), y el índice `social_messages_author_comments_idx`.

- Una **queja** en un comentario se oculta y se le escribe solo por privado
  (antes se respondía en público y quedaba visible).
- Las **respuestas** dentro de un comentario se revisan: insulto, spam o queja
  se ocultan.
- **Copias**: casi el mismo texto 3 veces o más de la misma persona en 7 días →
  se ocultan todas («Repetido»).
- «Ocultar» / «Mostrar» en cada respuesta; el chip «Ocultos» incluye los hilos
  con una respuesta oculta.
- «Revisar comentarios anteriores» (Respuestas automáticas): aplica la regla a
  los últimos 30 días; solo oculta.
- Verificar: Leads → Redes → Respuestas automáticas → «Revisar comentarios
  anteriores»; el anuncio `100085105942984/posts/1148517861328401` debe quedar
  con las 34 copias del aviso «cápsulas negras» y las quejas ocultas.

### 07-12-2026 · Redes: «Ver en Facebook» también en los comentarios de anuncios (MOM §25.4)

- Sin migración. Zernio no manda el `permalink` del post en los comentarios de
  anuncios (publicaciones oscuras): a 594 de 701 comentarios de Facebook les
  faltaba y el hilo no mostraba de qué publicación eran. Ahora el enlace se arma
  desde `social_threads.post_id` (`{página}_{post}` →
  `facebook.com/{página}/posts/{post}`) con `socialPostUrl`
  (`lib/social-inbox.ts`). Instagram sin `permalink` sigue sin enlace.
- Verificar: Leads → Redes → un comentario de Facebook sin texto del post →
  arriba de los mensajes, «Comentó en una publicación · Ver en Facebook».

### 07-12-2026 · Consolidado: «CPA por producto» y el producto confirmado de cada campaña de Meta (0370, MOM §17.8)

**Migración `0370_meta_campaign_products.sql`: ya aplicada en producción (07-12-2026), antes del código.** Se aplicó con
el nombre provisional `0369_meta_campaign_products` (así queda en `supabase_migrations.schema_migrations`), que chocó con
la `0369_lead_queue_silence` de Leads entrada directo en `main`; el contenido es el mismo e idempotente, así que correr
`db/apply.sql` otra vez no cambia nada. Crea
`meta_campaign_products` (tienda, campaña, producto, SKU, quién y cuándo lo confirmó), con RLS: la lee quien ve la
tienda y la escriben los admins de su organización; el servidor escribe con el cliente admin después de comprobar el
permiso `leads.map_ads`. Aditiva: solo rehace sus propias políticas (`drop policy if exists`), no toca otras tablas ni
datos y se puede correr otra vez. Sin ella, la celda funciona
igual pero solo cuenta el producto puesto en cada anuncio, avisa «Falta aplicar la migración 0370» y no deja confirmar.

Sin variables, crons ni permisos nuevos (usa `leads.map_ads`, el mismo de «Anuncios de Meta»). Lee lo mismo que el CPA
del periodo (§17.7) y las ventas del periodo con sus líneas.

- **Celda «CPA por producto»** en «Por canal y origen» (Consolidado y página de tienda): «N para escalar». Por producto:
  gasto, pedidos de la tienda que lo llevan, ticket, CPA, CPA ÷ ticket y la decisión (debajo del 16 %, «Escalar»; más
  del 19 %, «Reducir»; entre los dos, «Mantener»), más el CPA atribuido de referencia.
- **«Producto de cada campaña»:** Kapta sugiere el producto de cada campaña con sus pedidos atribuidos (10 o más y el
  mismo en el 80 %); no cuenta hasta confirmarlo («Confirmar las N sugeridas» o uno por uno). Al desplegar no hay
  ninguna confirmada: casi todo el gasto sale en «Sin producto» hasta que alguien confirme.

Verificar:
1. Que la 0370 está: `select count(*) from meta_campaign_products;` → 0, y
   `select polname from pg_policy where polrelid = 'meta_campaign_products'::regclass;` → sus dos políticas.
2. Kenku Perú, del 8 nov al 6 dic: «Producto de cada campaña» propone 28 de 62 campañas. «Confirmar las 28
   sugeridas» deja cerca del 91 % del gasto con producto (S/ 153,951 de S/ 169,395, medido el 07-12) y la fila
   «SUPER HUMAN Ethiopian Black Seed Oil» con CPA ÷ ticket cerca del 10.8 % («Escalar») y «Cayenne Pepper» cerca del
   24.3 % («Reducir»).
3. Con un rol sin `leads.map_ads` se ve la tabla sin botones.
4. «Quitar» una campaña devuelve su gasto a «Sin producto».

**Marcha atrás.** Revertir el commit: la celda desaparece. La tabla puede quedarse (nadie más la lee) o borrarse con
`drop table public.meta_campaign_products;`.

### 06-12-2026 · Consolidado: «Gasto en Meta» y «CPA del periodo», y el estado de las cuentas de Meta en Ajustes (sin migración, MOM §17.7)

Sin migración, sin variables y sin crons nuevos. Lee lo que ya está en producción: `meta_ad_performance`,
`ventas_por_origen` (0268) y la última sincronización de Meta (05:15 de Lima).

- **Cabecera de «Ventas del periodo»:** «Gasto en Meta» y «CPA del periodo». El gasto de todas las cuentas guardadas de
  la tienda (las de dólares, a S/ 3.75) entre todos sus pedidos, solo hasta el último día con el gasto completo; cuando
  corta, lo dice («hasta el 5 dic»). En el Consolidado, además, «Gasto Meta» y «CPA» por tienda.
- **Ajustes › Meta Ads, «Estado de las cuentas»:** al abrir Ajustes se le pregunta a Meta, con el token de la tienda, el
  estado de cada cuenta guardada, y se cruza con su gasto de 30 días. Solo lectura; no guarda nada.
- Llega junto con los cambios de diseño de Leads y de los modales de guía, que son solo de apariencia.

Verificar después de publicar:

1. Kenku Perú, del 1 al 4 de diciembre: «CPA del periodo» cerca de S/ 37.5 (S/ 29.545 de gasto entre 787 pedidos, medido
   el 06-12). Noviembre: cerca de S/ 28.4.
2. Con «Hoy» elegido no hay CPA y la cifra dice por qué.
3. Ajustes de Kenku Perú: salen las 11 cuentas, cada una con su estado y su gasto de 30 días, primero las que tienen un
   problema. «Actualizar» vuelve a preguntar a Meta.

### 06-12-2026 · «Email marketing» como fuente del lead (0368, MOM §17.4.2)

**Migración `0368_conversion_fuente_email.sql`: ya aplicada en producción (06-12-2026), antes del código.** Solo
`conversion_por_fuente`: el cuerpo de la 0294 (verificado igual en producción por su md5) con `email` en la lista de
fuentes con tasa. No toca datos. Sin ella, un lead `email` caería en «sin tasa».

El lead que escribe por el botón de WhatsApp de la web después de abrir un correo queda `email` («Email marketing») en
vez de `web`. Necesita cod-core 0.10.75 en Kenku y Aurela (el mensaje lleva la marca del correo), que se publica después
de este cambio. Solo leads nuevos: los anteriores siguen `web`.

### 05-12-2026 · Consolidado: las ventas web que llegaron por un correo, aparte en «Fuente de las ventas del bot» (0367, MOM §17.4.2)

**Migración `0367_email_arrival_orders.sql`: ya aplicada en producción (05-12-2026), antes del código.** Crea
`order_arrival_is_email(raw)` (inmutable), el índice parcial `orders_email_arrival_idx` y la lectura
`pedidos_llegados_por_correo(tiendas, desde, hasta)` con RLS. No escribe ni cambia pedidos; se puede correr otra vez. Sin
ella, la sección no aparece y el resto del panel sigue igual.

Los pedidos que la ficha muestra como «Llegó por: Correo» van en una sección aparte debajo de «Por fuente», por campaña y
con su lista. No se suman a las ventas del bot. Del 20-11 al 05-12: 8 pedidos de Kenku, S/ 1.576.

### 05-12-2026 · La ficha dice «Entregado · por validar» cuando el motorizado ya reportó la entrega (sin migración, MOM §17.1.1)

Daysi pasaba a «Entregado» a mano, uno por uno, los pedidos que el motorizado ya había reportado entregados (con foto y
cobro) y cuya ruta nadie validó: la ficha decía «En proceso». Eran 2.248 pedidos de Lima de septiembre a noviembre. Ahora
la chapa del estado en la ficha dice «Entregado · por validar» con la misma regla del indicador «Entrega Lima»
(`limaRiderDelivered`). Solo cambia la etiqueta: el estado general, el filtro «Estado», el Excel y la cola de validación
del cierre siguen igual.

### 08-12-2026 · Leads: la lista pesa menos y el historial del cliente no espera a Shopify en tiendas de WooCommerce (sin migración, MOM «La lista no lleva lo que no muestra» y §38.12)

Decisión del owner («si, haz la 1 y la 2»). Sin migración, variables ni crons.

- **«Por llamar» más liviana.** La lista ya no lleva el id del clic del anuncio (`ctwa_clid`, ~1,5 MB con «Todas») ni
  el id del mensaje de cada señal de producto (~0,5 MB), y el texto de la consulta que sale al pasar el mouse va cortado
  en 120 caracteres con «…». La ficha sigue mostrando el clic (lee la fila completa al abrirse); el mensaje completo
  está en su conversación. La página y la recarga parcial mandan las filas con la misma forma (`leadListRow`).
  Medido el 08-12 (solo lectura): la carga entera de «Todas» pesaba ~16,3 MB (~3,7 MB comprimidos); se esperan ~2 MB
  menos sin comprimir y algo más de 1 MB menos comprimido, porque esos ids casi no se comprimen.
- **Historial del cliente.** En una tienda que crea sus pedidos en WooCommerce (`stores.platform`), «Pedidos
  anteriores» ya no le pregunta a Shopify: el token viejo contestaba 403 en 1.050 de 1.064 fichas (~0,25–0,3 s cada
  una). La lista local ya trae sus pedidos de Shopify. Si la tienda no se puede leer, se pregunta como antes.

Verificar después de publicar:

1. En los registros, `leads:board-data` de «Todas»: `kb` baja de ~16.300 a ~14.300 y `transferKb` de ~3.660 a menos
   de ~2.600.
2. En los registros, `leads.read` con `"operation":"history"` ya no trae `"shopify"` en `httpStatuses` ni la etapa
   `shopify.history`.
3. En Leads, pasar el mouse por la línea del producto muestra la consulta (cortada si es larga) y la ficha de un lead
   de anuncio sigue diciendo «id … · clic …».

### 07-12-2026 · Leads: los leads callados hace más de 96 días salen de «Por llamar» y el tope sube a 30.000 (0369, MOM «Los leads que ya no vuelven salen de Por llamar»)

Decisión del owner («si, haz las dos cosas»). **Migración `0369_lead_queue_silence.sql`: aplicar en Supabase después de
publicar el código** (el código no corta mientras la 0369 no esté: lee como antes; aplicada, el corte entra solo en
≤ 10 minutos). Se puede correr dos veces; no borra ni cambia datos.

- Un lead sigue en «Por llamar» si el cliente escribió o apareció en los últimos 96 días, armó un carrito en ese tiempo,
  tiene una cita desde hoy en adelante, o no tiene ninguna de esas fechas. Los 96 días se cuentan desde la medianoche
  de Lima. No se toca ningún lead: si el cliente vuelve a escribir o arma un carrito, vuelve solo.
- La 0369 crea `lead_queue_alive` y la columna calculada `queue_alive(leads)`, y pone el corte solo en los conteos de
  «Por llamar» y «Sin llamar» de `lead_queue_counts`, `lead_routing_scope` (cuerpo de la 0359, con el `work_mem` de la
  0362) y `lead_insights_rollup`. Los demás conteos no cambian.
- El tope de lectura sube de 20.000 a 30.000 (`LEADS_PAGE_CAP`).
- Medido en producción el 07-12 (solo lectura): la cola «Todas» tenía 17.337 leads y el corte saca ~1.746; contar con
  el corte la tienda más grande (42.000 leads) tarda 98 ms, y el carrito se busca solo en los pocos que lo necesitan,
  por `draft_orders_store_gid_idx`.

Verificar después de aplicar la 0369:

1. `select count(*) filter (where public.queue_alive(l)) as en_cola, count(*) as abiertos from leads l where category
   in ('open','hot') and status <> 'yape_por_verificar';` — la diferencia, ~1.750.
2. En Leads, «Todas» muestra ~1.750 leads menos y el aviso del tope no aparece; los conteos de las pestañas cuadran
   con la lista (sin `leads:delta` con `"deltaReason":"conteos"` después de los primeros 10 minutos).

### 07-12-2026 · Leads: una ficha que solo cambió su contenido no tira la recarga parcial (sin migración, MOM «Recargas que solo traen lo que cambió»)

Sin migración, variables ni crons. Solo rendimiento; lo que se ve es lo mismo.

- El 07-12 de 08:00 a 11:00 de Lima, 4 de cada 10 recargas parciales de «Por llamar» se leyeron dos veces y 1 de cada 4
  acabó pidiendo la cola entera (47 en 3 horas, motivo `huella` con `versionRetried`): si un lead cambiaba entre la
  lectura de versiones y la de sus datos, el servidor descartaba todo. Ahora, si lo que cambió no toca teléfono,
  anuncio, número de WhatsApp, reserva ni tienda, la ficha entra con su versión nueva (`versionesAlDia` en
  `[leads-parcial] carga`). Si cambió algo de eso o la ficha salió de la cola, se repite como antes.
- La recarga entera de cada 30 minutos se pide una sola vez por base (salió dos veces en el mismo segundo tres veces).

Verificar en los logs de Vercel: menos `leads:delta` con `"deltaReason":"huella"` y menos `reintentarVersion` en
`[leads-parcial] carga`; ningún par de `"deltaReason":"periodica"` en el mismo segundo.

### 06-12-2026 · Leads: la copia del catálogo de productos, compartida entre servidores (0366, MOM «La copia del catálogo es la misma para todos los servidores»)

**Migración `0366_lead_catalog_snapshots.sql`: aplicar a mano en Supabase.** Da igual antes o después del código: sin
ella, el código sigue como hoy (cada servidor con su copia). Solo rendimiento; se puede correr dos veces. Crea
`lead_catalog_snapshots` (una fila por tienda, solo `service_role`) y `save_lead_catalog_snapshot`, que guarda una copia
solo si es más nueva que la guardada.

- Cada lectura completa del catálogo de una tienda (archivo de productos + publicados en WooCommerce) queda en la base.
- El tablero de Leads usa la copia más nueva que conozca —la de su servidor o la de la base, que mira como mucho una vez
  por minuto—, hasta 30 minutos. Pasados 5, la renueva por detrás y la guarda para todos. Un servidor recién encendido
  ya no espera a WooCommerce (3 a 4,5 s).
- Lo que guarda el producto de un lead (entrada de mensajes, revisión de productos, anuncios a mano) no usa la copia
  compartida.

Verificar después de aplicar la 0366:

1. `select store_id, read_started_at, products from lead_catalog_snapshots;` da una fila por tienda con productos, y
   `read_started_at` avanza cada ~5 minutos en horario de atención.
2. En los logs de Vercel, `productos` en `[leads] carga` y `catalogos` en `[leads-parcial] carga` bajan de 3–4 s a
   decenas de ms también en las primeras cargas de cada servidor; menos `leads:delta` con `"deltaReason":"catalogo"`.

### 07-12-2026 · Una entrega posterior del courier suelta el cambio manual a «pendiente» o «en proceso» (sin migración, MOM §6)

Al cuadrar Repro Lima con el panel «Entrega Lima» apareció #KP200373: Aliclik lo entregó el 28-10, pero un cambio
manual a «en proceso» del 27-10 lo dejaba congelado y seguía «En tránsito» en Repro Lima. El owner aprobó la regla:
si el cambio manual decía «pendiente» o «en proceso» y el courier reporta la entrega **después**, el candado se
suelta y el pedido queda «Entregado». Si la entrega ya estaba reportada cuando se cambió el estado, el cambio sigue
mandando. Los cambios a «anulado» o «devuelto» no se tocan.

**Alcance medido (07-12-2026):** 15 pedidos (11 «en proceso» y 4 «pendiente»; 1 de Lima, 13 de provincia COD, 1 de
agencia). Ningún otro pedido cambia.

**Después de publicar, para corregir los 15:** se marcan para el barrido del Master (`recomputed_at` antiguo en
esas 15 filas de `order_master`, nada más) y `master-reconcile` los recalcula en su siguiente pasada (cada 10 min).

**Verificación:**

1. `select order_name, general_status, status_locked from order_master where order_name in ('#KP200373', '#KP127265', '#KP128738');`
   da `entregado` y `status_locked = false`.
2. Repro Lima ya no lista #KP200373.
3. Los 3 pedidos de Lima anulados a mano y entregados después (#AUR901361, #KP208414, #AUR901584) siguen
   `anulado`: los decide una persona.

### 06-12-2026 · La ubicación que propone el agente de IA: `proponer_ubicacion` y «Usar esta ubicación» (sin migración, MOM §42.11 y §9.5)

La rutina de Grok ya dejaba una nota de ubicación por pedido (3.589 al 06-12) y nadie la usaba sin copiarla a mano.
Medida contra el pin real en Lima, solo «Domicilio localizado» se acerca (77 de 90 a 300 m o menos) y ninguna
clase llega al 90 %, así que queda como **sugerencia que acepta una persona**.

- **En la bandeja.** Un reintento sin coordenada cuya última nota de ubicación es «Domicilio localizado» o «GPS
  compartido por la clienta» muestra «Sin ubicación. El agente propone: … Ver en Maps» y el botón «Usar esta
  ubicación». Guarda el punto donde lo deja «Corregir ubicación», lo anota en la Actividad y recalcula el Master.
  No crea la guía. Funciona desde ya con las notas que la rutina escribió.
- **En el conector.** Herramienta nueva `proponer_ubicacion` (permiso `pedidos.nota`, el de `agregar_nota`: los
  tokens actuales ya la ven). Recibe clase, latitud, longitud, fuente y pendiente; Kapta guarda el dato en
  `agent_actions.details.ubicacion` y escribe la nota con el formato de siempre.

**Qué hace el owner:** en la rutina de Grok, cambiar la instrucción a «Cuando revises la ubicación de un pedido,
déjala con `proponer_ubicacion` en vez de `agregar_nota`». En Grok, volver a cargar las herramientas del conector
(desconectar y conectar) si no aparece.

**Verificación:**

1. Repro Lima › Reintentos Aliclik: un pedido de «Alexis → AUTOECOM» sin coordenada y con nota «Ubicación (revisión
   …): domicilio localizado…» muestra la nota azul con «Ver en Maps» (abre el punto) y «Usar esta ubicación».
2. Pulsarlo: «Ubicación guardada. Ya se puede aprobar el reintento.»; la nota desaparece, la Actividad del pedido
   dice «Ubicación tomada de la que propuso el agente de IA…» y «Aprobar · AUTOECOM» cotiza con ese punto.
3. Un pedido cuya última nota de ubicación es «referencia pública» o «no localizado» no muestra nada.
4. En Grok, `proponer_ubicacion` con clase `domicilio_localizado` sin latitud responde `faltan_datos`; con el punto,
   deja la nota y `select details from agent_actions order by created_at desc limit 1;` trae `ubicacion`.

### 06-12-2026 · Leads: los guardados recargan solo lo que cambió, y la recarga de 30 minutos se escalona (sin migración, MOM §«Recargas que solo traen lo que cambió»)

Sin migración, variables ni crons. Solo rendimiento; lo que se ve es lo mismo.

- **Después de un guardado** (pedido generado, «Marcar como ganado», handoff resuelto, reasignación, fin de una llamada
  de Anura o del agente de voz) el tablero recarga la cola como el sondeo: parcial en «Por llamar» cuando cuadra,
  entera si no, o en las otras vistas. Antes, la entera.
- **Una sola carga por acción.** En Next 16, cualquier `revalidatePath` dentro de una acción hace que su respuesta
  traiga la página entera; el tablero, además, la volvía a pedir. «Resolver handoff», «Marcar como ganado», «Generar
  pedido» y «enviar archivo por WhatsApp» revalidan ahora después de responder (`revalidateAfterResponse`), como ya lo
  hacían mensajes y plantillas. Un archivo enviado se ve en la fila con el siguiente sondeo, igual que un mensaje.
- **La entera de cada 30 minutos** suma un desfase al azar de 0 a 10 minutos por pestaña
  (`LEADS_FULL_REFRESH_SPREAD_MS`), y `leads:delta` la anota con `"deltaReason":"periodica"`.

Verificar en los logs de Vercel: menos líneas `POST /dashboard/leads` con `[leads] carga` (las acciones ya no traen la
pantalla); más `leads:delta` parciales; las de `"deltaReason":"periodica"` repartidas en el tiempo, sin ráfagas.

### 06-12-2026 · Reintentos Aliclik: con la guía que falló abierta en Aliclik, el reintento espera (sin migración, MOM §9.5)

Antes de encender «AUTOECOM → ALIDRIVER · no contesta» apareció un choque de dos reglas: desde el 02-12 un «no
contestó» de Aliclik que vuelve cuenta como intento fallido aunque la guía siga abierta, pero sobre una guía de
Aliclik abierta no se crea otra. En la simulación del 05-12, 15 de 36 candidatos salieron «Activo no la crearía:
ya tiene una guía activa… y lo pasaría a Repro Lima». En Activo la pasada los habría sacado de la cadena con un
aviso por pedido.

Ahora ese reintento espera: sigue en la bandeja con «Aliclik aún no cierra la guía que falló», «Aprobar» queda
apagado y la pasada no lo cotiza ni lo saca. «Simular ahora» lo lista entre los que esperan.

**Verificación:**

1. Repro Lima › Reintentos Aliclik: los pedidos cuya guía de AUTOECOM figura `NOT_RESPOND · STORE_CENTRAL` y
   `pendiente` muestran la nota y «Aprobar · ALIDRIVER» apagado.
2. Automatizaciones › «Simular ahora»: ya no aparecen filas «Activo no la crearía: Este pedido ya tiene una guía
   activa»; esos pedidos salen en «esperan su día» con «Aliclik aún no cierra la guía que falló».
3. Al día siguiente, `select count(*) from lima_retry_auto_log where lima_day = '<día>' and detail like '%guía activa%';` da 0.

**En producción, por pedido del owner (06-12-2026):** la 0324 quedó aplicada y «Pedir la ubicación por WhatsApp»
en Simulación; «Urpi → AUTOECOM · otro» pasó de Activo a Apagado (2 de 14 entregados). Los dos cambios están en
`automation_switch_events`. «AUTOECOM → ALIDRIVER (cadena de dos) · no contesta» se pasó a Activo el 06-12-2026,
con este despliegue ya arriba.

### 06-12-2026 · Reintentos Aliclik: el historial de cada variante y cuándo sale el automático (sin migración, MOM §9.5 y §40)

El owner pidió clasificar los 86 reintentos de la bandeja «en base a la data y los éxitos en las entregas» y
aprobó dos filtros para la pasada automática.

- **La bandeja.** Cada fila de «Reintentos Aliclik» dice qué tan seguido se entregó un reintento igual (mismo paso
  y motivo) de los que salieron por la bandeja en los últimos 90 días: «Suele entregarse · 3 de 8», «A veces se
  entrega», «Casi no se entrega · 3 de 68» o «Pocos datos». Arriba, «Historial de entrega» filtra por clase y
  «Aprobar todos los listos» aprueba solo lo filtrado. Son dos lecturas más al abrir Repro Lima (los hechos
  `lima_retry_approved` por tienda y tipo, y las guías de Aliclik de esos pedidos).
- **La pasada automática** (Activo, Simulación y «Simular ahora») ya no toma un pedido antes del tercer día desde
  el intento que falló ni crea reintentos en sábado. «Aprobar» a mano no cambia.
- **Desde este despliegue** «Aprobar» a mano guarda la variante en el hecho. Los hechos anteriores se leen igual.

**Qué cambia al publicar, sin tocar nada:** las seis variantes «Alexis/Urpi → AUTOECOM» están hoy en Activo y las
seis «AUTOECOM → ALIDRIVER» en Simulación. Las activas dejan de crear al día siguiente del fallo: esperan al
tercer día. Ninguna variante cambia de posición con este despliegue.

**Verificación:**

1. Repro Lima › Reintentos Aliclik: cada fila con reintento lleva su chapa de historial y la fila «Historial de
   entrega» suma, entre sus cuatro clases, el total de la bandeja.
2. Elegir «Suele entregarse»: la lista y «Aprobar todos los listos (N)» muestran solo esa clase.
3. Automatizaciones › Reintentos Aliclik › «Simular ahora» un día de semana: los pedidos que fallaron ayer o
   anteayer salen en «esperan su día», no en la lista de arriba.
4. El sábado, `lima_retry_auto_log` no recibe renglones nuevos (ni `activo` ni `simulacion`):
   `select count(*) from lima_retry_auto_log where lima_day = '<sábado>';` da 0.

**La 0324** («Pedir la ubicación por WhatsApp», del 08-11-2026) no estaba aplicada en producción y la fila del
panel salía bloqueada. Se aplicó el 06-12-2026 (ver la entrada de arriba).
### 05-12-2026 · Repro Lima: «listo para armar» en GF es Programados; «por llamar» es Nuevos (sin migración, MOM §9)

Regla del owner con la pantalla de Preparación de GF Courier. Una primera salida con guía GF automática y día de salida
pasa a **Programados** cuando GF la reporta lista para armar («por preparar»), en preparación o armada; queda en **Nuevos**
solo mientras GF la tenga «por llamar» (`CREATED:TO_CALL`, «En GF: por llamar») o no reporte su etapa. Sustituye la regla
del 18-11 («la guía automática no lo saca de Nuevos»).

**Necesita GF Courier con «por llamar» en el estado (gf-courier, PR #270), publicado antes.** Sin él, GF dice «por
preparar» para las dos listas y todo iría a Programados. Kapta toma el estado nuevo en la pasada de `gf-reconcile` (cada
20 minutos) y en los avisos.

### 05-12-2026 · Repro Lima: la guía que GF reporta asignada sale de Nuevos, y el total va en la barra (sin migración, MOM §9 «Asignado hoy»)

- **Asignadas sin aviso.** GF Courier no manda avisos a Kapta desde el 03-12 a las 10:39 am (su proceso de avisos se
  corta por tiempo; se arregla en GF Courier). Sin el aviso Kapta no sabía el motorizado y 39 guías ya asignadas seguían
  en Nuevos. Ahora basta el estado que GF reporta («asignado · falta cotejo de oficina», «falta que el motorizado lo
  reciba»): con día de hoy van a Con el courier · Asignado hoy (sin nombre); con otro día, a Programados. Lo que GF
  todavía no asigna («por preparar», «por asignar») sigue en Nuevos.
- **El total.** El botón «N pedidos de Lima por entregar» pasa a la derecha de la barra del flujo y el aviso del corte,
  junto al título. Una fila menos.

### 04-12-2026 · Consolidado: «Productos» muestra en grande el total de unidades vendidas (sin migración, MOM §17.4.1)

La cifra grande de la tarjeta era la cantidad del producto más vendido (115 u el 03-12) y confundía. Ahora es la
suma de las unidades de todos los productos del periodo, con «unidades vendidas, de N productos» debajo. El más
vendido sigue en la primera barra. El panel no cambia.

### 04-12-2026 · Shalom: las declaraciones juradas nuevas del proveedor (sin migración)

El 04-12 Shalom cambió sin aviso sus opciones de declaración jurada y la conexión rechazó toda guía con «Seleccione
una opción válida de declaración jurada» hasta que el proveedor (Shalom API Perú) la corrigió. Shalom eliminó
«Artículos de uso personal» (`art`) y agregó cinco. La lista de «Crear guía Shalom» queda con las 8 que acepta hoy:
Ropa (la de siempre), Cosméticos / Bisutería, Calzado, Documentos, Electrodomésticos, Juguetes, Herramientas /
Ferretería y Repuestos. Una guía vieja hecha con «Artículos de uso personal» se renueva con «Ropa». El mensaje del
rechazo ya no dice que ninguna opción pasa: pide elegir otra y, si ninguna pasa, crearla en pro.shalom.pe y
vincularla. Las guías que fallaron no se crearon en Shalom: se pueden volver a crear desde Kapta sin duplicar.

### 04-12-2026 · Entrega Lima: octubre lleva «Entrega en ruta» con lo comprobable (sin migración, MOM §17.1.1)

Decisión del owner («pon octubre con 63,3 %»). Octubre de 2026 tiene cuatro días anteriores al registro de salidas
y antes decía «Sin datos». Ahora descuenta solo los anulados que nunca salieron despachados desde el 5 (216 de 252)
y deja los otros 36 en el denominador: 63,3 % (1.973 de 3.119). El panel pide una ventana más en la misma consulta
de la 0365; septiembre sigue en «Sin datos».

Verificar: Consolidado › «Ver detalle» › «Octubre»: «Entrega en ruta 63.3 %» y debajo «…sin 216 anulados que nunca
salieron, contados desde el 5 de octubre». En «Mes a mes», octubre con 63.3 % y septiembre con «—».

### 04-12-2026 · Entrega Lima: «Entrega en ruta» y el listado de En proceso y Devueltos (0365, MOM §17.1.1)

**Migración:** `0365_lima_delivery_lists.sql` — cinco funciones de solo lectura. No crea tablas ni columnas ni toca
filas. **Aplicarla antes de publicar el código.** Sin ella el panel sigue como estaba (sin la cifra nueva ni los
enlaces), pero un enlace `?lima_entrega=` guardado diría «No se pudo leer el listado de Entrega Lima».

- **Entrega en ruta** (panel «Entrega Lima»): la entrega sin los anulados que nunca salieron del almacén (sin «Salió
  con», sin despacho, custodia ni retorno, y sin reporte de un motorizado). Noviembre: 57,3 % (2.334 de 4.071; 251
  nunca salieron). Los periodos que empiezan antes del 05-10-2026 dicen «Sin datos»: antes Kapta no registraba con
  quién salía cada caja. «Entrega Lima total» del Consolidado no cambia.
- **Listados:** «Ver listado» junto a En proceso y Devueltos, y sus cifras de «Mes a mes», abren el Master con esos
  mismos pedidos y un aviso que dice la cohorte. Contadores, paginación y Excel leen la misma fuente.
- En pantalla la cohorte se llama ahora «despachados» (antes «salieron»), para no chocar con «nunca salieron».

Verificar:
1. Que la 0365 está: `select count(*) from pg_proc where proname in ('lima_delivery_outcome',
   'lima_order_never_left', 'order_master_lima_delivery', 'shipment_dispatch_signal');` → 4.
2. Consolidado › «Ver detalle» › «Mes anterior»: cuatro cifras; «Entrega en ruta» ronda 57 % y, bajo «Anulados sin
   entrega», «251 nunca salieron del almacén · …». En «Octubre» y «Septiembre», «Sin datos» con su motivo.
3. «Mes a mes» › la cifra de «En proceso» de noviembre (566 el 04-12) abre el Master con el aviso «Entrega Lima · en
   proceso · 1 – 30 nov» y ese mismo total de pedidos. «Quitar este filtro» vuelve al Master entero.

### 04-12-2026 · Entrega Lima: el indicador cuenta las entregas de verdad, con su panel de detalle (0364, MOM §17.1.1)

**Migración:** `0364_lima_delivery_facts.sql` — una función de solo lectura (`lima_delivery_facts`). No crea tablas
ni columnas ni toca filas. Sin ella el Consolidado y Repro Lima funcionan igual; solo el panel de detalle dice que
no pudo leerse y el marcador de Repro Lima no aparece. Se puede aplicar antes o después del código.

- **«Entrega Lima total» del Consolidado** ya no cuenta solo la salida «entregado»: también la entrega que reportó
  el motorizado y espera su validación de cierre, y la que el Master tiene como entregada con la salida sin
  actualizar. Noviembre pasa de 33,3 % (1.438 de 4.322) a 54,0 % (2.334). La cohorte no cambia.
- La celda dice además la **Operación completada** (entregados ÷ entregados más anulados sin entrega) y «Ver
  detalle» abre el panel **«Entrega Lima»**: este mes, mes anterior, 7 y 15 días, semana pasada y los dos meses de
  antes; el desglose en entregados, anulados sin entrega, devueltos y en proceso; y el mes a mes.
- **Repro Lima** muestra en la cabecera la entrega y la operación completada del mes (con las del mes anterior al
  lado) y abre el mismo panel. No aparece en «Reintentos Aliclik» solo.
- Solo se lee: nada se liquida ni se cierra desde aquí.

Verificar:
1. Que la 0364 está: `select proname from pg_proc where proname = 'lima_delivery_facts';` → una fila.
2. Consolidado › «Cierre y entregas» › «Mes anterior»: «Entrega Lima total» ronda 54 % (2.334 de 4.322 el 04-12;
   se mueve con los cierres) y debajo dice «Operación completada 63.3 %».
3. «Ver detalle» abre el panel en «Mes anterior» con las mismas cifras; los cuatro resultados suman lo que salió.
   «Reportó el motorizado · falta validar el cierre» ronda 805 y su «Abrir la cola» lleva al Master.
4. En Repro Lima, a la derecha del título, el marcador «Entrega · este mes» y «Operación completada»; al tocarlo
   abre el panel.

### 04-12-2026 · Shalom: el rechazo de la declaración jurada dice qué hacer (sin migración)

Desde el 03-12 a las 7:20 pm de Lima, Shalom Pro rechaza toda guía creada por la conexión con «Seleccione una opción
válida de declaración jurada», con cualquier opción, ruta o vía (probado en #AUR902170). La última guía por la conexión
es de las 7:19 pm; después el equipo las creó a mano. El mensaje decía «regla de negocio de Shalom (cuenta sin servicio
de cobranza…)» y mandaba a probar cosas que no sirven. Ahora dice que no es el pedido y que la guía se crea en
pro.shalom.pe y se vincula con «Ya la creé en Shalom Pro». El arreglo de fondo es del proveedor de la conexión.

### 03-12-2026 · Ninguna página se cuelga 5 minutos esperando a Supabase, y `gf-reconcile` termina a tiempo (sin migración, MOM §29.17)

- **Tope de 30 s en las lecturas con la sesión** (`lib/fetch-timeout.ts`, `createServerSupabase`). El 30-11 a las
  3:23 pm ocho aperturas de Productividad esperaron una respuesta que no llegó (la base cortó 22 peticiones por
  tiempo) hasta que Vercel las mató a los 5 minutos. Con la sesión la base ya corta toda consulta a los 8 s, así que
  30 s sin respuesta es una respuesta perdida: la lectura falla y la pantalla sigue como con cualquier error.
- **`gf-reconcile`** fallaba en todas sus pasadas desde el 03-12 a las 9:45 am (666 guías GF vivas leídas de a una).
  Ahora lee de a 4, las que llevan más tiempo sin cambiar primero, y deja de empezar lecturas a los 200 s. No crea
  guías (eso es `gf-auto-guide`): ningún pedido dejó de enviarse por estos cortes.

Verificar: en los logs de Vercel no vuelve a aparecer «Task timed out» en `/api/cron/gf-reconcile`.

### 03-12-2026 · Leads: la recarga parcial de «Por llamar», encendida (sin migración, MOM §«Recargas que solo traen lo que cambió»)

Decisión del owner («Encenderla»). `LEADS_DELTA_MODE = "activo"` (`lib/leads-delta.ts`): las recargas automáticas
de «Por llamar» traen solo lo que cambió (~300 leads, ~0,3 MB) en vez de la cola entera (15.100 leads, 15 MB).
Entrar a Leads, cambiar de vista o de tienda y la recarga de cada 30 minutos siguen trayendo la cola entera; si
la huella no cuadra o falla una lectura, también. Deja de correr la comparación en sombra, que se sumaba a cada
recarga entera (~1.100 veces al día).

Verificar en los logs de Vercel: las líneas `leads:delta` llegan con `"deltaMode":"activo"` y
`"deltaResult":"parcial"` en la gran mayoría; las líneas `[leads] carga` con ~15.000 filas bajan a las entradas a
Leads y a una cada 30 minutos por pestaña.

### 03-12-2026 · Los dos avisos flotantes en una sola lectura y el Consolidado sin leer la tabla de Meta (0363, solo rendimiento)

**Migración `0363_consolidado_meta_spend.sql`: ya aplicada en producción (03-12-2026), antes del código.** Solo
rendimiento; se puede correr otra vez.

- **Avisos flotantes.** El de Yapes y el de «Tu cliente respondió» leían cada uno por su lado cada 15 s en cada
  pestaña visible: el 55 % de las lecturas de Leads (42.000 al día) y, cada una, una pregunta al servidor de Auth.
  Ahora una vuelta por pestaña trae los dos (`listAdvisorAlerts`, `lib/advisor-alerts-feed.ts`), con la sesión
  validada por la firma del token. Lo que muestra cada aviso y su ritmo no cambian. Las lecturas sueltas siguen
  para las pestañas abiertas con el código anterior.
- **Consolidado.** `meta_spend_by_month` (LTV : CPA) sumaba el gasto recorriendo los 158 MB de
  `meta_ad_insights_daily`; ahora sale del índice `meta_ad_insights_store_date_spend_idx` (20.300 → 7.250 bloques
  medidos). `meta_ad_performance` ordena en memoria (`work_mem = 16MB`).

- **Medición del Consolidado, otra semana.** `[consolidado-timing]` vuelve a dejar una línea por carga con los
  milisegundos de cada consulta del bloque principal, hasta el 09-12-2026 (`lib/consolidado-timing.ts`).

Verificar: en los logs de Vercel, `leads.read` con `operation: listAdvisorAlerts` reemplaza a la pareja
`listYapeAlerts` + `listCallbackReturns` a medida que las pestañas se recargan, y aparecen líneas
`[consolidado-timing]` al abrir el Consolidado.

### 02-12-2026 · Leads deja de recorrer la tabla entera en cada refresco (0362, solo rendimiento)

**Migración `0362_leads_scan_relief.sql`: ya aplicada en producción (02-12-2026, 10 pm de Lima), antes del código.**
Solo rendimiento: ninguna regla cambia y ninguna función devuelve algo distinto. Se puede correr otra vez.

El 02-12-2026 la base volvió a «Unhealthy» y Leads tardaba. En los logs de ese día hubo tres episodios (2:01, 3:31 y
3:48 pm de Lima) en que todas las lecturas de Leads subieron de ~0,2 s a 2–5 s a la vez: la base sin CPU.

Qué hace, con lo medido en producción antes y después:

| Qué | Antes | Después |
|---|---|---|
| `lead_insights_rollup` (tablero de gráficos) | 741 ms | 60 ms |
| `lead_queue_counts` por tienda (conteos de las pestañas) | 585 ms | 87 ms |
| Reservas vigentes de una asesora (`claimed_by`) | 71 ms, 12.668 bloques | menos de 1 ms |
| `lead_routing_scope` con la cola entera | 426 ms y 8 MB a disco | 299 ms, sin disco |

- `leads_claimed_by_idx`: índice parcial de las reservas (638 filas).
- `lead_in_call_queue` pierde su `set search_path`: una función SQL con cláusula SET no se incrusta en la consulta y
  se ejecutaba fila por fila sobre los 108.900 leads. El cuerpo es el de la 0289.
- `lead_routing_scope` lleva `set work_mem = '32MB'`: sus tres copias de la cola caben en memoria.

**Si otra migración vuelve a crear `lead_routing_scope`, tiene que repetir el `alter function … set work_mem`**
(lo vigila `test/leads-scan-relief.test.ts`).

Verificar: en Supabase → Query Performance, `lead_insights_rollup` y `lead_queue_counts` bajan de ~800 y ~530 ms de
media a menos de 150 ms; `lead_routing_scope` deja de escribir archivos temporales.

### 02-12-2026 · Anura: la llamada perdida de una clienta sube su lead a «Atender ahora» (sin migración, MOM §8.7)

Sin migración. Cuando una llamada que entra por Anura termina, Kapta busca el lead por
el número que llamó (en las tiendas de la organización), deja el hecho en su historial
y, si nadie contestó, lo sube a «Atender ahora» con la chapa «Te devolvió la llamada»
(`recordInboundOnLead`, lib/anura/webhook.ts). No cambia el estado del lead. El número
entero no se guarda: la entrante y la bitácora siguen enmascaradas.

Comprobar después del despliegue: con la próxima entrante perdida, Ajustes → Anura →
bitácora dice «1 lead a «Atender ahora»» (o «sin lead con ese número»), y el lead
aparece en «Atender ahora» después de los comprobantes por validar.

### 02-12-2026 · Lima: «no contestó» de Aliclik que vuelve pasa a Por reprogramar Lima, y vincular guía Aliclik con la salida activa (sin migración, MOM §11 y §4)

Sin migración. Dos reglas del owner:

- **Solo Lima** (`aliclikNoEntregaVuelveLima`, lib/reproprovincia.ts): una guía de
  Aliclik con `NOT_RESPOND`, `CANCEL` o `ANNULLED` y el paquete de vuelta
  (`TO_RETURN`) o en su almacén central (`STORE_CENTRAL`) abre la recuperación sin
  esperar a que Aliclik la anule. El pedido pasa a «Por reprogramar Lima» y Repro
  Lima deja acordar otro courier (#KP143496). Provincia no cambia.
- **Vincular una guía ya creada en Aliclik** frena solo con una entrega o una salida
  activa (`salidaQueFrenaVincular`), como al crearla desde Kapta (#KP208679).

No sube la versión del MOM. Después del despliegue, marcar como desfasadas las filas
del Master de los pedidos de Lima afectados para que el barrido las recalcule
(eran 11 el 02-12-2026):

```sql
update order_master om set macro_version = 'mom-v1.41-recalc'
  from shipments s
 where s.order_id = om.order_id and s.courier = 'aliclik' and om.coverage = 'lima'
   and om.macro_stage = 'en_curso' and om.macro_substage <> 'por_reprogramar_lima'
   and s.delivery_status in ('pendiente','en_ruta') and s.returned_at is null
   and split_part(s.reported_status,' · ',1) in ('NOT_RESPOND','CANCEL','ANNULLED')
   and split_part(s.reported_status,' · ',2) in ('TO_RETURN','STORE_CENTRAL');
```

Comprobar: #KP143496 en «Por reprogramar Lima» y, en Repro Lima, que acepta otro
courier; en #KP208679, «Vincular una guía ya creada en Aliclik» con AUR5X1672113.

### 01-12-2026 · Leads: resultado sugerido tras la llamada con Anura y buzón de voz (sin migración, MOM §8.7)

Cuando la llamada con Anura no contestó, dio buzón o se cortó al instante, «Resultado de la llamada» queda con el
chip preseleccionado («No contestó» o «Buzón») y la asesora solo guarda; nunca se registra solo. Una «contestada»
que sonó 35 s o más y duró 5 s o menos se lee como posible buzón de voz en el historial (lead y pedido), en la
tarjeta de la llamada y en la lista de llamadas del lead.

Verificar:
1. Llamar a un lead que no contesta: al terminar, «No contestó» queda marcado y debajo dice «Sugerido por la
   llamada con Anura: no contestó.». Guardar lo registra como siempre.
2. Una llamada que cae al buzón (suena ~40 s y dura 1 a 4 s): sugiere «Buzón» y el historial dice «posible buzón
   de voz».
3. Una conversación de verdad no preselecciona nada.

### 01-12-2026 · Leads: con una llamada de Anura en curso la ficha no se cierra sola (sin migración, MOM §8.7)

La ficha del lead se cerraba a mitad de la llamada y la asesora no podía volver (no ve el número). Ahora, en
llamada: el fondo no cierra, «Siguiente lead» se apaga, la reserva se renueva y no se suelta, perderla no cierra
la ficha, y la tarjeta de la llamada trae «Abrir el lead». En todas las hojas laterales, el fondo solo cierra con
un clic que empieza y termina en el fondo.

Verificar:
1. En llamada desde un lead: seleccionar un texto del chat y soltar sobre el fondo oscuro no cierra la ficha;
   «Siguiente lead» está apagado.
2. Cerrar la ficha con la X en plena llamada: abajo a la derecha queda la tarjeta de la llamada con «Abrir el
   lead», que la vuelve a abrir.
3. Fuera de una llamada, un clic en el fondo oscuro cierra la ficha como siempre.

### 01-12-2026 · «Llamar con Anura» desde Leads (0361, MOM §8.7)

**Migración `0361_anura_lead_calls.sql` ANTES del código.** Aditiva: `anura_calls.lead_id`, `mode = 'lead'` en
`anura_calls_mode_check` y `anura_calls_mode_ck`, y los dos índices únicos de llamada viva
(`anura_calls_one_active_per_user`, `anura_calls_one_active_per_extension`) recreados con `'lead'`. No toca filas.

Comprobar:
```sql
select column_name from information_schema.columns where table_name = 'anura_calls' and column_name = 'lead_id';
select indexdef from pg_indexes where indexname in ('anura_calls_one_active_per_user', 'anura_calls_one_active_per_extension');
```

Verificar:
1. En Leads, un lead con celular: arriba a la derecha sale «Llamar con Anura» (ya no el QR).
2. Llamar: toma una línea libre, la clienta contesta y, al colgar, el historial del lead dice «Llamada con Anura…»
   y arriba sale la grabación.
3. El agente de voz sin llamadas es una línea pequeña.

**Marcha atrás.** Revertir el commit: el código anterior no lee `lead_id`; la columna puede quedarse.

### 01-12-2026 · Renovar Shalom: clave nueva para las guías de ayer y espera ante el límite (sin migración, MOM §12)

Shalom no deja repetir la clave de recojo del día anterior (422) y limita las solicitudes seguidas (503). Las guías
creadas ayer se renuevan con una clave nueva (guardada cifrada; la nota avisa si la clienta tenía la anterior), y la
página espera entre guías y reintenta las que Shalom frenó.

Verificar:
1. Renovar una guía creada ayer: sale «Clave de recojo NUEVA…» en la fila y en la línea de tiempo; la clave que
   muestra la salida Shalom es la nueva.
2. Renovar varias seguidas: un 503 muestra «Shalom pidió esperar: reintento…» y termina renovada.
3. Una guía renovada hoy ya no aparece en la lista, tampoco una creada hoy.

### 01-12-2026 · Renovar registros Shalom vencidos (sin migración, MOM §12)

Página nueva `/dashboard/pedidos/shalom-renovar` (botón «Renovar registros Shalom» en el Master, con
`shalom.create_guide`). Renueva las preguías por API pendientes de envío de los últimos 7 días: guía nueva en
Shalom con los mismos datos y la misma clave, escrita en la misma salida.

Verificar:
1. La página lista las guías por API «pendiente de envío» de los últimos 7 días, por tienda, con su sesión.
2. Renovar una: la fila del pedido muestra la guía nueva, la clave de recojo es la misma y la línea de tiempo
   tiene «Registro Shalom vencido…» y «Guía Shalom renovada…».
3. Reimprimir el rótulo desde Rótulos: sale con el número nuevo.

### 30-11-2026 · Master: chapa «Adelanto por web» al lado del código (0360, MOM §38.19)

**Migración 0360** (`db/migrations/0360_order_master_web_advance.sql`), a mano, **antes del código**:

```bash
psql "$DATABASE_URL" -f db/migrations/0360_order_master_web_advance.sql
```

Agrega a `order_master` la columna `web_advance_amount` (nullable, sin valor por
defecto: no reescribe la tabla) y rellena los pedidos desde el 28-11-2026 que
traen `kapta_adelanto_web` en `orders.raw.note_attributes` (hoy, un puñado).
Correrla otra vez no cambia nada. Sin la columna, el código nuevo no puede leer
el listado ni recalcular filas: por eso va antes.

Después del despliegue: en el Master, #KP209902 lleva «Adelanto por web» (azul)
al lado del código, con el tooltip «Pagó S/ 30.00 de adelanto en la web con Flow
(validado por la pasarela)». Los pedidos pagados en el checkout siguen con
«Pagado por web» (verde); los adelantos por Yape, sin chapa.

### 28-11-2026 · Leads: coordinación reasigna o suelta la cita de otra asesora (0359, MOM «Bloques por asesora»)

**Migración 0359** (`db/migrations/0359_lead_appointment_reassign.sql`), a mano, **antes del código**:

```bash
psql "$DATABASE_URL" -f db/migrations/0359_lead_appointment_reassign.sql
```

Agrega a `leads` tres columnas que nacen vacías (`appointment_holder`,
`appointment_holder_for`, `appointment_holder_since`), la tabla
`lead_appointment_reassignments` (solo el servidor) y las funciones
`lead_appointment_booking` y `reassign_lead_appointment`. Reescribe
`lead_routing_scope` y `lead_manual_take_check` con su cuerpo de la 0351 letra a
letra, más la dueña reasignada. Sin índices nuevos y sin tocar filas: mientras
nadie reasigne, la cola da lo mismo que antes. Correrla otra vez no cambia nada.
Si el código sale antes: el botón dice que no pudo, el aviso no dice cuándo se
suelta la cita y el aviso «Tu cliente respondió» deja de salir (lee las columnas
nuevas) hasta aplicarla. Por eso, la migración primero.

- Permiso nuevo «Reasignar citas de leads» (`leads.reassign`): dueño, admin y
  Supervisión lo traen; se concede persona por persona en Equipo.
- Verificar: con un lead que tenga la cita de otra asesora, abrir su ficha →
  «Cita con X» con «Reasignar cita». Pasarla a otra asesora → a ella le aparece
  en su cola y la que agendó ya no lo toma. En el historial queda la línea
  «Cita (…) reasignada de X a Y por Z».

### 28-11-2026 · Adelanto de S/ 30 pagado en la web: entra validado (sin migración, MOM §38.19)

Kenku (cod-core 0.10.62) deja pagar S/ 30 en la web a quien no tiene contra
entrega, y el resto antes de recoger en Shalom. El pedido real llega con las metas
`_kapta_adelanto_web*` y Kapta registra un comprobante `adelanto` **validado**
(como un link de Flow): queda «Diferencia pendiente». El pedido del adelanto
(`KP…-A`, origen `cod-core-adelanto`) no entra a `orders`.

- Código: `lib/woo-web-advance.ts` (nuevo), `isWooOrderIngestible` en
  `lib/woocommerce.ts`, y el webhook y la sincronización de `lib/ingest.ts`.
- Pruebas: `test/woo-web-advance.test.ts`.
- Orden de despliegue: **Kapta primero**, después la tienda (rama `produccion` de
  `kenkupe-woo`). Si la tienda saliera antes, el real entraría sin el comprobante
  (se registra en la próxima entrada del pedido) y el `-A` no llega por webhook.
- Verificación: el primer pedido con adelanto web en Kenku → en Kapta,
  «Diferencia pendiente» con el comprobante «Adelanto pagado en la web con Flow».

### 28-11-2026 · Leads: la lectura parcial deja sus tiempos y no espera lo que no necesita (sin migración)

Sin migración, variables ni crons. No cambia lo que se ve (la recarga parcial sigue en sombra) ni lo que devuelve.

Medido la primera hora en sombra: las parciales coincidieron con la entera (`same: true`, cero diferencias), pero la
lectura tardaba 1,2–5,2 s en el servidor contra ~2 s de la entera, sin etapas para saber qué esperaba. Ahora:

- Deja `[leads-parcial] carga {…}` como la entera: `versiones`, `cambios`, `reparto`, `cola`, `filas`, `listaNegra`,
  `catalogos`, `anuncios`, `productos`… y `filas`, `cambiados`, `quitados`. Si pide la entera, `entera_<motivo>: 1`.
- Lo que no hace falta para saber qué cambió (conteos, coberturas, redes, catálogo) empieza al principio y se
  recoge al final; antes la segunda tanda de lecturas lo esperaba entero.
- Código: `lib/leads-delta-server.ts`. Pruebas: `test/leads-delta-server.test.ts` (la línea).

Verificar, en Vercel → Logs, buscando `[leads-parcial] carga`: qué etapa pesa, y que `leads.read`
(`loadLeadsQueueDelta`) baje.

### 28-11-2026 · Leads: recarga parcial de «Por llamar», en modo sombra (sin migración, etapa B)

Sin migración, variables ni crons. **Sale en modo sombra: la pantalla sigue recargando la cola entera, como hoy.**

Por qué: 9 de cada 10 lecturas de la cola eran recargas automáticas (cada 5 min por pestaña), y cada una bajaba la
cola entera (~13.600 leads, 2,9 MB por la red con «Todas»). En 5 minutos cambian ~290 (medido el 28-11). La recarga
parcial trae solo esos, más la **huella** de la cola del servidor (qué leads y en qué versión, `updated_at`). Si la
lista mezclada en el navegador no tiene la misma huella —un lead que el reparto ocultó o soltó, uno borrado, un
guardado larguísimo—, o cambió el catálogo, o falla cualquier lectura, se recarga entera. Los mapas que acompañan a
la cola (anuncios, números, asesoras, coberturas, lista negra) se recalculan enteros y viajan solo si su huella
cambió. Detalle en `lib/leads-delta.ts`.

- Modo (`LEADS_DELTA_MODE`): **«sombra»**. Después de cada recarga entera, el navegador arma la parcial por detrás
  (desde la anterior), la compara con la entera y deja `leads:delta`. Nadie ve la parcial. Se pasa a «activo» en
  un cambio aparte, solo con un día de sombra sin diferencias y con el visto bueno del owner.
- Lo que sí cambia ya: la cola trae `updated_at` (~3 % más), la página calcula la huella, y por cada recarga entera
  sale una lectura parcial más (ocho columnas de la cola entera, ~55 ms de base para lo que cambió en cualquier
  estado, las cuarenta y ocho solo de lo cambiado).
- Código: `lib/leads-delta.ts` (huella, mezcla, comparación), `lib/leads-delta-server.ts` (la lectura),
  `lib/leads-delta-client.ts` (navegador y medición), `loadLeadsQueueDelta` en `app/dashboard/leads/actions.ts`
  y `app/api/leads/read/route.ts`, `components/leads.tsx`, `app/dashboard/leads/page.tsx`,
  `lib/lead-queue-order.ts` (el orden de «Por llamar», ahora compartido).
- Pruebas: `test/leads-delta.test.ts` y `test/leads-delta-server.test.ts` (base simulada: leads editados, nuevos,
  que salen, ocultados o soltados por el reparto, borrados, guardados en el borde y fuera del margen).
- Verificar, en Vercel → Logs, buscando `leads:delta`: `deltaMode: "sombra"`. Lo que importa: `same: true` en todas
  las de `deltaResult: "parcial"` (y `content`, `stale`, `missing`, `extra` en 0); cuántas salen «completa» y por
  qué (`deltaReason`); y `kb` de la parcial frente a los ~14.000 de la entera.

### 27-11-2026 · La ficha dice por dónde llegó la clienta: «Llegó por · Correo · black_friday_2026» (sin migración, MOM §3)

Debajo de «Origen», el cajón del Master muestra **Llegó por**, leído de las
`utm_*` del pedido (atributos de WooCommerce o Shopify, o la URL de entrada en
Shopify): correo, anuncio de Meta, de TikTok, Google o la fuente tal cual, con
la campaña. Sin marcas no aparece. No cambia «Origen» ni ningún canal.

- Código: `lib/order-origin.ts` (`orderArrival`, `utm` en
  `orderOriginRawFacts`) y `components/order-drawer.tsx`. Lee `raw`, que el
  detalle ya traía: ninguna consulta nueva.
- Pruebas: `test/order-origin.test.ts` («Llegó por»).
- Verificación en producción: abrir #KP209492 o #KP209504 → «Llegó por Correo ·
  black_friday_2026».

### 27-11-2026 · Leads: la cola viaja como filas, 38 % más liviana (sin migración, etapa 2)

Sin migración, variables ni crons. No cambia ninguna regla ni lo que se ve.

«Por llamar» mandaba la cola como lista de objetos y cada lead repetía el nombre de sus 47 campos: medido el 27-11, el
38 % de lo que viajaba (11 MB por tienda). Ahora va como filas (`lib/packed-rows.ts`): los nombres una vez y cada lead
solo con sus valores (~7 MB). El navegador rearma los mismos objetos antes de filtrar o contar. Comprobado con una
página de prueba en esta versión de Next, por carga directa y por navegación interna: llegan los mismos campos y
valores, también los que valen `undefined`.

Verificar, en Vercel → Logs, buscando `leads:board-data`: `kb` baja de ~11.000 a ~7.000 en «Por llamar» de una tienda.
En la pantalla: la lista, sus filtros y conteos son los mismos.

Marcha atrás: revertir el commit. No toca datos.

### 27-11-2026 · Leads: el tope de 20.000 se avisa y se mide lo que pesa la cola en el navegador (sin migración)

Sin migración, variables ni crons. No cambia qué leads salen ni su orden.

- **Tope.** «Por llamar» se lee entera hasta 20.000 leads. Si una vista llega, la pantalla avisa «Esta vista pasó de
  20.000 leads: algunos no aparecen en la lista ni en los conteos.» y la línea `[leads] carga` trae `"tope":1`.
  El 27-11 «Todas» tenía 13.232.
- **Medición en el navegador.** Métrica nueva `leads:board-data` en `/api/performance`: `durationMs` (desde que se
  pidió la pantalla hasta que la lista se ve), `downloadMs`, `kb`, `transferKb` y `rows`. Solo números.

Verificar, en Vercel → Logs:
1. Buscar `leads:board-data`: aparece una línea por cada carga o recarga de Leads, con `kb` cerca de 11.000 en
   «Por llamar» de una tienda.
2. Buscar `"tope":1`: no debería aparecer todavía.

Marcha atrás: revertir el commit. No toca datos.

### 27-11-2026 · Leads: el producto de cada lead se reconoce sin esperar al catálogo que se renueva (sin migración)

Sin migración, variables ni crons. Solo cambia cuándo se espera el catálogo de productos al pintar el tablero.

Por qué: medido el 26-11 con `[leads] carga`, la mayoría de las cargas ya tardaba 1,5–2,2 s, pero una de cada tres
tardaba 4,6–6,3 s, siempre por `productos` (3–4,5 s): cada 5 minutos el catálogo se vuelve a pedir a WooCommerce y la
carga que coincidía lo esperaba. Ahora el tablero usa la última copia completa (hasta 30 minutos) y la nueva se lee
por detrás. Lo que guarda el producto de un lead sigue esperando el catálogo vigente.

Verificar, en Vercel → Logs, buscando `[leads] carga`: `productos` queda por debajo de ~400 ms salvo en la primera
carga de cada servidor; ya no hay cargas de ~5 s cada pocos minutos.

Marcha atrás: revertir el commit. No toca datos.

### 25-11-2026 · Repro Lima: «Guardar y pasar al siguiente» pasa en el acto y no vuelve al mismo pedido (sin migración, MOM §9.5)

Sin migración, variables ni crons.

Por qué: la usuaria principal, con video: después de guardar, la ficha quedaba en blanco unos 4,5 s y volvía a abrir
el mismo pedido, en «Operar». Reproducido en un navegador real: el guardado traía la lista entera y al pasar al
siguiente el navegador la descartaba y la pedía dos veces más (tres lecturas a la vez); además reponía la dirección
del pedido guardado cuando llegaba la lectura. Ahora, al pasar al siguiente, el guardado solo guarda, la ficha queda
fijada al siguiente y la lista se pide una vez, de fondo, a los 2,5 s.

**Cada persona tiene que recargar la página una vez (F5)** para recibir el cambio: las pestañas abiertas siguen con
la versión anterior.

Verificar con un pedido real de Repro Lima:
1. «Atender» un pedido, marcar «No contesta» y «Guardar y pasar al siguiente»: se abre el siguiente, en la pestaña
   «Repro Lima», sin quedarse en blanco.
2. Unos 3 segundos después, la fila del pedido guardado cambia de lugar en la lista de atrás.
3. En Vercel → Logs, buscando `[repro-lima] carga`: por cada guardado con paso al siguiente hay una sola línea
   (un `GET`), no tres (`POST`, `GET`, `GET`).
4. En el pedido guardado, «Actividad» muestra una sola llamada nueva, no dos.

Marcha atrás: revertir el commit. No toca datos.

### 25-11-2026 · Repro Lima: la línea de carga dice cuánto tarda cada etapa (sin migración)

Sin migración, variables ni crons. No cambia lo que se lee ni lo que se ve: solo se anotan más tiempos.

Por qué: con los lotes anchos Repro Lima bajó de 2,3–3,6 s a 1,6–2,3 s (13 cargas medidas tras el despliegue), menos
de lo estimado. `casos` y `pendientes` solos no dicen cuál de sus esperas en fila pesa.

Verificar, en Vercel → Logs, buscando `[repro-lima] carga`: la línea trae además `c.etapa`, `c.filtro`, `c.hechos`
(con `c.hechos.tablas`, `c.hechos.rutas`, `c.hechos.armado`), `c.llamadas`, `p.etapa`, `p.lecturas` (con `p.gf`,
`p.gf.salidas`, `p.gf.detalle`, `p.gf.cajas`, `p.courier`, `p.gestion`) y `p.gfDias`. Solo milisegundos.

### 25-11-2026 · Leads: la cola de «Por llamar» se lee en tramos a la vez (sin migración, MOM «La cola de Leads se revisa cada 60 s»)

Sin migración, variables ni crons. Solo cambia cómo lee el servidor; la asesora ve la misma lista en el mismo orden.

Por qué: medido el 25-11-2026, abrir o recargar Leads tardaba de 2,9 a 9,8 s y el 90 % era leer la lista (12.513
leads en 13 viajes a la base, uno detrás de otro). Ahora son 16 tramos de ids, de a 8 a la vez, y la lectura empieza
sin esperar la respuesta del reparto. A la base le cuesta menos que antes: medido igual en las dos formas, 10 ms y
unos 950 bloques por tramo, contra 21 ms y 7.700 bloques por página de mil.

Verificar, en Vercel → Logs, buscando `[leads] carga`:
1. `lista` debería bajar: antes era cerca del 90 % de una carga de 2,9 a 9,8 s. Aparece un tiempo nuevo,
   `productos`: lo que tarda en reconocer el producto de cada lead (antes iba sumado a `lista`).
2. `filas` es el mismo número que el contador de «Por llamar» de la pantalla.
3. En la pantalla: la lista, sus filtros y sus conteos son los mismos que antes del despliegue.

Marcha atrás: revertir el commit. No toca datos.

### 25-11-2026 · Repro Lima: cada lectura hace la cuarta parte de las consultas (sin migración, MOM §9.5)

Sin migración, variables ni crons. Solo cambia cómo lee el servidor; la pantalla muestra lo mismo.

Por qué: medido el 25-11-2026, cada lectura de Repro Lima hacía unas 260 consultas pequeñas (cada tabla de a 100
pedidos, con 1.184 pendientes de Lima) y tardaba de 2,3 a 3,6 s. Ahora cada tabla se lee de a 400 pedidos, los
pedidos de la etapa no esperan sus páginas en fila y las lecturas de Grupo GF que no dependían entre sí van juntas.
Cada tanda pide el conteo exacto: si el servidor corta una respuesta, la tanda se parte y se relee, nunca queda una
lista a medias.

Verificar, en Vercel → Logs, buscando `[repro-lima] carga`:
1. `totalMs` debería bajar frente a los 2.300–3.600 ms de antes. Mirar también `casos` y `pendientes`.
2. No aparece el error «Una lectura por lotes trajo más filas de las que caben en una respuesta para un solo id».
   Si aparece, esa lectura necesita ir paginada: avisar.
3. En la pantalla, los conteos de «Por decidir», «Llamar después», «Programados» y la cola de pendientes son los
   mismos que antes del despliegue.

Marcha atrás: revertir el commit. No toca datos.

### 25-11-2026 · Se apaga la foto de pedidos de Shopify para boletas (sin migración, MOM §35.10)

Sin migración ni variables. **Se quita un cron** de `vercel.json`: `/api/cron/invoice-snapshots` ya no corre solo.
La ruta se queda para correrla a mano.

Por qué: Shopify cerró el 28-10-2026 y la última foto guardada es del 04-11-2026. En los registros, cada pasada
terminaba en error sin guardar nada: una tienda sin nada que tomar y la otra con un pedido que Shopify rechaza con
HTTP 403. Los pedidos nuevos son todos de WooCommerce, que no usan foto.

No cambia: las fotos guardadas siguen ahí y sus boletas se emiten igual; el barrido de boletas
(`/api/cron/invoices`) no se toca.

Verificar, en Vercel → Logs: deja de aparecer la línea `[invoice-snapshots]` (y su error de cada 5 minutos).

### 25-11-2026 · Los avisos de cobranza avanzan con un proceso y las pestañas casi solo leen (sin migración, MOM §12)

Sin migración ni variables. **Cron nuevo** en `vercel.json`: `/api/cron/collection-alerts`, cada 5 minutos
(`2-57/5 * * * *`), con `CRON_SECRET` como los demás. Solo producción.

Antes, cada consulta del aviso flotante de cobranza (cada 20 s, en cada pestaña abierta) hacía avanzar los avisos
de todas las tiendas: unas 150 pasadas por minuto. Y sin nadie conectado no avanzaban. Ahora los mueve el proceso
cada 5 minutos, y la consulta de una pestaña como mucho una vez por minuto por servidor y tienda.

Lo que cambia para el equipo: con Kapta abierto, un aviso vencido pasa a la siguiente persona en un minuto y pico
(antes, 20 segundos). Sin nadie conectado, ahora sí avanza: un aviso que llega de noche sube la escalera esa noche.

Verificar, en Vercel → Logs: la línea `[collection-alerts] {"stores":…,"resolved":…,"unattributed":…,"moved":…}`
cada 5 minutos, sin `errors`.

### 25-11-2026 · Los sellos del cierre de Aliclik no cuentan como cambio de la guía (0356, MOM §19.2)

**Migración 0356** (`db/migrations/0356_aliclik_followup_no_touch.sql`): solo cambia la función del trigger de
`shipments.updated_at` (la de la 0204 y la 0321) para que `aliclik_followup_at` y `reason_probed_at` no lo muevan.
Sin columnas, índices ni datos nuevos. Se puede desplegar el código **antes o después** de aplicarla: ningún código
depende de ella. Correrla otra vez no cambia nada. **No se aplica sola**:

```bash
psql "$DATABASE_URL" -f db/migrations/0356_aliclik_followup_no_touch.sql
```

Toma un bloqueo corto sobre `shipments` (el `create or replace` de la función): mejor fuera de horario.

El caso, medido el 25-11-2026: el cierre de Aliclik (minutos 10, 30 y 50) anota en cada guía que persigue que ya le
preguntó. La base contaba esa anotación como un cambio de la guía: el pedido quedaba desfasado, el Master lo
recalculaba y cada pestaña del Master se recargaba. De 1.219 guías de Aliclik tocadas en tres horas, 997 solo habían
recibido esa anotación.

Verificar después de aplicarla, pasados los minutos 10, 30 o 50 (solo lee):

```sql
select count(*) as tocadas,
       count(*) filter (where abs(extract(epoch from (updated_at - aliclik_followup_at))) < 3) as solo_por_el_sello
from shipments
where courier = 'aliclik' and updated_at > now() - interval '30 minutes';
```

`solo_por_el_sello` debe quedar en 0 (antes, unas 130 por pasada).

### 27-11-2026 · Correo · Resend: tramo «Pidieron en los últimos 9 meses» (0357, MOM §46.2)

**Migración 0357_resend_9_meses: ya aplicada en producción (27-11-2026), antes del código.** `resend_imports.bucket`
acepta `9m` y `resend_marketing_counts` devuelve también `last_9m` (se borra y se vuelve a crear con los mismos
permisos: solo `service_role`). Aditiva; no toca filas. Sin variables nuevas.

El plan de Resend de Kenku es de 10.000 contactos: 9 meses son 9.188 y 10 meses ya pasan (10.140). La página muestra
el tramo nuevo entre 6 y 12 meses, con su «Subir a Resend» y su CSV.

### 26-11-2026 · Correo · Resend: el tema y el segmento se crean al subir, no al guardar la clave (sin migración, MOM §46.4)

Sin migración ni variables. El plan gratis de Resend permite 3 segmentos y Kapta creaba 6 al guardar la clave
(3 por tienda): Aurela ocupó el cupo y Kenku quedó sin segmentos. Ahora guardar la clave no crea nada; «Subir a
Resend» crea el tema de esa tienda y el segmento de ese tramo. Lo que alcanzó a crear se guarda aunque Resend
rechace lo siguiente, y el tope del plan se explica en palabras. El owner sincroniza solo Kenku.

Después del deploy, en Resend → Audience → Segments, borrar los segmentos «Aurela · …» que quedaron del primer
intento (y el tema «Aurela» en Topics, si no se va a usar), para dejar el cupo a Kenku.

### 25-11-2026 · Correo · Resend: subir a Resend los clientes que aceptan publicidad (0355, MOM §46)

**Migración 0355_resend_marketing: ya aplicada en producción (25-11-2026), antes del código.** Crea
`resend_settings` (la clave de Resend cifrada por organización y los ids de temas y segmentos; solo
`service_role`) y `resend_imports` (cada importación pedida; lectura por RLS a la organización), las funciones de
solo lectura `resend_marketing_contacts`, `resend_marketing_counts` y `resend_marketing_export` (solo
`service_role`) y dos índices sobre el historial de Shopify (`shopify_history_orders_store_email_recent_idx`,
`shopify_history_customers_store_marketing_idx`). Aditiva: no toca filas; se puede correr otra vez. Sin ella, la
página dice «Falta la migración 0355».

Sin variables nuevas: la clave de Resend se pega en Automatizaciones › Correo · Resend (no en Vercel) y se guarda
con `ENCRYPTION_KEY`, como las demás. Al guardarla, Kapta crea en Resend un tema por tienda y tres segmentos
(6 meses, 12 meses, todos). Subir pide `automations.manage` y `data.export`, y solo pasa en producción.

### 25-11-2026 · Carga del sistema: Repro Lima recarga una vez, Aliclik no reescribe entregadas y se mide cada pantalla (sin migración, MOM §9.5 y §35.10)

Sin migración ni variables. Sale de `docs/plan/rendimiento-carga.md` (fase 0 y tres cambios de la fase 1) y de dos
decisiones del owner del mismo día.

- **Repro Lima.** Abrir y cerrar una ficha ya no vuelven a leer la pantalla; guardar la lee una vez (antes tres).
  «Lo atiendes tú» lo marca la ficha de esa pestaña.
- **Aliclik.** Una guía entregada ya no se reescribe ni recalcula su pedido en cada barrido (eran unas 23.800
  veces al día). La fecha de cierre no cambia.
- **Leads.** El tablero se recarga cada 5 minutos en vez de cada 2. «Atender ahora» y los Yapes siguen al momento.
- **Foto de pedidos para boletas.** El cron pasa de cada 2 minutos a cada 5 (`2-57/5 * * * *` en `vercel.json`).
- **Medición.** Leads, Master, Courier y Envíos dejan en los logs una línea por carga, como Repro Lima:
  `[leads] carga {…}`, `[pedidos] carga {…}`, `[courier] carga {…}`, `[envios] carga {…}`. Solo tiempos y conteos.

Verificar, en Vercel → Logs:
1. Buscar `carga {`: aparecen las cinco pantallas con su `totalMs`.
2. En Repro Lima, «Atender» y cerrar sin guardar: no aparece ninguna línea `[repro-lima] carga` nueva. Al guardar
   una llamada aparece una sola.
3. Al día siguiente, las líneas `[repro-lima] carga` de un día deberían ser bastante menos que las 1.056 del 24-11.
4. `/api/cron/invoice-snapshots` corre en los minutos 2, 7, 12, …

### 28-11-2026 · Leads → Redes: ocultar insultos y spam (0358, MOM §25.4 fase 5)

**Migración `0358_social_hidden.sql`: aplicar en producción ANTES del código.** Agrega a `social_threads`
`hidden_at`, `hidden_reason`, `hidden_by` y `hide_error` (nulas; no cambia datos; se puede correr otra vez).
Sin ella, Leads → Redes falla al leer la bandeja. Sin variables nuevas. Con las respuestas automáticas
encendidas, la IA oculta los insultos y el spam (nunca las quejas); en cada comentario, «Ocultar» y «Mostrar».

### 25-11-2026 · Leads → Redes: respuestas con IA (Claude Haiku 5.5, MOM §25.4 fase 4)

Sin migración ni variables nuevas: usa `ANTHROPIC_API_KEY`, que ya está en Vercel. Opcional:
`SOCIAL_AI_MODEL` para cambiar el modelo (por defecto `claude-haiku-5-5`). Con las respuestas automáticas
encendidas en una tienda, la IA contesta cada comentario (en público y por privado) y cada mensaje directo;
nunca da correos, direcciones, teléfonos ni otros enlaces de la tienda. Sin la clave, o si la IA falla, salen
los textos fijos de siempre.

### 25-11-2026 · Leads → Redes: comentarios y mensajes de Facebook e Instagram por Zernio, con reparto y respuestas automáticas (0354, MOM §25.4)

**Migración `0354_social_inbox.sql`: aplicar en producción ANTES del código.** Crea `social_accounts`,
`social_webhook_events`, `social_threads`, `social_messages` y `social_auto_settings` (respuestas automáticas,
apagadas por defecto) (RLS de lectura por tienda con `auth_store_ids()`;
escritura solo del servidor). Tablas nuevas: no toca datos y se puede correr otra vez. Sin ella, Leads → Redes
falla al leer y el webhook responde 500 (Zernio reintenta).

Variables nuevas en Vercel (Production), las pone el owner, nunca en el chat:
- `ZERNIO_API_KEY`: la clave de la API de Zernio (Dashboard → API keys, empieza con `sk_`).
- `ZERNIO_WEBHOOK_SECRET`: un secreto largo inventado por el owner; el mismo va en Zernio.

En Zernio (Dashboard → Webhooks): URL `https://kapso-sales-dashboard.vercel.app/api/webhooks/zernio`, el mismo
secreto y los eventos `message.received`, `message.sent`, `comment.received`, `account.connected` y
`account.disconnected`. En Meta Business Suite: Zernio como app principal de las conversaciones.

Verificar:
1. Leads → Redes (menú «Redes (FB / IG)») abre; con permiso «Tiendas», «Sincronizar redes» trae las cuentas
   y lo reciente.
2. Un comentario nuevo en la fan page aparece en «Por responder» en menos de un minuto
   (`social_webhook_events.processed_at` con `error` vacío).
3. Responder en público y por privado desde Kapta; el mensaje sale en Facebook o Instagram.
4. Abrir un hilo desde dos usuarios: el segundo ve «La atiende …» y no puede responder.
5. Encender «Respuestas automáticas» de Kenku, comentar «precio» en un anuncio declarado: llega la respuesta
   pública y el privado con producto, precio y WhatsApp (en la bandeja, «Automático»).

### 24-11-2026 · Repro Lima: «Guardar y pasar al siguiente» se queda en el siguiente (sin migración, MOM §9.5)

Sin migración ni variables. A veces, al guardar, la ficha volvía al mismo pedido y el equipo registraba otra vez el
mismo «No contesta» (#AUR900995, #KP201989, #KP202284). Ahora usa el siguiente que se veía al pulsar, no recarga la
página entera al pasar (una carga de 3–5 s menos por guardado) y, si la URL vuelve al pedido guardado, reabre el
siguiente. Los logs de Vercel lo cuentan: «[Kapso performance]» con `repro:next`, `repro:next-missing` y
`repro:next-reverted`.

Verificar: en Repro Lima, «Atender» → «No contesta» → «Guardar y pasar al siguiente» abre el siguiente de la lista; en
los logs aparece `repro:next` y no `repro:next-missing`.

### 24-11-2026 · Repro Lima: acordar con otro courier anula la guía GF (sin migración, MOM §9.5 y §29.17)

Sin migración ni variables. Al guardar «Confirma fecha» con Aliclik, Swayp u otro courier que no es GF Courier, Kapta
anula la guía GF viva sin motorizado (antes había que anularla a mano, #KP207918 y #KP200821). El caso conserva su
acuerdo aunque el pedido pase a «Por reprogramar Lima» y queda en Programados con el día acordado. Con motorizado no se
anula: se avisa.

Verificar: un pedido con guía GF «Por asignar» acordado con Swayp para pasado mañana: la guía GF queda anulada («Nuevo
acuerdo en Repro Lima: sale con Swayp») y el pedido aparece en Programados con ese día.

### 23-11-2026 · Repro Lima: «Ordenar» la lista (sin migración, MOM §9.5)

Sin migración ni variables. La barra de la lista suma «Ordenar»: el orden del flujo (por defecto), fecha de creación,
fecha de la última ruta, fecha agendada, tiempo en la etapa, última llamada o intentos, ascendente o descendente. Lo que
no tiene el dato va al final. Viaja en la URL (`orden=`, `dir=`).

Verificar: en Repro Lima, «Ordenar» → «Fecha de la última ruta» → «Descendente»: arriba lo que salió más recientemente y
al final los que nunca salieron.

### 23-11-2026 · Kapso: el aviso de un envío rechazado dice el motivo (sin migración, MOM §25)

Sin migración ni variables. Responder por Kapso desde la ficha decía «Kapso no lo mandó: HTTP 422» sin el motivo
(#KP208482): la respuesta de Kapso venía en una forma que no se leía. Ahora el aviso dice el motivo, si se intentó desde
el número principal de la tienda, y la respuesta queda en los logs de Vercel como «[kapso] envío rechazado HTTP …».

Verificar: volver a mandar el mensaje en #KP208482; si falla, el aviso dice por qué y el log lo trae.

### 23-11-2026 · Repro Lima: la lista con menos texto (sin migración, MOM §9.5)

Sin migración ni variables. En la lista de Repro Lima cada dato va en un solo lugar: «Próximo paso» lleva una raya si
el pedido solo espera su día; «Fecha agendada» dice «mié 25/11» y debajo «GF Courier · acordado»; «Qué pasa» no repite
el chip del acuerdo ni la línea «Listo: sale con…»; el historial dice «0 intentos» o «2 intentos · salió con …». La
ficha del pedido no cambia.

Verificar: en Repro Lima, #KP207897 dice «mié 25/11» con «GF Courier · acordado» debajo y una raya en «Próximo paso».

### 23-11-2026 · Reintentos Aliclik de Lima: la cadena dura 10 días (sin migración, MOM §9.5)

Sin migración ni variables. La cadena de reintentos por Aliclik se cortaba a los 7 días del primer intento
(`CHAIN_MAX_DAYS`); ahora a los 10. Los pedidos que vencieron entre el día 7 y el 10 vuelven a la bandeja «Reintentos
Aliclik» y, con AUTOECOM en Activo, a la pasada automática.

Verificar: los diez pedidos del sáb 14/11 con Alexis (#KP206166, #KP205423…) vuelven a «Reintentos Aliclik» hasta el
24/11 a las 12:29.

### 23-11-2026 · Repro Lima: el día de la guía GF sigue el último cambio de fecha de GF (sin migración, MOM §9.5)

Sin migración ni variables. El día de una guía GF que no salió salía del pedido original a GF (o de la fecha estimada)
y no leía los cambios de fecha posteriores (`order.delivery_date_changed`). #KP207897, acordado y movido al 25/11,
se veía «lun 23/11». Ahora manda el último cambio. Eran 28 de 175 guías GF vivas de Lima.

Verificar: en Repro Lima, #KP207897 dice «mié 25/11» en la fecha agendada y «Lo recoge GF Courier el mié 25/11».

### 23-11-2026 · Leads: el buscador de productos de WooCommerce dice en qué catálogo buscó (sin migración)

Sin migración ni variables. En una tienda WooCommerce, el buscador de «Generar pedido» sin resultados decía «o falta
el permiso read_products», que es de Shopify. Ahora dice «No está en el catálogo publicado de WooCommerce de
<tienda>. Si debería estar, publícalo allí con su SKU.» (la astaxantina es de Kenku y el lead era de Aurela).
Shopify no cambia.

Verificar: en un lead de Aurela, buscar «asta» en «Producto del catálogo» muestra el aviso con «Aurela».

### 21-11-2026 · Repro Lima carga más rápido (sin migración)

Sin migración ni variables. `courierRowsByIds` (lib/courier-flow.ts) leía sus lotes de 100 ids uno tras otro; ahora
lee hasta 4 a la vez, con las filas en el mismo orden y el primer error cortando igual. Lo usan 15 archivos, así que
también aceleran Despacho y las demás pantallas que leen así. En Repro Lima, las salidas de Grupo GF, las guías por
recoger y los que nunca salieron dejan de esperar etapas que no dependen de ellas. No cambia ninguna regla.

Verificar: los logs de Vercel muestran una línea `[repro-lima] carga {"totalMs":…,"casos":…,"pendientes":…}` por carga;
comparar `totalMs` con el de antes del despliegue (no había: es la primera medida).

### 21-11-2026 · Repro Lima: vuelve el chip «Reintentos Aliclik» (sin migración, MOM §9.5)

Sin migración ni variables. Desde el 18-11 «No entregados» no tenía la entrada a la bandeja de reintentos por Aliclik
(«Aprobar todos los listos»); solo se llegaba escribiendo `?atencion=reintentos_aliclik`. Vuelve como chip en el pie
de No entregados cuando hay reintentos.

Verificar: en Repro Lima, tocar «No entregados»; si hay reintentos, aparece «Reintentos Aliclik N» junto a «Trabados»,
y al tocarlo se ve «Aprobar todos los listos».

### 21-11-2026 · Repro Lima: lo que GF ya reprogramó después de la novedad pasa a Programados (sin migración, MOM §9.5, §9.6 y §29.17)

Sin migración ni variables. Reporte de GF (#KP207270): GF dejó el pedido listo para salir el 24/11 con la misma guía,
pero Repro Lima seguía mostrándolo en «Novedad del courier» y como trabado. Cuando GF reprograma una guía en
incidencia, el estado se queda en `INCIDENT:NO_ANSWER` hasta que sale, y lo único que cambia es la fecha
(`order.delivery_date_changed`, que Kapta guardaba en `gf_webhook_events` pero no leía).

Ahora, si GF mandó un cambio de fecha después de su último cambio de estado, el pedido:
- sale de «Novedad del courier» y del trabado «El courier reporta una novedad con la clienta»;
- pasa a Programados con el día de GF;
- la fila dice «GF Courier lo reprogramó después de la novedad: vuelve a salir el mar 24/11 con la misma guía».

Si GF manda otro estado después, manda ese estado. Si el día de GF pasa sin que salga, va a No entregados. Una
lectura más por carga: solo los avisos de las guías GF en novedad (unas 60), en la misma espera que las demás; si
falla, quedan como antes. El 21-11 eran 22 pedidos.

Verificar: en Repro Lima, #KP207270 ya no está en «Novedad del courier» y sí en Programados con el mar 24/11.

### 20-11-2026 · Repro Provincia: «Cliente cancela / anula» saca el pedido de la cola (sin migración, MOM §11.5)

Sin migración ni variables. «Cliente cancela / anula» sobre una guía Aliclik que ya falló afuera la anulaba, pero eso
abría la recuperación y el pedido volvía a «En gestión Reproprovincia» y a la cola de llamadas (#KP203721). Ahora, si
queda activa, escribe el descarte (`recovery_discarded`, `payload.via = "cliente_cancela"`) con la nota como motivo,
que pasa a ser obligatoria (8 caracteres).

Verificar: después de «Cliente cancela / anula» con motivo, el pedido sale de Pendiente en Repro Provincia y el Master
lo muestra en Por cerrar; su historial tiene «Recuperación de provincia descartada: …».

### 19-11-2026 · Devoluciones: el resultado en grande, la voz y la linterna (sin migración, MOM §9.4)

Sin migración ni variables. En la cámara de Almacén → Devoluciones cada lectura sale en grande encima del visor
(RECIBIDA, REPETIDA, ERROR), el marco toma su color y, con «Voz: sí», el teléfono la dice en voz alta. Todas las cámaras
de escaneo ofrecen «Linterna» si el teléfono la tiene y piden 1280×720.

Verificar: en Devoluciones, una caja nueva muestra «RECIBIDA» en verde sobre el visor y se oye «Recibida».

### 19-11-2026 · Devoluciones: el escáner recibe las cajas de Swayp (sin migración, MOM §9.4)

Sin migración ni variables. El escáner de Almacén → Devoluciones rechazaba las cajas de Swayp (`fenix`) con «no es de
Tanders, Shalom ni Grupo GF» (KP205271-S01). Ahora las recibe con la regla de Tanders: sella la llegada si Swayp no lo
hizo, no pisa su sello si ya lo hizo, y la segunda lectura es repetida.

Verificar: escanear una caja de Swayp devuelta dice «… recibida en almacén.» y suma en la tanda.

### 19-11-2026 · Generar pedido: el carrito sin talla ni color se frena antes de crear, y Pucallpa en el distrito (sin migración, MOM §37.10 y §38.12)

Sin migración ni variables.
- El formulario abandonado de COD Core con `variante: "sin elegir"` (#AUR901173, #AUR900973) llega a «Generar pedido»
  con el aviso «Falta elegir la variante…» y «Elegir variante»; mientras falte, no se genera. El servidor consulta en
  WooCommerce las líneas que van por SKU y frena el SKU de un producto con variaciones antes de crear nada.
- El buscador de distritos encuentra «Pucallpa» (Callería, Manantay o Yarinacocha) y otras ciudades que no se llaman
  como su distrito (Tingo María, Puerto Maldonado, Cerro de Pasco, Talara, La Merced, Quillabamba, Aguaytía, Atalaya).
  Callería, con tilde.

Verificar: un lead de COD Core con «sin elegir» muestra el aviso y el botón; en el distrito, «Pucallpa» ofrece sus tres
distritos.

### 19-11-2026 · Shalom: buscar el DNI y cotizar reintentan el 5xx de paso (sin migración)

Sin migración ni variables. «Buscar» el documento del destinatario (`/v1/persons/search`) y la cotización reintentan
un 502, 503 o 504 del proveedor a los 2 s y a los 5 s, como ya lo hacía la sesión (`readWithRetry`,
`lib/shalom/client.ts`). Antes el aviso decía «ya se reintentó solo» sin haberlo hecho (#KP201823, 19-11-2026). Crear la
guía sigue sin reintentarse nunca. Si el proveedor sigue caído, el aviso es el mismo de antes.

Verificar: con Shalom Pro respondiendo, «Buscar» un DNI conocido completa nombre y apellidos.

### 18-11-2026 · Leads: la pestaña renueva la sesión una sola vez antes de leer (sin migración)

Sin migración ni variables. Las lecturas de Leads (`/api/leads/read`) que salen juntas esperan una sola renovación de la
sesión en el navegador (`ensureFreshSession`, `lib/leads-read-client.ts`), con un tope de 3 s: un fallo o una espera
más larga no las frena. A las 08:50 del 18-11 diez lecturas con la sesión vencida la renovaron a la vez en el servidor
(`AuthRefreshDiscardedError` en Vercel y una consulta de roles con el usuario vacío).

Verificar: en Vercel, `AuthRefreshDiscardedError` en `/api/leads/read` deja de aparecer en los días siguientes.

### 18-11-2026 · Repro Lima: la caja que nunca salió va a «Nuevos», no a No entregados (sin migración, MOM §9.5)

Sin migración ni variables. Un «Por reprogramar Lima» cuya guía anuló el courier antes de recogerla, con la caja en la
empresa y sin ninguna salida ni intento (#KP206971, GF Courier «no responde»), es su primera salida: Nuevos, con la
etiqueta «Nuevo», la caja «En oficina» y la línea «GF Courier anuló la guía … antes de recogerla». El Master no cambia.

Verificar: en Repro Lima, #KP206971 sale en Nuevos · Sin día con «En oficina»; #KP205214 (Aliclik, caja con el
courier) sigue en No entregados.

### 17-11-2026 · GF Courier: la anulación de una guía ya preparada queda «pedida», no «anulada» (sin migración, MOM §29.17, DESIGN.md)

Sin migración ni variables. Anular una guía GF que GF ya preparó devuelve CANCEL_REQUESTED: GF la anula cuando saca
el paquete de preparación. Kapta decía «anulada, sin costo» con la guía viva (#AUR901039). Ahora dice que quedó
pedida, la fila y la Mesa de ruta muestran «Anulación pedida a GF» sin volver a ofrecer anularla, y ni Aliclik ni la
guía GF nueva de Repro Lima se crean hasta que GF la anule. Cuando GF la anula, el webhook la cierra.

Verificar: #AUR901039 muestra «Anulación pedida a GF» en «Salidas y guías»; cuando GF la anule, pasa a anulada sola.

### 17-11-2026 · «Anular guía GF» en «Salidas y guías» y Repro Lima dice dónde anularla (sin migración, MOM §9.5 y §29.17, DESIGN.md)

Sin migración ni variables. La fila de una guía GF Courier viva en «Salidas y guías» de la ficha ofrece «Anular guía
GF» (permiso `gf_courier.cancel_guide`, la misma acción de la tarjeta GF Courier de la Mesa de ruta). En Repro Lima,
elegir otro courier con una guía GF viva ya no dice solo «revísala en la ficha»: dice que la anule en «Salidas y
guías» y vuelva a guardar. La fila nombra el courier por su nombre («GF Courier», no «Gf_courier»).

Verificar: en #AUR901039, «Salidas y guías» muestra «Anular guía GF» en AURELA-AUR901039; anulada, Repro Lima deja
acordar con Aliclik.

### 17-11-2026 · Tablero de hoy de Leads: «Asistidas» bajo cada persona (sin migración, MOM §17.6, DESIGN.md)

Sin migración ni variables. En «El equipo hoy» del Tablero de hoy, bajo el nombre de cada persona sale «N asistidas»:
los pedidos de hoy que generó otra asesora con una clienta con la que ella habló en las 72 h antes. No suman a sus
pedidos ni a los del equipo.

Verificar: en Leads, con una asistida de hoy, la persona muestra «1 asistida» y al pasar el cursor sale el pedido.

### 17-11-2026 · Productividad: «Asistidas» de cada asesora (sin migración, MOM §17.6, DESIGN.md)

Sin migración ni variables. Productividad muestra, bajo «Cerrados», las asistidas de cada asesora: ventas que generó
otra con una clienta con la que ella habló (llamada contestada) en las 72 h antes, desde el 01-11-2026. Cerrados e
Ingresos no cambian. Se corrige el título de la columna «Cerrados», que todavía decía «último toque».

Verificar: en Productividad, mes de noviembre, Antu muestra «3 asistidas» y al pasar el cursor sale #AUR900998.

### 16-11-2026 · Leads: el distrito del pedido se elige de la lista oficial del INEI (sin migración, MOM §37.10, DESIGN.md)

Sin migración ni variables. En «Generar pedido (contraentrega)» de Leads (y en la venta por teléfono, que abre el
mismo formulario) el distrito ya no es texto libre: se busca y se elige de los 1893 distritos del INEI
(`lib/peru-ubigeo-data.ts`, del paquete `peru-ubigeo` 0.1.3, licencia MIT; se regenera con
`node scripts/gen-peru-ubigeo.mjs <ubigeo.json>`). Al elegir, «Provincia / Región» se llena sola. `generateOrder`
recibe el ubigeo y guarda el nombre y la región de la lista; un formulario abierto antes del deploy (sin ubigeo) solo
pasa con un nombre exacto de la lista y, si no, recibe «… no está en la lista oficial de distritos. ¿Es …? Elígelo de
la lista.».

Verificar: en Leads, «Generar pedido» con «san mar» ofrece «San Martín de Porres · Lima, Lima»; al elegirlo, la región
dice «Lima, Lima». Un lead con el distrito mal escrito abre el formulario con el aviso «… no está en la lista» y la
sugerencia; sin elegir, «Generar pedido» no sale.

### 16-11-2026 · Simular GF Courier: qué impide crear la guía (sin migración, MOM §29.17)

Sin migración. Pedidos › «Simular GF Courier» (solo el owner): manda los pedidos de Lima y Callao de los últimos 90
días (contraentrega y manuales, sin anular) a `POST /v1/orders/validate` de GF con el mismo cuerpo con el que Kapta
crea la guía, a 4 por segundo, y resume los errores por código y campo. No crea guías ni escribe nada. Verificar: con
la cuenta del owner, abrir `/dashboard/pedidos/gf-simulacion`, pulsar «Simular» y ver avanzar «revisados».

### 17-11-2026 · Repro Lima: paso «Nuevos» y motorizado sugerido (0353, MOM §9.5)

1. **Migración `0353_lima_rider_district_share.sql`**: función de solo lectura
   `lima_rider_district_share(p_days)` (solo `service_role`). Sin tablas, índices
   ni datos. Idempotente.
2. El código suma el paso «Nuevos» al Flujo del día, quita el filtro «Nuevo» y
   muestra «Sugerido: …» en las filas con guía de GF Courier sin motorizado. Sin la
   migración, Repro Lima abre igual y no sugiere (la lectura es best-effort).
3. Verificar: «Nuevos» entre Sacar a reparto y Programados, con Hoy, Mañana,
   Después y Sin día; una fila de Surco con guía GF por asignar dice «Sugerido: Roy».

### 16-11-2026 · La clienta que responde vuelve 10 minutos a quien agendó (0351, MOM «Bloques por asesora»)

1. **Migración `0351_lead_appointment_return_hold.sql`**: redefine
   `lead_routing_scope` y `lead_manual_take_check` con su cuerpo vigente y solo
   la condición de la reserva por cita cambiada (10 minutos desde el mensaje de
   la clienta). Mismos permisos (`service_role`), sin datos. Idempotente.
2. El código suma el aviso «Tu cliente respondió» (`listCallbackReturns`, solo
   lectura) para las asesoras. Sin la migración, el aviso sale igual pero el
   lead no queda apartado: aplicar la migración primero.
3. Verificar: una asesora agenda «Volver a llamar»; cuando la clienta escribe,
   a ella le sale el aviso con la cuenta atrás y otra asesora ve el lead «Sin
   acceso» hasta que pasan los 10 minutos.

### 16-11-2026 · La caja de Grupo GF ya reportada «No entregado» no frena otra guía (0350, MOM §9.5)

1. **Migración `0350_gf_replaced_by_aliclik_any_coverage.sql`**, ANTES del
   código: redefine `gf_replace_output_with_aliclik` sin la condición de Lima
   (mismas rejas, solo `service_role`, sin barrido). Idempotente.
2. El código deja de contar como «guía activa» la salida propia con el
   motorizado cuya última parada es «No entregado» (#AUR900778).
3. Verificar: en #AUR900778, «Crear guía en Aliclik» ya no dice «ya tiene una
   guía activa»; al crearla, MOM-AUR900778-PROPIO-00F1A578 pasa a custodia
   `retorno` con el hecho `output_replaced`.

### 16-11-2026 · Guía GF automática «ni bien entra el pedido»; Aliclik y Swayp también en la noche (sin migración, MOM §9.5, §29.17 y §40)

Sin migración ni variables. **Cambian dos crons** (`vercel.json`):
- `/api/cron/gf-auto-guide`: de `0 14,15,16 * * *` a `2,12,22,32,42,52 * * * *` (cada 10 minutos, todo el día). La
  guía GF automática también toma lo programado para un día que viene, con ese día (`scheduled_date`); solo deja lo
  que tiene un día que ya pasó.
- `/api/cron/lima-courier-auto`: de `12 13,15,17,20 * * *` a `12 13,15,17,20,23,1,2 * * *`. Son las 8:00, 10:00,
  12:00, 15:00, 18:00, 20:00 y 21:00 de Lima. Aliclik toma lo de hoy en la mañana y lo de mañana desde las 15:00 (sin
  esperar al corte de la cotización, que con AUTOECOM no es fiable). Swayp toma lo de mañana en todas las pasadas, hasta
  las 21:00.

En Automatizaciones, la fila «Guía Aliclik y Swayp del día programado» suma **«Correr ahora»**: hace la misma pasada,
ya, para esa organización.

Verificar: un pedido de Lima de una tienda con GF Courier que entra a «Por generar rótulo» tiene su guía GF en menos
de 10 minutos, y aparece en «Guía GF automática: hoy y ayer». `GET /api/cron/lima-courier-auto?dry=1` después de las
15:00 lista lo programado con Aliclik para mañana.

### 16-11-2026 · Repro Lima: aviso flotante al crear la guía desde la fila; reintento de GF documentado (sin migración, MOM §29.17, DESIGN.md)

Sin migración ni variables.
- **Repro Lima:** al crear la guía con «Guía Aliclik» o «Guía GF», además del aviso de la página sale un aviso
  flotante con el pedido, la guía y «Abrir la Mesa de ruta» (`components/ops-toast.tsx`).
- **GF Courier:** el reintento después de un rechazo (#KP205759) ya lo arregló el #1216. Aquí solo queda escrito en el
  MOM §29.17.

Verificar: en Repro Lima, crear una guía con «Guía GF» muestra el aviso abajo a la derecha (arriba en el teléfono), y
este se va solo a los 6 s.

### 16-11-2026 · Guía Aliclik y Swayp del día programado en Lima (0349, MOM §9.5 y §40)

**Migración 0349: ya aplicada en producción (16-11-2026), antes del código.** `0349_lima_courier_auto.sql` crea
`lima_courier_auto_settings` (la posición por organización; sin fila es Apagado) y `lima_courier_auto_log` (lo que hizo
o habría hecho cada pasada, uno por pedido, día y modo, con el courier). Las dos tienen RLS de lectura para la
organización y escritura solo del servidor. Es aditiva: sin `drop`, no toca datos y se puede correr otra vez. Sin ella,
el cron responde 502 con «Falta la migración 0349» y la fila del panel queda bloqueada como Apagado.

Cron nuevo: `/api/cron/lima-courier-auto` a las `12 13,15,17,20 * * *` UTC (8:12, 10:12, 12:12 y 15:12 de Lima), con
`CRON_SECRET`. Sin variables nuevas: usa `ALICLIK_WRITE_ENABLED` y la integración de Swayp. **Nace Apagado en todas las
organizaciones**: desplegar no crea ninguna guía.
- Aliclik: el mismo día, de 8:00 a 12:00, con AUTOECOM si se puede, por `createAliclikGuideFor` (origen
  `dia_programado_lima`).
- Swayp: la víspera de su próximo día de despacho, por `emitirGuiaSwaypDirecta`.
- Al programar, Repro Lima pide Swayp desde mañana y la ubicación para Aliclik.

Verificar:
1. `select count(*) from lima_courier_auto_settings;` → 0. En Automatizaciones → «Logística Lima», «Guía Aliclik y
   Swayp del día programado» sale en Apagado.
2. `GET /api/cron/lima-courier-auto?dry=1` con `Authorization: Bearer $CRON_SECRET` responde 200 con `candidates` e
   `items`, y no escribe nada: `lima_courier_auto_log` sigue vacío.
3. Poner Simulación. Después de la pasada de las 8:12, «Guía del día programado: hoy y ayer» lista lo programado para
   hoy con Aliclik («Habría creado la guía» o «No la crearía»), sin guías nuevas ni avisos por Telegram.
4. Activo pide confirmación. Un pedido sin ubicación deja «lima_courier_auto_failed» en su historial y una sola
   alerta por Telegram; la pasada siguiente no lo repite.

### 16-11-2026 · Repro Lima: programar en lote con courier (0348, MOM §6.2, §9.5 y §29.17, DESIGN.md)

**Migración 0348: ya aplicada en producción (16-11-2026), antes del código.** `0348_dispatch_courier.sql` agrega
`order_master.dispatch_courier` (texto, sin CHECK: es una tabla derivada) y amplía `lima_repro_calls_sin_contacto`
para que `sin_contacto` también valga con `confirma`. Es aditiva: `add column if not exists`, `drop constraint if
exists` y `add constraint`, sin `drop` de datos; no toca filas y se puede correr otra vez. Sin ella, «Programar envío»
con courier falla al recalcular el Master y el acuerdo sin llamada falla con el error del CHECK.

Sin crons, variables ni permisos nuevos. No escribe nada al desplegar.
- «Programar» (fila y lote) pide «Sale con»: Grupo GF o GF Courier según la tienda, Aliclik o Swayp.
- Un pedido con acuerdo se reprograma con su courier; el del lote no lo cambia.
- En Preparación · Por generar rótulo, «Programar envío» guarda el courier (`dispatch_date_set.payload.courier` →
  `order_master.dispatch_courier`). Con GF Courier crea la guía GF para ese día al programar. Con Aliclik, Swayp o Grupo
  GF, la guía GF automática ya no toma el pedido (`otro_courier`). Sin courier, todo como antes.
- Un no entregado «Por acordar» queda acordado sin llamada (canal `sin_contacto`, no cuenta como intento), con la
  misma RPC y «Qué hacer con la caja» que «Confirma fecha».
- «Kapta sugiere…» también propone los por acordar en No entregados, y «Fecha agendada» dice el courier.

Verificar:
1. Que la 0348 está: `select column_name from information_schema.columns where table_name = 'order_master' and
   column_name = 'dispatch_courier';` → una fila, y `select pg_get_constraintdef(oid) from pg_constraint where
   conname = 'lima_repro_calls_sin_contacto';` → incluye `'confirma'`.
2. En Sacar a reparto, elegir dos pedidos de Kenku, «Sale con» Aliclik, mañana: los dos quedan en Programados con
   «Programar envío · Aliclik» y `order_master.dispatch_courier = 'aliclik'`.
3. En un pedido de Aurela por generar rótulo, «Programar» con GF Courier para mañana: la guía `GF…` queda creada y su
   intención lleva `request->>'scheduled_date'` = ese día.
4. En No entregados · Por acordar, programar uno con Grupo GF: en su historial, «Repro Lima · Confirma (sin llamada):
   sale el …», y el caso sale de No entregados a Programados.
5. `GET /api/cron/gf-auto-guide?dry=1`: un pedido programado para hoy con Aliclik no aparece entre los candidatos.

### 16-11-2026 · Repro Lima: fila más limpia y «Guía Aliclik» / «Guía GF» bajo «Atender» (sin migración, MOM §9.5, DESIGN.md)

Sin migración ni variables. La fila ya no muestra la tienda ni el total; la etapa va bajo el código y «Fecha
agendada» entre «Qué pasa» y «Próximo paso». Bajo «Atender», crear la guía directo por las mismas acciones de la
Mesa de ruta (permiso `aliclik.create_guide` / `gf_courier.create_guide`; GF solo en tiendas con GF habilitado y
`GF_COURIER_WRITE_ENABLED`). «Agendar» y «Mover al…» pasan a «Programar» / «Reprogramar».

### 16-11-2026 · Repro Lima: «Programados» es su propio paso del flujo (sin migración, MOM §9.5, DESIGN.md)

Sin migración ni variables. Siete pasos que suman el total: lo que tiene día de salida y todavía no sale
(agendado, programa de Grupo GF aunque esté en «Por reprogramar Lima», o la guía que espera su recojo) es
«Programados», con Hoy · Mañana · Después dentro y las alertas sin guía. No entregados y Sacar a reparto quedan con
lo que no tiene día. Ya no hay bloque aparte ni «Programados por paso».

### 16-11-2026 · Repro Lima: «Programados» sigue al paso elegido (sin migración, MOM §9.5, DESIGN.md)

Sin migración ni variables. Con un paso elegido, el bloque dice «Programados de {paso}» y cuenta solo lo de ese
paso; tocar un día filtra el paso y ese día (`?atencion=por_sacar:manana`). Sin paso elegido, todo el flujo.

### 16-11-2026 · Repro Lima: las partes de cada paso suman su cifra; «Programados» sin «Sin fecha» (sin migración, MOM §9.5, DESIGN.md)

Sin migración ni variables. Dentro de «Sacar a reparto» (Agendados · Guía sin recoger · Nunca salieron · Más de
30 días · Ya salieron, sin día) y de «No entregados» (Por acordar · Reintentos Aliclik · Retornando · Sin reporte
de la ruta), los filtros se reparten el paso y suman su cifra. El bloque «Agenda» se llama «Programados» y ya no
tiene «Sin fecha». `?atencion=sin_fecha` abre Sacar a reparto.

### 16-11-2026 · Repro Lima: «Nunca salieron» con su nombre dentro de Sacar a reparto (sin migración, MOM §9.5)

Sin migración ni variables. El filtro de adentro de «Sacar a reparto» que decía «Sin fecha» se llama «Nunca
salieron» (los que nunca tuvieron una salida y no tienen día); la nota del paso dice «N agendados · M nunca
salieron». La Agenda conserva «Sin fecha». `?atencion=nunca_salieron` abre ese filtro.

### 16-11-2026 · Lista negra: en Lima la automática no frena; las altas a mano sí (sin migración, MOM §41.12)

Sin migración ni variables. Decisión del owner (#KP205510, segundo intento por Aliclik frenado por «falta el
adelanto de S/ 20»):
- Un pedido de **Lima** (`order_master.coverage = 'lima'`) con el celular en la Lista negra **automática** se
  confirma y sale contra entrega: Aliclik, Grupo GF, Repro Lima, el reintento automático, Chatby y la
  confirmación por llamada (`prepayOrderCheck` → `limaExempt`). El aviso de la ficha pasa a informativo.
- Las **altas a mano** frenan igual en Lima.
- El bot de Kapso y «Generar pedido» con una dirección de Lima (`order_coverage_for`) crean el pedido contra
  entrega sin el aviso del adelanto.
- La web de las tiendas: contrato nuevo `docs/kapta/lista-negra-lima.md` (campo `lima` del envío diario,
  compatible hacia atrás) para que el owner se lo pase a WordPress y COD Core. Kapta todavía no lo manda.

### 16-11-2026 · Repro Lima: lo vencido sale el próximo día de reparto; el domingo sin «Hoy»; la guía que espera recojo sin «Vencido» (sin migración, MOM §9.5, DESIGN.md)

Sin migración, sin crons ni variables nuevas. No cambia estados ni `MOM_RESOLUTION_VERSION`.
- Un día pasado cuenta para el próximo día de reparto: Hoy de lunes a sábado; el domingo, Mañana (sin tarjeta «Hoy»).
- La guía Aliclik o GF Courier que espera recojo y cuyo día pasó hace menos de un día de reparto entero: «Lo recoge
  Aliclik el lun 16/11», en Con el courier. «Guía sin recoger» solo después de un día de reparto entero.
- Un «Por reprogramar Lima» que ya tiene su guía nueva esperando recojo (#KP204876) está en Con el courier · Guía
  creada, no en No entregados.

Verificar en Repro Lima un domingo: la Agenda empieza en «Mañana · Lun 16» y #KP204807 dice «lun 16/11 · Recojo del courier».

### 16-11-2026 · Ficha: el courier con su nombre en Actividad y la fecha de la ruta en «Salidas y guías»; Repro Lima con un matiz por paso (sin migración, DESIGN.md)

Sin migración, sin crons ni variables nuevas. Solo lectura.
- **Actividad:** «Estado informado por el courier» pasa a «Estado informado por Aliclik · ALIDRIVER» (el transporte de la
  guía, `aliclik_transport_name`); los demás couriers con su nombre («GF Courier», «Swayp»).
- **Repro Lima, paleta:** cada paso del flujo con su matiz (naranja, celeste, índigo, verde azulado; pizarra los
  plegados) en el número, la barra de reparto, la celda elegida y la cabecera de la lista; tarjetas con borde más firme.
- **Salidas y guías:** cada salida dice su fecha: la ruta del motorizado de Grupo GF, la fecha operativa de Aliclik, el
  día en que salió o, sin salida, cuándo se creó la guía.

Verificar en la ficha de un pedido con guías Aliclik: Actividad nombra el transporte y cada salida dice «Ruta del …».

### 16-11-2026 · Repro Lima: guía sin recoger a Sacar a reparto, llamadas que ya tocan en rojo y estados de Aliclik con palabras (sin migración, MOM §9.5, DESIGN.md)

Sin migración, sin crons ni variables nuevas. No cambia estados ni `MOM_RESOLUTION_VERSION`; no escribe nada al
desplegar.
- **Guía sin recoger:** la guía que el courier debía recoger un día que ya pasó va a Sacar a reparto (en Hoy, vencida),
  filtro «Guía sin recoger».
- **Llamar después:** la celda dice «N ya tocan» y la fila «Ya toca llamar (pidió …)» en rojo.
- **Aliclik:** «PENDING_DELIVERY · PREPARED · CONFIRMED» se lee «Por entregar · Validado · Confirmado».

Verificar en Repro Lima:
1. Un pedido con «Aliclik no lo recogió» aparece en Sacar a reparto → «Guía sin recoger».
2. Un «Llamar después» con la hora pasada sale en rojo.

### 15-11-2026 · Repro Lima: Retornando a No entregados, fecha de la ruta del courier, trabados dentro de su paso, guía automática de mañana y «No se entregó» (sin migración, MOM §9.5, DESIGN.md)

Sin migración, sin crons ni variables nuevas. No cambia estados ni `MOM_RESOLUTION_VERSION`; no escribe nada al
desplegar.
- **Retornando** pasa de Con el courier a No entregados (filtro «Retornando»).
- **Fecha de la ruta:** lo que lleva un courier dice el día del recojo o de la ruta («Vencido · vie 13/11 · Recojo de
  Aliclik», «Hoy · En ruta»); la celda dice cuántos están en ruta hoy y cuántos son de la ruta anterior.
- **Trabados** dentro de cada paso («N trabados» y su filtro); sale la píldora de arriba.
- **«Mañana sin guía»** no alarma por lo que creará la guía GF automática en Activo.
- **«No se entregó»** en «Sin reporte de la ruta» del reparto propio: motivo, nota y captura obligatoria, por
  `reportStop` (pide `routes.report_others`); el pedido pasa a «Por reprogramar Lima». En otros couriers, sin botón.

Verificar en Repro Lima:
1. Un pedido en retorno aparece en No entregados → «Retornando».
2. «Con el courier» → filas con el día de su ruta o recojo.
3. Con un rol con «Reportar por otros», «No se entregó» exige la captura y el pedido pasa a «Por reprogramar Lima».

### 15-11-2026 · Repro Lima: ruta vencida sin reporte a No entregados, Kapta propone el día y «Hoy sin guía» desde las 10:30 (sin migración, MOM §9.5, DESIGN.md)

Sin migración, sin crons ni variables nuevas. No cambia la etapa del Master, estados, permisos ni
`MOM_RESOLUTION_VERSION`; no escribe nada al desplegar.
- **Ruta vencida:** lo que salió a ruta y lleva un día de reparto entero sin reporte (salió el lunes → el miércoles; el
  domingo no cuenta) pasa de Con el courier a No entregados, filtro «Sin reporte de la ruta». Solo en Repro Lima.
- **Kapta propone, el equipo confirma:** en «Sin fecha», «Elegirlos para el …» marca los que se pueden agendar con el
  próximo día de reparto en «Mover a…»; nada se mueve sin confirmar. «Agendar» sin día llega con ese día elegido.
- **«Hoy sin guía»** es alerta desde las 10:30 de Lima; antes, chip neutro.

Verificar en Repro Lima:
1. Un pedido que salió hace dos días de reparto sin resultado aparece en No entregados → «Sin reporte de la ruta».
2. En «Sin fecha», «Elegirlos para el …» abre «Mover a…» con el día puesto.
3. Antes de las 10:30, «Hoy sin guía» no está en rojo.

### 15-11-2026 · Repro Lima: seis pasos que suman el total (dos plegados), Agenda Hoy/Mañana/Después con o sin guía y «Sacar a reparto» (sin migración, MOM §9.5, DESIGN.md)

Sin migración, sin crons ni variables nuevas. No cambia estados, permisos ni `MOM_RESOLUTION_VERSION`; no escribe nada al
desplegar.
- **El flujo suma el total:** Novedad del courier, Llamar después, No entregados y Sacar a reparto, y plegados al final,
  más delgados y en gris, Con el courier y Por cerrar. Cada pedido está en un solo paso; una barra de reparto encima
  cierra con «= total pedidos».
- **«Sacar a reparto»** reemplaza a «Confirmar primer despacho»: todo lo que falta que salga, con día o sin él.
- **Agenda:** Hoy, Mañana, Después (de martes en adelante) y Sin fecha. Hoy y Mañana dicen cuántos tienen guía o rótulo
  y cuántos no, con las alertas «Hoy sin guía» y «Mañana sin guía».
- Los enlaces de antes (`atencion=primer_despacho`, `por_cerrar`, un día guardado) abren lo más cercano.

Verificar en Repro Lima:
1. Los seis pasos suman el total de arriba, y la barra cierra con el mismo número.
2. La Agenda muestra cuatro cajones y, en Hoy y Mañana, «N con guía · M sin guía».
3. «Hoy sin guía» filtra los que salen hoy sin guía ni rótulo.

### 15-11-2026 · Repro Lima: separaciones y jerarquía más claras al estilo Stripe (sin migración, DESIGN.md)

Sin migración. Solo cambia la presentación:
- Los bloques tienen más aire y la ayuda va debajo de cada título.
- Las cifras son más grandes.
- La cabecera de la tabla va en gris claro.
- Las filas tienen más relleno, y en cada celda una línea principal en negro y el detalle en gris.

Verificar en Repro Lima que la lista se lee con la cabecera separada y una línea principal por celda.

### 15-11-2026 · Repro Lima: flujo del día numerado, total arriba, trabados como excepción y letra Inter (sin migración, MOM §9.5, DESIGN.md)

Sin migración, sin crons ni variables nuevas.
- **Flujo del día:** «Por gestionar hoy» pasa a ser este flujo, con cinco pasos numerados en el orden del trabajo. Los filtros de adentro, como Reintentos Aliclik, se dicen dentro de su paso y su chip aparece al elegirlo.
- **Arriba:** el total «N pedidos de Lima por entregar» y una sola píldora «Trabados».
- **Barra de la lista:** macroestado y subetapa se eligen desde «Etapa».
- **Letra:** Inter autoalojada (`@fontsource-variable/inter`) en todo Kapta.

Verificar en Repro Lima:
1. Se ve el total arriba.
2. Al elegir «No entregados» aparece «Dentro de No entregados: Reintentos Aliclik».
3. «Trabados» abre sus motivos.
4. En cualquier página, la letra es Inter (DevTools → Computed → font-family).

### 15-11-2026 · Repro Lima por las tareas del equipo; «Sale a reparto» y los trabados de Grupo GF, a Despacho del día (sin migración, MOM §9.5, §9.6 y §29.16)

Sin migración, sin crons ni variables nuevas. No cambia permisos ni `MOM_RESOLUTION_VERSION`; no escribe nada al
desplegar.
- Repro Lima se ordena en tres bloques sobre una sola lista: «Por gestionar hoy» (Confirmar primer despacho, No
  entregados con «Reintentos Aliclik» dentro, Novedad del courier, Llamar después y Por cerrar con «Esperan
  anulación»), «Agenda» (Hoy, los cinco próximos días por su nombre, Después y Sin fecha) y «En manos del courier»
  (Guía creada, En ruta y Retornando, solo seguimiento). Los trabados del equipo son chips de su bloque.
- Cada fila dice qué pasa, el próximo paso y la fecha agendada, con «Agendar» y «Atender». «Agendar» y «Mover a…»
  usan las acciones de siempre: con un acuerdo, «Confirma fecha» con el mismo courier (`moveReproAgreement`, pide
  si fue por llamada o WhatsApp); sin acuerdo y sin rótulo, «Programar envío» (`master.edit`).
- «Sale a reparto» y los trabados de las cajas y los motorizados de Grupo GF («Armado sin caja de reparto», «Grupo GF
  lo tomó y no lo puso en caja», «En una caja de un día que pasó», «Grupo GF no lo puede llevar» y «En reparto sin
  resultado del motorizado») quedan solo en Grupo GF Courier → Despacho del día, para Kenku.
- Los enlaces de antes (`atencion=programados_hoy`, `nunca_salieron`, `cerrados`…) abren lo más cercano.

Verificar:
1. Repro Lima abre en Todos con los tres bloques; la suma de la Agenda más «En manos del courier» cubre todos los
   pendientes (un pedido puede estar en los dos si el courier tiene su guía y su día).
2. «Agendar» en un pedido en Por generar rótulo deja «Programado · sale …» en el Master (`dispatch_date_set`); en uno
   con acuerdo, la llamada nueva en «Antes de llamar» con «Día cambiado desde la lista de Repro Lima».
3. «Mover a…» con varios elegidos dice cuántos se movieron y, por motivo, los que no.
4. Grupo GF Courier → Despacho del día muestra «Trabados en Grupo GF» debajo de «Sale a reparto»; Repro Lima ya no
   muestra ninguna de las dos.

### 15-11-2026 · Pasar de GF Courier a Aliclik anula la guía GF (sin migración, MOM §29.17)

Sin migración, sin crons ni variables nuevas.
- Al crear a mano la guía de Aliclik de un pedido con guía GF viva, Kapta anula antes la de GF, siempre que GF todavía
  no la haya asignado a un motorizado.
- Si ya la asignó (en ruta), no crea la de Aliclik. Si GF no la anula, tampoco.
- Las guías automáticas de Aliclik no anulan guías GF.

Verificar con un pedido de prueba con guía GF creada:
1. La tarjeta de Aliclik en la Mesa de ruta avisa que anulará la de GF.
2. Al crear la de Aliclik, la salida GF queda `anulado` y en el historial aparece «Guía de GF Courier anulada por
   Kapta al crear la guía de Aliclik».

### 15-11-2026 · GF Courier dentro de la Mesa de ruta y sin tope de salidas (sin migración, MOM §29.17, §4)

Sin migración, sin crons ni variables nuevas. GF Courier pasa a ser una opción del plan de rutas.
- Con el interruptor de la tienda encendido, un pedido de Lima lo muestra primero y sugerido, y Grupo GF deja de
  ofrecerse. Solo vuelve a aparecer si el pedido tiene una salida propia viva.
- Crear y anular la guía se hace en esa tarjeta.
- El panel suelto «GF Courier» y su entrada en el índice se retiraron.
- Las guías GF no cuentan para el tope de cinco salidas. Se crea una tras otra (-S2, -S3…) cuando la anterior está
  cerrada.

Verificar en un pedido de Aurela:
1. La Mesa de ruta sugiere «GF Courier» y no ofrece Grupo GF.
2. #AUR900859, con su guía viva, muestra la guía con estado y envío, y el botón «Anular guía».
3. En Kenku, con el interruptor apagado, sigue Grupo GF como antes.

### 15-11-2026 · Leads: la cola se revisa cada 60 s (sin migración, MOM «Bloques por asesora»)

Sin migración. La pantalla de Leads pregunta por la firma de la cola cada 60 s
en vez de 30 (`LEADS_LIVE_POLL_MS`). Cada pregunta es la cola entera de
`lead_routing_scope`, la consulta que más tiempo de base gasta (24,5 % del total
medido el 15-11-2026): ahora se hace la mitad de veces. Lo que cambian las
demás asesoras aparece en hasta un minuto. Verificar: con Leads abierto, en los
registros de Vercel `/api/leads/read` con `pollLeadsQueue` sale una vez por
minuto por pestaña visible.

### 15-11-2026 · Repro Lima: la salida de otro courier cuenta como lista, con aviso (sin migración, MOM §9.5)

Sin migración. Decisión del owner («Cuenta, con aviso»): un acuerdo cuyo pedido
ya tiene una salida viva de otro courier que el acordado (`salida_distinta`)
deja de ser problema. La chapa dice «Salida creada · sale … con Aliclik (se
acordó Swayp)», la fila de atención de un pendiente dice «Listo: sale con
Aliclik (se acordó Swayp). No requiere gestión salvo que el cliente cambie
algo.», ya no va primero en «Programados» y Almacén la trata como «Salida
creada». Con la salida del courier acordado (`salida_creada`), la fila de
atención también dice «Listo» en vez de «confirma con el cliente la fecha y el
courier». Verificar en Repro Lima un pendiente con guía de Aliclik ya creada.

### 14-11-2026 · Compras: catálogo vivo en «Agregar producto», lista por páginas, «Comprado» en soles y quitar con confirmación (sin migración, MOM §45.1, §45.2, §45.7, §45.8, §45.16)

**Sin migración, sin crons ni variables nuevas.** Se despliega y ya está.

- **«Agregar producto → De las tiendas»** lee el catálogo vivo de cada tienda
  activa de la organización (WooCommerce o Shopify, la fuente de Envíos →
  «Catálogo de productos»), además del historial: aparece lo que todavía no se
  vendió (el «Bóxer Confort … (Pack de 4)» de Aurela). Se pide al abrir el
  formulario, no con cada vista del detalle; 5 minutos en memoria por tienda.
- **La lista** va de a 100 con «Ver más» en Recibidas, Canceladas y Todas
  (Activas, completa); las tarjetas, el tipo y los proveedores se cuentan en la
  base (antes, sobre las 500 primeras).
- **«Comprado» y el ranking de proveedores** en soles cuando todas las compras
  se pueden llevar a soles (un laboratorio local entra sin tipo de cambio); si
  no, en USD; nunca mezclando y diciendo cuántas faltan.
- **Quitar** (producto, foto, costo, pago, documento, entrega y proveedor) pide
  «Sí, quitar · No» en la misma fila; los archivos se eligen con «Elegir
  archivos» / «Ningún archivo».

Verificar: en una importación, «Agregar producto» → buscar «boxer» y elegir
una talla (llena la tienda Aurela); quitar un costo pide confirmación y «No» no
quita nada; en Reportes, un laboratorio local sin tipo de cambio sale en el
ranking en soles; con más de 100 recibidas, «Ver más» y la tarjeta cuenta todas.

### 14-11-2026 · Compras locales, cortesía, entregas parciales con foto, códigos de trazabilidad e IGV por costo (0343, MOM §45.12–§45.15)

**Migración `0343_compras_locales_entregas.sql`: ya aplicada en producción (14-11-2026), antes del código.** Para otra base, a mano y ANTES del código:
`psql "$DATABASE_URL" -f db/migrations/0343_compras_locales_entregas.sql` (por
`apply_migration`, con `set local lock_timeout = '15s'` delante, como la 0251).
Qué hace:

- `imports.kind` (`importacion` por defecto | `local`) y el CHECK del código por
  tipo (`IMP-` / `LOC-`); el estado nuevo `recibido_parcial` en `imports.status`
  e `import_events.status`; `imports.proforma_number` (≤ 80). Los CHECK en línea
  de la 0340 se **reemplazan** (Postgres no deja cambiar su expresión): se
  buscan por su definición y se cambian dentro de un bloque guardado, como la
  0339. No se borra ninguna tabla, columna ni dato.
- `import_items`: `unit_cost_currency` (USD por defecto) y `unit_cost_pen` con
  CHECK de un costo por moneda (`unit_cost_usd` pasa a admitir nulo, como la
  0342), y `courtesy_qty` (≥ 0, 0 por defecto).
- `import_costs.igv_treatment` (`neto` | `con_igv` | `inafecto`), con backfill
  (`includes_igv` → `con_igv`) y CHECK `con_igv` ⇔ `includes_igv`; un trigger lo
  llena para el código anterior, que solo escribe `includes_igv`.
- Tablas nuevas `import_deliveries` e `import_delivery_lines` (RLS sin
  políticas, sin privilegios para anon ni authenticated) e
  `import_documents.delivery_id` (fotos de una entrega). El trigger
  `import_delivery_lines_sync` deja los totales de cada producto como la suma
  de sus entregas.
- **Backfill de la recepción de antes**: cada importación con productos ya
  contados recibe UNA entrega «Recepción anterior» (`legacy`) con los mismos
  números; los totales de `import_items` no se tocan. Idempotente.

**El orden importa**: el código nuevo lee `kind`, `courtesy_qty`,
`unit_cost_currency`, `proforma_number`, `igv_treatment` y las entregas; sin la
migración, la lista y el detalle de Compras no cargan. El código anterior sigue
funcionando con la migración puesta, pero **el código nuevo debe salir enseguida**:
una recepción guardada con el código anterior después de la migración no queda
como entrega (si el producto no tenía ninguna, volver a correr la 0343 la
cubre). Comprobar que no quedó ninguna:
`select count(*) from import_items it where it.received_qty is not null and not exists (select 1 from import_delivery_lines l where l.item_id = it.id);` → 0.

Sin recálculo ni versión nueva del Master. Verificar:
- «Nueva compra» → «Compra local (laboratorio / maquila)»: sale `LOC-2026-001`,
  sin transporte ni guía; un producto con costo en S/ y 50 de cortesía;
  «Registrar entrega» sin foto no deja (con foto, pasa a «Recibido parcial» y
  dice «Llegaron 400 de 600 (+50 cortesía) · faltan 250»); la entrega del
  resto la pasa a «Recibido»; «Registrar un pago» sin captura no deja; «Pasar
  a Costos» sin tipo de cambio.
- En una importación: «Códigos de trazabilidad 0 de 3» → pasar a «Pagado» no
  deja hasta cargar la proforma y la orden de Alibaba; «En tránsito» pide
  también la guía; cancelar siempre se puede.
- Un costo «Inafecto a IGV» y «Editar» un costo (cambiarle el tipo de «Envío» a
  «Importación»): el historial dice «Costo «…»: tipo Envío → Importación».
- Una importación que ya estaba recibida muestra su entrega «Recepción
  anterior» con los mismos números.

### 14-11-2026 · Compras: cada costo y cada pago en su moneda e «Incluye IGV» (0342, MOM §45.3)

**Migración `0342_compras_monedas_igv.sql`: ya aplicada en producción (14-11-2026), antes del código.** Para otra base, a mano y ANTES del código:
`psql "$DATABASE_URL" -f db/migrations/0342_compras_monedas_igv.sql` (por
`apply_migration`, con `set local lock_timeout = '15s'` delante, como la
0251). A `import_costs` e `import_payments` les agrega
`currency` (`'USD'` por defecto, CHECK USD | PEN) y `amount_pen` (el monto de
una fila en soles), deja `amount_usd` nulo para esas filas (`alter column
amount_usd drop not null`, dentro del `alter table`: no borra nada) y pide con
un CHECK **exactamente un monto, el de su moneda**. A `import_costs`, además,
`includes_igv` (falso por defecto) y `gross_amount` (el monto con IGV), con su
CHECK. Las filas que ya existen son todas USD: toman el default y quedan
correctas, **sin backfill**. Idempotente; las tablas siguen solo para el
servidor (RLS sin políticas, sin privilegios para anon ni authenticated).
**El orden importa**: el código nuevo lee y escribe `currency`, `amount_pen`,
`includes_igv` y `gross_amount`; sin la migración, el detalle de una
importación con «Montos de compras» no carga sus costos ni sus pagos y
agregar un costo o un pago falla. El código anterior sigue funcionando con la
migración puesta (escribe `amount_usd` sin moneda → USD).

Sin recálculo ni versión nueva del Master. En el detalle, «Agregar un costo» y
«Registrar un pago» llevan **US$ / S/** junto al monto y cada monto se ve en su
moneda (con su equivalente si la importación tiene tipo de cambio); los
costos, la casilla **«Incluye IGV»** (monto ÷ 1,18). El costo aterrizado en
soles —lo que lleva «Pasar a Costos»— suma los costos en soles tal cual; sin
tipo de cambio, lo que necesita convertir dice «Falta el tipo de cambio».
«Leer con IA» deja en soles los cargos de una factura en soles y muestra el
IGV aparte, sin agregarlo. Verificar en una importación con tipo de cambio:
agregar «Aforo físico» S/ 114.50 (sin IGV) y un costo de S/ 504.16 con
«Incluye IGV» (debe quedar S/ 427.25 sin IGV y decirlo en el historial),
registrar un pago en soles y ver que «Falta pagar» compara en USD; quitar el
tipo de cambio y ver «Falta el tipo de cambio» en el costo aterrizado; bajar
el Excel (hojas Costos y Pagos con moneda, IGV y equivalentes).

### 14-11-2026 · Compras con el aspecto de la Mesa de Despacho y buscador de productos

Sin migración. Compras (lista, detalle, lectura con IA, Proveedores y
Reportes) pasa al mundo de operación de DESIGN.md: cifras que filtran,
pastillas de excepción (`?alerta=`), tabla desde 1280 px y lista en el
teléfono, franja de cifras y «siguiente acción» en el detalle. «Agregar
producto» busca en el catálogo de las tiendas (`org_shopify_products`) y
llena nombre, SKU y, si es única, la tienda. Verificar en el celular la lista
y el detalle de una importación, y agregar un producto desde «De las tiendas».

### 14-11-2026 · Compras: «Leer con IA», «Recepción de compras» y la foto del producto (MOM §45.10–§45.11)

**Sin migración.** El permiso nuevo **«Recepción de compras»**
(`purchases.receive`) vive en el código (`user_permissions.permission` es
texto libre y los roles por función no se guardan permiso por permiso), y
«Leer con IA» no guarda nada nuevo: usa las tablas de la 0340. Usa la clave de
visión que ya existe (`ANTHROPIC_API_KEY` y `YAPE_VISION_MODEL`; si el entorno
no tiene clave, la de la primera tienda de la organización que tenga una). La
página del detalle pasa a `maxDuration = 120`.

- **«Leer con IA»** (con «Compras»): en Documentos, la factura comercial, la
  proforma (con «Montos») o el packing list en PDF (≤ 20 MB) o imagen (≤ 5 MB)
  muestran «Leer con IA». La IA propone productos y cargos; **no se guarda
  nada** hasta «Agregar seleccionados». Sin «Montos de compras» la propuesta
  llega sin precios ni cargos. Si el documento no está en USD, se escribe
  «1 USD = X <moneda>». Sugiere SKU y tienda conocidos (Costos de productos y
  pedidos de la tienda).
- **«Recepción de compras»**: lo trae el rol **«Almacén»** (y owner y admin).
  Abre Compras (lista y detalle) sin montos, guarda la recepción (pasa a
  Recibido como siempre) y sube fotos; ve la factura comercial, el packing
  list y las fotos. No edita nada más y no ve Proveedores ni Reportes. Una
  vendedora con el rol Almacén ve «Compras» en su menú.
- **Foto del producto**: en el detalle, «Foto», «Cambiar» y «Quitar» en cada
  producto (con «Compras»); la anterior se borra del bucket.

Verificar: con una factura en PDF, «Leer con IA» → la propuesta → desmarcar
una fila → «Agregar seleccionados»: solo lo marcado queda, con el hecho «Leído
con IA: …» en el historial; con un usuario con solo el rol Almacén, abrir una
importación (sin montos), guardar la recepción y subir una foto; cambiar la
foto de un producto y comprobar que se ve la nueva.

### 14-11-2026 · Compras: proveedores, reportes y el Excel de la importación (0341, MOM §45.7–§45.9)

**Migración 0341_compras_proveedores: ya aplicada en producción (14-11-2026), antes del código.**
Agrega a `import_suppliers` tres columnas opcionales con CHECK:
`contact_name` (≤ 120), `email` (forma `a@b.c`, ≤ 160) y `payment_terms`
(≤ 200). Sin `drop`, no toca datos y se puede correr otra vez; la tabla sigue
solo para el servidor (RLS sin políticas, sin privilegios para anon ni
authenticated). Sin ella, crear o editar un proveedor —también el alta rápida
desde una importación— falla, porque el código ya escribe esas columnas.

En Compras aparece una sub-navegación **Importaciones · Proveedores ·
Reportes**. **Proveedores** (con «Compras» o «Montos de compras»; crear,
editar y borrar con «Compras»): condiciones de pago, contacto, WhatsApp,
correo, n.º de importaciones con enlace a la lista filtrada, «Tarda», «A tiempo»
(rojo bajo 70 %), «Faltantes y dañadas» (rojo desde 3 %), «Comprado» (solo con
«Montos») y «Le compras»; borrar solo si no tiene importaciones. **Reportes**
(solo con «Montos de compras»): dinero en camino, comprado y pagado por mes,
últimos 6 meses, costo por unidad de cada producto con su cambio y ranking de
proveedores. En el detalle, botón **Excel**. Las cotizaciones y las canceladas
no cuentan como compras. Verificar: editar un proveedor con correo y
condiciones; intentar borrar uno con importaciones (no deja); abrir Reportes con
y sin «Montos de compras» (sin él no aparece); descargar el Excel de una
importación con y sin «Montos» (sin él, solo las hojas Importación y Productos,
sin columnas de dinero).

### 14-11-2026 · Compras: importaciones a la bodega de Lima (0340, MOM §45)

**Migración 0340_compras_importaciones: ya aplicada en producción (14-11-2026),
antes del código.** Crea `import_suppliers`, `imports`, `import_items`,
`import_documents`, `import_costs`, `import_payments` e `import_events`
(append-only), todas con RLS y sin políticas (solo el servidor), y el bucket
privado **`import-files`** (25 MB; PDF, JPG, PNG, WEBP, XLSX). Sin `drop`; no
toca datos existentes y se puede correr otra vez. Si el bucket no aparece en
Storage, el código lo crea privado en la primera subida.

Nuevo en el menú **Compras** (`/dashboard/compras`) para quien tenga los
permisos nuevos **«Compras»** (`purchases.manage`) o **«Montos de compras»**
(`purchases.money`): vienen con owner, admin y el rol «Administración».
«Pasar a Costos» pide además «Editar costos». Verificar: crear una importación
(debe salir `IMP-2026-001`), agregar dos productos con SKU, un costo y un pago,
subir la factura comercial, guardar la recepción (pasa a Recibido con la
llegada de hoy), poner el tipo de cambio y «Pasar a Costos»: los dos SKU
aparecen en Costos → Costos de productos con lote `IMP-2026-001`; pulsar otra
vez dice «Ya se pasó a Costos». Con un usuario sin «Montos de compras», la
importación no muestra costos ni pagos.

### 13-11-2026 · Repro Lima reconoce la salida de cualquier courier y la caja en oficina

Migración 0339_repro_box_con_courier (ya aplicada en producción: solo amplía el
CHECK de `lima_repro_cases.box_location`). Un acuerdo con Swayp, Aliclik,
Tanders o Axel cuya salida ya existe dice «Salida creada · sale … con …» y deja
de pedir crearla; si la salida es de otro courier, «revisa cuál sale». La caja
de otro courier dice dónde está y la propia o «por definir» armada en la
empresa dice «En oficina» en vez de «No consta». Verificar #KP205892 y
#KP205878 en «Programados para mañana».

### 13-11-2026 · Venta anulada con la caja afuera: «Devolución física pendiente» · sonido al escanear

Sin migración y sin subir la versión del Master: los pedidos ya guardados
cambian cuando se vuelven a recalcular (al tocarse su salida). Un pedido con la
venta anulada en Kapta y la caja todavía con el courier o el motorizado pasa de
«Salida adicional activa» a «Devolución física pendiente»; con la caja en la
empresa sigue igual. Las cámaras de escaneo pitan al leer y, en Devoluciones,
suenan distinto según el resultado. Verificar #KP141229 tras su próximo
recálculo y escanear una caja en Devoluciones con el volumen multimedia arriba.

### 13-11-2026 · Armar manda a Devoluciones la caja del motorizado de Grupo GF

Sin migración. Escanear en Armar una caja de Grupo GF que sigue con el
motorizado ya no dice «no figura en custodia»: dice que se reciba en
Devoluciones (con su reporte «No entregado»). Verificar con #KP201841 en Armar.

### 13-11-2026 · Leads: «Leads por día» (la lista del día)

Migración 0338_lead_daily_list (ya aplicada en producción). En Equipo → Leads,
«Leads por día» junto a los porcentajes. Quien la tenga puesta ve en «Por
llamar» solo sus N más prioritarios repartidos por sus porcentajes; si una
tienda no alcanza, se completa con la otra. Vista compartida, no reserva.
Verificar: poner 250 a Daphne (90/10), guardar, y que su «Por llamar» diga
«Tu lista del día: 250 · … Aurela · … Kenku Peru».

### 13-11-2026 · «Swayp ok · con stock» exige todos los productos

Sin migración. La disponibilidad Swayp del Master usa la regla de la guía
directa: cada producto con stock en la ciudad y vinculado al catálogo de Swayp.
La columna se recalcula sola en la pasada horaria (cron swayp-inventory).
Verificar que #KP205044 pase a «Sin stock Swayp».

### 13-11-2026 · Cobro anticipado plegado en Lima

Sin migración. En la ficha de un pedido de Lima sin pagos, la tarjeta de Cobro
aparece plegada como «Cobro anticipado · Opcional». Con un pago cargado, abierta.

### 13-11-2026 · Cobro en la ficha de pedidos contra entrega

Sin migración. La tarjeta de Cobro aparece, opcional, en todo pedido de Lima o
Provincia COD abierto: se sube la constancia y se valida; con el total
validado el rótulo dice «PAGADO - NO COBRAR». Verificar en un pedido de Lima sin
pagos que la tarjeta aparezca y que Leads no cambie.

### 13-11-2026 · Pago de diferencia: pestañas en dos bloques

Sin migración. Las pestañas se agrupan en «Por cobrar» (Todos, En camino, En
agencia, Recogidos sin pago) y «Retornos» (Por retornar, Retornados). Mismos
números y filtros. Verificar en escritorio y teléfono.

### 13-11-2026 · Shalom: el reemplazo de una guía muerta quita la clave vieja

Sin migración. Al vincular la guía que reemplaza a una muerta sin su clave, se
borra la clave guardada (era de la muerta) y la nota pide registrar la nueva y,
si la clienta ya la tenía, avisarle. Verificar en el próximo reemplazo de
Cotejar Shalom.

### 13-11-2026 · Pago de diferencia: Por retornar, Retornados y Copiar mensaje

Sin migración. «Retornando» pasa a «Retornados». Nueva pestaña «Por retornar»
(En agencia: Shalom 20+ días u Olva por vencer en 3) cuyo número se suma al
globo del menú. Cada pedido En agencia tiene «Copiar mensaje» con el aviso
«YA LLEGÓ a la agencia». Verificar ~48 por retornar y el texto copiado.

### 14-11-2026 · Aviso de buzón callado: Yape y Olva (sin migración, MOM §16.2)

- Nuevo cron `/api/cron/inbox-watch` (`23 13,18,23 * * *`, en vercel.json:
  8:23, 13:23 y 18:23 de Lima). Si el último reporte de Yape tiene más de 30 h
  o el último rótulo de Olva más de 60 h, avisa por el Telegram de las tiendas
  (una vez por chat) y responde 503.
- Verificar: `GET /api/cron/inbox-watch?dry=1` (con el secreto del cron)
  responde el estado de cada fuente sin mandar nada.

### 13-11-2026 · Yape: el recruce con los movimientos ya guardados (sin migración, MOM §16.2)

- Nuevo cron `/api/cron/yape-rematch` (`17,47 * * * *`, en vercel.json): cruza
  los comprobantes «Pendiente de revisión» de los últimos 10 días con los
  ingresos de Yape ya guardados, con la misma función que la importación del
  reporte (`crossAndValidate`). Arregla el comprobante cargado después de que
  llegó el reporte de su hora (#KP204474).
- Verificar: `GET /api/cron/yape-rematch?dry=1` (con el secreto del cron)
  responde los comprobantes que validaría sin escribir nada.

### 13-11-2026 · Pago de diferencia: pestaña «Retornando»

Sin migración. La bandeja suma una pestaña «Retornando», fuera de «Todos» y
del número de «Bandeja»: Shalom u Olva en Por cerrar · Devolución física
pendiente (la agencia lo sacó sin recojo ni pago), con los días en retorno y
«Ya debería estar en Lima» desde 15. Verificar el conteo (~126) y que «Todos»
no cambie.

### 12-11-2026 · Agencia: Estado de pago y conciliación histórica (0336)

Aplicar db/migrations/0336_agency_payment_reconciliation.sql antes del código.
RPCs de lectura con la sesión/RLS; no actualizan importes ni estados. El
indicador usa payment_state del Master. Por cobrar, comprobantes por validar e
históricos Shopify pagados por conciliar abren listas separadas. Verificar el
mismo periodo y tiendas en indicador, total del Master y Excel. En el Master,
Históricos pagados · por conciliar también funciona sin periodo y combinado con
Estado de pago. Instalación sin cambios de datos operativos.

### 12-11-2026 · Lista negra: rechazó en la puerta (0334)

0334 ya aplicada en producción antes del código. Regla (C) de la Lista negra
automática: con cero entregados, entra quien rechazó un pedido contra entrega
en la puerta (motorizado «Rechazó el pedido» o `REFUSED`). Motivo «Rechazó N
pedido(s) en la puerta y nunca recibió». Entran 141; la lista nueva aparece
con la corrida de las 05:00 o «Calcular ahora». Verificar el conteo
«rechazaron en la puerta» en Lista negra y Automatizaciones.

### 12-11-2026 · Anular guía Shalom pendiente de envío

Sin migración. «Anular» aparece en las guías Shalom de la cuenta (API o
vinculadas, con OSE ID) que siguen «Pendiente de envío», aunque no tengan
`shalom_order_id`: el id de borrar se busca por número en el listado de
Shalom al anular (~40 s). Verificar con #KP204326 (guía 103118676).

### 12-11-2026 · El rótulo de Lima conserva la fecha programada

Sin migración. Al crear la salida «por definir» de un pedido de Lima con
«Programar envío» vigente (hoy o adelante), la fecha pasa a su salida
programada de Grupo GF y a la «Salida prevista». Un programa de Grupo GF que
ya exista no se toca. Verificar en Repro Lima que un pedido programado y
rotulado diga «Sale <su día>» y no el siguiente reparto.

### 11-11-2026 · Siete nombres cortos y reparación de su cohorte

Sin migración. Se añaden aliases de HeatLessCurls, RestPro, Bolso Charlotte,
UROCONTROL, Cayenne, Prozenix y Turkesterone. Verificar ambigüedades, rechazos
y que el nombre personal Charlotte no identifica un bolso.
El POST interno de revisión acepta `mode=repair`: usa exclusivamente los IDs
de la cohorte fijada en `sync_state` y las RPC privadas 0331. No lanza el sync
general ni cambia estados o interés posterior. Ejecutar una vez por tienda con
acceso temporal acotado, verificar `unresolved=0` y las asociaciones esperadas;
una repetición conserva entradas ya identificadas. `mode=counts` añade los
conteos de «Sin producto» por estado y base. Retirar el acceso al terminar.

### 11-11-2026 · Barrido de aliases de producto (0331)

Aplicar 0331_lead_product_alias_review.sql antes del código nuevo. Añade dos
RPC privadas: aclarar la misma evidencia ambigua y registrar históricos en
lotes atómicos de 100. No modifica pedidos, pagos, estados ni reservas.
El sync reanuda el barrido completo con source lead_product_openers_v2 en
sync_state; las lecturas muestran la interpretación nueva sin esperar al lote.
Verificar Biru, Aceite Magic, Magnesio Puro y 12 en 1, ambos tabs, buscador
sin tildes y contadores visibles en celular. Las campañas sin consulta clara
siguen necesitando una declaración de anuncio vigente.

### 11-11-2026 · Producto en Leads: pestañas visibles

Sin migración. «Interés actual» y «Producto de entrada» pasan a pestañas
con buscador y lista compartida. Nombres largos se ajustan al ancho sin
ocultar contadores. Verificar selección, cambio de pestaña y teclado en móvil
y escritorio; los resolvers y datos de producto no cambian.

### 11-11-2026 · La revisión de productos rota también chats vacíos

Sin migración. El reloj de rotación se registra en cada intento de lectura,
aunque Kapso no entregue mensajes entrantes o falle temporalmente. No modifica
productos ni borra evidencia: evita que los mismos chats vacíos ocupen siempre
los 80 lugares del relleno de conversaciones.

### 10-11-2026 · Producto consultado en Leads (0330)

Aplicar db/migrations/0330_lead_product_attribution.sql antes de desplegar.
Añade evidencia privada de producto, entrada/interés separados y dos marcas
de progreso. No modifica importes, pedidos ni elegibilidad de llamadas.
El sync existente procesa los textos históricos en lotes de 500 por tienda;
la lista resuelve los primeros mensajes en lectura mientras termina el relleno.
Comprobar Más filtros → Producto → Interés actual / Producto de entrada,
consultas por nombre y Sin producto para los casos ambiguos.

# Deployment runbook

### 11-11-2026 · Lista negra en memoria: ~22 000 lecturas por hora menos a la base (MOM §41)

**Sin migración.** `listaNegraMarksAmong` (las chapas de Leads y del Master)
contesta desde un índice en memoria por organización, releído cada dos
minutos (`lib/lista-negra-cache.ts`). Contexto: la base dejó de responder el
11-11 de 10:31 a 10:34 (Lima) y se reinició; esas lecturas eran lo que más
ocupaba la puerta de PostgREST. Después de desplegar, comprobar en los logs de
Supabase que `/rest/v1/pago_online_phones`, `/pago_online_exceptions` y
`/prepay_list_entries` bajan de miles por hora a decenas.

### 11-11-2026 · Responder por Kapso desde la ficha del pedido (MOM §25 «Kapso»)

**Sin migración.** En la pestaña «Kapso» de la ficha, quien puede editar el
pedido responde a la clienta (texto, foto, PDF o ticket Shalom) dentro de las
24 h, desde el número de la tienda con que ella escribió. Queda en Actividad
como `kapso_message` y cuenta como gestión en «Pago de diferencia».

### 10-11-2026 · «Cotejar Olva» se muda a «Pago de diferencia» (MOM §12 y §44)

**Sin migración.**

- «Pago de diferencia» tiene tres vistas: «Bandeja», «Cotejar Olva» y
  «Correos de Olva». «Cotejar Olva» sale del menú; `/dashboard/olva` redirige.
- El número de envíos de Olva por vincular va en la entrada «Pago de
  diferencia» del menú, para todo el que ve pedidos. Vincular sigue con
  `master.edit`.
- Los grupos de la bandeja pasan a control segmentado.

### 10-11-2026 · «Pago de diferencia» abre en «Todos» (MOM §44)

**Sin migración.** Solo cambia la pestaña con que abre la bandeja.

### 10-11-2026 · «Comentario» sale de «Gestión manual» (MOM §43) y Cotejar Shalom mide el borde día por día (MOM §12)

**Sin migración.**

- «Pago de diferencia»: solo Shalom u Olva, y la pestaña «Todos» que suma
  los tres grupos.
- En la ficha, «Comentario» es su propia tarjeta, entre «Salidas y guías» y
  «Gestión manual», con su entrada en el índice.
- Cotejar Shalom: el borde viejo que Shalom entrega a medias se mide día por
  día en la primera semana; no se empareja con guías anteriores al borde.

### 10-11-2026 · «Pago de diferencia»: solo pedidos de Shalom u Olva (MOM §44)

**Sin migración.** Las tres pestañas filtran por `current_courier` en Shalom u
Olva: salen un Fenix de Repro Provincia en «En camino» y 47 «Recogidos sin
pago» de agosto sin guía de agencia.

### 10-11-2026 · Chatby desde la ficha: Ctrl+V adjunta en cualquier parte de la pestaña (MOM §25 «Chatby»)

**Sin migración.** En la pestaña Chatby de la ficha, una foto, captura o PDF
pegado con Ctrl+V se adjunta aunque el cursor no esté en la caja de
«Responder por WhatsApp» (antes había que hacer clic en la caja). Con la
pestaña escondida detrás de otra, o escribiendo en otro campo, no se toca.

### 10-11-2026 · «Pago de diferencia»: pestañas En agencia, En camino y Recogidos sin pago (MOM §44)

**Sin migración.** La bandeja suma «En camino» (Agencia en tránsito o en
destino sin pago completo) y «Recogidos sin pago»
(`recogido_sin_pago_completo`). «En agencia» sigue siendo la vista con que
abre. La nota de corregir la dirección deja de contar como gestión.

### 10-11-2026 · Cotejar Shalom: el borde viejo del listado se mide con lo que Shalom trae (MOM §12)

**Sin migración.** Desde la siguiente pasada del cron `shalom-cotejo`, la
cobertura del 97 % se exige desde el día siguiente a la guía más vieja del
listado (si Shalom recortó su borde, hasta 7 días). Destraba el cotejo, que no
vinculaba nada desde el 08-11, y con él el reemplazo de las guías muertas.

### 10-11-2026 · Chatby desde la ficha: el ticket Shalom en PDF y adjuntar fotos o PDF (MOM §25 «Chatby»)

**Sin migración.** El bucket privado `chatby-attachments` se crea solo en la
primera subida.

**Lo que cambia al desplegar:**

- En la pestaña Chatby de la ficha, «Responder por WhatsApp» suma
  «Enviar ticket Shalom (PDF)» (si el pedido tiene guía Shalom creada por
  API) y «Adjuntar foto o PDF» (también pegar con Ctrl+V o arrastrar). Con
  archivo, el texto es opcional.
- El archivo va a Chatby como `{type: "image" | "file", url}` en
  `send-content`. **Primera vez:** probar con un pedido propio; si Chatby
  rechaza ese formato, sale su motivo y no se anota nada.

### 10-11-2026 · Bandeja «Pago de diferencia» con la última gestión del equipo (MOM §44)

**Sin migración.** Solo lectura.

**Lo que cambia al desplegar:**

- Menú «Pago de diferencia» (`/dashboard/pedidos/pago-diferencia`), debajo de
  «Lista negra»: los pedidos en `pendiente_pago_diferencia` con lo que falta
  pagar, los días en agencia y la última gestión (quién, cuándo, por dónde,
  nota y fotos). Abre en «Por gestionar hoy».

### 10-11-2026 · Fotos de constancia en el comentario del pedido (MOM §43)

**Sin migración.** El bucket privado `order-comment-photos` se crea solo en la
primera subida.

**Lo que cambia al desplegar:**

- En la ficha, Operar → «Comentario»: «Adjuntar foto», pegar con Ctrl+V o
  arrastrar, hasta 4 fotos por comentario. Sugerencias de tipo («Llamada»,
  «WhatsApp», «Pago de diferencia»…).
- En Actividad, el tipo del comentario como chapa y las miniaturas de las
  fotos (`/api/pedidos/<pedido>/comentario-foto`).
- Los comentarios de antes no cambian.

### 09-11-2026 · «Lista negra» unificada: una página, lo que pide cada alta a mano, la chapa en Leads y la copia estándar (0329, MOM §41, §41.11 y §25.3)

**Migración 0329** (`db/migrations/0329_lista_negra_requisito.sql`), a mano y
**antes** del código si se puede (el código la tolera ausente: sin ella todo
alta a mano pide el pago total y la búsqueda no tiene tope):

```bash
psql "$DATABASE_URL" -f db/migrations/0329_lista_negra_requisito.sql
```

- `prepay_list_entries.requirement` (`adelanto` | `pago_completo`, por defecto
  y en las filas de antes `pago_completo`: hoy no cambia nada) y el trigger de
  la 0309, que ya no deja reescribirlo.
- `lista_negra_searches`: el tope de la búsqueda de la página (30 cada 10
  minutos por persona), sin celulares y sin acceso del navegador.

**Lo que cambia al desplegar:**

- La página **«Lista negra»** (`/dashboard/clientes/lista-negra`; la de
  `/dashboard/clientes/pago-adelantado` redirige) y el menú «Lista negra».
- **El envío diario a Kenku y Aurela lleva también las altas vivas a mano**
  (hoy no hay ninguna: el envío no cambia hasta que alguien agregue una). El
  freno de cambio brusco de cada tienda cuenta la unión.
- La chapa negra «Lista negra» en la lista de Leads y el aviso en la ficha del
  lead; una sola chapa en el Master para las dos listas.
- Todos los textos de la Lista negra salen de `lib/lista-negra-copy.ts` (§41.11
  «Cómo se dice»): cambian los mensajes del freno, Chatby, el bot (422),
  «Generar pedido», los avisos de la ficha, el panel y el historial.
- La regla automática de la lista a mano queda **retirada**: sin controles en
  Automatizaciones; `setPrepayAutoMode` solo deja apagarla. El cron
  `/api/cron/prepay-list` sigue y no hace nada.
- La consulta `/prepago` (§41.7) queda retirada como canal: no instalar el
  mu-plugin ni pasar el contrato de COD Core.

Sin variables ni crons nuevos.

### 09-11-2026 · «Lista negra»: el nombre en pantalla de la lista automática (sin migración, MOM §41.11)

Solo textos. La lista automática («Pago solo online», 0326) se llama «Lista
negra» en la chapa del Master, el aviso de la ficha, los mensajes (Chatby, bot,
«Generar pedido»), el historial y el panel de Automatizaciones. La lista de pago
adelantado manual deja de llamarse «lista negra» («lista de pago completo»).
Llaves internas, base y contrato con las tiendas sin cambios. Sin migración,
cron ni variables.

### 09-11-2026 · «Pago solo online»: cualquier pedido entregado saca de la lista (0328, MOM §41.11)

**Migración 0328** (`db/migrations/0328_pago_online_recibio_cualquiera.sql`):
solo reemplaza `pago_online_candidates` (misma firma). «Recibió» pasa a contar
CUALQUIER `entregado` del celular en la organización —contra entrega, agencia o
un pedido de la migración—; las fallas siguen contándose solo en contra entrega
sin la migración. No cambia datos; correrla dos veces no cambia nada. Ya
aplicada en producción el 09-11-2026. La lista pasa de 3.149 a 3.144 clientes.

```bash
psql "$DATABASE_URL" -f db/migrations/0328_pago_online_recibio_cualquiera.sql
```

Sin cron, variables ni pantallas nuevas. Marcha atrás: volver a correr la
función de la 0326.

### 12-11-2026 · La guía de Aliclik deja en devolución la caja de Grupo GF «No entregado» que el motorizado todavía tiene (0337, MOM §9.5)

Decisión del owner tras #KP203491 («de acuerdo», 12-11-2026): Alexis reportó
KP203491-S01 «No entregado · no contesta» el 07-11 y todavía la tiene; el 11-11
salió la guía del reintento por Aliclik (S02) y el pedido seguía en «Por
reprogramar Lima» y en «Reintentos Aliclik». Ahora, al guardar la guía de
Aliclik, la caja de Grupo GF queda **en devolución** como con «Sacar con salida
nueva» (custodia `retorno` y `output_replaced`), su solicitud de Grupo GF se
**cierra** y, cuando el motorizado la trae, «Recibir en oficina» la manda a
stock. La parada fallida queda en su ruta y en su paga.

1. **Migración `0337_gf_replaced_by_aliclik.sql`**, a mano, ANTES del código:
   ```bash
   psql "$DATABASE_URL" -f db/migrations/0337_gf_replaced_by_aliclik.sql
   ```
   Crea `gf_replace_output_with_aliclik(uuid, uuid)` (sin `security definer`,
   solo `service_role`) y **corre el barrido**: cada guía de Aliclik viva de un
   pedido de Lima con una caja de Grupo GF todavía con el motorizado, «No
   entregado» desde antes de la guía, sin recibir ni reemplazar (#KP203491 y
   los demás). Correrla dos veces no cambia nada. Antes de aplicarla, cuántas
   cajas tocaría (solo lectura):
   ```sql
   select count(distinct g.id) as cajas, count(distinct g.order_id) as pedidos
     from shipments g
     join order_master om on om.order_id = g.order_id and om.coverage = 'lima'
     join lateral (select ds.* from delivery_stops ds where ds.shipment_id = g.id
                    order by ds.created_at desc, ds.reported_at desc nulls last limit 1) st
       on st.status = 'no_entregado'
     join shipments a on a.order_id = g.order_id and a.id <> g.id
      and lower(trim(a.courier)) = 'aliclik' and a.delivery_status in ('pendiente', 'en_ruta', 'entregado')
      and a.returned_at is null and coalesce(a.custody_state, '') <> 'devuelto'
      and greatest(a.created_at, a.assigned_at) > coalesce(st.reported_at, st.created_at)
    where lower(trim(g.courier)) = 'propio' and g.delivery_status = 'pendiente'
      and g.custody_state = 'courier' and g.returned_at is null
      and not exists (select 1 from order_events e where e.shipment_id = g.id and e.kind = 'output_replaced')
      and not exists (select 1 from dispatch_manifest_items i join dispatch_manifests m on m.id = i.manifest_id
                       where i.shipment_id = g.id and i.removed_at is null
                         and (m.courier <> 'propio' or st.dispatch_manifest_id is distinct from i.manifest_id));
   ```
   Después debe dar 0.
2. El Master de esos pedidos se recalcula solo: el cambio de custodia mueve
   `shipments.updated_at` y `master-reconcile` (cada 10 min) los recalcula. Salen
   de «Por reprogramar Lima» y de «Reintentos Aliclik» y siguen a su guía.
3. Desplegar el código: `createAliclikGuideFor` (el botón de la ficha, «Aprobar»
   de Reintentos Aliclik, la pasada automática, Chatby, el día programado y el
   agente) y el rescate de la huérfana de `/api/cron/aliclik-reconcile` llaman a
   la función al guardar la guía. Si el código sale antes que la migración, la
   guía se crea igual y la llamada solo deja un aviso en el log; el barrido de la
   0337 lo arregla al aplicarla.

Sin cron, variables ni pantallas nuevas. **Marcha atrás:** revertir el commit.
Las cajas que ya quedaron en devolución se reciben a stock como las de «Sacar
con salida nueva»; la función puede quedarse o borrarse con
`drop function public.gf_replace_output_with_aliclik(uuid, uuid);`.

### 09-11-2026 · «Pago solo online (lista automática)»: la lista diaria a Kenku y Aurela y el freno en los pedidos de Kapta (0326, MOM §8 y §41.11)

**Migración 0326** (`db/migrations/0326_pago_solo_online.sql`, aditiva): cinco
tablas nuevas (`pago_online_settings`, `pago_online_runs`, `pago_online_phones`,
`pago_online_sends`, `pago_online_exceptions`) y cuatro funciones solo de
`service_role` (`pago_online_candidates`, `pago_online_build`,
`pago_online_por_confirmar`, `pago_online_lookup`). No cambia datos; correrla
dos veces no cambia nada. **Nace Apagada.** Aplicarla ANTES de desplegar (no se
aplica sola):

```bash
psql "$DATABASE_URL" -f db/migrations/0326_pago_solo_online.sql
```

Se puede desplegar sin ella: el freno ve la lista vacía (`isMissingPagoOnline`),
el cron no hace nada y el panel dice «No instalado». **Cron nuevo:**
`/api/cron/pago-solo-online`, `* 10 * * *` (cada minuto de 05:00 a 05:59 de
Lima: el cálculo y los reintentos de 1, 5 y 15 min), con `CRON_SECRET`. Sin
variables nuevas: usa las claves de la API REST de WooCommerce que ya tiene
cada tienda (Ajustes → WooCommerce) y el Telegram de alertas de cada tienda.

Qué hace (detalle en el MOM §41.11 y el pedido en `docs/kapta/pago-solo-online.md`):
- **Regla del owner:** últimos 9 dígitos del celular, Kenku y Aurela juntas,
  todo el historial, solo contra entrega, sin los pedidos de la migración de
  plataforma; 0 `entregado` y (A) 1+ `devuelto`, o (B) 5+ pedidos con el 75 % o
  más `anulado`. Hoy son **~3.149 clientes** (3.141 + 6; el pedido estimaba
  ~500), 80 con correo.
- **Activo:** la lista entera, cada día, a cada tienda por separado
  (`POST /wp-json/cod-core/v1/pago-solo-online`, Basic auth) y un GET de
  verificación. Freno de cambio brusco (más del doble / menos de la mitad: no se
  manda y se avisa), 404 = la tienda aún no tiene cod-core 0.10.45 (se registra,
  sin reintentos), 401/403 sin reintentos, 413 y dos días seguidos fallidos
  avisan por Telegram, sin celulares.
- **Freno en Kapta** (`prepayOrderCheck`, la misma compuerta de la lista de pago
  adelantado): confirmar, Chatby (queda para asesora, sin escribirle a la
  clienta) y todas las guías contra entrega piden **el adelanto validado** (S/ 20,
  decisión del owner del 09-11-2026; ajuste «Adelanto (regla §8)» / «Pago
  completo»). La ficha dice «Cliente con entrega devuelta y ninguna recibida» o
  «Cliente que anuló N de M pedidos y nunca recibió», con sus cuentas. **Hoy
  frenaría 25 de los 364 pedidos en Por confirmar.**
- **El bot** (`POST /api/internal/orders`) contesta 422 `prepay_required` con
  el adelanto de S/ 20 (o el pago completo, según el ajuste); **«Generar
  pedido»** de Leads no crea con «Pago completo» y con «Adelanto» crea y avisa;
  el Master muestra la chapa «Pago solo online».
- **Simulación:** solo cuentas, sin envío ni freno.

**Cómo probarlo** (la prueba del §6 del pedido la hace el equipo del owner con
un celular del equipo):
1. Aplicar la 0326 y desplegar. En Automatizaciones → «Pago solo online»,
   ponerla en **Simulación** y pulsar «Calcular ahora»: debe decir ~3.149
   celulares y cuántos pedidos de Por confirmar frenaría. Nada sale de Kapta.
2. Cuando las tiendas avisen que cod-core 0.10.45 está en producción: en
   «Enviar prueba», elegir Kenku, escribir el celular del equipo y mandar. Debe
   decir «prueba enviada. La tienda guardó 1 y el GET dice 1». (Antes de
   0.10.45 dice «La tienda todavía no tiene el endpoint (404)».) La tienda queda
   con ese único celular en su lista automática hasta el próximo envío real.
3. En kenku.pe, el formulario con ese celular y «contra entrega» → «Para este
   pedido solo podemos recibir el pago online», sin crear el pedido. Con otro
   celular, contra entrega normal. No terminar el pago online.
4. Repetir 2 y 3 con Aurela.
5. Poner **Activo** (confirma) y «Calcular ahora»: manda la lista real a las
   dos tiendas; el panel muestra por tienda la fecha, el total y lo que dice el
   GET. Desde el día siguiente sale sola a las 05:00.

Qué mirar después: `select run_date, mode, status, phones, emails, guard,
por_confirmar_braked from pago_online_runs order by started_at desc limit 5;` y
`select store_id, kind, attempt, status, http_status, phones_sent,
verify->>'celulares' from pago_online_sends order by started_at desc limit 10;`
(ninguna de las dos tiene celulares).

Marcha atrás: Apagado en el panel (deja de mandar y de frenar; las tiendas se
quedan con la última lista; para vaciarla en una tienda, «Vaciar la lista de la
tienda» en el panel, que manda `{"celulares": [], "correos": []}`). Revertir el código
basta; las tablas sobran y no molestan.

### 09-11-2026 · Cobertura del Master: Huaral y las demás provincias de Lima fuera de la capital quedan en «Agencia» también en el filtro (0327, MOM §19.0.4)

- Aplicar `db/migrations/0327_order_master_lima_provinces_agencia.sql`: crea
  `is_non_metro_lima_location`, la usa en el trigger `order_master_set_coverage`
  y recalcula las filas viejas (107 el 09-11-2026). `order_coverage_for` no cambia.
- Verificar: `select count(*) from order_master where coverage <> 'agencia' and
  is_non_metro_lima_location(province, district)` → 0; #KP204248 en «agencia».
- Smoke: `scripts/sql/order_master_lima_provinces_smoke.sql`.

### 09-11-2026 · Ubicación aproximada: la calle sin el nombre de pila, lo que dijo Google en la caché y la ficha que lo explica (0325, MOM §6.1 y §38)

**Migración 0325** (`db/migrations/0325_order_geocodes_google_said.sql`,
aditiva): cuatro columnas nullable en `order_geocodes` —`google_label`,
`google_route`, `google_number` y `approx_rule`— con sus `check` de rango. No
reescribe filas. **Aplicarla ANTES de desplegar** (no se aplica sola):

```bash
psql "$DATABASE_URL" -f db/migrations/0325_order_geocodes_google_said.sql
```

Se puede desplegar sin ella: el código guarda lo de la 0316 (reintenta el
upsert sin las columnas nuevas, sin volver a consultar a Google), la ficha usa
el texto sin la etiqueta de Google y el `otra_calle` viejo **no** se vuelve a
consultar hasta que la columna exista. Sin crons ni variables nuevas.

El caso (#KP204099, Kenku, Chiclayo): «Av. quiñones N° 546» contra «Av. José
Quiñones 546, Chiclayo» de Google (número de la cuadra). La reja de la calle
pedía cada palabra de Google y la clienta no escribió «José»: `otra_calle`, y
la ficha decía «Google no da el edificio de esa dirección».

- **La reja acepta el sufijo** (`approxStreetNameMatch`,
  lib/geocode-approx.ts): lo que la clienta escribió como calle (hasta la
  primera coma o el primer número, sin el tipo de vía) es el final del nombre
  de Google y tiene una palabra de 4 letras o más. Número y provincia,
  exactos como antes. «Av. Perú» sigue sin ser «Avenida Perú Libre». El
  edificio (`ROOFTOP`) nunca tuvo reja de la calle: no cambia.
- **Lo que dijo Google se guarda** en cada consulta, para la ficha y para
  repetir la cuenta sin consultar.
- **La ficha** (pestaña Chatby): «Google encontró: Av. José Quiñones 546,
  Chiclayo (punto de la cuadra). No se usó porque …», con cada motivo en
  palabras.
- **Se vuelve a mirar una vez.** Un `otra_calle` con la reja vieja
  (`approx_rule` null o 1) se vuelve a consultar UNA vez cuando la guía
  automática de Chatby vuelve a mirar el pedido (la pasada de la ubicación,
  cada 30 min, dentro de la ventana, con su tope). **Costo:** una consulta por
  cada fila así; el 09-11-2026 había **una** en toda la caché (#KP204099,
  todavía en Por confirmar · Sin llamar y dentro de las 72 h). El cupo de 400
  por día de Google Cloud y los topes de la pasada no cambian.

Qué mirar después: `select order_id, approx_kind, approx_rule, google_label
from order_geocodes where approx_rule is not null order by checked_at desc;`.
#KP204099 debería quedar `calle` (en Activo, con su guía si Aliclik la deja).

Marcha atrás: revertir el código basta (las columnas sobran y no molestan). Si
hace falta quitarlas: `alter table order_geocodes drop column google_label,
drop column google_route, drop column google_number, drop column approx_rule;`.

### 08-11-2026 · El GPS de la guía Aliclik en la ficha y «Usar este GPS» para clientas con entregas (sin migración, MOM §6.1 y §25)

**Sin migración, sin crons ni variables nuevas.** Se despliega y ya está.

El caso (owner): «solo aparece la anotación de que la guía fue generada, pero no
expone el GPS… estaría bueno mostrarlo para estos clientes recurrentes y usar la
misma GPS».

- **Actividad y «Salidas y guías».** Cada guía Aliclik dice «GPS enviado a
  Aliclik: -13.53382, -71.92565 · Ver en Maps» y, si se sabe, de dónde salió
  (pegado por una persona, WhatsApp, Google, aproximada, «GPS de la entrega de
  #X», la coordenada del pedido o el portal de Aliclik). Es el punto que Kapta
  le mandó a Aliclik, no el GPS del motorizado. Se lee al pintar, del hecho o de
  la guía del pedido (que la ficha ya leía en una sola consulta): **sale en los
  pedidos viejos sin rellenar nada** (#KP131756 incluido). Desde este despliegue
  `guide_registered` guarda además `payload.gps` (punto y origen).
- **«Usar este GPS»** en «Crear guía en Aliclik»: hasta tres pedidos entregados
  de la clienta (mismo celular, organización) con GPS de Aliclik y sin fallidos
  (intento no entregado, devuelta, rechazo en la puerta), el más reciente
  primero, con aviso ámbar si la dirección o el distrito no coinciden. Un clic
  llena «Ubicación»; la asesora cotiza y crea con todas las rejas de siempre. El
  servidor comprueba la entrega antes de dejar «GPS de la entrega de #X» en el
  hecho. La regla automática de la 0317 no cambia.

Medido el 08-11-2026 (solo lectura): 11.008 de 12.371 guías Aliclik tienen
coordenada guardada (1.363 sin ella, casi todas entradas por el reporte); de
321 pedidos en Por confirmar, 17 son de clientas con un GPS de entrega
reutilizable (8 de los 55 creados hoy).

### 08-11-2026 · Confirmación por Chatby: guía automática para clientas con entregas (0317, MOM §6.1 y §40)

**Migración 0317** (`db/migrations/0317_history_guide_auto.sql`, aditiva): una
columna, `chatby_auto_settings.history_guide_mode` (`apagado` / `simulacion` /
`activo`, nace `apagado`, con su `check`). Nada más: lo que decide la regla va
en `chatby_auto_checks.evidence.history_guide` y la guía deja el hecho
`chatby_history_guide`. Se puede desplegar **antes** de aplicarla: sin la
columna la pasada lo trata como Apagado y el panel muestra la fila bloqueada
(«Aún no está instalada en la base de datos»). **No se aplica sola**:

```bash
psql "$DATABASE_URL" -f db/migrations/0317_history_guide_auto.sql
```

Es un `alter table` chico sobre una tabla de una fila por organización. Sin
crons ni variables nuevas: corre en `/api/cron/chatby-autoconfirm`.

El caso: la clienta confirmó por Chatby y la guía no sale por la dirección
(`direccion_incompleta`, o `sin_ubicacion` porque Google no la ubica y no mandó
su ubicación), pero ya recibió en esa misma casa. Con el interruptor en Activo:

- **Califica** si, por el celular y en toda la organización, tiene al menos un
  entregado y ningún fallido (devuelto, anulado después de salir, un intento
  «No entregado» aunque luego se entregara, un rechazo en la puerta u otro
  pedido que salió y no llegó), el adelanto del §8 no la frena, y la dirección
  es la de un entregado del mismo distrito y provincia cuya guía tiene GPS
  (`geo_source = courier`; para Aliclik es el punto que Kapta le mandó y con el
  que se entregó, no el GPS del motorizado).
- **La guía va con ese GPS** por el camino de la ubicación de WhatsApp, con
  todas las rejas y el tope de 20 por día, y confirma con la guía creada.
- **Va antes de la pedida automática de 0318**: a la clienta que califica no se
  le escribe. Lo que no califica sigue exactamente como hoy.
- **Queda escrito**: el hecho «Guía con el GPS de una entrega anterior» con el
  pedido del GPS, el motivo de `guide_registered`, la nota del lead («…
  automáticamente (confirmó por Chatby · GPS de la entrega de #KP140751)») y
  la nota de la confirmación.

**Después de desplegar** (y de aplicar la 0317): Automatizaciones →
Confirmación → «Guía automática para clientas con entregas». Nace en
**Apagado**; el owner la quiere en Activo («directo en vivo») y se pone a mano.
Simulación sirve para ver antes cuántas habría creado (`historySimulated` en el
resumen del cron y `evidence.history_guide.outcome = habria_usado` en
`chatby_auto_checks`).

Medido el 08-11-2026 (solo lectura, 72 h): de 148 marcas por
`direccion_incompleta` / `sin_ubicacion(_cerrado)`, **una** habría calificado:
#AUR900480, con el GPS de #KP201632. #KP204102, el caso que lo motivó, **no**
entra: no tiene conversación en Chatby (`sin_conversacion`) y la regla solo
mira lo que la clienta confirmó.

### 08-11-2026 · Leads: «Cómo sale el pedido» no se repite ni vacía el panel de Aliclik (sin migración, MOM §25.2)

Reporte del owner: tras generar el pedido, el bloque «Cómo sale el pedido» se
veía repetido, el panel de Aliclik volvía vacío (sin coordenada, sin
cotización) al pulsar «Crear guía en Aliclik» y la guía no se creaba. La
tarjeta releía las opciones cada vez que el cajón recargaba el historial del
lead (sondeo de 12 s, volver a la pestaña, cualquier acción), aunque trajera lo
mismo; y cuando la primera lectura había fallado —el pedido recién generado aún
no está en el Master— el panel de Aliclik colgaba de otra posición del árbol,
así que al volver la lectura React montaba un panel nuevo y vacío. Ahora:

- Se relee solo si cambia el pedido o su guía, tras una acción o con el aviso
  de los paneles de pago; la relectura no borra lo que se ve mientras llega.
- El panel de Aliclik es uno solo, venga de las opciones o del historial: lo
  escrito sobrevive a las recargas. Un pedido distinto sí empieza en blanco.
- Si la lectura trae otro pedido, pide recargar la ficha una vez (antes, un
  bucle de recargas).
- Las tres opciones van en columna salvo en una tarjeta de ≥ 672 px (consulta
  de contenedor); en la media columna del cajón, tres en fila se leían como
  tres copias.

**Sin migración**, sin variables ni crons. Ninguna server action cambia. Nueva
devDependency `happy-dom` 20.14.6 (solo pruebas: `test/lead-post-order-drawer.test.ts`
monta el cajón con React); `pnpm-lock.yaml` y `package-lock.json` al día.

**Qué mirar después.** En Leads, generar un pedido, pegar la coordenada,
cotizar y escribir la nota; cambiar a WhatsApp y volver: todo sigue ahí y hay un
solo «Cómo sale el pedido». «Crear guía en Aliclik» deja «Guía de Aliclik ·
Creada» con el código. En los logs, `loadLeadPostOrderChoices` una vez por
apertura y por acción, no por cada recarga del cajón.

**Marcha atrás.** Revertir el commit; no escribe nada nuevo en la base.

### 08-11-2026 · Rastreo de Shalom: la fila va por cuándo se preguntó, la guía que Shalom no reconoce se ve y Cotejar Shalom reemplaza la guía muerta (0321 o sin migración, MOM §12)

**Migración 0321** (`db/migrations/0321_shalom_checked_at.sql`, aditiva): tres
columnas en `shipments` —`shalom_checked_at`, `shalom_not_found_since`,
`shalom_not_found_count` (nace 0)—, el índice de la fila
(`shipments_shalom_check_queue_idx`), el trigger de `updated_at` de la 0204 con
los tres sellos en su lista (no mueven `updated_at`, como `api_report_at`) y el
sello inicial `shalom_checked_at = last_report_at` en las guías Shalom vivas.
Se puede desplegar **antes** de aplicarla: sin las columnas el rastreo vuelve a
ordenar por `last_report_at` y sella solo las que contestaron (lo de hoy), y
Almacén y la Mesa de despacho no marcan ninguna guía, y ninguna guía cuenta
como muerta (Cotejar Shalom y el drawer, como hoy). **No se aplica sola**:

```bash
psql "$DATABASE_URL" -f db/migrations/0321_shalom_checked_at.sql
```

Toma un bloqueo corto sobre `shipments` (el `create or replace` del trigger y
el índice): mejor fuera de horario. Sin crons ni variables nuevas.

El caso: cada pasada de `/api/cron/shalom-reconcile` preguntaba por 250 de 367
guías (`cortadoPor: tiempo`) en el orden de `last_report_at`, y las 71 que
Shalom rechaza con `not_found` nunca contestan, así que nunca se movían:
encabezaban la fila en cada pasada y lo último de la fila —lo que más se movió—
no entraba.

- **Toda guía preguntada vuelve al final** (`shalom_checked_at`): contestara,
  no la encontrara, la rechazara por otra cosa o cayera el lote. Un 429 no sella
  (ese lote se repite). `last_report_at` sigue siendo solo cuándo contestó.
- **La racha de `not_found`**: suma uno por consulta; una respuesta la borra.
  Con **6 seguidas y 24 h** desde la primera es «Guía Shalom no reconocida»:
  en Almacén (la caja se detiene y dice qué hacer), en la Mesa de despacho
  («Paquetes sin ruta», chapa ámbar y la línea) y una vez por racha en la línea
  de tiempo (`guide_check`, `payload.motivo = rastreo_no_reconoce`). El motivo
  solo no anula ni cambia la guía, ni el estado del pedido.
- **Cotejar Shalom reemplaza la guía muerta** (las cajas sí salieron, con otra
  guía hecha a mano: #KP201035 tiene la 102321353 muerta y en Shalom Pro está
  la 102371814, «En destino»). Una guía viva «no reconocida» cuenta como
  muerta: su pedido (una sola muerta, ninguna otra salida viva, no finalizado)
  vuelve a ser candidato del cotejo, con las mismas reglas (mismo DNI, o
  celular y nombre; una sola guía posible; sin rivales) y la ventana desde la
  creación de la muerta. Si el listado la trae con **otro** código, no se
  reemplaza (es un código mal puesto). Con pareja segura, por el camino único
  de `register-guide.ts`: se anula la muerta en Kapta (sin llamar a Shalom; si
  era una salida «por definir» rellenada, vuelve a serlo y la nueva se escribe
  en la misma caja), se registra la del listado con su código y quedan un
  `guide_cancelled` («…no existe en Shalom (no encontrada en el rastreo);
  reemplazada por la guía … creada en Shalom Pro (Cotejar Shalom).») y el
  `guide_created`. Si registrar falla, la muerta vuelve a como estaba. Sin
  pareja, la muerta no se toca. Las guías muertas tampoco cuentan como
  «faltantes» al medir si el listado está entero.
- **El drawer no bloquea**: con una guía muerta, «Ya la creé en Shalom Pro» se
  deja usar, avisa en ámbar y anula la muerta en el mismo paso. «Crear guía»
  por API sigue frenado.

Medido el 08-11-2026 (solo lectura, sin la 0321 todavía): **69 pedidos no
finalizados** tienen una guía Shalom viva sin respuesta del rastreo desde antes
del 06-11 —la señal más cercana a «no reconocida» antes de la migración—; 38 de
ellos son las cajas de Breña («Listo para asignar», salida rellenada, todas con
DNI apuntado). Cuántos se arreglan depende del listado de Shalom Pro, que desde
aquí no se puede leer: los que tengan una guía hecha a mano para el mismo DNI.
La racha arranca al aplicar la 0321, así que las guías cuentan como muertas a
partir de **24 h y 6 consultas** después, y el cotejo las toma en su pasada
siguiente (8, 12, 16 o 20 h de Lima).

**Qué mirar después (con la 0321).**
- La bitácora `[shalom-reconcile]` dice `"fila":"shalom_checked_at"`. En dos
  pasadas todas las guías con identificador se preguntaron:
  ```sql
  select count(*) filter (where shalom_checked_at > now() - interval '70 minutes') as preguntadas_1h,
         count(*) as vivas
  from shipments
  where courier = 'shalom' and guide_code is not null
    and delivery_status not in ('entregado','anulado','transferido');
  ```
- Las rachas de `not_found` y las que ya son no reconocidas (pasado un día
  aparecen; las 38 de Breña tienen que estar):
  ```sql
  select guide_code, order_name, shalom_not_found_count, shalom_not_found_since, preparation_state
  from shipments
  where courier = 'shalom' and shalom_not_found_count > 0
  order by shalom_not_found_count desc;
  select count(*) from order_events
  where kind = 'guide_check' and payload->>'motivo' = 'rastreo_no_reconoce';
  ```
- Ningún pedido con dos avisos de la misma racha (cero filas):
  ```sql
  select shipment_id, payload->>'desde', count(*) from order_events
  where kind = 'guide_check' and payload->>'motivo' = 'rastreo_no_reconoce'
  group by 1, 2 having count(*) > 1;
  ```

- Los reemplazos de Cotejar Shalom (respuesta de `/api/cron/shalom-cotejo`:
  `conGuiaMuerta`, `reemplazados`, `detalle` con `resultado: "reemplazado"`):
  ```sql
  select o.order_name, e.guide_code as muerta, e.payload->>'reemplazada_por' as nueva, e.occurred_at, e.actor
  from order_events e join order_master o on o.order_id = e.order_id
  where e.kind = 'guide_cancelled' and e.payload->>'motivo' = 'guia_no_existe_en_shalom'
  order by e.occurred_at desc;
  ```
  Ningún pedido con dos salidas vivas de Shalom después de un reemplazo (cero
  filas):
  ```sql
  select order_id, count(*) from shipments
  where courier = 'shalom' and delivery_status in ('pendiente','en_ruta','por_preparar')
  group by 1 having count(*) > 1;
  ```

**Marcha atrás.** Revertir el commit: la fila vuelve a `last_report_at` y nada
más se reemplaza. Lo ya reemplazado queda como hecho (`guide_cancelled` y
`guide_created` en la línea de tiempo): se corrige a mano en la ficha. Las
columnas pueden quedarse (nadie más las lee). Para deshacer también el trigger,
volver a correr el `create or replace function public.shipments_touch_updated_at()`
de la 0204.

### 08-11-2026 · Reintentos Aliclik de Lima: «Pedir la ubicación por WhatsApp» (0324 o sin migración, MOM §9.5 y §40)

Elección del owner: «pedirla si la ventana está abierta». Cuando un reintento de
Lima llega a «Sin ubicación» (ni pin, ni pin de WhatsApp, ni edificio en Google)
y la clienta escribió en las últimas 23 h, Kapta le manda **un** mensaje por
Chatby pidiéndole su ubicación. Es una vez por reintento, nunca con el caso
tomado en Repro Lima ni si alguien del equipo ya le escribió. Con la ventana
cerrada no manda nada (no hay plantillas).

**Migración 0324** (`db/migrations/0324_lima_retry_chatby_ask.sql`, aditiva):
- la columna `lima_retry_auto_settings.chatby_ask_mode` (`apagado` |
  `simulacion` | `activo`, nace `apagado`);
- la tabla `lima_retry_chatby_asks`, el candado de «una vez por reintento».

Se puede desplegar **antes** de aplicarla: sin la columna la pasada lo trata
como Apagado y el panel muestra la fila bloqueada. Sin crons nuevos: corre en la
pasada de los reintentos (cada hora de 8:23 a 13:23). Usa `CHATBY_API_KEY`.

**Qué mirar después.**
1. Aplicar la 0324.
2. En Automatizaciones → «Ubicación por WhatsApp», poner «Pedir la ubicación por
   WhatsApp» en **Simulación**.
3. Un día después, revisar «Hoy y ayer»: «Habría pedido su ubicación por
   WhatsApp» o por qué no (ventana cerrada, equipo atendiendo…).
4. Si se ve bien, pasar a Activo. Cada mensaje queda en la Actividad del pedido.

**Marcha atrás.** Ponerlo en Apagado (inmediato). Revertir el commit también
basta; la columna y la tabla pueden quedarse.

### 08-11-2026 · Reintentos Aliclik de Lima: antes de Google, la ubicación que la clienta ya mandó por WhatsApp (sin migración, MOM §9.5)

Elección del owner para los reintentos sin pin: Google da el edificio en ~1 de
cada 6 pedidos de Lima. La pasada y «Aprobar» de Repro Lima leen la
conversación de Chatby de la clienta y usan su último pin de esta compra (la
misma regla de la guía de Chatby, §6.1). No le mandan nada. Si el mismo celular
tiene otro pedido creado entre este y el pin, no se usa. Orden: pin del pedido →
pin de WhatsApp → edificio en Google (con su candado).

**Sin migración** ni crons. Usa `CHATBY_API_KEY`, que ya está: sin ella no se lee
Chatby y todo sigue como antes. Una lectura de Chatby por pedido sin pin (caché
de 1 minuto).

**Qué mirar después.** En Repro Lima → Reintentos Aliclik, aprobar uno sin pin
cuya clienta mandó su ubicación por WhatsApp: el aviso dice «Con la ubicación que
mandó la clienta por WhatsApp» y el evento `lima_retry_approved` lleva
`coordinate_source: chatby`.

**Marcha atrás.** Revertir el commit (sin pin del pedido, vuelve a ir directo a
Google).

### 08-11-2026 · Ubicación por dirección en Lima: el mínimo de puntos «edificio» baja de 30 a 15 (sin migración, MOM §9.5)

Decisión del owner con la primera medición de Lima:
- 108 pedidos medidos; 17 con el edificio (ROOFTOP).
- Los 17 a 300 m o menos del pin real, con una mediana de 33 m y ninguno a más de 1 km.
- Con 7 días de pedidos y 150 consultas por día no se llega a 30.

El 90 % a 300 m o menos no cambia (`GEOCODE_LIMA_MIN_ROOFTOP`). El aviso de
muestra chica del piloto de Chatby (`GEOCODE_SMALL_SAMPLE`, 30) tampoco.

**Qué mirar después.** En Automatizaciones → «Ubicación por dirección», la
medición de hoy ya cumple B y el interruptor se puede encender. Encendido,
«Aprobar» y la pasada usan el edificio en Google para los reintentos sin pin.
Será cerca de 1 de cada 6.

**Marcha atrás.** Revertir el commit (el interruptor encendido vuelve a quedar
sin uso hasta que una medición tenga 30 puntos).

### 08-11-2026 · Repro Lima: el aviso de «Aprobar elegidos» agrupa por motivo y lleva a «Ubicación por dirección» (sin migración, MOM §9.5)

Pedido del owner. Al aprobar 22 reintentos, 21 repetían «Sin coordenada: la
ubicación por dirección (Google) está apagada…». Ahora hay una línea por motivo
con sus pedidos al final. Si Google está apagado o Lima no está medida, el aviso
lleva el enlace a Automatizaciones → «Ubicación por dirección».

**Sin migración**, sin crons ni variables. Solo cambia el aviso.

**Qué mirar después.** Aprobar varios sin coordenada: el aviso dice el motivo
una vez, «Pedidos (N): …», y el enlace abre la sección de Automatizaciones.

**Marcha atrás.** Revertir el commit.
### 08-11-2026 · El agente de IA hace notas, WhatsApp y guías de Aliclik (0323, MOM §42.9)

**Aplicada en producción el 08-11-2026.** El agente (Grok) deja notas en el
pedido, le escribe a la clienta por WhatsApp (solo dentro de las 24 h) y crea
la guía de Aliclik por el mismo camino que el botón. Las notas van solas; el
WhatsApp y las guías, con un interruptor por organización Apagado / Simulación
/ Activo que **nace en Simulación**, con topes de 20 WhatsApp y 10 guías por
día de Lima. `leer_conversacion` lee también Chatby. Sin variables ni crons
nuevos (Chatby usa `CHATBY_API_KEY`; la guía, `ALICLIK_WRITE_ENABLED`, como el
botón).

1. **Migración `0323_agent_actions.sql`**, a mano, ANTES del código (aditiva,
   sin llaves foráneas, idempotente, sin `drop`):
   - tabla `agent_action_settings` (por organización: posición de WhatsApp y
     de guías, Simulación de fábrica, y sus topes con rango);
   - tabla `agent_actions` (cada acción del agente: qué, sobre qué pedido,
     origen, estado, texto, código de la vista previa como sha256);
   - las dos con RLS y solo para `service_role`, sin borrar.
2. Comprobar:
   ```sql
   select to_regclass('public.agent_action_settings'), to_regclass('public.agent_actions');
   select has_table_privilege('authenticated', 'public.agent_actions', 'select');  -- false
   select has_table_privilege('service_role', 'public.agent_actions', 'delete');   -- false
   ```
3. Desplegar el código. **Sin la migración**, las herramientas de escritura
   contestan que falta la 0323 y la tarjeta del Conector de IA lo dice; las de
   lectura siguen igual.
4. En Automatizaciones › Conector de IA, en el token de Grok: «Cambiar
   herramientas» y marcar las tres que hacen cambios. Probar con Grok:
   - una nota en un pedido de prueba (sale en su Actividad como «Agente de IA»);
   - un WhatsApp pedido en el chat: vista previa, aprobar, confirmar;
   - con el interruptor en Simulación, uno «por su cuenta» queda «Simulada (no
     se hizo)» en «Lo que hizo el agente».

**Marcha atrás.** Poner WhatsApp y guías en Apagado, o quitarle al token las
herramientas que hacen cambios, o revocarlo: el agente deja de hacer en el
acto. Las tablas pueden quedarse: sin código que las use, nadie escribe.

### 08-11-2026 · «Lima trabados» en Repro Lima (sin migración, MOM §9.6)

**Sin migración.** No hay tablas, columnas, índices, crons ni variables
nuevos: la 0320 queda libre. La bandeja es una lectura de lo que Repro Lima ya
trae: `order_master` con una columna más en el `select`
(`dispatch_scheduled_on`, de la 0267) y la misma lectura de `shipments` de
«Sale a reparto» (por `order_id`, en lotes, con `shipments_order_idx`)
ampliada a lo En curso que no estaba en una caja vigente, con sus ítems de caja
(`dispatch_item_active_shipment_uniq`) y cajas por `id`. Ninguna subconsulta
por fila.

Pedido del owner: los pedidos de Lima quietos en Preparación, Por despachar o
En curso más de lo que deberían (Por despachar y En curso, los que más
importan), sin liquidación ni cierre.

- **Dónde:** Repro Lima, bajo «Sale a reparto». Una tarjeta por motivo con su
  cifra; tocarla (o «Ver la lista») abre la lista: pedido, cliente, courier,
  estado, días trabado, motivo y siguiente paso con su responsable (Almacén,
  Operaciones o Asesora). La fila abre la ficha en Operar. El motivo va en la
  URL (`?trabado=armado_sin_caja`, `?trabado=todos`).
- **Las reglas** (`lib/lima-stuck.ts`, umbrales en días de reparto completos,
  lunes a sábado): Por despachar sin caja, tomado por Grupo GF sin caja, en una
  caja vieja, sin condiciones de Grupo GF o sin recojo del courier (1 día);
  En curso con Grupo GF sin resultado del motorizado (2), courier externo sin
  resultado (3; Tanders 1), «entregado» del courier sin cerrar (1), novedad con
  la clienta (1, asesora), retorno sin llegar (3); Preparación sin rótulo, sin
  armar o con incidencia (1) y sin rótulo de más de 30 días (asesora). Fuera:
  Por reprogramar Lima, Agencia, Swayp programada, Por cerrar y Finalizado.

**Qué mirar después.**
- Que la página de Repro Lima no se haga más lenta: la lectura de `shipments`
  sube de ~1.000 a ~1.350 pedidos (en lotes por `order_id`). En los logs de
  Supabase, las consultas a `shipments` con `order_id=in.(…)` no deben
  aparecer entre las lentas:
  ```sql
  select calls, round(mean_exec_time::numeric, 1) as ms, left(query, 120)
  from pg_stat_statements where query ilike '%from "public"."shipments"%order_id%'
  order by mean_exec_time desc limit 10;
  ```
- Que las cifras cuadren con la base. Los de Por despachar armados que no están
  en ninguna caja (≈ «Armado sin caja» + «Grupo GF no lo puede llevar» +
  «Grupo GF lo tomó…»):
  ```sql
  select count(*) from order_master m
  where m.coverage = 'lima' and m.macro_stage = 'por_despachar'
    and m.macro_since < now() - interval '2 days'
    and not exists (select 1 from shipments s join dispatch_manifest_items i on i.shipment_id = s.id and i.removed_at is null
                    where s.order_id = m.order_id);
  ```
  Y los «entregado» de Tanders sin cerrar:
  ```sql
  select m.order_name, m.macro_since::date from order_master m join shipments s using (order_id)
  where m.coverage = 'lima' and m.macro_stage = 'en_curso' and s.courier = 'tanders'
    and s.delivery_status = 'en_ruta' and s.reported_status = 'DELIVERED' order by 2;
  ```

**Marcha atrás.** Revertir el commit. No escribe nada, así que no hay datos que
limpiar.

### 08-11-2026 · Conector de IA: conectar Grok con OAuth, sin copiar tokens (0319, MOM §42.8)

**Aplicada en producción el 08-11-2026.** Grok Bot guardó el token de Kapta
como secreto, pero no tuvo cómo mandarlo en la cabecera del conector, y pidió
OAuth. Ahora el agente agrega el conector por su dirección (`/api/mcp`) y Kapta
le pide permiso a una persona con `automations.manage`: tiendas, herramientas
y «Permitir». Sin variables ni crons nuevos.

1. **Migración `0319_agent_oauth.sql`**, a mano, ANTES del código (aditiva,
   sin llaves foráneas, idempotente, sin `drop`):
   - tabla `agent_oauth_clients` (registro dinámico: nombre y redirect_uris);
   - tabla `agent_oauth_codes` (códigos de un solo uso, 10 minutos, su sha256
     y el desafío PKCE);
   - columna `agent_tokens.oauth_client_id`;
   - las dos tablas con RLS y solo para `service_role`, sin borrar.
2. Comprobar:
   ```sql
   select to_regclass('public.agent_oauth_clients'), to_regclass('public.agent_oauth_codes');
   select column_name from information_schema.columns where table_name = 'agent_tokens' and column_name = 'oauth_client_id';
   select has_table_privilege('authenticated', 'public.agent_oauth_codes', 'select');  -- false
   ```
3. Desplegar el código. **Sin la migración**, el registro y el canje
   contestan 503 y la página de permiso lo dice; el token manual y las
   herramientas siguen igual.
4. Probar desde Grok Bot: «agrega el conector MCP https://<dominio>/api/mcp».
   Grok abre Kapta; elegir tiendas y herramientas y pulsar «Permitir». La
   conexión aparece en Automatizaciones › Conector de IA como un token más.

**Marcha atrás.** Revocar la conexión en Conector de IA (el agente deja de
entrar en el acto). Las tablas pueden quedarse: sin código que las use, nadie
se registra ni canjea.
### 08-11-2026 · Leads: la reserva por cita se suelta sola a las 2 h o cuando la clienta vuelve a escribir (0322, MOM «Bloques por asesora»)

**Migración 0322** (`db/migrations/0322_lead_appointment_release.sql`): solo
`create or replace` de `lead_routing_scope`, con los mismos permisos
(`service_role`), `stable`, `security invoker` y `search_path` de la 0312. Sin
tablas, columnas, índices ni datos nuevos; no cambia ninguna fila. **No hay
código que desplegar**: la regla vive en la base (el espejo puro
`lib/lead-appointment-hold.ts` no lo lee ninguna pantalla). Se aplica a mano,
cuando el owner decida:

```bash
psql "$DATABASE_URL" -f db/migrations/0322_lead_appointment_release.sql
```

Decisión del owner (opción c): la reserva de un lead a la asesora que agendó
«volver a llamar» se suelta en **cualquiera** de dos casos: (1) pasaron **2
horas** desde la hora de la cita, se haya llamado o no; (2) la clienta
escribió por WhatsApp **después** de que se agendó (`leads.last_inbound_at`
posterior al `occurred_at` de la llamada que la agendó). Suelta, el lead sigue
el reparto normal (su bloque, el respaldo, la reserva de 10 min de quien lo
abra). La cita queda: `lead_calls`, `next_followup_at`, intentos y Por llamar
no cambian. Caso real: Antu Cruz agendó a las 10:00 y la reserva nunca se
soltó.

**Al aplicarla, se sueltan de golpe ~388 leads** (medido el 08-11-2026 ~16:00
UTC, sin aplicar: 406 leads abiertos reservados por cita en 2 tiendas; 388 con
la cita vencida hace más de 2 h —6 de las últimas 24 h, 16 de la última
semana, 366 de antes—; 0 adicionales hoy por un mensaje de la clienta: los 66
que escribieron después de agendar ya tenían la cita vencida). De Antu Cruz,
12 de sus 14. Pasan a verse en la cola de la asesora de su bloque —casi todos
en Recuperación— y dejan de mostrarse «Sin acceso» a las demás. No entran a
Por llamar por esto: esa cola sigue con sus propias reglas (0289/0291).

**Rendimiento.** Se conserva todo lo de la 0312: las dos ramas `union all`,
los índices y el plan de `calls` (Index Only Scan de
`lead_calls_call_lead_idx`). Lo único nuevo es un `max()` más en `calls` sobre
las mismas filas y dos comparaciones por lead ya leído; no se lee ninguna
tabla más, así que no hay filtro sargable ni índice que agregar. Medido en una
base local con 60.000 leads (12.000 en cola) y 40.000 llamadas: los mismos
85.564 bloques que la 0312 para la cola entera, y el `exists` de la asesora
habilitada se sigue evaluando una vez por llamada (en una subconsulta con
`offset 0`).

**Qué mirar después.**
- Citas que todavía reservan (debería quedar solo lo agendado para dentro de
  poco o con la hora pasada hace menos de 2 h):
  ```sql
  select count(*) filter (where l.next_followup_at > now() - interval '2 hours') as aun_reservan,
         count(*) filter (where l.next_followup_at <= now() - interval '2 hours') as sueltas_por_hora
  from leads l
  where l.category in ('open','hot') and l.next_followup_at is not null
    and exists (select 1 from lead_calls c where c.lead_id = l.id and c.kind = 'call'
                and c.vendedora is not null and c.next_followup_at = l.next_followup_at);
  ```
- Que `lead_routing_scope` siga en ~80 ms de media en Query Performance.

**Marcha atrás.** Volver a aplicar el cuerpo de la 0312
(`psql "$DATABASE_URL" -f db/migrations/0312_lead_routing_scope_perf.sql`; sus
índices ya existen y el resto es idempotente) y revertir el commit.

### 08-11-2026 · Confirmación por Chatby: pide sola la dirección o la ubicación y vuelve a intentar la guía (0318 o sin migración, MOM §6.1)

**Migración 0318** (`db/migrations/0318_chatby_auto_ask.sql`, aditiva): una
columna, `chatby_auto_settings.ask_mode` (`apagado` | `simulacion` |
`activo`, nace `apagado`). Se puede desplegar **antes** de aplicarla: sin la
columna la pasada lo trata como Apagado y el panel muestra la fila bloqueada
(«Aún no está instalada en la base de datos»). Lo demás va en lo que ya
existe: la marca en `chatby_auto_checks.evidence` (`asked_at`, `held_at`,
`auto_asks`, `corrected_at`, `auto_ask_skip`, `reply_incomplete_at`), el
mensaje en `order_events` (`chatby_message`, `payload.auto = true`) y la
dirección corregida en `order_geo_overrides`. Sin crons ni variables nuevas.

```bash
psql "$DATABASE_URL" -f db/migrations/0318_chatby_auto_ask.sql
```

Pedido del owner: «si se tiene la confirmación del cliente por Chatby y la
generación de la guía falla porque Google Maps no encuentra la ubicación, va a
pedir ubicación en automático… si falla porque la dirección está incompleta, va
a pedir la dirección completa, y con eso Google Maps se va a volver a ejecutar».

- **A. Google no la encuentra** (`sin_ubicacion`): la pasada de cada 10 min le
  pide su ubicación actual (el texto del botón de la ficha). Cuando la manda,
  la guía sale con esa ubicación (sin Google) y confirma. También a lo que ya
  estaba `sin_ubicacion` en la ventana y nadie le pidió.
- **B. Dirección incompleta** (`direccion_incompleta`): le pide la dirección
  completa (sin número de casa: «la calle, el número y una referencia»; un
  mercado, cruce, km o seña: la ubicación primero o la calle y el número). Si
  responde con su ubicación → guía con ella. Si escribe una dirección completa
  → se guarda como dirección corregida (`order_geo_overrides`, solo la
  dirección, nota «Dirección completada por la clienta en Chatby»), Google la
  vuelve a buscar: la encuentra → guía y confirma; no → `sin_ubicacion` y le
  pide la ubicación («No logramos ubicar esa dirección en el mapa…»). Si sigue
  incompleta → para la asesora, sin otra pedida.
- **Límites:** un mensaje de dirección y uno de ubicación por pedido, como
  mucho. **Lo que manda es la ventana de 24 h de Meta desde el último mensaje
  de la clienta** (corrección del owner), no la edad del pedido: solo se manda
  si ese mensaje tiene menos de **23 h** (1 h de margen); cerrada, no se manda
  y la marca dice `ventana_cerrada` («La ventana de 24 h de WhatsApp está
  cerrada…»). Lo que quedó para la asesora por la dirección o la ubicación se
  sigue mirando pasadas las 72 h del pedido mientras la clienta haya escrito
  hace menos de 24 h (misma búsqueda y mismo tope; si no escribió, se deja de
  mirar como antes). Nunca si una persona del equipo ya le escribió (ficha o
  Chatby), ni con envío programado, lista de pago adelantado, Shalom o un
  pago; solo en Por confirmar de Provincia COD. Mismo envío que la ficha (bot
  en pausa 60 min). Sin lecturas de Chatby de más: la misma pasada y su tope.
- **La ficha:** «Kapta le pidió la ubicación: Hoy 10:05 · esperando
  respuesta…»; el botón manual sigue.

**Después de desplegar (y aplicar la 0318):** el interruptor nace en Apagado.
Ponerlo en Simulación o Activo en Automatizaciones → Confirmación → «Pedir sola
la dirección o la ubicación» (Activo pide confirmación).

**Qué mirar después.**
- Lo que Kapta pidió sola, por clase, y lo que dejó de pedir y por qué:
  ```sql
  select payload->>'ask' as ask, payload->>'purpose' as purpose, count(*), max(occurred_at)
  from order_events
  where kind = 'chatby_message' and payload->>'auto' = 'true'
    and occurred_at > now() - interval '2 days'
  group by 1, 2;
  select reason, evidence->'auto_ask_skip'->>'reason' as no_pidio, count(*)
  from chatby_auto_checks
  where outcome = 'para_asesora' and evidence ? 'auto_ask_skip'
  group by 1, 2 order by 3 desc;
  ```
- Ningún pedido con dos mensajes automáticos de la misma clase (tiene que
  devolver cero filas):
  ```sql
  select order_id, payload->>'purpose' as purpose, count(*)
  from order_events
  where kind = 'chatby_message' and payload->>'auto' = 'true'
  group by 1, 2 having count(*) > 1;
  ```
- En Simulación, lo que habría pedido (`auto_asks` con `mode = simulacion`), y
  en la respuesta del cron `asksSimulated` / `asksSent` / `addressesCorrected`:
  ```sql
  select reason, count(*) from chatby_auto_checks
  where evidence->'auto_asks' @> '[{"mode":"simulacion"}]' group by 1;
  ```
- Las direcciones que completó la clienta y cómo terminaron (confirmado con
  guía, o `sin_ubicacion` con la ubicación pedida):
  ```sql
  select c.order_id, c.outcome, c.reason, c.guide_state, c.evidence->>'corrected_at' as corregida
  from chatby_auto_checks c where c.evidence ? 'corrected_at' order by c.checked_at desc limit 30;
  select order_id, note from order_events where kind = 'confirmation_contact' and source = 'chatby'
    and note like '%la dirección que completó por Chatby%' order by occurred_at desc limit 20;
  ```
- Que las lecturas de Chatby por pasada no suban de 20 + 10 + 10 + 10, y los
  pedidos de más de 72 h que se siguen mirando por la ventana de la clienta:
  ```sql
  select c.reason, count(*) from chatby_auto_checks c join order_master m using (order_id)
  where c.outcome = 'para_asesora' and c.reason in ('sin_ubicacion', 'direccion_incompleta')
    and m.order_created_at < now() - interval '72 hours' and c.checked_at > now() - interval '1 hour'
  group by 1;
  ```

**Marcha atrás.** Automatizaciones → «Pedir sola la dirección o la ubicación»
→ **Apagado** (o `update chatby_auto_settings set ask_mode = 'apagado';`). Deja
de mandar en la pasada siguiente; lo ya enviado queda en la Actividad y las
direcciones corregidas siguen en «Corregir ubicación» (se quitan desde la
ficha). La columna no estorba aunque se revierta el código.

### 08-11-2026 · Repro Lima: «Aprobar» con la ubicación de Google (mismo candado) y el courier exacto en el filtro (sin migración, MOM §9.5)

Dos pedidos del owner.

**«Aprobar» de los reintentos Aliclik.** Al aprobar 19 reintentos salieron 19
«Este pedido no tiene coordenada…». «Aprobar» ahora busca la coordenada con la
misma regla que la pasada automática (`locateRetryOrder`,
`lib/lima-retry-location.ts`): el pin del pedido o, sin pin, el **edificio** en
Google. Lo segundo solo si:
- el interruptor «Usar la ubicación por dirección (Google)» de Automatizaciones
  está encendido;
- la clave está;
- la última medición de Lima cumple B.

Si no, dice por qué en una línea corta y no cotiza. El 08-11-2026 el
interruptor nunca se había encendido y Lima nunca se había medido (no hay filas
en `lima_retry_auto_settings` ni en `geocode_pilot_runs`).

**Filtro «Courier» de Repro Lima.** Cada courier lleva debajo su detalle: el
motorizado de la última caja de Grupo GF («Grupo GF · Alexis») o el transporte
de la última guía Aliclik («Aliclik · AUTOECOM»). La fila lo repite bajo la
venta.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.
«Aprobar» suma, por pedido sin coordenada, la lectura del interruptor y de la
última medición, y una consulta a Google con la caché `order_geocodes` solo si
el candado lo deja. Repro Lima suma tres lecturas por carga para el detalle:
- las salidas Aliclik y propias;
- sus ítems de caja;
- sus cajas.

**Qué mirar después.** Para que «Aprobar» use Google:
1. En Automatizaciones, pulsar «Medir la ubicación por dirección en Lima».
2. Si cumple B, encender el interruptor.
3. Aprobar un reintento sin coordenada: el aviso dice «Con la ubicación por
   dirección (Google, edificio)».

Mientras el interruptor siga apagado, cada reintento sin coordenada dice «Sin
coordenada: la ubicación por dirección (Google) está apagada o Lima no está
medida…».

**Marcha atrás.** Revertir el commit.

### 08-11-2026 · Confirmación por Chatby: pedir la ubicación desde el drawer y releer cuando la clienta la manda (sin migración, MOM §6.1)

**Sin migración.** La marca de «se le pidió» va en la columna que ya existe
(`chatby_auto_checks.evidence`: `asked_at` y `held_at`); no hay columnas,
estados, crons ni variables nuevas. La 0318 queda libre.

Pedido del owner: que la ficha le pida la ubicación a la clienta cuando
confirmó por Chatby pero la dirección está incompleta o Google no la encuentra,
y que Kapta la lea cuando llegue.

- **El aviso** en la pestaña «Chatby» del drawer (tono `warn`), solo si la
  marca del pedido es `para_asesora` por `direccion_incompleta`,
  `sin_ubicacion` o `sin_ubicacion_cerrado` y sigue en Por confirmar («Sin
  llamar» / «Por confirmar») de Provincia COD: «La clienta confirmó, pero la
  dirección está incompleta» / «… pero Google no encuentra la dirección», por
  qué y qué pasa después. La marca se lee al cargar la conversación y solo para
  esos pedidos (una lectura chica por la llave primaria).
- **«Pedir ubicación por WhatsApp»**: el mensaje viene escrito y se puede
  editar; sale por el mismo envío que «Responder por WhatsApp» (24 h de
  WhatsApp, el bot en pausa 60 min, `master.edit`). Con `sin_ubicacion…` pide
  **solo la ubicación actual de WhatsApp**; con `direccion_incompleta`, la
  calle, el número y una referencia **solo si falta el número de la casa**
  (calle sin número, «s/n», «sin número»); si es un mercado, un cruce, un
  kilómetro o una seña, también solo la ubicación. Queda el hecho
  `chatby_message` con `payload.purpose = pedir_ubicacion`. Cualquier mensaje
  desde la ficha a un pedido con el aviso guarda `evidence.asked_at`.
- **La relectura**, dentro de la pasada que ya mira la ubicación (cada 10 min,
  `recheck_minutes`, 72 h, hasta 10 por pasada en esta búsqueda): lo que quedó
  por `direccion_incompleta` / `sin_ubicacion_cerrado` y **se le pidió** vuelve
  a leerse; sin un mensaje nuevo de la clienta desde que quedó para la asesora
  no se evalúa nada. Si lo último que mandó es su **ubicación** (las reglas del
  pin de siempre: de la clienta, en el Perú, de esta compra), la confirmación
  vale aunque la dirección escrita esté incompleta y la guía va con esa
  ubicación, por el pin respaldado de Aliclik y todas las rejas. Una
  **dirección escrita** pasa por `direccionCompleta` y `addressMatchesOrder`
  como hoy. `sin_ubicacion` se sigue mirando como antes.

**Qué mirar después.**
- Que las pedidas queden marcadas y se relean:
  ```sql
  select reason, count(*) filter (where evidence->>'asked_at' is not null) as pedidas, count(*)
  from chatby_auto_checks where outcome = 'para_asesora'
    and reason in ('direccion_incompleta', 'sin_ubicacion', 'sin_ubicacion_cerrado')
  group by 1;
  select order_id, occurred_at, payload from order_events
  where kind = 'chatby_message' and payload->>'purpose' = 'pedir_ubicacion' order by occurred_at desc limit 20;
  ```
- En la respuesta del cron `chatby-autoconfirm`, ítems `step = "ubicacion"` con
  `outcome = "sin_respuesta"` (se leyó, la clienta no escribió) o `confirmado`;
  las confirmaciones con pin dicen en la nota «… y su ubicación de WhatsApp (la
  dirección escrita estaba incompleta).»:
  ```sql
  select order_id, note from order_events where kind = 'confirmation_contact' and source = 'chatby'
    and note like '%su ubicación de WhatsApp%' order by occurred_at desc limit 20;
  ```
- Que las lecturas de Chatby por pasada no suban de 20 + 10 + 10 + 10 (la
  confirmación y las tres búsquedas de la pasada de la ubicación).
- Abrir un pedido con el aviso en el teléfono: el aviso y el botón caben sin
  desplazar de lado; con la ventana de 24 h cerrada, dice «Pídesela con una
  plantilla desde Chatby».

**Marcha atrás.** Revertir el commit: el aviso desaparece y las marcas con
`direccion_incompleta` vuelven a ser finales (la pasada ignora `asked_at`). No
hay nada que deshacer en la base; para limpiar la marca, si se quiere:
```sql
update chatby_auto_checks set evidence = evidence - 'asked_at' - 'held_at' where evidence ? 'asked_at';
```
Los pedidos confirmados con la ubicación de la clienta son confirmaciones y
guías normales: quedan como están.

### 08-11-2026 · Confirmación por Chatby: prueba de ubicación aproximada (Apagado/Simulación/Activo) (0316, MOM §6.1 y §40)

Cambio aprobado por el owner: «Aceptar ubicación aproximada en la calle
correcta». La guía automática del que confirmó por Chatby solo aceptaba de
Google el edificio (`ROOFTOP`); con el número de la cuadra
(`RANGE_INTERPOLATED`) el pedido quedaba «sin ubicación» y el punto ni se
guardaba (#KP204092, «Jirón José Olaya 245», Huamanga; hoy hay 5 filas así en
`order_geocodes`). Ahora ese punto se puede probar si, además del candado de
siempre, es la **misma calle, el mismo número y la misma provincia** del
pedido (`geocodeApproxStreet`, `lib/geocode-approx.ts`).

- **Tres posiciones por organización** en Automatizaciones → Confirmación,
  junto a los dos interruptores de Chatby (`chatby_auto_settings.approx_mode`,
  nace `apagado`):
  - **Apagado**: lo de hoy.
  - **Simulación**: guarda el punto en `order_geocodes` (`approx_kind =
    'calle'`, `approx_latitude/longitude`, `approx_mode = 'simulacion'`) y el
    pedido queda para la asesora exactamente como hoy (`sin_ubicacion`, sin
    guía ni confirmación).
  - **Activo**: la guía automática lo usa por el mismo camino que el edificio
    y deja «coordenada: dirección en Google (aproximada en la calle)» en
    `guide_detail`; `approx_used_at` queda marcado.
- **«Prueba de ubicación aproximada»**, debajo de la fila: «N pedidos medidos ·
  M a menos de 150 m · distancia típica X m» (mediana) y la tabla Pedido /
  Dirección / Punto aproximado / Dónde estuvo el motorizado / Distancia. La
  distancia (haversine) es contra la coordenada de la guía de Aliclik ya
  entregada o intentada, la que el Master toma como «lo que el courier
  geolocalizó» (`geoPin`). Se calcula **al abrir el panel**: tres lecturas
  chicas (los puntos aproximados de la org, como mucho 200, con su índice
  parcial; su `order_master`; sus `shipments` de Aliclik). Sin cron.
- **Límite de la medición.** Aliclik devuelve en su reporte la coordenada que
  le mandó Kapta (de las 21 guías creadas con el edificio de Google, 19 la
  tienen a 5 m o menos y 2 a ~33 m, entregadas incluidas): no trae el GPS del
  motorizado. Por eso una guía creada con el propio punto aproximado (Activo)
  dice «Es el punto que mandó Kapta: no mide» y no entra en la cuenta. La
  medición útil sale de la **Simulación**, donde la guía la crea la asesora
  con su propio pin.
- Una fila vieja con la cuadra y sin veredicto de la calle se vuelve a
  consultar **una vez** en Simulación o Activo (hoy, como mucho esas 5): gasta
  del cupo de 400 de Google, nada más. Los reintentos de Lima no piden el
  punto aproximado y no cambian. Sin línea en el resumen de Telegram (es por
  tienda y de ventas: no tenía un enganche limpio).

**Migración `0316_chatby_approx_location.sql`**, a mano y ANTES del código
(aditiva: una columna en `chatby_auto_settings` con su `check`, seis en
`order_geocodes` con sus `check` y un índice parcial; no reescribe filas).
Sin ella el código funciona como Apagado: la fila dice «Aún no está instalada
en la base de datos», la acción contesta «Falta la migración 0316» y la
caché guarda lo de siempre. Smoke: `scripts/sql/chatby_approx_location_smoke.sql`
(en `scripts/verify-db.sh`). Sin crons ni variables nuevas.

**Qué mirar después.**
- Que la posición nazca en Apagado y el historial registre el cambio:
  ```sql
  select org_id, approx_mode from chatby_auto_settings;
  select * from automation_switch_events where automation = 'chatby_auto_approx' order by occurred_at desc limit 5;
  ```
- Con Simulación puesta, que aparezcan puntos y que los pedidos sigan en
  Por confirmar «sin ubicación» como antes:
  ```sql
  select g.approx_kind, g.approx_mode, count(*) from order_geocodes g
  where g.approx_checked_at is not null group by 1, 2;
  select c.outcome, c.reason, count(*) from chatby_auto_checks c
  join order_geocodes g using (order_id) where g.approx_kind = 'calle' group by 1, 2;
  ```
- En los logs del cron `chatby-autoconfirm`: `[geocode-auto]` con `approx`
  y `[chatby-aprox]` con `habria_confirmado`; en la respuesta, `approxSimulated`
  y `approxUsed`. En Activo, `guide_detail` = «coordenada: dirección en Google
  (aproximada en la calle)».
- Abrir Automatizaciones en el teléfono: la tabla pasa a tarjetas y la página
  no se desplaza de lado.

**Marcha atrás.** Poner la posición en Apagado (inmediato, sin deploy): la
pasada vuelve a aceptar solo el edificio. Revertir el commit quita la fila y la
prueba; las columnas de la 0316 pueden quedarse (nadie más las lee). Para
quitarlas:
```sql
alter table chatby_auto_settings drop constraint if exists chatby_auto_settings_approx_mode_check;
alter table chatby_auto_settings drop column if exists approx_mode;
drop index if exists order_geocodes_approx_idx;
alter table order_geocodes drop constraint if exists order_geocodes_approx_point_check,
  drop constraint if exists order_geocodes_approx_kind_check,
  drop constraint if exists order_geocodes_approx_mode_check,
  drop column if exists approx_kind, drop column if exists approx_latitude,
  drop column if exists approx_longitude, drop column if exists approx_mode,
  drop column if exists approx_checked_at, drop column if exists approx_used_at;
```
Las guías creadas en Activo con el punto aproximado son guías normales de
Aliclik: no se deshacen solas (se ven por su `guide_detail`).

### 08-11-2026 · Confirmación por Chatby: direcciones con número sin «calle» y lotes cortos cuentan como completas (sin migración, MOM §6.1)

Cambio aprobado por el owner. La confirmación automática por Chatby dejó 88
pedidos «direccion_incompleta» en 3 días (103 en los últimos 4 al cerrar el
cambio) porque `direccionCompleta` pedía la palabra de la vía («calle», «Jr.»,
«Av.», «Mz/Lt»…) **y** el número: «antenor orrego 341» o «Urb Quinta Tristán
T 13» quedaban para la asesora aunque el courier las encuentra.

- **Ahora también es completa** (`direccionCompleta`, `lib/chatby-autoconfirm.ts`,
  pura): el nombre de la calle y su número sin «calle» («Sucre 116A», «Jorge
  chavez #212», «Chile y Venezuela 154», «Pasajr los heroes 211»), y la
  urbanización, AA.HH., APV, asociación o calle con su código corto de manzana
  y lote («Juana Blanco b6», «Apvis Nuevo Horizonte A-20», «Ah camino del solar
  BN 17», «MZ alote11»). La regla de antes (vía + número, o manzana y lote) no
  cambia: nada que hoy se confirmaba deja de confirmarse.
- **Sigue incompleta**: mercados y puestos, el cruce como dirección («Entre …
  y …», «intersección»), «s/n» / «S N» / «sin número», la calle sola, las señas
  sin número, lo que no es una dirección, las agencias (también «Shalon») y los
  números que son de otra cosa: km, puesto, puerta, piso, sector, celular,
  año, fecha, etapa, cuadras. «Magisterial III y 501» queda para la asesora.
- **La guía no cambia**: sin ubicación de WhatsApp, la coordenada sigue
  pidiendo el edificio en Google (`ROOFTOP`) y todas las rejas de Aliclik. Lo
  que pase este punto y no tenga edificio queda `sin_ubicacion`, como hoy.
- **Repaso sobre los 103** (solo lectura, la función nueva sobre
  `order_master.address`): **42 habrían pasado** el punto de la dirección
  (#AUR900439, #KP202490, #KP202589, #KP202598, #KP202620, #KP202669,
  #KP202700, #KP202770, #KP202890, #KP202899, #KP202956, #KP202973, #KP202983,
  #KP203031, #KP203043, #KP203068, #KP203083, #KP203084, #KP203087, #KP203181,
  #KP203296, #KP203333, #KP203365, #KP203400, #KP203457, #KP203458, #KP203535,
  #KP203575, #KP203583, #KP203619, #KP203639, #KP203644, #KP203649, #KP203656,
  #KP203664, #KP203676, #KP203686, #KP203784, #KP203978, #KP204000, #KP204029,
  #KP204059); 60 siguen incompletos, entre ellos todos los mercados, cruces,
  km, «s/n», calles sin número y agencias. El #KP203824 («Av. Pedro de Osma 428
  …») ya era completo con la regla de antes: lo detuvo la dirección del
  mensaje. **Esos pedidos no se vuelven a leer** (`para_asesora` es final): la
  regla vale para lo que entre desde el despliegue.

**Sin migración**, sin crons ni variables. No es macro resolución:
`MOM_RESOLUTION_VERSION` no sube y no se recalcula ninguna fila. Carga: la
misma pasada de siempre, cada 10 minutos; solo cambia una función pura sobre
un texto.

**Qué mirar después.**
- Los motivos de la pasada desde el despliegue: «direccion_incompleta» debería
  bajar a cerca de la mitad, y crecer `confirmado` o `sin_ubicacion` (la guía
  sin edificio):
  ```sql
  select outcome, reason, count(*) from chatby_auto_checks
  where checked_at > now() - interval '3 days'
  group by 1, 2 order by 3 desc;
  ```
- Las direcciones que quedan incompletas, para ver si alguna debió pasar o si
  pasó alguna de mercado, km o agencia:
  ```sql
  select m.order_name, m.address, c.reason, c.outcome, c.checked_at
  from chatby_auto_checks c join order_master m using (order_id)
  where c.checked_at > now() - interval '3 days'
    and (c.reason = 'direccion_incompleta'
         or (c.outcome = 'confirmado' and m.address !~* '\m(calle|jr|av|avenida|psje?|pasaje|mz|lote?)\M'))
  order by c.checked_at desc;
  ```
- En la guía de los confirmados nuevos, `guide_detail` dice «coordenada:
  dirección en Google (edificio)» o «… ubicación de WhatsApp».

**Marcha atrás.** Revertir el commit. `direccionCompleta` vuelve a pedir la
vía y el número; lo ya confirmado se queda confirmado con su guía (son hechos
escritos) y lo que entre después vuelve a quedar «direccion_incompleta». No
escribe nada en la base.

### 08-11-2026 · Ubicación: la provincia de la web (ubigeo del formulario) manda y Kapta ya no aprende provincias equivocadas (sin migración, MOM §38.6 y §19.0.1)

Cambio aprobado por el owner. El formulario de la web (WooCommerce, COD Core)
guarda en `orders.raw.woo.meta_data` (`_cod_territorio`) el ubigeo exacto que
eligió la clienta —`{"codigo":"050101","region":"Ayacucho","provincia":"Huamanga","distrito":"Ayacucho"}`,
2.579 pedidos—, y Kapta lo ignoraba: la provincia salía del nombre del distrito
en `peru_districts`, donde había dos filas aprendidas a mano que estaban mal
(«ayacucho → CORACORA» desde el 15-10 y «puno → San Roman» desde el 24-08).
**Hoy se corrigieron a mano esas dos filas del catálogo y 43 pedidos abiertos**
(`order_events.payload->>'bulk' = 'province_learned_fix_20261108'`). Quedaban
214 pedidos (116 abiertos) con otra provincia que la del formulario, y 41 con
otro distrito (estos, todos con corrección manual del equipo, que manda).

- **La provincia de la web manda** (`lib/woo-territorio.ts`, `lib/order-master.ts`).
  Prioridad, nivel a nivel: corrección manual (`order_geo_overrides`) >
  `_cod_territorio` > lo de siempre (provincia de la guía, lo aprendido en
  `peru_districts`, ubigeo de Aliclik, carrito, historial). El ubigeo se lee con
  desconfianza (objeto o texto JSON, completo y coherente: departamento
  reconocido, provincia que cabe en él, código del mismo departamento) y solo
  vale si sigue siendo el del pedido: misma guarda del departamento que hasta
  hoy y el mismo distrito (si el equipo corrigió el distrito, no se usa). Las
  dos Limas se guardan como siempre («Lima (provincia)» / «Lima
  (departamento)»). El código del INEI no se guarda en el Master (no hay
  columna); `geo_source` queda `shopify` («según WooCommerce»), sin valor nuevo.
- **Kapta ya no aprende provincias equivocadas** (`districtLearnVerdict`,
  `updateOrderGeo`). «Recordar esta provincia» solo **añade** un distrito que
  `peru_districts` no tiene: nunca cambia la provincia de uno que ya está (la
  acción hace `insert`, no `upsert`; si la fila ya existe lo dice y la
  corrección vale solo para ese pedido).

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` sube a
`mom-v1.40`, pero **acotada** (`NARROW_VERSION_BUMP`): la puerta de versión
del cron `master-reconcile` solo recalcula las filas de WooCommerce
(`shopify_order_id` `wc-…`, ~4.016: Kenku 3.583, Aurela 433); las ~33.500 de
Shopify en `mom-v1.39` siguen vigentes. **Carga**: la misma consulta de la
puerta de versión que ya corre en cada pasada (mismo plan, índice por tienda +
filtro) y el tope de siempre, 250 filas por tienda y pasada cada 10 minutos
dentro del reloj del cron (240 s repartidos entre tiendas): Aurela en ~2
pasadas (~20 min), Kenku en ~15 (~2,5 h), sin picos. Subir la versión entera
habría sido ~37.500 filas, ~21 h de barrido de Kenku. Con la próxima subida
(`mom-v1.41`) la acotación se apaga sola. Cobertura: solo puede moverse en unos
pocos pedidos de «Lima (departamento)» que ganan la provincia Cañete (hoy 4 con
`_cod_territorio` de Cañete sin esa provincia en el Master).

**Qué mirar después.**
- El avance del recálculo (baja a 0 en ~2,5 h):
  ```sql
  select store_id, count(*) from order_master
  where shopify_order_id like 'wc-%' and macro_version <> 'mom-v1.40' group by 1;
  ```
- Que la provincia distinta de la del formulario baje hacia 0 fuera de las
  correcciones manuales (las que queden con corrección son del equipo, a
  propósito; las que queden sin ella tienen la dirección de otro departamento o
  de otro distrito que el formulario):
  ```sql
  with t as (
    select o.id, (select m->'value' from jsonb_array_elements(o.raw->'woo'->'meta_data') m
                  where m->>'key' = '_cod_territorio' limit 1) v
    from orders o where o.platform = 'woocommerce'
  )
  select count(*) filter (where g.order_id is null) as sin_correccion,
         count(*) filter (where g.order_id is not null) as con_correccion
  from t join order_master om on om.order_id = t.id
  left join order_geo_overrides g on g.order_id = t.id
  where t.v is not null
    and lower(translate(coalesce(om.province, ''), 'áéíóúÁÉÍÓÚñÑ', 'aeiouAEIOUnN'))
     <> lower(translate(t.v->>'provincia', 'áéíóúÁÉÍÓÚñÑ', 'aeiouAEIOUnN'));
  ```
- Un pedido de la web de Ayacucho o de Puno (cercado) en el Master: provincia
  Huamanga / Puno, y la ficha dice «según WooCommerce».
- «Corregir ubicación» con «Recordar» en un distrito que ya está en
  `peru_districts`: «ya está guardado con la provincia «…»… La corrección vale
  solo para este pedido.», y la fila de la tabla no cambia
  (`select district_key, province, source, updated_at from peru_districts where district_key in ('ayacucho','puno');`
  sigue con las de hoy).
- En el informe del cron, `failed` en 0 y `deferred` bajando en cada pasada.

**Marcha atrás.** Revertir el commit. La versión vuelve a `mom-v1.39`, así que
el cron recalcula con la regla anterior las filas que ya llevan `mom-v1.40`
(las ~4.000 de WooCommerce y lo recalculado en el día), al mismo ritmo; con las
dos filas del catálogo ya corregidas, casi todas vuelven con la misma
provincia. «Recordar» vuelve a poder reescribir filas existentes. No escribe
nada nuevo en la base; las correcciones de hoy se quedan como están.

### 08-11-2026 · Distrito por revisar: aviso antes de la guía y lista en el Master (sin migración, MOM §19.0.3)

Pedido del owner tras #KP202409: llegó del formulario web con distrito
«Arequipa» y dirección «AV solo 709 campo marte paucarpata»; Kapta le pasó
«Arequipa» a Swayp, que fue a Arequipa Cercado y anuló la guía. La regla
(`districtMismatch`, `lib/district-mismatch.ts`): pedido de provincia (cobertura
que no es Lima ni Agencia), distrito igual a la provincia y una dirección que
nombra —palabra entera, sin tildes ni mayúsculas— otro distrito de la misma
provincia y departamento de `peru_districts`, de 5 letras o más. Es un **aviso**:
no hay estados nuevos.

- **Antes de la guía** (Swayp directa y «Swayp lo puede llevar hoy», reenvío
  por Swayp en Envíos, panel de Aliclik y salida Olva): aviso ámbar «La
  dirección dice Paucarpata y el distrito es Arequipa.» con «Corregir a
  Paucarpata» (uno por sugerencia) y «Crear con Arequipa igual». El botón de
  crear espera a una de las dos. Corregir es `updateOrderGeo` con solo el
  distrito (lo demás de la corrección se conserva) y la nota «Distrito
  corregido: la dirección dice Paucarpata.», y recarga. En Aliclik borra la
  cotización (hay que recotizar); en el reenvío abre «Modificar destino» con el
  distrito nuevo, porque la guía nueva sale con el destino de la salida.
- **En el Master**, píldora «Distrito por revisar» tras «Programado sin
  ubicación» con los pedidos abiertos que caen en la regla; abre la lista
  (actual → sugerido, «Corregir», «Corregir seleccionados» para los de una
  sola sugerencia). Los que ya tienen guía lo dicen: corregir no le cambia la
  guía al courier.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.
Ninguna server action de escritura cambia: se reutilizan `updateOrderGeo` y
`loadOrderGeo`. Lecturas nuevas, con la sesión de quien mira: en cada carga del
Master (salvo con búsqueda), a la par, una de `order_master` (abiertos, sin Lima
ni Agencia: ~1.500 filas de columnas cortas el 08-11-2026) y una de
`peru_districts` con solo sus provincias (`getDistrictReview`); al abrir una
guía, `loadDistrictMismatchForGuide` (dos lecturas pequeñas), y otra tras
corregir. Sin sondeo propio.

**Ya corregidos hoy.** Los 28 pedidos abiertos sin guía que caían en la regla
se corrigieron a mano en revisión masiva antes de este cambio: fila en
`order_geo_overrides` con solo el distrito y la nota «Distrito corregido
(revisión masiva 08-11-2026): la dirección dice …», y su evento en
`order_events` con `payload.bulk = district_review_20261108`
(bulk=district_review_20261108). Quedan unos 33 abiertos que ya estaban con el
courier: salen en la lista con su guía.

**Qué mirar después.** En el Master, la píldora «Distrito por revisar» con unos
33 (los que ya tienen guía, cada uno con «Ya con <courier> · <guía>») y ninguno
de los 28 de hoy. «Corregir» en uno: la fila sale de la lista tras recargar, la
ficha dice el distrito nuevo y la provincia de siempre, y el historial tiene
«Ubicación corregida manualmente. distrito: …» con la nota. En un pedido nuevo
con la capital como distrito y otro distrito en la dirección: abrir «Enviar por
Swayp» o la guía Aliclik y ver el aviso con el botón de crear esperando;
«Crear con Arequipa igual» lo libera. En los logs, que
`loadDistrictMismatchForGuide` no se dispare en bucle (una por apertura y por
corrección) y que la carga del Master no se haya vuelto más lenta.

**Marcha atrás.** Revertir el commit: desaparecen el aviso y la píldora. No
escribe nada nuevo en la base. Las correcciones hechas con «Corregir» son
filas normales de `order_geo_overrides`: se deshacen, una a una, volviendo a
poner el distrito en «Corregir ubicación» de la ficha («Quitar corrección y
volver al origen», `clearOrderGeo`, borra la corrección entera, también lo que
tuviera antes). Las 28 de la revisión masiva se
reconocen por su nota y por `order_events.payload->>'bulk' =
'district_review_20261108'`; quitarlas devuelve esos pedidos al distrito
«capital» y, con él, a la guía mal dirigida, así que no se deshacen sin el owner.

### 08-11-2026 · Políticas escritas por tienda para el agente de IA (0315, MOM §42.6)

**Aplicada en producción el 08-11-2026.** Parte 2 del conector de Grok Bot:
cada tienda escribe sus políticas (cambios, devoluciones, garantías…) en
**Automatizaciones › Conector de IA › Políticas escritas**, con su vigencia,
y `consultar_politicas` le da al agente las vigentes ese día de Lima, junto a
las que Kapta calcula. Sin variables ni crons nuevos.

1. **Migración `0315_store_policies.sql`**, a mano, ANTES del código
   (aditiva, sin llaves foráneas, idempotente, sin `drop`):
   - tabla `store_policies` (título, texto, vigencia, fuente, autor, versión,
     retirada);
   - tabla `store_policy_versions` (cada versión, la escribe un disparador);
   - disparadores `store_policies_guard` y `store_policies_snapshot`;
   - las dos con RLS y solo para `service_role`, que no puede borrar
     políticas ni escribir el historial.
2. Comprobar:
   ```sql
   select to_regclass('public.store_policies'), to_regclass('public.store_policy_versions');
   select has_table_privilege('service_role', 'public.store_policies', 'delete');           -- false
   select has_table_privilege('service_role', 'public.store_policy_versions', 'insert');    -- false
   select tgname from pg_trigger where tgrelid = 'public.store_policies'::regclass and not tgisinternal;
   ```
3. Desplegar el código. **Sin la migración**, la tarjeta dice «Falta la
   migración 0315» y `consultar_politicas` devuelve solo las calculadas
   (`escritas: null`); los tokens y las demás herramientas siguen igual.

**Marcha atrás.** Retirar las políticas en la pantalla (el agente deja de
leerlas en el acto). Las tablas pueden quedarse: nada más las lee.

### 08-11-2026 · Conector de IA para Grok Bot: `/api/mcp` y sus tokens (0314, MOM §42)

**Aplicada en producción el 08-11-2026.** Un servidor MCP en `POST /api/mcp`
para que un agente de IA (Grok Bot de xAI) busque pedidos, lea el detalle, lea
la conversación de WhatsApp y consulte las condiciones de entrega y pago de
Kenku y Aurela. Solo lectura. El token se crea en **Automatizaciones › Conector
de IA** (`automations.manage`), se muestra una vez y se guarda solo su sha256.
Sin variables ni crons nuevos.

1. **Migración `0314_agent_tokens.sql`**, a mano, ANTES del código (aditiva,
   sin llaves foráneas, idempotente):
   - tabla `agent_tokens` (token por agente: hash, pista, tiendas, permisos,
     revocación, último uso);
   - tabla `agent_tool_calls` (una fila por llamada, sin argumentos ni
     respuestas);
   - las dos con RLS y solo para `service_role`.
2. Comprobar:
   ```sql
   select to_regclass('public.agent_tokens'), to_regclass('public.agent_tool_calls');
   select has_table_privilege('authenticated', 'public.agent_tokens', 'select');  -- false
   ```
3. Desplegar el código. **Sin la migración**, `/api/mcp` contesta 503 y la
   pantalla dice «Falta la migración 0314»; nada más cambia.
4. Para conectar Grok: crear un token con las tiendas y herramientas que debe
   ver, y pegar en Grok Bot la dirección `https://<dominio>/api/mcp` con el
   token como secreto (cabecera `Authorization: Bearer kagt_…`). Nunca pegarlo
   en un chat.

**Marcha atrás.** Revocar los tokens en la pantalla (el agente deja de entrar
en el acto). Las tablas pueden quedarse: nada más las lee.

### 08-11-2026 · «Llamar con Anura»: líneas compartidas y «Puede llamar con Anura» (0313, MOM §8.7)

**Aplicada en producción el 08-11-2026.** Un pool de anexos («líneas
compartidas») que Kapta reparte al llamar: cada llamada toma una línea libre y
la suelta al colgar, y la base garantiza que dos llamadas vivas nunca usen el
mismo anexo. Quién llama lo decide la casilla «Puede llamar con Anura» de
Ajustes (además de `master.edit`). El anexo propio sigue funcionando. Sin
variables ni crons nuevos.

1. **Migración `0313_anura_line_pool.sql`**, a mano, ANTES del código
   (aditiva, no reescribe filas):
   - `anura_extensions.pool` y `user_id` admite null (línea compartida sin
     dueña; chequeo `anura_extensions_pool_owner_ck`);
   - tabla `anura_callers` (la casilla), lectura para la organización;
   - `anura_calls.reserved_at` y `dialed_at`;
   - índice `anura_calls_one_active_per_extension` (una llamada viva por anexo).
2. Comprobar:
   ```sql
   select to_regclass('public.anura_callers');
   select indexname from pg_indexes where indexname = 'anura_calls_one_active_per_extension';
   select column_name from information_schema.columns
    where table_name = 'anura_calls' and column_name in ('reserved_at', 'dialed_at');
   ```
3. Desplegar el código. **Sin la migración, «Llamar con Anura» deja de
   funcionar entera** (el código escribe `reserved_at` y `dialed_at`).

### 07-11-2026 · Leads: adelanto, agencia Shalom y «Swayp hoy» después de generar el pedido (sin migración, MOM §25.2)

Pedido del owner: tras «Generar pedido», el cajón de Leads solo ofrecía crear la
guía de Aliclik; no dejaba subir el adelanto, elegir la agencia de Shalom ni
mandar por «Swayp lo puede llevar hoy». Ahora, para cualquier lead con pedido,
la tarjeta **«Cómo sale el pedido»** ofrece tres opciones —«Guía Aliclik»,
«Swayp hoy» y «Agencia Shalom + adelanto»— y la elegida abre debajo el MISMO
componente de la ficha del pedido (`AliclikGuidePanel`, la guía Swayp directa
con `origen = por_confirmar`, y la tarjeta de Cobro `PickupKeyPanel` con
«Registrar un pago» y «DNI y agencia Shalom»). Se ofrecen donde la ficha las
ofrece, con las mismas funciones, ahora compartidas (`aliclikGuideOffered`,
`swaypDesdeConfirmacionOffer`, `orderPaymentPanelFor`); lo que no se ofrece
queda apagado con su porqué en una línea. Tras cada acción la opción dice en
qué quedó (guía creada, Swayp programado, «Adelanto cargado · por validar»,
agencia guardada). «Continuar · crear guía» pasa a «Continuar · elegir envío».

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia
y no hay estados nuevos. Ninguna server action de escritura cambia. Lectura
nueva: `loadLeadPostOrderChoices` (app/dashboard/leads/post-order-actions.ts),
una vez al abrir el cajón de un lead con pedido y tras cada acción o recarga
del historial: la misma `loadOrderDetail` que abre la ficha, la ficha del §8
solo donde la ficha la pide, el borrador de Shalom y, si la columna
`swayp_availability` aún está vacía (pedido recién nacido), una lectura de
`fenix_stock` de la organización para evaluarla en el momento con la regla de
la pasada horaria, sin escribirla. Guardar «DNI y agencia Shalom» ahora avisa a
los demás paneles de pago del pedido (`announcePaymentPanelChange`), que se
recargan una vez.

**Qué mirar después.** En Leads, generar un pedido de provincia COD y pulsar
«Continuar · elegir envío»: «Cómo sale el pedido» con el número del pedido y
Aliclik abierto. «Swayp hoy» encendida en un pedido de una ciudad con bodega y
stock (si no, apagada con «Swayp no lo puede llevar hoy: …»); «Enviar por
Swayp» abre la guía Swayp y, al crearla, la opción dice «Programado» con la
guía y el pedido aparece en Master → Por confirmar → «Swayp desde Por
confirmar». «Agencia Shalom + adelanto»: registrar un Yape y ver «Adelanto
cargado · por validar» en la opción y el comprobante en Validar pagos; elegir
una agencia y ver «Agencia guardada». En un lead de Lima, el cobro por agencia
apagado con «No aplica en Lima…». En la ficha del pedido nada cambia: la tarjeta
de Cobro, Aliclik y «Enviar por Swayp» salen en los mismos pedidos que antes.
En los logs, que `loadLeadPostOrderChoices` no se dispare en bucle (una por
apertura y por acción).

**Marcha atrás.** Revertir el commit: vuelven el panel de Aliclik solo y el
botón «Continuar · crear guía». No escribe nada nuevo en la base: las guías,
los pagos y los borradores de Shalom creados desde Leads son las mismas filas
que los de la ficha y se quedan como están.

### 07-11-2026 · Repro Lima: «Atender» como pestaña del pedido (sin migración, MOM §9.5)

Pedido del owner: «Atender» abría una hoja lateral aparte encima de la ficha y
se veían los dos paneles. Ahora «Atender» abre la ficha del pedido en una
pestaña nueva, **«Repro Lima»**, la última, después de «Chatby»
(`?ficha=<pedido>&seccion=reprolima`). Lleva todo lo de la hoja: «Antes de
llamar», el resultado, el candado (se toma al abrir la pestaña, late, beacon al
cerrar la pestaña del navegador y se suelta al salir de la pestaña o cerrar la
ficha), la lectura de acuerdos y cerrados, el segundo clic de «Volver a
atender», «Programar ahora» y «Guardar y pasar al siguiente», que abre la
ficha del siguiente de la lista del tablero en la misma pestaña. La hoja
aparte se quita (`components/repro-lima-sheet.tsx` →
`components/repro-lima-panel.tsx`). La pestaña sale solo mientras el pedido
está en Repro Lima, también abriendo la ficha desde el Master de Pedidos.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.
Las acciones de servidor son las mismas (`claimReproCase`, `registerReproCall`,
`loadReproRow`…). Lectura nueva: la ficha llama UNA vez a `loadReproRow` por
pedido, solo para quien tiene `repro_lima.manage` y solo si el pedido es de
Lima y está por entregar (o si «Atender» pidió la pestaña). Sin sondeos. El
tablero ya no relee la fila al pulsar «Atender»: lo hace la ficha.

**Qué mirar después.** Repro Lima → «Atender» en un pedido: se abre la ficha
en «Repro Lima», sin otro panel encima, y dice «Lo atiendes tú». Ir a Operar y
volver: el candado se suelta y se vuelve a tomar, con lo escrito intacto
(otra persona, en otro navegador, lo ve libre mientras tanto). «Guardar y
pasar al siguiente» abre el siguiente de la misma lista con el aviso del
anterior arriba. En el Master, la ficha de un pedido de Lima por entregar
muestra la pestaña a una asesora; uno de Provincia o ya entregado, no. En
`pg_stat_statements`, las lecturas de `lima_repro_cases` por pedido no deberían
subir más que las fichas de Lima abiertas.

**Marcha atrás.** Revertir el commit: vuelve la hoja aparte. No escribe nada
nuevo en la base; los casos, llamadas y candados son los mismos.

### 07-11-2026 · «Sale a reparto»: lo que sale hoy o en el próximo reparto y lo que le falta (sin migración, MOM §29.16)

Pedido del owner. Una tarjeta con dos días, hoy y el próximo día de reparto
(el domingo se salta), dice cuántos pedidos de Lima salen con Grupo GF. Los
reparte por lo primero que les falta: sin rótulo, sin armar, sin caja, en caja
con su motorizado. Está en Despacho del día, con todas las tiendas de Grupo GF y
el botón «Armar las cajas del …», y en Repro Lima, con nuestras tiendas y la
chapa en cada pedido.

Una revisión adversarial corrigió, antes de fusionar, lo que el cálculo
inventaba. Lo del domingo ya no está atrasado el lunes. Antes del corte, lo de
hoy no cuenta en «Mañana». Una caja de un día que pasó no fija el día, y lo
acordado en Repro Lima con Aliclik no sale con Grupo GF. Un reintento tomado
sin acuerdo no entra. Lo recogido por el motorizado sigue en el «Hoy» de Repro
Lima. Y la lista del plan mueve el «Día de la caja» con ella.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.
Despacho del día suma una lectura por carga: los casos abiertos con acuerdo de
Repro Lima de las filas de la cola (`lima_repro_cases`, por pedido). Repro Lima
suma, solo para los candidatos:
- el proveedor de la organización de sus tiendas;
- las salidas;
- las solicitudes de Grupo GF;
- los ítems activos de caja y sus cajas;
- las cajas de Grupo GF de hoy en adelante, con sus ítems y salidas, para lo En
  curso ya recogido.

**Qué mirar después.** Pasadas las 12:00, Despacho del día abre «Sale a
reparto» en mañana (o en el lunes, si es sábado); el domingo solo ofrece el
lunes. Las cifras suman el total y «Armar las cajas del …» deja el «Día de la
caja» en ese día. Desde la lista del plan, «Asignar» va a la caja de ese día.
El sábado por la tarde, «debían salir antes» no debe contar lo que no tiene
programa. En Repro Lima, la misma cuenta, limitada a nuestras tiendas; en «Hoy»
siguen los pedidos que el motorizado ya recogió.

**Marcha atrás.** Revertir el commit. Solo lee.

### 06-11-2026 · Repro Lima: elegir qué reintentos de Aliclik aprobar (sin migración, MOM §9.5)

Pedido del owner. En «Reintentos Aliclik», cada fila lista tiene una casilla, y
arriba hay otra para elegirlas o quitarlas todas: en la cabecera de la tabla y,
en el teléfono, sobre la lista. Con alguna marcada, el botón es «Aprobar
elegidos (N)» y aprueba solo esas; sin marcar, sigue «Aprobar todos los listos».
Solo cambia la interfaz: aprueba con la misma acción de siempre
(`approveAliclikRetry`, una por una).

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.

**Qué mirar después.** Repro Lima → «Reintentos Aliclik»: marcar dos → «Aprobar
elegidos (2)» → la confirmación dice 2 → se crean 2 guías.

**Marcha atrás.** Revertir el commit.

### 06-11-2026 · La base sin CPU por `lead_routing_scope`: menos llamadas y sin recorrer tablas enteras (0312, sin cambio de reglas)

El 06-11-2026 ~20:00 UTC la base quedó «Unhealthy»: las páginas cargaban y los
clics no respondían. `lead_routing_scope` llevaba 48.800 s de base desde el
reinicio del 05-11 (cola entera de una asesora ≈ 1 s y 119.000 bloques), y a
las 20:10 la rotación de un Yape la pedía para cada asesora en línea, en cada
pestaña, cada 15 s. **Ninguna regla cambia** (MOM sin cambios): quién ve qué
lead, a quién se ofrece un Yape y qué cuentan los contadores del tablero es lo
mismo.

**Aplicar la 0312 ANTES del despliegue (o junto con él).** El código funciona
sin ella —mismas respuestas, y la rotación reconcilia en cada pestaña como
antes—, pero casi todo el ahorro está en la migración: con la 0299 una consulta
de un lead suelto sigue costando ~80 ms y 31.000 bloques, y la cola entera que
sondea Leads cada 30 s en cada pestaña, ~425 ms. Sin la 0312 el código solo
quita las lecturas de cola entera del pop-up y de la rotación de Yapes.

**Código:**
- Pop-up de Yapes (`listYapeAlerts`): sin Yapes ofrecidos no se pregunta nada;
  con alguno, solo por esos leads, de a uno. La rotación
  (`reconcileYapeOffers`) pregunta por la asesora que tiene la oferta y, solo
  si hay que ofrecer de nuevo, por las candidatas, de a lead, sin repetir y
  con tres lecturas a la vez como mucho (`lib/lead-routing-batch.ts`).
- Una sola pestaña por tienda reconcilia cada 10 s
  (`lib/yape-reconcile-tick.ts` → `claim_yape_reconcile_tick`); las demás solo
  leen lo ofrecido. Sin la 0312, todas reconcilian como antes.
- «Por llamar» se drena por clave (`id > último`) en vez de rangos con
  `offset` y `count: "exact"`: un solo recorrido de `leads_pkey` por recarga.
- `claimLead` reutiliza el alcance que ya leyó `authorizeLead`.
- La firma de la cola con bloques NO cambia (sigue terminando en el minuto):
  su parte de leads solo cubre open/hot, y ese minuto es lo que recarga en
  ≤ 2 min un handoff sobre un lead ganado.

**Migración `0312_lead_routing_scope_perf.sql`:** reescribe el filtro de
`lead_routing_scope` en dos ramas (cola por índice, lead suelto por clave), con
los mismos permisos de la 0299, y un lead suelto ya no cuenta ganados/perdidos
(nadie los lee ahí); crea cinco índices —llamadas con asesora (`lead_calls`),
carritos por tienda y por pedido (`draft_orders`), la última parada de un
paquete en su caja (`delivery_stops`, `return_manifest_expected` de ~2,6 s a
milisegundos por motorizado) y el lead de una conversación de Kapso (`leads`,
las 55.000 actualizaciones de la sincronización)—, la tabla
`yape_reconcile_ticks` con `claim_yape_reconcile_tick` (solo `service_role`), y
`analyze` de `delivery_stops`, `draft_orders`, `lead_calls` y `leads`.

1. **Los índices, a mano, `concurrently` y fuera de una transacción** (un
   `create index` normal bloquea las escrituras de la tabla mientras se
   construye), uno por uno:

   ```sql
   create index concurrently if not exists lead_calls_call_lead_idx
     on public.lead_calls (lead_id, occurred_at desc, id desc)
     include (store_id, vendedora, next_followup_at)
     where kind = 'call' and vendedora is not null;
   create index concurrently if not exists draft_orders_store_gid_idx
     on public.draft_orders (store_id, draft_order_gid) include (created_at);
   create index concurrently if not exists delivery_stops_shipment_manifest_idx
     on public.delivery_stops (shipment_id, dispatch_manifest_id, reported_at desc nulls last)
     include (id, status, outcome_reason);
   create index concurrently if not exists leads_store_kapso_conv_idx
     on public.leads (store_id, kapso_conversation_id)
     where kapso_conversation_id is not null;
   create index concurrently if not exists draft_orders_order_gid_idx
     on public.draft_orders (order_gid)
     where order_gid is not null;
   ```

2. **El fichero `0312` completo** (encuentra los índices hechos, reemplaza la
   función, crea la tabla y la función de la reconciliación y corre `analyze`).
3. **Comprobar:**

   ```sql
   select c.relname, x.indisvalid from pg_index x join pg_class c on c.oid = x.indexrelid
    where c.relname in ('lead_calls_call_lead_idx','draft_orders_store_gid_idx','delivery_stops_shipment_manifest_idx',
                        'leads_store_kapso_conv_idx','draft_orders_order_gid_idx');
   select proname, proacl, proconfig, prosecdef from pg_proc
    where proname in ('lead_routing_scope','claim_yape_reconcile_tick');
   ```

   Los cinco `indisvalid = t` (si uno da `f`, `drop index concurrently` de ese
   y volver a crearlo); en las dos funciones
   `{postgres=X/postgres,service_role=X/postgres}`,
   `{search_path=public, pg_temp}`, `f`.
4. **Qué mirar después.** En `pg_stat_statements`, la media de
   `lead_routing_scope` y de `return_manifest_expected` y las llamadas por
   minuto de la primera; la media del `UPDATE leads … kapso_conversation_id`
   y del `select … from draft_orders where order_gid = any(…)`; en Supabase, el
   CPU con varias asesoras en línea y un Yape por verificar.

**Marcha atrás.** Revertir el commit (vuelven las lecturas de antes; más caras,
mismo resultado). Para la función, volver a correr
`db/migrations/0299_lead_routing_admin_advisors.sql`. La tabla y la función de
la reconciliación pueden quedarse (el código anterior no las usa). Los índices
pueden quedarse; si se quieren quitar: `drop index concurrently if exists
public.<nombre>;`.

### 06-11-2026 · Repro Lima: «Confirma fecha» con Aliclik pide la ubicación (sin migración, MOM §9.5 y §6.2)

Pedido del owner, como en el Master para Provincia COD. En la hoja «Atender»,
al elegir Aliclik en un pedido sin coordenada, aparece «Ubicación» (enlace de
Google Maps o el par) y sin ella no se guarda. El servidor la vuelve a exigir.
La guarda en `order_geo_overrides` con `saveOrderCoordinate`, ahora compartido
con «Programar envío» del Master (mismo comportamiento), deja el comentario en
el historial y recalcula el Master.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.
La lectura de Repro Lima suma `latitude,longitude` del Master.

**Qué mirar después.** Atender un pedido sin coordenada → «Confirma fecha» →
Aliclik: pide la ubicación. Con Grupo GF o Swayp no aparece.

**Marcha atrás.** Revertir el commit. Las coordenadas guardadas se quedan en el
pedido: son correctas.

### 06-11-2026 · Shalom: el panel dice exactamente por qué no deja crear la guía (sin migración, MOM §12)

Caso #KP202968: el pedido tenía el adelanto validado y el panel de Shalom
mostraba avisos que parecían bloqueos sin decir qué faltaba. Ahora, encima de
«Crear guía», «Para poder crear la guía:» lista cada condición que falta
(conectar con Shalom, agencia, producto, documento, apellido, teléfono válido,
bultos, motivo de excepción), con las mismas reglas que el servidor. El aviso
«Shalom exige el documento…» ya no sale cuando el DNI viene apuntado. Bajo la
nota del pedido, una línea verde dice que el adelanto ya está validado. El
panel lista también la lista de pago adelantado como bloqueo antes de pulsar.
La sesión de 2 h se mide con el reloj del servidor y el panel avisa cuando
vence. Si Shalom rechaza el token, se borra de todas las tiendas de la misma
cuenta que tengan ese mismo token, para que «Conectar con Shalom» haga un login
de verdad.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.

**Qué mirar después.** Abrir Shalom en #KP202968: sin avisos rojos, un solo
aviso ámbar (DNI y agencia apuntados) y la línea verde bajo la nota. Con la
sesión conectada la lista queda vacía y el botón activo.

**Marcha atrás.** Revertir el commit. Lo único que escribe de más es borrar un
token que Shalom ya rechazó.

### 06-11-2026 · Repro Lima: la dirección completa bajo el cliente (sin migración, MOM §9.5)

Pedido del owner. Debajo del cliente y su teléfono, la lista de Repro Lima
muestra la dirección del Master con su distrito y, en otra línea, la referencia.
Va entera, sin cortar, en la tabla y en el teléfono. Antes solo se veía el
distrito. La lectura suma `address` y `reference` a las columnas que ya leía de
`order_master`.

**Sin migración**, sin crons ni variables. `MOM_RESOLUTION_VERSION` no cambia.

**Qué mirar después.** Repro Lima → «Reintentos Aliclik»: cada fila dice «Av. …
· distrito» y «Ref. …» bajo el teléfono.

**Marcha atrás.** Revertir el commit. Solo lee; no escribe nada en la base.

### 06-11-2026 · Repro Lima: Creación, Canal, Distrito y Courier junto a Tienda (sin migración, MOM §9.5)

Pedido del owner: los filtros del Master que sirven en Lima, en la barra de
Repro Lima. «Creación» trae los atajos «Hoy», «Ayer», «Últimos 7 días» y «Antes
de ayer o más», y además «Desde» y «Hasta». Recortan los chips, las tarjetas y
la tabla, y viven en la URL. La lectura suma `sales_channel` a las columnas que
ya leía de `order_master`.

**Sin migración**: la columna existe desde 0264. Sin crons ni variables.
`MOM_RESOLUTION_VERSION` no cambia.

**Qué mirar después.** Repro Lima → «Nunca salieron» → Creación «Antes de ayer
o más»: deben quedar los antiguos sin salir. Distrito «San Martín de Porres»
junta las formas con y sin tilde.

**Marcha atrás.** Revertir el commit. Solo lee; no escribe nada en la base.

### 06-11-2026 · Repro Lima: «Nunca salieron» del más antiguo al más reciente (sin migración, MOM §9.5)

Decisión del owner en el pico de pedidos del 06-11-2026. En Repro Lima, el
apartado «Nunca salieron» pone arriba lo que lleva más días esperando, en su
tarjeta y dentro de Todos. Los demás apartados no cambian. Despacho del día
tampoco cambia: sigue del más reciente al más antiguo.

**Sin migración**, sin crons ni variables nuevas. `MOM_RESOLUTION_VERSION` no
cambia: solo cambia el orden de una lista. Medido el 06-11-2026: 38 pedidos de
Lima con rótulo, sin tomar y de antes de ayer (el más viejo del 23/10) quedaban
al final de esa lista.

**Qué mirar después.** Repro Lima → «Nunca salieron»: la primera fila es la de
fecha de creación más antigua; la ayuda de la tarjeta lo dice.

**Marcha atrás.** Revertir el commit. Solo lee; no escribe nada en la base.

### 06-11-2026 · Almacén: el motivo de cada caja detenida y Olva con tracking fuera de la cola (sin migración, MOM §6.2)

Pedido del owner al ver Almacén con 18 cajas «Detenida» y nadie actuando. Ahora:

- Una salida de Olva con tracking registrado ya salió de la oficina (Olva emite
  el tracking en el mostrador). Pasa a «No se pueden armar», en ámbar, con el
  tracking; si el rastreo de Olva no reconoce el número, dice que se revise en
  la ficha del pedido, en «Salidas y guías». Deja de contar en el pendiente de
  Almacén y de la Mesa de despacho (la misma regla, `warehouseBlocker`).
- Cada detenida dice por qué y qué hacer: salida nueva tras una anterior
  anulada o devuelta, courier por definir, Aliclik que no la reporta preparada,
  Olva sin tracking, 30 días o más sin armar (decidir si sale o se cancela) o
  nadie la armó. El número de pedido abre su ficha.

**Sin migración**, sin crons ni variables nuevas. `MOM_RESOLUTION_VERSION` no
cambia: el Master no cambia de etapa. Medido el 06-11-2026: las detenidas bajan
de 18 a 11 (7 Olva con tracking pasan a «No se pueden armar») y la Mesa de
despacho baja 7 en el pendiente.

**Qué mirar después.** Almacén: #KP141980 en «No se pueden armar» con «Ya salió
con Olva (tracking 2804738-26)»; #KP138976-S02 con «Salida nueva: la anterior
(Tanders) volvió a la oficina…».

**Marcha atrás.** Revertir el commit. Solo lee; no escribe nada en la base.

### 06-11-2026 · «Llamar con Anura»: el cron de grabaciones y el dominio no reconocido (sin migración, MOM §8.7)

Cierra lo que quedó abierto de las fases 1 y 2. Todo funciona con el esquema de
la 0310 y la 0311; no hay migración ni variables nuevas.

- **Cron nuevo** en `vercel.json`: `/api/cron/anura-recordings`, cada 10
  minutos (`1,11,21,31,41,51 * * * *`; todos los minutos ya tienen algún
  cron: comparte minuto con `invoice-snapshots`, que corre en todos los
  impares, y a los :11 con `prepay-list`; el :23 es solo de
  `shopify-own-app-tokens`). Solo producción, `CRON_SECRET` como los demás
  (`Authorization: Bearer`). En todas las organizaciones: suelta las llamadas
  que Anura dejó colgadas (60 s sin avisos, 2 h sin fin), marca «vencida» lo
  que ya no se puede copiar, reintenta copiar a `anura-recordings` las
  grabaciones «pendiente» que siguen a tiempo (hasta 20 por pasada y 25 s
  empezando copias; las de prueba y las entrantes no tienen ficha que lo
  haga) y poda `anura_webhook_events` (más de 30 días, y el enlace de Anura
  que ya no sirve). Idempotente. `?dry=1` solo cuenta, también fuera de
  producción. La respuesta y el log (`[anura-recordings] …`) llevan solo
  conteos: ni teléfonos ni enlaces.
- **Dominio mal escrito (SIP 404).** Antes contaba como «clave rechazada» y
  obligaba a volver a guardar la clave. Ahora es «dominio no reconocido»: el
  teléfono se detiene igual al primer 404 y no reintenta (para no provocar el
  bloqueo de IP), pero la ficha y Ajustes piden revisar el **dominio** de la
  central y el usuario `-websocket`. Se distingue por el motivo guardado
  (`rejected_reason` empieza por «Anura no reconoce el usuario SIP en el
  dominio de la central»), sin columnas nuevas. Un 401/403/407 sigue siendo
  «clave rechazada». Guardar un dominio distinto no los libera solo: esperan
  a que Anura acepte el dominio nuevo en un «Probar y guardar» de cualquier
  anexo, y recién entonces prueban una vez cada uno. «Probar y guardar»
  además no deja repetir una combinación (dominio, usuario y contraseña) que
  Anura ya rechazó.
- **Reloj de la tarjeta.** Si el servidor cerró la llamada por su plazo y el
  teléfono de Kapta sigue en ella, la tarjeta (ficha y llamada de prueba)
  muestra el reloj desde que el teléfono de Kapta contestó.
- **Guardia del lockfile**: `test/pnpm-lockfile.test.ts` falla si una
  dependencia de `package.json` falta en `pnpm-lock.yaml` o tiene otro
  specifier (el deploy de producción del 06-11 falló por eso: Vercel instala
  con `pnpm install --frozen-lockfile`).

1. Desplegar el código. Nada antes.
2. Comprobar en Vercel → Crons que aparece `/api/cron/anura-recordings`, y en
   los logs una línea `[anura-recordings] {"ok":true,…}` cada 10 minutos.
   Para mirar sin tocar nada:
   ```
   curl -H "Authorization: Bearer $CRON_SECRET" "https://<Kapta>/api/cron/anura-recordings?dry=1"
   ```
3. Los anexos que una pestaña anterior marcó «clave rechazada» por un 404 (el
   motivo termina en «(SIP 404).») pasan solos a «dominio no reconocido»:
   corregir el dominio de la central y probarlo con «Probar y guardar» en un
   anexo los libera.

**Marcha atrás.** Revertir el commit: el cron desaparece de `vercel.json` y la
ficha vuelve a reintentar solo al abrirse. Los anexos marcados «dominio no
reconocido» quedan como «clave rechazada» para el código anterior (es la misma
columna): se liberan con «Probar y guardar».

### 06-11-2026 · «Llamar con Anura», fase 2: el teléfono dentro de Kapta, solo salidas (0311, MOM §8.7)

**Aplicada en producción el 06-11-2026.** La terminal principal del anexo pasa
a ser la `<anexo>-websocket`, o sea el navegador de la asesora en Kapta (JsSIP
3.13.8 sobre `wss://sipwss.anura.pe`, puerto SIP 55090). Kapta se registra solo
al pedir una llamada, contesta solo el aviso de su propio Click2Dial y se
desregistra al colgar; no recibe llamadas. Sin crons ni variables nuevas: usa
`ANURA_CLICK2DIAL_TOKEN` y la `ENCRYPTION_KEY` de siempre para cifrar la clave
SIP.

1. **Migración `0311_anura_kapta_phone.sql`**, a mano, ANTES del código. No
   toca filas y es idempotente:
   - tabla `anura_sip_settings` (por organización: dominio SIP, URL WebSocket
     solo a subdominios de `anura.pe` y sin puerto, puerto SIP), lectura para
     miembros de la organización;
   - tabla `anura_sip_credentials` (por anexo: usuario SIP y contraseña
     **cifrada** `v1:…`, con fecha y motivo de rechazo), **sin** lectura desde
     el navegador: solo `service_role`;
   - el disparador que borra la clave si el anexo cambia de número.
2. Comprobar:
   ```sql
   select to_regclass('public.anura_sip_settings'), to_regclass('public.anura_sip_credentials');
   select tgname from pg_trigger where tgname = 'anura_extensions_number_changed';
   ```
3. Desplegar el código. Si sale antes de la migración, todos los anexos llaman
   como en la fase 1 y Ajustes dice «Sin migración».
4. **`pnpm-lock.yaml` con `jssip`.** Vercel instala con
   `pnpm install --frozen-lockfile`: el primer deploy de producción del 06-11
   falló porque `package.json` tenía `jssip` y `pnpm-lock.yaml` no. Desde el
   06-11 lo vigila `test/pnpm-lockfile.test.ts`.
5. **En el panel de Anura** (quien administra la cuenta), por anexo: encender
   la terminal `<anexo>-websocket` como principal **cuando** se guarde su clave
   en Kapta, «Obtener credenciales» (usuario, contraseña y dominio), Auto
   answer de Click 2 Dial apagado y celulares permitidos en Límites. Después,
   en Kapta, Ajustes › «Telefonía Anura»: el dominio de la central y, por
   anexo, «Probar y guardar».

**Marcha atrás.** «Quitar clave» en cada anexo (vuelve a la fase 1; en Anura,
dejar como principal un teléfono que la asesora contesta). Revertir el commit:
el código anterior no lee las tablas; pueden quedarse.

### 05-11-2026 · «Llamar con Anura», fase 1: Click2Dial (0310, MOM §8.7)

**Aplicada en producción el 05-11-2026.** «Llamar con Anura» en la cabecera de
la ficha: Kapta pide la llamada por Click2Dial, Anura hace sonar el teléfono de
Anura de la asesora (la terminal principal de su anexo) y, cuando contesta,
marca a la clienta. La llamada es un hecho del historial (`anura_call`), no la
gestión. Anura avisa START, TALK y END a `/api/webhooks/anura` y Kapta copia la
grabación a Storage (el enlace de Anura vence a los 30 minutos).

1. **Migración `0310_anura_click2dial.sql`**, a mano, ANTES del código. No toca
   filas y es idempotente:
   - tabla `anura_extensions` (un anexo por persona y uno por anexo en la
     organización), lectura para miembros;
   - tabla `anura_calls` (una fila por llamada; una sola viva por persona, con
     índice único), lectura para quien ve la tienda del pedido;
   - tabla `anura_webhook_events` (la bitácora de avisos, 30 días, teléfonos
     enmascarados), solo `service_role`;
   - el bucket privado `anura-recordings` (si existe Storage; el código
     también lo crea).
2. Comprobar:
   ```sql
   select to_regclass('public.anura_extensions'), to_regclass('public.anura_calls'), to_regclass('public.anura_webhook_events');
   select indexname from pg_indexes where indexname = 'anura_calls_one_active_per_user';
   select id, public from storage.buckets where id = 'anura-recordings';
   ```
3. Variables en Vercel (solo servidor, sin `NEXT_PUBLIC_`):
   - `ANURA_CLICK2DIAL_TOKEN` — **ya en Vercel.** El token de Anura →
     Integraciones → Click 2 Dial → Generar token. Sin él no aparece nada de
     Anura; Kapta solo dice si está configurado, nunca el valor.
   - `ANURA_ORG_ID` — opcional. El id de la organización dueña de la central:
     solo ella ve el botón y Ajustes. Vacío sirve a cualquier organización
     (hoy hay una); **ponerlo antes de sumar una segunda**.
   - `ANURA_RECORDING_HOSTS` — opcional. Hosts extra (separados por comas)
     desde los que Kapta acepta bajar grabaciones, además de `anura.pe`,
     `anura.com.pe` y `anura.com.ar`. Solo si la bitácora dice «Grabación
     descartada: el enlace no es de Anura (host)».
4. Desplegar el código. Sin la migración, la ficha no muestra el botón y
   Ajustes › «Telefonía Anura» lo dice.
5. **En Anura:** un anexo por asesora; en Configuración → Eventos, el evento
   con la URL y la plantilla que da Ajustes (la URL lleva un token derivado de
   `ENCRYPTION_KEY`: cambiar esa clave cambia la URL); en cada anexo, Eventos
   START, TALK y END. En Kapta, Ajustes › «Telefonía Anura»: asignar los
   anexos y hacer una «Llamada de prueba».

**Marcha atrás.** Quitar `ANURA_CLICK2DIAL_TOKEN` apaga el botón al instante.
Revertir el commit: el código anterior no lee las tablas; pueden quedarse.

### 05-11-2026 · El rechazo de Aliclik que ya vuelve pasa a reprogramar (sin migración, mom-v1.39, MOM §9 y §11)

Decisión del owner con #KP200684: «en Aliclik ya está rechazada, no hay más que
pedir». La guía decía `REFUSED · STORE_CENTRAL` y seguía viva en Kapta hasta que
Aliclik la anulara (unos nueve días), así que Grupo GF no podía tomar el pedido
para mandarlo con Alexis. Ahora:

- `REFUSED · TO_RETURN` y `REFUSED · STORE_CENTRAL` abren la recuperación: en
  Lima el pedido pasa a «Por reprogramar Lima» y Grupo GF lo toma con una salida
  nueva (Almacén la arma desde stock). La ventana no vence mientras Aliclik no
  cierre la guía. Solo el rechazo: WhatsApp, el agente de voz y el reintento
  automático de Lima ya lo excluyen, así que nadie llama ni crea guías solo.
- Cualquier intento fallido con el paquete en el almacén central de Aliclik
  (`STORE_CENTRAL`) deja de bloquear otra salida, como `TO_RETURN` desde el 04-11.

**Sin migración**, sin crons ni variables nuevas. `MOM_RESOLUTION_VERSION` sube a
`mom-v1.39`: el cron `master-reconcile` (cada 10 minutos) recalcula los pedidos
solo. Medido el 05-11-2026: 3 pedidos de Lima y 9 de Provincia cambian de «En
tránsito» a «Por reprogramar Lima» / «En gestión Reproprovincia».

**Qué mirar después.** #KP200684 en el Master: «En curso · Por reprogramar
Lima»; en Grupo GF Courier → Pedidos disponibles → «Con salida previa», se
marca, se elige Alexis y «Tomar y asignar».

**Marcha atrás.** Revertir el commit. No escribe nada en la base; el cron
vuelve a poner esos pedidos «En tránsito» con la versión anterior.

### 05-11-2026 · Lista de pago adelantado (la lista negra) por celular (0309, MOM §41)

Quien rechazó un pedido en la puerta o no lo recogió en la agencia paga el
total por adelantado. Kapta lo frena al confirmar, al crear cualquier guía, en
«Generar pedido» y en el bot de Kapso (422 `prepay_required`); la ficha muestra
el aviso y «Enviar link de pago» (Flow, por el total o por el saldo si ya hay
un adelanto). Una guía Swayp de un pedido pagado completo sale con cobro cero. La regla automática nace
**apagada**; la lista se ve en «Pago adelantado» y se cambia con
`prepay_list.manage` (dueño y admin). Sin variables nuevas.

1. **Migración `0309_prepay_list.sql`**, a mano, ANTES del código. No toca
   filas y es idempotente:
   - tabla `prepay_list_entries` (una alta viva por organización y celular,
     índice único parcial; una alta no se reescribe, solo se quita, con un
     trigger que lo sostiene; al quitarla guarda en `removed_known_order_ids`
     los pedidos que ya la disparaban);
   - tabla `prepay_list_settings` (`auto_mode` apagado/simulación/activo,
     `last_simulation`, `last_run`);
   - lectura para miembros de la organización (`auth_org_ids()`), todo para
     `service_role`.
2. Comprobar:
   ```sql
   select to_regclass('public.prepay_list_entries'), to_regclass('public.prepay_list_settings');
   select indexname from pg_indexes where indexname = 'prepay_list_entries_active_uniq';
   ```
3. Desplegar el código. Si sale antes de la migración no frena nada (la lista
   se lee vacía), pero la página dice «Aún no está instalada» y el panel muestra
   la regla como «No instalado».
4. Cron nuevo en `vercel.json`: `/api/cron/prepay-list` a los 11 de cada hora
   (solo producción, `CRON_SECRET`). Con la regla apagada no hace nada.
5. **El owner**, en Automatizaciones → Lista de pago adelantado: pasar la regla
   a **Simulación**, revisar «Entrarían N clientes…» (medido el 05-11-2026:
   unos 692 en seis meses) y luego a **Activo**.
6. **WordPress** (lo entrega el owner): copiar
   `docs/kapta/wordpress/kapta-prepago.php` a `wp-content/mu-plugins/` de cada
   tienda y definir en `wp-config.php` `KAPTA_PREPAY_URL`
   (`https://<Kapta>/api/webhooks/woocommerce/<id de la tienda>/prepago`) y
   `KAPTA_PREPAY_SECRET` (el secreto de los webhooks de WooCommerce que van a
   Kapta). **COD Core**: entregar `docs/kapta/cod-core-prepago.md` (la llamada
   a Kapta va solo desde el servidor: el secreto nunca en el navegador).

**Marcha atrás.** Poner la regla en Apagado (no quita a nadie) o quitar las
altas desde «Pago adelantado». Revertir el commit: el código anterior no lee las
tablas; pueden quedarse. Quitar el mu-plugin devuelve el contra entrega en el
checkout.

### 05-11-2026 · Reintentos de Lima: «Sin ubicación» y la ubicación por dirección (Google) (0308, MOM §9.5, §38 y §40)

La simulación de los reintentos Aliclik de Lima dio 18 de 19 «Este pedido no
tiene coordenada»: los pedidos de WooCommerce en Lima casi nunca la traen.
Ahora eso es «Sin ubicación: falta la coordenada» (se reintenta, no cuenta para
el tope, no avisa), y el owner puede medir Lima y, si cumple B con el edificio,
encender la ubicación por dirección (Google) para los reintentos. Sin crons ni
variables nuevas: usa `GOOGLE_GEOCODING_API_KEY` (ya en Vercel) y el cupo de
400 por día que comparte con Chatby.

1. **Migración `0308_lima_retry_geocode.sql`**, a mano, ANTES del código. No
   toca filas y es idempotente:
   - `lima_retry_auto_settings.geocode_enabled` (boolean, **apagado** por
     defecto);
   - el check de `lima_retry_auto_log.outcome` acepta `sin_ubicacion`;
   - tabla `geocode_pilot_runs` (solo cuentas), lectura para miembros de la
     organización y todo para `service_role`.
2. Comprobar:
   ```sql
   select column_name from information_schema.columns
    where table_name = 'lima_retry_auto_settings' and column_name = 'geocode_enabled';
   select to_regclass('public.geocode_pilot_runs');
   ```
3. Desplegar el código. **No antes de la migración:** el check viejo rechaza
   `sin_ubicacion`, así que en Activo el renglón de un pedido sin coordenada se
   quedaría «en curso» (cuenta para el tope todo el día) y la simulación no lo
   guardaría. El panel mostraría la ubicación por dirección como «No
   instalado».
4. **El owner**, en Automatizaciones → Reintentos Aliclik en Lima → Ubicación
   por dirección: «Medir la ubicación por dirección en Lima» (hasta 150
   consultas a Google por día de Lima, sumando las mediciones de hoy; mejor no
   el mismo día que otro piloto). Si la última
   medición cumple B con el edificio (≥ 90 % de los puntos ROOFTOP a 300 m o
   menos, con ≥ 30 puntos), puede encender el interruptor. Escribir el
   resultado en `docs/kapta/geocodificacion-propuesta.md`.

**Marcha atrás.** Apagar el interruptor desde el panel (o
`update lima_retry_auto_settings set geocode_enabled = false`). Revertir el
commit: el código anterior no lee la columna ni la tabla, pero un renglón
`sin_ubicacion` en el log se mostraría con su clave en vez de la etiqueta; la
columna, el check y la tabla pueden quedarse.

### 04-11-2026 · Panel de automatizaciones y reintentos Aliclik automáticos (0306)

Aplicar `db/migrations/0306_automations_panel.sql` **antes** de publicar. Crea
`lima_retry_auto_settings`, `lima_retry_auto_variants`, `lima_retry_auto_log` y
`automation_switch_events`, con RLS de solo lectura para miembros. No cambia
datos: todas las variantes de reintento nacen apagadas (sin fila = apagado) y
ninguna otra automatización cambia de estado. Sin la migración, el panel no
carga y la pasada `/api/cron/lima-retry-auto` no hace nada.

Al publicar entra el cron `/api/cron/lima-retry-auto` (`23 13-18 * * *`, de 8:23
a 13:23 de Lima). Con todo apagado no lee pedidos. El permiso nuevo
`automations.manage` lo tiene el dueño por su rol; a otra persona se le concede
en Equipo. Marcha atrás: dejar las variantes en Apagado desde el panel (o borrar
sus filas); el código anterior no lee estas tablas.

### 02-11-2026 · Coordenada por dirección: el piloto (sin migración)

Solo la variable `GOOGLE_GEOCODING_API_KEY` en Vercel (Production, sensible,
solo servidor: sin `NEXT_PUBLIC_`). **La crea el owner** en Google Cloud: un
proyecto con **Geocoding API** (la clásica, «v3»: `maps/api/geocode/json`, no
la v4 GeocodeAddress) y facturación, la clave **restringida a Geocoding API** y
la cuota «v3 requests per day» en **400**, más un tope o alerta de gasto. No se
pega en el chat. Con ella aparece activo el botón de Ajustes → «Coordenada por
dirección (piloto)», que mide y no escribe nada (ver
`docs/kapta/geocodificacion-propuesta.md`). Sin ella el botón dice «Falta
GOOGLE_GEOCODING_API_KEY en Vercel» y no se llama a Google. Marcha atrás:
borrar la variable.

### 01-11-2026 · Bloques para asesoras administradoras (0299)

Aplicar `db/migrations/0299_lead_routing_admin_advisors.sql` antes de publicar.
Reemplaza únicamente el alcance de Leads: una persona con rol base Admin y
función Asesora respeta sus bloques. No modifica roles, permisos, asignaciones,
reservas ni citas. Dueño, Supervisión/Administración funcional y administradores
sin función Asesora conservan la vista completa.

El owner autorizó activar el reparto con los bloques ya guardados. Hacerlo
tras verificar la migración y los controles, mediante `save_lead_routing` con
la revisión actual y las mismas asignaciones: conservar la cobertura, las 24
horas y el historial de activación. Comprobar el alcance de Albornoz y Reyna,
los contadores y el rechazo de un frío antiguo sin reserva ni cita propia;
un frío nuevo sigue en Principal durante su oportunidad inicial.

### 01-11-2026 · Confirmó por Chatby: confirmación y guía Aliclik automáticas con tope (0297, MOM §6.1)

Decisión del owner (01-11-2026). Cada 10 minutos (`/api/cron/chatby-autoconfirm`,
`9,19,29,39,49,59 * * * *`) Kapta lee en Chatby —los mismos dos GET de la
ficha, solo lectura, hasta 20 pedidos por pasada— los pedidos de Provincia COD
en Por confirmar de las últimas 72 h. Si el mensaje de la clienta nombra el
pedido, dice confirmar y pagar en casa, el monto coincide con el total (menos
de S/ 1) y la dirección es completa y la del pedido, lo confirma por
`register_confirmation_attempt_v2` (sin actor, `source = 'chatby'`). Después
crea su guía Aliclik por el camino del botón, hasta 20 por día de Lima. Lo que
no cuadra queda para la asesora con el motivo en la línea de tiempo. Sin
variables nuevas: usa `CHATBY_API_KEY`, `ALICLIK_WRITE_ENABLED` y `CRON_SECRET`.

1. **Migración `0297_chatby_autoconfirm.sql`**, a mano, ANTES del código (sin
   ella el cron responde `skipped: sin_migracion_0297` y no hace nada). Crea
   `chatby_auto_settings` (por organización: `enabled`, `guide_enabled`,
   `daily_cap`, `window_hours`, `max_orders_per_run`, `recheck_minutes`) y
   `chatby_auto_checks` (la marca de procesado por pedido: resultado, motivo, id
   del mensaje y estado de la guía; sin conversación ni dirección), con RLS de
   lectura y escritura solo del servidor. Inserta una fila **encendida** con
   `daily_cap = 20` por organización con tiendas activas que no sea tienda
   cliente de Grupo GF: lo pidió el owner. Es idempotente.
2. Comprobar:
   ```sql
   select org_id, enabled, guide_enabled, daily_cap from chatby_auto_settings;
   ```
3. Desplegar el código. Primera pasada en seco, con el secreto:
   `GET /api/cron/chatby-autoconfirm?dry=1` (lee Chatby y dice qué confirmaría y
   qué guía cotizaría, sin escribir nada).
4. Para apagarlo: `update chatby_auto_settings set enabled = false where org_id = …;`
   (o `guide_enabled = false` para confirmar sin crear guías).

**Marcha atrás.** Apagar la fila basta. Revertir el commit quita el cron; las
tablas pueden quedarse (nadie más las lee). Lo ya confirmado y las guías creadas
quedan como hechos del historial.

### 31-10-2026 · Equipo → Leads: bloques por asesora (0295)

Aplicar `db/migrations/0295_team_lead_blocks.sql` antes del código. Instala
tablas de configuración e historial con RLS, RPCs solo de servicio y validación
diferida de cobertura; no cambia leads, llamadas, reservas ni asignaciones.
El código nuevo falla cerrado si no puede comprobar el alcance.

Después del despliegue: Equipo → Leads. Marcar Principal en Medaly
(`millonestania5`), Albornoz, Jessica y Daphne; Recuperación en Reyna. Revisar
también los permisos de las demás asesoras. El respaldo es optativo y separado.
Guardar puede preparar la selección con el reparto apagado. Para activarlo,
marcar «Activar reparto por bloques» y guardar: los cinco bloques deben tener
alguien asignado con acceso a cada tienda. El plazo inicial es 24 horas corridas.
Verificar con dos sesiones, una principal y otra de recuperación: misma tienda,
listas y contadores propios, búsqueda/apertura de un lead ajeno denegada,
reserva propia y cita conservadas. Probar respaldo con principal desconectado
y ocupado. Supervisión mantiene el universo. Desactivar desde Equipo devuelve
el acceso previo, sin borrar configuración ni historial.

Turnkey checklist to put the dashboard live on **Supabase + Vercel**. The steps
below are the ones that need a browser/computer (creating projects, OAuth,
pasting credentials). Everything else (code, migrations, tests, CI) is already
done.

Estimated time once you have the accounts: **~20–30 min**.

---

## 0. Generate the two infra secrets

```bash
openssl rand -base64 32   # → ENCRYPTION_KEY (AES-256-GCM key for token encryption)
openssl rand -hex 32      # → CRON_SECRET
```

Keep these somewhere safe. `ENCRYPTION_KEY` must never change after stores are
connected (it decrypts their tokens).

## 1. Create the Supabase project

1. supabase.com → New project. Choose a region close to your users.
2. **Project Settings → API**: copy
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon public` key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` key → `SUPABASE_SERVICE_ROLE_KEY` (server-only!)
3. **Project Settings → Database → Connection string (URI)** → `DATABASE_URL`
   (use the direct connection or the session pooler for migrations).

## 2. Apply the schema + RLS

From a machine with `psql`:

```bash
psql "$DATABASE_URL" -f db/apply.sql
```

This runs `0001_init`, `0002_rollups`, `0003_refunds` and `supabase/policies.sql`
(idempotent). Supabase already provides the `authenticated` / `service_role`
roles and the `auth` schema, so it just works.

> [!WARNING]
> **Desplegar NO aplica migraciones.** El `build` es `next build` a secas: no hay
> `vercel-build`, ni `buildCommand`, ni paso de migración en ninguna parte. Cada
> migración nueva se aplica **a mano**, con el comando de arriba, y conviene
> hacerlo **antes** de que salga el código que la necesita — así el despliegue
> encuentra la base lista en vez de al revés.
>
> **Qué pasa si se olvida**, porque pasó el 19-08-2026 con la 0123: el código
> salió llamando a un RPC que no existía, el barrido del Master atrapó el error y
> siguió, y la cuarta puerta se quedó horas sin detectar un solo desfase mientras
> el informe del cron salía impecable. Un trabajo que no puede mirar se parece
> demasiado a uno que miró y no encontró nada. Desde entonces el informe de
> `/api/cron/master-reconcile` trae **`staleDoorError`** justo para distinguirlos:
> si no es `null`, la primera sospecha es una migración sin aplicar.
>
> **Y ojo con los índices sobre tablas grandes.** Un `create index` normal bloquea
> las escrituras de su tabla mientras se construye — instantáneo en el Postgres
> vacío de CI, nada instantáneo sobre `shipments` en producción. Cuando una
> migración cree índices ahí, córrelos antes por separado en su forma
> concurrente, que no bloquea, y luego el fichero completo (los encontrará
> creados y se los saltará):
>
> ```sql
> create index concurrently if not exists <nombre> on <tabla> (<columnas>);
> ```
>
> `concurrently` no puede ir dentro de una transacción, y por eso las migraciones
> no lo usan: `db/apply.sql` las aplica en bloque y fallaría.

## 3. Configure Auth

**Authentication → Providers**

- **Email**: enable. (Magic links work out of the box with Supabase's email; for
  production volume configure your own SMTP under Project Settings → Auth.)
- **Google**: enable, paste a Google OAuth **Client ID/Secret**
  (Google Cloud Console → Credentials → OAuth client, type *Web application*).
  In Google, add the authorized redirect URI:
  `https://<YOUR-PROJECT>.supabase.co/auth/v1/callback`.

**Authentication → URL Configuration**

- **Site URL**: `https://<your-vercel-domain>`
- **Redirect URLs**: add
  - `https://<your-vercel-domain>/auth/callback`
  - `http://localhost:3000/auth/callback` (for local dev)

> SMTP note: if you don't configure SMTP, the team "invite by email" flow falls
> back to creating the user without sending mail — they can still sign in with
> Google using that same address. Configure SMTP to actually send invites.
>
> Supabase's built-in mail service is meant for testing and can be cut off if
> too many messages bounce (it warned us on 29-12-2026). If you use a Resend
> domain for SMTP, turn **click tracking off** for it: rewritten links can break
> one-time sign-in links, so use a separate subdomain from the marketing one.

## 4. Deploy to Vercel

1. vercel.com → New Project → import `frankzk/kapso-sales-dashboard`.
2. Framework preset: **Next.js** (auto-detected). Build command/output default.
3. **Environment Variables** (Production + Preview):

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | from step 1 |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | from step 1 |
   | `SUPABASE_SERVICE_ROLE_KEY` | from step 1 (server-only) |
   | `ENCRYPTION_KEY` | from step 0 |
   | `CRON_SECRET` | from step 0 |
   | `NEXT_PUBLIC_SITE_URL` | `https://<your-vercel-domain>` |
   | `SHOPIFY_API_VERSION` | `2025-01` (optional) |
   | `KAPSO_API_BASE` | `https://api.kapso.ai/platform/v1` (optional) |
   | `ALICLIK_API_BASE` | `https://api.aliclik-dev.com` (optional; **pon la de producción cuando Aliclik la entregue**) |
   | `ALICLIK_WRITE_ENABLED` | `false` por defecto. `true` habilita CREAR guías en Aliclik |
   | `SHALOM_API_KEY` | API key (`sk_…`) del wrapper de Shalom. **Global: una para todas las tiendas.** Sin ella no aparece «+ Guía Shalom» (ver 5ñ) |
   | `SHALOM_API_BASE` | `https://api.shalom-api-peru.com` (optional). **El host a secas, sin `/v1`**: el cliente ya añade la ruta, y una base con `/v1` produce `/v1/v1/…` → 404. Si no existe la variable, el valor por defecto ya es el correcto |
   | `OLVA_TRACKING_APIKEY` | La `apikey` con la que la página pública de Olva (`tracking.olvaexpress.pe`) llama a `reports.olvaexpress.pe/webservice/rest/getTrackingInformation`. **Es de Olva, no nuestra**: se captura en DevTools → Red al consultar un tracking, y la pueden rotar sin aviso. Sin ella el cron `olva-reconcile` se salta y los estados de Olva se marcan a mano (ver §12 del MOM) |
   | `OLVA_TRACKING_API_BASE` | `https://reports.olvaexpress.pe` (optional) |
   | `CHATBY_API_KEY` | La clave «KAPTA» de la API de Chatby, para la pestaña «Chatby» de la ficha del pedido. **La emite Chatby**: `app.chatby.io/settings#/api` → «Create API Token» (nombre «KAPTA», solo «Manage Flow», workspace AURELA KENKU, bot Aurela Kenku BOT), aparte de la de Make para poder revocarla sola. Solo servidor (sin `NEXT_PUBLIC_`). Sin ella la pestaña dice que falta conectar Chatby (ver 5q.1) |
   | `GOOGLE_GEOCODING_API_KEY` | Clave de la Geocoding API clásica («v3») de Google, para el piloto de Ajustes → «Coordenada por dirección (piloto)». **La crea el owner** en Google Cloud, restringida a Geocoding API, con la cuota «v3 requests per day» en 400 y tope de gasto. Solo servidor (sin `NEXT_PUBLIC_`). Sin ella el botón dice que falta y no consulta nada |
   | `CHATBY_WEBHOOK_SECRET` | Secreto del «Live Chat Webhook» de Chatby. **Lo elegís vos** (`openssl rand -hex 32`), no lo emite Chatby. Va también en Chatby → Integrations → Live Chat Support → Webhook, campo *Custom Header*: `X-Webhook-Secret: <valor>`. Sin él el receptor rechaza todo (ver 5q) |
   | `META_APP_SECRET` | *App Secret* de la app de Meta — **lo emite Meta**, es el mismo que ya usa la Marketing API. Con él se verifica la firma `X-Hub-Signature-256` de cada entrega del webhook de página/Instagram. Sin él el receptor rechaza todo (ver 5s) |
   | `META_WEBHOOK_VERIFY_TOKEN` | Token del apretón de manos del webhook de Meta. **Lo elegís vos** (`openssl rand -hex 32`) y lo tecleás en el panel de Meta al dar de alta la URL. Sin él Meta **nunca activa la suscripción** y no llega nada, sin error visible (ver 5s) |
   | `ANURA_CLICK2DIAL_TOKEN` | El token de Click2Dial de Anura (Integraciones → Click 2 Dial → Generar token). **Lo emite Anura.** Solo servidor (sin `NEXT_PUBLIC_`). Sin él no aparece «Llamar con Anura» (MOM §8.7) |
   | `ANURA_ORG_ID` | Opcional. El id de la organización dueña de la central de Anura: ninguna otra ve el botón ni Ajustes › «Telefonía Anura». Vacío, sirve a cualquier organización; ponerlo antes de sumar una segunda |
   | `ANURA_RECORDING_HOSTS` | Opcional. Hosts extra, separados por comas, desde los que se bajan las grabaciones de Anura (además de `anura.pe`, `anura.com.pe` y `anura.com.ar`). Solo si la bitácora dice «Grabación descartada» |

   `DATABASE_URL` is only needed for migrations; you don't have to add it to
   Vercel.
4. Deploy. The crons in `vercel.json` are picked up automatically; Vercel sends
   `Authorization: Bearer $CRON_SECRET`:
   - `/api/cron/sync` — every 5 min (reconciliation + ops snapshots). Recorre
     las tiendas activas en serie. **No barre el Master**: eso lo hace el cron de
     abajo, por el motivo que explica.
   - `/api/cron/master-reconcile` — cada 10 min, intercalado con el sync
     (`5,15,25,…`). Pone al día las filas de `order_master` que se quedaron con
     la etapa vieja. **Es un cron aparte a propósito, y es la tercera vez que
     este repositorio aprende lo mismo**: el barrido era la última línea de
     `runStoreSync`, y con las tiendas recorriéndose en serie bajo un solo
     `maxDuration`, a la segunda no le llegaba nunca. Medido el 17-08-2026:
     Kenku con 207 pedidos desfasados y 50 h de media, Aurela con cero. Ahora
     tiene reloj propio y lo reparte entre las tiendas que faltan.
     El informe por tienda dice `requested/written/failed/deferred` y el
     `budgetMs` que le tocó: **`failed` distinto de cero es un fallo**, pero
     `deferred` solo dice que no cupo y vuelve en la pasada siguiente — si no
     baja nunca, el presupuesto se quedó corto.
   - `/api/cron/telegram-summary` — daily 13:00 UTC (per-store daily summary).
   - `/api/cron/aliclik-catalog` — cada hora, en el minuto 7. Refresca el espejo
     del catálogo de Aliclik (EAN, stock por almacén, agencias Shalom). Solo
     lectura. Era diario (09:00 UTC) hasta el 2-10-2026: lo que cambiaba en
     Aliclik durante el día no se veía hasta el día siguiente y bloqueaba la
     creación de pedidos hasta que alguien sincronizaba a mano. Si falla solo la
     pasada `isAgency=true`, se guarda el resto y la elegibilidad para agencia
     queda la de la sincronización anterior (con aviso en el informe), en vez de
     marcar todo el catálogo como no apto para agencia.
   - `/api/cron/aliclik-reconcile` — cada 20 min. Red de seguridad del webhook de
     Aliclik, que llega **sin firma y sin garantía de entrega**: relee los
     pedidos de los últimos 14 días y resuelve las creaciones que se fueron en
     timeout. Si el webhook falla, un estado tarda como mucho un ciclo. Deja
     constancia de cada pasada en `aliclik_sweep_state`, que es de lo que se fía
     el cierre de abajo.
   - `/api/cron/aliclik-close` — cada 20 min, al medio de las del barrido
     (`10,30,50`). Caduca los candados de creación que ya no protegen nada
     (MOM §10.2) y persigue de una en una a las guías vivas que la ventana de 14
     días ya no alcanza — sobre todo devoluciones, que tardan semanas.
     **Es un cron aparte a propósito**: las dos tareas iban al final del barrido
     y dejaron de ejecutarse por completo cuando el recorrido empezó a agotar
     `maxDuration`. Si vuelven a fallar, el informe dice por dónde: `orphansHeld`
     explica cada candado que no se soltó y `sweepAgeMinutes` delata un barrido
     que dejó de completarse.
   - `/api/cron/aliclik-scheduled` — cada hora de 8:00 a 13:00 de Lima
     (`7 13-18 * * *` UTC). Crea la guía Aliclik de los pedidos de Provincia COD
     programados para hoy (MOM §6.2), por el mismo camino que el botón y sin
     levantar excepciones. Lo que falla avisa por Telegram, un mensaje por
     pedido, al grupo urgente de la tienda o, si no tiene, al del resumen diario.
     Solo en producción y con `ALICLIK_WRITE_ENABLED=true`; `?dry=1` cotiza y
     dice qué haría sin crear ni avisar. **Sin migración.**
   - `/api/cron/backup` — daily 08:00 UTC (~03:00 Lima). Snapshots the
     dashboard-native tables (`leads`, `lead_calls`, `shipment_calls`) to CSV in
     the private Supabase Storage bucket `db-backups` (auto-created, keeps the
     last 14), and pings Telegram. **No manual setup.** This is a lightweight
     complement to Supabase's daily backups / PITR, not a replacement — it
     covers table-level loss (bad migration, accidental DROP), not "whole
     project gone". **Restore:** download the CSV from the bucket and `COPY`/
     import it back into the table.
   - `/api/cron/invoices` — cada 10 min (a los :06, :16, …). Emite o simula las
     boletas por RUC (MOM §35). No hace nada mientras todos los RUC estén
     «Apagado»; ver la sección «Comprobantes SimpleFact por RUC».
   - `/api/cron/product-photos` — cada hora, en el minuto 48. Copia al bucket
     privado `product-photos` (se crea solo) las fotos de producto que
     `/api/wa-image` pone en la cabecera de las plantillas de WhatsApp, para
     cuando el CDN de Shopify ya no las sirva (MOM §39). `?dry=1` solo cuenta.
     **Sin migración.** Ver la entrada del 23-10-2026.
   - `/api/cron/woo-webhooks` — cada hora, en el minuto 34. Lee (solo `GET`)
     los webhooks de cada tienda con WooCommerce conectado y avisa en Ajustes →
     WooCommerce si un tema de pedido no tiene uno activo que entregue a esa
     tienda (MOM §38.14). Nunca los cambia. `?dry=1` revisa sin escribir.
     **Sin migración.** Ver la entrada del 25-10-2026.
   - `/api/cron/anura-recordings` — cada 10 min (a los :01, :11, :21, :31,
     :41 y :51). «Llamar con Anura» (MOM §8.7): suelta las llamadas colgadas,
     marca «vencida» lo que ya no se puede copiar, reintenta copiar a
     `anura-recordings` las grabaciones «pendiente» y poda la bitácora de
     avisos. `?dry=1` solo cuenta. **Sin migración** (usa la 0310 y la 0311).
     Ver la entrada del 06-11-2026.

### Pases a mano (bajo `/api/cron`, pero SIN horario)

No todo lo que vive bajo `/api/cron` es periódico. Estas rutas comparten la
autorización por `CRON_SECRET` y nada más: **no están en `vercel.json`** y no se
disparan solas. Se llaman cuando hace falta.

- `/api/cron/reprocess-vouchers` — relee los comprobantes de pago que quedaron
  en estado observado y rellena lo que falta. Existe porque la visión corre
  **una sola vez**, al subir el comprobante, y su lectura queda cacheada en la
  columna `vision`: arreglar el lector no mueve lo ya cargado.

  **El simulacro es el modo por defecto.** Sin `escribir=1` calcula todo, te
  devuelve el informe y no toca la base:

  ```
  GET /api/cron/reprocess-vouchers?secret=<CRON_SECRET>
  GET /api/cron/reprocess-vouchers?secret=<CRON_SECRET>&escribir=1
  ```

  Acepta `limit=N` para acotar la pasada. Corta por reloj a los 240 s e informa
  en `deferred` cuántos quedaron para la siguiente llamada — si ese número nunca
  baja, el presupuesto se quedó corto.

  Solo **rellena huecos**: nunca pisa un valor que ya esté, porque puede haberlo
  escrito una persona mirando la imagen. No toca `revision_admin`, donde hay
  alguien revisando. Y pega una vez a la API de Anthropic por comprobante, con
  la clave de cada tienda, así que no es gratis.

  El mismo trabajo se puede correr desde una máquina con el repo con
  `pnpm exec tsx scripts/reprocess-vouchers.ts`; la lógica está compartida en
  `lib/voucher-reprocess.ts` para que las dos formas no puedan discrepar.

> **Cron on Vercel Hobby**: the Hobby plan runs cron jobs only ~once/day, and
> caps them at two. This project declares **twelve**, nine of them sub-hourly, so
> `vercel.json` as it stands only deploys on **Pro** — where Vercel runs each one
> at its declared cadence and no external scheduler is needed.
>
> There used to be a GitHub Actions fallback here (`cron-sync.yml`) that called
> `/api/cron/sync` every five minutes for the Hobby case. **It was deleted on
> 2026-08-17, and the reason is worth keeping**: its one step began with
>
> ```bash
> if [ -z "$APP_URL" ] || [ -z "$CRON_SECRET" ]; then echo "…skipping"; exit 0; fi
> ```
>
> and neither secret was ever set. So it ran on schedule, never touched
> production, and **reported success every single time**. Months of green ticks
> for a job that did nothing — a check that cannot fail carries no information,
> and is worse than no check, because the row in Actions reads as coverage. It is
> the same defect as the `macro_version is null` query removed in #453: a door
> that cannot open still gets counted as a door.
>
> **If you ever drop to Hobby** and need the cadence back, re-add a scheduled
> workflow that POSTs to `/api/cron/sync` with `Authorization: Bearer
> $CRON_SECRET` — but make a missing secret **fail the job**, never skip it, and
> put it on the repo's **default branch** (scheduled workflows only run there).
> Note also that GitHub's scheduler does not honour `*/5` on a busy repo: the
> observed spacing was 20–40 minutes.
>
> Webhooks ingest orders in real time regardless; the cron only handles
> reconciliation, the Kapso pull and ops snapshots.

## 5. First login + connect a store

1. Open the site → **Login** (Google, or «Entrar con un enlace por correo»).
2. You'll be prompted to **create an organization** (you become its owner).
3. **Conectar tienda**, providing the per-store credentials (encrypted at rest,
   never stored in the repo or env):
   - **Shopify Admin API access token** — from a Shopify *custom app*
     (Settings → Apps and sales channels → Develop apps → your app → API
     credentials → Admin API access token, `shpat_…`). Scopes needed:
     `read_orders`, `read_draft_orders`, `write_draft_orders`, `read_products`,
     `read_customers`.
     The draft scopes power the abandoned-cart / Releasit COD feature (read
     open/completed drafts and let "Generar pedido" complete a draft into an
     order); `read_products` powers the order form's catalog picker (productos
     reales con stock + precio); `read_customers` powers the leads drawer's
     "Pedidos anteriores" (Shopify can't search orders by phone, so we resolve
     the customer by phone and read their orders — the local table is kapso-only).
     - *Alternative — "Install on Shopify" (OAuth):* create a Shopify app, set
       its redirect URL to `{NEXT_PUBLIC_SITE_URL}/api/shopify/callback`, scopes
       `read_orders,read_draft_orders,write_draft_orders,read_products,read_customers`,
       and add `SHOPIFY_APP_API_KEY` + `SHOPIFY_APP_API_SECRET`
       to Vercel. Then create the store with the token blank and click
       **Instalar con Shopify** in store **Ajustes** — the token is captured,
       encrypted, webhooks registered and backfill run automatically.
     - *Existing stores must re-grant the draft + product + customer scopes:* re-run
       `/api/shopify/install?storeId=<id>` (OAuth, or click **Reconectar con
       Shopify** in store **Ajustes**) or paste a custom-app token that already
       includes them. Until then the abandoned-cart feature stays empty (the draft
       sync logs a scope error, non-breaking), the order form's catalog picker
       returns nothing (falls back to manual items), and the leads drawer's
       "Pedidos anteriores" stays empty (degrades gracefully).
   - **Shopify API secret key** — same app → *API secret key*. Used to verify
     webhook HMAC. (Without it, webhooks can't be verified.)
   - **Kapso API key** — Kapso dashboard → Integrations → API keys.
   - **WhatsApp phone number id** + Kapso project id (optional but enables the
     funnel + operational family).
4. On save, the app validates the token, **registers** `orders/create` +
   `orders/updated` + `draft_orders/create|update|delete` webhooks pointing at
   `https://<your-domain>/api/webhooks/shopify/<storeId>`, and runs an initial
   **backfill** of `tag:kapso` orders.

## 5b. Abandoned browse (Búsquedas abandonadas) via Shopify Flow

A second, lower-intent web source: a Shopify Flow that fires on **"Customer left
online store"** posts the identified visitor + the product they viewed to the
dashboard, creating a `🔎 Búsqueda abandonada` lead — only when a phone is
present, and only if no lead already exists for that phone (it never downgrades a
WhatsApp / cart / campaign lead).

1. **Set the per-store secret.** Generate one (`openssl rand -base64 24`), then in
   **Ajustes de la tienda → Rotar credenciales**, paste it into *Secreto webhook
   de Shopify Flow (búsquedas)*. Store the same value as a Shopify **secret** for
   the Flow action.
2. **Build the Flow** (Shopify Admin → Settings → Flow): trigger *Customer left
   online store* → action **Send HTTP request**:
   - **POST** `https://<your-domain>/api/webhooks/flow/<storeId>`
   - Headers `Content-Type: application/json` and
     `X-RecoverOps-Secret: {{ the secret from step 1 }}`.
   - Body (Liquid) carrying at least: `source: "abandoned_browse"`,
     `abandonment.id`, `customer.phone`
     (`{{ customer.defaultPhoneNumber.phoneNumber }}`), `customer.name`,
     `productsViewed[]`, `productsAddedToCart[]`, `sentAt`.
   - **Optional but recommended** — to classify by district, also send the saved
     address: `customer.defaultAddress.city` (→ distrito), `.province`,
     `.address1`. Without it, browse-only leads land in *Frío* with the viewed
     product shown for context.
3. **Validate.** `GET https://<your-domain>/api/webhooks/flow/<storeId>` →
   `{ ok: true }`. Trigger a real browse → the lead appears in *Por llamar* with
   the `🔎 Búsqueda` chip; the server logs `[flow-webhook]` with the payload
   *shape* (booleans/counts, no PII). Re-delivering the same `abandonment.id` does
   not duplicate; a phone that already has a lead is left untouched.

## 5c. Winback (Recuperación de clientes, 60 días) via Shopify Flow

A re-engagement message for customers with **no new purchase in ~60 days**: a
Shopify Flow posts the lapsed customer to the same Flow webhook with
`source: "winback"` and the dashboard fires the Meta-approved WhatsApp template
(discount coupon + store-link button). It is a **pure send** — no lead is
created; if the customer replies, the normal Kapso inbound flow takes over.

1. **Create + approve the template** (Kapso → Templates), e.g.
   `recuperacion_60d_1` with `{{1}}` = customer first name and a static URL
   button (a `https://<storefront>/discount/<CODE>` link auto-applies the coupon).
2. **Configure it in Settings** (Ajustes de la tienda → *Recuperación de
   clientes*): enable + template name + language. Uses the same
   *Secreto webhook de Shopify Flow* as §5b (set it up first if missing).
3. **Build the Flow** (Shopify Admin → Flow): trigger **Order created** →
   **Wait 60 days** → **Condition** "customer has not ordered since" (e.g.
   `customer.lastOrderId == order.id` / `numberOfOrders` unchanged) → action
   **Send HTTP request**:
   - **POST** `https://<your-domain>/api/webhooks/flow/<storeId>`
   - Headers `Content-Type: application/json` and
     `X-RecoverOps-Secret: {{ the §5b secret }}`.
   - Body (Liquid):
     ```json
     {
       "source": "winback",
       "event": "winback_60d",
       "order": { "id": "{{ order.id }}" },
       "customer": {
         "id": "{{ order.customer.id }}",
         "name": "{{ order.customer.firstName }}",
         "phone": "{{ order.customer.defaultPhoneNumber.phoneNumber }}"
       },
       "sentAt": "{{ "now" | date: "%Y-%m-%dT%H:%M:%S%z" }}"
     }
     ```
4. **Semantics.** Idempotent per order cycle (`winback-<order.id>`): Flow
   retries dedupe; a customer who buys again and lapses again enters a new
   cycle (new order id) and gets the next message — intended. The send is
   skipped (event still recorded) when the config is disabled, the phone is
   missing, or there's no name for `{{1}}`. If the phone has a lead, the send
   is logged on its Historial as a `system` entry.

## 6. Invite your team

**Equipo** → invite by email with a role:
- **owner / admin**: see every store in the org.
- **viewer**: only the stores you explicitly grant (checkboxes per store).

## 5d. Ventas por fuente y cierre (atribución auditable)

The store dashboard's **"Ventas por fuente y cierre"** module attributes every
active order to exactly ONE acquisition source and ONE closing channel, so the
buckets always reconcile to the headline net revenue (Σ fuentes = Σ canales =
total). It's the audit tool — click a source to see its orders (código, fecha,
neto, canal, cupón) and sanity-check the assignment.

- **Source** precedence: winback (used a coupon AND got the recuperación-60d
  template ≤30 días antes) ▸ the customer's lead source (Meta Ads / carrito /
  búsqueda / orgánico) ▸ "Sin atribuir" (order whose phone has no lead — pure web
  checkout / histórico, surfaced on purpose).
- **Closing channel**: Asesora (closed via the dashboard: `venta_manual` /
  `carrito_recuperado`) ▸ Bot asistido (an advisor logged activity on the lead
  ≤7 días antes del pedido) ▸ Bot. **Solo dentro de los pedidos del bot y por
  etiquetas**, que la sincronización con Shopify reescribe: aquí «Asesora»
  queda casi siempre en cero. La tarjeta «Canal de cierre» del Consolidado ya
  no usa esto desde el 14-10-2026: clasifica TODAS las ventas por
  `order_sales` (0259, MOM §17.3).
- **Corrección (14-10-2026, 0268):** desde la 0268 la cabecera del tablero
  cuenta todas las ventas (MOM §17.4). Este módulo sigue sobre los pedidos del
  bot: cuadra con el total de esos pedidos, no con la cabecera.
- **ROAS** on the Meta row = attributed revenue / Meta ad spend for the range
  (live from the Marketing API; shows "—" if Meta isn't connected).
- Needs **migration 0030** (`discount_codes` on orders + `winback_sends`). Before
  it runs, the module still renders — winback just can't be detected and coupons
  are ignored; both fill in once orders re-sync after the migration.
- The same source breakdown is appended to the daily **Telegram** summary.

## 5e. Comprobante Yape por visión (opcional)

The **"Yape/Shalom por verificar"** alert fires when a customer pays the advance.
The text/caption detector already catches the explicit cases ("ya pagué", "nº de
operación", or a bot confirmation). A **silent voucher image** (a screenshot sent
with no words) can only be told apart from an unrelated capture by reading it — so
an optional vision check (Claude) inspects the image before firing.

- **Opt-in via env** (Vercel → Project → Settings → Environment Variables):
  - `ANTHROPIC_API_KEY` — enables the vision check. **Without it, detection stays
    text/caption-only** (the safe default: a bare screenshot never trips the
    alert). This is the only required var.
  - `YAPE_VISION_MODEL` — optional; defaults to `claude-opus-4-8`. Set it to a
    cheaper model (e.g. `claude-haiku-4-5`) to lower per-image cost — this is a
    simple per-image classification, so a smaller model is usually plenty.
- **Needs migration 0031** (`yape_vision_checks`) — dedup + audit so each image is
  analyzed **once ever**. Before it runs (or if absent), the check still works but
  can't dedup; with a key set it re-analyzes each run, so apply the migration.
- **What counts as a voucher**: the model must see the Yape interface/logo plus the
  payment indicators (monto, fecha/hora, destinatario "Grupo GF SAC", estado "Pago
  realizado"/"Transferencia exitosa"/"Yapeaste", nº de operación). Only images sent
  **after** the bot asked for the adelanto/voucher are checked; the run is bounded
  (≤12 new images/run) and the verdict is recorded in `yape_vision_checks`
  (`is_voucher`, `indicators`, `model`) for auditing.

## 5f. Drip de seguimiento — no contesta (opcional)

Leads en **No responde / Buzón / Cuelga** reciben automáticamente una plantilla
de WhatsApp para reengancharlos (fuera de la ventana de 24h solo Meta-approved
templates pueden abrir conversación). Reglas fijas: **máx 2 toques** por lead
(~6h después de la gestión sin respuesta y +24h el segundo), **solo 9–20h**
hora de la tienda, nunca si el cliente respondió (`last_inbound_at`), si la
asesora agendó `next_followup_at` o si el lead tiene atención pendiente. Cada
intento queda en `drip_sends` y como nota en el timeline del lead. El toque se
consume aunque Meta rechace el envío (no se re-martilla un número roto), con
una excepción: un **tope de mensajería de Meta** (tier / rate limit) corta el
lote de esa corrida sin consumir toques — el límite es de la tienda, no del
lead, y al resetearse el tier los mismos leads vuelven a salir. Cada envío sale
por el **número por el que escribió el cliente** (`leads.wa_phone_number_id` —
clave en tiendas multinúmero como Kenku), con fallback al número default de la
tienda; un lead sin ninguno de los dos se omite sin consumir toque, así que el
default en Ajustes es opcional pero recomendado como respaldo.

- **Needs migration 0035** (`drip_template_*` en stores, `drip_touches` /
  `last_drip_at` en leads, tabla `drip_sends`). Antes de correrla el paso es un
  no-op (el toggle lee `false`).
- **Plantilla Meta**: crear en el WABA de cada tienda una plantilla con el
  nombre del cliente como única variable `{{1}}` (p.ej. `seguimiento_nr_1`,
  idioma `es`) — idealmente con botones de respuesta rápida para que la
  respuesta reabra la ventana de 24h por el flujo normal de Kapso. Los leads
  sin nombre se omiten.
- **Activación**: Ajustes → *Drip de seguimiento (no contesta)* → Habilitado +
  nombre de plantilla + idioma. Off por defecto; se puede apagar al instante
  desde el mismo lugar.
- **Verificar**: correr el cron y revisar `select * from drip_sends order by
  sent_at desc limit 20;` + la nota "📤 Drip: …" en un lead tocado. El reporte
  del cron trae `dripSent`.
- **Cede los carritos a la secuencia**: cuando la *Secuencia de carritos
  abandonados* (`cart_seq_enabled`) está activa, el drip genérico **omite los
  carritos** (`dripSkipReason` → `carrito_secuencia`) para no mandar dos
  plantillas de marketing al mismo cliente — el carrito recibe
  `carrito_abandonado_1/2` y el genérico queda solo para los no-carrito
  (Frío/Conversó/Distrito). Con la secuencia apagada, el drip sigue cubriendo
  también a los carritos (comportamiento previo).

## 5g. Olas de reencolado de carritos (automático)

Complemento del drip por el canal de LLAMADAS: un lead **con carrito** cuyo
último resultado fue "no logré contactar" (no_responde/buzon/cuelga) y lleva
**48h sin actividad** vuelve a subir con `needs_attention` — la lista lo ordena
primero y el tab "En seguimiento" muestra un **contador rojo** con los que
piden atención. **Máximo 2 olas por lead** (≈ día 2 y día 4; sin tope sería un
ping-pong infinito, porque cada gestión apaga la atención y reinicia el reloj).
Tras la ola 2: o la asesora agenda/dispone, o el auto-archivado de 7 días lo
saca. Los estados de "sí hablé" (contactado/otros productos) y los cierres
(Perdidos) nunca se reencolan; el que dijo que no y quedó marcado
"Cancelado por cliente" queda en paz.

- **Needs migration 0036** (`leads.attention_waves`). Antes de correrla el paso
  es un no-op silencioso. Siempre activo tras la migración (sin toggle); la
  primera corrida del cron ejecuta la "ola inicial" sobre el stock acumulado.
- Cada ola deja una nota en el timeline: `🔁 Reencolado automático: carrito sin
  contacto por 48h (ola 1/2)`. El reporte del cron trae `requeued`.
- El **auto-archivado de 7 días respeta la atención pendiente**: un lead con el
  marcador rojo activo (ola, respuesta nueva, seguimiento vencido) no se
  archiva en silencio — el reloj se reanuda cuando la asesora lo gestiona.

## 5h. Master de Pedidos

Sección nueva (`/dashboard/pedidos`): la vista central de control de la
operación logística de las dos tiendas. **Consolida** lo que ya producen Repro
Provincia, los reportes de couriers y Shopify — no los reemplaza. Cada pedido
tiene UN estado general (`pendiente` / `en_proceso` / `entregado` / `anulado` /
`devuelto`) y un estado operativo más específico, además del historial completo
de couriers, intentos y comentarios.

- **Needs migration 0045** (`order_master`, `order_events`) y **0046**
  (`peru_districts`). Antes de correrlas la sección carga vacía (el listado lee
  `order_master`); no rompe nada más.
- **`order_events` es append-only**: `service_role` solo tiene SELECT + INSERT y
  un trigger rechaza UPDATE/DELETE. La trazabilidad no se puede reescribir.
  `scripts/verify-db.sh` lo comprueba en cada corrida de CI.
- **El universo de pedidos se amplía.** Hasta ahora la ingesta solo guardaba los
  pedidos con `tag:kapso` (los del bot). El Master necesita todos, así que:
  - el webhook ya no descarta los pedidos sin el tag;
  - el cron hace una segunda pasada de reconciliación sin filtro, con su propio
    cursor `sync_state.source = 'shopify_all'`.

  **Las métricas no se mueven**: `recompute_daily_rollups` y
  `lib/access.ts:getOrders` siguen filtrando por `tag:kapso`, y los rollups y el
  vínculo con el lead solo se disparan para pedidos del bot.
  **Corrección (14-10-2026): sí se movieron.** Esto suponía que la etiqueta
  `kapso` que el dashboard añadía en su copia a las ventas de asesora, a los
  carritos recuperados y a la recompra automática sobreviviría. No sobrevive:
  la pasada `shopify_all` y el webhook reescriben `tags` con lo de Shopify, y
  esos pedidos salían del conteo en minutos (1 de 2.916 ventas de asesora la
  conservaba). Desde el 14-10-2026 ya no se escribe; quién cerró cada venta lo
  decide `canal_de_cierre` (0259, MOM §17.3). Y desde la 0268 (MOM §17.4) la
  cabecera, «Ventas por día» y «Por tienda» cuentan todas las ventas con
  `ventas_por_origen`; `getOrders`, `getRollups` y `recompute_daily_rollups`
  siguen con `tag:kapso` para los módulos que son del bot y lo dicen.
- **`ORDERS_SYNC_FROM` acota el histórico** (por defecto `2026-06-01`). La pasada
  nueva solo trae pedidos **creados** a partir de esa fecha, así que no arrastra
  años de pedidos cerrados. Se filtra por `created_at` y no por `updated_at`, para
  que un pedido viejo que alguien edite hoy no vuelva a entrar. Para ampliar el
  histórico basta mover la variable en Vercel y borrar el cursor:
  `delete from sync_state where source = 'shopify_all';`
  También es el piso de «Canal de cierre» (MOM §17.3), que cuenta desde el más
  tardío entre esta fecha y el día en que cada tienda empezó a usar Kapta (su
  primera venta de asesora registrada o, sin ninguna, su primer lead); con
  varias tiendas, cada una desde su propio día (desde la 0268; antes, desde la
  que empezó último). Lo mismo vale para la cabecera y «Conversión por fuente»
  (MOM §17.4). Moverla hacia atrás no amplía nada más allá de ese inicio;
  adelantarla sí recorta.
- **El Master se rellena solo.** `runStoreSync` termina con un barrido de
  reconciliación (`reconcileOrderMaster`) que crea o refresca las filas que
  falten, así que no hace falta ningún backfill manual. Las acciones de Repro
  Provincia y la importación de reportes recalculan al instante los pedidos que
  tocan; el barrido es la red de seguridad.
- **Provincia**: Shopify Perú solo entrega distrito (`city`) y departamento
  (`province`), no el nivel intermedio. `0046` crea `peru_districts` y la siembra
  con los pares distrito→provincia que los Excel de Aliclik ya dejaron en
  `shipments`. Para cubrir los distritos a los que aún no se despachó, cargar el
  ubigeo del INEI en esa tabla; mientras esté vacía, el filtro de provincia solo
  muestra las provincias conocidas.
- **La ubicación se puede corregir a mano** (needs migration **0051**). La
  dirección de Shopify sale del formulario que llenó el cliente —Shopify mismo la
  marca como problemática a menudo— y su punto del mapa suele estar desplazado.
  Desde el detalle del pedido se corrigen distrito, provincia, región, dirección,
  referencia y **coordenadas**, y aparece un enlace "Ver mapa" que usa las
  coordenadas corregidas. La corrección vive en `order_geo_overrides`, **no** en
  `orders`, así que gana sobre Shopify, sobre los reportes de courier y sobre el
  ubigeo, y sobrevive a la siguiente sincronización. Al corregir una provincia se
  ofrece recordarla para los próximos pedidos del mismo distrito, que es la forma
  barata de ir completando el ubigeo con datos reales. `order_master.geo_source`
  dice de dónde salió la ubicación vigente.
- **Permisos**: `viewer` es solo lectura en el Master (consulta, filtra, abre el
  detalle y el historial, pero no modifica). Cambiar un pedido ya cerrado
  (entregado/anulado/devuelto) exige rol admin y un motivo obligatorio, que queda
  en el historial.

## 5i. Reportes de courier (Aliclik, Shalom, Olva)

La importación deja de ser exclusiva de Aliclik. `/dashboard/envios/import` acepta
el reporte de **cualquier** courier y reconoce el formato solo (guías AUR5X →
Aliclik; columnas de agencia/fecha límite → Shalom u Olva); el operador solo
tiene que elegir el courier cuando el archivo no se reconoce.

- **Needs migration 0047** (campos de gestión y de agencia en `shipments`, más el
  rollup de agencia en `order_master`) y **0048** (metadatos del reporte en
  `import_batches`). Antes de correrlas la carga sigue funcionando en el camino
  de Aliclik; las columnas nuevas simplemente no se escriben (el código aplica
  *column step-down*).
- **Los reportes originales se conservan** en el bucket **privado**
  `courier-reports` (`<storeId>/<courier>/<sha256>-<archivo>`). Se crea solo en
  la primera carga y se fuerza a privado en cada arranque: llevan nombre,
  teléfono y dirección de clientes reales. Si el almacenamiento falla, la ingesta
  continúa —perder la copia no debe costar el reporte.
- **Re-cargar el mismo archivo no duplica nada**: los estados solo avanzan
  (`reconcileDeliveryStatus`), y la interfaz avisa si esa huella ya se había
  subido.
- **Aliclik conserva su ingesta propia** (reglas de Fenix, dirección editada a
  mano, fallback de provincia). El endpoint genérico la invoca y le añade los
  metadatos del reporte; `/api/import/aliclik` sigue existiendo y delega.
- **Añadir un courier nuevo** es un archivo en `lib/couriers/` y una línea en
  `lib/couriers/registry.ts`. Los alias de cabecera son amplios a propósito:
  cuando llegue un formato distinto, basta con añadir el alias.

## 5j. Pagos Yape y clave de recojo (Shalom)

Los envíos por Shalom se cobran en dos tiempos: un **Yape de adelanto** para
despachar y un **Yape de la diferencia** antes de entregar al cliente la clave
con la que recoge el paquete en la agencia. La clave es la llave del paquete: si
se entrega antes de cobrar, el dinero se pierde.

- **Needs migration 0049** (`order_payments`, `shalom_pickup_keys`,
  `pickup_key_views`, `pickup_key_shares`, `user_permissions`, e indicadores de
  pago/clave en `order_master`). Antes de correrla el panel no aparece y el
  Master funciona igual.
- **Requiere `ENCRYPTION_KEY`** (la misma que ya cifra los tokens de tienda): la
  clave se guarda **cifrada** con AES-256-GCM, nunca en texto plano. Si esa clave
  cambiara, las claves de recojo existentes dejarían de descifrarse.
- **La clave no es legible por SQL.** `shalom_pickup_keys` tiene RLS activo y
  **ninguna** policy, y no concede privilegios a `authenticated`: ni un
  administrador puede leerla desde la base. Solo sale por el server action, que
  comprueba permisos y condiciones y **escribe la auditoría antes** de
  descifrarla. Nunca aparece en el listado ni en exportaciones.
- **Un comprobante, un pago.** Índices únicos GLOBALES (no por tienda) sobre el
  nº de operación y sobre el sha256 del archivo, más uno de un solo adelanto y
  una sola diferencia vivos por pedido. Un comprobante *rechazado* libera su
  sitio, porque pudo ser un error de carga. Una captura recortada del mismo
  comprobante se detecta por el **nº de operación**, que `lib/vision.ts` lee de
  la imagen (el hash perceptual queda fuera de alcance: exigiría decodificar
  imágenes en el servidor).
- **`pickup_key_views` es append-only**, como `order_events`: quién vio la clave,
  cuándo, y con qué pagos validados en ese momento. No se puede borrar.
- **Permisos** (`lib/permissions.ts`, con excepciones por usuario en
  `user_permissions`): `owner`/`admin` todo; `vendedora` registra comprobantes
  pero **no** los valida ni ve la clave; `viewer` nada. Mostrar la clave sin las
  validaciones completas es una excepción de administrador con motivo
  obligatorio, y queda marcada como tal en el historial.
- **Bucket privado `yape-vouchers`** para las imágenes, subidas por URL firmada
  (mismo patrón que los adjuntos de Leads).
- **Sin nº de operación no se puede validar un pago.** Es la regla que cierra el
  hueco de la captura recortada: el índice único no puede actuar sobre un nulo, así
  que un pago sin ese número queda en *información incompleta* y la acción de
  validar lo rechaza explicando qué falta. Desde el propio pago se completa a mano
  (botón *Completar datos*), y al escribirlo se vuelve a comprobar que ese número
  no pertenezca ya a otro pedido. Un intento de reutilizarlo queda en el historial.
- **Opcional**: con `ANTHROPIC_API_KEY` configurada, cada comprobante se pasa dos
  veces por visión: una para decidir si es un Yape real (el lector que ya usa la
  alerta de Leads) y otra para **transcribir** nº de operación, monto, fecha/hora y
  pagador. Lo que el operador dejó en blanco se rellena con esa lectura, así que en
  el caso normal nadie teclea el número. Si la imagen está recortada y el número no
  se ve, la transcripción devuelve null a propósito —nunca lo adivina— y el pago
  cae en el flujo de *Completar datos*. Si la imagen no parece un Yape, el pago
  queda como *información incompleta*: nunca se rechaza solo, y cargar una imagen
  jamás equivale a validar el pago.

## 5k. Costos

Sección propia (`/dashboard/costos`), no una pestaña de Ajustes: la
especificación anticipa que crecerá hacia algo financiero más amplio. Tres
pestañas: **costos logísticos** (por tienda, courier, región, provincia o
distrito; primer intento, intentos adicionales, envío por agencia, devolución y
especiales), **costos de producto** (unitario, por tienda, proveedor y lote) y
**costos adicionales** (empaque, materiales, preparación, comisiones).

- **Needs migration 0050** (`cost_tariffs`, `product_costs`, `additional_costs`).
  Antes de correrla la sección no carga y el Master deja el costo en blanco.
- **Todo lleva vigencia y nada se edita en su sitio.** Registrar una tarifa
  cierra la anterior (le pone fecha final) y abre otra desde el día indicado, de
  modo que un cambio de precio hoy **no** reescribe lo que costaron los pedidos
  de la semana pasada. El histórico se conserva y se ve en la tabla.
- **La tarifa más específica gana**: distrito &gt; provincia &gt; región &gt;
  courier &gt; tienda &gt; general. Permite una tarifa base de la organización y
  solo las excepciones encima. Los pesos están escogidos para que un acuerdo por
  distrito no lo supere ninguna combinación de criterios más gruesos.
- **El costo se congela en la fila del Master** durante el recálculo, no se
  resuelve al pintar: resolverlo en cada lectura haría que cambiar una tarifa
  moviera cifras históricas.
- **Un concepto sin tarifa configurada NO cuenta como cero**: se reporta como
  faltante y el Master muestra el costo en blanco. Un costo ausente y un costo de
  cero no son lo mismo.
- Un pedido **anulado** en Lima no genera costo de devolución (§9: allí no hay
  retorno físico); uno **devuelto** sí.
- **Escritura solo para administradores** de la organización (RLS, mismo patrón
  que `fenix_stock`), con el permiso `costs.manage`.

## 5k-bis. Liquidaciones de motorizados

Sección propia (`/dashboard/liquidaciones`). El motorizado entrega contra
reembolso y al final del día liquida: declara qué guías entregó, cuánta plata
cobró y deposita lo recaudado. La hoja llega **en foto de cuaderno o en
Excel/CSV**, y las dos entran por el mismo sitio.

- **Needs migration 0054** (`riders`, `rider_settlements`,
  `rider_settlement_lines`, más los conceptos `motorizado_*` en `cost_tariffs`).
  Antes de correrla la sección no carga.
- **La foto se transcribe con visión** (`lib/settlement-vision.ts`, misma clave
  por tienda que los comprobantes Yape). Lo que no se lee con claridad queda
  **en blanco, nunca en cero**: un monto inventado en una liquidación es plata
  inventada. Si la lectura falla, la carga se rechaza en vez de guardar una
  liquidación vacía dada por buena.
- **Dos niveles de lectura de hoja.** Adaptadores con nombre en
  `lib/settlements/` para los formatos conocidos, y un lector genérico por alias
  de cabecera (`lib/settlement-sheet.ts`) para todo lo demás — así se puede
  cargar la hoja de un coordinador nuevo sin escribir código. El formato se
  detecta por contenido; si nadie lo reconoce, se usa el genérico.
- **Axel Courier** (`lib/settlements/axel.ts`), Lima Metropolitana. Su reporte
  diario tiene cuatro rarezas que el adaptador conoce: su columna `CLIENTE` es
  la **tienda** (AURELA), no el cliente; **no trae guía ni nº de pedido**, así
  que se empareja por nombre y distrito; su `GANANCIA` es la **comisión que Axel
  se cobra** por entrega (S/ 10 en Lima, S/ 13 en Puente Piedra, S/ 18 en
  Cajamarquilla), y se la cobran incluso en algunas entregas fallidas
  (`CAIDA COBRO`, `RECHAZO`); y la hoja trae **varios bloques acumulativos** del
  mismo día, cada uno con su `TOTAL COBRADO`. Las filas de total, `RECAUDADO` y
  `COMISION` se descartan — colarlas duplicaría la plata del día — pero la
  comisión de POS sí se captura, porque también se descuenta del depósito.
- **El depósito esperado es lo cobrado MENOS la comisión.** Axel cobra
  S/ 2,219.73, se queda S/ 146.00 y deposita S/ 2,073.73. Sin restar la comisión
  el cuadre marcaría un faltante todos los días por el importe exacto de lo que
  legítimamente se quedan. Las comisiones de líneas sin vincular cuentan igual:
  el courier se las queda, y dejarlas fuera haría que el cuadre del depósito
  cambiara al vincular una línea.
- **Emparejar por nombre es el último recurso y es estricto**: solo vincula
  cuando queda UN candidato, acotado a los días alrededor de la liquidación, y
  desempatando por distrito. Tolera que el courier trunque el nombre a lo que
  cabe en la celda ("Ana María Cárd"). Dos homónimos sin distrito que los separe
  van a revisión — un nombre no es un identificador.
- **Lo declarado nunca pisa lo real.** El estado de la guía y el monto del
  pedido siguen viniendo del Master; el cuadre solo COMPARA y nombra la
  diferencia. Que la hoja diga "entregado" no marca el pedido como entregado.
- **Son dos cuadres, no uno**, y se muestran por separado: *¿lo declarado
  coincide con el Master?* y *¿depositó lo que él mismo declaró?*. Un motorizado
  puede declarar bien y depositar de menos, o al revés.
- **Lo que no se puede vincular no se adivina**: una línea sin guía reconocible
  queda en revisión y la resuelve una persona. Vincular mal mueve plata de un
  pedido a otro y el cuadre deja de significar nada.
- **El pago al motorizado usa el motor de Costos**, con sus mismas dos reglas
  (vigencia y especificidad): conceptos `motorizado_entrega`,
  `motorizado_visita` y `motorizado_devolucion`, que se configuran en
  `/dashboard/costos`. **Sin tarifa vigente ese día no se puede cerrar**: un
  concepto sin tarifa no cuenta como cero.
- **Descontar el faltante es opcional y explícito.** Por defecto NO se descuenta:
  que un faltante se cobre o se perdone es decisión de la empresa. Cuando se
  activa, el pago nunca baja de cero.
- **Cerrar es irreversible por diseño**: congela `payout_amount`. Si después
  cambia una tarifa o se corrige una guía, ese número no se reescribe — se abre
  una liquidación de ajuste. Cerrar con descuadre exige confirmación y queda
  anotado en la nota.
- **Permisos**: `settlements.manage` (cargar y corregir vínculos, lo tiene
  vendedora) y `settlements.close` (congelar el pago, solo admin/owner).
- Subir dos veces el mismo archivo **no duplica nada**: se corta por hash y
  devuelve la liquidación que ya existía.

## 5k-bis-2. Liquidaciones 2 (hojas por dominio)

`/dashboard/liquidaciones-2`. Hojas configurables sobre los pedidos, con
dominios (Pedidos, Catálogos, Reparto propio, Courier externo, Consolidado,
Indicadores), estados por dominio con equivalencia a los estados de Kapta,
historial por celda y observaciones de cuadre. Plan e iteraciones en
`docs/plan/liquidaciones-2.md`; reglas en el MOM §30.

1. **Migración `0184_liquidaciones2_hojas.sql`**, a mano, antes del código.
   Crea nueve tablas nuevas y no toca ninguna existente.
2. La primera visita de un admin/owner siembra la organización: dominios,
   estados, el catálogo de zonas (979 distritos del Excel) y una hoja de
   Pedidos y de Consolidado por tienda. Idempotente: el botón «Crear hojas que
   falten» repite lo mismo para una tienda conectada después.
3. **Permisos**: `sheets.edit` (vendedora, admin, owner) edita celdas y
   observaciones; `sheets.manage` (admin, owner) configura hojas, columnas,
   estados y alias.
4. Las hojas de Pedidos y Consolidado se leen con el service role de
   `order_master` (0053) filtrando por las tiendas accesibles; el resto de
   tablas tiene RLS propia.
5. **Reparto propio.** Una hoja por motorizado de `riders` más las históricas
   (Gera, Marcos). Importación desde la pantalla (`/api/sheets/import`, xlsx o
   csv en el formato de bloques del Excel, hasta 25 MB) o por script:
   `pnpm tsx scripts/import-reparto.ts <org_id> <dir> [Roy …]`, donde `<dir>`
   tiene un `matrix_<Hoja>.json` por hoja (volcado con openpyxl, porque el
   libro completo pesa 30 MB). Idempotente. La historia del Excel se cargó el
   16-09-2026.
6. **Courier externo con cuaderno.** Alexis y Urpi tienen hoja en el dominio
   Courier externo con `config.layout = "cuaderno"`: se importan igual que un
   motorizado (misma ruta y mismo script, claves `courier_alexis` y
   `courier_urpi`) pero con el vocabulario de estados del courier.

7. **Cierre por pedido** (MOM §30.8). Desde una hoja cuaderno, «Aplicar» por
   fila o «Aplicar entregas del periodo al Master» escribe `order_events`
   `status_override` con `source = liquidacion` y recalcula el Master, igual
   que Liquidaciones. Exige `master.edit`. Filas con observación abierta,
   pedidos anulados o ya entregados no se tocan. Sin camino de devolución.
8. **Observaciones automáticas** al importar y al editar: monto que difiere del
   total en más de S/ 0,50 y pedido anulado/devuelto en Kapta. Nunca dos
   abiertas por fila y campo. La causa «cobro digital sin comprobante validado»
   existió un día y se retiró (MOM §30.8); la **migración
   `0186_sheet_observation_reason_pago.sql`** deja su motivo en el catálogo.
9. **Foto del cuaderno**: `/api/sheets/import` acepta jpeg/png/webp/gif hasta
   8 MB y usa la misma visión que Liquidaciones (clave de la tienda o
   `ANTHROPIC_API_KEY`). Si la foto no trae fecha, la pantalla la pide.
10. **Pantalla del motorizado** (`/reparto/cuaderno`, MOM §30.9). Migración
   `0187_sheets_rider_rls.sql` a mano antes del código: acota la lectura de
   las tablas de hojas a la propia cuando el único rol es `motorizado`. Alta de
   un motorizado: ficha en Liquidaciones → Motorizados con su correo; invitación
   desde Equipo con rol `motorizado` (o membresía a mano); `riders.user_id`
   atado a ese usuario; y su hoja de Reparto propio creada con «Crear hojas que
   falten» en Liquidaciones 2 (la crea por ficha). Entra con Google o enlace por
   correo, igual que el equipo, **o con usuario y contraseña** (19-09-2026):
   para el motorizado sin correo se crea un usuario corto (`roy`, que Auth
   guarda como `roy@motorizados.kapta.local`) con
   `pnpm tsx scripts/rider-user.ts create <ficha> --usuario <u>`; ese comando
   hace también la membresía y el atado de la ficha. Alta, cambio de
   contraseña, baja y comprobación en
   [`docs/runbooks/motorizados-acceso.md`](docs/runbooks/motorizados-acceso.md).
   Requiere el proveedor Email activo en Supabase; no manda correos. Un
   usuario solo motorizado que abra `/dashboard` va a parar a su cuaderno. La foto del comprobante va al
   bucket privado `delivery-proofs`, ruta `cuaderno/<hoja>/<fila>/`.

11. **Convergencia con Rutas** (19-09-2026, MOM §29.12). **Migración
   `0180_stop_written_status.sql`** a mano antes del código: `delivery_stops`
   gana `written_status`, `written_status_code`, `written_payment`; `sheet_rows`
   gana `stop_id`. La parada es la verdad: la hoja de Reparto propio se
   sincroniza desde ella (al reportar, al cerrar ruta y al abrir la hoja del
   mes), las ediciones de la hoja se escriben primero en la parada por
   `lib/stop-report.ts`, y la única puerta al Master es `lib/master-door.ts`.
   La pantalla del motorizado es solo `/reparto` (`/reparto/cuaderno`
   redirige). Los límites de efectivo del proveedor ya rechazan asignaciones.
12. **Backfill de la historia a Rutas**: `pnpm tsx
   scripts/backfill-stops-from-sheets.ts <org_id> [--dry-run] [Roy …]` crea
   rutas cerradas y paradas desde las filas históricas con pedido de las hojas
   de Reparto propio (idempotente; no toca el Master). Corrido el 19-09-2026.

13. **Ponerse al día con el Master en bloque, y poder deshacerlo.** Migración
    `0181_master_backfill_log.sql` (bitácora). `pnpm tsx
    scripts/apply-cuaderno-history-to-master.ts <org_id> <actor_user_id>
    [--real]` aplica por la puerta única (`lib/master-door.ts`) las entregas
    del cuaderno que Kapta aún tiene abiertas en Lima: sin `--real` es un
    ensayo con conteo por hoja y mes. Con `--real` guarda antes, por pedido,
    el estado previo del Master y el evento insertado, e imprime un
    `batch_id`. `pnpm tsx scripts/rollback-master-backfill.ts <batch_id>
    --real` borra los eventos del lote, recalcula y marca `reverted_at`,
    avisando de los pedidos que no volvieron al estado previo porque otro
    evento posterior los movió. Mismas guardas que el botón de la pantalla:
    observación abierta, anulado en Shopify, parada no entregada. Fechas
    futuras del cuaderno se acotan a hoy. Primer lote corrido el 19-09-2026.

## 5k-quater. Despacho en dos pasos (Grupo GF Courier)

MOM §29.13; auditoría en `docs/plan/despacho-crm.md`.

1. **Migración `0182_manifest_item_not_picked.sql`**, a mano, antes del código:
   columnas `pickup_declined_*` en los ítems de la caja y el RPC
   `gf_rider_decline`. Smoke en `scripts/sql/gf_rider_decline_smoke.sql`.
2. Pestaña «Despacho del día» en `/dashboard/courier` (predeterminada), en
   **modo escaneo**: motorizado + día de la caja y un QR por paquete que toma,
   asigna y coteja en oficina de una vez (`scanAssignToRider`), con lista viva
   y bandeja «escanear primero». La lista con selección múltiple queda plegada.
   Cotejar por motorizado en la misma pantalla, con quitar y mover entre cajas
   (`moveManifestItem`, evento `dispatch_route_reassigned`). «Pedidos
   disponibles» y «Pedidos tomados» salen de la barra y quedan bajo «⋯ Más
   vistas» como vista anterior: Despacho trae teléfono y fecha en la fila,
   búsqueda por teléfono, «2.º intento», los excluidos con motivo («sin
   condiciones»), el picker de filtros, las tiles de métricas y los estados
   de cada paquete en Cajas de hoy (`loadCourierOperations` expone `blocked`).
3. `/reparto` abre en «Recibir mi caja» mientras haya una carga cotejada y no
   recibida; «No lo recojo» exige motivo. El bloque «Recibir mi carga» de la
   pantalla vieja desapareció.
3b. **Migración `0183_provider_rider_pickup_check.sql`**, a mano, antes del
   código: flag `logistics_providers.rider_pickup_check_required`, RPC
   `gf_assign_custody` y guard de ítems relajado para el cotejo opcional. Con
   el flag en `false` (valor de producción desde el 19-09-2026, pedido por la
   operación) basta con asignar: la custodia pasa al motorizado en el acto y
   `/reparto` muestra la ruta; «Recibir mi caja» no aparece. Para volver a
   exigir la verificación:
   (hoy el modo `exigir`, ver 3c).
   **Migración `0184_gf_one_load_per_day.sql`** (a mano, antes del código):
   con el flag apagado hay una sola carga por motorizado y día; las
   asignaciones posteriores se suman a ella ya en custodia
   (`gf_dispatch_load_open`, `gf_add_item_in_custody`). Smoke:
   `scripts/sql/gf_one_load_smoke.sql`.
   Se lee en un solo sitio (`riderPickupMode`,
   `lib/grupo-gf-courier-route-access.ts`); la cabecera de «Despacho del día»
   lo muestra. Smoke: `scripts/sql/gf_assign_custody_smoke.sql`.
3c. **Migración `0185_provider_rider_pickup_mode.sql`**, a mano, antes del
   código: reemplaza el booleano por `logistics_providers.rider_pickup_mode`
   (`exigir` | `confirmar` | `ninguno`; migra `true`→`exigir`,
   `false`→`ninguno`), añade `delivery_stops.pickup_confirmed`, los RPC
   `gf_rider_confirm_pickup`, `gf_supervisor_withdraw` y
   `gf_withdraw_in_custody`, y redefine `gf_assign_custody`,
   `gf_dispatch_load_open`, `gf_add_item_in_custody`, `gf_rider_decline` y el
   guard de ítems para los tres modos. **Producción quedó en `confirmar`**
   (19-09-2026, decisión de la operación) con un UPDATE aparte tras la
   migración. Cambiar de modo no requiere desplegar:
   `update logistics_providers set rider_pickup_mode = 'exigir'    where code = 'grupo-gf-courier';`
   `update logistics_providers set rider_pickup_mode = 'confirmar' where code = 'grupo-gf-courier';`
   `update logistics_providers set rider_pickup_mode = 'ninguno'   where code = 'grupo-gf-courier';`
   En `confirmar`, `/reparto` muestra cada parada «Por confirmar» con «Lo
   llevo» / «No lo llevo» y «Confirmar todos» en la cabecera; «Despacho del
   día» muestra confirmados/asignados y «Sin confirmar por Roy · N» con
   quitar/mover. Smoke: `scripts/sql/gf_pickup_mode_smoke.sql`.
4. `components/scan-action.tsx` es el único gesto de escaneo/foto; la mesa de
   despacho (`DispatchWorkspace`) y la estación de almacén conservan su escáner
   propio por ahora.
5. «Actividad» del Master etiqueta los hitos del despacho; `?abrir=<pedido>&seccion=historial`
   abre el drawer en esa pestaña.

## 5k-ter. Rutas de reparto (motorizados propios)

Sección propia (`/dashboard/rutas`) para el coordinador y una pantalla aparte
(`/reparto`) para el motorizado, pensada para un teléfono con una mano y mala
señal. Invierte la dirección del módulo anterior: en vez de RECONSTRUIR el día
leyendo una hoja, la entrega se DECLARA en el momento y la liquidación cae sola
al cerrar. La carga por foto/Excel sigue viva para los couriers externos.

- **Needs migration 0056** (`delivery_routes`, `delivery_stops`,
  `delivery_stop_events`, rol `motorizado`, `riders.user_id`).
- **El motorizado es un usuario de verdad**, con el mismo correo y enlace mágico
  que el equipo. No hay una segunda autenticación casera que mantener. Se le da
  acceso con un botón desde Rutas, que crea el usuario, lo hace `motorizado` de
  la organización y lo ata a su ficha — en un solo paso, para que no quede
  nunca un usuario sin ficha entrando a una pantalla vacía.
- **Solo ve sus paradas, y lo garantiza la base.** Las políticas filtran por
  `riders.user_id = auth.uid()`; no existe una consulta que le devuelva la ruta
  de otro, aunque alguien manipule la petición. Y solo ve la ruta cuando ya se
  le entregó: una que se está armando no le aparece a medio hacer.
- **Tres estados con una razón cada uno**: `planificada` (no la ve; se añaden y
  quitan paradas), `en_curso` (está en su teléfono; lo reportado ya no se
  borra), `cerrada` (generó su liquidación).
- **Lo que reporta es una declaración, no la verdad.** Escribe en la parada, NO
  en el Master: que marque "entregado" no cierra el pedido. El cuadre compara
  ambas versiones, igual que con la hoja de un courier.
- **Validación compartida.** `validateStopReport` corre en el móvil (aviso
  inmediato, sin gastarle datos) y en el servidor (la que manda). Una entrega
  exige método de cobro, monto y foto; cobrar por Yape exige la captura; una no
  entrega exige motivo del catálogo; y declarar dinero en una no-entrega se
  rechaza por contradictorio.
- **Una parada reportada se corrige, no se reescribe**: cada reporte deja su
  rastro en `delivery_stop_events`, con autor y hora. Es dinero.
- **Cerrar la ruta crea la liquidación** con las líneas YA vinculadas a su
  pedido — sin cola de revisión, porque no hay que adivinar de quién es cada
  fila. El efectivo declarado sale de lo que reportó cobrar; si al contar el
  dinero sale otra cosa, esa diferencia es justo lo que el cuadre del depósito
  enseña. El POS no cuenta como plata a depositar: lo cobra el terminal.
- **El pago usa el motor de Costos.** Una tarifa plana de S/ 8.50 es una tarifa
  `motorizado_entrega` sin ámbito: se configura una vez, lleva vigencia, y si
  sube no reescribe lo que se pagó antes. Las visitas fallidas se pagan solo si
  hay tarifa `motorizado_visita` configurada — no tenerla es una postura válida.
- **Fotos en bucket privado** (`delivery-proofs`), subidas aparte del reporte
  para que una caída de red no le borre el formulario.
- **Needs migration 0057** además de la 0056. Corrige dos cosas que solo se ven
  al contrastar el diseño con cómo se reparte de verdad:
  - **La ruta es del motorizado y del día, no de la tienda.** Sale con paquetes
    de Aurela y de Kenku en la misma vuelta; con una ruta por tienda vería dos
    listas para un solo viaje. La tienda vive en cada parada
    (`delivery_stops.store_id`, que viene del pedido) y **cerrar una ruta mixta
    produce una liquidación por cada tienda**, porque el dinero se cuadra por
    separado. Un viaje, varias cuentas.
  - **Cerrar la ruta mueve el Master.** Con un courier externo el estado real lo
    trae su reporte; con motorizado propio no viene nadie detrás, así que sin
    esto un pedido entregado se quedaba "pendiente" para siempre y el cuadre lo
    marcaba como *cobro sin entrega* en TODAS sus paradas. Al cerrar, las
    entregas pasan a `entregado` por el camino de siempre (`order_events` +
    recálculo), con un humano revisando antes de que sea oficial.
- **Qué pasa con lo no entregado, según el motivo.** Solo `rechazado` cierra el
  pedido (a `anulado`): el cliente lo vio y no lo quiso. Los demás motivos
  —no contesta, no estaba, reprogramado, sin dinero, dirección errada— **no
  tocan el pedido**, que sigue vivo para reintentarlo otro día. Cerrar un pedido
  por error cuesta una venta; dejarlo abierto solo cuesta otra visita.
- **Los pedidos ya asignados no reaparecen**: al armar una ruta se excluyen los
  que ya van en la de otro motorizado ese día, mirando TODAS las rutas del día
  y no solo las de una tienda — si no, dos saldrían con el mismo paquete.

## 5k-quater. Reintentos y tasa de entrega

Lo que ataca el dolor real: los pedidos que no llegan a entregarse. Vive dentro
de `/dashboard/rutas`, al armar la ruta del día.

- **Needs migration 0058** (`rider_settlements.direct_collected`).
- **Trae los no entregados solo.** Un pedido que ayer no contestó aparece como
  candidato a reintento, con cuántas veces falló y por qué la última. Sin esto
  se queda esperando a que alguien se acuerde, y nadie se acuerda.
- **Dos preguntas distintas, y confundirlas sale caro** (`lib/retries.ts`):
  *¿este pedido merece otra visita?* (depende del motivo) y *¿este cliente
  recibe alguna vez?* (se mide por teléfono, a través de TODOS sus pedidos).
- **Lo que NO se reintenta tal cual**: `direccion_errada` (volver al mismo sitio
  equivocado cuesta otro flete y falla igual — hay que corregir la dirección
  antes) y `rechazado` (no es un reintento, es una venta perdida).
- **Riesgo alto** a los 3 intentos, o cuando el cliente acumula 2+ pedidos y
  **ninguno** llegó a entregarse. Un cliente que sí recibió alguna vez **nunca**
  sube a riesgo alto por su historial: sabemos que la dirección existe y que
  abre la puerta, así que bloquearlo costaría una venta buena.
- **Marca, ordena y avisa; no decide.** Lo bloqueado sale arriba, luego el
  riesgo alto, y "Traer los N sin pendientes" añade de golpe solo los limpios.
  Despachar lo marcado siempre es una decisión de una persona.
- **La liquidación de un courier también mueve el Master** (botón "Aplicar al
  Master"). Sin esto las entregas de Axel — todo Lima Metropolitana — se
  quedaban en "pendiente" para siempre y el cuadre las marcaba como *cobro sin
  entrega*. Solo `EFECTIVO`/`PAGO POS` marcan entregado y `RECHAZO` anula; lo
  demás deja el pedido vivo. No reescribe lo que el Master ya sabe.
- **El Yape y el POS del cliente NO son deuda del motorizado.** Caen a la cuenta
  de la empresa y nunca pasan por sus manos. Se guardan aparte
  (`direct_collected`) y se descuentan de lo que debe depositar; contarlos le
  habría sacado un faltante inventado todos los días, por el importe exacto de
  lo que cobró por esos canales.

## 5l. Clave de Anthropic por tienda

La lectura de comprobantes Yape usaba una única `ANTHROPIC_API_KEY` de entorno, así
que el gasto de las dos tiendas caía en la misma cuenta. Ahora **cada tienda tiene
su propia clave** y paga lo suyo.

- **Needs migration 0052** (`stores.anthropic_api_key_enc`, `stores.anthropic_model`).
- Se configura en **Ajustes de la tienda → Lectura de comprobantes Yape**. La clave
  se guarda **cifrada** (AES-256-GCM, misma `ENCRYPTION_KEY` que el resto de
  secretos) y en blanco significa "no la cambies", como los demás secretos.
- El **modelo también es por tienda**: se puede abaratar una sin tocar la otra ni
  redesplegar.
- `ANTHROPIC_API_KEY` del entorno **sigue funcionando como respaldo** para las
  tiendas sin clave propia, así que nada deja de funcionar al aplicar la migración.
- Afecta a los dos usos de visión: la alerta de *Yape/Shalom por verificar* en Leads
  y la transcripción del comprobante en el Master.
- Sin clave (ni de tienda ni de entorno) la detección se queda solo en el texto del
  mensaje y el equipo escribe a mano el nº de operación — que sigue siendo
  obligatorio para poder validar un pago.

## 5m. Privilegios por defecto de Supabase (corrección)

**Needs migration 0053.** Es obligatoria si se aplicó cualquiera de la 0045 a la
0052; no toca datos y es idempotente.

Supabase deja configurado en el esquema `public`:

```sql
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
```

Es decir, **cada tabla nueva nace con todos los privilegios** para los tres
roles, así que un `grant select, insert ... to service_role` no resta nada: solo
añade sobre un permiso que ya era total. Dos cosas que las migraciones nuevas
documentaban no eran ciertas hasta la 0053:

- `order_events` y `pickup_key_views` se declaran **append-only**, pero
  conservaban UPDATE/DELETE por privilegio. El trigger `reject_mutation` sí los
  bloqueaba —la inmutabilidad nunca estuvo rota— pero la segunda cerradura, la
  que el propio comentario de la migración prometía, no existía.
- `shalom_pickup_keys` se declara ilegible. RLS activo **sin** policy ya deniega
  a `authenticated`, así que la clave tampoco estuvo expuesta; pero el privilegio
  de SELECT seguía concedido, o sea a una policy de distancia de exponerla.

La 0053 hace `revoke all` sobre las tablas sensibles y vuelve a conceder solo lo
necesario. Comprobación en producción (debe dar 0):

```sql
select count(*) from information_schema.role_table_grants
 where table_schema = 'public'
   and ((table_name in ('order_events','pickup_key_views')
         and grantee in ('anon','authenticated','service_role')
         and privilege_type in ('UPDATE','DELETE','TRUNCATE'))
     or (table_name = 'shalom_pickup_keys'
         and grantee in ('anon','authenticated')));
```

`postgres` (dueño de las tablas) conserva todo y eso es normal: no es un rol al
que se llegue desde la API.

**Por qué no lo detectaron las pruebas.** El Postgres desechable de
`scripts/verify-db.sh` no traía las *default privileges* de Supabase, así que la
aserción pasaba en CI y fallaba en producción. `scripts/sql/test_prelude.sql`
ahora las replica, y `append_only_smoke.sql` comprueba los privilegios además de
los triggers — se verificó quitando la 0053 a propósito y confirmando que el
smoke falla. **Cualquier tabla nueva en `public` debe revocar explícitamente lo
que no quiera conceder.**

## 5n. Tanders — crear guías desde el Master

Tanders es un courier de Lima que **convive** con Aliclik, Shalom y Olva; no los
reemplaza. La diferencia es la dirección del flujo: los otros entran por reporte
(un Excel que se sube), Tanders **sale** — se le crea el pedido por API desde el
drawer del Master y devuelve el código de guía.

- **Needs migration 0058** (`stores.tanders_*`, `shipments.label_url`,
  `shipments.tanders_raw`) y **0062** (`shipments.tanders_order_id`).
- **El código de guía es el N° de seguimiento, no el id de su API.** Tanders
  devuelve dos identificadores y solo uno sirve para buscar: `id` es un cuid
  interno que no aparece en ninguna pantalla suya, y `aliclikOrderNumber`
  ("TANDER1785…") es lo que su panel muestra como *N° SEGUIMIENTO*. El segundo va
  en `guide_code`; el cuid, en `tanders_order_id`, porque es la clave de su API.
- El nombre del campo no es casualidad: **Tanders sincroniza cada pedido hacia
  Aliclik** (`aliclikSyncStatus: "SYNCED"`) y adopta el número que este genera.
  La reconciliación de guías Aliclik está acotada a `created_via = 'aliclik_api'`,
  así que no toca las guías Tanders — pero si esos envíos aparecieran en los
  reportes de Aliclik de la tienda, la ingesta crearía una **segunda fila** para
  el mismo paquete. Conviene comprobarlo tras la primera importación.
- Se configura en **Ajustes de la tienda → Tanders**: usuario, contraseña y el
  almacén de origen (dirección + latitud + longitud). Tanders **no emite API
  keys**, así que se usa la misma cuenta de su web; la contraseña se guarda
  cifrada (AES-256-GCM) como el resto de secretos.
- **Autenticación**: `POST /auth/login` en cada uso. Su access token dura 15
  minutos, así que cachear un refresh token de 7 días no compensa el estado que
  habría que persistir y rotar.
- **Caja XXS y 100 g fijos**, por decisión de la operación: el catálogo no tiene
  pesos por producto, así que cualquier cálculo sería inventado.
- **El punto del mapa es obligatorio y no se resuelve solo.** Tanders no acepta
  una dirección de texto y Shopify no entrega coordenadas. Si el pedido ya tiene
  un punto (corrección manual de la 0051 o reporte de courier) se pre-llena; si
  no, el operador pega el enlace de Google Maps y el modal muestra el enlace al
  punto elegido para verificarlo **antes** de despachar. Esto evita depender de
  una API key de Google facturada.
- **La nota lleva la referencia Y la nota del pedido de Shopify**, en ese orden.
  Son dos campos distintos: la referencia viene del formulario COD ("entre tal y
  tal avenida") y la nota del pedido es donde el equipo apunta a mano lo que
  averiguó al llamar —el enlace de Google Maps del cliente, un horario, una
  advertencia—. Se pide **en vivo** a Shopify al abrir el modal, porque es un
  campo que un humano edita segundos antes de despachar; la copia sincronizada
  queda de respaldo si Shopify no responde. Si una repite a la otra se manda una
  sola vez.
- La consulta GraphQL de pedidos **no pedía `note`**, así que ese campo no
  existía en `orders.raw` para ningún pedido. Ahora se pide, y los pedidos van
  incorporándolo a medida que se sincronizan.
- **El monto a cobrar sale en 0** cuando el pedido ya está pagado
  (`payment_state = 'pago_completo'`): mandar el total haría que el repartidor le
  cobre al cliente algo que ya pagó.
- **Sin reintentos automáticos** salvo un 401. Un timeout o un 500 puede haber
  creado la guía igual; reintentar a ciegas despacharía dos veces el mismo
  paquete. El mensaje de error pide verificar en tanders.app antes de reintentar.
- Si Tanders crea la guía pero falla el insert local, el error **incluye el
  código** para registrarla a mano: la guía existe y perderla de vista es peor.
- **El rótulo lo componemos nosotros.** Tanders NO tiene endpoint de PDF: su
  panel arma el rótulo en el navegador y lo descarga. Su API solo ofrece
  `GET /external/generate-qr?text=…` (otro host, sin auth) y
  `PATCH /orders/me/{id}/label {generated:true}`, que enciende el "✓ Rótulo
  generado" de su interfaz. La página `/dashboard/pedidos/rotulos?ids=a,b,c`
  arma los rótulos —una hoja por envío, Ctrl+P para PDF— con el QR generado en
  local (el QR codifica literalmente el N° de seguimiento, así que no hace falta
  su endpoint) y los datos de `tanders_raw`, que es lo que Tanders tiene de
  verdad. **Needs migration 0063** (`shipments.label_generated_at`).
- Al abrir el rótulo se llama a su `PATCH` para que su panel quede marcado: es el
  único guardarraíl contra imprimir dos etiquetas del mismo paquete, y solo sirve
  si los dos sistemas coinciden. Es best-effort — si su API falla, el rótulo se
  imprime igual y el aviso dice qué guías quedaron sin marcar allá.
- **La etiqueta PDF no viene al crear**: `labelGeneratedAt` llega en null porque
  el pedido nace PENDING y el PDF se genera después. Se descarga desde
  tanders.app.
- **Saldo insuficiente**: según la operación, Tanders no deja registrar. Se
  traduce a un mensaje explícito para el 402/403.

## 5ñ. Leads — que la cola cargue rápido

El panel de Leads se sentía lento sin que ninguna consulta fuera lenta por sí
sola: era el goteo. Cada carga —y cada refresco en vivo, que iba cada 30 s por
cada asesora con la pestaña abierta— lanzaba siete `count(*)` exactos sobre
`leads` más el recorrido completo de la cola, y el navegador volvía a montar las
miles de filas enteras.

- **Needs migration 0059** (`lead_queue_counts` + tres índices sobre `leads`).
  Es aditiva: no toca datos y los índices tardan milisegundos a este tamaño de
  tabla. **La app funciona sin ella**: si la función no existe, los contadores
  caen solos al camino anterior (los siete conteos) — solo se pierde la mejora,
  no la pestaña. Aplicarla igualmente, que es de donde sale la mayor parte del
  ahorro.
- **El refresco en vivo ya no recarga a ciegas.** Pregunta primero por la firma
  de la cola (`total` + `last_change`) y solo recarga si cambió. Con la cola
  quieta, una pestaña abierta pasa de recargar 120 veces por hora a ninguna, y
  aun así se refresca sola cada 5 minutos como red de seguridad.
- **La lista se pinta por tramos** (60 filas y más al bajar). Los contadores, el
  gráfico y la exportación de audiencia siguen calculándose sobre el universo
  completo: lo que cambia es cuántas filas existen en el DOM, no los números.
- **Verificación**: `bash scripts/verify-db.sh` compara la función con los siete
  filtros originales uno a uno (`scripts/sql/lead_queue_counts_smoke.sql`). Si
  alguna pestaña mostrara un número que no cuadra con su lista, esa prueba es lo
  primero que hay que mirar.

## 5o. Shalom por API — crear preguías desde el Master

Shalom ya estaba en el sistema, pero **solo de entrada**: su reporte Excel se
sube y lo parsea el adaptador de agencia (`lib/couriers/agency.ts`). Esto abre la
dirección contraria — crear la preguía por API antes de que exista ningún
reporte — a través del wrapper **api.shalom-api-peru.com**, que automatiza
`pro.shalom.pe`.

Los dos caminos **conviven**: la guía creada acá vive en `shipments` con
`courier='shalom'` y `guide_code` = la `guia`, así que el reporte del día
siguiente cruza con ella por número de guía como con cualquier otro envío. No
hay que dejar de subir el Excel.

- **Needs migration 0061** (`stores.shalom_*`, `shipments.shalom_codigo` /
  `shalom_ose_id` / `shalom_order_id` / `shalom_serie` / `shalom_raw`).
  **Ya aplicada en producción**, cuando el fichero se llamaba `0059`: nació en
  paralelo a la 0059 de Leads y se renumeró al mergear, porque dos migraciones
  no pueden compartir número. No hay que volver a aplicarla, y si se aplica no
  pasa nada — es `add column if not exists` de principio a fin. Al ser puramente
  aditiva se pudo aplicar antes de desplegar el código: las columnas quedan sin
  que nadie las lea.
- Los dos secretos nuevos de `stores` heredan la postura del resto de esa tabla
  (`shopify_token_enc`, `kapso_api_key_enc`, `tanders_password_enc`…): `anon` no
  llega por RLS, y un usuario autenticado con acceso a la tienda ve el **texto
  cifrado**, inútil sin `ENCRYPTION_KEY`, que solo existe en el servidor. La
  clave de recojo NO va ahí: vive en `shalom_pickup_keys`, que es ilegible
  incluso para un administrador (0049 + 0053).
- Permiso propio **`shalom.create_guide`**. Ojo con la vecindad: los otros
  `shalom.*` son del flujo de cobro Yape y de la clave de recojo. Crear la guía
  **no** da acceso a ver claves.

### Dos credenciales, en dos sitios distintos

1. La **API key del wrapper** (`sk_…`) es de la cuenta de **Kapso**, no del
   cliente: **una sola sirve para todas las tiendas**. Va en el entorno como
   `SHALOM_API_KEY` (`SHALOM_API_BASE` para el host). Se pide por WhatsApp al
   proveedor (948 997 674) y **vence**: cuando caduque, todas las tiendas dejan
   de poder crear guías a la vez y renovarla es cambiar solo esa variable, sin
   tocar la configuración de ninguna tienda. Sin ella el botón «+ Guía Shalom»
   simplemente no aparece.
2. El **email + password de `pro.shalom.pe`** identifican la cuenta que emite la
   guía ⇒ van **por tienda**, en Ajustes de la tienda, con la contraseña cifrada
   AES-256-GCM. **Pueden repetirse entre tiendas**: dos tiendas de la misma
   empresa suelen despachar con la misma cuenta de Shalom.

Además, por tienda: la **agencia de origen** (`origin_terminal_id`, de
`GET /v1/agencies`) y opcionalmente el **producto por defecto**. El catálogo de
productos es por cuenta, así que el id no es universal — el modal lista los
reales.

Los mensajes de error distinguen de quién es el problema: falta `SHALOM_API_KEY`
(del servidor) es distinto de falta la cuenta de Shalom Pro (de la tienda).

### La primera llamada tarda ~90 segundos

El wrapper hace un login real contra el panel de Shalom la primera vez de cada
cuenta: entre 90 s y 2 min. Por eso:

- El token `ssk_…` (TTL **2 horas**) se **cachea cifrado en la tienda**
  (`shalom_session_token_enc`). En serverless la memoria del proceso no
  sobrevive entre invocaciones, así que un caché en módulo no serviría de nada.
- **El token es de la cuenta, no de la tienda.** Cuando varias tiendas de la
  misma organización comparten la cuenta de Shalom Pro, el login se paga **una
  sola vez**: al conectar se reutiliza el token fresco de una tienda hermana si
  existe, y el token recién emitido se guarda en todas las que usan ese mismo
  email. Acotado a la misma `org_id` — el email ya prueba que es la misma cuenta,
  pero no hay razón para que un token cruce una frontera de organización.
- Conectar es un **paso explícito del modal** («Conectar con Shalom»), con su
  aviso de que puede tardar 2 minutos. Es una *lectura*: se puede reintentar sin
  riesgo. La segunda guía del día ya no lo paga.
- `app/dashboard/pedidos/page.tsx` declara **`maxDuration = 300`**; con el
  límite por defecto esa llamada se cortaría sola.
- Cambiar el email o la contraseña en Ajustes **invalida el token cacheado** en
  el acto, en vez de esperar a que la próxima guía falle con un 401.

### Crear la orden no es idempotente — y eso manda sobre el diseño

`POST /v1/orders` crea una guía **real y cobrable**, no hay sandbox y no hay
clave de idempotencia. En consecuencia:

- **Cero reintentos automáticos**, ni siquiera con un 401 — a diferencia del
  cliente de Tanders. Si el primer POST llegó, el segundo emite una segunda
  guía cobrable.
- Ante un corte se **verifica en lugar de reintentar**: se listan las órdenes
  recientes (`GET /v1/orders`) y se busca la guía por **documento del
  destinatario + clave de recojo**. Si aparece exactamente una, se adopta y el
  aviso dice que se recuperó. Si hay dos coincidencias no se adopta ninguna:
  adoptar la equivocada es peor que pedir que un humano mire.
- Si no se puede verificar, el mensaje es explícito: revisar en `pro.shalom.pe`
  **antes** de reintentar.
- Si Shalom crea la guía pero falla el insert local, el error **incluye guía y
  código** para registrarla a mano.
- Si la guía se creó por error, se borra con `DELETE /v1/orders/{id}` mientras no
  haya sido recibida en agencia. Ese `{id}` es el de `GET /v1/orders`, **no** el
  `ose_id` ni la `guia` (por eso hay tres columnas y no una).

### De qué vía nació cada salida — **needs migration 0108**

`shipments.created_via` distingue las dos vías del drawer: `shalom_pro_api` (la
guía la emite la integración, el caso normal) y `shalom_pro_manual` (ya existía
en `pro.shalom.pe` y se copió a mano). Los valores viven en `lib/shalom/origin.ts`
y ningún insert debe escribirlos sueltos: `test/shalom-origin.test.ts` exige que
**toda** inserción de salida de ese fichero declare su origen.

Hizo falta porque durante las primeras 185 guías solo la vía de contingencia
marcaba la columna y la vía normal no, así que `created_via` quedaba nulo — el
mismo valor que una guía importada del reporte. Mirando la columna parecía que el
drawer no se había usado nunca, cuando en realidad lo habían usado cuatro
personas. La 0108 rellena esas filas y **no adivina**: solo toca las que tienen
`shalom_ose_id` (identificador que devuelve la API al crear y que el reporte
Excel no trae) y `shalom_raw` sin la clave `source`. Es idempotente.

### Los estados: `/api/cron/shalom-reconcile`, cada 30 min

Shalom **no tiene webhook**, y la vía de entrada por reporte Excel —que existe y
funciona— **nunca se usó para Shalom en esta operación**: se comprobó en la base,
0 guías de Shalom ingeridas por reporte frente a ~3.000 de Aliclik. Sin nada que
las alimentara, las guías creadas por API se quedaban congeladas en el estado con
el que nacían, y el Master decía «pendiente» para siempre — que no es un dato
sino un vacío disfrazado.

Lo que lo hace barato es que **el «modo estado» del rastreo se contenta con la
API key global**: no pide credenciales de Shalom Pro, así que no hay login de
~90 s, no hay sesión que renovar y **una sola llamada cubre guías de cualquier
tienda a la vez**. Y `POST /v1/tracking/batch` acepta 50 guías por request con un
`custom_id` que devuelve verbatim, así que se manda el id del envío y el
resultado se correlaciona sin adivinar.

El mapeo de los siete hitos vive en `lib/shalom/tracking.ts`, puro y testeado.
**Gana el hito más avanzado**, no el último que traiga fecha: un envío entregado
sigue trayendo `registrado`, así que leerlos como banderas sueltas daría el
estado más atrasado. Dos decisiones que no son obvias:

- **`destino` no es entregado.** Llegar a la agencia de destino deja la guía
  `disponible_para_recojo` y **viva** (`pendiente`): el paquete espera al
  cliente. Es el mismo criterio que ya usaba el adaptador de reportes.
- **`reparto` gana a `destino`**, porque solo puede ocurrir después. En una
  entrega en agencia es `null` para siempre.

Solo se escribe cuando el estado cambia de verdad. Sin esa comparación, cada
pasada tocaría cada fila, ensuciaría el `updated_at` que el Master usa para
ordenar por movimiento y llenaría la línea de tiempo de eventos idénticos.

Las guías terminales dejan de consultarse, y el techo por pasada son 20 batches
(1.000 guías) para no comerse el cupo de 60 req/min, que es **compartido entre
todas las tiendas**.

> `GET /v1/tracking` también tiene modo detallado con `order`, pero sus bloques
> `origen`, `destino`, `remitente`, `destinatario` y `comprobante` llegan vacíos
> desde julio de 2026 — lo avisa el propio proveedor. No se pide: el estado sale
> entero de `status`.

### Los estados de Olva: `/api/cron/olva-reconcile`, cada 30 min

Olva **no tiene API para clientes**. Lo que existe es la llamada que hace su
página pública de seguimiento —un `GET` a
`reports.olvaexpress.pe/webservice/rest/getTrackingInformation?tracking=…&emision=…&apikey=…&details=1`—
con una apikey fija que la página publica en su JavaScript. `lib/olva/client.ts`
repite exactamente esa llamada, con `Origin` y `Referer` de la página. La apikey
va en `OLVA_TRACKING_APIKEY`; se captura desde DevTools → Red al consultar
cualquier tracking en `tracking.olvaexpress.pe` (la petición
`getTrackingInformation`, la de ~1,5 kB; la otra, `searchInfo`, no trae el
historial).

**Qué pasa cuando Olva la rote.** El cron empieza a recibir 401/403 —o un HTML
en vez de JSON— y lo trata como «Olva cambió algo»: cuenta el fallo en
`errors`, **no toca ningún estado** y el marcado a mano del drawer sigue
mandando. Se captura la apikey nueva, se cambia la variable, y listo: no hay
código que tocar.

Solo entran las salidas de Olva **con tracking registrado** (columna
`olva_tracking`, 0174): el número se pega en el drawer, en la salida, desde
**Salidas y guías**. El mapeo de estados vive en `lib/olva/tracking.ts`, puro y
probado con dos respuestas reales; **manda el estado que Olva declara vigente**
(`nombre_estado_tracking`), no el hito más avanzado — en un envío real, un
operador fue asignado antes de que el paquete se confirmara en la tienda de
destino, y la escalera habría tapado tres días de mostrador. Un estado que Kapta
no conoce se guarda crudo y sale en el informe como `estadosSinTraducir`, con un
tracking de muestra para ir a mirarlo: es la lista de lo que hay que añadir al
traductor.

`CONFIRMACION EN TIENDA` fija `agency_arrived_at` y `agency_expires_at` a
**6 días** (Olva devuelve a los 6, Shalom a los 28), con lo que «Próximo a
vencer» funciona igual que para Shalom.

### Anular una guía

Crear emite una guía real y cobrable de un clic, así que deshacerlo no puede ser
otro clic a su lado. El botón **Anular**, junto a la guía en el drawer, va en dos
pasos: el primero cambia el botón por una pregunta con el número de guía delante,
y solo el segundo llama a Shalom.

Solo aparece mientras Shalom todavía deja borrar — guía creada por API,
`delivery_status = pendiente` y el paquete aún en `pendiente_de_envio`. En cuanto
llegó a la agencia, el botón desaparece: a partir de ahí se gestiona allá. Esa
comprobación es cortesía de interfaz y **el servidor la revalida entera**, porque
un botón que no se pinta no es una autorización.

Tres detalles que importan:

- El `{id}` del borrado es el de `GET /v1/orders` (`shalom_order_id`), **no** el
  `ose_id` ni la guía. Es el motivo de que haya tres columnas y no una.
- Anular **sí** renueva la sesión y reintenta, a diferencia de crear: borrar es
  idempotente, y un segundo `POST /v1/orders` sería una segunda guía cobrable.
- Se marca anulada acá **después** de que Shalom confirme. Al revés dejaría una
  guía viva en Shalom y anulada en el panel, que es la peor de las dos mentiras.
  Si Shalom borra y el update local falla, el error lleva la guía para corregirlo
  a mano.

### El rótulo y el código corto

Shalom identifica cada envío con **dos** cosas, y su panel muestra las dos: el
número de orden (`89861708`, que es lo que guardamos como `guide_code`) y un
**código corto** (`77PH`). Con solo el número largo hay que abrir cada envío en
`pro.shalom.pe` para saber cuál es cuál, así que el corto (`shalom_codigo`) se
arrastra hasta el drawer y se muestra al lado.

El **rótulo** se sirve desde el propio panel: `/api/shalom/label/{shipmentId}`
pide el PDF a Shalom y lo devuelve, así que se imprime sin entrar a su web. La
ruta autoriza por RLS —solo lo ve quien ya puede ver ese envío— y es una lectura,
así que renueva la sesión y reintenta sola si el token murió.

Ojo: **solo las guías creadas por API tienen rótulo aquí.** Las que llegaron por
el reporte Excel no tienen `shalom_ose_id` —nacieron en el panel de Shalom— y su
rótulo hay que bajarlo de allá. El enlace no aparece para esas, y si alguien
llega a la ruta a mano, responde diciendo exactamente eso.

### La clave de recojo nace con la guía

`pickup_code` lo elegimos nosotros, así que la clave **se genera en el servidor**
y se guarda cifrada en `shalom_pickup_keys` (0049) — la misma tabla que antes
llenaba un administrador copiándola del panel de Shalom. El circuito de Yape →
validación → revelar la clave **no cambia**: sigue siendo la única vía de verla y
sigue auditado.

- La clave **no viaja al cliente** ni aparece en la línea de tiempo del pedido,
  salvo para un rol que ya tiene `shalom.view_pickup_key`.
- Se evitan las claves que Shalom rechaza (4 dígitos iguales, escaleras
  ascendentes) y, al generar, también las descendentes.

### El documento del destinatario es manual

Shalom identifica al destinatario por DNI/RUC/CE y **Shopify no lo pide**: es el
único dato que el operador escribe siempre. `GET /v1/persons/search` autocompleta
nombre, apellidos y teléfono si el cliente ya envió antes por Shalom. Los
apellidos se sugieren partiendo el nombre del pedido por la convención peruana
(los dos últimos tokens), pero quedan editables porque falla con apellidos
compuestos.

### Probar la conexión

La forma normal es el botón **Probar conexión** en *Ajustes de la tienda →
Shalom · crear preguías por API*. Corre en el servidor, es solo lectura y prueba
las dos mitades por separado, que es lo que importa porque las arregla gente
distinta:

1. La **API key global** contra el directorio de agencias, que no toca la cuenta
   de nadie. Si falla, el problema es del despliegue.
2. La **cuenta de Shalom Pro de la tienda**, pidiendo el token. Es la parte lenta
   (~90 s la primera vez, de ahí el `maxDuration = 300` en la página de ajustes).

Si las dos pasan, lista los **productos de la cuenta con sus ids** — que es de
donde sale el «tipo de paquete por defecto», porque el catálogo es por cuenta y
los ids de la documentación no valen. Al lado hay un buscador de agencias para
conseguir el **id de la agencia de origen**, que no se puede averiguar de otra
forma. Probar deja además la sesión caliente: la primera guía después ya no
espera.

**Si sale un 404, no es la API key.** Un 404 significa que la ruta no existe en
el host configurado, así que Shalom ni siquiera llegó a mirar la cabecera de
autenticación: la key puede estar perfecta. Pasó en producción la primera vez que
se probó — el mensaje decía «la API key del wrapper no funciona» y mandó a pedirle
una key nueva al proveedor cuando lo que sobraba era un `/v1` en
`SHALOM_API_BASE`. Ahora el error nombra la URL exacta que intentó y pide revisar
esa variable; el 401/403 sigue siendo el que sí acusa a la key.

### La sonda, para cuando no hay despliegue

`scripts/shalom-probe.mjs` hace lo mismo desde una terminal, y además puede crear
una guía real. Sirve para validar una API key **antes** de desplegar nada, que es
justo el caso de una key de prueba a punto de vencer. Es solo lectura salvo que
se le pase `--create`:

```bash
# Valida la API key sin tocar la cuenta de ningún cliente
SHALOM_API_KEY='sk_…' node scripts/shalom-probe.mjs

# Además: sesión, productos, tarifas y órdenes de la cuenta
SHALOM_API_KEY='sk_…' SHALOM_PRO_EMAIL='…' SHALOM_PRO_PASSWORD='…' \
  node scripts/shalom-probe.mjs
```

Con `--create` emite una guía real e imprime el `curl` de borrado. El volcado va
a `scripts/.shalom-probe.json` (ignorado por git, con secretos enmascarados).

### Probado contra la API real (27/07/2026)

`scripts/shalom-probe.mjs` corrió contra la cuenta real y pasó entero: la API key
global contra el directorio de agencias, el login de Shalom Pro (**60 s**, dentro
de la ventana esperada), el catálogo de productos y el listado de órdenes. No se
creó ninguna guía (sin `--create`). Lo que salió de ahí:

- **Los ids de producto de esta cuenta** son `3` (Sobre), `1096` (Caja Paquete
  XXS), `1090` (XS), `5` (S), `1093` (M) y `2` (L). No coinciden con los de la
  documentación del proveedor, que es justo por lo que el catálogo se lista desde
  la cuenta y no se cablea. **Esta operación despacha siempre con el `1096`**, que
  es el valor a poner como *tipo de paquete por defecto* en Ajustes.
- **El catálogo repite un id.** `id=2` viene dos veces: «Caja Paquete L» y «Otra
  Medida». Como el payload solo lleva `product_id`, la API tampoco puede
  distinguirlos: elegir «Otra Medida» en el modal manda el mismo `2` que «Caja
  Paquete L», y el resumen muestra el primero de los dos. No afecta mientras el
  producto por defecto sea el `1096`; si algún día hay que usar el `2`, hay que
  aclararlo con el proveedor antes.
- **`GET /readyz` responde 503** mientras `/healthz` responde 200 y todas las
  rutas reales responden 200. Parece reflejar la disponibilidad de `pro.shalom.pe`
  aguas arriba y no la del wrapper. No sirve como semáforo de despliegue.

### Límites conocidos

- **60 requests/minuto por API key, pero el cupo es compartido.** La cabecera
  `X-RateLimit-Limit` confirma los 60 que documenta el proveedor. Lo que
  despista es el `remaining`: la primera llamada de una sonda recién arrancada
  ya mostraba **14 disponibles**, no 59. No es que el techo sea más bajo — es
  que **la API key es una sola para todas las tiendas** (es de la cuenta de
  Kapso, ver arriba), así que el contador refleja lo que gasta *todo el mundo*
  a la vez, no lo que gasta quien mira.
  Consecuencias prácticas: el cupo que ves no es tuyo, puede estar casi agotado
  sin que hayas hecho nada, y a medida que entren más tiendas habrá que vigilar
  esa cabecera. La búsqueda de agencias rebota 450 ms para no gastarlo
  tecleando. Y conviene no encadenar sondas: agotarlo devuelve un error que se
  parece bastante al de una key vencida, que es un síntoma muy confundible.
- **Servicio de cobranza (`collection_service`) no implementado.** Requiere una
  cuenta bancaria registrada en Shalom Pro y en esta operación el cobro va por
  Yape con clave de recojo, que es justamente el flujo que ya existe. `payer`
  (quién paga el flete) sí es elegible, y por defecto es `sender`: el cliente ya
  pagó el envío junto con el producto.
- **Carga masiva (`/v1/orders/bulk`) no implementada**: el Master crea guías de a
  una desde el drawer.
- `GET /v1/tracking` devuelve `origen`, `destino`, `remitente`, `destinatario` y
  `comprobante` **vacíos** desde julio de 2026 (el propio proveedor lo avisa). No
  construir nada sobre esos campos.

## 5ñ-bis. Tanders — validar la constancia de pago de cada entrega

Tanders sube dos evidencias por entrega: la foto del paquete y el **comprobante
del pago**, que el repartidor yapea a Grupo GF SAC. Ese segundo comprobante es el
que dice si el dinero llegó, y hasta ahora nadie lo miraba uno por uno.

- **Needs migration 0084** (`shipments.payment_check_state`, tabla
  `tanders_payment_checks`).
- **Cron `/api/cron/tanders-payments`**, cada 2 h. Barre las guías Tanders vivas
  de los últimos 8 días: pregunta su estado, y si Tanders la da por entregada
  baja la constancia de pago, la lee y guarda el veredicto.
- **El orden es la regla del negocio**: que Tanders diga "entregado" NO basta.
  La guía pasa a `entregado` en el Master **solo si el cobro valida**. Una
  entrega sin cobro confirmado se queda donde está y espera a que alguien mire.
- **Se aceptan dos medios**: Yape **o transferencia BCP**, los dos con los que el
  repartidor remite. El lector de `lib/vision.ts` no sirve acá porque pregunta
  "¿es un comprobante Yape?" y rechazaría un BCP legítimo; por eso
  `lib/tanders/payment-vision.ts` tiene su propio prompt.
- **Es un cron y no un botón** porque la constancia aparece cuando el repartidor
  entrega, a cualquier hora y sin que nadie mire el Master.
- **Qué comprueba**: que sea un Yape real, **a Grupo GF SAC**, por el monto de la
  guía. Un pago a otra cuenta es dinero que no llegó; un monto distinto es un
  cobro mal hecho. Tolerancia de S/ 0.50 para el redondeo del comprobante.
- **Bloquea.** Mientras el estado no sea `validado` (o `revisado`), el pedido no
  se da por cobrado. Solo `tanders.review_payment` —owner/admin— puede darlo por
  bueno a mano, y **exige motivo**: el rechazo dijo por escrito qué no cuadraba,
  así que la aceptación tiene que decir por escrito por qué se acepta igual.
- **`pendiente` y `rechazado` son distintos a propósito.** Pendiente es "todavía
  no lo sé" (no hay constancia, o el lector falló); rechazado es "esto está mal".
  Marcar un timeout del modelo como rechazo mandaría al equipo a investigar un
  fraude que no existe. Los dos bloquean; solo uno acusa.
- **La separación entrega/pago va por la RUTA de la imagen.** Tanders sube las
  constancias de pago a `files_payment/<N° seguimiento>/…` y la foto de la
  entrega a otra carpeta, así que el discriminante no depende de cómo se llamen
  las claves de su JSON. Si no encuentra ninguna, devuelve vacío y la
  comprobación queda pendiente: pasar la foto de un paquete por el lector de
  comprobantes y decidir un cobro con eso sería peor que no decidir.
- El **nº de operación** se guarda indexado: un mismo comprobante reutilizado en
  dos entregas es exactamente lo que esta validación debe atrapar.
- Idempotente: una guía ya validada no se reanaliza, así que ejecutarlo de más no
  gasta llamadas al modelo.
- **Revisión en seco**: `/dashboard/pedidos/cobros-tanders` (permiso
  `tanders.review_payment`). Lee las constancias y muestra la imagen al lado de
  lo que el modelo leyó de ella, sin escribir nada. Con dinero de por medio, la
  primera pasada la revisa un humano antes de dejar que el veredicto mueva guías
  a "entregado".
- El barrido vive en `lib/tanders/payment-sweep.ts`, **compartido** por el cron y
  por esa revisión: si fueran dos implementaciones, mirar los veredictos en seco
  no probaría nada sobre lo que hace el cron de verdad.
## 5o. MOM Fase 1 — macroetapas sombra e identidad de salidas

- **Requiere migración 0086** antes de activar cualquier interfaz de escaneo.
- La migración asigna a cada guía vinculada un consecutivo por pedido
  (`KP123-S01`, `KP123-S02`) y un `qr_token` opaco diferente.
- `general_status` y `operational_status` continúan siendo productivos. Los
  campos `macro_stage`, `macro_substage` y `macro_reasons` son un cálculo en
  paralelo para validación; no cambian las pestañas actuales.
- Código y migración son compatibles en ambos órdenes: si el código se despliega
  antes, el recálculo omite temporalmente las columnas MOM; si la migración se
  aplica primero, sus valores por defecto se reemplazan en el siguiente barrido
  del Master.
- Después de aplicar 0059, ejecutar/revisar un ciclo de sincronización y
  comprobar una muestra real:
  - Lima nuevo → `preparacion / por_generar_rotulo`.
  - Provincia nuevo → `por_confirmar / sin_llamar`.
  - Guía sin despacho → `preparacion / por_armar`.
  - Entregado COD sin liquidación integrada → `por_cerrar / pendiente_liquidacion`.
- No imprimas todavía el nuevo QR desde producción: la pantalla de doble cotejo
  y transferencia de custodia pertenece a la Fase 2.

## 5p. MOM Fase 2 — mesa de despacho y doble cotejo

- **Requiere migración 0087** antes de abrir `/dashboard/pedidos/despacho`.
- La mesa acepta el QR opaco, el código `KP…-S01` o la guía del courier. La
  cámara es opcional: un lector USB o la escritura manual usan el mismo campo.
- Almacén marca el paquete `listo_despacho`; Daysi/equipo lo incorpora y coteja
  dentro de una ruta; el motorizado vuelve a escanear todo al recoger.
- Crear o compartir la ruta no marca despacho. La custodia cambia únicamente al
  completar el segundo cotejo al 100 %.
- Si falta una caja se retira expresamente de la ruta con motivo. Los demás
  paquetes pueden salir solo después de que el manifiesto actualizado vuelva a
  estar completo.
- Revisar primero una ruta pequeña en producción y comprobar su historial en el
  Master antes de usarla con todos los couriers.

## 5q. Chatby — capturar la conversación del Live Chat

- **Requiere migración 0104** antes de activar el webhook.
- Chatby (white-label de uChat) **no expone lectura de mensajes por API**: sus
  endpoints de conversación devuelven agregados y el modelo `Subscriber` solo
  trae `last_message_at`/`last_message_type`. El texto llega únicamente por este
  webhook, y **no hay forma de pedir el histórico**: lo que no se capture
  mientras está apagado se pierde para siempre. Por eso conviene activarlo
  aunque la interfaz que lo consuma todavía no exista.
  **Corregido el 25-10-2026:** sí la expone. `GET /subscriber/chat-messages`
  devuelve los mensajes de una clienta (con `include_bot=1`, también los del
  bot), probado contra la API real; la ficha del pedido la lee así (5q.1).
- Generá el secreto (`openssl rand -hex 32`), cargalo como `CHATBY_WEBHOOK_SECRET`
  y en Chatby → **Integrations → Live Chat Support → Webhook**:

  | Campo | Valor |
  |---|---|
  | Webhook URL | `{NEXT_PUBLIC_SITE_URL}/api/webhooks/chatby` |
  | Custom Header | `X-Webhook-Secret: <CHATBY_WEBHOOK_SECRET>` |

- Antes de darle a *Save*, un **GET a la misma URL** confirma que la ruta existe
  y que el secreto ya está cargado (`configured: true`), sin revelarlo. Sin ese
  GET, la única forma de comprobar la configuración sería esperar a que un
  cliente escriba.
- ⚠️ **Medido en producción (2026-08-05): este webhook NO cubre WhatsApp.** Con
  el bot pausado se mandaron dos mensajes entrantes de WhatsApp y no hubo
  ninguna entrega — en los logs de Vercel no aparece **ni una** petición a la
  ruta en ese minuto. No es configuración: el ping de validación del *Save* sí
  llegó y sí escribió fila con esa misma URL y cabecera. «Live Chat» en Chatby
  significa su **widget web**.
  El receptor se conserva igual porque el paso **External Request** del flow
  builder, que sí corre sobre WhatsApp, puede POSTear a esta misma ruta con la
  misma cabecera.
- **Límites del webhook, no nuestros**: solo manda mensajes **entrantes** y solo
  con el **bot pausado**. La fase en que el bot conversa no llega. Los salientes
  se emiten desde el dashboard vía `POST /subscriber/send-content` con
  `send_as_agent: 1`, y el hilo se arma mezclando las dos mitades.
- Se configura **por cuenta, no por bot**: un único webhook para Aurela y Kenku.
  Por eso `chatby_webhook_log` todavía no tiene `store_id` — resolver la tienda
  exige saber qué trae el payload, y escribirlo a ciegas pondría la conversación
  en la tienda equivocada.
- Es una bitácora **append-only y sin pérdida**: guarda el JSON entero tal como
  llegó, incluso si no es JSON válido. La tabla definitiva se rellena desde acá.

## 5q.1 Chatby — la conversación en la ficha del pedido (26-10-2026)

- **Sin migración.** Solo la variable `CHATBY_API_KEY` en Vercel (Production),
  y volver a desplegar para que la tome.
- La clave: en Chatby **no** está en los ajustes del bot ni en «Workspace
  Settings». Está en la configuración de la cuenta, sección API
  (`app.chatby.io/settings#/api`), tarjeta **«Create API Token»**: Token Name
  **«KAPTA»**; en «Token Can», **solo «Manage Flow»** (desmarcar «Manage
  Team», que viene marcado); Workspace **AURELA KENKU**; Bot **Aurela Kenku
  BOT**; «Create». La clave se ve una sola vez. Creada así el 26-10-2026 y
  cargada en Vercel como `CHATBY_API_KEY` (Production, sensible). Chatby no
  tiene claves de solo lectura:
  Kapta solo hace dos `GET` (buscar a la clienta por su celular y traer sus
  últimos 20 mensajes), y con una clave aparte de la de Make se puede revocar
  sin cortar Make. Se pega directamente en Vercel, nunca en un chat ni en un
  correo.
- Comprobar: abrir un pedido de alguien del equipo que ya recibió una
  plantilla de confirmación → pestaña **Chatby**. Deben salir sus mensajes en
  hora de Lima y «Abrir en Chatby» debe abrir esa conversación. «Chatby rechazó
  la clave de Kapta» = la clave está mal copiada o la revocaron.
- Kapta no guarda la conversación ni los campos del contacto (uno trae la clave
  de pedidos de una tienda), y sus registros solo llevan el paso y el código
  HTTP (`[chatby] {"paso":…,"status":…}`). Contrato:
  `docs/kapta/chatby-conversaciones.md`; regla: MOM §25 («Chatby»).
- Marcha atrás: borrar `CHATBY_API_KEY` (la pestaña vuelve a decir que falta
  conectar Chatby) o revocar la clave «KAPTA» en Chatby.

## 5r. Anomalías de ingesta — ver lo que se descarta

- **Requiere migración 0107** (`ingest_anomalies` + `note_ingest_anomaly`).
- Sin ella no se rompe nada: `noteAnomaly` se traga su propio fallo a propósito
  (el medidor no puede tumbar lo que mide), así que el indicador simplemente no
  aparece hasta que se aplique.
- Se ve en **Tiendas**, como «Anomalías de ingesta · últimos 7 días»: una fila
  por (camino, motivo) con hoy, ayer y el total del período.
  **Lo que importa es el salto, no el nivel**: 25 descartes pueden ser lo normal;
  «ayer 0, hoy 25» es lo que hizo falta para fechar la migración de identidad de
  Meta al día. Por eso la tabla ordena por lo que pasa HOY y no por lo que más
  acumula — un motivo con 200 la semana pasada y 0 hoy ya no es noticia.
- **No va en la cabecera de Leads**, donde estuvo un día: esa línea la leen las
  asesoras todo el tiempo buscando trabajo accionable («sin llamar», «atender
  ahora»), y un contador de diagnóstico ahí es ruido en lo único que miran.
  Tiendas además ya redirige a las vendedoras, así que queda fuera de su vista
  sin necesidad de un permiso aparte.
- Se agrega **por día y por (tienda, camino, motivo)**, no un registro por
  evento: un log por evento crece sin fin, nadie lo lee y esconde el salto.
- **Qué cubre**: trabajo DESCARTADO — conversaciones que no generan lead,
  handoffs rechazados, pasos best-effort que fallan. **Qué no cubre**: un camino
  que devuelve un resultado equivocado sin descartar nada. Eso lo atrapan los
  tests, no esta tabla.
- Consulta directa cuando haga falta el detalle:

  ```sql
  select dia, source, reason, count, sample, last_seen_at
  from ingest_anomalies
  where dia > current_date - 14
  order by dia desc, count desc;
  ```

## 5s. Comentarios de Facebook e Instagram — la sonda

- **Requiere migración 0124** (`meta_social_webhook_log`).
- **Es una SONDA, no una función.** Guarda cada entrega entera y no interpreta
  nada más allá del sobre. No responde comentarios, no toca leads ni pedidos, y
  no enseña nada en la interfaz. Si mañana se apaga, no queda rastro en el
  negocio.
- **Para qué**: antes de construir la bandeja de comentarios hay tres preguntas
  que hoy son opinión y que ninguna documentación contesta con certeza —
  **cuántos comentarios al día**, **cuántos son sobre anuncios**, y sobre todo
  **si los de anuncios llegan siquiera**. Las fuentes se contradicen, y como el
  volumen del negocio está casi todo en anuncios, esa duda decide si el proyecto
  entero tiene sentido. De paso se aprende la forma real del payload, que es lo
  que después se convierte en el parser sin adivinar un campo.
- **Dos variables, y se olvida una**:

  | Variable | Quién la emite | Para qué |
  |---|---|---|
  | `META_APP_SECRET` | Meta (es el App Secret de tu app) | Firma cada entrega: HMAC-SHA256 del cuerpo en `X-Hub-Signature-256` |
  | `META_WEBHOOK_VERIFY_TOKEN` | **Vos** (`openssl rand -hex 32`) | Solo el apretón de manos inicial — sin él Meta nunca activa la suscripción |

- En la app de Meta → **Webhooks**, dar de alta:

  | Campo | Valor |
  |---|---|
  | Callback URL | `{NEXT_PUBLIC_SITE_URL}/api/webhooks/meta-social` |
  | Verify Token | `<META_WEBHOOK_VERIFY_TOKEN>` |
  | Campos | `feed` en **Page** · `comments` en **Instagram** |

- Antes de darle a *Verify and Save*, un **GET a la misma URL** (sin `hub.mode`)
  confirma que la ruta existe y que **las dos** variables están cargadas, sin
  revelarlas. Es el mismo GET de Chatby y por el mismo motivo: la alternativa
  sería esperar a que alguien comente y ver si llegó algo.
- **No es por tienda**, y no por descuido: Meta configura el webhook por **app**,
  así que una sola URL cubre Aurela y Kenku. Por eso `meta_social_webhook_log`
  todavía no tiene `store_id` — la tienda saldrá de `entry[].id`, que es
  justamente uno de los datos que la sonda viene a recoger. Escribirla a ciegas
  mandaría los comentarios de una tienda a la bandeja de la otra.
- **Probablemente no necesita App Review**: son páginas propias y app propia, y
  los permisos se conceden sobre activos propios. La revisión de Meta hace falta
  para operar sobre activos de terceros. Confirmarlo al configurar.
- Qué preguntarle a los datos después de una semana:

  ```sql
  select date_trunc('day', received_at) as dia,
         object_type,
         unnest(fields) as campo,
         count(*)
  from meta_social_webhook_log
  group by 1, 2, 3
  order by 1 desc, 4 desc;
  ```

## 5t. Cobros equivocados — la alerta que faltaba conectar

- **Requiere migración 0127** (`shipments.collect_alert_sent_at`).
- **Qué avisa**, por el mismo canal de Telegram que el resumen de las 8 y los
  Yape sin atender:

  | Caso | Ejemplo |
  |---|---|
  | La guía cobra MÁS que el total | el fallo original de la 0060: S/ 447 por un pedido de S/ 298 |
  | La guía cobra algo sobre un pedido **ya pagado** | pago en el checkout, y el motorizado sigue con orden de cobrar |

- **Por qué hacía falta.** La 0060 ya guardaba `reported_collect_amount` —lo que
  el courier declara que cobrará, refrescado cada 20 minutos— y decía que
  persistirlo «convierte esa pasada en un detector permanente». Pero
  `collectAmountMismatch` **solo lo llamaba su propio test**: el dato se recogía
  y no lo miraba nadie. Con las pruebas en verde todo el tiempo.
- Corre dentro de `/api/cron/sync`, detrás de la alerta de Yapes y con el mismo
  trato: **best-effort**, un fallo de Telegram nunca tumba la sincronización.
- **No avisa** de pedidos entregados, devueltos o anulados: ahí ya no hay nada
  que evitar. Y **re-avisa como mucho cada 3h** mientras el descuadre siga vivo —
  sin ese freno, un cron de 20 minutos genera setenta alertas por pedido y el
  canal deja de leerse justo cuando importa.
- Requiere que la tienda tenga Telegram configurado (`telegram_bot_token` +
  `telegram_chat_id`). Sin eso no hace nada, en silencio.
- **Lo que esto NO arregla:** Aliclik sigue calculando su importe desde los
  precios de línea sin preguntar si el pedido está pagado. Esta alerta es la red,
  no la solución — pero es la red que cubre el caso mientras no se toque su
  contrato (cambiarlo a ciegas es el fallo que documenta la 0060).

## 5u. Cómo se cobró el pedido, en el Master — y el drawer «No encontrado»

- **Requiere migración 0128** (`order_master.financial_status`,
  `order_master.total_refunded`). **Aplícala ANTES de desplegar**, no después.
- **Qué pasa si se despliega el código sin ella.** `getOrderMasterDetail` pide
  esas dos columnas en su `select`. Si no existen, PostgREST responde `42703` y
  el drawer de CUALQUIER pedido queda en blanco. Se vio en producción el 24/08:
  la migración salió detrás del código y el panel decía **«No encontrado.»** sobre
  pedidos que la tabla de atrás seguía enseñando en la misma pantalla.
- El mensaje engañaba porque el `error` de PostgREST se descartaba y un `data`
  en null se leía como «este pedido no existe». Ya no: la lectura que falla
  lanza `OrderMasterReadError` y el drawer enseña el error de la base con su
  código, que es lo que distingue una migración pendiente de un permiso o de un
  corte de red. Un `null` sin error —el único caso que sí es un pedido que no
  está— sigue diciendo «No encontrado.».
- **Comprobación después de aplicarla**: abre un pedido cualquiera desde el
  Master. Si el drawer carga, la columna está. Si enseña un texto con un código
  entre corchetes, ese código dice exactamente qué falta.
- **Sin backfill a propósito**: las filas viejas quedan en `financial_status`
  NULL, que no cuenta como pagado, y el barrido las va poniendo al día.

## 5v. Aviso de guía Shalom en tránsito por WhatsApp — y las cuentas que ve el cliente

Cuando el rastreo de Shalom registra `en_transito`, Kapta manda la plantilla
aprobada (`guias_shalom`) con guía, código, agencia, producto y resumen de pago,
y contesta sola los tres botones con las cuentas de la tienda (MOM §12). Nace
**apagado** por tienda.

1. **Migración `0166_shalom_transit_whatsapp.sql`**, a mano, antes del código
   (§2). Crea las columnas `shalom_transit_*` en `stores`, la tabla
   `store_payment_methods` (con las siete cuentas de hoy sembradas en cada
   tienda), la cola `shalom_transit_notifications` y `wa_auto_replies`. Sin
   ella el cron sigue funcionando: la cola falla en silencio hacia el informe
   (`avisos.errors`) y no se manda nada.
2. **Kapso tiene que entregar `whatsapp.message.received` al webhook de la
   tienda** (`/api/webhooks/kapso/<storeId>`), además de los eventos de
   conversación y de estado que ya manda. Hasta ahora ese evento se descartaba;
   sin él, los botones no llegan y la clienta pulsa al vacío. Comprobarlo
   pulsando un botón de prueba y mirando `wa_auto_replies`: si no aparece fila
   ni anomalía `inbound_message`, el evento no está llegando.
3. **Ajustes → Aviso de guía Shalom en tránsito**: nombre de la plantilla
   (`guias_shalom`), idioma, orden de variables (el de ejemplo es el aprobado),
   horario, y encender. «Ticket de Shalom en cabecera» solo con una plantilla
   aprobada con cabecera de documento (`guias_shalom_imagen`); con la de texto,
   Meta rechaza el envío.
4. **Ajustes → Cuentas de cobro que ve el cliente**: revisar la semilla y
   marcar el Yape principal. Conviene que sea una de las cuentas contra las que
   se verifican comprobantes (0126), o el pago quedará en revisión.

**Qué mirar después.** El informe de `/api/cron/shalom-reconcile` trae
`avisos: { encolados, sent, failed, skipped, deferred, errors }`. `skipped`
con la tienda apagada es lo esperado; `failed` trae el motivo en la fila
(`shalom_transit_notifications.error`). En el pedido, el envío aparece en la
línea de tiempo como `whatsapp_template`.

**El bot de Kapso NO debe contestar esos botones.** Las cuentas viven ahora en
Kapta; si el bot también responde a «Pagar con Yape» con una cuenta escrita a
mano, la clienta recibe dos mensajes y, el día que la cuenta cambie, uno de los
dos estará mal. Ver `docs/kapso-functions/README.md`.

### 5v.1 El botón «Link de pago» cobrando por Flow.cl

Encendido, ese botón crea una orden de cobro en Flow.cl **por el saldo del
momento** y manda el link. El pago vuelve por el webhook que ya existía desde
la 0160/0161 y aparece como comprobante `diferencia` **ya validado** — la
única excepción a que todo comprobante pase por revisión, porque aquí la
evidencia es la respuesta firmada de la pasarela y no la foto de una
pantalla. `validated_by` queda en NULL y la línea de tiempo lo explica.

1. **Migración `0168_flowcl_link_settings.sql`**, a mano, antes del código.
   Solo añade columnas a `stores` y un índice: no toca ningún cobro existente.
2. **Ajustes → Flow.cl (pasarela)**: API key, secret key y **secreto del
   webhook** de la tienda. El secreto no se configura en el panel de Flow —
   viaja en `urlConfirmation` de cada cobro—, así que basta con inventarlo aquí:
   `crypto.randomUUID()` en la consola del navegador sirve.

   > **El secreto no se rota a media tarde.** Queda grabado dentro de la
   > `urlConfirmation` de cada cobro EN EL MOMENTO DE CREARLO. Cambiarlo deja a
   > todos los links vivos avisando con el secreto viejo: el webhook los
   > rechaza con 401, el dinero entra en Flow y no aparece en el pedido. Si hay
   > que cambiarlo, primero se deja vencer lo vivo (`flowcl_payment_links` con
   > `status='creado'` y `expires_at` en el futuro).
3. **`NEXT_PUBLIC_SITE_URL` tiene que ser la URL pública real.** De ahí salen
   `urlConfirmation` y `urlReturn`. Con el valor por omisión
   (`http://localhost:3000`) el cobro se crea y el pago no vuelve nunca.
4. **Ajustes → Cobro por Flow.cl en el botón «Link de pago»**: email de
   respaldo (obligatorio en la práctica: el 95 % de los pedidos no trae email),
   horas de vencimiento y medio de pago. Encender al final.
5. **Una prueba real con un importe pequeño antes de encenderlo del todo.** El
   comportamiento de Flow ante importes con decimales no está comprobado contra
   la API real (`lib/flow/client.ts` lo dice desde la sonda de 2026-09-12); el
   saldo de un pedido casi siempre los tiene.

**Qué mirar después.** `flowcl_payment_links`: un link por pulsación es
esperado solo la primera vez —después se reenvía el mismo mientras el importe
no cambie—. Filas en `anulado` con `last_status->>'create_error'` son cobros
que Flow rechazó; con `status='pagado'` y `register_error` relleno, dinero que
entró y no se pudo anotar como comprobante: eso hay que mirarlo a mano.
Desde el 22-12-2026 el repaso (`/api/cron/flow-reconcile`, diez veces por hora) registra los pagos aunque el aviso de Flow no
llegue, y ese caso también sale en el pedido como «Pago de Flow por revisar».

**El riesgo que no desaparece.** Un link vivo cobra el importe con el que
nació. Si la clienta paga parte por Yape, el siguiente botón crea uno nuevo por
lo que falta, pero el viejo sigue en su chat hasta que vence. Las horas de
vencimiento son lo único que lo acota.

## 7. Post-deploy verification

### WhatsApp delivery lifecycle

- Apply migration **0037** (`whatsapp_outbox`) before deploying the application.
  It is additive and does not lock or rewrite existing leads/messages.
- In Kapso, point the WhatsApp status events `sent`, `delivered`, `read` and
  `failed` to the existing per-store endpoint
  `/api/webhooks/kapso/[storeId]?secret=<STORE_WEBHOOK_SECRET>`. Transcript
  polling also repairs a missed webhook in the background.
- Send one test message and confirm its row advances in order in
  `whatsapp_outbox`. A provider-declared failure must show **Reintentar**; a
  network-ambiguous result must show **Estado por confirmar** and must not offer
  an unsafe automatic retry.

- **Health**: `curl https://<domain>/api/health` → `{ "ok": true, … }` (public,
  no secrets) confirms the deployment is serving.
- **Backfill parity**: in Shopify Admin, filter orders by `tag:kapso` for a date
  range and compare the count with the sum of `ordenes` in «Resumen diario del
  bot CSV» for the same range. They should match. (Since 0268 the headline
  «Pedidos» counts ALL orders, MOM §17.4: compare it with the Master instead.)
- **Webhook**: create a test order in Shopify (or re-trigger a webhook) → it
  appears in the dashboard within seconds; re-delivering it does not duplicate.
- **Cron**: `curl -H "Authorization: Bearer $CRON_SECRET" https://<domain>/api/cron/sync`
  → returns a JSON report; rollups refresh.
- **RLS**: log in as a viewer granted only store A → confirm store B is not
  visible. (The CI `db` job already proves this at the database level.)

## Security recap

- Per-store Shopify/Kapso credentials are **AES-256-GCM encrypted** in the DB and
  decrypted only server-side. They are never in the repo, env, or client.
- Webhook HMAC is verified with the **per-store** Shopify API secret. The Shopify
  Flow webhook (abandoned browse) uses a **per-store shared secret**
  (`X-RecoverOps-Secret`), compared in constant time.
- The **Kapso lead webhook** (`/api/webhooks/kapso/[storeId]`) authenticates with
  a **per-store secret** (`?secret=…`, set in *Ajustes → Rotar credenciales →
  Secreto webhook de Kapso*), compared in constant time. Once a store sets its
  own secret, only that secret is accepted for it — the shared `CRON_SECRET` no
  longer authorizes writes to that store, so one tenant cannot inject leads into
  another. Stores that haven't set a secret yet keep the `CRON_SECRET` fallback
  for backward compatibility; **set a per-store secret before onboarding
  third-party store owners.**
- Cron is protected by `CRON_SECRET`; ingestion writes via the service role.
- RLS restricts every read to the caller's accessible stores.

## Región de las funciones

`vercel.json` fija `"regions": ["gru1"]` (São Paulo). El motivo es la base de
datos: el proyecto de Supabase está en `sa-east-1` (São Paulo) y las funciones
corrían en `iad1` (Virginia), que es el valor por defecto de Vercel — cada
consulta cruzaba el hemisferio, y el panel hace muchas por pantalla. El equipo
además opera desde Perú, más cerca de São Paulo.

Contrapartida: Shopify, Kapso y Meta quedan más lejos. Son llamadas menos
frecuentes y casi siempre en segundo plano (crons, webhooks), así que el saldo
debería ser positivo. Revertir es borrar la clave `regions`.

> **Cuidado al editar `vercel.json`:** su esquema NO admite claves desconocidas
> y **tampoco comentarios**. Una clave de más hace que Vercel rechace el fichero
> y el despliegue falle *antes* de compilar, sin logs de build — y bloquea
> también los despliegues siguientes de cualquier rama. `test/vercel-config.test.ts`
> lo comprueba en CI; documenta aquí los porqués, no dentro del JSON.

## Aliclik — crear guías desde el Master

Permite crear el pedido en Aliclik (contraentrega) desde `/dashboard/pedidos` en
vez de cargarlo a mano en su panel, y recibir sus cambios de estado.

**Alta.** Aliclik entrega el token tras un proceso de alta por correo (ver su
documentación). Es un Bearer token por integración.

**Configuración**, en Ajustes → «Aliclik · crear guías por API»:

1. Pega el token en «Rotar credenciales» → *Token de integración de Aliclik*.
2. «Probar conexión» — solo lectura, confirma token y host.
3. «Sincronizar catálogo» — trae EAN, stock y almacén, y auto-mapea los SKU de
   Shopify que coinciden exactamente. Los que no, se mapean a mano.
4. Genera el secreto de webhook y pega la URL resultante en «Webhook de
   notificaciones» del panel de Aliclik.
5. Pon el interruptor «Crear guías en Aliclik» en *Habilitado*.
6. En el entorno, `ALICLIK_WRITE_ENABLED=true`.

**Hacen falta las dos llaves (5 y 6)**: crear una guía es irreversible y con
ventanas de cancelación estrictas. Sin ambas, el panel cotiza pero no crea.

### Lo que hay que saber antes de encenderlo

- **Las coordenadas son el cuello de botella.** Aliclik exige `lat`/`lng` para
  cotizar y crear, y Shopify no las entrega. En la base de producción, **ninguno**
  de los pedidos pendientes sin guía tenía coordenada. El panel las pide pegando
  el enlace de Google Maps que manda la clienta. Un enlace acortado
  (`maps.app.goo.gl`) no sirve: hay que abrirlo y copiar la URL larga.
- **La cotización detecta direcciones mal ubicadas.** Muestra el distrito que
  Aliclik deduce del pin junto al nuestro; si no coinciden, el reparto irá donde
  apunta el pin. Cotizar es gratis y no escribe nada: conviene hacerlo en lote
  antes de encender la creación, para medir cuántos pedidos son creables.
- **Cancelar tiene una trampa.** `POST /order/cancel` responde 201 aunque NO
  cancele: si el pedido no está confirmado, Aliclik solo le añade una nota. El
  panel lo distingue y lo muestra en ámbar, nunca como éxito.
- **El webhook no viene firmado.** Aliclik no define HMAC ni cabecera de
  autenticación, así que el secreto de la URL es la única barrera. Además, el
  aviso se trata como disparador y no como dato: al recibirlo se relee el estado
  con `GET /integration/order`, cuyo `updatedAt` protege del desorden que la
  propia documentación advierte.
- **Dos identificadores por envío.** La API devuelve `ALC000…` y el Excel trae
  `AUR5X…` para el mismo paquete. La guía se crea con el `ALC…` provisional y
  adopta el `AUR5X…` cuando llega el reporte, sobre la misma fila. Por eso no
  aparecen guías duplicadas.
- **Un intento vivo por pedido.** Un doble clic, dos operadoras o un reintento
  chocan contra un índice único antes de llegar a Aliclik. Si una creación se va
  en timeout **no la reintentes**: el pedido pudo haberse creado y el cron de
  reconciliación lo vincula solo.

### Por qué las llamadas a Aliclik salen por Edge

**`api.aliclik-dev.com` no es alcanzable desde las funciones Node.** Cloudflare
desafía las peticiones que salen de IPs de centro de datos de AWS y responde 403
con su página "Just a moment"; la API de Aliclik nunca llega a verlas. Se
comprobó desde `iad1` (Virginia) y desde `gru1` (São Paulo): mismo 403.

Lo que sí funciona es salir por el runtime **Edge** de Vercel, que corre en otra
red. La misma petición, con el mismo token, responde 200. Por eso existe
`app/api/internal/aliclik-egress/route.ts` y por eso `env.aliclikEgress()`
devuelve `edge` **por defecto**: no es una preferencia, es la única vía que
llega.

- **"Probar conexión"** (Ajustes → Aliclik) prueba **las dos salidas** de un
  clic y reporta ambas. Sirve para saber si la directa vuelve a funcionar.
- `ALICLIK_EGRESS=direct` vuelve a la salida directa, para el día en que Aliclik
  ajuste su WAF y se quiera quitar el salto intermedio.

La ruta interna **no es un proxy abierto**: el host de destino sale de la
configuración y nunca de la petición, solo admite rutas `/integration/*`, y
exige el secreto interno (`CRON_SECRET`). Sin esa última cerradura estaríamos
ofreciendo a cualquiera un relé para saltarse su propio bloqueo.

Esto no evade nada: no se falsifica ninguna huella ni se resuelve ningún
desafío. Solo cambia desde qué red sale la petición, igual que elegir la región.

### Pendiente de confirmar con Aliclik

- URL de **producción** (la documentación solo publica el host de desarrollo) y
  si el token difiere entre entornos.
- Si `GET /integration/order` o el Excel exponen el código `AUR5X` de un pedido
  creado por API: hoy la reconciliación se apoya en teléfono + nº de pedido.
- Si `products[].price` es unitario o subtotal de línea.
- Límites de cuota, y si el webhook admite firma o IPs fijas.

### 22-09-2026 · «Recibir en oficina» (0188)

1. **Migración `0188_gf_return_to_office.sql`**, a mano, antes del código:
   `psql "$DATABASE_URL" -f db/migrations/0188_gf_return_to_office.sql`.
   Redefine el guard de ítems para admitir el retiro autorizado también en
   modo `exigir` y crea `gf_return_to_office`. Sin ella, «Recibir en oficina»
   responde que la función no existe.
2. Resolver `mom-v1.15`: el cron reconcilia el histórico solo.

### 22-09-2026 · Rechazo en puerta recibido en oficina (0189)

1. **Migración `0189_gf_return_rejected.sql`**, a mano, antes del código.
   Redefine `gf_return_to_office`: un rechazo queda devuelto y cancela la
   solicitud en vez de volver a «por asignar».
2. Resolver `mom-v1.16`: el cron reconcilia el histórico solo.

### 28-09-2026 · La pasarela Flow como cuenta de cobro (0198)

1. **Migración `0198_flow_collection_account.sql`**, a mano:
   `psql "$DATABASE_URL" -f db/migrations/0198_flow_collection_account.sql`.
   Permite una cuenta de cobro sin celular y da de alta «Aurela Kenku»
   (pasarela Flow) en todas las tiendas. Sin ella, las constancias de Flow
   siguen en «cuenta receptora no coincide».
2. El orden no importa: el código anterior descarta una cuenta sin celular como
   «mal cargada», y el nuevo sin la migración simplemente no la tiene.
3. La regla de la nota del Yape (el nombre de la clienta leído como receptor)
   no necesita migración: se recalcula al mirar, y los comprobantes ya
   cargados se destraban solos.

### 29-09-2026 · Sync automático del stock contra Swayp (0201)

1. **Migración `0201_swayp_inventory_sync_runs.sql`**, a mano y ANTES del
   código: `psql "$DATABASE_URL" -f db/migrations/0201_swayp_inventory_sync_runs.sql`.
   Crea el registro de corridas. Sin ella el sync escribe igual, pero la
   corrida no queda registrada y Stock Swayp no muestra cómo le fue.
2. **Variables en Vercel (Production)**, ninguna es secreta:
   - `SWAYP_INVENTORY_RUC` — RUC de la empresa en Swayp (header `user`).
   - `SWAYP_INVENTORY_COMPANY_ID` — id de la empresa en Swayp (`idCompany`).
   - `SWAYP_INVENTORY_ORG_ID` — la organización de Kapta dueña de ese stock.
   Ya creadas el 29-09-2026.
3. **La credencial es la de las guías** (`SWAYP_TOKEN`/`SWAYP_EMAIL`): el sync
   lee `GET {SWAYP_API_BASE}/v1/integrations/products`, que trae cada producto
   con su stock por bodega (confirmado el 29-09-2026). No hay credencial nueva
   que pedir ni guardar. `SWAYP_INVENTORY_RUC`/`SWAYP_INVENTORY_COMPANY_ID`
   sólo prellenan el respaldo con token del panel.
4. **Migración `0203_drop_swayp_inventory_sessions.sql`**, DESPUÉS de que salga
   el código que ya no las usa: borra `swayp_inventory_sessions` y
   `swayp_extension_keys` (0202), de un intento previo con la sesión del panel
   y una extensión de Chrome, retirado el mismo día. Estaban vacías.
5. El cron (`/api/cron/swayp-inventory`, a los :40 de cada hora) sincroniza
   sólo si pasaron ≥ 20 h desde el último sync bueno; si no, responde
   `al_dia`. Sin `SWAYP_TOKEN`/`SWAYP_EMAIL` o `SWAYP_INVENTORY_ORG_ID`
   responde `sin_credencial` con lo que falta.

### 29-09-2026 · Estado de las guías Swayp leído de su API

1. **Sin migración ni variables nuevas**: usa la credencial de las guías
   (`SWAYP_TOKEN`/`SWAYP_EMAIL`) y las columnas de 0080 (`swayp_state`,
   `swayp_synced_at`).
2. El cron `/api/cron/swayp-status` (a los :22 y :52) lee con
   `GET /v2/guias/{guia}` cada guía Swayp viva (`pendiente`/`en_ruta`), las
   nunca leídas primero, hasta 200 por pasada, y aplica el `estado` por la misma
   puerta que el webhook. Deja en el log una línea `[swayp-status]` con los
   conteos (leídas, cambiaron, desconocidos, errores y sus motivos), sin guías
   ni pedidos.
3. La primera pasada mueve el atraso de golpe (el 29-09 eran ~130 guías con
   estado viejo) y recalcula su Master; el resolver sube a `mom-v1.21`, así que
   el resto del Master se reconcilia en las horas siguientes como siempre.
4. Si Swayp responde 429 o la credencial falla, el barrido se detiene y lo dice
   (`detenido`); lo pendiente va en la pasada siguiente.

### 30-09-2026 · En Lima, lo que no se entrega se reprograma (0206, `mom-v1.23`)

1. **Migración `0206_gf_return_rejected_reprograms.sql`**, a mano, antes del
   código. Redefine `gf_return_to_office` (deshace la 0189): un «Rechazó el
   pedido» recibido en oficina vuelve a «por asignar» como los demás motivos,
   en vez de quedar devuelto y cancelar la solicitud. Solo cambia la función.
2. Resolver `mom-v1.23`: el cron reconcilia el histórico solo. Una guía de
   cualquier courier de Lima anulada después de salir abre la recuperación, y
   el rechazo del motorizado propio va a «Por reprogramar Lima».
3. El cierre de ruta y Liquidaciones ya no anulan el pedido por un rechazo:
   solo Shopify anula.

### 04-10-2026 · Validar pagos con el estado de cuenta de Yape (0224, MOM §16.2)

1. **Migración `0224_yape_statement.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0224_yape_statement.sql`. Crea
   `yape_statement_imports`, `yape_statement_movements` y
   `yape_statement_matches`. Sin ella el webhook falla al guardar el reporte y
   no valida nada.
2. **Variable en Vercel (Production)**: `YAPE_MOVEMENTS_WEBHOOK_SECRET`, un
   valor largo y aleatorio (`openssl rand -hex 24`). Es el mismo que va en la
   cabecera `x-yape-movements-secret` del escenario de Make. Sin ella el
   endpoint responde 401 a todo, que es lo seguro: lo que entra por ahí VALIDA
   pagos.
3. **Escenario de Make «Kapta · Estado de cuenta Yape (Outlook → Kapta)»**, el
   gemelo del de los rótulos de Olva: vigila el buzón Fkc@monono.pe con
   `from:notificaciones@yape.pe`, saca los adjuntos `.xlsx` y los manda por
   multipart a `/api/webhooks/yape-movements` (campos `messageId`, `subject`,
   `receivedAt`, `fileName`, `file`). Se crea **inactivo**: se enciende después
   de los pasos 1 y 2, o Make recibe 404/401 y lo acaba pausando.
4. **Primera prueba en simulacro**, con el reporte que haya a mano:
   `curl -F messageId=prueba -F fileName=reporte.xlsx -F file=@YAPE_REPORTE_MOVIMIENTOS_04102026.xlsx -H "x-yape-movements-secret: $SECRETO" "https://kapso-sales-dashboard.vercel.app/api/webhooks/yape-movements?simulacro=1"`.
   Responde qué validaría (`validados`) y por qué omitió el resto (`omitidos`)
   sin escribir nada. El simulacro no relee las horas de los cobros de courier,
   así que esos salen como `sin_hora` hasta la primera corrida real.
5. **La primera corrida real** relee la constancia de los cobros de courier
   pendientes sin hora (unos 40 el 04-10: una llamada de visión por cada uno,
   con la clave de la tienda) antes de cruzar. Lo que no quepa en el tiempo
   entra en el siguiente reporte.
6. **Qué mirar después**: `select * from yape_statement_imports order by
   created_at desc limit 5;` — `validated` y `report` (validados, omitidos por
   motivo, errores). Cada pago validado así tiene un evento `payment` con
   fuente `estado_yape` y el movimiento en `payload`.

### 05-10-2026 · Alerta urgente de comprobante repetido (0226)

1. **Migración `0226_repeated_voucher_alert.sql`**, a mano, antes del código:
   amplía `collection_alerts.kind` con `comprobante_repetido`, añade
   `dedupe_key` (una abierta por comprobante) y `stores.urgent_telegram_chat_id`.
   Sin ella, levantar la alerta falla (en silencio: el cobro igual queda
   bloqueado).
2. **Permiso por persona** «Alerta de comprobante repetido» desde Equipo a
   quienes deben verla en Kapta.
3. **Grupo de Telegram** con esas personas y el bot de la tienda; su chat id en
   Ajustes → Telegram → Alertas urgentes («Buscar grupos» lo encuentra).

### 10-10-2026 · App de Shopify para tiendas cliente, primera parte (0249, MOM §29.15.9)

Segunda app de Shopify, pública y oculta, para las tiendas de organizaciones
cliente de Grupo GF. Aurela y Kenku siguen con la app actual (§5); nada de lo
suyo cambia.

1. **Migración `0249_shopify_client_app.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0249_shopify_client_app.sql`.
   Añade `stores.shopify_app` (`interna` por defecto, así que las tiendas de hoy
   quedan como están) y `stores.shopify_uninstalled_at`, y crea
   `shopify_pending_installs` y `shopify_privacy_requests`. Sin ella, la
   desinstalación de una tienda falla al escribir la fecha y la búsqueda de
   tiendas conectadas de la app nueva responde error.
   **Ya aplicada en producción el 12-10-2026**, en dos pasos del historial de
   Supabase: `0245_shopify_client_app` y `0245_shopify_client_app_revoke_defaults`
   (el `revoke` a `anon` y `authenticated` se añadió después; el fichero ya lo
   trae completo). Allí quedó con el nombre `0245_…`: el fichero pasó a ser la
   `0249` porque la `0245` a la `0248` ya estaban tomadas en la integración. Es
   la misma migración; no se vuelve a correr.
2. **La app «Kapta» en el Dev Dashboard** (organización Grupo GF SAC), distinta
   de «kapso-sales-dashboard-aurelape». **Creada el 12-10-2026**; la versión
   `kapta-3` es la que tiene todo. Su configuración completa:

   ```toml
   client_id = "…"            # el de la app; no va al repositorio
   name = "Kapta"
   application_url = "https://kapso-sales-dashboard.vercel.app/api/shopify/clientes/entrada"
   embedded = false           # Kapta abre en su pestaña; incrustada no hay login ni OAuth

   [build]
   automatically_update_urls_on_dev = false

   [webhooks]
   api_version = "2026-10"

     [[webhooks.subscriptions]]
     compliance_topics = [ "customers/data_request", "customers/redact", "shop/redact" ]
     uri = "https://kapso-sales-dashboard.vercel.app/api/shopify/clientes/cumplimiento"

   [access_scopes]
   # = SHOPIFY_CLIENT_APP_SCOPES: los de la app interna más write_orders
   scopes = "read_customers,write_draft_orders,read_draft_orders,read_orders,write_orders,read_products"
   optional_scopes = [ ]
   use_legacy_install_flow = false   # instalación gestionada por Shopify

   [auth]
   redirect_urls = [
     "https://kapso-sales-dashboard.vercel.app/api/shopify/clientes/callback"
   ]
   ```

   - **Los webhooks de privacidad no se pueden poner desde el formulario** del
     Dev Dashboard (ni al crear ni en «Crear versión»). Se suben con la CLI:
     `npm init @shopify/app@latest` → «Build an extension-only app» → org
     Grupo GF SAC → «No, connect it to an existing app» → Kapta. Eso deja una
     carpeta con `shopify.app.toml`; se deja igual al bloque de arriba y se
     corre `shopify app deploy`, revisando el resumen antes de confirmar.
   - **La plantilla trae ejemplos que NO deben subirse:** bloques
     `[metaobjects.app.faq…]`, `[product.metafields.app.faq…]`, `[sidekick]` y
     `[access.admin]` en el toml, y las extensiones `extensions/app-home` y
     `extensions/app-tools`. Se borran antes del `deploy` («Extensions: None»
     en el resumen).
   - **Nunca `shopify app dev`** con esta app: cambia las URLs por un túnel
     temporal.
   - **Alcances:** cada uno tiene que poder justificarse en la revisión.
     `write_orders` sirve para corregir la dirección de un pedido ya creado y
     etiquetarlo. Si se cambian, cambiar también `SHOPIFY_CLIENT_APP_SCOPES`.
   - **Distribución**: pública, visibilidad **oculta**. Es definitivo. **No**
     enviar a revisión todavía: falta la segunda parte (anonimizar y entregar
     datos, registro de accesos).
   - **Datos protegidos de clientes** (nombre, teléfono y dirección del
     comprador): se piden aparte, con la justificación «entrega contraentrega».
3. **Variables en Vercel** (Production), copiadas directo del Dev Dashboard,
   nunca por chat ni al repositorio:
   - `SHOPIFY_CLIENT_APP_API_KEY` = Client ID de la app nueva.
   - `SHOPIFY_CLIENT_APP_API_SECRET` = Client secret de la app nueva.
   Sin ellas, la entrada y el callback responden «app no configurada» y los
   avisos de privacidad reciben 401.
4. **Prueba con una tienda de desarrollo** (no con Aurela ni Kenku: esas están
   con la app interna y la app nueva las rechaza a propósito):
   - instalar la app desde el enlace de instalación del Dev Dashboard;
   - Shopify pide autorizar y vuelve a Kapta, que cae en
     `/dashboard/conectar-shopify` con el dominio de la tienda (sin sesión
     abierta, pasa antes por el login y el panel lo devuelve ahí);
   - elegir la organización y «Conectar tienda»: la tienda queda creada, con
     webhooks de pedidos y `app/uninstalled`, y empieza la sincronización;
   - abrir la app otra vez desde el admin de Shopify: entra directo al
     dashboard de esa tienda;
   - desinstalar: la tienda pasa a `disabled`, sin token y con
     `shopify_uninstalled_at`.
5. **Qué mirar después**:
   `select topic, shop_domain, status, received_at from shopify_privacy_requests order by received_at desc limit 20;`
   — cada aviso de privacidad queda `pendiente` hasta la segunda parte. Shopify
   da 30 días para cumplirlos.
6. **Webhook de una tienda cliente** que diga `app/uninstalled` en
   `webhook_events` con la tienda aún activa: el webhook llegó pero no se
   desactivó; revisar la fila de `stores`.

### 11-10-2026 · Recordatorio de recojo, día 3 y día 7 en la agencia (0242, MOM §12)

1. **Migración `0242_pickup_reminder.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0242_pickup_reminder.sql`. Amplía el
   `check` de `shalom_transit_notifications.kind` con `recordatorio_d3` y
   `recordatorio_d7`, añade `shalom_transit_notifications.header_image_url` y
   en `stores` los interruptores (apagados), plantillas, orden de variables e
   imagen de respaldo del recordatorio. Sin ella, los crons de Shalom y Olva
   siguen funcionando y reportan el error en `errors`; no se encola nada.
2. **Las plantillas en Meta**, en la WABA del número de los avisos:
   `guias_shalom_recordatorio` y `guias_olva_recordatorio`, idioma `es`,
   **cabecera de IMAGEN**, cuerpo con cinco variables en este orden: nombre,
   agencia, guía, saldo, fecha límite; y los tres botones de respuesta rápida
   de siempre («Pagar con Yape», «Transferencia / Depósito», «Link de pago»).
3. **Con la plantilla aprobada**, Ajustes → Avisos de guía Shalom →
   «Recordatorio de recojo»: comprobar nombre y orden
   (`nombre,agencia,guia,saldo,vence`), poner una **imagen de respaldo** (JPG o
   PNG por https) para los pedidos sin foto de catálogo, y encender. Lo mismo
   en Avisos de guía Olva cuando su plantilla esté aprobada.
4. **`NEXT_PUBLIC_SITE_URL` tiene que ser la URL pública real**: de ahí sale
   la foto del producto (`/api/wa-image/...`) que Meta baja al enviar.

**Qué mirar después.** El informe de `/api/cron/shalom-reconcile` (y de
`olva-reconcile`) trae `recordatorios: { tiendas, guias, encolados, porTope,
motivos }`. El primer encendido en Kenku tiene ~140 guías por recordar (93
ya en el día 7 o más; medido el 11-10-2026): entran de a 10 por tienda
(`porTope` cuenta las que esperan) y salen con el tope diario de siempre, así
que la tanda tarda uno o dos días. Cada envío queda en
la línea de tiempo («Recordatorio de recojo (día 3)…») y la foto que viajó en
`shalom_transit_notifications.header_image_url`.

### 12-10-2026 · Horas de la semana por asesora (0245)

1. **Migración `0245_advisor_schedules.sql`**, a mano y antes del código:
   `psql "$DATABASE_URL" -f db/migrations/0245_advisor_schedules.sql`. Crea
   `advisor_schedules` (meta de horas por semana, días y horario de cada
   persona; solo el servidor la lee y la escribe). Sin ella, Productividad
   carga igual y usa la meta por defecto (48 h, lunes a sábado, sin horario),
   pero Equipo › Horarios no puede guardar y lo dice. **Ya aplicada en
   producción** el 12-10-2026, pegando el SQL en el editor de Supabase.
2. **Cargar el horario de cada asesora** en Equipo › Horarios (owner o admin):
   meta de la semana, días que trabaja y, si tiene, su horario de entrada y
   salida. Con horario, Productividad marca la primera actividad tarde y la
   última antes de la salida (10 minutos de gracia).

### 12-10-2026 · Agente de voz para leads, piloto Biru (0247, MOM §33)

1. **Migración `0247_voice_lead_calls.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0247_voice_lead_calls.sql`. Agrega a
   `voice_calls` a qué llama cada fila (`purpose`: `order` por defecto, o
   `lead`), `lead_id` y `lead_context`; `order_id` queda nulo solo en las de
   lead; los resultados se validan por carril. Además `leads.contact_opt_out_at`,
   los ajustes `stores.voice_lead_*` (apagados) y el trigger
   `swayp_auto_voice_interlock` solo para llamadas con pedido. **El orden
   importa también para Reproprovincia**: el código nuevo filtra sus llamadas
   por `purpose` (atadura de las tools, tope diario, «Gestión por persona»,
   «Llamando ahora»), y sin la columna esas lecturas fallan y el agente de
   pedidos deja de llamar. **Ya aplicada en producción** el 12-10-2026,
   pegando el SQL en el editor de Supabase (las 1.068 llamadas que había
   quedaron `purpose = 'order'`).
2. **Secretos en Vercel (Production)**. Se generan en tu máquina
   (`openssl rand -hex 24`) y se pegan directo en Vercel y en ElevenLabs:
   **nunca en un chat**, ni en un ticket.
   - `VOICE_LEADS_TOOLS_SECRET`: firma el inicio de conversación y las dos
     tools del agente de leads. **Distinto** de `VOICE_TOOLS_SECRET` y de
     `VOICE_TOOLS_SECRET_ELEVENLABS`: si es igual a uno de ellos, Kapta lo trata
     como vacío y rechaza todo (un secreto compartido abriría las tools de un
     agente al otro).
   - `ELEVENLABS_WEBHOOK_SECRET`: el secreto HMAC que ElevenLabs genera al crear
     el webhook «post-call». Sin él, `/api/voice/elevenlabs/post-call` responde
     401 y no se guardan transcripciones; el resto funciona igual.
3. **El agente en ElevenLabs**: **ya creado** el 12-10-2026 («Agente de leads
   · Kenku Biru (piloto)»), con guion, primer mensaje, las tools
   `consultar_cobertura` y `registrar_resultado_lead`, el webhook de inicio
   (`/api/voice/leads/inicio`) y los ajustes de `docs/voz-leads-agente.md`.
   Se presenta como Nicol. `VOICE_LEADS_TOOLS_SECRET` ya está en Vercel y, como
   secreto del workspace `kapta_voice_leads`, en la cabecera `x-voice-secret`
   de las dos tools y del inicio (12-10-2026). Falta, si se quiere, el
   post-call. **Guion con `{{aviso}}`** (13-10-2026): va en la rama
   `sin-ficha-por-regla` del agente y se une a la principal **después** del
   deploy que manda la variable `aviso` desde `/api/voice/leads/inicio`
   (`docs/voz-leads-agente.md` §3). **Hecho el 13-10-2026**, con el deploy de
   #946 ya en producción.
4. **El número**, después del agente: un número propio del agente de leads
   importado en ElevenLabs por SIP trunk, aceptando solo las direcciones de
   Telnyx (`192.76.120.0/24`, `64.16.250.0/24`), y asignado al agente de leads.
   **Hecho el 12-10-2026**: el +1 645 654 0729, comprado en Telnyx, importado
   como «Nicol Leads Telnyx» (solo entrada, cifrado de medios «Allowed», sin
   usuario ni contraseña), igual que el número de Reproprovincia. Recién
   entonces, en Vercel, y redeploy:
   - `TELNYX_LEADS_SIP_URI`: la puerta SIP de ese número, con el formato de
     `TELNYX_ELEVENLABS_SIP_URI`
     (`sip:+16456540729@sip.rtc.elevenlabs.io:5061;transport=tls`). **Puesta
     el 12-10-2026.** Sin ella no se llama a ningún lead: el aviso de Telnyx
     corta el tramo, nunca lo manda al agente de Reproprovincia.
   - `TELNYX_LEADS_FROM_NUMBER` (opcional): el número que ve el lead. Vacío =
     el mismo `TELNYX_FROM_NUMBER` de Reproprovincia, que es como sale el
     piloto mientras llega el número peruano (decisión del owner, 12-10-2026).
     El +1 645 de la puerta no va aquí: el lead nunca lo ve.
   - **Ya en producción**: la variable se puso a las 16:51 y los deploys de
     main de las 17:00 y las 17:08 (12-10-2026) ya la leen. Si Ajustes todavía
     dice «Falta preparar la línea del agente», redeploy.
5. **El barrido** `/api/cron/voice-leads` ya está en `vercel.json` (cada cinco
   minutos, desfasado dos del de Reproprovincia). Solo corre en producción y
   sin tiendas con el agente encendido no hace nada. La cola se mira sin llamar
   ni escribir con
   `GET /api/cron/voice-leads?dry=1&storeId=<uuid>` y
   `Authorization: Bearer <CRON_SECRET>`: la mira como si el agente estuviera
   encendido y devuelve cuántos entran y cuántos quedan fuera por cada motivo.
6. **Encendido por tienda** (Ajustes → «Agente de voz · Leads (piloto)»),
   con la puerta del paso 4 ya en producción, en este orden: campaña, producto
   y oferta; «Probar en mi teléfono» desde el drawer de un lead; el porcentaje de control (queda fijo en el primer
   sorteo); y recién entonces «Agente de leads» y «Llamadas automáticas». Los
   pasos completos y la campaña de Biru están en `docs/voz-leads-agente.md`.

**Marcha atrás.** Apagar «Llamadas automáticas» (o «Agente de leads») detiene
el barrido. El sorteo del grupo de control queda guardado y nada se borra.

**Qué mirar después.** Cada pasada escribe una línea `[voice-leads] {…}` en los
logs de Vercel, sin nombres ni teléfonos: qué hizo cada tienda (`llamada`,
`cola_vacia`, `fuera_de_horario`, `tope_diario`, `agente_ocupado`,
`sin_configurar`, `manual`, `apagado`, `error`), el tamaño de la cola, las exclusiones por motivo, los
brazos sorteados y los «Atender ahora» repuestos. El tablero del piloto está en
la misma sección de Ajustes.

### 12-10-2026 · Distritos sin el «de» (0246) y «Sacar con salida nueva» (0248, `mom-v1.26`)

1. **Migración `0246_district_aliases_sin_de.sql`**, a mano, antes o después
   del código: `psql "$DATABASE_URL" -f db/migrations/0246_district_aliases_sin_de.sql`.
   Solo redefine `lima_district_aliases()` («San Juan Lurigancho», «Pachamamac»,
   «Cercado delima»…). La cola de Grupo GF usa los alias de TypeScript y se
   desbloquea con el despliegue; la base los usa en la cobertura y en el pago
   del motorizado en vivo. **Ya aplicada en producción** el 12-10-2026.
2. **Migración `0248_gf_replace_output.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0248_gf_replace_output.sql`. Crea
   `gf_output_replaced` y `gf_replace_output`, redefine `gf_return_to_office`
   (la 0206 más la rama «a stock») y `gf_carry_over` (la 0234 sin la caja
   reemplazada —por su evento— y con los candados del lote primero), y crea
   los triggers
   `delivery_stops_guard_replaced` y `dispatch_items_guard_replaced_route`. Sin
   ella, «Sacar con salida nueva» falla y deshace la salida nueva que había
   creado: no deja salidas huérfanas. **Ya aplicada en producción** el
   12-10-2026, antes del código. En el historial de Supabase figura dos veces:
   `0247_gf_replace_output` y, al renumerarla tras llegar a `main` la
   `0247_voice_lead_calls`, `0248_gf_replace_output` (la misma, idempotente;
   solo cambia el número en los comentarios); sin efecto sobre el código anterior (en
   producción no había ninguna salida propia en `retorno` ni devuelta dentro
   de una caja).
3. **Después del despliegue**, el cron recalcula el Master por la versión
   `mom-v1.26`. Con la foto del 12-10-2026 no hay ninguna salida reemplazada
   (`output_replaced`); cambian pocos pedidos: los que tienen una parada del
   cuaderno anterior a la salida a la que se atribuía.

### 12-10-2026 · Repro Lima y fecha que pidió el cliente (0251)

Se escribió como `0249` y pasó a `0251` al traer main: la `0249` es la app de
Shopify para tiendas cliente y la `0250`, los roles que se acumulan.

1. **Migración `0251_lima_repro.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0251_lima_repro.sql`. Agrega
   `delivery_stops.requested_date` con el CHECK
   `delivery_stops_requested_date_ck` (la fecha solo existe en un «No
   entregado · Reprogramado»), crea `lima_repro_cases` y `lima_repro_calls`
   (lectura por tienda, escritura solo del servidor, llamadas append-only) y
   las RPC `lima_repro_claim` y `lima_repro_record`. **El orden importa**: el
   código nuevo lee `requested_date` en `STOP_COLUMNS`
   (lib/routes-access.ts). Sin la columna, `getRouteDetail` devuelve la ruta
   **vacía y sin ningún error** (`stopRows ?? []`): /reparto, Coordinación,
   «Reparto y liquidación» de Despacho del día y Rutas muestran rutas sin
   paradas, y todo reporte de parada falla. Repro Lima tampoco puede tomar un
   caso. `lima_repro_claim` lleva `p_reopen` (el segundo clic de «Volver a
   atender», MOM §9.5) y el código lo manda siempre. La migración no lleva
   ningún `drop`: con uno, `apply_migration` de Supabase se queda esperando
   hasta cortarse a los 60 s sin aplicar nada (pasó con la 0248 y con el
   primer intento de esta). Los triggers son `create or replace` y las
   políticas se crean si faltan; el archivo es idempotente. Una base de prueba
   que tuviera la firma de seis parámetros (sin `p_reopen`) la borra a mano
   antes de correrlo.
   **Ya aplicada en producción el 13-10-2026** (historial
   `20261013024826 0251_lima_repro`, con `set local lock_timeout = '15s'`
   delante). Los cuerpos de `lima_repro_claim` y `lima_repro_record` son los
   del archivo (md5 igual), el CHECK quedó validado sobre las 5664 paradas y
   el código anterior sigue funcionando: no escribe `requested_date`.
2. Sin subir versión ni recálculo: el resolver no lee nada de esto
   (`MOM_RESOLUTION_VERSION` sigue en `mom-v1.26`). Los casos nacen solos al
   primer gesto en Repro Lima: no hay backfill.
3. **Qué mirar después**:
   - el reporte del motorizado ya no programa. Ningún `dispatch_programmed`
     nuevo con el motivo del reporte:
     `select count(*) from order_events where kind = 'dispatch_programmed' and payload->>'reason' like 'Reprogramado por el cliente (reporte%' and occurred_at > '<hora del despliegue>';`
     tiene que dar 0. Los programas que ya creó #908 se respetan: salen en
     «Por decidir» como «Fecha del motorizado sin confirmar»;
   - Por decidir + Llamar después + Programados + Cerrados ≈ el mosaico «Por
     reprogramar Lima» del Master;
   - el primer programa con motivo «Repro Lima:» aparece en «Programados» de
     Despacho del día.
4. **Marcha atrás**: PRIMERO
   `alter table public.delivery_stops drop constraint if exists delivery_stops_requested_date_ck;`
   y DESPUÉS revertir el código. El `writeStopReport` anterior no conoce
   `requested_date`: al pasar una parada con fecha de «Reprogramado» a
   «Entregado» o a otro motivo violaría el CHECK y el reporte fallaría. Las
   tablas, las RPC y la columna no molestan al código anterior y se quedan.

### 13-10-2026 · Repro Lima, entrega 1c: «Reintentos por salir» en Almacén

Entrega 1c: sin migración. La última sigue siendo la 0251; no hay variables de
entorno ni RPC nuevas, y `MOM_RESOLUTION_VERSION` sigue en `mom-v1.26`. El
apartado solo lee (MOM §9.5): no programa, no cierra casos ni escribe eventos.
La página no lo lee al pintar en el servidor: la estación lo pide después de
cargar, y mientras llega la tarjeta se ve en esqueleto.

1. **Qué mirar después**, solo lectura: sin casos de Repro Lima, los programas
   de pedidos de la etapa con fecha de mañana o anterior son las filas de la
   lista. El 13-10-2026 eran 6, todas en la zona «Hoy» y vencidas, con la
   chapa roja «Vencido · era para el …»:
   `select count(*) from gf_dispatch_programs p join order_master m on m.order_id = p.order_id where m.macro_stage = 'en_curso' and m.macro_substage = 'por_reprogramar_lima' and p.scheduled_for <= '<mañana>';`
2. **Antes del primer día** (plan del 11-10-2026): contar las cajas reales del
   estante y rotular las bandejas fijas, una por día de recepción y una «sin
   fecha / más de 7 días».
3. **Despacho GF** limpia los programas viejos con «Quitar la fecha»: el
   13-10-2026, 13 de 14 estaban vencidos y 6 estaban en pedidos fuera de la
   etapa.

### 14-10-2026 · Repro Lima «Todos» (0256)

Una quinta tarjeta en Repro Lima, «Todos · por entregar»: los pedidos de Lima
sin estado final por etapa y subetapa del Master (MOM §9.5). Solo lee: no
escribe, no abre casos ni toma el candado. Sin variables de entorno nuevas.

1. **Migración `0256_lima_open_counts.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0256_lima_open_counts.sql`. Crea una
   sola función, `order_master_lima_open_counts(uuid[], date)`: los pedidos de
   `order_master` con `coverage = 'lima'` y sin «Finalizado», agrupados por
   tienda, macroetapa y subetapa, con cuántos llevan más de 7 y de 30 días de
   Lima desde `macro_since`. `security invoker` y solo para `service_role`
   (revocada a `public`, `anon` y `authenticated`). Sin índice nuevo (usa
   `order_master_store_coverage_idx`, unos 18 ms sobre ~8,3k filas) y sin
   ningún `drop` ni `begin`/`commit`: es `create or replace` y se puede
   repetir. Se aplica también con `apply_migration` de Supabase.
   **Ya aplicada en producción el 14-10-2026** (historial
   `20261014131234 0256_lima_open_counts`). Comprobado ese día: 8.358 pedidos (1.968 por
   entregar y 6.390 por cerrar), y `anon` y `authenticated` no la pueden
   ejecutar.
2. **Comprobar en producción**, solo lectura:
   - `select sum(total) from order_master_lima_open_counts(array(select id from stores)::uuid[], (now() at time zone 'America/Lima')::date);`
     da unos 8,3k (el 14-10-2026: 1.940 por entregar y 6.393 por cerrar);
   - `select has_function_privilege('authenticated', 'public.order_master_lima_open_counts(uuid[], date)', 'execute');`
     tiene que dar `false` (y lo mismo con `anon`).
3. Sin backfill, sin cambio del resolver y sin subir versión:
   `MOM_RESOLUTION_VERSION` sigue en `mom-v1.26`.
4. **Si el código sale antes que la migración**, la tarjeta «Todos» no
   aparece y el resto de Repro Lima sigue igual. En los logs de Vercel se ve
   `repro-lima: conteo de Todos` con el código del error (`PGRST202`: falta la
   función). Aplicar la migración y la tarjeta aparece en la siguiente carga.
5. **Antes de subir**: `npm test`, `npm run typecheck`,
   `bash scripts/verify-db.sh` (clúster desechable) y `next build`. A mano a
   360, 768 y 1280 px: en el teléfono las cuatro listas en 2×2 y «Todos» en
   una fila entera debajo; desde 1024 px, la quinta columna; nada se desplaza
   de lado; y «Atrás» desde el Master vuelve a «Todos» (`?vista=todos`).

**Marcha atrás.** Revertir el código basta. La función no molesta al código
anterior y se queda.

### 14-10-2026 · Comprobantes SimpleFact por RUC (MOM §35) — needs migrations 0257, 0260, 0261 and 0262

Kapta emite, en la cuenta de SimpleFact de la empresa que recibió el dinero, la
boleta de un pedido ya cobrado: un RUC por cuenta de cobro (MOM §35). **Sale
apagado**: la 0257 da de alta GRUPO GF S.A.C. (RUC 20556792829, subdominio
`grupogf`) en «Apagado» y sin token, y mientras todos los RUC estén apagados el
barrido no lee pedidos ni llama a SimpleFact. **Sin variables de entorno
nuevas**: el token se cifra con la misma `ENCRYPTION_KEY` de los tokens de
tienda y el cron usa `CRON_SECRET`. Lo que solo pasa en producción —el barrido
que emite y «Emitir esta boleta»— lo decide `VERCEL_ENV`, que pone Vercel. Sin
cambio del resolver: `MOM_RESOLUTION_VERSION` sigue en `mom-v1.26`.

**15-10-2026 · el modo «Manual» (0261).** Decisión del owner: un paso a mano
entre la simulación y lo automático. En «Manual» el barrido solo simula, y quien
tiene «Boletas y facturas» emite pedido por pedido con «Emitir esta boleta» en
el panel «Comprobante» del drawer, con los mismos candados que el barrido en
Real (MOM §35.7). El encendido pasa a ser Simulación → Manual (las primeras
boletas reales, una a una, revisadas en SimpleFact) → Real (pasos 7, 9 y 10).
**Producción al 15-10-2026**: la 0257 y la 0260 aplicadas, GRUPO GF S.A.C. en
«Simulación» con el token probado y ningún comprobante. La 0261 y la 0262 son
nuevas y van en los pasos 3 y 4, en ese orden y antes del código.

**15-10-2026 · la revisión de «Emitir esta boleta» (0262).** Una boleta enviada
no se borra, así que se cerró lo que podía mandar una que nadie pidió:
- el turno vuelve a revisar, en la base, que la empresa recibió el pago: que
  lo validado cubre el total, o que el prepago web lo es de verdad, y que los
  pagos del comprobante siguen validados (`sin_pago_completo`,
  `prepago_con_comprobantes`), con los pagos del pedido bloqueados mientras
  dura (0262, paso 4; MOM §35.3 y §35.4);
- lo que se envía es lo que la persona confirmó: `emitInvoiceNow` compara el
  RUC y el total confirmados con su propia lectura, la misma con que arma la
  boleta (`pedido_cambio`, MOM §35.7);
- solo producción emite: en una vista previa —que comparte la base y la llave
  de cifrado— no hay botón, ni en el panel ni en Ajustes, y la acción lo
  rechaza antes de leer nada (MOM §35.7);
- un `en_duda` se libera recién 30 minutos después de quedar en duda; registrar
  su serie sigue siendo inmediato (MOM §35.4);
- en Ajustes, lo que contestó «Emitir» se queda a la vista después del
  refresco de la página (MOM §35.7).

1. **Migración `0257_invoices.sql`.** **Ya aplicada en producción el
   14-10-2026**: no se vuelve a pegar ni se edita. Lo que cambió después —los
   arreglos de la revisión adversaria— va en la 0260 (paso 2): producción no
   vuelve a correr la 0257, y lo que se le escribiera nunca le llegaría. En una
   base nueva se aplica a mano y ANTES del código: pegar el archivo en el
   editor SQL de Supabase (o
   `psql "$DATABASE_URL" -f db/migrations/0257_invoices.sql`). Crea
   `invoice_issuers`, `store_collection_accounts.invoice_issuer_id` (con el
   trigger que rechaza un RUC de otra organización), `order_invoices` (con el
   índice de un solo comprobante real vivo por pedido y el trigger que no deja
   editar ni borrar lo emitido), `invoice_order_checks`, la función
   `invoice_claim` (el turno), y siembra GRUPO GF S.A.C. Las tres tablas quedan
   sin policies y revocadas a `anon` y `authenticated`, y el turno solo lo
   ejecuta `service_role`: solo lo usa el servidor.
   Es idempotente, y la semilla no pisa una asignación que el owner ya haya
   cambiado. El `alter table` y los `drop trigger` sobre
   `store_collection_accounts` toman un candado breve de esa tabla: si se queda
   esperando, cortar y repetir con `set lock_timeout = '15s';` delante.
   **Comprobar**, solo lectura:
   - `select ruc, legal_name, simplefact_subdomain, mode, token_enc is null as sin_token, emit_from, daily_limit from invoice_issuers;`
     — recién aplicada, una fila por organización que cobra en la cuenta
     ···309: `20556792829`, `grupogf`, `apagado`, `sin_token = true`, sin
     «Emitir desde» y tope 40;
   - `select s.name, a.label, a.phone_last_digits, i.ruc from store_collection_accounts a join stores s on s.id = a.store_id left join invoice_issuers i on i.id = a.invoice_issuer_id order by s.name, a.label;`
     — en cada tienda de esa organización, **dos** cuentas con `20556792829`:
     «Grupo GF S.A.C.» ···309 y «Aurela Kenku» (la pasarela Flow, sin
     celular). Las cuentas personales de los dueños, con `ruc` nulo;
   - `select has_table_privilege('authenticated', 'public.invoice_issuers', 'select');`
     tiene que dar `false` (y lo mismo con `anon`, `order_invoices` e
     `invoice_order_checks`);
   - `select has_function_privilege('authenticated', 'public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb)', 'execute');`
     tiene que dar `false` (y lo mismo con `anon`). Esa firma de nueve
     argumentos existe hasta la 0261, que la borra: después se comprueba la de
     once (paso 3).
2. **Migración `0260_invoices_hardening.sql`**, a mano, sobre la 0257 y ANTES
   de que el código con `invoice_candidates` llegue a `main`. **Ya aplicada en
   producción**: no se vuelve a pegar ni se edita. En una base nueva: pegar el
   archivo en el editor SQL de Supabase (o
   `psql "$DATABASE_URL" -f db/migrations/0260_invoices_hardening.sql`). Son los
   arreglos de la revisión adversaria (MOM §35.3, §35.4 y §35.6), que se habían
   escrito dentro de la 0257 cuando esta ya había corrido en producción.
   Escribe las funciones `invoice_claim` (el turno) e `invoice_candidates` (qué
   pedidos mira el barrido), y las de los triggers `invoice_issuers_touch` y
   `order_invoices_guard`:
   - `invoice_claim`: el turno vuelve a sacar de los pagos de la base cuándo
     quedó pagado el pedido, y no da el turno con un pago vivo sin validar
     (`pagos_en_revision`) ni con una fecha anterior a «Emitir desde»
     (`antes_de_inicio`);
   - `invoice_candidates`, nueva: los pedidos que el barrido revisa en cada
     pasada; solo la ejecuta `service_role`;
   - `invoice_issuers_touch`: un token, un subdominio o un RUC nuevo borra
     también el motivo de la prueba anterior (`check_error`);
   - `order_invoices_guard`: borrar la cuenta de una persona deja en blanco
     quién registró, pidió el reintento o resolvió, y solo dentro de esa
     cascada.

   Solo `create or replace function` y sus permisos: no toca datos (el RUC en
   simulación, sus cuentas y los comprobantes quedan como están), no recrea
   triggers (siguen llamando a las mismas funciones) y no toma candados de
   tablas. Es idempotente. Se puede aplicar ya, con el código que hoy está en
   producción: ese código pide el mismo turno, con los mismos parámetros, y ya
   conoce `pagos_en_revision` y `antes_de_inicio`; `invoice_candidates` no la
   llama. **Si el código llega antes, el barrido dice `sin_migracion` y no
   simula ni emite nada hasta aplicarla**: cada pasada responde 200 con
   `"skipped":"sin_migracion"`, sin errores, y el panel «Comprobante» y Ajustes
   se ven como siempre. Aplicada, la pasada siguiente sigue sola.
   **Comprobar** (en una base nueva, recién aplicada), solo lectura:
   - `select to_regprocedure('public.invoice_candidates(uuid, text, timestamptz, integer, text[], uuid)') is not null;`
     tiene que dar `true`;
   - `select pg_get_functiondef('public.order_invoices_guard()'::regprocedure) like '%pg_trigger_depth()%';`
     tiene que dar `true` (y lo mismo con
     `pg_get_functiondef('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb)'::regprocedure) like '%pagos_en_revision%'`
     y con
     `pg_get_functiondef('public.invoice_issuers_touch()'::regprocedure) like '%check_error := null%'`).
     La del turno, con la firma de nueve argumentos, sirve solo antes de la
     0261: después esa firma no existe y la consulta falla («does not exist»);
     se comprueba la de once, que también trae `pagos_en_revision` (paso 3);
   - `select has_function_privilege('authenticated', 'public.invoice_candidates(uuid, text, timestamptz, integer, text[], uuid)', 'execute');`
     tiene que dar `false` (y lo mismo con `anon`);
   - `select ruc, mode, emit_from, checked_ruc, check_error from invoice_issuers;`
     y `select count(*) from order_invoices;` dicen lo mismo que antes de
     aplicarla.
3. **Migración `0261_invoices_manual.sql`**, a mano, sobre la 0260 y ANTES de
   que el código con «Manual» (el que pide el turno con `p_mode` y
   `p_created_by`) llegue a `main`: pegar el archivo en el editor SQL de
   Supabase, que la corre entera en una transacción (con `psql`, siempre con
   `-1`: `psql -1 "$DATABASE_URL" -f db/migrations/0261_invoices_manual.sql`;
   sin `-1` cada sentencia va sola y hay un instante sin `invoice_claim` entre
   el `drop` de la firma vieja y el `create` de la nueva).
   Trae el modo «Manual» (MOM §35.8):
   - `invoice_issuers_mode_check` (ahora con nombre) admite `manual`, y
     `invoice_issuers_real_ready` le exige a Manual lo mismo que a Real: token,
     «Emitir desde» y una prueba de conexión que leyó el mismo RUC;
   - `invoice_issuers_touch`: un token, un subdominio o un RUC nuevo, o una
     prueba repetida que no confirma el RUC, baja Manual a Simulación, como
     baja Real;
   - `invoice_claim` con dos argumentos nuevos, con valor por defecto:
     `p_mode` (la fila que se pide: `simulacion`, `real` o nulo) y
     `p_created_by` (quién pulsó «Emitir esta boleta»). Sin `p_mode`, lo de
     siempre; con un modo en que el RUC no está, `modo_distinto`; con el RUC en
     Manual, una fila real solo con quién la pidió. El tope del
     día cuenta las filas del modo pedido. Borra la firma de nueve argumentos y
     crea la de once, solo para `service_role`.

   No toca filas: el RUC sigue en Simulación y nada pasa a Manual solo. Es
   idempotente, y el editor SQL la corre en una sola transacción. Los dos
   CHECK toman un candado breve de `invoice_issuers`: si se queda esperando,
   cortar y repetir con `set lock_timeout = '15s';` delante. **Se puede
   aplicar ya, con el código que hoy está en producción**: ese código pide el
   turno con los nueve argumentos de siempre, por nombre, y los dos nuevos
   quedan en nulo —el turno hace lo de antes—; no conoce «Manual», así que no
   deja elegirlo ni barre un RUC en Manual. **Si el código llega antes que la
   0261, no se emite nada de más y nada se pone rojo**: la base no admite
   Manual y Ajustes lo dice al intentar el cambio («La base todavía no admite
   el modo Manual: falta aplicar la migración 0261.»); sin un RUC en Manual no
   hay botón, y el barrido de Simulación y de Real pide el turno como siempre,
   sin `p_mode`, contra el de la 0260, y sigue igual. Si aun así algo pidiera
   el turno con `p_mode` o `p_created_by`, no se reserva ni se envía nada:
   «Emitir esta boleta» contesta «Falta aplicar la migración 0261 de
   comprobantes (invoice_claim con p_mode y p_created_by).», y el barrido,
   `"skipped":"sin_migracion"`. **Comprobar**, solo lectura:
   - `select to_regprocedure('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid)') is not null, to_regprocedure('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb)') is null;`
     tiene que dar `true` y `true`: queda solo el turno de once argumentos;
   - `select pg_get_functiondef('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid)'::regprocedure) like '%modo_distinto%';`
     tiene que dar `true` (y lo mismo con `like '%pagos_en_revision%'`, que
     trae de la 0260, y con
     `pg_get_functiondef('public.invoice_issuers_touch()'::regprocedure) like '%(''real'', ''manual'')%'`);
   - `select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.invoice_issuers'::regclass and conname in ('invoice_issuers_mode_check', 'invoice_issuers_real_ready') order by 1;`
     — dos filas, y las dos nombran `'manual'`;
   - `select has_function_privilege('authenticated', 'public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid)', 'execute');`
     tiene que dar `false` (y lo mismo con `anon`; con `service_role`, `true`);
   - `select ruc, mode, emit_from, checked_ruc, check_error from invoice_issuers;`
     y `select count(*) from order_invoices;` dicen lo mismo que antes de
     aplicarla.
4. **Migración `0262_invoices_claim_coverage.sql`**, a mano, DESPUÉS de la 0261
   y ANTES de la primera boleta real: antes de pulsar «Emitir esta boleta» y
   antes de pasar un RUC a «Real». Pegar el archivo en el editor SQL de
   Supabase, que la corre en una transacción (con `psql`:
   `psql -1 -v ON_ERROR_STOP=1 "$DATABASE_URL" -f db/migrations/0262_invoices_claim_coverage.sql`).
   Cambia solo `invoice_claim` (MOM §35.3 y §35.4), con `create or replace` y
   la misma firma de once argumentos de la 0261: la misma función, con sus
   permisos y sus valores por defecto. Lo nuevo:
   - justo después de `pagos_en_revision`, el turno revisa con los pagos y el
     pedido guardados que la empresa recibió el pago: sin prepago, que lo
     validado cubra el total que se va a emitir (`sin_pago_completo`); con
     prepago, que no quede un pago vivo (`prepago_con_comprobantes`) y que el
     pedido sea de verdad un prepago web —pagado, por el checkout y sin
     reembolsos— (`sin_pago_completo`); y en los dos, que cada pago de la base
     del comprobante siga validado y sea de ese pedido (`sin_pago_completo`);
   - bloquea los pagos del pedido (`for share`) mientras dura el turno: quien
     rechace u observe un pago de ese pedido en ese instante espera a que el
     turno termine.

   No toca filas, ni triggers, ni otra función, y no toma candados de tablas.
   Es idempotente. **Va después de la 0261**: si sigue el turno de nueve
   argumentos, o falta el de once, se detiene con «La 0262 va después de la
   0261: aplica primero db/migrations/0261_invoices_manual.sql.» y no cambia
   nada. **Si alguien vuelve a correr la 0261 después, hay que volver a correr
   la 0262**: la 0261 reescribe el turno sin esta revisión, y nada lo avisa.
   **Con la 0269 aplicada, lo que se vuelve a correr después de la 0261 es la
   0269 (no la 0262)**: la 0262 pasaría su guarda y dejaría los dos turnos, el
   de once y el de doce, y la llamada por nombre del código seguiría fallando
   (sección «15-10-2026 · 0269», más abajo).
   **Se puede aplicar ya, con el código que hoy está en producción** (con la
   0261 delante): ese código pide el turno con los nueve argumentos por nombre
   y ya manda en `p_basis` si es prepago web y el id de cada pago, que es lo
   que el turno revisa: lo bien pagado sigue dando su fila. **Si el código
   llega antes que la 0262, nada se pone rojo y nada lo avisa**: el código no
   la nombra, el barrido y «Emitir esta boleta» siguen como con la 0261, y el
   turno no vuelve a revisar el pago; un pago rechazado mientras se relee
   Shopify se colaría en una boleta real. Por eso no se pulsa «Emitir esta
   boleta» ni se pasa un RUC a «Real» hasta aplicarla (en «Simulación», a lo
   más queda la simulada de un pedido que dejó de estar pagado).
   **Comprobar**, solo lectura:
   - `select pg_get_functiondef('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid)'::regprocedure) like '%sin_pago_completo%';`
     tiene que dar `true` (y lo mismo con `like '%for share%'`); con solo la
     0261, da `false`;
   - `select count(*) from pg_proc where proname = 'invoice_claim' and pronamespace = 'public'::regnamespace;`
     tiene que dar `1`: un solo turno;
   - `select has_function_privilege('authenticated', 'public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid)', 'execute');`
     tiene que dar `false` (y lo mismo con `anon`; con `service_role`, `true`);
   - `select ruc, mode, emit_from, checked_ruc, check_error from invoice_issuers;`
     y `select count(*) from order_invoices;` dicen lo mismo que antes de
     aplicarla.
5. **Desplegar.** El cron `/api/cron/invoices` ya está en `vercel.json`, cada
   10 minutos (`6,16,26,…`), y solo emite en producción. «Emitir esta boleta»
   y el «Emitir» de Ajustes, tampoco fuera de ella: una vista previa comparte
   la base y `ENCRYPTION_KEY` con producción, y desde ella saldría una boleta
   real. En una vista previa el panel no tiene el botón y, donde lo habría,
   dice «Emitir solo funciona en producción: este despliegue es una vista
   previa.»; Ajustes no ofrece «Emitir» y, con un RUC en «Manual», dice lo
   mismo; y la acción lo rechaza antes de leer nada. Con todos los RUC en
   «Apagado» cada pasada deja en los logs de Vercel una línea `[invoices] {…}`
   con `"skipped":"sin_ruc_encendido"`, y no lee pedidos ni llama a SimpleFact.
   **Si el código sale antes que las migraciones** no se emite nada y el cron
   no se pone rojo: cada pasada responde 200 con `"skipped":"sin_migracion"`
   en la línea `[invoices] {…}`. Sin la 0257, además, el panel «Comprobante»
   del drawer no aparece y Ajustes dice «No se pudieron leer los RUC de la
   organización.»; sin la 0260, el panel y Ajustes se ven, pero el barrido no
   simula ni emite; sin la 0261, ver el paso 3, y sin la 0262, el paso 4.
   Aplicar lo que falte y la pasada siguiente pasa a `sin_ruc_encendido`, o
   barre los RUC encendidos.
   Solo cuenta como `sin_migracion` lo que crean la 0257 y la 0260: si lo que
   falta es otra tabla o función (`orders`, `order_payments`, `order_master`…),
   el cron responde 502 con el error en `errors`, y eso no se arregla aplicando
   una migración de comprobantes: la base está rota y hay que mirarla.
6. **El token: lo pone el owner, y solo en Ajustes.** Regenerar en SimpleFact
   el token de la cuenta `grupogf`: **el anterior quedó expuesto en una captura
   y no se usa**. Pegar el nuevo **solo** en Ajustes de la tienda → «Boletas y
   facturas» (pide `stores.manage` y `invoices.manage`, que solo da el owner):
   nunca en un chat, un ticket, Vercel ni el editor SQL. Ajustes solo dice
   «Configurado». Pulsar «Probar conexión»: lee las ventas de la cuenta, no
   emite nada, y tiene que confirmar el RUC 20556792829. Si dice otro RUC, el
   token es de otra empresa; si dice que la cuenta no tiene ventas con
   archivos, no se puede pasar a Manual ni a Real hasta que tenga una.
7. **Simulación.** Poner el RUC en «Simulación» con «Emitir desde» de hoy (si
   quedó atrás, la base la mueve sola al momento del cambio). Cada pasada arma
   la boleta exacta de cada pedido que entraría y la guarda como `simulada`,
   hasta el tope del día, **sin llamar a SimpleFact**. Revisar unos días, en
   Ajustes (lo de hoy y los últimos comprobantes) y en el panel «Comprobante»
   del drawer: el RUC, los ítems, el total y los motivos de lo que no entró.
   En SQL, solo lectura:
   - `select status, count(*) from order_invoices where mode = 'simulacion' group by 1;`
   - `select reason, count(*) from invoice_order_checks where mode = 'simulacion' group by 1 order by 2 desc;`
   - `select order_name, total, request->>'notes', request->'items' from order_invoices where mode = 'simulacion' order by created_at desc limit 10;`

   **Los prepagos web por Flow tienen que salir** (MOM §35.9): Kapta nunca vio
   el texto que pone Shopify en la pasarela de una transacción de Flow. Si
   hubo prepagos web desde «Emitir desde» y ninguno sale como `simulada` —todos
   quedan en `pago_web_no_confirmado`—, ese texto es otro: se ajusta la regla
   (`lib/invoicing/shopify-order.ts`) antes de pasar a Manual. Solo lectura:
   - `select count(*) from order_invoices i join order_master m on m.order_id = i.order_id where i.mode = 'simulacion' and m.payment_gateway = 'checkout';`
   - `select c.reason, count(*) from invoice_order_checks c join order_master m on m.order_id = c.order_id where c.mode = 'simulacion' and m.payment_gateway = 'checkout' group by 1 order by 2 desc;`
8. **Con el contador**: confirmar que una boleta hasta S/ 700 va a «CLIENTES
   VARIOS» con DNI `00000000`, sin correo ni celular, y el umbral de S/ 700:
   por encima, la boleta se emite a mano con el DNI y se registra en el panel
   con «Ya tiene comprobante» (MOM §35.5).
9. **Manual: las primeras boletas reales, una a una** (MOM §35.7). Pasar el
   RUC a «Manual» en Ajustes. La base lo rechaza sin token, sin «Emitir desde»
   o sin una prueba de conexión que leyó el mismo RUC, y «Emitir desde» se
   mueve al momento del cambio: el barrido no emite nada pagado antes. Un
   pedido pagado desde el 01/10/2026 y antes de ese momento solo sale con
   «Emitir esta boleta» y la casilla «Revisé en SimpleFact y este pedido no
   tiene boleta» (sección «15-10-2026 · 0269», más abajo). El barrido sigue
   simulando, nunca le pide a SimpleFact una venta, y concilia lo que quede en
   duda. Antes, la 0262 aplicada (paso 4). Para emitir, en producción —una
   vista previa no emite (paso 5)—: abrir el pedido, panel «Comprobante»,
   «Emitir esta boleta» (o «Emitir» en su simulada, en Ajustes → últimos
   comprobantes); leer la confirmación —el total, «CLIENTES VARIOS» y el RUC—
   y pulsar «Sí, emitir». Pide `invoices.manage`, que solo da el owner. Si el
   pedido cambió desde que se abrió (el RUC o el total), no emite y pide
   volver a abrirlo. En Ajustes, lo que contesta se queda a la vista después
   del refresco de la página, y ese pedido no vuelve a tener «Emitir»: para
   intentar otra vez se abre el pedido. Revisar cada boleta en SimpleFact
   **antes de emitir la siguiente**: serie, total, ítems con el IGV incluido y
   la nota «Pedido #KP… · Kapta ‹ref›». En Kapta, solo lectura:
   `select status, ruc_mismatch, created_by is not null as con_quien, count(*) from order_invoices where mode = 'real' group by 1, 2, 3;`
   — en Manual, toda boleta real con `con_quien = true` (la pidió una
   persona), nada en `emitiendo` por más de unos minutos, ningún
   `ruc_mismatch`, y cada `en_duda` conciliado solo o revisado por una persona
   (MOM §35.4). Un `en_duda` con «Sin respuesta de SimpleFact: búscala por su
   nota…» lo dejó así la pasada porque nadie lo iba a conciliar. **Un
   `en_duda` se busca en SimpleFact por su nota «Kapta ‹ref›» antes de
   tocarlo**, y se resuelve en el panel «Comprobante» del pedido (pide
   `invoices.manage`):
   - **Si está**, «Sí está en SimpleFact: registrar su serie», con la serie y
     el número con que salió (`B…` si es boleta) y dónde se encontró. Queda
     `emitida` y Kapta no emite otra. No se corrige después: revisar la serie
     antes de confirmar.
   - **Si no está**, «No está en SimpleFact: volver a intentar», con lo que se
     revisó, y solo pasados 30 minutos desde que quedó en duda: SimpleFact
     puede tardar en listar una boleta que sí recibió. Hasta entonces el botón
     está deshabilitado y el panel dice desde qué hora («Podrás liberarla
     desde las ‹HH:MM› (hora de Lima)…»), y el servidor tampoco la libera; «Sí
     está…» no espera. Pasa a `error`. En Manual la pasada no lo vuelve a
     intentar: vuelve el botón, y se emite otra vez con «Emitir esta boleta».
     En Real lo vuelve a intentar la pasada siguiente, si el pedido sigue
     cumpliendo las reglas.
     **Liberar una que existe es emitir otra**: ante la duda, se busca de
     nuevo y no se libera.
10. **Real.** Pasar el RUC a «Real»: desde entonces el barrido emite solo y el
   botón desaparece. La base pide lo mismo que para Manual, y «Emitir desde»
   se mueve al momento del cambio: **lo pagado durante Manual que nadie emitió
   con el botón no sale en Real**. Se emite antes de cambiar, o a mano en
   SimpleFact y se registra con «Ya tiene comprobante» (MOM §35.4). En Kapta,
   solo lectura:
   `select status, ruc_mismatch, count(*) from order_invoices where mode = 'real' group by 1, 2;`
   — nada en `emitiendo` por más de unos minutos, ningún `ruc_mismatch`, y
   cada `en_duda` conciliado solo o resuelto como en el paso 9.
11. **Pasada en seco, a mano.** La corre el owner o quien opera, no un agente:
   `GET /api/cron/invoices?dry=1` con `Authorization: Bearer <CRON_SECRET>` (y
   `&storeId=<uuid>` para una sola tienda). Revisa, relee en Shopify y arma la
   boleta, pero no escribe nada en la base ni llama a SimpleFact: devuelve, por
   RUC, cuántos pedirían turno (`would_claim`; en Manual, simulaciones) y los
   motivos de los demás. Con todos los RUC en «Apagado» responde
   `"skipped":"sin_ruc_encendido"`: sirve desde el paso 7.

**Antes de subir**: `npm test`, `npm run typecheck`, `bash scripts/verify-db.sh`
(clúster desechable; corre `scripts/sql/invoices_smoke.sql`, que también corre
la 0260 sobre la 0257 tal como corrió en producción, la 0261 sobre las dos y la
0262 sobre la 0261) y `next build`.

**Marcha atrás.** Poner cada RUC en «Apagado» (Ajustes → «Boletas y
facturas», o `update invoice_issuers set mode = 'apagado';`): el barrido deja
de leer y de emitir en la pasada siguiente. Con este código, un comprobante
que haya quedado en `emitiendo` más de 10 minutos pasa a `en_duda` al empezar
una pasada, sin llamar a SimpleFact, y lo revisa una persona. No hace falta
revertir el código. Lo emitido no se borra —ya está en SUNAT—: una boleta que
no correspondía la anula una persona con nota de crédito en SimpleFact (MOM
§35.9). Las tablas no molestan al código anterior y se quedan. La 0260 tampoco
se revierte: el código anterior pide el mismo turno y no llama a
`invoice_candidates`. La 0261 tampoco: el código anterior pide el turno con los
nueve argumentos por nombre, y el de once los acepta. La 0262 tampoco: el
código anterior manda en `p_basis` si es prepago web y el id de cada pago, y lo
bien pagado sigue dando su fila.

**Antes de volver al código anterior** (el de `main` antes de estos commits,
0f7c79c6): ese código no conoce «Manual» y lo trata como «Apagado»; solo
concilia los RUC en «Real»; no pasa a `en_duda` un `emitiendo` que nadie
concilia; y su panel no tiene «Sí está en SimpleFact: registrar su serie». Con
él, una fila real en `emitiendo` o `en_duda` de un RUC que no está en «Real»
se queda así para siempre, bloqueando su pedido sin que nadie la vea. Por eso,
con este código todavía desplegado y en este orden:
1. Bajar a «Simulación» todo RUC en «Manual» (Ajustes, o
   `update invoice_issuers set mode = 'simulacion' where mode = 'manual';`):
   desde ahí nadie emite a mano. Un RUC que siga en «Real» se baja también
   (a «Apagado», como arriba, o a «Simulación»): la cuenta del punto 4 es de
   todas las filas reales.
2. Esperar una pasada de este código que empiece al menos 10 minutos después
   del último «Emitir esta boleta» (su línea `[invoices] {…}` en los logs de
   Vercel): pasa a `en_duda` cada `emitiendo` sin respuesta, sin llamar a
   SimpleFact (`sin_respuesta`). Con el RUC en «Simulación», la conciliación
   ya no busca sus boletas: las ve una persona.
3. Resolver a mano cada `en_duda`, como en el paso 9: buscarlo en SimpleFact
   por su nota «Kapta ‹ref›»; si está, «Sí está en SimpleFact: registrar su
   serie»; si no, «No está en SimpleFact: volver a intentar», pasados los 30
   minutos.
4. Comprobar, solo lectura,
   `select count(*) from order_invoices where mode = 'real' and status in ('emitiendo', 'en_duda');`
   — tiene que dar `0`. Recién entonces volver al código anterior.

**Qué mirar después.** Cada pasada escribe una línea `[invoices] {…}` en los
logs de Vercel, sin clientas, teléfonos ni token: por RUC, `simuladas`,
`emitidas`, `en_duda`, `errores`, `conciliadas`, `pendientes`, los motivos y
por qué se detuvo (`stopped`). El `mode` de cada RUC es el suyo: uno en
`"manual"` cuenta `simuladas` (el barrido) y concilia lo que emitió una persona
(`conciliadas`, `en_duda`), y nunca `emitidas`. `errors` no vacío pone el cron
en rojo (502). `sin_respuesta` cuenta los `emitiendo` que la pasada pasó a
`en_duda` porque nadie los iba a conciliar: cada uno se busca en SimpleFact por
su nota y se resuelve en el panel como en el paso 9. `"lleno":{"real":true}` (o
`"simulacion"`) dice que `invoice_candidates` devolvió los 500 pedidos de ese
modo: lo más viejo pendiente no se miró en esa pasada. No pone el cron en
rojo, pero si se repite hay que ver qué llena la lista (por ejemplo, con
`select reason, count(*) from invoice_order_checks where mode = 'real' group by 1 order by 2 desc;`).
Un token rechazado (401 o 403), una cuenta que no responde (404 o 405) o una
venta con archivos de otro RUC apaga el RUC solo y borra su prueba de
conexión, también cuando sale de «Emitir esta boleta». Ajustes lo dice en rojo:
«Apagado por Kapta: ‹motivo›. Prueba la conexión antes de volver a Real o a Manual.». Para
volver a Real hay que corregir lo que falló (el token o el subdominio) y pulsar
«Probar conexión» de nuevo. Lo mismo para volver a Manual.

### 15-10-2026 · «Emitir esta boleta» para lo pagado antes de «Emitir desde» (0269, MOM §35)

Decisión del owner (15-10-2026). Con el RUC en «Manual», «Emitir esta boleta»
también sirve para un pedido pagado **antes** de «Emitir desde», si se pagó
desde el **01/10/2026 00:00 (hora de Lima)**: el último pago registrado y
también el primer dinero, la fecha más temprana entre la del comprobante
(`order_payments.paid_at`, cuándo se movió la plata) y la de registro de cada
pago validado. Un pago cuyo comprobante dice 29/09 y que entró a Kapta el
01/10 no pasa. Antes de Kapta las boletas se
emitían a mano en SimpleFact, y Kapta no sabe si ese pedido ya tiene la suya:
por eso la confirmación pide marcar «Revisé en SimpleFact y este pedido no
tiene boleta», y sin esa marca no emite. Una boleta de más es pagar el
impuesto dos veces. **El barrido nunca va hacia atrás**: en Simulación, en
Manual y en Real, lo pagado antes de «Emitir desde» sigue en
`antes_de_inicio`. «Emitir desde» no cambia: Ajustes sigue sin aceptar una
fecha pasada, y un cambio de modo la sigue moviendo al momento del cambio. Con
«Emitir desde» en el futuro, nada pagado antes de él sale, ni con el botón. Sin
variables de entorno nuevas; `MOM_RESOLUTION_VERSION` no cambia.

**En producción ya está aplicada (15-10-2026, editor SQL de Supabase).** Se
aplicó con el número 0267, antes de que main tomara ese número para
«Programar envío» (`0267_order_master_dispatch_scheduled_on.sql`); la 0268 es
«Ventas por origen», así que el archivo pasó a 0269, con el mismo contenido.
Como se corrió desde el editor, no figura en el historial de migraciones de
Supabase. Comprobada el mismo día: queda solo el turno de doce argumentos, con
su cuerpo igual al del archivo y `execute` solo para `service_role`. No hace
falta volver a correrla.

1. **Migración `0269_invoices_backfill.sql`**, a mano, DESPUÉS de la 0262 y
   ANTES del código que manda `p_backfill`. Pegar el archivo en el editor SQL
   de Supabase, que la corre en una transacción (con `psql`:
   `psql -1 -v ON_ERROR_STOP=1 "$DATABASE_URL" -f db/migrations/0269_invoices_backfill.sql`;
   sin `-1` hay un instante sin `invoice_claim` entre el `drop` de la firma de
   once y el `create` de la de doce). Cambia solo `invoice_claim`: borra la
   firma de once argumentos y crea la de doce, con un argumento nuevo al
   final, `p_backfill boolean default false`, y el cuerpo de la 0262 tal cual
   salvo dos cosas:
   - la fecha: lo pagado antes de «Emitir desde» pasa solo con `p_backfill`,
     una fila real, el RUC en Manual, quién la pidió (`p_created_by`) y las
     dos fechas de pago —la del código y la de la base— desde el 01/10/2026
     00:00 de Lima, y el primer dinero también: la fecha más temprana entre
     `paid_at` y `registered_at` de los pagos validados (sin ellos, la fecha
     del pedido). Y solo con «Emitir desde» ya llegado
     (`v_iss.emit_from <= now()`). Sin «Emitir desde» o sin fecha de pago,
     `antes_de_inicio`, como siempre;
   - la fila que sale así lleva en su base `pagado_antes_de_emitir_desde: true`.

   El turno sigue solo para `service_role`. No toca filas, ni triggers, ni otra
   función, y no toma candados de tablas. Es idempotente: si en alguna base ya
   se corrió una versión anterior de la 0269 (sin el primer dinero, o sin
   mirar que «Emitir desde» ya llegó), se vuelve a correr y el turno queda con
   los dos (`like '%v_first%'` y `like '%v_iss.emit_from <= now()%'`, abajo).
   **Va después de la 0262**: si sigue el turno de nueve argumentos, o no hay
   ni el de once ni el de doce, se detiene con «La 0269 va después de la 0262:
   aplica primero db/migrations/0261_invoices_manual.sql y
   db/migrations/0262_invoices_claim_coverage.sql.» y no cambia nada. **Si
   alguien vuelve a correr la 0261 después, hay que volver a correr la 0269**:
   quedan dos turnos, el de once y el de doce, y la llamada por nombre del
   código falla por ambigua: no emite ni simula nada hasta volver a correr la
   0269. La 0262 sola, después de la 0269, se detiene en su guarda y no
   cambia nada.
   **Se puede aplicar ya, con el código que hoy está en producción**: ese
   código pide el turno por nombre, con nueve u once argumentos, y con un solo
   turno esas llamadas van al de doce con `p_backfill` en falso: hace lo mismo
   que antes. **Si el código llega antes que la 0269, nada se emite de más y
   nada se pone rojo**: lo pagado desde «Emitir desde» se emite como siempre
   (el código no manda `p_backfill` en un pedido normal), y un pedido pagado
   antes contesta `sin_migracion`, nombrando la 0269, sin reservar ni enviar
   nada. Aplicarla y volver a pulsar.
   **Comprobar**, solo lectura:
   - `select pg_get_function_identity_arguments(oid) from pg_proc where proname = 'invoice_claim' and pronamespace = 'public'::regnamespace;`
     — una sola fila, que termina en `p_created_by uuid, p_backfill boolean`;
   - `select to_regprocedure('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid)') is null;`
     tiene que dar `true`: el de once ya no está;
   - `select pg_get_functiondef('public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid, boolean)'::regprocedure) like '%pagado_antes_de_emitir_desde%';`
     tiene que dar `true` (y lo mismo con `like '%v_first%'`, el primer
     dinero, con `like '%v_iss.emit_from <= now()%'`, «Emitir desde» ya
     llegado, y con `like '%sin_pago_completo%'` y `like '%for share%'`, que
     trae de la 0262);
   - `select has_function_privilege('authenticated', 'public.invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid, boolean)', 'execute');`
     tiene que dar `false` (y lo mismo con `anon`; con `service_role`, `true`);
   - `select ruc, mode, emit_from, checked_ruc, check_error from invoice_issuers;`
     y `select count(*) from order_invoices;` dicen lo mismo que antes de
     aplicarla.
2. **Desplegar** el código. Desde ahí, en un pedido pagado desde el 01/10 y
   antes de «Emitir desde» (con su primer dinero también desde el 01/10), con
   el RUC en «Manual», el panel «Comprobante» (y «Emitir» en Ajustes →
   últimos comprobantes) ofrece «Emitir esta boleta», y la confirmación dice
   cuándo se pagó, desde cuándo emite el RUC y, si es de otro momento, cuándo
   se hizo el primer pago. **Antes de marcar la casilla, buscar el pedido en
   SimpleFact** (por su número, su total y su fecha, desde la del primer
   pago): si ya tiene boleta, no se emite; se registra con «Ya tiene
   comprobante». Si el panel se relee con la confirmación abierta y cambia el
   RUC, el total o las fechas, la confirmación se cierra y la casilla se
   desmarca: se vuelve a abrir y a revisar. En una vista previa no hay botón,
   como siempre.

**Qué mirar después**, solo lectura:
`select order_name, paid_at, mode, status, created_by is not null as con_quien from order_invoices where basis ? 'pagado_antes_de_emitir_desde' order by created_at desc;`
— cada fila `real`, con `con_quien = true` y `paid_at` desde el 01/10/2026
05:00 UTC; nada en `emitiendo` por más de unos minutos. Y el primer dinero de
cada una, también desde el 01/10/2026 05:00 UTC:
`select i.order_name, min(least(coalesce(p.paid_at, p.registered_at), p.registered_at)) as primer_dinero from order_invoices i join order_payments p on p.order_id = i.order_id and p.validation_status = 'validado' where i.basis ? 'pagado_antes_de_emitir_desde' group by 1 order by 2;`
Revisar cada una en SimpleFact, como las demás de Manual.

**Antes de subir**: `bash scripts/verify-db.sh` corre
`scripts/sql/invoices_smoke.sql`, que también corre la 0269 sobre la 0262 (dos
veces), con la 0261 corrida otra vez después, y su guarda sin la 0262 delante.

**Marcha atrás.** Lo emitido no se borra: ya está en SUNAT, y una boleta que no
correspondía se anula con nota de crédito en SimpleFact (MOM §35.9). Para que
nadie más emita hacia atrás basta con no pulsar el botón en esos pedidos, o
bajar el RUC a «Simulación». No hace falta revertir la 0269: el código
anterior pide el turno por nombre, sin `p_backfill`, y el de doce lo acepta con
`p_backfill` en falso. Si aun así se quiere volver al turno de la 0262, en una
sola transacción:
`psql -1 -v ON_ERROR_STOP=1 "$DATABASE_URL" -c "drop function invoice_claim(uuid, uuid, uuid, uuid, numeric, timestamptz, text, jsonb, jsonb, text, uuid, boolean);" -f db/migrations/0261_invoices_manual.sql -f db/migrations/0262_invoices_claim_coverage.sql`
(la 0261 recrea el turno de once y la 0262 le pone la revisión del pago).
Desde ahí, el código nuevo contesta `sin_migracion` en lo pagado antes de
«Emitir desde», y lo demás sigue igual.

### 15-10-2026 · Intentos del motorizado propio y filtro de intentos (`mom-v1.27`)

Sin migraciones, variables de entorno ni RPC nuevas. `MOM_RESOLUTION_VERSION`
sube a `mom-v1.27`: el cron `master-reconcile` recalcula las filas y la columna
de intentos pasa a sumar las paradas de Grupo GF (MOM §9.3, «Intentos de
entrega»). No cambia etapas ni costos. Con la foto del 15-10-2026, 487 pedidos
con un «No entregado» de motorizado propio tenían `attempt_count = 0`.

**Qué mirar después.** Cuando el cron termine,
`select count(*) from order_master where macro_version <> 'mom-v1.27';` da `0`,
y #KP140941 dice 2 intentos (3 si la salida del 15/10 ya se reportó).

### 15-10-2026 · Intentos de Urpi en el Master (0265, `mom-v1.28`) y canal de venta (0264)

- **0264** (ya aplicada en producción antes del #977): `order_master.sales_channel`
  y su relleno.
- **0265 antes del código**: `order_master_stale` mira también la última
  escritura de `urpi_report_rows`. Misma firma y permisos; `create or replace`,
  sin `drop`.
- `MOM_RESOLUTION_VERSION` sube a `mom-v1.28`: el cron recalcula y la columna de
  intentos suma los de Urpi (entregado, cancelado, reprogramado). No cambia
  etapas ni costos.

**Qué mirar después.** #KP131545 dice 1 intento cuando su fila tenga
`macro_version = 'mom-v1.28'`.

### 15-10-2026 · Intentos de Swayp y Tanders (`mom-v1.29`)

Sin migraciones. `MOM_RESOLUTION_VERSION` sube a `mom-v1.29`: la columna de
intentos suma las visitas que se deducen de los estados de Swayp (Novedad,
Entregada, Devolución) y de Tanders (Delivered, Returning, Returned). No cambia
etapas ni costos.

### 15-10-2026 · «Salió con» y paradas del cuaderno en los intentos (0266, `mom-v1.30`)

- **0266 antes del código**: `order_master.dispatched_with` (text[], índice
  GIN) y `master_facets` con la clave `dispatched_with`. `create or replace`,
  sin `drop`; el recálculo escribe la columna, así que tiene que existir antes.
- `MOM_RESOLUTION_VERSION` sube a `mom-v1.30`: el cron rellena «Salió con» y
  suma a los intentos de Grupo GF las paradas del cuaderno histórico. No cambia
  etapas ni costos.

### 14-10-2026 · Canal de cierre de todas las ventas (0259, MOM §17.3)

La tarjeta «Canal de cierre» del Consolidado y de la página de cada tienda deja
de mirar solo los pedidos con `kapso` y clasifica TODAS las ventas por quién
las cerró: asesora (`order_sales`) > recompra automática > bot de Kapso > bot de
carritos externo > la clienta sola en la web (EasySell) > otros, con la marca
«ayudado por asesora». Y «Generar pedido», la captura del carrito recuperado
sin asesora y la recompra automática dejan de escribir `kapso` /
`cod_recuperado` / `auto_recompra` en la copia local: registran la fila solo si
el webhook no la trajo, tal como viene de Shopify.

1. **Migración `0259_canal_de_cierre.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0259_canal_de_cierre.sql`. Crea solo
   la función de lectura `canal_de_cierre(uuid[], date, date)` (SECURITY
   INVOKER, ejecutable por `authenticated` y `service_role`). No escribe datos,
   no toma bloqueos sobre tablas y no lleva `drop`. Medida en producción como
   el owner, 30 días y dos tiendas: 0,32 s, con los índices que ya existen.
   **Sin ella el código no se rompe**: la tarjeta vuelve a la vista anterior
   (solo pedidos del bot) con un aviso de que falta la migración y sin cifra
   de cabecera («—»), porque ese porcentaje es justo el número equivocado.
   **Ya aplicada en producción el 14-10-2026** con `apply_migration` (historial
   `20261014172812 0257_canal_de_cierre`: se aplicó con ese número y el mismo
   día se renumeró a 0258, porque la integración ya tenía `0257_invoices.sql`,
   y el 15-10 a 0259, porque llegó `0258_restock_reply_sweep.sql`; la función
   es la misma y no hay que volver a aplicarla). Comprobado ese día: el cuerpo de la
   función es idéntico al del archivo (mismo md5), `anon` no la puede ejecutar,
   y como el owner, con RLS, del 14-09 al 13-10 ve las dos tiendas en 0,27 s con
   los mismos pedidos por canal que la tabla del MOM §17.3 (solo cambian los
   que se cancelaron después de medirla).
2. **Qué cambia en las cifras**:
   - «Canal de cierre» pasa de «0 % lo cerró una asesora» a la parte real. Con
     el periodo 14-09 → 13-10-2026: asesora 2.651 pedidos y S/ 481.451 de
     S/ 1.181.080 en total (≈ 41 %).
   - Las cifras de arriba (Ingresos, Pedidos, Conversión) siguen siendo solo
     del bot (§5h; con la 0268, Ingresos, Pedidos y Ticket pasan a todas las
     ventas y la Conversión sigue siendo del bot, ahora «Conversión del bot»;
     ver su entrada), pero ya no suben unos minutos con cada venta de asesora: la
     etiqueta `kapso` que les ponía el botón duraba hasta la siguiente
     sincronización. Es más correcto; el cambio es pequeño y se nota sobre
     todo en el día en curso.
   - La tarjeta cuenta desde que Kapta tiene todos los pedidos
     (`ORDERS_SYNC_FROM`, 2026-06-01) y las ventas de las asesoras de cada
     tienda (su primera fila de `order_sales` o, sin ninguna, su primer lead:
     25-06 y 04-07-2026 en las dos tiendas de hoy). Antes, una venta de asesora
     caería en «Web» u «Otros». En el Consolidado cuenta desde la tienda que
     empezó último (hoy, 04-07-2026) y el aviso la nombra (**corrección, mismo
     día, 0268:** cada tienda cuenta desde su propio día, ver su entrada). Un periodo que empieza
     antes se cuenta desde ese día y la tarjeta lo dice; uno entero anterior
     vuelve a la vista de respaldo con su aviso. Una tienda que todavía no usa
     Kapta queda fuera del conteo, nombrada; si no se puede leer desde cuándo
     usa Kapta una tienda, la tarjeta muestra el error.
   - En el panel de «Fuente», el bloque que se llamaba «Canal de cierre» pasa a
     llamarse «Cierre de los pedidos del bot, por etiquetas» y remite a la
     tarjeta: es el mismo cálculo de siempre, solo sobre pedidos del bot.
   - Limitación conocida: un carrito de EasySell que completa el bot de Kapso
     por WhatsApp cuenta como «Web», porque Shopify no le deja ninguna marca
     del bot. Para separarlo, el workflow del bot tendría que etiquetar el
     borrador antes de completarlo (MOM §17.3).
   - Si al generar el pedido Shopify contesta que el borrador ya estaba
     completado, la venta se registra sobre el pedido real del borrador y no
     sobre una fila inventada `draft-<id>`, que la contaba dos veces.
3. **Qué mirar después**:
   - la tarjeta muestra «Todas las ventas de la tienda» y su total se parece a
     los pedidos del Master del mismo periodo, no a los S/ ~100k del bot;
   - ninguna venta nueva de asesora queda con `kapso` en `orders`:
     `select count(*) from orders o join order_sales v on v.order_id = o.id where o.created_at > '<hora del despliegue>' and 'kapso' = any(o.tags);`
     tiene que dar 0, salvo que el borrador reusado ya trajera `kapso` de
     Shopify;
   - los pedidos generados desde el drawer conservan sus productos con SKU
     después del webhook (antes nuestra copia los pisaba con líneas sin id).
4. **Marcha atrás**: revertir el código basta; la función puede quedarse (es
   de lectura y nadie más la llama). Si se quiere quitar:
   `drop function if exists public.canal_de_cierre(uuid[], date, date);`

### 14-10-2026 · Ventas del periodo por origen y conversión por fuente (0268, MOM §17.4)

Las cifras de cabecera (Ingresos, Pedidos, Ticket promedio), «Ventas por día»
y «Por tienda» dejan de contar solo los pedidos con `kapso` y cuentan TODAS las
ventas de la tienda, partidas por quién las cerró con la regla de «Canal de
cierre». «Conversión» pasa a llamarse «Conversión del bot». Nace la tarjeta
«Conversión por fuente»: de los leads que llegaron en el periodo, cuántos
compraron en sus primeros 7 días, por fuente. Cada tienda cuenta desde su
propio día en Kapta, también en «Canal de cierre».

0. **Los dos índices, a mano y PRIMERO**, fuera de una transacción (`psql`
   en modo normal; `apply_migration` no sirve porque envuelve en transacción),
   uno por uno:
   `create index concurrently if not exists leads_store_first_seen_idx on public.leads (store_id, first_seen_at);`
   `create index concurrently if not exists leads_store_created_sin_first_seen_idx on public.leads (store_id, created_at) where first_seen_at is null;`
   Un `create index` normal bloquearía las escrituras de `leads` mientras se
   construye. La migración los vuelve a pedir con `if not exists`, que entonces
   no los construye, pero toma por un instante un bloqueo de escritura sobre
   `leads`; por eso la migración pone `lock_timeout = '5s'` en esas dos líneas y
   falla en limpio si tuviera que esperar (se reintenta). Son de columnas simples a propósito: la app lee como
   `authenticated`, bajo RLS, y Postgres no lleva al índice un rango sobre
   `coalesce(first_seen_at, created_at)`. Comprobar que quedaron válidos:
   `select indexrelid::regclass, indisvalid from pg_index where indexrelid in ('public.leads_store_first_seen_idx'::regclass, 'public.leads_store_created_sin_first_seen_idx'::regclass);`
   → `t` en los dos (si uno da `f`, `drop index concurrently` de ese y
   repetirlo).
1. **Migración `0268_ventas_por_origen.sql`**, a mano y ANTES del código:
   `psql "$DATABASE_URL" -f db/migrations/0268_ventas_por_origen.sql`. Crea la
   vista `pedidos_canal` (con la sesión de quien mira; `authenticated` solo
   puede leerla y `anon` nada), rehace `canal_de_cierre` encima de ella —mismo
   resultado que la 0259, la regla del canal pasa a vivir en un solo lugar— y
   crea las funciones de lectura `ventas_por_origen` y `conversion_por_fuente`
   (SECURITY INVOKER, sin `anon`). No escribe datos y no lleva `drop`. Solo
   necesita la 0259 delante; no depende de la 0264 a la 0267 (Master), que
   llevan número menor solo porque llegaron antes a la integración, ni de la
   0269 (comprobantes). Medido
   en producción como el owner, 30 días, con la primera versión de la consulta:
   la cohorte de `conversion_por_fuente`, 0,39 s recorriendo los 59.598 leads.
   La versión final parte el nacimiento en dos rangos de columnas simples y
   materializa las tiendas, para que bajo RLS los rangos de `leads` y de
   `orders` vayan por índice. Medido en una base de prueba con la cadena entera
   de migraciones, 60.000 leads y unos 440.000 pedidos, como el owner bajo RLS
   y sin JIT (producción lo tiene apagado): `conversion_por_fuente` de 465 a
   66 ms, `ventas_por_origen` de 110 a 69 ms y `canal_de_cierre` de 198 a 88 ms,
   con el mismo resultado byte a byte; antes leía todos los pedidos y todos
   los leads de la tienda en cada llamada. (Después, la cohorte dejó fuera las
   filas que Kapta crea desde su propio pedido, MOM §17.4: eso sí cambia
   «Orgánico», a propósito.)
   **Sin ella el código no se rompe**: la cabecera, «Ventas por día» y «Por
   tienda» vuelven a la vista anterior —«Ingresos del bot», «Pedidos del bot»…—
   con un aviso arriba de las cifras («Falta aplicar la migración 0268…»), y
   «Conversión por fuente» dice lo mismo. «Canal de cierre» sigue con la 0259.
   **No está aplicada en producción**: necesita la autorización del owner.
2. **Qué cambia en las cifras**:
   - La cabecera sube unas once veces: del 14-09 al 13-10-2026 pasa de cerca de
     600 pedidos del bot a 6.622 pedidos y S/ 1.181.080. Es el mismo total que
     «Canal de cierre»: cuadran entre sí.
   - El cambio contra el periodo anterior solo aparece si cada tienda contaba
     el periodo anterior entero (con las tiendas de hoy, cuando el periodo
     anterior empieza el 04-07-2026 o después); si no, «sin comparar: el
     anterior no tiene todas las ventas».
   - «Conversión del bot» es pedidos del canal «Bot de Kapso» ÷
     conversaciones: casi igual que la «Conversión» de antes (las ventas de
     asesora ya no conservaban `kapso`, §5h), ahora con el nombre que dice lo
     que mide.
   - «Ventas por día» parte cada día por grupo de cierre; «Por tienda» suma
     todas las ventas de cada tienda, con la parte de la asesora; «Canal de
     cierre» gana el cambio contra el periodo anterior por canal.
   - «Conversión por fuente», medido en el mes: Anuncios de Meta 6,3 %, Carritos
     COD 30,2 %, Orgánico 9,4 %, Web de Facebook 15,9 %, Búsquedas abandonadas
     3,6 % (MOM §17.4). Junto, el cierre de las asesoras, como en Productividad
     pero con leads distintos por tienda.
   - Con varias tiendas, cada una cuenta desde su propio día en Kapta (antes
     «Canal de cierre» recortaba todas al día de la que empezó último) y un aviso
     arriba de las cifras nombra cada tienda que cuenta desde otra fecha.
   - Siguen siendo solo del bot, y lo dicen: «Conversión del bot», Productos,
     Fuente, Embudo y su salud, los ingresos de Carritos y de Números de
     WhatsApp, Desglose de negocio, Integridad y Patrón de horas. «Resumen diario CSV»
     se llama ahora «Resumen diario del bot CSV» (el mismo archivo).
3. **Qué mirar después**:
   - «Ingresos» de la cabecera es igual al total de «Canal de cierre» del mismo
     periodo y se parece a los pedidos del Master, no a los S/ ~100k del bot;
   - con una tienda recortada (un periodo de junio, por ejemplo), el aviso
     azul nombra la tienda y el día, y no hay cambio contra el anterior;
   - que la cohorte va por los índices nuevos bajo RLS. `explain` de la
     función no sirve (solo muestra un `Result`: Postgres no la expande); se
     mira la consulta de la cohorte, como el owner:
     `begin; select set_config('request.jwt.claims', '{"sub":"<uid del owner>","role":"authenticated"}', true); set local role authenticated; explain analyze select count(*) from public.leads where store_id = '<tienda>' and first_seen_at >= '<desde>T00:00-05' and first_seen_at < '<hasta + 1>T00:00-05'; rollback;`
     → `Index Cond` sobre `leads_store_first_seen_idx` con el rango de fechas.
4. **Marcha atrás**: revertir el código basta; las funciones y la vista pueden
   quedarse (son de lectura). Para quitarlas, primero devolver `canal_de_cierre`
   a la 0259 y después borrar lo demás:
   `psql "$DATABASE_URL" -f db/migrations/0259_canal_de_cierre.sql`,
   `drop function if exists public.ventas_por_origen(uuid[], date, date);`,
   `drop function if exists public.conversion_por_fuente(uuid[], date, date);`,
   `drop view if exists public.pedidos_canal;` y, si se quiere,
   `drop index concurrently if exists public.leads_store_first_seen_idx;` y
   `drop index concurrently if exists public.leads_store_created_sin_first_seen_idx;`.

### 16-10-2026 · Programar envío (0267)

- **0267 antes del código**: `order_master.dispatch_scheduled_on` (date) e
  índice parcial. El recálculo la escribe; sin la columna el upsert fallaría.
- Sin cambio de versión: nadie había programado un envío, así que no hay nada
  que rellenar. Los pedidos la toman cuando alguien programa.

### 15-10-2026 · Arreglos de la auditoría del atraso de Lima (sin migración)

Sin migraciones, variables de entorno, RPC ni crons nuevos.
`MOM_RESOLUTION_VERSION` **no** sube (`mom-v1.30`): el resolver no cambia.

- **Costo logístico** (MOM §14): cuando falta una tarifa, el recálculo guarda
  `order_master.logistics_cost` vacío y no S/ 0. Como la versión no sube, las
  filas ya guardadas en S/ 0 cambian en su próximo recálculo; «Conciliar
  liquidación» no espera a eso, porque recalcula el pedido al guardar.
- **Puerta a «entregado»** (MOM §11.4): lee `orders.cancelled_at` en cada
  llamada (lotes de 200). Si esa lectura falla no escribe nada, y el cierre de
  la ruta dice «No se pudo actualizar el Master: …».
- **Barrido de cobros Tanders** (MOM §9.4): al final de cada pasada de
  `/api/cron/tanders-payments` crea, como mucho, 20 fichas `pendiente_revision`
  para las guías validadas que se quedaron sin ficha. Unas 200 entran en las
  primeras ~11 pasadas, y cada una necesita la firma de una persona en Validar
  pagos.

**Qué mirar después.** La próxima pasada del barrido trae `sinFicha` y
`fichasRecuperadas` en su informe. Terminar la ruta de Yhoni del 01/10
(`00bd7063`) nombra a #KP137541 en «Ojo:» y lo deja anulado.

### 21-10-2026 · Grupo GF cobra lo de su Tarifario (`mom-v1.31`) y la caja S01 del cuaderno (0270)

Dos decisiones del owner del 19-10-2026 (MOM §14, §29.8, §30.8). Sin variables
de entorno, RPC ni crons nuevos.

1. **Migración `0270_cuaderno_s01_fill.sql`, a mano y ANTES del código.**
   **Ya aplicada en producción el 22-10-2026** (conteo previo 575, `NOTICE` y
   comprobación: 575 salidas y 575 eventos, los 575 pedidos en «Pendiente de
   liquidación», ninguno en Finalizado). Es un relleno de datos, no de
   esquema: la caja S01 «por definir» de los pedidos que el cuaderno de Alexis
   o de Reparto propio da por entregados pasa a salida entregada de Grupo GF
   Courier (courier `propio`, `created_via` y `delivered_source`
   `cuaderno_gf`, `dispatched_at` = `closed_at` = el día del cuaderno a las
   17:00Z), con un evento `route_output_filled` por salida. Conserva
   consecutivo, `output_code`, QR, preparación y custodia, y **no cierra
   ninguna liquidación**: los pedidos dejan «Salida adicional activa» y pasan a
   «Pendiente de liquidación». Sin `drop` ni `begin`/`commit`; correrla otra
   vez escribe 0 filas. Quien la aplica pone la transacción y el freno:

   ```bash
   psql "$DATABASE_URL" <<'SQL'
   begin;
   set local lock_timeout = '15s';
   \i db/migrations/0270_cuaderno_s01_fill.sql
   commit;
   SQL
   ```

   El `NOTICE` «0270: N caja(s) «por definir» pasaron a salida entregada de
   Grupo GF» tiene que dar lo mismo que el conteo previo. Va antes del código
   porque el recálculo no depende de él: el `UPDATE` mueve
   `shipments.updated_at`, `order_master_stale` da esos pedidos por desfasados
   y el barrido los recalcula con el código que haya; al salir `mom-v1.31` se
   recalculan otra vez. El día de su costo es el de su último movimiento, y el
   relleno (el `UPDATE` y su evento) lo lleva al día en que se aplica: con
   `mom-v1.31` toman la tarifa del Tarifario vigente ese día si su distrito la
   tiene, también los 308 con día del cuaderno anterior al 31-08-2026 (punto 4).

   **Conteo previo** (solo lectura; el 21-10-2026, 575: 432 de Kenku Peru y 143
   de Aurela, días del cuaderno del 10-08 al 15-09-2026). Es el mismo filtro de
   la migración, el mismo con el que se midieron las 575; si sale distinto, son
   cambios de datos desde el 21-10 (cajas resueltas o anuladas a mano, filas de
   hoja posteriores que lo contradicen, pedidos que el barrido sacó o metió en
   «Salida adicional activa»): revisar la diferencia antes de aplicar:

   ```sql
   with pop as (
     select om.order_id, om.store_id, om.order_name
       from order_master om
       join orders o on o.id = om.order_id
      where om.coverage = 'lima'
        and om.macro_stage = 'por_cerrar'
        and om.macro_substage = 'salida_adicional_activa'
        and om.status_source = 'manual'
        and o.cancelled_at is null
   ),
   -- Las salidas vivas, como en la auditoría y en `planOwnSalida`.
   live as (
     select x.id, x.order_id, x.output_code, x.courier, x.created_via, x.delivery_status, x.custody_state,
            x.custody_transferred_at, x.preparation_state, x.ready_at, x.created_at
       from shipments x
       join pop p on p.order_id = x.order_id
      where x.delivery_status in ('pendiente', 'en_ruta')
        and x.returned_at is null
        and coalesce(x.custody_state, '') <> 'devuelto'
   ),
   a as (
     select distinct on (l.order_id) l.*, count(*) over (partition by l.order_id) as n_live
       from live l
      order by l.order_id, l.created_at desc
   ),
   ov as (
     select distinct on (e.order_id) e.order_id, lower(btrim(e.courier)) as rider, e.new_status,
            e.payload->>'fecha' as fecha, e.occurred_at
       from order_events e
       join pop p on p.order_id = e.order_id
      where e.kind = 'status_override'
      order by e.order_id, e.occurred_at desc, e.created_at desc
   ),
   target as (
     select p.order_id, p.store_id, a.id as shipment_id, ov.rider, ov.fecha,
            -- `manualRouteGuideCode(order_name, id, 'propio')` (lib/shipment-output.ts).
            'MOM-' || coalesce(
              nullif(regexp_replace(regexp_replace(upper(regexp_replace(btrim(coalesce(p.order_name, '')), '^#+', '')),
                                                   '[^A-Z0-9_-]+', '', 'g'), '_+', '-', 'g'), ''),
              upper(left(a.id::text, 8))
            ) || '-PROPIO-' || upper(left(a.id::text, 8)) as guide_code
       from pop p
       join a on a.order_id = p.order_id
       join ov on ov.order_id = p.order_id
      where a.n_live = 1
        and a.courier = 'por_definir'
        and a.created_via = 'mom_manual_route'
        and a.delivery_status = 'pendiente'
        and coalesce(a.custody_state, 'empresa') = 'empresa'
        and a.custody_transferred_at is null
        and a.preparation_state = 'listo_despacho'
        and ov.new_status = 'entregado'
        and ov.rider in ('alexis', 'propio')
        and ov.fecha ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
        and ov.fecha <= '2026-10-21'
        and not exists (select 1 from shipments y where y.order_id = p.order_id and y.delivery_status = 'entregado')
        and not exists (select 1 from urpi_report_rows r where r.order_id = p.order_id)
        and (ov.occurred_at at time zone 'America/Lima')::date >= (a.created_at at time zone 'America/Lima')::date - 30
        and ov.occurred_at >= coalesce(a.ready_at, a.created_at) - interval '1 day'
        and not exists (
          select 1
            from sheet_rows r
            join sheets sh on sh.id = r.sheet_id
            join sheet_domain_statuses st on st.domain_id = sh.domain_id and st.code = r.values->>'estado'
           where r.order_id = p.order_id
             and r.values->>'fecha' > ov.fecha
             and st.effect in ('devolucion', 'anulacion', 'sin_salida')
        )
   )
   select coalesce(st.name, 'TOTAL') as tienda, count(*) as cajas,
          count(*) filter (where t.rider = 'alexis') as alexis,
          count(*) filter (where t.rider = 'propio') as propio,
          min(t.fecha) as desde, max(t.fecha) as hasta
     from target t
     join stores st on st.id = t.store_id
    group by rollup (st.name)
    order by st.name nulls last;
   ```

   **Comprobación después** (solo lectura): `eventos_0270` = `salidas_0270` =
   el `NOTICE`, `con_fecha_rara` = 0 y el conteo previo, otra vez, en 0.
   Cuando el barrido o `mom-v1.31` los recalculen, los pedidos están en «Por
   cerrar · Pendiente de liquidación» y `desfasados` baja a 0:

   ```sql
   -- 1) Lo que escribió: tantas salidas como eventos, y el conteo previo en 0.
   select (select count(*) from order_events e
            where e.kind = 'route_output_filled' and e.payload->>'backfill' = 'true'
              and e.payload ? 'rider' and e.courier = 'propio') as eventos_0270,
          (select count(*) from shipments s
            where s.created_via = 'cuaderno_gf' and s.courier = 'propio' and s.delivery_status = 'entregado'
              and exists (select 1 from order_events e where e.shipment_id = s.id and e.kind = 'route_output_filled'
                           and e.payload->>'backfill' = 'true')) as salidas_0270,
          (select count(*) from shipments s
            where s.created_via = 'cuaderno_gf'
              and (s.closed_at is null or s.dispatched_at is distinct from s.closed_at
                   or to_char(s.closed_at at time zone 'UTC', 'HH24:MI') <> '17:00')) as con_fecha_rara;
   -- 2) Dónde quedaron los pedidos, cuando el barrido (o mom-v1.31) los recalcule:
   --    Por cerrar · Pendiente de liquidación; «desfasados» baja a 0.
   select om.macro_stage, om.macro_substage, count(*) as pedidos,
          count(*) filter (where s.updated_at > om.recomputed_at) as desfasados
     from shipments s
     join order_master om on om.order_id = s.order_id
    where s.created_via = 'cuaderno_gf'
      and exists (select 1 from order_events e where e.shipment_id = s.id and e.kind = 'route_output_filled'
                   and e.payload->>'backfill' = 'true')
    group by 1, 2
    order by 3 desc;
   ```

2. **El código.** Desde aquí, «Aplicar al Master» de Liquidaciones 2 y la carga
   histórica (`scripts/apply-cuaderno-history-to-master.ts`) rellenan la caja
   al aplicar la entrega (`lib/own-salida.ts`), con las mismas condiciones
   (también la de `cuaderno_contradicho`: una fila posterior de cualquier hoja
   que lo da por devuelto, anulado o sin salida lo deja para revisar). Las dos
   acotan a hoy una fecha futura del cuaderno.
   `scripts/rollback-master-backfill.ts` no deshace ese relleno.
3. **Grupo GF cobra lo de su Tarifario.** El costo logístico de «propio» sale
   de `logistics_district_tariffs` (Grupo GF Courier › Tarifario), no de
   `cost_tariffs`: la tarifa del distrito vigente el día del costo (el último
   movimiento, como con cualquier courier), la del contrato de la tienda si la
   hay, por el primer intento y cada intento adicional de sus propias salidas
   (no los de Aliclik o Swayp; hoy solo el primero), sin devolución aparte. El
   Master lee con la clave de servicio `logistics_providers` (código
   `grupo-gf-courier`),
   `logistics_service_agreements` y `logistics_district_tariffs` (0134 y 0136,
   ya en producción) y las recuerda cinco minutos por instancia, como
   `cost_tariffs`; una lectura que falla no se recuerda y el aviso dice «No se
   pudo leer…». Los demás couriers no cambian.
4. **`MOM_RESOLUTION_VERSION` sube a `mom-v1.31`**: el cron recalcula poco a
   poco todo el Master. Para «propio», `logistics_cost` pasa a la tarifa del
   distrito si su último movimiento es del 31-08-2026 en adelante (las 44
   tarifas rigen desde ese día) y queda vacío si es anterior, si el distrito no
   se reconoce o si no tiene tarifa. Los S/ 0 viejos de «propio» desaparecen.
   Un pedido de Grupo GF cuyo último movimiento es anterior al 31-08-2026 sigue
   «falta tarifa» (el aviso nombra ese día y desde cuándo rige la del
   distrito) y no se concilia mientras su último movimiento siga antes de esa
   fecha: la pantalla del Tarifario no abre vigencias anteriores a la que rige
   (`saveDistrictTariff`), y cubrir esos días es una decisión del owner que
   pediría un cambio de datos. Pero cualquier movimiento posterior del pedido
   («Observar liquidación», un comentario, el relleno de la 0270) lleva el día
   del costo a ese día: toma la tarifa vigente entonces y el siguiente
   «Conciliar liquidación» pasa. Si eso vale o el bloqueo tiene que aguantar
   hasta que el owner decida, es punto suyo (MOM §14).

   **Qué mirar después** (solo lectura, cuando termine el barrido):

   ```sql
   select macro_version, (logistics_cost is not null) as con_costo, count(*)
     from order_master
    where coverage = 'lima' and macro_stage = 'por_cerrar'
      and 'pendiente_liquidacion' = any(macro_reasons)
      and (current_courier = 'propio' or delivered_courier = 'propio' or last_courier = 'propio'
           or exists (select 1 from unnest(dispatched_with) c where c = 'gf' or c like 'gf:%'))
    group by 1, 2
    order by 1, 2;
   ```

   Con `mom-v1.31`, para «propio» quedan con costo los que se movieron por
   última vez del 31-08-2026 en adelante y tienen distrito con tarifa, y sin él
   los demás. Medido el 22-10-2026 por último movimiento: de los 2.833 pedidos
   de Grupo GF en «Pendiente de liquidación», 1.044 son del 31-08-2026 en
   adelante (esperado: con costo, salvo distrito sin tarifa) y 1.789 anteriores
   (esperado: sin costo). Hoy los 2.833 muestran S/ 0 y ninguno se concilia
   (Costos no tiene tarifas de «propio»). Los ~575 de la 0270 se suman a los
   que tienen costo si su distrito tiene tarifa: su último movimiento es el día
   en que se aplicó.

**Marcha atrás.** Para la tarifa basta revertir el código: las filas en
`mom-v1.31` no coinciden con la versión anterior y el cron las vuelve a
calcular con `cost_tariffs`. La 0270 no se deshace sola: las salidas
rellenadas se reconocen por su `route_output_filled` con
`payload.backfill = true`.

### 23-10-2026 · Tiendas con su app propia de Shopify (0271, MOM §36)

Conectar «Súper Human Perú» con la app que su propia organización de Shopify
creó en el Dev Dashboard («app propia»): Shopify ya no deja crear apps
personalizadas en el admin, y la app pública «Kapta» no está revisada. La app
propia pide su token con su Client ID y su Client secret (*client credentials
grant*) y cada token dura ~24 h; Kapta lo renueva cada hora (cron) y antes de
usarlo.

**Kenku y Aurela no cambian.** Siguen con la app interna, su token y sus
webhooks; las tiendas `clientes`, igual. Nada de esto las desconecta, les
registra webhooks ni les cambia el token, y la 0271 no actualiza ninguna fila.
Sin variables de entorno nuevas: el Client ID y el Client secret son de cada
tienda, se escriben en Kapta y nunca van a Vercel, al chat ni al repositorio.

1. **Migración `0271_shopify_app_propia.sql`, a mano y ANTES del código.**
   Amplía `stores_shopify_app_check` a `('interna', 'clientes', 'propia')`;
   añade `stores.shopify_client_id`, `shopify_client_secret_enc` (cifrado como
   los demás `*_enc`), `shopify_token_expires_at`, `shopify_token_renewed_at`,
   `shopify_token_error`, `shopify_token_retry_at` (el freno de la renovación
   al usar), `shopify_webhook_secret_prev_enc` (el Client secret anterior tras
   rotarlo, cifrado) y `shopify_webhook_secret_prev_set_at`; y pone
   `stores_own_app_columns_check` (esas ocho columnas solo tienen valor en una
   tienda `propia`) y `stores_own_app_shop_uniq` (un dominio, una sola tienda
   con app propia).
   Sin grants nuevos: la fila la protege la RLS de siempre. Sin ella, la
   conexión con app propia responde «falta la migración 0271» y el cron
   contesta `sin_migracion`; las tiendas de hoy siguen igual.

   **Antes** (solo lectura; anotar la huella):

   ```sql
   -- a) Un solo CHECK de la lista de apps, el de la 0249: 'interna' y 'clientes'.
   select conname, pg_get_constraintdef(oid)
     from pg_constraint
    where conrelid = 'stores'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%shopify_app%';
   -- b) Tiendas por app y estado (Kenku Peru y Aurela: interna, active).
   select shopify_app, status, count(*) from stores group by 1, 2 order by 1, 2;
   -- c) La huella de lo que la 0271 promete no tocar (sin mostrar secretos).
   select md5(string_agg(concat_ws('|', id, name, shopify_domain, shopify_app, status,
                                   md5(coalesce(shopify_token_enc, '')),
                                   md5(coalesce(shopify_webhook_secret_enc, '')),
                                   shopify_uninstalled_at), ',' order by id)) as huella
     from stores;
   ```

   **Aplicar.** Toma un momento el candado exclusivo de `stores` (cambia dos
   CHECK y crea un índice). Mientras lo espera, todo lo que lee `stores` hace
   cola detrás: cada consulta del dashboard y cada webhook de Kenku y Aurela.
   Por eso el `lock_timeout` es corto, **3 s**: si una consulta larga tiene la
   tabla, la migración se corta sola (`canceling statement due to lock
   timeout`), no cambia nada, y se vuelve a correr el mismo bloque unos
   segundos después, las veces que haga falta:

   ```bash
   psql "$DATABASE_URL" <<'SQL'
   begin;
   set local lock_timeout = '3s';
   \i db/migrations/0271_shopify_app_propia.sql
   commit;
   SQL
   ```

   **Después** (solo lectura):

   ```sql
   -- 1) Las piezas nuevas: el CHECK con 'interna', 'clientes' y 'propia',
   --    stores_own_app_columns_check y el índice parcial.
   select conname, pg_get_constraintdef(oid)
     from pg_constraint
    where conrelid = 'stores'::regclass
      and conname in ('stores_shopify_app_check', 'stores_own_app_columns_check');
   select indexdef from pg_indexes where tablename = 'stores' and indexname = 'stores_own_app_shop_uniq';
   -- 2) Ninguna tienda cambió: la huella (c) tiene que dar lo mismo que antes.
   --    Si no, comparar fila por fila: una desinstalación o una reconexión en
   --    medio también la mueve.
   -- 3) Las columnas nuevas, vacías en todas (0 hasta conectar la primera propia).
   select count(*) from stores
    where shopify_client_id is not null or shopify_client_secret_enc is not null
       or shopify_token_expires_at is not null or shopify_token_renewed_at is not null
       or shopify_token_error is not null or shopify_token_retry_at is not null
       or shopify_webhook_secret_prev_enc is not null or shopify_webhook_secret_prev_set_at is not null;
   ```

   Correrla otra vez no hace nada: no vuelve a validar la tabla ni toca filas.

2. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward). Trae el cron `/api/cron/shopify-own-app-tokens` en
   `vercel.json`, cada hora, protegido con `CRON_SECRET` como los demás.
   Mientras no haya una tienda propia no renueva nada. Comprobar en Vercel →
   Crons que aparece, y que una llamada sin el secreto responde 401.

3. **Conectar «Súper Human Perú».**
   - En la organización de Shopify de la tienda → Dev Dashboard: crear la app,
     darle los alcances `read_orders`, `read_draft_orders`,
     `write_draft_orders`, `read_products`, `read_customers` y `write_orders`
     (los de `SHOPIFY_CLIENT_APP_SCOPES`), publicar la versión e instalarla en
     la tienda. Revisar que tenga acceso a los datos protegidos de clientes
     (nombre, teléfono, dirección y correo): si los pedidos llegan sin datos
     del comprador, es eso.
   - En Kapta: «Conectar con app propia de Shopify» (el primer formulario de
     «Conectar tienda»; **no** el de «Crear tienda con token de Admin API»),
     con el dominio `*.myshopify.com`, el Client ID, el Client secret y la
     organización. Copiar el secreto directo del Dev Dashboard al campo; nunca
     por chat. Si dice que la tienda ya está en Kapta, no se tocó nada: mirar
     con la consulta de abajo (sin filtrar por app) qué fila tiene ese dominio.
     Si dice que «ya está en esta organización, sin acceso a Shopify», es el
     paso 5.
   - Si Kapta dice que faltan alcances, añadirlos en una versión nueva de la
     app, instalarla otra vez y volver a conectar.

   **Qué mirar después:**

   ```sql
   select name, shopify_app, status, shopify_client_id is not null as con_client_id,
          shopify_token_expires_at, shopify_token_renewed_at, shopify_token_error
     from stores
    where shopify_app = 'propia';
   ```

   Recién conectada: `active`, vencimiento a ~24 h y sin error. Unas 12 h
   después el cron la renueva: `shopify_token_renewed_at` avanza y el
   vencimiento vuelve a quedar a ~24 h. Un `shopify_token_error` que no se
   borra en la hora siguiente es un problema de la app (secreto rotado, app
   desinstalada, alcances quitados): el texto dice cuál. Si el texto son
   permisos que faltan, el token se renovó igual (Ajustes lo titula «Faltan
   permisos en la app»). Y otra vez la huella (c) y el conteo (b) de las
   tiendas `interna` y `clientes`: no cambian.

4. **Rotar el Client secret de una tienda propia** (cuando haga falta, MOM
   §36.4), en este orden: rotarlo en el Dev Dashboard; pegar el nuevo en
   Ajustes → Shopify → «Credenciales de la app» → «Probar y guardar»; revocar
   el anterior en el Dev Dashboard; y pulsar «Ya revoqué el secreto anterior».
   Mientras tanto Kapta acepta los webhooks de pedidos y borradores firmados
   con el anterior, hasta 48 h; un `app/uninstalled` firmado solo con el
   anterior se rechaza con 401 y la tienda sigue activa (MOM §36.4). Si se
   cambia el Client ID (otra app), Kapta registra los webhooks de la nueva:
   después, desinstalar la anterior de la tienda.

5. **Si al conectar Kapta dice que la tienda «ya está en esta organización,
   sin acceso a Shopify»** (MOM §36.2): alguien la creó con «Crear tienda con
   token de Admin API» y quedó `interna` sin token. «Conectar con app propia»
   no la toca; la convierte soporte, a mano, y solo esa fila:

   ```sql
   -- a) La fila (solo lectura): de esa organización, interna y sin token.
   select id, org_id, name, shopify_app, status, shopify_token_enc is null as sin_token
     from stores
    where lower(shopify_domain) = lower('<tienda>.myshopify.com');
   -- b) Pasarla a app propia (el id de a).
   update stores set shopify_app='propia' where id='<id>' and shopify_app='interna' and shopify_token_enc is null;
   ```

   Tiene que decir `UPDATE 1`. `UPDATE 0` es que la fila tiene token o ya no
   es `interna`: no seguir (Kenku y Aurela tienen token, así que el `where`
   nunca las toma). Si falla por `stores_own_app_shop_uniq`, ya hay otra
   tienda propia con ese dominio: no seguir. Después, en Kapta, alguien con
   «Administrar tiendas»: Ajustes de esa tienda → Shopify → «Credenciales de
   la app» → el Client ID y el Client secret → «Probar y guardar». Pide el
   token, guarda las credenciales y, si la tienda está activa o en pausa,
   registra sus webhooks (pedidos, borradores y `app/uninstalled`) y dice
   «Credenciales probadas y guardadas, y los webhooks registrados»: no hay app
   anterior, no se desinstala nada; si está deshabilitada, el aviso dice que
   se active y se re-registren. Luego
   «Sincronizar ahora». Entre el `update` y «Probar y guardar», el cron puede
   anotar «Faltan el Client ID o el Client secret…» en `shopify_token_error`:
   se borra al guardar. Comprobar con la consulta de «Qué mirar después» del
   paso 3.

**Marcha atrás.** Revertir el código basta: las tiendas propias dejan de
renovar y su token vence en menos de 24 h; Kenku, Aurela y las tiendas
`clientes` no lo notan. La 0271 puede quedarse: con las columnas vacías y el
CHECK más amplio no cambia nada para ellas. Si hubiera que quitarla, primero
el código, y solo con `select count(*) from stores where shopify_app = 'propia'`
en 0:

```sql
begin;
alter table stores drop constraint if exists stores_own_app_columns_check;
drop index if exists stores_own_app_shop_uniq;
alter table stores drop constraint stores_shopify_app_check;
alter table stores add constraint stores_shopify_app_check check (shopify_app in ('interna', 'clientes'));
alter table stores
  drop column shopify_client_id,
  drop column shopify_client_secret_enc,
  drop column shopify_token_expires_at,
  drop column shopify_token_renewed_at,
  drop column shopify_token_error,
  drop column shopify_token_retry_at,
  drop column shopify_webhook_secret_prev_enc,
  drop column shopify_webhook_secret_prev_set_at;
commit;
```

### 23-10-2026 · La salida de Urpi lleva el día de la entrega, y las cajas viejas de Urpi (0272)

MOM §30.11 y §4. Sin variables de entorno, RPC ni crons nuevos.
`MOM_RESOLUTION_VERSION` **no** sube (`mom-v1.31`): el resolver no cambia, y los
pedidos que toca la 0272 se recalculan por el desfase.

1. **El código.** Al rellenar la caja «por definir» como salida de Urpi
   (`urpiSalidaRow`, `lib/urpi-salida.ts`) escribe también `closed_at` = el día
   de la fila más reciente de Urpi del pedido —la «Entregado» de la que sale la
   entrega del Master— a las 17:00Z. Hasta aquí no lo escribía y el Master
   tomaba como día de la entrega el del relleno. Si esa fila no trae fecha, la
   salida se rellena sin `closed_at`, como antes.
2. **Migración `0272_urpi_salida_fecha.sql`, a mano y DESPUÉS del código.**
   **Ya aplicada en producción el 23-10-2026**, con el código ya desplegado
   (conteos previos 107 y 32; después, las 139 salidas de Urpi con el día del
   reporte en el Master, 32 eventos `route_output_filled` y los 32 pedidos
   fuera de «Salida adicional activa»: 31 en «Pendiente de liquidación» y 1 en
   «Recogido sin pago completo»). Después, para que ninguna salida
   nueva de Urpi quede sin `closed_at` entre una cosa y otra (si se aplica
   antes, correrla otra vez tras el despliegue completa las que se rellenaron en
   medio). Es un relleno de datos, no de esquema, en dos pasos:
   1. a las salidas `created_via = urpi_report` entregadas y sin `closed_at`,
      `closed_at` = el día de la fila más reciente de Urpi del pedido a las
      17:00Z, si esa fila es «Entregado» y tiene fecha. Sin evento: no
      sobrescribe ningún hecho (estaba vacío) y la salida ya tiene el
      `route_output_filled` de su relleno;
   2. la caja «por definir» de los pedidos que Urpi entregó y el marcado
      automático no alcanzó (antes de la ventana de 60 días) pasa a salida de
      Urpi entregada, con la regla del botón (`planUrpiSalida`: última fila
      «Entregado» con fecha, ninguna salida de Urpi entregada, la «por definir»
      de ruta manual como única salida viva, pendiente, en la empresa y nunca
      transferida) y solo si el pedido está entregado en Kapta y no anulado en
      Shopify. Escribe lo mismo que el código (courier `urpi`, `created_via` y
      `delivered_source` `urpi_report`, la guía `MOM-<pedido>-URPI-<id>`,
      `dispatched_at` = el primer intento y `closed_at` = la entrega, a las
      17:00Z), con las guardas del UPDATE de `writeCourierGuide`, y un
      `route_output_filled` por salida con `payload` {outputCode,
      previousCourier, backfill, urpi_row, fecha}. Conserva consecutivo,
      `output_code`, QR, preparación y custodia, y **no cierra ninguna
      liquidación**.

   Sin `drop` ni `begin`/`commit`; correrla otra vez escribe 0 filas. Quien la
   aplica pone la transacción y el freno:

   ```bash
   psql "$DATABASE_URL" <<'SQL'
   begin;
   set local lock_timeout = '15s';
   \i db/migrations/0272_urpi_salida_fecha.sql
   commit;
   SQL
   ```

   Da dos `NOTICE`: «0272: N salida(s) de Urpi con el día de la entrega» tiene
   que dar el conteo previo 1, y «0272: N caja(s) «por definir» pasaron a
   salida de Urpi entregada», el `se_rellenan` del conteo previo 2.

   **Conteo previo 1** (solo lectura; el 23-10-2026, **107**, con días del
   reporte del 24-08 al 21-10-2026). Es el mismo filtro del paso 1. Si sale
   más, son salidas que el código viejo rellenó desde el 23-10; si sale menos,
   salidas cuya última fila de Urpi ya no es «Entregado» con fecha (un intento
   posterior) o que alguien cerró a mano: revisar la diferencia antes de
   aplicar:

   ```sql
   with latest as (
     select distinct on (r.order_id) r.order_id, r.result_code, r.report_date
       from urpi_report_rows r
      where r.order_id is not null
      order by r.order_id, r.urpi_row desc
   )
   select count(*) as salidas, min(l.report_date) as desde, max(l.report_date) as hasta
     from shipments s
     join latest l on l.order_id = s.order_id
    where s.created_via = 'urpi_report'
      and s.delivery_status = 'entregado'
      and s.closed_at is null
      and l.result_code = 'entregado'
      and l.report_date is not null;
   ```

   **Conteo previo 2** (solo lectura; el 23-10-2026, **32**, reportes del
   10-08 al 22-08-2026; `cajas` = `se_rellenan`). Es el mismo filtro del paso 2.
   El `NOTICE` tiene que dar `se_rellenan`; si es menor que `cajas`, la
   diferencia son cajas con el courier escrito distinto o cuya guía ya existe,
   que tampoco rellena el código y se miran a mano. Si sale distinto de 32, son
   cambios de datos desde el 23-10 (cajas pasadas con el botón, anuladas o
   despachadas a mano, intentos nuevos de Urpi): revisar la diferencia antes de
   aplicar:

   ```sql
   with latest as (
     select distinct on (r.order_id) r.order_id, r.urpi_row, r.result_code, r.report_date
       from urpi_report_rows r
      where r.order_id is not null
      order by r.order_id, r.urpi_row desc
   ),
   first_try as (
     select r.order_id, min(r.report_date) as first_on
       from urpi_report_rows r
      where r.order_id is not null
        and r.report_date is not null
      group by r.order_id
   ),
   pop as (
     select om.order_id, om.store_id, om.order_name, l.urpi_row, l.report_date as delivered_on, f.first_on
       from latest l
       join first_try f on f.order_id = l.order_id
       join order_master om on om.order_id = l.order_id
       join orders o on o.id = om.order_id
      where l.result_code = 'entregado'
        and l.report_date is not null
        and om.general_status = 'entregado'
        and o.cancelled_at is null
        and not exists (select 1 from shipments y where y.order_id = om.order_id and y.courier = 'urpi' and y.delivery_status = 'entregado')
   ),
   live as (
     select x.id, x.order_id, x.courier, x.created_via, x.delivery_status, x.custody_state, x.custody_transferred_at,
            count(*) over (partition by x.order_id) as n_live
       from shipments x
       join pop p on p.order_id = x.order_id
      where x.delivery_status in ('pendiente', 'en_ruta')
        and x.returned_at is null
        and coalesce(x.custody_state, '') <> 'devuelto'
   ),
   target as (
     select p.*, l.id as shipment_id, l.courier,
            -- `manualRouteGuideCode(order_name, id, 'urpi')` (lib/shipment-output.ts).
            'MOM-' || coalesce(
              nullif(regexp_replace(regexp_replace(upper(regexp_replace(btrim(coalesce(p.order_name, '')), '^#+', '')),
                                                   '[^A-Z0-9_-]+', '', 'g'), '_+', '-', 'g'), ''),
              upper(left(l.id::text, 8))
            ) || '-URPI-' || upper(left(l.id::text, 8)) as guide_code
       from pop p
       join live l on l.order_id = p.order_id
      where l.n_live = 1
        and lower(btrim(l.courier)) = 'por_definir'
        and l.created_via = 'mom_manual_route'
        and l.delivery_status = 'pendiente'
        and coalesce(l.custody_state, 'empresa') = 'empresa'
        and l.custody_transferred_at is null
   )
   -- `cajas`: la regla de `planUrpiSalida`; `se_rellenan`: además las guardas
   -- del UPDATE (courier escrito tal cual y guía sin usar), lo que da el NOTICE.
   select coalesce(st.name, 'TOTAL') as tienda, count(*) as cajas,
          count(*) filter (where t.courier = 'por_definir'
                             and not exists (select 1 from shipments z where z.courier = 'urpi' and z.guide_code = t.guide_code)) as se_rellenan,
          min(t.delivered_on) as desde, max(t.delivered_on) as hasta
     from target t
     join stores st on st.id = t.store_id
    group by rollup (st.name)
    order by st.name nulls last;
   ```

   **Comprobación después** (solo lectura): `eventos_0272` = `cajas_0272` = el
   segundo `NOTICE`, `sin_dia_o_raras` = 0 (si no, son salidas de Urpi cuya
   última fila no es «Entregado» con fecha, que el paso 1 no toca) y los dos
   conteos previos, otra vez, en 0 (el segundo, en `se_rellenan`). Cuando el barrido los recalcule, `desfasados` baja a 0, el día de la
   entrega del Master es el del reporte y las 32 cajas están en «Por cerrar ·
   Pendiente de liquidación» (o donde las lleve su liquidación), ninguna en
   «Salida adicional activa»:

   ```sql
   -- 1) Lo que escribió.
   select (select count(*) from order_events e
            where e.kind = 'route_output_filled' and e.courier = 'urpi'
              and e.payload->>'backfill' = 'true' and e.payload ? 'urpi_row') as eventos_0272,
          (select count(*) from shipments s
            where s.created_via = 'urpi_report' and s.courier = 'urpi' and s.delivery_status = 'entregado'
              and exists (select 1 from order_events e where e.shipment_id = s.id and e.kind = 'route_output_filled'
                           and e.payload->>'backfill' = 'true' and e.payload ? 'urpi_row')) as cajas_0272,
          (select count(*) from shipments s
            where s.created_via = 'urpi_report' and s.delivery_status = 'entregado'
              and (s.closed_at is null or to_char(s.closed_at at time zone 'UTC', 'HH24:MI') <> '17:00'
                   or s.dispatched_at > s.closed_at)) as sin_dia_o_raras;
   -- 2) Dónde quedaron, cuando el barrido los recalcule: «desfasados» baja a 0
   --    y «dia_del_reporte» = «pedidos».
   select (exists (select 1 from order_events e where e.shipment_id = s.id and e.kind = 'route_output_filled'
                    and e.payload->>'backfill' = 'true' and e.payload ? 'urpi_row')) as caja_0272,
          om.macro_stage, om.macro_substage, count(*) as pedidos,
          count(*) filter (where s.updated_at > om.recomputed_at) as desfasados,
          count(*) filter (where om.delivered_at = s.closed_at) as dia_del_reporte
     from shipments s
     join order_master om on om.order_id = s.order_id
    where s.created_via = 'urpi_report' and s.delivery_status = 'entregado'
    group by 1, 2, 3
    order by 1, 4 desc;
   ```

**Qué cambia en el Master.** El `delivered_at` de esos pedidos pasa del día del
relleno al del reporte de Urpi, y «Liquidación vencida» (Urpi, a los 3 días,
§17.1) se mide desde ese día: una entrega sin liquidar puede pasar a vencida
antes de lo que mostraba. Las 32 cajas dejan «Salida adicional activa». El
`UPDATE` (y en el paso 2, su evento) mueve el último movimiento —el día al que
se imputa el costo, §14— al día en que se aplica, como en la 0270: si Urpi
tiene tarifa en Costos › Costos logísticos, se toma la vigente ese día (el
16-10-2026 no tenía ninguna). Por lo mismo, los pedidos cuya última señal era de
antes del corte salen de «Sin movimiento por 60 días» (§17.1) sin que nadie los
haya trabajado. Quedan fuera, como en el flujo de Urpi, los 13
pedidos con la misma caja que no están entregados en Kapta (12 anulados en
Shopify).

**Marcha atrás.** Revertir el código solo hace que los rellenos nuevos vuelvan a
salir sin `closed_at`. La 0272 no se deshace sola: las cajas del paso 2 se
reconocen por su `route_output_filled` con `payload.backfill = true` y
`payload.urpi_row`; las fechas del paso 1 no llevan rastro propio (estaban
vacías y el código las escribe igual desde este cambio).

### 23-10-2026 · Historial de Shopify (0273, MOM §37)

Archivo de consulta con los pedidos y clientes de Shopify de antes de Kapta,
subidos desde las exportaciones CSV de Shopify. No toca `orders`, el Master ni
`MOM_RESOLUTION_VERSION`. Sin variables de entorno nuevas.

**En producción ya está aplicada (23-10-2026, SQL por partes).** Se corrió en
cuatro tandas (tablas, RLS, políticas y `grant`) y sin los `drop policy if
exists`, que no hacían nada porque las políticas aún no existían. No figura en
el historial de migraciones de Supabase. Comprobada el mismo día: las tres
tablas con RLS, sus índices y una política de lectura cada una. No hace falta
volver a correrla.

1. **Migración `0273_shopify_history.sql`** antes del código: crea
   `shopify_history_files`, `shopify_history_orders` y
   `shopify_history_customers`, con RLS de lectura por tienda. Solo crea; es
   idempotente. Si el código llega antes, la pantalla falla al leer y la subida
   contesta «No se pudo registrar el archivo»; no se pierde nada.
2. **Bucket** `shopify-history` (privado): lo crea la primera subida con el
   service role. No hace falta crearlo a mano.
3. **Comprobar:** `select count(*) from shopify_history_orders;` responde (0 al
   principio) y, después de subir un CSV, `select kind, status, records from
   shopify_history_files order by created_at desc limit 5;`.

### 23-10-2026 · Base de WooCommerce (0274, MOM §38)

Shopify cierra Kenku Perú y Aurela el 28-10-2026 (UTC; se planifica para el
27-10 a las 19:00 de Lima) y las dos pasan a WooCommerce. Esto solo prepara la
base y trae `lib/woocommerce.ts` (cliente REST, firma de webhooks y el mapeador
de un pedido de WooCommerce a la misma fila de `orders`). **Nada lo llama
todavía**: el webhook, la sincronización y «Generar pedido» en WooCommerce
llegan en sus propias entradas.

**Si sale en un mismo despliegue con las dos entradas siguientes** (la 0275 y
la entrada de pedidos del 25-10-2026): aplicar la 0274, después la 0275 y
recién entonces el código, cada migración con su «Antes» y su «Después». En ese
caso sí llegan un cron (`/api/cron/invoice-snapshots`, 29 en `vercel.json`) y
la ruta `/api/webhooks/woocommerce/<storeId>`: «nada lo llama todavía» y «sin
crons ni rutas nuevas» valen solo si esta entrada sale sola.

**Kenku y Aurela no cambian.** Siguen en Shopify con su token, sus webhooks, su
sincronización, «Generar pedido» y sus comprobantes, exactamente igual. La 0274
no actualiza ninguna fila: todas las tiendas nacen `platform = 'shopify'` sin
nada de WooCommerce, y todos los pedidos y borradores, `'shopify'`. El código de
Shopify no escribe la plataforma. Sin variables de entorno nuevas: las claves de
WooCommerce son de cada tienda, se guardan cifradas en `stores` y nunca van a
Vercel, al chat ni al repositorio.

1. **Migración `0274_woocommerce_base.sql`, a mano y ANTES del código.**
   **Ya aplicada en producción** (comprobado el 25-10-2026 con consultas de
   solo lectura: las nueve columnas de `stores`, `orders.platform` y
   `draft_orders.platform` en `information_schema.columns`, los seis CHECK
   validados y los dos índices únicos). No hace falta volver a correrla.
   Añade `stores.platform` (`'shopify'` | `'woocommerce'`, por defecto
   `'shopify'`), `woo_site_url`, `woo_site_key`, `woo_consumer_key_enc`,
   `woo_consumer_secret_enc`, `woo_webhook_secret_enc` (cifrados como los demás
   `*_enc`), `woo_last_error`, `platform_switched_at` y `woo_intake_from` (el
   piso de la entrada de pedidos, MOM §38.11); `orders.platform` y
   `draft_orders.platform` (por defecto `'shopify'`); los CHECK
   `stores_woo_platform_check` (pasar a WooCommerce exige la dirección, la clave
   del sitio y las dos claves de la API), `stores_woo_site_key_check` y
   `stores_woo_site_url_check`; y los índices únicos parciales
   `stores_woo_site_key_uniq` y `stores_woo_site_url_uniq`. No toca
   `shopify_domain`. Sin grants nuevos: la fila la protege la RLS de siempre.

   **Antes** (solo lectura; anotar la huella y los conteos):

   ```sql
   -- a) Tiendas por app y estado (Kenku Peru y Aurela: interna, active).
   select shopify_app, status, count(*) from stores group by 1, 2 order by 1, 2;
   -- b) La huella de lo que la 0274 promete no tocar (sin mostrar secretos).
   select md5(string_agg(concat_ws('|', id, name, shopify_domain, shopify_app, status,
                                   md5(coalesce(shopify_token_enc, '')),
                                   md5(coalesce(shopify_webhook_secret_enc, ''))), ',' order by id)) as huella
     from stores;
   -- c) Cuántos pedidos y borradores hay (el tamaño de lo que se recorre).
   select (select count(*) from orders) as pedidos, (select count(*) from draft_orders) as borradores;
   ```

   **Aplicar.** Kenku y Aurela escriben en `orders` todo el tiempo y la RLS
   lee `stores` en cada consulta del panel, así que la 0274 está hecha de pasos
   cortos que se corren **cada uno en su propia transacción** (psql en modo
   autocommit: **sin `begin`/`commit`**). `orders.platform` y
   `draft_orders.platform` nacen sin CHECK (solo cambia el catálogo: no se
   recorre ni se reescribe la tabla); su CHECK entra `not valid` y se valida
   aparte, con un candado (`SHARE UPDATE EXCLUSIVE`) que no frena lecturas ni
   escrituras; lo de `stores` va al final. Cada paso toma el candado exclusivo
   de UNA tabla por un instante y lo suelta al terminar ese paso.

   El `lock_timeout` de **3 s corta cada espera, no el total**: si una consulta
   larga tiene la tabla, ese paso espera a lo más 3 s (y mientras espera, lo que
   llega a esa tabla hace cola detrás, también los webhooks de Kenku y Aurela),
   se corta solo (`canceling statement due to lock timeout`) y psql para ahí
   (`ON_ERROR_STOP`). Los pasos anteriores quedan hechos; volver a correr el
   mismo bloque unos segundos después termina el trabajo. Cada paso mira antes
   si ya está hecho, así que **volver a correrla no toma ningún candado
   exclusivo** ni vuelve a validar las tablas. Mejor fuera de las horas de más
   pedidos:

   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
   set lock_timeout = '3s';
   \i db/migrations/0274_woocommerce_base.sql
   SQL
   ```

   **Después** (solo lectura):

   ```sql
   -- 1) Las piezas nuevas.
   select conrelid::regclass, conname, pg_get_constraintdef(oid)
     from pg_constraint
    where conname in ('stores_platform_check', 'orders_platform_check', 'draft_orders_platform_check',
                      'stores_woo_platform_check', 'stores_woo_site_key_check', 'stores_woo_site_url_check');
   select indexname, indexdef from pg_indexes
    where tablename = 'stores' and indexname in ('stores_woo_site_key_uniq', 'stores_woo_site_url_uniq');
   -- 2) Ninguna tienda cambió: la huella (b) da lo mismo que antes.
   -- 3) Todo nace en Shopify: las tres consultas dan 0.
   select count(*) from stores
    where platform <> 'shopify' or woo_site_url is not null or woo_site_key is not null
       or woo_consumer_key_enc is not null or woo_consumer_secret_enc is not null
       or woo_webhook_secret_enc is not null or woo_last_error is not null or platform_switched_at is not null
       or woo_intake_from is not null;
   select count(*) from orders where platform <> 'shopify';
   select count(*) from draft_orders where platform <> 'shopify';
   -- 4) Los tres CHECK de la plataforma, validados (convalidated = true).
   select conname, convalidated from pg_constraint
    where conname in ('stores_platform_check', 'orders_platform_check', 'draft_orders_platform_check');
   ```

   Si el paso de VALIDATE se cortó, el (4) dice `false`: volver a correr el
   bloque de arriba. Correrla otra vez no hace nada: no toma candados
   exclusivos, no vuelve a validar las tablas ni toca filas.

2. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward). Sin crons ni rutas nuevas. Kenku y Aurela no lo notan.

3. **Lo que NO se hace en este paso.** No se guardan todavía claves de
   WooCommerce ni se cambia `platform`: eso va con el webhook y la
   sincronización, contra una **rama de Supabase** y la tienda de prueba, nunca
   contra producción (los pedidos de prueba entrarían al Master). Cuando toque,
   la clave del sitio (`woo_site_key`, por ejemplo `kp` y `aur`) se fija antes
   del primer pedido y no se cambia después: va dentro del id de cada pedido
   (`wc-kp-1532`). El secreto de los webhooks lo genera Kapta en hexadecimal
   (WooCommerce le aplica `wp_specialchars_decode` antes de firmar). Nunca se
   apaga Shopify con `status = 'disabled'`.

**Marcha atrás.** Revertir el código basta: nada lo llama. La 0274 puede
quedarse: con todo en `'shopify'` y las columnas vacías no cambia nada. Si
hubiera que quitarla, primero el código, y solo con
`select count(*) from orders where platform <> 'shopify'` en 0 y ninguna
tienda con `woo_site_url`:

```sql
begin;
set local lock_timeout = '3s';
drop index if exists stores_woo_site_key_uniq;
drop index if exists stores_woo_site_url_uniq;
alter table stores
  drop constraint if exists stores_woo_platform_check,
  drop constraint if exists stores_woo_site_key_check,
  drop constraint if exists stores_woo_site_url_check,
  drop column platform,
  drop column woo_site_url,
  drop column woo_site_key,
  drop column woo_consumer_key_enc,
  drop column woo_consumer_secret_enc,
  drop column woo_webhook_secret_enc,
  drop column woo_last_error,
  drop column platform_switched_at,
  drop column woo_intake_from;
alter table orders drop column platform;
alter table draft_orders drop column platform;
commit;
```

### 23-10-2026 · La foto de los pedidos de Shopify para sus boletas (0275, MOM §35.10)

Shopify cierra Kenku Perú y Aurela el 28-10-2026 (se planifica para el 27-10 a
las 19:00 de Lima). Cada boleta vuelve a leer su pedido en Shopify antes de
emitir; los pedidos vendidos en Shopify se siguen cobrando después. Decisión
del owner (23-10-2026): guardar ahora lo que esa lectura devuelve. El cron
`/api/cron/invoice-snapshots` lo guarda en `order_invoice_snapshots`, y la
boleta lo usa **solo** cuando la tienda ya no tiene token o Shopify contesta
401, 402, 403, 404 o 423 por ella. Con Shopify funcionando, la boleta se lee
en vivo como siempre.

**Kenku y Aurela no cambian mientras Shopify viva.** El cron solo lee pedidos
(los campos de la consulta de la boleta, sin datos de clientas), por lotes con
`nodes(ids: …)` (hasta 25 pedidos por llamada; con los campos de la boleta
caben unos 7 en el tope de 1.000 puntos de una consulta, 1 con un balde de
1.000), cada 2 minutos (en los minutos impares, `1-59/2`, para no arrancar
nunca con el barrido de boletas de los minutos 6, 16, …), hasta 95 s por
pasada y las dos tiendas a la vez. Antes de cada llamada espera a que la
tienda tenga en Shopify el costo del lote **más una reserva: un cuarto del
balde y nunca menos que una boleta (850 puntos)**, y en promedio gasta **a lo
más el 75 % de lo que el balde se repone**: una boleta que se lee mientras
corre la foto (el barrido o «Emitir esta boleta»), el sync, los webhooks y
«Generar pedido» siempre tienen esa reserva y un cuarto de la reposición. Con
un balde de 1.000 eso deja lotes de un pedido; el ritmo casi no cambia (lo pone
la reposición). (La única excepción: con un balde de
1.000, la consulta de un pedido solo —uno con más de 10 líneas, o que el lote
no trajo— pide unos 810 puntos y espera el balde lleno; mientras corre deja
menos de un cuarto.) THROTTLED para la tienda hasta la próxima pasada. Una
foto con el pedido **nunca** se pisa con una lectura que no lo trajo
(`{"order": null}`). Antes del cierre (28-10 00:00 UTC) la boleta nunca usa la
foto mientras la tienda tenga token: un 401/403/423 de Shopify sigue siendo
`lectura_fallida`, como hoy. Las tiendas cliente no se tocan (solo tiendas de
una organización con RUC dado de alta). Sin variables de entorno nuevas.

1. **Requiere la 0274** (`orders.platform`). La 0275 se detiene sin ella
   (`0275: falta la 0274`), antes de crear nada.

2. **Migración `0275_invoice_snapshots.sql`, a mano y ANTES del código.**
   **Ya aplicada en producción** (comprobado el 25-10-2026 con consultas de
   solo lectura: las tres tablas con RLS encendida y las cinco funciones en
   `pg_proc`). No hace falta volver a correrla. Crea
   `order_invoice_snapshots`, `invoice_snapshot_attempts` (las fallas de cada
   pedido) e `invoice_snapshot_leases` (el turno de cada tienda), con RLS
   encendida y sin acceso para `anon` ni `authenticated`, y las funciones
   `invoice_snapshot_candidates`, `invoice_snapshot_put`,
   `invoice_snapshot_failed`, `invoice_snapshot_lease` e
   `invoice_snapshot_release`, solo para `service_role`. No toca ninguna fila.
   Crear las llaves foráneas de la tabla de fotos a `orders` y `stores` toma un
   momento un candado que frena las escrituras en esas tablas (los webhooks de
   Kenku y Aurela hacen cola): por eso corre en modo autocommit (ese candado se
   suelta al terminar esa sentencia, no al final del archivo) y con
   `lock_timeout` de 3 s, que corta cada espera. Si se corta (`canceling
   statement due to lock timeout`), se vuelve a correr el bloque entero: lo
   hecho queda y el resto se completa.

   **Antes** (solo lectura; conteos, sin datos de clientas):

   ```sql
   -- a) La 0274 está: tiene que dar 1.
   select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'orders' and column_name = 'platform';
   -- b) Cuántos pedidos necesitan foto, por tienda (el cron los irá tomando).
   select s.name, count(*) as pedidos
     from orders o
     join stores s on s.id = o.store_id
    where s.status = 'active'
      and s.org_id in (select org_id from invoice_issuers)
      and o.platform = 'shopify' and o.shopify_order_id ~ '^[0-9]+$'
      and o.created_at >= '2026-08-29T00:00:00Z' and o.cancelled_at is null
      and not exists (select 1 from order_invoices i
                       where i.order_id = o.id and i.mode = 'real'
                         and i.status in ('emitiendo', 'emitida', 'en_duda', 'externa'))
    group by 1 order by 1;
   ```

   **Aplicar** (sin `begin`/`commit`):

   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
   set lock_timeout = '3s';
   \i db/migrations/0275_invoice_snapshots.sql
   SQL
   ```

   **Después** (solo lectura):

   ```sql
   -- 1) Las tres tablas con RLS y sin grants para anon ni authenticated (0 filas).
   select relname, relrowsecurity from pg_class
    where oid in ('public.order_invoice_snapshots'::regclass, 'public.invoice_snapshot_attempts'::regclass,
                  'public.invoice_snapshot_leases'::regclass);
   select table_name, grantee, privilege_type from information_schema.role_table_grants
    where table_name in ('order_invoice_snapshots', 'invoice_snapshot_attempts', 'invoice_snapshot_leases')
      and grantee in ('anon', 'authenticated');
   -- 2) Las cinco funciones, sin execute para anon ni authenticated.
   select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
          has_function_privilege('authenticated', p.oid, 'execute') as authenticated
     from pg_proc p
    where p.proname in ('invoice_snapshot_candidates', 'invoice_snapshot_put', 'invoice_snapshot_failed',
                        'invoice_snapshot_lease', 'invoice_snapshot_release');
   -- 3) Vacías hasta que corra el cron.
   select (select count(*) from order_invoice_snapshots) as fotos,
          (select count(*) from invoice_snapshot_attempts) as fallas,
          (select count(*) from invoice_snapshot_leases) as turnos;
   ```

   Correrla otra vez no hace nada.

3. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward). Trae el cron en `vercel.json`, **cada 2 minutos en los
   minutos impares** (`1-59/2 * * * *`), con `maxDuration` 120 (la pasada no
   empieza llamadas nuevas pasados 95 s y termina antes de ~113 s, antes de la
   siguiente) y `CRON_SECRET` como los demás.
   Comprobar en Vercel → Crons que aparece y que una llamada sin el secreto
   responde 401. Fuera de producción no llama a Shopify. Para ver cuánto falta
   sin llamar a Shopify: `GET /api/cron/invoice-snapshots?dry=1` con
   `Authorization: Bearer $CRON_SECRET` (cuenta hasta 600 por tienda). No hace
   falta llamarla a mano: una llamada mientras corre el cron encuentra el turno
   tomado (`ocupada`) y no hace nada.

4. **Cuánto tarda, y seguimiento hasta el 27-10.** El ritmo lo pone el cupo de
   cada tienda en Shopify (cada una tiene el suyo, y las dos corren a la vez):
   la foto gasta a lo más el 75 % de lo que se repone por segundo
   (`restoreRate`), y cada pedido gasta lo que de verdad se leyó (unos 40
   puntos uno de 1 a 3 líneas; Shopify devuelve el resto de los ~135 que cobra
   por adelantado por pedido). Con 95 s de trabajo cada 120 s (30 pasadas por
   hora), simulado con el código real (llamada de 0,7 s + 40 ms por pedido,
   40 ms por escritura en la base):

   | Balde de la tienda (`quota.max` / `quota.restore`) | 40 pts/pedido: por hora · Kenku (9.171) · Aurela (1.865) | 100 pts/pedido: por hora · Kenku · Aurela |
   |---|---|---|
   | 1.000 / 50 por s (plan básico antiguo) | ~2.700 · **3,4 h** · 0,7 h | ~1.100 · **8,5 h** · 1,7 h |
   | 2.000 / 100 por s (plan básico) | ~5.500 · **1,7 h** · 0,3 h | ~2.300 · **3,9 h** · 0,8 h |
   | 4.000 / 200 por s (Advanced) | ~10.700 · **0,9 h** · 0,2 h | ~4.400 · **2,1 h** · 0,4 h |
   | 20.000 / 1.000 por s (Plus) | ~15.800 (lo limita la latencia) · **0,6 h** · 0,1 h | igual |

   Con un balde de 1.000 la foto va de a un pedido por llamada (la reserva es
   una boleta) y las horas son las mismas: las pone la reposición, no el lote.
   Las dos tiendas avanzan a la vez, así que el total es el de Kenku. **El peor
   caso razonable (balde de 1.000 y pedidos de 100 puntos) termina en ~9 h**:
   con el código en producción el 24-10, mucho antes del 27-10 a las 18:00 de
   Lima. Después, el cron solo toma los pedidos nuevos y los que cambian (unos
   300 por día en Kenku y 70 en Aurela), en segundos por pasada.

   **La primera hora**, en Vercel → Logs, la línea `[invoice-snapshots]`: por
   pasada, `orders` (fotos de la pasada), `perMinute` y `ms`; por tienda
   `saved`, `refreshed`, `skipped`, `kept` (fotos con el pedido que se
   conservaron porque Shopify ya no lo devolvió), `failed`, `pending`, `calls`,
   `batch` (pedidos por llamada: la primera de cada pasada lleva uno, y desde
   ahí crece con lo que Shopify dice que pide cada pedido, hasta 25), `points`
   (`requested`: lo que cobró Shopify por adelantado; `actual`: lo que de
   verdad gastó), `quota` (`max`, `restore` y `available` que informó Shopify)
   y por qué paró (`presupuesto`, `cuota` y `ocupada` son normales; `shopify` o
   `tienda_caida`, con su `detail`, ponen el cron en rojo). `orders` por
   pasada × 30 es el ritmo por hora; `points.actual` ÷ (`saved` +
   `refreshed`) son los puntos por pedido. Con eso y `quota`, la fila de la
   tabla que toca. Si el ritmo es menor, mirar `quota.restore`.

   **El avance, en la base** (solo lectura, solo conteos):

   ```sql
   -- a) Por tienda: cuántos faltan (sin foto), cuántas fotos hay que rehacer
   --    (el pedido cambió después), cuántas están al día, cuántos fallaron y
   --    la última foto.
   select s.name,
          count(*) filter (where x.order_id is null and o.cancelled_at is null) as sin_foto,
          count(*) filter (where x.order_id is not null and o.updated_at > x.fetched_at) as foto_vieja,
          count(*) filter (where x.order_id is not null and o.updated_at <= x.fetched_at) as foto_al_dia,
          count(a.order_id) as con_fallas,
          max(x.fetched_at) as ultima_foto
     from orders o
     join stores s on s.id = o.store_id
     left join order_invoice_snapshots x on x.order_id = o.id
     left join invoice_snapshot_attempts a on a.order_id = o.id
    where s.status = 'active'
      and s.org_id in (select org_id from invoice_issuers)
      and o.platform = 'shopify' and o.shopify_order_id ~ '^[0-9]+$'
      and o.created_at >= '2026-08-29T00:00:00Z'
      and not exists (select 1 from order_invoices i
                       where i.order_id = o.id and i.mode = 'real'
                         and i.status in ('emitiendo', 'emitida', 'en_duda', 'externa'))
    group by 1 order by 1;
   -- b) El ritmo de la última hora y las horas que faltan a ese ritmo.
   with ritmo as (
     select store_id, count(*) as por_hora from order_invoice_snapshots
      where fetched_at > now() - interval '1 hour' group by 1
   ), falta as (
     select o.store_id, count(*) as sin_foto
       from orders o
      where o.platform = 'shopify' and o.shopify_order_id ~ '^[0-9]+$'
        and o.created_at >= '2026-08-29T00:00:00Z' and o.cancelled_at is null
        and not exists (select 1 from order_invoice_snapshots x where x.order_id = o.id)
        and not exists (select 1 from order_invoices i
                         where i.order_id = o.id and i.mode = 'real'
                           and i.status in ('emitiendo', 'emitida', 'en_duda', 'externa'))
      group by 1
   )
   select s.name, f.sin_foto, r.por_hora, round(f.sin_foto::numeric / nullif(r.por_hora, 0), 1) as horas_que_faltan
     from falta f join stores s on s.id = f.store_id
     left join ritmo r on r.store_id = f.store_id
    where s.org_id in (select org_id from invoice_issuers)
    order by 1;
   -- c) Los pedidos que fallan solos (motivo en corto, sin datos del pedido).
   select s.name, a.fail_count, a.last_error, count(*)
     from invoice_snapshot_attempts a join stores s on s.id = a.store_id
    group by 1, 2, 3 order by 1, 2 desc;
   -- d) Lo que dijo Shopify en las fotos.
   select s.name,
          count(*) filter (where jsonb_typeof(x.payload->'order') = 'object') as con_pedido,
          count(*) filter (where jsonb_typeof(x.payload->'order') = 'null') as shopify_no_lo_devolvio
     from order_invoice_snapshots x join stores s on s.id = x.store_id
    group by 1 order by 1;
   ```

   Un pedido con 3 o más fallas seguidas pone el cron en rojo: su motivo está
   en (c). Se reintenta solo, cada vez más espaciado (30 minutos como mucho);
   si no sale, se emite a mano en SimpleFact y se registra como `externa`. En
   (c), «Shopify no devolvió el pedido; se conserva su foto anterior.» no es
   una falla: la foto con el pedido quedó (nunca se pisa con `{"order":
   null}`), el pedido se vuelve a mirar más espaciado y no pone el cron en
   rojo; ese pedido cuenta en `foto_vieja` de (a).
   **El 27-10, después de la última sincronización completa**, `sin_foto` de
   (a) tiene que dar 0 por tienda, y `foto_vieja` también, salvo los pedidos
   de (c) con «se conserva su foto anterior». Una prueba: pasar 10 fotos
   al azar por `mapOrderForInvoice` (o por «Emitir esta boleta» en Manual) y
   ver que dan la misma boleta que la lectura en vivo.

5. **Desde el 28-10.** Desde las 00:00 UTC, una boleta cuya lectura en vivo
   recibe 401/402/403/404/423 sale de la foto. **Vaciar el token de Shopify de
   Kenku y Aurela** en cuanto Shopify deje de contestar: hasta entonces el cron
   ve `tienda_caida` y se pone rojo cada 2 minutos; con el token vaciado
   contesta `sin_shopify` por tienda, no hace nada y no se pone rojo. Las
   boletas de esos pedidos salen de la foto; su base lo dice:

   ```sql
   select count(*) from order_invoices where basis ? 'foto_shopify';
   ```

   Un pedido creado antes del 29-08 que haya que emitir después del cierre no
   tiene foto: se emite a mano en SimpleFact y se registra como `externa`.

**Marcha atrás.** Revertir el código basta: la boleta vuelve a leer solo en
vivo y el cron desaparece. La 0275 puede quedarse. **No borrar la tabla
después del 28-10**: lo que guarda ya no se puede volver a pedir a Shopify. Si
hubiera que quitarla antes, primero el código:

```sql
begin;
drop function if exists invoice_snapshot_release(uuid, uuid);
drop function if exists invoice_snapshot_lease(uuid, uuid, integer);
drop function if exists invoice_snapshot_failed(uuid, uuid[], text, integer);
drop function if exists invoice_snapshot_put(uuid, uuid, text, jsonb, timestamptz);
drop function if exists invoice_snapshot_candidates(uuid, timestamptz, integer);
drop table if exists invoice_snapshot_leases;
drop table if exists invoice_snapshot_attempts;
drop table if exists order_invoice_snapshots;
commit;
```

### 23-10-2026 · Las fotos de producto de WhatsApp, copiadas antes del cierre de Shopify (sin migración, MOM §39)

La prueba de carritos (0233), el recordatorio de recojo (0242) y el de
reposición (MOM §34) ponen la foto del producto en la cabecera de la plantilla
por `/api/wa-image`, que la bajaba **en vivo** del CDN de Shopify en cada envío.
Shopify cierra Kenku Perú y Aurela el 28-10-2026 00:00 UTC: cuando su CDN deje
de servir esas fotos, la ruta daría 502 y Meta rechazaría la plantilla en vez
de caer a la imagen de respaldo. Este cambio:

- trae el cron `/api/cron/product-photos` (`48 * * * *`, 30 en `vercel.json`),
  que copia cada foto del espejo `shopify_product_images` al bucket **privado**
  `product-photos`, ya convertida al mismo JPG que sirve la ruta, en
  `<tienda>/<producto>-<huella de la URL>.jpg`. Lo ya copiado no se vuelve a
  bajar; si la foto cambia en Shopify (otra URL) se copia de nuevo en otra
  ruta. Nunca pisa ni borra una copia. Hasta 90 s por pasada;
- hace que `/api/wa-image` sirva primero la copia, y solo sin ella la baje en
  vivo, como hasta hoy (mismas cabeceras);
- en una tienda que **Shopify ya no sirve** —sin token de Shopify, a cualquier
  hora; o, **desde el cierre** (28-10 00:00 UTC), la que tiene WooCommerce
  conectado (`platform = 'woocommerce'` o `woo_site_url`): Kenku y Aurela—, una
  foto sin copia guardada cuenta como «sin foto»: el recordatorio de recojo
  sale con la imagen de respaldo, el de reposición no sale, el carrito queda
  fuera de la prueba de imagen y la tarjeta del siguiente lead va sin foto — lo
  mismo que ya pasaba con un producto sin foto. Las **tiendas cliente siguen en
  Shopify** y no cambian. Si Storage no contesta, el recordatorio de recojo sin
  respaldo se reintenta en vez de quedar omitido;
- y hace que el espejo diario (`/api/cron/shopify-product-images`), en Kenku y
  Aurela desde el cierre, no cambie una foto que ya estaba aunque Shopify
  conteste sin ella o con otra URL (`conservados` en su reporte). Un error de
  Shopify o una tienda sin token ya no escribían nada; ahora hay pruebas que lo
  fijan.

**Kenku y Aurela no cambian mientras Shopify viva**: antes del cierre los envíos
eligen foto como siempre y no miran Storage (solo leen la fila de la tienda);
la ruta sirve la copia (los mismos bytes, con 3 s de tope para leerla) o la foto
en vivo. **Sin migración y sin variables de entorno nuevas.**
El bucket lo crea la primera pasada; con unas 330-390 fotos de ~100 KB, ocupa
unos 30-40 MB.

1. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward). Nada que aplicar en la base. El cron solo copia en
   producción; en un preview, solo `?dry=1`.

2. **Antes de la primera pasada (opcional), lo que hay que copiar** (solo
   lectura, sin datos de clientas):

   ```bash
   curl -sS -H "Authorization: Bearer $CRON_SECRET" "https://<dominio>/api/cron/product-photos?dry=1"
   ```

   Antes de la primera pasada dice `"sinBucket": true` y `pendientes` igual a
   `filas` (unas 330-390 entre las tiendas). No baja, no sube ni crea nada.

3. **Cómo va.** Cada pasada deja una línea `[product-photos] {…}` en los logs de
   Vercel con `filas`, `guardadas`, `copiadas`, `fallidas`, `pendientes` y
   `motivos` por tienda. Y en la base (solo lectura):

   ```sql
   -- a) Fotos que faltan copiar, por tienda: tiene que dar 0 filas antes del
   --    27-10 a las 19:00 de Lima. La ruta de la copia es la de
   --    lib/product-photos.ts (`productPhotoPath`).
   select s.name, count(*) as faltan
     from shopify_product_images p
     join stores s on s.id = p.store_id
    where p.image_url like 'https://cdn.shopify.com/%'
      and p.product_id ~ '^[0-9]{1,20}$'
      and not exists (
        select 1 from storage.objects o
         where o.bucket_id = 'product-photos'
           and o.name = p.store_id::text || '/' || p.product_id || '-'
                        || left(encode(sha256(convert_to(p.image_url, 'UTF8')), 'hex'), 16) || '.jpg')
    group by 1 order by 1;
   -- b) Copias guardadas por tienda (incluye versiones viejas de fotos cambiadas).
   select s.name, count(*) as copias, max(o.created_at) as ultima
     from storage.objects o
     join stores s on s.id::text = split_part(o.name, '/', 1)
    where o.bucket_id = 'product-photos'
    group by 1 order by 1;
   ```

   Si (a) no baja a 0: `motivos` dice por qué. `http_404` es una foto que el CDN
   ya no tiene — casi siempre una foto reemplazada en Shopify que el espejo
   diario todavía no vio: correr el espejo con `?force=1`
   (`/api/cron/shopify-product-images?force=1`) y luego esta pasada a mano
   (`/api/cron/product-photos`, mismo `Authorization`). Un `502` del cron es de
   Kapta (la base, el listado del bucket o una subida que Storage rechazó), no
   de Shopify.

4. **El corte del 27-10.** Para que la regla vea cerradas a Kenku y Aurela desde
   las 00:00 UTC del 28-10, cada una tiene que tener **WooCommerce conectado**
   (`woo_site_url` guardado o `platform = 'woocommerce'`) **o el token de
   Shopify vaciado**; cualquiera de las dos basta, y sin token la regla aplica
   a cualquier hora (si Shopify cerrara antes, vaciar el token es la llave).
   Comprobarlo (solo lectura; dice si hay token, no lo muestra):

   ```sql
   select name, platform, woo_site_url is not null as woo_conectado,
          coalesce(shopify_token_enc, '') <> '' as con_token
     from stores
    where status = 'active'
    order by name;
   ```

   Una tienda con `con_token = true` y `woo_conectado = false` sigue «en
   Shopify» para las fotos: así deben quedar las tiendas cliente, no Kenku ni
   Aurela.

5. **Desde el 28-10.** Nada que hacer: desde las 00:00 UTC los envíos de Kenku
   y Aurela solo usan fotos con copia. Para ver que los recordatorios de recojo
   siguen saliendo con la foto del producto (solo lectura):

   ```sql
   select count(*) filter (where header_image_url like '%/api/wa-image/%') as con_foto_del_producto,
          count(*) filter (where header_image_url not like '%/api/wa-image/%') as con_respaldo
     from shalom_transit_notifications
    where status = 'sent' and kind like 'recordatorio%' and sent_at >= '2026-10-28';
   ```

**Marcha atrás.** Revertir el código **antes del cierre** basta: `/api/wa-image`
vuelve a bajar todo en vivo, los envíos dejan de mirar Storage y la fila de la
tienda, y el cron desaparece. Después del cierre, revertir devuelve el problema (la ruta daría 502
por cada foto de Kenku y Aurela). El bucket puede quedarse; **no borrarlo
después del 28-10**: lo que guarda ya no se puede volver a bajar de Shopify.

### 25-10-2026 · Entrada de pedidos de WooCommerce: webhook, sincronización y Ajustes (MOM §38.11)

Trae la ruta `/api/webhooks/woocommerce/<storeId>`, la pasada `woo_orders`
dentro de la sincronización de siempre (`/api/cron/sync`, cada 5 minutos) y la
sección **Ajustes → WooCommerce**. Sin migración propia, sin crons nuevos y sin
variables de entorno: las claves son de cada tienda y se guardan cifradas en
`stores` desde Ajustes.

**Kenku y Aurela no cambian.** Nada de esto hace una llamada ni escribe nada en
una tienda sin las credenciales de WooCommerce guardadas: su webhook de
Shopify, su sincronización, «Generar pedido» y sus boletas siguen igual
(`getStoreCreds` y el camino de Shopify no se tocaron). Ajustes no cambia
`stores.platform`.

1. **Requiere la 0274** aplicada (entrada del 23-10-2026). Sin ella la sección
   de Ajustes dice «Falta aplicar la migración 0274» y la pasada deja el error
   en el reporte del sync, sin tocar las pasadas de Shopify.

2. **El código**, por el camino de siempre. Nada que hacer en Vercel.

3. **Ensayo, en una rama de Supabase y con la tienda de prueba, NUNCA en
   producción**: guardar las claves completas de un sitio **activa** la
   sincronización y sus pedidos entran al Master. En Ajustes → WooCommerce:
   - dirección del sitio (https), clave del sitio (`kp` o `aur`, no se cambia
     después del primer pedido), Consumer key y Consumer secret de una clave de
     la API REST de lectura/escritura de un usuario «shop manager» →
     **Guardar** (las prueba antes; si no sirven, no guarda nada). «Probar
     conexión» prueba lo escrito sin guardarlo. Para cambiar la dirección hay
     que volver a pegar las dos claves: las guardadas nunca se mandan a otra
     dirección. La primera vez que se guardan las claves queda fijado
     `woo_intake_from` (ahora): solo entran los pedidos del sitio **creados**
     desde ese momento;
   - **Generar secreto** (se muestra una sola vez) y, en WooCommerce → Ajustes
     → Avanzado → Webhooks, un webhook por tema (`order.created`,
     `order.updated`, `order.deleted`, `order.restored`) con la dirección que
     muestra la sección, estado «Activo», versión «WP REST API Integration v3» y
     ese secreto. Al guardarlo, WooCommerce manda una prueba que tiene que
     recibir 200.

4. **El día del corte (27-10, mañana), en producción:** lo mismo del paso 3
   con el sitio y las claves de producción, **después** de borrar los pedidos
   de prueba en WooCommerce y fijar la numeración, y **antes** de que el sitio
   tome su primer pedido real: al guardar las claves por primera vez queda
   fijado `woo_intake_from`, y un pedido creado antes de ese momento que Kapta
   no tenga no entra (MOM §38.11). **La historia de Shopify se queda fuera de
   Kapta**: si se importa al WordPress (Cart2Cart, LitExtension, un import por
   la API), esos pedidos tienen su fecha de creación vieja y no entran; sus
   pedidos ya están en Kapta con su id de Shopify. Si el sitio ya vendía antes
   de guardar las claves, mover el piso al primer pedido real, una sola vez y
   antes de la primera pasada:

   ```sql
   -- Solo si hace falta: el instante (UTC) del primer pedido REAL del sitio.
   update stores set woo_intake_from = '<2026-10-27T13:00:00Z>' where id = '<store_id>';
   ```

   Verificar (solo lectura, sin datos de clientas):

   ```sql
   -- a) La pasada corre bien en cada tienda con WooCommerce.
   select s.name, x.status, x.last_run_at, x.cursor, x.error
     from sync_state x join stores s on s.id = x.store_id
    where x.source = 'woo_orders' order by 1;
   -- b) Llegan los avisos y se procesan.
   select topic, processed, count(*) from webhook_events
    where topic like 'order.%' and received_at > now() - interval '1 hour'
    group by 1, 2 order by 1, 2;
   -- c) Pedidos de WooCommerce por tienda y por hora.
   select s.name, date_trunc('hour', o.created_at) as hora, count(*)
     from orders o join stores s on s.id = o.store_id
    where o.platform = 'woocommerce' and o.created_at > now() - interval '1 day'
    group by 1, 2 order by 1, 2;
   -- d) El último fallo con WooCommerce, si lo hay (sin secretos).
   select name, woo_last_error from stores where woo_last_error is not null;
   -- e) Desde cuándo entran los pedidos de cada sitio.
   select name, woo_intake_from, platform_switched_at from stores where woo_site_url is not null;
   ```

   `sync_state.status = 'warning'` en (a) es una pasada que no avanza (el
   motivo está en `error` y en `woo_last_error`); `cursor` en JSON
   (`{"high": …, "resume": …}`) es una pasada que no llegó al final y sigue en
   la próxima desde esa página, lo normal tras una ráfaga de cambios.

   Un webhook que recibe 401 tiene otro secreto: WooCommerce lo desactiva tras
   5 fallos. Pegar el de Kapta (o generar otro) y volver a activarlo; mientras
   tanto los pedidos llegan por la sincronización.

**Marcha atrás.** Revertir el código basta: la ruta desaparece (WooCommerce
desactivará sus webhooks) y la pasada deja de correr. Para apagar solo la
entrada de una tienda sin desplegar, desactivar sus webhooks en WooCommerce y,
mientras la tienda siga en `platform = 'shopify'`, vaciar sus claves de la API
(`woo_consumer_key_enc` y `woo_consumer_secret_enc` a null; con
`platform = 'woocommerce'` la base no lo deja, `stores_woo_platform_check`):
sin ellas la pasada no corre. Los pedidos que ya entraron se quedan: son
pedidos reales.

### 23-10-2026 · Historial de Shopify por API (0276, MOM §37.5)

«Traer pedidos y clientes» en Historial Shopify: Kapta pide a Shopify el
archivo completo (bulk operation) y lo guarda por tandas en las tablas del
historial. No toca `orders`, el Master ni `MOM_RESOLUTION_VERSION`. Sin
variables de entorno nuevas. La página pasa a `maxDuration = 300` (cada tanda
lee ~100 s).

**En producción ya está aplicada (23-10-2026, SQL directo).** Crea
`shopify_history_imports` (RLS de lectura por tienda, una traída en curso por
tienda y tipo) y la columna `import_id` en `shopify_history_orders` y
`shopify_history_customers`. Se corrió sin el `drop policy if exists`, porque
la política aún no existía. No figura en el historial de migraciones de
Supabase. No hace falta volver a correrla.

Comprobar: `select kind, status, records, bytes_done, file_size, error from
shopify_history_imports order by created_at desc limit 5;`.

### 23-10-2026 · «Generar pedido» y los buscadores en WooCommerce, y el cambio de plataforma (sin migración, MOM §38.12)

Hace que `stores.platform` mande: con `woocommerce`, «Generar pedido» (y «Venta
telefónica», que abre el mismo formulario) crea el pedido en WooCommerce
(`pending` → comparación con lo pactado → `processing`, o `DELETE` si no
cuadra) y los tres buscadores de productos (Leads, el producto de un anuncio y
el stock de Swayp) buscan en su catálogo. Trae el control **Ajustes →
WooCommerce → «Crear los pedidos nuevos en: Shopify / WooCommerce»**. **Sin
migración** (usa `stores.platform` y `platform_switched_at` de la 0274), sin
crons y sin variables de entorno nuevas. La página de Leads pasa a
`maxDuration = 300` (como Pedidos y Ajustes), para que una venta en WooCommerce
(hasta 45 s con su propio reloj) nunca se corte a mitad.

**Kenku y Aurela no cambian mientras sigan en `platform = 'shopify'`**: el
camino de Shopify se llama igual que antes y no hay ninguna llamada a
WooCommerce. Lo único nuevo para ellas es una lectura de su fila de `stores`
antes de generar o buscar.

1. **Requiere la 0274** (entrada del 23-10-2026) y la entrada de pedidos de
   WooCommerce (entrada del 25-10-2026). **El código**, por el camino de siempre
   (rama de integración → `main` por fast-forward). Nada que aplicar en la base.

2. **El 26-10, en el sitio de staging** (una tienda de prueba de Kapta, nunca
   Kenku ni Aurela): pasar el control a WooCommerce y volverlo a Shopify, para
   confirmar que la prueba de escritura (`POST /wp-json/wc/v3/orders/batch` con
   `{}`, que no crea ni cambia nada) contesta 200 con una clave de
   Lectura/Escritura y 401 con una de Lectura; y una venta de prueba desde un
   lead de esa tienda, con un producto con variaciones elegido pegando el SKU
   de la variación en el buscador. Si la prueba de escritura contestara otra
   cosa con una clave buena, no cambiar Kenku ni Aurela y avisar: el cambio se
   negaría también en producción.

3. **El día del corte (27-10), en este orden y no antes:**
   1. el sitio de producción conectado en Ajustes → WooCommerce (sitio, clave
      del sitio, Consumer key y secret, webhooks), con la sincronización en
      `ok` (consulta (a) de la entrada del 25-10). **La clave de la API tiene
      que ser de «Lectura/Escritura»**: a la entrada le basta «Lectura», pero
      con ella cada venta fallaría, y el cambio del paso 3 se niega («las
      claves guardadas leen pero no pueden crear pedidos … de solo lectura»);
   2. en ese sitio, **los productos con los mismos SKU que en Shopify**: buscar
      dos o tres en el formulario de un lead de prueba **después** del cambio
      (paso 3) y ver que salen con su precio. Mientras la tienda siga en
      Shopify, el buscador sigue mirando Shopify;
   3. Ajustes → WooCommerce → «Crear los pedidos nuevos en» → **WooCommerce** →
      marcar la confirmación → «Cambiar a WooCommerce» → aceptar el diálogo.
      Kapta prueba con las claves guardadas que WooCommerce lee y deja
      escribir antes de cambiar; si no, no cambia. Sin las claves completas no deja (es lo mismo que
      exige `stores_woo_platform_check`). Hacerlo con Shopify todavía vivo y
      antes de las 19:00 de Lima: desde ese instante las ventas de Leads de esa
      tienda se crean en WooCommerce, aunque Shopify siga abierto;
   4. **la primera venta real de Leads** de esa tienda, mirada de cerca (no
      hacer pedidos de prueba en producción: entrarían al Master, §38.11):
      tiene que decir «Pedido generado ✓», aparecer como `#KP2…`/`#AUR9…` en
      WooCommerce en «Procesando» con `kapta_channel = venta_manual`, y en el
      Master con la misma cifra (consulta (b)).

   No se toca `woo_intake_from`, las claves ni el token de Shopify: la entrada
   de pedidos de las dos plataformas sigue igual.

4. **Verificar** (solo lectura, sin datos de clientas):

   ```sql
   -- a) Dónde crea cada tienda sus pedidos nuevos, y desde cuándo.
   select name, platform, platform_switched_at, woo_intake_from
     from stores where status = 'active' order by name;
   -- b) Las ventas de Leads en WooCommerce: id wc-<clave>-<id>, venta_manual y
   --    su venta registrada (order_sales), una por pedido.
   select s.name, o.name, o.shopify_order_id, o.tags, o.financial_status,
          (select count(*) from order_sales x where x.order_id = o.id) as ventas
     from orders o join stores s on s.id = o.store_id
    where o.platform = 'woocommerce' and 'venta_manual' = any(o.tags)
      and o.created_at > now() - interval '1 day'
    order by o.created_at desc limit 20;
   -- c) Ventas rechazadas hoy (precio, SKU o cantidad) y reintentos con el
   --    pedido anterior vivo y otros datos: la constancia en el lead.
   select created_at, left(note, 160) from lead_calls
    where kind = 'system'
      and (note like '⛔ Venta NO generada · WooCommerce%' or note like '⛔ Venta NO registrada · %')
      and created_at > now() - interval '1 day' order by created_at desc;
   ```

   En los logs de Vercel: `[woo-platform]` es cada cambio de plataforma
   (tienda, de qué a qué, quién). `[woo-sale]`, por pedido de WooCommerce (su
   id, nunca datos de la clienta):
   - `woo.sale.deleted` / `woo.sale.delete_failed`: un pedido pendiente que
     Kapta borró o no pudo borrar (buscarlo en WooCommerce por su id y
     mandarlo a la papelera; mientras siga «Pendiente de pago» Kapta no lo
     toma);
   - `woo.sale.cancelled` / `woo.sale.cancel_failed`: uno que un plugin dejó
     vivo al crearlo y no cuadraba, anulado (o por anular a mano);
   - `woo.sale.adopted` / `woo.sale.resumed`: un reintento que usó o retomó el
     pedido de su intento anterior;
   - `woo.sale.conflict`: un reintento que encontró vivo el pedido de su
     intento anterior con otros datos; la asesora ve «Pedido NO registrado» y
     el lead lo dice. Ese pedido es real: o se anula en WooCommerce, o se
     registra la venta reintentando con el formulario como estaba;
   - `woo.sale.kept_pending` / `woo.sale.unknown`: el paso a «Procesando» no
     contestó; el pedido no se tocó y el reintento desde el mismo formulario
     lo resuelve. Si la asesora cerró el formulario, mirar el pedido en
     WooCommerce: si quedó «Pendiente de pago», borrarlo.

**Marcha atrás.** Volver una tienda a Shopify no necesita despliegue: Ajustes →
WooCommerce → «Crear los pedidos nuevos en» → **Shopify** (no prueba nada; solo
cambia `platform`). Si la pantalla no carga, en la base:
`update stores set platform = 'shopify' where id = '<store_id>';`. Sirve
**mientras Shopify viva**; después del cierre una tienda en Shopify no puede
vender desde Kapta. Revertir el código también devuelve todo a Shopify sin
importar `platform`. Los pedidos ya creados en WooCommerce se quedan: son
pedidos reales.

### 23-10-2026 · Pedidos del bot de Kapso por Kapta (0277, MOM §38.13)

Desde el cierre de Shopify, el bot de Kapso le pide sus pedidos a Kapta
(`POST /api/internal/orders/<storeId>`, contrato en
`docs/kapso-pedidos-kapta.md`) y Kapta los crea en WooCommerce con el mismo
núcleo que «Generar pedido» (`pending` → comparación con lo pactado →
`processing`), con `kapta_channel = kapso` y la conversación. Trae la sección
**Ajustes → «Bot de Kapso → pedidos por Kapta»** (la dirección, el secreto, el
último uso y el último fallo). Sin variables de entorno nuevas y sin crons. La
ruta tiene `maxDuration = 60` (la venta termina a los 42 s de empezada la
llamada, y cada paso de la base tiene 5 s de tope).

**Kenku y Aurela no cambian con este despliegue.** Sin un secreto generado en
Ajustes la ruta contesta 401 a todo, y con la tienda en `platform = 'shopify'`
contesta 409 `wrong_platform` sin llamar a WooCommerce ni a Shopify. El bot
sigue creando sus pedidos en Shopify hasta que, el 27-10, su acción pase a
apuntar a Kapta (paso 4).

1. **Migración `0277_bot_orders.sql`, a mano y ANTES del código.**
   **Ya aplicada en producción** (comprobado el 25-10-2026 con consultas de
   solo lectura: las dos tablas con RLS encendida y `woo_order_id` en
   `bot_order_requests`). No hace falta volver a correrla. Crea
   `bot_order_secrets` (el sha256 del secreto de cada tienda, nunca el
   secreto, con cuándo se creó y se cambió, y el último uso y fallo) y
   `bot_order_requests` (el candado de cada pedido del bot: `unique (store_id,
   request_id)`, con `woo_order_id`, el pedido de WooCommerce de ese intento),
   con RLS encendida y sin privilegios para `anon` ni `authenticated`. **No toca ninguna fila ni ninguna otra tabla**: sin llaves
   foráneas a propósito (crearlas tomaría un candado de `stores`, que Kenku y
   Aurela leen en cada consulta del panel). Se puede pegar entera en el SQL
   Editor o correr con psql. Sin ella, el código contesta 503
   `migration_missing` sin crear nada y Ajustes dice «Falta aplicar la
   migración 0277».

   **Antes** (solo lectura):

   ```sql
   -- a) Que no estén todavía: 0 filas (2 si ya se aplicó; correrla otra vez no hace nada).
   select relname from pg_class
    where relname in ('bot_order_secrets', 'bot_order_requests') and relkind = 'r';
   -- b) gen_random_uuid() existe (el id de cada candado): tiene que dar 1 o más.
   select count(*) from pg_proc where proname = 'gen_random_uuid';
   -- c) Dónde crea hoy cada tienda sus pedidos nuevos (todas 'shopify' antes del corte).
   select name, status, platform from stores order by name;
   ```

   **Aplicar** (SQL Editor: pegar `db/migrations/0277_bot_orders.sql` entera; o):

   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0277_bot_orders.sql
   ```

   **Después** (solo lectura):

   ```sql
   -- 1) Las dos tablas con RLS: relrowsecurity = true en las dos.
   select relname, relrowsecurity from pg_class
    where oid in ('public.bot_order_secrets'::regclass, 'public.bot_order_requests'::regclass);
   -- 2) Sin privilegios para anon ni authenticated: 0 filas.
   select table_name, grantee, privilege_type from information_schema.role_table_grants
    where table_name in ('bot_order_secrets', 'bot_order_requests')
      and grantee in ('anon', 'authenticated');
   -- 3) El candado: 1 fila. Y la columna del pedido de cada intento: 1 fila (bigint).
   select conname from pg_constraint where conname = 'bot_order_requests_store_request_uniq';
   select data_type from information_schema.columns
    where table_name = 'bot_order_requests' and column_name = 'woo_order_id';
   -- 4) Vacías, y las tiendas como estaban (la misma salida que la consulta c de antes).
   select (select count(*) from bot_order_secrets) as secretos,
          (select count(*) from bot_order_requests) as pedidos;
   select name, status, platform from stores order by name;
   ```

2. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward), **después** de la 0277.

3. **Ensayo, opcional, antes del 27-10** (con la tienda todavía en Shopify):
   Ajustes de Kenku → «Bot de Kapso → pedidos por Kapta» → «Generar secreto»,
   y una llamada con un pedido inventado (el ejemplo del contrato):

   ```bash
   curl -sS -X POST "https://<Kapta>/api/internal/orders/<storeId de Kenku>" \
     -H "Authorization: Bearer $KAPTA_ORDERS_SECRET" -H "Content-Type: application/json" \
     -d @pedido-de-prueba.json
   # 409 {"ok":false,"code":"wrong_platform",…}: la dirección, el secreto y el cuerpo están bien; no se creó nada.
   # 401: el secreto. 400: el cuerpo («errors» dice qué).
   ```

   **Nunca** ensayar contra una tienda que ya está en WooCommerce: crearía un
   pedido real que entra al Master (§38.11).

4. **El 27-10, después de pasar la tienda a WooCommerce** (entrada «Generar
   pedido» de esta misma fecha, paso 3.3):
   1. Ajustes → «Bot de Kapso → pedidos por Kapta» → **«Generar secreto»** (o
      «Cambiar secreto», si el del ensayo pasó por un canal que no
      corresponde). Copiarlo junto con la dirección a los secrets de la
      función de Kapso que llama: se muestra una sola vez;
   2. en el workflow de Kapso, la acción que crea el pedido (y la que cierra
      carritos) pasa de Shopify a Kapta (`docs/kapso-pedidos-kapta.md`,
      sección 7), con la regla de reintentos del contrato (sección 4: el mismo
      `request_id` durante 3 minutos, sin derivar mientras la respuesta sea
      `duplicate_in_progress`; el `request_id` y `order_left_open` en el
      motivo del handoff);
   3. el primer pedido del bot, mirado de cerca: `#KP2…`/`#AUR9…` en
      WooCommerce en «Procesando» con `kapta_channel = kapso`, y en el Master
      con `kapso`, `whatsapp` (consultas b y c).

5. **Verificar** (solo lectura, sin datos de clientas):

   ```sql
   -- a) El secreto de cada tienda: cuándo, el último uso y el último fallo (nunca el hash).
   select s.name, b.created_at, b.rotated_at, b.last_used_at, b.last_outcome,
          b.last_error_at, left(b.last_error, 120) as ultimo_fallo
     from bot_order_secrets b join stores s on s.id = b.store_id order by s.name;
   -- b) Los pedidos del bot de hoy: estado del candado, intentos y su pedido.
   select s.name, r.status, r.attempts, r.woo_order_id, r.order_name, r.order_total, r.error_code, r.created_at
     from bot_order_requests r join stores s on s.id = r.store_id
    where r.created_at > now() - interval '1 day' order by r.created_at desc limit 50;
   -- c) En el Master: con kapso y su conversación, y sin venta de asesora (0 en ventas).
   select s.name, o.name, o.tags, (o.kapso_conversation_id is not null) as con_conversacion,
          (select count(*) from order_sales x where x.order_id = o.id) as ventas
     from orders o join stores s on s.id = o.store_id
    where o.platform = 'woocommerce' and 'kapso' = any(o.tags)
      and o.created_at > now() - interval '1 day'
    order by o.created_at desc limit 20;
   -- d) Candados a medias (processing de hace más de 2 minutos): el reintento del bot
   --    con el mismo request_id los retoma; si el bot no reintentó, mirar el pedido en
   --    WooCommerce (woo_order_id, o kapta_request_id = 'kapso-' || request_id).
   select s.name, r.request_id, r.woo_order_id, r.attempts, r.claimed_at
     from bot_order_requests r join stores s on s.id = r.store_id
    where r.status = 'processing' and r.claimed_at < now() - interval '2 minutes';
   ```

   En los logs de Vercel, `[bot-orders]` es una línea por llamada (tienda, el
   comienzo del sha256 del request_id, `outcome`, `status`, `ms`, el id de
   WooCommerce y los pasos `woo.sale.*` de 38.12), sin teléfono, nombre ni
   dirección. `outcome` distinto de `ok` repetido en una tienda: mirar el
   contrato (`unauthorized` = el secreto de Kapso no es el de Ajustes;
   `sku_not_found` = un SKU del bot que no está en WooCommerce;
   `price_mismatch` = un precio del bot que WooCommerce no respeta). Una línea
   con `"left_open":true` es un pedido que quedó en WooCommerce sin confirmar:
   la constancia está en el lead (⚠️ Pedido del bot de Kapso NO confirmado) y
   hay que revisarlo en WooCommerce. `expired` = un `request_id` reusado más de
   90 minutos después sin terminar: revisar WooCommerce antes de generar.

**Marcha atrás.** Sin despliegue: en el workflow de Kapso, la acción vuelve a
Shopify (solo mientras Shopify viva, y con la tienda vuelta a Shopify en
Ajustes); o, para cortar al bot en seco, **«Desactivar»** en Ajustes: la ruta
contesta 401 y el bot deriva a una asesora. Revertir el código también corta
la ruta (404). La 0277 puede quedarse: nadie más la lee. Si se quisiera quitar,
**solo después** de revertir el código: `drop table bot_order_requests; drop
table bot_order_secrets;`. Los pedidos ya creados en WooCommerce se quedan: son
pedidos reales.

### 25-10-2026 · La provincia de las cajas de Lima (0279, MOM §19.0)

Corrige `shipments.province` en las cajas de Lima Metropolitana y el Callao que
copiaron una provincia imposible de `peru_districts` («arequipa» en Miraflores,
«HUARAZ» en Independencia, «san roman» en San Miguel, el propio distrito…): 253
cajas medidas el 25-10-2026, todas de cobertura Lima. Pasan a «Lima» o
«Callao». Solo esa columna; correrla dos veces no cambia nada. El código del
mismo día (`mom-v1.32`, `printedProvince`) ya no las deja pasar ni las imprime
en el rótulo; esto limpia lo guardado para las exportaciones y los filtros.

**En producción ya está aplicada (25-10-2026, con autorización del owner).**

Comprobar: la misma condición de la migración como `select count(*)` da 0.

### 25-10-2026 · El bot de Kapso consulta un pedido que ya existe (sin migración, MOM §38.13)

El caso del 24-10-2026: la clienta llega al bot desde la página de gracias de
la web («deseo confirmar mi pedido KP200001…») y el bot, que no sabía que ese
pedido existía, lo volvía a cotizar y ofrecía crear otro. Este cambio trae
`POST /api/internal/orders/<storeId>/lookup` (contrato en
`docs/kapso-pedidos-kapta.md`, sección 10): **solo lectura**, con el mismo
secreto del bot, que devuelve el pedido solo si es del celular de la
conversación (con otro celular, el mismo 404 `not_found` que un número que no
existe). Ajustes → «Bot de Kapso → pedidos por Kapta» muestra la dirección.
`maxDuration = 20`.

**Sin migración y sin variables de entorno nuevas.** Usa la 0277 (el secreto),
que ya está, y `orders.platform` de la 0274. No escribe nada, no llama a
WooCommerce ni a Shopify y **nada cambia para el bot hasta que el owner edite
su workflow en Kapso** (la regla de la sección 10.1: no cotizar ni crear;
consultar, confirmar ese pedido con el total de Kapta, o derivar a una asesora).

**Verificar** (después de desplegar, sin datos de clientas en los registros):
con el secreto de la tienda, consultar un pedido real con **su** celular (200) y
con otro (404, el mismo cuerpo que un número inventado). En los logs de Vercel,
`[bot-orders-lookup]` es una línea por consulta (tienda, número consultado,
`outcome`, `status`, `ms`), sin el celular.

**Marcha atrás.** Revertir el código (la ruta da 404 y el bot deriva); o, sin
despliegue, quitar la consulta del workflow de Kapso. «Desactivar» en Ajustes
corta las dos rutas del bot a la vez (401).

### 24-10-2026 · Historial de Shopify: productos, fotos, carritos, borradores y más detalle (0278, MOM §37.6)

«Traer todo» en Historial Shopify: productos con sus fotos en tamaño original
(bucket privado `shopify-history`), carritos abandonados, borradores, y vuelve a
traer clientes y pedidos con más detalle. No toca `orders`, el Master ni
`MOM_RESOLUTION_VERSION`. Sin variables de entorno nuevas.

**En producción ya está aplicada (24-10-2026, SQL directo).** Crea
`shopify_history_products`, `shopify_history_product_images` y
`shopify_history_carts` con RLS de lectura por tienda. Agrega columnas a
`shopify_history_orders` (`shipping_method`, `fulfillments`, `refunds`,
`attribution`) y a `shopify_history_customers` (`sms_marketing`,
`whatsapp_marketing`, `addresses`, `customer_since`, `account_state`). Amplía
`shopify_history_imports_kind_check` a los cinco tipos. Las políticas se crearon
sin el `drop policy if exists`, porque aún no existían. No figura en el
historial de migraciones de Supabase. No hace falta volver a correrla.

Comprobar: `select kind, status, records, error from shopify_history_imports
order by created_at desc limit 10;` y `select count(*) filter (where
storage_path is not null), count(*) from shopify_history_product_images;`.

### 25-10-2026 · Revisión de los webhooks de WooCommerce (sin migración, MOM §38.14)

WooCommerce desactiva un webhook después de 5 fallos seguidos y no avisa. Los
pedidos nuevos y sus cambios siguen entrando por la pasada `woo_orders`, con
retraso; lo que se manda a la papelera, no: la pasada no ve la papelera y solo
`order.deleted` anula ese pedido en Kapta (MOM §38.11). Trae el cron **`/api/cron/woo-webhooks`** (`34 * * * *` en
`vercel.json`, con `CRON_SECRET` como los demás), que cada hora lee
`GET /wp-json/wc/v3/webhooks` de cada tienda activa con el sitio y las claves de
la API guardados, y comprueba que `order.created`, `order.updated`,
`order.deleted` y `order.restored` tengan uno «Activo» que entregue a
`/api/webhooks/woocommerce/<storeId>` de esa tienda en una dirección de Kapta.
Ajustes → WooCommerce hace lo mismo al «Guardar» con claves nuevas y al
«Probar conexión».

1. **Sin migración y sin variables de entorno nuevas.** Usa `sync_state`
   (fuente `woo_webhooks`) y `stores.woo_last_error` (0274, ya aplicada). El
   código sale por el camino de siempre; el cron lo toma Vercel de
   `vercel.json`. Las direcciones de Kapta que acepta son la de
   `NEXT_PUBLIC_SITE_URL` (la que ya usan Shopify y los demás webhooks) y la de
   producción de Vercel (`VERCEL_PROJECT_PRODUCTION_URL`, la pone Vercel):
   un webhook a otra dirección (otro entorno, http, una que redirige) es
   «va a otra dirección», porque WooCommerce da por buena una entrega con 2xx,
   301 o 302 y ese webhook nunca se desactiva aunque Kapta no reciba nada.
   Ajustes → WooCommerce muestra desde ahora la dirección de los webhooks con
   la primera de esas dos (antes, con la del navegador). Si la primera
   revisión dice «va a otra dirección» en Aurela o Kenku, se corrige la
   dirección del webhook en WooCommerce con la de Ajustes; el secreto no
   cambia.
2. **Solo lectura contra WooCommerce.** No crea, reactiva ni cambia webhooks.
   Hoy revisa dos tiendas, Aurela y Kenku (las dos conectadas desde el 24-10 en
   su dirección temporal): un `GET` por hora a cada sitio, con sus claves. Una
   tienda sin el sitio y las claves de la API guardados no recibe ni una
   llamada.
3. **Qué mirar después del primer :34** (solo lectura, sin datos de clientas):

   ```sql
   select s.name, x.status, x.last_run_at, x.error
     from sync_state x join stores s on s.id = x.store_id
    where x.source = 'woo_webhooks' order by 1;
   select name, woo_last_error from stores where woo_last_error like 'Webhooks en WooCommerce:%';
   ```

   `ok` es que los cuatro están bien. `warning` dice qué falta (por ejemplo,
   «order.deleted está desactivado»): se arregla en WooCommerce → Ajustes →
   Avanzado → Webhooks (la dirección y el secreto de la tienda, estado
   «Activo»). **Lo urgente es `order.deleted`:** sin él, un pedido mandado a
   la papelera sigue vivo en el Master (se despacha y entra al cierre), y el
   aviso lo dice aparte. Ni Kenku ni Aurela mandaron nunca un `order.deleted`. `error` es que no se pudo revisar: si es por permisos, la clave
   de la API tiene que ser de un usuario «shop manager». En Vercel, el log
   `[woo-webhooks]` lleva ids de tienda y estados por tema, sin direcciones.
4. **Apenas sale, Kenku.** De Kenku solo llegaron avisos `order.updated` y no
   se sabe si creó los cuatro webhooks. Para no esperar al :34: Ajustes →
   WooCommerce de Kenku → «Probar conexión» con los campos en blanco (prueba lo
   guardado; solo lee). El aviso suma «Webhooks: …» y la sección queda «Con
   error» si falta alguno. Lo mismo sirve para Aurela.
5. **El día del corte de cada tienda** (Aurela a `https://aurela.pe`, Kenku a
   su dominio final): después de «Guardar» con la dirección nueva y las dos
   claves, el aviso de Ajustes dice ya si los cuatro webhooks siguen activos y
   entregando a Kapta.
6. **Lo que no ve.** La versión de la API de cada webhook («WP REST API
   Integration v3») y el secreto no vienen en la lista de WooCommerce: se miran
   a mano. Un secreto mal puesto se ve cuando WooCommerce desactiva el webhook
   (al quinto fallo seguido), no antes; en `order.deleted`, que se dispara
   poco, eso puede tardar semanas.

**Marcha atrás.** Revertir el código basta: el cron desaparece y nada más lo
lee. Si queda un aviso «Webhooks en WooCommerce: …» en `woo_last_error`, lo
borra la próxima prueba buena de «Probar conexión»; la fila `woo_webhooks` de
`sync_state` puede quedarse (`delete from sync_state where source =
'woo_webhooks';` si se quiere quitar).

### 25-10-2026 · «Generar pedido» en WooCommerce con el candado del bot (sin migración, MOM §38.12)

«Generar pedido» (y «Venta telefónica») en una tienda con `platform =
'woocommerce'` toma, antes de llamar a WooCommerce, el **mismo candado que el
bot** (`bot_order_requests`, de la 0277, **ya aplicada**), con la llave
`form-<id del intento>`. Un POST sin respuesta deja el candado puesto 2 minutos
(la asesora lee «espera 2 minutos y vuelve a pulsar «Generar pedido»») y el
reintento retoma o adopta el pedido que WordPress guardó tarde; un doble clic
o un reintento mientras la primera llamada sigue corriendo recibe «este mismo
pedido ya se está generando» sin llamar a WooCommerce. El tope por minuto del
bot no cuenta las filas `form-`.

1. **Sin migración, sin crons, sin variables nuevas.** Requiere la 0277
   (aplicada); sin ella el formulario sigue como antes (solo la búsqueda por
   `kapta_request_id`) y lo deja en el registro (`[woo-form-guard]`
   `unguarded`). **El código**, por el camino de siempre. Shopify no cambia:
   una tienda en `shopify` nunca toca el candado.
2. **Qué vigilar** en el registro de Vercel: `[woo-form-guard]` con
   `claim_failed` (la base no dejó tomar el candado: la venta no se creó y la
   asesora reintenta), `busy` (doble clic o espera de un POST sin respuesta) y
   `[woo-sale]` `woo.sale.post_unanswered`. Ninguna línea lleva datos de la
   clienta.
3. **Verificar** (solo lectura):

   ```sql
   -- Los candados del formulario por tienda y estado, de las últimas 24 h.
   select store_id, status, error_code, count(*), max(attempts)
     from bot_order_requests
    where request_id like 'form-%' and created_at > now() - interval '24 hours'
    group by 1, 2, 3 order by 1, 2;
   ```

   Un `processing` de hace más de unos minutos es un POST que no contestó y que
   nadie reintentó: revisar en WooCommerce si quedó el pedido (pendiente de
   pago) antes de generar otro desde un formulario nuevo. Con `woo_order_id`,
   el pedido existe y la llamada se cortó antes de registrar la venta (el
   candado se cierra recién con `order_sales`): volver a pulsar «Generar
   pedido» en ese formulario lo adopta y registra la venta.

### 25-10-2026 · Los carritos de Shopify en una tienda que ya crea en WooCommerce (sin migración, MOM §38.12)

La prueba de recompra sin llamada (`auto_order_trials`, cohorte
`ab-recompra-prov-1` encendida hasta el 30-10) y las acciones viejas de Leads
`recoverCart` y `closeSale` pasan a mirar `stores.platform`: solo crean con
`shopify`. Con `woocommerce` la fila de la prueba queda `omitido` con el motivo
`tienda_en_woocommerce` sin crear nada en Shopify (si la tienda ya estaba en
WooCommerce al tomar la fila, sin ninguna llamada), y las dos acciones
devuelven un aviso sin crear nada. **Sin migración**, sin crons y sin variables
de entorno nuevas. **Aprobado por el owner el 25-10-2026.**

**Kenku y Aurela no cambian mientras sigan en `platform = 'shopify'`** (las dos,
al 25-10-2026): lo único nuevo son dos lecturas de `stores.platform` por fila
de la prueba, una antes de tomarla y otra justo antes de completar el
borrador. Si una falla, la fila sigue (o vuelve a) `pendiente`, la corrida se
detiene y el reporte de la sincronización lo dice («pedidos_auto: no se pudo
leer en qué plataforma crea sus pedidos la tienda …», con cuántos pedidos se
generaron antes en esa corrida).

1. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward), **antes** de que el owner pase la primera tienda a
   WooCommerce en Ajustes. Nada que aplicar en la base.
2. **Después del cambio de cada tienda**, comprobar que la prueba no generó
   nada en Shopify desde el cambio. Se filtra por la hora del cambio, no por
   las últimas 48 h, para no traer las `generado` legítimas de antes (Kenku
   generó la última el 24-10 a las 12:10 UTC):

   ```sql
   select t.store_id, t.arm, t.status, t.reason, count(*)
     from auto_order_trials t
     join stores s on s.id = t.store_id
    where t.cohort = 'ab-recompra-prov-1'
      and s.platform = 'woocommerce'
      and t.processed_at > s.platform_switched_at
    group by 1, 2, 3, 4;
   ```

   Las filas `auto` procesadas después del cambio salen `omitido` con
   `tienda_en_woocommerce`, y ninguna `generado` (las `control` y las
   `pendiente` no tienen `processed_at` y no salen). Si sale una `generado`,
   es un pedido creado en Shopify en el momento justo del cambio: mirar su
   `order_name` y su `processed_at`. `platform_switched_at` es la primera vez
   que la tienda pasó a WooCommerce (al 25-10-2026, `null` en las dos).
3. **Al medir la cohorte**: en `auto_order_ab_results` las filas
   `tienda_en_woocommerce` salen `sin_pedido`, porque nunca se generaron. Cómo
   se mide lo inscrito después del cambio lo decide el owner, igual que si la
   cohorte sigue inscribiendo en esas tiendas o se cierra antes del 30-10 (MOM
   §38.12, «Los carritos»). Separar solo por `reason` no es un corte parejo:
   quita las filas `auto` de después del cambio y deja las de `control`.

**Marcha atrás.** Revertir el commit. No escribe nada en la base que haya que
deshacer: las filas `omitido` quedan como constancia.

### 25-10-2026 · «Comprobante por validar» en el Master y en Leads (0280 opcional, MOM §16.1)

Decisión del owner tras #KP143616. El Master enseña la chapa «Comprobante por
validar» en la fila (que abre la ficha en Cobro) y la píldora del mismo nombre
con su cifra; «Atender ahora» de Leads sube el lead de ese pedido con «Comprobante
por validar · espera su clave». Todo se lee en vivo de `order_payments`
(`pendiente_revision` / `info_incompleta`, los estados que mantienen abierta la
alerta de cobranza) y se apaga al validar o rechazar. **No escribe nada en la
base** y no hay crons ni variables de entorno nuevas.

1. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward). **No necesita la 0280 para funcionar**: sin el índice, buscar
   los leads de esos pedidos recorre `leads` entera (~38 ms medido el
   25-10-2026), en cada carga de Leads y en cada pasada del refresco de sus
   contadores.
2. **La 0280, a mano y cuando convenga** (antes o después del código). En
   producción, **`concurrently` y fuera de una transacción**, para no bloquear
   las escrituras en `leads` mientras se construye:

   ```sql
   create index concurrently if not exists leads_order_id_idx
     on public.leads (order_id)
     where order_id is not null;
   comment on index public.leads_order_id_idx is
     'El lead de un pedido: «Atender ahora» sube a quien tiene un comprobante por validar (MOM §16.1, 0280).';
   ```

   El fichero `db/migrations/0280_leads_order_id_idx.sql` crea el mismo índice
   sin `concurrently` (para CI y bases nuevas); en producción, después del
   comando de arriba, aplicarlo entero solo registra que ya existe.
   **Comprobar:**

   ```sql
   select indexname from pg_indexes where tablename = 'leads' and indexname = 'leads_order_id_idx';
   ```

3. **Comprobar en pantalla.** La píldora «Comprobante por validar» del Master
   (con todas las tiendas a la vista) tiene que dar lo mismo que:

   ```sql
   select count(distinct order_id) from order_payments
    where validation_status in ('pendiente_revision', 'info_incompleta')
      and kind in ('adelanto', 'diferencia', 'total');
   ```

   Al validar uno desde su ficha, la chapa y la cifra bajan al recargar.

**Marcha atrás.** Revertir el commit. El índice puede quedarse (no lo lee nada
más); si se quiere quitar: `drop index concurrently if exists public.leads_order_id_idx;`.

### 25-10-2026 · «Ya llegó» para pagados de Olva y «Pagado sin aviso» en el Master (0281, MOM §12)

Decisión del owner (#KP141593, #KP142910, #KP140003). La clienta de Olva que ya
no debe nada recibe, en vez de nada, «ya llegó, recógelo con tu DNI» con su
propia plantilla (sin importes ni botones), en la misma fila del aviso de
llegada. El Master enseña la chapa del plazo de la agencia en la fila y la
píldora «Pagado sin aviso» con su cifra. Sin crons ni variables de entorno
nuevas; Shalom no cambia.

1. **La 0281, cuando convenga** (antes o después del código). Solo añade tres
   columnas a `stores` con valores por omisión; no reescribe filas:

   ```sql
   \i db/migrations/0281_olva_paid_arrival_notice.sql
   ```

   **El código no la necesita para arrancar**: sin ella el aviso para pagados
   cuenta como apagado (las llegadas pagadas se siguen omitiendo como hoy) y
   Ajustes enseña «Falta aplicar la migración 0281» en lugar del bloque. El
   Master no depende de ella. **Comprobar:**

   ```sql
   select olva_paid_arrival_template_enabled, olva_paid_arrival_template_name, olva_paid_arrival_params
     from stores limit 1;
   ```

2. **El código**, por el camino de siempre (rama de integración → `main` por
   fast-forward).
3. **Encenderlo, tienda por tienda, cuando Meta apruebe la plantilla.** Crear
   en Kapso/Meta `guias_olva_llegada_pagado` con el cuerpo sugerido del MOM
   §12 («El aviso de llegada para pagados de Olva»), y después Ajustes →
   «Avisos de guía Olva» → «Aviso de llegada · pedido ya pagado». Nace apagado.
   Las llegadas pagadas ya omitidas antes de encenderlo **no se reenvían**.
4. **Comprobar en pantalla.** La píldora «Pagado sin aviso» del Master (todas
   las tiendas a la vista) tiene que dar lo mismo que:

   ```sql
   select count(*) from order_master m
    where m.pickup_state in ('disponible_para_recojo', 'pendiente_de_recojo', 'proximo_a_vencer')
      and m.payment_state = 'pago_completo'
      and m.agency_expires_at <= now() + interval '2 days'
      and not exists (
        select 1 from shalom_transit_notifications n
         where n.order_id = m.order_id and n.status = 'sent'
           and n.kind in ('disponible', 'recordatorio_d3', 'recordatorio_d7'));
   ```

**Marcha atrás.** Revertir el commit. Las columnas pueden quedarse (nadie más
las lee); si se quieren quitar, **después** de revertir:
`alter table stores drop column olva_paid_arrival_template_enabled, drop column olva_paid_arrival_template_name, drop column olva_paid_arrival_params;`.

### 25-10-2026 · «Hoy» arriba del Consolidado: las ventas del día contra ayer a esta hora (sin migración, MOM §17.5)

Un bloque nuevo arriba de «Operación» en `/dashboard`: ventas y pedidos del día
de las tiendas, su cambio contra ayer a esta misma hora, la curva acumulada de
hoy contra ayer y una línea por tienda. **Sin migración**, sin RPC, sin crons ni
variables de entorno nuevas: lee `orders` con la sesión de quien mira. Ruta
nueva `GET /api/dashboard/hoy`, que el bloque llama cada minuto con la pestaña a
la vista (dos días de pedidos de las tiendas: 385 filas el 25-10-2026, en 5 ms
como el owner bajo RLS, por `orders_store_created_idx`).

**Qué mirar después.** En el teléfono, el bloque es lo primero bajo
«Consolidado». A mitad del día, Pedidos de cada tienda debe dar lo mismo que
Shopify (el 25-10 a las 4:52 p. m., Kenku 98 en los dos) y el porcentaje, el de
Shopify contra ayer. Con la pestaña abierta, «al corte» avanza solo cada minuto.

**Marcha atrás.** Revertir el commit. No escribe nada en la base.

### 25-10-2026 · «Cómo van las ventas»: pestañas Hoy, Esta semana y Este mes (sin migración, MOM §17.5)

El bloque «Hoy» del Consolidado pasa a llamarse «Cómo van las ventas» y suma dos
pestañas: **Esta semana** (de lunes a ahora contra la semana pasada hasta el
mismo día y la misma hora) y **Este mes** (del 1 a ahora contra el mes anterior
hasta el mismo día del mes y la misma hora; entero si no tiene ese día). La
curva de la semana y del mes va por día. **Sin migración**, sin crons ni
variables de entorno nuevas: la semana y el mes leen `ventas_por_origen` (0268,
ya aplicada) y los pedidos del día del corte, con la sesión de quien mira; el
mes con su anterior, 143 ms bajo RLS como dueña. La ruta `GET
/api/dashboard/hoy` se reemplaza por `GET
/api/dashboard/pulso?periodo=hoy|semana|mes`: una pestaña del navegador abierta
desde antes del despliegue dirá «No se pudo actualizar…» hasta que se recargue.

Una tienda solo se compara si Kapta tiene todas sus ventas desde el inicio del
periodo anterior (`ORDERS_SYNC_FROM` o su primer pedido, el más tardío); si no,
«sin comparación» y el porqué.

**Qué mirar después.** En el teléfono, «Esta semana» y «Este mes» cambian al
instante y sus cifras no parten en dos renglones. El 25-10-2026 a las 8:45 p.
m. la semana daba 1,486 pedidos y S/ 277,818 (−9 % y −10 % contra la semana
pasada a esa altura) y el mes 5,453 pedidos y S/ 1,019,031 (+17 % y +32 %
contra setiembre a esa altura); las dos coinciden con contar `orders` directo.

**Marcha atrás.** Revertir el commit. No escribe nada en la base.

### 26-10-2026 · Guías de Swayp que Kapta no tiene (0282, MOM §11.2)

Pedido del owner (#KP143754: salió por Swayp desde su panel, Swayp avisó la
entrega y el webhook la descartó porque la guía no estaba en Kapta). Ahora ese
aviso se guarda y Envíos lo enseña con el pedido sugerido hasta que la guía se
registra o se descarta. Sin crons ni variables nuevas (usa
`SWAYP_INVENTORY_ORG_ID`, que ya está).

1. **La 0282, cuando convenga** (antes o después del código). Solo crea la
   tabla `swayp_unknown_guides` con su RLS; no toca filas:

   ```sql
   \i db/migrations/0282_swayp_unknown_guides.sql
   ```

   **El código no la necesita para arrancar**: sin ella el webhook descarta
   como antes (registra el fallo y responde igual) y Envíos no enseña la
   tarjeta. **Comprobar:** `select count(*) from swayp_unknown_guides;` (0 al
   principio: lo anterior a la 0282 no se guardaba).
2. **El código**, por el camino de siempre.
3. **Comprobar** con el próximo aviso de Swayp de una guía que no está en
   Kapta: aparece en Envíos, bajo la cabecera, con su número, su estado y el
   pedido sugerido; al registrar la guía en la ficha (Operar → Swayp → «N° de
   guía Swayp») sale de la lista sola.

**Marcha atrás.** Revertir el commit; la tabla puede quedarse (nada más la lee).

### 26-10-2026 · Aliclik en Lima (solo AUTOECOM) y Tanders sin guías nuevas (0283, MOM §9)

Decisión del owner. En Lima el plan de rutas ofrece Aliclik donde ofrecía
Tanders; en un pedido de Lima la cotización de Aliclik deja elegir solo
AUTOECOM si lo trae (si no, el transporte que ofrezca, con aviso). Tanders deja
de crear guías (`createTandersGuide` responde con el motivo); sus guías vivas
siguen igual. Repro Lima acuerda con Aliclik en lugar de Tanders. Sin crons ni
variables nuevas.

1. **La 0283, antes o con el código.** Solo cambia dos CHECK de Repro Lima
   para admitir `aliclik`; no toca filas:

   ```sql
   \i db/migrations/0283_lima_repro_aliclik.sql
   ```

   Sin ella, elegir Aliclik en la hoja de Repro Lima falla con el error del
   CHECK; lo demás funciona. **Comprobar:**

   ```sql
   select conname, pg_get_constraintdef(oid) from pg_constraint
    where conname in ('lima_repro_cases_agreed_courier_check', 'lima_repro_calls_courier_check');
   ```

2. **El código**, por el camino de siempre.
3. **Comprobar** con el primer pedido de Lima que salga por Aliclik: la
   cotización enseña los transportes; si trae AUTOECOM, solo ese se puede
   elegir. Anotar en el MOM el nombre exacto con que lo devuelve Aliclik.

**Marcha atrás.** `TANDERS_NEW_GUIDES_ENABLED = true` (lib/tanders/new-guides.ts)
y devolver Tanders al plan de Lima; o revertir el commit. La 0283 puede quedarse.

### 27-10-2026 · Formularios abandonados de COD Core → Leads (sin migración, MOM §38.12)

Pedido del owner. COD Core manda cada formulario que pasa a «Formularios
abandonados» o a «Recuperados» a `/api/webhooks/woocommerce/<storeId>/abandonados`,
firmado con el secreto de los webhooks de pedidos de WooCommerce de la tienda
(`X-Kapta-Signature`). Entra como carrito (`draft_orders`, platform
`woocommerce`) y, si es de los últimos 2 días, como lead «Carrito» en la cola.
Sin migración (la 0274 ya trae `draft_orders.platform`), sin crons ni
variables nuevas.

1. **El código**, por el camino de siempre.
2. **Pasar `docs/kapta/cod-core-abandonados.md` al equipo de COD Core.** Hasta
   que COD Core lo mande, no entra nada (la ruta solo responde).
3. **Comprobar** con el primer formulario que llegue:

   ```sql
   select shopify_draft_order_id, status, created_at, customer_phone, total_amount
     from draft_orders where platform = 'woocommerce' order by ingested_at desc limit 10;
   select phone, status, category, draft_order_name from leads
    where draft_order_gid like 'cod-core://%' order by first_seen_at desc limit 10;
   ```

**Marcha atrás.** Que COD Core deje de mandarlos, o revertir el commit. Las
filas `cod-…` de `draft_orders` y sus leads pueden quedarse.

## 0284: retiro de salida Grupo GF antes de despacho

Aplicar db/migrations/0284_gf_cancel_pre_dispatch_output.sql antes de publicar
el botón del Master. Instala el RPC de servicio y el guard de reasignación;
no cancela ni modifica pedidos, solicitudes o salidas existentes al instalarse.
El RPC exige autorización previa por sesión/RLS y orders.cancel_woo en el servidor.
Verificación de transición y rollback: scripts/sql/gf_cancel_output_smoke.sql,
ejecutado por verify-db.sh sobre Postgres desechable.

## 0285: venta WooCommerce terminada, retorno y stock diferidos

Aplicar db/migrations/0285_woo_sale_pending_return.sql antes de publicar el código.
Instala la ficha de seguimiento solo de servicio y RPCs de fin de venta y turnos;
actualiza la recepción GF para estas ventas y bloquea otro despacho. No modifica
ventas ni repone stock al instalarse. Confirmar la tarea /api/cron/woo-sale-returns
en Vercel (minutos 4,8,14,18,24,28,38,44,54,58 de cada hora). La tarea solo cancela en Woo tras recepción e inventario
humanos de todas las salidas; probar la migración con el smoke en Postgres desechable.

### 01-11-2026 · Faltar menos de S/ 1 es redondeo: pago completo y boleta (0293, MOM §6.5 y §35.3)

Decisión del owner (01-11-2026). El precio con descuento deja céntimos
(S/ 134,10) y la clienta yapea redondo (S/ 30 + S/ 104): faltar **menos de
S/ 1** cuenta como pago completo. Sale de «Recogido sin pago completo», no se
le pide saldo y la boleta sale **por el total del pedido**. El código lo
calcula en `lib/payment-rounding.ts`, y `MOM_RESOLUTION_VERSION` sube a
`mom-v1.33` para que el cron recalcule los pedidos ya resueltos. Sin variables
de entorno nuevas.

1. **Migración `0293_invoices_claim_rounding.sql`**, a mano, DESPUÉS de la 0269
   y ANTES del código. Pegar el archivo en el editor SQL de Supabase (con
   `psql`: `psql -1 -v ON_ERROR_STOP=1 "$DATABASE_URL" -f db/migrations/0293_invoices_claim_rounding.sql`).
   Cambia solo `invoice_claim`, con `create or replace` y la misma firma de
   doce argumentos. El cuerpo es el de la 0269, salvo la condición 3: lo
   validado cubre si falta menos de S/ 1 (`v_validated <= p_total - 1` es lo
   que rechaza). No toca filas, ni triggers, ni otra función. El turno sigue
   solo para `service_role`. Es idempotente. Sin el turno de doce argumentos se
   detiene con «La 0293 va después de la 0269…» y no cambia nada.
   Sin la 0293, el código ofrece «Emitir esta boleta» en un pedido al que le
   faltan céntimos y el turno lo rechaza con `sin_pago_completo`: no emite de
   más.
2. Comprobar:
   ```sql
   select count(*) = 1 as un_turno,
          bool_and(pg_get_functiondef(oid) like '%v_validated <= p_total - 1%') as con_redondeo
   from pg_proc where proname = 'invoice_claim';
   ```
3. Desplegar el código.

### 01-11-2026 · La fuente `web`: el botón de WhatsApp de la web de la tienda (0294, MOM §17.4)

Decisión del owner (01-11-2026). Los leads que escriben desde el botón de
WhatsApp de un producto («Hola, quiero pedir … Soy de … / … / …. <enlace>»)
se marcan `source = 'web'` al sincronizar (`extractReferral` en
`lib/kapso.ts`). Un anuncio de Meta o un enlace de Facebook o Instagram gana.
Leads, Consolidado y Productividad la muestran como «Web» / «Web de la
tienda». Sin variables de entorno nuevas; `MOM_RESOLUTION_VERSION` no cambia.

1. **Migración `0294_conversion_fuente_web.sql`**, a mano, ANTES del código.
   Solo `conversion_por_fuente`, con `create or replace`, la misma firma y el
   cuerpo de la 0268 salvo la lista de fuentes con tasa, que suma `web`. Sin
   ella, un lead `web` cae en `sin_tasa` y desaparece de «Conversión por
   fuente». No toca filas. Es idempotente.
2. Comprobar:
   ```sql
   select pg_get_functiondef('public.conversion_por_fuente(uuid[], date, date)'::regprocedure)
          like '%''fb_web'', ''web'', ''cod_cart''%' as con_web;
   ```
3. Desplegar el código. Los leads nuevos del botón se marcan solos; los que ya
   estaban en la cola se marcan cuando la sincronización los vuelve a leer.

### 01-11-2026 · El envío pagado en la agencia: hasta S/ 15 sin comprobante (0296, MOM §6.5 y §35.3)

Decisión del owner (01-11-2026). En Agencia (Shalom u Olva), con el paquete ya
recogido, lo que le falta a lo validado hasta **S/ 15** es el envío que la
clienta pagó en el mostrador y el pedido está pagado completo
(`lib/agency-shipping.ts`): sale de «Recogido sin pago completo», la ficha lo
enseña como «Envío pagado en agencia» y la boleta sale por el total. Pide al
menos dos pagos validados con el adelanto entre ellos y ninguno sin validar.
`MOM_RESOLUTION_VERSION` sube a `mom-v1.34` para que el cron recalcule. Sin
variables de entorno nuevas.

1. **Migración `0296_invoices_claim_agency_shipping.sql`**, a mano, DESPUÉS de
   la 0293 y ANTES del código. Cambia solo `invoice_claim`, con `create or
   replace` y la misma firma de doce argumentos; el cuerpo es el de la 0293
   salvo la condición 3, que además acepta el envío pagado en la agencia
   (Agencia con el paquete recogido en `order_master`, al menos dos pagos
   validados con el adelanto, hasta S/ 15). No toca filas. Es idempotente. Sin
   la 0293 se detiene con «La 0296 va después de la 0293…».
2. Comprobar:
   ```sql
   select count(*) = 1 as un_turno,
          bool_and(pg_get_functiondef(oid) like '%p_total - v_validated <= 15%') as con_envio_agencia
   from pg_proc where proname = 'invoice_claim';
   ```
3. Desplegar el código.

### 01-11-2026 · Grupo GF: el reprogramado que el motorizado conserva pasa sin su hoja (sin migración, MOM §29.7)

Pedido del owner. En Reparto y liquidación, «Sale con él en otra ruta…» en un
reprogramado que sigue en su caja, y la lista de lo que el motorizado conserva
de rutas anteriores con «Pasar a esta ruta». En la app, «Me lo quedo y lo
llevo mañana» al reportar un reprogramado. Usa `gf_carry_over` (0234, 0248),
que ya está en la base. Sin migración, crons ni variables.

1. **El código**, por el camino de siempre.
2. **Comprobar** con un reprogramado de Alexis: al pasarlo, la parada vieja
   dice «Pasó a la ruta del dd/mm» y la ruta nueva tiene la parada pendiente.

**Marcha atrás.** Revertir el commit. Lo ya pasado queda como un traspaso de
la hoja.

### 01-11-2026 · Despacho del día: «Reintentos para hoy», solo lo acordado en Repro Lima (sin migración, MOM §29.13)

Decisión del owner: solo la tienda llama y decide un reintento en Lima. La cola
de Grupo GF deja de traer los «Por reprogramar Lima» sin día acordado en Repro
Lima; la tarjeta «Por reprogramar» pasa a «Reintentos para hoy». Las cajas que
el motorizado todavía tiene siguen en «Devoluciones». Sin migración, crons ni
variables.

1. **El código**, por el camino de siempre.
2. **Avisar al equipo de Despacho**: lo que no tenga acuerdo ya no aparece en
   su cola; la línea «N esperan a la tienda en Repro Lima» dice cuántos.

**Marcha atrás.** Revertir el commit.

### 01-11-2026 · Repro Lima solo para la tienda: el rol «Despacho y Grupo GF» deja de traerla (sin migración, MOM §9.5)

Decisión del owner (entrega 4 de la propuesta de separar Repro Lima y Grupo
GF): llamar al cliente y acordar un reintento en Lima es solo de la tienda. El
rol «Despacho y Grupo GF» ya no trae `repro_lima.manage`; quien además tiene
«Asesora» sigue entrando. Los permisos se calculan en el código: sin
migración, crons ni variables.

1. **El código**, por el camino de siempre.
2. **Avisar**: al 01-11-2026 pierden Repro Lima las cuatro personas con
   «Despacho» sin «Asesora» (en Equipo se ve quiénes). Si alguna debe seguir
   llamando, se le da el rol «Asesora» o el permiso suelto en Equipo.

**Marcha atrás.** Revertir el commit.

### 01-11-2026 · La fecha que el cliente da en la puerta programa la salida (sin migración, MOM §29.7)

Decisión del owner: Grupo GF le impone a la tienda la reprogramación que ya
tiene. El reporte «No entregado · Reprogramado por el cliente» con fecha
programa la salida de Grupo GF para ese día; en Repro Lima sale en
«Programados» como «Acordado en la puerta», sin llamar. Reemplaza la decisión 7
del 12-10-2026. Sin migración, crons ni variables.

1. **El código**, por el camino de siempre.
2. **Avisar** a la tienda y a los motorizados: la fecha que anotan en la puerta
   ya programa la salida.

**Marcha atrás.** Revertir el commit. Los programas ya escritos quedan; se
quitan con «Quitar la fecha» en Despacho del día.

### 01-11-2026 · Envío pagado en la agencia con un solo pago, y la recogida del courier prueba la salida (0298, MOM §6.5)

Dos decisiones del owner. El envío pagado en la agencia (hasta S/ 15 sin
comprobante, Agencia con el paquete recogido) vale también con **un solo**
pago validado. Y una devolución queda probada si el courier recogió el paquete
(`custody_transferred_at`), aunque la guía no traiga fecha de despacho.
`MOM_RESOLUTION_VERSION` sube a `mom-v1.35` para que el cron recalcule. Sin
variables de entorno nuevas.

1. **Migración `0298_invoices_claim_agency_one_payment.sql`**, a mano, DESPUÉS
   de la 0296 y ANTES del código. Solo `invoice_claim`, con `create or replace`
   y la misma firma; el cuerpo es el de la 0296 salvo que el envío pagado en la
   agencia ya no exige dos pagos ni el adelanto. No toca filas. Es idempotente.
2. Comprobar:
   ```sql
   select count(*) = 1 as un_turno,
          bool_and(pg_get_functiondef(oid) not like '%v_live >= 2%') as un_pago
   from pg_proc where proname = 'invoice_claim';
   ```
3. Desplegar el código.

### 02-11-2026 · Filtro «Producto» en el Master de Pedidos (0300, MOM §6)

Pedido del owner. El Master filtra por producto (título sin la variante; basta
con uno), con su cifra de pedidos por opción. Sin `MOM_RESOLUTION_VERSION`
nuevo: la migración rellena todo lo existente y el recálculo de cada pedido
mantiene la columna. Sin crons ni variables de entorno.

1. **Migración `0300_order_master_product_titles.sql`**, a mano, ANTES del
   código. Añade `order_master.product_titles` (`text[] not null default
   '{}'`), `order_product_titles(jsonb)` (la regla en SQL), la rellena desde
   `orders.line_items` en UN `UPDATE` (35.322 filas al 02-11-2026: ~1,2 s de
   cálculo y la reescritura de cada fila; segundos o pocas decenas de
   segundos), y después crea el índice GIN `order_master_product_titles_idx` y
   `order_master_product_options(uuid[])` (security invoker; `authenticated` y
   `service_role`). Es idempotente: re-aplicarla no reescribe filas iguales.
   Como la 0264, mueve `updated_at` de las filas que rellena. Mejor en una hora
   tranquila: el recálculo que toque esas filas espera al commit.
2. Comprobar:
   ```sql
   select count(*) filter (where cardinality(product_titles) = 0) as sin_producto,
          count(*) as total
   from order_master;
   select jsonb_array_length(order_master_product_options(array(select id from stores))) as opciones;
   ```
   `sin_producto` debe ser 0 o casi (todos los pedidos traían líneas).
3. Desplegar el código. Si sale antes que la migración, el Master no se cae: el
   recálculo escribe sin la columna, la píldora «Producto» no aparece y un
   `?pr=` en la URL se ignora con un aviso.

**Marcha atrás.** Revertir el commit. La columna, el índice y las funciones
pueden quedarse (nadie más los lee).

### 02-11-2026 · El homónimo de Lima y la guía Swayp a Lima de un pedido de provincia (sin migración, MOM §19.0 y §19.0.2)

Pedido del owner tras #KP142611 (La Victoria de Chiclayo con la guía Swayp
impresa a La Victoria de Lima). Dos reglas: el Master no da provincia
Lima/Callao a un distrito homónimo cuando el pin, el ubigeo de la primera guía
de Aliclik o la región dicen otra cosa (una provincia capital como «Chiclayo» se
lee como su departamento), y ninguna guía Swayp sale a Lima para un pedido de
Provincia COD, Agencia, de otro departamento o con el pin fuera de Lima.
`MOM_RESOLUTION_VERSION` sube a `mom-v1.36` para que el cron recalcule. Sin
migración, crons ni variables de entorno.

1. **El código**, por el camino de siempre.
2. **Avisar** a quien crea guías Swayp: el aviso «Destino contradictorio» se
   resuelve con «Corregir ubicación» en el pedido, no reintentando.

**Marcha atrás.** Revertir el commit. Las filas recalculadas con `mom-v1.36`
vuelven a calcularse con la versión anterior en la siguiente pasada del cron.

## 02-11-2026 · 0301 — coordenada por dirección para la guía automática de Provincia COD

- **Migración `0301_order_geocodes.sql`:**
  - tabla `order_geocodes`, la caché por pedido, con RLS y sin políticas;
  - `chatby_auto_settings.geocode_enabled`, encendido por defecto.
- **Aplicarla antes del código.** Sin la columna, la pasada no consulta a Google (`geocode_enabled` se lee como apagado).
- **Usa** `GOOGLE_GEOCODING_API_KEY` (ya en Vercel) y el cupo de 400 por día de «v3 requests per day».

### 03-11-2026 · La programación de Urpi registra el despacho (0302, MOM §30.10 y §30.11)

Decisión del owner tras la auditoría del 26/10 al 02/11: 85 de 101 pedidos
programados a Urpi no tenían salida de Urpi en Kapta. Al guardar una
programación, la caja «Por definir» del pedido pasa a salida de Urpi en ruta
(`lib/urpi-dispatch.ts`); cuando Urpi reporta la entrega, esa salida se cierra.
La programación también desempata el vínculo del reporte de Urpi
(`link_method = programacion`). Sin `MOM_RESOLUTION_VERSION` nuevo, crons ni
variables de entorno.

1. **Migración `0302_urpi_link_programacion.sql`**, a mano, ANTES del código.
   Solo cambia la restricción de `urpi_report_rows.link_method` para admitir
   `programacion`; no toca filas. Es idempotente.
2. Comprobar:
   ```sql
   select pg_get_constraintdef(oid) from pg_constraint
   where conname = 'urpi_report_rows_link_method_check';
   ```
   Debe incluir `'programacion'`.
3. Desplegar el código. Si sale antes que la migración, una carga del reporte
   con un vínculo por la programación falla al guardar ese lote.
4. **Avisar** a quien programa Urpi: cargar el Excel del mes cada día (o
   configurar la lectura de Google). El aviso de la carga nombra los pedidos
   con otra salida viva o sin caja «Por definir» para revisarlos a mano.

**Marcha atrás.** Revertir el commit. Las salidas ya pasadas a Urpi en ruta se
quedan como están (son hechos registrados); la restricción ampliada puede
quedarse.

### 03-11-2026 · Una guía de Aliclik anulada suelta el candado de creación (0303, MOM §10.2)

El candado de `aliclik_order_requests` admitía una sola intención viva por
pedido para siempre: una guía anulada impedía volver a salir por Aliclik, y la
cadena de reintentos de Lima (AUTOECOM → ALIDRIVER) chocaba con «Este pedido ya
tiene una guía en Aliclik» (#KP200108). Sin crons, variables ni
`MOM_RESOLUTION_VERSION` nuevos.

1. **Migración `0303_aliclik_intent_release.sql`**, a mano, ANTES del código.
   Suma `released_at` y `released_reason` y rehace el único parcial
   excluyendo las soltadas, con el mismo nombre. No toca filas. Es idempotente.
2. Comprobar:
   ```sql
   select indexdef from pg_indexes where indexname = 'aliclik_order_requests_live_uniq';
   ```
   Debe terminar en `WHERE ((status <> 'failed'::text) AND (released_at IS NULL))`.
3. Desplegar el código. **Si sale antes que la migración, ninguna guía de
   Aliclik se puede crear** (la creación lee `released_at` antes del candado).

**Marcha atrás.** Revertir el commit. Las columnas pueden quedarse; para volver
al candado anterior hay que recrear el índice con `where status <> 'failed'`,
lo que falla si ya hay pedidos con una intención soltada y otra viva.

### 03-11-2026 · El detalle del Excel de Aliclik: subestado y comentario del motorizado (0304, MOM §9)

El Excel de Aliclik trae «SUB ESTADO» y «ÚLTIMO COMENTARIO MOTORIZADO», que
la API no da. Kapta los guarda en la guía al subir el reporte, los muestra en
la ficha y en Repro Lima, y la cadena de reintentos toma DE VIAJE y POR
CLIENTE como reprogramado. Sin crons ni variables nuevas.

1. **Migración `0304_aliclik_report_detail.sql`**, a mano, ANTES del código.
   Suma `shipments.aliclik_sub_status` y `aliclik_rider_comment`. No toca
   filas. Es idempotente.
2. Desplegar el código. Si sale antes que la migración, Repro Lima y la ficha
   del envío no cargan (leen las columnas nuevas); la importación del Excel sí
   sigue (las quita en el reintento).
3. **Avisar** a quien sube los reportes: volver a subir el Excel de Aliclik
   cada día para tener el subestado y el comentario.

**Marcha atrás.** Revertir el commit. Las columnas pueden quedarse.

### 03-11-2026 · Lima tiene su ventana de recuperación: 21 días (sin migración, MOM §11)

Decisión del owner: la ventana de 7 días de Kenku y Aurela (01-11-2026) era
para Provincia; Lima se queda con unas tres semanas. `LIMA_RECOVERY_DAYS = 21`
y `recoveryWindowDaysForOperation` (`lib/reproprovincia.ts`) eligen la ventana
por operación en el Master, en el barrido de ventanas vencidas y en Envíos.
`MOM_RESOLUTION_VERSION` sube a `mom-v1.37` para que el cron recalcule: los
intentos fallidos de Lima de hace 8–21 días vuelven de anulado o devuelto a
«En curso · Por reprogramar Lima». Sin migración, crons ni variables de
entorno; `return_recovery_max_days` de las tiendas no cambia.

1. **El código**, por el camino de siempre.
2. **Comprobar** tras la pasada del cron que los 20 pedidos con la salida de
   Urpi cancelada entre el 16 y el 26-10 están en `por_reprogramar_lima`.

**Marcha atrás.** Revertir el commit. Las filas recalculadas con `mom-v1.37`
vuelven a calcularse con la versión anterior en la siguiente pasada del cron.

### 03-11-2026 · La programación de Urpi toma la caja que Grupo GF no entregó (0305, MOM §9.1 y §30.10)

Decisión del owner tras #KP200665: Yordani (Grupo GF) no la entregó el 29/10,
nadie la recibió en oficina, el 31/10 salió con Urpi y el 02/11 Urpi la
canceló. Kapta veía «otra salida viva», no registraba el despacho y el pedido no
entraba a «Reintentos Aliclik». Ahora, si la única salida viva es la propia de
Grupo GF y su motorizado la reportó «No entregado» en una ruta anterior al día
programado, la programación la recibe en oficina, cancela la solicitud de Grupo
GF y la pasa a Urpi en ruta, en una sola transacción. Simulado el 03-11-2026
sobre producción: 32 pedidos (25 en «Por reprogramar Lima» y 7 entregados por
Urpi con la caja de Grupo GF abierta). Sin crons ni variables nuevas.

1. **Migración `0305_urpi_take_gf_output.sql`**, a mano, ANTES del código. Crea
   `urpi_take_gf_output(uuid, date, text)` (solo `service_role`). No toca filas
   al aplicarse. Es idempotente.
2. Comprobar:
   ```sql
   select proname from pg_proc where proname = 'urpi_take_gf_output';
   ```
3. Desplegar el código. Si sale antes que la migración, nada cambia: esas cajas
   se siguen nombrando como «otra salida viva».
4. La lectura automática de Google la aplica sola en su siguiente pasada (cada
   15 minutos). Los 7 entregados quedan en el aviso «entregados por Urpi siguen
   con su salida sin cerrar» de Programaciones Urpi: «Pasar a salida de Urpi
   entregada».

**Marcha atrás.** Revertir el commit: la programación vuelve a nombrar esas
cajas. Las salidas que ya pasaron a Urpi se quedan como están; la función puede
quedarse (nadie más la llama) o borrarse con
`drop function public.urpi_take_gf_output(uuid, date, text);`.
### 11-11-2026 · Reconocer Icefit en las consultas de Leads

Alias de catálogo para «Icefit» / «Ice fit»: el subtítulo del molde de hielo
no es obligatorio. «Hielo» sin nombre no identifica un producto; se conservan
las ambigüedades de dos referencias distintas. Sin migración. El barrido completo
usa las RPC privadas de 0331 y conserva estados, reservas e historial.

Para terminar el barrido manual sin exportar conversaciones, configurar solo
en producción `LEAD_PRODUCT_REVIEW_ACCESS` como secreto JSON con `token`
aleatorio, `expiresAt` ISO y `storeIds` explícitos. POST a
`/api/internal/leads/product-review?storeId=...` con bearer; repetir mientras
`complete=false`. Cada petición procesa hasta 20 lotes de 1000 y reanuda su
cursor independiente. `&mode=counts` devuelve los conteos agregados usando
los mismos resolvers que la lista, para ambos modos de producto y estados.
No programa crons ni envía mensajes. Retirar el acceso al terminar; aunque
quede una versión desplegada, el token deja de funcionar al caducar.
