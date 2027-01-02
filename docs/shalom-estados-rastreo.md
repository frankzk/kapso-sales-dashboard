# Estados de despacho de Shalom (API de rastreo)

Base de conocimiento de los estados que devuelve `api.shalom-api-peru.com` al
rastrear un envío, cómo se traducen a los estados del Master de Pedidos, y qué
hay que saber antes de construir algo sobre ellos.

Para el resto de la integración (crear guías, anular, rótulos, credenciales) ver
`DEPLOY.md` §5o.

---

## Los siete hitos

El objeto `status` trae **siempre las siete claves**. No hay un catálogo que
consultar ni estados que aparezcan con el tiempo: la lista es cerrada.

Los hitos que todavía no ocurrieron llegan en **`null`**, y eso es lo normal en
un envío en curso — **no es un error**.

| Hito | Qué significa |
|---|---|
| `registrado` | La orden se registró en el sistema de Shalom. |
| `origen` | Recibido físicamente en la agencia de origen. |
| `transito` | En viaje entre agencias. |
| `demora` | Incidencia que retrasó el envío. Normalmente `null`. |
| `destino` | Llegó a la agencia de destino. |
| `entregado` | Entregado al destinatario. |
| `reparto` | Salió a reparto a domicilio. `null` si la entrega es en agencia. |

Cada hito trae **un solo campo `fecha`**, con formato `YYYY-MM-DD HH:MM:SS` —
la hora va dentro, no hay campo `hora` aparte.

`transito` es el único con datos extra: `cargueros[]` (todos los transportistas
que movieron el paquete) y `carguero` (el último). Esos ids son el `cap_id` que
pide la Guía de Remisión del Transportista.

---

## Cómo se traducen a nuestros estados

En `lib/shalom/tracking.ts`, puro y testeado (`test/shalom-tracking.test.ts`).

| Hito de Shalom | `delivery_status` | `pickup_state` |
|---|---|---|
| solo `registrado`, o ninguno | `pendiente` | `pendiente_de_envio` |
| `origen` | `pendiente` | `registrado_en_agencia` |
| `transito` | `en_ruta` | `en_transito` |
| `destino` | `pendiente` | `disponible_para_recojo` |
| `reparto` | `en_ruta` | `en_reparto` |
| `entregado` | `entregado` | `recogido` |
| `demora` | *no cambia el estado* | marca `delayed` aparte |

### Dos decisiones que no son obvias

**Gana el hito más avanzado, no el último con fecha.** Un envío entregado sigue
trayendo `registrado` con su fecha: leer los hitos como banderas independientes
mostraría siempre el estado más atrasado. Se leen como una escalera.

**`destino` no es «entregado».** Llegar a la agencia de destino deja la guía
**viva** (`pendiente`), esperando a que el cliente vaya a recogerla. Es lo
correcto para la operación con clave de recojo, y coincide con el criterio que ya
usaba el adaptador de reportes de agencia.

**`reparto` gana a `destino`**, porque solo puede ocurrir después.

**La fecha de `destino` no es la primera llegada.** Shalom la mueve mientras el
paquete sigue en la agencia. Medido el 05-10-2026: dos retornos que llevaban 37
y 38 días ahí salieron con una fecha de `destino` de 10 y 8 días antes. Para
saber desde cuándo está el paquete en la agencia se usa la primera llegada que
quedó en la línea de tiempo, el `disponible_para_recojo` de esa guía. Así lo
hace la regla del «entregado» que es el retorno (MOM §12).

---

## Los dos modos de la API

| | Qué pide | Qué devuelve |
|---|---|---|
| **Estado** | solo `X-API-Key` | `status` (los 7 hitos). `detailed: false` |
| **Detallado** | además credenciales de Shalom Pro | añade `order`. `detailed: true` |

**El modo estado no necesita credenciales de Shalom Pro.** Eso es lo que hace
viable el cron: sin login de ~90 s, sin sesión que renovar, y **una sola llamada
cubre guías de cualquier tienda a la vez**.

Si las credenciales fallan, la respuesta **degrada al modo estado** en vez de
romper. El campo `detailed` dice qué esperar.

> ⚠️ **El modo detallado sirve de poco.** Desde julio de 2026 Shalom dejó de
> enviar `origen`, `destino`, `remitente`, `destinatario` y `comprobante` dentro
> de `order`: llegan **vacíos** (en cero, para no romper el shape de quien ya los
> leía). **No construir nada sobre esos campos.** De `order` sí llegan los
> identificadores, las fechas, `contenido`, `monto`, `tipo_pago`, `estado_pago` y
> los flags (`entregado`, `reparto`, `aereo`).
>
> Por eso nuestro cron **no pide el modo detallado**: el estado sale entero de
> `status`.

---

## Endpoints

| Endpoint | Para qué |
|---|---|
| `GET /v1/tracking?numero=…&codigo=…` | Una guía. **`numero` y `codigo` van juntos**, o `ose_id` solo |
| `POST /v1/tracking/batch` | **Hasta 50 guías por llamada.** Lo que usa el cron |
| `GET /v1/tracking/{ose_id}/events` | Solo el `status`, si ya tienes el `ose_id` |
| `GET /v1/tracking/{ose_id}/grt?cap_id=…` | Enlace a la Guía de Remisión |

### Los dos papeles de una guía

Cuelgan los dos de `/v1/orders/{ose_id}/`, y son **documentos distintos**:

| Endpoint | Qué es | Forma |
|---|---|---|
| `GET /v1/orders/{ose_id}/label` | Rótulo, el que se pega en la caja | Apaisado, ~1,85:1 |
| `GET /v1/orders/{ose_id}/voucher` | **«Ticket Shalom»**, la constancia del mostrador | Tira vertical |

> **El voucher NO está bajo `/v1/tracking`.** Aquí estuvo apuntado meses como
> `GET /v1/tracking/{ose_id}/voucher`, «fuera de servicio, 404 siempre». El 404
> era real, pero no porque el documento no existiera: la ruta estaba mal. Cuelga
> de `/v1/orders`, hermana del rótulo. Lo confirmó el proveedor del wrapper el
> 08/09/2026, después de que se pidiera el ticket bajando cada envío a mano
> desde pro.shalom.pe con el botón «Descargar Ticket Shalom».
>
> La lección no es el typo: es que un 404 se leyó como «esto no se puede» y
> nadie volvió a preguntar. Es el mismo error que tuvo 93 guías sin rastrear
> por el `422` de `numero` y `codigo`.

### Sobre los identificadores

> **`numero` y `codigo` VAN JUNTOS. Ninguno de los dos sirve solo.**
>
> Comprobado contra la API el 03/08/2026, con la guía `90484321` / `WWCP`:
>
> | Se manda | Contesta |
> |---|---|
> | solo `numero` | `422 Ingrese un código de orden` |
> | solo `codigo` | `422 Ingrese un número de orden` |
> | solo `ose_id` | **funciona** (desde el 14-12-2026, solo si no se ha movido) |
>
> Los dos errores se reclaman el uno al otro, pero **por separado cada uno
> parece decir «esa guía no existe»** — y esa lectura equivocada tuvo las 93
> guías sin rastrear desde el primer día, con el cron corriendo cada media hora
> y rechazando el 100 %.
>
> **Desde el 14-12-2026** el `ose_id` solo contesta `422 Ingrese un código de
> orden` en cuanto la guía se mueve. Se pregunta siempre por `numero` + `codigo`;
> el `ose_id` queda de segunda para la guía hecha a mano cuyo código se rechaza
> (`shalomTrackFallback`, 02-01-2027).

- **`numero`** — la guía, 8 a 10 dígitos (ej. `89980799`). Es lo que guardamos
  como `guide_code`. **Nunca va solo.**
- **`codigo`** — alfanumérico de 4 (ej. `77PH`). Guardado en `shalom_codigo`.
  **Por sí solo no resuelve el estado**: hay que usarlo junto al `numero`, o con
  credenciales de Shalom Pro. Deja de ser un adorno del rótulo: **sin él no hay
  rastreo**, así que una guía vinculada a mano sin código no se puede seguir.
- **`ose_id`** — id interno. No se puede averiguar; lo devuelve `POST /v1/orders`
  y lo guardamos en `shalom_ose_id`. Es el handle para eventos, comprobante y GRT.

> **SIN VERIFICAR: ¿el rastreo devuelve el `ose_id`?** «No se puede averiguar»
> es lo que sabemos, no lo que hemos probado. El modo detallado añade un bloque
> `order` que —según su documentación— trae «los identificadores», sin decir
> cuáles. Si el `ose_id` está ahí, se resuelve `numero + codigo → ose_id`, y con
> eso una guía creada **en mostrador** pasa a tener rótulo descargable, igual que
> las emitidas antes de que existiera la caché. Si no está, no hay nada que
> construir.
>
> Lo comprueba `scripts/shalom-probe.mjs` con `SHALOM_GUIA` y `SHALOM_CODIGO`
> (solo lectura). Busca el `ose_id` a cualquier profundidad, dice en qué ruta
> apareció y, si aparece, pide los tres documentos para ver cuáles responden.
> **Hasta que alguien lo corra, esto es una hipótesis.**

### El batch, en detalle

> **`ose_id` va como STRING.** En su documentación el ejemplo es
> `{ "custom_id": "pedido-002", "ose_id": "584210" }` — entre comillas. En
> nuestra base es un `bigint`, y mandarlo como número devuelve
> **`400 body JSON inválido`**.
>
> Y ese 400 **tumba el LOTE ENTERO, no el item**: la regla de "un item malo no
> estropea el batch" solo vale para errores de negocio, no para un envelope
> malformado. Un tipo mal puesto deja sin rastrear a las 50 guías de la tanda.

- **`custom_id`** es una etiqueta libre que devuelven **verbatim**. Le mandamos
  el id del envío, así que el resultado se correlaciona sin adivinar.
- **Los errores son por item, no por batch**: una guía inexistente vuelve con
  `ok: false` y su error, y el HTTP sigue siendo **200**. Solo da 400 si el
  envelope está malformado (JSON inválido, `items` vacío, o más de 50).
- El orden de `results` **se conserva**.

Por eso el llamador **itera resultados** en vez de confiar en que la ausencia de
excepción signifique que todo salió bien.

---

## Webhooks — la alternativa a este cron

**Shalom SÍ tiene webhooks de rastreo.** Este documento afirmaba lo contrario, y
sobre esa afirmación se construyó el cron de sondeo. Es falso:

| Endpoint | Para qué |
|---|---|
| `PUT /v1/webhooks` | Registra la URL. Devuelve el `signing_secret` **una sola vez** |
| `POST /v1/tracking/subscriptions` | Suscribe una guía por `numero` + `codigo` |
| `"track": true` en `POST /v1/orders` | Suscribe la guía al crearla. Best-effort |
| `DELETE /v1/tracking/subscriptions/{id}` | Desuscribe y libera cupo |

Empujan un POST firmado (`HMAC-SHA256`, header `X-Shalom-Signature`) en cada
cambio de hito, con el timeline completo — no hace falta volver a llamar al API.
Eventos: `tracking.updated`, `tracking.delivered` (cierra la suscripción sola) y
`tracking.expired` (~21 días).

**Lo que hay que mirar antes de migrar:**

- **Cupo de 50 suscripciones activas a la vez** (ajustable por plan). Hoy hay 93
  guías vivas: no entran. Como las entregadas se auto-desuscriben, el cupo rota,
  pero 93 > 50 significa que el cron no se puede apagar del todo todavía.
- **Verificación de propiedad**: al registrar mandan un `webhook.ping` con un
  `challenge` que hay que devolver en el body. **Se envía UNA sola vez y no lo
  reintentan** — el endpoint tiene que estar desplegado ANTES del `PUT`.
- Entrega *at-least-once*: hay que deduplicar por `X-Shalom-Event-Id`.
- Los estados `devuelto` y `cancelado` **no llegan por este canal**.

---

## Cupo

**60 requests/minuto por API key**, confirmado por la cabecera
`X-RateLimit-Limit`.

Lo que engaña es el `remaining`: la primera llamada de una sonda recién arrancada
ya mostraba **14 disponibles**, no 59. No es que el techo sea más bajo — es que
**la API key es una sola para todas las tiendas** (es de la cuenta de Kapso), así
que el contador refleja lo que gasta *todo el mundo* a la vez.

Consecuencias prácticas: el cupo que ves no es tuyo, puede estar casi agotado sin
que hayas hecho nada, y conviene vigilar la cabecera a medida que entren más
tiendas. Agotarlo devuelve un error **parecido al de una key vencida**, que es un
síntoma muy confundible.

---

## Cómo consultarlo a mano

Con la API key en la variable de entorno. **No hacen falta** las credenciales de
Shalom Pro.

Una guía:

```powershell
curl.exe -s -H "X-API-Key: $env:SHALOM_API_KEY" `
  "https://api.shalom-api-peru.com/v1/tracking?numero=89980799&codigo=77PH"
```

Varias de golpe (hasta 50):

```powershell
# Cada item necesita numero + codigo, o bien ose_id a secas.
$body = @{ items = @(
  @{ custom_id = "a"; numero = "89980799"; codigo = "77PH" }
) } | ConvertTo-Json -Depth 4
curl.exe -s -X POST -H "X-API-Key: $env:SHALOM_API_KEY" `
  -H "content-type: application/json" -d $body `
  "https://api.shalom-api-peru.com/v1/tracking/batch"
```

---

## La clave de recojo

Cuatro dígitos, y Shalom rechaza tres formas:

| Forma | Ejemplo | Cómo se supo |
|---|---|---|
| Los 4 dígitos iguales | `1111` | Documentado |
| Escalera ascendente | `1234` | Documentado |
| **Parece un año** | `1965` | **Un 400 en producción** |

La tercera **no estaba en su documentación**. Salió el 08/09/2026: el generador
sacó `1965` al azar y la creación murió con
`400 pickup_code inválido: "1965" parece un año del calendario y Shalom lo
rechaza por seguridad`.

> **El rango 1900–2099 es una inferencia nuestra**, no un dato de Shalom. Lo
> único comprobado es que `1965` se rechaza. Es la lectura razonable de «parece
> un año» y cuesta 200 de los 10.000 códigos —un 2 %—, así que pasarse de ancho
> no quita nada. Si algún día rechazan uno fuera del rango, se amplía.

La regla dice qué acepta Shalom **al crear**. Por eso el registro manual de una
guía hecha en mostrador usa `pickupCodeFormatError`, que no la aplica: una clave
que Shalom ya emitió no se puede rechazar por una suposición nuestra sobre su
regla — sería impedir que se registre un envío real.

## Vía aérea

**Se elige al crear la guía**, no eligiendo otra agencia. En el panel de Shalom
la misma sucursal aparece dos veces en el desplegable —«AV JOSE A. QUIÑONES» y
«… - AEREO»— pero la API devuelve **una sola agencia** con un campo `aereo: true`.
Lo que decide la vía es un flag del pedido: `aereo` en el cuerpo de
`POST /v1/orders`.

Cada agencia trae además dos listas que la búsqueda ya devolvía y que conviene
mirar antes de ofrecer la opción:

| Campo | Qué es |
|---|---|
| `aereo` | La agencia tiene servicio aéreo. **No** dice desde dónde. |
| `origenes_aereos[]` | Ids de agencias de origen **con vuelo hasta ella**. |
| `destinos_aereos[]` | Lo simétrico, hacia dónde vuela. |
| `reparto_habilitado` | `false` → solo recojo en agencia, sin entrega a domicilio. |

`aereo: true` **no** garantiza que haya vuelo desde nuestra agencia de origen:
eso lo dice `origenes_aereos`. En el modal la casilla solo aparece si la agencia
vuela, y se bloquea si nuestro origen no está en esa lista — marcarla ahí sería
pedir una vía que no existe. Si Shalom no devuelve las listas, se deja elegir y
no se afirma nada: impedirlo por falta de dato bloquearía un envío legítimo.

> **«No vuela» y «no lo sabemos» no son lo mismo.** La agencia apuntada al
> cobrar (0073) se guarda con id y nombre y nada más, así que el modal la
> reconstruía sin `aereo` — y la casilla desaparecía. El efecto era el inverso
> del buscado: cuanto mejor se hacía el proceso, menos sabía quien creaba la
> guía, y un envío a Iquitos se quedaba sin la única vía que existe. Ahora el
> modal pide la agencia completa por su id (`loadShalomAgency`) al abrirse, y
> `shalomAirRoute` responde `unknown` —no `offered: false`— cuando el campo
> viene ausente. Solo un `aereo: false` del directorio esconde la casilla.

Del mismo viaje sale `reparto_habilitado`: cuando es `false` el modal avisa de
que esa agencia es **solo recojo**. Antes tampoco se veía, por la misma razón.

> ⚠️ **La cotización puede no reflejar el recargo.** `POST /v1/tariff/calculate`
> no acepta el flag `aereo` en su cuerpo documentado, así que el precio que se ve
> antes de crear puede no incluirlo. El modal lo avisa cuando la casilla está
> marcada.

**Ejemplo real.** Iquitos no tiene acceso por carretera y sus seis agencias son
`aereo: true`. La de *AV JOSE A. QUIÑONES* (San Juan Bautista) es la **594**, y
en sus `origenes_aereos` figura la **587** (AV Bolívar, Pueblo Libre), así que
esa ruta es viable. Tiene `reparto_habilitado: false` —solo recojo— y horario de
lunes a viernes. La **460** (Jr. Bolognesi) es la principal de Iquitos y sí tiene
reparto a domicilio.

## El cron que lo aplica

`/api/cron/shalom-reconcile`, cada 30 min (`vercel.json`).

- Solo consulta guías **vivas** y **creadas por API** (con `shalom_ose_id`). Las
  terminales dejan de preguntarse: no gastan cupo a cambio de nada.
- **Solo escribe cuando el estado cambia de verdad.** Sin esa comparación, cada
  pasada tocaría cada fila, ensuciaría el `updated_at` que el Master usa para
  ordenar por movimiento, y llenaría la línea de tiempo de eventos idénticos.
- Techo de 20 batches (1.000 guías) por pasada, porque el cupo es compartido.
- **Cuando una guía pasa a `transito`, encola el aviso por WhatsApp a la
  clienta** (`lib/shalom/transit-notify.ts`, MOM §12) y, al terminar el
  rastreo, drena la cola con el tiempo que le quede. Encolar y enviar van
  separados a propósito: el envío puede tardar (baja el ticket) y puede fallar,
  y esa transición solo se ve una vez. El informe lo cuenta en `avisos`.

Forzarlo a mano:

```powershell
curl.exe -s -H "Authorization: Bearer $env:CRON_SECRET" `
  "https://kapso-sales-dashboard.vercel.app/api/cron/shalom-reconcile"
```

Devuelve `{ scanned, applied, failed }`.

> **Si `scanned` es 0 pero hay guías vivas**, o si `last_report_at` sigue en
> `null` en todas las filas de `shipments` con `courier='shalom'`, el cron no está
> corriendo. En el plan Hobby de Vercel los crons corren **una vez al día**: la
> cadencia de 30 min necesita Pro.

---

## Por qué no hay webhook

Shalom **no ofrece webhook**. Y la vía de entrada que existe en el panel —subir
su reporte Excel— **nunca se usó para Shalom** en esta operación: comprobado en
la base, 0 guías de Shalom ingeridas por reporte frente a ~3.000 de Aliclik.

Sin cron, las guías creadas por API se quedaban congeladas en el estado con el
que nacían, y el Master decía «pendiente» indefinidamente — que no es un dato,
es un vacío disfrazado. De ahí que el rastreo sea la única fuente de estados.
