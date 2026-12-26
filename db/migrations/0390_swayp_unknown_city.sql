-- 0390_swayp_unknown_city.sql — un destino que Swayp no conoce no traba el pedido
-- (MOM §11; owner 26-12-2026, #KP210314).
--
-- QUÉ PASABA. Swayp contesta un destino que no tiene con HTTP 500, «No se
-- encontraron datos para la ciudad 120901!». Desde la 0383 solo un 4xx era un
-- rechazo, así que la emisión quedaba en `review` y cada intento siguiente decía
-- «Hay un intento anterior sin confirmar». Sin ciudad no hay guía que crear: es un
-- rechazo como los otros. Lo nuevo ya lo escribe así la app
-- (`swaypUnknownCity`, lib/swayp-emission.ts).
--
-- QUÉ CAMBIA. Las que quedaron trabadas por eso, sin guía ni hija, pasan a
-- `rejected` con su clave libre, igual que en la 0383. Correrla otra vez no cambia
-- nada. No toca un timeout ni otro 5xx.

update swayp_guide_emissions
   set state = 'rejected',
       source_key = source_key || '#rechazada-' || id::text
 where state = 'review'
   and child_id is null
   and guide_code is null
   and error ~* '^Swayp API HTTP 500:.*no se encontraron datos para la ciudad [0-9]+';
